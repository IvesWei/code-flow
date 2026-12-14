import * as React from 'react'
import { Check, FileText, Loader2, Sparkles, X } from 'lucide-react'
import type { RequirementJob, RequirementProject } from '../../../shared/requirements'

interface PrdGeneratingDocProps {
  project: RequirementProject
  job: RequirementJob
  busy: boolean
  onCancel?: () => void
}

interface MilestoneStep {
  id: string
  label: string
  done: boolean
  active: boolean
}

function deriveMilestones(events: readonly { text: string }[]): MilestoneStep[] {
  const joined = events.map(item => item.text).join('\n')
  const hasWorkspace = /workspace calls=|读取|快照|fresh supplied-data/.test(joined)
  const hasScope = /scope_confirmed|mapping_retained|分类|取证/.test(joined)
  const hasAuthoring = /model activity|撰稿|补丁|修正|GENERATE PRD/.test(joined)
  const activeIdx = hasAuthoring ? 2 : hasScope ? 1 : hasWorkspace ? 1 : 0
  return [
    { id: 'context', label: '读取资料与代码地图', done: activeIdx > 0, active: activeIdx === 0 },
    { id: 'scope', label: '核对业务范围与基线', done: activeIdx > 1, active: activeIdx === 1 },
    { id: 'draft', label: '撰写结构化在线 PRD', done: false, active: activeIdx === 2 },
    { id: 'verify', label: '双模板校验与落盘', done: false, active: false },
  ]
}

export function PrdGeneratingDoc({ project, job, busy, onCancel }: PrdGeneratingDocProps) {
  const jobEvents = React.useMemo(
    () => project.events.filter(event => event.at >= job.startedAt && !event.text.startsWith('agent:')),
    [project.events, job.startedAt],
  )
  const milestones = React.useMemo(() => deriveMilestones(jobEvents), [jobEvents])
  const recentLogs = jobEvents.slice(-5).reverse()

  const predictedOutline = React.useMemo(() => {
    const anchors = (project.sourceAnchors ?? []).map(item => item.domain).filter(Boolean)
    if (anchors.length) return [...new Set(anchors)].slice(0, 6)
    const prevBlocks = project.revisions.at(-1)?.prd.blocks.map(b => b.module || b.title).filter(Boolean) ?? []
    if (prevBlocks.length) return [...new Set(prevBlocks)].slice(0, 6)
    return ['核心业务模块', '数据与表单规格', '状态流转与权限', '异常与验收标准']
  }, [project.sourceAnchors, project.revisions])

  return (
    <section className="prd-doc-gen-shell" role="region" aria-label="正在生成在线 PRD 文档">
      <header className="prd-doc-toolbar prd-doc-gen-toolbar">
        <div className="prd-doc-toolbar-left">
          <span className="prd-doc-live-pill" role="status" aria-live="polite">
            <Loader2 size={14} className="requirements-spinner" aria-hidden="true" />
            <span>正在撰写在线 PRD 文档…</span>
          </span>
          <ol className="prd-doc-gen-steps" aria-label="生成阶段">
            {milestones.map((step, index) => (
              <li key={step.id} data-done={step.done || undefined} data-active={step.active || undefined}>
                <span className="prd-doc-step-dot" aria-hidden="true">
                  {step.done ? <Check size={10} /> : index + 1}
                </span>
                <span>{step.label}</span>
              </li>
            ))}
          </ol>
        </div>
        {onCancel && (
          <button type="button" className="requirements-danger-outline" disabled={busy} onClick={onCancel}>
            <X size={14} aria-hidden="true" />
            <span>取消生成</span>
          </button>
        )}
      </header>

      <div className="prd-doc-shell">
        <aside className="prd-doc-outline" aria-label="生成中的文档大纲">
          <div className="prd-doc-outline-head">
            <FileText size={14} aria-hidden="true" />
            <strong>文档大纲</strong>
          </div>
          <ul className="prd-doc-outline-list">
            <li className="is-active"><span>文档标题与概要</span></li>
            {predictedOutline.map((title, idx) => (
              <li key={`${title}-${idx}`} className="is-skeleton-item">
                <span>{title}</span>
              </li>
            ))}
          </ul>
        </aside>

        <div className="prd-doc-paper is-generating">
          <div className="prd-doc-gen-header">
            <span className="prd-doc-badge-chip">
              <Sparkles size={12} aria-hidden="true" /> AI 协同撰写中 · 双模板结构
            </span>
            <h1 className="prd-doc-h1-static">{project.title}</h1>
            <div className="prd-doc-callout">
              <p className="requirements-prewrap">{project.description.slice(0, 320)}{project.description.length > 320 ? '…' : ''}</p>
            </div>
          </div>

          <div className="prd-doc-gen-stream" aria-label="实时生成动态">
            <strong>实时进度动态</strong>
            {recentLogs.length > 0 ? (
              <ul>
                {recentLogs.map(entry => (
                  <li key={entry.id}>
                    <time dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString()}</time>
                    <span>{entry.text}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p>已启动模型会话，正在读取已确认的业务决策与代码结构地图，完成后会自动渲染为可编辑的在线文档…</p>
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
        </div>
      </div>
    </section>
  )
}
