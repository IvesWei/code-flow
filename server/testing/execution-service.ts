import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { SelfTestCase } from '../../shared/task.js'
import type { CasePackage, ExecutionInput, ExecutionPreparationFailure, ExecutionReport, ExecutionRun, RepositoryExecutionInput, TestingRepository } from '../../shared/testing.js'
import type { BrowserCaseBinding, BrowserCaseResult, BrowserCheckResult, BrowserEnvironmentOption, BrowserSourceInput, BrowserSourceRevision } from '../../shared/testing-browser.js'
import { buildAssertionManifest, type AssertionManifest, type PlaywrightExecutionBinding, type TestExecutionResult } from '../../shared/test-execution.js'
import { createExecutionPlan } from '../../shared/test-policy.js'
import { validateRepository } from '../git/git.js'
import { parseExecutionBindingApproval } from '../http/execution-binding.js'
import { loadRemoteCode, RemoteCodeError, validateRemoteCodeInput } from '../requirements/remote-code.js'
import { CodebaseService } from '../codebase/service.js'
import { applyExecutionReview, assessExecutionReadiness } from '../verification/acceptance.js'
import { buildCaseExecutionFingerprint, runPlaywrightTest, type PlaywrightTestOptions } from '../verification/playwright-test.js'
import { workspaceFingerprint } from '../verification/self-test-artifacts.js'
import { canWriteTestFile } from '../verification/self-test-permissions.js'
import { TestImplementationAgent, parseExecutionImplementation, type ExecutionImplementation, type ExecutionModelContext, type ExecutionModelInput, type ExecutionModelResult } from './execution-model.js'
import { AgentBoundaryError } from '../agents/runtime.js'
import { planningDigest, planningEnvironment, planningRulesVersion, qualifiedPlanning } from './planning-model.js'
import { packageInputFingerprint, validatePackageScope } from './scoped-package.js'
import { inspectQaEnvironment, qaEnvironments, type QaEnvironment } from './qa-environment.js'
import { BrowserEnvironmentStore, BrowserEnvironmentValidationError, browserEnvironments, parseBrowserApproval, toBrowserEnvironmentOption, type BrowserEnvironment } from './browser-environment.js'
import { BrowserSessionBusy, TestBrowserSessions, type OpenTestBrowser, type TestBrowser } from './browser-sessions.js'
import { indexBrowserSource } from './browser-source-index.js'
import { compileBrowserSourcePlan } from './browser-source-plans.js'

export type ExecutionErrorCode = 'NOT_FOUND' | 'INVALID_INPUT' | 'CONFLICT' | 'UNQUALIFIED' | 'SOURCE_CHANGED' | 'PREPARATION_FAILED' | 'STORAGE_FAILED'
  | 'BROWSER_BUSY' | 'BROWSER_TARGET_CHANGED' | 'BROWSER_NOT_READY' | 'BROWSER_APPROVAL_INVALID' | 'BROWSER_DISABLED' | 'BROWSER_ENV_READONLY'
  | 'BROWSER_SOURCE_INVALID' | 'BROWSER_SOURCE_FAILED'
const messages: Record<ExecutionErrorCode, string> = {
  NOT_FOUND: 'Execution or published package not found.', INVALID_INPUT: 'Invalid execution input or approval.',
  CONFLICT: 'Execution changed or cannot be reused; create a new execution.', UNQUALIFIED: 'A published qualified case package is required.',
  SOURCE_CHANGED: 'Execution inputs changed; create and approve a new execution.',
  PREPARATION_FAILED: 'Workspace preparation failed; no credentials or raw command output retained.', STORAGE_FAILED: 'Execution storage operation failed.',
  BROWSER_BUSY: 'The local test browser is busy.', BROWSER_TARGET_CHANGED: 'The registered test environment is no longer available for this batch.',
  BROWSER_NOT_READY: 'A checked browser session and confirmed case bindings are required.',
  BROWSER_APPROVAL_INVALID: 'A complete browser binding or an explicit blocked reason is required.',
  BROWSER_DISABLED: 'Local test browser environments are disabled on this API instance.',
  BROWSER_ENV_READONLY: 'System-registered browser environments cannot be modified or deleted in the workbench.',
  BROWSER_SOURCE_INVALID: '请提交有效的前端仓库地址、分支和相对目录，不要在地址中填写凭证。',
  BROWSER_SOURCE_FAILED: '无法读取或分析前端源码。请核对仓库权限、分支和前端目录后重试；现有确认和结果保留。',
}
export class ExecutionError extends Error {
  constructor(readonly code: ExecutionErrorCode, message = messages[code]) { super(message); this.name = 'ExecutionError' }
}

export interface ExecutionRunnerOptions extends PlaywrightTestOptions {
  signal: AbortSignal
  env: Record<string, string>
  toolchainFingerprint?: string
}
export interface TestExecutionDependencies {
  clone?: (repository: string, workspace: string, branch: string | undefined, signal: AbortSignal) => Promise<void>
  snapshot?: (workspace: string) => Promise<string>
  runner?: (options: ExecutionRunnerOptions) => Promise<TestExecutionResult>
  implement?: (input: ExecutionModelInput, context: ExecutionModelContext) => Promise<ExecutionModelResult>
  install?: (workspace: string, signal: AbortSignal) => Promise<void>
  environments?: () => QaEnvironment[]
  preflight?: typeof inspectQaEnvironment
  checkBrowser?: (workspace: string) => Promise<void>
  browserEnvironments?: () => BrowserEnvironment[]
  openBrowser?: OpenTestBrowser
  readBrowserSource?: typeof loadRemoteCode
}

type ImplementedCase = ExecutionRun['cases'][number] & { implementation?: ExecutionImplementation }
export type PreparedExecutionRun = ExecutionRun & { cases: ImplementedCase[] }
type ExecutionPatch = Partial<PreparedExecutionRun>
const playwrightVersion = '1.63.0'

const execute = promisify(execFile)
const active = new Map<string, AbortController>()
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const hash = /^[a-f0-9]{64}$/i
const browserSourcePending = (item: ExecutionRun['cases'][number]) =>
  item.selected && item.status === 'pending' && !item.browserBinding && !item.browserBlockReason && !item.browserResult
const plainObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const now = () => new Date().toISOString()
const terminal = (run: ExecutionRun) => ['passed', 'failed', 'incomplete', 'cancelled', 'interrupted'].includes(run.status)
const inside = (root: string, target: string) => { const local = relative(root, target); return !isAbsolute(local) && !local.split(/[\\/]/).includes('..') }

