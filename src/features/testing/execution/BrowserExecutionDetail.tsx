import * as React from 'react'
import { Check, ClipboardCheck, Download, LogIn, Monitor, Play, Plus, Square, X } from 'lucide-react'
import { FilterSelect } from '../../../components/FilterSelect'
import type { CaseDefinition, CasePackage, ExecutionRunDetail } from '../../../../shared/testing'
import { buildAssertionManifest } from '../../../../shared/test-execution'
import { browserAssertionKinds, browserBlockReasons, browserPlanLimits, browserTargetKinds, type BrowserAssertionKind, type BrowserBlockReason, type BrowserCaseCode, type BrowserCasePlan, type BrowserMarkerOutcome, type BrowserSourceCandidate, type BrowserSourceIssue, type BrowserStaticIssue, type BrowserTarget, type BrowserTargetKind } from '../../../../shared/testing-browser'
import { BrowserSourceSetup } from './BrowserSourceSetup'

const targetLabels: Record<BrowserTargetKind, string> = { text: '可见文字', button: '按钮', link: '链接', menuitem: '菜单项', heading: '标题', label: '字段标签' }
const checkLabels: Record<BrowserAssertionKind, string> = { visible: '控件可见', hidden: '控件不可见', contains: '包含预期文字', enabled: '控件可用', disabled: '控件禁用' }
const blockLabels: Record<BrowserBlockReason, string> = { role: '缺少所需账号角色', data: '缺少测试数据', unsupported: '当前页面执行模式不支持' }
const sourceIssueLabels: Record<BrowserSourceIssue, string> = {
  unsupported_case: '此用例不是受支持的页面功能用例，或没有可绑定的原始断言。',
  unsupported_step: '该步骤无法转换为受支持的页面操作。',
  unsupported_assertion: '不能用现有页面断言完整表达此预期。',
  missing_target: '在所选前端源码中找不到名称一致的控件。请核对目录、用例描述或动态文案。',
  ambiguous_target: '源码中存在同名控件。可缩小到对应前端模块目录后重新生成。',
  missing_data: '缺少明确的测试样本，生成不会猜测输入值。',
  unverified_path: '不能从源码或环境配置确认业务起始路径。',
  invalid_plan: '生成的步骤不符合测试环境的执行限制。',
}
const messages: Record<BrowserCaseCode, string> = {
  ready: '同一个测试浏览器已通过登录检查。',
  login_required: '尚未确认登录或会话已过期。请在测试浏览器登录后，点击「已登录，检查」。',
  login_unverified: '尚未核验登录。请确认测试浏览器已打开登记的业务页，并核对登录成功标记。',
  session_closed: '测试浏览器会话已关闭。请重新打开并登录。',
  browser_unavailable: '无法打开测试浏览器。请检查 API 是否运行在本机交互桌面，以及 Chrome 是否已安装。',
  environment_changed: '此批次绑定的测试环境已变更或不再可用。请使用同一用例包新建批次。',
  origin_blocked: '此批次未开启跨域访问，跨站跳转已拦截。',
  outside_environment: '测试浏览器跳到了其他站点，尚未验证登记的业务页。请在确认可信的登录页完成登录，返回测试站点后点击「已登录，检查」。',
  static_resources_blocked: '测试浏览器未能加载跨域脚本或样式，页面可能空白或不完整。',
  unreachable: '未能打开测试业务页。请检查地址、网络或证书。',
  access_denied: '测试账号无法访问该页面。请核对账号角色或前置权限。',
  verified: '所有绑定断言已通过。',
  assertion_failed: '至少一条实际页面断言不符合预期。',
  action_failed: '页面操作未完成，缺少继续判断的证据。请核对控件名称和前置数据。',
  target_ambiguous: '同名控件不止一个，无法可靠识别操作或断言目标。',
  protected_control: '该控件不允许自动操作，请不要绑定登录、凭证或文件字段。',
}
const markerMessages: Record<BrowserMarkerOutcome, string> = {
  exact_match: messages.ready,
  visible_text_match: '已核验登录：控件类型不匹配，但登记业务页有唯一可见的同名标记文字。',
  not_found: '未找到与登记名称完全匹配的元素。请核对业务页上仅登录后才显示的完整文字。',
  not_visible: '已找到同名元素，但标记不可见。请确认菜单已展开，或改用始终可见的业务页标记。',
  ambiguous: '业务页有多个可见的同名标记，无法唯一确认。请选择能区分它们的控件类型，或使用唯一可见的业务页文字。',
  different_page: '浏览器没有停在登记的业务页。请核对实际打开的地址与「登录后业务页地址」。',
  inspection_failed: '未能读取业务页内容。请确认测试浏览器中的页面加载完成后重试。',
}
const caseLabels = { pending: '未执行', passed: '通过', failed: '失败', incomplete: '未完成', blocked: '受阻', skipped: '未选中', cancelled: '已取消' } as const
const finalLabels = { ...caseLabels, interrupted: '已中断', draft: '草稿', preparing: '准备中', running: '进行中', ready: '已就绪' }
const targetOptions = browserTargetKinds.map(value => ({ value, label: targetLabels[value] }))
const emptyTarget = (): BrowserTarget => ({ kind: 'text', name: '' })
type DraftAction = { key: number; kind: 'click' | 'fill'; target: BrowserTarget; value: string }
type DraftAssertion = { id: string; kind: BrowserAssertionKind; target: BrowserTarget; expected: string }
type BrowserMutation = (operation: string, body: unknown) => Promise<boolean>
type Item = ExecutionRunDetail['cases'][number]

