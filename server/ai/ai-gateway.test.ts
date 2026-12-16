import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { defineTool } from '@github/copilot-sdk'
import { formatModelIdentifier, isCopilotModelId, parseModelIdentifier } from '../../shared/ai.js'
import { runAgent } from '../agents/runtime.js'
import { SessionProgressWaiter } from '../execution/session-progress.js'
import { modelTimeouts } from '../execution/model-timeouts.js'
import { validateModel } from '../execution/models.js'
import { loadAiConfig } from './config.js'
import { AiProviderError, classifyHttpStatus, redactSecret } from './errors.js'
import { AiGateway } from './gateway.js'
import { OpenAiCompatibleProvider, type FetchLike } from './providers/openai-compatible.js'
import { AiStreamWaiter } from './stream-guard.js'
import type { AiEvent, AiSession, AiSessionCreateOptions, LlmProvider } from './types.js'

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  })
}

test('shared/ai parses legacy Copilot IDs, namespaced provider IDs and auto mode cleanly', () => {
  assert.deepEqual(parseModelIdentifier('auto'), { raw: 'auto', isAuto: true, providerId: 'auto', modelId: 'auto', explicitProvider: false })
  assert.deepEqual(parseModelIdentifier('claude-sonnet-4'), { raw: 'claude-sonnet-4', isAuto: false, providerId: 'copilot', modelId: 'claude-sonnet-4', explicitProvider: false })
  assert.deepEqual(parseModelIdentifier('deepseek:deepseek-chat'), { raw: 'deepseek:deepseek-chat', isAuto: false, providerId: 'deepseek', modelId: 'deepseek-chat', explicitProvider: true })
  assert.equal(formatModelIdentifier('copilot', 'claude-sonnet-4'), 'claude-sonnet-4')
  assert.equal(formatModelIdentifier('openai', 'gpt-4.1'), 'openai:gpt-4.1')
  assert.equal(isCopilotModelId('auto'), true)
  assert.equal(isCopilotModelId('claude-sonnet-4'), true)
  assert.equal(isCopilotModelId('deepseek:deepseek-chat'), false)
})

