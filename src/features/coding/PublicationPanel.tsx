import { useState } from 'react'
import { ArrowUpRight, CircleAlert, GitBranch, LoaderCircle, RotateCw, SkipForward } from 'lucide-react'
import type { CodingTask } from '../../../shared/task'
import { repositoryGroups, repositoryLabels, roleBranch, type CodingRepositoryTarget, type RepositoryRole } from '../../../shared/code-repositories'

interface Props {
  task: CodingTask
  onAction: (action: 'refresh' | 'confirm' | 'skip', snapshot?: string, role?: RepositoryRole) => Promise<void>
}

export function PublicationPanel({ task, onAction }: Props) {
  const [pending, setPending] = useState<string | null>(null)
  function renderGroup(group?: CodingRepositoryTarget[]) {
    const role = group?.[0].role, repository = group?.[0].repository ?? task.repository
    const publication = role ? task.publications?.[role] : task.publication
    const branch = role ? roleBranch(task.id, role) : task.createdBranch
    const label = group ? group.map(item => repositoryLabels[item.role]).join('、') + '仓库' : '仓库'
    const readOnly = group && !group.some(item => item.writable)
    const unchanged = role && task.publications?.[role]?.unchanged
    const state = readOnly ? '只读参考' : publication?.pushedAt ? '已推送' : publication?.skipped ? '仅保留本地' : unchanged ? '无改动' : publication?.error ? '待重试' : publication ? '待确认' : '等待变更清单'
    const actionable = task.status === 'PUBLISH_PENDING' && !readOnly && !unchanged && !publication?.skipped && !publication?.pushedAt
    async function action(kind: 'refresh' | 'confirm' | 'skip') {
      if (!actionable || pending) return
      if (kind === 'confirm' && !window.confirm(`确认提交并推送以下 ${publication?.files.length} 个文件到 ${repository} 的 ${branch} 分支？不会推送到默认分支，也不会创建 PR。`)) return
      if (kind === 'skip' && !window.confirm(group ? `确认仅在本地保留${label}的变更？不会处理其他仓库。` : '确认仅保留本地代码并完成编码？不会推送，也不会启动测试。')) return
      setPending(`${role || ''}:${kind}`)
      try { await onAction(kind, publication?.snapshot, role) } finally { setPending(null) }
    }
    return <div key={role ?? 'legacy'} className="repository-delivery" role="group" aria-label={label}>
      {group && <h3>{label} · {state}</h3>}
      <dl><dt>仓库</dt><dd>{repository}</dd>{group && <><dt>源分支</dt><dd>{group[0].branch || '默认分支'}</dd><dt>开发基线</dt><dd>{group[0].baseCommit}</dd>{group.map(item => <div className="repository-module" key={item.role}><dt>{repositoryLabels[item.role]}目录</dt><dd>{item.directory || '根目录'} · {item.writable ? '可修改' : '只读'}</dd></div>)}</>}{!readOnly && <><dt>目标分支</dt><dd>{branch}</dd></>}</dl>
      {publication?.commit && <p className="publication-commit">{publication.pushedAt ? '已推送提交' : '本地提交'}：{publication.commit}</p>}
      {publication?.error && <p className="publication-error" role="alert"><CircleAlert size={16} />{publication.error}</p>}
      {!!publication?.files.length && <><p className="publication-caption">{publication.pushedAt || publication.skipped ? '交付文件' : '待确认文件'} ({publication.files.length})</p><ul className="publication-files">{publication.files.map(file => <li key={file}>{file}</li>)}</ul></>}
      {actionable && <div className="publication-actions">
        <button type="button" disabled={!!pending || !!publication?.commit} onClick={() => void action('refresh')}><RotateCw size={16} />刷新清单</button>
        <button type="button" disabled={!!pending || !publication?.snapshot} className="primary-button" onClick={() => void action('confirm')}>{pending === `${role || ''}:confirm` ? <LoaderCircle className="spin" size={16} /> : <ArrowUpRight size={16} />}{publication?.commit ? '重试推送' : '确认提交并推送'}</button>
        <button type="button" disabled={!!pending || (!!role && !!publication?.commit)} onClick={() => void action('skip')}><SkipForward size={16} />{role ? '仅保留本地' : '仅保留本地并完成'}</button>
      </div>}
    </div>
  }
  const title = task.repositoryTargets ? '分仓交付' : '确认发布编码变更'
  return <section className="publication-panel" aria-label={title}>
    <div className="publication-heading"><GitBranch size={19} /><h2>{title}</h2></div>
    {task.repositoryTargets ? repositoryGroups(task.repositoryTargets).map(renderGroup) : renderGroup()}
    <p className="publication-note">推送只提交清单中的变更，不启动测试，也不修改默认分支或创建 PR。</p>
  </section>
}