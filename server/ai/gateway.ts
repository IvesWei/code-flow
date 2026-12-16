import { randomUUID } from 'node:crypto'
import type { CopilotClient, CopilotSession, SessionConfig, SessionEvent } from '@github/copilot-sdk'
import { formatModelIdentifier, parseModelIdentifier, type AiModelOption } from '../../shared/ai.js'
import type { AgentRole } from '../agents/profiles.js'
import { AgentExecution, runAgent, type AgentEvent } from '../agents/runtime.js'
import type { ModelTimeouts } from '../execution/model-timeouts.js'
import type { SessionProgress, SessionStreamGuard } from '../execution/session-progress.js'
import { loadAiConfig, type AiRuntimeConfig } from './config.js'
import { AiProviderError, normalizeAiError } from './errors.js'
import { CopilotLlmProvider, type CopilotClientFactory } from './providers/copilot.js'
import { OpenAiCompatibleProvider, type FetchLike } from './providers/openai-compatible.js'
import { ModelRouter } from './router.js'
import { AiStreamWaiter } from './stream-guard.js'
import type {
  AiAttachment,
  AiAuthContext,
  AiEvent,
  AiObservationEvent,
  AiRouteContext,
  AiRouteDecision,
  AiRouteTarget,
  AiSession,
  AiToolDefinition,
  AiTurnResult,
  LlmProvider,
} from './types.js'

export interface AiGatewayOptions {
  config?: AiRuntimeConfig
  providers?: LlmProvider[]
  copilotClientFactory?: CopilotClientFactory
  fetchImpl?: FetchLike
  onObserve?: (event: AiObservationEvent) => void | Promise<void>
}

export interface RunStructuredSessionOptions<T> {
  role: AgentRole
  resource: string
  revision: string | number
  capability: string
  modelId: string
  systemMessage: string
  initialPrompt: string
  /** Optional file/image attachments sent on the initial structured prompt turn. */
  attachments?: readonly AiAttachment[]
  validate: (raw: string) => T
  /** Optional format-repair prompt generator when `validate` throws a repairable error. */
  buildRepairPrompt?: (error: unknown, previousRaw: string) => string | undefined
  auth: AiAuthContext
  signal: AbortSignal
  root: string
  sessionsSubdir: string
  timeout: number | ModelTimeouts
  streamGuard?: Omit<SessionStreamGuard, 'signal'>
  requiresVision?: boolean
  idempotent?: boolean
  onAgentEvent?: (event: AgentEvent) => Promise<void>
  onProgress?: (progress: SessionProgress) => void
  /** Optional legacy Copilot test injection; bypassed when routing to non-Copilot providers. */
  copilotClientFactory?: CopilotClientFactory
}

/**
 * Compatibility bridge exposing any `AiSession` (including OpenAI-Compatible providers) as a
 * Copilot-shaped session so complex multi-stage orchestrators like `requirements/model.ts`
 * can seamlessly run against any configured provider without rewriting their workflow state machine.
 */
export type BridgeClient = Pick<CopilotClient, 'createSession' | 'stop'> & Partial<Pick<CopilotClient, 'resumeSession'>>

function mapAiEventToSessionEvents(event: AiEvent): SessionEvent[] {
  const base = { id: randomUUID(), timestamp: new Date().toISOString(), parentId: null }
  switch (event.type) {
    case 'turn_start':
      return [{ ...base, type: 'assistant.turn_start', data: { turnId: randomUUID() } } as unknown as SessionEvent]
    case 'text_delta':
      return [{ ...base, type: 'assistant.message_delta', data: { deltaContent: event.delta } } as unknown as SessionEvent]
    case 'reasoning_delta':
      return [{ ...base, type: 'assistant.reasoning_delta', data: { deltaContent: event.delta } } as unknown as SessionEvent]
    case 'tool_call_start':
      return [{ ...base, type: 'tool.execution_start', data: { toolCallId: event.callId, toolName: event.toolName, arguments: event.arguments } } as unknown as SessionEvent]
    case 'tool_call_end':
      return [{ ...base, type: 'tool.execution_complete', data: { toolCallId: event.callId, success: event.success, result: event.summary ? { content: event.summary } : undefined } } as unknown as SessionEvent]
    case 'usage':
      return [{
        ...base,
        type: 'assistant.usage',
        data: {
          model: event.usage.model,
          inputTokens: event.usage.inputTokens,
          outputTokens: event.usage.outputTokens,
          cacheReadTokens: event.usage.cacheReadTokens,
          cacheWriteTokens: event.usage.cacheWriteTokens,
          cost: event.usage.cost,
        },
      } as unknown as SessionEvent]
    case 'message':
      return [{ ...base, type: 'assistant.message', data: { content: event.content } } as unknown as SessionEvent]
    case 'idle':
      return [{ ...base, type: 'session.idle', data: {} } as unknown as SessionEvent]
    case 'error':
      return [{ ...base, type: 'session.error', data: { message: event.message } } as unknown as SessionEvent]
  }
}

