import * as React from 'react'
import { Download, GitBranch, LoaderCircle, Save } from 'lucide-react'
import { ExecutionFeedback } from './ExecutionFeedback'
import type { RequirementRemoteCodeConfig } from '../../../shared/requirements'
import { RepositoryFields, repositoryIssue } from '../../components/RepositoryFields'
import { repositoryLabels, sameSource, type RepositoryRole } from '../../../shared/code-repositories'

export function RemoteCodeInput({ saved, disabled, onAdd, settings = false, role, commit }: { saved?: RequirementRemoteCodeConfig; disabled: boolean; onAdd: (selection: RequirementRemoteCodeConfig) => Promise<void>; settings?: boolean; role?: RepositoryRole; commit?: string }) {
  const [repository, setRepository] = React.useState(saved?.repository || '')
  const [branch, setBranch] = React.useState(saved?.branch || '')
  const [directory, setDirectory] = React.useState(saved?.directory || '')
  React.useEffect(() => {
    setRepository(saved?.repository || ''); setBranch(saved?.branch || ''); setDirectory(saved?.directory || '')
  }, [saved?.repository, saved?.branch, saved?.directory])
  const [feedback, setFeedback] = React.useState<{ state: 'pending' | 'success' | 'error'; title: string }>()
  const pending = feedback?.state === 'pending'
  const submitting = React.useRef(false)
  const issueId = React.useId()
  const issue = repositoryIssue(repository)
  async function submit() {
    if (disabled || submitting.current || issue || !repository.trim()) return
    submitting.current = true
    setFeedback({ state: 'pending', title: settings ? '正在保存共享配置…' : '正在拉取远程仓库代码快照…' })
    try {
      await onAdd({ repository: repository.trim(), ...(branch.trim() ? { branch: branch.trim() } : {}), ...(directory.trim() ? { directory: directory.trim() } : {}) })
      setFeedback({ state: 'success', title: settings ? '项目仓库配置已保存，未拉取快照' : '远程仓库代码快照已添加' })
    } catch (caught) { setFeedback({ state: 'error', title: caught instanceof Error ? caught.message : '仓库操作失败，请重试' }) }
    finally { submitting.current = false }
  }
  const title = role ? `${repositoryLabels[role]}${settings ? '仓库配置' : '代码快照'}` : settings ? '项目仓库配置' : '远程仓库代码'
  const command = role ? `${settings ? '保存' : '读取'}${repositoryLabels[role]}${settings ? '配置' : '快照'}` : settings ? '保存共享配置' : '拉取代码快照'
  return <form className="requirements-code-form" aria-label={title} onSubmit={event => { event.preventDefault(); void submit() }}>
    <h3><GitBranch size={16} aria-hidden="true" />{title}</h3>
    {role && <p className="repo-access-note">{saved && sameSource(saved, { repository, branch, directory }) ? commit ? `已读取 · ${commit}` : '已配置，当前配置尚未读取' : repository ? '当前输入尚未保存或读取' : '未配置'}</p>}
    <fieldset disabled={disabled || pending} aria-busy={pending || undefined}>
      {role ? <RepositoryFields role={role} config={{ repository, branch, directory }} onChange={item => { setRepository(item.repository); setBranch(item.branch || ''); setDirectory(item.directory || '') }} /> : <><label>仓库地址<input type="url" required placeholder="https://github.com/owner/repo 或 http://code.sunmi.com/team/repo.git" value={repository} aria-invalid={!!issue} aria-describedby={issue ? issueId : undefined} onChange={event => setRepository(event.target.value)} /></label>
      {issue && <p id={issueId} className="requirements-error" role="alert">{issue}</p>}
      <div className="requirements-inline-fields">
        <label>分支（可选）<input placeholder="默认分支" value={branch} onChange={event => setBranch(event.target.value)} /></label>
        <label>模块目录（可选）<input placeholder="如 src/pages/Orders" value={directory} onChange={event => setDirectory(event.target.value)} /></label>
      </div></>}
      <div className="requirements-toolbar requirements-compact-actions">
        <button type="submit" aria-label={command} disabled={disabled || pending || !!issue || !repository.trim()} aria-busy={pending || undefined}>{pending ? <LoaderCircle size={15} className="requirements-spinner" aria-hidden="true" /> : settings ? <Save size={15} aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}{pending ? settings ? '正在保存…' : '正在拉取快照…' : command}</button>
      </div>
    </fieldset>
    {feedback && <ExecutionFeedback {...feedback} detail={pending && !settings ? '仓库读取与快照保存可能需要一些时间，完成后会更新原始资料；请勿重复提交。' : undefined} />}
  </form>
}