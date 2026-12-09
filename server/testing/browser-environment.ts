import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { browserAssertionKinds, browserBlockReasons, browserEnvironmentLimits, browserPlanLimits, browserTargetKinds, type BrowserAssertion, type BrowserAction, type BrowserBlockReason, type BrowserCasePlan, type BrowserEnvironmentInput, type BrowserEnvironmentOption, type BrowserTarget } from '../../shared/testing-browser.js'

export interface BrowserEnvironment extends BrowserEnvironmentOption {
  revision: string
  ownerIds: number[]
  loginUrl: string
  checkUrl: string
  ready: BrowserTarget
}

export type BrowserEnvironmentIssue =
  | 'invalid_body'
  | 'name'
  | 'login_url'
  | 'check_url'
  | 'url_protocol'
  | 'url_credentials'
  | 'url_origin_mismatch'
  | 'url_same_path'
  | 'static_origins'
  | 'allow_cross_origin'
  | 'ready_kind'
  | 'ready_name'
  | 'limit'

export class BrowserEnvironmentValidationError extends Error {
  constructor(readonly issue: BrowserEnvironmentIssue) {
    super(`Invalid browser environment configuration: ${issue}`)
    this.name = 'BrowserEnvironmentValidationError'
  }
}

const idPattern = /^[a-z][a-z0-9-]{0,39}$/
const control = /[\p{Cc}]/u
const networkFields = ['staticOrigins', 'allowCrossOrigin']
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const fields = (value: Record<string, unknown>, names: string[], optional: string[] = []) =>
  names.every(name => Object.hasOwn(value, name)) && Object.keys(value).every(name => names.includes(name) || optional.includes(name))
const text = (value: unknown, limit: number, blank = false): value is string => typeof value === 'string' && value.length <= limit && (blank || !!value.trim()) && !control.test(value)
const invalid = (): never => { throw new Error('Invalid browser execution configuration or approval') }
const inside = (root: string, target: string) => { const local = relative(root, target); return !isAbsolute(local) && !local.split(/[\\/]/).includes('..') }

function target(value: unknown): BrowserTarget {
  if (!plain(value) || !fields(value, ['kind', 'name']) || !text(value.name, browserPlanLimits.target)) return invalid()
  const kind = browserTargetKinds.find(kind => kind === value.kind)
  if (!kind) return invalid()
  return { kind, name: value.name.trim() }
}

function parseTarget(value: unknown): BrowserTarget {
  if (!plain(value) || !fields(value, ['kind', 'name'])) throw new BrowserEnvironmentValidationError('invalid_body')
  const kind = browserTargetKinds.find(kind => kind === value.kind)
  if (!kind) throw new BrowserEnvironmentValidationError('ready_kind')
  if (!text(value.name, browserPlanLimits.target)) throw new BrowserEnvironmentValidationError('ready_name')
  return { kind, name: value.name.trim() }
}

