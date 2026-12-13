import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import express from 'express'
import { createServer } from 'node:http'
import { backendOnlyInputs, repositoryConfigsConflict } from '../../shared/code-repositories.js'
import { resolveRepositoryPlan } from '../git/repository-plan.js'
import { createCodeSnapshot, normalizeEvidenceReferencePath, parseCodeSnapshotFiles } from './code-snapshot.js'
import { buildRepoMap, summarizeTechnicalContract } from './repo-map.js'
import { createRequirementWorkspace } from './workspace.js'
import { validateEvidence, validateSourceAnchors } from './validation.js'
import { requirementDiagnostic } from './diagnostics.js'
import { validateSourceFile } from './sources.js'
import { JsonRequirementRepository } from './repository.js'
import { RequirementService } from './service.js'
import { registerRequirementsRoutes } from '../http/requirements.js'
import { JsonUiDesignRepository } from '../ui-design/repository.js'
import { UiDesignService } from '../ui-design/service.js'
import { JsonTestingRepository } from '../testing/repository.js'
import type { CasePackage, PlanningProject } from '../../shared/testing.js'
import type { RequirementSource } from '../../shared/requirements.js'

const sampleFiles = [
  {
    path: 'src/app/AppRouter.tsx',
    content: [
      'import { Route, Routes } from "react-router-dom"',
      'export function AppRouter() {',
      '  return <Routes><Route path="/planning" element={<div />} /><Route path="/orders" element={<div />} /></Routes>',
      '}',
    ].join('\n'),
  },
  {
    path: 'server/http/testing.ts',
    content: [
      'export function registerTestingRoutes(app: any) {',
      '  app.get("/api/testing/projects", () => {})',
      '  route("post", "/projects/:id/publish", async () => {',
      '    return { ok: true }',
      '  })',
      '}',
    ].join('\n'),
  },
  {
    path: 'shared/testing.ts',
    content: [
      'export interface PlanningProject {',
      '  id: string',
      '}',
      'export type CasePackageStatus = "published"',
    ].join('\n'),
  },
  {
    path: 'sql/schema.sql',
    content: 'CREATE TABLE IF NOT EXISTS testing_records (\n  id VARCHAR(64) PRIMARY KEY\n);',
  },
]

test('fullstack repository role enforces exclusivity and resolves cleanly in repository-plan', async () => {
  const repo = 'https://github.com/example/monorepo.git'
  const commit = 'a'.repeat(40)
  assert.equal(repositoryConfigsConflict({ fullstack: { repository: repo }, frontend: { repository: repo } }), true)
  assert.equal(repositoryConfigsConflict({ fullstack: { repository: repo } }), false)
  assert.equal(backendOnlyInputs({ sources: [], repositories: { fullstack: { repository: repo } } }), false)

  const plan = await resolveRepositoryPlan(
    [{ role: 'fullstack', repository: repo, writable: true }],
    [],
    async () => commit,
    { fullstack: { repository: repo } },
  )
  assert.ok('targets' in plan)
  assert.equal(plan.targets.length, 1)
  assert.equal(plan.targets[0].role, 'fullstack')
  assert.equal(plan.targets[0].baseCommit, commit)

  await assert.rejects(
    resolveRepositoryPlan(
      [
        { role: 'fullstack', repository: repo, writable: true },
        { role: 'backend', repository: repo, writable: false },
      ],
      [],
      async () => commit,
    ),
    /不可同时混用/,
  )
})

