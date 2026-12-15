import express from 'express'
import { access, readFile } from 'node:fs/promises'
import { join, extname, resolve } from 'node:path'
import type { CodingTask } from '../shared/task.js'
import { run } from './git/git.js'
import { TaskStorageError } from './tasks/store.js'
import { CodingWorker } from './execution/worker.js'
import { authCallback, authLogout, authStart, authenticatedUser, authStatus, sessionUser } from './security/auth.js'
import { allowedWorkbenchOrigin, ownsTask } from './security/access.js'
import { fileDiff } from './git/changes.js'
import { registerTaskCreation } from './http/task-creation.js'
import { deliverRepository, finishCodingPublication } from './tasks/delivery.js'
import { repositoryGroups } from '../shared/code-repositories.js'
import { targetTask } from './git/repository-workspace.js'
import { taskDetail } from './tasks/task-summary.js'
import { registerTaskReads } from './http/task-reads.js'
import { registerExecutionBindings } from './http/execution-binding.js'
import { publicationSnapshot, publishBranch } from './git/publish.js'
import { availableAiModels, availableModels, defaultModel, validateModel } from './execution/models.js'
import { getDefaultAiGateway } from './ai/gateway.js'
import { initializeTaskStorage, loadStorageEnvironment } from './storage/storage-runtime.js'
import { storageResponse } from './http/storage-response.js'
import { StartupDiagnostics, startupErrorCode } from './execution/startup-diagnostics.js'
import { initializeTestingStorage } from './testing/runtime.js'
import { DesignHandoff } from './testing/design-handoff.js'
import { registerTestingRoutes } from './http/testing.js'
import { registerTestingLinks } from './http/testing-links.js'
import { initializeRequirementsStorage } from './requirements/runtime.js'
import { registerRequirementsRoutes } from './http/requirements.js'
import { CodingLaunchGate, RequirementCodingHandoff } from './requirements/coding-handoff.js'
import { initializeUiDesignStorage } from './ui-design/runtime.js'
import { registerUiDesignRoutes } from './http/ui-design.js'

console.log(`[startup] API 入口开始，PID ${process.pid}，Node ${process.version}`)
const startup = new StartupDiagnostics()
await startup.run('环境配置加载', () => loadStorageEnvironment()).catch(() => process.exit(1))
const root = resolve(process.env.DATA_DIR || 'data')
const storage = await initializeTaskStorage(join(root, 'tasks.json'), startup).catch(() => process.exit(1))
console.log(`[startup] 存储初始化完成，模式：${storage.backend}`)
const testingStorage = await initializeTestingStorage(root, storage.backend)
if (testingStorage.error) console.error(`[startup] ${testingStorage.error}`)
const requirementsStorage = await initializeRequirementsStorage(root, storage.backend)
if (requirementsStorage.error) console.error(`[startup] ${requirementsStorage.error}`)
const uiDesignStorage = await initializeUiDesignStorage(root, storage.backend, process.env.UI_DESIGN_STORAGE)
if (uiDesignStorage.error !== undefined) console.error(`[startup] ${uiDesignStorage.error}`)
else console.log(`[startup] UI 设计存储初始化完成，模式：${uiDesignStorage.backend}`)
const store = storage.store
const worker = new CodingWorker(store, root)
const publishing = new Set<string>()
const app = express()

app.disable('x-powered-by')
app.use('/api/testing', express.json({ limit: '4mb' }))
app.use('/api/requirements', express.json({ limit: '4mb' }))
app.use('/api/ui-design', express.json({ limit: '4mb' }))
app.use(express.json({ limit: '32kb' }))
app.use('/api', (request, response, next) => {
  const origin = request.get('origin')
  if (request.method !== 'GET' && !allowedWorkbenchOrigin(origin)) {
    return response.status(403).json({ error: '仅允许从本地工作台提交任务' })
  }
  return next()
})