const staticIssueLabels: Record<BrowserStaticIssue['kind'], string> = {
  unlisted: '未登记到静态资源白名单',
  redirect: '资源重定向被拦截，请使用可直接访问的资源地址',
  load_failed: '已登记但加载失败，请检查网络、证书、资源类型或跨域响应头',
}

function StaticResourceIssues({ issues }: { issues?: BrowserStaticIssue[] }) {
  if (!issues?.length) return null
  return <ul className="browser-static-issues" aria-label="静态资源加载问题">{issues.map(({ origin, kind }) => <li key={`${kind}:${origin}`}><code>{origin}</code> · {staticIssueLabels[kind]}</li>)}</ul>
}

function TargetField({ label, target, fixedLabel, onChange }: { label: string; target: BrowserTarget; fixedLabel?: boolean; onChange: (value: BrowserTarget) => void }) {
  return <div className="testing-fields browser-binding-target">
    {!fixedLabel && <FilterSelect label={`${label}类型`} value={target.kind} options={targetOptions} onChange={kind => onChange({ ...target, kind: kind as BrowserTargetKind })} />}
    <label>{fixedLabel ? '字段标签' : '控件名称'}<input required maxLength={browserPlanLimits.target} value={target.name} placeholder="输入页面显示的完整名称" onChange={event => onChange({ ...target, name: event.target.value })} /></label>
  </div>
}

function BrowserSourcePreview({ candidate, definition }: {
  candidate: Extract<BrowserSourceCandidate, { plan: BrowserCasePlan }>; definition?: CaseDefinition
}) {
  const { plan, evidence } = candidate
  const showTarget = (target: BrowserTarget) => `${targetLabels[target.kind]}「${target.name}」`
  return <details className="browser-source-details">
    <summary>查看候选步骤和原用例</summary>
    {definition && <dl className="browser-case-definition">
      <dt>前置条件</dt><dd>{definition.preconditions || '未提供'}</dd>
      <dt>原用例步骤</dt><dd>{definition.steps}</dd><dt>原预期</dt><dd>{definition.expected}</dd>
      <dt>清理</dt><dd>{definition.cleanup || '未提供'}</dd>
    </dl>}
    <p>起始页：{plan.path ? <code>{plan.path}</code> : '登记的业务页'}</p>
    {plan.actions.length > 0 ? <ol aria-label="候选页面操作">{plan.actions.map((action, index) => <li key={index}>
      {action.kind === 'click' ? `点击${showTarget(action.target)}` : `填写${showTarget(action.target)}：${action.value ? `「${action.value}」` : '清空'}`}
    </li>)}</ol> : <p>没有页面操作，仅检查断言。</p>}
    <ul aria-label="候选页面断言">{plan.assertions.map((assertion, index) => <li key={assertion.id}>
      <code>{assertion.id}</code>{definition?.assertions?.[index] && ` · ${definition.assertions[index]}`}<br />
      {checkLabels[assertion.kind]}：{showTarget(assertion.target)}{assertion.kind === 'contains' && ` · 「${assertion.expected}」`}
    </li>)}</ul>
    <p className="testing-repo-meta">定位依据：{evidence.map(({ file, line }, index) => <React.Fragment key={`${file}:${line}`}>{index > 0 && '、'}<code>{file}:{line}</code></React.Fragment>)}</p>
  </details>
}