export class AiGateway {
  readonly config: AiRuntimeConfig
  private readonly providers = new Map<string, LlmProvider>()
  private readonly router: ModelRouter
  private readonly onObserve?: (event: AiObservationEvent) => void | Promise<void>

  constructor(options: AiGatewayOptions = {}) {
    this.config = options.config ?? loadAiConfig()
    this.router = new ModelRouter(this.config.routeRules)
    this.onObserve = options.onObserve

    if (options.providers) {
      for (const provider of options.providers) {
        this.providers.set(provider.id, provider)
      }
    } else {
      if (this.config.copilotEnabled) {
        this.providers.set('copilot', new CopilotLlmProvider({ clientFactory: options.copilotClientFactory }))
      }
      for (const providerConfig of this.config.providers) {
        this.providers.set(providerConfig.id, new OpenAiCompatibleProvider(providerConfig, { fetchImpl: options.fetchImpl }))
      }
    }
  }

  get defaultModelId(): string {
    return this.config.defaultModel
  }

  getProvider(providerId: string): LlmProvider | undefined {
    return this.providers.get(providerId)
  }

  listProviders(): LlmProvider[] {
    return [...this.providers.values()]
  }

  hasNonCopilotProviders(): boolean {
    return [...this.providers.values()].some(provider => provider.kind !== 'copilot')
  }

  async listModels(auth: AiAuthContext, signal?: AbortSignal): Promise<AiModelOption[]> {
    const activeProviders = [...this.providers.values()].filter(provider => provider.isAvailable(auth))
    if (!activeProviders.length) return []

    const settled = await Promise.allSettled(
      activeProviders.map(provider => provider.listModels(auth, signal)),
    )

    const results: AiModelOption[] = []
    const seen = new Set<string>()
    let successCount = 0
    let firstFailure: unknown

    for (const outcome of settled) {
      if (outcome.status === 'fulfilled') {
        successCount++
        for (const item of outcome.value) {
          if (!seen.has(item.id)) {
            seen.add(item.id)
            results.push(item)
          }
        }
      } else if (firstFailure === undefined) {
        firstFailure = outcome.reason
      }
    }

    if (successCount === 0 && firstFailure !== undefined) {
      throw firstFailure
    }

    return results
  }

  async validateModelSelection(
    modelId: unknown,
    auth: AiAuthContext,
    options: { hasImages: boolean; requireAgentSession?: boolean; catalog?: readonly AiModelOption[] },
  ): Promise<string> {
    if (typeof modelId !== 'string' || !modelId.trim() || modelId.length > 120) {
      throw new Error('请选择 AI 模型')
    }
    const trimmed = modelId.trim()
    if (trimmed === 'auto') return 'auto'

    const parsed = parseModelIdentifier(trimmed)
    const provider = this.providers.get(parsed.providerId)
    if (!provider || !provider.isAvailable(auth)) {
      throw new Error(
        parsed.providerId === 'copilot'
          ? '当前账号不可使用所选模型，请重新选择'
          : `所选 AI 供应商 "${parsed.providerId}" 未配置或不可用，请重新选择`,
      )
    }

    if (options.requireAgentSession && provider.kind !== 'copilot') {
      throw new Error('当前工作台依赖有状态本地 Agent 运行时，目前仅支持 Copilot 模型或自动选择')
    }

    const catalog = options.catalog ?? await this.listModels(auth)
    const canonical = formatModelIdentifier(parsed.providerId, parsed.modelId)
    const matched = catalog.find(item => item.id === canonical || (item.provider === parsed.providerId && item.id === parsed.modelId))

    if (!matched || (matched.policy && matched.policy !== 'enabled')) {
      throw new Error('当前账号不可使用所选模型，请重新选择')
    }
    if (options.hasImages && !matched.vision) {
      throw new Error('所选模型不支持设计截图，请选择支持图片的模型')
    }
    return matched.id
  }

