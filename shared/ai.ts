export type AiProviderKind = 'copilot' | 'openai-compatible'

export interface AiModelOption {
  /**
   * Canonical identifier exposed to clients and persisted on tasks/projects.
   * - `'auto'` lets the AI router choose according to route rules and capabilities
   * - Copilot models keep bare IDs (e.g. `'claude-sonnet-4'`) for backward compatibility
   * - Non-Copilot providers use `<providerId>:<modelId>` (e.g. `'deepseek:deepseek-chat'`)
   */
  id: string
  name: string
  provider: string
  providerLabel: string
  providerKind: AiProviderKind
  policy?: string
  vision: boolean
  tools?: boolean
  reasoning?: boolean
  contextWindow?: number
  multiplier?: number
  /**
   * Whether this model can drive stateful local agent runtimes (coding workspace / test planning).
   * Phase 1-2 supports agent sessions on Copilot; Phase 3 can register additional agent runtimes.
   */
  supportsAgentSession?: boolean
}

export interface ParsedModelIdentifier {
  raw: string
  isAuto: boolean
  providerId: string
  modelId: string
  explicitProvider: boolean
}

const PROVIDER_PREFIX = /^([a-z0-9][a-z0-9_-]{0,31}):(.+)$/

export function parseModelIdentifier(value: string): ParsedModelIdentifier {
  const trimmed = value.trim()
  if (!trimmed || trimmed === 'auto') {
    return { raw: 'auto', isAuto: true, providerId: 'auto', modelId: 'auto', explicitProvider: false }
  }
  const match = PROVIDER_PREFIX.exec(trimmed)
  if (match) {
    const providerId = match[1]
    const modelId = match[2].trim()
    if (providerId === 'copilot' && modelId === 'auto') {
      return { raw: trimmed, isAuto: false, providerId: 'copilot', modelId: 'auto', explicitProvider: true }
    }
    return { raw: trimmed, isAuto: false, providerId, modelId, explicitProvider: true }
  }
  // Legacy unprefixed identifiers map to the Copilot provider for full backward compatibility.
  return { raw: trimmed, isAuto: false, providerId: 'copilot', modelId: trimmed, explicitProvider: false }
}

export function formatModelIdentifier(providerId: string, modelId: string): string {
  const cleanProvider = providerId.trim().toLowerCase()
  const cleanModel = modelId.trim()
  if (cleanModel === 'auto' && (!cleanProvider || cleanProvider === 'auto')) return 'auto'
  if (cleanProvider === 'copilot') return cleanModel
  return `${cleanProvider}:${cleanModel}`
}

export function isCopilotModelId(modelId: string): boolean {
  const parsed = parseModelIdentifier(modelId)
  return parsed.isAuto || parsed.providerId === 'copilot'
}
