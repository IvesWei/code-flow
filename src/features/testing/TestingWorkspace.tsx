import * as React from 'react'
import { Check, ClipboardList, Code2, Download, FileCode2, Layers, ListChecks, Package, Play, Plus, RefreshCw, Save, Settings2, ShieldCheck, Square, Upload } from 'lucide-react'
import type { CaseDefinition, CasePackage, ExecutionEnvironmentCheck, ExecutionEnvironmentOption, ExecutionInput, ExecutionPreparationFailure, ExecutionRun, ExecutionRunDetail, PlanningInput, PlanningOperation, PlanningProject, RepositoryExecutionInput, TestingSource } from '../../../shared/testing'
import type { BrowserEnvironmentInput, BrowserEnvironmentOption } from '../../../shared/testing-browser'
import type { AcceptanceAssessment } from '../../../shared/task'
import type { AssertionManifest, PlaywrightExecutionBinding } from '../../../shared/test-execution'
import { FilterSelect } from '../../components/FilterSelect'
import { WorkbenchHeader } from '../../components/WorkbenchHeader'
import { RecordSidebar, useRecordSidebar } from '../../components/RecordSidebar'
import { PlanningCases } from './planning/PlanningCases'
import { PlanningActivity, PlanningProgress } from './planning/PlanningProgress'
import { PlanningQuestion } from './planning/PlanningQuestion'
import { BrowserExecutionDetail } from './execution/BrowserExecutionDetail'
import { BrowserEnvironmentManager } from './execution/BrowserEnvironmentManager'
import { invalidateAuth } from '../auth/auth-session'
import { useNavigation } from '../../app/navigation'

export type TestingView = 'planning' | 'execution'
function formatTestingTime(value: string) {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(parsed)
}
function testingTone(status?: string) {
  if (status === 'completed' || status === 'passed' || status === 'ready') return 'success'
  if (status === 'running' || status === 'preparing') return 'running'
  if (status === 'needs_input' || status === 'incomplete' || status === 'blocked') return 'warning'
  if (status === 'failed' || status === 'interrupted') return 'danger'
  return 'neutral'
}

class ApiError extends Error {
  readonly status: number
  readonly issue?: string
  constructor(message: string, status: number, issue?: string) { super(message); this.status = status; this.issue = issue }
}
async function api<Value>(path: string, signal: AbortSignal, body?: unknown, method?: 'GET' | 'POST' | 'PUT' | 'DELETE'): Promise<Value> {
  const optionalFields = path === '/projects' ? ['referenceRepository', 'referenceBranch'] : path === '/executions' ? ['branch', 'previewUrl', 'commit'] : []
  const verb = method ?? (body === undefined ? 'GET' : 'POST')
  const init: RequestInit = { signal, method: verb }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body, (key, value: unknown) => optionalFields.includes(key) && typeof value === 'string' ? value.trim() || undefined : value)
  }
  const response = await fetch(`/api/testing${path}`, init)
  if (response.status === 401) invalidateAuth()
  const payload = await response.json().catch(() => null)
  if (!response.ok) throw new ApiError(typeof payload?.error === 'string' ? payload.error : `请求失败 (${response.status})`, response.status,
    typeof payload?.issue === 'string' ? payload.issue : undefined)
  if (payload === null) throw new Error('服务端未返回 JSON')
  return payload as Value
}
const statusLabels: Record<string, string> = { draft: '草稿', running: '进行中', needs_input: '等待确认', completed: '规划完成', failed: '失败', interrupted: '已中断', cancelled: '已取消', preparing: '准备中', ready: '已就绪', passed: '通过', incomplete: '未完成', blocked: '受阻', pending: '待执行', skipped: '未选中', qualified: '审查通过', rejected: '审查不通过', reviewing: '审查中', warning: '质量提示', unreviewed: '待审查', unknown: '审查未完成', missing: '缺失' }
const label = (status?: string) => statusLabels[status || 'unknown'] || status
const phaseLabels: Record<NonNullable<ExecutionRun['phase']>, string> = { cloning: '正在准备代码', implementing: '生成实现中', installing: '安装依赖中', awaiting_implementation: '等待生成实现', awaiting_installation: '等待确认安装', awaiting_approval: '等待人工审核绑定', ready: '已就绪，等待执行', executing: '执行用例中', finished: '批次已结束', browser_login: '等待浏览器登录', browser_review: '等待确认页面绑定' }
const active = (record?: PlanningProject | ExecutionRun) => !!record && ['running', 'preparing'].includes(record.status)
const isPreparationBlocked = (run?: ExecutionRun) => run?.status === 'blocked' && run.input.targetMode !== 'browser' && run.phase !== 'finished' && !run.workspaceFingerprint
const preparationMessages: Record<ExecutionPreparationFailure, { cause: string; next: string }> = {
  repository_access: { cause: '执行服务没有取得目标仓库的读取权限。', next: '请联系仓库或执行服务管理员确认 Runner 能读取该仓库和分支。工作台登录或编码推送成功不代表 Runner 已获授权。权限可用后重试。' },
  branch_unavailable: { cause: '目标仓库未找到指定分支。', next: '请确认分支已推送且可读取，再重试。若分支填错，使用同一用例包和正确分支新建执行。' },
  clone_failed: { cause: '执行服务未能克隆目标仓库。', next: '请核对仓库地址和分支，确认执行服务能连接并读取仓库后重试。地址或分支填错时，可使用同一用例包新建执行。' },
  commit_unavailable: { cause: '未能核对要送测的代码提交。', next: '请确认分支有可读取的提交；若指定了提交，确认它已推送且可读。提交填错时，可使用同一用例包新建执行。' },
  workspace_failed: { cause: '执行服务未能准备安全、可用的工作区。', next: '请联系执行服务管理员检查工作目录、写入权限或上次准备的残留。确认工作区可用后再重试。' },
}
const unknownPreparation = {
  cause: '目标仓库尚未准备成功，历史记录没有保留具体原因。',
  next: '请先核对仓库地址和分支，再确认执行服务的网络和仓库读取权限。确认后重试；若地址或分支填错，可使用同一用例包新建执行。',
}
function Assessment({ value, title }: { value?: AcceptanceAssessment; title: string }) {
  return <section aria-label={title}><h3>{title}：{value ? label(value.status) : '未完成'}</h3>{value && <>{value.readiness && <p>用例定义与范围：{value.readiness === 'ready' ? '满足要求' : label(value.readiness)}。此检查不代表运行环境已就绪。</p>}<p>覆盖 {value.coveredIds.length} · 缺失 {value.missingIds.join('、') || '无'}</p><ul>{value.issues.map((issue, index) => <li key={index}>{issue}</li>)}{value.findings?.map((finding, index) => <li key={`f${index}`}>{finding.category} · {finding.caseIds.join('、')} {finding.message}</li>)}{value.caseIssues?.map((issue, index) => <li key={`c${index}`}>{issue.caseId} · {issue.message}</li>)}</ul></>}</section>
}
export function TestingCases({ cases, assessment }: { cases: CaseDefinition[]; assessment?: AcceptanceAssessment }) {
  return <div className="testing-cases">{cases.map(item => <details key={item.id}><summary><strong>{item.id} · {item.title}</strong><span>{label(assessment?.caseReviews?.find(review => review.caseId === item.id)?.status)} · {item.classification?.testType || '未分类（旧用例）'}</span></summary><dl>{Object.entries({ 来源: item.source, 需求: item.requirementIds?.join('、'), 场景: item.scenario, 前置条件: item.preconditions, 测试数据: item.testData, 步骤: item.steps, 预期: item.expected, 清理: item.cleanup }).map(([name, value]) => <React.Fragment key={name}><dt>{name}</dt><dd>{value || '未提供'}</dd></React.Fragment>)}</dl><ol>{item.assertions?.map((assertion, index) => <li key={index}>{assertion}</li>)}</ol></details>)}</div>
}
type Implementation = NonNullable<ExecutionRun['cases'][number]['implementation']>
type BindingDetail = { manifest: AssertionManifest; testCase: CaseDefinition; binding: PlaywrightExecutionBinding | null; source?: string; implementation?: Implementation }
function BindingForm({ runId, caseId, implementation, signal, saved }: { runId: string; caseId: string; implementation?: Implementation; signal: AbortSignal; saved: () => Promise<void> }) {
  const [detail, setDetail] = React.useState<BindingDetail>()
  const [fields, setFields] = React.useState({ testFile: '', testTitle: '', project: '' })
  const [confirmed, setConfirmed] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const [authFailed, setAuthFailed] = React.useState(false)
  const request = React.useRef<AbortController | null>(null)
  const firstInput = React.useRef<HTMLInputElement>(null)
  React.useEffect(() => {
    if (detail) firstInput.current?.focus()
  }, [detail])
  const endpoint = `/executions/${encodeURIComponent(runId)}/bindings/${encodeURIComponent(caseId)}`
  React.useEffect(() => {
    const controller = new AbortController()
    request.current = controller
    const abort = () => controller.abort()
    signal.addEventListener('abort', abort)
    void api<BindingDetail>(endpoint, controller.signal).then(value => {
      if (controller.signal.aborted) return
      if (value.manifest?.version !== 1 || value.manifest.caseId !== caseId || value.testCase?.id !== caseId || !Array.isArray(value.manifest.assertions)) throw new Error('断言清单与当前用例不匹配')
      const hint = value.binding ?? value.implementation ?? implementation
      setDetail(value); setFields({ testFile: hint?.testFile || value.testCase.testFile || '', testTitle: hint?.testTitle || '', project: hint?.project || '' })
    }).catch(caught => { if (!controller.signal.aborted) { setError(caught.message); setAuthFailed(caught instanceof ApiError && [401, 403].includes(caught.status)) } })
    return () => { controller.abort(); signal.removeEventListener('abort', abort) }
  }, [endpoint, caseId, implementation, signal])
  const assertions = detail?.manifest.assertions || []
  const validAssertions = assertions.length > 0 && assertions.every(item => !!item.id && !!item.definition.trim()) && new Set(assertions.map(item => item.id)).size === assertions.length
  const generated = detail?.implementation ?? implementation
  const sourceFile = detail?.implementation?.testFile ?? detail?.binding?.testFile ?? implementation?.testFile
  const hasSource = typeof detail?.source === 'string' && !!detail.source.trim()
  const reviewable = !generated || (hasSource && fields.testFile.trim() === sourceFile)
  return <form className="testing-binding" aria-label={`绑定 ${caseId}`} onSubmit={event => {
    event.preventDefault()
    if (!confirmed || !detail || !validAssertions || !reviewable || busy) return
    setBusy(true); setError('')
    const saveSignal = request.current?.signal || signal
    void api(endpoint, saveSignal, { ...fields, assertionIds: assertions.map(item => item.id), confirm: true })
      .then(async () => { if (!saveSignal.aborted) { setConfirmed(false); await saved() } })
      .catch(caught => { if (!saveSignal.aborted) { setError(caught.message); setConfirmed(false); setAuthFailed(caught instanceof ApiError && [401, 403].includes(caught.status)) } })
      .finally(() => { if (!saveSignal.aborted) setBusy(false) })
  }}>
    <fieldset disabled={busy || !detail}>
      <legend><ShieldCheck size={16} aria-hidden="true" />人工确认 · {caseId}</legend>
      <p className="testing-binding-lead">仅提交已完整审阅的可信脚本，保存绑定不代表执行通过。脚本和 Playwright 配置会作为本地代码执行，并非浏览器沙箱，也不保证隔离凭据。</p>
      <div className="testing-binding-grid">
        <div className="testing-binding-source-pane">
          {hasSource ? <details className="testing-source" open><summary><FileCode2 size={14} aria-hidden="true" /><span>完整脚本源码 · {sourceFile}</span></summary><pre tabIndex={0} aria-label={`脚本源码 ${caseId}`}><code>{detail?.source}</code></pre></details> : <p role={generated ? 'alert' : undefined}>{generated ? '生成脚本源码未加载，无法批准。请关闭后重新读取。' : '未返回源码；请先在仓库中完整审阅实际脚本，再手动填写并确认映射。'}</p>}
        </div>
        <div className="testing-binding-verify-pane">
          <div className="testing-fields testing-binding-fields-grid">{(['testFile', 'testTitle', 'project'] as const).map((key, index) => <label key={key}>
            {['测试文件', '完整测试标题', 'Playwright 项目（可选）'][index]}
            <input ref={index === 0 ? firstInput : undefined} required={key !== 'project'} value={fields[key]} onChange={event => { setFields({ ...fields, [key]: event.target.value }); setConfirmed(false) }} />
          </label>)}</div>
          <div className="testing-assertions-box">
            <strong>服务端断言清单（{assertions.length}）</strong>
            <ol aria-label="服务端断言清单">{assertions.map(item => <li key={item.id}><code>{item.id}</code> · {item.definition}</li>)}</ol>
          </div>
          {detail && !validAssertions && <p role="alert">断言清单为空或不完整，无法确认绑定。</p>}
          {generated && hasSource && !reviewable && <p role="alert">映射文件与已加载源码不同，无法批准。请恢复源码对应文件后审核。</p>}
          <label className="testing-check"><input type="checkbox" checked={confirmed} disabled={!validAssertions || !reviewable} onChange={event => setConfirmed(event.target.checked)} />我已完整审阅并信任脚本，确认文件、标题、项目与全部断言映射</label>
          <button className="testing-primary-btn" disabled={!confirmed || !validAssertions || !reviewable || !fields.testFile.trim() || !fields.testTitle.trim()}><Save size={16} />保存绑定</button>
        </div>
      </div>
    </fieldset>
    {error && <p role="alert">{error}{authFailed && <a href="/api/auth/start">重新登录</a>}</p>}
  </form>
}