  async resolveRoute(routeContext: AiRouteContext, auth: AiAuthContext, catalog?: readonly AiModelOption[]): Promise<AiRouteDecision> {
    const requested = routeContext.preferredModel?.trim() || this.config.defaultModel || 'auto'
    const parsed = parseModelIdentifier(requested)
    const needsCatalog = catalog === undefined && (
      parsed.isAuto
        ? (this.config.routeRules.length > 0 || !this.providers.get('copilot')?.isAvailable(auth))
        : parsed.providerId !== 'copilot'
    )
    const resolvedCatalog = catalog ?? (needsCatalog ? await this.listModels(auth).catch(() => []) : [])
    return this.router.resolve(routeContext, this.providers, resolvedCatalog, auth, this.config.defaultModel)
  }

  private resolveProviderForTarget(target: AiRouteTarget, copilotClientFactory?: CopilotClientFactory): LlmProvider {
    if (target.providerId === 'copilot' && copilotClientFactory) {
      return new CopilotLlmProvider({ clientFactory: copilotClientFactory })
    }
    const provider = this.providers.get(target.providerId)
    if (!provider) {
      throw new AiProviderError('MODEL_UNAVAILABLE', `AI 供应商 "${target.providerId}" 未注册`, {
        providerId: target.providerId,
        model: target.modelId,
      })
    }
    return provider
  }

  /**
   * Executes a zero-tool structured generation session (with optional single format-repair turn)
   * through `AgentExecution`, `ModelRouter`, `AiStreamWaiter`, and idempotent pre-output fallback.
   */
  async runStructuredSession<T>(options: RunStructuredSessionOptions<T>): Promise<{
    value: T
    agentRunId: string
    providerId: string
    model: string
    fallbackFrom?: string
  }> {
    const routeContext: AiRouteContext = {
      role: options.role,
      capability: options.capability,
      preferredModel: options.modelId,
      requirements: {
        vision: options.requiresVision,
        tools: false,
        jsonOutput: true,
        runtime: 'llm',
      },
      idempotent: options.idempotent ?? true,
    }

    const decision = await this.resolveRoute(routeContext, options.auth)
    const candidates: AiRouteTarget[] = [decision.primary, ...decision.fallbacks]

    return await runAgent(
      options.role,
      { resource: options.resource, revision: options.revision, capability: options.capability, modelId: options.modelId },
      {
        resource: options.resource,
        revision: options.revision,
        signal: options.signal,
        onEvent: async event => { await options.onAgentEvent?.(event) },
      },
      async (_snapshot, agent) => {
        let lastError: unknown
        let fallbackFrom: string | undefined

        for (let idx = 0; idx < candidates.length; idx++) {
          const target = candidates[idx]
          const provider = this.resolveProviderForTarget(target, options.copilotClientFactory)
          const startedAt = Date.now()
          let session: AiSession | undefined
          let hadOutput = false

          const onAbort = () => { if (session) void session.abort().catch(() => {}) }
          options.signal.addEventListener('abort', onAbort, { once: true })

          try {
            session = await provider.createSession({
              model: target.modelId,
              systemMessage: options.systemMessage,
              tools: [],
              auth: options.auth,
              signal: options.signal,
              agent,
              role: options.role,
              sessionsDirectory: `${options.root}/${options.sessionsSubdir}/ai-sessions`,
              jsonMode: true,
            })

            const waiter = new AiStreamWaiter(session)
            const guard: SessionStreamGuard = {
              detectRepetition: true,
              maxTurns: 1,
              ...options.streamGuard,
              signal: options.signal,
            }

            const sendOne = async (
              prompt: string,
              attachments: readonly AiAttachment[] = [],
            ): Promise<AiTurnResult & { hadOutput: boolean }> => {
              try {
                return await waiter.send({ prompt, attachments }, options.timeout, options.onProgress, guard)
              } catch (error) {
                await session?.abort().catch(() => {})
                throw error
              }
            }

            const first = await sendOne(options.initialPrompt, options.attachments ?? [])
            hadOutput = first.hadOutput
            let validated: T
            let finalUsage = first.usage

            try {
              validated = options.validate(first.content.trim())
            } catch (firstError) {
              const repairPrompt = !options.signal.aborted ? options.buildRepairPrompt?.(firstError, first.content) : undefined
              if (!repairPrompt) throw firstError
              const second = await sendOne(repairPrompt)
              finalUsage = second.usage ?? finalUsage
              validated = options.validate(second.content.trim())
            }

            await this.onObserve?.({
              role: options.role,
              capability: options.capability,
              providerId: target.providerId,
              model: target.modelId,
              durationMs: Date.now() - startedAt,
              success: true,
              ...(fallbackFrom ? { fallbackFrom } : {}),
              ...(finalUsage ? { usage: finalUsage } : {}),
            })

            return {
              value: validated,
              agentRunId: agent.handoff.runId,
              providerId: target.providerId,
              model: target.modelId,
              ...(fallbackFrom ? { fallbackFrom } : {}),
            }
          } catch (error) {
            const normalized = normalizeAiError(error, { providerId: target.providerId, model: target.modelId })
            await this.onObserve?.({
              role: options.role,
              capability: options.capability,
              providerId: target.providerId,
              model: target.modelId,
              durationMs: Date.now() - startedAt,
              success: false,
              ...(fallbackFrom ? { fallbackFrom } : {}),
              errorCode: normalized.code,
            })

            const canFallback =
              routeContext.idempotent === true
              && !hadOutput
              && !options.signal.aborted
              && normalized.retryable
              && idx + 1 < candidates.length

            if (canFallback) {
              fallbackFrom ??= target.canonicalId
              lastError = error
              continue
            }
            throw error
          } finally {
            options.signal.removeEventListener('abort', onAbort)
            if (session) {
              await session.abort().catch(() => {})
              await session.disconnect().catch(() => {})
            }
          }
        }

        throw lastError ?? new AiProviderError('MODEL_UNAVAILABLE', '没有可用的 AI 模型完成本次请求')
      },
    )
  }

