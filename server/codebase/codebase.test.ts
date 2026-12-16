import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { runRemoteGit, type RemoteGitRunner } from '../requirements/remote-code.js'
import { createCodebaseWorkspace } from './tools.js'
import { CodebaseService } from './service.js'
import { parseCodebaseRefFromSnapshot } from './handle.js'
import { snapshotContainsExcerpt, snapshotContainsText, snapshotHasPath } from './verifier.js'
import { expandAffectedFiles } from './indexer/outline.js'

const exec = promisify(execFile)

async function createLocalGitRepoFixture() {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-codebase-fixture-'))
  const remoteDir = join(root, 'origin')
  const dataRoot = join(root, 'data')
  await mkdir(remoteDir, { recursive: true })
  await mkdir(dataRoot, { recursive: true })

  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
    HOME: root,
    USERPROFILE: root,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(root, 'no-config'),
    GIT_TERMINAL_PROMPT: '0',
  }
  const git = async (args: string[]) =>
    (await exec('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', ...args], {
      cwd: remoteDir,
      env,
      encoding: 'utf8',
    })).stdout.trim()

  await git(['init', '--initial-branch=main'])

  // Write multi-language files: TS/TSX, Vue, Java Spring Controller/Service/DTO, SQL, oversized file, credential file
  await mkdir(join(remoteDir, 'src', 'pages'), { recursive: true })
  await mkdir(join(remoteDir, 'src', 'utils'), { recursive: true })
  await mkdir(join(remoteDir, 'server', 'src', 'main', 'java', 'com', 'example', 'cit'), { recursive: true })
  await mkdir(join(remoteDir, 'sql'), { recursive: true })

  await writeFile(join(remoteDir, 'src', 'utils', 'api.ts'), [
    'export interface CitConfigPayload {',
    '  configName: string',
    '  partNumber: string',
    '}',
    'export async function submitCitConfig(payload: CitConfigPayload): Promise<boolean> {',
    '  return Boolean(payload.configName)',
    '}',
    '',
  ].join('\n'))

  await writeFile(join(remoteDir, 'src', 'pages', 'CitSubmitPage.tsx'), [
    'import { submitCitConfig, type CitConfigPayload } from "../utils/api"',
    'export function CitSubmitPage() {',
    '  const handleSubmit = (payload: CitConfigPayload) => submitCitConfig(payload)',
    '  return <button onClick={() => handleSubmit({ configName: "cit.cfg", partNumber: "P001" })}>Submit CIT</button>',
    '}',
    '',
  ].join('\n'))

  await writeFile(join(remoteDir, 'src', 'pages', 'LegacyPanel.vue'), [
    '<template><div>Legacy Panel</div></template>',
    '<script lang="ts">',
    'import { submitCitConfig } from "../utils/api"',
    'export function loadPanel() { return submitCitConfig }',
    '</script>',
    '',
  ].join('\n'))

  await writeFile(join(remoteDir, 'server', 'src', 'main', 'java', 'com', 'example', 'cit', 'CitService.java'), [
    'package com.example.cit;',
    'public class CitService {',
    '  public String validateConfig(String partNumber) {',
    '    if (partNumber == null || partNumber.isEmpty()) {',
    '      throw new IllegalArgumentException("partNumber required");',
    '    }',
    '    return "OK:" + partNumber;',
    '  }',
    '}',
    '',
  ].join('\n'))

  await writeFile(join(remoteDir, 'server', 'src', 'main', 'java', 'com', 'example', 'cit', 'CitController.java'), [
    'package com.example.cit;',
    'import com.example.cit.CitService;',
    '@RestController',
    '@RequestMapping("/api/cit")',
    'public class CitController {',
    '  private final CitService citService = new CitService();',
    '  @PostMapping("/submit")',
    '  public String submit(String partNumber) {',
    '    return citService.validateConfig(partNumber);',
    '  }',
    '}',
    '',
  ].join('\n'))

  await writeFile(join(remoteDir, 'sql', 'cit.sql'), [
    'CREATE TABLE IF NOT EXISTS cit_config_tasks (',
    '  id BIGINT PRIMARY KEY,',
    '  part_number VARCHAR(64) NOT NULL',
    ');',
    '',
  ].join('\n'))

  // Oversized file (>512 KiB) — must be cleanly skipped without failing the snapshot
  await writeFile(join(remoteDir, 'src', 'oversized.ts'), `export const huge = "${'x'.repeat(530 * 1024)}";\n`)
  // Credential file — must be excluded by content safety filter on read
  await writeFile(join(remoteDir, 'src', 'leaked.ts'), 'export const k = "-----BEGIN PRIVATE KEY-----\\nSECRET";\n')

  await git(['add', '.'])
  await git(['commit', '-m', 'initial commit'])
  const commit1 = await git(['rev-parse', 'HEAD'])

  const fakeRemoteUrl = 'https://github.com/example/cit-monorepo.git'
  // Redirect fakeRemoteUrl to local remoteDir while keeping protocol.file.allow=always for test fixture only
  const runner: RemoteGitRunner = (args, opts) => {
    const rewritten = args.map(arg => {
      if (arg === fakeRemoteUrl) return remoteDir
      if (arg === 'protocol.file.allow=never') return 'protocol.file.allow=always'
      return arg
    })
    return runRemoteGit(rewritten, opts)
  }

  return { root, remoteDir, dataRoot, git, commit1, fakeRemoteUrl, runner }
}

