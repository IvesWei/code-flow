import { createHash, randomUUID } from 'node:crypto'
import type {
  PrdRichDocument,
  RequirementClarificationMode,
  RequirementContextCatalog,
  RequirementContextCatalogItem,
  RequirementContextSourceKind,
  RequirementDesignAdjustment,
  RequirementDesignValidationFeedback,
  RequirementDocComment,
  RequirementDocCommentAnchor,
  RequirementInlineAiAction,
  RequirementJobStage,
  RequirementLoginControls,
  RequirementModel,
  RequirementPrdRefinementCandidate,
  RequirementPrdRefinementTurn,
  RequirementProject,
  RequirementRepository,
  RequirementRevision,
  RequirementStreamEvent,
  RequirementUiDesignLink,
  RequirementUiDesignPreviewItem,
  StructuredPrd,
} from '../../shared/requirements.js'
import type { TestingRepository } from '../../shared/testing.js'
import type { UiDesignRepository } from '../../shared/ui-design.js'
import { buildRequirementPrdContext, buildTestingPackageContext, buildUiDesignContext } from './context-import.js'
import { prototypeScreens } from '../../shared/requirement-prototypes.js'
import { prdToRichDoc, richDocToMarkdown, richDocToStructuredPrd, sanitizeRichDoc } from '../../shared/prd-rich-doc.js'
import { readBusinessReview } from '../../shared/business-review.js'
import { jsonDigest } from '../storage/json-digest.js'
import { availableAiModels, availableModels, validateModel } from '../execution/models.js'
import { exportRequirementRevision, RequirementPrdExportError, validatePrototypeRevision, validationInputMatches } from './artifacts.js'
import { CopilotRequirementModel, requirementAgentFingerprint } from './model.js'
import { AgentBoundaryError } from '../agents/runtime.js'
import { RequirementConflictError } from './repository.js'
import { readSourceFile, SOURCE_MAX_BYTES, storeSourceFile, validateSourceFile, validateSourceUrl } from './sources.js'
import { analysisLimits, RequirementOutputError, validateEvidence, validatePrd, validateQuestions, validateScreens, validateSourceAnchors } from './validation.js'
import { RequirementDiagnosticError, requirementDiagnostic, type RequirementFailurePhase } from './diagnostics.js'
import { createCodeSnapshot } from './code-snapshot.js'
import { loadRemoteCode, RemoteCodeError, remoteCodeSnapshotLimits, validateRemoteCodeInput } from './remote-code.js'
import { CodebaseService } from '../codebase/service.js'
import { requirementPreviewEntry, requirementPreviewOrigin } from '../../shared/requirement-preview.js'
import { captureFingerprint, captureFingerprintMatches, scopeFingerprint, validateScopeCheckpoint } from './capture-plan.js'
import { renderSourceReconstruction, sourceReconstructionInput } from './source-reconstruction.js'
import { assertPrototypeSources, validatePrototypeDesign } from './prototype-design.js'
import { requirementAnalysisCurrent, requirementAnalysisSignature, requirementPrdClarification, requirementPrdCurrent, requirementPrdSignature } from '../../shared/requirement-progress.js'
import { prototypeConversationKey } from './prototype-adjustment.js'
import { backendOnlyInputs, currentRepositorySources, isRepositoryRole } from '../../shared/code-repositories.js'
import { collectOtherPrdCodes } from './prd-local-refine.js'
import { RequirementJobStreamHub } from './job-stream.js'
import { extractPartialAnalysis, extractPartialPrd } from './partial-prd-parser.js'

