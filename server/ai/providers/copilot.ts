import { CopilotClient, defineTool, type CopilotSession, type ModelInfo, type SessionConfig, type SessionEvent } from '@github/copilot-sdk'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AiModelOption } from '../../../shared/ai.js'
import { executionEnvironment } from '../../execution/execution-environment.js'
import { normalizeAiError } from '../errors.js'
import type {
  AiAuthContext,
  AiEvent,
  AiSendInput,
  AiSession,
  AiSessionCreateOptions,
  LlmProvider,
} from '../types.js'

export type CopilotLikeClient = Pick<CopilotClient, 'createSession' | 'stop'> & Partial<Pick<CopilotClient, 'resumeSession' | 'start' | 'listModels'>>
export type CopilotClientFactory = (options: ConstructorParameters<typeof CopilotClient>[0]) => CopilotLikeClient

export interface CopilotLlmProviderOptions {
  clientFactory?: CopilotClientFactory
  label?: string
}

export function copilotModelInfoToOption(model: ModelInfo): AiModelOption {
  return {
    id: model.id,
    name: model.name,
    provider: 'copilot',
    providerLabel: 'GitHub Copilot',
    providerKind: 'copilot',
    ...(model.policy?.state ? { policy: model.policy.state } : {}),
    vision: Boolean(model.capabilities?.supports?.vision),
    tools: true,
    reasoning: Boolean(model.capabilities?.supports?.reasoningEffort),
    ...(model.capabilities?.limits?.max_context_window_tokens
      ? { contextWindow: model.capabilities.limits.max_context_window_tokens }
      : {}),
    ...(model.billing?.multiplier !== undefined ? { multiplier: model.billing.multiplier } : {}),
    supportsAgentSession: true,
  }
}

function mapCopilotEventToAiEvents(event: SessionEvent, model: string): AiEvent[] {
  switch (event.type) {
    case 'assistant.turn_start':
      return [{ type: 'turn_start' }]
    case 'assistant.message_delta':
      return event.data.deltaContent ? [{ type: 'text_delta', delta: event.data.deltaContent }] : []
    case 'assistant.reasoning_delta':
      return event.data.deltaContent ? [{ type: 'reasoning_delta', delta: event.data.deltaContent }] : []
    case 'tool.execution_start':
      return [{
        type: 'tool_call_start',
        callId: event.data.toolCallId,
        toolName: event.data.toolName,
        arguments: event.data.arguments,
      }]
    case 'tool.execution_complete':
      return [{
        type: 'tool_call_end',
        callId: event.data.toolCallId,
        toolName: event.data.toolCallId,
        success: Boolean(event.data.success),
      }]
    case 'assistant.usage':
      return [{
        type: 'usage',
        usage: {
          providerId: 'copilot',
          model: event.data.model ?? model,
          inputTokens: event.data.inputTokens,
          outputTokens: event.data.outputTokens,
          cacheReadTokens: event.data.cacheReadTokens,
          cacheWriteTokens: event.data.cacheWriteTokens,
          cost: event.data.cost,
        },
      }]
    case 'assistant.message':
      return [{ type: 'message', content: event.data.content ?? '' }]
    case 'session.idle':
      return [{ type: 'idle' }]
    case 'session.error':
      return [{
        type: 'error',
        message: event.data.message || 'Copilot session failed',
        error: normalizeAiError(new Error(event.data.message || 'Copilot session failed'), {
          providerId: 'copilot',
          model,
        }),
      }]
    default:
      return []
  }
}

export class CopilotLlmProvider implements LlmProvider {
  readonly id = 'copilot'
  readonly kind = 'copilot' as const
  readonly label: string
  readonly requiresUserToken = true
  private readonly clientFactory?: CopilotClientFactory

  constructor(options: CopilotLlmProviderOptions = {}) {
    this.clientFactory = options.clientFactory
    this.label = options.label ?? 'GitHub Copilot'
  }

  isAvailable(auth: AiAuthContext): boolean {
    return Boolean(auth.copilotToken?.trim())
  }

  async listModels(auth: AiAuthContext): Promise<AiModelOption[]> {
    const token = auth.copilotToken?.trim()
    if (!token) return []
    const factory = this.clientFactory ?? (config => new CopilotClient(config))
    const client = factory({ gitHubToken: token, useLoggedInUser: false })
    try {
      if (client.start) await client.start()
      if (!client.listModels) return []
      const models = await client.listModels()
      return models.map(copilotModelInfoToOption)
    } finally {
      await client.stop().catch(() => {})
    }
  }

