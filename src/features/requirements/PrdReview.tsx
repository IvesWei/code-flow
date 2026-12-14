import * as React from 'react'
import { AlertTriangle, Check, FileEdit, Layers, Link2, ListTree, MessageSquare, Pencil, Save, Search, Sparkles, X } from 'lucide-react'
import type {
  PrdRequirement,
  RequirementDocComment,
  RequirementPrdRefinementCandidate,
  RequirementRevision,
  RequirementUiDesignPreviewItem,
  StructuredPrd,
} from '../../../shared/requirements'
import { diffSingleRequirement } from '../../../shared/prd-diff'
import { prdSections, prdTextItems as textItems } from '../../../shared/prd-sections'
import { prdEditionNames, validatePrdTemplate, type PrdEdition } from '../../../shared/prd-template'
import { EmbeddedUiDesignCard } from './EmbeddedUiDesignCard'
import { countPrdStats } from './prd-editor-state'
import { PrdOnlineEditor } from './PrdOnlineEditor'
import { PrdTemplateReview } from './PrdTemplateReview'

export function parsePrd(text: string): StructuredPrd {
  const value = JSON.parse(text) as StructuredPrd
  const strings = (items: unknown): items is string[] => Array.isArray(items) && items.every(item => typeof item === 'string')
  if (!value || typeof value.title !== 'string' || typeof value.summary !== 'string' || !Array.isArray(value.blocks) || !Array.isArray(value.requirements)) throw new Error('PRD 必须包含 title、summary、blocks 和 requirements')
  const ids = new Set<string>()
  for (const item of value.requirements) {
    if (!item || typeof item.id !== 'string' || !item.id.trim() || ids.has(item.id) || typeof item.title !== 'string' || (item.capability !== undefined && typeof item.capability !== 'string') || typeof item.description !== 'string' || !strings(item.sourceIds) || !Array.isArray(item.acceptance) || item.acceptance.some(criterion => !criterion || typeof criterion.id !== 'string' || typeof criterion.text !== 'string') || (item.nonVisualReason !== undefined && typeof item.nonVisualReason !== 'string')) throw new Error('需求 ID 必须唯一，且需求、验收标准和来源字段必须完整')
    ids.add(item.id)
    if (item.scenario !== undefined && typeof item.scenario !== 'string') throw new Error('对应场景必须为文本')
    if (item.fields !== undefined && (!Array.isArray(item.fields) || item.fields.some(field => !field || typeof field.name !== 'string' || !field.name.trim() || typeof field.description !== 'string'))) throw new Error('字段信息必须包含名称和描述')
  }
  const blockIds = new Set<string>()
  for (const block of value.blocks) {
    if (!block || typeof block.id !== 'string' || !block.id.trim() || blockIds.has(block.id) || typeof block.title !== 'string' || typeof block.content !== 'string' || !strings(block.requirementIds) || block.requirementIds.some(id => !ids.has(id)) || !strings(block.sourceIds)) throw new Error('章节字段不完整，或引用了未知需求 ID')
    blockIds.add(block.id)
    if (block.module !== undefined && (typeof block.module !== 'string' || !block.module.trim())) throw new Error('功能模块名称不能为空')
    if (block.table && (!strings(block.table.columns) || !Array.isArray(block.table.rows) || block.table.rows.some(row => !strings(row) || row.length !== block.table!.columns.length))) throw new Error('表格行必须与 columns 列数一致')
  }
  if (value.templateVersion !== undefined) validatePrdTemplate(value)
  return value
}