  /**
   * Builds a provider-routed `BridgeClient` compatible with `requirements/model.ts` and
   * `requirements/prototype-adjustment.ts`.
   * - If the resolved target is Copilot, delegates cleanly to `CopilotClient` (or injected test factory).
   * - If the resolved target is any non-Copilot `LlmProvider` (e.g. OpenAI / DeepSeek / Ollama),
   *   runs the provider's native SSE streaming + platform `tool-loop.ts` and translates `AiEvent`s
   *   to session events so audit logs, `SessionProgressWaiter`, and `AgentExecution` work identically.
   */
  async createBridgeClient(
    routeContext: AiRouteContext,
    auth: AiAuthContext,
    signal: AbortSignal,
    options: {
      agent?: AgentExecution
      copilotOptions?: ConstructorParameters<typeof CopilotClient>[0]
      copilotClientFactory?: CopilotClientFactory
    } = {},
  ): Promise<{ client: BridgeClient; decision: AiRouteDecision }> {
    const decision = await this.resolveRoute(routeContext, auth)
    const target = decision.primary

    if (target.providerId === 'copilot') {
      const factory = options.copilotClientFactory ?? (async () => {
        const { CopilotClient: RealCopilotClient } = await import('@github/copilot-sdk')
        return (cfg: ConstructorParameters<typeof CopilotClient>[0]) => new RealCopilotClient(cfg)
      })
      const createClient = options.copilotClientFactory
        ? options.copilotClientFactory
        : await (factory as () => Promise<CopilotClientFactory>)()
      const realClient = createClient(options.copilotOptions ?? {
        mode: 'empty',
        gitHubToken: auth.copilotToken,
        useLoggedInUser: false,
      })
      return { client: realClient, decision }
    }

    const provider = this.resolveProviderForTarget(target)
    const activeSessions = new Set<AiSession>()

    const bridge: BridgeClient = {
      async createSession(config: SessionConfig): Promise<CopilotSession> {
        const systemText = config.systemMessage && 'content' in config.systemMessage
          ? (config.systemMessage.content ?? '')
          : ''
        const rawTools = Array.isArray(config.tools) ? config.tools : []
        const allowedSet = Array.isArray(config.availableTools) ? new Set(config.availableTools) : undefined
        const tools: AiToolDefinition[] = rawTools
          .filter(tool => !allowedSet || allowedSet.has(tool.name))
          .map(tool => ({
            name: tool.name,
            description: tool.description ?? '',
            parameters: (tool.parameters as Record<string, unknown> | undefined) ?? { type: 'object', properties: {} },
            handler: async args => {
              if (!tool.handler) return undefined
              return await tool.handler(args as never, {
                sessionId: 'bridge',
                toolCallId: randomUUID(),
                toolName: tool.name,
                arguments: args,
              })
            },
          }))

        const preToolHook = config.hooks?.onPreToolUse
        const aiSession = await provider.createSession({
          model: target.modelId,
          systemMessage: systemText,
          tools,
          auth,
          signal,
          workingDirectory: config.workingDirectory,
          onPreToolUse: preToolHook
            ? async (toolName, args) => {
              const decision = await preToolHook(
                { timestamp: new Date(), cwd: config.workingDirectory ?? '', toolName, toolArgs: args } as never,
                { sessionId: 'bridge' },
              )
              if (decision && decision.permissionDecision === 'deny') {
                return { allowed: false, reason: decision.permissionDecisionReason || 'Tool denied by platform policy.' }
              }
              return { allowed: true }
            }
            : undefined,
        })
        activeSessions.add(aiSession)

        const listeners = new Set<(event: SessionEvent) => void>()
        const unsub = aiSession.on(event => {
          for (const mapped of mapAiEventToSessionEvents(event)) {
            for (const listener of listeners) listener(mapped)
          }
        })

        return {
          sessionId: config.sessionId || aiSession.sessionId,
          on(handler: (event: SessionEvent) => void) {
            listeners.add(handler)
            return () => { listeners.delete(handler) }
          },
          async send(sendOptions: Parameters<CopilotSession['send']>[0]) {
            const prompt = typeof sendOptions === 'string' ? sendOptions : sendOptions.prompt
            const rawAttachments = typeof sendOptions === 'string' ? [] : (sendOptions.attachments ?? [])
            const attachments = rawAttachments
              .filter((item): item is { type: 'file'; path: string; displayName?: string } => item.type === 'file' && typeof item.path === 'string')
              .map(item => ({ type: 'file' as const, path: item.path, displayName: item.displayName }))
            await aiSession.send({ prompt, attachments })
            return randomUUID()
          },
          async abort() {
            await aiSession.abort()
          },
          async disconnect() {
            unsub()
            listeners.clear()
            activeSessions.delete(aiSession)
            await aiSession.disconnect()
          },
        } as unknown as CopilotSession
      },
      async stop() {
        await Promise.allSettled([...activeSessions].map(session => session.disconnect()))
        activeSessions.clear()
        return []
      },
    }

    return { client: bridge, decision }
  }
}

