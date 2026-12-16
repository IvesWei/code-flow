import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, open, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type {
  UiAsset,
  UiAssetCandidate,
  UiAssetImageFile,
  UiDesignDocument,
  UiDesignRecordKind,
  UiDesignRepository,
  UiStyle,
} from '../../shared/ui-design.js'
import { UI_DESIGN_BODY_LIMIT, UI_IMAGE_MAX_BYTES, UiDesignValidationError, validateSafeSvg } from './validation.js'

export class UiDesignConflictError extends Error {
  constructor(message = 'UI design record conflict') {
    super(message)
    this.name = 'UiDesignConflictError'
  }
}

export class UiDesignStorageUnavailableError extends Error {
  constructor(message = 'UI design storage unavailable') {
    super(message)
    this.name = 'UiDesignStorageUnavailableError'
  }
}

export interface UiDesignSqlPool {
  query(sql: string, values?: unknown[]): Promise<[unknown, unknown]>
}

const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const LIST_LIMIT = 200
const locks = new Map<string, Promise<void>>()

type StoredRecord = UiStyle | UiAsset | UiDesignDocument | UiAssetCandidate

const kindFolder: Record<UiDesignRecordKind, string> = {
  style: 'styles',
  asset: 'assets',
  document: 'documents',
  'asset-candidate': 'asset-candidates',
}

function assertPositive(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 1) throw new UiDesignValidationError(`${label} 无效`)
}

function assertUuid(value: string, label: string): void {
  if (typeof value !== 'string' || !uuidPattern.test(value)) throw new UiDesignValidationError(`${label} 无效`)
}

function assertIso(value: string, label: string): void {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new UiDesignValidationError(`${label} 时间格式无效`)
}

function serialize(record: StoredRecord): string {
  assertUuid(record.id, 'id')
  assertPositive(record.ownerId, 'ownerId')
  assertPositive(record.version, 'version')
  assertIso(record.createdAt, 'createdAt')
  assertIso(record.updatedAt, 'updatedAt')
  const json = JSON.stringify(record)
  if (Buffer.byteLength(json, 'utf8') > UI_DESIGN_BODY_LIMIT) throw new UiDesignValidationError('记录体积超出上限')
  return json
}

function cloneRecord<T extends StoredRecord>(record: T): T {
  return JSON.parse(serialize(record)) as T
}

async function exclusive<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>(done => { release = done })
  locks.set(key, current)
  await previous
  try { return await action() }
  finally { release(); if (locks.get(key) === current) locks.delete(key) }
}

async function wrapStorage<T>(action: () => Promise<T>): Promise<T> {
  try { return await action() }
  catch (error) {
    if (error instanceof UiDesignValidationError || error instanceof UiDesignConflictError || error instanceof UiDesignStorageUnavailableError) throw error
    throw new UiDesignStorageUnavailableError()
  }
}

function recoverDocument(document: UiDesignDocument): UiDesignDocument | undefined {
  if (!document.jobs.some(job => job.status === 'running')) return undefined
  const now = new Date(Math.max(
    Date.now(),
    Date.parse(document.updatedAt),
    ...document.jobs.filter(job => job.status === 'running').map(job => Date.parse(job.startedAt)),
  )).toISOString()
  const interruptedCandidateIds = new Set(
    document.jobs.filter(job => job.status === 'running' && job.candidateId).map(job => job.candidateId!),
  )
  return {
    ...document,
    version: document.version + 1,
    updatedAt: now,
    candidates: document.candidates
      .map(candidate => interruptedCandidateIds.has(candidate.id) && candidate.inProgress
        ? { ...candidate, inProgress: false }
        : candidate)
      .filter(candidate => !(interruptedCandidateIds.has(candidate.id) && candidate.artboards.length === 0)),
    jobs: document.jobs.map(job => job.status === 'running'
      ? {
        ...job,
        status: 'interrupted',
        endedAt: now,
        error: '服务重启导致设计生成中断，可重试未完成页面或重新发起生成。',
        ...(job.slots ? {
          slots: job.slots.map(slot => slot.status === 'queued' || slot.status === 'running'
            ? { ...slot, status: 'failed', endedAt: now, error: '服务重启导致该页面生成中断，可单独重试' }
            : slot),
        } : {}),
      }
      : job),
  }
}

