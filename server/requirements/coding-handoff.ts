import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CodingTask } from '../../shared/task.js'
import type { RequirementCodingResult, RequirementRemoteCodeConfig } from '../../shared/requirements.js'
import type { TaskStore } from '../tasks/store.js'
import { codingMaterials } from './coding-materials.js'
import { readRequirementScreenshot } from './artifacts.js'
import { RemoteCodeError, resolveCodingHead, validateRemoteCodeInput } from './remote-code.js'
import { RequirementService, RequirementServiceError, requirementObject, requirementText } from './service.js'
import { resolveRepositoryPlan } from '../git/repository-plan.js'

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const busy = () => new RequirementServiceError(409, '编码工作台正被占用，请完成当前任务后重试；未加入队列')
export class CodingLaunchGate {
  private reserved = false
  acquire() {
    if (this.reserved) throw busy()
    this.reserved = true
    return () => { this.reserved = false }
  }
}

function taskIdFor(owner: number, project: string, revision: string) {
  const digest = hash(JSON.stringify(['codeflow.requirement.v1', owner, project, revision]))
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`
}

export class RequirementCodingHandoff {
  private readonly pending = new Map<string, Promise<RequirementCodingResult>>()
  constructor(private readonly root: string, private readonly store: Pick<TaskStore, 'readTask' | 'create' | 'flush' | 'hasBusyTasks'>, private readonly gate: CodingLaunchGate, private readonly dispatch: (task: CodingTask, prd: string, designs: string[], token: string) => void, private readonly head = resolveCodingHead) {}

  async lookup(service: RequirementService, owner: number, id: string, revisionId: string) {
    const project = await service.detail(owner, id)
    if (!project.revisions.some(item => item.id === revisionId)) throw new RequirementServiceError(404, '设计修订不存在')
    const task = await this.store.readTask(taskIdFor(owner, id, revisionId))
    if (!task) return null
    if (task.ownerId !== owner || task.requirementOrigin?.projectId !== id || task.requirementOrigin.revisionId !== revisionId) throw new RequirementServiceError(409, '任务来源不一致，未启动开发')
    return { id: task.id, status: task.status, baseCommit: task.requirementOrigin.baseCommit }
  }

  async start(service: RequirementService, owner: number, id: string, value: unknown, token: string): Promise<RequirementCodingResult> {
    const body = requirementObject(value, ['expectedVersion', 'revisionId', 'repository', 'branch', 'directory', 'modelId', 'baseCommit', 'reviewedHead', 'repositories'])
    const revisionId = requirementText(body.revisionId, 36)
    const taskId = taskIdFor(owner, id, revisionId)
    const duplicate = this.pending.get(taskId)
    if (duplicate) return duplicate
    const operation = this.launch(service, owner, id, revisionId, taskId, body, token)
    this.pending.set(taskId, operation)
    try { return await operation } finally { this.pending.delete(taskId) }
  }

  private async launch(service: RequirementService, owner: number, id: string, revisionId: string, taskId: string, body: Record<string, unknown>, token: string): Promise<RequirementCodingResult> {
    const existing = await this.lookup(service, owner, id, revisionId)
    if (existing) return { kind: 'task', task: existing, created: false }
    const release = this.gate.acquire()
    try {
      if (await this.store.hasBusyTasks()) throw busy()
      const { project, revision, modelId } = await service.codingInput(owner, id, revisionId, body.expectedVersion, body.modelId, token)
      let repositoryTargets: CodingTask['repositoryTargets']
      if (project.repositories || body.repositories !== undefined) {
        if (['repository', 'branch', 'directory', 'baseCommit', 'reviewedHead'].some(key => body[key] !== undefined)) throw new RequirementServiceError(400, '不能混用单仓和分端配置')
        try {
          const plan = await resolveRepositoryPlan(body.repositories, project.sources, this.head, project.repositories)
          if ('kind' in plan) return plan
          repositoryTargets = plan.targets
        } catch (error) { throw new RequirementServiceError(400, error instanceof Error ? error.message : '仓库配置无效') }
      }
      const primary = repositoryTargets?.find(item => item.writable)
      const sources = project.sources.flatMap(source => !source.repositoryRole && source.remoteCode ? [source.remoteCode] : [])
      const defaults = primary ?? project.remoteCodeConfig ?? sources.at(-1)
      const repo = body.repository ?? defaults?.repository
      if (!repo) throw new RequirementServiceError(400, '请先补充开发仓库')
      let settings: RequirementRemoteCodeConfig
      try { settings = validateRemoteCodeInput({ repository: repo, branch: (body.branch ?? defaults?.branch) || undefined, directory: (body.directory ?? defaults?.directory) || undefined }) }
      catch { throw new RequirementServiceError(400, '开发仓库、源分支或目录无效') }
      const repoKey = (url: string) => url.replace(/\/?$/, '').replace(/\.git$/, '')
      const designCommits = primary?.designCommits ?? [...new Set(sources.filter(source => repoKey(source.repository) === repoKey(settings.repository)).map(source => source.commit))]
      let head: string
      try { head = primary?.baseCommit ?? await this.head(settings) }
      catch (error) { throw new RequirementServiceError(409, error instanceof RemoteCodeError ? error.message : '无法核实远程提交，未启动开发') }
      const choices = [...new Set([head, ...designCommits])]
      const drift = designCommits.some(commit => commit !== head) || sources.length > 0 && !designCommits.length
      if (!primary && (drift || body.baseCommit !== undefined || body.reviewedHead !== undefined) && (body.reviewedHead !== head || typeof body.baseCommit !== 'string' || !choices.includes(body.baseCommit))) return { kind: 'choose-base', head, designCommits }
      const baseCommit = typeof body.baseCommit === 'string' ? body.baseCommit : head
      const material = codingMaterials(project, revision, settings.directory, repositoryTargets)
      const folder = join(this.root, 'uploads', taskId)
      await mkdir(folder, { recursive: true })
      const prdPath = join(folder, 'prd.md')
      await writeFile(prdPath, material.markdown)
      const designPaths: string[] = []
      for (const target of material.targets) {
        const bytes = await readRequirementScreenshot(project, revision, target.screenId, this.root)
        const path = join(folder, target.file)
        await writeFile(path, bytes); designPaths.push(path)
      }
      const at = new Date().toISOString(), prdHash = hash(material.markdown)
      const targets = material.targets.map(({ screenId, sha256 }) => ({ screenId, sha256 }))
      const origin = { projectId: id, projectTitle: project.title, revisionId, revisionNumber: material.number, designCommits, baseCommit, directory: settings.directory, prdHash, targets, bundleId: hash(JSON.stringify([revisionId, settings, baseCommit, prdHash, targets])) }
      const task: CodingTask = { id: taskId, workflow: 'coding-delivery-v1', ownerId: owner, repository: settings.repository, branch: settings.branch, modelId, modelRevision: 0, appliedModelRevision: 0, requirementOrigin: origin, instruction: material.instruction, prdName: 'prd.md', designNames: material.targets.map(target => target.file), status: 'QUEUED', createdAt: at, updatedAt: at, entries: [{ at, kind: 'info', text: `已接收设计修订 R${material.number}；开发基线 ${baseCommit}` }] }
      if (await this.store.hasBusyTasks()) throw busy()
      const inherited = sources.at(-1)
      const projectDefaults = inherited ? { repository: inherited.repository, branch: inherited.branch, directory: inherited.directory } : settings
      if (repositoryTargets) { task.repositoryTargets = repositoryTargets; origin.bundleId = hash(JSON.stringify([origin.bundleId, repositoryTargets])) }
      await service.reserveCoding(owner, id, project.version, revisionId, taskId, !repositoryTargets && !project.remoteCodeConfig ? projectDefaults : undefined)
      this.store.create(task)
      await this.store.flush()
      this.dispatch(task, prdPath, designPaths, token)
      return { kind: 'task', task: { id: taskId, status: (await this.store.readTask(taskId))?.status ?? task.status, baseCommit }, created: true }
    } finally { release() }
  }
}