import type { CodingTask } from '../../shared/task.js'
import type { TaskStore } from './store.js'
import { join } from 'node:path'
import { isRepositoryRole, repositoryGroups, repositoryLabels, roleBranch } from '../../shared/code-repositories.js'
import { reviewRepository, targetTask } from '../git/repository-workspace.js'
import { publishBranch } from '../git/publish.js'

export async function finishCodingPublication(store: TaskStore, task: CodingTask, publication: NonNullable<CodingTask['publication']>) {
  store.update(task.id, { publication, status: 'SUCCESS' })
  const result = publication.pushedAt ? `已推送 ${task.createdBranch}，提交 ${publication.commit}` : '仅保留本地代码'
  store.entry(task.id, 'info', `编码已完成 · ${result}`)
  await store.flush()
}

export async function deliverRepository(store: TaskStore, task: CodingTask, root: string, operation: string, body: { role?: unknown; snapshot?: unknown; skip?: unknown }, publish = publishBranch) {
  const role = body?.role, workspace = join(root, 'workspaces', task.id)
  if (!task.repositoryTargets || !isRepositoryRole(role) || task.workspace !== workspace) throw new Error('请选择当前任务的交付仓库')
  const groups = repositoryGroups(task.repositoryTargets), group = groups.find(items => items[0].role === role)
  if (!group?.some(item => item.writable)) throw new Error('该仓库未授权修改')
  const publications = { ...task.publications }, saved = publications[role]
  if (!saved || saved.unchanged || (operation !== 'refresh' && (!body.snapshot || body.snapshot !== saved.snapshot)) || (operation === 'skip' && body.skip !== true)) throw new Error('请核对仓库与最新清单后确认')
  if (saved.pushedAt && operation === 'confirm' || saved.skipped && operation === 'skip') return
  if (task.status !== 'PUBLISH_PENDING' || saved.pushedAt || saved.skipped) throw new Error('该仓库已处理或任务尚未准备好')
  const local = targetTask(task, workspace, group)
  if (operation === 'refresh') {
    if (saved.commit) throw new Error('已生成本地提交，只可重试该提交')
    publications[role] = await reviewRepository(task, workspace, group)
  } else if (operation === 'skip') {
    if (saved.commit) throw new Error('本地提交已生成，请重试推送以核实远端结果')
    const current = await reviewRepository(task, workspace, group)
    if (current.snapshot !== saved.snapshot) throw new Error('范围或文件内容已变化，请刷新清单')
    publications[role] = { ...saved, skipped: true, error: undefined }
  } else if (operation === 'confirm') {
    try {
      const commit = await publish(local, local.workspace!, saved.snapshot, async commit => {
        publications[role] = { ...saved, commit, error: undefined }; store.update(task.id, { publications: { ...publications } }); await store.flush()
      })
      publications[role] = { ...saved, commit, pushedAt: new Date().toISOString(), error: undefined }
    } catch (error) {
      const message = error instanceof Error && !/git (?:退出码|超时)/.test(error.message) ? error.message : 'Git 推送未完成，请核对权限与远端分支后重试'
      publications[role] = { ...publications[role]!, error: message }; store.update(task.id, { publications }); await store.flush(); throw new Error(message)
    }
  } else throw new Error('无效的交付操作')
  const writable = groups.filter(items => items.some(item => item.writable))
  const complete = writable.every(items => { const result = publications[items[0].role]; return result?.unchanged || result?.pushedAt || result?.skipped })
  const primary = writable.length === 1 ? writable[0][0] : undefined
  const changes = groups.flatMap(items => (publications[items[0].role]?.files || []).map(file => `${items[0].role}/${file}`))
  store.update(task.id, { publications, changes, ...(complete ? { status: 'SUCCESS' as const, ...(primary ? { createdBranch: roleBranch(task.id, primary.role), publication: publications[primary.role] } : {}) } : {}) })
  store.entry(task.id, 'info', `${repositoryLabels[role]}仓库：${operation === 'skip' ? '仅保留本地' : operation === 'refresh' ? '已刷新文件清单' : `已推送 ${publications[role]?.commit}`}；${complete ? '各仓库均已处理' : '其他仓库仍待确认'}`)
  await store.flush()
}