export class JsonUiDesignRepository implements UiDesignRepository {
  private readonly baseDir: string
  private readonly lockKey: string

  constructor(root: string) {
    this.baseDir = resolve(root, 'ui-design')
    this.lockKey = process.platform === 'win32' ? this.baseDir.toLowerCase() : this.baseDir
  }

  private folder(kind: UiDesignRecordKind): string {
    return join(this.baseDir, kindFolder[kind])
  }

  private locked<T>(action: () => Promise<T>): Promise<T> {
    return wrapStorage(() => exclusive(this.lockKey, action))
  }

  private async listIds(kind: UiDesignRecordKind): Promise<string[]> {
    const dir = this.folder(kind)
    await mkdir(dir, { recursive: true })
    const entries = await readdir(dir, { withFileTypes: true })
    const ids: string[] = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const id = entry.name.slice(0, -5)
      if (!uuidPattern.test(id)) throw new UiDesignStorageUnavailableError()
      ids.push(id)
    }
    return ids
  }

  private async readOne<T extends StoredRecord>(kind: UiDesignRecordKind, id: string): Promise<T | undefined> {
    let handle
    try { handle = await open(join(this.folder(kind), `${id}.json`), 'r') }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error }
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size > UI_DESIGN_BODY_LIMIT) throw new UiDesignStorageUnavailableError()
      const parsed = JSON.parse(await handle.readFile('utf8')) as T
      if (!parsed || typeof parsed !== 'object' || parsed.id !== id) throw new UiDesignStorageUnavailableError()
      return parsed
    } catch (error) {
      if (error instanceof UiDesignStorageUnavailableError) throw error
      throw new UiDesignStorageUnavailableError()
    } finally {
      await handle.close()
    }
  }

  private async writeOne<T extends StoredRecord>(kind: UiDesignRecordKind, record: T, create: boolean): Promise<void> {
    const dir = this.folder(kind)
    await mkdir(dir, { recursive: true })
    const temp = join(this.baseDir, `.${randomUUID()}.tmp`)
    try {
      await writeFile(temp, serialize(record), { flag: 'wx', mode: 0o600 })
      const target = join(dir, `${record.id}.json`)
      if (create) {
        try { await link(temp, target) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new UiDesignConflictError()
          throw error
        }
      } else {
        await rename(temp, target)
      }
    } finally {
      await unlink(temp).catch(() => {})
    }
  }

  private async listByKind<T extends StoredRecord>(kind: UiDesignRecordKind, ownerId: number): Promise<T[]> {
    assertPositive(ownerId, 'ownerId')
    return this.locked(async () => {
      const items: T[] = []
      for (const id of await this.listIds(kind)) {
        const record = await this.readOne<T>(kind, id)
        if (record?.ownerId === ownerId) items.push(record)
      }
      items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))
      return items.slice(0, LIST_LIMIT)
    })
  }

  private async getByKind<T extends StoredRecord>(kind: UiDesignRecordKind, id: string, ownerId: number): Promise<T | undefined> {
    assertUuid(id, 'id')
    assertPositive(ownerId, 'ownerId')
    return this.locked(async () => {
      const record = await this.readOne<T>(kind, id)
      return record?.ownerId === ownerId ? record : undefined
    })
  }

  private async createByKind<T extends StoredRecord>(kind: UiDesignRecordKind, record: T): Promise<void> {
    const next = cloneRecord(record)
    if (next.version !== 1) throw new UiDesignValidationError('新建记录版本必须为 1')
    await this.locked(() => this.writeOne(kind, next, true))
  }

  private async replaceByKind<T extends StoredRecord>(kind: UiDesignRecordKind, record: T, expectedVersion: number): Promise<void> {
    assertPositive(expectedVersion, 'expectedVersion')
    const next = cloneRecord(record)
    if (next.version !== expectedVersion + 1) throw new UiDesignValidationError('更新版本号递增不正确')
    await this.locked(async () => {
      const previous = await this.readOne<T>(kind, next.id)
      if (!previous || previous.ownerId !== next.ownerId || previous.version !== expectedVersion) {
        throw new UiDesignConflictError()
      }
      if (next.createdAt !== previous.createdAt) throw new UiDesignValidationError('createdAt 不可变更')
      await this.writeOne(kind, next, false)
    })
  }

  async verify(): Promise<void> {
    await this.locked(async () => {
      for (const kind of Object.keys(kindFolder) as UiDesignRecordKind[]) {
        await this.listIds(kind)
      }
    })
  }

  async recover(): Promise<void> {
    await this.locked(async () => {
      for (const id of await this.listIds('document')) {
        const current = await this.readOne<UiDesignDocument>('document', id)
        const next = current && recoverDocument(current)
        if (next) await this.writeOne('document', next, false)
      }
    })
  }

  listStyles(ownerId: number) { return this.listByKind<UiStyle>('style', ownerId) }
  getStyle(id: string, ownerId: number) { return this.getByKind<UiStyle>('style', id, ownerId) }
  createStyle(style: UiStyle) { return this.createByKind('style', style) }
  replaceStyle(style: UiStyle, expectedVersion: number) { return this.replaceByKind('style', style, expectedVersion) }

  listAssets(ownerId: number) { return this.listByKind<UiAsset>('asset', ownerId) }
  getAsset(id: string, ownerId: number) { return this.getByKind<UiAsset>('asset', id, ownerId) }
  createAsset(asset: UiAsset) { return this.createByKind('asset', asset) }
  replaceAsset(asset: UiAsset, expectedVersion: number) { return this.replaceByKind('asset', asset, expectedVersion) }

  listDocuments(ownerId: number) { return this.listByKind<UiDesignDocument>('document', ownerId) }
  getDocument(id: string, ownerId: number) { return this.getByKind<UiDesignDocument>('document', id, ownerId) }
  createDocument(document: UiDesignDocument) { return this.createByKind('document', document) }
  replaceDocument(document: UiDesignDocument, expectedVersion: number) { return this.replaceByKind('document', document, expectedVersion) }

  listAssetCandidates(ownerId: number) { return this.listByKind<UiAssetCandidate>('asset-candidate', ownerId) }
  getAssetCandidate(id: string, ownerId: number) { return this.getByKind<UiAssetCandidate>('asset-candidate', id, ownerId) }
  createAssetCandidate(candidate: UiAssetCandidate) { return this.createByKind('asset-candidate', candidate) }
  replaceAssetCandidate(candidate: UiAssetCandidate, expectedVersion: number) { return this.replaceByKind('asset-candidate', candidate, expectedVersion) }
}

