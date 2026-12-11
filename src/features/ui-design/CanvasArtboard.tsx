import * as React from 'react'
import { AlertTriangle, Image as ImageIcon, LoaderCircle, Sparkles } from 'lucide-react'
import type {
  UiArtboard,
  UiAsset,
  UiDesignNode,
  UiNodeLayout,
  UiNodeStyle,
  UiStyleTokens,
} from '../../../shared/ui-design'
import { uiDesignApi } from './api'
import { interpolateTemplate, resolveAssetVersion, svgToDataUrl } from './node-utils'

interface BoxRect {
  x: number
  y: number
  w: number
  h: number
}

interface CanvasArtboardProps {
  artboard: UiArtboard
  tokens: UiStyleTokens
  assets: readonly UiAsset[]
  zoom?: number
  selectedArtboardId?: string
  selectedNodeIds?: readonly string[]
  refiningNodeIds?: readonly string[]
  previewHighlightNodeIds?: readonly string[]
  readOnly?: boolean
  canRefine?: boolean
  artboardRef?: (el: HTMLDivElement | null) => void
  onSelectArtboard?: (artboardId: string) => void
  onSelectNode?: (artboardId: string, nodeId: string, additive?: boolean) => void
  onOpenRefine?: () => void
  onStartDragArtboard?: (event: React.PointerEvent<HTMLDivElement>, artboard: UiArtboard) => void
  onStartDragFreeNode?: (event: React.PointerEvent<HTMLElement>, artboardId: string, node: UiDesignNode) => void
  onDropAsset?: (artboardId: string, parentNodeId: string | undefined, assetId: string, versionId: string) => void
}

function layoutToCss(layout?: UiNodeLayout): React.CSSProperties {
  if (!layout || layout.direction === 'free') {
    return {
      position: 'relative',
      display: 'block',
      padding: layout?.padding
        ? `${layout.padding.top}px ${layout.padding.right}px ${layout.padding.bottom}px ${layout.padding.left}px`
        : undefined,
    }
  }
  const alignMap = { start: 'flex-start', center: 'center', end: 'flex-end', stretch: 'stretch' } as const
  const justifyMap = { start: 'flex-start', center: 'center', end: 'flex-end', between: 'space-between' } as const
  return {
    display: 'flex',
    flexDirection: layout.direction === 'horizontal' ? 'row' : 'column',
    gap: layout.gap !== undefined ? `${layout.gap}px` : undefined,
    padding: layout.padding
      ? `${layout.padding.top}px ${layout.padding.right}px ${layout.padding.bottom}px ${layout.padding.left}px`
      : undefined,
    alignItems: layout.alignItems ? alignMap[layout.alignItems] : 'stretch',
    justifyContent: layout.justifyContent ? justifyMap[layout.justifyContent] : 'flex-start',
    flexWrap: layout.wrap ? 'wrap' : 'nowrap',
  }
}