  async createSession(options: AiSessionCreateOptions): Promise<AiSession> {
    const token = options.auth.copilotToken?.trim() ?? ''
    const ownedTempDir = !options.workingDirectory
    const workspaceRoot = options.workingDirectory ?? await mkdtemp(join(tmpdir(), 'codeflow-ai-copilot-'))
    const sessionsDir = options.sessionsDirectory ?? join(workspaceRoot, 'sessions')
    await mkdir(sessionsDir, { recursive: true })

    const factory = this.clientFactory ?? (config => new CopilotClient(config))
    const client = factory({
      mode: 'empty',
      workingDirectory: workspaceRoot,
      baseDirectory: sessionsDir,
      gitHubToken: token,
      useLoggedInUser: false,
      env: executionEnvironment(),
    })

    const declaredTools = (options.tools ?? []).map(tool => defineTool(tool.name, {
      description: tool.description,
      parameters: (tool.parameters ?? { type: 'object', properties: {} }) as never,
      handler: async (args: unknown) => await tool.handler(args),
    }))
    const availableTools = declaredTools.map(tool => tool.name)

    const rawConfig: SessionConfig = {
      model: options.model,
      workingDirectory: workspaceRoot,
      gitHubToken: token,
      streaming: true,
      availableTools,
      tools: declaredTools,
      systemMessage: { mode: 'replace', content: options.systemMessage },
      hooks: options.onPreToolUse
        ? {
          onPreToolUse: async input => {
            const gate = await options.onPreToolUse!(input.toolName, input.toolArgs)
            return gate.allowed ? undefined : { permissionDecision: 'deny', permissionDecisionReason: gate.reason }
          },
        }
        : undefined,
      onPermissionRequest: async () => ({
        kind: 'reject',
        feedback: 'This AI session cannot access external files, shell, or network outside platform tools.',
      }),
      onUserInputRequest: async () => {
        throw new Error('Return structured output directly without asking user input.')
      },
    }

    const finalConfig = options.agent ? options.agent.configure(rawConfig, options.role) : rawConfig

    let opened: CopilotSession
    try {
      opened = await client.createSession(finalConfig)
    } catch (error) {
      await client.stop().catch(() => {})
      if (ownedTempDir) await rm(workspaceRoot, { recursive: true, force: true }).catch(() => {})
      throw normalizeAiError(error, { providerId: this.id, model: options.model, secrets: [token] })
    }

    if (options.signal.aborted) {
      await opened.abort().catch(() => {})
      await opened.disconnect().catch(() => {})
      await client.stop().catch(() => {})
      if (ownedTempDir) await rm(workspaceRoot, { recursive: true, force: true }).catch(() => {})
      throw normalizeAiError(new Error('AI 请求已取消'), { providerId: this.id, model: options.model })
    }

    const guardedSource = options.agent
      ? options.agent.session({
        on: opened.on.bind(opened),
        send: sendOpts => opened.send(typeof sendOpts === 'string' ? { prompt: sendOpts } : sendOpts),
      }, options.role)
      : {
        on: opened.on.bind(opened),
        send: (sendOpts: Parameters<CopilotSession['send']>[0]) => opened.send(typeof sendOpts === 'string' ? { prompt: sendOpts } : sendOpts),
      }

    const sessionId = opened.sessionId || randomUUID()
    let closed = false

    return {
      sessionId,
      providerId: this.id,
      model: options.model,
      on(handler: (event: AiEvent) => void) {
        return guardedSource.on(rawEvent => {
          for (const mapped of mapCopilotEventToAiEvents(rawEvent, options.model)) {
            handler(mapped)
          }
        })
      },
      async send(input: AiSendInput) {
        await guardedSource.send({
          prompt: input.prompt,
          attachments: (input.attachments ?? []).map(item => ({
            type: 'file' as const,
            path: item.path,
            ...(item.displayName ? { displayName: item.displayName } : {}),
          })),
        })
      },
      async abort() {
        await opened.abort().catch(() => {})
      },
      async disconnect() {
        if (closed) return
        closed = true
        await opened.abort().catch(() => {})
        await opened.disconnect().catch(() => {})
        await client.stop().catch(() => {})
        if (ownedTempDir) {
          await rm(workspaceRoot, { recursive: true, force: true }).catch(() => {})
        }
      },
    }
  }
}