let cachedDefaultGateway: { envSig: string; gateway: AiGateway } | undefined

function aiEnvSignature(env: NodeJS.ProcessEnv): string {
  return JSON.stringify([
    env.AI_DEFAULT_MODEL ?? '',
    env.COPILOT_MODEL ?? '',
    env.AI_COPILOT_ENABLED ?? '',
    env.AI_PROVIDERS_JSON ?? '',
    env.AI_ROUTE_RULES_JSON ?? '',
    env.OPENAI_API_KEY ?? '',
    env.OPENAI_BASE_URL ?? '',
    env.OPENAI_MODELS ?? '',
    env.OPENAI_PROVIDER_LABEL ?? '',
    env.OPENAI_DISCOVER_MODELS ?? '',
    env.DEEPSEEK_API_KEY ?? '',
    env.DEEPSEEK_BASE_URL ?? '',
    env.DEEPSEEK_MODELS ?? '',
    env.DEEPSEEK_PROVIDER_LABEL ?? '',
    env.OLLAMA_BASE_URL ?? '',
    env.OLLAMA_MODELS ?? '',
    env.OLLAMA_PROVIDER_LABEL ?? '',
    env.OLLAMA_DISCOVER_MODELS ?? '',
  ])
}

/**
 * Returns the active default gateway, automatically refreshing if environment variables
 * change between tests or runtime configuration reloads.
 */
export function getDefaultAiGateway(env: NodeJS.ProcessEnv = process.env): AiGateway {
  const sig = aiEnvSignature(env)
  if (!cachedDefaultGateway || cachedDefaultGateway.envSig !== sig) {
    cachedDefaultGateway = { envSig: sig, gateway: new AiGateway({ config: loadAiConfig(env) }) }
  }
  return cachedDefaultGateway.gateway
}