function nodeStyleToCss(
  style: UiNodeStyle | undefined,
  tokens: UiStyleTokens,
  parentDirection: UiNodeLayout['direction'],
  inheritedTextColor?: string,
): { css: React.CSSProperties; resolvedTextColor: string } {
  const bg = style?.backgroundColor ?? (style?.backgroundToken ? tokens.colors[style.backgroundToken] : undefined)
  const textColor = style?.textColor ?? (style?.textToken ? tokens.colors[style.textToken] : undefined) ?? inheritedTextColor ?? tokens.colors.ink
  const borderColor = style?.borderColor ?? (style?.borderToken ? tokens.colors[style.borderToken] : undefined)
  const borderWidth = style?.borderWidth ?? (borderColor ? 1 : 0)
  const radius = style?.radius ?? (style?.radiusToken ? tokens.radius[style.radiusToken] : undefined)
  const fontSize = style?.fontSize ?? (style?.fontSizeToken ? tokens.typography.scale[style.fontSizeToken] : undefined)
  const shadow = style?.shadow === 'sm' ? tokens.shadow.sm : style?.shadow === 'md' ? tokens.shadow.md : undefined

  const css: React.CSSProperties = {
    boxSizing: 'border-box',
    minWidth: style?.minWidth !== undefined ? `${style.minWidth}px` : 0,
    minHeight: style?.minHeight !== undefined ? `${style.minHeight}px` : undefined,
    backgroundColor: bg,
    color: textColor,
    border: borderWidth > 0 ? `${borderWidth}px solid ${borderColor ?? tokens.colors.border}` : undefined,
    borderRadius: radius !== undefined ? `${radius}px` : undefined,
    boxShadow: shadow,
    fontSize: fontSize !== undefined ? `${fontSize}px` : undefined,
    fontWeight: style?.fontWeight,
    textAlign: style?.textAlign,
    opacity: style?.opacity,
    fontFamily: tokens.typography.fontFamily,
    lineHeight: tokens.typography.lineHeight,
  }

  if (style?.width === 'fill') {
    if (parentDirection === 'horizontal') {
      css.flex = '1 1 0%'
      css.minWidth = style.minWidth !== undefined ? `${style.minWidth}px` : 0
    } else {
      css.width = '100%'
    }
  } else if (style?.width === 'hug') {
    css.width = 'fit-content'
    css.flexShrink = 0
  } else if (typeof style?.width === 'number') {
    css.width = `${style.width}px`
    css.flexShrink = 0
  }

  if (style?.height === 'fill') {
    if (parentDirection === 'vertical') css.flex = '1 1 0%'
    else css.height = '100%'
  } else if (style?.height === 'hug') {
    css.height = 'fit-content'
  } else if (typeof style?.height === 'number') {
    css.height = `${style.height}px`
    css.flexShrink = 0
  }

  if (parentDirection === 'free') {
    css.position = 'absolute'
    css.left = `${style?.x ?? 0}px`
    css.top = `${style?.y ?? 0}px`
  }

  return { css, resolvedTextColor: textColor }
}

interface RenderNodeProps {
  node: UiDesignNode
  artboardId: string
  tokens: UiStyleTokens
  assets: readonly UiAsset[]
  parentDirection: UiNodeLayout['direction']
  selectedNodeIdSet?: ReadonlySet<string>
  readOnly?: boolean
  isInsideComponent?: boolean
  componentProps?: Record<string, string | boolean>
  inheritedTextColor?: string
  styleOverride?: UiNodeStyle
  onSelectNode?: (artboardId: string, nodeId: string, additive?: boolean) => void
  onStartDragFreeNode?: (event: React.PointerEvent<HTMLElement>, artboardId: string, node: UiDesignNode) => void
  onDropAsset?: (artboardId: string, parentNodeId: string | undefined, assetId: string, versionId: string) => void
}