test('server/ai/config parses multi-provider JSON, shorthand envs, and route rules safely', () => {
  const cfg = loadAiConfig({
    AI_DEFAULT_MODEL: 'deepseek:deepseek-chat',
    AI_PROVIDERS_JSON: JSON.stringify([
      {
        id: 'qwen',
        type: 'openai-compatible',
        label: '通义千问',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/',
        apiKey: 'sk-qwen-secret-1234',
        models: [{ id: 'qwen-plus', name: 'Qwen Plus', vision: false, tools: true }],
      },
      { id: 'copilot', type: 'openai-compatible', baseUrl: 'https://bad.example' }, // reserved id ignored
    ]),
    DEEPSEEK_API_KEY: 'sk-ds-secret-5678',
    AI_ROUTE_RULES_JSON: JSON.stringify([
      { id: 'inline-fast', capability: 'doc.inline-ai', primary: 'deepseek:deepseek-chat', fallbacks: ['qwen:qwen-plus'] },
    ]),
  })

  assert.equal(cfg.defaultModel, 'deepseek:deepseek-chat')
  assert.equal(cfg.providers.length, 2)
  assert.equal(cfg.providers[0].id, 'qwen')
  assert.equal(cfg.providers[0].baseUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1')
  assert.equal(cfg.providers[1].id, 'deepseek')
  assert.equal(cfg.routeRules.length, 1)
  assert.equal(cfg.routeRules[0].capability, 'doc.inline-ai')
  assert.deepEqual(cfg.routeRules[0].fallbacks, ['qwen:qwen-plus'])
})

test('OpenAiCompatibleProvider streams SSE text, reasoning_content, usage, vision attachments, tool loop with AgentExecution gate, and redacts secrets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-ai-openai-'))
  const imgPath = join(root, 'mockup.png')
  await writeFile(imgPath, Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))

  try {
    const capturedBodies: Array<Record<string, unknown>> = []
    let callNum = 0

    const mockFetch: FetchLike = async (url, init) => {
      const target = String(url)
      if (target.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'custom-vlm' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      callNum++
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      capturedBodies.push(body)

      // First call: request a permitted tool AND a forbidden shell tool to verify AgentExecution gate
      if (callNum === 1) {
        return sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '先读取文件确认上下文。' } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'workspace_read', arguments: '{"path":' } }] } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"README.md"}' } }] } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1, id: 'call_2', type: 'function', function: { name: 'shell', arguments: '{"cmd":"rm -rf /"}' } }] } }] })}\n\n`,
          `data: [DONE]\n\n`,
        ])
      }

      // Second call: return final streamed text + usage
      return sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: '{"summary":"完成",' } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: '"ok":true}' } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 34 } })}\n\n`,
        `data: [DONE]\n\n`,
      ])
    }

    const provider = new OpenAiCompatibleProvider(
      {
        id: 'deepseek',
        type: 'openai-compatible',
        label: 'DeepSeek',
        baseUrl: 'https://api.deepseek.example/v1',
        apiKey: 'sk-super-secret-key-99999',
        models: [{ id: 'deepseek-reasoner', name: 'DeepSeek R1', vision: true, tools: true, reasoning: true }],
        discoverModels: true,
      },
      { fetchImpl: mockFetch },
    )

    const catalog = await provider.listModels({})
    assert.ok(catalog.some(m => m.id === 'deepseek:deepseek-reasoner' && m.reasoning === true))
    assert.ok(catalog.some(m => m.id === 'deepseek:custom-vlm'))

    let readInvoked = false
    const result = await runAgent(
      'requirements',
      { test: true },
      { resource: 'test:openai-tool-loop', revision: 1, signal: new AbortController().signal, onEvent: async () => {} },
      async (_snap, agent) => {
        const session = await provider.createSession({
          model: 'deepseek-reasoner',
          systemMessage: 'Return strict JSON.',
          tools: [
            {
              name: 'workspace_read',
              description: 'Read a workspace file',
              parameters: { type: 'object', properties: { path: { type: 'string' } } },
              handler: async args => {
                readInvoked = true
                return { path: (args as { path: string }).path, content: 'hello world' }
              },
            },
          ],
          auth: {},
          signal: new AbortController().signal,
          agent,
          role: 'requirements',
        })
        try {
          const waiter = new AiStreamWaiter(session)
          return await waiter.send(
            { prompt: 'Inspect README and screenshot', attachments: [{ type: 'file', path: imgPath, displayName: 'mockup.png' }] },
            modelTimeouts(30_000),
          )
        } finally {
          await session.disconnect()
        }
      },
    )

    assert.equal(readInvoked, true)
    assert.equal(result.content, '{"summary":"完成","ok":true}')
    assert.equal(result.reasoning, '先读取文件确认上下文。')
    assert.equal(result.usage?.inputTokens, 120)
    assert.equal(result.usage?.outputTokens, 34)

    // Verify first request carried multimodal image_url data URI
    const firstUserMsg = (capturedBodies[0].messages as Array<{ role: string; content: unknown }>)[1]
    assert.ok(Array.isArray(firstUserMsg.content))
    assert.ok((firstUserMsg.content as Array<{ type: string; image_url?: { url: string } }>).some(p => p.type === 'image_url' && p.image_url?.url.startsWith('data:image/png;base64,')))

    // Verify second request included both tool responses, with `shell` denied by AgentExecution
    const secondMessages = capturedBodies[1].messages as Array<{ role: string; tool_call_id?: string; content: string }>
    const readToolMsg = secondMessages.find(m => m.role === 'tool' && m.tool_call_id === 'call_1')
    const shellToolMsg = secondMessages.find(m => m.role === 'tool' && m.tool_call_id === 'call_2')
    assert.match(readToolMsg?.content ?? '', /hello world/)
    assert.match(shellToolMsg?.content ?? '', /outside its assigned role|AGENT_TOOL/i)

    // Verify secret redaction & HTTP error classification
    assert.equal(classifyHttpStatus(429, 'rate limit exceeded'), 'RATE_LIMITED')
    assert.equal(classifyHttpStatus(401, 'invalid api key'), 'AUTH_INVALID')
    assert.equal(classifyHttpStatus(400, 'maximum context length exceeded'), 'CONTEXT_TOO_LONG')
    assert.equal(redactSecret('Failed with Bearer sk-super-secret-key-99999', ['sk-super-secret-key-99999']), 'Failed with Bearer [REDACTED]')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('AiGateway routes by capability rules, falls back safely on pre-output 429 when idempotent, blocks non-idempotent replay, and enforces B-track agent-session guard', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-ai-router-'))
  try {
    const makeFakeProvider = (
      id: string,
      label: string,
      modelId: string,
      vision: boolean,
      behavior: (emit: (event: AiEvent) => void) => void,
    ): LlmProvider => ({
      id,
      kind: 'openai-compatible',
      label,
      isAvailable: () => true,
      async listModels() {
        return [{
          id: `${id}:${modelId}`,
          name: modelId,
          provider: id,
          providerLabel: label,
          providerKind: 'openai-compatible',
          policy: 'enabled',
          vision,
          tools: true,
          supportsAgentSession: false,
        }]
      },
      async createSession(options: AiSessionCreateOptions): Promise<AiSession> {
        const listeners = new Set<(event: AiEvent) => void>()
        const emit = (event: AiEvent) => { for (const fn of listeners) fn(event) }
        return {
          sessionId: `${id}-sess`,
          providerId: id,
          model: options.model,
          on(fn) { listeners.add(fn); return () => listeners.delete(fn) },
          async send() { queueMicrotask(() => behavior(emit)) },
          async abort() {},
          async disconnect() { listeners.clear() },
        }
      },
    })

    let primaryCalls = 0
    let backupCalls = 0
    const rateLimitedPrimary = makeFakeProvider('primary', 'Primary', 'fast-1', false, emit => {
      primaryCalls++
      emit({ type: 'error', message: '429 Too Many Requests', error: new AiProviderError('RATE_LIMITED', '429 Too Many Requests', { providerId: 'primary', status: 429 }) })
    })
    const healthyBackup = makeFakeProvider('backup', 'Backup', 'fast-2', true, emit => {
      backupCalls++
      emit({ type: 'turn_start' })
      emit({ type: 'text_delta', delta: '{"ok":"from-backup"}' })
      emit({ type: 'message', content: '{"ok":"from-backup"}' })
      emit({ type: 'idle' })
    })

    const observations: Array<{ providerId: string; success: boolean; fallbackFrom?: string }> = []
    const gateway = new AiGateway({
      config: {
        defaultModel: 'auto',
        copilotEnabled: false,
        providers: [],
        routeRules: [
          { id: 'doc-fast', capability: 'doc.inline-ai', primary: 'primary:fast-1', fallbacks: ['backup:fast-2'] },
        ],
      },
      providers: [rateLimitedPrimary, healthyBackup],
      onObserve: event => {
        observations.push({ providerId: event.providerId, success: event.success, fallbackFrom: event.fallbackFrom })
      },
    })

    // 1. Idempotent request automatically falls back from rate-limited primary to healthy backup
    const ok = await gateway.runStructuredSession({
      role: 'requirements',
      resource: 'router:test:fallback',
      revision: 1,
      capability: 'doc.inline-ai',
      modelId: 'auto',
      systemMessage: 'Return JSON',
      initialPrompt: 'Rewrite this',
      validate: raw => JSON.parse(raw) as { ok: string },
      auth: {},
      signal: new AbortController().signal,
      root,
      sessionsSubdir: 'documents',
      timeout: modelTimeouts(10_000),
      idempotent: true,
    })
    assert.equal(ok.value.ok, 'from-backup')
    assert.equal(ok.providerId, 'backup')
    assert.equal(ok.fallbackFrom, 'primary:fast-1')
    assert.equal(primaryCalls, 1)
    assert.equal(backupCalls, 1)
    assert.equal(observations.length, 2)
    assert.equal(observations[1].fallbackFrom, 'primary:fast-1')

    // 2. Non-idempotent request MUST NOT silently fall back / replay
    await assert.rejects(
      gateway.runStructuredSession({
        role: 'requirements',
        resource: 'router:test:no-replay',
        revision: 1,
        capability: 'doc.inline-ai',
        modelId: 'auto',
        systemMessage: 'Return JSON',
        initialPrompt: 'Mutating op',
        validate: raw => JSON.parse(raw),
        auth: {},
        signal: new AbortController().signal,
        root,
        sessionsSubdir: 'documents',
        timeout: modelTimeouts(10_000),
        idempotent: false,
      }),
      /429/,
    )
    assert.equal(backupCalls, 1)

    // 3. Model catalog validation rejects non-vision model for images & non-agent-session provider for B-track
    const catalog = await gateway.listModels({})
    assert.equal(validateModel('backup:fast-2', catalog, true), 'backup:fast-2')
    assert.throws(() => validateModel('primary:fast-1', catalog, true), /不支持设计截图/)
    assert.throws(() => validateModel('backup:fast-2', catalog, false, { requireAgentSession: true }), /本地 Agent 运行时/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('AiGateway.createBridgeClient adapts OpenAiCompatibleProvider to Copilot-shaped sessions with custom tools and sessionId preservation', async () => {
  let step = 0
  const mockFetch: FetchLike = async () => {
    step++
    if (step === 1) {
      return sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'tc-1', type: 'function', function: { name: 'workspace_list', arguments: '{}' } }] } }] })}\n\n`,
        `data: [DONE]\n\n`,
      ])
    }
    return sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'bridged-final-answer' } }] })}\n\n`,
      `data: [DONE]\n\n`,
    ])
  }

  const provider = new OpenAiCompatibleProvider(
    {
      id: 'openai',
      type: 'openai-compatible',
      label: 'OpenAI',
      baseUrl: 'https://api.openai.example/v1',
      apiKey: 'sk-test-bridge-key',
      models: [{ id: 'gpt-4.1', name: 'GPT-4.1', vision: true, tools: true }],
    },
    { fetchImpl: mockFetch },
  )

  const gateway = new AiGateway({
    config: { defaultModel: 'auto', copilotEnabled: false, providers: [], routeRules: [] },
    providers: [provider],
  })

  const { client, decision } = await gateway.createBridgeClient(
    { role: 'requirements', capability: 'requirements.analyze', preferredModel: 'openai:gpt-4.1', requirements: { tools: true } },
    {},
    new AbortController().signal,
  )
  assert.equal(decision.primary.providerId, 'openai')

  let toolCalled = false
  const session = await client.createSession({
    sessionId: 'fixed-session-id-123',
    model: 'openai:gpt-4.1',
    availableTools: ['workspace_list'],
    tools: [
      defineTool('workspace_list', {
        description: 'List files',
        parameters: { type: 'object', properties: {} },
        handler: async () => { toolCalled = true; return ['src/index.ts'] },
      }),
    ],
    systemMessage: { mode: 'replace', content: 'Analyze workspace.' },
    onPermissionRequest: async () => ({ kind: 'reject' }),
  })
  assert.equal(session.sessionId, 'fixed-session-id-123')

  try {
    const waiter = new SessionProgressWaiter({
      on: session.on.bind(session),
      send: opts => session.send(opts),
    })
    const reply = await waiter.send({ prompt: 'List files and answer' }, modelTimeouts(15_000))
    assert.equal(toolCalled, true)
    assert.equal(reply?.data.content, 'bridged-final-answer')
  } finally {
    await session.disconnect()
    await client.stop()
  }
})

test('AiGateway.runStructuredSession forwards vision attachments on initial turn and routes with requiresVision', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-ai-structured-vision-'))
  try {
    const imgPath = join(root, 'ref.png')
    await writeFile(imgPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))

    const receivedBodies: Array<Record<string, unknown>> = []
    let callIdx = 0
    const mockFetch: FetchLike = async (_url, init) => {
      receivedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      callIdx += 1
      const content = callIdx === 1 ? 'not json yet' : JSON.stringify({ theme: 'dark', primary: '#38bdf8' })
      return sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\n`,
        'data: [DONE]\n\n',
      ])
    }

    const provider = new OpenAiCompatibleProvider(
      {
        id: 'openai',
        label: 'OpenAI',
        kind: 'openai-compatible',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-vision-test',
        models: [
          { id: 'text-only', name: 'Text Only', vision: false, tools: true },
          { id: 'gpt-4.1', name: 'GPT-4.1', vision: true, tools: true },
        ],
      },
      { fetchImpl: mockFetch },
    )

    const gateway = new AiGateway({
      config: { defaultModel: 'auto', copilotEnabled: false, providers: [], routeRules: [] },
      providers: [provider],
    })

    const result = await gateway.runStructuredSession({
      role: 'ui-design',
      resource: 'ui-design:detect-style:test',
      revision: 1,
      capability: 'ui-design.detect-style',
      modelId: 'auto',
      systemMessage: 'Return JSON only.',
      initialPrompt: 'Extract style from screenshot.',
      requiresVision: true,
      attachments: [{ type: 'file', path: imgPath, displayName: 'ref.png' }],
      validate: raw => JSON.parse(raw) as { theme: string; primary: string },
      buildRepairPrompt: () => 'Return valid JSON now.',
      auth: {},
      signal: new AbortController().signal,
      root,
      sessionsSubdir: 'ui-design',
      timeout: modelTimeouts(15_000),
    })

    assert.equal(result.model, 'gpt-4.1')
    assert.deepEqual(result.value, { theme: 'dark', primary: '#38bdf8' })
    assert.equal(receivedBodies.length, 2)
    const firstMessages = receivedBodies[0].messages as Array<{ role: string; content: unknown }>
    const firstUser = firstMessages.find(m => m.role === 'user')!
    assert.ok(Array.isArray(firstUser.content))
    assert.ok((firstUser.content as Array<{ type: string; image_url?: { url: string } }>).some(
      part => part.type === 'image_url' && part.image_url?.url.startsWith('data:image/png;base64,'),
    ))
    // Repair turn does not resend the attachment a second time
    const secondMessages = receivedBodies[1].messages as Array<{ role: string; content: unknown }>
    const lastUser = secondMessages[secondMessages.length - 1]
    assert.equal(typeof lastUser.content, 'string')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