const environmentMessages: Record<ExecutionEnvironmentCheck['code'], string> = {
  ready: '部署版本匹配，环境就绪。正式执行时会再次核对。',
  registry_changed: '环境登记已变更或停用，请使用当前配置创建新批次。',
  browser_unavailable: 'Runner 无法启动 Chromium，请维护者检查浏览器安装和运行权限。',
  unreachable: 'Runner 无法读取 QA 站或就绪接口，请检查部署和网络后重试。',
  login_not_ready: 'QA 就绪接口未确认测试登录可用，请检查测试账号后重试。',
  data_not_ready: 'QA 就绪接口未确认测试数据可用，请准备本批次需要的数据后重试。',
  version_unknown: '无法核实全部部署版本。可调试试跑，但不会形成正式通过结论。',
  version_mismatch: '部署版本不匹配或执行期间已切换，请等待正确版本部署后再运行。',
}
function ExecutionDetail({ run, selectedPackage, busy, preparationPending, prepareCode, signal, action, refreshRecord, download }: {
  run: ExecutionRun
  selectedPackage?: CasePackage
  busy: boolean
  preparationPending: boolean
  prepareCode: () => Promise<void>
  signal: AbortSignal
  action: (work: () => Promise<void>) => Promise<void>
  refreshRecord: () => Promise<PlanningProject | ExecutionRun | undefined>
  download: (path: string, name: string) => Promise<void>
}) {
  const [bindingId, setBindingId] = React.useState('')
  const [installConfirmed, setInstallConfirmed] = React.useState(false)
  const blockerId = React.useId()
  React.useEffect(() => { setInstallConfirmed(false); setBindingId('') }, [run.id, run.phase])
  const terminal = ['passed', 'failed', 'incomplete', 'cancelled', 'interrupted'].includes(run.status) || run.phase === 'finished'
  const running = active(run)
  const preparingCode = preparationPending || (running && run.phase === 'cloning')
  const preparationBlocked = !preparingCode && isPreparationBlocked(run)
  const blocker = run.preparationFailure ? preparationMessages[run.preparationFailure] ?? unknownPreparation : unknownPreparation
  const idle = !terminal && !running && !preparationPending && !run.events.some(event => event.text === 'Approved Playwright execution started.')
  const canPrepare = idle && ['draft', 'blocked'].includes(run.status) && !run.workspaceFingerprint
  const canImplement = idle && !!run.workspaceFingerprint && (run.phase === 'awaiting_implementation' || (run.status === 'blocked' && run.phase === 'implementing'))
  const canInstall = idle && !!run.workspaceFingerprint && (run.phase === 'awaiting_installation' || (run.status === 'blocked' && run.phase === 'installing'))
  const canReview = idle && !!run.workspaceFingerprint && (!run.phase || ['awaiting_approval', 'ready'].includes(run.phase))
  const canStart = idle && run.status === 'ready' && (!run.phase || run.phase === 'ready') && run.cases.some(item => item.selected) && run.cases.every(item => !item.selected || !!item.binding)
  const selectedCases = run.cases.filter(item => item.selected)
  const unboundCount = selectedCases.filter(item => !item.binding).length
  const phaseLabel = preparationPending ? '已提交准备请求' : preparingCode ? phaseLabels.cloning : preparationBlocked ? '准备代码受阻'
    : canPrepare ? '等待准备代码' : run.phase ? phaseLabels[run.phase] : '旧批次 · 未记录阶段'
  const gateSteps = [
    { id: 'prepare', title: '准备代码', note: preparationBlocked ? '受阻 · 尚无工作区' : preparationPending ? '等待状态同步' : preparingCode ? '正在准备仓库' : run.workspaceFingerprint ? '已核对代码提交' : '克隆仓库并核对提交', done: !!run.workspaceFingerprint, current: canPrepare || preparingCode },
    { id: 'implement', title: '生成实现', note: !run.workspaceFingerprint ? '待准备代码' : ['awaiting_implementation', 'implementing'].includes(run.phase || '') ? '生成测试脚本' : '脚本已就绪', done: !!run.workspaceFingerprint && !['cloning', 'awaiting_implementation', 'implementing'].includes(run.phase || ''), current: canImplement || (running && run.phase === 'implementing') },
    { id: 'install', title: '安装依赖', note: !run.workspaceFingerprint ? '待生成实现' : ['cloning', 'awaiting_implementation', 'implementing', 'awaiting_installation', 'installing'].includes(run.phase || '') ? '人工确认安装' : '固定依赖已就绪', done: !!run.workspaceFingerprint && !['cloning', 'awaiting_implementation', 'implementing', 'awaiting_installation', 'installing'].includes(run.phase || ''), current: canInstall || (running && run.phase === 'installing') },
    { id: 'bind', title: '审阅绑定', note: unboundCount > 0 ? `待确认 ${unboundCount} 条` : '已全部确认', done: !!run.workspaceFingerprint && selectedCases.length > 0 && unboundCount === 0 && ['ready', 'executing', 'finished'].includes(run.phase || ''), current: canReview && unboundCount > 0 },
    { id: 'execute', title: '执行用例', note: terminal ? '批次已结束' : canStart ? '可启动执行' : '等待前置门禁', done: terminal, current: canStart || (running && run.phase === 'executing') },
  ]
  async function mutate(operation: string, body: unknown = {}) {
    setBindingId(''); setInstallConfirmed(false)
    try { await api(`/executions/${encodeURIComponent(run.id)}/${operation}`, signal, body) }
    catch (caught) { await refreshRecord().catch(() => {}); throw caught }
    await refreshRecord()
  }
  return <section className="testing-detail-card" aria-label="执行详情">
    <div className="testing-detail-header">
      <div>
        <h2>{run.input.title}</h2>
        <p className="testing-repo-meta">{run.input.repository} · {run.input.branch || '默认分支'} · {run.environment?.name || run.input.previewUrl || '无部署环境'}</p>
        <p className="testing-repo-meta">用例包 {selectedPackage ? `v${selectedPackage.revision}` : run.input.caseSetId} · 已选 {selectedCases.length} 条 · 未选 {(selectedPackage?.scope?.originalCaseCount ?? run.cases.length) - selectedCases.length} 条 · 实际提交 <code>{run.actualCommit || '未记录'}</code></p>
        {run.executionMode && <p className="testing-notice">{run.executionMode === 'formal' ? '正式 QA 执行' : run.executionMode === 'debug' ? '调试试跑 · 不作为正式验收' : '仅仓库执行 · 未核对部署'}</p>}
      </div>
      <p role="status" className="testing-run-status"><span className="testing-status-pill" data-tone={testingTone(preparingCode ? 'preparing' : run.status)}>{label(preparingCode ? 'preparing' : run.status)}</span><span className="testing-phase">{phaseLabel}</span><span>{run.input.scope.mode === 'default' ? '默认质量门禁' : `自定义范围：${run.input.scope.reason}`}</span></p>
    </div>
    <ol className="execution-gate-stepper" aria-label="安全执行门禁步骤">
      {gateSteps.map((step, index) => <li key={step.id} data-done={step.done || undefined} data-current={step.current || undefined} data-blocked={step.id === 'prepare' && preparationBlocked || undefined} aria-current={step.current ? 'step' : undefined}>
        <span className="execution-gate-index">{step.done ? <Check size={13} aria-hidden="true" /> : String(index + 1).padStart(2, '0')}</span>
        <div><strong>{step.title}</strong><small>{step.note}</small></div>
      </li>)}
    </ol>
    {preparationBlocked && <div id={blockerId} role="alert" className="testing-notice testing-preparation-blocker">
      <h3>第 1 步受阻：准备代码</h3>
      <p><strong>{blocker.cause}</strong> {blocker.next}</p>
      <p>尚未开始执行。准备成功后可点击「生成测试实现」。</p>
    </div>}
    <div className="testing-actions">
      <button disabled={busy || !canPrepare} aria-describedby={preparationBlocked ? blockerId : undefined} onClick={() => void action(prepareCode)}><RefreshCw size={16} aria-hidden="true" />{preparingCode ? '准备代码中' : preparationBlocked ? '重试准备代码' : '准备代码'}</button>
      <button className={canImplement ? 'testing-primary-btn' : undefined} disabled={busy || !canImplement} onClick={() => void action(() => mutate('implement'))}><Code2 size={16} />生成测试实现</button>
      <button disabled={busy || !canStart || (!!run.environment && run.environmentCheck?.status !== 'ready')} onClick={() => void action(() => mutate('start'))}><Play size={16} />执行已选用例</button>
      {running && <button disabled={busy || terminal} onClick={() => void action(() => mutate('cancel'))}><Square size={16} />取消执行</button>}
      <button disabled={busy} onClick={() => void action(() => download(`/executions/${encodeURIComponent(run.id)}/report`, `execution-${run.id}.json`))}><Download size={16} />导出报告</button>
    </div>
    {run.environment && <section className="testing-execution-environment" aria-label="运行环境预检">
      <h3>运行环境预检</h3>
      <p role="status">{run.environmentCheck ? environmentMessages[run.environmentCheck.code] : '尚未检查运行环境。'}</p>
      {run.environmentEndCheck && <p role="status">结束核对：{environmentMessages[run.environmentEndCheck.code]} 本次结果不能作为正式验收。</p>}
      {run.environmentCheck?.deploymentId && <p>部署：{run.environmentCheck.deploymentId}</p>}
      <ul>{run.environment.components.map((component, index) => <li key={component}>{component}：送测 <code>{(index === 0 ? run.actualCommit : run.input.companionCommits?.[component]) || '未记录'}</code> · 部署 <code>{run.environmentCheck?.observedCommits?.[component] || '未核实'}</code></li>)}</ul>
      <div className="testing-actions">
        {!terminal && <button disabled={busy || !idle || !run.actualCommit || run.phase === 'awaiting_installation'} onClick={() => void action(() => mutate('preflight'))}><RefreshCw size={16} />检查运行环境</button>}
        {run.environmentCheck?.status === 'unverified' && !terminal && <button disabled={busy || !canStart} onClick={() => void action(() => mutate('start', { debug: true }))}><Play size={16} />调试试跑</button>}
      </div>
    </section>}
    {canReview && unboundCount > 0 && <p className="execution-gate-hint">当前处于第 04 步：已选 {selectedCases.length} 条用例中尚有 {unboundCount} 条未完成源码审阅与断言绑定确认，全部确认后即可启动执行。</p>}
    <p className="testing-notice">准备代码只克隆目标仓库并核对提交，不检查运行环境。生成实现仅写入测试脚本，不批准绑定、不执行脚本。依赖安装、源码审核与执行均需分别确认。</p>
    {canInstall && <fieldset className="testing-install" disabled={busy}>
      <legend>确认安装依赖</legend>
      <p>将通过 npm 下载固定版本 @playwright/test@1.63.0，使用 --ignore-scripts 禁用生命周期脚本。npm 包仍有供应链风险；不会自动安装浏览器、启动服务或批准测试。</p>
      <label className="testing-check"><input type="checkbox" checked={installConfirmed} onChange={event => setInstallConfirmed(event.target.checked)} />我了解 npm 包供应链风险，确认安装固定版本依赖</label>
      <button className="testing-primary-btn" disabled={!installConfirmed} onClick={() => void action(() => mutate('install', { confirm: true }))}><Download size={16} />安装 Playwright 依赖</button>
    </fieldset>}
    {terminal && <p className="testing-notice">此批次已结束，结果与绑定不可修改。再次执行请创建新批次。</p>}
    <Assessment value={run.readiness} title="用例设计与范围审查" />
    <div className="testing-execution-cases">
      {run.cases.map(item => {
        const notExecuted = !run.workspaceFingerprint && item.selected && !item.result && (item.status === 'pending' || item.status === 'blocked')
        const mirroredReason = notExecuted && !item.diagnostic && item.status === 'blocked' && item.reason === run.error
        return <article className="testing-case" key={item.caseId}>
          <div className="testing-case-heading"><h3>{item.caseId} · {selectedPackage?.cases.find(value => value.id === item.caseId)?.title || '定义读取中'}</h3><span>{item.selected ? notExecuted ? '未执行' : label(item.status) : '未选中'} · {item.blocking ? '门禁' : '补充'}</span></div>
          {item.reason && !mirroredReason && <p>{item.reason}</p>}
          {item.diagnostic && <p>{({ environment: '执行环境或工具链阻塞', script_or_fixture: '脚本或夹具失败 · 未获得失败断言证据', assertion: '已绑定断言失败', evidence: '缺少足够执行证据' })[item.diagnostic]}</p>}
          {item.selected && <>
            <p className="testing-binding-summary">{item.binding ? `已确认：${item.binding.testFile} · ${item.binding.testTitle} · ${item.binding.approvedBy}` : item.implementation ? `已生成，未批准：${item.implementation.testFile} · ${item.implementation.testTitle} · ${item.implementation.project || '默认项目'}` : '尚无人工确认绑定'}</p>
            <button disabled={busy || !canReview} onClick={() => setBindingId(bindingId === item.caseId ? '' : item.caseId)} aria-expanded={bindingId === item.caseId}><Code2 size={16} />审阅绑定 {item.caseId}</button>
            {bindingId === item.caseId && canReview && <BindingForm key={item.caseId} runId={run.id} caseId={item.caseId} implementation={item.implementation} signal={signal} saved={async () => { setBindingId(''); await refreshRecord() }} />}
          </>}
          {item.result && <div className="testing-case-result"><p>{item.result.reason}</p><ul aria-label={`断言结果 ${item.caseId}`}>{item.result.assertions.map(assertion => <li key={assertion.id}><code>{assertion.id}</code> · {label(assertion.status)} · {assertion.expectCount} 次 expect</li>)}</ul></div>}
        </article>
      })}
    </div>
  </section>
}

