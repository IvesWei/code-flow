import * as React from 'react'
import {
  AlertTriangle,
  Camera,
  Check,
  Clock3,
  Compass,
  FileCode2,
  FileText,
  FolderOpen,
  Loader2,
  MessageSquare,
  PenTool,
  Radio,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react'
import type { RequirementJob, RequirementProject } from '../../../shared/requirements'
import {
  summarizeRequirementProgress,
  type RequirementSemanticIcon,
} from '../../../shared/requirement-semantic-progress'
import { useRequirementJobStream } from './useRequirementJobStream'

interface PrdGeneratingDocProps {
  project: RequirementProject
  job: RequirementJob
  busy: boolean
  onCancel?: () => void
  onOpenDiagnostics?: () => void
  onOpenSources?: () => void
  onStreamDone?: () => void
}

function formatElapsed(startedAt: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(startedAt).getTime()) / 1000))
  const mins = Math.floor(diffSec / 60)
  const secs = diffSec % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

function renderSemanticIcon(icon: RequirementSemanticIcon) {
  switch (icon) {
    case 'context': return <FolderOpen size={14} aria-hidden="true" />
    case 'read': return <FileCode2 size={14} aria-hidden="true" />
    case 'search': return <Search size={14} aria-hidden="true" />
    case 'scope': return <Compass size={14} aria-hidden="true" />
    case 'capture': return <Camera size={14} aria-hidden="true" />
    case 'verify': return <ShieldCheck size={14} aria-hidden="true" />
    case 'warning': return <AlertTriangle size={14} aria-hidden="true" />
    default: return <PenTool size={14} aria-hidden="true" />
  }
}

