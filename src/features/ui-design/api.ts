import type {
  UiAsset,
  UiAssetCandidate,
  UiConfirmedRequirementSource,
  UiDesignDocument,
  UiDesignJob,
  UiStyle,
  UiStyleDetectionResult,
} from '../../../shared/ui-design'
import type { ModelOption } from '../../components/ModelPicker'
import { invalidateAuth } from '../auth/auth-session'

const root = '/api/ui-design'

export class UiDesignApiError extends Error {
  readonly status: number
  readonly code?: string
  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'UiDesignApiError'
    this.status = status
    this.code = code
  }
}

async function request<Value>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<Value> {
  const { method = options.body === undefined ? 'GET' : 'POST', body, signal } = options
  const isForm = body instanceof FormData
  const response = await fetch(path, {
    method,
    signal,
    credentials: 'same-origin',
    ...(body === undefined ? {} : {
      ...(isForm ? {} : { headers: { 'Content-Type': 'application/json' } }),
      body: isForm ? body : JSON.stringify(body),
    }),
  })
  if (response.status === 401) invalidateAuth()
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    throw new UiDesignApiError(
      typeof data?.error === 'string' ? data.error : `请求失败 (${response.status})`,
      response.status,
      typeof data?.code === 'string' ? data.code : undefined,
    )
  }
  if (data === null) throw new UiDesignApiError('服务端未返回有效 JSON', response.status)
  return data as Value
}

export const uiDesignApi = {
  listModels(signal?: AbortSignal) {
    return request<{ defaultModelId: string; models: ModelOption[] }>('/api/copilot/models', { signal })
  },
  listStyles(signal?: AbortSignal) {
    return request<UiStyle[]>(`${root}/styles`, { signal })
  },
  createStyle(body: Record<string, unknown>) {
    return request<UiStyle>(`${root}/styles`, { method: 'POST', body })
  },
  detectStyleFromImage(form: FormData, signal?: AbortSignal) {
    return request<UiStyleDetectionResult>(`${root}/styles/detect-from-image`, { method: 'POST', body: form, signal })
  },
  publishStyleVersion(id: string, body: Record<string, unknown>) {
    return request<UiStyle>(`${root}/styles/${id}/versions`, { method: 'POST', body })
  },
  setStyleStatus(id: string, version: number, status: 'active' | 'archived') {
    return request<UiStyle>(`${root}/styles/${id}/status`, { method: 'PATCH', body: { version, status } })
  },
  listAssets(signal?: AbortSignal) {
    return request<UiAsset[]>(`${root}/assets`, { signal })
  },
  createAsset(body: Record<string, unknown>) {
    return request<UiAsset>(`${root}/assets`, { method: 'POST', body })
  },
  uploadImageAsset(form: FormData) {
    return request<UiAsset>(`${root}/assets/upload`, { method: 'POST', body: form })
  },
  publishAssetVersion(id: string, body: Record<string, unknown>) {
    return request<UiAsset>(`${root}/assets/${id}/versions`, { method: 'POST', body })
  },
  setAssetStatus(id: string, version: number, status: 'active' | 'archived') {
    return request<UiAsset>(`${root}/assets/${id}/status`, { method: 'PATCH', body: { version, status } })
  },
  listAssetCandidates(signal?: AbortSignal) {
    return request<{ candidates: UiAssetCandidate[]; jobs: UiDesignJob[] }>(`${root}/asset-candidates`, { signal })
  },
  generateAssetCandidates(body: Record<string, unknown>) {
    return request<UiDesignJob>(`${root}/asset-candidates/generate`, { method: 'POST', body })
  },
  reviewAssetCandidate(id: string, body: Record<string, unknown>) {
    return request<{ candidate: UiAssetCandidate; asset?: UiAsset }>(`${root}/asset-candidates/${id}/review`, { method: 'POST', body })
  },
  listConfirmedRequirements(signal?: AbortSignal) {
    return request<UiConfirmedRequirementSource[]>(`${root}/requirement-sources`, { signal })
  },
  listDocuments(signal?: AbortSignal) {
    return request<UiDesignDocument[]>(`${root}/documents`, { signal })
  },
  getDocument(id: string, signal?: AbortSignal) {
    return request<UiDesignDocument>(`${root}/documents/${id}`, { signal })
  },
  createDocument(body: Record<string, unknown>) {
    return request<UiDesignDocument>(`${root}/documents`, { method: 'POST', body })
  },
  createDocumentFromRequirement(body: Record<string, unknown>) {
    return request<UiDesignDocument>(`${root}/documents/from-requirement`, { method: 'POST', body })
  },
  duplicateDocument(id: string) {
    return request<UiDesignDocument>(`${root}/documents/${id}/duplicate`, { method: 'POST', body: {} })
  },
  updateDocumentDraft(id: string, body: Record<string, unknown>) {
    return request<UiDesignDocument>(`${root}/documents/${id}`, { method: 'PATCH', body })
  },
  setDocumentStatus(id: string, version: number, status: 'active' | 'archived') {
    return request<UiDesignDocument>(`${root}/documents/${id}/status`, { method: 'PATCH', body: { version, status } })
  },
  createSnapshot(id: string, version: number, label: string) {
    return request<UiDesignDocument>(`${root}/documents/${id}/snapshots`, { method: 'POST', body: { version, label } })
  },
  confirmSnapshot(id: string, snapshotId: string, version: number) {
    return request<UiDesignDocument>(`${root}/documents/${id}/snapshots/${snapshotId}/confirm`, { method: 'POST', body: { version } })
  },
  startDesignGeneration(id: string, body: Record<string, unknown>) {
    return request<UiDesignDocument>(`${root}/documents/${id}/generate`, { method: 'POST', body })
  },
  cancelDocumentJob(id: string, jobId: string) {
    return request<UiDesignDocument>(`${root}/documents/${id}/jobs/${jobId}/cancel`, { method: 'POST', body: {} })
  },
  retryDocumentJobSlot(id: string, jobId: string, slotId: string) {
    return request<UiDesignDocument>(`${root}/documents/${id}/jobs/${jobId}/slots/${slotId}/retry`, { method: 'POST', body: {} })
  },
  resolveCandidate(id: string, candidateId: string, body: Record<string, unknown>) {
    return request<UiDesignDocument>(`${root}/documents/${id}/candidates/${candidateId}/resolve`, { method: 'POST', body })
  },
  exportUrl(id: string, format: 'json' | 'markdown', snapshotId?: string) {
    const query = new URLSearchParams({ format })
    if (snapshotId) query.set('snapshotId', snapshotId)
    return `${root}/documents/${id}/export?${query.toString()}`
  },
  fileUrl(fileId: string) {
    return `${root}/files/${fileId}`
  },
}