test('CodebaseService snapshots, caches, AST-indexes, searches, verifies and incrementally updates across commits', { timeout: 60000 }, async () => {
  const fixture = await createLocalGitRepoFixture()
  try {
    const service = new CodebaseService(fixture.dataRoot, { runner: fixture.runner })
    const input = { repository: fixture.fakeRemoteUrl, branch: 'main' }

    // 1. Cold snapshot
    const cold = await service.snapshotRemoteRepository(input)
    assert.equal(cold.ref.commit, fixture.commit1)
    assert.equal(cold.reusedRepoCache, false)
    assert.equal(cold.manifest.oversizedFiles.length, 1)
    assert.equal(cold.manifest.oversizedFiles[0].path, 'src/oversized.ts')
    assert.ok(cold.document.length < 32 * 1024, 'Indexed snapshot document should be compact')
    assert.deepEqual(parseCodebaseRefFromSnapshot(cold.document.toString('utf8'))?.commit, fixture.commit1)

    // Verify AST outlines & dependency graph
    const controllerOutline = cold.index.outlines['server/src/main/java/com/example/cit/CitController.java']
    assert.equal(controllerOutline?.parser, 'tree-sitter')
    assert.ok(controllerOutline.symbols.some(s => s.kind === 'route' && s.name === 'CitController.submit'))
    assert.ok(cold.index.repoMapMarkdown.includes('POST /api/cit/submit'))
    assert.ok(cold.index.graph.importsByFile['server/src/main/java/com/example/cit/CitController.java']?.includes('server/src/main/java/com/example/cit/CitService.java'))
    assert.ok(cold.index.graph.importedByFile['src/utils/api.ts']?.includes('src/pages/CitSubmitPage.tsx'))
    assert.ok(cold.index.graph.importedByFile['src/utils/api.ts']?.includes('src/pages/LegacyPanel.vue'))

    // 2. Warm snapshot (same commit -> cache hit)
    const warm = await service.snapshotRemoteRepository(input)
    assert.equal(warm.reusedRepoCache, true)
    assert.equal(warm.ref.commit, fixture.commit1)

    // 3. Open GitCodebaseHandle & run workspace tools without unpacking source files to disk
    const docText = cold.document.toString('utf8')
    const handle = await service.openSnapshot('src-1', docText, { repositoryRole: 'fullstack' })
    assert.equal(handle.kind, 'git')

    const wsRoot = join(fixture.root, 'ws-1')
    const ws = await createCodebaseWorkspace(wsRoot, [{
      sourceId: 'src-1',
      name: 'existing-project-code.md',
      repositoryRole: 'fullstack',
      text: docText,
      handle,
    }], new AbortController().signal, async () => {})

    // Ensure no physical unpacked files directory was written for GitCodebaseHandle
    await assert.rejects(stat(join(wsRoot, 'files')), { code: 'ENOENT' })

    const invoke = (name: string, args: unknown) =>
      ws.tools.find(t => t.name === name)!.handler!(args, { sessionId: 's', toolCallId: 'c', toolName: name, arguments: args }) as Promise<any>

    // workspace_list
    const listed = await invoke('workspace_list', {})
    assert.ok(listed.files.some((f: { path: string }) => f.path === 'sources/repo-map-1.md'))
    assert.ok(listed.files.some((f: { path: string }) => f.path === 'files/s1/src/pages/CitSubmitPage.tsx'))

    // workspace_outline (single file & directory prefix)
    const singleOutline = await invoke('workspace_outline', { path: 'files/s1/server/src/main/java/com/example/cit/CitController.java' })
    assert.equal(singleOutline.parser, 'tree-sitter')
    assert.match(singleOutline.skeleton, /@PostMapping\("\/submit"\)/)
    assert.deepEqual(singleOutline.imports, ['server/src/main/java/com/example/cit/CitService.java'])

    const dirOutline = await invoke('workspace_outline', { path: 'files/s1/src/pages', limit: 5 })
    assert.equal(dirOutline.count, 2)

    // workspace_search via git grep
    const search = await invoke('workspace_search', { query: 'validateConfig', path: 'files/s1/server' })
    assert.equal(search.matches.length, 2)
    assert.ok(search.matches.every((m: { originalPath: string }) => m.originalPath.startsWith('server/')))

    // workspace_read + observedExcerpt tracking + credential blocking
    const readSvc = await invoke('workspace_read', { path: 'files/s1/server/src/main/java/com/example/cit/CitService.java', startLine: 3, count: 4 })
    assert.equal(readSvc.originalPath, 'server/src/main/java/com/example/cit/CitService.java')
    assert.equal(readSvc.lines[0].line, 3)
    assert.equal(ws.observedExcerpt('sources/snapshot-1.md', 'server/src/main/java/com/example/cit/CitService.java', '  public String validateConfig(String partNumber) {\n    if (partNumber == null || partNumber.isEmpty()) {'), true)
    assert.equal(ws.observedExcerpt('sources/snapshot-1.md', 'server/src/main/java/com/example/cit/CitService.java', 'unobserved text'), false)

    const leakedRead = await invoke('workspace_read', { path: 'files/s1/src/leaked.ts' })
    assert.ok(leakedRead.error, 'Credential-containing file must fail closed on read')

    // 4. Synchronous CodebaseVerifier (including multi-line quotes)
    const verifiable = { sourceId: 'src-1', text: docText, handle }
    assert.equal(snapshotHasPath(verifiable, 'src/pages/CitSubmitPage.tsx'), true)
    assert.equal(snapshotHasPath(verifiable, 'src/does-not-exist.tsx'), false)
    assert.equal(snapshotContainsExcerpt(verifiable, 'server/src/main/java/com/example/cit/CitService.java', 'if (partNumber == null || partNumber.isEmpty()) {\n      throw new IllegalArgumentException("partNumber required");'), true)
    assert.equal(snapshotContainsExcerpt(verifiable, 'src/leaked.ts', 'BEGIN PRIVATE KEY'), false)
    assert.equal(snapshotContainsText(verifiable, 'partNumber required'), true)
    assert.equal(snapshotContainsText(verifiable, 'if (partNumber == null || partNumber.isEmpty()) {\n      throw new IllegalArgumentException("partNumber required");'), true)

    // 5. L4 Knowledge Cache: record logic cards on commit 1
    const recorded = await service.recordLogicCardsFromAnalysis(
      [handle],
      [{
        sourceId: 'src-1',
        summary: 'CIT config validation checks partNumber and submits via /api/cit/submit',
        limitations: '',
        references: [
          { path: 'server/src/main/java/com/example/cit/CitController.java', quote: '@PostMapping("/submit")' },
          { path: 'src/utils/api.ts', quote: 'export async function submitCitConfig' },
        ],
      }],
      [{
        domain: 'CIT Submit',
        sourceId: 'src-1',
        route: '/cit/submit',
        pageFile: 'src/pages/CitSubmitPage.tsx',
        summary: 'Submit CIT form page',
      }],
    )
    assert.ok(recorded.length >= 2)
    const sameCommitLookup = await service.lookupValidLogicCards(handle)
    assert.equal(sameCommitLookup.valid.length, recorded.length)
    assert.equal(sameCommitLookup.invalidatedIds.length, 0)

    // 6. Commit 2: modify ONLY CitService.java (leaving src/ untouched) -> incremental update + transitive card invalidation!
    await writeFile(join(fixture.remoteDir, 'server', 'src', 'main', 'java', 'com', 'example', 'cit', 'CitService.java'), [
      'package com.example.cit;',
      'public class CitService {',
      '  public String validateConfig(String partNumber) {',
      '    if (partNumber == null || partNumber.isBlank()) {',
      '      throw new IllegalArgumentException("partNumber blank");',
      '    }',
      '    return "V2:" + partNumber;',
      '  }',
      '}',
      '',
    ].join('\n'))
    await fixture.git(['add', '.'])
    await fixture.git(['commit', '-m', 'update CitService'])
    const commit2 = await fixture.git(['rev-parse', 'HEAD'])

    const updated = await service.snapshotRemoteRepository(input)
    assert.equal(updated.ref.commit, commit2)
    assert.equal(updated.incremental, true, 'Commit 2 should reuse unchanged outlines incrementally')

    // Verify expandAffectedFiles marks CitController.java as transitively affected by CitService.java
    const affected = expandAffectedFiles(['server/src/main/java/com/example/cit/CitService.java'], updated.index.graph)
    assert.ok(affected.has('server/src/main/java/com/example/cit/CitController.java'))
    assert.ok(!affected.has('src/pages/CitSubmitPage.tsx'))

    // L4 lookup on commit 2: backend CIT card invalidated (transitively via CitService -> CitController), frontend card still valid!
    const handle2 = await service.openSnapshot('src-1', updated.document.toString('utf8'), { repositoryRole: 'fullstack' })
    const commit2Lookup = await service.lookupValidLogicCards(handle2)
    assert.ok(commit2Lookup.invalidatedIds.length >= 1, 'Transitively affected backend card should be invalidated')
    assert.ok(commit2Lookup.valid.some(card => card.keyFiles.includes('src/pages/CitSubmitPage.tsx')), 'Unaffected frontend card should be reused')

    // 7. readScopedFiles (testing execution consumer)
    const scoped = await service.readScopedFiles(input, undefined, { languages: ['tsx', 'typescript'] })
    assert.ok(scoped.files.some(f => f.path === 'src/pages/CitSubmitPage.tsx'))
    assert.ok(!scoped.files.some(f => f.path === 'src/leaked.ts'))
    assert.ok(scoped.excludedFiles?.includes('src/leaked.ts'))
  } finally {
    await rm(fixture.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
