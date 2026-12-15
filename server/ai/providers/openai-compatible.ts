import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { formatModelIdentifier, type AiModelOption } from '../../../shared/ai.js'
import type { OpenAiCompatibleModelConfig, OpenAiCompatibleProviderConfig } from '../config.js'
import { AiProviderError, classifyHttpStatus, normalizeAiError, redactSecret } from '../errors.js'
import { executeToolCallsWithGuard, type PendingToolCall } from '../tool-loop.js'
import type {
  AiAttachment,
  AiAuthContext,
  AiEvent,
  AiSendInput,
  AiSession,
  AiSessionCreateOptions,
  AiToolDefinition,
  AiUsage,
  LlmProvider,
} from '../types.js'

export type FetchLike = typeof fetch

export interface OpenAiCompatibleProviderOptions {
  fetchImpl?: FetchLike
  /** Cache TTL for `GET /models` discovery in milliseconds (default 60s). */
  discoveryCacheTtlMs?: number
}

interface ChatContentTextPart {
  type: 'text'
  text: string
}

interface ChatContentImagePart {
  type: 'image_url'
  image_url: { url: string }
}

type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | Array<ChatContentTextPart | ChatContentImagePart> }
  | {
    role: 'assistant'
    content: string | null
    tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>
  }
  | { role: 'tool'; tool_call_id: string; content: string }

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

const MAX_INLINE_TEXT_ATTACHMENT_BYTES = 180_000
const MAX_IMAGE_ATTACHMENT_BYTES = 12 * 1024 * 1024
const MAX_TOOL_ITERATIONS = 32

function toModelOption(provider: OpenAiCompatibleProviderConfig, model: OpenAiCompatibleModelConfig): AiModelOption {
  return {
    id: formatModelIdentifier(provider.id, model.id),
    name: model.name || model.id,
    provider: provider.id,
    providerLabel: provider.label,
    providerKind: 'openai-compatible',
    policy: 'enabled',
    vision: Boolean(model.vision),
    tools: model.tools !== false,
    reasoning: Boolean(model.reasoning),
    ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
    ...(model.multiplier !== undefined ? { multiplier: model.multiplier } : {}),
    supportsAgentSession: false,
  }
}

