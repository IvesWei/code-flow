import type { Express, Request, Response } from 'express'
import multer from 'multer'
import type { RequirementRepository } from '../../shared/requirements.js'
import type { UiDesignRepository } from '../../shared/ui-design.js'
import { allowedWorkbenchOrigin } from '../security/access.js'
import { uploadName } from '../tasks/upload-name.js'
import { UiDesignConflictError, UiDesignStorageUnavailableError } from '../ui-design/repository.js'
import { UiDesignService, UiDesignServiceError } from '../ui-design/service.js'
import { UI_IMAGE_MAX_BYTES, UiDesignValidationError } from '../ui-design/validation.js'

export interface UiDesignRouteOptions {
  root: string
  authenticate(request: Request): Promise<{ ownerId: number; token: string } | undefined>
  service?: UiDesignService
  requirements?: RequirementRepository
  unavailableReason?: string
}

type UiDesignRequest = Request<{ id: string; jobId: string; slotId: string; candidateId: string; snapshotId: string; fileId: string }>

function sendError(response: Response, error: unknown) {
  if (error instanceof UiDesignServiceError) return response.status(error.statusCode).json({ error: error.message, ...(error.code ? { code: error.code } : {}) })
  if (error instanceof UiDesignConflictError) return response.status(409).json({ error: '记录已被更新，请刷新后重试' })
  if (error instanceof UiDesignValidationError) return response.status(400).json({ error: error.message })
  if (error instanceof UiDesignStorageUnavailableError) return response.status(503).json({ error: 'UI 设计存储不可用' })
  if (error instanceof SyntaxError || error instanceof multer.MulterError || (error as { status?: number })?.status === 400) {
    return response.status(400).json({ error: '请求体或上传文件格式无效' })
  }
  if ((error as { status?: number })?.status === 413) return response.status(413).json({ error: '请求体超过大小限制' })
  return response.status(503).json({ error: 'UI 设计服务暂不可用，请检查存储与配置' })
}

function parseOptionalJsonArray(value: unknown): string[] | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const parsed: unknown = JSON.parse(value)
  if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'string')) {
    throw new UiDesignValidationError('字段必须是字符串数组')
  }
  return parsed as string[]
}

