import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath, unlink, writeFile } from 'node:fs/promises'
import { extname, isAbsolute, join, relative } from 'node:path'
import type { Express, Request, Response } from 'express'
import multer from 'multer'
import type { TaskStore } from '../tasks/store.js'
import type { DesignHandoff } from '../testing/design-handoff.js'
import type { CasePackage, ExecutionInput, PlanningInput, TestingRepository, TestingSource } from '../../shared/testing.js'
import { availableModels, validateModel } from '../execution/models.js'
import { allowedWorkbenchOrigin } from '../security/access.js'
import { uploadName } from '../tasks/upload-name.js'
import { CasePlanningService, PlanningError } from '../testing/planning-service.js'
import { planningDigest } from '../testing/planning-model.js'
import { importCasePackage } from '../testing/package-import.js'
import { ExecutionError, TestExecutionService } from '../testing/execution-service.js'
import { BrowserEnvironmentValidationError, type BrowserEnvironmentIssue } from '../testing/browser-environment.js'
import { TESTING_LIST_LIMIT, TestingConflictError, TestingContractError, TestingStorageUnavailableError } from '../testing/repository.js'
import { parseExecutionBindingApproval } from './execution-binding.js'
import { buildCaseExecutionFingerprint } from '../verification/playwright-test.js'
type ExecutionService = Pick<TestExecutionService, 'create' | 'prepare' | 'binding' | 'approve' | 'start' | 'cancel' | 'report'>
  & Partial<Pick<TestExecutionService, 'implement' | 'install' | 'listEnvironments' | 'checkEnvironment' | 'listBrowserEnvironments' | 'createBrowserEnvironment' | 'updateBrowserEnvironment' | 'deleteBrowserEnvironment' | 'browserSession' | 'browserSessionOpen' | 'approveBrowserCase' | 'generateBrowserSourcePlans' | 'approveBrowserSourcePlans' | 'startBrowser'>>

export interface TestingRouteOptions {
  root: string
  codingStore?: Pick<TaskStore, 'loadTask' | 'update' | 'flush'>
  design?: DesignHandoff
  authenticate: (request: Request) => Promise<{ ownerId: number; token: string } | undefined>
  planning?: Pick<CasePlanningService, 'create' | 'generate' | 'publish' | 'cancel'> & Partial<Pick<CasePlanningService, 'detail' | 'answer' | 'editCase' | 'publishScope'>>
  execution?: ExecutionService
  unavailableReason?: string
  availableModels?: typeof availableModels
  importPackage?: (ownerId: number, value: unknown, token: string) => Promise<CasePackage>
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

const maxFileSize = 12 * 1024 * 1024
const extensions = new Set(['.md', '.txt', '.pdf', '.png', '.jpg', '.jpeg', '.webp'])
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}'
const storageMessage = '测试存储不可用，请检查测试模块表结构及存储权限后重试；不会回退到其他存储。'
const planningErrors = {
  NOT_FOUND: [404, '规划不存在或无权访问。'], INVALID_INPUT: [400, '规划输入或来源无效，请检查文件和字段。'],
  CONFLICT: [409, '记录已变化或操作进行中，请刷新后重试。'], SOURCE_CHANGED: [409, '来源已变化，请重新上传并生成。'],
  UNQUALIFIED: [409, '请先完成用例生成与合格的设计审查，再发布。'], CANCELLED: [409, '操作已取消，请刷新记录。'],
  NEEDS_INPUT: [409, '请补充需求或规划指令后重新生成。'], MODEL_FAILED: [502, '模型调用失败，请查看已保存草稿并重试。'], STORAGE_FAILED: [503, storageMessage],
  BASELINE_INVALID: [502, '模型返回的需求基线格式无效，一次格式修正后仍未通过校验；尚未进入用例生成，请重新生成。'],
  REVIEW_INVALID: [502, '设计审查返回格式无效，已保存的草稿检查点仍可使用，请重新审查。'],
} as const

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, '请提交有效的 JSON 对象。')
  return value as Record<string, unknown>
}

