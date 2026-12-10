import * as React from 'react'
import { Map as MapIcon, X } from 'lucide-react'
import type { UiArtboard } from '../../../shared/ui-design'

interface CanvasMinimapProps {
  artboards: readonly UiArtboard[]
  selectedArtboardId?: string
  pan: { x: number; y: number }
  zoom: number
  stageSize: { width: number; height: number }
  open: boolean
  onToggle: () => void
  onNavigate: (worldCenterX: number, worldCenterY: number) => void
}

const MAP_W = 136
const MAP_H = 84
const PAD = 6

export function CanvasMinimap({
  artboards,
  selectedArtboardId,
  pan,
  zoom,
  stageSize,
  open,
  onToggle,
  onNavigate,
}: CanvasMinimapProps) {
  const draggingRef = React.useRef(false)

  const bounds = React.useMemo(() => {
    const viewLeft = -pan.x / zoom
    const viewTop = -pan.y / zoom
    const viewRight = (stageSize.width - pan.x) / zoom
    const viewBottom = (stageSize.height - pan.y) / zoom

    let minX = artboards.length ? Math.min(...artboards.map(b => b.x)) : 0
    let minY = artboards.length ? Math.min(...artboards.map(b => b.y)) : 0
    let maxX = artboards.length ? Math.max(...artboards.map(b => b.x + b.width)) : 1200
    let maxY = artboards.length ? Math.max(...artboards.map(b => b.y + b.height)) : 800

    minX = Math.min(minX, viewLeft) - 120
    minY = Math.min(minY, viewTop) - 120
    maxX = Math.max(maxX, viewRight) + 120
    maxY = Math.max(maxY, viewBottom) + 120

    const worldW = Math.max(400, maxX - minX)
    const worldH = Math.max(300, maxY - minY)
    const scale = Math.min((MAP_W - PAD * 2) / worldW, (MAP_H - PAD * 2) / worldH)
    const offsetX = (MAP_W - worldW * scale) / 2 - minX * scale
    const offsetY = (MAP_H - worldH * scale) / 2 - minY * scale
    return { scale, offsetX, offsetY, viewLeft, viewTop, viewW: viewRight - viewLeft, viewH: viewBottom - viewTop }
  }, [artboards, pan, zoom, stageSize])

  if (!open) {
    return <button
      type="button"
      className="ui-float-pill ui-minimap-toggle"
      aria-label="展开画布小地图"
      title="展开画布小地图"
      onClick={onToggle}
    >
      <MapIcon size={14} aria-hidden="true" />
      <span>小地图</span>
    </button>
  }

  const jumpFromPointer = (event: React.PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const px = event.clientX - rect.left
    const py = event.clientY - rect.top
    const worldX = (px - bounds.offsetX) / bounds.scale
    const worldY = (py - bounds.offsetY) / bounds.scale
    onNavigate(worldX, worldY)
  }

  return <div className="ui-minimap-card" role="region" aria-label="画布小地图">
    <div className="ui-minimap-head">
      <span><MapIcon size={12} aria-hidden="true" /> 画布小地图</span>
      <button type="button" aria-label="收起画布小地图" title="收起小地图" onClick={onToggle}>
        <X size={12} aria-hidden="true" />
      </button>
    </div>
    <svg
      width={MAP_W}
      height={MAP_H}
      viewBox={`0 0 ${MAP_W} ${MAP_H}`}
      className="ui-minimap-svg"
      onPointerDown={event => {
        draggingRef.current = true
        event.currentTarget.setPointerCapture(event.pointerId)
        jumpFromPointer(event)
      }}
      onPointerMove={event => {
        if (draggingRef.current) jumpFromPointer(event)
      }}
      onPointerUp={() => { draggingRef.current = false }}
    >
      {artboards.map(board => {
        const selected = board.id === selectedArtboardId
        return <rect
          key={board.id}
          x={board.x * bounds.scale + bounds.offsetX}
          y={board.y * bounds.scale + bounds.offsetY}
          width={Math.max(4, board.width * bounds.scale)}
          height={Math.max(4, board.height * bounds.scale)}
          rx="1.5"
          fill={selected ? '#d8efe2' : '#ffffff'}
          stroke={selected ? '#286b4e' : '#96a89d'}
          strokeWidth={selected ? 1.5 : 1}
        />
      })}
      <rect
        x={bounds.viewLeft * bounds.scale + bounds.offsetX}
        y={bounds.viewTop * bounds.scale + bounds.offsetY}
        width={Math.max(8, bounds.viewW * bounds.scale)}
        height={Math.max(8, bounds.viewH * bounds.scale)}
        rx="2"
        fill="rgba(40, 107, 78, 0.12)"
        stroke="#286b4e"
        strokeWidth="1.5"
      />
    </svg>
  </div>
}