app.get('/api/health', async (_request, response) => {
  try { await storage.health(); return response.json({ ok: true, storage: storage.backend }) }
  catch (error) {
    console.error(`[health] Storage check failed (${startupErrorCode(error)})`)
    return response.status(503).json({ ok: false, storage: storage.backend, error: '任务存储不可用' })
  }
})
app.use('/api/auth', (_request, response, next) => { response.set('Cache-Control', 'no-store'); next() })
app.get('/api/auth/status', (request, response) => { void authStatus(request, response) })
app.get('/api/auth/start', authStart)
app.get('/api/auth/callback', (request, response) => { void authCallback(request, response) })
app.post('/api/auth/logout', authLogout)
app.use('/api/testing', (_request, response, next) => {
  if (testingStorage.error) return response.status(503).json({ error: testingStorage.error })
  return next()
})
const designHandoff = testingStorage.repository ? new DesignHandoff(testingStorage.repository, root) : undefined
registerTestingRoutes(app, testingStorage.repository, { root, authenticate: authenticatedUser, unavailableReason: testingStorage.error, codingStore: store, design: designHandoff })
const launchGate = new CodingLaunchGate()
const coding = new RequirementCodingHandoff(root, store, launchGate, (...args) => { void worker.execute(...args) })
const requirementsService = registerRequirementsRoutes(app, requirementsStorage.repository, { root, coding, design: designHandoff, uiDesign: uiDesignStorage.repository, testing: testingStorage.repository, authenticate: authenticatedUser, unavailableReason: requirementsStorage.error })
const uiDesignService = registerUiDesignRoutes(app, uiDesignStorage.repository, { root, authenticate: authenticatedUser, requirements: requirementsStorage.repository, unavailableReason: uiDesignStorage.error })
app.use('/api', storageResponse(store))
app.get('/api/ai/models', async (request, response) => {
  response.set('Cache-Control', 'no-store')
  try {
    const user = await authenticatedUser(request)
    const gateway = getDefaultAiGateway()
    if (!user && !gateway.hasNonCopilotProviders()) {
      return response.status(401).json({ error: 'Copilot 登录已失效，请重新登录' })
    }
    const models = await availableAiModels({ copilotToken: user?.token })
    return response.json({ defaultModelId: defaultModel(), models })
  } catch { return response.status(503).json({ error: '暂时无法获取可用模型，请稍后重试' }) }
})

app.get('/api/copilot/models', async (request, response) => {
  response.set('Cache-Control', 'no-store')
  try {
    const user = await authenticatedUser(request)
    if (!user) return response.status(401).json({ error: 'Copilot 登录已失效，请重新登录' })
    const models = await availableAiModels({ copilotToken: user.token })
    return response.json({ defaultModelId: defaultModel(), models })
  } catch { return response.status(503).json({ error: '暂时无法获取可用模型，请稍后重试' }) }
})
registerTaskReads(app, store, (request) => sessionUser(request)?.ownerId)
registerTestingLinks(app, store, testingStorage.repository, { authenticate: authenticatedUser, isBusy: (id) => worker.isRunning(id) || publishing.has(id) })
registerExecutionBindings(app, store, { root, readOnly: true, authenticate: authenticatedUser, isBusy: (id) => worker.isRunning(id) || publishing.has(id) })
async function committedTask(id: string): Promise<CodingTask> {
  await store.flush()
  const task = store.committed(id)
  if (!task) throw new TaskStorageError('任务存储不可用')
  return taskDetail(task)
}

app.get('/api/tasks/:id/automation/:caseId', (request, response) => {
  response.set('Cache-Control', 'no-store')
  const task = response.locals.task as CodingTask
  if (!task || !ownsTask(task, sessionUser(request)?.ownerId)) return response.status(404).json({ error: '任务不存在' })
  const run = task.automationRuns?.find((item) => item.caseId === request.params.caseId)
  if (!run || !task.selfTests?.some((item) => item.id === run.caseId)) return response.status(404).json({ error: '自动化任务不存在' })
  return response.json({ run, testCase: task.selfTests.find((item) => item.id === run.caseId) })
})

app.get('/api/tasks/:id/automation/:caseId/screenshot', async (request, response) => {
  response.set('Cache-Control', 'no-store')
  const task = response.locals.task as CodingTask
  if (!task || !ownsTask(task, sessionUser(request)?.ownerId)) return response.status(404).json({ error: '任务不存在' })
  const filename = task.automationRuns?.find((item) => item.caseId === request.params.caseId)?.screenshot
  if (!filename || !/^TC-\d{2}-[0-9a-f-]{36}\.png$/.test(filename)) return response.status(404).json({ error: '截图不存在' })
  try {
    const image = await readFile(join(root, 'evidence', task.id, filename))
    response.type('png')
    return response.send(image)
  } catch { return response.status(404).json({ error: '截图不存在' }) }
})