export function PrdReview({
  prd,
  readOnly,
  busy,
  selectedId,
  selectionVersion = 0,
  reviewMode = false,
  onRead,
  onSelect,
  onSave,
  onEditing,
  revision,
  projectId,
  edition = 'business',
  onEditionChange,
  activeNote,
  onNote,
  comments = [],
  pendingRefinements = [],
  uiPreviews = [],
  sourceIds = [],
  onOpenComments,
  onOpenRefine,
  onResolveRefinement,
  onOpenBindUi,
  onSyncUiSnapshot,
  onRemoveUiLink,
  onOpenUiStudio,
}: {
  prd: StructuredPrd
  readOnly: boolean
  busy: boolean
  selectedId: string
  selectionVersion?: number
  reviewMode?: boolean
  onRead?: (id: string) => void
  onSelect: (id: string) => void
  onSave: (prd: StructuredPrd, editMode?: 'in-place' | 'new-revision') => Promise<void>
  onEditing: (editing: boolean) => void
  revision?: RequirementRevision
  projectId?: string
  edition?: PrdEdition
  onEditionChange?(value: PrdEdition): void
  activeNote?: string
  onNote?(key: string): void
  comments?: RequirementDocComment[]
  pendingRefinements?: RequirementPrdRefinementCandidate[]
  uiPreviews?: RequirementUiDesignPreviewItem[]
  sourceIds?: string[]
  onOpenComments?: (requirementId: string) => void
  onOpenRefine?: (requirement: PrdRequirement, baseCandidate?: RequirementPrdRefinementCandidate) => void
  onResolveRefinement?: (
    candidateId: string,
    action: 'adopt' | 'discard',
    options?: { force?: boolean; resolveComments?: boolean },
  ) => Promise<{ conflict?: boolean; error?: string }>
  onOpenBindUi?: (requirement: PrdRequirement) => void
  onSyncUiSnapshot?: (linkId: string, latestSnapshotId: string) => void
  onRemoveUiLink?: (linkId: string) => void
  onOpenUiStudio?: (href: string) => void
}) {
  const [editMode, setEditMode] = React.useState<'none' | 'online' | 'json'>('none')
  const editing = editMode !== 'none'
  const [text, setText] = React.useState('')
  const [error, setError] = React.useState('')
  const [copiedAnchorId, setCopiedAnchorId] = React.useState('')
  const [refineViewByCand, setRefineViewByCand] = React.useState<Record<string, 'diff' | 'candidate' | 'original'>>({})
  const [resolveCommentsByCand, setResolveCommentsByCand] = React.useState<Record<string, boolean>>({})
  const [conflictByCand, setConflictByCand] = React.useState<Record<string, string>>({})
  const content = React.useRef<HTMLDivElement>(null)
  const editor = React.useRef<HTMLTextAreaElement>(null)
  const [directoryOpen, setDirectoryOpen] = React.useState(false)
  const [directoryTarget, setDirectoryTarget] = React.useState('')
  const [readOutlineOpen, setReadOutlineOpen] = React.useState(false)
  const [readSearch, setReadSearch] = React.useState('')
  const directoryId = React.useId()
  const directoryTrigger = React.useRef<HTMLButtonElement>(null)
  const business = edition === 'business' && prd.templateVersion === 2
  const docStats = React.useMemo(() => countPrdStats(prd), [prd])
  const normalizedReadSearch = readSearch.trim().toLowerCase()
  const readSearchMatches = React.useMemo(() => {
    if (!normalizedReadSearch) return []
    return prd.requirements.filter(req => {
      const hay = [
        req.title,
        req.scenario ?? '',
        req.capability ?? '',
        req.description,
        ...(req.fields?.map(f => `${f.name} ${f.description}`) ?? []),
        ...(req.specification?.rules.map(r => `${r.business} ${r.detail}`) ?? []),
      ].join(' ').toLowerCase()
      return hay.includes(normalizedReadSearch)
    })
  }, [prd.requirements, normalizedReadSearch])
  const editionAnchor = React.useRef('')
  const explicitBusinessAnchor = React.useRef('')
  const editionId = React.useId()
  function changeEdition(value: PrdEdition) {
    const pane = content.current?.closest('.requirements-prd-pane')
    const top = pane?.getBoundingClientRect().top || 0
    editionAnchor.current = (business && explicitBusinessAnchor.current) || content.current?.querySelector('[data-note-key][aria-pressed=true]')?.closest<HTMLElement>('[data-prd-requirement]')?.dataset.prdRequirement || selectedId || Array.from(content.current?.querySelectorAll<HTMLElement>('[data-prd-requirement]') || []).find(element => element.getBoundingClientRect().bottom > top)?.dataset.prdRequirement || ''
    onEditionChange?.(value)
  }
  React.useLayoutEffect(() => {
    if (!editionAnchor.current) return
    const element = Array.from(content.current?.querySelectorAll<HTMLElement>('[data-prd-requirement]') || []).find(item => item.dataset.prdRequirement === editionAnchor.current)
    const pane = element?.closest('.requirements-prd-pane')
    if (pane && element) pane.scrollTop += element.getBoundingClientRect().top - pane.getBoundingClientRect().top - 16
  }, [edition])
  const reportReading = React.useEffectEvent((id: string) => onRead?.(id))
  React.useEffect(() => {
    const pane = content.current?.closest<HTMLElement>('.requirements-prd-pane')
    if (!pane || editing || business) return
    let frame = 0
    let previous = ''
    const measure = () => {
      frame = 0
      const bounds = pane.getBoundingClientRect()
      if (!pane.clientHeight || bounds.bottom <= 0 || bounds.top >= innerHeight) return
      const top = Math.max(0, bounds.top) + 32
      const bottom = Math.min(innerHeight, bounds.bottom)
      const visible = Array.from(content.current?.querySelectorAll<HTMLElement>('[data-prd-requirement]') || []).filter(element => {
        const rect = element.getBoundingClientRect()
        return rect.bottom > top && rect.top < bottom
      })
      const current = visible[0]?.dataset.prdRequirement
      if (current && current !== previous) { previous = current; reportReading(current) }
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure) }
    pane.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('scroll', schedule, { passive: true, capture: true })
    window.addEventListener('resize', schedule)
    const observer = new ResizeObserver(schedule)
    observer.observe(pane)
    if (content.current) observer.observe(content.current)
    schedule()
    return () => {
      cancelAnimationFrame(frame)
      pane.removeEventListener('scroll', schedule)
      window.removeEventListener('scroll', schedule, true)
      window.removeEventListener('resize', schedule)
      observer.disconnect()
    }
  }, [prd, editing, reviewMode, edition, business])
  const { modules, unassigned } = prdSections(prd)
  const pointerSelection = React.useRef(false)
  const selectFromButton = (id: string, pointer: boolean) => {
    pointerSelection.current = pointer
    onSelect(id)
  }
  const locate = (attribute: string, value: string, pointer: boolean) => {
    const element = Array.from(content.current?.querySelectorAll<HTMLElement>(`[${attribute}]`) || []).find(item => item.getAttribute(attribute) === value)
    const pane = element?.closest<HTMLElement>('.requirements-prd-pane')
    if (!element || !pane) return
    pane.scrollTo({ top: pane.scrollTop + element.getBoundingClientRect().top - pane.getBoundingClientRect().top - 16, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
    element.toggleAttribute('data-pointer-focus', pointer)
    element.focus({ preventScroll: true })
    setDirectoryTarget(`${attribute}:${value}`)
  }
  React.useEffect(() => { setDirectoryOpen(false); setDirectoryTarget('') }, [reviewMode, prd, editing])
  const directoryNode = (label: string, attribute: string, value: string) => <button type="button" aria-current={directoryTarget === `${attribute}:${value}` ? 'location' : undefined} onClick={event => locate(attribute, value, event.detail > 0)}>{label}</button>

  const copyAnchorLink = (requirementId: string) => {
    const url = new URL(window.location.href)
    url.hash = requirementId
    window.history.replaceState(null, '', url.toString())
    void navigator.clipboard?.writeText(url.toString()).catch(() => {})
    setCopiedAnchorId(requirementId)
    window.setTimeout(() => setCopiedAnchorId(prev => prev === requirementId ? '' : prev), 1800)
  }

  const renderRequirementExtras = (item: PrdRequirement) => {
    const openCount = comments.filter(c => c.status === 'open' && c.anchor.requirementId === item.id).length
    const totalCount = comments.filter(c => c.anchor.requirementId === item.id).length
    const candidate = pendingRefinements.find(c => c.status === 'pending' && c.targetRequirementId === item.id)
    const linkedUis = uiPreviews.filter(preview => preview.link.requirementId === item.id)
    const hasActions = !reviewMode && !!(onOpenComments || (!readOnly && (onOpenRefine || onOpenBindUi)))

    if (!hasActions && !candidate && !linkedUis.length) return null

    const candView = candidate ? (refineViewByCand[candidate.id] ?? 'diff') : 'diff'
    const candDiff = candidate ? diffSingleRequirement(item, candidate.refinedRequirement, { moduleName: '', blockTitle: '' }) : undefined
    const candCommentCount = candidate?.commentIds?.length ?? 0
    const autoResolve = candidate ? (resolveCommentsByCand[candidate.id] ?? candCommentCount > 0) : false
    const candConflict = candidate ? conflictByCand[candidate.id] : undefined

    const handleResolve = async (cand: RequirementPrdRefinementCandidate, decision: 'adopt' | 'discard', force = false) => {
      if (!onResolveRefinement) return
      const result = await onResolveRefinement(cand.id, decision, {
        force,
        resolveComments: decision === 'adopt' ? autoResolve : false,
      })
      if (result.conflict) {
        setConflictByCand(prev => ({ ...prev, [cand.id]: result.error || '当前功能内容已被他人或手动编辑修改' }))
      } else {
        setConflictByCand(prev => {
          const next = { ...prev }
          delete next[cand.id]
          return next
        })
      }
    }

    return <div className="prd-req-extras">
      {hasActions && (
        <div className="prd-req-action-strip" role="toolbar" aria-label={`${item.title} 协作与设计操作`}>
          <button type="button" className="prd-mini-action" title="复制本功能锚点链接" onClick={() => copyAnchorLink(item.id)}>
            {copiedAnchorId === item.id ? <Check size={12} aria-hidden="true" /> : <Link2 size={12} aria-hidden="true" />}
            <span>{copiedAnchorId === item.id ? '已复制链接' : '复制链接'}</span>
          </button>
          {onOpenComments && (
            <button type="button" className={`prd-mini-action${openCount > 0 ? ' is-attention' : ''}`} onClick={() => onOpenComments(item.id)}>
              <MessageSquare size={12} aria-hidden="true" />
              <span>{openCount > 0 ? `批注 (${openCount} 未解决)` : totalCount > 0 ? `批注 (${totalCount})` : '批注'}</span>
            </button>
          )}
          {!readOnly && onOpenRefine && (
            <button type="button" className="prd-mini-action is-ai" disabled={busy} onClick={() => onOpenRefine(item, candidate)}>
              <Sparkles size={12} aria-hidden="true" />
              <span>{candidate ? '继续 AI 微调' : 'AI 局部优化'}</span>
            </button>
          )}
          {!readOnly && onOpenBindUi && (
            <button type="button" className="prd-mini-action" disabled={busy} onClick={() => onOpenBindUi(item)}>
              <Layers size={12} aria-hidden="true" />
              <span>{linkedUis.length > 0 ? `关联 UI (${linkedUis.length})` : '关联 UI 画板'}</span>
            </button>
          )}
        </div>
      )}

      {candidate && (
        <section className="prd-refine-candidate-card" aria-label={`${item.title} AI 局部改写建议`}>
          <header className="prd-refine-candidate-head">
            <div>
              <strong><Sparkles size={13} aria-hidden="true" /> AI 局部改写建议 · 第 {candidate.history.length} 轮</strong>
              {candidate.summary && <p>{candidate.summary}</p>}
            </div>
            <div className="prd-refine-view-switch" role="group" aria-label="切换候选对比视图">
              {(['diff', 'candidate', 'original'] as const).map(mode => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={candView === mode}
                  onClick={() => setRefineViewByCand(prev => ({ ...prev, [candidate.id]: mode }))}
                >
                  {mode === 'diff' ? 'Diff 对比' : mode === 'candidate' ? '改写后' : '改写前'}
                </button>
              ))}
            </div>
          </header>

          {candView === 'diff' && candDiff && (
            <div className="prd-refine-diff-preview">
              {candDiff.narrativeChanges.length === 0 && candDiff.specChanges.length === 0 && (
                <p className="prd-diff-empty">候选改写与当前内容完全一致。</p>
              )}
              {candDiff.narrativeChanges.map(change => (
                <div key={change.field} className="prd-diff-inline-row">
                  <span className="prd-diff-field-tag">{change.label}</span>
                  <div className="prd-diff-pair">
                    <div className="prd-diff-before">{change.before || '（空）'}</div>
                    <div className="prd-diff-after">{change.after || '（空）'}</div>
                  </div>
                </div>
              ))}
              {candDiff.specChanges.length > 0 && (
                <div className="prd-diff-table-group">
                  <strong>规格条目变更 ({candDiff.specChanges.length})</strong>
                  <ul>
                    {candDiff.specChanges.map(entry => (
                      <li key={`${entry.section}:${entry.itemId}:${entry.status}`} className={`is-${entry.status}`}>
                        <span className="prd-diff-badge">{entry.status === 'added' ? '新增' : entry.status === 'removed' ? '删除' : '变更'}</span>
                        <span>{entry.sectionLabel} · {entry.title}：{entry.after ?? entry.before}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {candView === 'candidate' && (
            <div className="prd-refine-text-preview">
              <p><strong>功能名称：</strong>{candidate.refinedRequirement.title}</p>
              <p><strong>对应场景：</strong>{candidate.refinedRequirement.scenario || '--'}</p>
              <p className="requirements-prewrap"><strong>功能描述：</strong>{candidate.refinedRequirement.description}</p>
            </div>
          )}

          {candView === 'original' && (
            <div className="prd-refine-text-preview">
              <p><strong>功能名称：</strong>{item.title}</p>
              <p><strong>对应场景：</strong>{item.scenario || '--'}</p>
              <p className="requirements-prewrap"><strong>功能描述：</strong>{item.description}</p>
            </div>
          )}

          {candConflict && (
            <div className="prd-refine-conflict" role="alert">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{candConflict}</span>
              <button type="button" disabled={busy} onClick={() => void handleResolve(candidate, 'adopt', true)}>
                强制覆盖采纳
              </button>
            </div>
          )}

          <footer className="prd-refine-candidate-foot">
            {candCommentCount > 0 && (
              <label className="prd-refine-resolve-check">
                <input
                  type="checkbox"
                  checked={autoResolve}
                  onChange={e => setResolveCommentsByCand(prev => ({ ...prev, [candidate.id]: e.target.checked }))}
                />
                <span>采纳时自动解决关联的 {candCommentCount} 条批注</span>
              </label>
            )}
            <div className="prd-refine-candidate-actions">
              {onOpenRefine && !readOnly && (
                <button type="button" disabled={busy} onClick={() => onOpenRefine(item, candidate)}>
                  <Sparkles size={13} aria-hidden="true" /> 继续微调
                </button>
              )}
              <button type="button" disabled={busy} onClick={() => void handleResolve(candidate, 'discard')}>
                <X size={13} aria-hidden="true" /> 放弃
              </button>
              <button type="button" className="requirements-primary-action" disabled={busy} onClick={() => void handleResolve(candidate, 'adopt')}>
                <Check size={13} aria-hidden="true" /> 采纳到草稿
              </button>
            </div>
          </footer>
        </section>
      )}

      {linkedUis.length > 0 && (
        <div className="prd-req-ui-embeds">
          {linkedUis.map(preview => (
            <EmbeddedUiDesignCard
              key={preview.link.id}
              item={preview}
              highlighted={selectedId === item.id}
              busy={busy}
              onSyncLatestSnapshot={!readOnly ? onSyncUiSnapshot : undefined}
              onRemoveLink={!readOnly ? onRemoveUiLink : undefined}
              onOpenStudio={onOpenUiStudio}
            />
          ))}
        </div>
      )}
    </div>
  }

  const renderRequirement = (item: StructuredPrd['requirements'][number]) => <li key={item.id} className="requirements-prd-function"><article id={item.id} tabIndex={-1} data-prd-requirement={item.id} data-selected={selectedId === item.id}>
    <ul className="requirements-function-outline">
      <li>功能名称：<button aria-pressed={selectedId === item.id} onClick={event => selectFromButton(item.id, event.detail > 0)}>{item.title}</button></li>
      <li>对应场景：{item.scenario || '--'}</li>
      <li>功能描述：<ul className="requirements-description-list">
        {textItems(item.description).map((text, index) => <li key={index}>{text}</li>)}
        {!!item.fields?.length && <li>包含以下字段<ul className="requirements-field-list" aria-label={`${item.title}字段`}>{item.fields.map((field, index) => <li key={index}>{field.name}{field.description && <ul>{textItems(field.description).map((text, detailIndex) => <li key={detailIndex}>{text}</li>)}</ul>}</li>)}</ul></li>}
        {item.nonVisualReason && <li>非视觉需求：{item.nonVisualReason}</li>}
      </ul></li>
    </ul>
    {item.sourceIds.length > 0 && <details><summary>需求来源</summary><small>{item.sourceIds.join('、')}</small></details>}
    {renderRequirementExtras(item)}
  </article></li>
  React.useEffect(() => {
    if (!selectedId) return
    const element = Array.from(content.current?.querySelectorAll<HTMLElement>('[data-prd-requirement]') || []).find(item => item.dataset.prdRequirement === selectedId)
    const pane = element?.closest<HTMLElement>('.requirements-prd-pane')
    if (element && pane) {
      const target = element.getBoundingClientRect()
      const bounds = pane.getBoundingClientRect()
      pane.scrollTo({ top: pane.scrollTop + target.top - bounds.top - 16, behavior: 'smooth' })
    }
    element?.toggleAttribute('data-pointer-focus', pointerSelection.current)
    element?.focus({ preventScroll: true })
    pointerSelection.current = false
  }, [selectedId, selectionVersion])
  React.useEffect(() => { if (editMode === 'json') editor.current?.focus() }, [editMode])
  function finish() { setEditMode('none'); onEditing(false); setError('') }
  return <div className="requirements-prd" ref={content}>
    {reviewMode && !business && !editing && <div className="requirements-prd-directory" data-open={directoryOpen} onPointerEnter={event => { if (event.pointerType === 'mouse') setDirectoryOpen(true) }} onPointerLeave={event => { if (event.pointerType === 'mouse') setDirectoryOpen(false) }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(':hover')) setDirectoryOpen(false) }} onKeyDown={event => {
      if (event.key === 'Escape' && directoryOpen) { event.preventDefault(); event.stopPropagation(); setDirectoryOpen(false); directoryTrigger.current?.focus() }
    }}>
      <button ref={directoryTrigger} type="button" className="requirements-directory-trigger" aria-label="PRD 目录" title="PRD 目录" aria-expanded={directoryOpen} aria-controls={directoryId} onClick={() => setDirectoryOpen(open => !open)}><ListTree size={16} /></button>
      <nav id={directoryId} aria-label="PRD 目录" className="requirements-directory-drawer" inert={!directoryOpen}>
        <h3>PRD 目录</h3>
        <ul>{Array.from(modules, ([name, pages]) => <li key={name}>{directoryNode(name, 'data-prd-module', name)}<ul>{pages.map(({ block, requirements }) => <li key={block.id}>{directoryNode(block.title, 'data-prd-page', block.id)}<ul>{requirements.map(item => <li key={item.id}>{directoryNode(item.title, 'data-prd-requirement', item.id)}</li>)}</ul></li>)}</ul></li>)}
        {unassigned.length > 0 && <li>{directoryNode('其他功能', 'data-prd-unassigned', 'true')}<ul>{unassigned.map(item => <li key={item.id}>{directoryNode(item.title, 'data-prd-requirement', item.id)}</li>)}</ul></li>}</ul>
      </nav>
    </div>}
    {!(business && reviewMode) && <div className="requirements-toolbar"><h2>PRD</h2>{prd.templateVersion === 2 && !editing && <fieldset className="requirements-segments requirements-prd-editions" disabled={busy}><legend className="requirements-sr-only">PRD 版本</legend>{(['business', 'development'] as const).map(value => <label key={value}><input type="radio" name={editionId} checked={edition === value} onChange={() => changeEdition(value)} />{prdEditionNames[value]}</label>)}</fieldset>}{!readOnly && !editing && <div className="prd-edit-triggers"><button type="button" className="requirements-primary-action" disabled={busy} onClick={() => { setEditMode('online'); onEditing(true) }}><FileEdit size={15} />在线编辑</button><button type="button" disabled={busy} onClick={() => { setText(JSON.stringify(prd, null, 2)); setEditMode('json'); onEditing(true) }}><Pencil size={15} />编辑 JSON</button></div>}</div>}
    {!editing && !business && !reviewMode && (
      <div className="prd-doc-read-bar" role="region" aria-label="在线文档阅读工具栏">
        <div className="prd-doc-read-bar-left">
          <button
            type="button"
            className="prd-bar-icon-btn"
            aria-label="文档目录大纲"
            aria-expanded={readOutlineOpen}
            onClick={() => setReadOutlineOpen(v => !v)}
          >
            <ListTree size={14} aria-hidden="true" />
            <span>目录大纲</span>
          </button>
          <span className="prd-doc-read-stats">
            {docStats.moduleCount} 个模块 · {docStats.requirementCount} 项功能 · 约 {docStats.charCount} 字
          </span>
        </div>
        <div className="prd-doc-search-box">
          <Search size={13} aria-hidden="true" />
          <input
            type="search"
            aria-label="在文档中查找功能"
            value={readSearch}
            placeholder="查找功能、字段或规则…"
            onChange={e => setReadSearch(e.target.value)}
          />
          {normalizedReadSearch && <small className="prd-doc-search-count">{readSearchMatches.length} 处</small>}
        </div>
      </div>
    )}
    {!editing && !business && !reviewMode && normalizedReadSearch && (
      <div className="prd-doc-search-hits" role="region" aria-label="文档查找命中结果">
        {readSearchMatches.length > 0 ? (
          <>
            <span>跳转命中：</span>
            {readSearchMatches.map(item => (
              <button
                key={item.id}
                type="button"
                className="prd-chip-btn"
                onClick={() => { selectFromButton(item.id, true); locate('data-prd-requirement', item.id, true) }}
              >
                {item.title}
              </button>
            ))}
          </>
        ) : (
          <span>未找到与「{readSearch.trim()}」匹配的功能或规则。</span>
        )}
      </div>
    )}
    {editMode === 'online' ? (
      <PrdOnlineEditor
        initialPrd={prd}
        sourceIds={sourceIds}
        busy={busy}
        onSave={async (next, saveMode) => { await onSave(next, saveMode); finish() }}
        onCancel={finish}
      />
    ) : editMode === 'json' ? <form onSubmit={event => {
      event.preventDefault(); setError('')
      void (async () => { try {
        const next = parsePrd(text)
        if (prd.templateVersion === 2 && next.templateVersion !== 2) throw new Error('双模板 PRD 不能移除 templateVersion 或降级为旧格式')
        await onSave(next, 'new-revision'); finish()
      } catch (caught) { setError(caught instanceof Error ? caught.message : '保存失败') } })()
    }}>
      <label>PRD JSON<textarea ref={editor} spellCheck={false} rows={25} value={text} disabled={busy} onChange={event => setText(event.target.value)} /></label>
      {error && <p role="alert" className="requirements-error">{error}</p>}
      <div className="requirements-toolbar"><button disabled={busy} type="submit"><Save size={15} />保存 PRD</button><button type="button" disabled={busy} onClick={finish}><X size={15} />放弃编辑</button></div>
    </form> : business ? (
      <PrdTemplateReview prd={prd} edition={edition} selectedId={selectedId} onSelect={selectFromButton} revision={revision} projectId={projectId} focused={reviewMode} activeNote={activeNote} onNote={(key, requirementId) => { if (requirementId) explicitBusinessAnchor.current = requirementId; onNote?.(key) }} renderRequirementExtras={renderRequirementExtras} />
    ) : (
      <div className={`prd-doc-read-shell${readOutlineOpen && !reviewMode ? ' has-outline' : ''}`}>
        {readOutlineOpen && !reviewMode && (
          <aside className="prd-doc-outline prd-doc-read-outline" aria-label="文档大纲目录">
            <div className="prd-doc-outline-head">
              <ListTree size={14} aria-hidden="true" />
              <strong>文档大纲</strong>
            </div>
            <nav aria-label="PRD 文档目录">
              <ul className="prd-doc-outline-list">
                {Array.from(modules, ([name, pages]) => (
                  <li key={name} className="prd-doc-outline-module">
                    <button type="button" className="is-module" onClick={() => locate('data-prd-module', name, true)}>{name}</button>
                    <ul>
                      {pages.flatMap(page => page.requirements).map(item => (
                        <li key={item.id}>
                          <button
                            type="button"
                            className={selectedId === item.id ? 'is-active' : undefined}
                            onClick={() => { selectFromButton(item.id, true); locate('data-prd-requirement', item.id, true) }}
                          >
                            {item.title}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
                {unassigned.length > 0 && (
                  <li className="prd-doc-outline-module">
                    <button type="button" className="is-module" onClick={() => locate('data-prd-unassigned', 'true', true)}>其他功能</button>
                    <ul>
                      {unassigned.map(item => (
                        <li key={item.id}>
                          <button
                            type="button"
                            className={selectedId === item.id ? 'is-active' : undefined}
                            onClick={() => { selectFromButton(item.id, true); locate('data-prd-requirement', item.id, true) }}
                          >
                            {item.title}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </li>
                )}
              </ul>
            </nav>
          </aside>
        )}
        <div className="prd-doc-read-paper">
          {prd.templateVersion === 2 ? (
            <PrdTemplateReview prd={prd} edition={edition} selectedId={selectedId} onSelect={selectFromButton} revision={revision} projectId={projectId} focused={reviewMode} activeNote={activeNote} onNote={(key, requirementId) => { if (requirementId) explicitBusinessAnchor.current = requirementId; onNote?.(key) }} renderRequirementExtras={renderRequirementExtras} />
          ) : (
            <>
              <h3>{prd.title}</h3><p className="requirements-prewrap">{prd.summary}</p>
              <ul className="requirements-module-outline">{Array.from(modules, ([name, pages]) => <li key={name}><section className="requirements-prd-module" aria-label={name} data-prd-module={name} tabIndex={-1}>
                <h3>模块：{name}</h3>
                {pages.map(({ block, requirements }) => <section key={block.id} className="requirements-prd-page" aria-label={block.title} data-prd-page={block.id} tabIndex={-1}>
                <ul className="requirements-function-list">{requirements.map(renderRequirement)}</ul>
                <details className="requirements-page-context"><summary>页面说明：{block.title}</summary><p className="requirements-prewrap">{block.content}</p>
                {block.table && <ul className="requirements-field-list" aria-label={`${block.title}字段`}>{block.table.rows.map((row, index) => <li key={index}>{block.table!.columns[0]}：{row[0]}<ul>{row.slice(1).map((cell, cellIndex) => <li key={cellIndex}>{block.table!.columns[cellIndex + 1]}：{cell}</li>)}</ul></li>)}</ul>}
                </details>
                {block.sourceIds.length > 0 && <details><summary>页面来源</summary><small>{block.sourceIds.join('、')}</small></details>}
                </section>)}
              </section></li>)}
              {unassigned.length > 0 && <li><section className="requirements-prd-module" aria-label="其他功能" data-prd-unassigned="true" tabIndex={-1}><h3>模块：其他功能</h3><ul className="requirements-function-list">{unassigned.map(renderRequirement)}</ul></section></li>}</ul>
            </>
          )}
        </div>
      </div>
    )}
  </div>
}