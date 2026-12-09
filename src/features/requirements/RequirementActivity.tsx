import * as React from 'react'
import { ChevronDown, Clock3, Cpu, RefreshCw } from 'lucide-react'
import { requirementReplyPageSize, type RequirementJob, type RequirementProject, type RequirementReplyPage, type RequirementTraceEntry, type RequirementTracePage } from '../../../shared/requirements'
import { ExecutionFeedback } from './ExecutionFeedback'

export const jobStages: Record<RequirementJob['stage'], string> = { analyze: '分析需求', prd: '生成 PRD', design: '生成设计', validate: '验证设计', reconstruct: '生成现状复刻图', 'business-review': '整理业务变更' }
export const jobStatuses = { running: '运行中', succeeded: '成功', failed: '失败', cancelled: '已取消', interrupted: '已中断' }
type ProgressEvent = RequirementProject['events'][number]
type LoadTrace = (jobId: string, after: string | undefined, signal: AbortSignal) => Promise<RequirementTracePage>
type ReadReply = (entryId: string, offset: number, signal: AbortSignal) => Promise<RequirementReplyPage>
const clock = (at: string) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
const dateTime = (at: string) => new Date(at).toLocaleString('zh-CN', { hour12: false })
const statusTone = (job: RequirementJob) => job.status === 'succeeded' ? 'completed' : job.status

function eventJob(event: ProgressEvent) {
  return event.jobId ?? /^(?:analysis:|clarification:prd:|failure:)([^\s]+)(?:\s|$)/.exec(event.text)?.[1]
}
function workflowText(text: string) {
  if (/^analysis:[\w-]+$/.test(text)) return '需求分析结果已保存'
  if (/^prd:[\da-f-]{36}$/.test(text)) return '修订已保存'
  if (/^clarification:prd:[\w-]+$/.test(text)) return 'PRD 澄清问题已保存'
  return text.replace(/^failure:[\w-]+\s+/, '')
}

type Block = { id: string; at: string; title: string; detail?: string; entries?: RequirementTraceEntry[]; tone?: 'error' | 'warning' }
function platformBlock(event: ProgressEvent): Block {
  const block: Block = { id: event.id, at: event.at, title: workflowText(event.text) }
  if (event.text.startsWith('agent:')) {
    block.title = 'Agent 执行事件'; block.detail = event.text.slice(6)
    try {
      const activity = JSON.parse(block.detail)
      const actions: Record<string, string> = { started: '开始执行', completed: '执行完成', failed: '执行失败', proposed: '提交提案' }
      if (typeof activity?.kind === 'string') block.title = `${typeof activity.role === 'string' ? activity.role : 'Agent'} · ${Object.hasOwn(actions, activity.kind) ? actions[activity.kind] : activity.kind}`
      if (activity?.kind === 'failed') block.tone = 'error'
      block.detail = JSON.stringify(activity, null, 2)
    } catch { /* Older truncated events retain their recorded text. */ }
  } else if (/^Requirements (?:analyze|prd|design): /.test(event.text)) {
    block.detail = event.text
    block.title = event.text.includes('correcting') ? '正在校正模型输出' : event.text.endsWith('model activity') ? '模型正在处理' : '模型执行进度'
  } else if (block.title.length > 160) {
    block.detail = block.title; block.title = `${block.title.slice(0, 120)}…`
  }
  return block
}
function executionBlocks(job: RequirementJob, events: ProgressEvent[], trace: RequirementTraceEntry[]) {
  const sessions = new Map<string, number>(), requests = new Map<string, Block>()
  for (const entry of trace) {
    if (!sessions.has(entry.conversationId)) sessions.set(entry.conversationId, sessions.size + 1)
    const id = `${entry.conversationId}/${entry.requestIndex}`
    let block = requests.get(id)
    if (!block) {
      block = { id, at: entry.at, entries: [], title: `AI 会话 ${sessions.get(entry.conversationId)} · ${entry.requestIndex ? `请求 ${entry.requestIndex}` : '会话准备'}` }
      requests.set(id, block)
    }
    block.entries!.push(entry)
    if (entry.tone === 'error' || !block.tone) block.tone = entry.tone
  }
  const blocks: Block[] = [{ id: 'start', title: '任务开始', at: job.startedAt }, ...events.map(platformBlock), ...requests.values()]
  if (job.endedAt) blocks.push({ id: 'end', at: job.endedAt, title: `任务${jobStatuses[job.status]}`, tone: job.status === 'failed' ? 'error' : undefined })
  return blocks.sort((left, right) => left.at.localeCompare(right.at))
}