function errorResponse(response: Response, error: unknown) {
  if (error instanceof HttpError) return response.status(error.status).json({ error: error.message })
  if (error instanceof PlanningError) {
    const [status, message] = planningErrors[error.code]
    if (error.code === 'INVALID_INPUT' && error.field) {
      const fields: Record<NonNullable<PlanningError['field']>, string> = {
        title: '规划标题不能为空，且不能超过 200 个字符。',
        requirements: '请填写需求正文或上传需求文档；需求正文不能超过 200000 个字符。',
        instruction: '规划指令可留空，但必须是文本且不能超过 50000 个字符。',
        modelId: '规划模型标识无效，请重新选择模型。',
        sources: '来源文件无效、不可读取或已不存在，请移除后重新上传；请勿上传凭证或密钥文件。',
        referenceRepository: '参考仓库须为 GitHub HTTPS 仓库首页地址，例如 https://github.com/owner/repo；不要填写分支页面、查询参数或账号凭证。不需要参考仓库时可留空。',
        referenceBranch: '参考分支须与参考仓库一起填写，且不能包含空格、连续点号或以连字符开头；不指定分支时可留空。',
      }
      return response.status(status).json({ error: fields[error.field], field: error.field })
    }
    return response.status(status).json({ error: message })
  }
  if (error instanceof BrowserEnvironmentValidationError) {
    const issues: Record<BrowserEnvironmentIssue, string> = {
      invalid_body: '请仅填写测试环境表单支持的字段，不要提交账号或密码。',
      name: '环境名称不能为空，且不能超过 100 个字符。',
      login_url: '登录页地址无效，请填写完整的 http(s):// 地址。',
      check_url: '登录后业务页地址无效，请填写完整的 http(s):// 地址。',
      url_protocol: '外部测试站点必须使用 https://；http:// 仅支持本机 localhost、127.0.0.1 或 [::1]。',
      url_credentials: '测试地址不能包含账号、密码、查询参数（?）或锚点（#）。',
      url_origin_mismatch: '登录页地址与登录后业务页地址必须同源（协议、域名和端口一致）。',
      url_same_path: '登录页地址与登录后业务页地址的路径不能相同，请填写登录后才可访问的业务页路径。',
      static_origins: '静态资源白名单最多 8 个不同于测试站点的 HTTPS 来源。请只填写 https://域名（可含端口），不要填写通配符、路径、参数或凭证。',
      allow_cross_origin: '「允许访问非同源域名」必须为布尔值 true 或 false。',
      ready_kind: '请选择有效的登录成功标记类型。',
      ready_name: '登录成功标记名称不能为空，且不能超过 200 个字符。',
      limit: '当前账号最多可保存 50 个测试环境，请先删除不再使用的环境。',
    }
    return response.status(400).json({ error: issues[error.issue], issue: error.issue })
  }
  if (error instanceof ExecutionError) {
    const errors = {
      NOT_FOUND: [404, '执行或用例包不存在或无权访问。'], INVALID_INPUT: [400, '执行输入或绑定无效，请检查字段。'],
      CONFLICT: [409, '执行已变化或正忙，请刷新后重试或新建执行。'], UNQUALIFIED: [409, '请先发布通过设计审查的用例包。'],
      SOURCE_CHANGED: [409, '执行来源已变化，请新建执行并重新确认绑定。'],
      PREPARATION_FAILED: [503, '环境准备失败，请检查仓库、分支和本地运行依赖后重试。'], STORAGE_FAILED: [503, storageMessage],
      BROWSER_BUSY: [409, '本机已有测试浏览器在使用。请先关闭当前会话，再打开另一个批次。'],
      BROWSER_TARGET_CHANGED: [409, '此批次绑定的测试环境已变更或不再可用。请重新选择环境并创建批次。'],
      BROWSER_NOT_READY: [409, '请先在测试浏览器登录并检查，再确认所有所选用例的页面绑定或受阻原因。'],
      BROWSER_APPROVAL_INVALID: [400, '请确认全部原用例断言的页面映射，或选择明确的受阻原因。仅允许站内路径、页面控件及测试样本数据。'],
      BROWSER_DISABLED: [503, '本机 API 已禁用测试浏览器环境管理，请检查 CODEFLOW_BROWSER_LOCAL_RUNNER 配置。'],
      BROWSER_ENV_READONLY: [409, '系统登记的测试环境不能在工作台修改或删除。'],
      BROWSER_SOURCE_INVALID: [400, error.message],
      BROWSER_SOURCE_FAILED: [422, error.message],
    } as const
    const [status, message] = errors[error.code]
    return response.status(status).json({ error: message })
  }
  if (error instanceof TestingConflictError) return response.status(409).json({ error: '记录已变化，请刷新后重试。' })
  if (error instanceof TestingContractError) return response.status(400).json({ error: '测试数据格式无效，请检查输入。' })
  if (error instanceof TestingStorageUnavailableError) return response.status(503).json({ error: storageMessage })
  return response.status(503).json({ error: '测试操作暂不可用，请刷新记录并检查服务配置后重试。' })
}

