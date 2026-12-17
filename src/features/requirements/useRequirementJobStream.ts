import * as React from 'react'
import type {
  RequirementPartialAnalysis,
  RequirementPartialPrd,
  RequirementStreamEvent,
} from '../../../shared/requirements'

export interface StreamProgressEntry {
  id: string
  at: string
  text: string
  jobId: string
}

export interface RequirementJobStreamState {
  mode: 'connecting' | 'sse' | 'polling'
  streamEvents: StreamProgressEntry[]
  partialPrd?: RequirementPartialPrd
  partialAnalysis?: RequirementPartialAnalysis
}

export function useRequirementJobStream(
  projectId: string | undefined,
  jobId: string | undefined,
  enabled: boolean,
  onDone?: () => void,
): RequirementJobStreamState {
  const [snapshot, setSnapshot] = React.useState<{
    key: string
    mode: 'connecting' | 'sse' | 'polling'
    streamEvents: StreamProgressEntry[]
    partialPrd?: RequirementPartialPrd
    partialAnalysis?: RequirementPartialAnalysis
  }>({ key: '', mode: 'polling', streamEvents: [] })

  const onDoneEvent = React.useEffectEvent(() => {
    onDone?.()
  })

  const activeKey = enabled && projectId && jobId ? `${projectId}:${jobId}` : ''

  React.useEffect(() => {
    if (!activeKey || !projectId || !jobId || typeof EventSource === 'undefined') {
      return
    }

    let closed = false
    let errorCount = 0
    const url = `/api/requirements/projects/${encodeURIComponent(projectId)}/jobs/${encodeURIComponent(jobId)}/stream`
    const source = new EventSource(url, { withCredentials: true })

    const safeParse = <T extends RequirementStreamEvent>(raw: string): T | undefined => {
      try {
        return JSON.parse(raw) as T
      } catch {
        return undefined
      }
    }

    source.onopen = () => {
      if (closed) return
      errorCount = 0
      setSnapshot(prev => prev.key === activeKey
        ? { ...prev, mode: 'sse' }
        : { key: activeKey, mode: 'sse', streamEvents: [] })
    }

    source.addEventListener('progress', event => {
      if (closed) return
      const parsed = safeParse<Extract<RequirementStreamEvent, { kind: 'progress' }>>((event as MessageEvent).data)
      if (!parsed?.text) return
      setSnapshot(prev => {
        const base = prev.key === activeKey ? prev : { key: activeKey, mode: 'sse' as const, streamEvents: [] }
        const id = `sse:${jobId}:${parsed.seq}`
        if (base.streamEvents.some(item => item.id === id)) return { ...base, mode: 'sse' }
        const nextEvents = [...base.streamEvents, { id, at: parsed.at, text: parsed.text, jobId }]
        return { ...base, mode: 'sse', streamEvents: nextEvents.length > 100 ? nextEvents.slice(-100) : nextEvents }
      })
    })

    source.addEventListener('prd_partial', event => {
      if (closed) return
      const parsed = safeParse<Extract<RequirementStreamEvent, { kind: 'prd_partial' }>>((event as MessageEvent).data)
      if (!parsed?.prd) return
      setSnapshot(prev => {
        const base = prev.key === activeKey ? prev : { key: activeKey, mode: 'sse' as const, streamEvents: [] }
        return { ...base, mode: 'sse', partialPrd: parsed.prd }
      })
    })

    source.addEventListener('analysis_partial', event => {
      if (closed) return
      const parsed = safeParse<Extract<RequirementStreamEvent, { kind: 'analysis_partial' }>>((event as MessageEvent).data)
      if (!parsed?.analysis) return
      setSnapshot(prev => {
        const base = prev.key === activeKey ? prev : { key: activeKey, mode: 'sse' as const, streamEvents: [] }
        return { ...base, mode: 'sse', partialAnalysis: parsed.analysis }
      })
    })

    source.addEventListener('done', () => {
      if (closed) return
      closed = true
      source.close()
      onDoneEvent()
    })

    source.onerror = () => {
      if (closed) return
      errorCount += 1
      if (errorCount >= 2 || source.readyState === EventSource.CLOSED) {
        closed = true
        source.close()
        setSnapshot(prev => prev.key === activeKey
          ? { ...prev, mode: 'polling' }
          : { key: activeKey, mode: 'polling', streamEvents: [] })
      }
    }

    return () => {
      closed = true
      source.close()
    }
  }, [activeKey, projectId, jobId])

  if (!activeKey || snapshot.key !== activeKey) {
    return { mode: activeKey ? 'connecting' : 'polling', streamEvents: [] }
  }
  return {
    mode: snapshot.mode,
    streamEvents: snapshot.streamEvents,
    partialPrd: snapshot.partialPrd,
    partialAnalysis: snapshot.partialAnalysis,
  }
}