function Reply({ entry, all, read }: { entry: RequirementTraceEntry; all: boolean; read: ReadReply }) {
  const [text, setText] = React.useState(entry.detail ?? ''), [offset, setOffset] = React.useState(entry.truncated ? requirementReplyPageSize : undefined)
  const [loading, setLoading] = React.useState(false), [error, setError] = React.useState('')
  const pending = React.useRef<AbortController>(undefined)
  React.useEffect(() => () => pending.current?.abort(), [])
  async function more() {
    if (offset === undefined || pending.current) return
    const controller = new AbortController(); pending.current = controller
    setLoading(true); setError('')
    try {
      const page = await read(entry.id, offset, controller.signal)
      if (!controller.signal.aborted) { setText(previous => previous + page.text); setOffset(page.nextOffset) }
    } catch { if (!controller.signal.aborted) setError('后续回复未能读取，可重试。') }
    finally { if (!controller.signal.aborted) { pending.current = undefined; setLoading(false) } }
  }
  return <details className="requirements-trace-reply" open={all}><summary><strong>{entry.title}</strong><span>{text.slice(0, 84)}{text.length > 84 ? '…' : ''}</span></summary><pre>{text}</pre>{error && <small role="alert">{error}</small>}{offset !== undefined && <button type="button" disabled={loading} onClick={() => void more()}>{loading ? '读取中…' : '继续读取回复'}</button>}</details>
}

function RequestBlock({ block, all, readReply }: { block: Block; all: boolean; readReply: ReadReply }) {
  const entries = block.entries!, turns = entries.filter(entry => entry.kind === 'assistant.turn_start').length
  const tools = new Map<string, string>()
  let turn = 0
  return <details className="requirements-trace-request" open={all}>
    <summary><Cpu size={15} aria-hidden="true" /><span><strong>{block.title}</strong><small>{turns} 个模型轮次 · {entries.filter(entry => entry.kind === 'tool.execution_start').length} 次工具调用{block.tone === 'error' ? ' · 有错误' : block.tone === 'warning' ? ' · 有提示' : ''}</small></span><time dateTime={block.at}>{clock(block.at)}</time><ChevronDown size={15} aria-hidden="true" /></summary>
    <ol className="requirements-trace-steps">{entries.map(entry => {
      let title = entry.title
      if (entry.kind === 'assistant.turn_start') turn++
      if (turn && ['assistant.turn_start', 'assistant.turn_end'].includes(entry.kind)) title = `第 ${turn} 轮 · ${title}`
      if (entry.toolCallId && entry.kind === 'tool.execution_start') tools.set(entry.toolCallId, title.replace(/^调用工具[：:]?/, ''))
      if (entry.toolCallId && entry.kind === 'tool.execution_complete' && tools.get(entry.toolCallId)) title += ` · ${tools.get(entry.toolCallId)}`
      const reply = entry.kind === 'assistant.message' || entry.kind === 'assistant.partial'
      return <li key={entry.id} data-tone={entry.tone}><time dateTime={entry.at}>{clock(entry.at)}</time><div>{reply && entry.detail ? <Reply entry={entry} all={all} read={readReply} /> : <><strong>{title}</strong>{entry.detail && <small>{entry.detail}</small>}</>}</div></li>
    })}</ol>
  </details>
}

