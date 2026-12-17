import * as React from 'react'
import { AlertTriangle, Check, FileEdit, Layers, Link2, ListTree, MessageSquare, MoreHorizontal, Pencil, Save, Sparkles, X } from 'lucide-react'
import type {
  PrdRequirement,
  PrdRichDocument,
  RequirementDocComment,
  RequirementInlineAiAction,
  RequirementInlineAiOutput,
  RequirementPrdRefinementCandidate,
  RequirementRevision,
  RequirementUiDesignPreviewItem,
  StructuredPrd,
} from '../../../shared/requirements'
import { diffSingleRequirement } from '../../../shared/prd-diff'
import { prdSections, prdTextItems as textItems } from '../../../shared/prd-sections'
import { prdEditionNames, validatePrdTemplate, type PrdEdition } from '../../../shared/prd-template'
import { EmbeddedUiDesignCard } from './EmbeddedUiDesignCard'
import { PrdScorecardBar } from './PrdScorecardBar'
import { PrdTemplateReview } from './PrdTemplateReview'

const LazyPrdRichDocumentEditor = React.lazy(() => import('./rich-doc/PrdRichDocumentEditor'))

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
  onOpenComments,
  onOpenCommentThread,
  onAddInlineComment,
  onOpenRefine,
  onResolveRefinement,
  onOpenBindUi,
  onSyncUiSnapshot,
  onRemoveUiLink,
  onOpenUiStudio,
  onSaveRichDoc,
  onInlineAiRewrite,
  onAlignPrd,
  onExportRichDoc,
  businessActions,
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
  onOpenCommentThread?: (commentId: string, requirementId?: string) => void
  onAddInlineComment?: (payload: {
    quote: string
    body: string
    requirementId?: string
    label: string
  }) => Promise<string | undefined>
  onOpenRefine?: (requirement: PrdRequirement, baseCandidate?: RequirementPrdRefinementCandidate, initialInstruction?: string) => void
  onResolveRefinement?: (
    candidateId: string,
    action: 'adopt' | 'discard',
    options?: { force?: boolean; resolveComments?: boolean },
  ) => Promise<{ conflict?: boolean; error?: string }>
  onOpenBindUi?: (requirement: PrdRequirement) => void
  onSyncUiSnapshot?: (linkId: string, latestSnapshotId: string) => void
  onRemoveUiLink?: (linkId: string) => void
  onOpenUiStudio?: (href: string) => void
  onSaveRichDoc?: (doc: PrdRichDocument, editMode: 'in-place' | 'new-revision', options?: { silent?: boolean }) => Promise<void>
  onInlineAiRewrite?: (payload: {
    action: RequirementInlineAiAction
    selectedText: string
    instruction: string
    surroundingContext?: string
    requirementId?: string
  }) => Promise<RequirementInlineAiOutput>
  onAlignPrd?: () => Promise<void>
  onExportRichDoc?: (format: 'docx' | 'md') => void
  businessActions?: {
    canOrganize?: boolean
    busy?: boolean
    onOrganizeBusinessReview?: () => void
  }
}) {
  const [editMode, setEditMode] = React.useState<'none' | 'online' | 'json'>('none')
  const [density, setDensity] = React.useState<'full' | 'compact'>('full')
  const [docMoreOpen, setDocMoreOpen] = React.useState(false)
  const docMoreRef = React.useRef<HTMLDivElement>(null)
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
  const directoryId = React.useId()
  const directoryTrigger = React.useRef<HTMLButtonElement>(null)
  const business = edition === 'business' && prd.templateVersion === 2 && editMode !== 'online'
  const editionAnchor = React.useRef('')
  const explicitBusinessAnchor = React.useRef('')
  const editionId = React.useId()
  function changeEdition(value: PrdEdition) {
    const pane = content.current?.closest('.requirements-prd-pane')
    const top = pane?.getBoundingClientRect().top || 0
    editionAnchor.current = (business && explicitBusinessAnchor.current) || content.current?.querySelector('[data-note-key][aria-pressed=true]')?.closest<HTMLElement>('[data-prd-requirement]')?.dataset.prdRequirement || selectedId || Array.from(content.current?.querySelectorAll<HTMLElement>('[data-prd-requirement]') || []).find(element => element.getBoundingClientRect().bottom > top)?.dataset.prdRequirement || ''
    onEditionChange?.(value)
  }
  const alignEditionAnchor = React.useCallback(() => {
    if (!editionAnchor.current) return
    const element = Array.from(content.current?.querySelectorAll<HTMLElement>('[data-prd-requirement]') || []).find(item => item.dataset.prdRequirement === editionAnchor.current)
    const pane = element?.closest('.requirements-prd-pane')
    if (pane && element) pane.scrollTop += element.getBoundingClientRect().top - pane.getBoundingClientRect().top - 16
  }, [])
  React.useLayoutEffect(() => {
    alignEditionAnchor()
  }, [edition, alignEditionAnchor])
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
  React.useEffect(() => {
    if (!docMoreOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (docMoreRef.current && !docMoreRef.current.contains(event.target as Node)) setDocMoreOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setDocMoreOpen(false)
        docMoreRef.current?.querySelector('button')?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [docMoreOpen])
  const directoryNode = (label: string, attribute: string, value: string) => <button type="button" aria-current={directoryTarget === `${attribute}:${value}` ? 'location' : undefined} onClick={event => locate(attribute, value, event.detail > 0)}>{label}</button>

  const copyAnchorLink = (requirementId: string) => {
    const url = new URL(window.location.href)
    url.hash = requirementId
    window.history.replaceState(null, '', url.toString())
    void navigator.clipboard?.writeText(url.toString()).catch(() => {})
    setCopiedAnchorId(requirementId)
    window.setTimeout(() => setCopiedAnchorId(prev => prev === requirementId ? '' : prev), 1800)
  }

  const embeddedUiLinkIds = React.useMemo(() => {
    const ids = new Set<string>()
    if (!revision?.richDoc) {
      for (const link of revision?.uiDesignLinks ?? []) ids.add(link.id)
      return ids
    }
    const walk = (nodes?: PrdRichDocument['content']) => {
      if (!nodes) return
      for (const node of nodes) {
        if (node.type === 'uiDesignEmbed' && typeof node.attrs?.linkId === 'string' && node.attrs.linkId) {
          ids.add(node.attrs.linkId)
        }
        if (node.content) walk(node.content)
      }
    }
    walk(revision.richDoc.content)
    return ids
  }, [revision])

  const reqById = React.useMemo(() => new Map(prd.requirements.map(item => [item.id, item])), [prd.requirements])

  const renderRequirementActionStrip = (item: PrdRequirement) => {
    const openCount = comments.filter(c => c.status === 'open' && c.anchor.requirementId === item.id).length
    const totalCount = comments.filter(c => c.anchor.requirementId === item.id).length
    const candidate = pendingRefinements.find(c => c.status === 'pending' && c.targetRequirementId === item.id)
    const linkedUis = uiPreviews.filter(preview => preview.link.requirementId === item.id)
    const hasActions = !reviewMode && !!(onOpenComments || (!readOnly && (onOpenRefine || onOpenBindUi)))
    if (!hasActions) return null
    return (
      <div className="prd-req-action-strip" role="toolbar" aria-label={`${item.title} 协作与设计操作`}>
        <button type="button" className="prd-mini-action" title="复制本功能锚点链接" onClick={() => copyAnchorLink(item.id)}>
          {copiedAnchorId === item.id ? <Check size={12} aria-hidden="true" /> : <Link2 size={12} aria-hidden="true" />}
          <span>{copiedAnchorId === item.id ? '已复制' : '复制链接'}</span>
        </button>
        {onOpenComments && (
          <button type="button" className={`prd-mini-action${openCount > 0 ? ' is-attention' : ''}`} onClick={() => onOpenComments(item.id)}>
            <MessageSquare size={12} aria-hidden="true" />
            <span>{openCount > 0 ? `批注 (${openCount})` : totalCount > 0 ? `批注 (${totalCount})` : '批注'}</span>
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
    )
  }

  const renderRequirementFooterExtras = (item: PrdRequirement, options?: { skipEmbeddedUi?: boolean }) => {
    const candidate = pendingRefinements.find(c => c.status === 'pending' && c.targetRequirementId === item.id)
    const linkedUis = uiPreviews
      .filter(preview => preview.link.requirementId === item.id)
      .filter(preview => !options?.skipEmbeddedUi || !embeddedUiLinkIds.has(preview.link.id))

    if (!candidate && !linkedUis.length) return null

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

  const renderRequirementExtras = (item: PrdRequirement) => {
    const actions = renderRequirementActionStrip(item)
    const footer = renderRequirementFooterExtras(item)
    if (!actions && !footer) return null
    return <div className="prd-req-extras">{actions}{footer}</div>
  }

  const isSsr = typeof window === 'undefined'
  const renderStaticLegacyRequirement = (item: StructuredPrd['requirements'][number]) => <li key={item.id} className="requirements-prd-function"><article id={item.id} tabIndex={-1} data-prd-requirement={item.id} data-selected={selectedId === item.id}>
    <ul className="requirements-function-outline">
      <li>功能名称：<button aria-pressed={selectedId === item.id} onClick={event => selectFromButton(item.id, event.detail > 0)}>{item.title}</button></li>
      <li>对应场景：{item.scenario || '--'}</li>
      <li>功能描述：<ul className="requirements-description-list">
        {textItems(item.description).map((line, index) => <li key={index}>{line}</li>)}
        {!!item.fields?.length && <li>包含以下字段<ul className="requirements-field-list" aria-label={`${item.title}字段`}>{item.fields.map((field, index) => <li key={index}>{field.name}{field.description && <ul>{textItems(field.description).map((detail, detailIndex) => <li key={detailIndex}>{detail}</li>)}</ul>}</li>)}</ul></li>}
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
    pointerSelection.current = false
  }, [selectedId, selectionVersion])
  React.useEffect(() => { if (editMode === 'json') editor.current?.focus() }, [editMode])
  function finish() { setEditMode('none'); onEditing(false); setError('') }
  function toggleWideOnlineDoc(nextWide: boolean) {
    if (nextWide) {
      setEditMode('online')
      onEditing(true)
    } else {
      setEditMode('none')
      onEditing(false)
    }
  }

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
    {!(business && reviewMode) && (
      <div className="requirements-toolbar">
        <h2>PRD</h2>
        {prd.templateVersion === 2 && editMode !== 'json' && (
          <fieldset className="requirements-segments requirements-prd-editions" disabled={busy}>
            <legend className="requirements-sr-only">PRD 版本</legend>
            {(['business', 'development'] as const).map(value => (
              <label key={value}>
                <input
                  type="radio"
                  name={editionId}
                  checked={edition === value}
                  onChange={() => {
                    changeEdition(value)
                  }}
                />
                {prdEditionNames[value]}
              </label>
            ))}
          </fieldset>
        )}
        {edition !== 'business' && prd.templateVersion === 2 && editMode !== 'json' && (
          <div className="prd-density-switch" role="group" aria-label="信息密度切换">
            <button
              type="button"
              aria-pressed={density === 'compact'}
              onClick={() => setDensity('compact')}
            >
              简洁视图
            </button>
            <button
              type="button"
              aria-pressed={density === 'full'}
              onClick={() => setDensity('full')}
            >
              完整规格
            </button>
          </div>
        )}
        {!readOnly && editMode !== 'json' && (
          <div className="prd-edit-triggers">
            {business && (
              <button
                type="button"
                disabled={busy}
                onClick={() => toggleWideOnlineDoc(true)}
              >
                <FileEdit size={15} />
                在线编辑
              </button>
            )}
            {!business && editMode === 'online' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => toggleWideOnlineDoc(false)}
              >
                <Check size={15} />
                {edition === 'business' ? '完成编辑' : '退出全宽编辑'}
              </button>
            )}
            <div className="prd-doc-more-wrap" ref={docMoreRef}>
              <button
                type="button"
                className="prd-doc-more-trigger"
                disabled={busy}
                aria-label="更多文档视图"
                aria-expanded={docMoreOpen}
                aria-haspopup="menu"
                onClick={() => setDocMoreOpen(prev => !prev)}
              >
                <MoreHorizontal size={15} aria-hidden="true" />
              </button>
              {docMoreOpen && (
                <div className="prd-doc-more-popover" role="menu" aria-label="更多文档视图">
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busy}
                    onClick={() => {
                      setDocMoreOpen(false)
                      setText(JSON.stringify(prd, null, 2))
                      setEditMode('json')
                      onEditing(true)
                    }}
                  >
                    <Pencil size={14} aria-hidden="true" />
                    <span>编辑 JSON</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    )}

    {!reviewMode && editMode !== 'json' && (
      <PrdScorecardBar
        prd={prd}
        revision={revision}
        readOnly={readOnly}
        busy={busy}
        onLocateRequirement={id => selectFromButton(id, true)}
        onQuickRefine={onOpenRefine
          ? (req, suggestedInstruction) => onOpenRefine(
            req,
            pendingRefinements.find(c => c.status === 'pending' && c.targetRequirementId === req.id),
            suggestedInstruction,
          )
          : undefined}
      />
    )}

    {editMode === 'json' ? (
      <form onSubmit={event => {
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
      </form>
    ) : business ? (
      <PrdTemplateReview
        prd={prd}
        edition={edition}
        selectedId={selectedId}
        onSelect={selectFromButton}
        revision={revision}
        projectId={projectId}
        focused={reviewMode}
        activeNote={activeNote}
        onNote={(key, requirementId) => { if (requirementId) explicitBusinessAnchor.current = requirementId; onNote?.(key) }}
        renderRequirementExtras={renderRequirementExtras}
        businessActions={businessActions ? {
          ...businessActions,
          canEdit: !readOnly,
          onEnterOnlineEdit: () => toggleWideOnlineDoc(true),
        } : undefined}
      />
    ) : isSsr ? (
      prd.templateVersion === 2 ? (
        <PrdTemplateReview
          prd={prd}
          edition={edition}
          selectedId={selectedId}
          onSelect={selectFromButton}
          revision={revision}
          projectId={projectId}
          focused={reviewMode}
          activeNote={activeNote}
          onNote={(key, requirementId) => { if (requirementId) explicitBusinessAnchor.current = requirementId; onNote?.(key) }}
          renderRequirementExtras={renderRequirementExtras}
        />
      ) : (
        <>
          <h3>{prd.title}</h3><p className="requirements-prewrap">{prd.summary}</p>
          <ul className="requirements-module-outline">{Array.from(modules, ([name, pages]) => <li key={name}><section className="requirements-prd-module" aria-label={name} data-prd-module={name} tabIndex={-1}>
            <h3>模块：{name}</h3>
            {pages.map(({ block, requirements }) => <section key={block.id} className="requirements-prd-page" aria-label={block.title} data-prd-page={block.id} tabIndex={-1}>
              <ul className="requirements-function-list">{requirements.map(renderStaticLegacyRequirement)}</ul>
              <details className="requirements-page-context"><summary>页面说明：{block.title}</summary><p className="requirements-prewrap">{block.content}</p>
              {block.table && <ul className="requirements-field-list" aria-label={`${block.title}字段`}>{block.table.rows.map((row, index) => <li key={index}>{block.table!.columns[0]}：{row[0]}<ul>{row.slice(1).map((cell, cellIndex) => <li key={cellIndex}>{block.table!.columns[cellIndex + 1]}：{cell}</li>)}</ul></li>)}</ul>}
              </details>
              {block.sourceIds.length > 0 && <details><summary>页面来源</summary><small>{block.sourceIds.join('、')}</small></details>}
            </section>)}
          </section></li>)}
          {unassigned.length > 0 && <li><section className="requirements-prd-module" aria-label="其他功能" data-prd-unassigned="true" tabIndex={-1}><h3>模块：其他功能</h3><ul className="requirements-function-list">{unassigned.map(renderStaticLegacyRequirement)}</ul></section></li>}</ul>
        </>
      )
    ) : (
      <React.Suspense fallback={<div className="prd-rt-loading" role="status">正在加载在线文档编辑器…</div>}>
        <LazyPrdRichDocumentEditor
          key={revision?.id ?? 'prd-rich'}
          prd={prd}
          revision={revision}
          projectId={projectId}
          readOnly={readOnly}
          busy={busy}
          focusedWide={editMode === 'online'}
          edition={edition}
          density={density}
          reviewMode={reviewMode}
          selectedId={selectedId}
          comments={comments}
          uiPreviews={uiPreviews}
          onToggleWide={toggleWideOnlineDoc}
          onSelectRequirement={id => selectFromButton(id, true)}
          onReadRequirement={id => onRead?.(id)}
          onReady={alignEditionAnchor}
          onSaveRichDoc={onSaveRichDoc}
          onInlineAiRewrite={onInlineAiRewrite}
          onAlignPrd={onAlignPrd}
          onAddInlineComment={onAddInlineComment}
          onOpenCommentThread={onOpenCommentThread}
          onOpenRefine={req => onOpenRefine?.(req, pendingRefinements.find(c => c.status === 'pending' && c.targetRequirementId === req.id))}
          onOpenBindUi={onOpenBindUi}
          onSyncUiSnapshot={onSyncUiSnapshot}
          onRemoveUiLink={onRemoveUiLink}
          onOpenUiStudio={onOpenUiStudio}
          onExportRichDoc={onExportRichDoc}
          sectionRenderKey={JSON.stringify([copiedAnchorId, refineViewByCand, resolveCommentsByCand, conflictByCand, pendingRefinements.map(c => `${c.id}:${c.status}:${c.history.length}`)])}
          renderSectionActions={reqId => {
            const req = reqById.get(reqId)
            return req ? renderRequirementActionStrip(req) : null
          }}
          renderSectionFooter={reqId => {
            const req = reqById.get(reqId)
            return req ? renderRequirementFooterExtras(req, { skipEmbeddedUi: true }) : null
          }}
        />
      </React.Suspense>
    )}
  </div>
}