app.get('/api/tasks/:id/diff', async (request, response) => {
  response.set('Cache-Control', 'no-store')
  const task = response.locals.task as CodingTask
  if (!task || !ownsTask(task, sessionUser(request)?.ownerId)) return response.status(404).json({ error: '任务不存在' })
  if (!task.workspace || task.workspace !== join(root, 'workspaces', task.id)) return response.status(409).json({ error: '任务工作目录不可用' })
  if (typeof request.query.path !== 'string') return response.status(400).json({ error: '请选择变更文件' })
  try {
    if (task.repositoryTargets) {
      const [role, ...parts] = request.query.path.split('/'), group = repositoryGroups(task.repositoryTargets).find(group => group[0].role === role)
      if (!group || !task.changes?.includes(request.query.path)) throw new Error('文件不在本次交付范围内')
      return response.json({ diff: await fileDiff(targetTask(task, task.workspace, group), parts.join('/')) })
    }
    return response.json({ diff: await fileDiff(task, request.query.path) })
  } catch (error) {
    return response.status(400).json({ error: error instanceof Error ? error.message : '无法读取文件差异' })
  }
})

registerTaskCreation(app, { root, store, gate: launchGate, dispatch: (...args) => { void worker.execute(...args) } })

app.put('/api/tasks/:id/model', async (request, response) => {
  const task = response.locals.task as CodingTask
  if (!task || !ownsTask(task, sessionUser(request)?.ownerId)) return response.status(404).json({ error: '任务不存在' })
  try {
    const user = await authenticatedUser(request)
    if (!user) return response.status(401).json({ error: 'Copilot 登录已失效，请重新登录' })
    const { modelId, expectedRevision } = request.body || {}
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== (task.modelRevision || 0)) return response.status(409).json({ error: '模型选择已更新，请刷新任务后重试', task: await committedTask(task.id) })
    const selected = validateModel(modelId, modelId === 'auto' ? [] : await availableModels(user.token), task.designNames.length > 0, { requireAgentSession: true })
    const latest = (await store.loadTask(task.id))!
    if (expectedRevision !== (latest.modelRevision || 0)) return response.status(409).json({ error: '模型选择已更新，请刷新任务后重试', task: await committedTask(task.id) })
    if (selected === latest.modelId) return response.json(await committedTask(task.id))
    const revision = (latest.modelRevision || 0) + 1
    const now = new Date().toISOString()
    const previous = latest.modelId || latest.activeModelId || defaultModel()
    store.update(task.id, { modelId: selected, modelRevision: revision, modelHistory: [...(latest.modelHistory || []).map((change) => !change.appliedAt && !change.supersededAt ? { ...change, supersededAt: now } : change), { at: now, from: previous, to: selected, revision }] })
    store.entry(task.id, 'info', `用户已选择模型 ${selected}，将在下一次 Copilot 对话中使用`)
    return response.json(await committedTask(task.id))
  } catch (error) { return response.status(400).json({ error: error instanceof Error ? error.message : '无法切换模型' }) }
})

app.post('/api/tasks/:id/answer', async (request, response) => {
  const task = response.locals.task as CodingTask
  if (!task || !ownsTask(task, sessionUser(request)?.ownerId)) {
    return response.status(404).json({ error: '任务不存在' })
  }
  const answer = request.body?.answer
  if (typeof answer !== 'string' || !answer.trim() || answer.length > 3000) {
    return response.status(400).json({ error: '请输入不超过 3000 字的回答' })
  }
  if (!worker.answer(request.params.id, answer.trim())) {
    return response.status(409).json({ error: '任务没有待回答的问题，或回答不属于提供的选项' })
  }
  return response.json(await committedTask(task.id))
})

app.post(['/api/tasks/:id/accept', '/api/tasks/:id/self-test'], (request, response) => {
  const task = response.locals.task as CodingTask
  if (!task || !ownsTask(task, sessionUser(request)?.ownerId)) return response.status(404).json({ error: '任务不存在' })
  return response.status(409).json({ error: '编码自测已归档，只读保留历史。请在独立用例设计或自动化执行中创建新记录。' })
})

app.post(['/api/tasks/:id/publication/refresh', '/api/tasks/:id/publication/confirm', '/api/tasks/:id/publication/skip'], async (request, response, next) => {
  const task = response.locals.task as CodingTask
  if (!task?.repositoryTargets) return next()
  if (!ownsTask(task, sessionUser(request)?.ownerId)) return response.status(404).json({ error: '任务不存在' })
  if (publishing.has(task.id) || worker.isRunning(task.id)) return response.status(409).json({ error: '正在处理本任务，请稍后重试' })
  publishing.add(task.id)
  try {
    if (!await authenticatedUser(request)) return response.status(401).json({ error: '登录已失效' })
    await deliverRepository(store, (await store.loadTask(task.id))!, root, request.path.split('/').at(-1)!, request.body)
    return response.json(await committedTask(task.id))
  } catch (error) { return response.status(409).json({ error: error instanceof Error ? error.message : '分仓交付失败' }) }
  finally { publishing.delete(task.id) }
})