async function buildUserMessageContent(
  prompt: string,
  attachments: readonly AiAttachment[] | undefined,
): Promise<string | Array<ChatContentTextPart | ChatContentImagePart>> {
  if (!attachments?.length) return prompt
  const parts: Array<ChatContentTextPart | ChatContentImagePart> = [{ type: 'text', text: prompt }]
  let hasImage = false

  for (const attachment of attachments) {
    const ext = extname(attachment.path).toLowerCase()
    const mime = IMAGE_MIME[ext]
    if (mime) {
      const data = await readFile(attachment.path)
      if (data.byteLength > MAX_IMAGE_ATTACHMENT_BYTES) {
        throw new AiProviderError('INVALID_RESPONSE', `图片附件 ${attachment.displayName ?? attachment.path} 超过 12MB 上限`)
      }
      hasImage = true
      if (attachment.displayName) {
        parts.push({ type: 'text', text: `[Attached image: ${attachment.displayName}]` })
      }
      parts.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${data.toString('base64')}` } })
      continue
    }

    try {
      const raw = await readFile(attachment.path, 'utf8')
      const clipped = raw.length > MAX_INLINE_TEXT_ATTACHMENT_BYTES
        ? `${raw.slice(0, MAX_INLINE_TEXT_ATTACHMENT_BYTES)}\n...(truncated)`
        : raw
      parts.push({
        type: 'text',
        text: `\n--- Attachment: ${attachment.displayName ?? attachment.path} ---\n${clipped}\n--- End Attachment ---`,
      })
    } catch {
      // Ignore unreadable binary non-image attachment
    }
  }

  if (!hasImage) {
    return parts.map(part => (part.type === 'text' ? part.text : '')).join('\n')
  }
  return parts
}

interface ParsedSseChunk {
  textDelta?: string
  reasoningDelta?: string
  toolCallDeltas?: Array<{ index: number; id?: string; name?: string; argumentsDelta?: string }>
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    prompt_tokens_details?: { cached_tokens?: number }
    completion_tokens_details?: { reasoning_tokens?: number }
  }
  finishReason?: string | null
}

function parseOpenAiSseData(jsonText: string): ParsedSseChunk | undefined {
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(jsonText) as Record<string, unknown>
  } catch {
    return undefined
  }

  const out: ParsedSseChunk = {}
  if (parsed.usage && typeof parsed.usage === 'object') {
    out.usage = parsed.usage as ParsedSseChunk['usage']
  }

  const choices = Array.isArray(parsed.choices) ? parsed.choices : []
  const choice = choices[0] as Record<string, unknown> | undefined
  if (!choice) return out

  if (typeof choice.finish_reason === 'string' || choice.finish_reason === null) {
    out.finishReason = choice.finish_reason
  }

  const delta = (choice.delta ?? choice.message) as Record<string, unknown> | undefined
  if (!delta) return out

  if (typeof delta.content === 'string' && delta.content.length > 0) {
    out.textDelta = delta.content
  }
  const reasoning = typeof delta.reasoning_content === 'string'
    ? delta.reasoning_content
    : typeof delta.reasoning === 'string'
      ? delta.reasoning
      : undefined
  if (reasoning) {
    out.reasoningDelta = reasoning
  }

  if (Array.isArray(delta.tool_calls)) {
    const tcList: NonNullable<ParsedSseChunk['toolCallDeltas']> = []
    for (const rawTc of delta.tool_calls) {
      if (!rawTc || typeof rawTc !== 'object') continue
      const tc = rawTc as Record<string, unknown>
      const fn = tc.function as Record<string, unknown> | undefined
      tcList.push({
        index: typeof tc.index === 'number' ? tc.index : tcList.length,
        ...(typeof tc.id === 'string' && tc.id ? { id: tc.id } : {}),
        ...(typeof fn?.name === 'string' && fn.name ? { name: fn.name } : {}),
        ...(typeof fn?.arguments === 'string' && fn.arguments ? { argumentsDelta: fn.arguments } : {}),
      })
    }
    if (tcList.length) out.toolCallDeltas = tcList
  }

  return out
}

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly id: string
  readonly kind = 'openai-compatible' as const
  readonly label: string
  readonly requiresUserToken = false
  private readonly fetchImpl: FetchLike
  private readonly discoveryCacheTtlMs: number
  private discoveredCache?: { fetchedAt: number; models: AiModelOption[] }

  constructor(
    private readonly config: OpenAiCompatibleProviderConfig,
    options: OpenAiCompatibleProviderOptions = {},
  ) {
    this.id = config.id
    this.label = config.label
    this.fetchImpl = options.fetchImpl ?? fetch
    this.discoveryCacheTtlMs = options.discoveryCacheTtlMs ?? 60_000
  }

  isAvailable(_auth: AiAuthContext): boolean {
    return Boolean(this.config.baseUrl)
  }

  private authHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      ...(this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {}),
      ...(this.config.headers ?? {}),
    }
  }

  async listModels(_auth: AiAuthContext, signal?: AbortSignal): Promise<AiModelOption[]> {
    const staticOptions = this.config.models.map(item => toModelOption(this.config, item))
    if (!this.config.discoverModels) return staticOptions

    if (this.discoveredCache && Date.now() - this.discoveredCache.fetchedAt < this.discoveryCacheTtlMs) {
      return this.mergeModelLists(staticOptions, this.discoveredCache.models)
    }

    try {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), Math.min(this.config.timeoutMs ?? 8_000, 10_000))
      const combinedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
      try {
        const response = await this.fetchImpl(`${this.config.baseUrl}/models`, {
          method: 'GET',
          headers: this.authHeaders(),
          signal: combinedSignal,
        })
        if (!response.ok) {
          return staticOptions
        }
        const json = await response.json() as { data?: Array<{ id?: string }> }
        const discovered = (Array.isArray(json.data) ? json.data : [])
          .filter(item => typeof item?.id === 'string' && item.id.trim().length > 0)
          .slice(0, 80)
          .map(item => {
            const rawId = item.id!.trim()
            return toModelOption(this.config, {
              id: rawId,
              name: rawId,
              vision: /gpt-4o|gpt-4\.1|gpt-5|gemini|claude|vl|vision|pixtral/i.test(rawId),
              tools: true,
              reasoning: /reasoner|r1|o1|o3|o4|thinking|qwq/i.test(rawId),
            })
          })
        this.discoveredCache = { fetchedAt: Date.now(), models: discovered }
        return this.mergeModelLists(staticOptions, discovered)
      } finally {
        clearTimeout(timeout)
      }
    } catch {
      return staticOptions
    }
  }

  private mergeModelLists(primary: AiModelOption[], discovered: AiModelOption[]): AiModelOption[] {
    const seen = new Set(primary.map(item => item.id))
    return [...primary, ...discovered.filter(item => !seen.has(item.id))]
  }

  async createSession(options: AiSessionCreateOptions): Promise<AiSession> {
    const tools = options.tools ?? []
    const toolsByName = new Map<string, AiToolDefinition>(tools.map(tool => [tool.name, tool]))
    if (options.agent) {
      options.agent.authorizeDeclaredTools(tools.map(tool => tool.name), options.role)
    }

    const systemContent = options.agent
      ? `${options.agent.systemPreamble(options.role)}\n${options.systemMessage}`
      : options.systemMessage

    const messages: ChatMessage[] = systemContent ? [{ role: 'system', content: systemContent }] : []
    const listeners = new Set<(event: AiEvent) => void>()
    const sessionId = randomUUID()
    let activeAbort: AbortController | undefined
    let disconnected = false

    const emit = (event: AiEvent) => {
      for (const listener of [...listeners]) {
        listener(event)
      }
    }

    const secrets = [this.config.apiKey]

    const streamOneCompletion = async (
      turnSignal: AbortSignal,
      includeStreamUsage: boolean,
    ): Promise<{
      text: string
      reasoning: string
      toolCalls: PendingToolCall[]
      usage?: AiUsage
    }> => {
      const openAiTools = tools.length
        ? tools.map(tool => ({
          type: 'function' as const,
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters ?? { type: 'object', properties: {} },
          },
        }))
        : undefined

      const body: Record<string, unknown> = {
        model: options.model,
        messages,
        stream: true,
        ...(includeStreamUsage ? { stream_options: { include_usage: true } } : {}),
        ...(openAiTools ? { tools: openAiTools, tool_choice: 'auto' } : {}),
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
      }

      const response = await this.fetchImpl(`${this.config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: this.authHeaders(),
        body: JSON.stringify(body),
        signal: turnSignal,
      })

      if (!response.ok) {
        const errorText = await response.text().catch(() => '')
        // Some self-hosted OpenAI-compatible gateways reject `stream_options`; retry once without it.
        if (includeStreamUsage && response.status === 400 && /stream_options/i.test(errorText)) {
          return await streamOneCompletion(turnSignal, false)
        }
        const safeBody = redactSecret(errorText.slice(0, 500), secrets)
        const code = classifyHttpStatus(response.status, safeBody)
        throw new AiProviderError(
          code,
          `${this.label} (${options.model}) 请求失败 (${response.status})${safeBody ? `: ${safeBody}` : ''}`,
          { providerId: this.id, model: options.model, status: response.status },
        )
      }

      const contentType = response.headers.get('content-type') ?? ''
      // Handle gateways that return non-streaming JSON despite `stream: true`
      if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
        const jsonText = await response.text()
        const chunk = parseOpenAiSseData(jsonText)
        const text = chunk?.textDelta ?? ''
        const reasoning = chunk?.reasoningDelta ?? ''
        if (reasoning) emit({ type: 'reasoning_delta', delta: reasoning })
        if (text) emit({ type: 'text_delta', delta: text })
        const toolCalls: PendingToolCall[] = (chunk?.toolCallDeltas ?? []).map(tc => ({
          id: tc.id || randomUUID(),
          name: tc.name || '',
          argumentsJson: tc.argumentsDelta || '',
        })).filter(tc => tc.name)
        const usage = chunk?.usage ? this.toAiUsage(options.model, chunk.usage) : undefined
        if (usage) emit({ type: 'usage', usage })
        return { text, reasoning, toolCalls, usage }
      }

      if (!response.body) {
        throw new AiProviderError('INVALID_RESPONSE', `${this.label} (${options.model}) 返回了空响应体`, {
          providerId: this.id,
          model: options.model,
        })
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let text = ''
      let reasoning = ''
      let usage: AiUsage | undefined
      const toolBuffers = new Map<number, PendingToolCall>()

      const processLine = (rawLine: string) => {
        const line = rawLine.trim()
        if (!line || line.startsWith(':')) return
        if (!line.startsWith('data:')) return
        const payload = line.slice(5).trim()
        if (!payload || payload === '[DONE]') return
        const chunk = parseOpenAiSseData(payload)
        if (!chunk) return

        if (chunk.reasoningDelta) {
          reasoning += chunk.reasoningDelta
          emit({ type: 'reasoning_delta', delta: chunk.reasoningDelta })
        }
        if (chunk.textDelta) {
          text += chunk.textDelta
          emit({ type: 'text_delta', delta: chunk.textDelta })
        }
        if (chunk.toolCallDeltas) {
          for (const delta of chunk.toolCallDeltas) {
            const current = toolBuffers.get(delta.index) ?? { id: '', name: '', argumentsJson: '' }
            if (delta.id) current.id = delta.id
            if (delta.name) current.name += delta.name
            if (delta.argumentsDelta) current.argumentsJson += delta.argumentsDelta
            toolBuffers.set(delta.index, current)
          }
        }
        if (chunk.usage) {
          usage = this.toAiUsage(options.model, chunk.usage)
          emit({ type: 'usage', usage })
        }
      }

      try {
        while (true) {
          turnSignal.throwIfAborted()
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let newlineIdx = buffer.indexOf('\n')
          while (newlineIdx !== -1) {
            const line = buffer.slice(0, newlineIdx)
            buffer = buffer.slice(newlineIdx + 1)
            processLine(line)
            newlineIdx = buffer.indexOf('\n')
          }
        }
        buffer += decoder.decode()
        if (buffer.trim()) {
          for (const line of buffer.split(/\r?\n/)) processLine(line)
        }
      } finally {
        reader.releaseLock()
      }

      const toolCalls = [...toolBuffers.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, tc]) => ({
          id: tc.id || randomUUID(),
          name: tc.name.trim(),
          argumentsJson: tc.argumentsJson,
        }))
        .filter(tc => tc.name.length > 0)

      return { text, reasoning, toolCalls, usage }
    }

    const runSendAsync = async (input: AiSendInput, turnController: AbortController) => {
      const turnSignal = AbortSignal.any([options.signal, turnController.signal])
      try {
        if (options.agent) {
          await options.agent.recordRequest({ promptLen: input.prompt.length, model: options.model, provider: this.id }, options.role)
        }
        const userContent = await buildUserMessageContent(input.prompt, input.attachments)
        messages.push({ role: 'user', content: userContent })

        for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
          turnSignal.throwIfAborted()
          emit({ type: 'turn_start' })
          const result = await streamOneCompletion(turnSignal, true)

          if (result.toolCalls.length > 0) {
            messages.push({
              role: 'assistant',
              content: result.text || null,
              tool_calls: result.toolCalls.map(tc => ({
                id: tc.id,
                type: 'function',
                function: { name: tc.name, arguments: tc.argumentsJson || '{}' },
              })),
            })

            const toolResults = await executeToolCallsWithGuard(result.toolCalls, toolsByName, {
              agent: options.agent,
              role: options.role,
              onPreToolUse: options.onPreToolUse,
              emit,
              signal: turnSignal,
            })

            for (const toolResult of toolResults) {
              messages.push({
                role: 'tool',
                tool_call_id: toolResult.callId,
                content: toolResult.output,
              })
            }
            continue
          }

          messages.push({ role: 'assistant', content: result.text })
          emit({ type: 'message', content: result.text })
          emit({ type: 'idle' })
          return
        }

        throw new AiProviderError('INVALID_RESPONSE', `${this.label} (${options.model}) 连续工具调用超过上限（${MAX_TOOL_ITERATIONS} 轮）`, {
          providerId: this.id,
          model: options.model,
        })
      } catch (error) {
        if (disconnected) return
        const normalized = normalizeAiError(error, { providerId: this.id, model: options.model, secrets })
        emit({ type: 'error', message: normalized.message, error: normalized })
      } finally {
        if (activeAbort === turnController) activeAbort = undefined
      }
    }

    const providerId = this.id
    return {
      sessionId,
      providerId,
      model: options.model,
      on(handler: (event: AiEvent) => void) {
        listeners.add(handler)
        return () => { listeners.delete(handler) }
      },
      async send(input: AiSendInput) {
        if (disconnected) throw new AiProviderError('CANCELLED', 'AI 会话已断开', { providerId, model: options.model })
        const controller = new AbortController()
        activeAbort = controller
        // Execute asynchronously like event-driven sessions so waiters subscribed via `on()` receive all streaming events
        queueMicrotask(() => { void runSendAsync(input, controller) })
      },
      async abort() {
        activeAbort?.abort()
      },
      async disconnect() {
        disconnected = true
        activeAbort?.abort()
        listeners.clear()
      },
    }
  }

  private toAiUsage(model: string, raw: NonNullable<ParsedSseChunk['usage']>): AiUsage {
    return {
      providerId: this.id,
      model,
      ...(raw.prompt_tokens !== undefined ? { inputTokens: raw.prompt_tokens } : {}),
      ...(raw.completion_tokens !== undefined ? { outputTokens: raw.completion_tokens } : {}),
      ...(raw.prompt_tokens_details?.cached_tokens !== undefined ? { cacheReadTokens: raw.prompt_tokens_details.cached_tokens } : {}),
      ...(raw.completion_tokens_details?.reasoning_tokens !== undefined ? { reasoningTokens: raw.completion_tokens_details.reasoning_tokens } : {}),
    }
  }
}