function parseEndpoint(value: unknown, field: 'login_url' | 'check_url'): URL {
  if (!text(value, browserEnvironmentLimits.url)) throw new BrowserEnvironmentValidationError(field)
  const trimmed = value.trim()
  if (!/^https?:\/\//i.test(trimmed)) throw new BrowserEnvironmentValidationError(field)
  if (/[?#\\]/.test(trimmed)) throw new BrowserEnvironmentValidationError('url_credentials')
  let url: URL
  try { url = new URL(trimmed) }
  catch { throw new BrowserEnvironmentValidationError(field) }
  if (url.username || url.password) throw new BrowserEnvironmentValidationError('url_credentials')
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new BrowserEnvironmentValidationError('url_protocol')
  return url
}

function parseStaticOrigins(value: unknown, pageOrigin: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > browserEnvironmentLimits.staticOrigins) throw new BrowserEnvironmentValidationError('static_origins')
  const origins = new Set<string>()
  for (const entry of value) {
    if (!text(entry, browserEnvironmentLimits.staticOrigin) || !/^https:\/\/[^/?#\\@%*\s]+\/?$/i.test(entry.trim())) throw new BrowserEnvironmentValidationError('static_origins')
    const url = URL.parse(entry.trim())
    if (!url || url.origin.length > browserEnvironmentLimits.staticOrigin || url.origin === pageOrigin) throw new BrowserEnvironmentValidationError('static_origins')
    origins.add(url.origin)
  }
  return [...origins].sort()
}

function networkOptions({ staticOrigins, allowCrossOrigin }: Pick<BrowserEnvironmentOption, 'staticOrigins' | 'allowCrossOrigin'>) {
  return {
    ...(staticOrigins?.length ? { staticOrigins: [...staticOrigins] } : {}),
    ...(allowCrossOrigin === true ? { allowCrossOrigin: true } : {}),
  }
}

function buildBrowserEnvironment(id: string, name: string, ownerIds: number[], login: URL, check: URL, ready: BrowserTarget, input: Record<string, unknown>): BrowserEnvironment {
  const { staticOrigins, allowCrossOrigin } = input
  if (allowCrossOrigin !== undefined && typeof allowCrossOrigin !== 'boolean') throw new BrowserEnvironmentValidationError('allow_cross_origin')
  const config = {
    id,
    name: name.trim(),
    origin: login.origin,
    loginUrl: login.href,
    checkUrl: check.href,
    ownerIds: [...new Set<number>(ownerIds)].sort((a, b) => a - b),
    ready,
    ...networkOptions({ staticOrigins: parseStaticOrigins(staticOrigins, login.origin), allowCrossOrigin }),
  }
  return { ...config, revision: createHash('sha256').update(JSON.stringify(config)).digest('hex') }
}

export function isValidBrowserEnvironmentId(id: string): boolean {
  return typeof id === 'string' && idPattern.test(id)
}

export function parseBrowserEnvironmentInput(value: unknown, ownerId: number, id: string): BrowserEnvironment {
  if (!Number.isSafeInteger(ownerId) || ownerId <= 0 || !isValidBrowserEnvironmentId(id)) throw new BrowserEnvironmentValidationError('invalid_body')
  if (!plain(value) || !fields(value, ['name', 'loginUrl', 'checkUrl', 'ready'], networkFields)) throw new BrowserEnvironmentValidationError('invalid_body')
  if (!text(value.name, browserEnvironmentLimits.name)) throw new BrowserEnvironmentValidationError('name')
  const login = parseEndpoint(value.loginUrl, 'login_url')
  const check = parseEndpoint(value.checkUrl, 'check_url')
  if (login.origin !== check.origin) throw new BrowserEnvironmentValidationError('url_origin_mismatch')
  if (login.pathname === check.pathname) throw new BrowserEnvironmentValidationError('url_same_path')
  return buildBrowserEnvironment(id, value.name, [ownerId], login, check, parseTarget(value.ready), value)
}

export function toBrowserEnvironmentOption(entry: BrowserEnvironment, managed: boolean): BrowserEnvironmentOption {
  return { id: entry.id, name: entry.name, origin: entry.origin, ...networkOptions(entry),
    ...(managed ? { loginUrl: entry.loginUrl, checkUrl: entry.checkUrl, ready: { ...entry.ready }, managed: true } : {}) }
}

function endpoint(value: unknown): URL {
  if (!text(value, browserEnvironmentLimits.url) || value.trim() !== value || !/^https?:\/\//i.test(value)) return invalid()
  const url = new URL(value)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback) || url.username || url.password || /[?#\\]/.test(value)) return invalid()
  return url
}

export function browserEnvironments(source = process.env.CODEFLOW_BROWSER_ENVIRONMENTS): BrowserEnvironment[] {
  if (!source) return []
  const parsed: unknown = JSON.parse(source)
  if (!Array.isArray(parsed) || parsed.length > browserEnvironmentLimits.maxPerOwner) return invalid()
  const ids = new Set<string>()
  return parsed.map((entry: unknown) => {
    if (!plain(entry) || !fields(entry, ['id', 'name', 'ownerIds', 'loginUrl', 'checkUrl', 'ready'], networkFields) || typeof entry.id !== 'string'
      || !idPattern.test(entry.id) || ids.has(entry.id) || !text(entry.name, browserEnvironmentLimits.name) || !Array.isArray(entry.ownerIds) || !entry.ownerIds.length
      || !entry.ownerIds.every((owner: unknown): owner is number => typeof owner === 'number' && Number.isSafeInteger(owner) && owner > 0)) return invalid()
    const login = endpoint(entry.loginUrl), check = endpoint(entry.checkUrl)
    if (login.origin !== check.origin || login.pathname === check.pathname) return invalid()
    ids.add(entry.id)
    return buildBrowserEnvironment(entry.id, entry.name, entry.ownerIds, login, check, target(entry.ready), entry)
  })
}

type StoredBrowserEnvironment = { id: string } & BrowserEnvironmentInput
type StoredBrowserEnvironmentFile = { schemaVersion: 1; environments: StoredBrowserEnvironment[] }
const storeLocks = new Map<string, Promise<void>>()

async function serialized<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = storeLocks.get(key) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>(done => { release = done })
  storeLocks.set(key, current)
  await previous
  try { return await action() }
  finally { release(); if (storeLocks.get(key) === current) storeLocks.delete(key) }
}

async function replaceFile(temporary: string, destination: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { await rename(temporary, destination); return }
    catch (error) {
      if (process.platform === 'win32' && ['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '') && attempt < 5) {
        await delay(10 * (attempt + 1))
        continue
      }
      throw error
    }
  }
}

export class BrowserEnvironmentStore {
  constructor(private readonly root: string) {}

  private lockKey(ownerId: number): string {
    const normalized = resolve(this.root)
    return `${process.platform === 'win32' ? normalized.toLowerCase() : normalized}:${ownerId}`
  }

  private async ownerFile(ownerId: number, createDirectory: boolean): Promise<string | undefined> {
    if (!Number.isSafeInteger(ownerId) || ownerId <= 0) throw new Error('Invalid browser environment owner')
    let root: string
    try { root = await realpath(this.root) }
    catch (error) {
      if (!createDirectory && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      await mkdir(this.root, { recursive: true })
      root = await realpath(this.root)
    }
    const directory = join(root, 'testing-browser-environments')
    try {
      const info = await lstat(directory)
      if (info.isSymbolicLink() || !info.isDirectory() || !inside(root, await realpath(directory))) throw new Error('Unsafe browser environment directory')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      if (!createDirectory) return undefined
      await mkdir(directory, { recursive: true })
      const info = await lstat(directory)
      if (info.isSymbolicLink() || !info.isDirectory() || !inside(root, await realpath(directory))) throw new Error('Unsafe browser environment directory')
    }
    const file = join(directory, `${ownerId}.json`)
    try {
      const info = await lstat(file)
      if (info.isSymbolicLink() || !info.isFile() || !inside(directory, await realpath(file))) throw new Error('Unsafe browser environment file')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    return file
  }

  private async readUnlocked(ownerId: number): Promise<BrowserEnvironment[]> {
    const file = await this.ownerFile(ownerId, false)
    if (!file) return []
    let raw: string
    try { raw = await readFile(file, 'utf8') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const parsed: unknown = JSON.parse(raw)
    if (!plain(parsed) || !fields(parsed, ['schemaVersion', 'environments']) || parsed.schemaVersion !== 1 || !Array.isArray(parsed.environments)
      || parsed.environments.length > browserEnvironmentLimits.maxPerOwner) throw new Error('Invalid browser environment storage')
    const ids = new Set<string>()
    return parsed.environments.map((entry: unknown) => {
      if (!plain(entry) || !fields(entry, ['id', 'name', 'loginUrl', 'checkUrl', 'ready'], networkFields) || typeof entry.id !== 'string'
        || !isValidBrowserEnvironmentId(entry.id) || ids.has(entry.id)) throw new Error('Invalid browser environment storage')
      ids.add(entry.id)
      const { id, ...rest } = entry
      return parseBrowserEnvironmentInput(rest, ownerId, id)
    })
  }

  private async writeUnlocked(ownerId: number, environments: BrowserEnvironment[]): Promise<void> {
    const file = (await this.ownerFile(ownerId, true))!
    const payload: StoredBrowserEnvironmentFile = {
      schemaVersion: 1,
      environments: environments.map(entry => {
        const { id, name, loginUrl, checkUrl, ready } = entry
        return { id, name, loginUrl, checkUrl, ready, ...networkOptions(entry) }
      }),
    }
    const temporary = `${file}.${randomUUID()}.tmp`
    await writeFile(temporary, JSON.stringify(payload, null, 2), { encoding: 'utf8', flag: 'wx' })
    try { await replaceFile(temporary, file) }
    catch (error) { await unlink(temporary).catch(() => {}); throw error }
  }

  async list(ownerId: number): Promise<BrowserEnvironment[]> {
    return serialized(this.lockKey(ownerId), () => this.readUnlocked(ownerId))
  }

  async create(ownerId: number, input: unknown, reservedIds: ReadonlySet<string> = new Set()): Promise<BrowserEnvironment> {
    return serialized(this.lockKey(ownerId), async () => {
      const existing = await this.readUnlocked(ownerId)
      if (existing.length >= browserEnvironmentLimits.maxPerOwner) throw new BrowserEnvironmentValidationError('limit')
      let id = ''
      for (let attempt = 0; attempt < 8; attempt++) {
        const candidate = `env-${randomUUID().replace(/-/g, '').slice(0, 12)}`
        if (!reservedIds.has(candidate) && !existing.some(entry => entry.id === candidate)) { id = candidate; break }
      }
      if (!id) throw new Error('Could not allocate browser environment ID')
      const created = parseBrowserEnvironmentInput(input, ownerId, id)
      await this.writeUnlocked(ownerId, [...existing, created])
      return created
    })
  }

  async update(ownerId: number, id: string, input: unknown): Promise<BrowserEnvironment | undefined> {
    if (!isValidBrowserEnvironmentId(id)) return undefined
    return serialized(this.lockKey(ownerId), async () => {
      const existing = await this.readUnlocked(ownerId)
      const index = existing.findIndex(entry => entry.id === id)
      if (index === -1) return undefined
      const updated = parseBrowserEnvironmentInput(input, ownerId, id)
      const next = existing.map((entry, idx) => idx === index ? updated : entry)
      await this.writeUnlocked(ownerId, next)
      return updated
    })
  }

  async delete(ownerId: number, id: string): Promise<boolean> {
    if (!isValidBrowserEnvironmentId(id)) return false
    return serialized(this.lockKey(ownerId), async () => {
      const existing = await this.readUnlocked(ownerId)
      const next = existing.filter(entry => entry.id !== id)
      if (next.length === existing.length) return false
      await this.writeUnlocked(ownerId, next)
      return true
    })
  }
}

type BrowserApproval = { version: number } & ({ plan: BrowserCasePlan } | { blocked: BrowserBlockReason })

export function parseBrowserApproval(value: unknown, assertionIds: string[], config: BrowserEnvironment): BrowserApproval {
  if (!plain(value) || value.confirm !== true || typeof value.version !== 'number' || !Number.isSafeInteger(value.version) || value.version < 1) return invalid()
  if (fields(value, ['version', 'confirm', 'blocked'])) {
    const blocked = browserBlockReasons.find(reason => reason === value.blocked)
    return blocked ? { version: value.version, blocked } : invalid()
  }
  const plan = value.plan
  if (!fields(value, ['version', 'confirm', 'plan']) || !plain(plan) || !fields(plan, ['path', 'actions', 'assertions']) || !text(plan.path, browserPlanLimits.path, true)
    || !Array.isArray(plan.actions) || plan.actions.length > browserPlanLimits.actions || !Array.isArray(plan.assertions)
    || !assertionIds.length || plan.assertions.length !== assertionIds.length) return invalid()
  const path = plan.path.trim()
  if (path && (!/^\/(?!\/)[^\\%?#\s]*$/u.test(path) || path.split('/').some(part => part === '.' || part === '..')
    || new URL(path, config.origin).pathname.replace(/\/+$/, '') === new URL(config.loginUrl).pathname.replace(/\/+$/, ''))) return invalid()
  const actions: BrowserAction[] = plan.actions.map((action: unknown) => {
    if (!plain(action)) return invalid()
    const locator = target(action.target)
    if (action.kind === 'click' && fields(action, ['kind', 'target'])) return { kind: 'click', target: locator }
    if (action.kind === 'fill' && fields(action, ['kind', 'target', 'value']) && locator.kind === 'label' && text(action.value, browserPlanLimits.text, true)) {
      return { kind: 'fill', target: { kind: 'label', name: locator.name }, value: action.value }
    }
    return invalid()
  })
  const assertions: BrowserAssertion[] = plan.assertions.map((assertion: unknown, index: number) => {
    const id = assertionIds[index]
    if (!plain(assertion) || assertion.id !== id) return invalid()
    const kind = browserAssertionKinds.find(kind => kind === assertion.kind)
    const locator = target(assertion.target)
    if (kind === 'contains' && fields(assertion, ['id', 'kind', 'target', 'expected']) && text(assertion.expected, browserPlanLimits.text)) {
      return { id, kind, target: locator, expected: assertion.expected.trim() }
    }
    if (kind && kind !== 'contains' && fields(assertion, ['id', 'kind', 'target'])) return { id, kind, target: locator }
    return invalid()
  })
  return { version: value.version, plan: { path, actions, assertions } }
}
