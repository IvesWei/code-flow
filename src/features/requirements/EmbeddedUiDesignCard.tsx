import * as React from 'react'
import { AlertTriangle, ExternalLink, Layers, Link2, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import type { PrdRequirement, RequirementUiDesignLink, RequirementUiDesignPreviewItem } from '../../../shared/requirements'
import type { UiDesignDocument, UiDesignNode } from '../../../shared/ui-design'
import { FilterSelect } from '../../components/FilterSelect'
import { CanvasArtboard } from '../ui-design/CanvasArtboard'
import { defaultFallbackTokens } from '../ui-design/node-utils'

interface EmbeddedUiDesignCardProps {
  item: RequirementUiDesignPreviewItem
  highlighted?: boolean
  busy?: boolean
  onSyncLatestSnapshot?: (linkId: string, latestSnapshotId: string) => void
  onRemoveLink?: (linkId: string) => void
  onOpenStudio?: (href: string) => void
}

function collectFlatNodes(nodes: readonly UiDesignNode[]): { id: string; name: string; type: string }[] {
  const out: { id: string; name: string; type: string }[] = []
  const walk = (list: readonly UiDesignNode[]) => {
    for (const node of list) {
      out.push({ id: node.id, name: node.name, type: node.type })
      if (node.children?.length) walk(node.children)
    }
  }
  walk(nodes)
  return out
}

export function EmbeddedUiDesignCard({
  item,
  highlighted = false,
  busy = false,
  onSyncLatestSnapshot,
  onRemoveLink,
  onOpenStudio,
}: EmbeddedUiDesignCardProps) {
  const viewportRef = React.useRef<HTMLDivElement>(null)
  const [containerWidth, setContainerWidth] = React.useState(520)

  React.useLayoutEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const sync = () => {
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth)
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const studioQuery = new URLSearchParams({ artboard: item.link.artboardId })
  if (item.link.pinnedNodeIds?.length) studioQuery.set('nodes', item.link.pinnedNodeIds.join(','))
  const studioHref = `/ui-design/${encodeURIComponent(item.link.documentId)}?${studioQuery.toString()}`

  const artboard = item.artboard
  const scale = artboard ? Math.min(1, Math.max(0.18, (containerWidth - 16) / artboard.width)) : 1
  const scaledHeight = artboard ? Math.min(540, Math.max(160, Math.ceil((artboard.height + 36) * scale))) : 160
  const normalizedBoard = React.useMemo(
    () => artboard ? { ...artboard, x: 0, y: 0 } : undefined,
    [artboard],
  )

  return <article className={`prd-ui-embed-card${highlighted ? ' is-highlighted' : ''}`} aria-label={`关联 UI 画板：${artboard?.name ?? item.link.artboardId}`}>
    <header className="prd-ui-embed-head">
      <div className="prd-ui-embed-meta">
        <Layers size={14} aria-hidden="true" />
        <strong>{item.documentTitle || 'UI 设计稿'} · {artboard?.name || item.link.artboardId}</strong>
        <span className="prd-ui-embed-badge">
          {item.link.snapshotVersionNumber ? `快照 v${item.link.snapshotVersionNumber}` : '实时草稿'}
        </span>
        {item.link.pinnedNodeIds?.length ? (
          <span className="prd-ui-embed-badge is-node">已锚定 {item.link.pinnedNodeIds.length} 个画布节点</span>
        ) : null}
      </div>
      <div className="prd-ui-embed-actions">
        {item.hasNewerSnapshot && item.latestSnapshotId && onSyncLatestSnapshot && (
          <button
            type="button"
            className="prd-ui-sync-btn"
            disabled={busy}
            title={`UI 工作室已发布快照 v${item.latestSnapshotVersionNumber}${item.latestSnapshotLabel ? ` (${item.latestSnapshotLabel})` : ''}`}
            onClick={() => onSyncLatestSnapshot(item.link.id, item.latestSnapshotId!)}
          >
            <RefreshCw size={12} aria-hidden="true" />
            <span>同步至 v{item.latestSnapshotVersionNumber}</span>
          </button>
        )}
        <a
          className="prd-ui-open-link"
          href={studioHref}
          onClick={event => {
            if (onOpenStudio && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
              event.preventDefault()
              onOpenStudio(studioHref)
            }
          }}
        >
          <ExternalLink size={12} aria-hidden="true" />
          <span>在 UI 工作室编辑</span>
        </a>
        {onRemoveLink && (
          <button
            type="button"
            className="prd-row-del-btn"
            aria-label={`解除关联画板 ${artboard?.name ?? item.link.artboardId}`}
            disabled={busy}
            onClick={() => onRemoveLink(item.link.id)}
          >
            <Trash2 size={13} aria-hidden="true" />
          </button>
        )}
      </div>
    </header>

    {item.link.caption && <p className="prd-ui-embed-caption">{item.link.caption}</p>}

    {!item.available || !normalizedBoard ? (
      <div className="prd-ui-embed-unavailable" role="status">
        <AlertTriangle size={15} aria-hidden="true" />
        <span>{item.unavailableReason || '画板预览暂不可用'}</span>
      </div>
    ) : (
      <div ref={viewportRef} className="prd-ui-embed-stage" style={{ height: `${scaledHeight}px` }}>
        <div className="prd-ui-embed-scaler" style={{ transform: `scale(${scale})`, width: `${normalizedBoard.width}px` }}>
          <CanvasArtboard
            artboard={normalizedBoard}
            tokens={item.styleVersion?.tokens ?? defaultFallbackTokens}
            assets={item.assets ?? []}
            zoom={scale}
            readOnly
            previewHighlightNodeIds={highlighted || item.link.pinnedNodeIds?.length ? item.link.pinnedNodeIds : undefined}
          />
        </div>
      </div>
    )}
  </article>
}

interface BindUiDesignModalProps {
  open: boolean
  busy: boolean
  requirement?: PrdRequirement
  uiDocuments: UiDesignDocument[]
  onClose: () => void
  onBind: (link: Omit<RequirementUiDesignLink, 'id' | 'linkedAt'>) => Promise<void>
  onCreateAndBind: (requirement: PrdRequirement) => Promise<void>
}

export function BindUiDesignModal({
  open,
  busy,
  requirement,
  uiDocuments,
  onClose,
  onBind,
  onCreateAndBind,
}: BindUiDesignModalProps) {
  const [documentId, setDocumentId] = React.useState('')
  const [snapshotId, setSnapshotId] = React.useState('')
  const [artboardId, setArtboardId] = React.useState('')
  const [pinnedNodeId, setPinnedNodeId] = React.useState('')
  const [caption, setCaption] = React.useState('')
  const [error, setError] = React.useState('')

  React.useEffect(() => {
    if (!open) return
    const firstDoc = uiDocuments.find(d => d.status === 'active') ?? uiDocuments[0]
    setDocumentId(firstDoc?.id ?? '')
    const latestSnap = firstDoc?.snapshots.at(-1)
    setSnapshotId(latestSnap?.snapshotId ?? '')
    const boards = latestSnap ? latestSnap.artboards : (firstDoc?.artboards ?? [])
    setArtboardId(boards[0]?.id ?? '')
    setPinnedNodeId('')
    setCaption('')
    setError('')
  }, [open, uiDocuments])

  if (!open || !requirement) return null

  const selectedDoc = uiDocuments.find(d => d.id === documentId)
  const selectedSnap = snapshotId ? selectedDoc?.snapshots.find(s => s.snapshotId === snapshotId) : undefined
  const availableBoards = selectedSnap ? selectedSnap.artboards : (selectedDoc?.artboards ?? [])
  const selectedBoard = availableBoards.find(b => b.id === artboardId) ?? availableBoards[0]
  const boardNodes = selectedBoard ? collectFlatNodes(selectedBoard.children) : []

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!selectedDoc || !selectedBoard) return
    setError('')
    try {
      await onBind({
        requirementId: requirement.id,
        documentId: selectedDoc.id,
        artboardId: selectedBoard.id,
        ...(selectedSnap ? { snapshotId: selectedSnap.snapshotId, snapshotVersionNumber: selectedSnap.versionNumber } : {}),
        ...(pinnedNodeId ? { pinnedNodeIds: [pinnedNodeId] } : {}),
        ...(caption.trim() ? { caption: caption.trim() } : {}),
      })
      onClose()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '关联 UI 画板失败')
    }
  }

  return <div className="prd-modal-backdrop" role="presentation" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
    <div className="prd-modal-panel" role="dialog" aria-modal="true" aria-labelledby="bind-ui-design-title">
      <header className="prd-modal-head">
        <div>
          <h3 id="bind-ui-design-title"><Link2 size={16} aria-hidden="true" /> 关联 UI 设计工作室活体画板</h3>
          <p className="prd-modal-note">为功能「{requirement.title}」嵌入矢量活体画板预览；锁定快照后，设计升级将显式提示而不会静默篡改文档。</p>
        </div>
        <button type="button" className="prd-icon-btn" aria-label="关闭关联弹窗" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      <form className="prd-modal-body" onSubmit={handleSubmit}>
        <div className="prd-bind-quick-create">
          <span>还没有对应的设计稿？</span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onCreateAndBind(requirement).then(onClose).catch(e => setError(e instanceof Error ? e.message : '创建失败'))}
          >
            <Plus size={14} aria-hidden="true" />
            <span>基于当前功能新建设计稿并绑定</span>
          </button>
        </div>

        {uiDocuments.length === 0 ? (
          <p className="prd-comments-empty">UI 设计工作室中暂无设计稿，可点击上方按钮快速新建并绑定。</p>
        ) : (
          <>
            <div className="prd-online-field">
              <span className="prd-field-caption">选择 UI 设计稿</span>
              <FilterSelect
                label="选择 UI 设计稿"
                value={documentId}
                options={uiDocuments.map(d => ({ value: d.id, label: `${d.title} (${d.artboards.length} 屏)` }))}
                onChange={nextDocId => {
                  setDocumentId(nextDocId)
                  const nextDoc = uiDocuments.find(d => d.id === nextDocId)
                  const nextSnap = nextDoc?.snapshots.at(-1)
                  setSnapshotId(nextSnap?.snapshotId ?? '')
                  const boards = nextSnap ? nextSnap.artboards : (nextDoc?.artboards ?? [])
                  setArtboardId(boards[0]?.id ?? '')
                  setPinnedNodeId('')
                }}
              />
            </div>

            {selectedDoc && (
              <div className="prd-online-field">
                <span className="prd-field-caption">版本策略（推荐锁定不可变快照）</span>
                <FilterSelect
                  label="选择设计稿版本"
                  value={snapshotId}
                  options={[
                    { value: '', label: '实时草稿（随编辑器改动实时展示）' },
                    ...[...selectedDoc.snapshots].reverse().map(s => ({
                      value: s.snapshotId,
                      label: `快照 v${s.versionNumber} · ${s.label}${s.confirmedForHandoff ? ' (已确认)' : ''}`,
                    })),
                  ]}
                  onChange={nextSnapId => {
                    setSnapshotId(nextSnapId)
                    const snap = selectedDoc.snapshots.find(s => s.snapshotId === nextSnapId)
                    const boards = snap ? snap.artboards : selectedDoc.artboards
                    setArtboardId(boards[0]?.id ?? '')
                    setPinnedNodeId('')
                  }}
                />
              </div>
            )}

            {availableBoards.length > 0 && (
              <div className="prd-online-field">
                <span className="prd-field-caption">选择画板</span>
                <FilterSelect
                  label="选择目标画板"
                  value={selectedBoard?.id ?? ''}
                  options={availableBoards.map(b => ({ value: b.id, label: `${b.name} (${b.width}×${b.height})` }))}
                  onChange={nextBoardId => { setArtboardId(nextBoardId); setPinnedNodeId('') }}
                />
              </div>
            )}

            {boardNodes.length > 0 && (
              <div className="prd-online-field">
                <span className="prd-field-caption">精确锚定画布节点（可选，双向高亮联动）</span>
                <FilterSelect
                  label="锚定画布节点"
                  value={pinnedNodeId}
                  options={[
                    { value: '', label: '锚定整张画板（不限具体节点）' },
                    ...boardNodes.slice(0, 60).map(node => ({ value: node.id, label: `${node.name} (${node.type})` })),
                  ]}
                  onChange={setPinnedNodeId}
                />
              </div>
            )}

            <div className="prd-online-field">
              <label htmlFor="prd-ui-link-caption">关联说明（可选）</label>
              <input
                id="prd-ui-link-caption"
                type="text"
                maxLength={300}
                value={caption}
                placeholder="例如：主列表筛选区及状态标签设计规范"
                onChange={e => setCaption(e.target.value)}
              />
            </div>
          </>
        )}

        {error && <p role="alert" className="requirements-error">{error}</p>}

        <footer className="prd-modal-foot">
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button type="submit" className="requirements-primary-action" disabled={busy || !selectedDoc || !selectedBoard}>
            <Link2 size={14} aria-hidden="true" />
            <span>绑定到当前功能</span>
          </button>
        </footer>
      </form>
    </div>
  </div>
}