export function PrdGeneratingDoc({
  project,
  job,
  busy,
  onCancel,
  onOpenDiagnostics,
  onOpenSources,
  onStreamDone,
}: PrdGeneratingDocProps) {
  const [nowMs, setNowMs] = React.useState(() => Date.now())
  React.useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [job.id])

  const stream = useRequirementJobStream(project.id, job.id, job.status === 'running', onStreamDone)

  // Merge persisted project.events with lower-latency SSE progress entries
  const mergedEvents = React.useMemo(() => {
    if (!stream.streamEvents.length) return project.events
    const seen = new Set(project.events.map(ev => `${ev.jobId ?? ''}:${ev.text}`))
    const extra = stream.streamEvents.filter(ev => !seen.has(`${ev.jobId}:${ev.text}`))
    return [...project.events, ...extra]
  }, [project.events, stream.streamEvents])

  const summary = React.useMemo(
    () => summarizeRequirementProgress(mergedEvents, job),
    [mergedEvents, job],
  )

  const predictedOutline = React.useMemo(() => {
    const anchors = (project.sourceAnchors ?? []).map(item => item.domain).filter(Boolean)
    if (anchors.length) return [...new Set(anchors)].slice(0, 6)
    const prevBlocks = project.revisions.at(-1)?.prd.blocks.map(b => b.module || b.title).filter(Boolean) ?? []
    if (prevBlocks.length) return [...new Set(prevBlocks)].slice(0, 6)
    return ['核心业务模块', '数据与表单规格', '状态流转与权限', '异常与验收标准']
  }, [project.sourceAnchors, project.revisions])

  const isAnalyze = job.stage === 'analyze'
  const recentItems = summary.items.slice(-8).reverse()
  const elapsedText = formatElapsed(job.startedAt, nowMs)
  const codeSourceCount = project.sources.filter(s => s.repositoryRole || s.name === 'existing-project-code.md').length
  const partialPrd = stream.partialPrd
  const partialAnalysis = stream.partialAnalysis
  const hasStreamedPrdContent = Boolean(
    partialPrd && (partialPrd.title || partialPrd.summary || partialPrd.blocks.length > 0 || partialPrd.requirements.length > 0),
  )

  return (
    <section
      className="prd-doc-gen-shell"
      role="region"
      aria-label={isAnalyze ? '正在分析需求与排查上下文' : '正在生成在线 PRD 文档'}
    >
      <header className="prd-doc-toolbar prd-doc-gen-toolbar">
        <div className="prd-doc-toolbar-left">
          <span className="prd-doc-live-pill" role="status" aria-live="polite">
            <Loader2 size={14} className="requirements-spinner" aria-hidden="true" />
            <span>{summary.headline}</span>
          </span>
          <span className="req-gen-elapsed" aria-label={`已运行 ${elapsedText}`}>
            <Clock3 size={13} aria-hidden="true" />
            <span>{elapsedText}</span>
          </span>
          {stream.mode === 'sse' && (
            <span className="req-stream-badge is-live" title="已建立服务端 SSE 实时流">
              <Radio size={12} aria-hidden="true" />
              <span>实时流</span>
            </span>
          )}
          <ol className="prd-doc-gen-steps" aria-label="生成阶段">
            {summary.milestones.map((step, index) => (
              <li key={step.id} data-done={step.done || undefined} data-active={step.active || undefined}>
                <span className="prd-doc-step-dot" aria-hidden="true">
                  {step.done ? <Check size={10} /> : index + 1}
                </span>
                <span>{step.label}</span>
              </li>
            ))}
          </ol>
        </div>
        <div className="req-gen-toolbar-actions">
          {onOpenDiagnostics && (
            <button type="button" className="req-ghost-btn" onClick={onOpenDiagnostics}>
              <Terminal size={14} aria-hidden="true" />
              <span>执行诊断</span>
            </button>
          )}
          {onCancel && (
            <button type="button" className="requirements-danger-outline" disabled={busy} onClick={onCancel}>
              <X size={14} aria-hidden="true" />
              <span>取消任务</span>
            </button>
          )}
        </div>
      </header>

      <div className="req-gen-now-banner" role="status" aria-live="polite">
        <Sparkles size={15} aria-hidden="true" />
        <div className="req-gen-now-copy">
          <strong>当前进展</strong>
          <span>
            {hasStreamedPrdContent && partialPrd
              ? `正在流式写出 PRD 正文（已产出 ${partialPrd.blocks.length} 个模块区块 · ${partialPrd.requirements.length} 项功能规格）`
              : summary.subline}
          </span>
        </div>
        {summary.hiddenInternalCount > 0 && onOpenDiagnostics && (
          <button type="button" className="req-inline-link-btn" onClick={onOpenDiagnostics}>
            已静默归并 {summary.hiddenInternalCount} 条底层日志 · 查看诊断
          </button>
        )}
      </div>

      {isAnalyze ? (
        <div className="req-analyze-stage-grid">
          <div className="req-analyze-main-stack">
            <div className="req-gen-timeline-card">
              <div className="req-gen-card-head">
                <h3>分析进展时间线</h3>
                <span className="requirements-badge">{summary.items.length} 条关键进展</span>
              </div>
              {recentItems.length > 0 ? (
                <ul className="req-semantic-timeline" aria-label="实时业务进展">
                  {recentItems.map((entry, idx) => (
                    <li key={entry.id} data-latest={idx === 0 || undefined} data-tone={entry.tone}>
                      <span className="req-semantic-icon">{renderSemanticIcon(entry.icon)}</span>
                      <div className="req-semantic-body">
                        <span>{entry.text}</span>
                        <time dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString()}</time>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="req-gen-empty-hint">已启动分析会话，正在载入需求原文与代码仓库索引，随后将实时展示查阅到的核心文件与业务线索…</p>
              )}
            </div>

            {partialAnalysis && (partialAnalysis.anchors.length > 0 || partialAnalysis.questions.length > 0 || partialAnalysis.evidenceSummaries.length > 0) && (
              <div className="req-gen-timeline-card req-live-discovery-card" aria-label="实时分析发现">
                <div className="req-gen-card-head">
                  <h3><Sparkles size={14} aria-hidden="true" />实时分析发现</h3>
                  <span className="requirements-badge">
                    {partialAnalysis.anchors.length} 页面 · {partialAnalysis.questions.length} 待澄清
                  </span>
                </div>
                {partialAnalysis.anchors.length > 0 && (
                  <div className="req-live-discovery-group">
                    <strong><Compass size={13} aria-hidden="true" />已识别的业务页面与模块</strong>
                    <ul className="req-live-discovery-list">
                      {partialAnalysis.anchors.map((anchor, idx) => (
                        <li key={`${anchor.domain}-${idx}`}>
                          <span><strong>{anchor.domain}</strong>{anchor.route ? ` (${anchor.route})` : ''}</span>
                          {anchor.summary && <small>{anchor.summary}</small>}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {partialAnalysis.questions.length > 0 && (
                  <div className="req-live-discovery-group">
                    <strong><MessageSquare size={13} aria-hidden="true" />初步识别的待澄清点</strong>
                    <ul className="req-live-discovery-list">
                      {partialAnalysis.questions.map((q, idx) => (
                        <li key={`${q.id}-${idx}`}>
                          <span>{q.priority ? `[${q.priority}] ` : ''}{q.text}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>

          <aside className="req-gen-context-panel" aria-label="本次分析上下文">
            <div className="req-gen-context-card">
              <div className="req-gen-card-head">
                <h3>输入上下文</h3>
                {onOpenSources && (
                  <button type="button" className="req-inline-link-btn" onClick={onOpenSources}>查看资料</button>
                )}
              </div>
              <dl className="req-gen-stat-list">
                <div><dt>补充资料</dt><dd>{project.sources.length} 份</dd></div>
                <div><dt>代码快照</dt><dd>{codeSourceCount} 份</dd></div>
                <div><dt>已确认决策</dt><dd>{project.decisions.length} 项</dd></div>
              </dl>
              <p className="req-gen-desc-excerpt">{project.description.slice(0, 220)}{project.description.length > 220 ? '…' : ''}</p>
            </div>

            <div className="req-gen-context-card">
              <div className="req-gen-card-head">
                <h3>已查阅的核心代码文件</h3>
                <span className="requirements-badge">{summary.filesRead.length}</span>
              </div>
              {summary.filesRead.length > 0 ? (
                <ul className="req-read-files-list">
                  {summary.filesRead.slice(-10).reverse().map(file => (
                    <li key={file} title={file}>
                      <FileCode2 size={13} aria-hidden="true" />
                      <code>{file}</code>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="req-gen-empty-hint">当模型检索到具体业务源码文件时，文件名会实时汇总在此处。</p>
              )}
            </div>
          </aside>
        </div>
      ) : (
        <div className="prd-doc-shell">
          <aside className="prd-doc-outline" aria-label="生成中的文档大纲">
            <div className="prd-doc-outline-head">
              <FileText size={14} aria-hidden="true" />
              <strong>{partialPrd?.blocks.length ? '实时文档大纲' : '拟定文档大纲'}</strong>
            </div>
            <ul className="prd-doc-outline-list">
              <li className={partialPrd?.title ? 'is-done' : 'is-active'}>
                <span>{partialPrd?.title ? '✓ ' : ''}文档标题与概要</span>
              </li>
              {partialPrd && partialPrd.blocks.length > 0 ? (
                partialPrd.blocks.map(block => (
                  <li
                    key={block.id}
                    className={block.status === 'done' ? 'is-done' : 'is-writing'}
                  >
                    <span>
                      {block.status === 'done' ? '✓ ' : '◌ '}
                      {block.module ? `${block.module} · ${block.title}` : block.title}
                    </span>
                  </li>
                ))
              ) : (
                predictedOutline.map((title, idx) => (
                  <li key={`${title}-${idx}`} className="is-skeleton-item">
                    <span>{title}</span>
                  </li>
                ))
              )}
            </ul>
            {summary.filesRead.length > 0 && (
              <div className="req-outline-files">
                <strong>本次核对源码 ({summary.filesRead.length})</strong>
                <ul>
                  {summary.filesRead.slice(-6).reverse().map(file => (
                    <li key={file} title={file}><code>{file}</code></li>
                  ))}
                </ul>
              </div>
            )}
          </aside>

          <div className="prd-doc-paper is-generating">
            <div className="prd-doc-gen-header">
              <span className="prd-doc-badge-chip">
                <Sparkles size={12} aria-hidden="true" />
                {hasStreamedPrdContent ? 'AI 正在实时落纸撰写 · 双模板结构' : 'AI 协同撰写中 · 双模板结构'}
              </span>
              <h1 className="prd-doc-h1-static">{partialPrd?.title || project.title}</h1>
              <div className="prd-doc-callout">
                <p className="requirements-prewrap">
                  {partialPrd?.summary || `${project.description.slice(0, 320)}${project.description.length > 320 ? '…' : ''}`}
                </p>
              </div>
            </div>

            {hasStreamedPrdContent && partialPrd ? (
              <div className="req-streamed-prd-body" aria-label="实时流式 PRD 正文预览">
                {partialPrd.blocks.length > 0 && (
                  <div className="req-streamed-section-list">
                    {partialPrd.blocks.map(block => (
                      <article key={block.id} className="req-streamed-block" data-status={block.status}>
                        <div className="req-streamed-block-head">
                          <h2>{block.module ? `${block.module} · ${block.title}` : block.title}</h2>
                          <span className="req-stream-status-pill" data-status={block.status}>
                            {block.status === 'done' ? '已写出' : '撰写中…'}
                          </span>
                        </div>
                        {block.content && <p className="requirements-prewrap">{block.content}</p>}
                      </article>
                    ))}
                  </div>
                )}

                {partialPrd.requirements.length > 0 && (
                  <div className="req-streamed-req-list">
                    <h3 className="req-streamed-group-heading">功能规格明细（已产出 {partialPrd.requirements.length} 项）</h3>
                    {partialPrd.requirements.map(req => (
                      <article key={req.id} className="req-streamed-req-card" data-status={req.status}>
                        <div className="req-streamed-block-head">
                          <h4>{req.title}</h4>
                          <span className="req-stream-status-pill" data-status={req.status}>
                            {req.status === 'done' ? '已完成' : '撰写中…'}
                          </span>
                        </div>
                        {req.capability && <p className="req-streamed-meta"><strong>核心能力：</strong>{req.capability}</p>}
                        {req.scenario && <p className="req-streamed-meta"><strong>对应场景：</strong>{req.scenario}</p>}
                        {req.description && <p className="requirements-prewrap">{req.description}</p>}
                      </article>
                    ))}
                  </div>
                )}

                <div className="req-stream-tail-pulse" role="status">
                  <Loader2 size={14} className="requirements-spinner" aria-hidden="true" />
                  <span>正文持续流式生成与校验中，完成后将自动切换为可直接编辑的在线文档…</span>
                </div>
              </div>
            ) : (
              <>
                <div className="prd-doc-gen-stream" aria-label="实时语义进度">
                  <strong>实时业务进展</strong>
                  {recentItems.length > 0 ? (
                    <ul className="req-semantic-timeline is-compact">
                      {recentItems.slice(0, 6).map((entry, idx) => (
                        <li key={entry.id} data-latest={idx === 0 || undefined} data-tone={entry.tone}>
                          <span className="req-semantic-icon">{renderSemanticIcon(entry.icon)}</span>
                          <div className="req-semantic-body">
                            <span>{entry.text}</span>
                            <time dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString()}</time>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>已启动撰稿会话，正在装载已确认的业务决策与代码结构地图，随后将实时在纸面写出正文…</p>
                  )}
                </div>

                <div className="prd-doc-gen-skeletons" aria-hidden="true">
                  {predictedOutline.slice(0, 3).map((sectionName, idx) => (
                    <div key={`${sectionName}-${idx}`} className="prd-doc-skeleton-block">
                      <div className="prd-doc-skeleton-h2">
                        <span>{sectionName}</span>
                        <i className="prd-shimmer-bar is-short" />
                      </div>
                      <i className="prd-shimmer-bar is-wide" />
                      <i className="prd-shimmer-bar is-medium" />
                      <div className="prd-doc-skeleton-table">
                        <i className="prd-shimmer-bar is-cell" />
                        <i className="prd-shimmer-bar is-cell" />
                        <i className="prd-shimmer-bar is-cell" />
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