test('Repo Map parses multi-layer fullstack snapshot and workspace unpacks 1:1 real-path source files with observedExcerpt tracking', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-repomap-ws-'))
  try {
    const snapshotText = createCodeSnapshot(sampleFiles).toString('utf8')
    const parsed = parseCodeSnapshotFiles(snapshotText)
    assert.equal(parsed.length, sampleFiles.length)

    const map = buildRepoMap(parsed, {
      repoMapPath: 'sources/repo-map-1.md',
      filesPrefix: 'files/s1/',
      sourceId: 'src-1',
      repositoryRole: 'fullstack',
      repository: 'https://github.com/example/monorepo.git',
    })
    assert.ok(map.summary.detectedLayers.includes('frontend'))
    assert.ok(map.summary.detectedLayers.includes('backend'))
    assert.ok(map.summary.detectedLayers.includes('shared'))
    assert.ok(map.summary.detectedLayers.includes('sql'))
    assert.equal(map.summary.frontendRouteCount, 2)
    assert.equal(map.summary.backendRouteCount, 2)
    assert.match(map.markdown, /\/planning/)
    assert.match(map.markdown, /POST \/projects\/:id\/publish/)
    assert.match(map.markdown, /TABLE testing_records/)
    assert.match(map.markdown, /PlanningProject/)

    const workspace = await createRequirementWorkspace(
      root,
      [{ sourceId: 'src-1', name: 'existing-project-code.md', repositoryRole: 'fullstack', text: snapshotText }],
      new AbortController().signal,
      async () => {},
    )
    const invoke = async (name: string, args: unknown) =>
      workspace.tools.find(tool => tool.name === name)!.handler!(args, {
        sessionId: 'test',
        toolCallId: 'test',
        toolName: name,
        arguments: args,
      }) as Promise<any>

    assert.equal(workspace.manifests[0].repoMap?.repoMapPath, 'sources/repo-map-1.md')
    assert.equal(workspace.manifests[0].repoMap?.filesPrefix, 'files/s1/')

    // Read repo map directly
    const repoMapRead = await invoke('workspace_read', { path: 'sources/repo-map-1.md', startLine: 1, count: 80 })
    assert.ok(repoMapRead.lines.some((line: { text: string }) => line.text.includes('DETERMINISTIC REPO MAP')))

    // Read unpacked real-path file with 1:1 original line numbers
    const realRead = await invoke('workspace_read', { path: 'files/s1/server/http/testing.ts', startLine: 3, count: 3 })
    assert.equal(realRead.originalPath, 'server/http/testing.ts')
    assert.equal(realRead.lines[0].line, 3)
    assert.match(realRead.lines[0].text, /route\("post", "\/projects\/:id\/publish"/)

    // Fullstack observedExcerpt tracks reads performed via unpacked real-path files
    assert.equal(
      workspace.observedExcerpt('sources/snapshot-1.md', 'server/http/testing.ts', '  route("post", "/projects/:id/publish", async () => {\n    return { ok: true }'),
      true,
    )
    assert.equal(
      workspace.observedExcerpt('sources/snapshot-1.md', 'server/http/testing.ts', 'not-read-line'),
      false,
    )

    // Directory-scoped search under unpacked files
    const scopedSearch = await invoke('workspace_search', { path: 'files/s1/server', query: 'publish' })
    assert.equal(scopedSearch.matches.length, 1)
    assert.equal(scopedSearch.matches[0].originalPath, 'server/http/testing.ts')
    assert.equal(scopedSearch.matches[0].line, 3)

    // Traversal attempts stay strictly blocked
    assert.ok((await invoke('workspace_read', { path: 'files/s1/../sources/snapshot-1.md' })).error)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('evidence validation normalizes :line suffixes, rejects spliced non-contiguous quotes, and exposes clear Chinese diagnostics', () => {
  const snapshotText = createCodeSnapshot(sampleFiles).toString('utf8')
  const source: RequirementSource = {
    id: 'src-fullstack',
    name: 'existing-project-code.md',
    kind: 'file',
    sha256: '1'.repeat(64),
    sizeBytes: snapshotText.length,
    repositoryRole: 'fullstack',
    remoteCode: { repository: 'https://github.com/example/monorepo.git', commit: 'b'.repeat(40) },
  }
  const snapshots = [{ sourceId: source.id, text: snapshotText }]

  assert.equal(normalizeEvidenceReferencePath('server/http/testing.ts:141-146,151-154'), 'server/http/testing.ts')
  assert.equal(normalizeEvidenceReferencePath('src/app/AppRouter.tsx#L2-L4'), 'src/app/AppRouter.tsx')

  // Contiguous excerpt with :line suffix succeeds and normalizes path
  const okEvidence = validateEvidence([{
    sourceId: source.id,
    summary: 'Verified testing route',
    limitations: '',
    references: [{
      path: 'server/http/testing.ts:3-5',
      quote: '  route("post", "/projects/:id/publish", async () => {\n    return { ok: true }\n  })',
    }],
  }], [source], snapshots)
  assert.equal(okEvidence[0].references?.[0].path, 'server/http/testing.ts')

  // Non-contiguous spliced quote fails with explicit rule + Chinese hint (never generic output contract violation)
  assert.throws(
    () => validateEvidence([{
      sourceId: source.id,
      summary: 'Bad spliced quote',
      limitations: '',
      references: [{
        path: 'server/http/testing.ts:1,4',
        quote: 'export function registerTestingRoutes(app: any) {\n    return { ok: true }',
      }],
    }], [source], snapshots),
    error => {
      const diag = requirementDiagnostic(error, 'output_validation')
      assert.equal(diag.code, 'OUTPUT_VALIDATION')
      assert.match(diag.message, /unverified repository evidence/)
      assert.match(diag.message, /server\/http\/testing\.ts:1,4/)
      assert.match(diag.message, /单段连续原文/)
      assert.doesNotMatch(diag.message, /output contract violation/)
      return true
    },
  )

  // sourceAnchors also normalizes :line suffix and rejects missing pageFile with clear rule
  const anchors = validateSourceAnchors([{
    domain: '规划',
    sourceId: source.id,
    pageFile: 'src/app/AppRouter.tsx:1-4',
    summary: 'Router entry',
  }], [source], snapshots)
  assert.equal(anchors[0].pageFile, 'src/app/AppRouter.tsx')

  assert.throws(
    () => validateSourceAnchors([{
      domain: '规划',
      sourceId: source.id,
      pageFile: 'src/nonexistent.tsx',
      summary: 'Missing',
    }], [source], snapshots),
    error => {
      const diag = requirementDiagnostic(error, 'output_validation')
      assert.match(diag.message, /sourceAnchor pageFile missing from code snapshot/)
      assert.match(diag.message, /src\/nonexistent\.tsx/)
      return true
    },
  )
})

test('technical contract upload validation and contract summarizer support OpenAPI, SQL, GraphQL and Proto', () => {
  const openApiJson = JSON.stringify({ openapi: '3.1.0', info: { title: 'Orders' }, paths: { '/api/orders': {}, '/api/orders/{id}': {} } })
  assert.equal(validateSourceFile('openapi.json', Buffer.from(openApiJson, 'utf8')), 'json')
  assert.match(summarizeTechnicalContract('openapi.json', openApiJson) ?? '', /OpenAPI\/Swagger JSON.*\/api\/orders/)

  const sql = 'CREATE TABLE orders (id INT PRIMARY KEY);\nCREATE TABLE order_items (id INT);'
  assert.equal(validateSourceFile('schema.sql', Buffer.from(sql, 'utf8')), 'sql')
  assert.match(summarizeTechnicalContract('schema.sql', sql) ?? '', /SQL DDL.*orders, order_items/)

  const gql = 'type Order { id: ID! }\ninput CreateOrderInput { title: String! }'
  assert.equal(validateSourceFile('schema.graphql', Buffer.from(gql, 'utf8')), 'graphql')
  assert.match(summarizeTechnicalContract('schema.graphql', gql) ?? '', /GraphQL Schema.*Order, CreateOrderInput/)

  const proto = 'service OrderService {}\nmessage OrderPayload {}'
  assert.equal(validateSourceFile('orders.proto', Buffer.from(proto, 'utf8')), 'proto')
  assert.match(summarizeTechnicalContract('orders.proto', proto) ?? '', /Protobuf Contract.*OrderService, OrderPayload/)

  assert.throws(() => validateSourceFile('broken.json', Buffer.from('{ invalid', 'utf8')))
  assert.throws(() => validateSourceFile('evil.yaml', Buffer.from('<html><body>x</body></html>', 'utf8')))
})

test('context-catalog and context-sources import confirmed PRDs, UI designs and test packages with strict owner isolation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-context-http-'))
  const reqRepo = new JsonRequirementRepository(root)
  const uiRepo = new JsonUiDesignRepository(root)
  const testingRepo = new JsonTestingRepository(root)
  const uiService = new UiDesignService(uiRepo, root)

  const app = express()
  app.use(express.json({ limit: '4mb' }))
  let activeOwnerId = 7
  const service = new RequirementService(reqRepo, root, {
    uiDesign: uiRepo,
    testing: testingRepo,
    availableModels: async () => [{ id: 'auto', name: 'Auto', capabilities: { supports: { vision: true } } }] as never,
  })
  registerRequirementsRoutes(app, reqRepo, {
    root,
    service,
    uiDesign: uiRepo,
    testing: testingRepo,
    authenticate: async () => ({ ownerId: activeOwnerId, token: 'fake', login: `user-${activeOwnerId}` }),
  })

  const httpServer = createServer(app)
  await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve))
  const address = httpServer.address()
  assert.ok(address && typeof address !== 'string')
  const baseUrl = `http://127.0.0.1:${address.port}`
  const api = async (path: string, method = 'GET', body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        origin: 'http://localhost:5173',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: res.status, json: await res.json() }
  }

  try {
    // Owner 7 creates current project (fullstack) + another project with confirmed PRD
    const current = await service.create(7, {
      title: '重构用例规划模块',
      description: '结合现网资产重新设计用例规划',
      modelId: 'auto',
      repositories: { fullstack: { repository: 'https://github.com/example/code-flow.git' } },
    }, 'fake')

    const refProject = await service.create(7, { title: '历史订单系统 PRD', description: '旧版订单说明', modelId: 'auto' }, 'fake')
    const at = '2026-12-13T08:00:00.000Z'
    refProject.revisions.push({
      id: '11111111-1111-4111-8111-111111111111',
      createdAt: at,
      confirmedAt: at,
      prd: {
        title: '订单主流程 PRD',
        summary: '覆盖下单与查询',
        blocks: [{ id: 'B1', module: '订单', title: '订单列表', content: '列表说明', sourceIds: [], requirementIds: ['REQ1'] }],
        requirements: [{ id: 'REQ1', title: '创建订单', description: '录入并保存', sourceIds: [], acceptance: [{ id: 'AC1', text: '保存成功' }] }],
      },
      screens: [],
    })
    refProject.version++
    await reqRepo.replace(refProject, 1)

    // Owner 7 creates a UI Design document and a published test CasePackage
    const uiDoc = await uiService.createDocument(7, { title: '用例规划新版界面', description: '三栏画布布局' })
    const otherUiDoc = await uiService.createDocument(99, { title: '他人私有设计稿', description: '不可越权访问' })

    const planningProject: PlanningProject = {
      schemaVersion: 1,
      id: 'plan-1',
      ownerId: 7,
      version: 1,
      createdAt: at,
      updatedAt: at,
      status: 'completed',
      input: { title: '旧版用例规划基线', requirements: '基础校验', instruction: '生成回归用例', modelId: 'auto', sources: [] },
      draft: { baseline: [], cases: [] },
      caseSetIds: ['pkg-1'],
      events: [],
    }
    await testingRepo.create('project', planningProject, 7)
    const testPkg: CasePackage = {
      schemaVersion: 1,
      id: 'pkg-1',
      projectId: 'plan-1',
      revision: 1,
      createdAt: at,
      sourceFingerprint: 'f'.repeat(64),
      definitionFingerprint: 'e'.repeat(64),
      rulesVersion: 'v1',
      modelId: 'auto',
      baseline: [{ id: 'REQ-1', source: 'prd', criterion: '必须校验必填项', required: true, scenarios: ['normal'] }],
      cases: [{
        id: 'TC-01',
        title: '提交空标题被拒绝',
        source: 'prd',
        requirementIds: ['REQ-1'],
        steps: '打开规划表单并提交空标题',
        expected: '提示标题不能为空',
        assertions: ['显示必填校验提示'],
      }],
      assessment: { status: 'qualified', summary: 'pass', findings: [], caseReviews: [], reviewedAt: at, modelId: 'auto' },
    }
    await testingRepo.create('package', testPkg, 7)

    // Fetch context catalog
    const catalogRes = await api(`/api/requirements/projects/${current.id}/context-catalog`)
    assert.equal(catalogRes.status, 200)
    assert.equal(catalogRes.json.requirementPrds.length, 1)
    assert.equal(catalogRes.json.uiDesigns.length, 1)
    assert.equal(catalogRes.json.testingPackages.length, 1)

    // Import all 3 workbench context sources
    let latestVersion = current.version
    for (const payload of [
      { kind: 'requirement-prd', targetId: refProject.id, revisionId: '11111111-1111-4111-8111-111111111111' },
      { kind: 'ui-design', targetId: uiDoc.id },
      { kind: 'testing-package', targetId: testPkg.id },
    ]) {
      const imported = await api(`/api/requirements/projects/${current.id}/context-sources`, 'POST', { version: latestVersion, ...payload })
      assert.equal(imported.status, 201)
      latestVersion = imported.json.version
    }

    const updated = await api(`/api/requirements/projects/${current.id}`)
    assert.equal(updated.json.sources.length, 3)
    assert.ok(updated.json.sources.some((s: RequirementSource) => s.name.startsWith('context-prd-')))
    assert.ok(updated.json.sources.some((s: RequirementSource) => s.name.startsWith('context-ui-design-')))
    assert.ok(updated.json.sources.some((s: RequirementSource) => s.name.startsWith('context-test-package-')))

    // Cross-owner isolation: owner 7 cannot import owner 99's UI design
    const forbidden = await api(`/api/requirements/projects/${current.id}/context-sources`, 'POST', {
      version: latestVersion,
      kind: 'ui-design',
      targetId: otherUiDoc.id,
    })
    assert.equal(forbidden.status, 404)

    // Switch active user to 99: cannot access owner 7's catalog
    activeOwnerId = 99
    const otherCatalog = await api(`/api/requirements/projects/${current.id}/context-catalog`)
    assert.equal(otherCatalog.status, 404)
  } finally {
    await new Promise<void>(resolve => httpServer.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
})
