import type { CopilotSession, SessionEvent } from '@github/copilot-sdk'
import { toolArguments } from './tool-detail.js'
import type { ModelTimeouts } from './model-timeouts.js'

export interface SessionProgress {
  lastActivityAt: string
  summary: string
}

export interface SessionStreamGuard {
  maxTotalMs?: number
  maxOutputChars?: number
  maxReasoningChars?: number
  maxTurns?: number
  detectRepetition?: boolean
  signal?: AbortSignal
}

export class SessionStreamGuardError extends Error {
  constructor(
    readonly code: 'OUTPUT_LIMIT' | 'REASONING_LIMIT' | 'REPETITION_LOOP' | 'TURN_LIMIT' | 'TOTAL_TIMEOUT' | 'ABORTED',
    message: string,
  ) {
    super(message)
    this.name = 'SessionStreamGuardError'
  }
}

export function hasRepetitionLoop(sample: string): boolean {
  if (sample.length < 1800) return false
  const tail = sample.slice(-3600)
  for (let period = 32; period <= 360; period++) {
    const needed = period * 6
    if (tail.length < needed) break
    const unit = tail.slice(tail.length - period)
    if (!unit.trim()) continue
    let repeated = true
    for (let k = 2; k <= 6; k++) {
      if (tail.slice(tail.length - period * k, tail.length - period * (k - 1)) !== unit) {
        repeated = false
        break
      }
    }
    if (repeated) return true
  }
  return false
}

export class SessionProgressTimeout extends Error {
  constructor(timeout: number, progress: SessionProgress, firstResponse = false) {
    super(`${firstResponse ? '等待首次模型或工具响应超时：' : ''}连续 ${Math.round(timeout / 1000)} 秒未收到模型或工具进展，等待 session.idle 超时。最后活动：${progress.summary}（${progress.lastActivityAt}）。未自动重试或重放命令。`)
    this.name = 'SessionProgressTimeout'
  }
}

type SessionSource = Pick<CopilotSession, 'send' | 'on'>

export class SessionProgressWaiter {
  private paused = false
  private refresh?: () => void

  constructor(private readonly session: SessionSource) {}

  pause(): void { this.paused = true; this.refresh?.() }
  resume(): void { this.paused = false; this.refresh?.() }