function JobRecords({ job, events, active, load, readReply }: { job: RequirementJob; events: ProgressEvent[]; active: boolean; load: LoadTrace; readReply: ReadReply }) {
  const [entries, setEntries] = React.useState<RequirementTraceEntry[]>([])
  const [all, setAll] = React.useState(false), [more, setMore] = React.useState(false)
  const [loaded, setLoaded] = React.useState(false), [loading, setLoading] = React.useState(false), [error, setError] = React.useState('')
  const [request, refresh] = React.useReducer((value: number) => value + 1, 0)
  const cursor = React.useRef<string>(undefined), readTrace = React.useEffectEvent(load)
  React.useEffect(() => {
    if (!active || job.stage === 'validate') return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      setLoading(true); setError('')
      try {
        const page = await readTrace(job.id, cursor.current, controller.signal)
        if (controller.signal.aborted) return
        if (page.entries.length) setEntries(previous => [...previous, ...page.entries])
        cursor.current = page.cursor ?? cursor.current
        setMore(page.hasMore); setLoaded(true)
        if (!page.hasMore && job.status === 'running') timer = setTimeout(() => { void read() }, 4000)
      } catch (caught) { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : '执行记录读取失败') }
      finally { if (!controller.signal.aborted) setLoading(false) }
    }
    void read()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [active, job.id, job.stage, job.status, request])
  const blocks = executionBlocks(job, events, entries)
  return <>
    {job.status === 'running' && <ExecutionFeedback state={job.interaction ? 'waiting' : 'pending'} title={job.interaction ? '页面取证等待人工登录' : `${jobStages[job.stage]}进行中…`} detail={events.length ? platformBlock(events[events.length - 1]).title : '等待本次任务的进度更新。'} />}
    {job.error && <p className="requirements-error">{job.error}</p>}
    <div className="conversation-controls"><div className="conversation-modes" role="group" aria-label="执行记录视图">{(['重点', '全部'] as const).map((label, index) => <button type="button" key={label} aria-pressed={all === !!index} className={all === !!index ? 'selected' : ''} onClick={() => setAll(!!index)}>{label}</button>)}</div><span>{events.length} 条平台进度 · 已载入 {entries.length} 条 AI 记录</span></div>
    <ol className="requirements-trace" aria-label="本次执行链">{blocks.map(block => <li key={block.id} data-tone={block.tone}>{block.entries ? <RequestBlock block={block} all={all} readReply={readReply} /> : block.detail ? <details className="requirements-trace-note" open={all}><summary><strong>{block.title}</strong> <time dateTime={block.at}>{clock(block.at)}</time></summary><pre>{block.detail}</pre></details> : <div className="requirements-trace-platform"><Clock3 size={15} aria-hidden="true" /><span>{block.title}</span><time dateTime={block.at}>{clock(block.at)}</time></div>}</li>)}</ol>
    {error ? <p className="requirements-trace-notice" role="alert">执行记录未能读取：{error} <button type="button" onClick={refresh}><RefreshCw size={14} aria-hidden="true" />重试</button></p> : job.stage === 'validate' ? <p className="requirements-empty">静态验证由平台执行，无 AI 会话。</p> : !loaded ? <p className="requirements-empty">正在读取本次执行记录…</p> : !entries.length ? <p className="requirements-empty">{job.status === 'running' ? '尚未收到 AI 执行记录。' : '本次任务没有已保存的 AI 执行记录。'}</p> : null}
    {more && !error && <button type="button" disabled={loading} onClick={refresh}>加载后续记录</button>}
  </>
}

export function RequirementActivity({ project, active, load, loadReply }: { project: RequirementProject; active: boolean; load: LoadTrace; loadReply: (jobId: string, ...args: Parameters<ReadReply>) => ReturnType<ReadReply> }) {
  const [selected, setSelected] = React.useState(''), panel = React.useId()
  const counts = new Map<RequirementJob['stage'], number>(), jobs = new Map(project.jobs.map(job => {
    const attempt = (counts.get(job.stage) ?? 0) + 1
    counts.set(job.stage, attempt)
    return [job.id, { job, attempt }] as const
  }))
  const current = jobs.get(selected) ?? [...jobs.values()].find(({ job }) => job.status === 'running') ?? [...jobs.values()].at(-1)
  const events: ProgressEvent[] = [], unassigned: ProgressEvent[] = []
  for (const event of project.events) {
    const owner = eventJob(event)
    if (!owner || !jobs.has(owner)) unassigned.push(event)
    else if (owner === current?.job.id) events.push(event)
  }
  return <><div className="requirements-activity-grid"><section className="requirements-card" aria-label="阶段任务"><div className="requirements-card-heading"><h3>阶段任务</h3><span className="requirements-badge">{jobs.size} 次</span></div>
    {!jobs.size && <p className="requirements-empty">暂无执行任务。</p>}
    <ul className="requirements-job-list">{[...jobs.values()].reverse().map(({ job, attempt }) => <li key={job.id}><button type="button" aria-pressed={current?.job.id === job.id} aria-controls={panel} onClick={() => setSelected(job.id)}><span className="requirements-job-main"><strong>{jobStages[job.stage]}</strong><small>第 {attempt} 次 · <time dateTime={job.startedAt}>{dateTime(job.startedAt)}</time></small>{job.error && <span className="requirements-error">{job.error}</span>}</span><span className="requirements-status-pill" data-status={statusTone(job)}>{jobStatuses[job.status]}</span></button></li>)}</ul>
  </section><section id={panel} className="requirements-card requirements-job-records" aria-label="阶段执行记录"><div className="requirements-card-heading"><h3>执行记录{current && <small>{jobStages[current.job.stage]} · 第 {current.attempt} 次</small>}</h3>{current && <span className="requirements-status-pill" data-status={statusTone(current.job)}>{jobStatuses[current.job.status]}</span>}</div>
    {current ? <JobRecords key={current.job.id} job={current.job} events={events} active={active} load={load} readReply={(...args) => loadReply(current.job.id, ...args)} /> : <p className="requirements-empty">暂无可查看的阶段执行记录。</p>}
  </section></div>{unassigned.length > 0 && <details className="requirements-unassigned-events"><summary>未关联阶段任务的项目记录 · {unassigned.length} 条</summary><ol className="requirements-event-list">{unassigned.map(event => <li key={event.id}><time dateTime={event.at}>{dateTime(event.at)}</time><p>{event.text}</p></li>)}</ol></details>}</>
}