import type { AgentRole } from '../agents/profiles.js'
import { agentProfiles } from '../agents/profiles.js'
import type { AiRouteRule } from './types.js'

export interface OpenAiCompatibleModelConfig {
  id: string
  name?: string
  vision?: boolean
  tools?: boolean
  reasoning?: boolean
  contextWindow?: number
  multiplier?: number
}

export interface OpenAiCompatibleProviderConfig {
  id: string
  type: 'openai-compatible'
  label: string
  baseUrl: string
  apiKey?: string
  headers?: Record<string, string>
  models: OpenAiCompatibleModelConfig[]
  /** When true and `models` is empty (or to supplement), query `GET /models`. */
  discoverModels?: boolean
  timeoutMs?: number
}

export interface AiRuntimeConfig {
  defaultModel: string
  copilotEnabled: boolean
  providers: OpenAiCompatibleProviderConfig[]
  routeRules: AiRouteRule[]
}

const VALID_PROVIDER_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/

function validateBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid AI provider baseUrl: ${raw}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`AI provider baseUrl must use http or https: ${raw}`)
  }
  return trimmed
}

function parseShorthandModels(raw: string | undefined, defaults: OpenAiCompatibleModelConfig[]): OpenAiCompatibleModelConfig[] {
  if (!raw?.trim()) return defaults
  return raw
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
    .map(entry => {
      // Syntax: modelId | Display Name | vision,reasoning
      const [idPart, namePart, flagsPart] = entry.split('|').map(s => s.trim())
      const flags = new Set((flagsPart ?? '').split('+').map(f => f.trim().toLowerCase()).filter(Boolean))
      return {
        id: idPart,
        ...(namePart ? { name: namePart } : {}),
        vision: flags.has('vision') || /gpt-4o|gpt-4\.1|gpt-5|gemini|claude|vl|vision/i.test(idPart),
        tools: !flags.has('notools'),
        reasoning: flags.has('reasoning') || /reasoner|r1|o1|o3|o4|thinking|qwq/i.test(idPart),
      }
    })
    .filter(item => item.id.length > 0)
}

function parseProviderEntry(raw: unknown): OpenAiCompatibleProviderConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  if (record.enabled === false) return undefined
  const type = record.type === undefined ? 'openai-compatible' : String(record.type)
  if (type !== 'openai-compatible') return undefined
  const id = typeof record.id === 'string' ? record.id.trim().toLowerCase() : ''
  if (!VALID_PROVIDER_ID.test(id) || id === 'copilot' || id === 'auto') return undefined
  const baseUrlRaw = typeof record.baseUrl === 'string' ? record.baseUrl : ''
  if (!baseUrlRaw.trim()) return undefined
  const baseUrl = validateBaseUrl(baseUrlRaw)
  const label = typeof record.label === 'string' && record.label.trim() ? record.label.trim() : id
  const apiKey = typeof record.apiKey === 'string' && record.apiKey.trim() ? record.apiKey.trim() : undefined
  const models: OpenAiCompatibleModelConfig[] = Array.isArray(record.models)
    ? record.models
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && typeof (item as Record<string, unknown>).id === 'string')
      .map(item => ({
        id: String(item.id).trim(),
        ...(typeof item.name === 'string' && item.name.trim() ? { name: item.name.trim() } : {}),
        vision: item.vision === true,
        tools: item.tools !== false,
        reasoning: item.reasoning === true,
        ...(typeof item.contextWindow === 'number' && Number.isFinite(item.contextWindow) ? { contextWindow: item.contextWindow } : {}),
        ...(typeof item.multiplier === 'number' && Number.isFinite(item.multiplier) ? { multiplier: item.multiplier } : {}),
      }))
      .filter(item => item.id.length > 0)
    : []
  const headers = record.headers && typeof record.headers === 'object' && !Array.isArray(record.headers)
    ? Object.fromEntries(
      Object.entries(record.headers as Record<string, unknown>)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[0].trim().length > 0),
    )
    : undefined
  return {
    id,
    type: 'openai-compatible',
    label,
    baseUrl,
    ...(apiKey ? { apiKey } : {}),
    ...(headers && Object.keys(headers).length ? { headers } : {}),
    models,
    discoverModels: record.discoverModels === true || models.length === 0,
    ...(typeof record.timeoutMs === 'number' && record.timeoutMs > 0 ? { timeoutMs: record.timeoutMs } : {}),
  }
}

