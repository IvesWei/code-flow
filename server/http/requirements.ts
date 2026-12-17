import type { Express, Request, Response } from 'express'
import multer from 'multer'
import { readRequirementScreenshot } from '../requirements/artifacts.js'
import type { RequirementRepository } from '../../shared/requirements.js'
import type { TestingRepository } from '../../shared/testing.js'
import type { UiDesignRepository } from '../../shared/ui-design.js'
import { allowedWorkbenchOrigin } from '../security/access.js'
import type { RequirementCodingHandoff } from '../requirements/coding-handoff.js'
import type { DesignHandoff } from '../testing/design-handoff.js'
import { uploadName } from '../tasks/upload-name.js'
import { SOURCE_MAX_BYTES } from '../requirements/sources.js'
import { readSourceFile } from '../requirements/sources.js'
import { RequirementService, RequirementServiceError, requirementObject } from '../requirements/service.js'
import { RequirementContractError, RequirementConflictError, RequirementStorageUnavailableError } from '../requirements/repository.js'

export interface RequirementsRouteOptions {
  root: string
  authenticate(request: Request): Promise<{ ownerId: number; token: string; login?: string } | undefined>
  service?: RequirementService
  coding?: RequirementCodingHandoff
  design?: DesignHandoff
  uiDesign?: UiDesignRepository
  testing?: Pick<TestingRepository, 'list' | 'get'>
  unavailableReason?: string
}
type RequirementRequest = Request<{ id: string; jobId: string; screenId: string; entryId: string; candidateId: string; commentId: string }>
function sendError(response: Response, error: unknown) {
  if (error instanceof RequirementServiceError) return response.status(error.statusCode).json({ error: error.message, ...(error.code ? { code: error.code } : {}) })
  if (error instanceof RequirementConflictError) return response.status(409).json({ error: 'Project changed; refresh and retry' })
  if (error instanceof RequirementContractError) return response.status(400).json({ error: 'Invalid requirement data' })
  if (error instanceof RequirementStorageUnavailableError) return response.status(503).json({ error: 'Requirement storage unavailable' })
  if (error instanceof SyntaxError || error instanceof multer.MulterError || (error as { status?: number })?.status === 400) return response.status(400).json({ error: 'Invalid request body or upload' })
  if ((error as { status?: number })?.status === 413) return response.status(413).json({ error: 'Request body too large' })
  return response.status(503).json({ error: 'Requirements operation unavailable; check sources, artifacts and storage' })
}
function mutation(value: unknown, fields: string[], multipart = false) {
  const body = requirementObject(value, ['version', ...fields])
  const expectedVersion = multipart && typeof body.version === 'string' && /^[1-9]\d{0,15}$/.test(body.version) ? Number(body.version) : body.version
  const { version: _version, ...rest } = body
  return { ...rest, expectedVersion }
}
export function registerRequirementsRoutes(app: Express, repository: RequirementRepository | undefined, options: RequirementsRouteOptions): RequirementService | undefined {
  const service = options.service ?? (repository ? new RequirementService(repository, options.root, { uiDesign: options.uiDesign, testing: options.testing }) : undefined)
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: SOURCE_MAX_BYTES, files: 7, fields: 1, parts: 8, fieldSize: 32 } }).array('files', 7)
  type User = { ownerId: number; token: string; login?: string }
  const route = (method: 'get' | 'post' | 'patch' | 'put', path: string, action: (request: RequirementRequest, response: Response, user: User) => Promise<unknown>) => {
    app[method](`/api/requirements/projects${path}`, async (request: RequirementRequest, response) => {
      response.set('Cache-Control', 'no-store')
      response.set('X-Content-Type-Options', 'nosniff')
      try {
        if (!allowedWorkbenchOrigin(request.get('origin'))) throw new RequirementServiceError(403, 'Untrusted request Origin')
        const user = await options.authenticate(request)
        if (!user || !Number.isSafeInteger(user.ownerId) || user.ownerId < 1) throw new RequirementServiceError(401, 'Authentication required')
        if (!service || options.unavailableReason) throw new RequirementServiceError(503, 'Requirements storage unavailable; verify schema, permissions and runtime lease')
        return await action(request, response, user)
      } catch (error) { return sendError(response, error) }
    })
  }
  route('get', '', async (_request, response, user) => response.json(await service!.list(user.ownerId)))
  route('post', '', async (request, response, user) => response.status(201).json(await service!.create(user.ownerId, request.body, user.token)))
  route('get', '/:id', async (request, response, user) => response.json(await service!.detailWithSourceProvenance(user.ownerId, request.params.id)))
  route('patch', '/:id/repository', async (request, response, user) => response.json(await service!.configureRepository(user.ownerId, request.params.id, mutation(request.body, ['repository', 'branch', 'directory', 'role']))))
  route('get', '/:id/coding', async (request, response, user) => {
    const { revision } = requirementObject(request.query, ['revision'])
    if (typeof revision !== 'string') throw new RequirementServiceError(400, '请选择设计修订')
    if (!options.coding) throw new RequirementServiceError(503, '编码工作台不可用')
    return response.json({ task: await options.coding.lookup(service!, user.ownerId, request.params.id, revision) })
  })
  route('post', '/:id/planning', async (request, response, user) => {
    const body = mutation(request.body, ['revisionId']), revisionId = request.body.revisionId
    if (typeof revisionId !== 'string') throw new RequirementServiceError(400, '请选择需求修订')
    if (!options.design) throw new RequirementServiceError(503, '用例设计存储不可用')
    const current = await service!.detail(user.ownerId, request.params.id)
    const linked = current.planningHandoffs?.find(link => link.revisionId === revisionId)
    if (linked) return response.json({ id: linked.planningId })
    const { project, revision } = await service!.planningInput(user.ownerId, current.id, revisionId, body.expectedVersion)
    const draft = await options.design.fromRequirement(project, revision)
    await service!.linkPlanning(user.ownerId, current.id, revisionId, project.version, draft.id)
    return response.status(201).json({ id: draft.id })
  })
  route('post', '/:id/coding', async (request, response, user) => {
    if (!options.coding) throw new RequirementServiceError(503, '编码工作台不可用')
    const result = await options.coding.start(service!, user.ownerId, request.params.id, mutation(request.body, ['revisionId', 'repository', 'branch', 'directory', 'modelId', 'baseCommit', 'reviewedHead', 'repositories']), user.token)
    return response.status(result.kind === 'task' && result.created ? 201 : 200).json(result)
  })
  route('patch', '/:id/preview', async (request, response, user) => response.json(await service!.configurePreview(user.ownerId, request.params.id, mutation(request.body, ['origin', 'entryPaths']), user.token)))
  route('get', '/:id/existing-pages/:screenId', async (request, response, user) => {
    const query = requirementObject(request.query, ['revision'])
    const project = await service!.detail(user.ownerId, request.params.id)
    const page = project.revisions.find(revision => revision.id === query.revision)?.existingPages?.find(page => page.image.id === request.params.screenId)
    if (!page) throw new RequirementServiceError(404, 'Existing page capture not found')
    const file = await readSourceFile(options.root, user.ownerId, project.id, page.image)
    return response.type('png').send(file.buffer)
  })
  route('get', '/:id/source-reconstructions/:screenId', async (request, response, user) => {
    const query = requirementObject(request.query, ['revision'])
    const project = await service!.detail(user.ownerId, request.params.id)
    const entry = project.revisions.find(revision => revision.id === query.revision)?.capturePlan?.sourceFallback?.images?.find(entry => entry.image.id === request.params.screenId)
    if (!entry) throw new RequirementServiceError(404, 'Source reconstruction not found')
    const file = await readSourceFile(options.root, user.ownerId, project.id, entry.image)
    return response.type('png').send(file.buffer)
  })
  route('post', '/:id/sources', async (request, response, user) => {
    await service!.detail(user.ownerId, request.params.id)
    const multipart = !!request.is('multipart/form-data')
    if (multipart) await new Promise<void>((resolve, reject) => upload(request, response, error => error ? reject(error) : resolve()))
    const body = mutation(request.body, multipart ? [] : ['url'], multipart)
    const files = multipart ? (request.files as Express.Multer.File[] || []).map(file => ({ name: uploadName(file.originalname), buffer: file.buffer })) : []
    return response.json(await service!.addSources(user.ownerId, request.params.id, body, files, user.token))
  })
  route('get', '/:id/context-catalog', async (request, response, user) => response.json(await service!.listContextCatalog(user.ownerId, request.params.id)))
  route('post', '/:id/context-sources', async (request, response, user) => response.status(201).json(await service!.importContextSource(user.ownerId, request.params.id, mutation(request.body, ['kind', 'targetId', 'revisionId', 'snapshotId']))))
  route('post', '/:id/code-snapshot', async (request, response, user) => response.json(await service!.addCodeSnapshot(user.ownerId, request.params.id, mutation(request.body, ['files']))))
  route('post', '/:id/remote-code-snapshot', async (request, response, user) => {
    const controller = new AbortController()
    const disconnect = () => { if (!response.writableEnded) controller.abort() }
    response.once('close', disconnect)
    try { return response.json(await service!.addRemoteCodeSnapshot(user.ownerId, request.params.id, mutation(request.body, ['repository', 'branch', 'directory', 'role']), controller.signal)) }
    finally { response.removeListener('close', disconnect) }
  })
  route('patch', '/:id/settings', async (request, response, user) => response.json(await service!.updateSettings(user.ownerId, request.params.id, mutation(request.body, ['clarificationMode', 'webResearchEnabled']))))
  route('post', '/:id/answers', async (request, response, user) => response.json(await service!.answers(user.ownerId, request.params.id, mutation(request.body, ['answers', 'autoContinue']), user.token)))
  route('patch', '/:id/prd', async (request, response, user) => response.json(await service!.editPrd(user.ownerId, request.params.id, mutation(request.body, ['prd', 'editMode']))))
  route('patch', '/:id/rich-doc', async (request, response, user) => response.json(await service!.saveRichDoc(user.ownerId, request.params.id, mutation(request.body, ['richDoc', 'editMode']))))
  route('post', '/:id/rich-doc/ai', async (request, response, user) => {
    const controller = new AbortController()
    const disconnect = () => { if (!response.writableEnded) controller.abort() }
    response.once('close', disconnect)
    try { return response.json(await service!.inlineRewriteRichDoc(user.ownerId, request.params.id, mutation(request.body, ['revisionId', 'action', 'selectedText', 'instruction', 'surroundingContext', 'requirementId']), user.token, controller.signal)) }
    finally { response.removeListener('close', disconnect) }
  })
  route('post', '/:id/rich-doc/align', async (request, response, user) => {
    const controller = new AbortController()
    const disconnect = () => { if (!response.writableEnded) controller.abort() }
    response.once('close', disconnect)
    try { return response.json(await service!.alignRichDocToPrd(user.ownerId, request.params.id, mutation(request.body, ['revisionId']), user.token, controller.signal)) }
    finally { response.removeListener('close', disconnect) }
  })
  route('post', '/:id/revisions/draft', async (request, response, user) => response.status(201).json(await service!.forkDraftRevision(user.ownerId, request.params.id, mutation(request.body, []))))
  route('post', '/:id/prd/refine', async (request, response, user) => {
    const controller = new AbortController()
    const disconnect = () => { if (!response.writableEnded) controller.abort() }
    response.once('close', disconnect)
    try { return response.json(await service!.refinePrdRequirement(user.ownerId, request.params.id, mutation(request.body, ['requirementId', 'instruction', 'commentIds', 'baseCandidateId']), user.token, controller.signal)) }
    finally { response.removeListener('close', disconnect) }
  })
  route('post', '/:id/prd/refine/:candidateId/resolve', async (request, response, user) => response.json(await service!.resolvePrdRefinement(user.ownerId, request.params.id, request.params.candidateId, mutation(request.body, ['action', 'force', 'resolveComments']))))
  route('post', '/:id/comments', async (request, response, user) => response.status(201).json(await service!.addComment(user.ownerId, request.params.id, user.login || `user-${user.ownerId}`, mutation(request.body, ['revisionId', 'anchor', 'body']))))
  route('post', '/:id/comments/:commentId/replies', async (request, response, user) => response.status(201).json(await service!.replyComment(user.ownerId, request.params.id, request.params.commentId, user.login || `user-${user.ownerId}`, mutation(request.body, ['revisionId', 'body']))))
  route('patch', '/:id/comments/:commentId', async (request, response, user) => response.json(await service!.updateCommentStatus(user.ownerId, request.params.id, request.params.commentId, mutation(request.body, ['revisionId', 'status']))))
  route('get', '/:id/ui-design-previews', async (request, response, user) => {
    const query = requirementObject(request.query, ['revision'])
    const rev = query.revision === undefined ? undefined : typeof query.revision === 'string' ? query.revision : (() => { throw new RequirementServiceError(400, 'revision 无效') })()
    return response.json(await service!.listUiDesignPreviews(user.ownerId, request.params.id, rev))
  })
  route('put', '/:id/ui-design-links', async (request, response, user) => response.json(await service!.setUiDesignLinks(user.ownerId, request.params.id, mutation(request.body, ['revisionId', 'links']))))
  route('patch', '/:id/design', async (request, response, user) => response.json(await service!.editDesign(user.ownerId, request.params.id, mutation(request.body, ['screens']))))
  route('post', '/:id/revisions', async (request, response, user) => response.json(await service!.revise(user.ownerId, request.params.id, mutation(request.body, ['instruction']))))
  route('post', '/:id/confirm', async (request, response, user) => response.json(await service!.confirm(user.ownerId, request.params.id, mutation(request.body, ['target']))))
  route('post', '/:id/jobs', async (request, response, user) => response.status(202).json(await service!.launch(user.ownerId, request.params.id, mutation(request.body, ['stage', 'instruction', 'screenId', 'revisionId', 'restartPrd']), user.token)))
  route('get', '/:id/jobs/:jobId/stream', async (request, response, user) => {
    const rawHeader = request.get('last-event-id')
    const rawQuery = typeof request.query.after === 'string' ? request.query.after : undefined
    const rawSeq = rawHeader ?? rawQuery
    let lastSeq = 0
    if (rawSeq !== undefined) {
      if (!/^\d{1,9}$/.test(rawSeq)) throw new RequirementServiceError(400, '流式游标无效')
      lastSeq = Number(rawSeq)
    }

    // Pre-check ownership & job existence before switching to SSE headers so 404 returns JSON cleanly
    let closed = false
    let cleanup: (() => void) | undefined
    let heartbeat: ReturnType<typeof setInterval> | undefined
    const pendingBeforeHeaders: string[] = []
    let headersSent = false
    let doneSeen = false

    const closeStream = () => {
      if (closed) return
      closed = true
      if (heartbeat) clearInterval(heartbeat)
      cleanup?.()
      if (!response.writableEnded) response.end()
    }

    const writeEvent = (event: import('../../shared/requirements.js').RequirementStreamEvent) => {
      if (closed) return
      const frame = `id: ${event.seq}\nevent: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`
      if (!headersSent) {
        pendingBeforeHeaders.push(frame)
        if (event.kind === 'done') doneSeen = true
        return
      }
      response.write(frame)
      if (event.kind === 'done') closeStream()
    }

    cleanup = await service!.subscribeJobStream(user.ownerId, request.params.id, request.params.jobId, lastSeq, writeEvent)

    response.status(200)
    response.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    response.flushHeaders()
    headersSent = true
    for (const frame of pendingBeforeHeaders) response.write(frame)
    pendingBeforeHeaders.length = 0
    if (doneSeen) {
      closeStream()
      return response
    }

    heartbeat = setInterval(() => {
      if (!closed && !response.writableEnded) response.write(': heartbeat\n\n')
    }, 15_000)
    heartbeat.unref()
    request.once('close', closeStream)
    return response
  })
  route('get', '/:id/jobs/:jobId/trace', async (request, response, user) => {
    const { after } = requirementObject(request.query, ['after'])
    if (after !== undefined && (typeof after !== 'string' || after.length > 96)) throw new RequirementServiceError(400, '执行记录游标无效')
    return response.json(await service!.jobTrace(user.ownerId, request.params.id, request.params.jobId, after))
  })
  route('get', '/:id/jobs/:jobId/trace/:entryId', async (request, response, user) => {
    const { offset } = requirementObject(request.query, ['offset'])
    if (typeof offset !== 'string' || !/^\d{1,8}$/.test(offset)) throw new RequirementServiceError(400, '回复位置无效')
    return response.json(await service!.jobReply(user.ownerId, request.params.id, request.params.jobId, request.params.entryId, Number(offset)))
  })
  route('post', '/:id/jobs/:jobId/cancel', async (request, response, user) => response.json(await service!.cancel(user.ownerId, request.params.id, request.params.jobId, mutation(request.body, []))))
  route('post', '/:id/jobs/:jobId/login', async (request, response, user) => response.json(await service!.login(user.ownerId, request.params.id, request.params.jobId, mutation(request.body, ['action']))))
  route('get', '/:id/exports', async (request, response, user) => {
    const query = requirementObject(request.query, ['revision', 'format', 'scope'])
    if (typeof query.revision !== 'string' || typeof query.format !== 'string') throw new RequirementServiceError(400, 'Specify revision and format')
    const artifact = await service!.export(user.ownerId, request.params.id, query.revision, query.format, query.scope)
    response.set('Content-Disposition', `attachment; filename="${artifact.filename}"`)
    response.set('Content-Security-Policy', "default-src 'none'; sandbox")
    return response.type(artifact.contentType).send(artifact.buffer)
  })
  route('get', '/:id/screenshots/:screenId', async (request, response, user) => {
    const query = requirementObject(request.query, ['revision'])
    if (typeof query.revision !== 'string' || !/^[a-f0-9-]{36}$/.test(request.params.screenId)) throw new RequirementServiceError(400, 'Invalid screenshot identity')
    const project = await service!.detail(user.ownerId, request.params.id)
    const revision = project.revisions.find(item => item.id === query.revision)
    if (!revision?.screenshots?.some(item => item.screenId === request.params.screenId)) throw new RequirementServiceError(404, 'Screenshot not found')
    const image = await readRequirementScreenshot(project, revision, request.params.screenId, options.root)
    return response.type('png').send(image)
  })
  return service
}