export type AiErrorCode =
  | 'AUTH_INVALID'
  | 'RATE_LIMITED'
  | 'QUOTA_EXCEEDED'
  | 'CONTEXT_TOO_LONG'
  | 'MODEL_UNAVAILABLE'
  | 'CAPABILITY_UNSUPPORTED'
  | 'TIMEOUT'
  | 'CONTENT_FILTERED'
  | 'TRANSIENT_UPSTREAM'
  | 'INVALID_RESPONSE'
  | 'CANCELLED'
  | 'UNKNOWN'

const RETRYABLE_CODES = new Set<AiErrorCode>([
  'RATE_LIMITED',
  'MODEL_UNAVAILABLE',
  'TIMEOUT',
  'TRANSIENT_UPSTREAM',
])

export class AiProviderError extends Error {
  readonly retryable: boolean

  constructor(
    readonly code: AiErrorCode,
    message: string,
    readonly details: {
      providerId?: string
      model?: string
      status?: number
      cause?: unknown
    } = {},
  ) {
    super(message)
    this.name = 'AiProviderError'
    this.retryable = RETRYABLE_CODES.has(code)
  }
}

export function redactSecret(text: string, secrets: readonly (string | undefined)[] = []): string {
  let clean = text
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      clean = clean.split(secret).join('[REDACTED]')
    }
  }
  return clean.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
}

export function classifyHttpStatus(status: number, bodyText: string): AiErrorCode {
  const lower = bodyText.toLowerCase()
  if (status === 401 || status === 403) {
    if (/quota|billing|insufficient.*balance|credit/i.test(lower)) return 'QUOTA_EXCEEDED'
    return 'AUTH_INVALID'
  }
  if (status === 429) {
    if (/insufficient_quota|quota|billing|balance/i.test(lower)) return 'QUOTA_EXCEEDED'
    return 'RATE_LIMITED'
  }
  if (status === 404) return 'MODEL_UNAVAILABLE'
  if (status === 400 || status === 422) {
    if (/context.*length|maximum context|too many tokens|token limit|input.*too long/i.test(lower)) return 'CONTEXT_TOO_LONG'
    if (/content.*filter|safety|policy violation/i.test(lower)) return 'CONTENT_FILTERED'
    if (/model.*not.*found|does not exist|unsupported model/i.test(lower)) return 'MODEL_UNAVAILABLE'
    return 'INVALID_RESPONSE'
  }
  if (status === 408 || status === 504) return 'TIMEOUT'
  if (status >= 500) return 'TRANSIENT_UPSTREAM'
  return 'UNKNOWN'
}

export function normalizeAiError(
  error: unknown,
  context: { providerId?: string; model?: string; secrets?: readonly (string | undefined)[] } = {},
): AiProviderError {
  if (error instanceof AiProviderError) return error
  const rawMessage = error instanceof Error ? error.message : String(error ?? 'Unknown AI error')
  const safeMessage = redactSecret(rawMessage, context.secrets)
  const lower = safeMessage.toLowerCase()

  if ((error instanceof Error && error.name === 'AbortError') || /cancelled|aborted|已取消/i.test(lower)) {
    return new AiProviderError('CANCELLED', safeMessage, { ...context, cause: error })
  }
  if (/429|rate.?limit|too many requests/i.test(lower)) {
    return new AiProviderError('RATE_LIMITED', safeMessage, { ...context, cause: error })
  }
  if (/insufficient_quota|quota exceeded|billing|balance/i.test(lower)) {
    return new AiProviderError('QUOTA_EXCEEDED', safeMessage, { ...context, cause: error })
  }
  if (/401|403|unauthorized|invalid.*token|invalid.*api.?key|authentication/i.test(lower)) {
    return new AiProviderError('AUTH_INVALID', safeMessage, { ...context, cause: error })
  }
  if (/context.*length|maximum context|too many tokens/i.test(lower)) {
    return new AiProviderError('CONTEXT_TOO_LONG', safeMessage, { ...context, cause: error })
  }
  if (/model.*not.*found|does not exist|model.*unavailable/i.test(lower)) {
    return new AiProviderError('MODEL_UNAVAILABLE', safeMessage, { ...context, cause: error })
  }
  if (/timeout|timed out|超时|etimedout/i.test(lower)) {
    return new AiProviderError('TIMEOUT', safeMessage, { ...context, cause: error })
  }
  if (/500|502|503|504|bad gateway|service unavailable|econnreset|fetch failed/i.test(lower)) {
    return new AiProviderError('TRANSIENT_UPSTREAM', safeMessage, { ...context, cause: error })
  }
  return new AiProviderError('UNKNOWN', safeMessage, { ...context, cause: error })
}