function parseRouteRules(raw: string | undefined): AiRouteRule[] {
  if (!raw?.trim()) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const rules: AiRouteRule[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const record = item as Record<string, unknown>
      if (typeof record.primary !== 'string' || !record.primary.trim()) continue
      const role = typeof record.role === 'string' && record.role in agentProfiles ? (record.role as AgentRole) : undefined
      const capability = typeof record.capability === 'string' && record.capability.trim() ? record.capability.trim() : undefined
      const fallbacks = Array.isArray(record.fallbacks)
        ? record.fallbacks.filter((f): f is string => typeof f === 'string' && f.trim().length > 0).map(f => f.trim())
        : undefined
      rules.push({
        ...(typeof record.id === 'string' && record.id.trim() ? { id: record.id.trim() } : {}),
        ...(role ? { role } : {}),
        ...(capability ? { capability } : {}),
        ...(typeof record.requiresVision === 'boolean' ? { requiresVision: record.requiresVision } : {}),
        primary: record.primary.trim(),
        ...(fallbacks?.length ? { fallbacks } : {}),
      })
    }
    return rules
  } catch {
    return []
  }
}

export function loadAiConfig(env: NodeJS.ProcessEnv = process.env): AiRuntimeConfig {
  const defaultModel = env.AI_DEFAULT_MODEL?.trim() || env.COPILOT_MODEL?.trim() || 'auto'
  const copilotEnabled = env.AI_COPILOT_ENABLED?.trim().toLowerCase() !== 'false'
  const providers: OpenAiCompatibleProviderConfig[] = []
  const seenIds = new Set<string>()

  const register = (config: OpenAiCompatibleProviderConfig | undefined) => {
    if (!config || seenIds.has(config.id)) return
    seenIds.add(config.id)
    providers.push(config)
  }

  // 1. Explicit multi-provider JSON list takes highest precedence
  if (env.AI_PROVIDERS_JSON?.trim()) {
    try {
      const parsed: unknown = JSON.parse(env.AI_PROVIDERS_JSON)
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          try { register(parseProviderEntry(item)) } catch { /* skip malformed entry */ }
        }
      }
    } catch {
      // Ignore malformed JSON to avoid breaking startup; diagnostics can surface it
    }
  }

  // 2. Ergonomic single-provider env shortcuts
  if (env.OPENAI_API_KEY?.trim() && !seenIds.has('openai')) {
    try {
      register({
        id: 'openai',
        type: 'openai-compatible',
        label: env.OPENAI_PROVIDER_LABEL?.trim() || 'OpenAI',
        baseUrl: validateBaseUrl(env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1'),
        apiKey: env.OPENAI_API_KEY.trim(),
        models: parseShorthandModels(env.OPENAI_MODELS, [
          { id: 'gpt-4.1', name: 'GPT-4.1', vision: true, tools: true, reasoning: false, contextWindow: 1_000_000 },
          { id: 'gpt-4.1-mini', name: 'GPT-4.1 Mini', vision: true, tools: true, reasoning: false, contextWindow: 1_000_000 },
        ]),
        discoverModels: env.OPENAI_DISCOVER_MODELS === 'true',
      })
    } catch { /* ignore invalid baseUrl */ }
  }

  if (env.DEEPSEEK_API_KEY?.trim() && !seenIds.has('deepseek')) {
    try {
      register({
        id: 'deepseek',
        type: 'openai-compatible',
        label: env.DEEPSEEK_PROVIDER_LABEL?.trim() || 'DeepSeek',
        baseUrl: validateBaseUrl(env.DEEPSEEK_BASE_URL?.trim() || 'https://api.deepseek.com/v1'),
        apiKey: env.DEEPSEEK_API_KEY.trim(),
        models: parseShorthandModels(env.DEEPSEEK_MODELS, [
          { id: 'deepseek-chat', name: 'DeepSeek Chat', vision: false, tools: true, reasoning: false, contextWindow: 65_536 },
          { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', vision: false, tools: true, reasoning: true, contextWindow: 65_536 },
        ]),
      })
    } catch { /* ignore invalid baseUrl */ }
  }

  if (env.OLLAMA_BASE_URL?.trim() && !seenIds.has('ollama')) {
    try {
      const models = parseShorthandModels(env.OLLAMA_MODELS, [])
      register({
        id: 'ollama',
        type: 'openai-compatible',
        label: env.OLLAMA_PROVIDER_LABEL?.trim() || 'Ollama (本地)',
        baseUrl: validateBaseUrl(env.OLLAMA_BASE_URL),
        models,
        discoverModels: models.length === 0 || env.OLLAMA_DISCOVER_MODELS === 'true',
      })
    } catch { /* ignore invalid baseUrl */ }
  }

  return {
    defaultModel,
    copilotEnabled,
    providers,
    routeRules: parseRouteRules(env.AI_ROUTE_RULES_JSON),
  }
}