function parseSqlBody<T>(row: { body: unknown }): T {
  if (typeof row.body === 'string') return JSON.parse(row.body) as T
  if (Buffer.isBuffer(row.body)) return JSON.parse(row.body.toString('utf8')) as T
  return row.body as T
}

export class MysqlUiDesignRepository implements UiDesignRepository {
  constructor(private readonly pool: UiDesignSqlPool) {}

  async verify(): Promise<void> {
    await wrapStorage(async () => {
      await this.pool.query('SELECT id FROM codeflow_ui_design_records LIMIT 1')
    })
  }

  async recover(): Promise<void> {
    await wrapStorage(async () => {
      const [rows] = await this.pool.query(
        'SELECT body FROM codeflow_ui_design_records WHERE record_kind = ?',
        ['document'],
      )
      for (const row of rows as { body: unknown }[]) {
        const document = parseSqlBody<UiDesignDocument>(row)
        const next = recoverDocument(document)
        if (!next) continue
        await this.pool.query(
          'UPDATE codeflow_ui_design_records SET version = ?, status = ?, updated_at = ?, body = ? WHERE id = ? AND owner_id = ? AND record_kind = ? AND version = ?',
          [next.version, next.status, next.updatedAt, serialize(next), next.id, next.ownerId, 'document', document.version],
        )
      }
    })
  }