  async send(
    options: Parameters<CopilotSession['send']>[0],
    timeout: number | ModelTimeouts,
    report: (progress: SessionProgress) => void = () => {},
    guard?: SessionStreamGuard,
  ): Promise<Extract<SessionEvent, { type: 'assistant.message' }> | undefined> {
    const limits = typeof timeout === 'number' ? { firstResponseMs: timeout, inactivityMs: timeout } : timeout
    let firstResponse = true
    let progress: SessionProgress = { lastActivityAt: new Date().toISOString(), summary: '正在发送请求，等待 SDK 接收' }
    let lastMessage: Extract<SessionEvent, { type: 'assistant.message' }> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let totalTimer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    let resolveOutcome!: () => void
    let rejectOutcome!: (error: unknown) => void
    let lastReported = 0
    let outputChars = 0
    let reasoningChars = 0
    let turnStarts = 0
    let streamTail = ''
    let nextRepetitionCheck = 6000
    const tools = new Map<string, string>()
    const outcome = new Promise<void>((resolve, reject) => { resolveOutcome = resolve; rejectOutcome = reject })
    const failWith = (error: unknown) => {
      if (settled) return
      settled = true
      rejectOutcome(error)
    }
    const onAbort = () => failWith(new SessionStreamGuardError('ABORTED', '设计生成已取消'))
    if (guard?.signal) {
      if (guard.signal.aborted) {
        throw new SessionStreamGuardError('ABORTED', '设计生成已取消')
      }
      guard.signal.addEventListener('abort', onAbort, { once: true })
    }
    if (guard?.maxTotalMs && guard.maxTotalMs > 0) {
      totalTimer = setTimeout(() => {
        failWith(new SessionStreamGuardError(
          'TOTAL_TIMEOUT',
          `单次生成超过总时长上限（${Math.round(guard.maxTotalMs! / 1000)} 秒），已自动中止。最后活动：${progress.summary}`,
        ))
      }, guard.maxTotalMs)
    }
    const refresh = () => {
      clearTimeout(timer)
      const duration = firstResponse ? limits.firstResponseMs : limits.inactivityMs
      if (!settled && !this.paused) timer = setTimeout(() => {
        failWith(new SessionProgressTimeout(duration, progress, firstResponse))
      }, duration)
    }
    this.refresh = refresh
    const unsubscribe = this.session.on((event) => {
      if (settled) return
      if (event.type === 'session.idle' && event.data.mode !== 'autopilot') {
        settled = true
        resolveOutcome()
        return
      }
      if (event.type === 'session.error') {
        failWith(new Error(event.data.message))
        return
      }
      let summary: string | undefined
      let immediate = false
      let meaningful = true
      if (event.type === 'assistant.turn_start') {
        turnStarts++
        if (guard?.maxTurns && turnStarts > guard.maxTurns) {
          failWith(new SessionStreamGuardError(
            'TURN_LIMIT',
            `模型未在单回合内完成输出（已进入第 ${turnStarts} 回合，可能因输出超限被截断），已自动熔断中止`,
          ))
          return
        }
        summary = 'SDK 已启动模型回合，等待模型响应'
        meaningful = false
        immediate = true
      } else if (event.type === 'session.compaction_start') {
        summary = 'Copilot SDK 正在压缩上下文，等待模型或工具进展'
        meaningful = false
        immediate = true
      } else if (event.type === 'session.compaction_complete') {
        summary = event.data.success ? 'Copilot SDK 上下文压缩完成，等待模型或工具进展' : 'Copilot SDK 上下文压缩未成功，等待后续事件'
        meaningful = false
        immediate = true
      } else if (event.type === 'session.truncation') {
        summary = 'Copilot SDK 已截断部分会话上下文，等待模型或工具进展'
        meaningful = false
        immediate = true
      } else if (event.type === 'assistant.message') {
        const contentLen = event.data.content?.length ?? 0
        if (guard?.maxOutputChars && contentLen > guard.maxOutputChars) {
          failWith(new SessionStreamGuardError(
            'OUTPUT_LIMIT',
            `模型输出体积（${contentLen} 字符）超过单次上限（${guard.maxOutputChars} 字符），已自动熔断中止`,
          ))
          return
        }
        lastMessage = event
        summary = '模型已返回消息，等待会话结束或下一步工具执行'
        immediate = true
      } else if (event.type === 'assistant.message_delta' || event.type === 'assistant.reasoning_delta') {
        const delta = 'deltaContent' in event.data && typeof event.data.deltaContent === 'string' ? event.data.deltaContent : ''
        if (event.type === 'assistant.message_delta') {
          outputChars += delta.length
          if (guard?.maxOutputChars && outputChars > guard.maxOutputChars) {
            failWith(new SessionStreamGuardError(
              'OUTPUT_LIMIT',
              `模型流式输出超过单次上限（${guard.maxOutputChars} 字符），疑似超长或失控生成，已自动熔断中止`,
            ))
            return
          }
          if (guard?.detectRepetition && delta) {
            streamTail = (streamTail + delta).slice(-4096)
            if (outputChars >= nextRepetitionCheck) {
              nextRepetitionCheck = outputChars + 2000
              if (hasRepetitionLoop(streamTail)) {
                failWith(new SessionStreamGuardError(
                  'REPETITION_LOOP',
                  '检测到模型陷入重复输出循环，已自动熔断中止',
                ))
                return
              }
            }
          }
        } else {
          reasoningChars += delta.length
          if (guard?.maxReasoningChars && reasoningChars > guard.maxReasoningChars) {
            failWith(new SessionStreamGuardError(
              'REASONING_LIMIT',
              `模型推理内容超过上限（${guard.maxReasoningChars} 字符），已自动熔断中止`,
            ))
            return
          }
        }
        summary = tools.size ? `模型正在响应；未结束工具：${[...tools.values()].join('；')}` : '模型正在响应'
      } else if (event.type === 'tool.execution_start') {
        const detail = toolArguments(event.data.arguments)?.split('\n')[0]?.slice(0, 160)
        const name = `${event.data.toolName}${detail ? ` · ${detail}` : ''}`
        tools.set(event.data.toolCallId, name)
        summary = `正在执行 ${name}`
        immediate = true
      } else if (event.type === 'tool.execution_complete') {
        const name = tools.get(event.data.toolCallId) || '工具'
        tools.delete(event.data.toolCallId)
        summary = tools.size ? `未结束工具：${[...tools.values()].join('；')}` : `${name} 已返回，等待模型下一步`
        immediate = true
      } else if (event.type === 'tool.execution_progress' || event.type === 'tool.execution_partial_result') {
        summary = `工具正在返回进展：${tools.get(event.data.toolCallId) || event.data.toolCallId}`
      }
      if (!summary) return
      progress = { lastActivityAt: new Date().toISOString(), summary: summary.slice(0, 1000) }
      if (meaningful) { firstResponse = false; refresh() }
      if (immediate || Date.now() - lastReported >= 10_000) {
        lastReported = Date.now()
        try { report(progress) } catch (error) { failWith(error) }
      }
    })
    try {
      report(progress)
      refresh()
      await Promise.race([this.session.send(options).then(() => {
        if (!settled && progress.summary === '正在发送请求，等待 SDK 接收') {
          progress = { lastActivityAt: new Date().toISOString(), summary: 'SDK 已接收请求，等待模型响应' }
          report(progress)
        }
        return outcome
      }), outcome])
      return lastMessage
    } finally {
      settled = true
      clearTimeout(timer)
      clearTimeout(totalTimer)
      guard?.signal?.removeEventListener('abort', onAbort)
      this.refresh = undefined
      unsubscribe()
    }
  }
}