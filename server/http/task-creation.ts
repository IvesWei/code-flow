import type { Express, Request } from 'express'
import multer from 'multer'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { CodingTask } from '../../shared/task.js'
import { availableModels, defaultModel, validateModel } from '../execution/models.js'
import { validateRepository } from '../git/git.js'
import { resolveRepositoryPlan } from '../git/repository-plan.js'
import type { CodingLaunchGate } from '../requirements/coding-handoff.js'
import type { resolveCodingHead } from '../requirements/remote-code.js'
import { RequirementServiceError } from '../requirements/service.js'
import { authenticatedUser, oauthConfigured } from '../security/auth.js'
import { TaskStorageError, type TaskStore } from '../tasks/store.js'
import { taskDetail } from '../tasks/task-summary.js'
import { uploadName } from '../tasks/upload-name.js'

interface CreationOptions {
  root: string; store: TaskStore; gate: CodingLaunchGate
  dispatch(task: CodingTask, prd: string, designs: string[], token: string): void
  configured?: () => boolean
  authenticate?: (request: Request) => Promise<{ ownerId: number; token: string } | undefined>
  head?: typeof resolveCodingHead
}

export function registerTaskCreation(app: Express, { root, store, gate, dispatch, configured = oauthConfigured, authenticate = authenticatedUser, head }: CreationOptions) {
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 7 } })
  app.post('/api/tasks', upload.fields([{ name: 'prd', maxCount: 1 }, { name: 'designs', maxCount: 6 }]), async (request, response) => {
    let release: (() => void) | undefined
    try {
      if (!configured()) return response.status(503).json({ error: '请先配置本地 OAuth 凭据文件或部署环境中的 GitHub OAuth App 凭据' })
      const user = await authenticate(request)
      if (!user) return response.status(401).json({ error: 'Copilot 登录已失效，请重新登录' })
      release = gate.acquire()
      if (await store.hasBusyTasks()) return response.status(409).json({ error: '同一时间只能执行一个任务，请先完成当前任务' })
      const { repositories, repository: single, branch: sourceBranch } = request.body
      if (repositories !== undefined && (single !== undefined || sourceBranch !== undefined)) throw new Error('不能混用单仓和分端配置')
      const requestedTargets = repositories === undefined ? undefined : JSON.parse(repositories)
      const repository = requestedTargets === undefined ? validateRepository(String(single || '').trim()) : ''
      const branch = String(sourceBranch || '').trim(), instruction = String(request.body.instruction || '').trim()
      if (branch && !/^[\w./-]{1,100}$/.test(branch)) throw new Error('分支名称格式不正确')
      if (instruction.length < 5 || instruction.length > 5000) throw new Error('请输入 5 至 5000 字的编码目标')
      const files = request.files as Record<string, Express.Multer.File[]> | undefined
      const prd = files?.prd?.[0], designs = files?.designs || []
      if (prd) prd.originalname = uploadName(prd.originalname)
      for (const file of designs) file.originalname = uploadName(file.originalname)
      if (!prd || !/\.(md|txt|pdf)$/i.test(prd.originalname)) throw new Error('请上传 Markdown、TXT 或 PDF 格式的 PRD')
      if (designs.some(file => !/\.(png|jpe?g|webp)$/i.test(file.originalname))) throw new Error('设计图支持 PNG、JPG 或 WebP')
      const requestedModel = request.body.modelId === undefined ? defaultModel() : request.body.modelId
      const modelId = validateModel(requestedModel, requestedModel === 'auto' ? [] : await availableModels(user.token), designs.length > 0, { requireAgentSession: true })
      const plan = requestedTargets === undefined ? undefined : await resolveRepositoryPlan(requestedTargets, [], head)
      if (plan && 'kind' in plan) return response.status(409).json({ error: '仓库基线已变化，请重新确认' })
      const primary = plan?.targets.find(item => item.writable), id = randomUUID(), uploads = join(root, 'uploads', id)
      await mkdir(uploads, { recursive: true })
      const prdPath = join(uploads, `prd${extname(prd.originalname).toLowerCase()}`)
      await writeFile(prdPath, prd.buffer)
      const designPaths = await Promise.all(designs.map(async (file, index) => {
        const path = join(uploads, `design-${index}${extname(file.originalname).toLowerCase()}`)
        await writeFile(path, file.buffer); return path
      }))
      const now = new Date().toISOString()
      const task: CodingTask = {
        id, ownerId: user.ownerId, repository: primary?.repository ?? repository, branch: primary?.branch ?? (branch || undefined), ...(plan ? { repositoryTargets: plan.targets } : {}), instruction, modelId,
        modelRevision: 0, appliedModelRevision: 0, prdName: prd.originalname, designNames: designs.map(file => file.originalname),
        workflow: 'coding-delivery-v1', status: 'QUEUED', createdAt: now, updatedAt: now, entries: [{ at: now, kind: 'info', text: '任务已创建' }],
      }
      store.create(task); await store.flush()
      dispatch(task, prdPath, designPaths, user.token)
      await store.flush()
      const saved = store.committed(id)
      if (!saved) throw new TaskStorageError('任务存储不可用')
      return response.status(201).json(taskDetail(saved))
    } catch (error) {
      return response.status(error instanceof RequirementServiceError ? error.statusCode : 400).json({ error: error instanceof Error ? error.message : String(error) })
    } finally { release?.() }
  })
}