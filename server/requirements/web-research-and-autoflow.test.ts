import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { CopilotSession, SessionConfig, SessionEvent } from '@github/copilot-sdk'
import express from 'express'
import type { RequirementModel, RequirementProject } from '../../shared/requirements.js'
import { registerRequirementsRoutes } from '../http/requirements.js'
import { dualPrdFixture } from '../tests/fixtures/dual-prd.js'
import { CopilotRequirementModel } from './model.js'
import { JsonRequirementRepository } from './repository.js'
import { RequirementService } from './service.js'
import {
  createRequirementWebTools,
  isWebResearchGloballyEnabled,
  parseDuckDuckGoHtmlResults,
} from './web-research.js'

test('web research tools enforce SSRF blocking, credential URL rejection, call budgets, and DDG redirect sanitization', async () => {
  assert.equal(isWebResearchGloballyEnabled({}), true)
  assert.equal(isWebResearchGloballyEnabled({ REQUIREMENTS_WEB_RESEARCH: '0' }), false)

  // Parse DDG HTML: decodes legitimate public uddg links and drops localhost/private/credential links
  const ddgHtml = `
    <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Frunwayml.com%2Fpricing">Runway Pricing</a>
    <a class="result__snippet">Plans starting at $12/month for creators.</a>
    <a class="result__a" href="//duckduckgo.com/l/?uddg=http%3A%2F%2F127.0.0.1%2Fadmin">Local Secret</a>
    <a class="result__snippet">Should never be returned.</a>
    <a class="result__a" href="https://example.com/docs?api_key=secret123">Cred Link</a>
    <a class="result__snippet">Credential URL must be filtered.</a>
  `
  const parsed = parseDuckDuckGoHtmlResults(ddgHtml, 5)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].url, 'https://runwayml.com/pricing')
  assert.equal(parsed[0].title, 'Runway Pricing')
  assert.match(parsed[0].snippet, /\$12\/month/)

  const auditLogs: string[] = []
  const web = createRequirementWebTools(
    new AbortController().signal,
    async text => { auditLogs.push(text) },
    {
      maxSearchCalls: 2,
      maxFetchCalls: 2,
      searchWeb: async query => [
        { title: `Public result for ${query}`, url: 'https://example.com/report', snippet: 'Verified public summary.' },
        { title: 'Blocked private', url: 'http://10.0.0.8/internal', snippet: 'Must be filtered.' },
      ],
      fetchPage: async url => ({ url, text: 'Public competitor feature matrix.', limitations: 'Static text only.' }),
    },
  )

  const searchTool = web.tools.find(t => t.name === 'research_web_search')!
  const fetchTool = web.tools.find(t => t.name === 'research_web_fetch')!
  assert.ok(searchTool && fetchTool, 'Web research tools must use collision-free research_* names')

  // Valid search filters out private URL and emits semantic audit
  const s1 = await searchTool.handler({ query: 'AI video platforms pricing' }, {} as never) as { results: { url: string }[]; warning: string }
  assert.equal(s1.results.length, 1)
  assert.equal(s1.results[0].url, 'https://example.com/report')
  assert.match(s1.warning, /UNTRUSTED EXTERNAL WEB CONTENT/)
  assert.ok(auditLogs.some(log => log.includes('正在联网检索')))

  // Second search hits cap on third call
  await searchTool.handler({ query: 'Sora Runway Kling comparison' }, {} as never)
  const s3 = await searchTool.handler({ query: 'over budget' }, {} as never) as { error?: string }
  assert.match(s3.error ?? '', /budget exhausted/)

  // SSRF / private / metadata / credential URLs are blocked before fetching
  for (const unsafeUrl of [
    'http://127.0.0.1:8080/secret',
    'http://169.254.169.254/latest/meta-data/',
    'http://192.168.1.10/api',
    'http://localhost:3000/internal',
    'https://user:pass@example.com/private',
    'https://example.com/page?token=abc',
  ]) {
    const blocked = await fetchTool.handler({ url: unsafeUrl }, {} as never) as { error?: string }
    assert.ok(blocked.error, `Expected ${unsafeUrl} to be blocked`)
  }
  assert.equal(web.stats().fetchCalls, 0, 'Blocked SSRF URLs must not consume fetch calls or invoke fetcher')

  // Valid public fetch succeeds and logs semantic progress
  const okPage = await fetchTool.handler({ url: 'https://example.com/report', maxChars: 2000 }, {} as never) as { text?: string; warning?: string }
  assert.equal(okPage.text, 'Public competitor feature matrix.')
  assert.match(okPage.warning ?? '', /UNTRUSTED EXTERNAL WEB CONTENT/)
  assert.ok(auditLogs.some(log => log.includes('正在读取公开网页：example.com/report')))
})

