import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveRepositoryPlan } from './repository-plan.js'
import { repositoryGroups } from '../../shared/code-repositories.js'
import type { RequirementSource } from '../../shared/requirements.js'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import type { CodingTask } from '../../shared/task.js'
import { run } from './git.js'
import { prepareRepositoryWorkspaces, repositoryFileTools, reviewRepository } from './repository-workspace.js'
import { deliverRepository } from '../tasks/delivery.js'
import { TaskStore } from '../tasks/store.js'

test('separate repository baselines are pinned, drift requires review, and a monorepo resolves once', async () => {
  const frontend = { role: 'frontend', repository: 'https://github.com/example/web', writable: false, directory: 'client' }
  const backend = { role: 'backend', repository: 'https://github.com/example/api', writable: true, directory: 'service' }
  const previous = 'a'.repeat(40), current = 'b'.repeat(40)
  const sources = [{ repositoryRole: 'backend', remoteCode: { repository: backend.repository, directory: backend.directory, commit: previous } }] as RequirementSource[]
  const head = async () => current
  assert.deepEqual(await resolveRepositoryPlan([frontend, backend], sources, head), { kind: 'choose-base', role: 'backend', head: current, designCommits: [previous] })
  const fixed = await resolveRepositoryPlan([frontend, { ...backend, reviewedHead: current, baseCommit: previous }], sources, head)
  assert.ok('targets' in fixed); assert.equal(fixed.targets[1].baseCommit, previous); assert.equal(fixed.targets[0].writable, false)
  let calls = 0
  const mono = { ...backend, repository: frontend.repository }, plan = await resolveRepositoryPlan([frontend, mono], [], async () => { calls++; return current })
  assert.ok('targets' in plan); assert.equal(repositoryGroups(plan.targets).length, 1); assert.equal(calls, 1)
  await assert.rejects(resolveRepositoryPlan([frontend, { ...mono, directory: 'client/backend' }], [], head), /互不重叠/)
})

