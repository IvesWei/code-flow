import type { ModelTimeouts } from '../execution/model-timeouts.js'
import {
  hasRepetitionLoop,
  SessionProgressTimeout,
  SessionStreamGuardError,
  type SessionProgress,
  type SessionStreamGuard,
} from '../execution/session-progress.js'
import { normalizeAiError } from './errors.js'
import type { AiEvent, AiSendInput, AiSession, AiTurnResult, AiUsage } from './types.js'

/**
 * Provider-agnostic streaming waiter & safety guard operating solely on platform `AiEvent`s.
 * Enforces first-response timeout, inactivity timeout, total duration limit, output/reasoning
 * character limits, repetition-loop detection, turn limits, and AbortSignal cancellation.
 */
export class AiStreamWaiter {
  private paused = false
  private refresh?: () => void

  constructor(private readonly session: Pick<AiSession, 'send' | 'on' | 'providerId' | 'model'>) {}

  pause(): void { this.paused = true; this.refresh?.() }
  resume(): void { this.paused = false; this.refresh?.() }

  async send(
    input: AiSendInput,
    timeout: number | ModelTimeouts,
    report: (progress: SessionProgress) => void = () => {},
    guard?: SessionStreamGuard,
  ): Promise<AiTurnResult & { hadOutput: boolean }> {
    const limits = typeof timeout === 'number' ? { firstResponseMs: timeout, inactivityMs: timeout } : timeout
    let firstResponse = true
    let progress: SessionProgress = { lastActivityAt: new Date().toISOString(), summary: '正在发送请求，等待模型响应' }
    let finalMessage = ''
    let streamedText = ''
    let streamedReasoning = ''
    let usage: AiUsage | undefined
    let hadOutput = false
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

    const outcome = new Promise<void>((resolve, reject) => {
      resolveOutcome = resolve
      rejectOutcome = reject
    })

    const failWith = (error: unknown) => {
      if (settled) return
      settled = true
      rejectOutcome(error)
    }

    const onAbort = () => failWith(new SessionStreamGuardError('ABORTED', 'AI 请求已取消'))
    if (guard?.signal) {
      if (guard.signal.aborted) {
        throw new SessionStreamGuardError('ABORTED', 'AI 请求已取消')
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
      if (timer) clearTimeout(timer)
      if (this.paused || settled) return
      const activeLimit = firstResponse ? limits.firstResponseMs : limits.inactivityMs
      timer = setTimeout(() => {
        failWith(new SessionProgressTimeout(activeLimit, progress, firstResponse))
      }, activeLimit)
    }
    this.refresh = refresh

    const touch = (summary: string, forceReport = false) => {
      firstResponse = false
      const now = Date.now()
      progress = { lastActivityAt: new Date(now).toISOString(), summary }
      refresh()
      if (forceReport || now - lastReported >= 400) {
        lastReported = now
        report(progress)
      }
    }

    const unsubscribe = this.session.on((event: AiEvent) => {
      if (settled) return
      switch (event.type) {
        case 'turn_start':
          turnStarts++
          if (guard?.maxTurns && turnStarts > guard.maxTurns) {
            failWith(new SessionStreamGuardError(
              'TURN_LIMIT',
              `模型未在单回合内完成输出（已进入第 ${turnStarts} 回合，可能因输出超限被截断），已自动熔断中止`,
            ))
          }
          break
        case 'text_delta':
          if (event.delta) {
            hadOutput = true
            streamedText += event.delta
            outputChars += event.delta.length
            streamTail = (streamTail + event.delta).slice(-4096)
            touch('模型正在输出内容')
            if (guard?.maxOutputChars && outputChars > guard.maxOutputChars) {
              failWith(new SessionStreamGuardError(
                'OUTPUT_LIMIT',
                `模型流式输出超过单次上限（${guard.maxOutputChars} 字符），疑似超长或失控生成，已自动熔断中止`,
              ))
              return
            }
            if (guard?.detectRepetition && outputChars >= nextRepetitionCheck) {
              nextRepetitionCheck = outputChars + 2000
              if (hasRepetitionLoop(streamTail)) {
                failWith(new SessionStreamGuardError('REPETITION_LOOP', '检测到模型陷入重复输出循环，已自动熔断中止'))
                return
              }
            }
          }
          break
        case 'reasoning_delta':
          if (event.delta) {
            streamedReasoning += event.delta
            reasoningChars += event.delta.length
            touch('模型正在推理')
            if (guard?.maxReasoningChars && reasoningChars > guard.maxReasoningChars) {
              failWith(new SessionStreamGuardError(
                'REASONING_LIMIT',
                `模型推理内容超过上限（${guard.maxReasoningChars} 字符），已自动熔断中止`,
              ))
            }
          }
          break
        case 'tool_call_start':
          touch(`正在调用工具 ${event.toolName}`, true)
          break
        case 'tool_call_end':
          touch(`工具 ${event.toolName}${event.success ? '完成' : '失败'}`, true)
          break
        case 'usage':
          usage = event.usage
          break
        case 'message':
          if (event.content) {
            hadOutput = true
            if (guard?.maxOutputChars && event.content.length > guard.maxOutputChars) {
              failWith(new SessionStreamGuardError(
                'OUTPUT_LIMIT',
                `模型输出体积（${event.content.length} 字符）超过单次上限（${guard.maxOutputChars} 字符），已自动熔断中止`,
              ))
              return
            }
          }
          finalMessage = event.content
          touch('已收到模型回复', true)
          break
        case 'idle':
          if (!settled) {
            settled = true
            resolveOutcome()
          }
          break
        case 'error':
          failWith(event.error ?? normalizeAiError(new Error(event.message), {
            providerId: this.session.providerId,
            model: this.session.model,
          }))
          break
      }
    })

    try {
      refresh()
      await this.session.send(input)
      await outcome
      return {
        content: finalMessage || streamedText,
        reasoning: streamedReasoning,
        providerId: this.session.providerId,
        model: this.session.model,
        ...(usage ? { usage } : {}),
        hadOutput,
      }
    } finally {
      if (timer) clearTimeout(timer)
      if (totalTimer) clearTimeout(totalTimer)
      if (guard?.signal) guard.signal.removeEventListener('abort', onAbort)
      this.refresh = undefined
      unsubscribe()
    }
  }
}
