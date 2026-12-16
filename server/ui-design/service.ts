import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RequirementRepository } from '../../shared/requirements.js'
import type {
  UiArtboard,
  UiAsset,
  UiAssetCandidate,
  UiAssetKind,
  UiAssetRef,
  UiConfirmedRequirementSource,
  UiDesignCandidate,
  UiDesignDocument,
  UiDesignExportPackage,
  UiDesignGenerationMode,
  UiDesignJob,
  UiDesignJobSlot,
  UiDesignNode,
  UiDesignRepository,
  UiDocumentSnapshot,
  UiRecordStatus,
  UiRefineConflictStrategy,
  UiRefinementTurn,
  UiStyle,
  UiStyleDetectionResult,
  UiStylePaletteHint,
  UiStyleRef,
} from '../../shared/ui-design.js'
import { normalizeHexColor } from '../../shared/ui-style-contrast.js'
import { getDefaultAiGateway } from '../ai/gateway.js'
import { defaultModel } from '../execution/models.js'
import { jsonDigest } from '../storage/json-digest.js'
import { CopilotUiDesignModel, type UiDesignModel } from './model.js'
import {
  buildFallbackScreenPlan,
  materializePlannedSlots,
  shouldUseMultiPageBatch,
  UI_DEFAULT_BATCH_CONCURRENCY,
  UI_MAX_BATCH_SLOTS,
} from './planner.js'
import { buildAssetVersion, buildStyleVersion, createBlankArtboard, createStarterLibrary } from './presets.js'
import { buildArtboardsFromRequirementRevision } from './from-requirement.js'
import {
  applyRefinedRegionToArtboard,
  locateTargetRegion,
  type LocatedTargetRegion,
  UiDesignRegionConflictError,
} from './region.js'
import { detectRasterScreenshotFormat, readUiDesignImageFile, saveUiDesignImageFile, UiDesignConflictError } from './repository.js'
import {
  assetKinds,
  collectReferencedAssets,
  evaluateCompliance,
  optionalString,
  requireId,
  requireRecord,
  requireString,
  requireStringArray,
  UI_MAX_ARTBOARDS,
  UI_MAX_CANDIDATES,
  UI_MAX_JOBS,
  UI_MAX_SNAPSHOTS,
  UI_MAX_VERSIONS,
  UiDesignValidationError,
  validateArtboards,
  validateAssetRef,
  validateComponentSpec,
  validateSafeSvg,
  validateStyleTokens,
} from './validation.js'

export class UiDesignServiceError extends Error {
  constructor(readonly statusCode: number, message: string, readonly code?: string) {
    super(message)
    this.name = 'UiDesignServiceError'
  }
}

export interface UiDesignServiceOptions {
  model?: UiDesignModel
  requirements?: RequirementRepository
  batchConcurrency?: number
  validateVisionModel?: (modelId: string, token: string) => Promise<string>
}

function nowIso(): string {
  return new Date().toISOString()
}

function requireExpectedVersion(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new UiDesignServiceError(400, '缺少有效的版本号 (version)')
  }
  return value
}

const VALID_PALETTE_ROLES = new Set(['background', 'surface', 'text', 'accent', 'border'])

function parsePaletteHints(raw: unknown): UiStylePaletteHint[] | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    if (raw.length > 24_000) throw new UiDesignValidationError('色板采样提示过长')
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new UiDesignValidationError('paletteHints 必须是合法 JSON 数组')
    }
  }
  if (!Array.isArray(parsed)) throw new UiDesignValidationError('paletteHints 必须是数组')
  const out: UiStylePaletteHint[] = []
  const seen = new Set<string>()
  for (const item of parsed.slice(0, 24)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const entry = item as Record<string, unknown>
    const hex = typeof entry.hex === 'string' ? normalizeHexColor(entry.hex) : undefined
    if (!hex || seen.has(hex)) continue
    seen.add(hex)
    const ratio = typeof entry.ratio === 'number' && Number.isFinite(entry.ratio)
      ? Math.round(Math.max(0, Math.min(1, entry.ratio)) * 1000) / 1000
      : 0
    const roleHint = typeof entry.roleHint === 'string' && VALID_PALETTE_ROLES.has(entry.roleHint)
      ? entry.roleHint as UiStylePaletteHint['roleHint']
      : undefined
    const saturation = typeof entry.saturation === 'number' && Number.isFinite(entry.saturation)
      ? Math.round(Math.max(0, Math.min(1, entry.saturation)) * 100) / 100
      : undefined
    const lightness = typeof entry.lightness === 'number' && Number.isFinite(entry.lightness)
      ? Math.round(Math.max(0, Math.min(1, entry.lightness)) * 100) / 100
      : undefined
    out.push({
      hex,
      ratio,
      ...(roleHint ? { roleHint } : {}),
      ...(saturation !== undefined ? { saturation } : {}),
      ...(lightness !== undefined ? { lightness } : {}),
    })
  }
  return out.length ? out : undefined
}

function normalizeAssetRefs(raw: unknown, label: string): UiAssetRef[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new UiDesignValidationError(`${label} 必须是数组`)
  if (raw.length > 24) throw new UiDesignValidationError(`${label} 数量不能超过 24`)
  const out: UiAssetRef[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const ref = validateAssetRef(item, label)
    const key = `${ref.assetId}@${ref.versionId}`
    if (!seen.has(key)) {
      seen.add(key)
      out.push(ref)
    }
  }
  return out
}

function deduplicateArtboardIds(incoming: UiArtboard[], existing: UiArtboard[]): UiArtboard[] {
  const existingIds = new Set(existing.map(board => board.id))
  let maxRight = existing.reduce((acc, board) => Math.max(acc, board.x + board.width), 0)
  return incoming.map(board => {
    const id = existingIds.has(board.id) ? `board-${randomUUID().slice(0, 8)}` : board.id
    existingIds.add(id)
    const x = maxRight > 0 ? maxRight + 80 : board.x
    maxRight = x + board.width
    return { ...board, id, x, y: existing.length ? existing[0].y : board.y }
  })
}

function summarizeNodeMarkdown(node: UiDesignNode, depth: number, assetsById: Map<string, UiAsset>): string[] {
  if (node.visible === false) return []
  const indent = '  '.repeat(depth)
  const parts: string[] = []
  let line = `${indent}- **${node.name}** (\`${node.type}\`)`
  if (node.type === 'text' && node.text) line += `：${node.text.replace(/\s+/g, ' ').slice(0, 120)}`
  if (node.assetRef) {
    const asset = assetsById.get(node.assetRef.assetId)
    const version = asset?.versions.find(v => v.versionId === node.assetRef!.versionId)
    line += ` → 引用资产「${asset?.name ?? node.assetRef.assetId}」v${version?.versionNumber ?? '?'}`
    if (node.variant) line += `（变体：${node.variant}）`
  }
  parts.push(line)
  for (const child of node.children ?? []) {
    parts.push(...summarizeNodeMarkdown(child, depth + 1, assetsById))
  }
  return parts
}

export class UiDesignService {
  private readonly model: UiDesignModel
  private readonly hasCustomModel: boolean
  private readonly validateVisionModel?: (modelId: string, token: string) => Promise<string>
  private readonly requirements?: RequirementRepository
  private readonly batchConcurrency: number
  private readonly seedLocks = new Map<number, Promise<void>>()
  private readonly runningDocJobs = new Map<string, { jobId: string; controller: AbortController; promise: Promise<void> }>()
  private readonly runningAssetJobs = new Map<string, { job: UiDesignJob; controller: AbortController; promise: Promise<void> }>()
  private readonly recentAssetJobs = new Map<number, UiDesignJob[]>()

  constructor(
    private readonly repository: UiDesignRepository,
    private readonly root: string,
    options: UiDesignServiceOptions = {},
  ) {
    this.hasCustomModel = Boolean(options.model)
    this.model = options.model ?? new CopilotUiDesignModel()
    this.validateVisionModel = options.validateVisionModel
    this.requirements = options.requirements
    this.batchConcurrency = Math.max(1, Math.min(3, options.batchConcurrency ?? UI_DEFAULT_BATCH_CONCURRENCY))
  }

  async ensureStarterLibrary(ownerId: number): Promise<void> {
    const existing = this.seedLocks.get(ownerId)
    if (existing) {
      await existing
      return
    }
    const task = (async () => {
      const [styles, assets] = await Promise.all([
        this.repository.listStyles(ownerId),
        this.repository.listAssets(ownerId),
      ])
      if (styles.length > 0 || assets.length > 0) return
      const starter = createStarterLibrary(ownerId)
      for (const style of starter.styles) await this.repository.createStyle(style)
      for (const asset of starter.assets) await this.repository.createAsset(asset)
    })()
    this.seedLocks.set(ownerId, task)
    try { await task }
    finally { if (this.seedLocks.get(ownerId) === task) this.seedLocks.delete(ownerId) }
  }

  private async resolveStyleRef(ownerId: number, rawStyleId: unknown, rawStyleVersionId?: unknown): Promise<{ style: UiStyle; styleRef: UiStyleRef }> {
    const styleId = requireId(rawStyleId, 'styleId')
    const style = await this.repository.getStyle(styleId, ownerId)
    if (!style) throw new UiDesignServiceError(404, '指定风格不存在或不属于当前用户')
    const version = rawStyleVersionId === undefined
      ? style.versions.at(-1)
      : style.versions.find(v => v.versionId === requireId(rawStyleVersionId, 'styleVersionId'))
    if (!version) throw new UiDesignServiceError(404, '指定风格版本不存在')
    return { style, styleRef: { styleId: style.id, styleVersionId: version.versionId } }
  }

  async listStyles(ownerId: number): Promise<UiStyle[]> {
    await this.ensureStarterLibrary(ownerId)
    return this.repository.listStyles(ownerId)
  }

  async getStyle(ownerId: number, styleId: string): Promise<UiStyle> {
    const style = await this.repository.getStyle(styleId, ownerId)
    if (!style) throw new UiDesignServiceError(404, '风格不存在')
    return style
  }

  async createStyle(ownerId: number, body: unknown): Promise<UiStyle> {
    const input = requireRecord(body, '新建风格', ['name', 'description', 'summary', 'rules', 'forbiddenRules', 'tokens'])
    const name = requireString(input.name, '风格名称', 80)
    const description = requireString(input.description ?? '', '风格描述', 400, true)
    const summary = requireString(input.summary ?? '初始版本 v1', '版本说明', 240)
    const rules = input.rules === undefined ? [] : requireStringArray(input.rules, '设计规范', 20, 200)
    const forbiddenRules = input.forbiddenRules === undefined ? [] : requireStringArray(input.forbiddenRules, '禁用规则', 20, 200)
    const tokens = validateStyleTokens(input.tokens)
    const now = nowIso()
    const style: UiStyle = {
      id: randomUUID(),
      ownerId,
      name,
      description,
      status: 'active',
      version: 1,
      latestVersionNumber: 1,
      versions: [buildStyleVersion(1, { summary, rules, forbiddenRules, tokens, createdAt: now })],
      createdAt: now,
      updatedAt: now,
    }
    await this.repository.createStyle(style)
    return style
  }

