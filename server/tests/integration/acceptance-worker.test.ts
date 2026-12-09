import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { CopilotClient } from '@github/copilot-sdk'
import { CodingWorker } from '../../execution/worker.js'
import { TaskStore } from '../../tasks/store.js'
import { randomUUID } from 'node:crypto'
import { roleBranch } from '../../../shared/code-repositories.js'
import type { SessionConfig, SessionEvent } from '@github/copilot-sdk'

test('scoped coding worker reads the PRD and caller, changes only backend and stops at repository approval', async context => {
  const root = mkdtempSync(join(tmpdir(), 'coding-repositories-')), id = randomUUID(), workspace = join(root, 'workspaces', id)
  try {
    const targets = (['frontend', 'backend'] as const).map(role => {
      const directory = join(workspace, role), repository = `https://github.com/fixture/${role}`
      mkdirSync(directory, { recursive: true }); const git = (...args: string[]) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim()
      git('init', '-q', '-b', roleBranch(id, role)); git('remote', 'add', 'origin', repository)
      writeFileSync(join(directory, role === 'frontend' ? 'caller.ts' : 'Order.java'), role === 'frontend' ? 'export const route = "/orders"' : 'class Order {}')
      git('add', '.'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base')
      return { role, repository, writable: role === 'backend', baseCommit: git('rev-parse', 'HEAD'), designCommits: [] }
    })
    const store = new TaskStore(join(root, 'tasks.json')), prd = join(root, 'prd.md'), at = new Date().toISOString()
    writeFileSync(prd, 'Orders require a reference.')
    store.create({ id, ownerId: 7, repository: targets[1].repository, repositoryTargets: targets, workflow: 'coding-delivery-v1', instruction: 'Update order rules', prdName: 'prd.md', designNames: [], status: 'QUEUED', createdAt: at, updatedAt: at, entries: [] })
    let sends = 0
    context.mock.method(CopilotClient.prototype, 'stop', async () => [])
    context.mock.method(CopilotClient.prototype, 'createSession', async (config: SessionConfig) => {
      assert.deepEqual(new Set(config.availableTools), new Set(['repo_list', 'repo_read', 'repo_write', 'repo_delete', 'read_prd', 'ask_user']))
      const listeners = new Set<(event: SessionEvent) => void>()
      const tool = async (name: string, args: object) => config.tools!.find(tool => tool.name === name)!.handler!(args, {} as never) as Promise<Record<string, unknown>>
      return { sessionId: 'scoped-fixture', on: (kind: string | ((event: SessionEvent) => void), handler?: (event: SessionEvent) => void) => { const listener = typeof kind === 'function' ? kind : (event: SessionEvent) => { if (event.type === kind) handler!(event) }; listeners.add(listener); return () => listeners.delete(listener) }, setModel: async () => {}, disconnect: async () => {}, abort: async () => {}, send: async (input: { attachments: { path: string }[] }) => {
        sends++; assert.deepEqual(input.attachments.map(item => item.path), [prd]); assert.match(String((await tool('read_prd', {})).content), /Orders require/)
        assert.match(String((await tool('repo_read', { role: 'frontend', path: 'caller.ts' })).content), /orders/)
        assert.ok((await tool('repo_write', { role: 'frontend', path: 'caller.ts', content: 'not permitted' })).error)
        assert.ok((await tool('repo_write', { role: 'backend', path: 'Order.java', content: 'class Order { String reference; }' })).saved)
        for (const event of [{ type: 'assistant.message', data: { content: 'Order reference implemented.' } }, { type: 'session.idle', data: {} }]) for (const listener of listeners) listener(event as SessionEvent)
        return 'message'
      } }
    })
    await new CodingWorker(store, root).execute(store.get(id)!, prd, [], 'fixture')
    const task = store.get(id)!
    assert.equal(task.status, 'PUBLISH_PENDING', task.error); assert.equal(sends, 1); assert.deepEqual(task.changes, ['backend/Order.java']); assert.ok(task.publications?.frontend?.unchanged); assert.equal(task.selfTests, undefined)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

for (const outcome of ['coverage-rejected', 'quality-rejected', 'qualified'] as const) {
  test(`worker acceptance gate: ${outcome}`, async (context) => {
    const root = mkdtempSync(join(tmpdir(), 'acceptance-worker-'))
    try {
      const workspace = join(root, 'workspaces', 'task')
      mkdirSync(workspace, { recursive: true })
      execFileSync('git', ['init', '-q'], { cwd: workspace })
      writeFileSync(join(workspace, 'package.json'), '{"scripts":{"test":"node --test"}}')
      const store = new TaskStore(join(root, 'tasks.json'))
      const prd = join(root, 'prd.md')
      writeFileSync(prd, 'Save and verify stored data')
      const now = new Date().toISOString()
      store.create({ id: 'task', repository: 'https://github.com/example/repo', instruction: '保存数据', prdName: 'prd.md', designNames: [], status: 'SELF_TEST', workspace, createdBranch: 'task', createdAt: now, updatedAt: now, entries: [] })
      store.update('task', { publication: { files: ['published-code.ts'], snapshot: 'test', baseCommit: 'a'.repeat(40), commit: 'b'.repeat(40), pushedAt: now } })
      const requirement = { id: 'REQ-001', source: 'PRD 保存', criterion: '保存后查询一致', required: true, scenarios: ['normal'] }
      const testCase = { title: '保存', source: 'PRD 保存', steps: '写入后查询', expected: '查询一致', testFile: 'save.test.cjs', requirementIds: outcome === 'coverage-rejected' ? ['REQ-999'] : ['REQ-001'], scenario: 'normal', preconditions: '无外部依赖', testData: '独立数据', assertions: ['实际结果一致'], cleanup: '数据自动释放' }
      let calls = 0
      const handlers = new Set<(event: import('@github/copilot-sdk').SessionEvent) => void>()
      const session = {
        sessionId: 'test-session',
        on: (typeOrHandler: unknown, handler?: (event: import('@github/copilot-sdk').SessionEvent) => void) => {
          const callback = typeof typeOrHandler === 'function' ? typeOrHandler as (event: import('@github/copilot-sdk').SessionEvent) => void : handler!
          const listener = (event: import('@github/copilot-sdk').SessionEvent) => { if (typeof typeOrHandler === 'function' || event.type === typeOrHandler) callback(event) }
          handlers.add(listener)
          return () => { handlers.delete(listener) }
        }, setModel: async () => {}, abort: async () => {}, disconnect: async () => {},
        send: async () => {
          calls++
          let content: string
          if (calls === 1) content = JSON.stringify([requirement])
          else if (calls === 2 || outcome === 'coverage-rejected') {
            writeFileSync(join(workspace, 'save.test.cjs'), "const {test}=require('node:test'); test('result',()=>require('node:assert/strict').equal(2,2))")
            content = JSON.stringify([testCase])
          }
          else content = JSON.stringify({ qualified: outcome === 'qualified', issues: outcome === 'qualified' ? [] : ['恒真断言没有验证业务行为'] })
          for (const event of [{ type: 'assistant.message', data: { content } }, { type: 'session.idle', data: {} }]) {
            for (const handler of handlers) handler(event as import('@github/copilot-sdk').SessionEvent)
          }
          return 'message'
        },
      }
      context.mock.method(CopilotClient.prototype, 'createSession', async () => session)
      context.mock.method(CopilotClient.prototype, 'stop', async () => [])
      await new CodingWorker(store, root).execute(store.get('task')!, prd, [], 'test-token', undefined, true, true)
      const task = store.get('task')!
      assert.ok(task.changes?.includes('published-code.ts'), 'self-test success and failure must retain committed coding files')
      assert.equal(task.acceptanceAssessment?.status, outcome === 'qualified' ? 'qualified' : 'rejected')
      assert.equal(task.status, outcome === 'qualified' ? 'SUCCESS' : 'REVIEW')
      assert.equal(task.entries.some((entry) => entry.stage === 'TEST_EXECUTION'), outcome === 'qualified')
      if (outcome === 'coverage-rejected') {
        assert.equal(task.selfTests?.length, 0)
        assert.ok(task.selfTestDraft)
        assert.match(task.selfTestError || '', /批次 1生成失败/)
      } else assert.equal(task.selfTests?.[0].status, outcome === 'qualified' ? 'passed' : 'pending')
      assert.equal(calls, outcome === 'coverage-rejected' ? 4 : 3)
      assert.equal(task.copilotSession, undefined, 'self-test must not replace the coding session')
      assert.ok(task.selfTestArtifacts?.some((item) => item.phase === 'baseline' && item.status === 'complete' && item.output?.baseline))
      if (outcome !== 'coverage-rejected') {
        assert.ok(task.selfTestArtifacts?.some((item) => item.phase === 'generation' && item.status === 'complete' && item.output?.cases))
        assert.ok(task.selfTestArtifacts?.some((item) => item.phase === 'review' && item.status === 'complete' && item.output?.assessment))
      }
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
}