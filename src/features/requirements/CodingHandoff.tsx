import * as React from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, GitBranch, Play, Settings2 } from 'lucide-react'
import type { RequirementCodingResult, RequirementProject, RequirementRevision } from '../../../shared/requirements'
import { taskStatusLabels } from '../../../shared/task'
import { ModelPicker, type ModelOption } from '../../components/ModelPicker'
import { codingSelections, RepositoryScope, repositoryIssue, type WriteScope } from '../../components/RepositoryFields'
import { repositoryLabels, repositoryRoles, sameSource, type RepositoryRole, type CodingRepositorySelection } from '../../../shared/code-repositories'

type LinkedTask = Extract<RequirementCodingResult, { kind: 'task' }>['task']
type Baselines = Extract<RequirementCodingResult, { kind: 'choose-base' }>
export function CodingHandoff({ project, revision, disabled, models, load, start }: {
  project: RequirementProject; revision: RequirementRevision; disabled: boolean; models?: ModelOption[]
  load(signal: AbortSignal): Promise<{ task: LinkedTask | null }>
  start(fields: Record<string, string | CodingRepositorySelection[]>): Promise<RequirementCodingResult>
}) {
  const saved = project.remoteCodeConfig ?? project.sources.findLast(source => !source.repositoryRole && source.remoteCode)?.remoteCode
  const configs = project.repositories
  const [scope, setScope] = React.useState<WriteScope>('')
  const [decisions, setDecisions] = React.useState<Partial<Record<RepositoryRole, { reviewedHead: string; baseCommit: string }>>>({})
  const selections = codingSelections(configs ?? {}, scope)
  const linked = project.codingHandoffs?.some(item => item.revisionId === revision.id) ?? false
  const [task, setTask] = React.useState<LinkedTask | null>()
  const [adjust, setAdjust] = React.useState(false)
  const [repository, setRepository] = React.useState(saved?.repository ?? '')
  const [branch, setBranch] = React.useState(saved?.branch ?? '')
  const [directory, setDirectory] = React.useState(saved?.directory ?? '')
  const [model, setModel] = React.useState(project.modelId)
  const [baselines, setBaselines] = React.useState<Baselines>()
  const [choice, setChoice] = React.useState('')
  const [error, setError] = React.useState('')
  const [checking, setChecking] = React.useState(false)
  const [statusError, setStatusError] = React.useState('')
  const [pending, setPending] = React.useState(false)
  const lock = React.useRef(false)
  const loadTask = React.useEffectEvent(load)
  React.useEffect(() => {
    if (!linked) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const read = async () => {
      try {
        const result = await loadTask(controller.signal)
        if (controller.signal.aborted) return
        setTask(result.task); setStatusError('')
      } catch { if (!controller.signal.aborted) setStatusError('开发状态暂不可用') }
      if (!controller.signal.aborted) { setChecking(false); timer = setTimeout(() => { void read() }, 5000) }
    }
    setChecking(true); void read()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [linked, revision.id])
  const historical = revision.id !== project.revisions.at(-1)?.id
  const number = project.revisions.findIndex(item => item.id === revision.id) + 1
  const issue = repositoryIssue(repository)
  const canStart = !disabled && !historical && !pending && !checking && !(linked && task === undefined)
  async function submit() {
    if (!canStart || lock.current) return
    if (!configs && !saved && !adjust) { setAdjust(true); return }
    if ((configs ? !selections.some(item => item.writable) : issue || !repository.trim()) || (baselines && !choice)) return
    lock.current = true; setPending(true); setError('')
    try {
      const fields: Record<string, string | CodingRepositorySelection[]> = { revisionId: revision.id }
      if (configs) {
        const confirmed = baselines?.role ? { ...decisions, [baselines.role]: { reviewedHead: baselines.head, baseCommit: choice } } : decisions
        setDecisions(confirmed)
        fields.repositories = selections.map(item => ({ ...item, ...confirmed[item.role] }))
      } else {
        if (!saved) fields.repository = repository.trim()
        if (branch.trim() !== (saved?.branch ?? '')) fields.branch = branch.trim()
        if (directory.trim() !== (saved?.directory ?? '')) fields.directory = directory.trim()
        if (baselines) { fields.baseCommit = choice; fields.reviewedHead = baselines.head }
      }
      if (model !== project.modelId) fields.modelId = model
      const result = await start(fields)
      if (result.kind === 'choose-base') { setBaselines(result); setChoice('') }
      else { setTask(result.task); setBaselines(undefined); setAdjust(false) }
    } catch (caught) { setError(caught instanceof Error ? caught.message : '未能确认开发状态，请刷新后重试') }
    finally { lock.current = false; setPending(false) }
  }
  if (!linked && !revision.designConfirmedAt && !revision.noDesignConfirmedAt) return null
  return <section className="requirements-coding-handoff" aria-label="开发交接">
    <div className="requirements-toolbar"><strong><GitBranch size={16} aria-hidden="true" />开发交接 · R{number}</strong><span role="status">{statusError || (task ? taskStatusLabels[task.status] : checking ? '正在核对任务' : '未启动开发')}</span></div>
    {task ? <div className="requirements-toolbar">{!configs && <small>基线 {task.baseCommit.slice(0, 12)}</small>}<Link to={`/?task=${encodeURIComponent(task.id)}`}>查看开发任务 <ArrowRight size={14} aria-hidden="true" /></Link></div> : !historical && <form onSubmit={event => { event.preventDefault(); void submit() }}>
      <p>{revision.noDesignConfirmedAt ? '已确认无需界面设计' : `${revision.screens.length} 张目标状态图`}{!configs && ` · ${saved ? `${saved.repository} · ${branch || '默认分支'}` : '尚未配置开发仓库'}`}</p>
      {configs && <fieldset className="repository-handoff" disabled={!canStart}>{repositoryRoles.map(role => { const config = configs[role]; if (!config) return null; const snapshot = project.sources.findLast(source => source.repositoryRole === role && source.remoteCode && sameSource(config, source.remoteCode)); return <p key={role}><strong>{repositoryLabels[role]}</strong> · {config.repository} · {config.branch || '默认分支'} · {config.directory || '根目录'} · {snapshot?.remoteCode?.commit.slice(0, 12) || '未读取快照'}</p> })}<RepositoryScope configs={configs} scope={scope} onChange={value => { setScope(value); setDecisions({}); setBaselines(undefined); setChoice('') }} /></fieldset>}
      {adjust && <fieldset className="requirements-inline-fields" disabled={pending || disabled} onChange={() => { setBaselines(undefined); setChoice('') }}>
        {!configs && !saved && <label>开发仓库<input type="url" required value={repository} onChange={event => setRepository(event.target.value)} aria-invalid={!!issue} /></label>}
        {!configs && <label>本次源分支<input value={branch} placeholder="默认分支" onChange={event => setBranch(event.target.value)} /></label>}
        {!configs && !saved && <label>模块目录（可选）<input value={directory} onChange={event => setDirectory(event.target.value)} /></label>}
        <div className="requirements-model"><span>本次开发模型</span><ModelPicker label="本次开发模型" models={models} value={model} hasImages={!!revision.screens.length} requireAgentSession onSelect={setModel} /></div>
      </fieldset>}
      {adjust && issue && <p className="requirements-error" role="alert">{issue}</p>}
      {baselines && <fieldset className="requirements-base-options"><legend>{baselines.role && repositoryLabels[baselines.role]}代码起点与设计快照不一致</legend>{[...new Set([...baselines.designCommits, baselines.head])].map(commit => <label key={commit}><input type="radio" name="development-base" checked={choice === commit} onChange={() => setChoice(commit)} /><span>{commit === baselines.head ? '已复核当前分支提交' : '沿用设计快照'} <code>{commit}</code></span></label>)}</fieldset>}
      <div className="requirements-toolbar"><button className="requirements-primary-action" type="submit" disabled={!canStart || (!!baselines && !choice) || (configs ? !selections.some(item => item.writable) : adjust && (!repository.trim() || !!issue))}><Play size={15} />{pending ? '正在核实并启动…' : baselines ? '确认基线并启动开发' : !configs && !saved && !adjust ? '补充仓库并启动' : '启动开发'}</button><button type="button" aria-expanded={adjust} disabled={!canStart} onClick={() => setAdjust(!adjust)}><Settings2 size={15} />{adjust ? '收起配置' : '调整本次配置'}</button></div>
    </form>}
    {error && <p className="requirements-error" role="alert">{error}</p>}
  </section>
}