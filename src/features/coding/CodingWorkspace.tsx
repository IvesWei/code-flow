import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { ArrowRight, Check, CheckCircle2, CircleAlert, FileText, GitBranch, ImagePlus, LoaderCircle, LogIn, MessageSquareText, Plus, RefreshCw, Send, ShieldCheck, X } from 'lucide-react'
import { repositoryLabels, repositoryRoles, type RepositoryConfigs, type RepositoryRole } from '../../../shared/code-repositories'
import { RepositoryFields, RepositoryScope, codingSelections, repositoryFieldsValid, type WriteScope } from '../../components/RepositoryFields'
import type { CodingTask, TaskStatus } from '../../../shared/task'
import { taskStatusLabels as labels } from '../../../shared/task'
import { taskChangeFiles } from '../../../shared/changes'
import type { TaskEvent, TaskListPage, TaskSummary } from '../../../shared/task-summary'
import { useTaskHistory } from './useTaskHistory'
import { ActivitySection, codingPhases } from './ActivitySection'
import { FileChanges } from './FileChanges'
import { AutomationTaskDetail } from '../automation/AutomationTaskDetail'
import { AutomationDashboard } from '../automation/AutomationDashboard'
import { PublicationPanel } from './PublicationPanel'
import { ModelPicker } from '../../components/ModelPicker'
import { WorkbenchHeader } from '../../components/WorkbenchHeader'
import { RecordSidebar, useRecordSidebar } from '../../components/RecordSidebar'
import { DeliveryLinks, TestingLinks } from './TestingLinks'
import { invalidateAuth, useAuth } from '../auth/auth-session'
import { Link, useLocation } from 'react-router-dom'
import { useNavigation } from '../../app/navigation'

interface ModelCatalog { defaultModelId: string; models: { id: string; name: string; policy?: string; vision: boolean; multiplier?: number }[] }

async function json<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options)
  if (response.status === 401) invalidateAuth()
  const payload = await response.json()
  if (!response.ok) throw new Error(payload.error || `请求失败 (${response.status})`)
  return payload as T
}

function relativeTime(value: string) {
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(value))
}

const archivedTestStages = new Set<TaskStatus>(['SELF_TEST', 'TEST_EXECUTION', 'REVIEW', 'ACCEPTED'])

function codingStatus(status: TaskStatus, publication?: CodingTask['publication']): TaskStatus {
  if (archivedTestStages.has(status)) return 'SUCCESS'
  if ((status === 'FAILED' || status === 'NEEDS_INPUT') && (publication?.pushedAt || publication?.skipped)) return 'SUCCESS'
  return status
}

function codingEvents(events: TaskEvent[]): TaskEvent[] {
  let archived = false
  return events.filter(({ stage }) => {
    if (stage && archivedTestStages.has(stage)) archived = true
    else if (stage && ['QUEUED', 'CLONING', 'CODING', 'VERIFYING', 'PUBLISH_PENDING'].includes(stage)) archived = false
    return !archived
  })
}

function taskTone(status: TaskStatus) {
  if (status === 'SUCCESS' || status === 'ACCEPTED') return 'success'
  if (status === 'FAILED') return 'danger'
  if (['NEEDS_INPUT', 'PUBLISH_PENDING', 'REVIEW'].includes(status)) return 'warning'
  return 'running'
}

function matchesTaskFilter(status: TaskStatus, filter: string) {
  if (filter === 'all') return true
  if (filter === 'running') return ['QUEUED', 'CLONING', 'CODING', 'VERIFYING', 'SELF_TEST', 'TEST_EXECUTION'].includes(status)
  if (filter === 'pending') return ['NEEDS_INPUT', 'PUBLISH_PENDING', 'REVIEW'].includes(status)
  if (filter === 'completed') return ['SUCCESS', 'ACCEPTED'].includes(status)
  return status === 'FAILED'
}