export function TestingWorkspace({ view, id = '' }: { view: TestingView; id?: string }) {
  const navigate = useNavigation()
  const sidebar = useRecordSidebar()
  function testingNavigate(target: TestingView, targetId = '') {
    sidebar.closeMobile()
    const query = new URLSearchParams({ view: target })
    if (targetId) query.set(target, targetId)
    navigate(`/${target}?${query}`)
  }
  const [controller] = React.useState(() => new AbortController())
  const lifetime = React.useRef(0)
  const responseSequence = React.useRef(0)
  const signal = controller.signal
  React.useEffect(() => {
    const generation = ++lifetime.current
    const isCurrent = () => lifetime.current === generation
    return () => { queueMicrotask(() => { if (isCurrent()) controller.abort() }) }
  }, [controller])
  const [projects, setProjects] = React.useState<PlanningProject[]>([])
  const [packages, setPackages] = React.useState<CasePackage[]>([])
  const [runs, setRuns] = React.useState<ExecutionRun[]>([])
  const [environments, setEnvironments] = React.useState<ExecutionEnvironmentOption[]>([])
  const [browserEnvironments, setBrowserEnvironments] = React.useState<BrowserEnvironmentOption[]>([])
  const [browserEnvironmentId, setBrowserEnvironmentId] = React.useState('')
  const [browserEnvironmentLoadError, setBrowserEnvironmentLoadError] = React.useState(false)
  const [managingBrowserEnvs, setManagingBrowserEnvs] = React.useState(false)
  const manageEnvTrigger = React.useRef<HTMLButtonElement>(null)
  const [targetChoice, setTargetChoice] = React.useState<'repository' | 'browser'>()
  const browserMode = (targetChoice ?? (browserEnvironments.length ? 'browser' : 'repository')) === 'browser'
  const [record, setRecord] = React.useState<PlanningProject | ExecutionRunDetail>()
  const [loadedPackage, setLoadedPackage] = React.useState<CasePackage>()
  const [packageId, setPackageId] = React.useState(() => typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('package') || '')
  const [planning, setPlanning] = React.useState<PlanningInput>({ title: '', requirements: '', instruction: '', modelId: 'auto', sources: [], referenceRepository: '', referenceBranch: '' })
  const [execution, setExecution] = React.useState<Omit<RepositoryExecutionInput, 'caseSetId'>>({ title: '', repository: '', branch: '', previewUrl: '', scope: { mode: 'default', caseIds: [], reason: '' } })
  const [environmentLoadError, setEnvironmentLoadError] = React.useState(false)
  const [localPreview, setLocalPreview] = React.useState(false)
  const chosenEnvironment = environments.find(entry => entry.id === execution.environmentId)
  const [models, setModels] = React.useState([{ value: 'auto', label: 'Auto' }])
  const [error, setError] = React.useState('')
  const [authFailed, setAuthFailed] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [loading, setLoading] = React.useState(true)
  const [preparationRequest, setPreparationRequest] = React.useState<{ version: number; expired?: boolean }>()
  const caseMutation = React.useRef(false)
  const [syncError, setSyncError] = React.useState(false)
  const [search, setSearch] = React.useState('')
  const [historyStatus, setHistoryStatus] = React.useState('all')
  const [planningView, setPlanningView] = React.useState<'all' | 'cases' | 'context' | 'packages'>('all')
  const heading = React.useRef<HTMLHeadingElement>(null)
  const project = view === 'planning' ? record as PlanningProject | undefined : undefined
  const run = view === 'execution' ? record as ExecutionRunDetail | undefined : undefined
  const packageTarget = packageId || run?.input.caseSetId || ''
  const selectedPackage = loadedPackage?.id === packageTarget ? loadedPackage : undefined
  const runPackage = selectedPackage?.id === run?.input.caseSetId ? selectedPackage : packages.find(item => item.id === run?.input.caseSetId)
  const waitingForPreparation = !!run && !!preparationRequest && run.version <= preparationRequest.version
  const preparationPending = waitingForPreparation && !preparationRequest.expired
  const showPreparationBlocker = !preparationPending && isPreparationBlocked(run)
  function failure(caught: unknown) { if (!signal.aborted) { setError(caught instanceof Error ? caught.message : '请求失败'); if (caught instanceof ApiError && [401, 403].includes(caught.status)) setAuthFailed(true) } }
  async function refreshRecord() {
    if (!id) return
    const sequence = ++responseSequence.current
    try {
      const value = await api<PlanningProject | ExecutionRunDetail>(`/${view === 'planning' ? 'projects' : 'executions'}/${encodeURIComponent(id)}`, signal)
      if (value.id !== id) throw new Error('服务端返回的记录与当前 URL 不匹配')
      if (!signal.aborted && sequence === responseSequence.current) {
        setRecord(previous => previous && previous.version > value.version ? previous : value)
        setSyncError(false)
      }
      return value
    } catch (caught) {
      if (!signal.aborted && sequence === responseSequence.current) setSyncError(true)
      throw caught
    }
  }
  async function lists() {
    await Promise.all([
      api<CasePackage[]>('/packages', signal).then(value => { if (!signal.aborted) setPackages(value) }),
      view === 'planning'
        ? api<PlanningProject[]>('/projects', signal).then(value => { if (!signal.aborted) setProjects(value) })
        : api<ExecutionRun[]>('/executions', signal).then(value => { if (!signal.aborted) setRuns(value) }),
    ])
  }
  async function action(work: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    try { await work() } catch (caught) { failure(caught) } finally { if (!signal.aborted) setBusy(false) }
  }
  async function mutateBrowser(current: ExecutionRunDetail, operation: string, body: unknown) {
    let updated = false
    await action(async () => {
      setError(''); setAuthFailed(false)
      let next: ExecutionRunDetail
      try { next = await api<ExecutionRunDetail>(`/executions/${encodeURIComponent(current.id)}/${operation}`, signal, body) }
      catch (caught) { await refreshRecord().catch(() => undefined); throw caught }
      if (next.id !== current.id || next.input.targetMode !== 'browser') throw new Error('服务端返回的执行批次与当前记录不匹配')
      if (!signal.aborted) {
        responseSequence.current++
        setRecord(previous => previous && previous.version > next.version ? previous : next)
        setSyncError(false)
        updated = true
      }
    })
    return updated
  }
  async function prepareCode(current: ExecutionRun) {
    setError(''); setAuthFailed(false)
    let accepted: ExecutionRun
    try { accepted = await api<ExecutionRun>(`/executions/${encodeURIComponent(current.id)}/prepare`, signal, {}) }
    catch (caught) {
      const value = await refreshRecord().catch(() => undefined)
      // Some failures finish before the HTTP response. Prefer the persisted blocker over a duplicate alert.
      if (caught instanceof ApiError && [409, 503].includes(caught.status) && value && 'cases' in value
        && value.version > current.version && isPreparationBlocked(value) && value.preparationFailure) return
      throw caught
    }
    if (signal.aborted) return
    if (accepted.id !== current.id) throw new Error('服务端返回的执行批次与当前记录不匹配')
    setRecord(previous => previous && previous.version > accepted.version ? previous : accepted)
    setSyncError(false)
    setPreparationRequest({ version: current.version })
  }
  function reviewDraft({ version, caseIds, reason, fullAudit }: Pick<PlanningOperation, 'version' | 'caseIds' | 'reason' | 'fullAudit'>) {
    void action(async () => {
      setError('')
      await api(`/projects/${encodeURIComponent(id)}/review`, signal, { version, caseIds, reason, fullAudit })
      await refreshRecord()
    })
  }
  async function caseAction(work: () => Promise<void>) {
    if (busy || caseMutation.current) throw new Error('另一个操作正在提交，请稍后重试')
    caseMutation.current = true
    setBusy(true); setError(''); setAuthFailed(false)
    try {
      await work()
      await refreshRecord()
      await lists()
      if (signal.aborted) throw new Error('请求已取消')
    } catch (caught) { failure(caught); throw caught }
    finally { caseMutation.current = false; if (!signal.aborted) setBusy(false) }
  }
  async function reloadBrowserEnvironments() {
    try {
      const value = await api<BrowserEnvironmentOption[]>('/browser-environments', signal)
      if (!signal.aborted) { setBrowserEnvironments(value); setBrowserEnvironmentLoadError(false) }
    } catch { if (!signal.aborted) setBrowserEnvironmentLoadError(true) }
  }
  async function createBrowserEnvironment(input: BrowserEnvironmentInput): Promise<BrowserEnvironmentOption> {
    const created = await api<BrowserEnvironmentOption>('/browser-environments', signal, input, 'POST')
    if (!signal.aborted) {
      setBrowserEnvironments(previous => [...previous, created])
      setBrowserEnvironmentLoadError(false)
    }
    return created
  }
  async function updateBrowserEnvironment(envId: string, input: BrowserEnvironmentInput): Promise<BrowserEnvironmentOption> {
    const updated = await api<BrowserEnvironmentOption>(`/browser-environments/${encodeURIComponent(envId)}`, signal, input, 'PUT')
    if (!signal.aborted) {
      setBrowserEnvironments(previous => previous.map(item => item.id === updated.id ? updated : item))
    }
    return updated
  }
  async function deleteBrowserEnvironment(envId: string): Promise<void> {
    await api<{ deleted: true }>(`/browser-environments/${encodeURIComponent(envId)}`, signal, undefined, 'DELETE')
    if (!signal.aborted) {
      setBrowserEnvironments(previous => previous.filter(item => item.id !== envId))
      setBrowserEnvironmentId(previous => previous === envId ? '' : previous)
    }
  }
  const loadInitial = React.useEffectEvent(() => {
    heading.current?.focus({ preventScroll: true })
    void Promise.all([lists(), refreshRecord()]).catch(failure).finally(() => { if (!signal.aborted) setLoading(false) })
    if (view === 'execution' && !id) {
      void api<ExecutionEnvironmentOption[]>('/execution-environments', signal)
        .then(value => { if (!signal.aborted) setEnvironments(value) })
        .catch(() => { if (!signal.aborted) setEnvironmentLoadError(true) })
      void api<BrowserEnvironmentOption[]>('/browser-environments', signal)
        .then(value => { if (!signal.aborted) setBrowserEnvironments(value) })
        .catch(() => { if (!signal.aborted) setBrowserEnvironmentLoadError(true) })
    }
    if (view === 'planning') void fetch('/api/copilot/models', { signal }).then(async response => {
      if (!response.ok) return
      const catalog = await response.json() as { models: { id: string; name: string; policy?: string }[] }
      if (!signal.aborted && Array.isArray(catalog.models)) setModels([{ value: 'auto', label: 'Auto' }, ...catalog.models.filter(item => item.id !== 'auto' && !['disabled', 'unconfigured'].includes(item.policy || '')).map(item => ({ value: item.id, label: item.name }))])
    }).catch(() => {})
  })
  React.useEffect(() => { loadInitial() }, [])
  const pollRecord = React.useEffectEvent(async () => {
    try { await refreshRecord() }
    catch (caught) {
      if (view === 'planning' || caught instanceof ApiError && [401, 403].includes(caught.status)) failure(caught)
    }
  })
  const shouldPoll = active(record) || preparationPending || !!run?.browserSessionOpen
  React.useEffect(() => {
    if (!shouldPoll) return
    let cancelled = false
    let timer: number
    const poll = async () => {
      try { await pollRecord() }
      finally { if (!cancelled && !signal.aborted) timer = window.setTimeout(() => void poll(), 2000) }
    }
    timer = window.setTimeout(() => void poll(), 2000)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [shouldPoll, signal])
  React.useEffect(() => {
    if (!preparationPending) return
    const timer = window.setTimeout(() => setPreparationRequest(previous => previous && { ...previous, expired: true }), 30_000)
    return () => window.clearTimeout(timer)
  }, [preparationPending, preparationRequest])
  const packageFailure = React.useEffectEvent(failure)
  React.useEffect(() => {
    const target = packageTarget
    if (!target) return
    const request = new AbortController()
    const abort = () => request.abort()
    signal.addEventListener('abort', abort)
    void api<CasePackage>(`/packages/${encodeURIComponent(target)}`, request.signal).then(value => {
      if (value.id !== target) throw new Error('用例包与当前选择不匹配')
      if (!request.signal.aborted) {
        setLoadedPackage(value)
        if (value.scope) setExecution(previous => ({ ...previous, scope: { mode: 'custom', caseIds: [...value.scope!.caseIds], reason: value.scope!.reason } }))
      }
    }).catch(caught => { if (!request.signal.aborted) packageFailure(caught) })
    return () => { request.abort(); signal.removeEventListener('abort', abort) }
  }, [packageTarget, signal])
  async function download(path: string, name: string) {
    const value = await api<unknown>(path, signal)
    if (signal.aborted) return
    const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }))
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); URL.revokeObjectURL(url)
  }
  function packageExecution(value: CasePackage) {
    const query = new URLSearchParams({ view: 'execution', package: value.id })
    navigate(`/execution?${query}`)
  }
  async function upload(files: FileList | null, kind: TestingSource['kind']) {
    if (!files?.length) return
    const data = new FormData(); data.append('kind', kind)
    Array.from(files).forEach(file => data.append('files', file))
    const response = await fetch('/api/testing/sources', { method: 'POST', body: data, signal })
    const value = await response.json()
    if (!response.ok) throw new ApiError(value.error || `上传失败 (${response.status})`, response.status)
    if (!Array.isArray(value)) throw new Error('上传接口未返回来源清单')
    if (!signal.aborted) setPlanning(previous => ({ ...previous, sources: [...previous.sources, ...value as TestingSource[]] }))
  }
  const history = view === 'planning' ? projects.map(item => ({ id: item.id, title: item.input.title, status: item.status, updatedAt: item.updatedAt })) : runs.map(item => ({ id: item.id, title: item.input.title, status: item.status, updatedAt: item.updatedAt }))
  const filteredHistory = history.filter(item => {
    if (historyStatus !== 'all' && item.status !== historyStatus) return false
    const keyword = search.trim().toLowerCase()
    return !keyword || item.title.toLowerCase().includes(keyword) || item.id.toLowerCase().includes(keyword)
  })
  const statusFilterOptions = view === 'planning'
    ? [{ value: 'all', label: '全部状态' }, { value: 'draft', label: '草稿' }, { value: 'running', label: '进行中' }, { value: 'needs_input', label: '等待确认' }, { value: 'completed', label: '规划完成' }, { value: 'failed', label: '失败' }, { value: 'cancelled', label: '已取消' }]
    : [{ value: 'all', label: '全部状态' }, { value: 'draft', label: '草稿' }, { value: 'preparing', label: '准备中' }, { value: 'ready', label: '已就绪' }, { value: 'running', label: '进行中' }, { value: 'passed', label: '通过' }, { value: 'incomplete', label: '未完成' }, { value: 'blocked', label: '受阻' }, { value: 'failed', label: '失败' }]
  const projectPackages = packages.filter(item => !project || item.projectId === project.id)
  const scope = selectedPackage?.scope ? { mode: 'custom' as const, caseIds: selectedPackage.scope.caseIds, reason: selectedPackage.scope.reason } : execution.scope
  const running = active(record)
  return <div className="workbench-shell testing-shell">
    <RecordSidebar
      ariaLabel="历史记录"
      heading={view === 'planning' ? '规划记录' : '执行批次'}
      count={history.length}
      desktopCollapsed={sidebar.desktopCollapsed}
      mobileOpen={sidebar.mobileOpen}
      onCloseMobile={sidebar.closeMobile}
      triggerRef={sidebar.triggerRef}
      search={search}
      onSearchChange={setSearch}
      searchLabel="搜索历史记录"
      searchPlaceholder={view === 'planning' ? '搜索规划标题或编号…' : '搜索执行标题或编号…'}
      statusFilter={{
        label: view === 'planning' ? '规划状态筛选' : '执行状态筛选',
        value: historyStatus,
        options: statusFilterOptions,
        onChange: setHistoryStatus,
      }}
      emptyText={history.length ? '没有匹配的记录' : '暂无记录'}
      hasItems={filteredHistory.length > 0}
    >
      {filteredHistory.map(item => <a key={item.id} className="record-card" href={`?view=${view}&${view}=${encodeURIComponent(item.id)}`} aria-current={id === item.id ? 'page' : undefined} onClick={event => { event.preventDefault(); testingNavigate(view, item.id) }}>
        <span className="record-card-dot" data-tone={testingTone(item.status)} aria-hidden="true" />
        <span className="record-card-body">
          <span className="record-card-top"><strong>{item.title}</strong><span className="record-card-id">#{item.id.slice(0, 6)}</span></span>
          <span className="record-card-meta">{label(item.status)} · {formatTestingTime(item.updatedAt).slice(0, 11)}</span>
        </span>
      </a>)}
    </RecordSidebar>
    <div className="workbench-main">
      <WorkbenchHeader
        className="testing-topbar"
        moduleName={view === 'planning' ? '用例规划' : '用例执行'}
        moduleHref={view === 'planning' ? '/planning' : '/execution'}
        onFollowHref={(event) => { event.preventDefault(); testingNavigate(view) }}
        currentTitle={record ? record.input.title : view === 'planning' ? '新建规划' : '新建执行'}
        sidebarOpen={sidebar.isOpen}
        onToggleSidebar={sidebar.toggleSidebar}
        sidebarToggleRef={sidebar.triggerRef}
        sidebarCount={history.length}
        relations={run?.input.caseSetId ? <span className="workbench-relation-pill"><Package size={13} aria-hidden="true" /><span>用例包 {run.input.caseSetId}</span></span> : undefined}
        onError={setError}
      />
      <main className="testing-workspace" aria-busy={busy || loading}>
        <div className="testing-heading">
          <h1 ref={heading} tabIndex={-1}>{view === 'planning' ? '用例规划' : '用例执行'}</h1>
          <button onClick={() => testingNavigate(view)}><Plus size={16} />{view === 'planning' ? '新建规划' : '新建执行'}</button>
          <button title="刷新" aria-label="刷新" disabled={busy} onClick={() => void action(async () => { await lists(); await refreshRecord() })}><RefreshCw size={16} /></button>
        </div>
        {error && <div role="alert" className="testing-error">{error}{authFailed && <a href="/api/auth/start">登录后重试</a>}</div>}
        {view === 'execution' && (syncError || (waitingForPreparation && preparationRequest.expired)) && <p role="status" className="testing-notice">{syncError ? '无法同步执行状态，当前显示上次保存的记录。' : '已提交准备请求，但尚未同步到新的状态。'} 请先点击「刷新」确认结果。</p>}
        {loading && <p role="status">正在读取…</p>}
        <div className="testing-body">
          {!id && view === 'planning' && <form className="testing-form-card" aria-label="新建规划" onSubmit={event => { event.preventDefault(); void action(async () => { const value = await api<PlanningProject>('/projects', signal, planning); if (!signal.aborted) testingNavigate('planning', value.id) }) }}>
            <fieldset disabled={busy}>
              <legend>新建规划</legend>
              <label>规划标题<input required placeholder="例如：订单筛选与审批流程测试用例规划" value={planning.title} onChange={event => setPlanning({ ...planning, title: event.target.value })} /></label>
              <label htmlFor="planning-requirements">需求正文</label>
              <textarea id="planning-requirements" required={!planning.sources.some(source => source.kind === 'requirements')} rows={7} placeholder="粘贴 PRD 需求正文，或在下方上传需求文档与设计参考…" value={planning.requirements} onChange={event => setPlanning({ ...planning, requirements: event.target.value })} />
              <div className="testing-fields">
                {(['requirements', 'design'] as const).map(kind => <label key={kind}><Upload size={16} />{kind === 'requirements' ? '需求文档' : '设计文件'}<input type="file" multiple onChange={event => { const files = event.target.files; void action(() => upload(files, kind)); event.target.value = '' }} /></label>)}
              </div>
              {planning.sources.length > 0 && <ul className="testing-source-pills">{planning.sources.map(source => <li key={source.id}><span>{source.name} · {source.kind}</span><button type="button" aria-label={`移除 ${source.name}`} onClick={() => setPlanning({ ...planning, sources: planning.sources.filter(item => item.id !== source.id) })}>移除</button></li>)}</ul>}
              <label htmlFor="planning-instruction">规划指令（可选）</label>
              <textarea id="planning-instruction" rows={3} placeholder="补充重点测试模块、异常边界或优先级约束…" value={planning.instruction} onChange={event => setPlanning({ ...planning, instruction: event.target.value })} />
              <FilterSelect label="规划模型" value={planning.modelId} options={models} onChange={modelId => setPlanning({ ...planning, modelId })} />
              <div className="testing-fields">
                <label>参考仓库（可选）<input placeholder="https://github.com/team/repo" value={planning.referenceRepository} onChange={event => setPlanning({ ...planning, referenceRepository: event.target.value })} /></label>
                <label>参考分支（可选）<input placeholder="默认分支" value={planning.referenceBranch} onChange={event => setPlanning({ ...planning, referenceBranch: event.target.value })} /></label>
              </div>
              <button type="submit" disabled={!planning.requirements.trim() && !planning.sources.some(source => source.kind === 'requirements')}><Save size={16} />创建规划</button>
            </fieldset>
          </form>}
          {project && <section className="testing-detail-card" aria-label="规划详情">
            <div className="testing-detail-header">
              <h2>{project.input.title}</h2>
              <p role="status" className="testing-status-pill" data-tone={testingTone(project.status)}>{label(project.status)}</p>
            </div>
            <div className="testing-actions">
              {!!project.draft?.baseline.length && <button disabled={busy || running || !!project.question || project.draft.repairFlow?.phase === 'blocked'} onClick={() => void action(async () => { setError(''); await api(`/projects/${encodeURIComponent(id)}/continue`, signal, { version: project.version }); await refreshRecord() })}><Play size={16} />{project.draft.repairFlow || project.draft.assessment || project.draft.reviewBatches?.length ? '继续修复并审查' : '继续生成并审查'}</button>}
              <button disabled={busy || running || project.status === 'needs_input' && !!project.question} onClick={() => void action(async () => { await api(`/projects/${encodeURIComponent(id)}/generate`, signal, {}); await refreshRecord() })}><Play size={16} />{project.draft ? '重新生成新草稿' : '生成用例'}</button>
              {!!project.draft?.cases.length && <>
                <button type="button" title="复审改动、未解决和受影响的用例" disabled={busy || running || !!project.question} onClick={() => reviewDraft({ version: project.version })}><RefreshCw size={16} aria-hidden="true" />增量复审</button>
                <button type="button" title="重新审查全部用例，不沿用旧通过结论" disabled={busy || running || !!project.question} onClick={() => reviewDraft({ version: project.version, fullAudit: true })}><ListChecks size={16} aria-hidden="true" />全量复审</button>
              </>}
              <button disabled={busy || running || project.status !== 'completed' || project.draft?.assessment?.status !== 'qualified'} onClick={() => void action(async () => { const value = await api<CasePackage>(`/projects/${encodeURIComponent(id)}/publish`, signal, {}); await lists(); setPackageId(value.id); if (planningView !== 'all' && planningView !== 'packages') setPlanningView('packages'); await refreshRecord() })}><Save size={16} />发布用例包</button>
              {running && <button disabled={busy} onClick={() => void action(async () => { await api(`/projects/${encodeURIComponent(id)}/cancel`, signal, {}); await refreshRecord() })}><Square size={16} />取消规划</button>}
            </div>
            <PlanningProgress project={project} syncError={syncError} />
            <PlanningQuestion key={project.question?.id || project.id} project={project} busy={busy} onAnswer={answer => action(async () => {
              setError('')
              setAuthFailed(false)
              await api(`/projects/${encodeURIComponent(id)}/answer`, signal, { questionId: project.question?.id, version: project.version, answer })
              await refreshRecord()
              await lists()
            })} />
            <div className="workbench-view-bar" role="group" aria-label="规划工作视图">
              <div className="workbench-view-pills">
                <button type="button" className="workbench-view-pill" aria-pressed={planningView === 'all'} onClick={() => setPlanningView('all')}><Layers size={14} aria-hidden="true" /><span>全部视图</span></button>
                <button type="button" className="workbench-view-pill" aria-pressed={planningView === 'cases'} onClick={() => setPlanningView('cases')}><ClipboardList size={14} aria-hidden="true" /><span>用例库与审查</span><small>{project.draft?.cases.length || 0}</small></button>
                <button type="button" className="workbench-view-pill" aria-pressed={planningView === 'context'} onClick={() => setPlanningView('context')}><ShieldCheck size={14} aria-hidden="true" /><span>需求基线与问答</span><small>{project.draft?.baseline.length || 0}</small></button>
                <button type="button" className="workbench-view-pill" aria-pressed={planningView === 'packages'} onClick={() => setPlanningView('packages')}><Package size={14} aria-hidden="true" /><span>用例包版本</span><small>{projectPackages.length}</small></button>
              </div>
            </div>
            {(planningView === 'all' || planningView === 'context') && <div className="planning-context-drawers">
              {!!project.clarifications?.length && <details className="planning-answers" open={planningView === 'context' || undefined}><summary>已确认问题 · {project.clarifications.length} 项</summary><ol>{project.clarifications.map(item => <li key={item.question.id}><strong>{item.question.text}</strong><p>{item.answer}</p></li>)}</ol></details>}
              <details open={planningView === 'context' || undefined}><summary>需求与来源</summary><p>{project.input.requirements}</p><p>{project.input.instruction}</p><ul>{project.input.sources.map(source => <li key={source.id}>{source.name}</li>)}</ul></details>
              <details className="planning-baseline" open={planningView === 'context' || undefined}><summary>需求基线 · {project.draft?.baseline.length || 0} 项</summary><ul>{project.draft?.baseline.map(item => <li key={item.id}>{item.id} · {item.criterion} · {item.required ? '必验' : '补充'}</li>)}</ul></details>
            </div>}
            {(planningView === 'all' || planningView === 'cases') && <PlanningCases key={`cases:${project.id}`} project={project} busy={busy} onReview={reviewDraft}
              onEdit={(caseId, caseDefinition, version) => caseAction(async () => { await api<PlanningProject>(`/projects/${encodeURIComponent(id)}/cases/${encodeURIComponent(caseId)}`, signal, { version, caseDefinition }) })}
              onOptimize={({ version, caseIds, reason, regenerate }) => caseAction(async () => { await api(`/projects/${encodeURIComponent(id)}/optimize`, signal, { version, caseIds, reason, regenerate }) })}
              onProceed={async selectedScope => {
                if (busy) throw new Error('另一个操作正在提交，请稍后重试')
                setBusy(true); setError('')
                try {
                  const value = await api<CasePackage>(`/projects/${encodeURIComponent(id)}/publish-scope`, signal, { version: project.version, ...selectedScope })
                  if (!signal.aborted) packageExecution(value)
                } catch (caught) { failure(caught); throw caught }
                finally { if (!signal.aborted) setBusy(false) }
              }} />}
          </section>}
          {!id && view === 'execution' && <form className="testing-form-card" aria-label="新建执行" onSubmit={event => { event.preventDefault(); void action(async () => {
            const input: ExecutionInput = browserMode ? { targetMode: 'browser', title: execution.title, scope, caseSetId: packageId, browserEnvironmentId } : { ...execution, scope, caseSetId: packageId }
            const value = await api<ExecutionRun>('/executions', signal, input)
            if (!signal.aborted) testingNavigate('execution', value.id)
          }) }}>
            <fieldset disabled={busy}><legend>新建执行</legend>
              <FilterSelect label="执行用例包" value={packageId} options={[{ value: '', label: '选择用例包' }, ...packages.map(item => ({ value: item.id, label: `${item.projectId} · v${item.revision} · ${item.id}` }))]} onChange={value => { setPackageId(value); setExecution({ ...execution, scope: { mode: 'default', caseIds: [], reason: '' } }) }} />
              <label>执行标题<input required placeholder="例如：订单模块回归批次 #1" value={execution.title} onChange={event => setExecution({ ...execution, title: event.target.value })} /></label>
              <fieldset><legend>执行方式</legend>
                <label className="testing-check"><input type="radio" name="execution-target" checked={browserMode} onChange={() => setTargetChoice('browser')} />按测试环境执行</label>
                <label className="testing-check"><input type="radio" name="execution-target" checked={!browserMode} onChange={() => { setTargetChoice('repository'); setManagingBrowserEnvs(false) }} />按代码仓库执行</label>
              </fieldset>
              {browserMode ? <>
                <p className="testing-binding-lead">使用已配置的测试环境，在本机测试浏览器手动登录。批次创建后可选读前端源码生成用例候选；不重新部署，也不校验部署版本。</p>
                {browserEnvironments.length > 0 && <div className="browser-env-picker">
                  <FilterSelect label="测试环境" value={browserEnvironmentId} options={[{ value: '', label: '选择测试环境' }, ...browserEnvironments.map(entry => ({ value: entry.id, label: entry.name, description: entry.allowCrossOrigin ? `${entry.origin} · 已允许访问非同源域名` : entry.origin }))]} onChange={setBrowserEnvironmentId} />
                  <button ref={manageEnvTrigger} type="button" className="browser-env-manage-btn" aria-expanded={managingBrowserEnvs} onClick={() => setManagingBrowserEnvs(open => !open)}><Settings2 size={16} aria-hidden="true" />{managingBrowserEnvs ? '收起环境管理' : '管理测试环境'}</button>
                </div>}
                {browserEnvironments.some(entry => entry.id === browserEnvironmentId && entry.allowCrossOrigin) &&
                  <p className="testing-notice">所选环境已允许访问非同源域名。请在测试浏览器中核对登录页地址后再输入账号。</p>}
                {browserEnvironmentLoadError ? <div role="alert" className="testing-notice browser-env-empty"><p>无法读取测试环境清单。请重试读取，或直接新增测试环境。</p><div className="testing-actions"><button type="button" onClick={() => void reloadBrowserEnvironments()}><RefreshCw size={15} aria-hidden="true" />重试读取</button><button ref={manageEnvTrigger} type="button" aria-expanded={managingBrowserEnvs} onClick={() => setManagingBrowserEnvs(open => !open)}><Plus size={15} aria-hidden="true" />{managingBrowserEnvs ? '收起环境管理' : '新增测试环境'}</button></div></div>
                  : !browserEnvironments.length && <div className="testing-notice browser-env-empty"><p>当前账号还没有配置测试环境。点击「新增测试环境」填写登录页、受保护业务页和登录成功标记后即可选择使用；账号密码只在测试浏览器登录页手动输入。</p><div className="testing-actions"><button ref={manageEnvTrigger} type="button" className="testing-primary-btn" aria-expanded={managingBrowserEnvs} onClick={() => setManagingBrowserEnvs(open => !open)}><Plus size={15} aria-hidden="true" />{managingBrowserEnvs ? '收起环境管理' : '新增测试环境'}</button></div></div>}
              </> : <>
              <div className="testing-fields"><label>目标仓库<input required placeholder="https://github.com/team/repo" value={execution.repository} onChange={event => setExecution({ ...execution, repository: event.target.value })} /></label><label>执行分支（可选）<input placeholder="默认分支" value={execution.branch} onChange={event => setExecution({ ...execution, branch: event.target.value })} /></label></div>
              <FilterSelect label="运行环境" value={execution.environmentId || (localPreview ? ':local' : ':none')} options={[{ value: ':none', label: '无需部署环境' }, { value: ':local', label: '本机调试' }, ...environments.map(entry => ({ value: entry.id, label: entry.name }))]} onChange={value => {
                setLocalPreview(value === ':local')
                setExecution(previous => ({ ...previous, environmentId: value.startsWith(':') ? undefined : value, companionCommits: undefined, previewUrl: '' }))
              }} />
              {environmentLoadError && <p role="alert">无法读取 QA 环境清单。请刷新后重试，或为无需部署的用例创建批次。</p>}
              {localPreview && <label>本机调试地址<input required type="url" placeholder="http://127.0.0.1:5173" value={execution.previewUrl} onChange={event => setExecution({ ...execution, previewUrl: event.target.value })} /></label>}
              {chosenEnvironment && <>
                <label>目标 Git 提交（可选）<input pattern="[a-fA-F0-9]{40}" value={execution.commit || ''} onChange={event => setExecution({ ...execution, commit: event.target.value })} /></label>
                <p className="testing-notice">未指定主提交时，将使用准备工作区时实际签出的提交核对部署。</p>
                {chosenEnvironment.components.slice(1).map(component => <label key={component}>{component} 送测提交<input required pattern="[a-fA-F0-9]{40}" value={execution.companionCommits?.[component] || ''} onChange={event => setExecution({ ...execution, companionCommits: { ...execution.companionCommits, [component]: event.target.value } })} /></label>)}
              </>}
              </>}
              {selectedPackage?.scope && <p role="status">已审查范围包 · {selectedPackage.scope.caseIds.length} 条 · {selectedPackage.scope.reason}</p>}
              <fieldset disabled={!!selectedPackage?.scope}><legend>执行范围</legend>
                <label className="testing-check"><input type="radio" name="scope" checked={scope.mode === 'default'} onChange={() => setExecution({ ...execution, scope: { mode: 'default', caseIds: [], reason: '' } })} />默认质量门禁</label>
                <label className="testing-check"><input type="radio" name="scope" checked={scope.mode === 'custom'} onChange={() => setExecution({ ...execution, scope: { mode: 'custom', caseIds: [], reason: '' } })} />自定义范围</label>
                {scope.mode === 'custom' && <>{selectedPackage?.cases.map(item => <label className="testing-check" key={item.id}><input type="checkbox" checked={scope.caseIds.includes(item.id)} onChange={event => setExecution({ ...execution, scope: { ...scope, caseIds: event.target.checked ? [...scope.caseIds, item.id] : scope.caseIds.filter(value => value !== item.id) } })} />{item.id} · {item.title}</label>)}<label>范围调整理由<textarea required value={scope.reason} onChange={event => setExecution({ ...execution, scope: { ...scope, reason: event.target.value } })} /></label></>}
              </fieldset>
              <button disabled={!packageId || !selectedPackage || browserMode && !browserEnvironments.some(entry => entry.id === browserEnvironmentId) || scope.mode === 'custom' && (!scope.caseIds.length || !scope.reason.trim())}><Plus size={16} />创建执行</button>
            </fieldset>
          </form>}
          {!id && view === 'execution' && browserMode && managingBrowserEnvs && (
            <BrowserEnvironmentManager
              environments={browserEnvironments}
              selectedId={browserEnvironmentId}
              busy={busy}
              onSelect={envId => setBrowserEnvironmentId(envId)}
              onCreate={createBrowserEnvironment}
              onUpdate={updateBrowserEnvironment}
              onDelete={deleteBrowserEnvironment}
              onClose={() => { setManagingBrowserEnvs(false); requestAnimationFrame(() => manageEnvTrigger.current?.focus()) }}
            />
          )}
          {run && (run.input.targetMode === 'browser'
            ? <BrowserExecutionDetail key={run.id} run={run} casePackage={runPackage} busy={busy} mutate={(operation, body) => mutateBrowser(run, operation, body)} download={() => void action(() => download(`/executions/${encodeURIComponent(run.id)}/report`, `execution-${run.id}.json`))} />
            : <ExecutionDetail key={run.id} run={run} selectedPackage={runPackage} busy={busy} preparationPending={preparationPending} prepareCode={() => prepareCode(run)} signal={signal} action={action} refreshRecord={refreshRecord} download={download} />)}
          {project ? (planningView === 'all' && <PlanningActivity project={project} />) : record && <section className="testing-log-card" aria-label="进度记录">
            <details open={!(showPreparationBlocker || preparationPending) && (!!record.error || record.events.length <= 8)}>
              <summary><strong>进度记录 · {record.events.length} 条</strong></summary>
              {record.error && !showPreparationBlocker && !preparationPending && <p role="alert">{record.error}</p>}
              <ol className="testing-event-timeline">{record.events.map((event, index) => <li key={index}><time dateTime={event.at}>{formatTestingTime(event.at)}</time><span className="testing-event-kind">{event.kind}</span><span>{event.text}</span></li>)}</ol>
            </details>
          </section>}
          {(view === 'execution' || (project && (planningView === 'all' || planningView === 'packages'))) && <section className="testing-packages-card" aria-label="用例包版本">
            <div className="testing-heading"><h2>用例包版本</h2><label className="testing-import"><Upload size={16} />导入 JSON<input type="file" accept="application/json,.json" disabled={busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void action(async () => { const value: unknown = JSON.parse(await file.text()); const imported = await api<CasePackage>('/packages/import', signal, { package: value }); await lists(); setPackageId(imported.id) }) }} /></label></div>
            {projectPackages.length === 0 ? <p className="testing-empty-note">当前暂无已发布的不可变用例包。</p> : <div className="testing-package-list">{projectPackages.map(item => <button key={item.id} disabled={busy} aria-pressed={packageId === item.id} onClick={() => setPackageId(item.id)}><Package size={14} aria-hidden="true" /><span>{item.projectId} · v{item.revision} · {item.cases.length} 条</span></button>)}</div>}
            {selectedPackage && <section className="testing-package-inspector" aria-label="不可变用例包">
              <div className="testing-detail-header">
                <div><h3>{selectedPackage.id} · v{selectedPackage.revision}</h3><p className="testing-repo-meta">{formatTestingTime(selectedPackage.createdAt)} · 规则 {selectedPackage.rulesVersion}</p></div>
                <div className="testing-actions"><button disabled={busy} onClick={() => void action(() => download(`/packages/${encodeURIComponent(selectedPackage.id)}/export`, `package-${selectedPackage.id}.json`))}><Download size={16} />导出用例包</button><button className="testing-primary-btn" onClick={() => packageExecution(selectedPackage)}><Play size={16} />从此版本创建执行</button></div>
              </div>
              <Assessment value={selectedPackage.assessment} title="用例包设计审查" />
              <TestingCases cases={selectedPackage.cases} assessment={selectedPackage.assessment} />
            </section>}
          </section>}
        </div>
      </main>
    </div>
  </div>
}