async function sourceDirectory(root: string, ownerId: number): Promise<string> {
  const canonical = await realpath(root)
  let directory = canonical
  for (const part of ['testing', 'sources', String(ownerId)]) {
    directory = join(directory, part)
    await mkdir(directory, { recursive: true })
    const local = relative(canonical, await realpath(directory))
    if ((await lstat(directory)).isSymbolicLink() || isAbsolute(local) || local.split(/[\\/]/).includes('..')) throw new HttpError(400, '上传目录不安全，请检查存储目录。')
  }
  return directory
}

export function registerTestingRoutes(app: Express, repository: TestingRepository | undefined, options: TestingRouteOptions): void {
  const planning = options.planning ?? (repository ? new CasePlanningService(repository, options.root) : undefined)
  const execution: ExecutionService | undefined = options.execution ?? (repository ? new TestExecutionService(repository, options.root) : undefined)
  const importPackage = options.importPackage ?? ((ownerId: number, value: unknown, token: string) => importCasePackage(repository!, options.root, ownerId, value, token))
  const active = new Map<string, Promise<void>>()
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxFileSize, files: 7, fields: 1, parts: 8, fieldSize: 100 }, fileFilter: (_request, file, done) => {
    if (!extensions.has(extname(uploadName(file.originalname)).toLowerCase())) return done(new Error('Unsupported source extension'))
    done(null, true)
  } }).array('files', 7)
  const executionService = (): ExecutionService => execution!
  type User = { ownerId: number; token: string }
  type Action = (request: Request, response: Response, user: User) => Promise<unknown>
  const route = (method: 'get' | 'post' | 'put' | 'delete', path: string, action: Action) => app[method](`/api/testing${path}`, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    try {
      if (!allowedWorkbenchOrigin(request.get('origin'))) throw new HttpError(403, '请求来源不受信任，请从工作台重试。')
      const user = await options.authenticate(request)
      if (!user || !Number.isSafeInteger(user.ownerId) || user.ownerId <= 0) throw new HttpError(401, '请先登录后重试。')
      if (!repository) throw new HttpError(503, storageMessage)
      return await action(request, response, user)
    } catch (error) { return errorResponse(response, error) }
  })
  const owned = async <Kind extends 'project' | 'package' | 'execution'>(kind: Kind, id: string, ownerId: number) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,190}$/.test(id)) throw new HttpError(404, '记录不存在或无权访问。')
    const record = await repository!.get(kind, id, ownerId)
    if (!record || ('ownerId' in record && record.ownerId !== ownerId)) throw new HttpError(404, '记录不存在或无权访问。')
    return record
  }
  const idle = (key: string) => { if (active.has(key)) throw new HttpError(409, '操作进行中，请稍后刷新。') }
  const launch = async (kind: 'project' | 'execution', id: string, ownerId: number, work: () => Promise<unknown>, response: Response) => {
    const key = `${kind}:${ownerId}:${id}`
    idle(key)
    let settled = false
    let failure: unknown
    const operation = Promise.resolve().then(work).then(() => { settled = true }, error => { settled = true; failure = error })
    active.set(key, operation)
    void operation.finally(() => { if (active.get(key) === operation) active.delete(key) })
    await Promise.race([operation, new Promise<void>(done => setImmediate(done))])
    if (settled && failure && !(failure instanceof PlanningError && failure.code === 'NEEDS_INPUT')) throw failure
    return response.status(202).json(await owned(kind, id, ownerId))
  }

  route('post', '/sources', async (request, response, user) => {
    await new Promise<void>((done, reject) => upload(request, response, error => error ? reject(new HttpError(400, '上传失败：最多 7 个文件，每个不超过 12 MiB，仅支持 md/txt/pdf/png/jpg/webp。')) : done()))
    const files = request.files as Express.Multer.File[]
    const kind = request.body?.kind
    if (!['requirements', 'design'].includes(kind) || !files?.length || files.some(file => file.size === 0)) throw new HttpError(400, '请选择来源类型并上传支持的非空文件。')
    if (files.some(file => !(kind === 'requirements' ? /\.(?:md|txt|pdf)$/i : /\.(?:png|jpe?g|webp)$/i).test(uploadName(file.originalname)))) throw new HttpError(400, '需求来源仅支持 md/txt/pdf，设计来源仅支持 png/jpg/webp 图片。')
    const directory = await sourceDirectory(options.root, user.ownerId)
    const written: string[] = []
    try {
      const sources: TestingSource[] = []
      for (const file of files) {
        const name = uploadName(file.originalname)
        if (name.length > 200 || /[\\/]|\p{Cc}/u.test(name)) throw new HttpError(400, '文件名无效，请重命名后上传。')
        const id = randomUUID(), extension = extname(name).toLowerCase()
        const target = join(directory, `${id}${extension}`)
        await writeFile(target, file.buffer, { flag: 'wx' })
        written.push(target)
        sources.push({ id, name, kind, sha256: createHash('sha256').update(file.buffer).digest('hex'), sizeBytes: file.size, storageKey: `testing/sources/${user.ownerId}/${id}${extension}` })
      }
      return response.status(201).json(sources)
    } catch (error) { await Promise.all(written.map(file => unlink(file).catch(() => {}))); throw error }
  })
  for (const [path, kind] of [['projects', 'project'], ['packages', 'package'], ['executions', 'execution']] as const) {
    route('get', `/${path}`, async (_request, response, user) => response.set('X-Result-Limit', String(TESTING_LIST_LIMIT)).json((await repository!.list(kind, user.ownerId)).slice(0, TESTING_LIST_LIMIT)))
  }
  route('post', '/projects', async (request, response, user) => {
    const input = object(request.body) as unknown as PlanningInput
    if (!Array.isArray(input.sources) || input.sources.length > 7) throw new HttpError(400, '来源文件最多 7 个。')
    for (const source of input.sources) {
      if (!source || typeof source.storageKey !== 'string' || !new RegExp(`^testing/sources/${user.ownerId}/(${uuid})\\.(md|txt|pdf|png|jpg|jpeg|webp)$`, 'i').test(source.storageKey)
        || source.storageKey.split('/').at(-1)?.split('.')[0] !== source.id || !Number.isSafeInteger(source.sizeBytes) || source.sizeBytes <= 0 || source.sizeBytes > maxFileSize) throw new HttpError(400, '来源必须是当前账号上传的文件，请重新上传。')
      if (!(source.kind === 'requirements' ? /\.(?:md|txt|pdf)$/i : source.kind === 'design' ? /\.(?:png|jpe?g|webp)$/i : /$^/).test(source.storageKey)) throw new HttpError(400, '来源类型与文件格式不匹配。')
    }
    return response.status(201).json(await planning!.create(user.ownerId, input))
  })
  route('post', '/packages/import', async (request, response, user) => {
    const value = object(object(request.body).package)
    if (typeof value.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,190}$/.test(value.id)) {
      const existing = await repository!.get('package', value.id, user.ownerId)
      if (existing && planningDigest(existing) === planningDigest(value)) return response.json(existing)
    }
    return response.status(201).json(await importPackage(user.ownerId, value, user.token))
  })
  route('get', '/packages/:id/export', async (request, response, user) => {
    const value = await owned('package', String(request.params.id), user.ownerId)
    return response.set('Content-Disposition', `attachment; filename="package-${value.id}.json"`).json(value)
  })
  for (const [path, kind] of [['projects', 'project'], ['packages', 'package'], ['executions', 'execution']] as const) {
    route('get', `/${path}/:id`, async (request, response, user) => {
      const record = await owned(kind, String(request.params.id), user.ownerId)
      if ('packageFingerprint' in record && record.input.targetMode === 'browser') return response.json({ ...record, browserSessionOpen: executionService().browserSessionOpen?.(record) === true })
      return response.json(kind === 'project' && planning?.detail ? await planning.detail(user.ownerId, record.id) : record)
    })
  }
  route('post', '/projects/:id/generate', async (request, response, user) => {
    const id = String(request.params.id), project = await owned('project', id, user.ownerId)
    idle(`project:${user.ownerId}:${id}`)
    if (project.status === 'running') throw new HttpError(409, '规划正在进行，请稍后刷新。')
    try { validateModel(project.input.modelId, project.input.modelId === 'auto' ? [] : await (options.availableModels ?? availableModels)(user.token), project.input.sources.some(source => /\.(png|jpe?g|webp)$/i.test(source.name)), { requireAgentSession: true }) }
    catch { throw new HttpError(400, '无法使用所选模型，请检查账号权限及图片支持后重新选择。') }
    return launch('project', id, user.ownerId, () => planning!.generate(user.ownerId, id, user.token), response)
  })
  route('post', '/projects/:id/answer', async (request, response, user) => {
    const id = String(request.params.id), project = await owned('project', id, user.ownerId)
    idle(`project:${user.ownerId}:${id}`)
    if (!planning?.answer) throw new HttpError(503, '当前服务尚不支持规划问题答复。')
    const body = object(request.body)
    if (typeof body.questionId !== 'string' || typeof body.answer !== 'string' || !body.answer.trim() || body.answer.length > 3000 || !Number.isSafeInteger(body.version)) throw new HttpError(400, '请选择选项或填写不超过 3000 字的答复。')
    try { validateModel(project.input.modelId, project.input.modelId === 'auto' ? [] : await (options.availableModels ?? availableModels)(user.token), project.input.sources.some(source => /\.(png|jpe?g|webp)$/i.test(source.name)), { requireAgentSession: true }) }
    catch { throw new HttpError(400, '无法使用所选模型，请检查账号权限及图片支持。') }
    const answered = await planning.answer(user.ownerId, id, body.questionId, body.answer, body.version as number)
    return launch('project', id, user.ownerId, () => planning!.generate(user.ownerId, id, user.token, answered.draft?.repairFlow ? { mode: 'continue', version: answered.version } : undefined), response)
  })
  route('post', '/projects/:id/cases/:caseId', async (request, response, user) => {
    const id = String(request.params.id), project = await owned('project', id, user.ownerId)
    idle(`project:${user.ownerId}:${id}`)
    if (!planning?.editCase) throw new HttpError(503, '当前服务尚不支持编辑规划用例。')
    const body = object(request.body)
    if (!Number.isSafeInteger(body.version) || body.version !== project.version) throw new HttpError(409, '草稿已变化，请刷新后重新编辑。')
    if (project.status === 'running' || project.question) throw new HttpError(409, '请等待当前操作完成或先答复待确认问题。')
    if (Object.keys(body).some(key => !['version', 'caseDefinition'].includes(key))) throw new HttpError(400, '仅允许提交版本和用例定义。')
    return response.json(await planning.editCase(user.ownerId, id, String(request.params.caseId), body.version as number, body.caseDefinition))
  })
  for (const action of ['continue', 'review', 'optimize'] as const) route('post', `/projects/:id/${action}`, async (request, response, user) => {
    const id = String(request.params.id), project = await owned('project', id, user.ownerId)
    idle(`project:${user.ownerId}:${id}`)
    const body = object(request.body)
    if (!Number.isSafeInteger(body.version) || body.version !== project.version) throw new HttpError(409, '草稿已变化，请刷新后重新确认范围。')
    if (project.status === 'running' || project.question) throw new HttpError(409, '请等待当前操作完成或先答复待确认问题。')
    if (action === 'optimize' && (Object.keys(body).some(key => !['version', 'caseIds', 'reason', 'regenerate'].includes(key)) || !Array.isArray(body.caseIds) || body.caseIds.length !== 1 || body.regenerate !== undefined && typeof body.regenerate !== 'boolean')) throw new HttpError(400, '请选择一条用例并提交有效的优化或重新生成请求。')
    if (body.fullAudit !== undefined && (action !== 'review' || body.fullAudit !== true || body.caseIds !== undefined || body.reason !== undefined)) throw new HttpError(400, '全量复审不能同时指定用例范围。')
    if (body.caseIds !== undefined && (action === 'continue' || !Array.isArray(body.caseIds) || !body.caseIds.length || body.caseIds.length > 1000 || body.caseIds.some(id => typeof id !== 'string') || new Set(body.caseIds).size !== body.caseIds.length || typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 2000)) throw new HttpError(400, '请选择有效用例范围并填写不超过 2000 字的理由。')
    try { validateModel(project.input.modelId, project.input.modelId === 'auto' ? [] : await (options.availableModels ?? availableModels)(user.token), project.input.sources.some(source => /\.(png|jpe?g|webp)$/i.test(source.name)), { requireAgentSession: true }) }
    catch { throw new HttpError(400, '无法使用所选模型，请检查账号权限及图片支持。') }
    return launch('project', id, user.ownerId, () => planning!.generate(user.ownerId, id, user.token, { mode: action, version: body.version as number, ...(body.caseIds === undefined ? {} : { caseIds: body.caseIds as string[], reason: body.reason as string }), ...(action === 'optimize' && body.regenerate !== undefined ? { regenerate: body.regenerate as boolean } : {}), ...(body.fullAudit === true ? { fullAudit: true as const } : {}) }), response)
  })
  route('post', '/projects/:id/publish-scope', async (request, response, user) => {
    const id = String(request.params.id)
    await owned('project', id, user.ownerId)
    idle(`project:${user.ownerId}:${id}`)
    if (!planning?.publishScope) throw new HttpError(503, 'Scoped publication is unavailable.')
    const body = object(request.body)
    if (Object.keys(body).some(key => !['version', 'caseIds', 'reason'].includes(key)) || !Number.isSafeInteger(body.version) || Number(body.version) <= 0
      || !Array.isArray(body.caseIds) || !body.caseIds.length || body.caseIds.length > 1000 || body.caseIds.some(id => typeof id !== 'string') || new Set(body.caseIds).size !== body.caseIds.length
      || typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 2000) throw new HttpError(400, 'Invalid scoped publication version, case IDs or reason.')
    return response.json(await planning.publishScope(user.ownerId, id, body.version as number, body.caseIds as string[], body.reason))
  })
  for (const action of ['publish', 'cancel'] as const) route('post', `/projects/:id/${action}`, async (request, response, user) => {
    const id = String(request.params.id)
    await owned('project', id, user.ownerId)
    if (action === 'publish') idle(`project:${user.ownerId}:${id}`)
    return response.json(await planning![action](user.ownerId, id))
  })
  const delivery = async (owner: number, id: unknown) => {
    if (typeof id !== 'string' || !new RegExp(`^${uuid}$`, 'i').test(id)) throw new HttpError(404, '编码交付不存在')
    const task = await options.codingStore?.loadTask(id)
    if (!task || task.ownerId !== owner) throw new HttpError(404, '编码交付不存在')
    if (task.workflow !== 'coding-delivery-v1' || task.status !== 'SUCCESS') throw new HttpError(409, '请选择已完成的编码交付')
    return task
  }
  route('post', '/coding/:id/design', async (request, response, user) => {
    const task = await delivery(user.ownerId, request.params.id)
    if (!options.design) throw new HttpError(503, '用例设计存储不可用')
    const project = await options.design.fromCoding(task, user.ownerId)
    const current = await delivery(user.ownerId, task.id)
    options.codingStore!.update(task.id, { testingLinks: { ...current.testingLinks, planningProjectId: project.id } }); await options.codingStore!.flush()
    return response.json({ id: project.id })
  })
  route('get', '/execution-environments', async (_request, response, user) => response.json(executionService().listEnvironments?.(user.ownerId) ?? []))
  route('get', '/browser-environments', async (_request, response, user) => response.json(await executionService().listBrowserEnvironments?.(user.ownerId) ?? []))
  route('post', '/browser-environments', async (request, response, user) => {
    const service = executionService()
    if (!service.createBrowserEnvironment) throw new HttpError(503, '测试环境管理暂不可用。')
    return response.status(201).json(await service.createBrowserEnvironment(user.ownerId, object(request.body)))
  })
  route('put', '/browser-environments/:id', async (request, response, user) => {
    const service = executionService()
    if (!service.updateBrowserEnvironment) throw new HttpError(503, '测试环境管理暂不可用。')
    return response.json(await service.updateBrowserEnvironment(user.ownerId, String(request.params.id), object(request.body)))
  })
  route('delete', '/browser-environments/:id', async (request, response, user) => {
    const service = executionService()
    if (!service.deleteBrowserEnvironment) throw new HttpError(503, '测试环境管理暂不可用。')
    await service.deleteBrowserEnvironment(user.ownerId, String(request.params.id))
    return response.json({ deleted: true })
  })
  for (const operation of ['open', 'check', 'close', 'start'] as const) route('post', `/executions/:id/browser/${operation}`, async (request, response, user) => {
    const id = String(request.params.id), run = await owned('execution', id, user.ownerId)
    if (run.input.targetMode !== 'browser') throw new HttpError(409, '请先创建按测试环境执行的批次。')
    const body = object(request.body)
    if (typeof body.version !== 'number' || !Number.isSafeInteger(body.version)
      || (operation === 'start' ? Object.keys(body).length !== 2 || body.confirm !== true : Object.keys(body).length !== 1)) throw new HttpError(400, '请提交当前批次版本并明确确认操作，不要提交账号凭证。')
    const service = executionService()
    if (operation === 'start') {
      if (!service.startBrowser) throw new HttpError(503, '测试浏览器执行暂不可用。')
      const next = await service.startBrowser(user.ownerId, id, body.version)
      return response.status(202).json({ ...next, browserSessionOpen: service.browserSessionOpen?.(next) === true })
    }
    if (!service.browserSession) throw new HttpError(503, '测试浏览器暂不可用。')
    const next = await service.browserSession(user.ownerId, id, operation, body.version)
    return response.json({ ...next, browserSessionOpen: service.browserSessionOpen?.(next) === true })
  })
  for (const [path, operation] of [['source-plans', 'generateBrowserSourcePlans'], ['source-approval', 'approveBrowserSourcePlans']] as const) {
    route('post', `/executions/:id/browser/${path}`, async (request, response, user) => {
      const id = String(request.params.id), run = await owned('execution', id, user.ownerId)
      if (run.input.targetMode !== 'browser') throw new HttpError(409, '请先创建按测试环境执行的批次。')
      const service = executionService()
      if (!service[operation]) throw new HttpError(503, '源码辅助生成暂不可用。')
      const next = await service[operation](user.ownerId, id, request.body)
      return response.json({ ...next, browserSessionOpen: service.browserSessionOpen?.(next) === true })
    })
  }
  route('post', '/executions/:id/browser/bindings/:caseId', async (request, response, user) => {
    const id = String(request.params.id), run = await owned('execution', id, user.ownerId)
    if (run.input.targetMode !== 'browser') throw new HttpError(409, '请先创建按测试环境执行的批次。')
    const service = executionService()
    if (!service.approveBrowserCase) throw new HttpError(503, '页面绑定暂不可用。')
    const next = await service.approveBrowserCase(user.ownerId, id, String(request.params.caseId), request.body)
    return response.json({ ...next, browserSessionOpen: service.browserSessionOpen?.(next) === true })
  })
  route('post', '/executions/:id/preflight', async (request, response, user) => {
    const id = String(request.params.id)
    const run = await owned('execution', id, user.ownerId)
    if (run.input.targetMode === 'browser') throw new HttpError(409, '测试环境批次请使用浏览器登录检查。')
    idle(`execution:${user.ownerId}:${id}`)
    const service = executionService()
    if (!service.checkEnvironment) throw new HttpError(503, '运行环境预检不可用。')
    return response.json(await service.checkEnvironment(user.ownerId, id))
  })
  route('post', '/executions', async (request, response, user) => {
    const input = object(request.body) as unknown as ExecutionInput
    const value = await owned('package', String(input.caseSetId), user.ownerId)
    const task = request.body.codingTaskId === undefined ? undefined : await delivery(user.ownerId, request.body.codingTaskId)
    if (task && (!task.publication?.pushedAt || task.publication.skipped || !task.publication.commit || task.publication.commit !== input.commit || task.repository !== input.repository || task.createdBranch !== input.branch)) throw new HttpError(409, '只能送测已推送的准确提交；不能使用其他分支或本地改动')
    const run = await executionService().create(user.ownerId, input, task?.id)
    if (task) {
      options.codingStore!.update(task.id, { testingLinks: { planningProjectId: value.projectId, caseSetId: value.id, executionRunId: run.id } }); await options.codingStore!.flush()
    }
    return response.status(201).json(run)
  })
  for (const action of ['prepare', 'start', 'cancel'] as const) route('post', `/executions/:id/${action}`, async (request, response, user) => {
    const id = String(request.params.id), run = await owned('execution', id, user.ownerId)
    const service = executionService()
    if (action === 'cancel') return response.json(await service.cancel(user.ownerId, id))
    if (run.input.targetMode === 'browser') throw new HttpError(409, '测试环境批次不使用代码准备或 Playwright 脚本执行。')
    if (action === 'start' && (run.status !== 'ready' || !run.cases.some(item => item.selected) || run.cases.some(item => item.selected && !item.binding))) throw new HttpError(409, '请先准备环境并人工确认全部所选用例绑定，再开始执行。')
    if (['preparing', 'running'].includes(run.status)) throw new HttpError(409, '执行操作进行中，请稍后刷新。')
    if (action === 'start' && request.body?.debug !== undefined && request.body.debug !== true) throw new HttpError(400, '无效的调试执行请求。')
    if (action === 'start' && run.environment && run.environmentCheck?.status !== 'ready'
      && !(request.body?.debug === true && run.environmentCheck?.status === 'unverified')) throw new HttpError(409, '请先检查运行环境；版本无法核实时只能调试试跑。')
    return launch('execution', id, user.ownerId, () => action === 'prepare' ? service.prepare(user.ownerId, id, user.token) : service.start(user.ownerId, id, request.body?.debug === true), response)
  })
  route('get', '/executions/:id/report', async (request, response, user) => {
    const id = String(request.params.id)
    await owned('execution', id, user.ownerId)
    return response.json(await executionService().report(user.ownerId, id))
  })
  for (const action of ['implement', 'install'] as const) route('post', `/executions/:id/${action}`, async (request, response, user) => {
    const id = String(request.params.id), run = await owned('execution', id, user.ownerId)
    if (run.input.targetMode === 'browser') throw new HttpError(409, '测试环境批次不生成或安装脚本。')
    idle(`execution:${user.ownerId}:${id}`)
    if (['preparing', 'running'].includes(run.status)) throw new HttpError(409, '执行操作进行中，请稍后刷新。')
    if (action === 'install' && object(request.body).confirm !== true) throw new HttpError(400, '安装依赖前必须明确确认。')
    const service = executionService()
    const work = action === 'implement' ? service.implement && (() => service.implement!(user.ownerId, id, user.token)) : service.install && (() => service.install!(user.ownerId, id))
    if (!work) throw new HttpError(503, '当前执行服务暂不支持此操作。')
    return launch('execution', id, user.ownerId, work, response)
  })
  for (const method of ['get', 'post'] as const) route(method, '/executions/:id/bindings/:caseId', async (request, response, user) => {
    const id = String(request.params.id), caseId = String(request.params.caseId)
    const run = await owned('execution', id, user.ownerId)
    if (run.input.targetMode === 'browser') throw new HttpError(409, '测试环境批次请确认页面操作和断言。')
    if (!run.cases.some(item => item.caseId === caseId)) throw new HttpError(404, '用例不存在。')
    idle(`execution:${user.ownerId}:${id}`)
    if (['preparing', 'running'].includes(run.status)) throw new HttpError(409, '请等待执行空闲后确认绑定。')
    const service = executionService(), binding = await service.binding(user.ownerId, id, caseId)
    if (method === 'get') return response.json({ ...binding, caseId, caseFingerprint: buildCaseExecutionFingerprint(binding.testCase), designFingerprint: run.workspaceFingerprint })
    let approval: ReturnType<typeof parseExecutionBindingApproval>
    try { approval = parseExecutionBindingApproval(request.body, binding.manifest) }
    catch { throw new HttpError(400, '请明确确认完整的用例断言映射，不得提交服务器授权字段。') }
    return response.json({ caseId, binding: await service.approve(user.ownerId, id, caseId, approval) })
  })
}