function CodingWorkspace() {
  const navigate = useNavigation()
  const routeLocation = useLocation()
  const previousLocation = useRef(routeLocation.key)
  const sidebar = useRecordSidebar()
  const [taskSearch, setTaskSearch] = useState('')
  const [taskStatusFilter, setTaskStatusFilter] = useState('all')
  const [detailView, setDetailView] = useState<{ taskId: string; view: 'changes' | 'activity' } | null>(null)
  const [tasks, setTasks] = useState<TaskSummary[]>([])
  const [selectedTask, setSelectedTask] = useState<CodingTask>()
  const [nextCursor, setNextCursor] = useState<string>()
  const [listPages, setListPages] = useState(1)
  const [listLoading, setListLoading] = useState(false)
  const [serverBusy, setServerBusy] = useState(false)
  const [refreshRevision, setRefreshRevision] = useState(0)
  const detailGeneration = useRef(0)
  const [selectedId, setSelectedId] = useState<string | null>(() => new URLSearchParams(location.search).get('task') || sessionStorage.getItem('codeflow_selected_task'))
  const [showForm, setShowForm] = useState(() => !(new URLSearchParams(location.search).get('task') || sessionStorage.getItem('codeflow_selected_task')))
  const [automationCaseId, setAutomationCaseId] = useState(() => new URLSearchParams(location.search).get('automation'))
  const [repositories, setRepositories] = useState<RepositoryConfigs>({})
  const [scope, setScope] = useState<WriteScope>('')
  const selections = codingSelections(repositories, scope)
  const repositoriesReady = repositoryFieldsValid(repositories) && selections.some(item => item.writable)
  const [instruction, setInstruction] = useState('')
  const [prd, setPrd] = useState<File | null>(null)
  const [designs, setDesigns] = useState<{ file: File; url: string }[]>([])
  const previewUrls = useRef<string[]>([])
  const [answer, setAnswer] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [sendingAnswer, setSendingAnswer] = useState(false)
  const [guidance, setGuidance] = useState('')
  const [newSessionTaskId, setNewSessionTaskId] = useState<string | null>(null)
  const allowNewSession = newSessionTaskId !== null && newSessionTaskId === selectedId
  const [resuming, setResuming] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [error, setError] = useState('')
  const [connected, setConnected] = useState(true)
  const { auth, login } = useAuth()
  const [modelCatalog, setModelCatalog] = useState<ModelCatalog | null>(null)
  const [modelError, setModelError] = useState('')
  const [modelsLoading, setModelsLoading] = useState(false)
  const [newModel, setNewModel] = useState<string | null>(null)
  const [savingModel, setSavingModel] = useState(false)
  const modelFetch = useRef(0)
  const busy = serverBusy || tasks.some((task) => !['SUCCESS', 'FAILED', 'REVIEW', 'ACCEPTED'].includes(task.status)) || !!(selectedTask?.id === selectedId && !['SUCCESS', 'FAILED', 'REVIEW', 'ACCEPTED'].includes(selectedTask.status))
  const history = useTaskHistory<TaskEvent>(selectedId || undefined, 'events', selectedTask?.id === selectedId ? selectedTask.updatedAt : '')

  useEffect(() => {
    if (previousLocation.current === routeLocation.key) return
    previousLocation.current = routeLocation.key
    const query = new URLSearchParams(routeLocation.search)
    const taskId = query.get('task')
    setSelectedId(taskId)
    setShowForm(!taskId && !query.get('automation'))
    setAutomationCaseId(query.get('automation'))
  }, [routeLocation.key, routeLocation.search])

  useEffect(() => { setNewSessionTaskId(null) }, [selectedId])

  useEffect(() => () => previewUrls.current.forEach((url) => URL.revokeObjectURL(url)), [])

  useEffect(() => {
    let alive = true
    let refreshing = false
    async function refresh() {
      if (refreshing) return
      refreshing = true
      setListLoading(true)
      try {
        const items: TaskSummary[] = []
        let cursor: string | undefined
        for (let pageIndex = 0; pageIndex < listPages; pageIndex++) {
          const query = new URLSearchParams({ limit: '50' })
          if (cursor) query.set('cursor', cursor)
          const page = await json<TaskListPage>(`/api/tasks?${query}`)
          if (alive) setServerBusy(page.busy)
          items.push(...page.items)
          cursor = page.nextCursor
          if (!cursor) break
        }
        if (alive) { setTasks([...new Map(items.map((task) => [task.id, task])).values()]); setNextCursor(cursor); setConnected(true) }
      } catch {
        if (alive) setConnected(false)
      } finally { refreshing = false; if (alive) setListLoading(false) }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), busy ? 2000 : 10_000)
    return () => { alive = false; clearInterval(timer) }
  }, [busy, listPages, refreshRevision])

  useEffect(() => {
    let alive = true
    let refreshing = false
    const controller = new AbortController()
    setSelectedTask(undefined)
    if (!selectedId) return
    async function refreshDetail() {
      if (refreshing) return
      refreshing = true
      const generation = ++detailGeneration.current
      try {
        const task = await json<CodingTask>(`/api/tasks/${encodeURIComponent(selectedId!)}`, { signal: controller.signal })
        if (alive && generation === detailGeneration.current) setSelectedTask(task)
      } catch (caught) {
        if (alive && !controller.signal.aborted) setError(caught instanceof Error ? caught.message : '无法读取任务详情')
      } finally { refreshing = false }
    }
    void refreshDetail()
    const timer = setInterval(() => void refreshDetail(), 2000)
    return () => { alive = false; controller.abort(); detailGeneration.current++; clearInterval(timer) }
  }, [selectedId])

  function acceptDetail(task: CodingTask) {
    detailGeneration.current++
    setSelectedTask((previous) => previous?.id === task.id ? task : previous)
    setRefreshRevision((value) => value + 1)
  }

  async function loadModels() {
    const generation = ++modelFetch.current
    setModelsLoading(true)
    try {
      const catalog = await json<ModelCatalog>('/api/copilot/models')
      if (generation === modelFetch.current) { setModelCatalog(catalog); setModelError('') }
    } catch (caught) {
      if (generation === modelFetch.current) { setModelCatalog(null); setModelError(caught instanceof Error ? caught.message : '无法获取模型') }
    } finally { if (generation === modelFetch.current) setModelsLoading(false) }
  }

  useEffect(() => {
    let cancelled = false
    const generation = ++modelFetch.current
    if (auth?.authenticated) {
      async function refresh() {
        try {
          const catalog = await json<ModelCatalog>('/api/copilot/models')
          if (!cancelled && generation === modelFetch.current) { setModelCatalog(catalog); setModelError(''); setModelsLoading(false) }
        } catch (caught) {
          if (!cancelled && generation === modelFetch.current) { setModelCatalog(null); setModelError(caught instanceof Error ? caught.message : '无法获取模型'); setModelsLoading(false) }
        }
      }
      void refresh()
    }
    return () => { cancelled = true }
  }, [auth?.authenticated, auth?.login])

  const entries = automationCaseId ? history.items : codingEvents(history.items)
  const current = selectedTask?.id === selectedId ? {
    ...selectedTask, status: automationCaseId ? selectedTask.status : codingStatus(selectedTask.status, selectedTask.publication), entries,
    modelHistory: [...new Map(entries.flatMap((entry) => entry.modelChange ? [[entry.modelChange.revision, entry.modelChange] as const] : [])).values()],
  } : undefined
  const modelsPending = !!auth?.authenticated && !modelCatalog && !modelError
  const createModel = newModel ?? modelCatalog?.defaultModelId ?? 'auto'
  const selectable = (id: string, hasImages: boolean) => id === 'auto' || !!modelCatalog?.models.some((model) => model.id === id && model.policy !== 'disabled' && model.policy !== 'unconfigured' && (!hasImages || model.vision))

  async function changeModel(modelId: string) {
    if (!current || savingModel || modelId === current.modelId || !selectable(modelId, current.designNames.length > 0)) return
    setSavingModel(true); setError('')
    try {
      const updated = await json<CodingTask>(`/api/tasks/${current.id}/model`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId, expectedRevision: current.modelRevision || 0 }),
      })
      acceptDetail(updated)
    } catch (caught) { setError(caught instanceof Error ? caught.message : '无法更换模型') }
    finally { setSavingModel(false) }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!repositoriesReady) { setError('请填写仓库并选择本次修改范围'); return }
    if (!prd) { setError('请选择 PRD 文档'); return }
    setSubmitting(true); setError('')
    try {
      const form = new FormData()
      form.append('repositories', JSON.stringify(selections))
      form.append('instruction', instruction)
      form.append('modelId', createModel)
      form.append('prd', prd)
      designs.forEach(({ file }) => form.append('designs', file))
      const task = await json<CodingTask>('/api/tasks', { method: 'POST', body: form })
      setRefreshRevision((value) => value + 1)
      sessionStorage.setItem('codeflow_selected_task', task.id)
      setSelectedId(task.id); setShowForm(false)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '任务创建失败')
    }
    finally { setSubmitting(false) }
  }

  async function reply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!current || !answer.trim()) return
    setSendingAnswer(true); setError('')
    try {
      const updated = await json<CodingTask>(`/api/tasks/${current.id}/answer`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answer: answer.trim() }),
      })
      acceptDetail(updated)
      setAnswer('')
    } catch (caught) { setError(caught instanceof Error ? caught.message : '提交回答失败') }
    finally { setSendingAnswer(false) }
  }

  async function resume(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!current || !guidance.trim()) return
    if ((!current.copilotSession || current.sessionRestoreError) && !(current.repositoryTargets && !current.workspace && !current.copilotSession) && !allowNewSession) { setError(current.sessionRestoreError || '旧任务未保存 SDK 会话 ID，请先明确选择备用新会话恢复。'); return }
    setResuming(true); setError('')
    try {
      const updated = await json<CodingTask>(`/api/tasks/${current.id}/resume`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guidance: guidance.trim(), allowNewSession: allowNewSession && (!current.copilotSession || !!current.sessionRestoreError) }),
      })
      acceptDetail(updated)
      setGuidance('')
      setNewSessionTaskId(null)
    } catch (caught) { setError(caught instanceof Error ? caught.message : '无法继续任务') }
    finally { setResuming(false) }
  }

  async function publicationAction(action: 'refresh' | 'confirm' | 'skip', snapshot?: string, role?: RepositoryRole) {
    if (!current || publishing) return
    setPublishing(true); setError('')
    try {
      const updated = await json<CodingTask>(`/api/tasks/${current.id}/publication/${action}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role, ...(action === 'confirm' ? { snapshot } : action === 'skip' ? { skip: true, ...(role ? { snapshot } : {}) } : {}) }),
      })
      acceptDetail(updated)
    } catch (caught) { setError(caught instanceof Error ? caught.message : '发布操作失败') }
    finally { setPublishing(false) }
  }

  function addDesigns(event: ChangeEvent<HTMLInputElement>) {
    const added = Array.from(event.target.files || []).slice(0, 6 - designs.length).map((file) => ({ file, url: URL.createObjectURL(file) }))
    previewUrls.current.push(...added.map(({ url }) => url))
    setDesigns((previous) => [...previous, ...added])
    event.target.value = ''
  }

  function removeDesign(index: number) {
    const url = designs[index].url
    URL.revokeObjectURL(url)
    previewUrls.current = previewUrls.current.filter((item) => item !== url)
    setDesigns((previous) => previous.filter((_, position) => position !== index))
  }

  function openTask(id: string) {
    sessionStorage.setItem('codeflow_selected_task', id)
    setAutomationCaseId(null)
    navigate(`/?task=${encodeURIComponent(id)}`)
    setSelectedId(id); setShowForm(false); setError(''); setAnswer(''); setGuidance('')
  }

  function startNewTask() {
    sidebar.closeMobile()
    sessionStorage.removeItem('codeflow_selected_task')
    navigate('/')
    setAutomationCaseId(null)
    setShowForm(true)
    setSelectedId(null)
    setError('')
  }

  const filteredTasks = tasks.map((task) => ({ ...task, status: automationCaseId ? task.status : codingStatus(task.status, task.id === selectedTask?.id ? selectedTask.publication : undefined) })).filter((task) => {
    if (!matchesTaskFilter(task.status, taskStatusFilter)) return false
    const keyword = taskSearch.trim().toLowerCase()
    return !keyword || task.repository.toLowerCase().includes(keyword) || task.id.toLowerCase().includes(keyword)
  })
  const bothConfigured = !!repositories.frontend?.repository.trim() && !!repositories.backend?.repository.trim()
  const changeCount = current ? taskChangeFiles(current).length : 0
  const hasDeliveryPanel = !!(current && (current.repositoryTargets || current.status === 'PUBLISH_PENDING'))
  const defaultChangesView = !!(current && (current.status === 'PUBLISH_PENDING' || (current.status === 'SUCCESS' && (changeCount > 0 || hasDeliveryPanel || current.publication || current.publications))))
  const activeDetailView = current && detailView?.taskId === current.id ? detailView.view : (defaultChangesView ? 'changes' : 'activity')
  const lastStage = current?.entries.at(-1)?.stage
  const currentStage = current?.status === 'FAILED' ? lastStage === 'CLONING' || lastStage === 'PUBLISH_PENDING' ? lastStage : 'CODING'
    : current?.status === 'VERIFYING' || current?.status === 'NEEDS_INPUT' ? 'CODING' : current?.status === 'QUEUED' ? 'CLONING' : current?.status
  const phaseIndex = codingPhases.findIndex((phase) => phase.id === currentStage)
  const deliveryResult = current?.repositoryTargets ? '各仓库均已处理' : current?.publication?.pushedAt ? '已推送' : current?.publication?.skipped ? '仅本地' : ''

  return (
    <div className="workbench-shell coding-shell">
      <RecordSidebar
        ariaLabel="任务记录"
        heading="任务记录"
        count={tasks.length}
        desktopCollapsed={sidebar.desktopCollapsed}
        mobileOpen={sidebar.mobileOpen}
        onCloseMobile={sidebar.closeMobile}
        triggerRef={sidebar.triggerRef}
        primaryAction={<button type="button" className={showForm && !automationCaseId ? 'is-active' : undefined} onClick={startNewTask}><Plus size={15} aria-hidden="true" />新建任务</button>}
        search={taskSearch}
        onSearchChange={setTaskSearch}
        searchLabel="搜索编码任务"
        searchPlaceholder="搜索仓库名或任务编号…"
        statusFilter={{
          label: '任务状态筛选',
          value: taskStatusFilter,
          options: [
            { value: 'all', label: '全部状态' },
            { value: 'running', label: '执行中' },
            { value: 'pending', label: '待确认 / 待发布' },
            { value: 'completed', label: '已完成' },
            { value: 'failed', label: '失败' },
          ],
          onChange: setTaskStatusFilter,
        }}
        emptyText={tasks.length ? '没有匹配的任务' : '还没有任务'}
        hasItems={filteredTasks.length > 0}
        footer={nextCursor ? <button type="button" className="record-sidebar-more" disabled={listLoading} onClick={() => setListPages((value) => value + 1)}><Plus size={15} aria-hidden="true" />更多任务</button> : undefined}
      >
        {filteredTasks.map((task) => <button key={task.id} type="button" className={`record-card${selectedId === task.id && !showForm && !automationCaseId ? ' selected' : ''}`} onClick={() => { sidebar.closeMobile(); openTask(task.id) }}>
          <span className="record-card-dot" data-tone={taskTone(task.status)} aria-hidden="true" />
          <span className="record-card-body">
            <span className="record-card-top"><strong>{task.repository.split('/').at(-1)?.replace(/\.git$/, '')}</strong><span className="record-card-id">#{task.id.slice(0, 6)}</span></span>
            <span className="record-card-meta">{relativeTime(task.createdAt)} · {labels[task.status]}</span>
          </span>
        </button>)}
      </RecordSidebar>
      <div className="workbench-main main-area">
        <WorkbenchHeader
          moduleName={automationCaseId ? '历史自测' : '代码开发'}
          moduleHref={automationCaseId ? '/?automation=overview' : '/'}
          currentTitle={automationCaseId === 'overview' ? '归档总览' : automationCaseId === 'history' ? '历史用例与快照' : automationCaseId ? automationCaseId : showForm ? '启动编码任务' : current ? `${current.repository.split('/').at(-1)?.replace(/\.git$/, '')} · #${current.id.slice(0, 8)}` : '任务详情'}
          sidebarOpen={sidebar.isOpen}
          onToggleSidebar={sidebar.toggleSidebar}
          sidebarToggleRef={sidebar.triggerRef}
          sidebarCount={tasks.length}
          connected={connected}
          actions={<button type="button" className={`workbench-quick-action workbench-quick-create${sidebar.desktopCollapsed ? ' is-desktop-collapsed' : ''}${sidebar.mobileOpen ? ' is-mobile-open' : ''}`} onClick={startNewTask}><Plus size={14} aria-hidden="true" />新建任务</button>}
          onError={setError}
        />
        <main className="content">
          {error && <div className="error-banner" role="alert"><CircleAlert size={18} />{error}<button aria-label="关闭提示" title="关闭提示" onClick={() => setError('')}><X size={16} /></button></div>}
          {auth && !auth.authenticated && <div className="auth-banner" role="status"><LogIn size={18} /><span>{auth.configured ? '开始编码前请先使用 GitHub 账号登录 Copilot。授权后会自动返回此工作台。' : '登录尚未配置：请在后台设置 GITHUB_CLIENT_ID 和 GITHUB_CLIENT_SECRET。'}</span>{auth.configured && <button onClick={login}>前往登录 <ArrowRight size={15} /></button>}</div>}
          {automationCaseId === 'overview' ? <AutomationDashboard tasks={tasks} onOpenRun={(taskId, caseId) => navigate(`/?task=${encodeURIComponent(taskId)}&automation=${encodeURIComponent(caseId)}`)} /> : automationCaseId === 'history' && current ? <section className="page-wrap"><h1>历史编码自测</h1><a href="/?automation=overview">返回历史列表</a>{current.selfTests?.map(item => <details className="phase-group" key={item.id}><summary>{item.id} · {item.title} · {item.status}</summary><p>{item.steps}</p><p>预期：{item.expected}</p><pre>{item.output}</pre></details>)}<ActivitySection task={current} history={history} archived /></section> : automationCaseId && current ? <AutomationTaskDetail taskId={current.id} caseId={automationCaseId} runs={current.automationRuns || []} onBack={() => navigate('/?automation=overview')} /> : showForm ? <div className="page-wrap">
            <div className="page-heading">
              <div>
                <p className="eyebrow">STEP 02 <span>/ CODE DELIVERY</span></p>
                <h1>启动编码任务</h1>
                <p className="heading-note">支持仅前端、仅后端、前后端分仓及同仓双目录开发；修改范围受平台受控工具保护，完成后逐仓审阅推送。</p>
              </div>
            </div>
            <div className="layout-grid new-task-layout"><form className="form-pane coding-wizard-form" onSubmit={(event) => void submit(event)}>
              <section className="form-section"><div className="section-title"><span className="section-index">01</span><div><h2>代码来源与修改范围授权</h2><p>支持 GitHub HTTPS 和 code.sunmi.com 仓库；双仓填写时可按需指定只读参考端</p></div></div>
                <div className="repository-cards-grid">
                  {repositoryRoles.map(role => <div key={role} className="repository-role-card"><RepositoryFields role={role} config={repositories[role]} onChange={config => { setRepositories(previous => ({ ...previous, [role]: config })); setScope('') }} /></div>)}
                </div>
                <RepositoryScope configs={repositories} scope={scope} onChange={setScope} />
                {bothConfigured && scope && <p className="scope-permission-hint"><ShieldCheck size={14} aria-hidden="true" />{scope === 'both' ? '当前授权：前后端仓库均可修改并创建独立任务分支，完成后按仓分别确认推送。' : `当前授权：仅修改${repositoryLabels[scope]}仓库；另一端仓库仅作只读上下文供调用核对，禁止写入。`}</p>}
              </section>
              <section className="form-section"><div className="section-title"><span className="section-index">02</span><div><h2>需求目标与设计上下文</h2><p>提供 PRD 文档与可选界面截图，让 Copilot 准确对齐业务边界</p></div></div>
                <label className="field-label" htmlFor="instruction">编码目标 <span>*</span></label><textarea id="instruction" className="instruction-input" placeholder="例如：根据 PRD 实现订单筛选接口与前端列表联动，保留既有鉴权逻辑。" value={instruction} onChange={(event) => setInstruction(event.target.value)} minLength={5} maxLength={5000} required />
                <div className="upload-grid"><div><span className="field-label">PRD 文档 <span>*</span></span><label className={`upload-box ${prd ? 'has-file' : ''}`}><input type="file" accept=".md,.txt,.pdf" onChange={(event) => setPrd(event.target.files?.[0] || null)} /><FileText size={22} /><strong>{prd ? prd.name : '选择 PRD 文档'}</strong><small>MD、TXT 或 PDF · 最大 12 MB</small></label></div><div><span className="field-label">设计截图 <em>选填，最多 6 张</em></span><label className="upload-box"><input type="file" accept=".png,.jpg,.jpeg,.webp" multiple onChange={addDesigns} disabled={designs.length >= 6} /><ImagePlus size={22} /><strong>添加设计图</strong><small>PNG、JPG 或 WebP</small></label></div></div>
                {designs.length > 0 && <div className="design-list">{designs.map(({ file, url }, index) => <div className="design-thumb" key={url}><img src={url} alt={file.name} /><span title={file.name}>{file.name}</span><button type="button" title="移除图片" aria-label={`移除 ${file.name}`} onClick={() => removeDesign(index)}><X size={13} /></button></div>)}</div>}
              </section>
              <section className="form-section"><div className="section-title"><span className="section-index">03</span><div><h2>模型选择与启动确认</h2><p>包含设计截图时将自动过滤为支持视觉理解的模型</p></div></div>
                <div className="field-label">Copilot 模型</div><ModelPicker label="新任务 Copilot 模型" value={createModel} models={modelCatalog?.models} hasImages={designs.length > 0} requireAgentSession disabled={modelsLoading || modelsPending || !auth?.authenticated || !modelCatalog} onSelect={setNewModel} />
                <div className="model-hint">{modelsLoading || modelsPending ? '正在获取当前账号可用模型…' : modelError ? <span>{modelError}；可主动选择自动模式。 <button type="button" onClick={() => setNewModel('auto')}>使用自动选择</button> <button type="button" onClick={() => void loadModels()}><RefreshCw size={13} />重试</button></span> : '费用仅在 Copilot 提供相对计费倍率时显示，不估算实际金额。'}</div>
              </section>
              <div className="form-footer"><span><Check size={16} />按仓确认后才会提交并推送任务分支</span><button type="submit" className="primary-button" disabled={!repositoriesReady || submitting || busy || !connected || !auth?.authenticated || modelsLoading || modelsPending || (!!modelError && newModel === null) || !selectable(createModel, designs.length > 0)}>{submitting ? <LoaderCircle className="spin" size={17} /> : <ArrowRight size={17} />}{busy ? '请先完成当前任务' : submitting ? '正在创建…' : '拉取并开始编码'}</button></div>
            </form></div>
          </div> : current ? <div className="page-wrap">
            <div className="page-heading"><div><p className="eyebrow">RUN <span> / {current.id.slice(0, 8).toUpperCase()}</span></p><h1>{current.repository.split('/').at(-1)?.replace(/\.git$/, '')}</h1><p className="heading-note">{current.repository} {current.branch && `· ${current.branch}`}</p></div><span className={`status-pill ${current.status.toLowerCase()}`}>{['CLONING', 'CODING', 'VERIFYING'].includes(current.status) && <LoaderCircle className="spin" size={15} />}{labels[current.status]}</span></div>
            <div className="layout-grid coding-detail-grid"><div className="run-main"><div className="stage-bar" style={{ gridTemplateColumns: `repeat(${codingPhases.length}, minmax(0, 1fr))` }}>{codingPhases.map((phase, index) => {
              const done = current.status === 'SUCCESS' || index < phaseIndex
              const failed = current.status === 'FAILED' && index === phaseIndex
              return <div className={`stage ${done ? 'done' : ''} ${index === phaseIndex ? failed ? 'failed' : 'current' : ''}`} key={phase.id}><span>{done ? <Check size={14} /> : failed ? <CircleAlert size={14} /> : String(index + 1).padStart(2, '0')}</span><small>{phase.title}</small></div>
            })}</div>
              {current.status === 'FAILED' && (!current.copilotSession || current.sessionRestoreError) && !(current.repositoryTargets && !current.workspace && !current.copilotSession) && <section className="session-recovery" aria-label="会话恢复"><p role={current.sessionRestoreError ? 'alert' : undefined}>{current.sessionRestoreError || '旧任务未保存 SDK 会话 ID，无法自动恢复原会话。'}</p><label><input type="checkbox" checked={allowNewSession} onChange={(event) => setNewSessionTaskId(event.target.checked ? current.id : null)} />使用历史记录开启新会话（不恢复 SDK 完整历史）</label></section>}
              {current.status === 'NEEDS_INPUT' && current.question && <section className="question-panel"><div className="question-caption"><MessageSquareText size={18} /> 需要你的确认</div><h2>{current.question.text}</h2><form onSubmit={(event) => void reply(event)}>{current.question.choices && <div className="choice-list">{current.question.choices.map((choice) => <button type="button" className={answer === choice ? 'choice selected' : 'choice'} key={choice} onClick={() => setAnswer(choice)}>{choice}{answer === choice && <Check size={16} />}</button>)}</div>}{current.question.allowFreeform && <textarea aria-label="回复 Copilot" placeholder="输入你的决定或补充说明…" value={answer} onChange={(event) => setAnswer(event.target.value)} maxLength={3000} />}<button className="primary-button" type="submit" disabled={!answer.trim() || sendingAnswer}>{sendingAnswer ? <LoaderCircle className="spin" size={16} /> : <Send size={16} />}发送回答</button></form></section>}
              {current.status === 'FAILED' && current.error && <div className="failure-panel"><CircleAlert size={19} /><div><strong>任务未完成</strong><p>{current.error}</p></div></div>}
              {current.status === 'FAILED' && (current.workflow || !(current.publication?.pushedAt || current.publication?.skipped || current.selfTestPlanningStatus)) && (current.workspace || current.repositoryTargets?.length) && <form className="resume-panel" onSubmit={(event) => void resume(event)}><label htmlFor="resume-guidance">补充说明并继续</label><textarea id="resume-guidance" value={guidance} onChange={(event) => setGuidance(event.target.value)} placeholder="说明需要继续完成的代码改动" maxLength={3000} required /><button type="submit" className="primary-button" disabled={!guidance.trim() || resuming || busy || !auth?.authenticated}>{resuming ? <LoaderCircle className="spin" size={16} /> : <Send size={16} />}继续任务</button></form>}
              {current.status === 'SUCCESS' && <div className="success-panel"><CheckCircle2 size={19} /><div><strong>编码已完成{deliveryResult && ` · ${deliveryResult}`}</strong>{!current.repositoryTargets && deliveryResult && <p>{current.publication?.pushedAt ? `${current.createdBranch} · ${current.publication.commit}` : '变更保留在本地工作目录。'}</p>}</div></div>}
              <div className="workbench-view-bar" role="group" aria-label="编码详情视图">
                <div className="workbench-view-pills">
                  <button type="button" className="workbench-view-pill" aria-pressed={activeDetailView === 'changes'} onClick={() => setDetailView({ taskId: current.id, view: 'changes' })}>
                    <GitBranch size={15} aria-hidden="true" /><span>代码变更与发布</span><small>{changeCount}</small>
                  </button>
                  <button type="button" className="workbench-view-pill" aria-pressed={activeDetailView === 'activity'} onClick={() => setDetailView({ taskId: current.id, view: 'activity' })}>
                    <MessageSquareText size={15} aria-hidden="true" /><span>执行过程与对话</span><small>{current.entries.length}</small>
                  </button>
                </div>
              </div>
              {activeDetailView === 'changes' ? <div className="coding-changes-stage">
                {hasDeliveryPanel && <PublicationPanel task={current} onAction={publicationAction} />}
                <FileChanges key={current.id} task={current} />
              </div> : <ActivitySection task={current} history={history} />}
            </div><aside className="details-pane"><div className="detail-head"><h2>任务信息</h2><span>#{current.id.slice(0, 8)}</span></div>{current.requirementOrigin && <section className="detail-block" aria-label="设计来源"><small>设计来源 · 基线 {current.requirementOrigin.baseCommit.slice(0, 12)}</small><p><Link to={`/requirements/${encodeURIComponent(current.requirementOrigin.projectId)}?revision=${encodeURIComponent(current.requirementOrigin.revisionId)}`}>查看设计修订 R{current.requirementOrigin.revisionNumber} · {current.requirementOrigin.projectTitle}</Link></p></section>}<div className="detail-block"><small>编码目标</small><p>{current.instruction}</p></div><div className="detail-block model-detail"><small>Copilot 模型</small><p>{current.modelInTurn ? '当前对话' : '最近对话'}：{current.activeModelId === 'auto' ? '自动选择' : current.activeModelId || '尚未开始'}</p><p>下次对话：{current.modelId === 'auto' ? '自动选择' : current.modelId || '历史任务（未记录）'}</p>{(current.modelRevision || 0) > (current.appliedModelRevision || 0) && <p className="model-pending">{current.modelInTurn ? '待本次对话结束后生效' : '将在下次对话生效'}</p>}<div className="model-choice"><span>更换模型</span><ModelPicker label="更换任务模型" value={current.modelId || 'auto'} models={modelCatalog?.models} hasImages={current.designNames.length > 0} requireAgentSession disabled={savingModel || !auth?.authenticated || !modelCatalog} loading={savingModel} onSelect={(modelId) => void changeModel(modelId)} /></div>{!!current.modelHistory?.length && <details><summary>模型变更记录</summary>{current.modelHistory.map((change) => <p key={change.revision}>{relativeTime(change.at)} · {change.from} → {change.to} · {change.appliedAt ? '已生效' : change.supersededAt ? '已被后续选择替代' : '待生效'}</p>)}</details>}{modelError && <div className="model-hint">{modelError} <button type="button" onClick={() => void loadModels()}><RefreshCw size={13} />重试</button></div>}</div><div className="detail-block"><small>输入材料</small><p><FileText size={15} />{current.prdName}</p>{current.designNames.map((name, index) => <p key={index}><ImagePlus size={15} />{name}</p>)}</div><div className="detail-block"><small>本地目录</small><p className="path-text">{current.workspace || '等待仓库拉取'}</p></div><div className="detail-block detail-links-block">{current.workflow ? current.status === 'SUCCESS' ? <DeliveryLinks key={current.id} task={current} /> : <p>编码交付完成后可在此关联下游测试规划与执行。</p> : <><a className="archive-history-link" href={`/?task=${encodeURIComponent(current.id)}&automation=history`}>查看历史编码自测</a><TestingLinks key={current.id} task={current} onSaved={async () => acceptDetail(await json<CodingTask>(`/api/tasks/${encodeURIComponent(current.id)}`))} /></>}</div><div className="detail-foot">{relativeTime(current.createdAt)} 创建</div></aside></div>
          </div> : <div className="page-wrap"><p>任务不存在，请从左侧选择任务。</p></div>}
        </main>
      </div>
    </div>
  )
}

export default CodingWorkspace