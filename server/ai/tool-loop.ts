import type { AgentRole } from '../agents/profiles.js'
import type { AgentExecution } from '../agents/runtime.js'
import type { AiEvent, AiToolDefinition } from './types.js'

export interface PendingToolCall {
  id: string
  name: string
  argumentsJson: string
}

export interface ExecutedToolResult {
  callId: string
  toolName: string
  success: boolean
  output: string
}

const MAX_TOOL_RESULT_CHARS = 120_000

function stringifyToolOutput(value: unknown): string {
  if (typeof value === 'string') return value.slice(0, MAX_TOOL_RESULT_CHARS)
  try {
    const json = JSON.stringify(value)
    return json.length > MAX_TOOL_RESULT_CHARS ? `${json.slice(0, MAX_TOOL_RESULT_CHARS)}...(truncated)` : json
  } catch {
    return String(value).slice(0, MAX_TOOL_RESULT_CHARS)
  }
}

export async function executeToolCallsWithGuard(
  calls: readonly PendingToolCall[],
  toolsByName: ReadonlyMap<string, AiToolDefinition>,
  options: {
    agent?: AgentExecution
    role?: AgentRole
    onPreToolUse?: (toolName: string, args: unknown) => Promise<{ allowed: true } | { allowed: false; reason: string }>
    emit: (event: AiEvent) => void
    signal: AbortSignal
  },
): Promise<ExecutedToolResult[]> {
  const results: ExecutedToolResult[] = []

  for (const call of calls) {
    options.signal.throwIfAborted()
    let parsedArgs: unknown = {}
    if (call.argumentsJson.trim()) {
      try {
        parsedArgs = JSON.parse(call.argumentsJson)
      } catch {
        parsedArgs = { _rawArguments: call.argumentsJson }
      }
    }

    options.emit({
      type: 'tool_call_start',
      callId: call.id,
      toolName: call.name,
      arguments: parsedArgs,
    })

    // 1. Platform AgentExecution role/budget/allowlist gate
    if (options.agent) {
      const gate = options.agent.authorizeToolCall(call.name, options.role)
      if (!gate.allowed) {
        const denied = JSON.stringify({ error: gate.reason })
        options.emit({ type: 'tool_call_end', callId: call.id, toolName: call.name, success: false, summary: gate.reason })
        results.push({ callId: call.id, toolName: call.name, success: false, output: denied })
        continue
      }
    }

    // 2. Caller-provided pre-tool hook
    if (options.onPreToolUse) {
      const hook = await options.onPreToolUse(call.name, parsedArgs)
      if (!hook.allowed) {
        const denied = JSON.stringify({ error: hook.reason })
        options.emit({ type: 'tool_call_end', callId: call.id, toolName: call.name, success: false, summary: hook.reason })
        results.push({ callId: call.id, toolName: call.name, success: false, output: denied })
        continue
      }
    }

    // 3. Tool lookup & execution
    const tool = toolsByName.get(call.name)
    if (!tool) {
      const missing = JSON.stringify({ error: `Tool "${call.name}" is not available in this session.` })
      options.emit({ type: 'tool_call_end', callId: call.id, toolName: call.name, success: false, summary: 'unknown tool' })
      results.push({ callId: call.id, toolName: call.name, success: false, output: missing })
      continue
    }

    try {
      const rawOutput = await tool.handler(parsedArgs)
      const output = stringifyToolOutput(rawOutput)
      options.emit({ type: 'tool_call_end', callId: call.id, toolName: call.name, success: true })
      results.push({ callId: call.id, toolName: call.name, success: true, output })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const output = JSON.stringify({ error: message })
      options.emit({ type: 'tool_call_end', callId: call.id, toolName: call.name, success: false, summary: message.slice(0, 200) })
      results.push({ callId: call.id, toolName: call.name, success: false, output })
    }
  }

  return results
}