function BrowserBindingForm({ item, definition, version, busy, onClose, save }: {
  item: Item; definition: CaseDefinition; version: number; busy: boolean; onClose: () => void; save: (body: unknown) => Promise<void>
}) {
  const manifest = buildAssertionManifest({ ...definition, status: 'pending' })
  const binding = item.browserBinding ?? (item.browserCandidate && 'plan' in item.browserCandidate ? item.browserCandidate.plan : undefined)
  const nextKey = React.useRef(binding?.actions.length ?? 0)
  const [disposition, setDisposition] = React.useState<'configure' | 'blocked'>(item.browserBlockReason ? 'blocked' : 'configure')
  const [blocked, setBlocked] = React.useState<BrowserBlockReason | ''>(item.browserBlockReason ?? '')
  const [path, setPath] = React.useState(binding?.path ?? '')
  const [actions, setActions] = React.useState<DraftAction[]>(() => binding?.actions.map((entry, index) => ({ ...entry, key: index, value: entry.kind === 'fill' ? entry.value : '' })) ?? [])
  const [assertions, setAssertions] = React.useState<DraftAssertion[]>(() => manifest.assertions.map(({ id }, index) => {
    const saved = binding?.assertions[index]
    return { id, kind: saved?.kind ?? 'visible', target: saved?.target ?? emptyTarget(), expected: saved?.kind === 'contains' ? saved.expected : '' }
  }))
  const [confirmed, setConfirmed] = React.useState(false)
  const [reviewVersion] = React.useState(version)
  const updateAction = (key: number, patch: Partial<DraftAction>) => { setConfirmed(false); setActions(rows => rows.map(row => row.key === key ? { ...row, ...patch } : row)) }
  const updateAssertion = (id: string, patch: Partial<DraftAssertion>) => { setConfirmed(false); setAssertions(rows => rows.map(row => row.id === id ? { ...row, ...patch } : row)) }
  const complete = disposition === 'blocked' ? !!blocked : assertions.length > 0 && actions.every(row => !!row.target.name.trim())
    && assertions.every(row => !!row.target.name.trim() && (row.kind !== 'contains' || !!row.expected.trim()))

  return <form className="testing-binding browser-binding" aria-label={`配置页面用例 ${item.caseId}`} onSubmit={event => {
    event.preventDefault()
    if (busy || !confirmed || !complete || version !== reviewVersion) return
    if (disposition === 'blocked') { void save({ version: reviewVersion, confirm: true, blocked }); return }
    const plan: BrowserCasePlan = {
      path: path.trim(),
      actions: actions.map(row => row.kind === 'fill'
        ? { kind: 'fill', target: { kind: 'label', name: row.target.name.trim() }, value: row.value }
        : { kind: 'click', target: { ...row.target, name: row.target.name.trim() } }),
      assertions: assertions.map(({ id, kind, expected, target }) => ({ id, target: { ...target, name: target.name.trim() }, ...(kind === 'contains' ? { kind, expected: expected.trim() } : { kind }) })),
    }
    void save({ version: reviewVersion, confirm: true, plan })
  }}>
    <fieldset disabled={busy}>
      <legend>页面绑定 · {item.caseId}</legend>
      <dl className="browser-case-definition"><dt>前置条件</dt><dd>{definition.preconditions || '未提供'}</dd><dt>原用例步骤</dt><dd>{definition.steps}</dd><dt>预期</dt><dd>{definition.expected}</dd><dt>清理</dt><dd>{definition.cleanup || '未提供'}</dd></dl>
      <FilterSelect label="用例处理方式" value={disposition} options={[{ value: 'configure', label: '配置页面操作和断言' }, { value: 'blocked', label: '标为受阻，不运行' }]} onChange={value => { setConfirmed(false); setDisposition(value === 'blocked' ? 'blocked' : 'configure') }} />
      {disposition === 'blocked' ? <FilterSelect label="受阻原因" value={blocked} options={[{ value: '', label: '选择受阻原因' }, ...browserBlockReasons.map(value => ({ value, label: blockLabels[value] }))]} onChange={value => { setConfirmed(false); setBlocked(value as BrowserBlockReason | '') }} /> : <>
        <label>业务起始路径（可选）<input maxLength={browserPlanLimits.path} placeholder="例如 /orders；留空使用登记业务页" value={path} onChange={event => { setConfirmed(false); setPath(event.target.value) }} /></label>
        <p className="testing-binding-lead">先顺序执行操作，再检查全部断言。控件名称需唯一且完整；只填合成测试样本，勿填账号密码、令牌或真实用户数据。</p>
        {actions.map((row, index) => <fieldset className="browser-binding-row" key={row.key}>
          <legend>操作 {index + 1}</legend>
          <FilterSelect label={`操作 ${index + 1} 的方式`} value={row.kind} options={[{ value: 'click', label: '点击控件' }, { value: 'fill', label: '填写测试文本' }]} onChange={kind => updateAction(row.key, { kind: kind === 'fill' ? 'fill' : 'click' })} />
          <TargetField label={`操作 ${index + 1} 控件`} fixedLabel={row.kind === 'fill'} target={row.target} onChange={target => updateAction(row.key, { target })} />
          {row.kind === 'fill' && <label>合成测试文本<input maxLength={browserPlanLimits.text} value={row.value} onChange={event => updateAction(row.key, { value: event.target.value })} /></label>}
          <button type="button" onClick={() => { setConfirmed(false); setActions(rows => rows.filter(entry => entry.key !== row.key)) }}>删除操作 {index + 1}</button>
        </fieldset>)}
        <button type="button" disabled={actions.length >= browserPlanLimits.actions} onClick={() => {
          const key = nextKey.current++
          setConfirmed(false); setActions(rows => [...rows, { key, kind: 'click', target: emptyTarget(), value: '' }])
        }}><Plus size={16} aria-hidden="true" />添加操作</button>
        {assertions.map((row, index) => <fieldset className="browser-binding-row" key={row.id}>
          <legend>断言 {index + 1} · {row.id}</legend>
          <p>{manifest.assertions[index].definition}</p>
          <FilterSelect label={`断言 ${index + 1} 的检查方式`} value={row.kind} options={browserAssertionKinds.map(value => ({ value, label: checkLabels[value] }))} onChange={kind => updateAssertion(row.id, { kind: kind as BrowserAssertionKind })} />
          <TargetField label={`断言 ${index + 1} 控件`} target={row.target} onChange={target => updateAssertion(row.id, { target })} />
          {row.kind === 'contains' && <label>预期出现的文字<input required maxLength={browserPlanLimits.text} value={row.expected} onChange={event => updateAssertion(row.id, { expected: event.target.value })} /></label>}
        </fieldset>)}
      </>}
      {version !== reviewVersion && <p role="alert">批次已有新版本，请收起后重新打开表单，按最新记录确认。</p>}
      <label className="testing-check"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />{disposition === 'blocked' ? '我确认此用例本次不执行' : '我已核对操作、测试数据和全部原用例断言'}</label>
      <div className="testing-actions">
        <button type="submit" className="testing-primary-btn" disabled={!confirmed || !complete || version !== reviewVersion}>{disposition === 'blocked' ? '保存受阻原因' : '保存页面绑定'}</button>
        <button type="button" onClick={onClose}>收起</button>
      </div>
    </fieldset>
  </form>
}