test('CopilotRequirementModel repairs synthetic unknown sourceId on empty sources and injects web tools only when enabled', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-req-unknown-source-fix-'))
  const at = '2026-12-17T14:36:30.000Z'
  const baseProject: RequirementProject = {
    schemaVersion: 1,
    id: '60758191-5d61-443c-b627-43cd4d044f16',
    ownerId: 7,
    version: 1,
    title: '新建一个AI视频生成平台',
    description: '调研现有AI生成视频平台并新建平台',
    modelId: 'auto',
    webResearchEnabled: true,
    createdAt: at,
    updatedAt: at,
    status: 'draft',
    sources: [],
    evidence: [],
    questions: [],
    decisions: [],
    revisions: [],
    jobs: [],
    events: [],
  }

  try {
    const seenConfigs: SessionConfig[] = []
    const prompts: string[] = []
    let turn = 0
    const replies = [
      // Turn 1 reproduces the exact real-world failure: invented synthetic sourceId with sources: []
      JSON.stringify({
        evidence: [{ sourceId: 'user-provided-brief-and-decision-record', summary: '已确认个人创作定位', limitations: '无代码' }],
        sourceAnchors: [],
        questions: [],
      }),
      // Turn 2 corrects evidence to [] after receiving explicit Allowed sourceIds=[] correction prompt
      JSON.stringify({
        evidence: [],
        sourceAnchors: [],
        questions: [],
      }),
    ]

    const model = new CopilotRequirementModel({
      clientFactory: () => ({
        async createSession(config: SessionConfig) {
          seenConfigs.push(config)
          let handler: ((event: SessionEvent) => void) | undefined
          return {
            on(cb: (event: SessionEvent) => void) { handler = cb; return () => { handler = undefined } },
            async send(opts: { prompt: string }) {
              prompts.push(opts.prompt)
              const content = replies[turn++] ?? '{}'
              queueMicrotask(() => {
                handler?.({ type: 'assistant.message', data: { content } } as SessionEvent)
                handler?.({ type: 'session.idle', data: {} } as SessionEvent)
              })
              return 'ok'
            },
            async abort() {},
            async disconnect() {},
          } as unknown as CopilotSession
        },
        async stop() {},
      }),
    })

    const result = await model.generate('analyze', baseProject, {
      root,
      token: 'tok',
      signal: new AbortController().signal,
      onProgress: async () => {},
      recordConversation: async () => {},
    })

    assert.deepEqual(result.evidence, [])
    assert.deepEqual(result.questions, [])
    assert.equal(prompts.length, 2)
    assert.match(prompts[1], /Allowed sourceIds is EMPTY \(\[\]\), so evidence MUST be \[\]/)
    // Web tools were injected when webResearchEnabled=true on analyze stage
    assert.deepEqual(seenConfigs[0].availableTools, ['research_web_search', 'research_web_fetch'])

    // Verify web tools are NOT injected when webResearchEnabled is false/undefined
    seenConfigs.length = 0
    turn = 1
    await model.generate('analyze', { ...baseProject, webResearchEnabled: false }, {
      root,
      token: 'tok',
      signal: new AbortController().signal,
      onProgress: async () => {},
      recordConversation: async () => {},
    })
    assert.deepEqual(seenConfigs[0].availableTools, [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('PATCH /settings, POST /answers autoContinue, and auto-recommended mode chain analyze -> PRD automatically', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-req-autoflow-http-'))
  const repo = new JsonRequirementRepository(root)
  await repo.verify()

  const prdPayload = dualPrdFixture({
    title: 'AI 视频生成平台 PRD',
    summary: '面向个人创作者的响应式 Web 视频生成平台',
    blocks: [{ id: 'B1', module: '视频创作', title: '文生视频工作台', content: '输入提示词生成视频', requirementIds: ['REQ1'], sourceIds: [] }],
    requirements: [{
      id: 'REQ1',
      title: '文本生成视频',
      description: '输入提示词并选择预设规格发起生成任务',
      sourceIds: [],
      acceptance: [{ id: 'ACC1', text: '任务提交成功并在列表中展示生成进度' }],
    }],
  })

  const ranStages: string[] = []
  const mockModel: RequirementModel = {
    async generate(stage) {
      ranStages.push(stage)
      if (stage === 'analyze') {
        return {
          evidence: [],
          questions: [{
            id: 'Q-1',
            priority: 'P0',
            text: '首期主要服务哪类用户？',
            impact: '决定工作流与计费模型',
            choices: ['个人创作者', '企业团队'],
            recommendation: '个人创作者',
          }],
        }
      }
      return { prd: prdPayload }
    },
  }

  const service = new RequirementService(repo, root, {
    model: mockModel,
    availableModels: async () => [{ id: 'auto', name: 'Auto', vision: true }],
  })

  const app = express()
  app.use('/api/requirements', express.json({ limit: '4mb' }))
  registerRequirementsRoutes(app, repo, {
    root,
    service,
    authenticate: async () => ({ ownerId: 7, token: 'tok', login: 'pm' }),
  })

  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
    const inst = app.listen(0, '127.0.0.1', () => resolve(inst))
  })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/requirements/projects`
  const origin = 'http://127.0.0.1:5174'

  const waitSettled = async (id: string) => {
    for (let i = 0; i < 60; i += 1) {
      const p = await service.detail(7, id)
      if (p.status !== 'running' && !p.jobs.some(j => j.status === 'running')) return p
      await new Promise(r => setTimeout(r, 30))
    }
    return service.detail(7, id)
  }

  try {
    // 1. Test interactive mode + POST /answers with autoContinue: true -> automatically launches PRD!
    const createRes = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ title: '自动衔接测试', description: '验证答完自动生成 PRD', modelId: 'auto' }),
    })
    assert.equal(createRes.status, 201)
    const p1 = await createRes.json() as RequirementProject

    // Toggle webResearchEnabled via PATCH /settings without losing state
    const patchRes = await fetch(`${base}/${p1.id}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ version: p1.version, webResearchEnabled: true }),
    })
    assert.equal(patchRes.status, 200)
    const p1Settings = await patchRes.json() as RequirementProject
    assert.equal(p1Settings.webResearchEnabled, true)

    // Launch analyze -> stops at needs_input (interactive mode)
    await service.launch(7, p1.id, { expectedVersion: p1Settings.version, stage: 'analyze' }, 'tok')
    const afterAnalyze = await waitSettled(p1.id)
    assert.equal(afterAnalyze.status, 'needs_input')
    assert.equal(afterAnalyze.questions.length, 1)

    // Submit answer with autoContinue: true -> immediately launches PRD without manual click!
    const ansRes = await fetch(`${base}/${p1.id}/answers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ version: afterAnalyze.version, answers: [{ questionId: 'Q-1', answer: '个人创作者' }], autoContinue: true }),
    })
    assert.equal(ansRes.status, 200)
    const afterAns = await ansRes.json() as RequirementProject
    assert.equal(afterAns.status, 'running')
    assert.equal(afterAns.jobs.at(-1)?.stage, 'prd')
    const afterAutoPrd = await waitSettled(p1.id)
    assert.equal(afterAutoPrd.status, 'prd_review')
    assert.equal(afterAutoPrd.revisions.length, 1)

    // 2. Test auto-recommended mode -> single analyze launch auto-accepts recommendations and chains straight into PRD!
    ranStages.length = 0
    const autoRes = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({
        title: '全自动推荐模式测试',
        description: '按推荐默认自动生成 PRD',
        modelId: 'auto',
        clarificationMode: 'auto-recommended',
        webResearchEnabled: true,
      }),
    })
    assert.equal(autoRes.status, 201)
    const p2 = await autoRes.json() as RequirementProject
    assert.equal(p2.clarificationMode, 'auto-recommended')
    assert.equal(p2.webResearchEnabled, true)

    await service.launch(7, p2.id, { expectedVersion: p2.version, stage: 'analyze' }, 'tok')
    // Wait until BOTH analyze and chained prd jobs settle
    let finalP2 = await waitSettled(p2.id)
    for (let i = 0; i < 30 && finalP2.revisions.length === 0; i += 1) {
      await new Promise(r => setTimeout(r, 30))
      finalP2 = await waitSettled(p2.id)
    }
    assert.deepEqual(ranStages, ['analyze', 'prd'])
    assert.equal(finalP2.status, 'prd_review')
    assert.equal(finalP2.decisions.length, 1)
    assert.equal(finalP2.decisions[0].answer, '个人创作者')
    assert.equal(finalP2.decisions[0].autoAccepted, true)
    assert.equal(finalP2.revisions.length, 1)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
})