app.post('/api/tasks/:id/publication/refresh', async (request, response) => {
  const task = response.locals.task as CodingTask
  if (!task || !ownsTask(task, sessionUser(request)?.ownerId)) return response.status(404).json({ error: '任务不存在' })
  if (task.status !== 'PUBLISH_PENDING' || publishing.has(task.id) || worker.isRunning(task.id)) return response.status(409).json({ error: '任务尚未准备好刷新待推送清单' })
  if (task.publication?.commit) return response.status(409).json({ error: '本地提交已创建，不能重新选择文件；可重试推送或跳过' })
  if (task.workspace !== join(root, 'workspaces', task.id)) return response.status(409).json({ error: '任务工作目录不可用' })
  publishing.add(task.id)
  try {
    if (!await authenticatedUser(request)) return response.status(401).json({ error: 'Copilot 登录已失效，请重新登录' })
    if (task.publication?.baseCommit && await run('git', ['rev-parse', 'HEAD'], task.workspace, 15_000) !== task.publication.baseCommit) {
      return response.status(409).json({ error: '本地提交已经产生，请重试确认推送，不能刷新审批清单' })
    }
    const publication = await publicationSnapshot(task, task.workspace)
    store.update(task.id, { publication, changes: publication.files })
    return response.json(await committedTask(task.id))
  } catch (error) {
    store.update(task.id, { publication: { files: [], snapshot: '', error: error instanceof Error ? error.message : String(error) } })
    return response.status(409).json({ error: error instanceof Error ? error.message : '无法刷新待推送清单' })
  } finally { publishing.delete(task.id) }
})

app.post('/api/tasks/:id/publication/confirm', async (request, response) => {
  const task = response.locals.task as CodingTask
  if (!task || !ownsTask(task, sessionUser(request)?.ownerId)) return response.status(404).json({ error: '任务不存在' })
  if (task.status !== 'PUBLISH_PENDING' || publishing.has(task.id) || worker.isRunning(task.id)) return response.status(409).json({ error: '任务尚未准备好推送' })
  if (task.workspace !== join(root, 'workspaces', task.id)) return response.status(409).json({ error: '任务工作目录不可用' })
  if (typeof request.body?.snapshot !== 'string' || !/^[a-f0-9]{64}$/.test(request.body.snapshot)) return response.status(400).json({ error: '请先刷新并确认待推送清单' })
  publishing.add(task.id)
  try {
    if (!await authenticatedUser(request)) return response.status(401).json({ error: 'Copilot 登录已失效，请重新登录' })
    await store.flush()
    const commit = await publishBranch(task, task.workspace, request.body.snapshot, async (saved) => {
      store.update(task.id, { publication: { ...task.publication!, commit: saved, error: undefined } })
      await store.flush()
    })
    await finishCodingPublication(store, task, { ...task.publication!, commit, pushedAt: new Date().toISOString(), error: undefined })
    return response.json(await committedTask(task.id))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    store.update(task.id, { publication: { ...task.publication!, error: message } })
    store.entry(task.id, 'error', `推送未完成：${message}`)
    return response.status(409).json({ error: message })
  } finally { publishing.delete(task.id) }
})

app.post('/api/tasks/:id/publication/skip', async (request, response) => {
  const task = response.locals.task as CodingTask
  if (!task || !ownsTask(task, sessionUser(request)?.ownerId)) return response.status(404).json({ error: '任务不存在' })
  if (task.status !== 'PUBLISH_PENDING' || task.publication?.pushedAt || publishing.has(task.id) || worker.isRunning(task.id)) return response.status(409).json({ error: '任务尚未准备好跳过推送' })
  if (task.workspace !== join(root, 'workspaces', task.id)) return response.status(409).json({ error: '任务工作目录不可用' })
  if (request.body?.skip !== true) return response.status(400).json({ error: '请明确确认跳过推送' })
  publishing.add(task.id)
  try {
    if (!await authenticatedUser(request)) return response.status(401).json({ error: 'Copilot 登录已失效，请重新登录' })
    await finishCodingPublication(store, task, { ...task.publication!, skipped: true, error: undefined })
    return response.json(await committedTask(task.id))
  } catch (error) {
    return response.status(409).json({ error: error instanceof Error ? error.message : '无法完成本地交付' })
  } finally { publishing.delete(task.id) }
})

