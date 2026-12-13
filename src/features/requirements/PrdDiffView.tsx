import * as React from 'react'
import { GitCompareArrows, Minus, PencilLine, Plus } from 'lucide-react'
import { diffStructuredPrd, type PrdDiffResult } from '../../../shared/prd-diff'
import type { RequirementRevision } from '../../../shared/requirements'
import { FilterSelect } from '../../components/FilterSelect'

interface PrdDiffViewProps {
  revisions: RequirementRevision[]
  currentRevisionId: string
  onClose?: () => void
}

export function PrdDiffView({ revisions, currentRevisionId }: PrdDiffViewProps) {
  const currentIndex = Math.max(0, revisions.findIndex(item => item.id === currentRevisionId))
  const defaultBaseIndex = currentIndex > 0 ? currentIndex - 1 : 0
  const [baseId, setBaseId] = React.useState(revisions[defaultBaseIndex]?.id ?? revisions[0]?.id ?? '')
  const [targetId, setTargetId] = React.useState(revisions[currentIndex]?.id ?? revisions.at(-1)?.id ?? '')
  const [onlyChanged, setOnlyChanged] = React.useState(true)

  React.useEffect(() => {
    const idx = revisions.findIndex(item => item.id === currentRevisionId)
    if (idx >= 0) {
      setTargetId(revisions[idx].id)
      if (idx > 0 && !revisions.some(r => r.id === baseId)) {
        setBaseId(revisions[idx - 1].id)
      }
    }
  }, [currentRevisionId, revisions, baseId])

  const baseRev = revisions.find(item => item.id === baseId) ?? revisions[0]
  const targetRev = revisions.find(item => item.id === targetId) ?? revisions.at(-1)

  const diff: PrdDiffResult | undefined = React.useMemo(() => {
    if (!baseRev || !targetRev) return undefined
    return diffStructuredPrd(baseRev.prd, targetRev.prd)
  }, [baseRev, targetRev])

  const options = React.useMemo(() => revisions.map((rev, index) => ({
    value: rev.id,
    label: `修订 ${index + 1} · ${new Date(rev.createdAt).toLocaleString()}${rev.confirmedAt ? ' · 已确认' : ''}`,
  })), [revisions])

  if (revisions.length < 2 || !baseRev || !targetRev || !diff) {
    return <div className="prd-diff-empty" role="status">
      <GitCompareArrows size={18} aria-hidden="true" />
      <p>当前项目仅有 1 个 PRD 修订，产生新修订后可在此按功能、字段、规则与验收标准逐项对比变更。</p>
    </div>
  }

  const visibleRequirements = onlyChanged
    ? diff.requirements.filter(item => item.status !== 'unchanged')
    : diff.requirements

  return <section className="prd-diff-view" aria-label="PRD 修订版本对比">
    <div className="prd-diff-toolbar">
      <div className="prd-diff-selectors">
        <div className="prd-diff-picker">
          <span>基准版本</span>
          <FilterSelect label="基准修订" value={baseRev.id} options={options} onChange={setBaseId} />
        </div>
        <GitCompareArrows size={16} className="prd-diff-arrow" aria-hidden="true" />
        <div className="prd-diff-picker">
          <span>目标版本</span>
          <FilterSelect label="对比目标修订" value={targetRev.id} options={options} onChange={setTargetId} />
        </div>
      </div>
      <div className="prd-diff-summary-bar">
        <span className="prd-diff-pill is-added"><Plus size={12} aria-hidden="true" /> 新增 {diff.summary.added}</span>
        <span className="prd-diff-pill is-changed"><PencilLine size={12} aria-hidden="true" /> 变更 {diff.summary.changed}</span>
        <span className="prd-diff-pill is-removed"><Minus size={12} aria-hidden="true" /> 删除 {diff.summary.removed}</span>
        <label className="prd-diff-toggle">
          <input type="checkbox" checked={onlyChanged} onChange={e => setOnlyChanged(e.target.checked)} />
          <span>仅显示变更项</span>
        </label>
      </div>
    </div>

    {!diff.hasChanges && (
      <p className="prd-diff-empty" role="status">所选两个修订的 PRD 结构与内容完全一致，无差异。</p>
    )}

    {diff.metaChanges.length > 0 && (
      <article className="prd-diff-card">
        <header className="prd-diff-card-head">
          <strong>文档元信息变更</strong>
        </header>
        <div className="prd-diff-rows">
          {diff.metaChanges.map(change => (
            <div key={change.field} className="prd-diff-row is-changed">
              <span className="prd-diff-label">{change.label}</span>
              {change.before && <del className="prd-diff-del">- {change.before}</del>}
              {change.after && <ins className="prd-diff-ins">+ {change.after}</ins>}
            </div>
          ))}
        </div>
      </article>
    )}

    <div className="prd-diff-list">
      {visibleRequirements.map(req => (
        <article key={req.id} className={`prd-diff-card is-${req.status}`}>
          <header className="prd-diff-card-head">
            <div>
              <span className={`prd-diff-pill is-${req.status}`}>
                {req.status === 'added' ? '新增' : req.status === 'removed' ? '删除' : req.status === 'changed' ? '变更' : '未变'}
              </span>
              <strong>{req.title}</strong>
              <small>{req.moduleName} / {req.blockTitle} · {req.id}</small>
            </div>
          </header>
          <div className="prd-diff-rows">
            {req.narrativeChanges.map(change => (
              <div key={change.field} className="prd-diff-row is-changed">
                <span className="prd-diff-label">{change.label}</span>
                {change.before && <del className="prd-diff-del">- {change.before}</del>}
                {change.after && <ins className="prd-diff-ins">+ {change.after}</ins>}
              </div>
            ))}
            {req.specChanges.map(entry => (
              <div key={`${entry.section}:${entry.itemId}`} className={`prd-diff-row is-${entry.status}`}>
                <span className="prd-diff-label">{entry.sectionLabel} · {entry.title}</span>
                {entry.before && <del className="prd-diff-del">- {entry.before}</del>}
                {entry.after && <ins className="prd-diff-ins">+ {entry.after}</ins>}
              </div>
            ))}
          </div>
        </article>
      ))}
    </div>
  </section>
}