export class RequirementServiceError extends Error {
  constructor(readonly statusCode: number, message: string, readonly code?: string) { super(message) }
}
export function requirementObject(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.keys(value).some(key => !keys.includes(key))) throw new RequirementServiceError(400, 'Invalid request fields')
  return value as Record<string, unknown>
}
export function requirementText(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) throw new RequirementServiceError(400, 'Invalid text or length')
  return value.trim()
}
function version(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1 || Number(value) >= Number.MAX_SAFE_INTEGER) throw new RequirementServiceError(400, 'Invalid expectedVersion')
  return Number(value)
}
function conflict(message: string): never { throw new RequirementServiceError(409, message) }
const now = () => new Date().toISOString()
const inputChanged = 'inputs:changed'
function remoteCodeConfig(value: unknown) {
  try { return validateRemoteCodeInput(value) }
  catch { throw new RequirementServiceError(400, '请输入 GitHub HTTPS 或 code.sunmi.com 仓库地址，以及有效分支和相对模块目录') }
}
function roleFor(value: unknown) {
  if (value !== undefined && !isRepositoryRole(value)) throw new RequirementServiceError(400, '请选择前端、后端或全栈仓库')
  return value
}
function staticValidationError(error: string): string {
  if (['Prototype page error', 'Horizontal geometry overflow', 'Broken or blocked image', 'Blank or invisible body', 'Blank screenshot pixels', 'Capture target element missing'].includes(error) || /^(Missing visible mapping|Dangling DOM mapping): [A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(error)) return error
  return 'Prototype rendering failed'
}
type Upload = { name: string; buffer: Buffer }
type PendingLogin = { jobId: string; controls: RequirementLoginControls; busy: boolean; resolve(): void; reject(error: Error): void }
export interface RequirementServiceOptions {
  loadRemoteCode?: typeof loadRemoteCode
  codebase?: CodebaseService
  model?: RequirementModel
  availableModels?: typeof availableModels
  validatePrototype?: typeof validatePrototypeRevision
  exportRevision?: typeof exportRequirementRevision
  uiDesign?: UiDesignRepository
  testing?: Pick<TestingRepository, 'list' | 'get'>
}

export class RequirementService {
  private readonly codebase: CodebaseService
  private readonly model: RequirementModel
  private readonly active = new Map<string, { controller: AbortController; work: Promise<void>; login?: PendingLogin }>()
  private readonly streams = new RequirementJobStreamHub()
  private closing = false
  constructor(private readonly repository: RequirementRepository, private readonly root: string, private readonly options: RequirementServiceOptions = {}) {
    this.codebase = options.codebase ?? new CodebaseService(root)
    this.model = options.model ?? new CopilotRequirementModel({ codebase: this.codebase })
  }
  async list(ownerId: number) { return this.repository.list(ownerId) }
  async detail(ownerId: number, id: string): Promise<RequirementProject> {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new RequirementServiceError(404, 'Project not found')
    const project = await this.repository.get(id, ownerId)
    if (!project || project.ownerId !== ownerId) throw new RequirementServiceError(404, 'Project not found')
    return project
  }
  private async ownedJob(ownerId: number, id: string, jobId: string) {
    const project = await this.detail(ownerId, id)
    if (!project.jobs.some(job => job.id === jobId)) throw new RequirementServiceError(404, '阶段任务不存在')
  }
  async jobTrace(ownerId: number, id: string, jobId: string, after?: string) {
    await this.ownedJob(ownerId, id, jobId)
    if (!this.repository.readJobTrace) throw new RequirementServiceError(503, '执行记录暂不可用')
    return this.repository.readJobTrace(ownerId, id, jobId, after)
  }
  async jobReply(ownerId: number, id: string, jobId: string, entryId: string, offset: number) {
    await this.ownedJob(ownerId, id, jobId)
    if (!this.repository.readJobReply) throw new RequirementServiceError(503, '回复暂不可用')
    const page = await this.repository.readJobReply(ownerId, id, jobId, entryId, offset)
    if (!page) throw new RequirementServiceError(404, '本次任务没有该回复')
    return page
  }
  async subscribeJobStream(
    ownerId: number,
    id: string,
    jobId: string,
    lastSeq: number,
    listener: (event: RequirementStreamEvent) => void,
  ): Promise<() => void> {
    const project = await this.detail(ownerId, id)
    const job = project.jobs.find(item => item.id === jobId)
    if (!job) throw new RequirementServiceError(404, '阶段任务不存在')
    const unsubscribe = this.streams.subscribe(ownerId, id, jobId, lastSeq, listener)
    if (unsubscribe) return unsubscribe
    // Job already settled and evicted from in-memory ring buffer -> replay recent job events and close with done
    const recent = project.events.filter(ev => ev.jobId === jobId || ev.at >= job.startedAt).slice(-20)
    let seq = Math.max(0, lastSeq)
    for (const ev of recent) {
      listener({ seq: ++seq, at: ev.at, kind: 'progress', text: ev.text })
    }
    if (job.status !== 'running') {
      listener({ seq: ++seq, at: job.endedAt ?? now(), kind: 'done', status: job.status, ...(job.error ? { error: job.error } : {}) })
      return () => {}
    }
    this.streams.open(ownerId, id, jobId, job.stage)
    return this.streams.subscribe(ownerId, id, jobId, 0, listener) ?? (() => {})
  }
  async detailWithSourceProvenance(ownerId: number, id: string): Promise<RequirementProject> {
    const project = await this.detail(ownerId, id)
    const sources = []
    for (const source of project.sources) {
      let remoteCode = source.remoteCode
      if (!remoteCode && source.kind === 'file' && source.name === 'existing-project-code.md') {
        try {
          const { buffer } = await readSourceFile(this.root, ownerId, id, source)
          const header = /^Repository: ([^\n]+)\nCommit: ([a-f0-9]{40}(?:[a-f0-9]{24})?)\nBranch: ([^\n]+)\nDirectory: ([^\n]+)\nExcluded entries: \d+\n/.exec(buffer.subarray(0, 16384).toString('utf8'))
          if (header) {
            const branch = JSON.parse(header[3])
            remoteCode = { ...validateRemoteCodeInput({ repository: JSON.parse(header[1]), ...(branch === 'default' ? {} : { branch }), directory: JSON.parse(header[4]) }), commit: header[2] }
          }
        } catch { /* Older or unreadable sources remain listed without provenance. */ }
      }
      sources.push(remoteCode ? { ...source, remoteCode } : source)
    }
    return { ...project, sources }
  }
  private event(project: RequirementProject, text: string) {
    if (project.events.length >= 10000) conflict('Project event limit reached')
    project.events.push({ id: randomUUID(), at: now(), text })
  }
  private async save(project: RequirementProject): Promise<RequirementProject> {
    const expectedVersion = project.version
    project.version++
    project.updatedAt = new Date(Math.max(Date.now(), Date.parse(project.updatedAt))).toISOString()
    await this.repository.replace(project, expectedVersion)
    return project
  }
  private async editable(ownerId: number, id: string, expectedVersion: unknown) {
    const expected = version(expectedVersion)
    const project = await this.detail(ownerId, id)
    if (project.version !== expected) throw new RequirementConflictError()
    if (this.closing || project.jobs.some(job => job.status === 'running') || project.status === 'running') conflict('Project is busy')
    return project
  }
  private invalidate(project: RequirementProject) {
    delete project.scopeCheckpoint
    delete project.sourceAnchors
    delete project.stageState
    project.status = 'draft'
    project.evidence = []
    project.questions = []
    this.event(project, inputChanged)
  }
  private analyzed(project: RequirementProject) {
    return requirementAnalysisCurrent(project)
  }
  private unresolved(project: RequirementProject) {
    return project.questions.filter(question => !project.decisions.some(decision => decision.question.id === question.id))
  }
  private async selectedModel(modelId: unknown, token: string, images: boolean, requireAgentSession = false) {
    requirementText(modelId, 120)
    try {
      const catalog = modelId === 'auto'
        ? []
        : this.options.availableModels
          ? await this.options.availableModels(token)
          : await availableAiModels({ copilotToken: token })
      return validateModel(modelId, catalog, images, { requireAgentSession })
    } catch (error) {
      const message = error instanceof Error && /本地 Agent 运行时/.test(error.message)
        ? error.message
        : 'Selected model is unavailable or does not support image sources'
      throw new RequirementServiceError(400, message)
    }
  }
  async create(ownerId: number, value: unknown, token: string): Promise<RequirementProject> {
    const body = requirementObject(value, ['title', 'description', 'modelId', 'remoteCodeConfig', 'repositories', 'clarificationMode', 'webResearchEnabled'])
    if (this.closing) throw new RequirementServiceError(503, 'Requirements service is closing')
    if (!Number.isSafeInteger(ownerId) || ownerId < 1) throw new RequirementServiceError(401, 'Authentication required')
    const title = requirementText(body.title, 200), description = requirementText(body.description, 100000)
    const modelId = await this.selectedModel(body.modelId, token, false)
    let clarificationMode: RequirementClarificationMode | undefined
    if (body.clarificationMode !== undefined) {
      if (body.clarificationMode !== 'interactive' && body.clarificationMode !== 'auto-recommended') {
        throw new RequirementServiceError(400, 'clarificationMode 必须为 interactive 或 auto-recommended')
      }
      clarificationMode = body.clarificationMode
    }
    let webResearchEnabled: boolean | undefined
    if (body.webResearchEnabled !== undefined) {
      if (typeof body.webResearchEnabled !== 'boolean') throw new RequirementServiceError(400, 'webResearchEnabled 必须是布尔值')
      webResearchEnabled = body.webResearchEnabled
    }
    const at = now()
    const project: RequirementProject = {
      schemaVersion: 1, id: randomUUID(), ownerId, version: 1, title, description, modelId,
      ...(clarificationMode ? { clarificationMode } : {}),
      ...(webResearchEnabled !== undefined ? { webResearchEnabled } : {}),
      createdAt: at, updatedAt: at, status: 'draft', sources: [], evidence: [], questions: [], decisions: [], revisions: [], jobs: [], events: [],
    }
    if (body.remoteCodeConfig !== undefined) project.remoteCodeConfig = remoteCodeConfig(body.remoteCodeConfig)
    if (body.repositories !== undefined) {
      const configs = requirementObject(body.repositories, ['frontend', 'backend', 'fullstack'])
      if (project.remoteCodeConfig || !Object.keys(configs).length) throw new RequirementServiceError(400, '仓库配置不明确')
      if (configs.fullstack && (configs.frontend || configs.backend)) throw new RequirementServiceError(400, '全栈单仓与前后端分仓不可同时配置')
      project.repositories = Object.fromEntries(Object.entries(configs).map(([role, config]) => [role, remoteCodeConfig(config)]))
    }
    await this.repository.create(project)
    return project
  }
  async addSources(ownerId: number, id: string, value: unknown, files: Upload[] = [], token = '') {
    const body = requirementObject(value, ['expectedVersion', 'url'])
    const project = await this.editable(ownerId, id, body.expectedVersion)
    if (!Array.isArray(files) || files.length > 7 || (!files.length && body.url === undefined) || (files.length && body.url !== undefined)) throw new RequirementServiceError(400, 'Supply files or one URL')
    if (project.sources.length + (files.length || 1) > analysisLimits.sources) throw new RequirementServiceError(400, `Source count exceeds ${analysisLimits.sources}`)
    let bytes = project.sources.reduce((total, source) => total + source.sizeBytes, 0)
    for (const file of files) {
      requirementObject(file, ['name', 'buffer'])
      if (!Buffer.isBuffer(file.buffer)) throw new RequirementServiceError(400, 'Invalid source bytes')
      try { validateSourceFile(file.name, file.buffer) } catch { throw new RequirementServiceError(400, 'Invalid source file') }
      bytes += file.buffer.length
    }
    if (bytes > 30 * 1024 * 1024 || files.some(file => file.buffer.length > SOURCE_MAX_BYTES)) throw new RequirementServiceError(400, 'Sources exceed 30 MiB')
    if (files.some(file => /\.(png|jpe?g|webp)$/i.test(file.name))) await this.selectedModel(project.modelId, token, true)
    let url: string | undefined
    if (body.url !== undefined) {
      try { url = validateSourceUrl(requirementText(body.url, 2048)).href } catch { throw new RequirementServiceError(400, 'Invalid public source URL') }
    }
    const sources = []
    for (const file of files) sources.push(await storeSourceFile(this.root, ownerId, id, file.name, file.buffer))
    if (url) sources.push({ id: randomUUID(), name: url, kind: 'url' as const, url, sha256: createHash('sha256').update(url).digest('hex'), sizeBytes: 0 })
    project.sources.push(...sources)
    this.invalidate(project)
    return this.save(project)
  }
  async listContextCatalog(ownerId: number, currentProjectId: string): Promise<RequirementContextCatalog> {
    await this.detail(ownerId, currentProjectId)
    const [reqProjects, uiDocs, testPackages, testProjects] = await Promise.all([
      this.repository.list(ownerId).catch(() => [] as RequirementProject[]),
      this.options.uiDesign ? this.options.uiDesign.listDocuments(ownerId).catch(() => []) : Promise.resolve([]),
      this.options.testing ? this.options.testing.list('package', ownerId).catch(() => []) : Promise.resolve([]),
      this.options.testing ? this.options.testing.list('project', ownerId).catch(() => []) : Promise.resolve([]),
    ])

    const requirementPrds: RequirementContextCatalogItem[] = []
    for (const item of reqProjects) {
      if (item.id === currentProjectId) continue
      const confirmed = [...item.revisions].reverse().find(rev => !!rev.confirmedAt)
      if (!confirmed) continue
      const revNumber = item.revisions.findIndex(r => r.id === confirmed.id) + 1
      requirementPrds.push({
        kind: 'requirement-prd',
        id: item.id,
        revisionId: confirmed.id,
        title: `${item.title} · R${revNumber}`,
        subtitle: `${confirmed.prd.requirements.length} 项功能 · ${confirmed.prd.title}`,
        updatedAt: confirmed.confirmedAt ?? item.updatedAt,
      })
    }

    const uiDesigns: RequirementContextCatalogItem[] = uiDocs
      .filter(doc => doc.status === 'active')
      .map(doc => {
        const latestSnap = doc.snapshots.at(-1)
        return {
          kind: 'ui-design' as const,
          id: doc.id,
          ...(latestSnap ? { snapshotId: latestSnap.snapshotId } : {}),
          title: doc.title,
          subtitle: `${doc.artboards.length} 屏画板${latestSnap ? ` · 最新快照 v${latestSnap.versionNumber}` : ' · 实时草稿'}`,
          updatedAt: doc.updatedAt,
        }
      })

    const planningTitles = new Map(testProjects.map(p => [p.id, p.input.title]))
    const testingPackages: RequirementContextCatalogItem[] = testPackages.map(pkg => ({
      kind: 'testing-package' as const,
      id: pkg.id,
      title: `${planningTitles.get(pkg.projectId) ?? '用例规划'} · v${pkg.revision}`,
      subtitle: `${pkg.cases.length} 条已发布用例 · ${pkg.baseline.length} 项验收基线`,
      updatedAt: pkg.createdAt,
    }))

    return { requirementPrds, uiDesigns, testingPackages }
  }
  async importContextSource(ownerId: number, id: string, value: unknown): Promise<RequirementProject> {
    const body = requirementObject(value, ['expectedVersion', 'kind', 'targetId', 'revisionId', 'snapshotId'])
    const project = await this.editable(ownerId, id, body.expectedVersion)
    if (project.sources.length >= analysisLimits.sources || project.events.length >= 10000) throw new RequirementServiceError(400, 'Project source or event limit reached')
    const kind = String(body.kind) as RequirementContextSourceKind
    if (!['requirement-prd', 'ui-design', 'testing-package'].includes(kind)) throw new RequirementServiceError(400, '无效的站内上下文类型')
    const targetId = requirementText(body.targetId, 120)

    let artifact: { filename: string; buffer: Buffer }
    if (kind === 'requirement-prd') {
      if (targetId === id) throw new RequirementServiceError(400, '不能将当前需求项目自身导入为外部上下文')
      const sourceProject = await this.repository.get(targetId, ownerId)
      if (!sourceProject || sourceProject.ownerId !== ownerId) throw new RequirementServiceError(404, '目标需求项目不存在或无权访问')
      const requestedRevId = body.revisionId !== undefined ? requirementText(body.revisionId, 80) : undefined
      const rev = requestedRevId
        ? sourceProject.revisions.find(r => r.id === requestedRevId && !!r.confirmedAt)
        : [...sourceProject.revisions].reverse().find(r => !!r.confirmedAt)
      if (!rev) throw new RequirementServiceError(400, '仅支持导入已确认 PRD 的修订')
      artifact = buildRequirementPrdContext(sourceProject, rev)
    } else if (kind === 'ui-design') {
      if (!this.options.uiDesign) throw new RequirementServiceError(503, 'UI 设计工作室存储不可用')
      const doc = await this.options.uiDesign.getDocument(targetId, ownerId)
      if (!doc || doc.ownerId !== ownerId) throw new RequirementServiceError(404, '目标 UI 设计稿不存在或无权访问')
      const snapshotId = body.snapshotId !== undefined && String(body.snapshotId).trim() ? requirementText(body.snapshotId, 80) : undefined
      if (snapshotId && !doc.snapshots.some(s => s.snapshotId === snapshotId)) throw new RequirementServiceError(404, '指定 UI 设计快照不存在')
      const style = await this.options.uiDesign.getStyle(doc.styleRef.styleId, ownerId).catch(() => undefined)
      const styleVersion = style?.versions.find(v => v.versionId === doc.styleRef.styleVersionId) ?? style?.versions.at(-1)
      artifact = buildUiDesignContext(doc, { snapshotId, styleVersion })
    } else {
      if (!this.options.testing) throw new RequirementServiceError(503, '用例规划存储不可用')
      const pkg = await this.options.testing.get('package', targetId, ownerId)
      if (!pkg) throw new RequirementServiceError(404, '目标用例包不存在或无权访问')
      const planningProject = await this.options.testing.get('project', pkg.projectId, ownerId).catch(() => undefined)
      artifact = buildTestingPackageContext(pkg, planningProject?.input.title)
    }

    const totalBytes = project.sources.reduce((sum, item) => sum + item.sizeBytes, 0) + artifact.buffer.length
    if (totalBytes > 30 * 1024 * 1024 || artifact.buffer.length > SOURCE_MAX_BYTES) throw new RequirementServiceError(400, 'Sources exceed 30 MiB')
    const source = await storeSourceFile(this.root, ownerId, id, artifact.filename, artifact.buffer)
    project.sources.push(source)
    this.invalidate(project)
    return this.save(project)
  }
  async configureRepository(ownerId: number, id: string, value: unknown) {
    const body = requirementObject(value, ['expectedVersion', 'repository', 'branch', 'directory', 'role'])
    const project = await this.editable(ownerId, id, body.expectedVersion)
    const { expectedVersion: _version, role, ...settings } = body
    const target = roleFor(role), config = remoteCodeConfig(settings)
    if (target) {
      const previous = currentRepositorySources(project.sources, project.repositories)
      const repos = (project.repositories ??= {})
      if (target === 'fullstack') { delete repos.frontend; delete repos.backend }
      else delete repos.fullstack
      repos[target] = config
      const next = currentRepositorySources(project.sources, project.repositories)
      if (next.length !== previous.length || next.some((source, index) => source.id !== previous[index].id)) this.invalidate(project)
    }
    else project.remoteCodeConfig = config
    return this.save(project)
  }
  async planningInput(ownerId: number, id: string, revisionId: string, expectedVersion: unknown) {
    const project = await this.detail(ownerId, id), revision = project.revisions.at(-1)
    if (project.version !== version(expectedVersion)) throw new RequirementConflictError()
    if (!revision?.confirmedAt || revision.id !== revisionId || !this.analyzed(project) || !this.currentPrd(project) || this.unresolved(project).length) throw new RequirementServiceError(409, '请先确认有效的当前 PRD')
    return { project, revision }
  }
  async linkPlanning(owner: number, id: string, revisionId: string, expected: number, planningId: string) {
    const current = await this.detail(owner, id)
    if (current.planningHandoffs?.some(link => link.revisionId === revisionId && link.planningId === planningId)) return
    const { project } = await this.planningInput(owner, id, revisionId, expected)
    ;(project.planningHandoffs ??= []).push({ revisionId, planningId })
    await this.save(project)
  }
  async codingInput(ownerId: number, id: string, revisionId: string, expectedVersion: unknown, requestedModel: unknown, token: string) {
    const project = await this.detailWithSourceProvenance(ownerId, id)
    if (project.version !== version(expectedVersion)) throw new RequirementConflictError()
    const revision = project.revisions.at(-1)
    if (this.closing || project.jobs.some(job => job.status === 'running') || !revision?.confirmedAt || revision.id !== revisionId || !this.analyzed(project) || !this.currentPrd(project) || this.unresolved(project).length) conflict('请选择已完成并且仍有效的当前设计修订')
    if (revision.noDesignConfirmedAt) {
      if (revision.screens.length || !revision.prd.requirements.length || !revision.prd.requirements.every(item => item.nonVisualReason?.trim())) conflict('无需界面设计的依据无效')
    } else {
      const validation = revision.validation as Awaited<ReturnType<typeof validatePrototypeRevision>>['validation'] | undefined
      if (!revision.designConfirmedAt || !validation?.allScreensValidated || validation.errors.length || !validationInputMatches(validation.inputSha256, project, revision)) conflict('当前设计缺少有效的人工确认和静态校验')
    }
    validatePrd(revision.prd, project.sources.map(source => source.id))
    return { project, revision, modelId: await this.selectedModel(requestedModel ?? project.modelId, token, !!revision.screens.length, true) }
  }
  async reserveCoding(ownerId: number, id: string, expected: number, revisionId: string, taskId: string, settings?: RequirementProject['remoteCodeConfig']) {
    const project = await this.editable(ownerId, id, expected)
    if (project.revisions.at(-1)?.id !== revisionId) conflict('设计修订已变化，未启动开发')
    const links = project.codingHandoffs ??= []
    const link = links.find(item => item.revisionId === revisionId)
    if (link && link.taskId !== taskId) conflict('修订已关联其他任务')
    if (!link) links.push({ revisionId, taskId })
    if (!project.remoteCodeConfig && settings) project.remoteCodeConfig = settings
    return this.save(project)
  }
  async configurePreview(ownerId: number, id: string, value: unknown, token: string) {
    const body = requirementObject(value, ['expectedVersion', 'origin', 'entryPaths'])
    const project = await this.editable(ownerId, id, body.expectedVersion)
    let origin: string
    try { origin = body.origin === '' ? '' : requirementPreviewOrigin(body.origin) } catch { throw new RequirementServiceError(400, '请输入本机地址或已授权测试环境 https://tmp.test.sunmi.com，不含路径、查询和凭据；其他测试域名需加入白名单') }
    if (origin) {
      await this.selectedModel(project.modelId, token, !backendOnlyInputs(project))
      const entries = body.entryPaths ?? (origin === project.preview?.origin ? project.preview.entryPaths ?? [] : [])
      if (!Array.isArray(entries) || entries.length > 12) throw new RequirementServiceError(400, '完整业务入口最多 12 条')
      let entryPaths: string[]
      try { entryPaths = [...new Set(entries.map(entry => requirementPreviewEntry(entry, origin)))] }
      catch { throw new RequirementServiceError(400, '完整业务入口需属于现有系统地址，允许源码中的非敏感查询参数（如 projectId）；不接受凭据、重复参数、动态占位符或写入动作') }
      project.preview = { origin, generation: (project.preview?.generation ?? 0) + 1, ...(entryPaths.length ? { entryPaths } : {}) }
    } else delete project.preview
    this.event(project, 'preview:changed; existing page capture cache invalidated')
    return this.save(project)
  }
  async addCodeSnapshot(ownerId: number, id: string, value: unknown) {
    const body = requirementObject(value, ['expectedVersion', 'files'])
    const project = await this.editable(ownerId, id, body.expectedVersion)
    let buffer: Buffer
    try { buffer = createCodeSnapshot(body.files) }
    catch { throw new RequirementServiceError(400, 'Invalid or unsafe code snapshot') }
    if (project.sources.length >= analysisLimits.sources || buffer.length > SOURCE_MAX_BYTES || project.sources.reduce((total, source) => total + source.sizeBytes, buffer.length) > 30 * 1024 * 1024) throw new RequirementServiceError(400, 'Source count or byte limit exceeded')
    if (project.events.length >= 10000) conflict('Project event limit reached')
    const source = await storeSourceFile(this.root, ownerId, id, 'existing-project-code.md', buffer)
    project.sources.push(source)
    this.invalidate(project)
    return this.save(project)
  }
  async addRemoteCodeSnapshot(ownerId: number, id: string, value: unknown, signal?: AbortSignal) {
    const body = requirementObject(value, ['expectedVersion', 'repository', 'branch', 'directory', 'role'])
    const project = await this.editable(ownerId, id, body.expectedVersion)
    if (project.sources.length >= analysisLimits.sources || project.events.length >= 10000) throw new RequirementServiceError(400, 'Project source or event limit reached')
    const { expectedVersion: _expectedVersion, role, ...reference } = body
    const target = roleFor(role)
    const input = remoteCodeConfig(reference)
    let commit: string
    let snapshot: Buffer
    if (this.options.loadRemoteCode) {
      const remote = await this.options.loadRemoteCode(input, signal)
        .catch(error => { throw new RequirementServiceError(400, error instanceof RemoteCodeError ? error.message : '仓库读取失败，请检查地址、分支、访问权限及代码范围；不会执行仓库代码') })
      signal?.throwIfAborted()
      if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(remote.commit)) throw new RequirementServiceError(400, 'Invalid repository commit')
      const buffer = createCodeSnapshot(remote.files, remoteCodeSnapshotLimits)
      const metadata = Buffer.from(`Repository: ${JSON.stringify(input.repository)}\nCommit: ${remote.commit}\nBranch: ${JSON.stringify(input.branch || 'default')}\nDirectory: ${JSON.stringify(input.directory || '')}\nExcluded entries: ${remote.excluded}\n${remote.excludedFiles?.length ? `Content safety exclusions (contents not retained): ${JSON.stringify(remote.excludedFiles)}\nThis snapshot is incomplete for these files; do not infer their implementation or behavior.\n` : ''}\n`)
      snapshot = Buffer.concat([metadata, buffer])
      if (snapshot.length > SOURCE_MAX_BYTES) throw new RequirementServiceError(400, '格式化代码快照超过 10 MiB，请填写更小的模块目录')
      commit = remote.commit
    } else {
      const indexed = await this.codebase.snapshotRemoteRepository(input, signal)
        .catch(error => { throw new RequirementServiceError(400, error instanceof RemoteCodeError ? error.message : '仓库读取失败，请检查地址、分支、访问权限及代码范围；不会执行仓库代码') })
      signal?.throwIfAborted()
      if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(indexed.ref.commit)) throw new RequirementServiceError(400, 'Invalid repository commit')
      snapshot = indexed.document
      commit = indexed.ref.commit
    }
    const current = await this.editable(ownerId, id, body.expectedVersion)
    if (current.sources.reduce((total, source) => total + source.sizeBytes, snapshot.length) > 30 * 1024 * 1024) throw new RequirementServiceError(400, 'Source byte limit exceeded')
    const source = await storeSourceFile(this.root, ownerId, id, 'existing-project-code.md', snapshot)
    if (target) {
      const repos = (current.repositories ??= {})
      if (target === 'fullstack') { delete repos.frontend; delete repos.backend }
      else delete repos.fullstack
      repos[target] = input
    } else current.remoteCodeConfig = input
    current.sources.push({ ...source, ...(target ? { repositoryRole: target } : {}), remoteCode: { ...input, commit } })
    this.invalidate(current)
    return this.save(current)
  }
  async updateSettings(ownerId: number, id: string, value: unknown) {
    const body = requirementObject(value, ['expectedVersion', 'clarificationMode', 'webResearchEnabled'])
    if (body.clarificationMode === undefined && body.webResearchEnabled === undefined) {
      throw new RequirementServiceError(400, '请指定要更新的澄清模式或联网检索开关')
    }
    const project = await this.editable(ownerId, id, body.expectedVersion)
    if (body.clarificationMode !== undefined) {
      if (body.clarificationMode !== 'interactive' && body.clarificationMode !== 'auto-recommended') {
        throw new RequirementServiceError(400, 'clarificationMode 必须为 interactive 或 auto-recommended')
      }
      project.clarificationMode = body.clarificationMode
    }
    if (body.webResearchEnabled !== undefined) {
      if (typeof body.webResearchEnabled !== 'boolean') throw new RequirementServiceError(400, 'webResearchEnabled 必须是布尔值')
      project.webResearchEnabled = body.webResearchEnabled
    }
    return this.save(project)
  }
  async answers(ownerId: number, id: string, value: unknown, token = '') {
    const body = requirementObject(value, ['expectedVersion', 'answers', 'autoContinue'])
    if (body.autoContinue !== undefined && typeof body.autoContinue !== 'boolean') {
      throw new RequirementServiceError(400, 'autoContinue 必须是布尔值')
    }
    const project = await this.editable(ownerId, id, body.expectedVersion)
    if (!Array.isArray(body.answers) || !body.answers.length || body.answers.length > analysisLimits.questions) throw new RequirementServiceError(400, `Supply 1 to ${analysisLimits.questions} answers`)
    const pending = this.unresolved(project), seen = new Set<string>()
    const decisions = body.answers.map(item => {
      const answer = requirementObject(item, ['questionId', 'answer'])
      const questionId = requirementText(answer.questionId, 80)
      const question = pending.find(item => item.id === questionId)
      if (!question || seen.has(questionId)) throw new RequirementServiceError(400, 'Unknown, duplicate or already answered question')
      seen.add(questionId)
      return { question, answer: requirementText(answer.answer, 3000), at: now() }
    })
    if (project.decisions.length + decisions.length > 1000) conflict('Decision limit reached')
    const prdClarification = requirementPrdClarification(project)
    const wasAnalyzed = this.analyzed(project)
    const autoContinue = body.autoContinue === true
    project.decisions.push(...decisions)
    if (decisions.some(decision => !decision.question.capture)) delete project.scopeCheckpoint
    const allResolved = this.unresolved(project).length === 0
    const keepAnalysisCurrent = prdClarification || (autoContinue && allResolved && wasAnalyzed)
    if (project.stageState) {
      if (keepAnalysisCurrent) {
        project.stageState.analysisFingerprint = requirementAnalysisSignature(project)
        delete project.stageState.prdInputFingerprint
        delete project.stageState.prdRevisionId
      } else delete project.stageState
    } else if (keepAnalysisCurrent) {
      project.stageState = { analysisFingerprint: requirementAnalysisSignature(project) }
    }
    this.event(project, keepAnalysisCurrent ? 'prd:inputs_changed' : inputChanged)
    project.status = allResolved ? 'draft' : 'needs_input'
    const saved = await this.save(project)
    if (autoContinue && allResolved && !this.closing) {
      const nextStage: RequirementJobStage = keepAnalysisCurrent ? 'prd' : 'analyze'
      return this.launch(ownerId, id, { expectedVersion: saved.version, stage: nextStage }, token)
    }
    return saved
  }
  private preserveCaptureBaseline(project: RequirementProject, revision: RequirementRevision, nextPrd: StructuredPrd): Pick<RequirementRevision, 'capturePlan' | 'existingPages'> {
    if (!revision.capturePlan) return {}
    const plan = revision.capturePlan
    if (nextPrd.blocks.length !== plan.blocks.length || !nextPrd.blocks.every(block => plan.blocks.some(entry => entry.blockId === block.id))) {
      return {}
    }
    const nextFp = captureFingerprint(project, nextPrd, plan.blocks)
    return {
      capturePlan: { ...structuredClone(plan), fingerprint: nextFp },
      ...(revision.existingPages ? { existingPages: revision.existingPages.map(page => ({ ...structuredClone(page), fingerprint: nextFp })) } : {}),
    }
  }
  async editPrd(ownerId: number, id: string, value: unknown) {
    const body = requirementObject(value, ['expectedVersion', 'prd', 'editMode'])
    const editMode = body.editMode === undefined ? 'new-revision' : body.editMode
    if (editMode !== 'in-place' && editMode !== 'new-revision') throw new RequirementServiceError(400, 'Invalid editMode')
    const project = await this.editable(ownerId, id, body.expectedVersion)
    const revision = project.revisions.at(-1)
    if (!revision || revision.confirmedAt || !this.analyzed(project) || this.unresolved(project).length) conflict('An unconfirmed analyzed PRD is required')
    let prd: StructuredPrd
    try { prd = validatePrd(body.prd, project.sources.map(source => source.id)) }
    catch (error) {
      if (error instanceof RequirementOutputError) {
        const detail = error.context ? `${error.rule}：${error.context}` : error.rule
        throw new RequirementServiceError(400, detail)
      }
      throw new RequirementServiceError(400, 'Invalid structured PRD')
    }
    if (revision.prd.templateVersion === 2 && prd.templateVersion !== 2) throw new RequirementServiceError(400, '双模板 PRD 不能移除 templateVersion 或降级为旧格式')
    const baseline = this.preserveCaptureBaseline(project, revision, prd)
    const validReqIds = new Set(prd.requirements.map(req => req.id))
    const validAccIds = new Set(prd.requirements.flatMap(req => req.acceptance.map(item => item.id)))
    const preservedLinks = revision.uiDesignLinks?.filter(link => validReqIds.has(link.requirementId))
    const canKeepScreens = (screens: RequirementRevision['screens'], prototypes: RequirementRevision['prototypes']) => {
      if (!screens.length) return false
      if (screens.some(screen => screen.requirementIds.some(reqId => !validReqIds.has(reqId)) || screen.acceptanceIds.some(accId => !validAccIds.has(accId)))) return false
      try {
        assertPrototypeSources({ id: revision.id, createdAt: revision.createdAt, prd, screens, ...(prototypes ? { prototypes } : {}) })
        return true
      } catch {
        return false
      }
    }
    if (editMode === 'in-place') {
      revision.prd = prd
      delete revision.richDoc
      delete revision.richDocSyncIssues
      if (!canKeepScreens(revision.screens, revision.prototypes)) {
        revision.screens = []
        delete revision.prototypes
      }
      delete revision.screenshots
      delete revision.validation
      delete revision.businessReview
      if (baseline.capturePlan) revision.capturePlan = baseline.capturePlan
      else delete revision.capturePlan
      if (baseline.existingPages) revision.existingPages = baseline.existingPages
      else delete revision.existingPages
      if (preservedLinks?.length) revision.uiDesignLinks = preservedLinks
      else delete revision.uiDesignLinks
      if (project.stageState?.analysisFingerprint) {
        project.stageState = {
          ...project.stageState,
          prdRevisionId: revision.id,
          prdInputFingerprint: requirementPrdSignature(project),
        }
        delete project.stageState.prdClarificationJobId
      }
      this.event(project, `prd:edited:${revision.id}`)
    } else {
      this.appendRevision(project, {
        id: randomUUID(),
        createdAt: now(),
        prd,
        screens: [],
        ...baseline,
        ...(preservedLinks?.length ? { uiDesignLinks: preservedLinks.map(link => ({ ...structuredClone(link), id: randomUUID() })) } : {}),
      })
    }
    project.status = 'prd_review'
    return this.save(project)
  }
  async forkDraftRevision(ownerId: number, id: string, value: unknown) {
    const body = requirementObject(value, ['expectedVersion'])
    const project = await this.editable(ownerId, id, body.expectedVersion)
    const revision = project.revisions.at(-1)
    if (!revision) conflict('A PRD revision is required')
    if (!revision.confirmedAt) conflict('当前修订已处于可编辑草稿状态，可直接在线编辑')
    if (!this.analyzed(project) || this.unresolved(project).length) conflict('请先完成当前资料分析并回答待补充问题')
    const prd = structuredClone(revision.prd)
    const baseline = this.preserveCaptureBaseline(project, revision, prd)
    const clonedLinks = revision.uiDesignLinks?.length
      ? revision.uiDesignLinks.map(link => ({ ...structuredClone(link), id: randomUUID() }))
      : undefined
    const nextId = randomUUID()
    const clonedScreens = structuredClone(revision.screens)
    const clonedPrototypes = revision.prototypes ? structuredClone(revision.prototypes) : undefined
    const clonedRichDoc = revision.richDoc ? structuredClone(revision.richDoc) : undefined
    const clonedSyncIssues = revision.richDocSyncIssues?.length ? [...revision.richDocSyncIssues] : undefined
    let clonedBusinessReview: RequirementRevision['businessReview']
    if (revision.businessReview && (revision.businessReview.changes.length > 0 || revision.businessReview.pending.length > 0)) {
      try {
        const { revisionId: _oldId, ...reviewBody } = structuredClone(revision.businessReview)
        clonedBusinessReview = { ...readBusinessReview(reviewBody, prd, clonedScreens), revisionId: nextId }
      } catch {
        clonedBusinessReview = undefined
      }
    }
    this.appendRevision(project, {
      id: nextId,
      createdAt: now(),
      prd,
      ...(clonedRichDoc ? { richDoc: clonedRichDoc } : {}),
      ...(clonedSyncIssues ? { richDocSyncIssues: clonedSyncIssues } : {}),
      screens: clonedScreens,
      ...(clonedPrototypes ? { prototypes: clonedPrototypes } : {}),
      ...(clonedBusinessReview ? { businessReview: clonedBusinessReview } : {}),
      ...baseline,
      ...(clonedLinks ? { uiDesignLinks: clonedLinks } : {}),
    })
    project.status = 'prd_review'
    this.event(project, '已基于已确认修订派生可编辑草稿修订')
    return this.save(project)
  }
  async saveRichDoc(ownerId: number, id: string, value: unknown) {
    const body = requirementObject(value, ['expectedVersion', 'richDoc', 'editMode'])
    const rawEditMode = body.editMode === undefined ? 'in-place' : String(body.editMode)
    if (rawEditMode !== 'in-place' && rawEditMode !== 'new-revision') {
      throw new RequirementServiceError(400, 'editMode 必须为 in-place 或 new-revision')
    }
    const project = await this.editable(ownerId, id, body.expectedVersion)
    const revision = project.revisions.at(-1)
    if (!revision || revision.confirmedAt || !this.analyzed(project) || this.unresolved(project).length) {
      conflict('仅支持在当前未确认的草稿修订上保存在线文档；若已确认请先派生可编辑草稿')
    }
    let cleanDoc: PrdRichDocument
    try { cleanDoc = sanitizeRichDoc(body.richDoc) }
    catch (error) {
      throw new RequirementServiceError(400, error instanceof Error ? error.message : '在线文档内容格式无效')
    }

    const synced = richDocToStructuredPrd(cleanDoc, revision.prd)
    let nextPrd = revision.prd
    let syncIssues: string[] = synced.issues
    if (synced.synced) {
      try {
        const validated = validatePrd(synced.prd, project.sources.map(source => source.id))
        if (revision.prd.templateVersion === 2 && validated.templateVersion !== 2) {
          syncIssues = ['双模板 PRD 不能降级为旧格式']
        } else {
          nextPrd = validated
          syncIssues = []
        }
      } catch (error) {
        if (error instanceof RequirementOutputError) {
          syncIssues = [error.context ? `${error.rule}：${error.context}` : error.rule]
        } else {
          syncIssues = ['结构化同步校验未通过，草稿已保存为富文本文档']
        }
      }
    }

    const baseline = this.preserveCaptureBaseline(project, revision, nextPrd)
    const validReqIds = new Set(nextPrd.requirements.map(req => req.id))
    const validAccIds = new Set(nextPrd.requirements.flatMap(req => req.acceptance.map(item => item.id)))
    const preservedLinks = revision.uiDesignLinks?.filter(link => validReqIds.has(link.requirementId))
    const canKeepScreens = () => {
      if (!revision.screens.length) return false
      if (revision.screens.some(screen => screen.requirementIds.some(reqId => !validReqIds.has(reqId)) || screen.acceptanceIds.some(accId => !validAccIds.has(accId)))) return false
      try {
        assertPrototypeSources({ id: revision.id, createdAt: revision.createdAt, prd: nextPrd, screens: revision.screens, ...(revision.prototypes ? { prototypes: revision.prototypes } : {}) })
        return true
      } catch {
        return false
      }
    }

    if (rawEditMode === 'in-place') {
      revision.richDoc = cleanDoc
      if (syncIssues.length) revision.richDocSyncIssues = syncIssues
      else delete revision.richDocSyncIssues
      if (syncIssues.length === 0) {
        revision.prd = nextPrd
        if (!canKeepScreens()) {
          revision.screens = []
          delete revision.prototypes
        }
        delete revision.screenshots
        delete revision.validation
        delete revision.businessReview
        if (baseline.capturePlan) revision.capturePlan = baseline.capturePlan
        else delete revision.capturePlan
        if (baseline.existingPages) revision.existingPages = baseline.existingPages
        else delete revision.existingPages
        if (preservedLinks?.length) revision.uiDesignLinks = preservedLinks
        else delete revision.uiDesignLinks
        if (project.stageState?.analysisFingerprint) {
          project.stageState = {
            ...project.stageState,
            prdRevisionId: revision.id,
            prdInputFingerprint: requirementPrdSignature(project),
          }
          delete project.stageState.prdClarificationJobId
        }
      }
      this.event(project, `prd:rich-doc:saved:${revision.id}`)
    } else {
      this.appendRevision(project, {
        id: randomUUID(),
        createdAt: now(),
        prd: nextPrd,
        richDoc: cleanDoc,
        ...(syncIssues.length ? { richDocSyncIssues: syncIssues } : {}),
        screens: [],
        ...baseline,
        ...(preservedLinks?.length ? { uiDesignLinks: preservedLinks.map(link => ({ ...structuredClone(link), id: randomUUID() })) } : {}),
      })
    }
    project.status = 'prd_review'
    return this.save(project)
  }
  async inlineRewriteRichDoc(ownerId: number, id: string, value: unknown, token: string, signal: AbortSignal) {
    const body = requirementObject(value, ['expectedVersion', 'revisionId', 'action', 'selectedText', 'instruction', 'surroundingContext', 'requirementId'])
    const project = await this.editable(ownerId, id, body.expectedVersion)
    const revision = body.revisionId !== undefined
      ? project.revisions.find(r => r.id === requirementText(body.revisionId, 80))
      : project.revisions.at(-1)
    if (!revision) throw new RequirementServiceError(404, '指定修订不存在')
    if (revision.confirmedAt) conflict('已确认修订为只读，请先派生可编辑草稿后再使用选区 AI 改写')
    if (!this.model.inlineRewritePrd) throw new RequirementServiceError(503, '当前模型适配器不支持文档选区 AI 写作')
    const rawAction = String(body.action ?? 'rewrite')
    if (!['rewrite', 'expand', 'concise', 'polish', 'to-spec-table', 'custom'].includes(rawAction)) {
      throw new RequirementServiceError(400, '不支持的选区 AI 写作动作')
    }
    const selectedText = requirementText(body.selectedText, 8000)
    const instruction = body.instruction !== undefined && String(body.instruction).trim()
      ? requirementText(body.instruction, 2000)
      : rawAction
    const surroundingContext = body.surroundingContext !== undefined && String(body.surroundingContext).trim()
      ? requirementText(body.surroundingContext, 3000)
      : undefined
    const requirementId = body.requirementId !== undefined && String(body.requirementId).trim()
      ? requirementText(body.requirementId, 80)
      : undefined
    try {
      return await this.model.inlineRewritePrd({
        project,
        revision,
        action: rawAction as RequirementInlineAiAction,
        selectedText,
        instruction,
        ...(surroundingContext ? { surroundingContext } : {}),
        ...(requirementId ? { requirementId } : {}),
      }, { root: this.root, token, signal })
    } catch (error) {
      if (error instanceof RequirementOutputError) throw new RequirementServiceError(400, error.rule)
      if (error instanceof AgentBoundaryError) throw new RequirementServiceError(409, error.message)
      throw new RequirementServiceError(503, error instanceof Error ? error.message : '选区 AI 写作失败')
    }
  }
  async alignRichDocToPrd(ownerId: number, id: string, value: unknown, token: string, signal: AbortSignal) {
    const body = requirementObject(value, ['expectedVersion', 'revisionId'])
    const project = await this.editable(ownerId, id, body.expectedVersion)
    const revision = body.revisionId !== undefined
      ? project.revisions.find(r => r.id === requirementText(body.revisionId, 80))
      : project.revisions.at(-1)
    if (!revision || revision.confirmedAt || !this.analyzed(project) || this.unresolved(project).length) {
      conflict('仅支持对当前未确认草稿修订执行 AI 结构对齐')
    }
    if (!this.model.alignRichDocToPrd) throw new RequirementServiceError(503, '当前模型适配器不支持 PRD 结构对齐')
    const currentDoc = revision.richDoc ?? prdToRichDoc(revision.prd, { revision, projectId: project.id })
    const richDocMarkdown = richDocToMarkdown(currentDoc)
    let aligned: Awaited<ReturnType<NonNullable<RequirementModel['alignRichDocToPrd']>>>
    try {
      aligned = await this.model.alignRichDocToPrd({
        project,
        revision,
        richDocMarkdown,
        syncIssues: revision.richDocSyncIssues ?? [],
      }, { root: this.root, token, signal })
    } catch (error) {
      if (error instanceof RequirementOutputError) throw new RequirementServiceError(400, error.context ? `${error.rule}：${error.context}` : error.rule)
      if (error instanceof AgentBoundaryError) throw new RequirementServiceError(409, error.message)
      throw new RequirementServiceError(503, error instanceof Error ? error.message : 'AI 对齐双模板 PRD 失败')
    }
    const latestProject = await this.detail(ownerId, id)
    const latestRev = latestProject.revisions.find(r => r.id === revision.id)
    if (!latestRev || latestRev.confirmedAt) conflict('目标修订状态已变更，请刷新后重试')
    const validated = validatePrd(aligned.prd, latestProject.sources.map(s => s.id))
    const baseline = this.preserveCaptureBaseline(latestProject, latestRev, validated)
    latestRev.prd = validated
    latestRev.richDoc = prdToRichDoc(validated, { revision: latestRev, projectId: latestProject.id })
    delete latestRev.richDocSyncIssues
    delete latestRev.businessReview
    if (baseline.capturePlan) latestRev.capturePlan = baseline.capturePlan
    else delete latestRev.capturePlan
    if (baseline.existingPages) latestRev.existingPages = baseline.existingPages
    else delete latestRev.existingPages
    this.event(latestProject, `prd:rich-doc:aligned:${latestRev.id}`)
    return this.save(latestProject)
  }
  async refinePrdRequirement(ownerId: number, id: string, value: unknown, token: string, signal: AbortSignal) {
    const body = requirementObject(value, ['expectedVersion', 'requirementId', 'instruction', 'commentIds', 'baseCandidateId'])
    const project = await this.editable(ownerId, id, body.expectedVersion)
    const revision = project.revisions.at(-1)
    if (!revision || revision.confirmedAt || !this.analyzed(project) || this.unresolved(project).length) {
      conflict('局部 AI 改写仅支持未确认的当前草稿 PRD；若修订已确认，请先派生可编辑修订')
    }
    if (!this.model.refinePrdRequirement) throw new RequirementServiceError(503, '当前模型适配器不支持局部 PRD 改写')
    const requirementId = requirementText(body.requirementId, 80)
    const targetIndex = revision.prd.requirements.findIndex(req => req.id === requirementId)
    if (targetIndex < 0) throw new RequirementServiceError(404, '目标功能需求不存在')
    const currentReq = revision.prd.requirements[targetIndex]
    const instruction = requirementText(body.instruction, 4000)

    let baseCandidate: RequirementPrdRefinementCandidate | undefined
    if (body.baseCandidateId !== undefined) {
      const baseId = requirementText(body.baseCandidateId, 80)
      baseCandidate = revision.prdRefinements?.find(c => c.id === baseId && c.status === 'pending' && c.targetRequirementId === requirementId)
      if (!baseCandidate) conflict('用于继续微调的候选结果不存在或已处理')
    }

    let commentIds: string[] | undefined
    let selectedComments: RequirementDocComment[] | undefined
    if (body.commentIds !== undefined) {
      if (!Array.isArray(body.commentIds) || body.commentIds.length > 50 || body.commentIds.some(item => typeof item !== 'string')) {
        throw new RequirementServiceError(400, 'commentIds 格式无效')
      }
      commentIds = [...new Set(body.commentIds as string[])]
      selectedComments = (revision.comments ?? []).filter(c => commentIds!.includes(c.id))
    }

    const block = revision.prd.blocks.find(entry => entry.requirementIds.includes(requirementId))
    const priorHistory: RequirementPrdRefinementTurn[] = baseCandidate ? structuredClone(baseCandidate.history) : []
    const effectiveTarget = baseCandidate ? structuredClone(baseCandidate.refinedRequirement) : structuredClone(currentReq)
    const targetFingerprint = baseCandidate?.targetFingerprint ?? jsonDigest(currentReq)

    const refined = await this.model.refinePrdRequirement({
      project: structuredClone(project),
      revision: structuredClone(revision),
      targetRequirement: effectiveTarget,
      targetIndex,
      blockTitle: block?.title ?? '功能模块',
      moduleName: block?.module ?? '核心模块',
      instruction,
      ...(selectedComments?.length ? { comments: selectedComments } : {}),
      ...(priorHistory.length ? { history: priorHistory } : {}),
      existingCodes: collectOtherPrdCodes(revision.prd, requirementId),
    }, { root: this.root, token, signal })

    signal.throwIfAborted()
    const finishedAt = now()
    const nextCandidate: RequirementPrdRefinementCandidate = {
      id: randomUUID(),
      targetRequirementId: requirementId,
      targetTitle: currentReq.title,
      targetFingerprint,
      instruction,
      ...(refined.summary ? { summary: refined.summary } : {}),
      refinedRequirement: refined.requirement,
      history: [...priorHistory, { instruction, at: finishedAt, ...(refined.summary ? { summary: refined.summary } : {}) }],
      ...(commentIds?.length ? { commentIds } : {}),
      ...(baseCandidate ? { parentCandidateId: baseCandidate.id } : {}),
      status: 'pending',
      createdAt: finishedAt,
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      const latest = await this.detail(ownerId, id)
      const latestRev = latest.revisions.find(r => r.id === revision.id)
      if (!latestRev || latestRev.confirmedAt) conflict('修订状态已变化，无法保存局部改写候选')
      const existingList = (latestRev.prdRefinements ?? []).map(item =>
        baseCandidate && item.id === baseCandidate.id && item.status === 'pending'
          ? { ...item, status: 'discarded' as const, resolvedAt: finishedAt }
          : item,
      )
      latestRev.prdRefinements = [nextCandidate, ...existingList].slice(0, 40)
      this.event(latest, `prd:refine:${requirementId}`)
      try { return await this.save(latest) }
      catch (error) { if (!(error instanceof RequirementConflictError) || attempt === 4) throw error }
    }
    throw new RequirementConflictError()
  }
  async resolvePrdRefinement(ownerId: number, id: string, candidateId: string, value: unknown) {
    const body = requirementObject(value, ['expectedVersion', 'action', 'force', 'resolveComments'])
    if (body.action !== 'adopt' && body.action !== 'discard') throw new RequirementServiceError(400, 'action 必须为 adopt 或 discard')
    const project = await this.editable(ownerId, id, body.expectedVersion)
    const revision = project.revisions.at(-1)
    if (!revision || revision.confirmedAt) conflict('仅未确认的当前草稿修订可处理局部改写候选')
    const candidate = revision.prdRefinements?.find(item => item.id === candidateId)
    if (!candidate) throw new RequirementServiceError(404, '局部改写候选不存在')
    if (candidate.status !== 'pending') conflict('该局部改写候选已处理')

    const at = now()
    if (body.action === 'discard') {
      candidate.status = 'discarded'
      candidate.resolvedAt = at
      return this.save(project)
    }

    const reqIndex = revision.prd.requirements.findIndex(req => req.id === candidate.targetRequirementId)
    if (reqIndex < 0) throw new RequirementServiceError(409, '原目标功能已被删除，无法应用局部改写', 'TARGET_MISSING')
    const currentReq = revision.prd.requirements[reqIndex]
    if (jsonDigest(currentReq) !== candidate.targetFingerprint && body.force !== true) {
      throw new RequirementServiceError(409, '目标功能在 AI 改写期间已被手动修改。确认强制覆盖替换，或丢弃后重新发起改写。', 'TARGET_MODIFIED')
    }

    const mergedPrd: StructuredPrd = {
      ...structuredClone(revision.prd),
      requirements: revision.prd.requirements.map(req =>
        req.id === candidate.targetRequirementId ? structuredClone(candidate.refinedRequirement) : req,
      ),
    }
    let validatedPrd: StructuredPrd
    try { validatedPrd = validatePrd(mergedPrd, project.sources.map(s => s.id)) }
    catch (error) {
      if (error instanceof RequirementOutputError) {
        throw new RequirementServiceError(400, error.context ? `${error.rule}：${error.context}` : error.rule)
      }
      throw new RequirementServiceError(400, '合并后的 PRD 未通过模板校验')
    }

    const baseline = this.preserveCaptureBaseline(project, revision, validatedPrd)
    revision.prd = validatedPrd
    delete revision.richDoc
    delete revision.richDocSyncIssues
    delete revision.businessReview
    if (baseline.capturePlan) revision.capturePlan = baseline.capturePlan
    else delete revision.capturePlan
    if (baseline.existingPages) revision.existingPages = baseline.existingPages
    else delete revision.existingPages

    candidate.status = 'adopted'
    candidate.resolvedAt = at
    if (body.resolveComments !== false && candidate.commentIds?.length && revision.comments?.length) {
      const targetIds = new Set(candidate.commentIds)
      for (const comment of revision.comments) {
        if (targetIds.has(comment.id) && comment.status === 'open') {
          comment.status = 'resolved'
          comment.resolvedAt = at
          comment.updatedAt = at
        }
      }
    }
    this.event(project, `prd:refine:adopted:${candidate.targetRequirementId}`)
    return this.save(project)
  }
  async addComment(ownerId: number, id: string, authorLogin: string, value: unknown) {
    const body = requirementObject(value, ['expectedVersion', 'revisionId', 'anchor', 'body'])
    const project = await this.editable(ownerId, id, body.expectedVersion)
    const revision = body.revisionId !== undefined
      ? project.revisions.find(r => r.id === requirementText(body.revisionId, 80))
      : project.revisions.at(-1)
    if (!revision) throw new RequirementServiceError(404, '指定修订不存在')
    const anchorInput = requirementObject(body.anchor, ['kind', 'requirementId', 'itemId', 'label', 'quote'])
    const kind = String(anchorInput.kind)
    if (!['prd', 'requirement', 'spec-item', 'ui-link', 'text-selection'].includes(kind)) throw new RequirementServiceError(400, '批注锚点类型无效')
    const anchor: RequirementDocCommentAnchor = {
      kind: kind as RequirementDocCommentAnchor['kind'],
      label: requirementText(anchorInput.label, 200),
      ...(anchorInput.requirementId !== undefined ? { requirementId: requirementText(anchorInput.requirementId, 80) } : {}),
      ...(anchorInput.itemId !== undefined ? { itemId: requirementText(anchorInput.itemId, 80) } : {}),
      ...(anchorInput.quote !== undefined && String(anchorInput.quote).trim() ? { quote: requirementText(anchorInput.quote, 500) } : {}),
    }
    if (anchor.requirementId && !revision.prd.requirements.some(req => req.id === anchor.requirementId)) {
      throw new RequirementServiceError(400, '批注关联的功能需求不存在')
    }
    const textBody = requirementText(body.body, 4000)
    const list = revision.comments ?? []
    if (list.length >= 300) conflict('单修订批注数量已达上限 (300)')
    const at = now()
    const comment: RequirementDocComment = {
      id: randomUUID(),
      anchor,
      authorLogin: authorLogin.slice(0, 120) || `user-${ownerId}`,
      body: textBody,
      status: 'open',
      replies: [],
      createdAt: at,
      updatedAt: at,
    }
    revision.comments = [comment, ...list]
    return this.save(project)
  }
  async replyComment(ownerId: number, id: string, commentId: string, authorLogin: string, value: unknown) {
    const body = requirementObject(value, ['expectedVersion', 'revisionId', 'body'])
    const project = await this.editable(ownerId, id, body.expectedVersion)
    const revision = body.revisionId !== undefined
      ? project.revisions.find(r => r.id === requirementText(body.revisionId, 80))
      : project.revisions.find(r => r.comments?.some(c => c.id === commentId))
    const comment = revision?.comments?.find(c => c.id === commentId)
    if (!comment) throw new RequirementServiceError(404, '批注不存在')
    if (comment.replies.length >= 50) conflict('单条批注回复数已达上限 (50)')
    const at = now()
    comment.replies.push({
      id: randomUUID(),
      authorLogin: authorLogin.slice(0, 120) || `user-${ownerId}`,
      body: requirementText(body.body, 4000),
      createdAt: at,
    })
    comment.updatedAt = at
    return this.save(project)
  }
  async updateCommentStatus(ownerId: number, id: string, commentId: string, value: unknown) {
    const body = requirementObject(value, ['expectedVersion', 'revisionId', 'status'])
    if (body.status !== 'open' && body.status !== 'resolved') throw new RequirementServiceError(400, '批注状态必须为 open 或 resolved')
    const project = await this.editable(ownerId, id, body.expectedVersion)
    const revision = body.revisionId !== undefined
      ? project.revisions.find(r => r.id === requirementText(body.revisionId, 80))
      : project.revisions.find(r => r.comments?.some(c => c.id === commentId))
    const comment = revision?.comments?.find(c => c.id === commentId)
    if (!comment) throw new RequirementServiceError(404, '批注不存在')
    const at = now()
    comment.status = body.status
    comment.updatedAt = at
    if (body.status === 'resolved') comment.resolvedAt = at
    else delete comment.resolvedAt
    return this.save(project)
  }
  async setUiDesignLinks(ownerId: number, id: string, value: unknown) {
    if (!this.options.uiDesign) throw new RequirementServiceError(503, 'UI 设计工作室存储不可用')
    const body = requirementObject(value, ['expectedVersion', 'revisionId', 'links'])
    const project = await this.editable(ownerId, id, body.expectedVersion)
    const revision = body.revisionId !== undefined
      ? project.revisions.find(r => r.id === requirementText(body.revisionId, 80))
      : project.revisions.at(-1)
    if (!revision) throw new RequirementServiceError(404, '指定修订不存在')
    if (!Array.isArray(body.links) || body.links.length > 120) throw new RequirementServiceError(400, '设计画板关联数量无效')

    const validReqIds = new Set(revision.prd.requirements.map(req => req.id))
    const validatedLinks: RequirementUiDesignLink[] = []
    const at = now()

    for (const raw of body.links) {
      const item = requirementObject(raw, ['id', 'requirementId', 'documentId', 'artboardId', 'snapshotId', 'pinnedNodeIds', 'caption'])
      const requirementId = requirementText(item.requirementId, 80)
      if (!validReqIds.has(requirementId)) throw new RequirementServiceError(400, `关联的需求不存在：${requirementId}`)
      const documentId = requirementText(item.documentId, 80)
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(documentId)) {
        throw new RequirementServiceError(400, '设计稿 ID 格式无效')
      }
      const uiDoc = await this.options.uiDesign.getDocument(documentId, ownerId)
      if (!uiDoc) throw new RequirementServiceError(404, '指定的 UI 设计稿不存在或不属于当前用户')
      const artboardId = requirementText(item.artboardId, 80)
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(artboardId)) throw new RequirementServiceError(400, '画板 ID 格式无效')

      let snapshotId: string | undefined
      let snapshotVersionNumber: number | undefined
      let artboardsToCheck = uiDoc.artboards
      if (item.snapshotId !== undefined && item.snapshotId !== '') {
        snapshotId = requirementText(item.snapshotId, 80)
        const snap = uiDoc.snapshots.find(s => s.snapshotId === snapshotId)
        if (!snap) throw new RequirementServiceError(404, '指定的 UI 设计快照不存在')
        snapshotVersionNumber = snap.versionNumber
        artboardsToCheck = snap.artboards
      }
      if (!artboardsToCheck.some(board => board.id === artboardId)) {
        throw new RequirementServiceError(404, '指定画板不存在于该设计稿或快照中')
      }

      let pinnedNodeIds: string[] | undefined
      if (item.pinnedNodeIds !== undefined) {
        if (!Array.isArray(item.pinnedNodeIds) || item.pinnedNodeIds.length > 24 || item.pinnedNodeIds.some(n => typeof n !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(n))) {
          throw new RequirementServiceError(400, '锚定节点列表格式无效')
        }
        pinnedNodeIds = [...new Set(item.pinnedNodeIds as string[])]
      }
      const caption = item.caption !== undefined && String(item.caption).trim() ? requirementText(item.caption, 300) : undefined
      const existingId = typeof item.id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(item.id)
        ? item.id
        : randomUUID()
      const existing = revision.uiDesignLinks?.find(entry => entry.id === existingId)
      validatedLinks.push({
        id: existingId,
        requirementId,
        documentId,
        artboardId,
        ...(snapshotId ? { snapshotId, snapshotVersionNumber } : {}),
        ...(pinnedNodeIds?.length ? { pinnedNodeIds } : {}),
        ...(caption ? { caption } : {}),
        linkedAt: existing?.linkedAt ?? at,
      })
    }

    revision.uiDesignLinks = validatedLinks
    return this.save(project)
  }
  async listUiDesignPreviews(ownerId: number, id: string, revisionId?: string): Promise<RequirementUiDesignPreviewItem[]> {
    const project = await this.detail(ownerId, id)
    const revision = revisionId ? project.revisions.find(r => r.id === revisionId) : project.revisions.at(-1)
    if (!revision) throw new RequirementServiceError(404, '指定修订不存在')
    const links = revision.uiDesignLinks ?? []
    if (!links.length) return []
    if (!this.options.uiDesign) {
      return links.map(link => ({ link, available: false, unavailableReason: 'UI 设计工作室存储暂不可用' }))
    }

    const [styles, assets] = await Promise.all([
      this.options.uiDesign.listStyles(ownerId),
      this.options.uiDesign.listAssets(ownerId),
    ])
    const styleById = new Map(styles.map(s => [s.id, s]))
    const docCache = new Map<string, Awaited<ReturnType<UiDesignRepository['getDocument']>>>()

    const results: RequirementUiDesignPreviewItem[] = []
    for (const link of links) {
      let uiDoc = docCache.get(link.documentId)
      if (!docCache.has(link.documentId)) {
        uiDoc = await this.options.uiDesign.getDocument(link.documentId, ownerId)
        docCache.set(link.documentId, uiDoc)
      }
      if (!uiDoc) {
        results.push({ link, available: false, unavailableReason: '绑定的 UI 设计稿不存在或无权访问' })
        continue
      }
      const latestSnap = uiDoc.snapshots.at(-1)
      const lockedSnap = link.snapshotId ? uiDoc.snapshots.find(s => s.snapshotId === link.snapshotId) : undefined
      if (link.snapshotId && !lockedSnap) {
        results.push({ link, available: false, documentTitle: uiDoc.title, unavailableReason: '绑定的不可变设计快照已失效' })
        continue
      }
      const sourceBoards = lockedSnap ? lockedSnap.artboards : uiDoc.artboards
      const artboard = sourceBoards.find(board => board.id === link.artboardId)
      if (!artboard) {
        results.push({ link, available: false, documentTitle: uiDoc.title, unavailableReason: '设计稿中未找到绑定的画板' })
        continue
      }
      const styleRef = lockedSnap ? lockedSnap.styleRef : uiDoc.styleRef
      const style = styleById.get(styleRef.styleId)
      const styleVersion = style?.versions.find(v => v.versionId === styleRef.styleVersionId) ?? style?.versions.at(-1)
      const hasNewerSnapshot = Boolean(
        latestSnap && (
          (lockedSnap && latestSnap.versionNumber > lockedSnap.versionNumber)
          || (!lockedSnap && uiDoc.snapshots.length > 0)
        ),
      )
      results.push({
        link,
        available: true,
        documentTitle: uiDoc.title,
        artboard,
        ...(style ? { style } : {}),
        ...(styleVersion ? { styleVersion } : {}),
        assets,
        hasNewerSnapshot,
        ...(latestSnap ? {
          latestSnapshotId: latestSnap.snapshotId,
          latestSnapshotVersionNumber: latestSnap.versionNumber,
          latestSnapshotLabel: latestSnap.label,
        } : {}),
      })
    }
    return results
  }
  async editDesign(ownerId: number, id: string, value: unknown) {
    const body = requirementObject(value, ['expectedVersion', 'screens'])
    const project = await this.editable(ownerId, id, body.expectedVersion)
    const revision = project.revisions.at(-1)
    if (!revision?.confirmedAt || !this.analyzed(project) || !this.currentPrd(project) || this.unresolved(project).length) conflict('A confirmed current analyzed PRD and resolved questions are required')
    if (revision.prototypes?.length) conflict('Shared prototypes must be changed through their page source, not individual rendered screens')
    let screens
    try {
      screens = validateScreens(body.screens, revision.prd)
    } catch { throw new RequirementServiceError(400, 'Invalid structured design screens') }
    project.prototypeConversations = []
    this.appendRevision(project, { id: randomUUID(), createdAt: now(), prd: revision.prd, confirmedAt: revision.confirmedAt, screens: screens.map(screen => ({ ...screen, id: randomUUID() })), ...(revision.existingPages ? { existingPages: revision.existingPages } : {}), ...(revision.capturePlan ? { capturePlan: revision.capturePlan } : {}) })
    project.status = 'design_review'
    return this.save(project)
  }
  async revise(ownerId: number, id: string, value: unknown) {
    const body = requirementObject(value, ['expectedVersion', 'instruction'])
    const project = await this.editable(ownerId, id, body.expectedVersion)
    const revision = project.revisions.at(-1)
    if (!revision) conflict('A PRD revision is required')
    const instruction = requirementText(body.instruction, 10000)
    project.description = requirementText(`${project.description}\n\nRevision request:\n${instruction}`, 100000)
    this.appendRevision(project, { id: randomUUID(), createdAt: now(), prd: revision.prd, screens: [] })
    this.invalidate(project)
    return this.save(project)
  }
  private appendRevision(project: RequirementProject, revision: RequirementRevision) {
    if (project.revisions.length >= 50) conflict('Revision limit reached')
    project.revisions.push(revision)
    if (project.stageState?.analysisFingerprint) {
      project.stageState = {
        ...project.stageState,
        prdRevisionId: revision.id,
        prdInputFingerprint: requirementPrdSignature(project),
      }
      delete project.stageState.prdClarificationJobId
    }
    this.event(project, `prd:${revision.id}`)
  }
  private currentPrd(project: RequirementProject) {
    return requirementPrdCurrent(project)
  }
  async confirm(ownerId: number, id: string, value: unknown) {
    const body = requirementObject(value, ['expectedVersion', 'target'])
    if (!['prd', 'design', 'no-design'].includes(String(body.target))) throw new RequirementServiceError(400, 'Invalid confirmation target')
    const project = await this.editable(ownerId, id, body.expectedVersion)
    const revision = project.revisions.at(-1)
    if (!revision || !this.analyzed(project) || !this.currentPrd(project) || this.unresolved(project).length) conflict('Analyze current inputs, regenerate the PRD and resolve all questions first')
    if (body.target === 'prd') {
      if (revision.confirmedAt) conflict('PRD already confirmed')
      validatePrd(revision.prd, project.sources.map(source => source.id))
      revision.confirmedAt = now()
      project.status = 'prd_review'
    } else if (body.target === 'no-design') {
      if (!revision.confirmedAt || revision.designConfirmedAt || revision.noDesignConfirmedAt || revision.screens.length || !revision.prd.requirements.length || !revision.prd.requirements.every(item => item.nonVisualReason?.trim())) conflict('仅已确认且逐项说明无需界面的 PRD 可跳过界面设计')
      validatePrd(revision.prd, project.sources.map(source => source.id))
      revision.noDesignConfirmedAt = now()
      project.status = 'completed'
      this.event(project, '已人工确认本修订无需界面设计，未启动开发')
    } else {
      const validation = revision.validation as Awaited<ReturnType<typeof validatePrototypeRevision>>['validation'] | undefined
      if (!revision.confirmedAt || revision.designConfirmedAt || !revision.screens.length || !validation || validation.errors.length || !validation.allScreensValidated || validation.artifactVersion !== 1 || validation.mode !== 'static-script-disabled' || validation.interactionVerified !== false || validation.screens.length !== revision.screens.length || !revision.screens.every(screen => validation.screens.some(check => check.screenId === screen.id && check.visual === 'passed' && check.interaction === 'not_verified'))) conflict('Current static visual validation is required; interactions are not verified')
      if (validation.screens.some(check => check.interactionErrors.length || !check.viewports.length || check.viewports.some(view => view.errors.length > 0) || !check.viewports.some(view => view.width === 1600 && view.height === 1000 && !view.errors.length))) conflict('Desktop static visual evidence is required')
      if (!validationInputMatches(validation.inputSha256, project, revision) || revision.screenshots?.length !== revision.screens.length) conflict('Validation evidence is stale or incomplete')
      await (this.options.exportRevision ?? exportRequirementRevision)(project, revision, 'md', this.root)
      revision.designConfirmedAt = now()
      project.status = 'completed'
      this.event(project, 'Design confirmed: static visual evidence only; interactions are not verified')
    }
    return this.save(project)
  }
  async launch(ownerId: number, id: string, value: unknown, token: string, autoPrdDepth = 0) {
    const body = requirementObject(value, ['expectedVersion', 'stage', 'instruction', 'screenId', 'revisionId', 'restartPrd'])
    const supplementary = body.stage === 'reconstruct' || body.stage === 'business-review'
    if (!['analyze', 'prd', 'design', 'validate', 'reconstruct', 'business-review'].includes(String(body.stage)) || (body.revisionId !== undefined && !supplementary)) throw new RequirementServiceError(400, 'Invalid job stage or revision')
    const stage = body.stage as RequirementJobStage
    const project = await this.editable(ownerId, id, body.expectedVersion)
    if (this.active.has(id)) conflict('Previous job has not settled')
    if (body.restartPrd !== undefined && (body.restartPrd !== true || stage !== 'prd' || project.jobs.at(-1)?.stage !== 'prd' || !['failed', 'interrupted'].includes(project.jobs.at(-1)!.status))) throw new RequirementServiceError(400, '仅失败或中断的 PRD 作业可以显式从头撰写')
    const adjustment = body.screenId !== undefined ? { screenId: requirementText(body.screenId, 100), instruction: requirementText(body.instruction, 10000) } : undefined
    if (adjustment && (stage !== 'design' || !project.revisions.at(-1)?.screens.some(screen => screen.id === adjustment.screenId))) throw new RequirementServiceError(400, 'Select an existing design page')
    if (body.instruction !== undefined && !adjustment) {
      if (stage !== 'analyze') throw new RequirementServiceError(400, 'Revision instructions require analysis first')
      project.description = requirementText(`${project.description}\n\n${requirementText(body.instruction, 10000)}`, 100000)
      this.invalidate(project)
    }
    if (this.unresolved(project).length) conflict('Resolve pending questions first')
    const revision = project.revisions.at(-1)
    if (stage === 'business-review' && (!revision || body.revisionId !== revision.id || revision.prd.templateVersion !== 2 || !this.currentPrd(project))) conflict('请选择当前有效的双模板 PRD 修订')
    if (stage === 'reconstruct') {
      const plan = revision?.capturePlan
      if (!revision || body.revisionId !== revision.id || !this.currentPrd(project) || !plan?.sourceFallback || revision.existingPages?.length || plan.sourceFallback.images?.length || !project.sources.some(source => source.kind === 'file' && source.name === 'existing-project-code.md') || !captureFingerprintMatches(plan.fingerprint, project, revision.prd, plan.blocks)) conflict('当前修订缺少匹配的源码降级基线，或已保存现状图')
    }
    if (stage !== 'analyze' && !this.analyzed(project)) conflict('Analyze current inputs first')
    if (stage === 'design' && (!revision?.confirmedAt || !this.currentPrd(project))) conflict('Confirm the current PRD first')
    const pagePreview = !!project.preview && !backendOnlyInputs(project)
    if (['prd', 'design'].includes(stage) && pagePreview && !currentRepositorySources(project.sources, project.repositories).some(source => source.repositoryRole !== 'backend' && source.kind === 'file' && source.name === 'existing-project-code.md')) throw new RequirementServiceError(400, '自动页面取证需要现有前端代码快照，用于确认 PRD 对应路由')
    if (stage === 'validate' && (!revision?.confirmedAt || !revision.screens.length || !this.currentPrd(project))) conflict('Generate a confirmed current PRD design first')
    if (stage !== 'validate') await this.selectedModel(project.modelId, token, !supplementary && ((['prd', 'design'].includes(stage) && pagePreview) || project.sources.some(source => /\.(png|jpe?g|webp)$/i.test(source.name))))
    if (project.jobs.length >= 500) conflict('Job limit reached')
    const job = { id: randomUUID(), stage, ...(supplementary ? { revisionId: revision!.id } : {}), status: 'running' as const, startedAt: now() }
    project.jobs.push(job)
    if (!supplementary) project.status = 'running'
    const saved = await this.save(project)
    this.streams.open(ownerId, id, job.id, stage)
    const controller = new AbortController()
    const work = Promise.resolve()
      .then(() => this.execute(saved, job.id, stage, token, controller.signal, adjustment, body.restartPrd === true, autoPrdDepth))
      .then(async followUp => {
        if (this.active.get(id)?.work === work) this.active.delete(id)
        if (followUp && !controller.signal.aborted && !this.closing) {
          try {
            const fresh = await this.detail(ownerId, id)
            if (fresh.status !== 'running' && !this.active.has(id)) {
              await this.launch(ownerId, id, { expectedVersion: fresh.version, stage: followUp }, token, autoPrdDepth + (stage === 'prd' ? 1 : 0))
            }
          } catch (err) {
            console.error('[requirements:auto_followup_failed]', JSON.stringify({ projectId: id, followUp, message: err instanceof Error ? err.message : 'unknown' }))
          }
        }
        this.streams.finish(job.id, 'succeeded')
      })
    this.active.set(id, { controller, work })
    void work.finally(() => { if (this.active.get(id)?.work === work) this.active.delete(id) }).catch(() => {})
    return saved
  }
  private async updateJob(ownerId: number, id: string, jobId: string, action: (project: RequirementProject) => void) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const project = await this.detail(ownerId, id)
      if (!project.jobs.some(job => job.id === jobId && job.status === 'running')) return
      const firstNewEvent = project.events.length
      action(project)
      for (const event of project.events.slice(firstNewEvent)) event.jobId = jobId
      try { return await this.save(project) }
      catch (error) { if (!(error instanceof RequirementConflictError)) throw error }
    }
    throw new RequirementConflictError()
  }
  private async execute(project: RequirementProject, jobId: string, stage: RequirementJobStage, token: string, signal: AbortSignal, designAdjustment?: RequirementDesignAdjustment, restartPrd = false, autoPrdDepth = 0): Promise<'prd' | undefined> {
    const inputFingerprint = requirementAgentFingerprint(project)
    project = { ...project, sources: currentRepositorySources(project.sources, project.repositories) }
    const assertCurrent = async () => {
      signal.throwIfAborted()
      const current = await this.detail(project.ownerId, project.id)
      if (!current.jobs.some(job => job.id === jobId && job.status === 'running') || requirementAgentFingerprint(current) !== inputFingerprint) throw new AgentBoundaryError('AGENT_STALE')
    }
    let phase: RequirementFailurePhase = stage === 'validate' ? 'prototype_validation' : 'model'
    let adjustedPrototypeId: string | undefined
    let prototypeCorrectionUsed = false
    const conversationCursors = new Map<string, { sequence: number; requestIndex: number }>()
    const priorPrd = project.jobs.at(-2)
    const loadPrdAudit = !restartPrd && stage === 'prd' && priorPrd?.stage === 'prd' && ['failed', 'interrupted'].includes(priorPrd.status) && this.repository.readPrdAudit ? async () => {
      await assertCurrent()
      return this.repository.readPrdAudit!(project.ownerId, project.id, priorPrd.id)
    } : undefined
    let streamBuffer = ''
    let lastDeltaPublishAt = 0
    let lastDeltaPublishLen = 0
    const publishStreamSnapshot = () => {
      if (stage === 'prd') {
        const partial = extractPartialPrd(streamBuffer)
        if (partial) this.streams.publishPrdPartial(jobId, partial)
      } else if (stage === 'analyze') {
        const partial = extractPartialAnalysis(streamBuffer)
        if (partial) this.streams.publishAnalysisPartial(jobId, partial)
      }
    }
    const modelContext: Parameters<RequirementModel['generate']>[2] = { root: this.root, token, signal, assertCurrent, loadPrdAudit, restartPrd, onProgress: async text => {
      signal.throwIfAborted()
      this.streams.publishProgress(jobId, text)
      await this.updateJob(project.ownerId, project.id, jobId, current => this.event(current, requirementText(text, 1000)))
    }, onTurnReset: () => {
      streamBuffer = ''
      lastDeltaPublishLen = 0
    }, onDelta: delta => {
      if (signal.aborted || (stage !== 'prd' && stage !== 'analyze')) return
      if (streamBuffer.length >= 600_000) return
      streamBuffer += delta
      const nowMs = Date.now()
      if (nowMs - lastDeltaPublishAt >= 180 || streamBuffer.length - lastDeltaPublishLen >= 160) {
        lastDeltaPublishAt = nowMs
        lastDeltaPublishLen = streamBuffer.length
        publishStreamSnapshot()
      }
    }, recordConversation: async entry => {
      if (!this.repository.appendConversation) throw new RequirementDiagnosticError('storage', 'CONVERSATION_STORAGE', 'Requirement repository does not support Copilot conversation records')
      const cursor = conversationCursors.get(entry.conversationId) ?? { sequence: 0, requestIndex: 0 }
      conversationCursors.set(entry.conversationId, cursor)
      if (entry.kind === 'request') cursor.requestIndex++
      await this.repository.appendConversation(project.ownerId, project.id, jobId, { ...entry, sequence: ++cursor.sequence, requestIndex: cursor.requestIndex })
    } }
    const prepareReview = async <Revision extends RequirementRevision>(revision: Revision): Promise<Revision> => {
      if (revision.prd.templateVersion !== 2 || (!this.model.prepareBusinessReview && stage !== 'business-review')) return revision
      const rawPrior = stage === 'prd' ? undefined : project.revisions.at(-1)?.businessReview
      const prior = rawPrior && (rawPrior.changes.length > 0 || rawPrior.pending.length > 0) ? rawPrior : undefined
      const previous = prior && { changes: prior.changes.map(change => ({ ...change, screenIds: [] as string[] })), pending: prior.pending }
      try {
        await assertCurrent()
        if (!this.model.prepareBusinessReview) throw new Error('Review unavailable')
        const proposal = await this.model.prepareBusinessReview(structuredClone({ ...project, revisions: [revision] }), { ...modelContext, businessReviewOnly: { previous } })
        const review = readBusinessReview(proposal, revision.prd, revision.screens)
        if (!previous && revision.prd.requirements.length > 0 && review.changes.length === 0 && review.pending.length === 0) {
          throw new Error('Empty business review')
        }
        if (previous && jsonDigest(previous) !== jsonDigest({ changes: review.changes.map(change => ({ ...change, screenIds: [] })), pending: review.pending })) throw new Error('Changed scope')
        await assertCurrent()
        return { ...revision, businessReview: { ...review, revisionId: revision.id } }
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof AgentBoundaryError) throw error
        if (stage === 'business-review') throw new RequirementDiagnosticError('output_validation', 'BUSINESS_REVIEW', '业务清单整理未完成；请重试，原稿未变更')
        await modelContext.onProgress('业务清单未完成，可在当前修订重新整理；完整开发规格不受影响')
        return previous ? { ...revision, businessReview: { ...previous, revisionId: revision.id } } : revision
      }
    }
    const abort = new Promise<never>((_resolve, reject) => {
      if (signal.aborted) reject(new Error('Cancelled'))
      else signal.addEventListener('abort', () => reject(new Error('Cancelled')), { once: true })
    })
    let taskWork: Promise<unknown> | undefined
    try {
      const innerWork = Promise.resolve().then(async () => {
        signal.throwIfAborted()
        if (stage === 'business-review') return { prepared: (await prepareReview(project.revisions.at(-1)!)).businessReview! }
        if (stage === 'validate') {
          const previous = project.revisions.at(-1)!
          const revision: RequirementRevision = { id: randomUUID(), createdAt: now(), prd: previous.prd, confirmedAt: previous.confirmedAt!, screens: previous.screens, ...(previous.prototypes ? { prototypes: previous.prototypes } : {}), ...(previous.existingPages ? { existingPages: previous.existingPages } : {}), ...(previous.capturePlan ? { capturePlan: previous.capturePlan } : {}) }
          if (previous.businessReview) revision.businessReview = { ...previous.businessReview, revisionId: revision.id }
          return (this.options.validatePrototype ?? validatePrototypeRevision)(project, revision, this.root, signal)
        }
        const sourceInput = stage === 'reconstruct' ? sourceReconstructionInput(project, project.revisions.at(-1)!) : undefined
        let validationFeedback: RequirementDesignValidationFeedback | undefined
        for (let attempt = 0; ; attempt++) {
          signal.throwIfAborted()
          phase = 'model'
          await assertCurrent()
          const result = await this.model.generate(stage === 'reconstruct' ? 'design' : stage, structuredClone(sourceInput ?? project), { ...modelContext, ...(sourceInput ? { sourceReconstruction: true } : {}), designAdjustment: designAdjustment ? { ...designAdjustment, ...(validationFeedback ? { validationFeedback: structuredClone(validationFeedback) } : {}) } : undefined, ...(stage === 'design' && !designAdjustment && validationFeedback ? { designValidationFeedback: structuredClone(validationFeedback) } : {}), onLoginRequired: controls => this.loginRequired(project, jobId, stage, controls, signal), saveScopeCheckpoint: async checkpoint => {
            signal.throwIfAborted()
            await assertCurrent()
            const verified = validateScopeCheckpoint(checkpoint, project.sources.map(source => source.id))
            if (stage !== 'prd' || verified.fingerprint !== scopeFingerprint(project)) throw new RequirementDiagnosticError('output_validation', 'PAGE_SCOPE_CHECKPOINT', '功能分类检查点与当前业务输入不一致')
            const saved = await this.updateJob(project.ownerId, project.id, jobId, current => {
              signal.throwIfAborted()
              if (requirementAgentFingerprint(current) !== inputFingerprint) throw new RequirementDiagnosticError('output_validation', 'STALE_AGENT_INPUT', '分类保存前需求输入已变化')
              current.scopeCheckpoint = structuredClone(verified)
              this.event(current, verified.mapping === undefined ? 'prd:scope_confirmed; 功能分类已保存，入口取证状态独立处理' : `prd:mapping_retained; 已保存 ${verified.mapping.length} 个源码验证映射，尚非截图基线`)
            })
            if (!saved) throw new RequirementDiagnosticError('storage', 'PAGE_SCOPE_CHECKPOINT', '功能分类未保存，任务已停止；未继续取证')
          }, claimPrototypeCorrection: () => {
            if (!designAdjustment || prototypeCorrectionUsed) return false
            prototypeCorrectionUsed = true
            return true
          }, savePrototypeConversation: async binding => {
            signal.throwIfAborted()
            if (!designAdjustment || binding.prototypeId !== prototypeConversationKey(project, designAdjustment.screenId)) throw new RequirementDiagnosticError('storage', 'CONVERSATION_STORAGE', '原型会话绑定与目标页面不一致')
            try {
              const saved = await this.updateJob(project.ownerId, project.id, jobId, current => {
                const bindings = current.prototypeConversations ?? []
                if (!bindings.some(item => item.prototypeId === binding.prototypeId) && bindings.length >= 500) throw new Error('Prototype conversation limit reached')
                current.prototypeConversations = [...bindings.filter(item => item.prototypeId !== binding.prototypeId), structuredClone(binding)]
              })
              if (!saved) throw new Error('Job no longer running')
              project.prototypeConversations = saved.prototypeConversations
            } catch {
              throw new RequirementDiagnosticError('storage', 'CONVERSATION_STORAGE', '原型会话绑定保存失败，已停止任务；未发送未持久化的后续请求')
            }
          } })
          signal.throwIfAborted()
          await assertCurrent()
          if (sourceInput) {
            phase = 'prototype_validation'
            await this.updateJob(project.ownerId, project.id, jobId, current => this.event(current, '正在渲染变更前页面并核对源码字段'))
            return { sourceImages: await renderSourceReconstruction(sourceInput, project.revisions.at(-1)!, result, this.root, signal) }
          }
          if (stage === 'prd' && result.prd && !result.questions?.length) {
            const revision = { id: randomUUID(), createdAt: now(), prd: validatePrd(result.prd, project.sources.map(source => source.id)), screens: [], ...(result.existingPages ? { existingPages: result.existingPages } : {}), ...(result.capturePlan ? { capturePlan: result.capturePlan } : {}) }
            return { authored: await prepareReview(revision) }
          }
          if (stage !== 'design') return result
          if (!designAdjustment) {
            if (!result.prototypes?.length) return result
            const previous = project.revisions.at(-1)!
            const prototypes = result.prototypes.map(prototype => ({ ...prototype, states: prototype.states.map(state => ({ ...state, id: randomUUID() })) }))
            const screens = validatePrototypeDesign(prototypes, previous.prd).screens
            const existingPages = result.existingPages
            const revision: RequirementRevision = { id: randomUUID(), createdAt: now(), prd: previous.prd, confirmedAt: previous.confirmedAt!, screens, prototypes, ...(existingPages ? { existingPages } : {}), ...(previous.capturePlan ? { capturePlan: previous.capturePlan } : {}) }
            phase = 'prototype_validation'
            await this.updateJob(project.ownerId, project.id, jobId, current => this.event(current, '设计原型生成完成，正在自动渲染截图并检查静态布局'))
            const validated = await (this.options.validatePrototype ?? validatePrototypeRevision)(project, revision, this.root, signal)
            signal.throwIfAborted()
            const screenErrors = new Set(validated.validation.screens.flatMap(check => [
              ...check.interactionErrors.map(error => `${check.screenId}: ${error}`),
              ...check.viewports.flatMap(view => view.errors.map(error => `${check.screenId} (${view.width}x${view.height}): ${error}`)),
            ]))
            const globalFailure = validated.validation.errors.some(error => !screenErrors.has(error))
            const evidenceComplete = validated.screens.every(screen => validated.screenshots?.filter(shot => shot.screenId === screen.id).length === 1 && validated.validation.screens.some(check => check.screenId === screen.id && check.visual === 'passed' && check.viewports.length >= 1 && check.viewports.every(view => !view.errors.length)))
            if (globalFailure || !evidenceComplete) {
              const reasons = validated.validation.screens.flatMap(check => check.viewports.flatMap(view => view.errors.map(error => {
                const reason = error === 'Horizontal geometry overflow' ? '水平布局溢出' : error === 'Capture target element missing' ? '精准入镜目标元素缺失' : error.startsWith('Missing visible mapping: ') ? '需求或验收映射不可见' : error.startsWith('Dangling DOM mapping: ') ? '存在未声明映射' : error === 'Broken or blocked image' ? '图片加载失败' : error === 'Blank or invisible body' || error === 'Blank screenshot pixels' ? '页面或截图为空' : '页面渲染失败'
                return `状态 ${revision.screens.findIndex(screen => screen.id === check.screenId) + 1} · ${view.width}px：${reason}`
              })))
              const details = [...new Set(reasons)].slice(0, 6)
              if (!evidenceComplete && !reasons.length) details.push('原型截图或状态检查不完整')
              if (globalFailure) details.push('全局映射检查失败或浏览器验证不可用')
              const failure = new RequirementDiagnosticError('prototype_validation', 'DESIGN_ADJUSTMENT_VALIDATION', `生成的设计原型未通过静态检查（${details.join('；')}），${attempt ? '自动重试 1 次后仍未通过，' : ''}未保存残次设计`)
              if (attempt >= 1) throw failure
              validationFeedback = {
                reason: failure.message,
                candidate: { prototypes: result.prototypes },
                states: validated.validation.screens.map((check, index) => ({
                  screenId: result.screens?.[index]?.id ?? check.screenId,
                  state: revision.screens[index]?.state ?? '',
                  viewports: check.viewports.map(view => ({ width: view.width, height: view.height, errors: view.errors.map(staticValidationError) })),
                })),
              }
              await this.updateJob(project.ownerId, project.id, jobId, current => this.event(current, `设计静态检查未通过，自动重试 1/1：${details.join('；')}；携带失败原因重新生成`))
              continue
            }
            return prepareReview(validated)
          }
          const previous = project.revisions.at(-1)!
          const originals = prototypeScreens(previous, designAdjustment.screenId)
          const targetPrototype = result.prototypes?.find(prototype => prototype.states.some(state => state.id === designAdjustment.screenId))
          if (result.prototypes && (!targetPrototype || targetPrototype.states.length !== originals.length || targetPrototype.states.some(state => !originals.some(original => original.id === state.id)) || (originals[0].prototypeId && targetPrototype.id !== originals[0].prototypeId) || previous.prototypes?.some(prototype => prototype.id === targetPrototype.id && prototype.id !== originals[0].prototypeId))) throw new RequirementDiagnosticError('output_validation', 'DESIGN_ADJUSTMENT', '共享原型状态或页面标识发生变化，原稿已保留')
          if (originals[0].prototypeId && !targetPrototype) throw new RequirementDiagnosticError('output_validation', 'DESIGN_ADJUSTMENT', '共享原型不能退回独立 HTML')
          const generated = targetPrototype ? validatePrototypeDesign([targetPrototype], previous.prd, previous.screens.filter(screen => !originals.some(original => original.id === screen.id))).screens : validateScreens(result.screens, previous.prd)
          const replacements = originals.map(original => {
            const replacement = generated.find(screen => screen.id === original.id)
            if (!replacement || replacement.title !== original.title || replacement.state !== original.state || JSON.stringify(replacement.requirementIds) !== JSON.stringify(original.requirementIds) || JSON.stringify(replacement.acceptanceIds) !== JSON.stringify(original.acceptanceIds)) throw new RequirementDiagnosticError('output_validation', 'DESIGN_ADJUSTMENT', '原型状态缺失或页面映射发生变化，原稿已保留')
            return replacement
          })
          if (originals.every((original, index) => original.html.trim() === replacements[index].html.trim())) throw new RequirementDiagnosticError('output_validation', 'DESIGN_ADJUSTMENT_UNCHANGED', '模型返回的原型与原稿相同，未产生调整；原稿已保留')
          const stateIds = new Map(originals.map(screen => [screen.id, randomUUID()]))
          const screens = validateScreens(previous.screens.map(screen => {
            const replacement = replacements.find(item => item.id === screen.id)
            return replacement ? { ...replacement, id: stateIds.get(screen.id)! } : screen
          }), previous.prd)
          const prototypes = targetPrototype ? [...(previous.prototypes ?? []).filter(prototype => prototype.id !== originals[0].prototypeId), { ...targetPrototype, states: targetPrototype.states.map(state => ({ ...state, id: stateIds.get(state.id)! })) }] : previous.prototypes
          const revision: RequirementRevision = { id: randomUUID(), createdAt: now(), prd: previous.prd, confirmedAt: previous.confirmedAt, screens, ...(prototypes ? { prototypes } : {}), ...(previous.existingPages ? { existingPages: previous.existingPages } : {}), ...(previous.capturePlan ? { capturePlan: previous.capturePlan } : {}) }
          phase = 'prototype_validation'
          await this.updateJob(project.ownerId, project.id, jobId, current => this.event(current, '原型调整完成，正在重新生成所有状态截图并检查静态布局'))
          const validated = await (this.options.validatePrototype ?? validatePrototypeRevision)(project, revision, this.root, signal)
          signal.throwIfAborted()
          const targetIds = new Set<string>(stateIds.values())
          const targetChecks = validated.validation.screens.filter(check => targetIds.has(check.screenId))
          const screenErrors = new Set(validated.validation.screens.flatMap(check => [
            ...check.interactionErrors.map(error => `${check.screenId}: ${error}`),
            ...check.viewports.flatMap(view => view.errors.map(error => `${check.screenId} (${view.width}x${view.height}): ${error}`)),
          ]))
          const globalFailure = validated.validation.errors.some(error => !screenErrors.has(error))
          const targetEvidenceComplete = [...targetIds].every(id => validated.screenshots?.filter(shot => shot.screenId === id).length === 1 && targetChecks.filter(check => check.screenId === id).length === 1 && targetChecks.some(check => check.screenId === id && check.visual === 'passed' && check.viewports.length === 1 && check.viewports[0].width === 1600 && check.viewports[0].height === 1000 && !check.viewports[0].errors.length))
          if (globalFailure || !targetEvidenceComplete) {
            const reasons = targetChecks.flatMap(check => check.viewports.flatMap(view => view.errors.map(error => {
              const reason = error === 'Horizontal geometry overflow' ? '水平布局溢出' : error === 'Capture target element missing' ? '精准入镜目标元素缺失' : error.startsWith('Missing visible mapping: ') ? '需求或验收映射不可见' : error.startsWith('Dangling DOM mapping: ') ? '存在未声明映射' : error === 'Broken or blocked image' ? '图片加载失败' : error === 'Blank or invisible body' || error === 'Blank screenshot pixels' ? '页面或截图为空' : '页面渲染失败'
              return `状态 ${revision.screens.findIndex(screen => screen.id === check.screenId) + 1} · ${view.width}px：${reason}`
            })))
            const details = [...new Set(reasons)].slice(0, 6)
            if (!targetEvidenceComplete && !reasons.length) details.push('目标原型截图或状态检查不完整')
            if (globalFailure) details.push('全局映射检查失败或浏览器验证不可用')
            if (!details.length) details.push('全局映射检查失败或浏览器验证不可用')
            const failure = new RequirementDiagnosticError('prototype_validation', 'DESIGN_ADJUSTMENT_VALIDATION', `调整后的原型未通过静态检查（${details.join('；')}），${attempt ? '自动重试 1 次后仍未通过，' : ''}未更新原型或 PRD 截图；原稿已保留`)
            if (attempt >= 1) throw failure
            validationFeedback = {
              reason: failure.message,
              candidate: targetPrototype ? { prototypes: [targetPrototype] } : { screens: replacements },
              states: targetChecks.map(check => {
                const original = originals.find(screen => stateIds.get(screen.id) === check.screenId)!
                return { screenId: original.id, state: original.state, viewports: check.viewports.map(view => ({ width: view.width, height: view.height, errors: view.errors.map(staticValidationError) })) }
              }),
            }
            await this.updateJob(project.ownerId, project.id, jobId, current => this.event(current, `原型静态检查未通过，自动重试 1/1：${details.join('；')}；携带失败原因和调整候选重新生成，原稿未变更`))
            continue
          }
          adjustedPrototypeId = targetPrototype?.id
          return prepareReview(validated)
        }
      })
      taskWork = innerWork
      void innerWork.catch(() => {})
      const output = await Promise.race([innerWork, abort])
      signal.throwIfAborted()
      phase = 'storage'
      let autoFollowUpStage: 'prd' | undefined
      await this.updateJob(project.ownerId, project.id, jobId, current => {
        autoFollowUpStage = undefined
        if (requirementAgentFingerprint(current) !== inputFingerprint) throw new AgentBoundaryError('AGENT_STALE')
        if ('prepared' in output && output.prepared) {
          current.revisions.at(-1)!.businessReview = output.prepared
          this.event(current, '已整理本修订的业务变更和设计选图；开发稿与确认记录不变')
        } else if ('authored' in output && output.authored) {
          current.prototypeConversations = []
          this.appendRevision(current, output.authored)
          current.status = 'prd_review'
        } else if ('sourceImages' in output) {
          const revision = current.revisions.at(-1)!
          revision.capturePlan!.sourceFallback!.images = output.sourceImages
          this.event(current, `已保存 ${output.sourceImages.length} 张源码现状复刻图；非真实截图`)
        } else if (stage === 'validate' || designAdjustment || (stage === 'design' && 'id' in (output as object))) {
          const revision = output as RequirementRevision
          if (stage === 'design' && !designAdjustment) current.prototypeConversations = []
          this.appendRevision(current, revision)
          if (designAdjustment) {
            const originalKey = prototypeConversationKey(project, designAdjustment.screenId)
            const binding = current.prototypeConversations?.find(binding => binding.prototypeId === originalKey)
            if (binding && adjustedPrototypeId) binding.prototypeId = adjustedPrototypeId
            this.event(current, `prototype:adjusted ${prototypeScreens(project.revisions.at(-1)!, designAdjustment.screenId)[0]?.title ?? ''}`)
          }
          current.status = 'design_review'
        } else {
          const result = output as Awaited<ReturnType<RequirementModel['generate']>>
          if (stage === 'analyze') {
            current.evidence = validateEvidence(result.evidence, project.sources)
            if (result.sourceAnchors?.length) current.sourceAnchors = validateSourceAnchors(result.sourceAnchors, project.sources)
            else delete current.sourceAnchors
            current.questions = validateQuestions(result.questions).map(question => {
              if (question.capture) throw new RequirementDiagnosticError('output_validation', 'PAGE_SCOPE_METADATA', '分析问题不得声明平台取证分类元数据')
              return current.decisions.some(decision => decision.question.id === question.id) ? { ...question, id: randomUUID() } : question
            })
            current.stageState = { analysisFingerprint: requirementAnalysisSignature(current) }
            this.event(current, `analysis:${jobId}`)
            if (current.clarificationMode === 'auto-recommended') {
              const pending = current.questions.filter(q => !current.decisions.some(d => d.question.id === q.id))
              if (pending.length > 0 && pending.every(q => q.recommendation?.trim()) && current.decisions.length + pending.length <= 1000) {
                const autoAt = now()
                current.decisions.push(...pending.map(question => ({ question, answer: question.recommendation.trim(), at: autoAt, autoAccepted: true })))
                current.stageState = { analysisFingerprint: requirementAnalysisSignature(current) }
                current.status = 'draft'
                this.event(current, `已按「推荐默认模式」自动采纳 ${pending.length} 条模型推荐决策，即将自动启动 PRD 生成`)
                autoFollowUpStage = 'prd'
              } else if (pending.length === 0) {
                current.status = 'draft'
                this.event(current, '已按「推荐默认模式」完成需求分析，即将自动启动 PRD 生成')
                autoFollowUpStage = 'prd'
              } else {
                current.status = 'needs_input'
              }
            } else {
              current.status = current.questions.length ? 'needs_input' : 'draft'
            }
          } else if (stage === 'prd') {
            if (result.questions?.length) {
              if (result.prd || result.capturePlan || result.existingPages) throw new Error('Clarification must not include a PRD or capture baseline')
              current.questions = validateQuestions(result.questions).map(question => {
                if (!question.capture) return { ...question, id: randomUUID() }
                if (question.capture.fingerprint !== current.scopeCheckpoint?.fingerprint || question.capture.blockIds.some(id => !current.scopeCheckpoint?.blocks.some(block => block.blockId === id && block.kind === 'existing')) || current.decisions.some(decision => decision.question.id === question.id)) throw new RequirementDiagnosticError('output_validation', 'PAGE_MAPPING_CONTEXT', '取证问题与当前分类不匹配或已回答；未重复询问业务范围')
                return question
              })
              current.stageState = { ...(current.stageState ?? { analysisFingerprint: requirementAnalysisSignature(current) }), prdClarificationJobId: jobId }
              this.event(current, `clarification:prd:${jobId}`)
              const canAutoAcceptPrd = current.clarificationMode === 'auto-recommended'
                && autoPrdDepth < 1
                && current.questions.every(q => !q.capture && q.recommendation?.trim())
                && current.decisions.length + current.questions.length <= 1000
              if (canAutoAcceptPrd) {
                const autoAt = now()
                current.decisions.push(...current.questions.map(question => ({ question, answer: question.recommendation.trim(), at: autoAt, autoAccepted: true })))
                current.stageState.analysisFingerprint = requirementAnalysisSignature(current)
                delete current.stageState.prdInputFingerprint
                delete current.stageState.prdRevisionId
                this.event(current, 'prd:inputs_changed')
                this.event(current, `已按「推荐默认模式」自动采纳 ${current.questions.length} 条 PRD 范围推荐，即将继续生成 PRD`)
                current.status = 'draft'
                autoFollowUpStage = 'prd'
              } else {
                current.status = 'needs_input'
                this.event(current, current.questions.every(question => question.capture) ? 'PRD 分类已确认，页面取证信息待补充：回答后只重试取证；未生成或覆盖 PRD' : 'PRD 范围待确认：回答后可继续生成 PRD；若修改代码或资料仍需重新分析；未生成或覆盖 PRD')
              }
            } else {
              current.prototypeConversations = []
              this.appendRevision(current, { id: randomUUID(), createdAt: now(), prd: validatePrd(result.prd, current.sources.map(source => source.id)), screens: [], ...(result.existingPages ? { existingPages: result.existingPages } : {}), ...(result.capturePlan ? { capturePlan: result.capturePlan } : {}) })
              current.status = 'prd_review'
            }
          } else {
            const previous = current.revisions.at(-1)!
            const prototypes = result.prototypes?.map(prototype => ({ ...prototype, states: prototype.states.map(state => ({ ...state, id: randomUUID() })) }))
            const screens = prototypes ? validatePrototypeDesign(prototypes, previous.prd).screens : validateScreens(result.screens, previous.prd).map(screen => ({ ...screen, id: randomUUID() }))
            const existingPages = result.existingPages
            current.prototypeConversations = []
            this.appendRevision(current, { id: randomUUID(), createdAt: now(), prd: previous.prd, confirmedAt: previous.confirmedAt!, screens, ...(prototypes ? { prototypes } : {}), ...(existingPages ? { existingPages } : {}), ...(previous.capturePlan ? { capturePlan: previous.capturePlan } : {}) })
            current.status = 'design_review'
          }
        }
        const job = current.jobs.find(item => item.id === jobId)!
        delete job.interaction
        job.status = 'succeeded'; job.endedAt = now()
      })
      publishStreamSnapshot()
      return autoFollowUpStage
    } catch (error) {
      const diagnostic = requirementDiagnostic(error, phase)
      const finalStatus = signal.aborted ? 'cancelled' : 'failed'
      const finalError = signal.aborted ? 'Job cancelled; late results discarded' : diagnostic.message
      if (!signal.aborted) console.error('[requirements:job_failed]', JSON.stringify({ projectId: project.id, jobId, stage, phase: diagnostic.phase, code: diagnostic.code, message: diagnostic.message }))
      await this.updateJob(project.ownerId, project.id, jobId, current => {
        const job = current.jobs.find(item => item.id === jobId)!
        delete job.interaction
        job.status = finalStatus; job.endedAt = now()
        job.error = finalError
        if (!signal.aborted) this.event(current, `failure:${jobId} ${diagnostic.phase} ${diagnostic.message}`)
        if (stage !== 'reconstruct' && stage !== 'business-review') current.status = finalStatus
      }).catch(() => {
        console.error('[requirements:failure_save_failed]', JSON.stringify({ projectId: project.id, jobId, stage, code: 'STORAGE' }))
      })
      this.streams.finish(jobId, finalStatus, finalError)
      return undefined
    } finally {
      if (taskWork) {
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          taskWork.catch(() => {}),
          new Promise<void>(resolve => {
            timer = setTimeout(resolve, 2000)
            timer.unref()
          }),
        ])
        if (timer) clearTimeout(timer)
      }
    }
  }
  private async loginRequired(project: RequirementProject, jobId: string, stage: RequirementJobStage, controls: RequirementLoginControls, signal: AbortSignal) {
    signal.throwIfAborted()
    const active = this.active.get(project.id)
    const remaining = Date.parse(controls.expiresAt) - Date.now()
    if (!active || active.login || !['prd', 'design'].includes(stage) || controls.origin !== project.preview?.origin || requirementPreviewOrigin(controls.origin) !== controls.origin || !Number.isFinite(remaining) || remaining <= 0 || remaining > 300000 || new Date(controls.expiresAt).toISOString() !== controls.expiresAt) conflict('Invalid login checkpoint')
    let resolve!: () => void, reject!: (error: Error) => void
    const waiting = new Promise<void>((done, fail) => { resolve = done; reject = fail })
    void waiting.catch(() => {})
    const pending: PendingLogin = { jobId, controls, busy: true, resolve, reject }
    active.login = pending
    const expired = () => reject(new RequirementDiagnosticError('output_validation', 'PAGE_CAPTURE_LOGIN_TIMEOUT', 'Browser login checkpoint expired; explicit retry required'))
    const cancelled = () => reject(new Error('Cancelled'))
    const timer = setTimeout(expired, remaining)
    signal.addEventListener('abort', cancelled, { once: true })
    try {
      const saved = await this.updateJob(project.ownerId, project.id, jobId, current => {
        current.jobs.find(job => job.id === jobId)!.interaction = { kind: 'browser_login', phase: 'ready', origin: controls.origin, expiresAt: controls.expiresAt }
      })
      if (!saved) conflict('Job is no longer running')
      signal.throwIfAborted()
      pending.busy = false
      await waiting
      signal.throwIfAborted()
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancelled)
      if (active.login === pending) delete active.login
      await this.updateJob(project.ownerId, project.id, jobId, current => { delete current.jobs.find(job => job.id === jobId)!.interaction })
    }
  }
  async login(ownerId: number, id: string, jobId: string, value: unknown) {
    const body = requirementObject(value, ['expectedVersion', 'action'])
    const expected = version(body.expectedVersion)
    if (!['open', 'continue'].includes(String(body.action))) throw new RequirementServiceError(400, 'Invalid login action')
    const project = await this.detail(ownerId, id)
    if (project.version !== expected) throw new RequirementConflictError()
    const job = project.jobs.find(job => job.id === jobId && job.status === 'running')
    const active = this.active.get(id), pending = active?.login
    if (this.closing || !pending || pending.jobId !== jobId || pending.busy || active!.controller.signal.aborted || !job?.interaction || job.interaction.expiresAt !== pending.controls.expiresAt || Date.parse(job.interaction.expiresAt) <= Date.now()) conflict('No active login checkpoint')
    if ((body.action === 'open' && job.interaction.phase !== 'ready') || (body.action === 'continue' && job.interaction.phase !== 'opened')) conflict('Invalid login action for current phase')
    pending.busy = true
    try {
      if (body.action === 'open') job.interaction.phase = 'opened'
      else delete job.interaction
      const saved = await this.save(project)
      active!.controller.signal.throwIfAborted()
      if (body.action === 'open') {
        try { await pending.controls.open() }
        catch {
          const error = new RequirementDiagnosticError('output_validation', 'PAGE_CAPTURE_BROWSER', 'Visible login browser could not be opened; explicit retry required')
          pending.reject(error)
          throw new RequirementServiceError(409, error.message)
        }
        active!.controller.signal.throwIfAborted()
      } else pending.resolve()
      return saved
    } finally { pending.busy = false }
  }
  async cancel(ownerId: number, id: string, jobId: string, value: unknown) {
    const body = requirementObject(value, ['expectedVersion'])
    const expected = version(body.expectedVersion)
    const project = await this.detail(ownerId, id)
    if (project.version !== expected) throw new RequirementConflictError()
    const job = project.jobs.find(item => item.id === jobId && item.status === 'running')
    if (!job) conflict('No matching running job')
    delete job.interaction
    job.status = 'cancelled'; job.endedAt = now()
    if (job.stage !== 'reconstruct' && job.stage !== 'business-review') project.status = 'cancelled'
    const saved = await this.save(project)
    this.active.get(id)?.controller.abort()
    return saved
  }
  async wait(id: string) { await this.active.get(id)?.work }
  async close() {
    this.closing = true
    for (const active of this.active.values()) active.controller.abort()
    await Promise.all([...this.active.values()].map(active => active.work))
  }
  async export(ownerId: number, id: string, revisionId: string, format: string, scope: unknown = 'full') {
    const project = await this.detail(ownerId, id)
    const revision = project.revisions.find(item => item.id === revisionId)
    if (!revision) throw new RequirementServiceError(404, 'Revision not found')
    if (!['md', 'docx', 'html', 'zip'].includes(format)) throw new RequirementServiceError(400, 'Invalid export format')
    if (scope !== 'full' && scope !== 'prd' && scope !== 'rich-doc') throw new RequirementServiceError(400, 'Invalid export scope')
    if (scope === 'prd' && format !== (revision.prd.templateVersion === 2 ? 'zip' : 'docx')) throw new RequirementServiceError(400, revision.prd.templateVersion === 2 ? 'Dual PRD export requires ZIP format' : 'PRD export requires Word format')
    if (scope === 'rich-doc' && format !== 'md' && format !== 'docx') throw new RequirementServiceError(400, 'Online document export supports md or docx')
    try { return await (this.options.exportRevision ?? exportRequirementRevision)(project, revision, format as 'md' | 'docx' | 'html' | 'zip', this.root, scope) }
    catch (error) {
      if (error instanceof RequirementPrdExportError) throw new RequirementServiceError(409, error.message)
      throw error
    }
  }
}