export function BrowserExecutionDetail({ run, casePackage, busy, mutate, download }: {
  run: ExecutionRunDetail; casePackage?: CasePackage; busy: boolean; mutate: BrowserMutation; download: () => void
}) {
  const [editing, setEditing] = React.useState('')
  const [pendingAction, setPendingAction] = React.useState('')
  const [sourceReview, setSourceReview] = React.useState({ version: run.version, ids: [] as string[], confirmed: false })
  const running = run.status === 'running'
  const finished = run.phase === 'finished' || run.status === 'interrupted'
  const loggedIn = !!run.browserSessionOpen && run.browserCheck?.code === 'ready'
  const selected = run.cases.filter(item => item.selected)
  const mapped = selected.filter(item => item.browserBinding || item.browserBlockReason || item.browserResult).length
  const remaining = selected.filter(item => item.status === 'pending').length
  const resumed = selected.some(item => item.browserResult)
  const canEdit = loggedIn && !running && !finished
  const canStart = canEdit && run.status === 'ready' && mapped === selected.length && remaining > 0
  const pendingSource = selected.filter(item => item.status === 'pending' && !item.browserBinding && !item.browserBlockReason && !item.browserResult)
  const candidateIds = pendingSource.filter(item => item.browserCandidate && 'plan' in item.browserCandidate).map(item => item.caseId)
  const issueCount = pendingSource.filter(item => item.browserCandidate && 'issue' in item.browserCandidate).length
  const reviewIds = sourceReview.version === run.version ? sourceReview.ids : []
  const setReviewIds = (ids: string[]) => setSourceReview({ version: run.version, ids, confirmed: false })
  const reviewConfirmed = sourceReview.version === run.version && sourceReview.confirmed
  const code = run.browserCheck?.code
  const marker = run.browserCheck?.marker
  const unverified = code === 'login_unverified' && !!run.browserSessionOpen
  const staticFailure = code === 'static_resources_blocked'
  const awaitingReturn = code === 'outside_environment' && !!run.browserSessionOpen
  const loginMessage = !run.browserSessionOpen && (!code || code === 'ready' || code === 'login_required' || code === 'login_unverified' || code === 'outside_environment')
    ? code ? messages.session_closed : '打开测试浏览器，在目标系统自己的登录页手动登录。'
    : marker && (loggedIn || unverified) ? markerMessages[marker] : code ? messages[code] : '请登录测试系统后检查会话。'
  const progress = pendingAction || (finished ? `批次已结束 · ${finalLabels[run.status]}`
    : running ? '正在执行 · 请勿操作测试浏览器' : staticFailure ? '静态资源加载受阻' : awaitingReturn ? '等待返回测试站点'
      : unverified ? '登录待核验' : !loggedIn ? '等待浏览器登录' : canStart ? '可以确认执行'
      : remaining === 0 ? '没有待运行的用例' : candidateIds.length ? '等待审查源码生成的候选' : '等待确认页面绑定')
  const steps = [
    { title: '登录测试环境', note: finished ? '会话已结束' : staticFailure ? '请核对静态资源来源' : awaitingReturn ? '登录后返回登记站点'
      : unverified ? '请核对业务页与标记' : loggedIn ? '已检查业务页' : '在测试浏览器输入凭证', done: loggedIn || finished && resumed, current: !finished && !running && !loggedIn },
    { title: '确认用例', note: `已确认 ${mapped} / ${selected.length} 条`, done: mapped === selected.length, current: canEdit && !canStart },
    { title: '执行并查看证据', note: finished ? '请核对实际断言结果' : `待运行 ${remaining} 条`, done: finished, current: running || canStart },
  ]
  const operate = async (path: string, activity: string, extra?: { confirm: true }) => {
    setPendingAction(activity)
    try { await mutate(path, { version: run.version, ...extra }) }
    finally { setPendingAction('') }
  }
  return <section className="testing-detail-card browser-execution-detail" aria-label="测试环境执行详情">
    <div className="testing-detail-header">
      <div><h2>{run.input.title}</h2><p className="testing-repo-meta">{run.browserEnvironment?.name} · {run.browserEnvironment?.origin}{run.browserEnvironment?.allowCrossOrigin && ' · 已允许访问非同源域名'}</p>
        <p className="testing-repo-meta">用例包 {casePackage ? `v${casePackage.revision} · 设计已审查` : run.input.caseSetId} · 已选 {selected.length} 条</p></div>
      <span className="testing-status-pill" data-tone="warning">测试环境验收 · 版本未核验</span>
    </div>
    <p role="status" className="browser-execution-progress">{progress}</p>
    <ol className="execution-gate-stepper browser-execution-stepper" aria-label="测试环境执行步骤">
      {steps.map((step, index) => <li key={step.title} data-done={step.done || undefined} data-current={step.current || undefined} aria-current={step.current ? 'step' : undefined}>
        <span className="execution-gate-index">{step.done ? <Check size={13} aria-hidden="true" /> : `0${index + 1}`}</span><div><strong>{step.title}</strong><small>{step.note}</small></div>
      </li>)}
    </ol>
    {!running && !finished && <div className="testing-notice browser-login-notice">
      <p role={staticFailure || unverified ? 'alert' : undefined}>{loginMessage}</p>
      {unverified && marker !== 'inspection_failed' &&
        <p>这不表示账号登录失败。如需修改地址或标记，可在「新建执行 → 管理测试环境 → 编辑」调整；系统登记的环境请联系管理员。只有保存了不同的环境配置才需要新建批次。</p>}
      {code === 'origin_blocked' && <p>如果站点依赖可信的跨域登录，可以在「新建执行 → 管理测试环境 → 编辑」开启「允许访问非同源域名」后新建批次；系统登记的环境请联系管理员。</p>}
      {staticFailure && <>
        <StaticResourceIssues issues={run.browserCheck?.staticIssues} />
        {run.browserCheck?.staticIssues?.some(issue => issue.kind === 'unlisted' && issue.origin.startsWith('https://')) &&
          <p>如果未登记的来源确实是该站点依赖的可信 CDN，请在「新建执行 → 管理测试环境 → 编辑」补充「允许的静态资源域名」；系统登记的环境请联系管理员。保存后请关闭旧浏览器，使用同一用例包新建批次。</p>}
        {run.browserCheck?.staticIssues?.some(issue => issue.kind === 'unlisted' && issue.origin.startsWith('http://')) &&
          <p>跨域静态资源只接受 HTTPS。请让站点改用可信 HTTPS 资源地址。</p>}
        {run.browserCheck?.staticIssues?.some(issue => issue.kind === 'load_failed' || issue.kind === 'redirect') &&
          <p>确认资源可直接正常加载后，点击「{run.browserSessionOpen ? '返回登录页' : '打开测试浏览器'}」重试。</p>}
      </>}
      {run.browserEnvironment?.allowCrossOrigin && <p>仅在确认可信的登录页输入凭证。用例操作与断言仍限登记的测试站点，不会在其他站点自动执行。</p>}
      <p>仅在 Runner 打开的本机 Chrome 中登录，不用填到工作台。此流程不录制登录、不保存会话；手动登录不算登录用例通过。</p>
      <div className="testing-actions">
        {!loggedIn && <button type="button" disabled={busy || code === 'environment_changed'} onClick={() => void operate('browser/open', '正在打开测试浏览器…')}><Monitor size={16} aria-hidden="true" />{run.browserSessionOpen ? '返回登录页' : '打开测试浏览器'}</button>}
        {run.browserSessionOpen && !loggedIn && <button type="button" disabled={busy} onClick={() => void operate('browser/check', '正在检查登录会话…')}><LogIn size={16} aria-hidden="true" />已登录，检查</button>}
        {run.browserSessionOpen && <button type="button" disabled={busy} onClick={() => { setEditing(''); void operate('browser/close', '正在关闭测试浏览器…') }}><X size={16} aria-hidden="true" />关闭测试浏览器</button>}
      </div>
    </div>}
    {!running && !finished && pendingSource.length > 0 && code !== 'environment_changed' &&
      <BrowserSourceSetup key={run.browserSource?.generatedAt ?? 'new'} source={run.browserSource} pending={pendingSource.length}
        candidates={candidateIds.length} issues={issueCount} busy={busy} onGenerate={source => {
          setEditing('')
          setPendingAction('正在读取前端源码并生成候选…')
          void mutate('browser/source-plans', { version: run.version, source }).finally(() => setPendingAction(''))
        }} />}
    {resumed && !finished && <p className="testing-notice">已记录的用例不会重跑。若一条用例操作到一半失去会话，请先核对测试数据，再按需为该用例新建批次。</p>}
    {canEdit && remaining === 0 && <p className="testing-notice">没有可启动的用例。可导出当前受阻原因；前置条件满足后，可重审尚未执行的用例。</p>}
    <div className="testing-actions browser-execution-actions">
      {!finished && !running && <button type="button" disabled={busy || !canStart} onClick={() => {
        setEditing(''); void operate('browser/start', '正在提交执行…', { confirm: true })
      }}><Play size={16} aria-hidden="true" />{resumed ? '确认执行剩余用例' : '确认执行已选用例'}</button>}
      {running && <button type="button" disabled={busy} onClick={() => void mutate('cancel', {})}><Square size={16} aria-hidden="true" />取消执行</button>}
      <button type="button" disabled={busy} onClick={download}><Download size={16} aria-hidden="true" />导出报告</button>
    </div>
    {!finished && <p className="testing-binding-lead">操作会真实作用于所选测试环境。仅使用测试账号和隔离数据；如用例要求人工清理，请在运行后处理。</p>}
    <h3>用例页面绑定与结果</h3>
    {!running && !finished && candidateIds.length > 0 && <section className="browser-source-review" aria-label="批量审查源码候选">
      <h3>批量审查源码候选 · {candidateIds.length} 条</h3>
      <p>展开候选并对照原用例。前置准备、账号角色和清理仍由你负责；无法匹配的用例请修改绑定或标为受阻。</p>
      {!canEdit && <p>在专用 Chrome 登录并完成检查后，才能确认候选。</p>}
      {canEdit && <form aria-label="批量确认源码候选" onSubmit={event => {
        event.preventDefault()
        if (busy || !reviewConfirmed || !reviewIds.length) return
        setEditing('')
        setPendingAction('正在确认选中的源码候选…')
        void mutate('browser/source-approval', { version: run.version, confirm: true, caseIds: reviewIds }).finally(() => setPendingAction(''))
      }}>
        <button type="button" disabled={busy} onClick={() => setReviewIds(reviewIds.length === candidateIds.length ? [] : candidateIds)}>
          {reviewIds.length === candidateIds.length ? '清除选择' : `选择全部 ${candidateIds.length} 条候选`}
        </button>
        <label className="testing-check"><input type="checkbox" disabled={busy || !reviewIds.length} checked={reviewConfirmed}
          onChange={event => setSourceReview({ version: run.version, ids: reviewIds, confirmed: event.target.checked })} />我已核对所选候选的前置条件、操作、测试数据和全部原用例断言</label>
        <button type="submit" className="testing-primary-btn" disabled={busy || !reviewConfirmed || !reviewIds.length}><ClipboardCheck size={16} aria-hidden="true" />确认选中的 {reviewIds.length} 条候选</button>
      </form>}
    </section>}
    {run.cases.map(item => {
      const definition = casePackage?.cases.find(entry => entry.id === item.caseId)
      const result = item.browserResult
      const candidate = item.browserCandidate
      return <article className="testing-case" key={item.caseId}>
        <div className="testing-case-heading"><h3>{item.caseId} · {definition?.title ?? '定义读取中'}</h3><span>{caseLabels[item.status]}{item.status === 'pending' && item.browserBinding ? ' · 已确认页面绑定' : ''}</span></div>
        {item.browserBinding?.source && <p className="testing-repo-meta">已确认源码候选 · 提交 <code title={item.browserBinding.source.commit}>{item.browserBinding.source.commit.slice(0, 12)}</code></p>}
        {candidate && 'plan' in candidate && <>
          {canEdit && <label className="testing-check"><input type="checkbox" disabled={busy} checked={reviewIds.includes(item.caseId)}
            onChange={event => setReviewIds(event.target.checked ? [...reviewIds, item.caseId] : reviewIds.filter(id => id !== item.caseId))} />纳入本次确认 · {item.caseId}</label>}
          <BrowserSourcePreview candidate={candidate} definition={definition} />
        </>}
        {candidate && 'issue' in candidate && <p className="testing-notice">待人工处理 · {candidate.step ? `步骤 ${candidate.step}：` : candidate.assertionId ? `${candidate.assertionId}：` : ''}{sourceIssueLabels[candidate.issue]}</p>}
        {item.browserBlockReason && <p>未执行：{blockLabels[item.browserBlockReason]}</p>}
        {item.selected && !result && !finished && <button type="button" disabled={busy || !canEdit || !definition} aria-expanded={editing === item.caseId}
          onClick={() => setEditing(editing === item.caseId ? '' : item.caseId)}><ClipboardCheck size={16} aria-hidden="true" />{candidate && 'plan' in candidate ? '编辑候选' : item.browserBinding || item.browserBlockReason ? '重审' : '配置'}页面用例 {item.caseId}</button>}
        {canEdit && definition && editing === item.caseId && <BrowserBindingForm key={item.caseId} item={item} definition={definition} version={run.version} busy={busy} onClose={() => setEditing('')}
          save={async body => { if (await mutate(`browser/bindings/${encodeURIComponent(item.caseId)}`, body)) setEditing('') }} />}
        {result && <div className="testing-case-result"><p>{result.code === 'outside_environment' ? '页面跳到其他站点，已停止此用例的后续操作和断言。' : messages[result.code]} 已完成 {result.completedActions} 个页面操作。</p>
          <StaticResourceIssues issues={result.staticIssues} />
          <ul aria-label={`页面断言结果 ${item.caseId}`}>{result.assertions.map(entry => <li key={entry.id}><code>{entry.id}</code> · {{ passed: '通过', failed: '失败', missing: '无证据' }[entry.status]}</li>)}</ul>
        </div>}
      </article>
    })}
  </section>
}