  private async listByKind<T extends StoredRecord>(kind: UiDesignRecordKind, ownerId: number): Promise<T[]> {
    assertPositive(ownerId, 'ownerId')
    return wrapStorage(async () => {
      const [rows] = await this.pool.query(
        'SELECT body FROM codeflow_ui_design_records WHERE owner_id = ? AND record_kind = ? ORDER BY updated_at DESC, id DESC LIMIT ?',
        [ownerId, kind, LIST_LIMIT],
      )
      return (rows as { body: unknown }[]).map(row => parseSqlBody<T>(row))
    })
  }

  private async getByKind<T extends StoredRecord>(kind: UiDesignRecordKind, id: string, ownerId: number): Promise<T | undefined> {
    assertUuid(id, 'id')
    assertPositive(ownerId, 'ownerId')
    return wrapStorage(async () => {
      const [rows] = await this.pool.query(
        'SELECT body FROM codeflow_ui_design_records WHERE id = ? AND owner_id = ? AND record_kind = ? LIMIT 1',
        [id, ownerId, kind],
      )
      const list = rows as { body: unknown }[]
      return list.length ? parseSqlBody<T>(list[0]) : undefined
    })
  }

  private async createByKind<T extends StoredRecord>(kind: UiDesignRecordKind, record: T): Promise<void> {
    const next = cloneRecord(record)
    if (next.version !== 1) throw new UiDesignValidationError('新建记录版本必须为 1')
    await wrapStorage(async () => {
      try {
        await this.pool.query(
          'INSERT INTO codeflow_ui_design_records (id, owner_id, record_kind, version, status, created_at, updated_at, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [next.id, next.ownerId, kind, next.version, next.status, next.createdAt, next.updatedAt, serialize(next)],
        )
      } catch (error) {
        if ((error as { code?: string }).code === 'ER_DUP_ENTRY') throw new UiDesignConflictError()
        throw error
      }
    })
  }

  private async replaceByKind<T extends StoredRecord>(kind: UiDesignRecordKind, record: T, expectedVersion: number): Promise<void> {
    assertPositive(expectedVersion, 'expectedVersion')
    const next = cloneRecord(record)
    if (next.version !== expectedVersion + 1) throw new UiDesignValidationError('更新版本号递增不正确')
    await wrapStorage(async () => {
      const [result] = await this.pool.query(
        'UPDATE codeflow_ui_design_records SET version = ?, status = ?, updated_at = ?, body = ? WHERE id = ? AND owner_id = ? AND record_kind = ? AND version = ?',
        [next.version, next.status, next.updatedAt, serialize(next), next.id, next.ownerId, kind, expectedVersion],
      )
      if ((result as { affectedRows?: number }).affectedRows !== 1) throw new UiDesignConflictError()
    })
  }

  listStyles(ownerId: number) { return this.listByKind<UiStyle>('style', ownerId) }
  getStyle(id: string, ownerId: number) { return this.getByKind<UiStyle>('style', id, ownerId) }
  createStyle(style: UiStyle) { return this.createByKind('style', style) }
  replaceStyle(style: UiStyle, expectedVersion: number) { return this.replaceByKind('style', style, expectedVersion) }

  listAssets(ownerId: number) { return this.listByKind<UiAsset>('asset', ownerId) }
  getAsset(id: string, ownerId: number) { return this.getByKind<UiAsset>('asset', id, ownerId) }
  createAsset(asset: UiAsset) { return this.createByKind('asset', asset) }
  replaceAsset(asset: UiAsset, expectedVersion: number) { return this.replaceByKind('asset', asset, expectedVersion) }

  listDocuments(ownerId: number) { return this.listByKind<UiDesignDocument>('document', ownerId) }
  getDocument(id: string, ownerId: number) { return this.getByKind<UiDesignDocument>('document', id, ownerId) }
  createDocument(document: UiDesignDocument) { return this.createByKind('document', document) }
  replaceDocument(document: UiDesignDocument, expectedVersion: number) { return this.replaceByKind('document', document, expectedVersion) }

