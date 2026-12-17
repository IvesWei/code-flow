import * as React from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, Sparkles, X } from 'lucide-react'
import type { PrdRequirement, RequirementRevision, StructuredPrd } from '../../../shared/requirements'
import { computePrdScorecard, type PrdScorecardIssue, type PrdScorecardIssueKind } from '../../../shared/prd-scorecard'

interface PrdScorecardBarProps {
  prd: StructuredPrd
  revision?: RequirementRevision
  readOnly: boolean
  busy: boolean
  onLocateRequirement: (requirementId: string) => void
  onQuickRefine?: (requirement: PrdRequirement, suggestedInstruction: string) => void
}

type IssueFilter = 'all' | 'pending' | 'example' | 'design'

function matchesFilter(kind: PrdScorecardIssueKind, filter: IssueFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'pending') return kind.startsWith('pending-')
  if (filter === 'example') return kind === 'missing-example'
  if (filter === 'design') return kind === 'unlinked-design'
  return true
}

export function PrdScorecardBar({
  prd,
  revision,
  readOnly,
  busy,
  onLocateRequirement,
  onQuickRefine,
}: PrdScorecardBarProps) {
  const scorecard = React.useMemo(() => computePrdScorecard(prd, revision), [prd, revision])
  const [openFilter, setOpenFilter] = React.useState<IssueFilter | null>(null)
  const containerRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    if (!openFilter) return
    const onPointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setOpenFilter(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpenFilter(null)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [openFilter])

  const filteredIssues = React.useMemo(
    () => (openFilter ? scorecard.issues.filter(issue => matchesFilter(issue.kind, openFilter)) : []),
    [scorecard.issues, openFilter],
  )

  const toggleFilter = (next: IssueFilter) => {
    setOpenFilter(prev => (prev === next ? null : next))
  }

  const handleRefineIssue = (issue: PrdScorecardIssue) => {
    const req = prd.requirements.find(item => item.id === issue.requirementId)
    if (!req || !onQuickRefine) return
    setOpenFilter(null)
    onQuickRefine(req, issue.suggestedInstruction)
  }

  return (
    <div ref={containerRef} className="prd-scorecard-wrap" role="region" aria-label="PRD 完整性体检">
      <div className="prd-scorecard-bar" data-level={scorecard.level}>
        <div className="prd-scorecard-metrics">
          <span className="prd-scorecard-score" data-level={scorecard.level}>
            {scorecard.level === 'good'
              ? <CheckCircle2 size={13} aria-hidden="true" />
              : <AlertTriangle size={13} aria-hidden="true" />}
            <strong>体检 {scorecard.score}</strong>
          </span>
          <span className="prd-scorecard-stat">
            {scorecard.coveredBlockCount}/{scorecard.blockCount} 区块 · {scorecard.requirementCount} 项功能 · {scorecard.acceptanceCount} 条验收
          </span>
        </div>

        <div className="prd-scorecard-chips">
          {scorecard.pendingCount > 0 && (
            <button
              type="button"
              className="prd-scorecard-chip is-warn"
              aria-expanded={openFilter === 'pending'}
              onClick={() => toggleFilter('pending')}
            >
              <span>{scorecard.pendingCount} 处待确认</span>
              <ChevronDown size={12} aria-hidden="true" />
            </button>
          )}
          {scorecard.missingExampleCount > 0 && (
            <button
              type="button"
              className="prd-scorecard-chip is-warn"
              aria-expanded={openFilter === 'example'}
              onClick={() => toggleFilter('example')}
            >
              <span>{scorecard.missingExampleCount} 条验收缺数值示例</span>
              <ChevronDown size={12} aria-hidden="true" />
            </button>
          )}
          {scorecard.unlinkedVisualCount > 0 && (
            <button
              type="button"
              className="prd-scorecard-chip"
              aria-expanded={openFilter === 'design'}
              onClick={() => toggleFilter('design')}
            >
              <span>{scorecard.unlinkedVisualCount} 项未关联设计</span>
              <ChevronDown size={12} aria-hidden="true" />
            </button>
          )}
          {scorecard.issues.length === 0 && (
            <span className="prd-scorecard-ok">无待确认占位或数值示例缺口</span>
          )}
        </div>
      </div>

      {openFilter && filteredIssues.length > 0 && (
        <div className="prd-scorecard-panel" role="region" aria-label="PRD 体检待处理项列表">
          <div className="prd-scorecard-panel-head">
            <strong>发现 {filteredIssues.length} 项待补全规格</strong>
            <button
              type="button"
              className="prd-scorecard-close"
              aria-label="收起体检明细"
              onClick={() => setOpenFilter(null)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
          <ul className="prd-scorecard-issue-list">
            {filteredIssues.slice(0, 12).map(issue => (
              <li key={issue.id}>
                <div className="prd-scorecard-issue-copy">
                  <div className="prd-scorecard-issue-top">
                    <span className="prd-scorecard-kind-tag">{issue.categoryLabel}</span>
                    <button
                      type="button"
                      className="prd-scorecard-locate-btn"
                      onClick={() => {
                        setOpenFilter(null)
                        onLocateRequirement(issue.requirementId)
                      }}
                    >
                      {issue.requirementTitle}
                    </button>
                  </div>
                  <small>{issue.detail}</small>
                </div>
                {!readOnly && onQuickRefine && issue.kind !== 'unlinked-design' && (
                  <button
                    type="button"
                    className="prd-mini-action is-ai"
                    disabled={busy}
                    onClick={() => handleRefineIssue(issue)}
                  >
                    <Sparkles size={12} aria-hidden="true" />
                    <span>用 AI 补齐</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
          {filteredIssues.length > 12 && (
            <p className="prd-scorecard-more">其余 {filteredIssues.length - 12} 项请在修复后重新查看。</p>
          )}
        </div>
      )}
    </div>
  )
}
