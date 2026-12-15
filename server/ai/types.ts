import type { AiModelOption, AiProviderKind } from '../../shared/ai.js'
import type { AgentRole } from '../agents/profiles.js'
import type { AgentExecution } from '../agents/runtime.js'
import type { ModelTimeouts } from '../execution/model-timeouts.js'
import type { SessionProgress, SessionStreamGuard } from '../execution/session-progress.js'

export interface AiAuthContext {
  copilotToken?: string
}

export interface AiAttachment {
  type: 'file'
  path: string
  displayName?: string
}

export interface AiToolDefinition {
  name: string
  description: string
  parameters?: Record<string, unknown>
  handler: (args: unknown) => Promise<unknown> | unknown
}

export interface AiUsage {
  providerId: string
  model: string
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
  cost?: number
}

export type AiEvent =
  | { type: 'turn_start' }
  | { type: 'text_delta'; delta: string }
  | { type: 'reasoning_delta'; delta: string }
  | { type: 'tool_call_start'; callId: string; toolName: string; arguments?: unknown }
  | { type: 'tool_call_end'; callId: string; toolName: string; success: boolean; summary?: string }
  | { type: 'usage'; usage: AiUsage }
  | { type: 'message'; content: string }
  | { type: 'idle' }
  | { type: 'error'; message: string; error?: unknown }

export interface AiSendInput {
  prompt: string
  attachments?: readonly AiAttachment[]
}

export interface AiSession {
  readonly sessionId: string
  readonly providerId: string
  readonly model: string
  on(handler: (event: AiEvent) => void): () => void
  send(input: AiSendInput): Promise<void>
  abort(): Promise<void>
  disconnect(): Promise<void>
}

export interface AiSessionCreateOptions {
  model: string
  systemMessage: string
  tools?: readonly AiToolDefinition[]
  workingDirectory?: string
  sessionsDirectory?: string
  auth: AiAuthContext
  signal: AbortSignal
  agent?: AgentExecution
  role?: AgentRole
  /** Optional raw hook for pre-tool gating when not driven through AgentExecution directly. */
  onPreToolUse?: (toolName: string, args: unknown) => Promise<{ allowed: true } | { allowed: false; reason: string }>
  jsonMode?: boolean
  temperature?: number
  maxTokens?: number
}

export interface LlmProvider {
  readonly id: string
  readonly kind: AiProviderKind
  readonly label: string
  /** Whether this provider requires a logged-in user Copilot token to operate. */
  readonly requiresUserToken?: boolean
  isAvailable(auth: AiAuthContext): boolean
  listModels(auth: AiAuthContext, signal?: AbortSignal): Promise<AiModelOption[]>
  createSession(options: AiSessionCreateOptions): Promise<AiSession>
}

/**
 * Future-ready B-track interface for stateful local agentic runtimes (coding workspace / test planning).
 * Phase 1-2 routes B-track validation through AiGateway so Phase 3 can register additional agent runtimes
 * without changing workspace callers.
 */
export interface AgentRuntimeProvider {
  readonly id: string
  readonly label: string
  supportsModel(modelId: string): boolean
}

export interface AiRouteRequirements {
  vision?: boolean
  tools?: boolean
  jsonOutput?: boolean
  runtime?: 'llm' | 'agent-session'
  latencyTier?: 'fast' | 'balanced' | 'quality'
  estimatedInputTokens?: number
}

export interface AiRouteContext {
  role: AgentRole
  capability: string
  preferredModel?: string
  requirements?: AiRouteRequirements
  /**
   * Only when `idempotent` is true may the router automatically fall back to a secondary provider/model
   * on pre-output upstream rate-limit/5xx failures. Side-effecting coding turns must keep this false.
   */
  idempotent?: boolean
}

export interface AiRouteTarget {
  providerId: string
  modelId: string
  canonicalId: string
  option?: AiModelOption
}

export interface AiRouteDecision {
  primary: AiRouteTarget
  fallbacks: AiRouteTarget[]
  reason: string
  matchedRule?: string
}

export interface AiRouteRule {
  id?: string
  role?: AgentRole
  capability?: string
  requiresVision?: boolean
  primary: string
  fallbacks?: string[]
}

export interface AiTurnExecutionOptions {
  timeout: number | ModelTimeouts
  report?: (progress: SessionProgress) => void
  guard?: SessionStreamGuard
}

export interface AiTurnResult {
  content: string
  reasoning: string
  providerId: string
  model: string
  usage?: AiUsage
  fallbackFrom?: string
}

export interface AiObservationEvent {
  role: AgentRole
  capability: string
  providerId: string
  model: string
  durationMs: number
  success: boolean
  fallbackFrom?: string
  usage?: AiUsage
  errorCode?: string
}
