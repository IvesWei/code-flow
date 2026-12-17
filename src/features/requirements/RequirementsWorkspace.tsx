import * as React from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowRight, Check, ChevronDown, ClipboardList, Code2, Columns2, Copy, Download, ExternalLink, FileSearch, FileText, FolderOpen, GitBranch, GitCompareArrows, Globe, Layers, Maximize2, MessageSquare, MoreHorizontal, Play, Plus, RefreshCw, Save, Sparkles, Square, Terminal, Upload, X } from 'lucide-react'
import type {
  PrdRequirement,
  PrdRichDocument,
  RequirementClarificationMode,
  RequirementCodingResult,
  RequirementContextCatalog,
  RequirementDocCommentAnchor,
  RequirementInlineAiAction,
  RequirementInlineAiOutput,
  RequirementJobStage,
  RequirementPrdRefinementCandidate,
  RequirementProject,
  RequirementUiDesignLink,
  RequirementUiDesignPreviewItem,
  StructuredPrd,
} from '../../../shared/requirements'
import type { UiDesignDocument } from '../../../shared/ui-design'
import { businessReviewSections, type BusinessNote } from '../../../shared/business-review'
import type { PrdEdition } from '../../../shared/prd-template'
import { requirementAnalysisCurrent, requirementPrdClarification, requirementPrdCurrent, requirementPrdResumeReady } from '../../../shared/requirement-progress'
import { summarizeRequirementProgress } from '../../../shared/requirement-semantic-progress'
import { ModelPicker } from '../../components/ModelPicker'
import type { ModelOption } from '../../components/ModelPicker'
import { FilterSelect } from '../../components/FilterSelect'
import { WorkbenchHeader } from '../../components/WorkbenchHeader'
import { RecordSidebar, useRecordSidebar } from '../../components/RecordSidebar'
import { useNavigation } from '../../app/navigation'
import { invalidateAuth } from '../auth/auth-session'
import { uiDesignApi } from '../ui-design/api'
import { PrdReview } from './PrdReview'
import { PrdGeneratingDoc } from './PrdGeneratingDoc'
import { PrdDiffView } from './PrdDiffView'
import { PrdRefineModal } from './PrdRefineModal'
import { PrdCommentsDrawer } from './PrdCommentsDrawer'
import { RequirementClarificationStage } from './RequirementClarificationStage'
import { RequirementContextDrawer } from './RequirementContextDrawer'
import { BindUiDesignModal, EmbeddedUiDesignCard } from './EmbeddedUiDesignCard'
import { DesignReview } from './DesignReview'
import { BusinessPreview } from './BusinessReview'
import { CodeDirectoryInput } from './CodeDirectoryInput.tsx'
import { RemoteCodeInput } from './RemoteCodeInput'
import { WorkspaceContextImporter } from './WorkspaceContextImporter'
import { configuredRepositories, RepositoryFields, repositoryFieldsValid } from '../../components/RepositoryFields'
import { currentRepositorySources, repositoryConfigsConflict, repositoryLabels, repositoryRoles, sameSource, type RepositoryConfigs } from '../../../shared/code-repositories'
import { CodingHandoff } from './CodingHandoff'
import { readCodeSnapshot } from './code-directory'
import { ExecutionFeedback } from './ExecutionFeedback'
import { RequirementActivity, jobStages as stages, jobStatuses } from './RequirementActivity'
import { SystemPageEvidence } from './SystemPageEvidence'

const root = '/api/requirements/projects'
const statuses: Record<RequirementProject['status'], string> = { draft: '草稿', running: '运行中', needs_input: '待补充', prd_review: 'PRD 待审核', design_review: '设计待审核', completed: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' }
const statusTone = (status: RequirementProject['status']) => status === 'completed' ? 'success' : status === 'running' ? 'running' : ['needs_input', 'prd_review', 'design_review'].includes(status) ? 'warning' : ['failed', 'interrupted'].includes(status) ? 'danger' : 'neutral'
type PrimaryStageView = 'setup' | 'generating' | 'clarify' | 'artifacts'
type RightDrawerKind = null | 'sources' | 'evidence' | 'comments' | 'diagnostics'
type StageActionId = RequirementJobStage | 'confirm-prd' | 'confirm-design' | 'confirm-no-design' | 'restart-prd'
const feedbackActions = {
  history: { area: 'history', pending: '正在刷新项目列表…', success: '项目列表已更新' },
  refresh: { area: 'overview', pending: '正在重新读取任务状态…', success: '任务状态已更新' },
  create: { area: 'create', pending: '正在创建需求项目…', success: '需求项目已创建' },
  models: { area: 'models', pending: '正在读取模型目录…', success: '模型目录已更新' },
  analyze: { area: 'overview', pending: '正在提交需求分析任务…', success: '需求分析请求已提交，请查看任务执行状态' },
  prd: { area: 'overview', pending: '正在提交 PRD 生成任务…', success: 'PRD 生成请求已提交，请查看任务执行状态' },
  design: { area: 'overview', pending: '正在提交设计生成任务…', success: '设计生成请求已提交，请查看任务执行状态' },
  validate: { area: 'overview', pending: '正在提交静态检查任务…', success: '静态检查请求已提交，请查看任务执行状态' },
  reconstruct: { area: 'reconstruction', pending: '正在提交现状复刻任务…', success: '现状复刻请求已提交' },
  'business-review': { area: 'business-review', pending: '正在提交业务整理任务…', success: '业务整理请求已提交' },
  'confirm-prd': { area: 'overview', pending: '正在确认 PRD…', success: 'PRD 已确认' },
  'confirm-design': { area: 'overview', pending: '正在确认设计…', success: '设计已确认 · 交互未验证' },
  'confirm-no-design': { area: 'overview', pending: '正在确认无需界面设计…', success: '已确认无需界面设计，未启动开发' },
  cancel: { area: 'overview', pending: '正在取消任务…', success: '取消请求已处理，请查看任务状态' },
  login: { area: 'login', pending: '正在处理取证登录请求…', success: '登录请求已处理，请查看取证任务状态' },
  'capture-preview': { area: 'capture', pending: '正在保存修正后的取证地址…', success: '取证地址已保存' },
  'capture-note': { area: 'capture', pending: '正在提交访问补充说明…', success: '访问补充说明已保存' },
  upload: { area: 'sources', pending: '正在上传并保存资料…', success: '资料已上传，原始资料列表已更新' },
  'context-import': { area: 'sources', pending: '正在导入站内上下文资料…', success: '站内上下文已导入，原始资料列表已更新' },
  link: { area: 'sources', pending: '正在读取并保存链接资料…', success: '链接资料已添加' },
  preview: { area: 'preview', pending: '正在保存取证配置…', success: '取证配置已保存；页面取证将在后续生成任务中执行' },
  settings: { area: 'overview', pending: '正在更新项目执行偏好…', success: '项目执行偏好已更新' },
  answers: { area: 'answers', pending: '正在提交澄清答案…', success: '已填写的澄清答案已保存' },
  'save-prd': { area: 'prd', pending: '正在保存 PRD…', success: 'PRD 已保存' },
  'fork-draft': { area: 'prd', pending: '正在基于当前修订派生新草稿…', success: '已创建可编辑草稿修订' },
  'refine-prd': { area: 'prd', pending: '正在按要求局部改写该功能…', success: 'AI 局部改写建议已生成，请在对应功能下方审阅并采纳' },
  'resolve-refine': { area: 'prd', pending: '正在处理 AI 改写建议…', success: '局部改写建议已处理' },
  comment: { area: 'prd', pending: '正在保存评审批注…', success: '评审批注已更新' },
  'ui-links': { area: 'prd', pending: '正在更新 UI 画板关联…', success: 'UI 设计画板关联已更新' },
  'sync-ui-studio': { area: 'prd', pending: '正在同步 PRD 与设计页面到 UI 设计工作台…', success: '已同步到 UI 设计工作台并建立双向关联' },
  revision: { area: 'revision', pending: '正在创建修订…', success: '修订意见已保存' },
  export: { area: 'export', pending: '正在导出 PRD…', success: 'PRD 已开始下载' },
} as const
type FeedbackAction = keyof typeof feedbackActions
type FeedbackArea = typeof feedbackActions[FeedbackAction]['area']
type Operation = { id: FeedbackAction } & ({ state: 'pending' | 'success' } | { state: 'error'; error: string })

async function request<Value>(path: string, signal: AbortSignal, body?: unknown, method = 'POST'): Promise<Value> {
  const form = body instanceof FormData
  const response = await fetch(path, { signal, credentials: 'same-origin', ...(body === undefined ? {} : { method, ...(form ? {} : { headers: { 'Content-Type': 'application/json' } }), body: form ? body : JSON.stringify(body) }) })
  if (response.status === 401) invalidateAuth()
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : `请求失败 (${response.status})`)
  if (data === null) throw new Error('服务端未返回有效 JSON')
  return data as Value
}

function readAnswers(project: RequirementProject): Record<string, string> {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(`requirements:answers:${project.ownerId}:${project.id}`) || '{}')
    if (!value || typeof value !== 'object') return {}
    return Object.fromEntries(Object.entries(value).filter(([id, answer]) => project.questions.some(item => item.id === id) && typeof answer === 'string'))
  } catch { return {} }
}

export default function RequirementsWorkspace() {
  const { projectId = '' } = useParams<{ projectId: string }>()
  return <RequirementsPage key={projectId || 'new'} projectId={projectId} />
}