  async publishStyleVersion(ownerId: number, styleId: string, body: unknown): Promise<UiStyle> {
    const input = requireRecord(body, '发布风格新版本', ['version', 'name', 'description', 'summary', 'rules', 'forbiddenRules', 'tokens'])
    const expectedVersion = requireExpectedVersion(input.version)
    const current = await this.getStyle(ownerId, styleId)
    if (current.versions.length >= UI_MAX_VERSIONS) throw new UiDesignServiceError(400, `风格版本数量已达上限 (${UI_MAX_VERSIONS})`)
    const name = input.name === undefined ? current.name : requireString(input.name, '风格名称', 80)
    const description = input.description === undefined ? current.description : requireString(input.description, '风格描述', 400, true)
    const latest = current.versions.at(-1)!
    const summary = requireString(input.summary ?? `发布 v${current.latestVersionNumber + 1}`, '版本说明', 240)
    const rules = input.rules === undefined ? latest.rules : requireStringArray(input.rules, '设计规范', 20, 200)
    const forbiddenRules = input.forbiddenRules === undefined ? latest.forbiddenRules : requireStringArray(input.forbiddenRules, '禁用规则', 20, 200)
    const tokens = input.tokens === undefined ? latest.tokens : validateStyleTokens(input.tokens)
    const now = nowIso()
    const nextVersionNumber = current.latestVersionNumber + 1
    const updated: UiStyle = {
      ...current,
      name,
      description,
      version: expectedVersion + 1,
      latestVersionNumber: nextVersionNumber,
      versions: [...current.versions, buildStyleVersion(nextVersionNumber, { summary, rules, forbiddenRules, tokens, createdAt: now })],
      updatedAt: now,
    }
    await this.repository.replaceStyle(updated, expectedVersion)
    return updated
  }

  async setStyleStatus(ownerId: number, styleId: string, body: unknown): Promise<UiStyle> {
    const input = requireRecord(body, '更新风格状态', ['version', 'status'])
    const expectedVersion = requireExpectedVersion(input.version)
    if (input.status !== 'active' && input.status !== 'archived') throw new UiDesignValidationError('状态无效')
    const current = await this.getStyle(ownerId, styleId)
    const updated: UiStyle = {
      ...current,
      status: input.status as UiRecordStatus,
      version: expectedVersion + 1,
      updatedAt: nowIso(),
    }
    await this.repository.replaceStyle(updated, expectedVersion)
    return updated
  }

