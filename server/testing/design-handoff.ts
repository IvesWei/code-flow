import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { extname, isAbsolute, join, relative } from 'node:path'
import type { CodingTask } from '../../shared/task.js'
import type { RequirementProject, RequirementRevision } from '../../shared/requirements.js'
import type { PlanningInput, PlanningProject, TestingRepository, TestingSource } from '../../shared/testing.js'
import { readRequirementScreenshot } from '../requirements/artifacts.js'
import { CasePlanningService, PlanningError } from './planning-service.js'

type Origin = NonNullable<PlanningProject['origin']>
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const stableId = (key: string) => { const hex = digest(key); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}` }
const designInstruction = '根据已确认的需求与验收标准设计用例。目标截图仅代表静态设计，不是执行证据。'

export class DesignHandoff {
  private readonly planning: CasePlanningService
  constructor(private readonly repo: TestingRepository, private readonly root: string) { this.planning = new CasePlanningService(repo, root) }

  private async open(owner: number, origin: Origin, load: () => Promise<PlanningInput>) {
    const id = stableId(JSON.stringify(['case-design-v1', owner, origin.kind, ...(origin.kind === 'coding' ? [origin.taskId] : [origin.projectId, origin.revisionId])]))
    const lookup = async () => {
      const record = await this.repo.get('project', id, owner)
      if (record && (record.ownerId !== owner || record.origin?.kind !== origin.kind || !(origin.kind === 'coding' ? record.origin.kind === 'coding' && record.origin.taskId === origin.taskId : record.origin.kind === 'requirement' && record.origin.projectId === origin.projectId && record.origin.revisionId === origin.revisionId))) throw new PlanningError('CONFLICT')
      return record
    }
    const existing = await lookup()
    if (existing) return existing
    const input = await load()
    try { return await this.planning.create(owner, input, { id, origin }) } catch (error) { const saved = await lookup(); if (saved) return saved; throw error }
  }

  async fromRequirement(project: RequirementProject, revision: RequirementRevision) {
    const number = project.revisions.findIndex(item => item.id === revision.id) + 1
    return this.open(project.ownerId, { kind: 'requirement', projectId: project.id, revisionId: revision.id, revisionNumber: number }, async () => {
      const sources: TestingSource[] = []
      const states = revision.screens.map(({ id, title, state, requirementIds, acceptanceIds, proves }) => ({ id, title, state, requirementIds, acceptanceIds, proves }))
      const text = JSON.stringify({ project: project.title, revision: revision.id, description: project.description, prd: revision.prd, decisions: project.decisions.map(item => ({ question: item.question.text, answer: item.answer })), targetStates: states }, null, 2)
      let requirements = text
      if (text.length > 200_000) {
        const sha256 = digest(text), id = stableId(`prd:${project.ownerId}:${sha256}`), key = `testing/sources/${project.ownerId}/${id}.md`
        await this.directory(`testing/sources/${project.ownerId}`, true)
        try { await writeFile(join(this.root, key), text, { flag: 'wx' }) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
        sources.push({ id, name: 'confirmed-prd.md', kind: 'requirements', sha256, sizeBytes: Buffer.byteLength(text), storageKey: key }); requirements = `已确认 PRD R${number}，完整规格见 confirmed-prd.md。`
      }
      for (const shot of revision.screenshots ?? []) {
        const screen = revision.screens.find(item => item.id === shot.screenId)
        if (!screen) throw new PlanningError('SOURCE_CHANGED')
        const bytes = await readRequirementScreenshot(project, revision, screen.id, this.root)
        sources.push({ id: randomUUID(), kind: 'design', name: `target-${screen.id}.png`, sha256: shot.sha256, sizeBytes: bytes.length, storageKey: shot.storageKey })
      }
      return { title: `${project.title.slice(0, 170)} · R${number} 用例设计`, requirements, instruction: designInstruction, modelId: project.modelId, sources }
    })
  }

  async fromCoding(task: CodingTask, owner: number) {
    if (task.ownerId !== owner || !/^[a-z0-9-]{1,100}$/i.test(task.id)) throw new PlanningError('NOT_FOUND')
    const source = task.requirementOrigin
    const origin: Origin = source ? { kind: 'requirement', projectId: source.projectId, revisionId: source.revisionId, revisionNumber: source.revisionNumber } : { kind: 'coding', taskId: task.id }
    return this.open(owner, origin, async () => {
      const folder = `uploads/${task.id}`, directory = await this.directory(folder, false), sources: TestingSource[] = []
      for (const [index, name] of [task.prdName, ...task.designNames].entries()) {
        const extension = extname(name).toLowerCase()
        if (!(index === 0 ? /^\.(md|txt|pdf)$/ : /^\.(png|jpg|jpeg|webp)$/).test(extension)) throw new PlanningError('INVALID_INPUT', 'sources')
        const file = `${index ? `design-${index - 1}` : 'prd'}${extension}`, info = await lstat(join(directory, file))
        if (!info.isFile() || info.nlink !== 1 || info.size > 20_000_000) throw new PlanningError('INVALID_INPUT', 'sources')
        const bytes = await readFile(join(directory, file)), sha256 = digest(bytes)
        if (source && sha256 !== (index ? source.targets[index - 1]?.sha256 : source.prdHash)) throw new PlanningError('SOURCE_CHANGED')
        sources.push({ id: randomUUID(), name, kind: index ? 'design' : 'requirements', sha256, sizeBytes: bytes.length, storageKey: `${folder}/${file}` })
      }
      return { title: `${(source?.projectTitle || task.prdName).slice(0, 170)} · 用例设计`, requirements: task.instruction, instruction: designInstruction, modelId: task.modelId || 'auto', sources }
    })
  }

  private async directory(key: string, create: boolean) {
    const root = await realpath(this.root); let directory = root
    for (const part of key.split('/')) {
      directory = join(directory, part)
      if (create) await mkdir(directory, { recursive: true })
      const info = await lstat(directory), local = relative(root, await realpath(directory))
      if (!info.isDirectory() || info.isSymbolicLink() || isAbsolute(local) || local.split(/[\\/]/).includes('..')) throw new PlanningError('INVALID_INPUT', 'sources')
    }
    return directory
  }
}