function RequirementsPage({ projectId }: { projectId: string }) {
  const navigate = useNavigation()
  const navigateWithState = useNavigate()
  const { state: routeState, hash: routeHash } = useLocation()
  const sidebar = useRecordSidebar()
  const [historySearch, setHistorySearch] = React.useState('')
  const [historyStatus, setHistoryStatus] = React.useState('all')
  const [projects, setProjects] = React.useState<RequirementProject[]>([])
  const [project, setProject] = React.useState<RequirementProject>()
  const [catalog, setCatalog] = React.useState<{ defaultModelId: string; models: ModelOption[] }>()
  const [modelError, setModelError] = React.useState('')
  const [modelId, setModelId] = React.useState('')
  const [title, setTitle] = React.useState('')
  const [description, setDescription] = React.useState('')
  const [initialClarificationMode, setInitialClarificationMode] = React.useState<RequirementClarificationMode>('interactive')
  const [initialWebResearch, setInitialWebResearch] = React.useState(false)
  const [autoAnalyzeOnContext, setAutoAnalyzeOnContext] = React.useState(false)
  const [initialFiles, setInitialFiles] = React.useState<File[]>([])
  const [initialUrl, setInitialUrl] = React.useState('')
  const [initialRepositories, setInitialRepositories] = React.useState<RepositoryConfigs>({})
  const [readOnCreate, setReadOnCreate] = React.useState(false)
  const [initialPreviewOrigin, setInitialPreviewOrigin] = React.useState('')
  const initialFileInput = React.useRef<HTMLInputElement>(null)
  const [files, setFiles] = React.useState<File[]>([])
  const [url, setUrl] = React.useState('')
  const [previewOrigin, setPreviewOrigin] = React.useState('')
  const [previewEntryDraft, setPreviewEntryDraft] = React.useState<{ projectId: string; saved: string; text: string }>()
  const [captureNote, setCaptureNote] = React.useState('')
  const [loginPromptOpen, setLoginPromptOpen] = React.useState(false)
  const loginDialog = React.useRef<HTMLDialogElement>(null)
  const loginTrigger = React.useRef<HTMLButtonElement>(null)
  const [instruction, setInstruction] = React.useState('')
  const [answers, setAnswers] = React.useState<Record<string, string>>({})
  const [questionId, setQuestionId] = React.useState('')
  const questionHeading = React.useRef<HTMLLegendElement>(null)
  const focusQuestion = React.useRef<'pointer' | 'keyboard' | undefined>(undefined)
  const [storageError, setStorageError] = React.useState('')
  const [query, setQuery] = useSearchParams()
  const revisionId = query.get('revision') || ''
  const setRevisionId = (value: string) => setQuery(previous => { const next = new URLSearchParams(previous); if (value) next.set('revision', value); else next.delete('revision'); return next }, { replace: true })
  const [selectedId, setSelectedId] = React.useState('')
  const [adjustedPage, setAdjustedPage] = React.useState<{ title: string; state: string }>()
  const [reading, setReading] = React.useState({ revisionId: '', requirementId: '' })
  const [editing, setEditing] = React.useState(false)
  const [docView, setDocView] = React.useState<'doc' | 'diff'>('doc')
  const [rightDrawer, setRightDrawer] = React.useState<RightDrawerKind>(null)
  const commentsOpen = rightDrawer === 'comments'
  const [commentsFocusReqId, setCommentsFocusReqId] = React.useState<string | undefined>(undefined)
  const [commentsFocusCommentId, setCommentsFocusCommentId] = React.useState<string | undefined>(undefined)
  const [moreMenuOpen, setMoreMenuOpen] = React.useState(false)
  const [moreMenuStyle, setMoreMenuStyle] = React.useState<React.CSSProperties>({})
  const moreMenuRef = React.useRef<HTMLDivElement>(null)
  const [stageOverride, setStageOverride] = React.useState<Exclude<PrimaryStageView, 'generating'> | undefined>(undefined)
  const [refineModalState, setRefineModalState] = React.useState<{
    requirement: PrdRequirement
    baseCandidate?: RequirementPrdRefinementCandidate
    initialCommentIds?: string[]
    initialInstruction?: string
  } | null>(null)
  const [bindUiReq, setBindUiReq] = React.useState<PrdRequirement | null>(null)
  const [uiDocuments, setUiDocuments] = React.useState<UiDesignDocument[]>([])
  const [uiPreviews, setUiPreviews] = React.useState<RequirementUiDesignPreviewItem[]>([])
  const [designPaneMode, setDesignPaneMode] = React.useState<'prototype' | 'ui-studio'>('prototype')
  const [syncedUiDoc, setSyncedUiDoc] = React.useState<{ id: string; title: string; artboardCount: number } | null>(null)
  const [split, setSplit] = React.useState(56)
  const [designPaneOpen, setDesignPaneOpen] = React.useState(true)
  const [draggingSplit, setDraggingSplit] = React.useState(false)
  const reviewGridRef = React.useRef<HTMLDivElement>(null)
  const [wideReview, setWideReview] = React.useState(false)
  const [editionOverride, setEditionOverride] = React.useState<PrdEdition | undefined>(undefined)
  const [noteSelection, setNoteSelection] = React.useState({ revisionId: '', key: '' })
  const reviewDialog = React.useRef<HTMLDialogElement>(null)
  const reviewTrigger = React.useRef<HTMLButtonElement>(null)
  const restoreReviewFocus = React.useRef(false)
  const [mobileView, setMobileView] = React.useState('prd')
  const [busy, setBusy] = React.useState(false)
  const [operation, setOperation] = React.useState<Operation>()
  const [exporting, setExporting] = React.useState(false)
  const [exportStatus, setExportStatus] = React.useState<{ revisionId: string; error: boolean; text: string }>()
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState(() => projectId && typeof routeState?.creationWarning === 'string' ? routeState.creationWarning as string : '')
  const [synced, setSynced] = React.useState(false)
  const scope = React.useRef<AbortController | null>(null)
  const lock = React.useRef(false)
  const fileInput = React.useRef<HTMLInputElement>(null)
  const exportTrigger = React.useRef<HTMLButtonElement>(null)
  const savedAnswers = React.useRef(false)
  const revision = revisionId ? project?.revisions.find(item => item.id === revisionId) : project?.revisions.at(-1)
  const latest = project?.revisions.at(-1)
  const validation = revision?.validation as (NonNullable<typeof revision>['validation'] & {
    artifactVersion?: number; allScreensValidated?: boolean; interactionVerified?: boolean; mode?: string
    screens?: { screenId: string; visual: string; interaction: string }[]; limitations?: unknown
  }) | undefined
  const staticValidated = !!revision?.screens.length && !!validation && !validation.errors.length && validation.artifactVersion === 1 && validation.allScreensValidated === true && validation.interactionVerified === false && validation.mode === 'static-script-disabled' && validation.screens?.length === revision.screens.length && revision.screens.every(screen => validation.screens?.some(check => check.screenId === screen.id && check.visual === 'passed' && check.interaction === 'not_verified'))
  const historical = !!revisionId && revisionId !== latest?.id
  const defaultEdition: PrdEdition = revision && !revision.confirmedAt && !revision.businessReview && !revision.screens.length
    ? 'development'
    : 'business'
  const edition: PrdEdition = editionOverride ?? defaultEdition
  const setEdition = setEditionOverride
  const business = revision?.prd.templateVersion === 2 && edition === 'business'
  const focusedBusiness = business && wideReview
  const businessNotes: BusinessNote[] = business && revision ? businessReviewSections(revision).flatMap(module => module.functions.flatMap(item => [...item.changes, ...item.pending])) : []
  const activeNote = businessNotes.find(note => noteSelection.revisionId === revision?.id && note.key === noteSelection.key) ?? businessNotes[0]
  const reviewJob = project?.jobs.findLast(item => item.stage === 'business-review' && item.revisionId === revision?.id)
  const lastJob = project?.jobs.findLast(item => item.stage !== 'reconstruct' && item.stage !== 'business-review')
  const evidenceJob = project?.jobs.findLast(item => item.stage === 'reconstruct' && item.revisionId === revision?.id)
  const designJob = lastJob?.stage === 'design' ? lastJob : undefined
  const designProgress = designJob ? project?.events.filter(event => event.at >= designJob.startedAt).at(-1) : undefined
  const runningJob = project?.jobs.find(item => item.status === 'running')
  const running = !!runningJob || project?.status === 'running'
  const loginInteraction = runningJob?.interaction
  const captureNeedsInput = lastJob?.status === 'failed' && /\[(?:PAGE_CAPTURE(?:_[A-Z]+)?|PAGE_MAPPING(?:_[A-Z_]+)?|DESIGN_STYLE_EVIDENCE)\]/.test(lastJob.error || '')
  const disabled = busy || running || historical || editing || !synced
  const endpoint = `${root}/${encodeURIComponent(projectId)}`
  const unresolved = project?.questions.filter(question => !project.decisions.some(item => item.question.id === question.id)) || []
  const questionIndex = Math.max(0, unresolved.findIndex(question => question.id === questionId))
  const currentQuestion = unresolved[questionIndex]
  const answeredCount = unresolved.filter(question => answers[question.id]?.trim()).length
  const analyzed = !!project && requirementAnalysisCurrent(project)
  const currentPrd = !!project && requirementPrdCurrent(project)
  const prdClarification = !!project && requirementPrdClarification(project)
  const prdResumeReady = !!project && requirementPrdResumeReady(project)
  const retryPrd = project?.jobs.at(-1)?.stage === 'prd' && ['failed', 'interrupted'].includes(project.jobs.at(-1)!.status)
  const primaryRunningGenerating = !!runningJob && (runningJob.stage === 'analyze' || runningJob.stage === 'prd')
  const autoStageView: PrimaryStageView = primaryRunningGenerating
    ? 'generating'
    : unresolved.length > 0
      ? 'clarify'
      : revision
        ? 'artifacts'
        : 'setup'
  const activeStage: PrimaryStageView = primaryRunningGenerating
    ? 'generating'
    : stageOverride === 'artifacts' && revision
      ? 'artifacts'
      : stageOverride === 'clarify' && (unresolved.length > 0 || (project?.decisions.length ?? 0) > 0)
        ? 'clarify'
        : stageOverride === 'setup'
          ? 'setup'
          : autoStageView

  const prevAutoAnchorRef = React.useRef<string>('')
  const autoAnchorKey = `${runningJob?.id ?? ''}:${runningJob?.stage ?? ''}:${unresolved.length > 0 ? 'q' : 'n'}:${latest?.id ?? ''}`
  React.useEffect(() => {
    if (prevAutoAnchorRef.current && prevAutoAnchorRef.current !== autoAnchorKey) {
      setStageOverride(undefined)
      setOperation(prev => prev?.state === 'success' ? undefined : prev)
    }
    prevAutoAnchorRef.current = autoAnchorKey
  }, [autoAnchorKey])

  React.useEffect(() => {
    if (operation?.state !== 'success') return
    const timer = window.setTimeout(() => {
      setOperation(prev => prev === operation ? undefined : prev)
    }, 4500)
    return () => window.clearTimeout(timer)
  }, [operation])

  const hasDesignContent = Boolean(
    revision && (
      revision.screens.length > 0
      || uiPreviews.length > 0
      || runningJob?.stage === 'design'
      || runningJob?.stage === 'validate'
    ),
  )
  const showDesignSplit = !editing && (wideReview || (hasDesignContent && designPaneOpen))

  const handleSplitPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const grid = reviewGridRef.current
    if (!grid) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    setDraggingSplit(true)
    const updateFromClientX = (clientX: number) => {
      const rect = grid.getBoundingClientRect()
      if (rect.width <= 0) return
      const rightPct = ((rect.right - clientX) / rect.width) * 100
      setSplit(Math.round(Math.max(30, Math.min(70, rightPct))))
    }
    const onMove = (moveEvent: PointerEvent) => updateFromClientX(moveEvent.clientX)
    const onUp = () => {
      setDraggingSplit(false)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  React.useLayoutEffect(() => {
    if (!moreMenuOpen) return
    const updatePosition = () => {
      const trigger = moreMenuRef.current?.querySelector('button')
      if (!trigger) return
      const rect = trigger.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight
      const margin = 12
      const menuWidth = Math.min(340, vw - margin * 2)
      const left = Math.max(margin, Math.min(rect.right - menuWidth, vw - menuWidth - margin))
      const spaceBelow = vh - rect.bottom - margin
      const spaceAbove = rect.top - margin
      const openUp = spaceBelow < 220 && spaceAbove > spaceBelow
      setMoreMenuStyle(openUp
        ? { left: `${left}px`, bottom: `${vh - rect.top + 6}px`, width: `${menuWidth}px`, maxHeight: `${Math.max(140, spaceAbove - 6)}px` }
        : { left: `${left}px`, top: `${rect.bottom + 6}px`, width: `${menuWidth}px`, maxHeight: `${Math.max(140, spaceBelow - 6)}px` })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [moreMenuOpen])

  React.useEffect(() => {
    if (!moreMenuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) setMoreMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setMoreMenuOpen(false)
        moreMenuRef.current?.querySelector('button')?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [moreMenuOpen])

  const openDrawer = React.useCallback((kind: RightDrawerKind) => {
    setMoreMenuOpen(false)
    setRightDrawer(prev => prev === kind ? null : kind)
  }, [])
  React.useLayoutEffect(() => {
    if (focusQuestion.current) {
      const heading = questionHeading.current
      if (heading) {
        heading.toggleAttribute('data-pointer-focus', focusQuestion.current === 'pointer')
        heading.focus()
      }
      focusQuestion.current = undefined
    }
  }, [currentQuestion?.id])
  React.useEffect(() => { setPreviewOrigin(project?.preview?.origin || '') }, [project?.preview?.origin])
  const storedPreviewEntries = project?.preview?.entryPaths?.join('\n') || ''
  const previewEntries = previewEntryDraft?.projectId === projectId && previewEntryDraft.saved === storedPreviewEntries ? previewEntryDraft.text : storedPreviewEntries
  const setPreviewEntries = (text: string) => setPreviewEntryDraft({ projectId, saved: storedPreviewEntries, text })
  const entryPaths = previewEntries.split(/\r?\n/).map(entry => entry.trim()).filter(Boolean)
  React.useEffect(() => { setLoginPromptOpen(!!loginInteraction) }, [loginInteraction?.expiresAt])
  React.useLayoutEffect(() => {
    const dialog = loginDialog.current
    if (!dialog || !loginInteraction) return
    if (loginPromptOpen && !dialog.open) dialog.showModal()
    if (!loginPromptOpen) { if (dialog.open) dialog.close(); loginTrigger.current?.focus() }
    return () => { if (dialog.open) dialog.close() }
  }, [loginPromptOpen, loginInteraction?.expiresAt])

  React.useLayoutEffect(() => {
    const dialog = reviewDialog.current
    if (!dialog) return
    dialog.close()
    if (!wideReview) {
      dialog.show()
      if (restoreReviewFocus.current) { reviewTrigger.current?.focus({ preventScroll: true }); restoreReviewFocus.current = false }
      return
    }
    restoreReviewFocus.current = true
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    dialog.showModal()
    return () => {
      dialog.close()
      document.body.style.overflow = overflow
    }
  }, [wideReview, !!revision])

  React.useEffect(() => {
    if (!selectedId) return
    const clearSelection = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || event.target.closest('.requirements-preview, .requirements-prd-pane, .requirements-mobile-switch, .req-stage-nav, .req-context-drawer, .prd-modal-backdrop, .prd-comments-drawer, .prd-ui-embed-card, [data-review-toggle]')) return
      setSelectedId('')
    }
    document.addEventListener('click', clearSelection)
    return () => document.removeEventListener('click', clearSelection)
  }, [selectedId])

  // Deep-link to requirement anchor (#REQ-xx) when navigating from shared link or UI Design Studio
  React.useEffect(() => {
    const hashId = decodeURIComponent(routeHash.replace(/^#/, '')).trim()
    if (!hashId || !revision) return
    if (revision.prd.requirements.some(item => item.id === hashId)) {
      setStageOverride('artifacts')
      if (revision.prd.templateVersion === 2 && edition === 'business') setEdition('development')
      setSelectedId(hashId)
    }
  }, [routeHash, revision?.id])

  // Load live UI Design Studio previews bound to the active revision
  const uiLinksFingerprint = React.useMemo(
    () => JSON.stringify(revision?.uiDesignLinks ?? []),
    [revision?.uiDesignLinks],
  )
  const reloadUiPreviews = React.useCallback(async (signal?: AbortSignal) => {
    if (!projectId || !revision?.id) { setUiPreviews([]); return }
    if (!revision.uiDesignLinks?.length) { setUiPreviews([]); return }
    try {
      const items = await request<RequirementUiDesignPreviewItem[]>(
        `${endpoint}/ui-design-previews?revision=${encodeURIComponent(revision.id)}`,
        signal ?? new AbortController().signal,
      )
      if (!signal?.aborted) setUiPreviews(items)
    } catch {
      if (!signal?.aborted) setUiPreviews([])
    }
  }, [projectId, revision?.id, revision?.uiDesignLinks?.length, endpoint])

  React.useEffect(() => {
    const controller = new AbortController()
    void reloadUiPreviews(controller.signal)
    return () => controller.abort()
  }, [reloadUiPreviews, uiLinksFingerprint])

  React.useEffect(() => {
    if (!uiPreviews.length && designPaneMode === 'ui-studio') setDesignPaneMode('prototype')
  }, [uiPreviews.length, designPaneMode])

  React.useEffect(() => {
    if ((project?.revisions.length ?? 0) < 2 && docView === 'diff') setDocView('doc')
  }, [project?.revisions.length, docView])

  const acceptProject = React.useCallback((value: RequirementProject) => {
    if (value.id !== projectId) throw new Error('服务端项目与当前地址不匹配')
    if (project && value.version < project.version) return
    setProject(previous => previous && previous.version > value.version ? previous : value)
    setProjects(previous => previous.map(item => item.id === value.id ? value : item))
    setSynced(true)
    if (!savedAnswers.current) { setAnswers(readAnswers(value)); savedAnswers.current = true }
  }, [projectId, project])
  const refresh = React.useCallback(async (signal: AbortSignal) => {
    try { acceptProject(await request<RequirementProject>(endpoint, signal)) }
    catch (caught) { if (!signal.aborted) setSynced(false); throw caught }
  }, [acceptProject, endpoint])
  const refreshFromEffect = React.useEffectEvent(refresh)
  React.useEffect(() => {
    const controller = new AbortController(); scope.current = controller
    void request<RequirementProject[]>(root, controller.signal).then(value => { if (!controller.signal.aborted) setProjects(value) }).catch(caught => { if (!controller.signal.aborted) setError(caught.message) })
    void request<{ defaultModelId: string; models: ModelOption[] }>('/api/copilot/models', controller.signal).then(value => { if (!controller.signal.aborted) setCatalog(value) }).catch(caught => { if (!controller.signal.aborted) setModelError(caught.message) })
    if (projectId) void refreshFromEffect(controller.signal).catch(caught => { if (!controller.signal.aborted) setError(caught.message) }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    else setLoading(false)
    return () => { controller.abort() }
  }, [projectId])
  React.useEffect(() => {
    if (!running) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try { await refreshFromEffect(controller.signal); if (!controller.signal.aborted) setError('') }
      catch (caught) { if (!controller.signal.aborted) setError(`任务状态同步失败：${caught instanceof Error ? caught.message : '刷新失败'}。后台任务可能仍在执行，请勿重复提交。`) }
      if (!controller.signal.aborted) timer = setTimeout(() => { void poll() }, 2500)
    }
    timer = setTimeout(() => { void poll() }, 2500)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [running])
  React.useEffect(() => {
    if (!project || !savedAnswers.current) return
    try { sessionStorage.setItem(`requirements:answers:${project.ownerId}:${project.id}`, JSON.stringify(answers)); setStorageError('') }
    catch { setStorageError('浏览器无法保存临时答案，请在离开前提交。') }
  }, [answers, project])

  async function action(work: (signal: AbortSignal) => Promise<void>, id?: FeedbackAction) {
    if (lock.current || !scope.current || scope.current.signal.aborted) return
    lock.current = true; setBusy(true); setError('')
    setOperation(id ? { id, state: 'pending' } : undefined)
    const signal = scope.current.signal
    try { await work(signal); if (id && !signal.aborted) setOperation({ id, state: 'success' }) }
    catch (caught) { if (!signal.aborted) { const message = caught instanceof Error ? caught.message : '请求失败'; setError(message); if (id) setOperation({ id, state: 'error', error: message }); throw caught } }
    finally { lock.current = false; if (!signal.aborted) setBusy(false) }
  }
  function run(id: FeedbackAction, work: (signal: AbortSignal) => Promise<void>) { void action(work, id).catch(() => {}) }
  function feedback(area: FeedbackArea) {
    if (!operation || feedbackActions[operation.id].area !== area) return null
    const labels = feedbackActions[operation.id]
    return <ExecutionFeedback state={operation.state} title={operation.state === 'pending' ? labels.pending : operation.state === 'error' ? operation.error : labels.success} detail={operation.state === 'pending' ? '操作正在执行，请勿重复提交。' : undefined} />
  }
  async function mutate(path: string, body: Record<string, unknown>, signal: AbortSignal, method = 'POST') {
    if (!project) return
    try { acceptProject(await request<RequirementProject>(`${endpoint}${path}`, signal, { ...body, version: project.version }, method)) }
    catch (caught) { await refresh(signal).catch(() => {}); throw caught }
  }
  function job(stage: RequirementJobStage, restartPrd = false) { run(stage, signal => mutate('/jobs', { stage, ...(restartPrd ? { restartPrd: true } : {}), ...(['reconstruct', 'business-review'].includes(stage) ? { revisionId: revision?.id } : {}), ...(stage === 'analyze' && instruction.trim() ? { instruction: instruction.trim() } : {}) }, signal)) }
  function exportPrd() {
    if (!revision) return
    const target = revision.id
    const dual = revision.prd.templateVersion === 2
    run('export', async signal => {
      setExporting(true)
      setExportStatus({ revisionId: target, error: false, text: dual ? '正在生成两份 PRD Word 文档及 ZIP 压缩包…' : '正在生成 PRD Word 文档及原型截图…' })
      try {
        const response = await fetch(`${endpoint}/exports?format=${dual ? 'zip' : 'docx'}&scope=prd&revision=${encodeURIComponent(target)}`, { signal, credentials: 'same-origin' })
        if (response.status === 401) invalidateAuth()
        if (!response.ok) {
          const data = await response.json().catch(() => null)
          throw new Error(typeof data?.error === 'string' ? data.error : `导出失败 (${response.status})`)
        }
        if (response.headers.get('content-type')?.split(';')[0] !== (dual ? 'application/zip' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')) throw new Error(dual ? '服务端未返回有效的双版本 PRD 压缩包' : '服务端未返回有效的 Word 文档')
        const blob = await response.blob()
        if (signal.aborted) return
        if (!blob.size) throw new Error(dual ? '导出的双版本 ZIP 文件为空' : '导出的 Word 文档为空')
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url; anchor.download = `prd-${projectId}-${target}.${dual ? 'zip' : 'docx'}`; anchor.click(); URL.revokeObjectURL(url)
        setExportStatus({ revisionId: target, error: false, text: dual ? '双版本 PRD 已开始下载：ZIP 内含业务评审版和开发规格版 Word。' : 'PRD Word 文档已开始下载，包含当前修订的原型截图。' })
      } catch (caught) {
        if (!signal.aborted) setExportStatus({ revisionId: target, error: true, text: caught instanceof Error ? caught.message : 'PRD 导出失败' })
        throw caught
      } finally { if (!signal.aborted) setExporting(false) }
    })
  }
  function go(event: React.MouseEvent<HTMLAnchorElement>, path: string) {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    if (editing && !window.confirm('尚有未保存的 PRD 编辑，确认离开？')) { event.preventDefault(); return }
    event.preventDefault(); navigate(path)
  }
  const selectedModel = modelId || catalog?.defaultModelId || 'auto'
  const modelAvailable = !!catalog && (selectedModel === 'auto' || catalog.models.some(item => item.id === selectedModel && !['disabled', 'unconfigured'].includes(item.policy || '')))
  function switchStage(target: Exclude<PrimaryStageView, 'generating'>) {
    if (activeStage === 'artifacts' && target !== 'artifacts' && editing && !window.confirm('尚有未保存的 PRD 编辑，确认切换阶段视图？草稿会保留。')) return
    setStageOverride(target)
  }
  function showQuestion(index: number, input: 'pointer' | 'keyboard') {
    if (index < 0 || index >= unresolved.length || index === questionIndex) return
    focusQuestion.current = input
    setQuestionId(unresolved[index].id)
  }
  function chooseAnswer(choice: string, input: 'pointer' | 'keyboard') {
    if (!currentQuestion) return
    setAnswers(previous => ({ ...previous, [currentQuestion.id]: choice }))
    showQuestion(questionIndex + 1, input)
  }
  function handleSubmitAnswers(submitted: { questionId: string; answer: string }[], autoContinue: boolean) {
    run(autoContinue ? (analyzed ? 'prd' : 'analyze') : 'answers', async signal => {
      if (!project) return
      const payload: Record<string, unknown> = { version: project.version, answers: submitted, ...(autoContinue ? { autoContinue: true } : {}) }
      const updated = await request<RequirementProject>(`${endpoint}/answers`, signal, payload, 'POST')
      acceptProject(updated)
      setAnswers(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => !submitted.some(item => item.questionId === id))))
      if (autoContinue && updated.status === 'running') {
        setStageOverride(undefined)
      }
    })
  }
  function handleAcceptRecommendedAndGenerate(submitted: { questionId: string; answer: string }[], allResolved: boolean) {
    if (!project || !submitted.length) return
    run(allResolved && analyzed ? 'prd' : 'answers', async signal => {
      const updated = await request<RequirementProject>(
        `${endpoint}/answers`,
        signal,
        { version: project.version, answers: submitted, ...(allResolved ? { autoContinue: true } : {}) },
        'POST',
      )
      acceptProject(updated)
      setAnswers(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => !submitted.some(item => item.questionId === id))))
      if (updated.status === 'running') {
        setStageOverride(undefined)
        return
      }
      if (allResolved && requirementAnalysisCurrent(updated)) {
        const launched = await request<RequirementProject>(`${endpoint}/jobs`, signal, { version: updated.version, stage: 'prd' }, 'POST')
        acceptProject(launched)
        setStageOverride(undefined)
      }
    })
  }
  function handleUpdateProjectSettings(patch: { clarificationMode?: RequirementClarificationMode; webResearchEnabled?: boolean }) {
    run('settings', signal => mutate('/settings', patch, signal, 'PATCH'))
  }
  async function maybeAutoAnalyzeAfterContext(updated: RequirementProject | undefined, signal: AbortSignal) {
    if (!autoAnalyzeOnContext || !updated || updated.status === 'running') return
    if (updated.questions.some(q => !updated.decisions.some(d => d.question.id === q.id))) return
    const launched = await request<RequirementProject>(`${endpoint}/jobs`, signal, { version: updated.version, stage: 'analyze' }, 'POST')
    acceptProject(launched)
    setStageOverride(undefined)
  }
  const stageActions: { id: StageActionId; label: string; icon: typeof Check; disabled: boolean }[] = project ? [
    { id: 'analyze', label: '分析需求', icon: Play, disabled: disabled || !['draft', 'needs_input', 'failed', 'cancelled', 'interrupted'].includes(project.status) || unresolved.length > 0 },
    { id: 'prd', label: prdResumeReady || retryPrd ? '继续生成 PRD' : '生成 PRD', icon: FileText, disabled: disabled || unresolved.length > 0 || !analyzed },
    ...(retryPrd && !captureNeedsInput ? [{ id: 'restart-prd' as const, label: project.preview ? '重新取证并生成 PRD' : '从头撰写 PRD', icon: RefreshCw, disabled: disabled || unresolved.length > 0 || !analyzed }] : []),
    { id: 'confirm-prd', label: '确认 PRD', icon: Check, disabled: disabled || !analyzed || !currentPrd || unresolved.length > 0 || !latest || !!latest.confirmedAt },
    { id: 'design', label: '生成设计', icon: Play, disabled: disabled || !analyzed || !currentPrd || unresolved.length > 0 || !latest?.confirmedAt },
    { id: 'validate', label: '检查静态设计', icon: Check, disabled: disabled || !analyzed || !currentPrd || unresolved.length > 0 || !latest?.confirmedAt || !latest.screens.length },
    { id: 'confirm-design', label: '确认设计', icon: Check, disabled: disabled || !analyzed || !currentPrd || unresolved.length > 0 || !latest?.confirmedAt || !staticValidated || !!latest.designConfirmedAt },
    ...(latest?.confirmedAt && !latest.screens.length && latest.prd.requirements.length && latest.prd.requirements.every(item => item.nonVisualReason?.trim()) ? [{ id: 'confirm-no-design' as const, label: '确认无需界面设计', icon: Check, disabled: disabled || !analyzed || !currentPrd || !!unresolved.length || !!latest.noDesignConfirmedAt }] : []),
  ] : []
  function performStageAction(id: StageActionId) {
    if (id === 'restart-prd') job('prd', true)
    else if (id === 'confirm-no-design') run(id, signal => mutate('/confirm', { target: 'no-design' }, signal))
    else if (id === 'confirm-prd' || id === 'confirm-design') run(id, signal => mutate('/confirm', { target: id === 'confirm-prd' ? 'prd' : 'design' }, signal))
    else job(id)
  }
  const nextActionId = !analyzed ? 'analyze' : !currentPrd ? 'prd' : !latest?.confirmedAt ? 'confirm-prd' : latest.noDesignConfirmedAt ? undefined : !latest.screens.length ? stageActions.some(item => item.id === 'confirm-no-design') ? 'confirm-no-design' : 'design' : !staticValidated ? 'validate' : !latest.designConfirmedAt ? 'confirm-design' : undefined
  const primaryAction = !running && !unresolved.length ? stageActions.find(item => item.id === nextActionId) : undefined
  const progressSteps = [
    { title: '需求分析', done: analyzed, note: analyzed ? '分析完成' : '待分析' },
    { title: 'PRD 评审', done: currentPrd && !!latest?.confirmedAt, note: currentPrd ? latest?.confirmedAt ? '已确认' : '待确认' : '待生成' },
    { title: '设计与静态检查', done: !!latest?.noDesignConfirmedAt || !!latest?.screens.length && staticValidated, note: latest?.noDesignConfirmedAt ? '无需界面设计' : latest?.screens.length ? staticValidated ? '静态检查通过 · 交互未验证' : '待检查 · 交互未验证' : '待生成设计' },
    { title: '确认设计', done: !!(latest?.designConfirmedAt || latest?.noDesignConfirmedAt), note: latest?.noDesignConfirmedAt ? '已确认无需界面' : latest?.designConfirmedAt ? '已确认 · 交互未验证' : '待确认' },
  ]
  const currentStep = progressSteps.findIndex(item => !item.done)
  const runningSemantic = React.useMemo(
    () => (project && runningJob ? summarizeRequirementProgress(project.events, runningJob) : undefined),
    [project, runningJob],
  )
  const taskFeedback = running && (
    <ExecutionFeedback
      state={loginInteraction ? 'waiting' : 'pending'}
      title={loginInteraction ? '页面取证等待人工登录' : runningSemantic ? runningSemantic.headline : runningJob ? `${stages[runningJob.stage]}进行中…` : '任务正在执行…'}
      detail={loginInteraction
        ? '请处理登录请求，后台任务尚未完成。'
        : `${runningSemantic?.subline || '任务已接收，等待后台进度更新。'}${runningJob ? `\n开始于 ${new Date(runningJob.startedAt).toLocaleString()}` : ''}`}
    />
  )
  const secondaryStageActions = stageActions.filter(item => item.id !== primaryAction?.id)
  const evidenceBadgeCount = project ? project.evidence.length + (project.sourceAnchors?.length ?? 0) : 0
  const createRepoInvalid = !repositoryFieldsValid(initialRepositories)
  const visualPreview = !!initialPreviewOrigin.trim() && (!initialRepositories.backend?.repository.trim() || !!initialRepositories.frontend?.repository.trim() || !!initialRepositories.fullstack?.repository.trim())
  const currentSources = project ? currentRepositorySources(project.sources, project.repositories) : []
  const roleForms = (settings: boolean) => project && repositoryRoles.map(role => {
    const saved = project.repositories?.[role], source = project.sources.findLast(source => source.repositoryRole === role && source.remoteCode && saved && sameSource(saved, source.remoteCode))
    return <RemoteCodeInput key={role} settings={settings} role={role} commit={source?.remoteCode?.commit} saved={saved} disabled={disabled} onAdd={selection => action(signal => mutate(settings ? '/repository' : '/remote-code-snapshot', { ...selection, role }, signal, settings ? 'PATCH' : 'POST'))} />
  })
  const formatTime = (value: string) => new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(value))
  async function createProjectWithContext(signal: AbortSignal) {
    const repositories = configuredRepositories(initialRepositories)
    let current = await request<RequirementProject>(root, signal, {
      title: title.trim(),
      description: description.trim(),
      modelId: selectedModel,
      ...(Object.keys(repositories).length ? { repositories } : {}),
      ...(initialClarificationMode !== 'interactive' ? { clarificationMode: initialClarificationMode } : {}),
      ...(initialWebResearch ? { webResearchEnabled: true } : {}),
    })
    const targetEndpoint = `${root}/${encodeURIComponent(current.id)}`
    const failures: string[] = []
    async function saveContext(label: string, save: () => Promise<RequirementProject>) {
      try { current = await save() }
      catch (caught) {
        signal.throwIfAborted()
        failures.push(`${label}：${caught instanceof Error ? caught.message : '保存失败'}`)
        current = await request<RequirementProject>(targetEndpoint, signal).catch(() => current)
      }
    }
    try {
      if (initialPreviewOrigin.trim()) await saveContext('现有系统取证', () => request(`${targetEndpoint}/preview`, signal, { version: current.version, origin: initialPreviewOrigin.trim(), entryPaths: [] }, 'PATCH'))
      if (initialFiles.length) await saveContext('需求文件', () => {
        const form = new FormData()
        form.set('version', String(current.version))
        initialFiles.forEach(file => form.append('files', file))
        return request(`${targetEndpoint}/sources`, signal, form)
      })
      if (initialUrl.trim()) await saveContext('参考文档链接', () => request(`${targetEndpoint}/sources`, signal, { version: current.version, url: initialUrl.trim() }))
      if (readOnCreate) for (const role of repositoryRoles) if (repositories[role]) await saveContext(`${repositoryLabels[role]}代码快照`, () => request(`${targetEndpoint}/remote-code-snapshot`, signal, { version: current.version, role, ...repositories[role] }))
    } finally {
      if (!signal.aborted) navigateWithState(`/requirements/${encodeURIComponent(current.id)}`, {
        state: failures.length ? { creationWarning: `项目已创建，以下资料未完成。请在「资料与代码」中重试：${failures.join('；')}` } : undefined,
      })
    }
  }
  const filteredProjects = projects.filter(item => {
    if (historyStatus !== 'all' && item.status !== historyStatus) return false
    const keyword = historySearch.trim().toLowerCase()
    return !keyword || item.title.toLowerCase().includes(keyword) || item.id.toLowerCase().includes(keyword)
  })
  const codingLink = revision ? project?.codingHandoffs?.find(link => link.revisionId === revision.id) : undefined
  const planningLink = revision ? project?.planningHandoffs?.find(link => link.revisionId === revision.id) : undefined
  const showDownstream = !!revision && (!!revision.confirmedAt || !!revision.designConfirmedAt || !!revision.noDesignConfirmedAt || !!codingLink || !!planningLink)
  const revisionComments = revision?.comments ?? []
  const openCommentsCount = revisionComments.filter(item => item.status === 'open').length
  const pendingRefinements = (revision?.prdRefinements ?? []).filter(item => item.status === 'pending')
  const prdReadOnly = focusedBusiness || historical || !!revision?.confirmedAt || !analyzed || unresolved.length > 0

  async function saveUiLinks(nextLinks: RequirementUiDesignLink[]) {
    if (!revision) return
    const payloadLinks = nextLinks.map(item => ({
      ...(item.id ? { id: item.id } : {}),
      requirementId: item.requirementId,
      documentId: item.documentId,
      artboardId: item.artboardId,
      ...(item.snapshotId ? { snapshotId: item.snapshotId } : {}),
      ...(item.pinnedNodeIds?.length ? { pinnedNodeIds: item.pinnedNodeIds } : {}),
      ...(item.caption ? { caption: item.caption } : {}),
    }))
    await action(signal => mutate('/ui-design-links', { revisionId: revision.id, links: payloadLinks }, signal, 'PUT'), 'ui-links')
  }
  async function handleBindUi(link: Omit<RequirementUiDesignLink, 'id' | 'linkedAt'>) {
    if (!revision) return
    const next: RequirementUiDesignLink[] = [
      ...(revision.uiDesignLinks ?? []),
      {
        ...link,
        id: typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `ui-link-${Date.now()}`,
        linkedAt: new Date().toISOString(),
      },
    ]
    await saveUiLinks(next)
  }
  async function handleCreateAndBindUi(req: PrdRequirement) {
    if (!project || !revision) return
    const created = await uiDesignApi.createDocumentFromRequirement({
      projectId: project.id,
      revisionId: revision.id,
      modelId: project.modelId,
    })
    setUiDocuments(prev => [created, ...prev.filter(item => item.id !== created.id)])
    const firstBoard = created.artboards[0]
    if (!firstBoard) throw new Error('新建的设计稿未包含画板')
    await handleBindUi({
      requirementId: req.id,
      documentId: created.id,
      artboardId: firstBoard.id,
      caption: `${req.title} 关联画板`,
    })
    setSyncedUiDoc({ id: created.id, title: created.title, artboardCount: created.artboards.length })
  }
  async function handleSyncRevisionToUiStudio() {
    if (!project || !revision) return
    await action(async signal => {
      const created = await uiDesignApi.createDocumentFromRequirement({
        projectId: project.id,
        revisionId: revision.id,
        modelId: project.modelId,
      })
      setUiDocuments(prev => [created, ...prev.filter(item => item.id !== created.id)])
      setSyncedUiDoc({ id: created.id, title: created.title, artboardCount: created.artboards.length })
      const boards = created.artboards
      if (boards.length > 0 && revision.prd.requirements.length > 0) {
        const existingLinks = (revision.uiDesignLinks ?? []).filter(link => link.documentId !== created.id)
        const autoLinks: RequirementUiDesignLink[] = revision.prd.requirements.map((req, idx) => {
          const matchedBoard = boards.find(board =>
            revision.screens.some(screen => screen.title === board.name && screen.requirementIds.includes(req.id))
            || revision.prd.blocks.some(block => block.title === board.name && block.requirementIds.includes(req.id)),
          ) ?? boards[idx % boards.length]
          return {
            id: typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `ui-sync-${idx}`,
            requirementId: req.id,
            documentId: created.id,
            artboardId: matchedBoard.id,
            caption: `${matchedBoard.name} · UI 工作台画板`,
            linkedAt: new Date().toISOString(),
          }
        })
        const payloadLinks = [...existingLinks, ...autoLinks].map(item => ({
          ...(item.id ? { id: item.id } : {}),
          requirementId: item.requirementId,
          documentId: item.documentId,
          artboardId: item.artboardId,
          ...(item.snapshotId ? { snapshotId: item.snapshotId } : {}),
          ...(item.pinnedNodeIds?.length ? { pinnedNodeIds: item.pinnedNodeIds } : {}),
          ...(item.caption ? { caption: item.caption } : {}),
        }))
        await mutate('/ui-design-links', { revisionId: revision.id, links: payloadLinks }, signal, 'PUT')
      }
    }, 'sync-ui-studio')
  }
  function handleSyncUiSnapshot(linkId: string, latestSnapshotId: string) {
    if (!revision) return
    const preview = uiPreviews.find(item => item.link.id === linkId)
    const next = (revision.uiDesignLinks ?? []).map(item => item.id === linkId ? {
      ...item,
      snapshotId: latestSnapshotId,
      ...(preview?.latestSnapshotVersionNumber ? { snapshotVersionNumber: preview.latestSnapshotVersionNumber } : {}),
    } : item)
    void saveUiLinks(next).catch(() => {})
  }
  function handleRemoveUiLink(linkId: string) {
    if (!revision) return
    const next = (revision.uiDesignLinks ?? []).filter(item => item.id !== linkId)
    void saveUiLinks(next).catch(() => {})
  }
  function handleOpenBindUi(req: PrdRequirement) {
    setBindUiReq(req)
    void uiDesignApi.listDocuments().then(setUiDocuments).catch(() => {})
  }
  async function handleSaveRichDoc(
    richDoc: PrdRichDocument,
    saveMode: 'in-place' | 'new-revision',
    options?: { silent?: boolean },
  ) {
    if (!project || !scope.current) return
    const signal = scope.current.signal
    if (options?.silent) {
      if (lock.current) return
      const updated = await request<RequirementProject>(`${endpoint}/rich-doc`, signal, { version: project.version, richDoc, editMode: saveMode }, 'PATCH')
      acceptProject(updated)
      return
    }
    await action(async sig => {
      await mutate('/rich-doc', { richDoc, editMode: saveMode }, sig, 'PATCH')
    }, 'save-prd')
  }
  async function handleInlineAiRewrite(payload: {
    action: RequirementInlineAiAction
    selectedText: string
    instruction: string
    surroundingContext?: string
    requirementId?: string
  }): Promise<RequirementInlineAiOutput> {
    if (!project || !revision || !scope.current) throw new Error('当前文档尚未就绪')
    return request<RequirementInlineAiOutput>(
      `${endpoint}/rich-doc/ai`,
      scope.current.signal,
      {
        version: project.version,
        revisionId: revision.id,
        ...payload,
      },
      'POST',
    )
  }
  async function handleAlignPrd() {
    if (!project || !revision) return
    await action(async signal => {
      await mutate('/rich-doc/align', { revisionId: revision.id }, signal, 'POST')
    }, 'save-prd')
  }
  async function handleAddInlineComment(payload: {
    quote: string
    body: string
    requirementId?: string
    label: string
  }): Promise<string | undefined> {
    if (!project || !revision || !scope.current) return undefined
    const beforeIds = new Set((revision.comments ?? []).map(c => c.id))
    const anchor: RequirementDocCommentAnchor = {
      kind: 'text-selection',
      label: payload.label,
      quote: payload.quote,
      ...(payload.requirementId ? { requirementId: payload.requirementId } : {}),
    }
    const updated = await request<RequirementProject>(
      `${endpoint}/comments`,
      scope.current.signal,
      { version: project.version, revisionId: revision.id, anchor, body: payload.body },
      'POST',
    )
    acceptProject(updated)
    const nextRev = updated.revisions.find(r => r.id === revision.id)
    const created = nextRev?.comments?.find(c => !beforeIds.has(c.id)) ?? nextRev?.comments?.at(-1)
    if (created) {
      setCommentsFocusReqId(payload.requirementId)
      setCommentsFocusCommentId(created.id)
    }
    return created?.id
  }
  function handleLocateInlineComment(commentId: string) {
    const el = document.querySelector<HTMLElement>(`mark[data-comment-id="${CSS.escape(commentId)}"]`)
    if (!el) return
    el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'center' })
    el.classList.add('is-flash')
    window.setTimeout(() => el.classList.remove('is-flash'), 1600)
  }
  function handleExportRichDoc(format: 'docx' | 'md') {
    if (!revision) return
    const target = revision.id
    run('export', async signal => {
      setExporting(true)
      setExportStatus({ revisionId: target, error: false, text: format === 'docx' ? '正在导出在线文档 Word (.docx)…' : '正在导出在线文档 Markdown (.md)…' })
      try {
        const response = await fetch(`${endpoint}/exports?format=${format}&scope=rich-doc&revision=${encodeURIComponent(target)}`, { signal, credentials: 'same-origin' })
        if (response.status === 401) invalidateAuth()
        if (!response.ok) {
          const data = await response.json().catch(() => null)
          throw new Error(typeof data?.error === 'string' ? data.error : `导出失败 (${response.status})`)
        }
        const blob = await response.blob()
        if (signal.aborted) return
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = `prd-doc-${projectId}-${target}.${format}`
        anchor.click()
        URL.revokeObjectURL(url)
        setExportStatus({ revisionId: target, error: false, text: format === 'docx' ? '在线文档 Word 已开始下载。' : '在线文档 Markdown 已开始下载。' })
      } catch (caught) {
        if (!signal.aborted) setExportStatus({ revisionId: target, error: true, text: caught instanceof Error ? caught.message : '在线文档导出失败' })
        throw caught
      } finally {
        if (!signal.aborted) setExporting(false)
      }
    })
  }
  async function handleResolveRefinement(
    candidateId: string,
    decision: 'adopt' | 'discard',
    options?: { force?: boolean; resolveComments?: boolean },
  ): Promise<{ conflict?: boolean; error?: string }> {
    if (!project || !scope.current || lock.current) return {}
    lock.current = true; setBusy(true); setError('')
    setOperation({ id: 'resolve-refine', state: 'pending' })
    const signal = scope.current.signal
    try {
      const response = await fetch(`${endpoint}/prd/refine/${encodeURIComponent(candidateId)}/resolve`, {
        method: 'POST',
        signal,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: project.version,
          action: decision,
          ...(options?.force ? { force: true } : {}),
          ...(options?.resolveComments !== undefined ? { resolveComments: options.resolveComments } : {}),
        }),
      })
      if (response.status === 401) invalidateAuth()
      const data = await response.json().catch(() => null)
      if (response.status === 409 && data?.code === 'TARGET_MODIFIED') {
        setOperation(undefined)
        await refresh(signal).catch(() => {})
        return { conflict: true, error: typeof data.error === 'string' ? data.error : '目标功能已变化，请确认是否强制覆盖' }
      }
      if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : `处理失败 (${response.status})`)
      acceptProject(data as RequirementProject)
      if (!signal.aborted) setOperation({ id: 'resolve-refine', state: 'success' })
      return {}
    } catch (caught) {
      if (!signal.aborted) {
        const message = caught instanceof Error ? caught.message : '处理局部改写建议失败'
        setError(message)
        setOperation({ id: 'resolve-refine', state: 'error', error: message })
      }
      return { error: caught instanceof Error ? caught.message : '处理局部改写建议失败' }
    } finally {
      lock.current = false
      if (!signal.aborted) setBusy(false)
    }
  }
  const renderSourcesAndPreview = (compact = false) => project && (
    <div className={compact ? 'req-drawer-stack' : 'req-setup-sources-grid'}>
      <section className="requirements-card" aria-label="需求资料">
        <div className="requirements-card-heading">
          <h3><FolderOpen size={16} aria-hidden="true" />原始资料与代码</h3>
          <span className="requirements-badge">用户输入 · {project.sources.length}</span>
        </div>
        {!project.sources.length && <p className="requirements-empty">暂无补充资料，可添加文件、链接或已有项目代码。</p>}
        {project.sources.length > 0 && (
          <ul className="requirements-source-list" aria-label="原始资料列表" tabIndex={0}>
            {project.sources.map(source => (
              <li key={source.id}>
                {source.kind === 'url' ? <Globe size={17} aria-hidden="true" /> : <FileText size={17} aria-hidden="true" />}
                <div>
                  <strong>{source.repositoryRole ? `${repositoryLabels[source.repositoryRole]}代码快照 · ${currentSources.includes(source) ? '当前' : '历史'}` : source.name}</strong>
                  <p>{source.kind === 'file' && source.name === 'existing-project-code.md' ? '代码快照（只读） · ' : ''}{source.kind === 'file' ? `${source.sizeBytes} B` : source.url}</p>
                  {source.remoteCode && (
                    <>
                      <p>仓库地址：{source.remoteCode.repository}</p>
                      <p>分支：{source.remoteCode.branch || '默认分支'} · 模块目录：{source.remoteCode.directory || '仓库根目录'}</p>
                    </>
                  )}
                  <details><summary>来源标识</summary><small>{source.id}</small>{source.remoteCode && <p>提交：{source.remoteCode.commit}</p>}</details>
                </div>
                <span className="requirements-badge">{source.kind === 'file' ? '文件' : '链接'}</span>
              </li>
            ))}
          </ul>
        )}
        <details className="requirements-source-additions">
          <summary><Upload size={15} aria-hidden="true" />补充文件与链接<ChevronDown size={14} aria-hidden="true" /></summary>
          <form onSubmit={event => {
            event.preventDefault()
            run('upload', async signal => {
              const form = new FormData()
              form.set('version', String(project.version))
              files.forEach(file => form.append('files', file))
              let updated: RequirementProject | undefined
              try { updated = await request<RequirementProject>(`${endpoint}/sources`, signal, form); acceptProject(updated) } catch (caught) { await refresh(signal).catch(() => {}); throw caught }
              setFiles([])
              if (fileInput.current) fileInput.current.value = ''
              await maybeAutoAnalyzeAfterContext(updated, signal)
            })
          }}>
            <fieldset disabled={disabled}>
              <label className={`requirements-upload-drop${files.length ? ' has-file' : ''}`}>
                <span>补充文件</span>
                <input ref={fileInput} type="file" multiple aria-label="补充文件" onChange={event => setFiles(Array.from(event.target.files || []))} />
                <strong aria-hidden="true">{files.length ? `已选 ${files.length} 个文件` : '选择要上传的资料文件或技术契约'}</strong>
                <small aria-hidden="true">支持 MD/TXT/PDF/DOCX、OpenAPI (JSON/YAML)、SQL、GraphQL、Proto 及截图 · 单次最多 7 个 · 累计 30 MiB</small>
              </label>
              {files.length > 0 && <ul className="requirements-file-pills">{files.map((file, index) => <li key={`${file.name}:${index}`}><span>{file.name}</span></li>)}</ul>}
              <button disabled={!files.length}><Upload size={15} />上传资料</button>
            </fieldset>
          </form>
          <form onSubmit={event => {
            event.preventDefault()
            run('link', async signal => {
              const updated = await request<RequirementProject>(`${endpoint}/sources`, signal, { version: project.version, url: url.trim() }, 'POST')
              acceptProject(updated)
              setUrl('')
              await maybeAutoAnalyzeAfterContext(updated, signal)
            })
          }}>
            <fieldset disabled={disabled}>
              <label>补充链接<input type="url" placeholder="https://example.com/requirement" required value={url} onChange={event => setUrl(event.target.value)} /></label>
              <button disabled={!/^https?:\/\//i.test(url.trim())}><Plus size={15} />添加链接</button>
            </fieldset>
          </form>
        </details>
        <WorkspaceContextImporter
          disabled={disabled}
          loadCatalog={signal => request<RequirementContextCatalog>(`${endpoint}/context-catalog`, signal)}
          onImport={payload => action(async signal => {
            const updated = await request<RequirementProject>(`${endpoint}/context-sources`, signal, { ...payload, version: project.version }, 'POST')
            acceptProject(updated)
            await maybeAutoAnalyzeAfterContext(updated, signal)
          }, 'context-import')}
        />
        <label className="req-auto-continue-check req-context-auto-check">
          <input
            type="checkbox"
            checked={autoAnalyzeOnContext}
            disabled={disabled}
            onChange={event => setAutoAnalyzeOnContext(event.target.checked)}
          />
          <span>补充资料 / 链接 / 站内上下文后自动开始分析需求</span>
        </label>
        {feedback('sources')}
        {project.remoteCodeConfig && <p className="requirements-prewrap" style={{ overflowWrap: 'anywhere' }}>已保存的仓库配置：{project.remoteCodeConfig.repository} · {project.remoteCodeConfig.branch || '默认分支'} · {project.remoteCodeConfig.directory || '仓库根目录'}</p>}
        {repositoryRoles.map(role => { const config = project.repositories?.[role]; return config && <p key={role} className="repo-access-note">{repositoryLabels[role]}仓库：{config.repository} · {config.branch || '默认分支'} · {config.directory || '仓库根目录'}</p> })}
        <details className="requirements-source-additions">
          <summary><FolderOpen size={15} aria-hidden="true" />添加已有项目代码<ChevronDown size={14} aria-hidden="true" /></summary>
          <div className="requirements-code-stack">
            <CodeDirectoryInput disabled={disabled} onAdd={selection => action(async signal => { const snapshot = await readCodeSnapshot(selection, signal); await mutate('/code-snapshot', { files: snapshot }, signal); await refresh(signal) })} />
            {roleForms(false)}
            {!project.repositories && <RemoteCodeInput saved={project.remoteCodeConfig} disabled={disabled} onAdd={selection => action(signal => mutate('/remote-code-snapshot', { ...selection }, signal))} />}
            <details className="requirements-repo-settings">
              <summary><GitBranch size={14} aria-hidden="true" />仅保存项目仓库默认配置（不拉取快照）<ChevronDown size={14} aria-hidden="true" /></summary>
              <div className="requirements-code-stack">
                {roleForms(true)}
                {project.remoteCodeConfig && <RemoteCodeInput settings saved={project.remoteCodeConfig} disabled={disabled} onAdd={selection => action(signal => mutate('/repository', { ...selection }, signal, 'PATCH'))} />}
              </div>
            </details>
          </div>
        </details>
      </section>

      <section className="requirements-card" aria-label="现有系统取证">
        <div className="requirements-card-heading">
          <h3><Layers size={16} aria-hidden="true" />现有系统取证</h3>
          <span className="requirements-badge" data-configured={!!project.preview || undefined}>{project.preview ? '已配置' : '未配置'}</span>
        </div>
        <p className="requirements-card-description">提供现有页面地址，作为设计参考与页面基线来源。</p>
        <form onSubmit={event => { event.preventDefault(); run('preview', signal => mutate('/preview', { origin: previewOrigin.trim(), entryPaths }, signal, 'PATCH')) }}>
          <fieldset disabled={disabled}>
            <label>现有系统地址<input type="url" aria-label="现有系统地址" placeholder="http://localhost:5173" maxLength={200} value={previewOrigin} onChange={event => setPreviewOrigin(event.target.value)} /></label>
            <label>完整业务入口（可选，每行一个）<textarea rows={3} maxLength={13000} aria-describedby="preview-entry-help" value={previewEntries} onChange={event => setPreviewEntries(event.target.value)} placeholder="https://tmp.test.sunmi.com/projects/overview/view?projectId=123" /></label>
            <p id="preview-entry-help" className="requirements-card-description">页面依赖项目或计划参数时，粘贴浏览器中的完整入口；最多 12 条，同一取证环境，不含密码、Cookie 或令牌。</p>
            <div className="requirements-toolbar requirements-compact-actions">
              <button type="submit" disabled={!previewOrigin.trim()}><Save size={15} />保存取证地址</button>
              {project.preview && (
                <>
                  <button type="button" onClick={() => run('preview', signal => mutate('/preview', { origin: project.preview!.origin }, signal, 'PATCH'))}><RefreshCw size={15} />下次重新取证</button>
                  <button type="button" onClick={() => run('preview', signal => mutate('/preview', { origin: '' }, signal, 'PATCH'))}><X size={15} />停用取证</button>
                </>
              )}
            </div>
          </fieldset>
          {project.preview && <p className="requirements-preview-status" role="status">{project.preview.origin} · 取证版本 {project.preview.generation}</p>}
        </form>
        {feedback('preview')}
      </section>
    </div>
  )

  const renderEvidenceSection = () => project && (
    <section className="requirements-card requirements-evidence" aria-label="资料证据">
      <div className="requirements-card-heading">
        <h3><FileText size={16} aria-hidden="true" />系统提取证据</h3>
        <span className="requirements-badge">只读依据</span>
      </div>
      <p className="requirements-card-description">系统整理的源码与资料摘录，不等同于用户原始输入或运行验证。</p>
      {!project.evidence.length && <p className="requirements-empty">{runningJob?.stage === 'analyze' ? '资料分析完成后，证据摘要会更新在此处。' : '分析需求后，在此查看资料摘要及其局限。'}</p>}
      {project.evidence.map(item => {
        const source = project.sources.find(s => s.id === item.sourceId)
        return (
          <article className="requirements-evidence-item" key={item.sourceId}>
            <h4>{source?.repositoryRole ? `${repositoryLabels[source.repositoryRole]}代码证据` : source?.name || item.sourceId}</h4>
            {source?.repositoryRole && <small className="repo-access-note">{source.remoteCode?.repository} · {source.remoteCode?.commit}</small>}
            <p className="requirements-prewrap">{item.summary}</p>
            {item.references?.map((reference, index) => (
              <details key={index}><summary>{reference.path}</summary><pre className="requirements-prewrap">{reference.quote}</pre></details>
            ))}
            <p className="requirements-limitations">局限：{item.limitations || '未记录'}</p>
          </article>
        )
      })}
      <SystemPageEvidence anchors={project.sourceAnchors ?? []} revision={revision} revisionNumber={revision ? project.revisions.indexOf(revision) + 1 : 0} historical={historical} endpoint={endpoint}>
        {!historical && !revision?.capturePlan?.sourceFallback?.images?.length && (
          <button type="button" disabled={disabled || !analyzed || !currentPrd || !!unresolved.length || !project.sources.some(source => source.kind === 'file' && source.name === 'existing-project-code.md')} onClick={() => job('reconstruct')}>
            <Layers size={15} aria-hidden="true" />生成现状复刻图
          </button>
        )}
        {(!evidenceJob || operation?.state === 'pending' || operation?.state === 'error') && !historical && feedback('reconstruction')}
        {evidenceJob?.status === 'running' && taskFeedback}
        {evidenceJob && ['failed', 'cancelled', 'interrupted'].includes(evidenceJob.status) && (
          <ExecutionFeedback state={evidenceJob.status === 'failed' ? 'error' : 'waiting'} title={`现状复刻${jobStatuses[evidenceJob.status]}`} detail={evidenceJob.error || '未保存复刻图，原修订保持不变。'} />
        )}
      </SystemPageEvidence>
    </section>
  )

  return <div className="workbench-shell">
    <RecordSidebar
      ariaLabel="需求项目"
      heading="需求项目"
      count={projects.length}
      desktopCollapsed={sidebar.desktopCollapsed}
      mobileOpen={sidebar.mobileOpen}
      onCloseMobile={sidebar.closeMobile}
      triggerRef={sidebar.triggerRef}
      headerAction={<button type="button" className="record-sidebar-icon-btn" disabled={busy} aria-label="刷新项目列表" title="刷新项目列表" onClick={() => run('history', async signal => { setProjects(await request<RequirementProject[]>(root, signal)); if (projectId) await refresh(signal) })}><RefreshCw size={14} aria-hidden="true" /></button>}
      primaryAction={<a className={!projectId ? 'is-active' : undefined} href="/requirements" onClick={event => { sidebar.closeMobile(); go(event, '/requirements') }}><Plus size={15} aria-hidden="true" />新建需求项目</a>}
      search={historySearch}
      onSearchChange={setHistorySearch}
      searchLabel="搜索需求项目"
      searchPlaceholder="搜索项目标题或编号…"
      statusFilter={{
        label: '需求状态筛选',
        value: historyStatus,
        options: [{ value: 'all', label: '全部状态' }, ...Object.entries(statuses).map(([value, label]) => ({ value, label }))],
        onChange: setHistoryStatus,
      }}
      feedback={feedback('history')}
      emptyText={projects.length ? '没有匹配的需求项目' : '暂无需求项目'}
      hasItems={filteredProjects.length > 0}
    >
      {filteredProjects.map(item => <a key={item.id} className="record-card" href={`/requirements/${encodeURIComponent(item.id)}`} aria-current={projectId === item.id ? 'page' : undefined} onClick={event => { sidebar.closeMobile(); go(event, `/requirements/${encodeURIComponent(item.id)}`) }}>
        <span className="record-card-dot" data-tone={statusTone(item.status)} aria-hidden="true" />
        <span className="record-card-body">
          <span className="record-card-top"><strong>{item.title}</strong><span className="record-card-id">#{item.id.slice(0, 6)}</span></span>
          <span className="record-card-meta">{statuses[item.status]} · {formatTime(item.updatedAt)}</span>
        </span>
      </a>)}
    </RecordSidebar>
    <div className="workbench-main">
      <WorkbenchHeader
        moduleName="需求与设计"
        moduleHref="/requirements"
        onFollowHref={go}
        currentTitle={project ? project.title : projectId ? '加载项目中…' : '新建需求项目'}
        sidebarOpen={sidebar.isOpen}
        onToggleSidebar={sidebar.toggleSidebar}
        sidebarToggleRef={sidebar.triggerRef}
        sidebarCount={projects.length}
        relations={(codingLink || planningLink) ? <>
          {codingLink && <a className="workbench-relation-pill" href={`/?task=${encodeURIComponent(codingLink.taskId)}`} onClick={event => go(event, `/?task=${encodeURIComponent(codingLink.taskId)}`)} title="查看此修订交接的开发任务"><Code2 size={13} aria-hidden="true" /><span>已交接开发 #{codingLink.taskId.slice(0, 6)}</span></a>}
          {planningLink && <a className="workbench-relation-pill" href={`/planning?planning=${encodeURIComponent(planningLink.planningId)}`} onClick={event => go(event, `/planning?planning=${encodeURIComponent(planningLink.planningId)}`)} title="查看此修订派生的用例规划"><ClipboardList size={13} aria-hidden="true" /><span>已关联规划 #{planningLink.planningId.slice(0, 6)}</span></a>}
        </> : undefined}
        actions={projectId ? <a className="workbench-quick-action" href="/requirements" onClick={event => go(event, '/requirements')}><Plus size={14} aria-hidden="true" />新建项目</a> : undefined}
        onError={setError}
      />
      <main className="requirements-workspace" aria-busy={loading || undefined}>
        <div className="requirements-canvas">
        {error && <div className="requirements-error" role="alert"><span>{error}</span><button disabled={busy} onClick={() => run('refresh', async signal => { if (projectId) await refresh(signal); else setProjects(await request<RequirementProject[]>(root, signal)) })}><RefreshCw size={15} />重新读取</button></div>}
        {!project && feedback('overview')}
        {loading && <p className="requirements-loading-note" role="status">正在读取项目…</p>}
        {!projectId && <div className="requirements-create-shell">
          <div className="requirements-create-hero">
            <div>
              <p className="requirements-eyebrow">STEP 01 · REQUIREMENTS &amp; UI DESIGN</p>
              <h2>新建需求项目</h2>
              <p className="requirements-card-description">基于需求原文、存量代码回溯与用户澄清，收敛业务评审版与开发规格版 PRD，并生成多状态桌面静态原型。</p>
            </div>
          </div>
          <form className="requirements-create" onSubmit={event => { event.preventDefault(); run('create', createProjectWithContext) }}>
            <fieldset disabled={busy}>
              <section className="requirements-form-section">
                <div className="requirements-section-title"><span className="requirements-section-index">01</span><div><h3>核心需求定义</h3><p>明确本次新增或改造的业务目标、涉及模块及范围边界</p></div></div>
                <label>项目名称<input required maxLength={200} placeholder="例如：测试计划模块支持自定义审批人与状态筛选" value={title} onChange={event => setTitle(event.target.value)} /></label>
                <label>需求描述<textarea required rows={7} placeholder="请描述业务背景、核心用户场景、预期变更的功能点、角色权限要求及明确不做的事项…" value={description} onChange={event => setDescription(event.target.value)} /></label>
                <div className="requirements-model-row">
                  <div className="requirements-model"><span>Copilot 模型</span><ModelPicker label="需求项目模型" value={selectedModel} models={catalog?.models} hasImages={initialFiles.some(file => /\.(png|jpe?g|webp)$/i.test(file.name)) || visualPreview} loading={!catalog && !modelError} disabled={busy || !catalog} onSelect={setModelId} /></div>
                  <small className="requirements-field-hint">涉及图片资料或现有系统页面截图取证时，请选择支持视觉能力的模型。</small>
                </div>
                <div className="req-create-preferences">
                  <fieldset className="req-mode-fieldset">
                    <legend>澄清与推进模式</legend>
                    <div className="req-mode-options">
                      <label className="req-mode-card" data-selected={initialClarificationMode === 'interactive' || undefined}>
                        <input
                          type="radio"
                          name="create-clarification-mode"
                          checked={initialClarificationMode === 'interactive'}
                          onChange={() => setInitialClarificationMode('interactive')}
                        />
                        <div>
                          <strong>逐项人工澄清（默认）</strong>
                          <small>重要分歧先由你确认，答完所有问题后自动接着生成 PRD</small>
                        </div>
                      </label>
                      <label className="req-mode-card" data-selected={initialClarificationMode === 'auto-recommended' || undefined}>
                        <input
                          type="radio"
                          name="create-clarification-mode"
                          checked={initialClarificationMode === 'auto-recommended'}
                          onChange={() => setInitialClarificationMode('auto-recommended')}
                        />
                        <div>
                          <strong>按模型推荐默认自动执行</strong>
                          <small>自动采纳推荐决策并连续生成在线 PRD，无需反复停顿问答</small>
                        </div>
                      </label>
                    </div>
                  </fieldset>
                  <label className="req-web-research-toggle">
                    <input
                      type="checkbox"
                      checked={initialWebResearch}
                      onChange={event => setInitialWebResearch(event.target.checked)}
                    />
                    <div>
                      <strong><Globe size={13} aria-hidden="true" /> 允许联网检索公开资料（竞品 / 行业方案 / 公开文档）</strong>
                      <small>仅允许只读公开 HTTPS 网页（严格拦截内网与凭据 URL、单次会话限 6 次检索 + 6 次抓页）</small>
                    </div>
                  </label>
                </div>
                {modelError && <p className="requirements-error" role="alert"><span>{modelError}</span><button type="button" onClick={() => run('models', async signal => { setCatalog(await request('/api/copilot/models', signal)); setModelError('') })}><RefreshCw size={15} />重试模型目录</button></p>}
              </section>
              <details className="requirements-form-section requirements-optional-context">
                <summary className="requirements-optional-summary">
                  <span className="requirements-section-index">02</span>
                  <div><h3>初始资料与代码上下文（选填）</h3><p>创建时一并附带需求文档、远程仓库代码或测试系统地址；也可创建后再补充</p></div>
                  <ChevronDown size={16} aria-hidden="true" />
                </summary>
                <div className="requirements-optional-body">
                  <div className="requirements-create-grid">
                    <div>
                      <label className={`requirements-upload-drop${initialFiles.length ? ' has-file' : ''}`}>
                        <span>初始需求文件（可选，最多 7 个）</span>
                        <input ref={initialFileInput} type="file" multiple onChange={event => setInitialFiles(Array.from(event.target.files || []).slice(0, 7))} />
                        <Upload size={20} aria-hidden="true" />
                        <strong aria-hidden="true">{initialFiles.length ? `已选 ${initialFiles.length} 个文件` : '点击选择需求文档、技术契约或截图'}</strong>
                        <small>支持 MD、TXT、PDF、DOCX、OpenAPI (JSON/YAML)、SQL、GraphQL、Proto、PNG/JPG/WebP</small>
                      </label>
                      {initialFiles.length > 0 && <ul className="requirements-file-pills">{initialFiles.map((file, index) => <li key={`${file.name}:${index}`}><span>{file.name}</span><button type="button" aria-label={`移除 ${file.name}`} onClick={() => { setInitialFiles(previous => previous.filter((_, itemIndex) => itemIndex !== index)); if (initialFileInput.current && initialFiles.length === 1) initialFileInput.current.value = '' }}><X size={13} /></button></li>)}</ul>}
                    </div>
                    <div>
                      <label>参考文档链接（可选）<input type="url" placeholder="https://example.com/spec.md" value={initialUrl} onChange={event => setInitialUrl(event.target.value)} /></label>
                      <label>现有测试系统地址（可选）<input type="url" placeholder="http://localhost:5173 或 https://tmp.test.sunmi.com" value={initialPreviewOrigin} onChange={event => setInitialPreviewOrigin(event.target.value)} /></label>
                    </div>
                  </div>
                  <div className="requirements-subcard">
                    <h4><GitBranch size={15} aria-hidden="true" />代码仓库（可选）</h4>
                    <p className="requirements-card-description">全栈/Monorepo 项目推荐直接填写「全栈仓库」；前后端分离项目请分别填写「前端 / 后端仓库」（两种模式请二选一）。分析时平台会自动生成代码结构地图（Repo Map）并按真实文件路径查阅源码。</p>
                    {repositoryConfigsConflict(initialRepositories) && <p className="requirements-error" role="alert">全栈单仓与前后端分仓不可同时填写，请保留其中一种仓库模式。</p>}
                    {repositoryRoles.map(role => <RepositoryFields key={role} role={role} config={initialRepositories[role]} onChange={config => setInitialRepositories(previous => ({ ...previous, [role]: config }))} />)}
                    <label className="repository-read-option"><input type="checkbox" checked={readOnCreate} onChange={event => setReadOnCreate(event.target.checked)} />创建时同时读取已填写仓库的快照</label>
                  </div>
                </div>
              </details>
              <div className="requirements-create-footer">
                <span><Check size={15} aria-hidden="true" />安全边界：代码仅做只读快照分析，原型在隔离静态沙箱渲染</span>
                <button className="requirements-primary-action" type="submit" disabled={!title.trim() || !description.trim() || !modelAvailable || createRepoInvalid}><Plus size={16} />创建项目</button>
              </div>
            </fieldset>
            {feedback('models')}{feedback('create')}
          </form>
        </div>}
        {project && <>
          <section className="req-compact-topbar" aria-label="项目概况">
            <div className="req-topbar-row">
              <div className="req-topbar-identity">
                <div className="req-topbar-title-line">
                  <h2>{project.title}</h2>
                  <span className="requirements-status-pill" data-status={project.status} role="status">{statuses[project.status]} · v{project.version}</span>
                </div>
                <div className="req-topbar-meta">
                  <small>{catalog?.models.find(item => item.id === project.modelId)?.name || project.modelId}</small>
                  <small>· {project.sources.length} 份资料</small>
                  {revision && <small>· {project.revisions.length} 版修订</small>}
                  {project.preview && <small title={project.preview.origin}>· 取证已配</small>}
                  <button
                    type="button"
                    className="req-pref-pill"
                    data-active={project.clarificationMode === 'auto-recommended' || undefined}
                    disabled={disabled}
                    aria-pressed={project.clarificationMode === 'auto-recommended'}
                    title="点击切换：按模型推荐默认自动执行 / 逐项人工澄清"
                    onClick={() => handleUpdateProjectSettings({
                      clarificationMode: project.clarificationMode === 'auto-recommended' ? 'interactive' : 'auto-recommended',
                    })}
                  >
                    <Sparkles size={11} aria-hidden="true" />
                    <span>{project.clarificationMode === 'auto-recommended' ? '推荐自动执行' : '逐项澄清'}</span>
                  </button>
                  <button
                    type="button"
                    className="req-pref-pill"
                    data-active={project.webResearchEnabled || undefined}
                    disabled={disabled}
                    aria-pressed={Boolean(project.webResearchEnabled)}
                    title="仅允许只读公开 HTTPS 网页检索（严禁私网与凭据，单会话限额）"
                    onClick={() => handleUpdateProjectSettings({ webResearchEnabled: !project.webResearchEnabled })}
                  >
                    <Globe size={11} aria-hidden="true" />
                    <span>{project.webResearchEnabled ? '联网检索：已开' : '联网检索：关'}</span>
                  </button>
                </div>
              </div>

              <div className="req-topbar-controls">
                <div className="req-drawer-triggers" role="group" aria-label="上下文与诊断抽屉">
                  <button
                    type="button"
                    className="req-drawer-trigger-btn"
                    aria-pressed={rightDrawer === 'sources'}
                    onClick={() => openDrawer('sources')}
                  >
                    <FolderOpen size={14} aria-hidden="true" />
                    <span>资料与代码</span>
                    <small>{project.sources.length}</small>
                  </button>
                  <button
                    type="button"
                    className="req-drawer-trigger-btn"
                    aria-pressed={rightDrawer === 'evidence'}
                    onClick={() => openDrawer('evidence')}
                  >
                    <FileSearch size={14} aria-hidden="true" />
                    <span>提取证据</span>
                    <small>{evidenceBadgeCount}</small>
                  </button>
                  {revision && (
                    <button
                      type="button"
                      className="req-drawer-trigger-btn"
                      aria-pressed={rightDrawer === 'comments'}
                      onClick={() => {
                        setCommentsFocusReqId(selectedId || undefined)
                        openDrawer('comments')
                      }}
                    >
                      <MessageSquare size={14} aria-hidden="true" />
                      <span>批注</span>
                      <small data-urgent={openCommentsCount > 0 || undefined}>{openCommentsCount || revisionComments.length}</small>
                    </button>
                  )}
                  <button
                    type="button"
                    className="req-drawer-trigger-btn"
                    aria-pressed={rightDrawer === 'diagnostics'}
                    onClick={() => openDrawer('diagnostics')}
                  >
                    <Terminal size={14} aria-hidden="true" />
                    <span>执行诊断</span>
                    <small>{project.jobs.length}</small>
                  </button>
                </div>

                <div className="req-primary-cta-group">
                  {primaryAction && (
                    <button
                      type="button"
                      className="requirements-primary-action"
                      disabled={primaryAction.disabled}
                      onClick={() => performStageAction(primaryAction.id)}
                    >
                      <primaryAction.icon size={15} aria-hidden="true" />
                      <span>{primaryAction.label}</span>
                      {!primaryAction.disabled && <ArrowRight size={14} aria-hidden="true" />}
                    </button>
                  )}
                  {runningJob && (
                    <button
                      type="button"
                      className="requirements-danger-outline"
                      disabled={busy || !synced}
                      onClick={() => run('cancel', signal => mutate(`/jobs/${encodeURIComponent(runningJob.id)}/cancel`, {}, signal))}
                    >
                      <Square size={14} aria-hidden="true" />
                      <span>取消任务</span>
                    </button>
                  )}
                  <div className="req-more-menu-wrap" ref={moreMenuRef}>
                    <button
                      type="button"
                      className="req-more-trigger"
                      aria-label="更多项目操作"
                      aria-expanded={moreMenuOpen}
                      aria-haspopup="menu"
                      onClick={() => setMoreMenuOpen(prev => !prev)}
                    >
                      <MoreHorizontal size={16} aria-hidden="true" />
                    </button>
                    {moreMenuOpen && (
                      <div className="req-more-popover" role="menu" aria-label="更多项目操作" style={moreMenuStyle}>
                        <div className="req-more-desc-block">
                          <strong>原始需求描述</strong>
                          <p className="requirements-prewrap">{project.description}</p>
                        </div>
                        {secondaryStageActions.length > 0 && (
                          <div className="req-more-action-list">
                            <span className="req-more-group-label">其他阶段操作</span>
                            {secondaryStageActions.map(item => (
                              <button
                                key={item.id}
                                type="button"
                                role="menuitem"
                                disabled={item.disabled}
                                onClick={() => {
                                  setMoreMenuOpen(false)
                                  performStageAction(item.id)
                                }}
                              >
                                <item.icon size={14} aria-hidden="true" />
                                <span>{item.label}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <nav className="req-stage-nav" aria-label="工作流阶段导航">
              <ol className="req-stage-pills">
                <li>
                  <button
                    type="button"
                    className="req-stage-pill"
                    data-active={activeStage === 'setup' || (activeStage === 'generating' && runningJob?.stage === 'analyze') || undefined}
                    data-done={analyzed || undefined}
                    aria-current={activeStage === 'setup' ? 'step' : undefined}
                    disabled={primaryRunningGenerating}
                    onClick={() => switchStage('setup')}
                  >
                    <span className="req-stage-pill-num">{analyzed ? <Check size={11} aria-hidden="true" /> : '1'}</span>
                    <span>需求与准备</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    className="req-stage-pill"
                    data-active={activeStage === 'clarify' || undefined}
                    data-done={(analyzed && !unresolved.length) || undefined}
                    data-urgent={unresolved.length > 0 || undefined}
                    aria-current={activeStage === 'clarify' ? 'step' : undefined}
                    disabled={primaryRunningGenerating || (!unresolved.length && !project.decisions.length)}
                    onClick={() => switchStage('clarify')}
                  >
                    <span className="req-stage-pill-num">{analyzed && !unresolved.length ? <Check size={11} aria-hidden="true" /> : '2'}</span>
                    <span>澄清确认{unresolved.length > 0 ? ` (${unresolved.length})` : project.decisions.length > 0 ? ` (${project.decisions.length})` : ''}</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    className="req-stage-pill"
                    data-active={(activeStage === 'artifacts' && !latest?.confirmedAt) || (activeStage === 'generating' && runningJob?.stage === 'prd') || undefined}
                    data-done={(currentPrd && !!latest?.confirmedAt) || undefined}
                    aria-current={activeStage === 'artifacts' && !latest?.confirmedAt ? 'step' : undefined}
                    disabled={primaryRunningGenerating || !revision}
                    onClick={() => switchStage('artifacts')}
                  >
                    <span className="req-stage-pill-num">{currentPrd && latest?.confirmedAt ? <Check size={11} aria-hidden="true" /> : '3'}</span>
                    <span>PRD 评审</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    className="req-stage-pill"
                    data-active={(activeStage === 'artifacts' && !!latest?.confirmedAt) || undefined}
                    data-done={Boolean(latest?.designConfirmedAt || latest?.noDesignConfirmedAt) || undefined}
                    aria-current={activeStage === 'artifacts' && !!latest?.confirmedAt ? 'step' : undefined}
                    disabled={primaryRunningGenerating || !revision}
                    onClick={() => switchStage('artifacts')}
                  >
                    <span className="req-stage-pill-num">{latest?.designConfirmedAt || latest?.noDesignConfirmedAt ? <Check size={11} aria-hidden="true" /> : '4'}</span>
                    <span>设计与交接</span>
                  </button>
                </li>
              </ol>
              {currentStep >= 0 && progressSteps[currentStep] && (
                <span className="req-stage-current-hint">
                  当前：{progressSteps[currentStep].title} · {progressSteps[currentStep].note}
                </span>
              )}
            </nav>

            {unresolved.length > 0 && activeStage !== 'clarify' && activeStage !== 'generating' && (
              <div className="requirements-attention req-compact-banner" role="status">
                <span>需要补充 <strong>{unresolved.length}</strong> 个澄清问题，完成后即可生成 PRD。</span>
                <button type="button" onClick={() => switchStage('clarify')}>去填写答案</button>
              </div>
            )}

            {prdResumeReady && !running && (
              <div className="requirements-resume-banner req-compact-banner" role="status">
                <span><Check size={14} aria-hidden="true" /> PRD 澄清答案已保存，可继续生成 PRD，无需重新分析。</span>
                <button type="button" className="requirements-primary-action" disabled={disabled} onClick={() => job('prd')}>继续生成 PRD</button>
              </div>
            )}

            {!primaryRunningGenerating && feedback('overview')}
            {running && !primaryRunningGenerating && runningJob?.stage !== 'design' && runningJob?.stage !== 'validate' && taskFeedback}
            {revisionId && !revision && <p className="requirements-error" role="alert">指定的设计修订不存在。<button onClick={() => setRevisionId('')}>查看当前修订</button></p>}

            {showDownstream && revision && activeStage === 'artifacts' && (
              <div className="requirements-downstream-bar">
                <CodingHandoff key={JSON.stringify([revision.id, project.remoteCodeConfig, project.repositories])} project={project} revision={revision} models={catalog?.models} disabled={disabled || !analyzed || !currentPrd || !!unresolved.length} load={signal => request(`${endpoint}/coding?revision=${encodeURIComponent(revision.id)}`, signal)} start={async fields => {
                  const signal = scope.current!.signal
                  try { return await request<RequirementCodingResult>(`${endpoint}/coding`, signal, { version: project.version, ...fields }) }
                  finally { if (!signal.aborted) await refresh(signal).catch(() => {}) }
                }} />
                {revision.confirmedAt && (
                  <div className="requirements-testing-handoff">
                    <div><strong><ClipboardList size={15} aria-hidden="true" />测试规划交接</strong><small>基于已确认 PRD 生成或查看独立测试用例规划</small></div>
                    {planningLink ? (
                      <a href={`/planning?planning=${encodeURIComponent(planningLink.planningId)}`}>继续用例设计</a>
                    ) : (
                      <button type="button" disabled={disabled || historical || !analyzed || !currentPrd || !!unresolved.length} onClick={() => void action(async signal => {
                        const draft = await request<{ id: string }>(`${endpoint}/planning`, signal, { version: project.version, revisionId: revision.id })
                        if (!signal.aborted) navigate(`/planning?planning=${encodeURIComponent(draft.id)}`)
                      })}><FileText size={16} />设计测试用例</button>
                    )}
                  </div>
                )}
              </div>
            )}

            {loginInteraction && (
              <div className="requirements-login-banner">
                <p role="status">等待人工登录 · {loginInteraction.origin} · 截止 {new Date(loginInteraction.expiresAt).toLocaleTimeString()}</p>
                <button ref={loginTrigger} type="button" onClick={() => setLoginPromptOpen(true)}><Play size={15} />处理登录请求</button>
                <dialog ref={loginDialog} className="requirements-login-dialog" aria-labelledby="requirements-login-heading" onCancel={event => { event.preventDefault(); setLoginPromptOpen(false) }}>
                  <div className="requirements-toolbar"><h3 id="requirements-login-heading">需要你完成系统登录</h3><button type="button" aria-label="收起登录提示" title="收起登录提示" onClick={() => setLoginPromptOpen(false)}><X size={15} /></button></div>
                  <p><strong>{loginInteraction.origin}</strong></p>
                  <p>专用 Chrome 窗口将在 API 所在机器打开，请直接在该窗口完成登录。密码、验证码和会话不会交给设计模型。关闭提示不会取消任务。</p>
                  <p>仅允许目标系统同源认证；跳转其他 OA 域名暂未授权，可使用该系统提供的同源登录方式。远程服务无法在你的电脑打开窗口。</p>
                  <p>有效期至 <time dateTime={loginInteraction.expiresAt}>{new Date(loginInteraction.expiresAt).toLocaleString()}</time>，取消或超时后会话会被清理。</p>
                  <div className="requirements-toolbar">
                    {loginInteraction.phase === 'ready'
                      ? <button className="requirements-primary-action" autoFocus disabled={busy || !synced} onClick={() => run('login', signal => mutate(`/jobs/${encodeURIComponent(runningJob!.id)}/login`, { action: 'open' }, signal))}><Play size={15} />打开登录窗口</button>
                      : <button className="requirements-primary-action" autoFocus disabled={busy || !synced} onClick={() => run('login', signal => mutate(`/jobs/${encodeURIComponent(runningJob!.id)}/login`, { action: 'continue' }, signal))}><Check size={15} />我已完成登录，继续取证</button>}
                    <button disabled={busy || !synced} onClick={() => run('cancel', signal => mutate(`/jobs/${encodeURIComponent(runningJob!.id)}/cancel`, {}, signal))}><Square size={15} />取消取证</button>
                  </div>
                  {feedback('login')}{feedback('overview')}
                  {error && <p className="requirements-error" role="alert">{error}</p>}
                </dialog>
              </div>
            )}

            {lastJob?.error && <p className="requirements-error" role="alert">{stages[lastJob.stage]} · {lastJob.error}</p>}
            {!!validation?.errors.length && (
              <div className="requirements-error" role="alert">
                <div><strong>静态设计检查存在问题</strong><ul>{validation.errors.map((item, index) => <li key={index}>{item}</li>)}</ul></div>
                {activeStage !== 'artifacts' && revision && <button type="button" onClick={() => switchStage('artifacts')}>查看 PRD 与设计</button>}
              </div>
            )}

            {captureNeedsInput && (
              <section className="requirements-capture-recovery" aria-label="取证待补充">
                <h3>取证待补充</h3>
                <p>{lastJob?.error?.includes('PAGE_CAPTURE_LOGIN') ? '目标系统需要登录，当前独立取证浏览器没有登录会话。仅在你自己的浏览器登录不会同步到平台。' : '本次取证已停止，请根据失败原因补充页面访问信息。'}</p>
                <form onSubmit={event => { event.preventDefault(); run('capture-preview', signal => mutate('/preview', { origin: previewOrigin.trim(), entryPaths }, signal, 'PATCH')) }}>
                  <fieldset disabled={disabled}>
                    <label>修正取证地址<input type="url" required aria-label="修正取证地址" maxLength={200} value={previewOrigin} onChange={event => setPreviewOrigin(event.target.value)} /></label>
                    <label>修正取证业务入口<textarea rows={2} maxLength={13000} value={previewEntries} onChange={event => setPreviewEntries(event.target.value)} placeholder="每行一个完整入口，包含 projectId 等非敏感参数" /></label>
                    <button type="submit"><Save size={15} />保存地址</button>
                  </fieldset>
                </form>
                <form onSubmit={event => {
                  event.preventDefault()
                  run('capture-note', async signal => {
                    if (/\b(?:password|passwd|cookie|authorization|access[_-]?token|secret)\s*[:=]|(?:密码|令牌)\s*[:：=]/i.test(captureNote)) throw new Error('请移除密码、Cookie、令牌或其他凭据，只提交非敏感访问说明')
                    const form = new FormData()
                    form.set('version', String(project.version))
                    form.append('files', new File([captureNote.trim()], 'capture-access-notes.txt', { type: 'text/plain' }))
                    try { await request(`${endpoint}/sources`, signal, form) } catch (caught) { await refresh(signal).catch(() => {}); throw caught }
                    await refresh(signal); setCaptureNote('')
                  })
                }}>
                  <fieldset disabled={disabled}>
                    <label>页面访问补充说明<textarea aria-label="页面访问补充说明" required maxLength={8000} rows={4} value={captureNote} onChange={event => setCaptureNote(event.target.value)} /></label>
                    <p className="requirements-card-description">仅填写路由、登录要求、依赖域名或读取接口说明，不要填写密码、Cookie 或令牌。提交后需重新分析需求并确认 PRD；不会自动开放跨域访问或恢复登录。</p>
                    <button type="submit" disabled={!captureNote.trim()}><Upload size={15} />提交补充资料</button>
                  </fieldset>
                </form>
                {feedback('capture')}
                <button className="requirements-primary-action" type="button" disabled={disabled || !analyzed || unresolved.length > 0} onClick={() => job('prd', retryPrd)}><RefreshCw size={15} />重新取证并生成 PRD</button>
              </section>
            )}
          </section>

          <section className="req-primary-stage" aria-label="工作区主舞台">
            {activeStage === 'generating' && runningJob && (
              <PrdGeneratingDoc
                project={project}
                job={runningJob}
                busy={busy}
                onCancel={() => run('cancel', signal => mutate(`/jobs/${encodeURIComponent(runningJob.id)}/cancel`, {}, signal))}
                onOpenDiagnostics={() => openDrawer('diagnostics')}
                onOpenSources={() => openDrawer('sources')}
                onStreamDone={() => { if (scope.current) void refresh(scope.current.signal).catch(() => {}) }}
              />
            )}

            {activeStage === 'setup' && (
              <div className="req-setup-stage">
                <section className="requirements-card req-setup-hero-card" aria-label="需求准备概览">
                  <div className="req-setup-hero-head">
                    <div>
                      <h3>需求定义与分析准备</h3>
                      <p className="requirements-card-description">核对需求描述，按需补充文档、代码快照或现有系统地址后，点击顶栏主按钮开始分析。</p>
                    </div>
                  </div>
                  <div className="req-setup-desc-box">
                    <p className="requirements-prewrap">{project.description}</p>
                  </div>
                </section>
                {renderSourcesAndPreview(false)}
              </div>
            )}

            {activeStage === 'clarify' && (
              <RequirementClarificationStage
                project={project}
                unresolved={unresolved}
                currentQuestion={currentQuestion}
                questionIndex={questionIndex}
                answers={answers}
                answeredCount={answeredCount}
                prdClarification={prdClarification}
                canAutoGeneratePrd={analyzed}
                disabled={disabled}
                storageError={storageError}
                feedbackNode={feedback('answers')}
                questionHeadingRef={questionHeading}
                onShowQuestion={showQuestion}
                onChangeAnswer={(id, value) => setAnswers(previous => ({ ...previous, [id]: value }))}
                onChooseAnswer={chooseAnswer}
                onSubmitAnswers={handleSubmitAnswers}
                onAcceptRecommendedAndGenerate={handleAcceptRecommendedAndGenerate}
                onOpenEvidenceDrawer={() => openDrawer('evidence')}
              />
            )}

            {activeStage === 'artifacts' && !revision && (
              <div className="prd-doc-empty-sheet">
                <FileText size={22} aria-hidden="true" />
                <strong>{running ? '正在处理任务，在线 PRD 文档尚未就绪' : '尚未生成在线 PRD 文档'}</strong>
                <p>{running ? '当前阶段完成后可立即生成结构化在线 PRD 文档，无需重复启动。' : '补充资料并分析需求后，点击顶部「生成 PRD」即可直接在线阅读与编辑。'}</p>
              </div>
            )}

            {revision && (
              <section className="requirements-artifact-shell" aria-label="修订评审" hidden={activeStage !== 'artifacts'}>
                  <div className="requirements-artifact-bar">
                    <div className="requirements-revision-toolbar">
                      <FilterSelect label="修订历史" value={revision.id} options={project.revisions.map((item, index) => ({ value: item.id, label: `修订 ${index + 1} · ${new Date(item.createdAt).toLocaleString()}${item.id === latest?.id ? ' · 当前' : ''}` }))} onChange={value => { if (editing && !window.confirm('放弃未保存的 PRD 编辑并切换修订？')) return; setRevisionId(value); setSelectedId(''); setEditing(false) }} />
                      {revision.prd.templateVersion !== 2 && <div className="requirements-exports" aria-label="导出修订"><Download size={16} />{(['md', 'docx', 'html', 'zip'] as const).map(format => <a key={format} href={`${endpoint}/exports?format=${format}&revision=${encodeURIComponent(revision.id)}`} download>{format.toUpperCase()}</a>)}</div>}
                    </div>
                    <div className="requirements-artifact-meta">
                      {historical && <span className="requirements-badge" data-tone="amber" role="status">历史修订 · 只读</span>}
                      {revision.capturePlan?.sourceFallback && <span className="requirements-badge" data-tone="amber">基于源码复刻 · 真实运行态未验证</span>}
                      <span className="requirements-badge" data-confirmed={!!revision.confirmedAt || undefined}>PRD：{revision.confirmedAt ? '已确认' : '未确认'}</span>
                      <span className="requirements-badge" data-confirmed={!!(revision.designConfirmedAt || revision.noDesignConfirmedAt) || undefined}>设计：{revision.noDesignConfirmedAt ? '已确认无需界面' : revision.designConfirmedAt ? '已确认' : '未确认'}</span>
                      <details className="requirements-scope-disclosure"><summary>验证边界说明</summary><p className="requirements-limitations">验证范围：仅静态页面、映射与截图检查；未验证业务交互、接口或端到端流程。确认设计不代表交互验收通过，HTML 导出也是静态截图原型。</p></details>
                      {hasDesignContent && !editing && (
                        <div className="req-layout-switch" role="group" aria-label="文档与设计视图模式">
                          <button
                            type="button"
                            aria-pressed={!designPaneOpen}
                            onClick={() => setDesignPaneOpen(false)}
                          >
                            <FileText size={13} aria-hidden="true" />
                            <span>仅看文档</span>
                          </button>
                          <button
                            type="button"
                            aria-pressed={designPaneOpen}
                            onClick={() => setDesignPaneOpen(true)}
                          >
                            <Columns2 size={13} aria-hidden="true" />
                            <span>文档+设计对照</span>
                          </button>
                        </div>
                      )}
                      {project.revisions.length > 1 && (
                        <button
                          type="button"
                          disabled={editing}
                          aria-pressed={docView === 'diff'}
                          onClick={() => setDocView(prev => prev === 'diff' ? 'doc' : 'diff')}
                        >
                          <GitCompareArrows size={15} aria-hidden="true" />
                          {docView === 'diff' ? '返回在线文档' : '版本对比'}
                        </button>
                      )}
                      {revision.confirmedAt && !historical && (
                        <button
                          type="button"
                          disabled={disabled}
                          title="基于当前已确认修订创建一份可在线编辑的新草稿修订，保留已有原型与 UI 画板关联"
                          onClick={() => run('fork-draft', async signal => {
                            await mutate('/revisions/draft', {}, signal)
                            setRevisionId('')
                            setDocView('doc')
                            setEdition('development')
                          })}
                        >
                          <Copy size={15} aria-hidden="true" />
                          派生可编辑草稿
                        </button>
                      )}
                      {!historical && (
                        <button
                          type="button"
                          disabled={disabled}
                          title="将当前修订的 PRD 页面与设计状态同步创建为 UI 设计工作台可编辑画板，并反向关联到本修订"
                          onClick={() => void handleSyncRevisionToUiStudio().catch(() => {})}
                        >
                          <Layers size={15} aria-hidden="true" />
                          同步到 UI 设计工作台
                        </button>
                      )}
                      {(syncedUiDoc || revision.uiDesignLinks?.[0]) && (
                        <button
                          type="button"
                          onClick={() => navigate(`/ui-design/${encodeURIComponent(syncedUiDoc?.id ?? revision.uiDesignLinks![0].documentId)}`)}
                        >
                          <ExternalLink size={15} aria-hidden="true" />
                          在 UI 工作台打开
                        </button>
                      )}
                      {!showDesignSplit && (
                        <button
                          ref={exportTrigger}
                          className="requirements-prd-export"
                          type="button"
                          disabled={busy || running || editing || !synced || exporting}
                          aria-busy={exporting}
                          title={revision.prd.templateVersion === 2 ? '下载 ZIP：业务评审版和开发规格版 Word，包含对应功能的原型截图' : '导出 Word 文档：仅 PRD 正文及本修订的原型截图'}
                          onClick={exportPrd}
                        >
                          <Download size={15} aria-hidden="true" />
                          {exporting ? '正在导出…' : '导出 PRD'}
                        </button>
                      )}
                      <button ref={reviewTrigger} data-review-toggle type="button" disabled={editing} onClick={() => setWideReview(true)}><Maximize2 size={15} />宽屏评审</button>
                    </div>
                  </div>
                  {!showDesignSplit && exportStatus?.revisionId === revision.id && (
                    <p className="requirements-review-export-status req-inline-export-status" role={exportStatus.error ? 'alert' : 'status'}>
                      <span>{exportStatus.text}</span>
                      {!exporting && <button type="button" aria-label="关闭导出提示" onClick={() => { setExportStatus(undefined); exportTrigger.current?.focus() }}><X size={15} /></button>}
                    </p>
                  )}
                  {syncedUiDoc && (
                    <div className="prd-ui-sync-banner" role="status">
                      <span>
                        已为本修订在 UI 设计工作台生成「<strong>{syncedUiDoc.title}</strong>」（共 {syncedUiDoc.artboardCount} 张可编辑画板），并自动关联到各功能点。
                      </span>
                      <div className="prd-ui-sync-banner-actions">
                        <button type="button" className="requirements-primary-action" onClick={() => navigate(`/ui-design/${encodeURIComponent(syncedUiDoc.id)}`)}>
                          <ExternalLink size={14} aria-hidden="true" /> 前往 UI 设计工作台查看
                        </button>
                        <button type="button" aria-label="关闭同步提示" onClick={() => setSyncedUiDoc(null)}>
                          <X size={14} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  )}
                  {docView === 'diff' && project.revisions.length > 1 && (
                    <PrdDiffView
                      revisions={project.revisions}
                      currentRevisionId={revision.id}
                      onClose={() => setDocView('doc')}
                    />
                  )}
                  {validation && <details className="requirements-validation-strip" open><summary role="status"><span className="requirements-status-dot" data-status={validation.errors.length ? 'failed' : staticValidated ? 'completed' : 'needs_input'} aria-hidden="true" /><strong>静态设计检查：</strong><span>{validation.errors.length ? `发现 ${validation.errors.length} 项问题` : staticValidated ? '静态检查未报告错误 · 交互未验证' : '静态验证证据不完整，请重新检查设计 · 交互未验证'}</span><time dateTime={validation.at}>{formatTime(validation.at)}</time></summary><div className="requirements-validation-detail">{validation.errors.length > 0 && <ul>{validation.errors.map((item, index) => <li key={index}>{item}</li>)}</ul>}{Array.isArray(validation.limitations) && <ul aria-label="验证局限">{validation.limitations.filter((item): item is string => typeof item === 'string').map((item, index) => <li key={index}>{item}</li>)}</ul>}</div></details>}
                  <dialog ref={reviewDialog} open className="requirements-review-dialog" data-business-focus={focusedBusiness || undefined} aria-label="审阅模式" onCancel={event => { event.preventDefault(); setWideReview(false) }}>
                    {focusedBusiness ? <button className="business-close" data-review-toggle type="button" aria-label="关闭宽屏评审" title="关闭宽屏评审" onClick={() => setWideReview(false)}><X size={20} /></button> : showDesignSplit ? <div className={`requirements-review-controls${wideReview ? ' requirements-review-dialog-heading' : ''}`}>
                      {wideReview && <h2>审阅模式</h2>}
                      {wideReview && revision.capturePlan?.sourceFallback && <span className="requirements-badge" data-tone="amber">基于源码复刻 · 真实运行态未验证</span>}
                      <label className="requirements-divider">设计区域宽度 <input aria-label="设计区域宽度" type="range" min={35} max={70} value={split} onChange={event => setSplit(Number(event.target.value))} /><output>{split}%</output></label>
                      <div className="requirements-review-actions"><button ref={exportTrigger} className="requirements-prd-export" type="button" disabled={busy || running || editing || !synced || exporting} aria-busy={exporting} title={revision.prd.templateVersion === 2 ? '下载 ZIP：业务评审版和开发规格版 Word，包含对应功能的原型截图' : '导出 Word 文档：仅 PRD 正文及本修订的原型截图'} onClick={exportPrd}><Download size={15} />{exporting ? '正在导出…' : '导出 PRD'}</button>
                      {wideReview && <button data-review-toggle type="button" aria-label="关闭宽屏评审" title="关闭宽屏评审" onClick={() => setWideReview(false)}><X size={16} /></button>}</div>
                      {exportStatus?.revisionId === revision.id && <p className="requirements-review-export-status" role={exportStatus.error ? 'alert' : 'status'}><span>{exportStatus.text}</span>{!exporting && <button type="button" aria-label="关闭导出提示" onClick={() => { setExportStatus(undefined); exportTrigger.current?.focus() }}><X size={15} /></button>}</p>}
                    </div> : null}
                    {showDesignSplit && (
                      <fieldset className="requirements-mobile-switch requirements-segments"><legend className="requirements-sr-only">评审视图</legend>{[{ id: 'design', title: '设计' }, { id: 'prd', title: 'PRD' }].map(view => <label key={view.id}><input type="radio" name="requirements-mobile-view" checked={mobileView === view.id} onChange={() => setMobileView(view.id)} />{view.title}</label>)}</fieldset>
                    )}
                    <div
                      ref={reviewGridRef}
                      className={`requirements-review${draggingSplit ? ' is-dragging-split' : ''}`}
                      data-mobile-view={mobileView}
                      data-editing={editing || undefined}
                      data-single-column={!showDesignSplit || undefined}
                      style={{ '--requirements-split': `${split}%` } as React.CSSProperties}
                    >
                      <div className="requirements-prd-pane" tabIndex={0} role="region" aria-label="PRD 评审">{feedback('prd')}<PrdReview
                        key={revision.id}
                        prd={revision.prd}
                        revision={revision}
                        projectId={project.id}
                        selectedId={selectedId}
                        reviewMode={wideReview}
                        edition={edition}
                        onEditionChange={setEdition}
                        activeNote={activeNote?.key}
                        onNote={key => setNoteSelection({ revisionId: revision.id, key })}
                        onRead={requirementId => setReading({ revisionId: revision.id, requirementId })}
                        onSelect={setSelectedId}
                        busy={busy || running || !synced}
                        readOnly={prdReadOnly}
                        onEditing={setEditing}
                        comments={revisionComments}
                        pendingRefinements={pendingRefinements}
                        uiPreviews={uiPreviews}
                        sourceIds={project.sources.map(item => item.id)}
                        onOpenComments={reqId => { setCommentsFocusReqId(reqId); setCommentsFocusCommentId(undefined); setRightDrawer('comments') }}
                        onOpenCommentThread={(commentId, reqId) => { setCommentsFocusReqId(reqId); setCommentsFocusCommentId(commentId); setRightDrawer('comments') }}
                        onAddInlineComment={handleAddInlineComment}
                        onOpenRefine={(req, baseCandidate, initialInstruction) => setRefineModalState({ requirement: req, baseCandidate, initialInstruction })}
                        onResolveRefinement={handleResolveRefinement}
                        onOpenBindUi={handleOpenBindUi}
                        onSyncUiSnapshot={handleSyncUiSnapshot}
                        onRemoveUiLink={handleRemoveUiLink}
                        onOpenUiStudio={href => navigate(href)}
                        onSaveRichDoc={handleSaveRichDoc}
                        onInlineAiRewrite={handleInlineAiRewrite}
                        onAlignPrd={handleAlignPrd}
                        onExportRichDoc={handleExportRichDoc}
                        businessActions={business ? {
                          canOrganize: !historical && Boolean(currentPrd) && unresolved.length === 0,
                          busy: disabled || !currentPrd || !!unresolved.length,
                          onOrganizeBusinessReview: () => job('business-review'),
                          onSwitchToDevelopment: () => setEdition('development'),
                        } : undefined}
                        onSave={async (prd: StructuredPrd, saveMode: 'in-place' | 'new-revision' = 'new-revision') => {
                          await action(signal => mutate('/prd', saveMode === 'in-place' ? { prd, editMode: 'in-place' } : { prd }, signal, 'PATCH'), 'save-prd')
                          setEditing(false)
                        }}
                      />
                        {business && !historical && <>
                          {revision.businessReview?.revisionId === revision.id && (!businessNotes.length || revision.businessReview.changes.some(change => change.scope === 'ui' && !change.screenIds.length && revision.screens.length > 0)) && (
                            <div className="prd-business-guidance-actions">
                              <button type="button" disabled={disabled || !currentPrd || !!unresolved.length} onClick={() => job('business-review')}><RefreshCw size={15} />整理业务变更</button>
                            </div>
                          )}
                          {(!reviewJob || operation?.state !== 'success') && feedback('business-review')}
                          {reviewJob && (!focusedBusiness || reviewJob.status !== 'succeeded') && <p role={reviewJob.status === 'failed' ? 'alert' : 'status'}>整理业务变更：{jobStatuses[reviewJob.status]}{reviewJob.error && ` · ${reviewJob.error}`}{reviewJob.status === 'running' && <button type="button" disabled={busy} onClick={() => run('cancel', signal => mutate(`/jobs/${encodeURIComponent(reviewJob.id)}/cancel`, {}, signal))}>取消整理</button>}</p>}
                        </>}
                      </div>
                      {showDesignSplit && !focusedBusiness && (
                        <div
                          className="req-split-resizer"
                          role="separator"
                          aria-orientation="vertical"
                          aria-label="拖拽调整文档与设计宽度比例"
                          aria-valuenow={split}
                          aria-valuemin={30}
                          aria-valuemax={70}
                          tabIndex={0}
                          title="左右拖拽调整文档与设计面板宽度"
                          onPointerDown={handleSplitPointerDown}
                          onKeyDown={event => {
                            if (event.key === 'ArrowLeft') { event.preventDefault(); setSplit(prev => Math.min(70, prev + 4)) }
                            else if (event.key === 'ArrowRight') { event.preventDefault(); setSplit(prev => Math.max(30, prev - 4)) }
                          }}
                        >
                          <span className="req-split-resizer-pill" aria-hidden="true" />
                        </div>
                      )}
                      {showDesignSplit && (
                      <div className="requirements-design-pane" tabIndex={0} role="region" aria-label="设计评审">
                        {!business && uiPreviews.length > 0 && (
                          <div className="prd-design-pane-switcher" role="tablist" aria-label="设计视图来源">
                            <button type="button" role="tab" aria-selected={designPaneMode === 'prototype'} onClick={() => setDesignPaneMode('prototype')}>
                              静态原型 ({revision.screens.length})
                            </button>
                            <button type="button" role="tab" aria-selected={designPaneMode === 'ui-studio'} onClick={() => setDesignPaneMode('ui-studio')}>
                              <Layers size={13} aria-hidden="true" /> UI 工作室活体画板 ({uiPreviews.length})
                            </button>
                          </div>
                        )}
                        {runningJob?.stage === 'design' || runningJob?.stage === 'validate' ? taskFeedback : null}
                        {business && (activeNote || (!revision.screens.length && !uiPreviews.length)) ? (
                          <BusinessPreview key={`${revision.id}:${activeNote?.key}`} note={activeNote} revision={revision} projectId={project.id} />
                        ) : (
                          <>
                            {business && !activeNote && revision.screens.length > 0 && (
                              <div className="prd-design-fallback-strip" role="status">
                                <span>业务变更清单尚未关联到具体页面，以下直接展示本修订已生成的 {revision.screens.length} 张设计原型。</span>
                                <button type="button" onClick={() => setEdition('development')}>切到完整文档</button>
                              </div>
                            )}
                            {designPaneMode === 'ui-studio' && uiPreviews.length > 0 ? (
                              <div className="prd-design-studio-stack">
                                {uiPreviews.map(preview => (
                                  <EmbeddedUiDesignCard
                                    key={preview.link.id}
                                    item={preview}
                                    highlighted={selectedId === preview.link.requirementId || (reading.revisionId === revision.id && reading.requirementId === preview.link.requirementId)}
                                    busy={busy}
                                    onSyncLatestSnapshot={!prdReadOnly ? handleSyncUiSnapshot : undefined}
                                    onRemoveLink={!prdReadOnly ? handleRemoveUiLink : undefined}
                                    onOpenStudio={href => navigate(href)}
                                  />
                                ))}
                              </div>
                            ) : (
                              <DesignReview key={project.id} projectId={project.id} revision={revision} preferredScreen={adjustedPage} running={running} job={designJob} progress={designProgress} requestError={error} onRefresh={() => run('refresh', signal => refresh(signal))} taskError={lastJob?.status === 'failed' ? lastJob.error : undefined} onCancel={runningJob ? () => run('cancel', signal => mutate(`/jobs/${encodeURIComponent(runningJob.id)}/cancel`, {}, signal)) : undefined} selectedId={reading.revisionId === revision.id ? reading.requirementId : ''} adjustmentDisabled={disabled || !analyzed || !currentPrd || unresolved.length > 0 || !revision.confirmedAt} onAdjust={(screenId, instruction) => action(async signal => { setMobileView('design'); const target = revision.screens.find(screen => screen.id === screenId); if (target) setAdjustedPage({ title: target.title, state: target.state }); await mutate('/jobs', { stage: 'design', screenId, instruction }, signal) })} />
                            )}
                          </>
                        )}
                      </div>
                      )}
                    </div>
                  </dialog>
                  <PrdRefineModal
                    open={!!refineModalState}
                    busy={busy}
                    requirement={refineModalState?.requirement}
                    baseCandidate={refineModalState?.baseCandidate}
                    initialSelectedCommentIds={refineModalState?.initialCommentIds}
                    initialInstruction={refineModalState?.initialInstruction}
                    openComments={refineModalState
                      ? revisionComments.filter(c => c.status === 'open' && c.anchor.requirementId === refineModalState.requirement.id)
                      : []}
                    onClose={() => setRefineModalState(null)}
                    onSubmit={async payload => {
                      await action(signal => mutate('/prd/refine', payload, signal), 'refine-prd')
                      setRefineModalState(null)
                    }}
                  />
                  <BindUiDesignModal
                    open={!!bindUiReq}
                    busy={busy}
                    requirement={bindUiReq ?? undefined}
                    uiDocuments={uiDocuments}
                    onClose={() => setBindUiReq(null)}
                    onBind={handleBindUi}
                    onCreateAndBind={handleCreateAndBindUi}
                  />
                  <details className="requirements-revision-feedback">
                    <summary><MessageSquare size={16} aria-hidden="true" />修订意见<ChevronDown size={14} aria-hidden="true" /></summary>
                    <p>需求内容的修改走修订流程；单页设计调整请使用“调整原型”。</p>
                    <form onSubmit={event => { event.preventDefault(); run('revision', async signal => { await mutate('/revisions', { instruction: instruction.trim() }, signal); setRevisionId(''); setSelectedId(''); setInstruction('') }) }}>
                      <fieldset disabled={disabled}>
                        <label>修订意见<textarea rows={3} placeholder="说明需要新增、修改或精简的业务规则，提交后将基于该修订重新分析…" required value={instruction} onChange={event => setInstruction(event.target.value)} /></label>
                        <button disabled={!instruction.trim()}><Plus size={15} />创建修订</button>
                      </fieldset>
                    </form>
                  </details>
                  {feedback('revision')}
                </section>
            )}
          </section>

          <RequirementContextDrawer
            open={rightDrawer === 'sources'}
            title="资料与代码"
            subtitle="管理需求文档、站内上下文、代码仓库快照与现有系统取证地址"
            ariaLabel="资料与代码抽屉"
            onClose={() => setRightDrawer(null)}
          >
            {renderSourcesAndPreview(true)}
          </RequirementContextDrawer>

          <RequirementContextDrawer
            open={rightDrawer === 'evidence'}
            title="系统提取证据"
            subtitle="查看模型从资料与源码中提取的只读依据、代码摘录与现状页面证据"
            ariaLabel="系统提取证据抽屉"
            onClose={() => setRightDrawer(null)}
          >
            {renderEvidenceSection()}
          </RequirementContextDrawer>

          <RequirementContextDrawer
            open={rightDrawer === 'diagnostics'}
            title="执行诊断"
            subtitle="底层作业历史、模型对话轮次与原始工程事件日志"
            ariaLabel="执行诊断抽屉"
            onClose={() => setRightDrawer(null)}
          >
            <RequirementActivity
              project={project}
              active={rightDrawer === 'diagnostics'}
              load={(jobId, after, signal) => request(`${endpoint}/jobs/${encodeURIComponent(jobId)}/trace${after ? `?after=${encodeURIComponent(after)}` : ''}`, signal)}
              loadReply={(jobId, entryId, offset, signal) => request(`${endpoint}/jobs/${encodeURIComponent(jobId)}/trace/${encodeURIComponent(entryId)}?offset=${offset}`, signal)}
            />
          </RequirementContextDrawer>

          {revision && (
            <PrdCommentsDrawer
              open={commentsOpen}
              busy={busy}
              canRefine={!prdReadOnly}
              comments={revisionComments}
              requirements={revision.prd.requirements}
              focusRequirementId={commentsFocusReqId}
              focusCommentId={commentsFocusCommentId}
              onClose={() => { setRightDrawer(null); setCommentsFocusCommentId(undefined) }}
              onLocateInlineComment={handleLocateInlineComment}
              onAddComment={async (anchor: RequirementDocCommentAnchor, body: string) => {
                await action(signal => mutate('/comments', { revisionId: revision.id, anchor, body }, signal), 'comment')
              }}
              onReplyComment={async (commentId: string, body: string) => {
                await action(signal => mutate(`/comments/${encodeURIComponent(commentId)}/replies`, { revisionId: revision.id, body }, signal), 'comment')
              }}
              onToggleStatus={async (commentId: string, status: 'open' | 'resolved') => {
                await action(signal => mutate(`/comments/${encodeURIComponent(commentId)}`, { revisionId: revision.id, status }, signal, 'PATCH'), 'comment')
              }}
              onRefineWithComments={(reqId, commentIds) => {
                const targetReq = revision.prd.requirements.find(item => item.id === reqId)
                if (!targetReq) return
                const existingCand = pendingRefinements.find(c => c.targetRequirementId === reqId)
                setRefineModalState({ requirement: targetReq, baseCandidate: existingCand, initialCommentIds: commentIds })
              }}
            />
          )}
        </>}
        </div>
      </main>
    </div>
  </div>
}