export function registerUiDesignRoutes(
  app: Express,
  repository: UiDesignRepository | undefined,
  options: UiDesignRouteOptions,
): UiDesignService | undefined {
  const service = options.service ?? (repository ? new UiDesignService(repository, options.root, { requirements: options.requirements }) : undefined)
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: UI_IMAGE_MAX_BYTES, files: 1, fields: 8, parts: 9, fieldSize: 4096 },
  }).single('file')
  const screenshotUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: UI_IMAGE_MAX_BYTES, files: 1, fields: 6, parts: 7, fieldSize: 32 * 1024 },
  }).single('file')

  type User = { ownerId: number; token: string }
  const route = (
    method: 'get' | 'post' | 'patch',
    path: string,
    action: (request: UiDesignRequest, response: Response, user: User) => Promise<unknown>,
  ) => {
    app[method](`/api/ui-design${path}`, async (request: UiDesignRequest, response) => {
      response.set('Cache-Control', 'no-store')
      response.set('X-Content-Type-Options', 'nosniff')
      try {
        if (request.method !== 'GET' && !allowedWorkbenchOrigin(request.get('origin'))) {
          throw new UiDesignServiceError(403, '仅允许从本地工作台提交请求')
        }
        const user = await options.authenticate(request)
        if (!user || !Number.isSafeInteger(user.ownerId) || user.ownerId < 1) {
          throw new UiDesignServiceError(401, 'Copilot 登录已失效，请重新登录')
        }
        if (!service || options.unavailableReason) {
          throw new UiDesignServiceError(503, options.unavailableReason || 'UI 设计存储不可用，请检查配置与运行租约')
        }
        return await action(request, response, user)
      } catch (error) {
        return sendError(response, error)
      }
    })
  }

  // Styles
  route('get', '/styles', async (_request, response, user) => response.json(await service!.listStyles(user.ownerId)))
  route('post', '/styles', async (request, response, user) => response.status(201).json(await service!.createStyle(user.ownerId, request.body)))
  route('post', '/styles/detect-from-image', async (request, response, user) => {
    await new Promise<void>((resolve, reject) => screenshotUpload(request, response, error => error ? reject(error) : resolve()))
    const file = request.file
    if (!file) throw new UiDesignValidationError('请上传或粘贴一张参考截图（PNG/JPG/WebP）')
    const controller = new AbortController()
    const onClose = () => { if (!response.writableEnded) controller.abort() }
    response.on('close', onClose)
    try {
      const detected = await service!.detectStyleFromImage(
        user.ownerId,
        uploadName(file.originalname),
        file.buffer,
        {
          modelId: typeof request.body?.modelId === 'string' ? request.body.modelId : undefined,
          hint: typeof request.body?.hint === 'string' ? request.body.hint : undefined,
          paletteHints: typeof request.body?.paletteHints === 'string' ? request.body.paletteHints : undefined,
          targetStyleId: typeof request.body?.targetStyleId === 'string' ? request.body.targetStyleId : undefined,
        },
        user.token,
        controller.signal,
      )
      return response.json(detected)
    } finally {
      response.off('close', onClose)
    }
  })
  route('get', '/styles/:id', async (request, response, user) => response.json(await service!.getStyle(user.ownerId, request.params.id)))
  route('post', '/styles/:id/versions', async (request, response, user) => response.json(await service!.publishStyleVersion(user.ownerId, request.params.id, request.body)))
  route('patch', '/styles/:id/status', async (request, response, user) => response.json(await service!.setStyleStatus(user.ownerId, request.params.id, request.body)))

  // Assets
  route('get', '/assets', async (_request, response, user) => response.json(await service!.listAssets(user.ownerId)))
  route('post', '/assets', async (request, response, user) => response.status(201).json(await service!.createAsset(user.ownerId, request.body)))
  route('post', '/assets/upload', async (request, response, user) => {
    await new Promise<void>((resolve, reject) => upload(request, response, error => error ? reject(error) : resolve()))
    const file = request.file
    if (!file) throw new UiDesignValidationError('请选择要上传的图片文件')
    const rawVersion = typeof request.body?.version === 'string' && /^[1-9]\d{0,15}$/.test(request.body.version)
      ? Number(request.body.version)
      : undefined
    const asset = await service!.uploadImageAsset(user.ownerId, uploadName(file.originalname), file.buffer, {
      name: typeof request.body?.name === 'string' ? request.body.name : undefined,
      description: typeof request.body?.description === 'string' ? request.body.description : undefined,
      tags: parseOptionalJsonArray(request.body?.tags),
      notes: typeof request.body?.notes === 'string' ? request.body.notes : undefined,
      compatibleStyleIds: parseOptionalJsonArray(request.body?.compatibleStyleIds),
      targetAssetId: typeof request.body?.targetAssetId === 'string' && request.body.targetAssetId.trim() ? request.body.targetAssetId.trim() : undefined,
      expectedVersion: rawVersion,
    })
    return response.status(request.body?.targetAssetId ? 200 : 201).json(asset)
  })
  route('get', '/assets/:id', async (request, response, user) => response.json(await service!.getAsset(user.ownerId, request.params.id)))
  route('post', '/assets/:id/versions', async (request, response, user) => response.json(await service!.publishAssetVersion(user.ownerId, request.params.id, request.body)))
  route('patch', '/assets/:id/status', async (request, response, user) => response.json(await service!.setAssetStatus(user.ownerId, request.params.id, request.body)))
  route('get', '/files/:fileId', async (request, response, user) => {
    const file = await service!.readOwnedImageFile(user.ownerId, request.params.fileId)
    response.set('Content-Security-Policy', "default-src 'none'; sandbox")
    return response.type(file.mimeType).send(file.buffer)
  })

  // Asset Candidates (AI generation & review)
  route('get', '/asset-candidates', async (_request, response, user) => response.json(await service!.listAssetCandidates(user.ownerId)))
  route('post', '/asset-candidates/generate', async (request, response, user) => response.status(202).json(await service!.generateAssetCandidates(user.ownerId, request.body, user.token)))
  route('post', '/asset-candidates/:id/review', async (request, response, user) => response.json(await service!.reviewAssetCandidate(user.ownerId, request.params.id, request.body)))

  // Confirmed requirements handoff listing
  route('get', '/requirement-sources', async (_request, response, user) => response.json(await service!.listConfirmedRequirements(user.ownerId)))

  // Documents
  route('get', '/documents', async (_request, response, user) => response.json(await service!.listDocuments(user.ownerId)))
  route('post', '/documents', async (request, response, user) => response.status(201).json(await service!.createDocument(user.ownerId, request.body)))
  route('post', '/documents/from-requirement', async (request, response, user) => response.status(201).json(await service!.createDocumentFromRequirement(user.ownerId, request.body)))
  route('get', '/documents/:id', async (request, response, user) => response.json(await service!.getDocument(user.ownerId, request.params.id)))
  route('post', '/documents/:id/duplicate', async (request, response, user) => response.status(201).json(await service!.duplicateDocument(user.ownerId, request.params.id)))
  route('patch', '/documents/:id', async (request, response, user) => response.json(await service!.updateDocumentDraft(user.ownerId, request.params.id, request.body)))
  route('patch', '/documents/:id/status', async (request, response, user) => response.json(await service!.setDocumentStatus(user.ownerId, request.params.id, request.body)))
  route('post', '/documents/:id/snapshots', async (request, response, user) => response.status(201).json(await service!.createSnapshot(user.ownerId, request.params.id, request.body)))
  route('post', '/documents/:id/snapshots/:snapshotId/confirm', async (request, response, user) => response.json(await service!.confirmSnapshot(user.ownerId, request.params.id, request.params.snapshotId, request.body)))
  route('post', '/documents/:id/generate', async (request, response, user) => response.status(202).json(await service!.startDesignGeneration(user.ownerId, request.params.id, request.body, user.token)))
  route('post', '/documents/:id/jobs/:jobId/cancel', async (request, response, user) => response.json(await service!.cancelDocumentJob(user.ownerId, request.params.id, request.params.jobId)))
  route('post', '/documents/:id/jobs/:jobId/slots/:slotId/retry', async (request, response, user) => response.status(202).json(await service!.retryDocumentJobSlot(user.ownerId, request.params.id, request.params.jobId, request.params.slotId, user.token)))
  route('post', '/documents/:id/candidates/:candidateId/resolve', async (request, response, user) => response.json(await service!.resolveCandidate(user.ownerId, request.params.id, request.params.candidateId, request.body)))
  route('get', '/documents/:id/export', async (request, response, user) => {
    const format = typeof request.query.format === 'string' ? request.query.format : 'json'
    const snapshotId = typeof request.query.snapshotId === 'string' && request.query.snapshotId.trim() ? request.query.snapshotId.trim() : undefined
    response.set('Content-Security-Policy', "default-src 'none'; sandbox")
    if (format === 'markdown') {
      const result = await service!.exportMarkdownSpec(user.ownerId, request.params.id, snapshotId)
      response.set('Content-Disposition', `attachment; filename="${result.filename}"`)
      return response.type('text/markdown; charset=utf-8').send(result.markdown)
    }
    const pkg = await service!.exportPackage(user.ownerId, request.params.id, snapshotId)
    response.set('Content-Disposition', `attachment; filename="ui-design-${pkg.document.id.slice(0, 8)}.json"`)
    return response.json(pkg)
  })

  return service
}