  listAssetCandidates(ownerId: number) { return this.listByKind<UiAssetCandidate>('asset-candidate', ownerId) }
  getAssetCandidate(id: string, ownerId: number) { return this.getByKind<UiAssetCandidate>('asset-candidate', id, ownerId) }
  createAssetCandidate(candidate: UiAssetCandidate) { return this.createByKind('asset-candidate', candidate) }
  replaceAssetCandidate(candidate: UiAssetCandidate, expectedVersion: number) { return this.replaceByKind('asset-candidate', candidate, expectedVersion) }
}

export async function createUiDesignRepository(
  backend: 'json' | 'mysql',
  root: string,
  pool?: UiDesignSqlPool,
): Promise<UiDesignRepository> {
  const repository = backend === 'mysql'
    ? (() => { if (!pool) throw new UiDesignStorageUnavailableError(); return new MysqlUiDesignRepository(pool) })()
    : new JsonUiDesignRepository(root)
  await repository.verify()
  return repository
}

export function detectRasterScreenshotFormat(buffer: Buffer): { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: '.png' | '.jpg' | '.webp' } {
  if (!buffer.length) throw new UiDesignValidationError('请上传非空的截图文件')
  if (buffer.length > UI_IMAGE_MAX_BYTES) throw new UiDesignValidationError('截图文件不能超过 4 MB')
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { mimeType: 'image/png', ext: '.png' }
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: '.jpg' }
  }
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mimeType: 'image/webp', ext: '.webp' }
  }
  throw new UiDesignValidationError('风格检测仅支持 PNG、JPG 或 WebP 格式的截图')
}

function detectImageMime(buffer: Buffer): { mimeType: UiAssetImageFile['mimeType']; sanitized?: Buffer } {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { mimeType: 'image/png' }
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg' }
  }
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mimeType: 'image/webp' }
  }
  const text = buffer.toString('utf8').trim()
  if (text.startsWith('<svg') || (text.startsWith('<?xml') && text.includes('<svg'))) {
    const cleaned = validateSafeSvg(text.replace(/^<\?xml[^>]*\?>\s*/i, ''))
    return { mimeType: 'image/svg+xml', sanitized: Buffer.from(cleaned, 'utf8') }
  }
  throw new UiDesignValidationError('仅支持 PNG、JPG、WebP 或安全 SVG 图片资产')
}

export async function saveUiDesignImageFile(
  root: string,
  ownerId: number,
  fileName: string,
  buffer: Buffer,
): Promise<UiAssetImageFile> {
  assertPositive(ownerId, 'ownerId')
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > UI_IMAGE_MAX_BYTES) {
    throw new UiDesignValidationError('图片大小必须在 1 字节至 4 MB 之间')
  }
  const detected = detectImageMime(buffer)
  const payload = detected.sanitized ?? buffer
  const fileId = randomUUID()
  const ownerDir = resolve(root, 'ui-design', 'files', String(ownerId))
  await mkdir(ownerDir, { recursive: true })
  const temp = join(ownerDir, `.${fileId}.tmp`)
  const target = join(ownerDir, fileId)
  try {
    await writeFile(temp, payload, { flag: 'wx', mode: 0o600 })
    await link(temp, target)
  } finally {
    await unlink(temp).catch(() => {})
  }
  return {
    fileId,
    fileName: fileName.slice(0, 120) || 'image',
    mimeType: detected.mimeType,
    sizeBytes: payload.length,
    sha256: createHash('sha256').update(payload).digest('hex'),
  }
}

export async function readUiDesignImageFile(
  root: string,
  ownerId: number,
  fileId: string,
): Promise<{ buffer: Buffer; mimeType: UiAssetImageFile['mimeType'] } | undefined> {
  assertPositive(ownerId, 'ownerId')
  assertUuid(fileId, 'fileId')
  const target = resolve(root, 'ui-design', 'files', String(ownerId), fileId)
  try {
    const buffer = await readFile(target)
    const { mimeType } = detectImageMime(buffer)
    return { buffer, mimeType }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new UiDesignStorageUnavailableError()
  }
}