test('two real working repositories enforce write scope, retain reviewed changes and retry only the failed publication', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-dual-')), id = randomUUID(), workspace = join(root, 'workspaces', id), source = join(root, 'source')
  try {
    await mkdir(source); await run('git', ['init', '-q'], source, 10000); await writeFile(join(source, 'order.ts'), 'export const current = 1\n')
    await run('git', ['add', '.'], source, 10000); await run('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'base'], source, 10000)
    const sha = await run('git', ['rev-parse', 'HEAD'], source, 10000)
    const targets = (['frontend', 'backend'] as const).map(role => ({ role, writable: true, baseCommit: sha, designCommits: [], repository: `https://github.com/fixture/${role}` }))
    const at = new Date().toISOString(), task: CodingTask = { id, ownerId: 7, repository: targets[0].repository, repositoryTargets: targets, workflow: 'coding-delivery-v1', workspace, createdAt: at, updatedAt: at, status: 'PUBLISH_PENDING', instruction: 'Cancel order', prdName: 'prd.md', designNames: [], entries: [] }
    const cloned: string[] = []
    const clone = async (target: typeof targets[number], directory: string) => { cloned.push(target.role); await run('git', ['clone', '--quiet', '--', source, directory], root, 10000); await run('git', ['remote', 'set-url', 'origin', target.repository], directory, 10000) }
    await assert.rejects(prepareRepositoryWorkspaces(task, workspace, async (target, directory) => { if (target.role === 'backend') throw new Error('Temporary failure'); await clone(target, directory) }), /backend/)
    await prepareRepositoryWorkspaces(task, workspace, clone)
    assert.deepEqual(cloned, ['frontend', 'backend'])
    const tools = (readonly: boolean) => repositoryFileTools(targets.map(target => ({ ...target, writable: !readonly || target.role === 'backend' })), workspace)
    const write = async (readonly: boolean, role: string, path = 'order.ts') => tools(readonly).find(tool => tool.name === 'repo_write')!.handler!({ role, path, content: `export const updated = '${role}'\n` }, {} as never) as Promise<{ error?: string; saved?: boolean }>
    assert.ok((await write(true, 'frontend')).error); assert.ok((await write(true, 'backend', '../frontend/order.ts')).error); assert.ok((await write(true, 'backend')).saved)
    assert.match(await readFile(join(workspace, 'frontend', 'order.ts'), 'utf8'), /current = 1/); assert.ok((await write(false, 'frontend')).saved)
    task.publications = {}; for (const group of repositoryGroups(targets)) task.publications[group[0].role] = await reviewRepository(task, workspace, group)
    const store = new TaskStore(join(root, 'tasks.json')); store.create(task)
    await assert.rejects(deliverRepository(store, task, root, 'skip', { role: 'backend', snapshot: task.publications.frontend!.snapshot, skip: true }), /最新清单/)
    const attempts: string[] = [], commits = { frontend: 'a'.repeat(40), backend: 'b'.repeat(40) }
    const confirm = async (role: 'frontend' | 'backend', fail = false) => deliverRepository(store, store.get(id)!, root, 'confirm', { role, snapshot: task.publications![role]!.snapshot }, async (local, _directory, _snapshot, save) => {
      assert.equal(local.repository, targets.find(item => item.role === role)!.repository); attempts.push(role); await save(commits[role]); if (fail) throw new Error('Network unavailable'); return commits[role]
    })
    await confirm('frontend'); await assert.rejects(confirm('backend', true)); assert.equal(store.get(id)?.status, 'PUBLISH_PENDING'); assert.ok(store.get(id)?.publications?.frontend?.pushedAt); assert.equal(store.get(id)?.publications?.backend?.commit, commits.backend)
    const reloaded = new TaskStore(join(root, 'tasks.json')); assert.equal(reloaded.get(id)?.publications?.backend?.commit, commits.backend); assert.ok(reloaded.get(id)?.publications?.frontend?.pushedAt); assert.deepEqual(reloaded.get(id)?.repositoryTargets, targets)
    await confirm('frontend'); await confirm('backend'); assert.deepEqual(attempts, ['frontend', 'backend', 'backend']); assert.equal(store.get(id)?.status, 'SUCCESS'); assert.equal(store.get(id)?.publication, undefined)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('monorepo modules share one checkout and approval while a read-only caller remains unchanged', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-modules-')), id = randomUUID(), workspace = join(root, 'workspaces', id), source = join(root, 'source'), repository = 'https://github.com/example/orders'
  try {
    await mkdir(join(source, 'client'), { recursive: true }); await mkdir(join(source, 'service'))
    await run('git', ['init', '-q'], source, 10000); await writeFile(join(source, 'client', 'orders.ts'), 'export const route = "/orders"'); await writeFile(join(source, 'service', 'Order.java'), 'class Order {}')
    await run('git', ['add', '.'], source, 10000); await run('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base'], source, 10000)
    const sha = await run('git', ['rev-parse', 'HEAD'], source, 10000), now = new Date().toISOString()
    const plan = await resolveRepositoryPlan([{ role: 'frontend', directory: 'client', repository, writable: false }, { role: 'backend', directory: 'service', repository: `${repository}.git`, writable: true }], [], async () => sha)
    assert.ok('targets' in plan); const group = plan.targets
    const task: CodingTask = { id, workspace, workflow: 'coding-delivery-v1', repository, repositoryTargets: group, instruction: 'Update order', prdName: 'prd.md', designNames: [], status: 'PUBLISH_PENDING', createdAt: now, updatedAt: now, entries: [] }
    let clones = 0
    await prepareRepositoryWorkspaces(task, workspace, async (_target, directory) => { clones++; await run('git', ['clone', '-q', '--', source, directory], root, 10000); await run('git', ['remote', 'set-url', 'origin', repository], directory, 10000) })
    assert.equal(clones, 1); const checkout = join(workspace, 'frontend'), tools = repositoryFileTools(group, workspace)
    const use = async (name: string, args: object) => tools.find(tool => tool.name === name)!.handler!(args, {} as never) as Promise<Record<string, unknown>>
    assert.match(String((await use('repo_read', { role: 'frontend', path: 'orders.ts' })).content), /orders/)
    assert.ok((await use('repo_delete', { role: 'frontend', path: 'orders.ts' })).error)
    const alias = join(checkout, 'service', 'client-link'); await symlink(join(checkout, 'client'), alias, process.platform === 'win32' ? 'junction' : 'dir')
    assert.ok((await use('repo_write', { role: 'backend', path: 'client-link/orders.ts', content: 'wrong module' })).error); await rm(alias)
    assert.ok((await use('repo_write', { role: 'backend', path: 'Order.java', content: 'class Order { String reference; }' })).saved)
    assert.equal(await readFile(join(checkout, 'client', 'orders.ts'), 'utf8'), 'export const route = "/orders"')
    const publication = await reviewRepository(task, workspace, group); assert.deepEqual(publication.files, ['service/Order.java']); task.publications = { frontend: publication }
    const store = new TaskStore(join(root, 'tasks.json')); store.create(task)
    await assert.rejects(deliverRepository(store, task, root, 'skip', { role: 'backend', snapshot: publication.snapshot, skip: true }))
    await deliverRepository(store, task, root, 'skip', { role: 'frontend', snapshot: publication.snapshot, skip: true })
    assert.equal(store.get(id)?.status, 'SUCCESS'); assert.equal(store.get(id)?.publication?.skipped, true); assert.deepEqual(Object.keys(store.get(id)!.publications!), ['frontend'])
  } finally { await rm(root, { recursive: true, force: true }) }
})