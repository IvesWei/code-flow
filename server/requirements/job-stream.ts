import type {
  RequirementJob,
  RequirementJobStage,
  RequirementPartialAnalysis,
  RequirementPartialPrd,
  RequirementStreamEvent,
} from '../../shared/requirements.js'

type Listener = (event: RequirementStreamEvent) => void
type StreamEventPayload = RequirementStreamEvent extends infer E ? (E extends RequirementStreamEvent ? Omit<E, 'seq' | 'at'> : never) : never

interface JobChannel {
  ownerId: number
  projectId: string
  jobId: string
  stage: RequirementJobStage
  seq: number
  history: RequirementStreamEvent[]
  latestPrdPartial?: RequirementStreamEvent & { kind: 'prd_partial' }
  latestAnalysisPartial?: RequirementStreamEvent & { kind: 'analysis_partial' }
  doneEvent?: RequirementStreamEvent & { kind: 'done' }
  listeners: Set<Listener>
  cleanupTimer?: ReturnType<typeof setTimeout>
}

const MAX_HISTORY = 120
const CLEANUP_DELAY_MS = 60_000

export class RequirementJobStreamHub {
  private readonly channels = new Map<string, JobChannel>()

  open(ownerId: number, projectId: string, jobId: string, stage: RequirementJobStage) {
    const existing = this.channels.get(jobId)
    if (existing?.cleanupTimer) {
      clearTimeout(existing.cleanupTimer)
      existing.cleanupTimer = undefined
    }
    this.channels.set(jobId, {
      ownerId,
      projectId,
      jobId,
      stage,
      seq: 0,
      history: [],
      listeners: existing?.listeners ?? new Set<Listener>(),
    })
  }

  private emit(jobId: string, payload: StreamEventPayload) {
    const channel = this.channels.get(jobId)
    if (!channel || channel.doneEvent) return
    const event = { ...payload, seq: ++channel.seq, at: new Date().toISOString() } as RequirementStreamEvent
    if (event.kind === 'prd_partial') {
      channel.latestPrdPartial = event
    } else if (event.kind === 'analysis_partial') {
      channel.latestAnalysisPartial = event
    } else {
      channel.history.push(event)
      if (channel.history.length > MAX_HISTORY) {
        channel.history.splice(0, channel.history.length - MAX_HISTORY)
      }
      if (event.kind === 'done') channel.doneEvent = event
    }

    for (const listener of [...channel.listeners]) {
      try { listener(event) } catch { channel.listeners.delete(listener) }
    }
  }

  publishProgress(jobId: string, text: string) {
    const cleaned = text.trim()
    if (!cleaned) return
    this.emit(jobId, { kind: 'progress', text: cleaned })
  }

  publishPrdPartial(jobId: string, prd: RequirementPartialPrd) {
    this.emit(jobId, { kind: 'prd_partial', prd })
  }

  publishAnalysisPartial(jobId: string, analysis: RequirementPartialAnalysis) {
    this.emit(jobId, { kind: 'analysis_partial', analysis })
  }

  finish(jobId: string, status: RequirementJob['status'], error?: string) {
    const channel = this.channels.get(jobId)
    if (!channel) return
    if (!channel.doneEvent) {
      this.emit(jobId, { kind: 'done', status, ...(error ? { error } : {}) })
    }
    channel.listeners.clear()
    if (!channel.cleanupTimer) {
      channel.cleanupTimer = setTimeout(() => {
        this.channels.delete(jobId)
      }, CLEANUP_DELAY_MS)
      channel.cleanupTimer.unref()
    }
  }

  subscribe(
    ownerId: number,
    projectId: string,
    jobId: string,
    lastSeq: number,
    listener: Listener,
  ): (() => void) | undefined {
    const channel = this.channels.get(jobId)
    if (!channel || channel.ownerId !== ownerId || channel.projectId !== projectId) return undefined

    for (const event of channel.history) {
      if (event.seq > lastSeq) listener(event)
    }
    if (channel.latestPrdPartial && channel.latestPrdPartial.seq > lastSeq) {
      listener(channel.latestPrdPartial)
    }
    if (channel.latestAnalysisPartial && channel.latestAnalysisPartial.seq > lastSeq) {
      listener(channel.latestAnalysisPartial)
    }
    if (channel.doneEvent) {
      if (channel.doneEvent.seq <= lastSeq) listener(channel.doneEvent)
      return () => {}
    }

    channel.listeners.add(listener)
    return () => { channel.listeners.delete(listener) }
  }
}