function RenderDesignNode({
  node,
  artboardId,
  tokens,
  assets,
  parentDirection,
  selectedNodeIdSet,
  readOnly,
  isInsideComponent,
  componentProps,
  inheritedTextColor,
  styleOverride,
  onSelectNode,
  onStartDragFreeNode,
  onDropAsset,
}: RenderNodeProps) {
  if (node.visible === false) return null

  const mergedStyle: UiNodeStyle | undefined = styleOverride
    ? { ...(node.style ?? {}), ...styleOverride }
    : node.style
  const { css, resolvedTextColor } = nodeStyleToCss(mergedStyle, tokens, parentDirection, inheritedTextColor)
  const isSelected = !isInsideComponent && Boolean(selectedNodeIdSet?.has(node.id))

  const handleClick = (event: React.MouseEvent) => {
    if (isInsideComponent || readOnly) return
    event.stopPropagation()
    const additive = event.shiftKey || event.ctrlKey || event.metaKey
    onSelectNode?.(artboardId, node.id, additive)
  }

  const handlePointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (isInsideComponent || readOnly) return
    if (parentDirection === 'free' && !node.locked && onStartDragFreeNode) {
      event.stopPropagation()
      const additive = event.shiftKey || event.ctrlKey || event.metaKey
      onSelectNode?.(artboardId, node.id, additive)
      if (!additive) onStartDragFreeNode(event, artboardId, node)
    }
  }

  const handleDragOver = (event: React.DragEvent) => {
    if (isInsideComponent || readOnly || node.type !== 'frame') return
    if (event.dataTransfer.types.includes('application/x-codeflow-asset')) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  const handleDrop = (event: React.DragEvent) => {
    if (isInsideComponent || readOnly || node.type !== 'frame') return
    const payload = event.dataTransfer.getData('application/x-codeflow-asset')
    if (!payload) return
    event.preventDefault()
    event.stopPropagation()
    try {
      const parsed = JSON.parse(payload) as { assetId: string; versionId: string }
      onDropAsset?.(artboardId, node.id, parsed.assetId, parsed.versionId)
    } catch { /* ignore malformed drop */ }
  }

  const selectableClass = isInsideComponent
    ? 'ui-node'
    : `ui-node ui-node-interactive${isSelected ? ' is-selected' : ''}`

  if (node.type === 'text') {
    const raw = node.text ?? ''
    const displayText = componentProps ? interpolateTemplate(raw, componentProps) : raw
    return <div
      className={selectableClass}
      data-node-id={isInsideComponent ? undefined : node.id}
      style={{ ...css, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
      onClick={handleClick}
      onPointerDown={handlePointerDown}
    >
      {displayText || (isInsideComponent ? '' : '文本节点')}
    </div>
  }

  if (node.type === 'icon') {
    const { version } = resolveAssetVersion(assets, node.assetRef?.assetId, node.assetRef?.versionId)
    const width = typeof mergedStyle?.width === 'number' ? mergedStyle.width : 20
    const height = typeof mergedStyle?.height === 'number' ? mergedStyle.height : 20
    return <div
      className={selectableClass}
      data-node-id={isInsideComponent ? undefined : node.id}
      style={{ ...css, width: `${width}px`, height: `${height}px`, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={handleClick}
      onPointerDown={handlePointerDown}
    >
      {version?.svg ? (
        <img
          src={svgToDataUrl(version.svg, resolvedTextColor)}
          alt={node.name}
          draggable={false}
          style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block', pointerEvents: 'none' }}
        />
      ) : (
        <span className="ui-node-missing" title="未找到引用的图标资产版本"><AlertTriangle size={14} aria-hidden="true" /></span>
      )}
    </div>
  }

  if (node.type === 'image') {
    const { version } = resolveAssetVersion(assets, node.assetRef?.assetId, node.assetRef?.versionId)
    const src = version?.imageFile
      ? uiDesignApi.fileUrl(version.imageFile.fileId)
      : version?.svg
        ? svgToDataUrl(version.svg, resolvedTextColor)
        : undefined
    return <div
      className={selectableClass}
      data-node-id={isInsideComponent ? undefined : node.id}
      style={{
        ...css,
        width: css.width ?? '160px',
        height: css.height ?? '110px',
        overflow: 'hidden',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: css.backgroundColor ?? tokens.colors.surfaceSubtle,
      }}
      onClick={handleClick}
      onPointerDown={handlePointerDown}
    >
      {src ? (
        <img src={src} alt={node.name} draggable={false} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', pointerEvents: 'none' }} />
      ) : (
        <span className="ui-node-placeholder"><ImageIcon size={18} aria-hidden="true" /><span>图片占位</span></span>
      )}
    </div>
  }

  if (node.type === 'component-instance') {
    const { asset, version, isOutdated } = resolveAssetVersion(assets, node.assetRef?.assetId, node.assetRef?.versionId)
    const spec = version?.component
    if (!spec) {
      return <div
        className={`${selectableClass} ui-node-missing-box`}
        data-node-id={isInsideComponent ? undefined : node.id}
        style={css}
        onClick={handleClick}
        onPointerDown={handlePointerDown}
      >
        <AlertTriangle size={14} aria-hidden="true" />
        <span>缺失组件：{asset?.name ?? node.assetRef?.assetId}</span>
      </div>
    }
    const variantDef = spec.variants.find(v => v.name === node.variant) ?? spec.variants[0]
    const resolvedProps: Record<string, string | boolean> = {}
    for (const def of spec.props) resolvedProps[def.name] = def.defaultValue
    if (variantDef?.propOverrides) Object.assign(resolvedProps, variantDef.propOverrides)
    if (node.propOverrides) Object.assign(resolvedProps, node.propOverrides)

    const rootStyleOverride: UiNodeStyle = {
      ...(variantDef?.styleOverrides ?? {}),
      ...(node.style ?? {}),
    }

    return <div
      className={`${selectableClass} ui-component-instance`}
      data-node-id={isInsideComponent ? undefined : node.id}
      style={{
        position: parentDirection === 'free' ? 'absolute' : 'relative',
        left: parentDirection === 'free' ? `${mergedStyle?.x ?? 0}px` : undefined,
        top: parentDirection === 'free' ? `${mergedStyle?.y ?? 0}px` : undefined,
        width: css.width ?? (spec.root.style?.width === 'fill' ? '100%' : 'fit-content'),
        height: css.height,
        flex: css.flex,
        flexShrink: css.flexShrink,
        minWidth: 0,
      }}
      onClick={handleClick}
      onPointerDown={handlePointerDown}
    >
      <RenderDesignNode
        node={spec.root}
        artboardId={artboardId}
        tokens={tokens}
        assets={assets}
        parentDirection={parentDirection}
        readOnly={readOnly}
        isInsideComponent
        componentProps={resolvedProps}
        inheritedTextColor={resolvedTextColor}
        styleOverride={rootStyleOverride}
      />
      {!isInsideComponent && isOutdated && (
        <span className="ui-outdated-badge" data-export-skip="true" title={`当前固定为 v${version.versionNumber}，资产库已有新版 v${asset?.latestVersionNumber}`}>
          v{version.versionNumber}
        </span>
      )}
    </div>
  }

  // Frame node
  const layoutCss = layoutToCss(node.layout)
  const childDirection = node.layout?.direction ?? 'vertical'
  return <div
    className={selectableClass}
    data-node-id={isInsideComponent ? undefined : node.id}
    style={{ ...css, ...layoutCss }}
    onClick={handleClick}
    onPointerDown={handlePointerDown}
    onDragOver={handleDragOver}
    onDrop={handleDrop}
  >
    {(node.children ?? []).map(child => (
      <RenderDesignNode
        key={child.id}
        node={child}
        artboardId={artboardId}
        tokens={tokens}
        assets={assets}
        parentDirection={childDirection}
        selectedNodeIdSet={selectedNodeIdSet}
        readOnly={readOnly}
        isInsideComponent={isInsideComponent}
        componentProps={componentProps}
        inheritedTextColor={resolvedTextColor}
        onSelectNode={onSelectNode}
        onStartDragFreeNode={onStartDragFreeNode}
        onDropAsset={onDropAsset}
      />
    ))}
  </div>
}

function measureNodeBoxes(
  body: HTMLDivElement | null,
  artboard: UiArtboard,
  nodeIds: readonly string[] | undefined,
): { union: BoxRect; items: BoxRect[] } | null {
  if (!body || !nodeIds?.length) return null
  const rootRect = body.getBoundingClientRect()
  if (rootRect.width <= 0 || rootRect.height <= 0) return null
  const scaleX = artboard.width / rootRect.width
  const scaleY = artboard.height / rootRect.height
  const items: BoxRect[] = []
  for (const id of nodeIds) {
    const el = body.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`)
    if (!el) continue
    const r = el.getBoundingClientRect()
    items.push({
      x: (r.left - rootRect.left) * scaleX,
      y: (r.top - rootRect.top) * scaleY,
      w: r.width * scaleX,
      h: r.height * scaleY,
    })
  }
  if (!items.length) return null
  const minX = Math.min(...items.map(i => i.x))
  const minY = Math.min(...items.map(i => i.y))
  const maxX = Math.max(...items.map(i => i.x + i.w))
  const maxY = Math.max(...items.map(i => i.y + i.h))
  return { union: { x: minX, y: minY, w: maxX - minX, h: maxY - minY }, items }
}

export function CanvasArtboard({
  artboard,
  tokens,
  assets,
  zoom = 1,
  selectedArtboardId,
  selectedNodeIds,
  refiningNodeIds,
  previewHighlightNodeIds,
  readOnly,
  canRefine,
  artboardRef,
  onSelectArtboard,
  onSelectNode,
  onOpenRefine,
  onStartDragArtboard,
  onStartDragFreeNode,
  onDropAsset,
}: CanvasArtboardProps) {
  const activeSelectedIds = selectedArtboardId === artboard.id && selectedNodeIds?.length ? selectedNodeIds : undefined
  const selectedNodeIdSet = React.useMemo(
    () => activeSelectedIds ? new Set(activeSelectedIds) : undefined,
    [activeSelectedIds],
  )
  const isBoardSelected = selectedArtboardId === artboard.id && !activeSelectedIds?.length
  const boardBodyRef = React.useRef<HTMLDivElement | null>(null)
  const [selectionBoxes, setSelectionBoxes] = React.useState<{ union: BoxRect; items: BoxRect[] } | null>(null)
  const [refiningBox, setRefiningBox] = React.useState<BoxRect | null>(null)
  const [previewBox, setPreviewBox] = React.useState<BoxRect | null>(null)

  const measureAll = React.useCallback(() => {
    const body = boardBodyRef.current
    setSelectionBoxes(measureNodeBoxes(body, artboard, activeSelectedIds))
    setRefiningBox(measureNodeBoxes(body, artboard, refiningNodeIds)?.union ?? null)
    setPreviewBox(measureNodeBoxes(body, artboard, previewHighlightNodeIds)?.union ?? null)
  }, [artboard, activeSelectedIds, refiningNodeIds, previewHighlightNodeIds])

  React.useLayoutEffect(() => {
    measureAll()
  }, [measureAll, artboard, tokens, assets])

  const bg = tokens.colors[artboard.backgroundToken ?? 'background']
  const layoutCss = layoutToCss(artboard.layout)
  const counterScale = Math.min(3.5, Math.max(1, 1 / Math.max(zoom, 0.25)))
  const showFloatingRefine = Boolean(selectionBoxes && !readOnly && canRefine && onOpenRefine && !refiningBox)
  const placeBelow = Boolean(selectionBoxes && selectionBoxes.union.y < 42)

  return <div
    className={`ui-artboard-wrap${isBoardSelected ? ' is-selected' : ''}`}
    style={{ left: `${artboard.x}px`, top: `${artboard.y}px`, width: `${artboard.width}px` }}
    data-artboard-id={artboard.id}
  >
    <div
      className="ui-artboard-header"
      data-export-skip="true"
      onClick={event => { event.stopPropagation(); onSelectArtboard?.(artboard.id) }}
      onPointerDown={event => {
        if (readOnly) return
        onSelectArtboard?.(artboard.id)
        onStartDragArtboard?.(event, artboard)
      }}
    >
      <strong className="ui-artboard-title">{artboard.name}</strong>
      <span className="ui-artboard-dims">{artboard.width} × {artboard.height}</span>
    </div>
    <div className="ui-artboard-stage-frame">
      <div
        ref={el => {
          boardBodyRef.current = el
          artboardRef?.(el)
        }}
        className="ui-artboard-surface"
        style={{
          width: `${artboard.width}px`,
          minHeight: `${artboard.height}px`,
          backgroundColor: bg,
          color: tokens.colors.ink,
          fontFamily: tokens.typography.fontFamily,
          ...layoutCss,
        }}
        onClick={event => {
          event.stopPropagation()
          onSelectArtboard?.(artboard.id)
        }}
        onDragOver={event => {
          if (readOnly) return
          if (event.dataTransfer.types.includes('application/x-codeflow-asset')) {
            event.preventDefault()
            event.stopPropagation()
          }
        }}
        onDrop={event => {
          if (readOnly) return
          const payload = event.dataTransfer.getData('application/x-codeflow-asset')
          if (!payload) return
          event.preventDefault()
          event.stopPropagation()
          try {
            const parsed = JSON.parse(payload) as { assetId: string; versionId: string }
            onDropAsset?.(artboard.id, undefined, parsed.assetId, parsed.versionId)
          } catch { /* ignore */ }
        }}
      >
        {artboard.children.map(child => (
          <RenderDesignNode
            key={child.id}
            node={child}
            artboardId={artboard.id}
            tokens={tokens}
            assets={assets}
            parentDirection={artboard.layout.direction ?? 'vertical'}
            selectedNodeIdSet={selectedNodeIdSet}
            readOnly={readOnly}
            onSelectNode={onSelectNode}
            onStartDragFreeNode={onStartDragFreeNode}
            onDropAsset={onDropAsset}
          />
        ))}
        {selectionBoxes && !readOnly && (
          <svg
            className="ui-selection-svg"
            data-export-skip="true"
            viewBox={`0 0 ${artboard.width} ${Math.max(artboard.height, Math.ceil(selectionBoxes.union.y + selectionBoxes.union.h + 16))}`}
            aria-hidden="true"
          >
            {selectionBoxes.items.length > 1 && selectionBoxes.items.map((box, index) => (
              <rect
                key={index}
                x={box.x}
                y={box.y}
                width={Math.max(2, box.w)}
                height={Math.max(2, box.h)}
                fill="rgba(40, 107, 78, 0.05)"
                stroke="#286b4e"
                strokeWidth="1.2"
                strokeDasharray="4 3"
              />
            ))}
            <rect
              x={selectionBoxes.union.x}
              y={selectionBoxes.union.y}
              width={Math.max(2, selectionBoxes.union.w)}
              height={Math.max(2, selectionBoxes.union.h)}
              fill="none"
              stroke="#286b4e"
              strokeWidth="2"
            />
            {[
              [selectionBoxes.union.x, selectionBoxes.union.y],
              [selectionBoxes.union.x + selectionBoxes.union.w, selectionBoxes.union.y],
              [selectionBoxes.union.x, selectionBoxes.union.y + selectionBoxes.union.h],
              [selectionBoxes.union.x + selectionBoxes.union.w, selectionBoxes.union.y + selectionBoxes.union.h],
            ].map(([cx, cy], index) => (
              <rect
                key={index}
                x={cx - 4}
                y={cy - 4}
                width="8"
                height="8"
                rx="1.5"
                fill="#ffffff"
                stroke="#286b4e"
                strokeWidth="1.5"
              />
            ))}
          </svg>
        )}
        {previewBox && (
          <svg
            className="ui-selection-svg ui-preview-highlight-svg"
            data-export-skip="true"
            viewBox={`0 0 ${artboard.width} ${Math.max(artboard.height, Math.ceil(previewBox.y + previewBox.h + 16))}`}
            aria-hidden="true"
          >
            <rect
              x={Math.max(1, previewBox.x - 2)}
              y={Math.max(1, previewBox.y - 2)}
              width={Math.max(4, previewBox.w + 4)}
              height={Math.max(4, previewBox.h + 4)}
              rx="4"
              fill="rgba(40, 107, 78, 0.06)"
              stroke="#286b4e"
              strokeWidth="2.5"
              strokeDasharray="7 4"
            />
          </svg>
        )}
        {refiningBox && (
          <div
            className="ui-local-refine-overlay"
            data-export-skip="true"
            role="status"
            aria-label="AI 正在局部优化此区域"
            style={{
              left: `${refiningBox.x}px`,
              top: `${refiningBox.y}px`,
              width: `${Math.max(40, refiningBox.w)}px`,
              height: `${Math.max(32, refiningBox.h)}px`,
            }}
          >
            <span className="ui-local-refine-badge" style={{ transform: `scale(${counterScale})` }}>
              <LoaderCircle className="spin" size={13} aria-hidden="true" />
              <span>AI 局部优化中…</span>
            </span>
          </div>
        )}
      </div>

      {showFloatingRefine && selectionBoxes && (
        <div
          className="ui-selection-action-bar"
          data-export-skip="true"
          style={{
            left: `${Math.max(0, selectionBoxes.union.x)}px`,
            top: placeBelow ? `${selectionBoxes.union.y + selectionBoxes.union.h + 8}px` : `${selectionBoxes.union.y - 8}px`,
            transform: placeBelow
              ? `scale(${counterScale})`
              : `translateY(-100%) scale(${counterScale})`,
            transformOrigin: placeBelow ? 'left top' : 'left bottom',
          }}
          onClick={event => event.stopPropagation()}
          onPointerDown={event => event.stopPropagation()}
        >
          <button
            type="button"
            className="ui-selection-refine-btn"
            onClick={() => onOpenRefine?.()}
          >
            <Sparkles size={13} aria-hidden="true" />
            <span>{activeSelectedIds && activeSelectedIds.length > 1 ? `AI 合并优化 (${activeSelectedIds.length})` : 'AI 优化此区域'}</span>
          </button>
        </div>
      )}
    </div>
  </div>
}