async function cloneRepository(repository: string, workspace: string, branch: string | undefined, signal: AbortSignal): Promise<void> {
  await execute('git', ['-c', 'core.hooksPath=', '-c', 'credential.helper=', '-c', 'protocol.file.allow=never', 'clone', '--depth', '1', '--single-branch',
    '--config', 'core.hooksPath=', '--config', 'credential.helper=', ...(branch ? ['--branch', branch] : []), '--', repository, workspace], {
    env: { ...planningEnvironment(), GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' },
    signal, timeout: 120_000, maxBuffer: 1_000_000, windowsHide: true,
  })
}

function classifyCloneFailure(error: unknown): ExecutionPreparationFailure {
  const diagnostic = error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string' ? error.stderr : ''
  if (/^fatal: (?:Authentication failed\b|could not read (?:Username|Password)\b|unable to access [^\r\n]*returned error: 40[13]\b)/im.test(diagnostic)) return 'repository_access'
  if (/^fatal: (?:Remote branch [^\r\n]+ not found\b|couldn't find remote ref\b)/im.test(diagnostic)) return 'branch_unavailable'
  return 'clone_failed'
}

async function checkoutExecutionCommit(workspace: string, requested: string | undefined, signal: AbortSignal): Promise<string> {
  const git = async (...args: string[]) => (await execute('git', ['-c', 'core.hooksPath=', '-c', 'credential.helper=', '-c', 'protocol.file.allow=never', ...args], { cwd: workspace, signal, timeout: 120_000, maxBuffer: 1_000_000, windowsHide: true, env: { ...planningEnvironment(), GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' } })).stdout.trim()
  if (requested && await git('rev-parse', '--verify', 'HEAD') !== requested) {
    try {
      try { await git('cat-file', '-e', `${requested}^{commit}`) } catch { await git('fetch', '--no-tags', '--depth=1', 'origin', requested) }
      await git('checkout', '--detach', requested)
    } catch { throw new ExecutionError('SOURCE_CHANGED') }
  }
  const actual = await git('rev-parse', '--verify', 'HEAD')
  if (!/^[a-f0-9]{40}$/.test(actual) || requested && actual !== requested) throw new ExecutionError('SOURCE_CHANGED')
  return actual
}

async function sourceHash(workspace: string, file: string): Promise<string> {
  if (!file || isAbsolute(file) || /[:\p{Cc}]/u.test(file) || file.split(/[\\/]/).some(part => !part || part === '.' || part === '..')) throw new ExecutionError('INVALID_INPUT')
  let target = workspace
  for (const part of file.split(/[\\/]/)) {
    target = join(target, part)
    if ((await lstat(target)).isSymbolicLink()) throw new ExecutionError('SOURCE_CHANGED')
  }
  if (!inside(workspace, await realpath(target))) throw new ExecutionError('SOURCE_CHANGED')
  const handle = await open(target, 'r')
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size > 128 * 1024) throw new ExecutionError('INVALID_INPUT')
    const bytes = Buffer.alloc(128 * 1024 + 1)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    const after = await lstat(target)
    if (bytesRead !== before.size || after.isSymbolicLink() || after.ino !== before.ino || after.dev !== before.dev || after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new ExecutionError('SOURCE_CHANGED')
    return createHash('sha256').update(bytes.subarray(0, bytesRead)).digest('hex')
  } finally { await handle.close() }
}

async function snapshotWorkspace(workspace: string, excluded?: string[]): Promise<string> {
  const files: [string, string][] = []
  let bytes = 0
  const scan = async (directory: string): Promise<void> => {
    for (const entry of await readdir(join(workspace, directory), { withFileTypes: true })) {
      if (!directory && ['.git', 'node_modules'].includes(entry.name)) continue
      const local = join(directory, entry.name)
      if (excluded?.includes(local.replaceAll('\\', '/'))) continue
      if (entry.isSymbolicLink()) throw new ExecutionError('SOURCE_CHANGED')
      if (entry.isDirectory()) await scan(local)
      else if (entry.isFile()) {
        const info = await lstat(join(workspace, local))
        bytes += info.size
        if (files.length >= 20_000 || bytes > 64 * 1024 * 1024) throw new ExecutionError('PREPARATION_FAILED')
        const handle = await open(join(workspace, local), 'r')
        try { files.push([local.replaceAll('\\', '/'), createHash('sha256').update(await handle.readFile()).digest('hex')]) }
        finally { await handle.close() }
      } else throw new ExecutionError('SOURCE_CHANGED')
    }
  }
  await scan('')
  files.sort(([left], [right]) => left.localeCompare(right))
  return planningDigest({ git: excluded ? undefined : await workspaceFingerprint(workspace), files })
}

async function sourceText(workspace: string, file: string): Promise<string> {
  const fingerprint = await sourceHash(workspace, file)
  const handle = await open(join(workspace, file), 'r')
  try {
    const bytes = Buffer.alloc(128 * 1024 + 1)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    if (bytesRead > 128 * 1024 || createHash('sha256').update(bytes.subarray(0, bytesRead)).digest('hex') !== fingerprint) throw new ExecutionError('SOURCE_CHANGED')
    return bytes.subarray(0, bytesRead).toString('utf8')
  } finally { await handle.close() }
}

async function dependencyFingerprint(workspace: string): Promise<string> {
  const files: [string, string][] = []
  let bytes = 0
  const scan = async (directory: string): Promise<void> => {
    const info = await lstat(join(workspace, directory))
    if (info.isSymbolicLink()) throw new ExecutionError('SOURCE_CHANGED')
    if (info.isDirectory()) {
      for (const entry of await readdir(join(workspace, directory))) await scan(join(directory, entry))
    } else if (info.isFile()) {
      bytes += info.size
      if (files.length >= 100_000 || bytes > 512 * 1024 * 1024) throw new ExecutionError('PREPARATION_FAILED')
      const handle = await open(join(workspace, directory), 'r')
      try { files.push([directory.replaceAll('\\', '/'), createHash('sha256').update(await handle.readFile()).digest('hex')]) }
      finally { await handle.close() }
    } else throw new ExecutionError('SOURCE_CHANGED')
  }
  try { await lstat(join(workspace, 'node_modules')) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return planningDigest([]); throw error }
  await scan('node_modules')
  return planningDigest(files.sort(([left], [right]) => left.localeCompare(right)))
}

async function installPlaywright(workspace: string, signal: AbortSignal): Promise<void> {
  try { await lstat(join(workspace, '.npmrc')); throw new ExecutionError('PREPARATION_FAILED') }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  const candidates = [join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    ...(process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').map(directory => join(directory, 'node_modules', 'npm', 'bin', 'npm-cli.js'))]
  const cli = await (async () => {
    for (const candidate of candidates) {
      try { if ((await lstat(candidate)).isFile()) return candidate } catch {}
    }
    throw new ExecutionError('PREPARATION_FAILED')
  })()
  const cache = await mkdtemp(join(workspace, '..', 'npm-cache-'))
  const emptyConfig = process.platform === 'win32' ? 'NUL' : '/dev/null'
  try {
    await execute(process.execPath, [cli, 'install', '--ignore-scripts', '--no-save', '--package-lock=false', `@playwright/test@${playwrightVersion}`,
      `--prefix=${workspace}`, '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/', `--userconfig=${emptyConfig}`, `--globalconfig=${emptyConfig}`, `--cache=${cache}`, '--bin-links=false'],
    { cwd: workspace, env: { ...planningEnvironment(), GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: emptyConfig,
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '' }, signal, timeout: 120_000, maxBuffer: 1_000_000, windowsHide: true })
  } finally { await rm(cache, { recursive: true, force: true }) }
}

export class TestExecutionService {
  private readonly clone: NonNullable<TestExecutionDependencies['clone']>
  private readonly snapshot: NonNullable<TestExecutionDependencies['snapshot']>
  private readonly runner: NonNullable<TestExecutionDependencies['runner']>
  private readonly implementScripts: NonNullable<TestExecutionDependencies['implement']>
  private readonly installDependencies: NonNullable<TestExecutionDependencies['install']>
  private readonly environments: () => QaEnvironment[]
  private readonly preflight: typeof inspectQaEnvironment
  private readonly checkBrowser: (workspace: string) => Promise<void>
  private readonly browserTargets: () => BrowserEnvironment[]
  private readonly browserStore: BrowserEnvironmentStore
  private readonly browserSessions: TestBrowserSessions
  private readonly codebase: CodebaseService
  private readonly readBrowserSource: typeof loadRemoteCode

  constructor(private readonly repo: TestingRepository, private readonly root: string, dependencies: TestExecutionDependencies = {}) {
    this.clone = dependencies.clone ?? cloneRepository
    const snapshot = dependencies.snapshot ?? snapshotWorkspace
    this.snapshot = async workspace => planningDigest({ source: await snapshot(workspace), dependencies: await dependencyFingerprint(workspace), playwrightVersion })
    this.runner = dependencies.runner ?? runPlaywrightTest
    const model = new TestImplementationAgent()
    this.implementScripts = dependencies.implement ?? model.generate.bind(model)
    this.installDependencies = dependencies.install ?? installPlaywright
    this.environments = dependencies.environments ?? (() => process.env.CODEFLOW_QA_ISOLATED_RUNNER === '1' ? qaEnvironments() : [])
    this.preflight = dependencies.preflight ?? inspectQaEnvironment
    this.browserTargets = dependencies.browserEnvironments ?? (() => process.env.CODEFLOW_BROWSER_LOCAL_RUNNER === '0' ? [] : browserEnvironments())
    this.browserStore = new BrowserEnvironmentStore(root)
    this.browserSessions = new TestBrowserSessions(dependencies.openBrowser)
    this.codebase = new CodebaseService(root)
    this.readBrowserSource = dependencies.readBrowserSource ?? ((input, signal) => this.codebase.readScopedFiles(input, signal))
    this.checkBrowser = dependencies.checkBrowser ?? (async () => {
      const { chromium } = await import('playwright-core')
      const browser = await chromium.launch({ timeout: 8000, chromiumSandbox: true })
      await browser.close()
    })
  }

  private browserDisabled(): boolean {
    return process.env.CODEFLOW_BROWSER_LOCAL_RUNNER === '0'
  }

  private async browserTargetsForOwner(owner: number): Promise<{ config: BrowserEnvironment[]; managed: BrowserEnvironment[] }> {
    if (!Number.isSafeInteger(owner) || owner <= 0) return { config: [], managed: [] }
    const config = this.browserTargets().filter(entry => entry.ownerIds.includes(owner))
    if (this.browserDisabled()) return { config, managed: [] }
    const configIds = new Set(config.map(entry => entry.id))
    let stored: BrowserEnvironment[]
    try { stored = await this.browserStore.list(owner) }
    catch { throw new ExecutionError('STORAGE_FAILED') }
    return { config, managed: stored.filter(entry => !configIds.has(entry.id)) }
  }

  listEnvironments(owner: number) {
    return this.environments().filter(entry => entry.ownerIds.includes(owner)).map(({ id, name, components }) => ({ id, name, components }))
  }

  async listBrowserEnvironments(owner: number): Promise<BrowserEnvironmentOption[]> {
    const { config, managed } = await this.browserTargetsForOwner(owner)
    return [
      ...config.map(entry => toBrowserEnvironmentOption(entry, false)),
      ...managed.map(entry => toBrowserEnvironmentOption(entry, true)),
    ]
  }

  async createBrowserEnvironment(owner: number, input: unknown): Promise<BrowserEnvironmentOption> {
    if (!Number.isSafeInteger(owner) || owner <= 0) throw new ExecutionError('NOT_FOUND')
    if (this.browserDisabled()) throw new ExecutionError('BROWSER_DISABLED')
    const reserved = new Set(this.browserTargets().map(entry => entry.id))
    try { return toBrowserEnvironmentOption(await this.browserStore.create(owner, input, reserved), true) }
    catch (error) {
      if (error instanceof BrowserEnvironmentValidationError) throw error
      throw new ExecutionError('STORAGE_FAILED')
    }
  }

  async updateBrowserEnvironment(owner: number, id: string, input: unknown): Promise<BrowserEnvironmentOption> {
    if (!Number.isSafeInteger(owner) || owner <= 0) throw new ExecutionError('NOT_FOUND')
    if (this.browserDisabled()) throw new ExecutionError('BROWSER_DISABLED')
    if (this.browserTargets().some(entry => entry.id === id && entry.ownerIds.includes(owner))) throw new ExecutionError('BROWSER_ENV_READONLY')
    let updated: BrowserEnvironment | undefined
    try { updated = await this.browserStore.update(owner, id, input) }
    catch (error) {
      if (error instanceof BrowserEnvironmentValidationError) throw error
      throw new ExecutionError('STORAGE_FAILED')
    }
    if (!updated) throw new ExecutionError('NOT_FOUND')
    return toBrowserEnvironmentOption(updated, true)
  }

  async deleteBrowserEnvironment(owner: number, id: string): Promise<void> {
    if (!Number.isSafeInteger(owner) || owner <= 0) throw new ExecutionError('NOT_FOUND')
    if (this.browserDisabled()) throw new ExecutionError('BROWSER_DISABLED')
    if (this.browserTargets().some(entry => entry.id === id && entry.ownerIds.includes(owner))) throw new ExecutionError('BROWSER_ENV_READONLY')
    let removed: boolean
    try { removed = await this.browserStore.delete(owner, id) }
    catch { throw new ExecutionError('STORAGE_FAILED') }
    if (!removed) throw new ExecutionError('NOT_FOUND')
  }

  async create(owner: number, input: ExecutionInput, codingTaskId?: string): Promise<PreparedExecutionRun> {
    this.identity(owner, input?.caseSetId)
    const value = await this.package(owner, input.caseSetId)
    const normalized = this.input(input, value)
    const targets = normalized.targetMode === 'browser' ? await this.browserTargetsForOwner(owner) : undefined
    const browser = targets ? [...targets.config, ...targets.managed].find(entry => entry.id === normalized.browserEnvironmentId && entry.ownerIds.includes(owner)) : undefined
    if (normalized.targetMode === 'browser' && (!browser || codingTaskId)) throw new ExecutionError('INVALID_INPUT')
    const config = normalized.environmentId && this.environments().find(entry => entry.id === normalized.environmentId && entry.ownerIds.includes(owner))
    if (normalized.environmentId && (!config || config.repository !== normalized.repository || normalized.previewUrl
      || config.components.slice(1).some(component => !Object.hasOwn(normalized.companionCommits ?? {}, component))
      || Object.keys(normalized.companionCommits ?? {}).length !== config.components.length - 1)) {
      throw new ExecutionError('INVALID_INPUT', '请选择适用于当前仓库的 QA 环境，并填写全部关联组件的送测提交。')
    }
    const cases = this.definitions(value)
    const plan = createExecutionPlan(value.baseline, cases, normalized.scope.caseIds, normalized.scope.mode === 'custom'
      ? { mode: 'custom', caseIds: normalized.scope.caseIds, reason: normalized.scope.reason, confirmedAt: now() } : undefined)
    const selected = cases.filter(item => plan.cases.some(entry => entry.caseId === item.id && entry.selected))
    const readiness = applyExecutionReview(assessExecutionReadiness(value.baseline, selected), '{"findings":[]}', selected.map(item => item.id))
    if (readiness.readiness !== 'ready') throw new ExecutionError('UNQUALIFIED')
    const at = now()
    const run: PreparedExecutionRun = { id: randomUUID(), ownerId: owner, version: 1, createdAt: at, updatedAt: at, input: normalized, phase: browser ? 'browser_login' : 'cloning',
      status: 'draft', packageFingerprint: planningDigest(value), ...(codingTaskId ? { codingTaskId } : {}), readiness, events: [],
      ...(config ? { environment: { id: config.id, name: config.name, components: config.components, revision: config.revision } } : {}),
      ...(browser ? { executionMode: 'environment' as const, browserEnvironment: {
        id: browser.id, name: browser.name, origin: browser.origin, revision: browser.revision,
        ...(browser.allowCrossOrigin === true ? { allowCrossOrigin: true } : {}),
      } } : {}),
      cases: plan.cases.map(entry => ({ caseId: entry.caseId, selected: entry.selected, blocking: entry.gatePolicy === 'blocking', status: entry.selected ? 'pending' : 'skipped' })), }
    try { await this.repo.create('execution', run, owner) } catch { throw new ExecutionError('STORAGE_FAILED') }
    return structuredClone(run)
  }

  async prepare(owner: number, id: string, _token?: string): Promise<void> {
    let run = await this.run(owner, id)
    const input = this.repositoryInput(run)
    this.idle(run)
    await this.packageFor(run)
    const key = this.key(id)
    const controller = new AbortController()
    if (active.has(key)) throw new ExecutionError('CONFLICT')
    active.set(key, controller)
    let partialWorkspace: string | undefined
    let preparationStage: 'clone' | 'commit' | 'workspace' = 'workspace'
    try {
      const cases = run.status === 'blocked' && !run.workspaceFingerprint && run.error
        ? run.cases.map(item => item.selected && item.status === 'blocked' && !item.result && !item.diagnostic && item.reason === run.error
          ? { ...item, status: 'pending' as const, reason: undefined }
          : item)
        : run.cases
      run = await this.replace(run, { status: 'preparing', phase: 'cloning', error: undefined, preparationFailure: undefined, cases,
        events: [...run.events, { at: now(), kind: 'info', stage: 'prepare', text: '开始准备目标仓库' }] })
      let workspace: string
      if (run.workspaceFingerprint) {
        workspace = await this.workspace(id)
        await this.unchanged(run, workspace)
      } else {
        workspace = await this.workspace(id, true)
        partialWorkspace = workspace
        preparationStage = 'clone'
        await this.clone(input.repository, workspace, input.branch, controller.signal)
        preparationStage = 'workspace'
        controller.signal.throwIfAborted()
        workspace = await this.workspace(id)
        preparationStage = 'commit'
        const actualCommit = await checkoutExecutionCommit(workspace, run.input.commit, controller.signal)
        preparationStage = 'workspace'
        run = await this.replace(run, { actualCommit, workspaceFingerprint: await this.snapshot(workspace), sourceFingerprint: await snapshotWorkspace(workspace, []), events: [...run.events, { at: now(), kind: 'info', stage: 'prepare', text: `已核对代码提交 ${actualCommit}` }] })
      }
      controller.signal.throwIfAborted()
      const available = await this.available(workspace)
      run = await this.replace(run, { ...this.prepared(run, available), installComplete: run.installComplete ?? (available ? true : undefined) })
    } catch (error) {
      if (!controller.signal.aborted) {
        let safe = new ExecutionError(error instanceof ExecutionError ? error.code : 'PREPARATION_FAILED')
        let failure: ExecutionPreparationFailure = preparationStage === 'clone' ? classifyCloneFailure(error) : preparationStage === 'commit' ? 'commit_unavailable' : 'workspace_failed'
        const current = await this.run(owner, id)
        if (partialWorkspace && !current.workspaceFingerprint && current.version === run.version && current.status !== 'cancelled') {
          try { await this.removeOwned(run.id) }
          catch (cleanupError) {
            if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOENT') {
              safe = new ExecutionError('SOURCE_CHANGED')
              failure = 'workspace_failed'
            }
          }
        }
        await this.failCurrent(run, safe, failure)
        throw safe
      }
    } finally { if (active.get(key) === controller) active.delete(key) }
  }

  async implement(owner: number, id: string, token: string): Promise<void> {
    let run = await this.run(owner, id)
    this.repositoryInput(run)
    this.idle(run)
    if (typeof token !== 'string' || !token.trim()) throw new ExecutionError('INVALID_INPUT')
    const value = await this.packageFor(run)
    const workspace = await this.workspace(id)
    await this.unchanged(run, workspace)
    const controller = new AbortController()
    const key = this.key(id)
    if (active.has(key)) throw new ExecutionError('CONFLICT')
    active.set(key, controller)
    try {
      run = await this.replace(run, { status: 'preparing', phase: 'implementing', error: undefined,
        events: [...run.events, { at: now(), kind: 'info', stage: 'implementation', text: 'Implementation generation started; read-only model, no execution.' }] })
      let progress = Promise.resolve()
      const selected = this.definitions(value).filter(testCase => run.cases.some(item => item.selected && item.caseId === testCase.id))
      const output = parseExecutionImplementation(JSON.stringify(await this.implementScripts({ modelId: value.modelId, cases: selected }, {
        workspace, token, signal: controller.signal,
        assertCurrent: async () => {
          controller.signal.throwIfAborted()
          const current = await this.run(owner, id)
          if (current.version !== run.version || current.status !== 'preparing') throw new AgentBoundaryError('AGENT_STALE')
          await this.packageFor(run)
          await this.unchanged(run, workspace)
        },
        onProgress: text => {
          progress = progress.then(async () => {
            controller.signal.throwIfAborted()
            const safe = /^(?:AI 轮次 \d{1,6} (?:开始|结束)|只读工具 view #\d{1,6} (?:开始|成功|失败))$/.test(text) ? text : 'Implementation model progress; read-only session active.'
            run = await this.replace(run, { events: [...run.events, { at: now(), kind: 'info', stage: 'implementation', ai: true, text: safe }] })
          }); return progress
        },
      })))
      await progress
      controller.signal.throwIfAborted()
      await this.packageFor(run)
      await this.unchanged(run, workspace)
      if (output.mappings.length !== selected.length || selected.some(testCase => !output.mappings.some(mapping => mapping.caseId === testCase.id))) throw new ExecutionError('INVALID_INPUT')
      const tracked = await execute('git', ['ls-files', '-z'], { cwd: workspace, env: planningEnvironment(), signal: controller.signal, maxBuffer: 32 * 1024 * 1024, windowsHide: true })
      const trackedPaths = new Set(tracked.stdout.split('\0').map(path => path.toLowerCase()))
      for (const file of output.files) {
        if (trackedPaths.has(file.path.toLowerCase()) || !await canWriteTestFile(workspace, file.path)) throw new ExecutionError('INVALID_INPUT')
      }
      const excluded = output.files.map(file => file.path)
      const beforeWrites = await snapshotWorkspace(workspace, excluded)
      run = await this.replace(run, { cases: this.resetCases(run), events: [...run.events, { at: now(), kind: 'info', stage: 'implementation', text: 'Implementation validated; all prior approvals and results reset before script writes.' }] })
      for (const file of output.files) {
        controller.signal.throwIfAborted()
        let directory = workspace
        for (const part of file.path.split('/').slice(0, -1)) {
          controller.signal.throwIfAborted()
          directory = join(directory, part)
          try { await mkdir(directory) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
          if ((await lstat(directory)).isSymbolicLink() || !inside(workspace, await realpath(directory))) throw new ExecutionError('SOURCE_CHANGED')
        }
        if (!await canWriteTestFile(workspace, file.path)) throw new ExecutionError('INVALID_INPUT')
        controller.signal.throwIfAborted()
        const handle = await open(join(workspace, file.path), 'wx', 0o600)
        try { controller.signal.throwIfAborted(); await handle.writeFile(file.content, 'utf8') } finally { await handle.close() }
      }
      controller.signal.throwIfAborted()
      const cases: ImplementedCase[] = this.resetCases(run).map(item => {
        const mapping = output.mappings.find(entry => entry.caseId === item.caseId)
        return { ...item, ...(mapping ? { implementation: { testFile: mapping.testFile, testTitle: mapping.testTitle, project: mapping.project } } : {}) }
      })
      if (beforeWrites !== await snapshotWorkspace(workspace, excluded)) throw new ExecutionError('SOURCE_CHANGED')
      for (const file of output.files) if (await sourceText(workspace, file.path) !== file.content) throw new ExecutionError('SOURCE_CHANGED')
      const next = { ...run, cases, workspaceFingerprint: await this.snapshot(workspace), sourceFingerprint: await snapshotWorkspace(workspace, []) }
      controller.signal.throwIfAborted()
      await this.replace(run, { ...this.prepared(next, await this.available(workspace)), workspaceFingerprint: next.workspaceFingerprint, sourceFingerprint: next.sourceFingerprint,
        events: [...run.events, { at: now(), kind: 'info', stage: 'implementation', text: 'Implementation source snapshot saved; explicit human approval required.' }] })
    } catch (error) {
      if (!controller.signal.aborted) {
        const safe = error instanceof ExecutionError ? error : new ExecutionError('PREPARATION_FAILED')
        await this.failCurrent(run, safe)
        throw safe
      }
    } finally { if (active.get(key) === controller) active.delete(key) }
  }

  async install(owner: number, id: string): Promise<void> {
    let run = await this.run(owner, id)
    this.repositoryInput(run)
    this.idle(run)
    await this.packageFor(run)
    const workspace = await this.workspace(id)
    const retry = run.phase === 'awaiting_installation' && run.installComplete === false && !run.cases.some(item => item.binding || item.result)
    if (retry) {
      if (!run.sourceFingerprint || run.sourceFingerprint !== await snapshotWorkspace(workspace, [])) throw new ExecutionError('SOURCE_CHANGED')
    } else await this.unchanged(run, workspace)
    const controller = new AbortController()
    const key = this.key(id)
    if (active.has(key)) throw new ExecutionError('CONFLICT')
    active.set(key, controller)
    try {
      const before = await snapshotWorkspace(workspace, [])
      run = await this.replace(run, { status: 'preparing', phase: 'installing', installComplete: false, sourceFingerprint: before, error: undefined, cases: this.resetCases(run),
        events: [...run.events, { at: now(), kind: 'info', stage: 'dependencies', text: `Explicit dependency installation started: @playwright/test@${playwrightVersion}; lifecycle scripts disabled.` }] })
      await this.assertUntrackedDependencies(workspace)
      if (retry) await this.removeOwned(id, 'node_modules')
      await this.installDependencies(workspace, controller.signal)
      controller.signal.throwIfAborted()
      await this.packageFor(run)
      if (before !== await snapshotWorkspace(workspace, [])) throw new ExecutionError('SOURCE_CHANGED')
      if (!await this.available(workspace)) throw new ExecutionError('PREPARATION_FAILED')
      const next = { ...run, installComplete: true, workspaceFingerprint: await this.snapshot(workspace) }
      controller.signal.throwIfAborted()
      await this.replace(run, { ...this.prepared(next, true), installComplete: true, workspaceFingerprint: next.workspaceFingerprint,
        events: [...run.events, { at: now(), kind: 'info', stage: 'dependencies', text: `Pinned toolchain ${playwrightVersion} snapshot saved; explicit human approval required.` }] })
    } catch (error) {
      if (!controller.signal.aborted) {
        let safe = error instanceof ExecutionError ? error : new ExecutionError('PREPARATION_FAILED')
        const current = await this.run(owner, id)
        if (run.phase === 'installing' && current.version === run.version && current.status !== 'cancelled') {
          try {
            if (run.sourceFingerprint !== await snapshotWorkspace(workspace, [])) throw new ExecutionError('SOURCE_CHANGED')
            await this.assertUntrackedDependencies(workspace)
            await this.removeOwned(id, 'node_modules')
            controller.signal.throwIfAborted()
            run = await this.replace(run, { workspaceFingerprint: await this.snapshot(workspace), installComplete: false, cases: this.resetCases(run) })
          } catch { safe = new ExecutionError('SOURCE_CHANGED') }
        }
        await this.failCurrent(run, safe)
        throw safe
      }
    } finally { if (active.get(key) === controller) active.delete(key) }
  }

  private resetCases(run: ExecutionRun): ImplementedCase[] {
    return run.cases.map(item => ({ ...item, binding: undefined, result: undefined, reason: undefined, status: item.selected ? 'pending' : 'skipped' }))
  }

  async binding(owner: number, id: string, caseId: string): Promise<{ manifest: AssertionManifest; testCase: SelfTestCase; binding: PlaywrightExecutionBinding | null; source?: string; implementation?: ExecutionImplementation }> {
    const run = await this.run(owner, id)
    this.repositoryInput(run)
    this.idle(run)
    const testCase = this.case(await this.packageFor(run), run, caseId)
    const workspace = await this.workspace(id)
    await this.unchanged(run, workspace)
    const item = run.cases.find(item => item.caseId === caseId)! as ImplementedCase
    const file = item.implementation?.testFile ?? item.binding?.testFile
    const source = file ? await sourceText(workspace, file) : undefined
    await this.unchanged(run, workspace)
    return { manifest: buildAssertionManifest(testCase), testCase, binding: structuredClone(item.binding ?? null), source, implementation: structuredClone(item.implementation) }
  }

  async approve(owner: number, id: string, caseId: string, body: unknown): Promise<PlaywrightExecutionBinding> {
    const run = await this.run(owner, id)
    this.repositoryInput(run)
    this.idle(run)
    const testCase = this.case(await this.packageFor(run), run, caseId)
    let approval: ReturnType<typeof parseExecutionBindingApproval>
    try { approval = parseExecutionBindingApproval(body, buildAssertionManifest(testCase)) } catch { throw new ExecutionError('INVALID_INPUT') }
    const workspace = await this.workspace(id)
    await this.unchanged(run, workspace)
    if (run.installComplete === false || !await this.available(workspace)) throw new ExecutionError('PREPARATION_FAILED')
    let testSourceFingerprint: string
    try { testSourceFingerprint = await sourceHash(workspace, approval.testFile) } catch (error) { throw error instanceof ExecutionError ? error : new ExecutionError('INVALID_INPUT') }
    await this.unchanged(run, workspace)
    if (await sourceHash(workspace, approval.testFile) !== testSourceFingerprint) throw new ExecutionError('SOURCE_CHANGED')
    const at = now()
    const binding: PlaywrightExecutionBinding = { version: 1, caseFingerprint: buildCaseExecutionFingerprint(testCase), designFingerprint: run.workspaceFingerprint!,
      testSourceFingerprint, testFile: approval.testFile, testTitle: approval.testTitle, project: approval.project, assertionIds: approval.assertionIds,
      approvedBy: String(owner), approvedAt: at, reviewedAt: at }
    const next = { ...run, cases: run.cases.map(item => item.caseId === caseId ? { ...item, binding, result: undefined, status: 'pending' as const } : item) }
    await this.replace(run, { ...this.prepared(next, await this.available(workspace)), events: [...run.events, { at: now(), kind: 'info', stage: 'approval', text: `已人工确认 ${caseId} 的完整断言绑定` }] })
    return structuredClone(binding)
  }

  private environmentFor(run: PreparedExecutionRun) {
    return this.environments().find(item => item.id === run.environment?.id && item.revision === run.environment?.revision && item.repository === run.input.repository && item.ownerIds.includes(run.ownerId))
  }

  private async inspectEnvironment(run: PreparedExecutionRun, workspace: string, signal: AbortSignal, browser: boolean) {
    const config = this.environmentFor(run)
    const at = now()
    if (!config) return { at, status: 'blocked', code: 'registry_changed' } as const
    if (browser) {
      try { await this.checkBrowser(workspace) } catch {
        signal.throwIfAborted()
        return { at, status: 'blocked', code: 'browser_unavailable' } as const
      }
    }
    signal.throwIfAborted()
    return this.preflight(config, { ...run.input.companionCommits, ...(run.actualCommit ? { [config.components[0]]: run.actualCommit } : {}) }, signal)
  }

  async checkEnvironment(owner: number, id: string): Promise<PreparedExecutionRun> {
    const run = await this.run(owner, id)
    this.repositoryInput(run)
    this.idle(run)
    if (!run.environment || !run.actualCommit) throw new ExecutionError('CONFLICT', '请先准备 QA 执行批次的代码工作区。')
    const key = this.key(id)
    if (active.has(key)) throw new ExecutionError('CONFLICT')
    const controller = new AbortController()
    active.set(key, controller)
    try {
      const workspace = await this.workspace(id)
      await this.unchanged(run, workspace)
      const environmentCheck = await this.inspectEnvironment(run, workspace, controller.signal, true)
      return await this.replace(run, { environmentCheck })
    } finally { if (active.get(key) === controller) active.delete(key) }
  }

  async start(owner: number, id: string, debug = false): Promise<void> {
    let run = await this.run(owner, id)
    this.repositoryInput(run)
    this.idle(run)
    if (run.environment && run.environmentCheck?.status !== 'ready'
      && !(debug && run.environmentCheck?.status === 'unverified')) return
    const value = await this.packageFor(run)
    const key = this.key(id)
    if (active.has(key)) throw new ExecutionError('CONFLICT')
    const controller = new AbortController()
    active.set(key, controller)
    try {
      if (run.environment) run = await this.replace(run, { status: 'preparing', environmentCheck: undefined })
      const workspace = await this.workspace(id)
      await this.unchanged(run, workspace)
      const preparation = this.prepared(run, await this.available(workspace))
      if (preparation.status !== 'ready') { await this.replace(run, preparation); return }
      const qa = run.environment ? this.environmentFor(run) : undefined
      if (run.environment) {
        const environmentCheck = await this.inspectEnvironment(run, workspace, controller.signal, true)
        controller.signal.throwIfAborted()
        if (!qa || environmentCheck.status === 'blocked' || (environmentCheck.status === 'unverified' && !debug)) {
          await this.replace(run, { status: 'ready', environmentCheck })
          return
        }
        run = await this.replace(run, { environmentCheck })
      }
      const executionMode = debug || run.input.previewUrl ? 'debug' : qa ? 'formal' : 'repository'
      run = await this.replace(run, { executionMode, status: 'running', phase: 'executing', error: undefined, events: [...run.events, { at: now(), kind: 'info', stage: 'execution', text: 'Approved Playwright execution started.' }] })
      for (const item of run.cases.filter(entry => entry.selected)) {
        controller.signal.throwIfAborted()
        await this.packageFor(run)
        await this.unchanged(run, workspace)
        const testCase = this.case(value, run, item.caseId)
        const binding = item.binding!
        await this.verifyBinding(run, workspace, testCase, binding)
        const startedAt = now()
        const result = await this.runner({ workspace, testCase: structuredClone(testCase), binding: structuredClone(binding), designFingerprint: run.workspaceFingerprint!,
          signal: controller.signal, toolchainFingerprint: await dependencyFingerprint(workspace), qaEnvironment: qa, env: run.input.previewUrl ? { CODEFLOW_BASE_URL: run.input.previewUrl } : {} })
        controller.signal.throwIfAborted()
        await this.unchanged(run, workspace)
        await this.verifyBinding(run, workspace, testCase, binding)
        await this.packageFor(run)
        const verified = this.result(testCase, binding, result, startedAt)
        const diagnostic = verified.status === 'blocked' ? 'environment' : verified.status === 'incomplete' ? 'evidence'
          : verified.assertions.some(assertion => assertion.status === 'failed') ? 'assertion' : verified.status === 'failed' ? 'script_or_fixture' : undefined
        run = await this.replace(run, { cases: run.cases.map(entry => entry.caseId === item.caseId ? { ...entry, status: verified.status, result: verified, reason: verified.reason, diagnostic } : entry), events: [...run.events, { at: now(), kind: verified.status === 'passed' ? 'info' : 'warning', stage: 'execution', text: `${item.caseId} · ${verified.status}` }] })
      }
      const blocking = run.cases.filter(item => item.selected && item.blocking)
      const status = blocking.length && blocking.every(item => item.status === 'passed') ? 'passed'
        : blocking.some(item => item.status === 'failed') ? 'failed'
        : blocking.some(item => item.status === 'blocked') ? 'blocked' : 'incomplete'
      if (qa && executionMode === 'formal') {
        const finalCheck = await this.inspectEnvironment(run, workspace, controller.signal, false)
        if (finalCheck.status !== 'ready' || finalCheck.deploymentId !== run.environmentCheck?.deploymentId) {
          await this.replace(run, { status: 'blocked', phase: 'finished', environmentEndCheck: finalCheck.status === 'ready' ? { ...finalCheck, status: 'blocked', code: 'version_mismatch' } : finalCheck })
          return
        }
      }
      await this.replace(run, { status: executionMode === 'debug' && status === 'passed' ? 'incomplete' : status, phase: 'finished' })
    } catch (error) {
      if (!controller.signal.aborted) await this.failCurrent(run, error instanceof ExecutionError ? error : new ExecutionError('PREPARATION_FAILED'))
    } finally { if (active.get(key) === controller) active.delete(key) }
  }

  browserSessionOpen(run: ExecutionRun): boolean {
    return !!run.browserEnvironment && !!this.browserSessions.get(this.key(run.id), run.browserEnvironment.revision)
  }

  async browserSession(owner: number, id: string, operation: 'open' | 'check' | 'close', version: number): Promise<PreparedExecutionRun> {
    const run = await this.run(owner, id)
    if (run.input.targetMode !== 'browser' || run.version !== version) throw new ExecutionError('CONFLICT')
    if (operation === 'close' && run.phase === 'finished') {
      await this.browserSessions.close(this.key(id))
      return run
    }
    this.idleBrowser(run)
    const key = this.key(id)
    const controller = new AbortController()
    active.set(key, controller)
    try {
      let check: BrowserCheckResult
      if (operation === 'close') {
        await this.browserSessions.close(key)
        check = { code: 'session_closed' }
      } else {
        await this.packageFor(run)
        const config = await this.browserConfig(run)
        if (!config) {
          await this.browserSessions.close(key)
          check = { code: 'environment_changed' }
        } else if (operation === 'open') {
          check = await this.browserSessions.open(key, config, controller.signal)
        } else {
          check = await this.browserSessions.get(key, config.revision)?.check() ?? { code: 'session_closed' }
        }
        if (check.code === 'origin_blocked') await this.browserSessions.close(key)
      }
      controller.signal.throwIfAborted()
      return await this.replace(run, this.browserReadiness(run, check))
    } catch (error) {
      if (error instanceof BrowserSessionBusy) throw new ExecutionError('BROWSER_BUSY')
      if (controller.signal.aborted) throw new ExecutionError('CONFLICT')
      if (operation === 'open') await this.browserSessions.close(key)
      throw error
    } finally { if (active.get(key) === controller) active.delete(key) }
  }

  async generateBrowserSourcePlans(owner: number, id: string, body: unknown): Promise<PreparedExecutionRun> {
    const run = await this.run(owner, id)
    this.idleBrowser(run)
    if (!plainObject(body) || !Object.hasOwn(body, 'source') || !Object.hasOwn(body, 'version') || Object.keys(body).length !== 2
      || typeof body.version !== 'number' || !Number.isSafeInteger(body.version) || body.version < 1) throw new ExecutionError('BROWSER_SOURCE_INVALID')
    if (run.version !== body.version || !run.cases.some(browserSourcePending)) throw new ExecutionError('CONFLICT')
    let input: BrowserSourceInput
    try { input = validateRemoteCodeInput(body.source) } catch { throw new ExecutionError('BROWSER_SOURCE_INVALID') }
    const key = this.key(id)
    const controller = new AbortController()
    active.set(key, controller)
    try {
      const config = await this.browserConfig(run)
      if (!config) throw new ExecutionError('BROWSER_TARGET_CHANGED')
      const definitions = new Map(this.definitions(await this.packageFor(run)).map(item => [item.id, item]))
      const casesToGenerate = new Map(run.cases.filter(browserSourcePending).map(item => [item.caseId, definitions.get(item.caseId)]))
      if ([...casesToGenerate.values()].some(item => !item)) throw new ExecutionError('SOURCE_CHANGED')
      let candidates: PreparedExecutionRun['cases']
      let commit: string
      try {
        const source = await this.readBrowserSource(input, controller.signal)
        controller.signal.throwIfAborted()
        if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(source.commit)) throw new ExecutionError('BROWSER_SOURCE_FAILED')
        commit = source.commit
        const index = indexBrowserSource(source.files)
        candidates = run.cases.map(item => {
          const definition = casesToGenerate.get(item.caseId)
          return definition ? { ...item, browserCandidate: compileBrowserSourcePlan(definition, index, config) } : item
        })
      } catch (error) {
        if (controller.signal.aborted) throw new ExecutionError('CONFLICT')
        throw new ExecutionError('BROWSER_SOURCE_FAILED', error instanceof RemoteCodeError ? error.message : messages.BROWSER_SOURCE_FAILED)
      }
      if (!await this.browserConfig(run)) throw new ExecutionError('BROWSER_TARGET_CHANGED')
      await this.packageFor(run)
      if (controller.signal.aborted) throw new ExecutionError('CONFLICT')
      const generatedAt = now()
      const matched = candidates.filter(item => item.browserCandidate && 'plan' in item.browserCandidate).length
      return await this.replace(run, { browserSource: { ...input, commit, generatedAt }, cases: candidates,
        events: [...run.events, { at: generatedAt, kind: 'info', stage: 'implementation', text: `已从前端源码生成 ${matched} 条候选，${casesToGenerate.size - matched} 条待人工处理；未批准或执行。` }] })
    } finally { if (active.get(key) === controller) active.delete(key) }
  }

  async approveBrowserSourcePlans(owner: number, id: string, body: unknown): Promise<PreparedExecutionRun> {
    const run = await this.run(owner, id)
    this.idleBrowser(run)
    if (!plainObject(body) || Object.keys(body).length !== 3 || body.confirm !== true
      || typeof body.version !== 'number' || !Number.isSafeInteger(body.version) || body.version < 1
      || !Array.isArray(body.caseIds) || !body.caseIds.length || body.caseIds.length > run.cases.length
      || body.caseIds.some(caseId => typeof caseId !== 'string') || new Set(body.caseIds).size !== body.caseIds.length) throw new ExecutionError('BROWSER_APPROVAL_INVALID')
    if (run.version !== body.version || !run.browserSource) throw new ExecutionError('CONFLICT')
    const config = await this.browserConfig(run)
    if (!config) throw new ExecutionError('BROWSER_TARGET_CHANGED')
    const definitions = new Map(this.definitions(await this.packageFor(run)).map(item => [item.id, item]))
    this.idleBrowser(run)
    if (run.browserCheck?.code !== 'ready' || !this.browserSessionOpen(run)) throw new ExecutionError('BROWSER_NOT_READY')
    const approvedAt = now()
    const { repository, branch, directory, commit } = run.browserSource
    const source: BrowserSourceRevision = { repository, ...(branch ? { branch } : {}), ...(directory ? { directory } : {}), commit }
    const toApprove = new Set(body.caseIds)
    const cases = run.cases.map(item => {
      if (!toApprove.delete(item.caseId)) return item
      const candidate = item.browserCandidate, definition = definitions.get(item.caseId)
      if (!browserSourcePending(item) || !candidate || !('plan' in candidate) || !definition) throw new ExecutionError('BROWSER_APPROVAL_INVALID')
      try {
        const approval = parseBrowserApproval({ version: run.version, confirm: true, plan: candidate.plan },
          buildAssertionManifest(definition).assertions.map(assertion => assertion.id), config)
        if ('plan' in approval) {
          const browserBinding: BrowserCaseBinding = { ...approval.plan, version: 1, caseFingerprint: buildCaseExecutionFingerprint(definition),
            approvedBy: String(owner), approvedAt, source }
          return { ...item, browserBinding, browserCandidate: undefined }
        }
      } catch { throw new ExecutionError('BROWSER_APPROVAL_INVALID') }
      throw new ExecutionError('BROWSER_APPROVAL_INVALID')
    })
    if (toApprove.size) throw new ExecutionError('BROWSER_APPROVAL_INVALID')
    const ready = this.browserCasesReady({ ...run, cases })
    return this.replace(run, { status: ready ? 'ready' : 'blocked', phase: ready ? 'ready' : 'browser_review', cases,
      events: [...run.events, { at: approvedAt, kind: 'info', stage: 'approval', text: `已批量确认 ${body.caseIds.length} 条源码候选；未启动执行。` }] })
  }

  async approveBrowserCase(owner: number, id: string, caseId: string, body: unknown): Promise<PreparedExecutionRun> {
    const run = await this.run(owner, id)
    this.idleBrowser(run)
    const config = await this.browserConfig(run)
    if (!config) throw new ExecutionError('BROWSER_TARGET_CHANGED')
    if (run.browserCheck?.code !== 'ready' || !this.browserSessionOpen(run)) throw new ExecutionError('BROWSER_NOT_READY')
    const definition = this.case(await this.packageFor(run), run, caseId)
    const item = run.cases.find(entry => entry.caseId === caseId)!
    if (item.browserResult) throw new ExecutionError('CONFLICT')
    let approval: ReturnType<typeof parseBrowserApproval>
    try { approval = parseBrowserApproval(body, buildAssertionManifest(definition).assertions.map(item => item.id), config) }
    catch { throw new ExecutionError('BROWSER_APPROVAL_INVALID') }
    if (run.version !== approval.version) throw new ExecutionError('CONFLICT')
    const browserBinding: BrowserCaseBinding | undefined = 'plan' in approval
      ? { ...approval.plan, version: 1, caseFingerprint: buildCaseExecutionFingerprint(definition), approvedBy: String(owner), approvedAt: now() } : undefined
    const browserBlockReason = 'blocked' in approval ? approval.blocked : undefined
    this.idleBrowser(run)
    const cases = run.cases.map(entry => entry.caseId === caseId
      ? { ...entry, browserBinding, browserBlockReason, browserCandidate: undefined, status: browserBlockReason ? 'blocked' as const : 'pending' as const } : entry)
    const ready = this.browserCasesReady({ ...run, cases })
    return this.replace(run, { status: ready ? 'ready' : 'blocked', phase: ready ? 'ready' : 'browser_review', cases,
      events: [...run.events, { at: now(), kind: 'info', stage: 'approval', text: browserBinding ? `${caseId} · 已确认页面操作和断言` : `${caseId} · 已标记未执行` }] })
  }

  async startBrowser(owner: number, id: string, version: number): Promise<PreparedExecutionRun> {
    const run = await this.run(owner, id)
    this.idleBrowser(run)
    if (run.version !== version) throw new ExecutionError('CONFLICT')
    const config = await this.browserConfig(run)
    if (!config) throw new ExecutionError('BROWSER_TARGET_CHANGED')
    const key = this.key(id)
    const browser = this.browserSessions.get(key, config.revision)
    if (!browser || run.status !== 'ready' || run.browserCheck?.code !== 'ready' || !this.browserCasesReady(run)) throw new ExecutionError('BROWSER_NOT_READY')
    const value = await this.packageFor(run)
    for (const item of run.cases.filter(entry => entry.selected && entry.status === 'pending')) this.verifyBrowserBinding(run, this.case(value, run, item.caseId), item.browserBinding, config)
    this.idleBrowser(run)
    const controller = new AbortController()
    active.set(key, controller)
    try {
      const started = await this.replace(run, { status: 'running', phase: 'executing', error: undefined,
        events: [...run.events, { at: now(), kind: 'info', stage: 'execution', text: '开始测试环境验收 · 版本未核验' }] })
      void this.runBrowserBatch(started, browser, config, controller.signal).catch(() => {
        console.error('[testing] Browser batch state could not be saved.')
      }).finally(() => { if (active.get(key) === controller) active.delete(key) })
      return started
    } catch (error) {
      if (active.get(key) === controller) active.delete(key)
      throw error
    }
  }

  private async runBrowserBatch(run: PreparedExecutionRun, browser: TestBrowser, config: BrowserEnvironment, signal: AbortSignal) {
    const key = this.key(run.id)
    let keepBrowser = false
    const pause = async (check: BrowserCheckResult, cases = run.cases) => {
      const { code } = check
      signal.throwIfAborted()
      await this.replace(run, { ...this.browserReadiness({ ...run, cases }, check), cases,
        events: [...run.events, { at: now(), kind: 'warning', stage: 'execution', text: `环境执行已暂停：${code}` }] })
      keepBrowser = code === 'login_required' || code === 'login_unverified' || code === 'access_denied' || code === 'static_resources_blocked' || code === 'outside_environment'
    }
    try {
      signal.throwIfAborted()
      if (!await this.browserConfig(run)) { await pause({ code: 'environment_changed' }); return }
      const checked = await browser.check()
      signal.throwIfAborted()
      if (checked.code !== 'ready') { await pause(checked); return }
      for (const item of run.cases.filter(entry => entry.selected && entry.status === 'pending')) {
        signal.throwIfAborted()
        if (!await this.browserConfig(run)) { await pause({ code: 'environment_changed' }); return }
        if (!browser.isOpen()) { await pause({ code: 'session_closed' }); return }
        const definition = this.case(await this.packageFor(run), run, item.caseId)
        const binding = this.verifyBrowserBinding(run, definition, item.browserBinding, config)
        signal.throwIfAborted()
        const startedAt = now()
        const outcome = await browser.run(binding)
        signal.throwIfAborted()
        const valid = outcome.assertions.length === binding.assertions.length && outcome.assertions.every((row, index) => row.id === binding.assertions[index].id && ['passed', 'failed', 'missing'].includes(row.status))
          && (outcome.status !== 'passed' || outcome.code === 'verified' && outcome.assertions.every(row => row.status === 'passed'))
        const result: BrowserCaseResult = { version: 1, runner: 'browser-session', caseFingerprint: binding.caseFingerprint, startedAt, finishedAt: now(),
          ...(valid ? outcome : { code: 'action_failed', status: 'incomplete', completedActions: 0, assertions: binding.assertions.map(({ id }) => ({ id, status: 'missing' as const })) }) }
        const cases = run.cases.map(entry => entry.caseId === item.caseId ? { ...entry, status: result.status, browserResult: result } : entry)
        const code = result.code
        if (code === 'login_required' || code === 'session_closed' || code === 'origin_blocked' || code === 'static_resources_blocked' || code === 'outside_environment') {
          if (cases.some(entry => entry.selected && entry.status === 'pending')) { await pause({ code, staticIssues: result.staticIssues }, cases); return }
        }
        run = await this.replace(run, { cases,
          events: [...run.events, { at: now(), kind: result.status === 'passed' ? 'info' : 'warning', stage: 'execution', text: `${item.caseId} · ${result.status}` }] })
      }
      const selected = run.cases.filter(item => item.selected)
      const status = selected.every(item => item.status === 'passed') ? 'passed'
        : selected.some(item => item.status === 'failed') ? 'failed' : selected.some(item => item.status === 'blocked') ? 'blocked' : 'incomplete'
      await this.replace(run, { status, phase: 'finished' })
    } catch (error) {
      if (!signal.aborted) await this.replace(run, { status: 'blocked', phase: 'finished',
        error: error instanceof ExecutionError && error.code === 'SOURCE_CHANGED' ? '用例来源或断言映射已变化，未继续执行。' : '测试浏览器执行中断，未完成的用例没有通过证据。' })
    } finally { if (!keepBrowser) await this.browserSessions.close(key) }
  }

  private async browserConfig(run: ExecutionRun): Promise<BrowserEnvironment | undefined> {
    if (!run.browserEnvironment) return undefined
    const { config, managed } = await this.browserTargetsForOwner(run.ownerId)
    return [...config, ...managed].find(entry => entry.id === run.browserEnvironment?.id && entry.revision === run.browserEnvironment?.revision && entry.ownerIds.includes(run.ownerId))
  }

  private idleBrowser(run: ExecutionRun) {
    if (run.input.targetMode !== 'browser' || run.phase === 'finished') throw new ExecutionError('CONFLICT')
    this.idle(run)
  }

  private browserCasesReady(run: ExecutionRun) {
    const selected = run.cases.filter(item => item.selected)
    return selected.some(item => item.status === 'pending' && item.browserBinding)
      && selected.every(item => item.browserBinding || item.browserBlockReason || item.browserResult)
  }

  private browserReadiness(run: ExecutionRun, { code, staticIssues, marker }: BrowserCheckResult): ExecutionPatch {
    const ready = code === 'ready' && this.browserCasesReady(run)
    return { status: ready ? 'ready' : 'blocked', phase: ready ? 'ready' : code === 'ready' ? 'browser_review' : 'browser_login',
      browserCheck: { at: now(), code, ...(code === 'static_resources_blocked' && staticIssues?.length ? { staticIssues } : {}),
        ...(marker && (code === 'ready' || code === 'login_unverified') ? { marker } : {}) }, error: undefined }
  }

  private verifyBrowserBinding(run: ExecutionRun, definition: SelfTestCase, binding: BrowserCaseBinding | undefined, config: BrowserEnvironment): BrowserCaseBinding {
    if (!binding || binding.version !== 1 || binding.approvedBy !== String(run.ownerId) || !Number.isFinite(Date.parse(binding.approvedAt))
      || binding.caseFingerprint !== buildCaseExecutionFingerprint(definition)) throw new ExecutionError('SOURCE_CHANGED')
    const { path, actions, assertions } = binding
    try { parseBrowserApproval({ version: run.version, confirm: true, plan: { path, actions, assertions } }, buildAssertionManifest(definition).assertions.map(item => item.id), config) }
    catch { throw new ExecutionError('SOURCE_CHANGED') }
    return binding
  }

  async cancel(owner: number, id: string): Promise<ExecutionRun> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const run = await this.run(owner, id)
      if (run.status === 'cancelled') return run
      const browser = run.input.targetMode === 'browser'
      if (terminal(run) || browser && run.phase === 'finished') throw new ExecutionError('CONFLICT')
      try {
        const cancelled = await this.replace(run, { status: 'cancelled', phase: 'finished', cases: run.cases.map(item => item.selected && (item.status === 'pending' || !browser && item.status === 'blocked') ? { ...item, status: 'cancelled', reason: 'Execution cancelled.' } : item) })
        active.get(this.key(id))?.abort()
        if (browser) await this.browserSessions.close(this.key(id))
        return cancelled
      } catch (error) { if (!(error instanceof ExecutionError) || error.code !== 'CONFLICT' || attempt === 3) throw error }
    }
    throw new ExecutionError('CONFLICT')
  }

  async report(owner: number, id: string): Promise<ExecutionReport> {
    const run = await this.run(owner, id)
    return structuredClone({ schemaVersion: 1, run, casePackage: await this.packageFor(run), scope: run.input.scope,
      ...(run.input.targetMode === 'browser' ? { versionVerified: false } : {}) })
  }

  private identity(owner: number, id: string): void {
    if (!Number.isSafeInteger(owner) || owner <= 0 || typeof id !== 'string' || !uuid.test(id)) throw new ExecutionError('NOT_FOUND')
  }

  private async run(owner: number, id: string): Promise<PreparedExecutionRun> {
    this.identity(owner, id)
    let run: ExecutionRun | undefined
    try { run = await this.repo.get('execution', id, owner) } catch { throw new ExecutionError('STORAGE_FAILED') }
    if (!run || run.ownerId !== owner || run.id !== id) throw new ExecutionError('NOT_FOUND')
    return structuredClone(run)
  }

  private async package(owner: number, id: string): Promise<CasePackage> {
    this.identity(owner, id)
    let value: CasePackage | undefined
    try {
      value = await this.repo.get('package', id, owner)
      if (!value) throw new ExecutionError('NOT_FOUND')
      this.identity(owner, value.projectId)
      const project = await this.repo.get('project', value.projectId, owner)
      if (!project || project.ownerId !== owner || project.id !== value.projectId || !project.caseSetIds.includes(id)) throw new ExecutionError('NOT_FOUND')
    } catch (error) { throw error instanceof ExecutionError ? error : new ExecutionError('STORAGE_FAILED') }
    try {
      if (value.schemaVersion !== 1 || value.id !== id || !hash.test(value.sourceFingerprint) || value.rulesVersion !== planningRulesVersion
        || value.definitionFingerprint !== planningDigest({ baseline: value.baseline, cases: value.cases })
        || value.assessment.inputFingerprint !== packageInputFingerprint(value)
        || !Number.isFinite(Date.parse(value.assessment.checkedAt)) || Date.parse(value.assessment.checkedAt) > Date.now()) throw new Error('Invalid package')
      validatePackageScope(value)
      const qualified = qualifiedPlanning(value)
      if (planningDigest({ baseline: qualified.baseline, cases: qualified.cases }) !== value.definitionFingerprint) throw new Error('Invalid definitions')
    } catch { throw new ExecutionError('UNQUALIFIED') }
    return structuredClone(value)
  }

  private async packageFor(run: ExecutionRun): Promise<CasePackage> {
    const value = await this.package(run.ownerId, run.input.caseSetId)
    if (planningDigest(value) !== run.packageFingerprint) throw new ExecutionError('SOURCE_CHANGED')
    return value
  }

  private definitions(value: CasePackage): SelfTestCase[] { return value.cases.map(item => ({ ...structuredClone(item), status: 'pending' })) }

  private case(value: CasePackage, run: ExecutionRun, id: string): SelfTestCase {
    const item = this.definitions(value).find(entry => entry.id === id)
    if (!item || !run.cases.some(entry => entry.caseId === id && entry.selected)) throw new ExecutionError('NOT_FOUND')
    return item
  }

  private input(input: ExecutionInput, value: CasePackage): ExecutionInput {
    if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 200
      || !input.scope || !['default', 'custom'].includes(input.scope.mode) || !Array.isArray(input.scope.caseIds) || input.scope.caseIds.length > 1000
      || new Set(input.scope.caseIds).size !== input.scope.caseIds.length || input.scope.caseIds.some(id => typeof id !== 'string' || !value.cases.some(item => item.id === id))
      || typeof input.scope.reason !== 'string' || input.scope.reason.length > 2000) throw new ExecutionError('INVALID_INPUT')
    const ids = [...input.scope.caseIds]
    if (value.scope && (input.scope.mode !== 'custom' || planningDigest([...ids].sort()) !== planningDigest(value.scope.caseIds) || input.scope.reason.trim() !== value.scope.reason)) throw new ExecutionError('INVALID_INPUT')
    if (input.scope.mode === 'custom') {
      if (!ids.length || !input.scope.reason.trim()) throw new ExecutionError('INVALID_INPUT')
    } else {
      const required = createExecutionPlan(value.baseline, this.definitions(value)).cases.filter(item => item.selected).map(item => item.caseId)
      if (ids.length && required.some(id => !ids.includes(id))) throw new ExecutionError('INVALID_INPUT')
      if (!ids.length) ids.push(...required)
    }
    if (!ids.length) throw new ExecutionError('INVALID_INPUT')
    const common = { title: input.title.trim(), caseSetId: value.id, scope: { mode: input.scope.mode, caseIds: ids, reason: input.scope.reason.trim() } }
    if (input.targetMode === 'browser') {
      if (typeof input.browserEnvironmentId !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(input.browserEnvironmentId)
        || Object.keys(input).some(key => !['targetMode', 'title', 'caseSetId', 'browserEnvironmentId', 'scope'].includes(key))
        || Object.keys(input.scope).some(key => !['mode', 'caseIds', 'reason'].includes(key))) throw new ExecutionError('INVALID_INPUT')
      return { ...common, targetMode: 'browser', browserEnvironmentId: input.browserEnvironmentId }
    }
    if (input.targetMode !== undefined && input.targetMode !== 'repository' || input.browserEnvironmentId !== undefined || typeof input.repository !== 'string') throw new ExecutionError('INVALID_INPUT')
    let repository: string
    try { repository = validateRepository(input.repository) } catch { throw new ExecutionError('INVALID_INPUT') }
    const branch = input.branch
    if (input.commit !== undefined && (typeof input.commit !== 'string' || !/^[a-f0-9]{40}$/i.test(input.commit))) throw new ExecutionError('INVALID_INPUT')
    if (branch !== undefined && (typeof branch !== 'string' || !/^[a-z0-9][a-z0-9_./-]{0,199}$/i.test(branch) || /\.\.|\/\/|\.lock(?:\/|$)/i.test(branch) || /[/.]$/.test(branch))) throw new ExecutionError('INVALID_INPUT')
    if (input.previewUrl !== undefined) {
      try {
        const url = new URL(input.previewUrl)
        if (typeof input.previewUrl !== 'string' || url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password || url.hash || url.search || /[\p{Cc}]/u.test(input.previewUrl)) throw new Error('Unsafe preview')
      } catch { throw new ExecutionError('INVALID_INPUT', 'Preview URL must use local HTTP (localhost, 127.0.0.1 or [::1]) without credentials, query or fragment; HTTPS is not supported.') }
    }
    if (input.environmentId !== undefined && (typeof input.environmentId !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(input.environmentId))) throw new ExecutionError('INVALID_INPUT')
    const companions = input.companionCommits
    if (companions !== undefined && (!input.environmentId || !companions || typeof companions !== 'object' || Array.isArray(companions)
      || Object.keys(companions).length > 7 || Object.entries(companions).some(([key, value]) => !/^[a-z][a-z0-9-]{0,39}$/.test(key) || typeof value !== 'string' || !/^[a-f0-9]{40}$/i.test(value)))) throw new ExecutionError('INVALID_INPUT')
    return structuredClone({ ...common, repository, ...(branch ? { branch } : {}), ...(input.commit ? { commit: input.commit.toLowerCase() } : {}), ...(input.previewUrl ? { previewUrl: input.previewUrl } : {}), ...(input.environmentId ? { environmentId: input.environmentId, companionCommits: Object.fromEntries(Object.entries(companions ?? {}).map(([key, value]) => [key, value.toLowerCase()])) } : {}) })
  }

  private repositoryInput(run: ExecutionRun): RepositoryExecutionInput {
    if (run.input.targetMode === 'browser') throw new ExecutionError('CONFLICT')
    return run.input
  }

  private key(id: string): string { return `${resolve(this.root).toLowerCase()}:${id}` }

  private idle(run: ExecutionRun): void {
    if (terminal(run) || run.events.some(event => event.text === 'Approved Playwright execution started.') || ['running', 'preparing'].includes(run.status) || active.has(this.key(run.id))) throw new ExecutionError('CONFLICT')
  }

  private async replace(run: ExecutionRun, patch: ExecutionPatch): Promise<PreparedExecutionRun> {
    const next: PreparedExecutionRun = JSON.parse(JSON.stringify({ ...run, ...patch, version: run.version + 1, updatedAt: now(), events: (patch.events ?? run.events).slice(-200) }))
    try { await this.repo.replace('execution', next, run.version, run.ownerId) }
    catch { const current = await this.run(run.ownerId, run.id); throw new ExecutionError(current.version !== run.version ? 'CONFLICT' : 'STORAGE_FAILED') }
    return next
  }

  private async workspace(id: string, fresh = false): Promise<string> {
    const root = await realpath(this.root)
    let directory = root
    for (const part of ['testing', 'executions', id, ...(fresh ? [] : ['workspace'])]) {
      directory = join(directory, part)
      if (fresh) await mkdir(directory, { recursive: true })
      if ((await lstat(directory)).isSymbolicLink() || !inside(root, await realpath(directory))) throw new ExecutionError('SOURCE_CHANGED')
    }
    if (!fresh) return directory
    const workspace = join(directory, 'workspace')
    try { await lstat(workspace); throw new ExecutionError('CONFLICT') }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    return workspace
  }

  private async unchanged(run: ExecutionRun, workspace: string): Promise<void> {
    if (!run.workspaceFingerprint || await this.snapshot(workspace) !== run.workspaceFingerprint) throw new ExecutionError('SOURCE_CHANGED')
  }

  private async assertUntrackedDependencies(workspace: string): Promise<void> {
    const git = await lstat(join(workspace, '.git'))
    if (!git.isDirectory() || git.isSymbolicLink()) throw new ExecutionError('SOURCE_CHANGED')
    const tracked = await execute('git', ['ls-files', '-z'], { cwd: workspace, env: planningEnvironment(), maxBuffer: 32 * 1024 * 1024, windowsHide: true })
    if (tracked.stdout.split('\0').some(file => /^node_modules(?:\/|$)/i.test(file))) throw new ExecutionError('SOURCE_CHANGED')
  }

  private async removeOwned(id: string, dependency?: 'node_modules'): Promise<void> {
    const workspace = await this.workspace(id)
    const target = dependency ? join(workspace, dependency) : workspace
    const check = async (directory: string): Promise<void> => {
      const info = await lstat(directory)
      if (info.isSymbolicLink() || !inside(workspace, await realpath(directory))) throw new ExecutionError('SOURCE_CHANGED')
      if (info.isDirectory()) for (const entry of await readdir(directory)) await check(join(directory, entry))
      else if (!info.isFile()) throw new ExecutionError('SOURCE_CHANGED')
    }
    try { await check(target) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
    if (workspace !== await this.workspace(id)) throw new ExecutionError('SOURCE_CHANGED')
    await rm(target, { recursive: true, force: true })
  }

  private async available(workspace: string): Promise<boolean> {
    try {
      const local = join(workspace, 'node_modules', '@playwright', 'test')
      if (!(await lstat(join(local, 'package.json'))).isFile() || (await lstat(local)).isSymbolicLink()) return false
      const metadata = JSON.parse(await sourceText(workspace, 'node_modules/@playwright/test/package.json')) as { name?: string; version?: string }
      if (metadata.name !== '@playwright/test' || metadata.version !== playwrightVersion) return false
      const cli = createRequire(join(workspace, 'package.json')).resolve('@playwright/test/cli')
      return inside(await realpath(join(workspace, 'node_modules')), await realpath(cli))
    } catch { return false }
  }

  private prepared(run: PreparedExecutionRun, available: boolean): ExecutionPatch {
    available = available && run.installComplete !== false
    const complete = run.cases.filter(item => item.selected).every(item => !!item.binding)
    const implemented = run.cases.filter(item => item.selected).every(item => !!(item as ImplementedCase).implementation || !!item.binding)
    return { status: available && complete ? 'ready' : 'blocked', phase: available && complete ? 'ready' : run.installComplete === false ? 'awaiting_installation' : !implemented ? 'awaiting_implementation' : !available ? 'awaiting_installation' : 'awaiting_approval',
      error: available ? undefined : `Local @playwright/test@${playwrightVersion} required; explicitly confirm installation. No automatic installation.`,
      cases: run.cases.map(item => item.selected ? { ...item, status: item.binding && available ? 'pending' : 'blocked', reason: !item.binding
        ? (item as ImplementedCase).implementation ? 'Script generated; human execution binding approval required.' : 'Script implementation or manual binding required.'
        : !available ? 'Pinned local Playwright runner unavailable.' : undefined } : item) }
  }

  private async verifyBinding(run: ExecutionRun, workspace: string, testCase: SelfTestCase, binding: PlaywrightExecutionBinding): Promise<void> {
    if (!binding || binding.caseFingerprint !== buildCaseExecutionFingerprint(testCase) || binding.designFingerprint !== run.workspaceFingerprint
      || binding.approvedBy !== String(run.ownerId) || !Number.isFinite(Date.parse(binding.approvedAt)) || binding.approvedAt !== binding.reviewedAt
      || JSON.stringify(binding.assertionIds) !== JSON.stringify(buildAssertionManifest(testCase).assertions.map(item => item.id))
      || await sourceHash(workspace, binding.testFile) !== binding.testSourceFingerprint) throw new ExecutionError('SOURCE_CHANGED')
  }

  private result(testCase: SelfTestCase, binding: PlaywrightExecutionBinding, result: TestExecutionResult, startedAt: string): TestExecutionResult {
    const valid = result?.version === 1 && result.runner === 'playwright-test' && result.caseId === testCase.id && result.caseFingerprint === binding.caseFingerprint
      && ['passed', 'failed', 'incomplete', 'blocked'].includes(result.status) && Array.isArray(result.assertions)
      && JSON.stringify(result.assertions.map(item => item.id)) === JSON.stringify(binding.assertionIds)
      && result.assertions.every(item => ['passed', 'failed', 'missing'].includes(item.status) && Number.isSafeInteger(item.expectCount) && item.expectCount >= 0)
      && (result.status !== 'passed' || result.assertions.length > 0 && result.assertions.every(item => item.status === 'passed' && item.expectCount > 0))
    return { version: 1, runner: 'playwright-test', caseId: testCase.id, caseFingerprint: binding.caseFingerprint,
      status: valid ? result.status : 'incomplete', reason: valid ? `Playwright execution ${result.status}.` : 'Invalid or incomplete runner evidence.',
      assertions: valid ? structuredClone(result.assertions) : binding.assertionIds.map(id => ({ id, status: 'missing', expectCount: 0 })), startedAt, finishedAt: now() }
  }

  private async failCurrent(run: ExecutionRun, error: ExecutionError, preparationFailure?: ExecutionPreparationFailure): Promise<void> {
    const current = await this.run(run.ownerId, run.id)
    if (current.version !== run.version || current.status === 'cancelled') return
    const preparationBlocked = current.phase === 'cloning' && !current.workspaceFingerprint
    const phase = current.phase === 'installing' ? 'awaiting_installation'
      : current.phase === 'implementing' || (current.phase === 'cloning' && !preparationBlocked) ? 'awaiting_implementation' : current.phase
    await this.replace(current, { status: 'blocked', phase, error: error.message,
      ...(preparationBlocked ? { preparationFailure } : {
        cases: current.cases.map(item => item.selected && item.status !== 'passed' ? { ...item, status: 'blocked', reason: error.message } : item),
      }),
      events: [...current.events, { at: now(), kind: 'error', stage: current.phase === 'cloning' ? 'prepare' : current.phase === 'implementing' ? 'implementation' : current.phase === 'installing' ? 'dependencies' : 'execution', text: error.message }] })
  }
}