  async detectStyleFromImage(
    ownerId: number,
    fileName: string,
    buffer: Buffer,
    meta: {
      modelId?: string
      hint?: string
      paletteHints?: unknown
      targetStyleId?: string
    },
    token: string,
    signal?: AbortSignal,
  ): Promise<UiStyleDetectionResult> {
    if (!this.model.detectStyleFromImage) {
      throw new UiDesignServiceError(503, '当前模型适配器暂不支持截图风格检测')
    }

    const format = detectRasterScreenshotFormat(buffer)
    const hint = optionalString(meta.hint, '检测偏好说明', 400)
    const requestedModel = optionalString(meta.modelId, '视觉模型', 120) ?? defaultModel()

    let resolvedModelId = requestedModel
    if (this.validateVisionModel) {
      try {
        resolvedModelId = await this.validateVisionModel(requestedModel, token)
      } catch (error) {
        throw new UiDesignServiceError(400, error instanceof Error ? error.message : '所选模型不支持图片检测')
      }
    } else if (!this.hasCustomModel && requestedModel !== 'auto') {
      try {
        resolvedModelId = await getDefaultAiGateway().validateModelSelection(
          requestedModel,
          { copilotToken: token },
          { hasImages: true },
        )
      } catch (error) {
        throw new UiDesignServiceError(400, error instanceof Error ? error.message : '所选模型不支持图片检测')
      }
    }

    const paletteHints = parsePaletteHints(meta.paletteHints)
    let targetStyle: {
      id: string
      name: string
      description: string
      latestVersionNumber: number
      tokens: UiStyle['versions'][number]['tokens']
      rules: string[]
      forbiddenRules: string[]
    } | undefined
    if (meta.targetStyleId !== undefined && meta.targetStyleId.trim()) {
      const styleId = requireId(meta.targetStyleId, 'targetStyleId')
      const existing = await this.getStyle(ownerId, styleId)
      const latest = existing.versions.at(-1)!
      targetStyle = {
        id: existing.id,
        name: existing.name,
        description: existing.description,
        latestVersionNumber: existing.latestVersionNumber,
        tokens: latest.tokens,
        rules: latest.rules,
        forbiddenRules: latest.forbiddenRules,
      }
    }

    const tempDir = await mkdtemp(join(tmpdir(), 'codeflow-ui-style-detect-'))
    const imagePath = join(tempDir, `screenshot${format.ext}`)
    const safeDisplayName = fileName.trim().slice(0, 120) || `screenshot${format.ext}`
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    if (signal?.aborted) controller.abort()
    else signal?.addEventListener('abort', onAbort, { once: true })

    try {
      await writeFile(imagePath, buffer)
      return await this.model.detectStyleFromImage(
        {
          resourceId: targetStyle ? `${ownerId}:${targetStyle.id}` : `${ownerId}:${randomUUID()}`,
          revision: targetStyle ? targetStyle.latestVersionNumber + 1 : 1,
          modelId: resolvedModelId,
          imagePath,
          fileName: safeDisplayName,
          hint,
          paletteHints,
          targetStyle,
        },
        {
          token,
          root: this.root,
          signal: controller.signal,
        },
      )
    } catch (error) {
      if (error instanceof UiDesignServiceError || error instanceof UiDesignValidationError) throw error
      if (controller.signal.aborted) throw new UiDesignServiceError(499, '截图风格检测已取消')
      const message = error instanceof Error && error.message.trim() ? error.message.trim() : '截图风格检测失败，请重试或更换支持视觉的模型'
      throw new UiDesignServiceError(502, message)
    } finally {
      signal?.removeEventListener('abort', onAbort)
      await rm(tempDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  async listAssets(ownerId: number): Promise<UiAsset[]> {
    await this.ensureStarterLibrary(ownerId)
    return this.repository.listAssets(ownerId)
  }

  async getAsset(ownerId: number, assetId: string): Promise<UiAsset> {
    const asset = await this.repository.getAsset(assetId, ownerId)
    if (!asset) throw new UiDesignServiceError(404, '资产不存在')
    return asset
  }

  async createAsset(ownerId: number, body: unknown): Promise<UiAsset> {
    const input = requireRecord(body, '新建资产', ['name', 'kind', 'description', 'tags', 'notes', 'svg', 'component', 'compatibleStyleIds', 'styleId', 'styleVersionId'])
    const name = requireString(input.name, '资产名称', 80)
    if (!assetKinds.includes(input.kind as UiAssetKind) || input.kind === 'image') {
      throw new UiDesignValidationError('请使用图片上传接口创建图片资产，或指定 icon / logo / component')
    }
    const kind = input.kind as 'icon' | 'logo' | 'component'
    const description = requireString(input.description ?? '', '资产说明', 300, true)
    const tags = input.tags === undefined ? [] : requireStringArray(input.tags, '标签', 12, 32)
    const notes = optionalString(input.notes, '版本备注', 240)
    const compatibleStyleIds = input.compatibleStyleIds === undefined ? undefined : requireStringArray(input.compatibleStyleIds, '兼容风格列表', 20, 80)
    if (compatibleStyleIds) {
      for (const sid of compatibleStyleIds) {
        if (!await this.repository.getStyle(sid, ownerId)) throw new UiDesignServiceError(400, `兼容风格不存在：${sid}`)
      }
    }
    const styleRef = input.styleId !== undefined ? (await this.resolveStyleRef(ownerId, input.styleId, input.styleVersionId)).styleRef : undefined
    const svg = kind === 'component' ? undefined : validateSafeSvg(input.svg)
    const component = kind === 'component' ? validateComponentSpec(input.component) : undefined
    const now = nowIso()
    const asset: UiAsset = {
      id: randomUUID(),
      ownerId,
      name,
      kind,
      description,
      status: 'active',
      version: 1,
      latestVersionNumber: 1,
      versions: [buildAssetVersion(1, {
        source: 'manual',
        compatibleStyleIds,
        styleRef,
        svg,
        component,
        tags,
        notes,
        createdAt: now,
      })],
      createdAt: now,
      updatedAt: now,
    }
    await this.repository.createAsset(asset)
    return asset
  }

  async uploadImageAsset(ownerId: number, fileName: string, buffer: Buffer, meta: {
    name?: string
    description?: string
    tags?: string[]
    notes?: string
    compatibleStyleIds?: string[]
    targetAssetId?: string
    expectedVersion?: number
  }): Promise<UiAsset> {
    if (meta.compatibleStyleIds) {
      for (const sid of meta.compatibleStyleIds) {
        if (!await this.repository.getStyle(sid, ownerId)) throw new UiDesignServiceError(400, `兼容风格不存在：${sid}`)
      }
    }
    const imageFile = await saveUiDesignImageFile(this.root, ownerId, fileName, buffer)
    const now = nowIso()
    if (meta.targetAssetId) {
      const expectedVersion = requireExpectedVersion(meta.expectedVersion)
      const current = await this.getAsset(ownerId, meta.targetAssetId)
      if (current.kind !== 'image') throw new UiDesignServiceError(400, '只能为图片类型资产上传新图片版本')
      if (current.versions.length >= UI_MAX_VERSIONS) throw new UiDesignServiceError(400, `资产版本数量已达上限 (${UI_MAX_VERSIONS})`)
      const nextNum = current.latestVersionNumber + 1
      const updated: UiAsset = {
        ...current,
        name: meta.name ? requireString(meta.name, '资产名称', 80) : current.name,
        description: meta.description !== undefined ? requireString(meta.description, '资产说明', 300, true) : current.description,
        version: expectedVersion + 1,
        latestVersionNumber: nextNum,
        versions: [...current.versions, buildAssetVersion(nextNum, {
          source: 'manual',
          compatibleStyleIds: meta.compatibleStyleIds,
          imageFile,
          tags: meta.tags ?? current.versions.at(-1)?.tags ?? [],
          notes: meta.notes,
          createdAt: now,
        })],
        updatedAt: now,
      }
      await this.repository.replaceAsset(updated, expectedVersion)
      return updated
    }
    const name = requireString(meta.name || fileName.replace(/\.[^.]+$/, ''), '资产名称', 80)
    const description = requireString(meta.description ?? '', '资产说明', 300, true)
    const asset: UiAsset = {
      id: randomUUID(),
      ownerId,
      name,
      kind: 'image',
      description,
      status: 'active',
      version: 1,
      latestVersionNumber: 1,
      versions: [buildAssetVersion(1, {
        source: 'manual',
        compatibleStyleIds: meta.compatibleStyleIds,
        imageFile,
        tags: meta.tags ?? [],
        notes: meta.notes,
        createdAt: now,
      })],
      createdAt: now,
      updatedAt: now,
    }
    await this.repository.createAsset(asset)
    return asset
  }

  async publishAssetVersion(ownerId: number, assetId: string, body: unknown): Promise<UiAsset> {
    const input = requireRecord(body, '发布资产新版本', ['version', 'name', 'description', 'tags', 'notes', 'svg', 'component', 'compatibleStyleIds', 'styleId', 'styleVersionId'])
    const expectedVersion = requireExpectedVersion(input.version)
    const current = await this.getAsset(ownerId, assetId)
    if (current.kind === 'image') throw new UiDesignServiceError(400, '图片资产请通过上传接口发布新版本')
    if (current.versions.length >= UI_MAX_VERSIONS) throw new UiDesignServiceError(400, `资产版本数量已达上限 (${UI_MAX_VERSIONS})`)
    const latest = current.versions.at(-1)!
    const name = input.name === undefined ? current.name : requireString(input.name, '资产名称', 80)
    const description = input.description === undefined ? current.description : requireString(input.description, '资产说明', 300, true)
    const tags = input.tags === undefined ? latest.tags : requireStringArray(input.tags, '标签', 12, 32)
    const notes = optionalString(input.notes, '版本备注', 240)
    const compatibleStyleIds = input.compatibleStyleIds === undefined ? latest.compatibleStyleIds : requireStringArray(input.compatibleStyleIds, '兼容风格列表', 20, 80)
    if (compatibleStyleIds) {
      for (const sid of compatibleStyleIds) {
        if (!await this.repository.getStyle(sid, ownerId)) throw new UiDesignServiceError(400, `兼容风格不存在：${sid}`)
      }
    }
    const styleRef = input.styleId !== undefined ? (await this.resolveStyleRef(ownerId, input.styleId, input.styleVersionId)).styleRef : latest.styleRef
    const svg = current.kind === 'component' ? undefined : validateSafeSvg(input.svg ?? latest.svg)
    const component = current.kind === 'component' ? validateComponentSpec(input.component ?? latest.component) : undefined
    const now = nowIso()
    const nextNum = current.latestVersionNumber + 1
    const updated: UiAsset = {
      ...current,
      name,
      description,
      version: expectedVersion + 1,
      latestVersionNumber: nextNum,
      versions: [...current.versions, buildAssetVersion(nextNum, {
        source: 'manual',
        compatibleStyleIds,
        styleRef,
        svg,
        component,
        tags,
        notes,
        createdAt: now,
      })],
      updatedAt: now,
    }
    await this.repository.replaceAsset(updated, expectedVersion)
    return updated
  }

  async setAssetStatus(ownerId: number, assetId: string, body: unknown): Promise<UiAsset> {
    const input = requireRecord(body, '更新资产状态', ['version', 'status'])
    const expectedVersion = requireExpectedVersion(input.version)
    if (input.status !== 'active' && input.status !== 'archived') throw new UiDesignValidationError('状态无效')
    const current = await this.getAsset(ownerId, assetId)
    const updated: UiAsset = {
      ...current,
      status: input.status as UiRecordStatus,
      version: expectedVersion + 1,
      updatedAt: nowIso(),
    }
    await this.repository.replaceAsset(updated, expectedVersion)
    return updated
  }

  async readOwnedImageFile(ownerId: number, fileId: string): Promise<{ buffer: Buffer; mimeType: string }> {
    const file = await readUiDesignImageFile(this.root, ownerId, fileId)
    if (!file) throw new UiDesignServiceError(404, '图片资产不存在')
    return file
  }

  async listAssetCandidates(ownerId: number): Promise<{ candidates: UiAssetCandidate[]; jobs: UiDesignJob[] }> {
    const candidates = await this.repository.listAssetCandidates(ownerId)
    const jobs = this.recentAssetJobs.get(ownerId) ?? []
    return { candidates, jobs }
  }

  async generateAssetCandidates(ownerId: number, body: unknown, token: string): Promise<UiDesignJob> {
    const input = requireRecord(body, '生成资产候选', ['kind', 'prompt', 'count', 'styleId', 'styleVersionId', 'modelId', 'targetAssetId'])
    if (input.kind !== 'icon' && input.kind !== 'logo' && input.kind !== 'component') {
      throw new UiDesignValidationError('仅支持生成 icon、logo 或 component 候选资产')
    }
    const kind = input.kind
    const prompt = requireString(input.prompt, '生成提示词', 2000)
    const count = input.count === undefined ? 2 : Number(input.count)
    if (!Number.isSafeInteger(count) || count < 1 || count > 4) throw new UiDesignValidationError('候选数量必须在 1 到 4 之间')
    const { style, styleRef } = await this.resolveStyleRef(ownerId, input.styleId, input.styleVersionId)
    const styleVersion = style.versions.find(v => v.versionId === styleRef.styleVersionId)!
    const modelId = optionalString(input.modelId, '模型', 120) ?? defaultModel()
    let targetAssetId: string | undefined
    if (input.targetAssetId !== undefined) {
      const target = await this.getAsset(ownerId, requireId(input.targetAssetId, 'targetAssetId'))
      if (target.kind !== kind) throw new UiDesignServiceError(400, '目标资产类型与生成类型不匹配')
      targetAssetId = target.id
    }
    const assets = await this.repository.listAssets(ownerId)
    const referenceIcons = assets
      .filter(a => a.status === 'active' && (a.kind === 'icon' || a.kind === 'logo') && a.versions.length > 0)
      .slice(0, 12)
      .map(a => ({ assetId: a.id, versionId: a.versions.at(-1)!.versionId, name: a.name, tags: a.versions.at(-1)!.tags }))

    const jobId = randomUUID()
    const startedAt = nowIso()
    const job: UiDesignJob = {
      id: jobId,
      ownerId,
      kind: 'generate-asset',
      targetAssetKind: kind,
      modelId,
      prompt,
      styleRef,
      requiredAssets: [],
      referenceAssets: [],
      status: 'running',
      startedAt,
    }
    const history = [job, ...(this.recentAssetJobs.get(ownerId) ?? [])].slice(0, 15)
    this.recentAssetJobs.set(ownerId, history)

    const controller = new AbortController()
    const promise = (async () => {
      try {
        const output = await this.model.generateAssets({
          resourceId: `${ownerId}:${jobId}`,
          revision: 1,
          modelId,
          kind,
          count,
          prompt,
          style,
          styleVersion,
          referenceIcons,
        }, { token, root: this.root, signal: controller.signal })

        const createdIds: string[] = []
        const at = nowIso()
        for (const proposal of output.candidates) {
          const candidate: UiAssetCandidate = {
            id: randomUUID(),
            ownerId,
            jobId,
            kind,
            name: proposal.name,
            description: proposal.description,
            ...(targetAssetId ? { targetAssetId } : {}),
            styleRef,
            tags: proposal.tags,
            ...(proposal.svg ? { svg: proposal.svg } : {}),
            ...(proposal.component ? { component: proposal.component } : {}),
            status: 'pending',
            version: 1,
            createdAt: at,
            updatedAt: at,
          }
          await this.repository.createAssetCandidate(candidate)
          createdIds.push(candidate.id)
        }
        job.status = 'completed'
        job.endedAt = nowIso()
        job.assetCandidateIds = createdIds
        job.agentRunId = output.agentRunId
      } catch (error) {
        job.status = controller.signal.aborted ? 'cancelled' : 'failed'
        job.endedAt = nowIso()
        job.error = error instanceof Error ? error.message : '资产候选生成失败'
      } finally {
        this.runningAssetJobs.delete(jobId)
      }
    })()
    this.runningAssetJobs.set(jobId, { job, controller, promise })
    return { ...job }
  }

  async reviewAssetCandidate(ownerId: number, candidateId: string, body: unknown): Promise<{ candidate: UiAssetCandidate; asset?: UiAsset }> {
    const input = requireRecord(body, '审核资产候选', ['version', 'action', 'name', 'description', 'tags', 'compatibleStyleIds'])
    const expectedVersion = requireExpectedVersion(input.version)
    if (input.action !== 'approve' && input.action !== 'reject') throw new UiDesignValidationError('action 必须为 approve 或 reject')
    const candidate = await this.repository.getAssetCandidate(candidateId, ownerId)
    if (!candidate) throw new UiDesignServiceError(404, '候选资产不存在')
    if (candidate.status !== 'pending') throw new UiDesignServiceError(409, '该候选资产已审核，无法重复操作')

    const now = nowIso()
    if (input.action === 'reject') {
      const updated: UiAssetCandidate = {
        ...candidate,
        status: 'rejected',
        version: expectedVersion + 1,
        reviewedAt: now,
        updatedAt: now,
      }
      await this.repository.replaceAssetCandidate(updated, expectedVersion)
      return { candidate: updated }
    }

    const name = input.name === undefined ? candidate.name : requireString(input.name, '资产名称', 80)
    const description = input.description === undefined ? candidate.description : requireString(input.description, '资产说明', 300, true)
    const tags = input.tags === undefined ? candidate.tags : requireStringArray(input.tags, '标签', 12, 32)
    const compatibleStyleIds = input.compatibleStyleIds === undefined ? undefined : requireStringArray(input.compatibleStyleIds, '兼容风格列表', 20, 80)

    let savedAsset: UiAsset
    let approvedVersionId: string
    if (candidate.targetAssetId) {
      const target = await this.getAsset(ownerId, candidate.targetAssetId)
      const nextNum = target.latestVersionNumber + 1
      const version = buildAssetVersion(nextNum, {
        source: 'ai-approved',
        compatibleStyleIds,
        styleRef: candidate.styleRef,
        svg: candidate.svg,
        component: candidate.component,
        tags,
        notes: 'AI 生成候选经人工审核入库',
        createdAt: now,
      })
      approvedVersionId = version.versionId
      savedAsset = {
        ...target,
        name,
        description,
        version: target.version + 1,
        latestVersionNumber: nextNum,
        versions: [...target.versions, version],
        updatedAt: now,
      }
      await this.repository.replaceAsset(savedAsset, target.version)
    } else {
      const version = buildAssetVersion(1, {
        source: 'ai-approved',
        compatibleStyleIds,
        styleRef: candidate.styleRef,
        svg: candidate.svg,
        component: candidate.component,
        tags,
        notes: 'AI 生成候选经人工审核入库',
        createdAt: now,
      })
      approvedVersionId = version.versionId
      savedAsset = {
        id: randomUUID(),
        ownerId,
        name,
        kind: candidate.kind,
        description,
        status: 'active',
        version: 1,
        latestVersionNumber: 1,
        versions: [version],
        createdAt: now,
        updatedAt: now,
      }
      await this.repository.createAsset(savedAsset)
    }

    const updatedCandidate: UiAssetCandidate = {
      ...candidate,
      name,
      description,
      tags,
      status: 'approved',
      version: expectedVersion + 1,
      approvedAssetId: savedAsset.id,
      approvedVersionId,
      reviewedAt: now,
      updatedAt: now,
    }
    await this.repository.replaceAssetCandidate(updatedCandidate, expectedVersion)
    return { candidate: updatedCandidate, asset: savedAsset }
  }

  async listDocuments(ownerId: number): Promise<UiDesignDocument[]> {
    await this.ensureStarterLibrary(ownerId)
    return this.repository.listDocuments(ownerId)
  }

  async getDocument(ownerId: number, documentId: string): Promise<UiDesignDocument> {
    const document = await this.repository.getDocument(documentId, ownerId)
    if (!document) throw new UiDesignServiceError(404, '设计稿不存在')
    return document
  }

  async createDocument(ownerId: number, body: unknown): Promise<UiDesignDocument> {
    await this.ensureStarterLibrary(ownerId)
    const input = requireRecord(body, '新建设计稿', ['title', 'description', 'styleId', 'styleVersionId', 'modelId', 'artboards'])
    const title = requireString(input.title, '设计稿名称', 120)
    const description = requireString(input.description ?? '', '设计说明', 1000, true)
    const styles = await this.repository.listStyles(ownerId)
    const fallbackStyle = styles.find(s => s.status === 'active') ?? styles[0]
    if (!fallbackStyle) throw new UiDesignServiceError(400, '请先创建至少一套风格')
    const { styleRef } = input.styleId !== undefined
      ? await this.resolveStyleRef(ownerId, input.styleId, input.styleVersionId)
      : { styleRef: { styleId: fallbackStyle.id, styleVersionId: fallbackStyle.versions.at(-1)!.versionId } }
    const modelId = optionalString(input.modelId, '模型', 120) ?? defaultModel()
    const artboards = input.artboards === undefined ? [createBlankArtboard(title)] : validateArtboards(input.artboards)
    const now = nowIso()
    const document: UiDesignDocument = {
      id: randomUUID(),
      ownerId,
      title,
      description,
      status: 'active',
      version: 1,
      modelId,
      styleRef,
      artboards,
      snapshots: [],
      candidates: [],
      jobs: [],
      createdAt: now,
      updatedAt: now,
    }
    await this.repository.createDocument(document)
    return document
  }

  async listConfirmedRequirements(ownerId: number): Promise<UiConfirmedRequirementSource[]> {
    if (!this.requirements) return []
    const projects = await this.requirements.list(ownerId)
    const sources: UiConfirmedRequirementSource[] = []
    for (const project of projects) {
      for (const revision of [...project.revisions].reverse()) {
        if (!revision.confirmedAt) continue
        sources.push({
          projectId: project.id,
          revisionId: revision.id,
          title: revision.prd.title || project.title,
          summary: revision.prd.summary || project.description,
          confirmedAt: revision.confirmedAt,
          requirementCount: revision.prd.requirements.length,
        })
      }
    }
    return sources
  }

  async createDocumentFromRequirement(ownerId: number, body: unknown): Promise<UiDesignDocument> {
    if (!this.requirements) throw new UiDesignServiceError(503, '需求存储不可用')
    await this.ensureStarterLibrary(ownerId)
    const input = requireRecord(body, '从需求创建设计稿', ['projectId', 'revisionId', 'styleId', 'styleVersionId', 'modelId'])
    const projectId = requireId(input.projectId, 'projectId')
    const revisionId = requireId(input.revisionId, 'revisionId')
    const project = await this.requirements.get(projectId, ownerId)
    if (!project) throw new UiDesignServiceError(404, '需求项目不存在或无权访问')
    const revision = project.revisions.find(item => item.id === revisionId)
    if (!revision) throw new UiDesignServiceError(404, '指定的 PRD 修订不存在')

    const styles = await this.repository.listStyles(ownerId)
    const fallbackStyle = styles.find(s => s.status === 'active') ?? styles[0]
    if (!fallbackStyle) throw new UiDesignServiceError(400, '请先创建至少一套风格')
    const { styleRef } = input.styleId !== undefined
      ? await this.resolveStyleRef(ownerId, input.styleId, input.styleVersionId)
      : { styleRef: { styleId: fallbackStyle.id, styleVersionId: fallbackStyle.versions.at(-1)!.versionId } }
    const modelId = optionalString(input.modelId, '模型', 120) ?? project.modelId ?? defaultModel()
    const title = `${revision.prd.title || project.title} · UI 设计稿`.slice(0, 120)
    const summaryLines = [
      revision.prd.summary,
      ...revision.prd.requirements.slice(0, 6).map(req => `- ${req.id} ${req.title}`),
    ].filter(Boolean).join('\n').slice(0, 1000)

    const { artboards } = buildArtboardsFromRequirementRevision(project, revision)
    const now = nowIso()
    const document: UiDesignDocument = {
      id: randomUUID(),
      ownerId,
      title,
      description: summaryLines,
      status: 'active',
      version: 1,
      modelId,
      styleRef,
      artboards,
      snapshots: [],
      candidates: [],
      jobs: [],
      requirementLink: {
        projectId: project.id,
        revisionId: revision.id,
        title: revision.prd.title || project.title,
        summary: (revision.prd.summary || project.description).slice(0, 300),
      },
      createdAt: now,
      updatedAt: now,
    }
    await this.repository.createDocument(document)
    return document
  }

  async duplicateDocument(ownerId: number, documentId: string): Promise<UiDesignDocument> {
    const source = await this.getDocument(ownerId, documentId)
    const now = nowIso()
    const copy: UiDesignDocument = {
      id: randomUUID(),
      ownerId,
      title: `${source.title} (副本)`.slice(0, 120),
      description: source.description,
      status: 'active',
      version: 1,
      modelId: source.modelId,
      styleRef: { ...source.styleRef },
      artboards: structuredClone(source.artboards),
      snapshots: [],
      candidates: [],
      jobs: [],
      ...(source.requirementLink ? { requirementLink: { ...source.requirementLink } } : {}),
      createdAt: now,
      updatedAt: now,
    }
    await this.repository.createDocument(copy)
    return copy
  }

  async setDocumentStatus(ownerId: number, documentId: string, body: unknown): Promise<UiDesignDocument> {
    const input = requireRecord(body, '更新设计稿状态', ['version', 'status'])
    const expectedVersion = requireExpectedVersion(input.version)
    if (input.status !== 'active' && input.status !== 'archived') throw new UiDesignValidationError('状态无效')
    const current = await this.getDocument(ownerId, documentId)
    const updated: UiDesignDocument = {
      ...current,
      status: input.status as UiRecordStatus,
      version: expectedVersion + 1,
      updatedAt: nowIso(),
    }
    await this.repository.replaceDocument(updated, expectedVersion)
    return updated
  }

  async updateDocumentDraft(ownerId: number, documentId: string, body: unknown): Promise<UiDesignDocument> {
    const input = requireRecord(body, '保存设计稿草稿', ['version', 'title', 'description', 'modelId', 'styleId', 'styleVersionId', 'artboards'])
    const expectedVersion = requireExpectedVersion(input.version)
    const current = await this.getDocument(ownerId, documentId)
    const title = input.title === undefined ? current.title : requireString(input.title, '设计稿名称', 120)
    const description = input.description === undefined ? current.description : requireString(input.description, '设计说明', 1000, true)
    const modelId = input.modelId === undefined ? current.modelId : requireString(input.modelId, '模型', 120)
    const styleRef = input.styleId !== undefined
      ? (await this.resolveStyleRef(ownerId, input.styleId, input.styleVersionId)).styleRef
      : current.styleRef
    const artboards = input.artboards === undefined ? current.artboards : validateArtboards(input.artboards)

    if (input.artboards !== undefined) {
      const assets = await this.repository.listAssets(ownerId)
      const byId = new Map(assets.map(a => [a.id, a]))
      for (const used of collectReferencedAssets(artboards).values()) {
        const asset = byId.get(used.assetId)
        if (!asset || !asset.versions.some(v => v.versionId === used.versionId)) {
          throw new UiDesignServiceError(400, `画布引用了不存在或无权访问的资产：${used.assetId}@${used.versionId}`)
        }
      }
    }

    const updated: UiDesignDocument = {
      ...current,
      title,
      description,
      modelId,
      styleRef,
      artboards,
      version: expectedVersion + 1,
      updatedAt: nowIso(),
    }
    await this.repository.replaceDocument(updated, expectedVersion)
    return updated
  }

  async createSnapshot(ownerId: number, documentId: string, body: unknown): Promise<UiDesignDocument> {
    const input = requireRecord(body, '保存设计稿版本快照', ['version', 'label'])
    const expectedVersion = requireExpectedVersion(input.version)
    const current = await this.getDocument(ownerId, documentId)
    if (current.snapshots.length >= UI_MAX_SNAPSHOTS) throw new UiDesignServiceError(400, `版本快照数量已达上限 (${UI_MAX_SNAPSHOTS})`)
    const nextNum = (current.snapshots.at(-1)?.versionNumber ?? 0) + 1
    const label = requireString(input.label ?? `版本 v${nextNum}`, '版本标题', 80)
    const now = nowIso()
    const snapshot: UiDocumentSnapshot = {
      snapshotId: randomUUID(),
      versionNumber: nextNum,
      label,
      createdAt: now,
      styleRef: { ...current.styleRef },
      artboards: structuredClone(current.artboards),
      fingerprint: jsonDigest({ styleRef: current.styleRef, artboards: current.artboards }),
    }
    const updated: UiDesignDocument = {
      ...current,
      snapshots: [...current.snapshots, snapshot],
      version: expectedVersion + 1,
      updatedAt: now,
    }
    await this.repository.replaceDocument(updated, expectedVersion)
    return updated
  }

  async confirmSnapshot(ownerId: number, documentId: string, snapshotId: string, body: unknown): Promise<UiDesignDocument> {
    const input = requireRecord(body, '确认设计版本', ['version'])
    const expectedVersion = requireExpectedVersion(input.version)
    const current = await this.getDocument(ownerId, documentId)
    if (!current.snapshots.some(s => s.snapshotId === snapshotId)) throw new UiDesignServiceError(404, '指定版本快照不存在')
    const now = nowIso()
    const updated: UiDesignDocument = {
      ...current,
      snapshots: current.snapshots.map(s => s.snapshotId === snapshotId
        ? { ...s, confirmedForHandoff: true, confirmedAt: s.confirmedAt ?? now }
        : s),
      version: expectedVersion + 1,
      updatedAt: now,
    }
    await this.repository.replaceDocument(updated, expectedVersion)
    return updated
  }

  async startDesignGeneration(ownerId: number, documentId: string, body: unknown, token: string): Promise<UiDesignDocument> {
    const input = requireRecord(body, 'AI 生成设计稿', [
      'version', 'prompt', 'mode', 'targetArtboardId', 'targetNodeId', 'targetNodeIds', 'baseCandidateId',
      'styleId', 'styleVersionId', 'requiredAssets', 'referenceAssets', 'modelId',
    ])
    const expectedVersion = requireExpectedVersion(input.version)
    const current = await this.getDocument(ownerId, documentId)
    if (this.runningDocJobs.has(documentId) || current.jobs.some(j => j.status === 'running')) {
      throw new UiDesignServiceError(409, '当前设计稿已有正在执行的 AI 生成任务，请等待完成或取消后再试')
    }
    const prompt = requireString(input.prompt, '设计需求描述', 4000)
    const rawMode = input.mode === undefined ? 'new-artboard' : input.mode
    if (rawMode !== 'new-artboard' && rawMode !== 'regenerate-artboard' && rawMode !== 'refine-node') {
      throw new UiDesignValidationError('mode 必须为 new-artboard、regenerate-artboard 或 refine-node')
    }
    const mode: UiDesignGenerationMode = rawMode

    let targetArtboard: UiArtboard | undefined
    let locatedRegion: LocatedTargetRegion | undefined
    let baseRefineCandidate: UiDesignCandidate | undefined
    if (mode === 'regenerate-artboard' || mode === 'refine-node') {
      const targetId = requireId(input.targetArtboardId, 'targetArtboardId')
      targetArtboard = current.artboards.find(b => b.id === targetId)
      if (!targetArtboard) throw new UiDesignServiceError(404, mode === 'refine-node' ? '要优化的目标画板不存在' : '要重生成的目标画板不存在')
    }
    if (mode === 'refine-node') {
      if (typeof this.model.refineDesignRegion !== 'function') {
        throw new UiDesignServiceError(503, '当前模型适配器不支持局部区域优化')
      }
      if (input.baseCandidateId !== undefined) {
        const baseId = requireId(input.baseCandidateId, 'baseCandidateId')
        baseRefineCandidate = current.candidates.find(c => c.id === baseId)
        if (!baseRefineCandidate || baseRefineCandidate.status !== 'pending' || baseRefineCandidate.mode !== 'refine-node' || !baseRefineCandidate.refinedNodes?.length) {
          throw new UiDesignServiceError(409, '用于继续微调的候选结果不存在或已处理')
        }
        if (baseRefineCandidate.targetArtboardId !== targetArtboard!.id) {
          throw new UiDesignServiceError(400, '继续微调的目标画板与原候选不一致')
        }
      }
      let rawNodeIds: string[]
      if (input.targetNodeIds !== undefined) {
        rawNodeIds = requireStringArray(input.targetNodeIds, 'targetNodeIds', 12, 80)
      } else if (input.targetNodeId !== undefined) {
        rawNodeIds = [requireId(input.targetNodeId, 'targetNodeId')]
      } else if (baseRefineCandidate?.targetNodeIds?.length) {
        rawNodeIds = baseRefineCandidate.targetNodeIds
      } else if (baseRefineCandidate?.targetNodeId) {
        rawNodeIds = [baseRefineCandidate.targetNodeId]
      } else {
        throw new UiDesignValidationError('局部优化模式必须指定至少 1 个目标节点 (targetNodeId / targetNodeIds)')
      }
      try {
        locatedRegion = locateTargetRegion(targetArtboard!, rawNodeIds)
      } catch (error) {
        if (error instanceof UiDesignRegionConflictError) {
          throw new UiDesignServiceError(404, error.message, error.code)
        }
        throw error
      }
    }

    const { style, styleRef } = input.styleId !== undefined
      ? await this.resolveStyleRef(ownerId, input.styleId, input.styleVersionId)
      : await this.resolveStyleRef(ownerId, current.styleRef.styleId, current.styleRef.styleVersionId)
    const styleVersion = style.versions.find(v => v.versionId === styleRef.styleVersionId)!
    const modelId = optionalString(input.modelId, '模型', 120) ?? current.modelId ?? defaultModel()

    const requiredAssetRefs = normalizeAssetRefs(input.requiredAssets, '必用资产')
    const referenceAssetRefs = normalizeAssetRefs(input.referenceAssets, '参考资产')
    const catalog = await this.repository.listAssets(ownerId)
    const byId = new Map(catalog.map(a => [a.id, a]))

    const resolveBoundAssets = (refs: UiAssetRef[], strictCompatibility: boolean) => refs.map(ref => {
      const asset = byId.get(ref.assetId)
      if (!asset) throw new UiDesignServiceError(400, `指定资产不存在或不属于当前用户：${ref.assetId}`)
      const version = asset.versions.find(v => v.versionId === ref.versionId)
      if (!version) throw new UiDesignServiceError(400, `资产「${asset.name}」不存在指定版本：${ref.versionId}`)
      if (asset.kind !== ref.kind) throw new UiDesignServiceError(400, `资产「${asset.name}」类型不匹配`)
      if (strictCompatibility && version.compatibleStyleIds?.length && !version.compatibleStyleIds.includes(style.id)) {
        throw new UiDesignServiceError(400, `必用资产「${asset.name}」与所选风格「${style.name}」不兼容，请更换兼容资产或切换风格`)
      }
      return { ref, asset }
    })

    const resolvedRequired = resolveBoundAssets(requiredAssetRefs, true)
    const resolvedReference = resolveBoundAssets(referenceAssetRefs, false)

    const assessment = mode === 'refine-node'
      ? { multiPage: false, estimatedCount: 1, reason: 'local-refine' }
      : shouldUseMultiPageBatch(prompt, mode)
    const remainingRoom = Math.max(0, UI_MAX_ARTBOARDS - current.artboards.length)
    const useBatch = mode !== 'refine-node'
      && assessment.multiPage
      && typeof this.model.planDesignScreens === 'function'
      && remainingRoom >= 2

    const jobId = randomUUID()
    const startedAt = nowIso()
    const job: UiDesignJob = {
      id: jobId,
      ownerId,
      kind: 'generate-design',
      documentId,
      baseDocumentVersion: expectedVersion,
      modelId,
      prompt,
      styleRef,
      requiredAssets: requiredAssetRefs,
      referenceAssets: referenceAssetRefs,
      status: 'running',
      strategy: mode === 'refine-node' ? 'refine-node' : (useBatch ? 'multi-batch' : 'single'),
      ...(targetArtboard ? { targetArtboardId: targetArtboard.id } : {}),
      ...(locatedRegion ? { targetNodeIds: locatedRegion.orderedNodeIds } : {}),
      ...(baseRefineCandidate ? { baseCandidateId: baseRefineCandidate.id } : {}),
      startedAt,
    }
    const nextJobs = [job, ...current.jobs].slice(0, UI_MAX_JOBS)
    const queued: UiDesignDocument = {
      ...current,
      jobs: nextJobs,
      version: expectedVersion + 1,
      updatedAt: startedAt,
    }
    await this.repository.replaceDocument(queued, expectedVersion)

    const nextArtboardX = targetArtboard
      ? targetArtboard.x
      : current.artboards.reduce((acc, board) => Math.max(acc, board.x + board.width + 80), 80)
    const nextArtboardY = targetArtboard ? targetArtboard.y : 80

    const controller = new AbortController()
    const promise = (async () => {
      if (mode === 'refine-node') {
        const board = targetArtboard!
        const region = locatedRegion!
        try {
          const priorHistory: UiRefinementTurn[] = baseRefineCandidate
            ? (baseRefineCandidate.refinementHistory?.length
              ? baseRefineCandidate.refinementHistory
              : [{ prompt: baseRefineCandidate.prompt, at: baseRefineCandidate.createdAt }])
            : []
          const effectiveTargetNodes = baseRefineCandidate?.refinedNodes?.length
            ? structuredClone(baseRefineCandidate.refinedNodes)
            : region.targetNodes

          const output = await this.model.refineDesignRegion!({
            resourceId: `${documentId}:${jobId}:refine:${region.orderedNodeIds[0]}`,
            revision: queued.version,
            modelId,
            prompt,
            artboard: {
              id: board.id,
              name: board.name,
              width: board.width,
              height: board.height,
              devicePreset: board.devicePreset,
              backgroundToken: board.backgroundToken,
            },
            ancestorPath: region.ancestorPath,
            siblings: region.siblings,
            targetNodes: effectiveTargetNodes,
            isMultiSelect: region.orderedNodeIds.length > 1,
            parentDepth: region.parentDepth,
            nonTargetNodeCount: region.nonTargetNodeCount,
            nonTargetNodeIds: [...region.nonTargetNodeIds],
            remainingNodeBudget: region.remainingNodeBudget,
            remainingDepthBudget: region.remainingDepthBudget,
            ...(priorHistory.length ? { refinementHistory: priorHistory } : {}),
            style,
            styleVersion,
            requiredAssets: resolvedRequired,
            referenceAssets: resolvedReference,
            catalog,
          }, { token, root: this.root, signal: controller.signal })

          const syntheticBoard: UiArtboard = {
            ...board,
            children: output.nodes,
          }
          const compliance = evaluateCompliance([syntheticBoard], style.id, requiredAssetRefs, referenceAssetRefs, catalog)
          const candidateId = randomUUID()
          const finishedAt = nowIso()
          const nextHistory: UiRefinementTurn[] = [
            ...priorHistory,
            { prompt, at: finishedAt, ...(output.summary ? { summary: output.summary } : {}) },
          ]
          const candidate: UiDesignCandidate = {
            id: candidateId,
            jobId,
            mode: 'refine-node',
            targetArtboardId: board.id,
            targetNodeId: region.orderedNodeIds[0],
            targetNodeIds: region.orderedNodeIds,
            ...(region.parentNodeId ? { targetParentNodeId: region.parentNodeId } : {}),
            targetNodeLabel: region.targetLabel,
            targetFingerprint: baseRefineCandidate?.targetFingerprint ?? region.targetFingerprint,
            refinedNodes: output.nodes,
            refinementHistory: nextHistory,
            ...(baseRefineCandidate ? { parentCandidateId: baseRefineCandidate.id } : {}),
            baseDocumentVersion: expectedVersion,
            prompt,
            styleRef,
            requiredAssets: requiredAssetRefs,
            referenceAssets: referenceAssetRefs,
            artboards: [],
            compliance,
            status: 'pending',
            createdAt: finishedAt,
          }
          await this.updateDocumentWithRetry(ownerId, documentId, latest => ({
            ...latest,
            candidates: [
              candidate,
              ...latest.candidates.map(existing => baseRefineCandidate && existing.id === baseRefineCandidate.id && existing.status === 'pending'
                ? { ...existing, status: 'discarded' as const, resolvedAt: finishedAt }
                : existing),
            ].slice(0, UI_MAX_CANDIDATES),
            jobs: latest.jobs.map(item => item.id === jobId
              ? { ...item, status: 'completed', endedAt: finishedAt, candidateId, agentRunId: output.agentRunId }
              : item),
            updatedAt: finishedAt,
          }))
        } catch (error) {
          const finishedAt = nowIso()
          const message = error instanceof Error ? error.message : 'AI 局部区域优化失败'
          await this.updateDocumentWithRetry(ownerId, documentId, latest => ({
            ...latest,
            jobs: latest.jobs.map(item => item.id === jobId
              ? { ...item, status: controller.signal.aborted ? 'cancelled' : 'failed', endedAt: finishedAt, error: message }
              : item),
            updatedAt: finishedAt,
          })).catch(() => {})
        } finally {
          if (this.runningDocJobs.get(documentId)?.jobId === jobId) {
            this.runningDocJobs.delete(documentId)
          }
        }
        return
      }
      if (useBatch) {
        await this.executeMultiBatchGeneration({
          ownerId,
          documentId,
          jobId,
          expectedVersion,
          queuedVersion: queued.version,
          modelId,
          prompt,
          style,
          styleRef,
          styleVersion,
          requiredAssetRefs,
          referenceAssetRefs,
          resolvedRequired,
          resolvedReference,
          catalog,
          nextArtboardX,
          nextArtboardY,
          estimatedCount: assessment.estimatedCount,
          maxScreens: Math.min(UI_MAX_BATCH_SLOTS, remainingRoom),
          token,
          controller,
        })
        return
      }
      try {
        const output = await this.model.generateDesign({
          resourceId: documentId,
          revision: queued.version,
          modelId,
          prompt,
          mode,
          targetArtboard,
          nextArtboardX,
          nextArtboardY,
          singleArtboard: mode === 'regenerate-artboard',
          style,
          styleVersion,
          requiredAssets: resolvedRequired,
          referenceAssets: resolvedReference,
          catalog,
        }, { token, root: this.root, signal: controller.signal })

        const compliance = evaluateCompliance(output.artboards, style.id, requiredAssetRefs, referenceAssetRefs, catalog)
        const candidateId = randomUUID()
        const finishedAt = nowIso()
        const candidate: UiDesignCandidate = {
          id: candidateId,
          jobId,
          mode,
          ...(targetArtboard ? { targetArtboardId: targetArtboard.id } : {}),
          baseDocumentVersion: expectedVersion,
          prompt,
          styleRef,
          requiredAssets: requiredAssetRefs,
          referenceAssets: referenceAssetRefs,
          artboards: output.artboards,
          compliance,
          status: 'pending',
          createdAt: finishedAt,
        }
        await this.updateDocumentWithRetry(ownerId, documentId, latest => ({
          ...latest,
          candidates: [candidate, ...latest.candidates].slice(0, UI_MAX_CANDIDATES),
          jobs: latest.jobs.map(item => item.id === jobId
            ? { ...item, status: 'completed', endedAt: finishedAt, candidateId, agentRunId: output.agentRunId }
            : item),
          updatedAt: finishedAt,
        }))
      } catch (error) {
        const finishedAt = nowIso()
        const message = error instanceof Error ? error.message : 'AI 设计稿生成失败'
        await this.updateDocumentWithRetry(ownerId, documentId, latest => ({
          ...latest,
          jobs: latest.jobs.map(item => item.id === jobId
            ? { ...item, status: controller.signal.aborted ? 'cancelled' : 'failed', endedAt: finishedAt, error: message }
            : item),
          updatedAt: finishedAt,
        })).catch(() => {})
      } finally {
        if (this.runningDocJobs.get(documentId)?.jobId === jobId) {
          this.runningDocJobs.delete(documentId)
        }
      }
    })()
    this.runningDocJobs.set(documentId, { jobId, controller, promise })
    return queued
  }

  private async executeMultiBatchGeneration(params: {
    ownerId: number
    documentId: string
    jobId: string
    expectedVersion: number
    queuedVersion: number
    modelId: string
    prompt: string
    style: UiStyle
    styleRef: UiStyleRef
    styleVersion: UiStyle['versions'][number]
    requiredAssetRefs: UiAssetRef[]
    referenceAssetRefs: UiAssetRef[]
    resolvedRequired: { ref: UiAssetRef; asset: UiAsset }[]
    resolvedReference: { ref: UiAssetRef; asset: UiAsset }[]
    catalog: UiAsset[]
    nextArtboardX: number
    nextArtboardY: number
    estimatedCount: number
    maxScreens: number
    token: string
    controller: AbortController
  }): Promise<void> {
    const {
      ownerId, documentId, jobId, expectedVersion, queuedVersion, modelId, prompt,
      style, styleRef, styleVersion, requiredAssetRefs, referenceAssetRefs,
      resolvedRequired, resolvedReference, catalog, nextArtboardX, nextArtboardY,
      estimatedCount, maxScreens, token, controller,
    } = params

    // Serialize document writes across parallel slot workers to eliminate CAS contention
    let writeChain: Promise<unknown> = Promise.resolve()
    const persistProgress = (mutate: (latest: UiDesignDocument) => UiDesignDocument): Promise<UiDesignDocument> => {
      const next = writeChain.then(() => this.updateDocumentWithRetry(ownerId, documentId, mutate))
      writeChain = next.then(() => undefined, () => undefined)
      return next
    }

    const slotBoards = new Map<string, UiArtboard>()
    const candidateId = randomUUID()
    let slots: UiDesignJobSlot[] = []
    let sharedLayout = ''
    let plannerRunId: string | undefined

    try {
      let plannedScreens
      try {
        const planOutput = await this.model.planDesignScreens!({
          resourceId: `${documentId}:${jobId}:plan`,
          revision: queuedVersion,
          modelId,
          prompt,
          estimatedCount,
          maxScreens,
          style,
          styleVersion,
          requiredAssets: resolvedRequired,
          referenceAssets: resolvedReference,
        }, { token, root: this.root, signal: controller.signal })
        plannedScreens = planOutput.screens
        sharedLayout = planOutput.sharedLayout
        plannerRunId = planOutput.agentRunId
      } catch (planError) {
        if (controller.signal.aborted) throw planError
        const fallback = buildFallbackScreenPlan(prompt, estimatedCount, requiredAssetRefs)
        plannedScreens = fallback.screens
        sharedLayout = fallback.sharedLayout
      }

      slots = materializePlannedSlots(plannedScreens, nextArtboardX, nextArtboardY, requiredAssetRefs, maxScreens)
      const plannedAt = nowIso()
      const initialCompliance = evaluateCompliance([], style.id, requiredAssetRefs, referenceAssetRefs, catalog)
      const initialCandidate: UiDesignCandidate = {
        id: candidateId,
        jobId,
        mode: 'new-artboard',
        baseDocumentVersion: expectedVersion,
        prompt,
        styleRef,
        requiredAssets: requiredAssetRefs,
        referenceAssets: referenceAssetRefs,
        artboards: [],
        compliance: initialCompliance,
        status: 'pending',
        inProgress: true,
        createdAt: plannedAt,
      }

      await persistProgress(latest => ({
        ...latest,
        candidates: [initialCandidate, ...latest.candidates].slice(0, UI_MAX_CANDIDATES),
        jobs: latest.jobs.map(item => item.id === jobId
          ? { ...item, sharedLayout, slots: slots.map(s => ({ ...s })), candidateId, ...(plannerRunId ? { agentRunId: plannerRunId } : {}) }
          : item),
        updatedAt: plannedAt,
      }))

      // Bounded parallel multi-session worker pool
      let nextCursor = 0
      const concurrency = Math.min(this.batchConcurrency, slots.length)
      const slotStates = new Map<string, UiDesignJobSlot>(slots.map(s => [s.slotId, { ...s }]))

      const syncSnapshot = () => {
        const orderedSlots = slots.map(s => ({ ...slotStates.get(s.slotId)! }))
        const orderedArtboards = slots
          .map(s => slotBoards.get(s.slotId))
          .filter((b): b is UiArtboard => Boolean(b))
        const compliance = evaluateCompliance(orderedArtboards, style.id, requiredAssetRefs, referenceAssetRefs, catalog)
        return { orderedSlots, orderedArtboards, compliance }
      }

      const worker = async () => {
        while (nextCursor < slots.length) {
          if (controller.signal.aborted) break
          const slotIndex = nextCursor++
          const slot = slots[slotIndex]
          const slotStartedAt = nowIso()
          slotStates.set(slot.slotId, { ...slotStates.get(slot.slotId)!, status: 'running', startedAt: slotStartedAt, error: undefined })
          await persistProgress(latest => {
            const { orderedSlots } = syncSnapshot()
            return {
              ...latest,
              jobs: latest.jobs.map(item => item.id === jobId ? { ...item, slots: orderedSlots } : item),
              updatedAt: slotStartedAt,
            }
          }).catch(() => {})

          try {
            const slotReqSet = new Set(slot.requiredAssetIds ?? [])
            const slotRequired = resolvedRequired.filter(item => slotReqSet.has(item.ref.assetId))
            const output = await this.model.generateDesign({
              resourceId: `${documentId}:${jobId}:${slot.slotId}`,
              revision: queuedVersion,
              modelId,
              prompt,
              mode: 'new-artboard',
              nextArtboardX: slot.x,
              nextArtboardY: slot.y,
              singleArtboard: true,
              screenPlan: {
                slotId: slot.slotId,
                name: slot.name,
                description: slot.description,
                width: slot.width,
                height: slot.height,
                devicePreset: slot.devicePreset,
                sharedLayout,
                slotIndex,
                totalSlots: slots.length,
              },
              style,
              styleVersion,
              requiredAssets: slotRequired,
              referenceAssets: resolvedReference,
              catalog,
            }, { token, root: this.root, signal: controller.signal })

            const rawBoard = output.artboards[0]
            const safeBoardId = `${slot.slotId}-${rawBoard.id}`.slice(0, 80)
            const normalizedBoard: UiArtboard = {
              ...rawBoard,
              id: safeBoardId,
              x: slot.x,
              y: slot.y,
            }
            slotBoards.set(slot.slotId, normalizedBoard)
            const slotEndedAt = nowIso()
            slotStates.set(slot.slotId, {
              ...slotStates.get(slot.slotId)!,
              status: 'completed',
              endedAt: slotEndedAt,
              artboardId: normalizedBoard.id,
              agentRunId: output.agentRunId,
              error: undefined,
            })

            await persistProgress(latest => {
              const { orderedSlots, orderedArtboards, compliance } = syncSnapshot()
              return {
                ...latest,
                candidates: latest.candidates.map(c => c.id === candidateId
                  ? { ...c, artboards: orderedArtboards, compliance }
                  : c),
                jobs: latest.jobs.map(item => item.id === jobId ? { ...item, slots: orderedSlots } : item),
                updatedAt: slotEndedAt,
              }
            })
          } catch (slotError) {
            const slotEndedAt = nowIso()
            const aborted = controller.signal.aborted
            const message = aborted ? '用户已取消生成任务' : (slotError instanceof Error ? slotError.message : '页面生成失败')
            slotStates.set(slot.slotId, {
              ...slotStates.get(slot.slotId)!,
              status: aborted ? 'cancelled' : 'failed',
              endedAt: slotEndedAt,
              error: message,
            })
            await persistProgress(latest => {
              const { orderedSlots } = syncSnapshot()
              return {
                ...latest,
                jobs: latest.jobs.map(item => item.id === jobId ? { ...item, slots: orderedSlots } : item),
                updatedAt: slotEndedAt,
              }
            }).catch(() => {})
          }
        }
      }

      await Promise.all(Array.from({ length: concurrency }, () => worker()))

      const finishedAt = nowIso()
      for (const slot of slots) {
        const currentState = slotStates.get(slot.slotId)!
        if (currentState.status === 'queued' || currentState.status === 'running') {
          slotStates.set(slot.slotId, {
            ...currentState,
            status: controller.signal.aborted ? 'cancelled' : 'failed',
            endedAt: finishedAt,
            error: controller.signal.aborted ? '用户已取消生成任务' : '页面未完成生成',
          })
        }
      }

      const { orderedSlots, orderedArtboards, compliance } = syncSnapshot()
      const completedCount = orderedArtboards.length
      const failedCount = orderedSlots.filter(s => s.status === 'failed').length
      const firstError = orderedSlots.find(s => s.error)?.error
      const finalStatus = controller.signal.aborted
        ? 'cancelled'
        : completedCount > 0
          ? 'completed'
          : 'failed'
      const summaryError = controller.signal.aborted
        ? (completedCount > 0 ? `已取消剩余任务（已保留 ${completedCount}/${orderedSlots.length} 页已完成画板）` : '用户已取消生成任务')
        : failedCount > 0 && completedCount > 0
          ? `已完成 ${completedCount}/${orderedSlots.length} 页，${failedCount} 页失败，可单独重试失败页面或直接采纳已生成画板`
          : completedCount === 0
            ? (firstError ?? '批量设计稿生成失败')
            : undefined

      await persistProgress(latest => ({
        ...latest,
        candidates: completedCount > 0
          ? latest.candidates.map(c => c.id === candidateId
            ? { ...c, artboards: orderedArtboards, compliance, inProgress: false }
            : c)
          : latest.candidates.filter(c => c.id !== candidateId),
        jobs: latest.jobs.map(item => item.id === jobId
          ? {
            ...item,
            status: finalStatus,
            endedAt: finishedAt,
            slots: orderedSlots,
            ...(completedCount === 0 ? { candidateId: undefined } : {}),
            ...(summaryError ? { error: summaryError } : { error: undefined }),
          }
          : item),
        updatedAt: finishedAt,
      }))
    } catch (error) {
      const finishedAt = nowIso()
      const message = error instanceof Error ? error.message : 'AI 批量设计稿生成失败'
      await persistProgress(latest => ({
        ...latest,
        candidates: latest.candidates.filter(c => !(c.id === candidateId && c.artboards.length === 0)),
        jobs: latest.jobs.map(item => item.id === jobId
          ? {
            ...item,
            status: controller.signal.aborted ? 'cancelled' : 'failed',
            endedAt: finishedAt,
            error: message,
          }
          : item),
        updatedAt: finishedAt,
      })).catch(() => {})
    } finally {
      if (this.runningDocJobs.get(documentId)?.jobId === jobId) {
        this.runningDocJobs.delete(documentId)
      }
    }
  }

  async retryDocumentJobSlot(
    ownerId: number,
    documentId: string,
    jobId: string,
    slotId: string,
    token: string,
  ): Promise<UiDesignDocument> {
    const current = await this.getDocument(ownerId, documentId)
    if (this.runningDocJobs.has(documentId) || current.jobs.some(j => j.status === 'running')) {
      throw new UiDesignServiceError(409, '当前设计稿已有正在执行的 AI 生成任务，请等待完成或取消后再试')
    }
    const job = current.jobs.find(j => j.id === jobId)
    if (!job || !job.slots?.length) throw new UiDesignServiceError(404, '未找到支持分页重试的生成任务')
    const slotIndex = job.slots.findIndex(s => s.slotId === slotId)
    if (slotIndex < 0) throw new UiDesignServiceError(404, '指定的页面槽位不存在')
    const slot = job.slots[slotIndex]
    if (slot.status === 'completed') throw new UiDesignServiceError(400, '该页面已生成成功，无需重试')

    const existingCandidate = job.candidateId
      ? current.candidates.find(c => c.id === job.candidateId)
      : undefined
    if (existingCandidate && existingCandidate.status !== 'pending') {
      throw new UiDesignServiceError(409, '对应候选设计稿已处理，无法单独重试子页面')
    }

    const { style, styleRef } = await this.resolveStyleRef(ownerId, job.styleRef.styleId, job.styleRef.styleVersionId)
    const styleVersion = style.versions.find(v => v.versionId === styleRef.styleVersionId)!
    const catalog = await this.repository.listAssets(ownerId)
    const byId = new Map(catalog.map(a => [a.id, a]))
    const resolveExistingRefs = (refs: UiAssetRef[]) => refs.flatMap(ref => {
      const asset = byId.get(ref.assetId)
      return asset ? [{ ref, asset }] : []
    })
    const resolvedRequired = resolveExistingRefs(job.requiredAssets)
    const resolvedReference = resolveExistingRefs(job.referenceAssets)

    const candidateId = existingCandidate?.id ?? randomUUID()
    const startedAt = nowIso()
    const slotReqSet = new Set(slot.requiredAssetIds ?? [])
    const slotRequired = resolvedRequired.filter(item => slotReqSet.has(item.ref.assetId))
    const totalSlots = job.slots.length

    const queued = await this.updateDocumentWithRetry(ownerId, documentId, latest => {
      const hasCand = latest.candidates.some(c => c.id === candidateId)
      const nextCandidates = hasCand
        ? latest.candidates.map(c => c.id === candidateId ? { ...c, inProgress: true } : c)
        : [{
          id: candidateId,
          jobId,
          mode: 'new-artboard' as const,
          baseDocumentVersion: job.baseDocumentVersion ?? latest.version,
          prompt: job.prompt,
          styleRef,
          requiredAssets: job.requiredAssets,
          referenceAssets: job.referenceAssets,
          artboards: [],
          compliance: evaluateCompliance([], style.id, job.requiredAssets, job.referenceAssets, catalog),
          status: 'pending' as const,
          inProgress: true,
          createdAt: startedAt,
        }, ...latest.candidates].slice(0, UI_MAX_CANDIDATES)
      return {
        ...latest,
        candidates: nextCandidates,
        jobs: latest.jobs.map(item => item.id === jobId
          ? {
            ...item,
            status: 'running',
            endedAt: undefined,
            error: undefined,
            candidateId,
            slots: item.slots?.map(s => s.slotId === slotId
              ? { ...s, status: 'running', startedAt, endedAt: undefined, error: undefined }
              : s),
          }
          : item),
        updatedAt: startedAt,
      }
    })

    const controller = new AbortController()
    const promise = (async () => {
      try {
        const output = await this.model.generateDesign({
          resourceId: `${documentId}:${jobId}:${slotId}:retry-${randomUUID().slice(0, 6)}`,
          revision: queued.version,
          modelId: job.modelId,
          prompt: job.prompt,
          mode: 'new-artboard',
          nextArtboardX: slot.x,
          nextArtboardY: slot.y,
          singleArtboard: true,
          screenPlan: {
            slotId: slot.slotId,
            name: slot.name,
            description: slot.description,
            width: slot.width,
            height: slot.height,
            devicePreset: slot.devicePreset,
            sharedLayout: job.sharedLayout,
            slotIndex,
            totalSlots,
          },
          style,
          styleVersion,
          requiredAssets: slotRequired,
          referenceAssets: resolvedReference,
          catalog,
        }, { token, root: this.root, signal: controller.signal })

        const rawBoard = output.artboards[0]
        const normalizedBoard: UiArtboard = {
          ...rawBoard,
          id: `${slot.slotId}-${rawBoard.id}`.slice(0, 80),
          x: slot.x,
          y: slot.y,
        }
        const finishedAt = nowIso()

        await this.updateDocumentWithRetry(ownerId, documentId, latest => {
          const latestJob = latest.jobs.find(item => item.id === jobId)
          const updatedSlots = (latestJob?.slots ?? []).map(s => s.slotId === slotId
            ? { ...s, status: 'completed' as const, endedAt: finishedAt, artboardId: normalizedBoard.id, agentRunId: output.agentRunId, error: undefined }
            : s)
          const existingCand = latest.candidates.find(c => c.id === candidateId)
          const boardById = new Map((existingCand?.artboards ?? []).map(b => [b.id, b]))
          boardById.set(normalizedBoard.id, normalizedBoard)
          const orderedArtboards = updatedSlots
            .map(s => s.artboardId ? boardById.get(s.artboardId) : undefined)
            .filter((b): b is UiArtboard => Boolean(b))
          const compliance = evaluateCompliance(orderedArtboards, style.id, job.requiredAssets, job.referenceAssets, catalog)
          const remainingFailed = updatedSlots.filter(s => s.status === 'failed' || s.status === 'cancelled').length
          const summaryError = remainingFailed > 0
            ? `已完成 ${orderedArtboards.length}/${updatedSlots.length} 页，${remainingFailed} 页未完成，可继续单独重试或直接采纳已生成画板`
            : undefined
          return {
            ...latest,
            candidates: latest.candidates.map(c => c.id === candidateId
              ? { ...c, artboards: orderedArtboards, compliance, inProgress: false }
              : c),
            jobs: latest.jobs.map(item => item.id === jobId
              ? { ...item, status: 'completed', endedAt: finishedAt, slots: updatedSlots, error: summaryError }
              : item),
            updatedAt: finishedAt,
          }
        })
      } catch (error) {
        const finishedAt = nowIso()
        const aborted = controller.signal.aborted
        const message = aborted ? '用户已取消生成任务' : (error instanceof Error ? error.message : '页面重试生成失败')
        await this.updateDocumentWithRetry(ownerId, documentId, latest => {
          const latestJob = latest.jobs.find(item => item.id === jobId)
          const updatedSlots = (latestJob?.slots ?? []).map(s => s.slotId === slotId
            ? { ...s, status: aborted ? 'cancelled' as const : 'failed' as const, endedAt: finishedAt, error: message }
            : s)
          const existingCand = latest.candidates.find(c => c.id === candidateId)
          const completedCount = existingCand?.artboards.length ?? 0
          return {
            ...latest,
            candidates: completedCount > 0
              ? latest.candidates.map(c => c.id === candidateId ? { ...c, inProgress: false } : c)
              : latest.candidates.filter(c => c.id !== candidateId),
            jobs: latest.jobs.map(item => item.id === jobId
              ? {
                ...item,
                status: aborted ? 'cancelled' : completedCount > 0 ? 'completed' : 'failed',
                endedAt: finishedAt,
                slots: updatedSlots,
                error: completedCount > 0 ? `单页重试失败（${slot.name}：${message}），已保留其余 ${completedCount} 页画板` : message,
              }
              : item),
            updatedAt: finishedAt,
          }
        }).catch(() => {})
      } finally {
        if (this.runningDocJobs.get(documentId)?.jobId === jobId) {
          this.runningDocJobs.delete(documentId)
        }
      }
    })()

    this.runningDocJobs.set(documentId, { jobId, controller, promise })
    return queued
  }

  private async updateDocumentWithRetry(
    ownerId: number,
    documentId: string,
    mutate: (latest: UiDesignDocument) => UiDesignDocument,
  ): Promise<UiDesignDocument> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const latest = await this.repository.getDocument(documentId, ownerId)
      if (!latest) throw new UiDesignServiceError(404, '设计稿不存在')
      const next = { ...mutate(latest), version: latest.version + 1 }
      try {
        await this.repository.replaceDocument(next, latest.version)
        return next
      } catch (error) {
        if (error instanceof UiDesignConflictError && attempt < 4) continue
        throw error
      }
    }
    throw new UiDesignConflictError()
  }

  async cancelDocumentJob(ownerId: number, documentId: string, jobId: string): Promise<UiDesignDocument> {
    const current = await this.getDocument(ownerId, documentId)
    const job = current.jobs.find(j => j.id === jobId)
    if (!job) throw new UiDesignServiceError(404, '生成任务不存在')
    const running = this.runningDocJobs.get(documentId)
    if (running && running.jobId === jobId) {
      running.controller.abort(new Error('用户已取消生成任务'))
      await running.promise.catch(() => {})
      return this.getDocument(ownerId, documentId)
    }
    if (job.status !== 'running') return current
    return this.updateDocumentWithRetry(ownerId, documentId, latest => ({
      ...latest,
      jobs: latest.jobs.map(item => item.id === jobId ? { ...item, status: 'cancelled', endedAt: nowIso(), error: '用户已取消生成任务' } : item),
      updatedAt: nowIso(),
    }))
  }

  async resolveCandidate(ownerId: number, documentId: string, candidateId: string, body: unknown): Promise<UiDesignDocument> {
    const input = requireRecord(body, '处理设计候选', ['version', 'action', 'adoptStyle', 'conflictStrategy'])
    const expectedVersion = requireExpectedVersion(input.version)
    if (input.action !== 'adopt' && input.action !== 'discard') throw new UiDesignValidationError('action 必须为 adopt 或 discard')
    const rawStrategy = input.conflictStrategy === undefined ? 'strict' : input.conflictStrategy
    if (rawStrategy !== 'strict' && rawStrategy !== 'force-replace' && rawStrategy !== 'insert-as-new') {
      throw new UiDesignValidationError('conflictStrategy 必须为 strict、force-replace 或 insert-as-new')
    }
    const conflictStrategy: UiRefineConflictStrategy = rawStrategy

    const current = await this.getDocument(ownerId, documentId)
    const candidate = current.candidates.find(item => item.id === candidateId)
    if (!candidate) throw new UiDesignServiceError(404, '候选设计稿不存在')
    if (candidate.status !== 'pending') throw new UiDesignServiceError(409, '该候选设计稿已处理')
    if (candidate.inProgress || current.jobs.some(j => j.id === candidate.jobId && j.status === 'running')) {
      throw new UiDesignServiceError(409, '批量生成任务仍在执行中，请等待完成或先取消后再处理候选稿')
    }
    const isLocalRefine = candidate.mode === 'refine-node'
    if (input.action === 'adopt') {
      if (isLocalRefine && (!candidate.refinedNodes || candidate.refinedNodes.length === 0)) {
        throw new UiDesignServiceError(400, '当前局部优化候选不包含可应用的节点')
      }
      if (!isLocalRefine && candidate.artboards.length === 0) {
        throw new UiDesignServiceError(400, '当前候选设计稿没有已完成的画板可供采纳')
      }
    }

    const now = nowIso()
    if (input.action === 'discard') {
      const updated: UiDesignDocument = {
        ...current,
        candidates: current.candidates.map(item => item.id === candidateId ? { ...item, status: 'discarded', resolvedAt: now } : item),
        version: expectedVersion + 1,
        updatedAt: now,
      }
      await this.repository.replaceDocument(updated, expectedVersion)
      return updated
    }

    let nextArtboards: UiArtboard[]
    if (isLocalRefine) {
      const targetBoard = current.artboards.find(board => board.id === candidate.targetArtboardId)
      if (!targetBoard) {
        throw new UiDesignServiceError(409, '原目标画板已被删除，无法应用局部优化结果', 'TARGET_ARTBOARD_MISSING')
      }
      const targetNodeIds = candidate.targetNodeIds?.length
        ? candidate.targetNodeIds
        : (candidate.targetNodeId ? [candidate.targetNodeId] : [])
      try {
        const merged = applyRefinedRegionToArtboard(targetBoard, {
          targetNodeIds,
          targetParentNodeId: candidate.targetParentNodeId,
          expectedFingerprint: candidate.targetFingerprint,
          refinedNodes: candidate.refinedNodes!,
          conflictStrategy,
        })
        nextArtboards = current.artboards.map(board => board.id === targetBoard.id ? merged.artboard : board)
      } catch (error) {
        if (error instanceof UiDesignRegionConflictError) {
          throw new UiDesignServiceError(409, error.message, error.code)
        }
        throw error
      }
    } else if (candidate.mode === 'regenerate-artboard' && candidate.targetArtboardId && current.artboards.some(b => b.id === candidate.targetArtboardId)) {
      const replacement = candidate.artboards[0]
      nextArtboards = current.artboards.map(board => board.id === candidate.targetArtboardId
        ? { ...structuredClone(replacement), id: board.id, x: board.x, y: board.y }
        : board)
    } else {
      const appended = deduplicateArtboardIds(structuredClone(candidate.artboards), current.artboards)
      if (current.artboards.length + appended.length > UI_MAX_ARTBOARDS) {
        throw new UiDesignServiceError(400, `采纳后画板数量将超过上限 (${UI_MAX_ARTBOARDS})，请先删减画板`)
      }
      nextArtboards = [...current.artboards, ...appended]
    }

    const nextStyleRef = isLocalRefine
      ? (input.adoptStyle === true ? { ...candidate.styleRef } : current.styleRef)
      : (input.adoptStyle === false ? current.styleRef : { ...candidate.styleRef })
    const updated: UiDesignDocument = {
      ...current,
      styleRef: nextStyleRef,
      artboards: nextArtboards,
      candidates: current.candidates.map(item => item.id === candidateId ? { ...item, status: 'adopted', resolvedAt: now } : item),
      version: expectedVersion + 1,
      updatedAt: now,
    }
    await this.repository.replaceDocument(updated, expectedVersion)
    return updated
  }

  async exportPackage(ownerId: number, documentId: string, snapshotId?: string): Promise<UiDesignExportPackage> {
    const document = await this.getDocument(ownerId, documentId)
    const snapshot = snapshotId ? document.snapshots.find(s => s.snapshotId === snapshotId) : undefined
    if (snapshotId && !snapshot) throw new UiDesignServiceError(404, '指定版本快照不存在')

    const activeStyleRef = snapshot?.styleRef ?? document.styleRef
    const activeArtboards = snapshot?.artboards ?? document.artboards
    const style = await this.repository.getStyle(activeStyleRef.styleId, ownerId)
    const styleVersion = style?.versions.find(v => v.versionId === activeStyleRef.styleVersionId)
    if (!style || !styleVersion) throw new UiDesignServiceError(404, '关联的风格版本不存在')

    const catalog = await this.repository.listAssets(ownerId)
    const byId = new Map(catalog.map(a => [a.id, a]))
    const assets: UiDesignExportPackage['assets'] = []
    for (const ref of collectReferencedAssets(activeArtboards).values()) {
      const asset = byId.get(ref.assetId)
      const version = asset?.versions.find(v => v.versionId === ref.versionId)
      if (asset && version) {
        assets.push({ assetId: asset.id, name: asset.name, kind: asset.kind, version })
      }
    }

    return {
      schemaVersion: 1,
      exportedAt: nowIso(),
      document: {
        id: document.id,
        title: document.title,
        description: document.description,
        version: document.version,
        ...(snapshot ? { snapshotId: snapshot.snapshotId, snapshotLabel: snapshot.label, confirmedForHandoff: snapshot.confirmedForHandoff } : {}),
        ...(document.requirementLink ? { requirementLink: document.requirementLink } : {}),
      },
      style: {
        styleId: style.id,
        name: style.name,
        version: styleVersion,
      },
      assets,
      artboards: activeArtboards,
    }
  }

  async exportMarkdownSpec(ownerId: number, documentId: string, snapshotId?: string): Promise<{ filename: string; markdown: string }> {
    const pkg = await this.exportPackage(ownerId, documentId, snapshotId)
    const catalog = await this.repository.listAssets(ownerId)
    const byId = new Map(catalog.map(a => [a.id, a]))
    const lines: string[] = [
      `# UI 设计交付规范：${pkg.document.title}`,
      '',
      `- 设计稿 ID：\`${pkg.document.id}\``,
      `- 导出时间：${pkg.exportedAt}`,
      ...(pkg.document.snapshotLabel ? [`- 锁定版本：${pkg.document.snapshotLabel}（${pkg.document.confirmedForHandoff ? '已人工确认交付' : '未确认'}）`] : ['- 来源：当前草稿']),
      ...(pkg.document.requirementLink ? [`- 关联需求：${pkg.document.requirementLink.title} (\`${pkg.document.requirementLink.projectId}\`)`] : []),
      '',
      '## 风格变量与约束',
      `- 风格名称：${pkg.style.name}（v${pkg.style.version.versionNumber}）`,
      `- 风格说明：${pkg.style.version.summary}`,
      `- 主色：\`${pkg.style.version.tokens.colors.primary}\` ｜ 背景色：\`${pkg.style.version.tokens.colors.background}\` ｜ 表面色：\`${pkg.style.version.tokens.colors.surface}\` ｜ 正文色：\`${pkg.style.version.tokens.colors.ink}\``,
      `- 字体：\`${pkg.style.version.tokens.typography.fontFamily}\`（基准 ${pkg.style.version.tokens.typography.baseSize}px）`,
      ...(pkg.style.version.rules.length ? ['', '### 设计规范', ...pkg.style.version.rules.map(r => `- ${r}`)] : []),
      ...(pkg.style.version.forbiddenRules.length ? ['', '### 禁用规则', ...pkg.style.version.forbiddenRules.map(r => `- ${r}`)] : []),
      '',
      '## 引用的资产版本',
      ...(pkg.assets.length
        ? pkg.assets.map(a => `- **${a.name}** (\`${a.kind}\`) · v${a.version.versionNumber} (\`${a.assetId}@${a.version.versionId}\`)`)
        : ['- 无外部资产引用']),
      '',
      '## 画板结构',
    ]
    for (const board of pkg.artboards) {
      lines.push('', `### 画板：${board.name}（${board.width}×${board.height}，${board.devicePreset ?? 'custom'}）`)
      if (board.description) lines.push('', board.description)
      lines.push('')
      for (const child of board.children) {
        lines.push(...summarizeNodeMarkdown(child, 0, byId))
      }
    }
    return {
      filename: `ui-design-${pkg.document.id.slice(0, 8)}.md`,
      markdown: lines.join('\n'),
    }
  }

  async waitForIdle(): Promise<void> {
    await Promise.allSettled([
      ...[...this.runningDocJobs.values()].map(entry => entry.promise),
      ...[...this.runningAssetJobs.values()].map(entry => entry.promise),
    ])
  }

  async close(): Promise<void> {
    for (const entry of this.runningDocJobs.values()) entry.controller.abort(new Error('服务关闭'))
    for (const entry of this.runningAssetJobs.values()) entry.controller.abort(new Error('服务关闭'))
    await this.waitForIdle()
  }
}