app.post('/api/tasks/:id/resume', async (request, response) => {
  const task = response.locals.task as CodingTask
  if (!task || !ownsTask(task, sessionUser(request)?.ownerId)) return response.status(404).json({ error: '任务不存在' })
  if (task.status !== 'FAILED' || !task.workflow && (task.publication?.pushedAt || task.publication?.skipped || task.selfTestPlanningStatus) || worker.isRunning(task.id)) return response.status(409).json({ error: '只有已停止的编码失败任务可以继续，历史自测只读' })
  if (await store.hasBusyTasks()) return response.status(409).json({ error: '请等待当前任务结束' })
  const guidance = request.body?.guidance
  if (typeof guidance !== 'string' || !guidance.trim() || guidance.length > 3000) return response.status(400).json({ error: '请输入 1 至 3000 字的补充说明' })
  const workspace = join(root, 'workspaces', task.id)
  if (task.repositoryTargets ? (task.workspace !== undefined && task.workspace !== workspace) || Object.values(task.publications ?? {}).some(item => item.commit || item.skipped || item.pushedAt) : task.workspace !== workspace || !task.createdBranch) return response.status(409).json({ error: '原工作目录或交付状态不允许继续编码' })
  try {
    const user = await authenticatedUser(request)
    if (!user) return response.status(401).json({ error: 'Copilot 登录已失效，请重新登录' })
    if (!task.repositoryTargets) {
      await access(workspace)
      const branch = await run('git', ['branch', '--show-current'], workspace, 15_000)
      if (branch.trim() !== task.createdBranch) return response.status(409).json({ error: '任务分支已改变，请检查工作目录后重新创建任务' })
    } else if (task.workspace) {
      await Promise.all(repositoryGroups(task.repositoryTargets).map(group => access(join(workspace, group[0].role))))
    }
    const prdPath = join(root, 'uploads', task.id, `prd${extname(task.prdName).toLowerCase()}`)
    const designPaths = task.designNames.map((name, index) => join(root, 'uploads', task.id, `design-${index}${extname(name).toLowerCase()}`))
    await Promise.all([prdPath, ...designPaths].map((path) => access(path)))
    store.update(task.id, { status: 'CODING', question: undefined })
    store.entry(task.id, 'answer', `用户补充说明：${guidance.trim()}`)
    void worker.execute(task, prdPath, designPaths, user.token, guidance.trim(), false, request.body?.allowNewSession === true)
    return response.json(await committedTask(task.id))
  } catch (error) {
    return response.status(409).json({ error: error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT' ? '原工作目录或附件不存在，请重新创建任务' : '无法继续任务，请检查原工作目录' })
  }
})

app.use((error: Error, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  response.status(error instanceof TaskStorageError ? 503 : 400).json({ error: error.message })
})

const port = Number(process.env.PORT || 3001)
async function closeStorage(): Promise<void> {
  try { await uiDesignService?.close() }
  finally {
    try { await uiDesignStorage.close() }
    finally {
      try { await requirementsService?.close() }
      finally {
        try { await requirementsStorage.close() }
        finally { try { await testingStorage.close() } finally { await storage.close() } }
      }
    }
  }
}
const listening = startup.begin('API 端口监听')
const server = app.listen(port, '127.0.0.1', (error?: Error) => {
  if (error) return
  listening.complete()
  console.log(`API listening on http://127.0.0.1:${port} (storage: ${storage.backend})`)
})
server.on('error', (error) => {
  listening.fail(error)
  console.error(startupErrorCode(error) === 'EADDRINUSE' ? `[startup] API 端口 ${port} 已被占用，请停止原后台实例` : '[startup] API 监听失败，请根据错误代码检查端口与监听权限')
  void startup.run('监听失败后释放存储', closeStorage).catch(() => {}).finally(() => process.exit(1))
})
let shuttingDown = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`[shutdown] 收到 ${signal}，正在关闭 API 与存储`)
    server.close()
    void startup.run('关闭存储与保存待写入任务', closeStorage).then(() => process.exit(0)).catch(() => {
      console.error('后台关闭时任务数据未能保存，请检查数据库')
      process.exit(1)
    })
  })
}