import * as React from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  CheckCircle2,
  Component,
  Copy,
  Crosshair,
  ExternalLink,
  Eye,
  EyeOff,
  Frame,
  Hand,
  HelpCircle,
  History,
  Image as ImageIcon,
  Layers,
  LoaderCircle,
  LogOut,
  Maximize2,
  MousePointer2,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Shapes,
  Sparkles,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type {
  UiArtboard,
  UiAsset,
  UiColorTokenName,
  UiDesignCandidate,
  UiDesignDocument,
  UiDesignJobSlot,
  UiDesignNode,
  UiDocumentSnapshot,
  UiFontScaleName,
  UiNodeLayout,
  UiNodeStyle,
  UiRadiusTokenName,
  UiRefineConflictStrategy,
  UiShadowLevel,
  UiStyle,
  UiStyleRef,
} from '../../../shared/ui-design'
import { useNavigation } from '../../app/navigation'
import { FilterSelect } from '../../components/FilterSelect'
import type { ModelOption } from '../../components/ModelPicker'
import { useAuth } from '../auth/auth-session'
import { AiGenerateModal } from './AiGenerateModal'
import { uiDesignApi, UiDesignApiError } from './api'
import { CanvasArtboard } from './CanvasArtboard'
import { CanvasMinimap } from './CanvasMinimap'
import { ExportMenu } from './ExportMenu'
import { exportArtboardElementToPng } from './export-png'
import {
  cloneArtboardWithFreshIds,
  cloneNodeWithFreshIds,
  colorTokenLabels,
  createNodeId,
  findNodeLocation,
  findNodeParentInfo,
  fontScaleLabels,
  insertChildNode,
  orderSiblingNodeIds,
  previewRefinedRegionOnArtboard,
  radiusTokenLabels,
  removeNodeInList,
  reorderNodeInList,
  resolveAssetVersion,
  resolveStyleVersion,
  svgToDataUrl,
  updateNodeInList,
} from './node-utils'
import { RefineRegionModal } from './RefineRegionModal'

interface DesignCanvasEditorProps {
  document: UiDesignDocument
  documents: UiDesignDocument[]
  styles: UiStyle[]
  assets: UiAsset[]
  models: ModelOption[]
  defaultModelId: string
  connected: boolean
  notice: string
  error: string
  pendingAssetCount: number
  onClearNotice: () => void
  onClearError: () => void
  onChangeView: (view: 'documents' | 'styles' | 'assets') => void
  onSelectDocument: (id: string) => void
  onDocumentUpdated: (doc: UiDesignDocument) => void
  onError: (message: string) => void
  onNotice: (message: string) => void
}

interface DraftState {
  title: string
  description: string
  styleRef: UiStyleRef
  artboards: UiArtboard[]
}

const colorTokenOptions = [
  { value: '', label: '未指定（透明 / 继承）' },
  ...(Object.keys(colorTokenLabels) as UiColorTokenName[]).map(key => ({ value: key, label: colorTokenLabels[key] })),
]
const radiusTokenOptions = [
  { value: '', label: '默认' },
  ...(Object.keys(radiusTokenLabels) as UiRadiusTokenName[]).map(key => ({ value: key, label: radiusTokenLabels[key] })),
]
const fontScaleOptions = [
  { value: '', label: '继承正文' },
  ...(Object.keys(fontScaleLabels) as UiFontScaleName[]).map(key => ({ value: key, label: fontScaleLabels[key] })),
]

export function DesignCanvasEditor({
  document: doc,
  documents,
  styles,
  assets,
  models,
  defaultModelId,
  connected,
  notice,
  error,
  pendingAssetCount,
  onClearNotice,
  onClearError,
  onChangeView,
  onSelectDocument,
  onDocumentUpdated,
  onError,
  onNotice,
}: DesignCanvasEditorProps) {
  const { auth, logout } = useAuth()
  const navigate = useNavigation()
  const [searchParams] = useSearchParams()
  const appliedDeepLinkRef = React.useRef('')
  const [draft, setDraft] = React.useState<DraftState>(() => ({
    title: doc.title,
    description: doc.description,
    styleRef: doc.styleRef,
    artboards: structuredClone(doc.artboards),
  }))
  const [past, setPast] = React.useState<DraftState[]>([])
  const [future, setFuture] = React.useState<DraftState[]>([])
  const [dirty, setDirty] = React.useState(false)
  const [saving, setSaving] = React.useState(false)

  const [leftTab, setLeftTab] = React.useState<'artboards' | 'layers' | 'assets'>('layers')
  const [inspectorTab, setInspectorTab] = React.useState<'design' | 'snapshots'>('design')
  const [mobilePane, setMobilePane] = React.useState<'canvas' | 'layers' | 'inspector'>('canvas')
  const [assetSearch, setAssetSearch] = React.useState('')
  const [assetKind, setAssetKind] = React.useState('all')

  const [leftOpen, setLeftOpen] = React.useState(true)
  const [rightOpen, setRightOpen] = React.useState(true)
  const [leftWidth, setLeftWidth] = React.useState(224)
  const [rightWidth, setRightWidth] = React.useState(260)
  const savedPanelsRef = React.useRef({ left: true, right: true })

  const [selectedArtboardId, setSelectedArtboardId] = React.useState<string | undefined>(() => doc.artboards[0]?.id)
  const [selectedNodeIds, setSelectedNodeIds] = React.useState<string[]>([])
  const selectedNodeId = selectedNodeIds.length === 1 ? selectedNodeIds[0] : undefined
  const setSelectedNodeId = React.useCallback((id?: string) => {
    setSelectedNodeIds(id ? [id] : [])
  }, [])

  const [toolMode, setToolMode] = React.useState<'select' | 'hand'>('select')
  const [spacePanning, setSpacePanning] = React.useState(false)
  const [zoom, setZoom] = React.useState(0.75)
  const [pan, setPan] = React.useState({ x: 32, y: 32 })
  const [smoothViewport, setSmoothViewport] = React.useState(false)
  const [stageSize, setStageSize] = React.useState({ width: 900, height: 680 })
  const [minimapOpen, setMinimapOpen] = React.useState(() => typeof window === 'undefined' ? true : window.innerWidth >= 1100)
  const [shortcutsOpen, setShortcutsOpen] = React.useState(false)

  const [aiModalOpen, setAiModalOpen] = React.useState(false)
  const [refineModalOpen, setRefineModalOpen] = React.useState(false)
  const [refineBaseCandidate, setRefineBaseCandidate] = React.useState<UiDesignCandidate | undefined>(undefined)
  const [refineViewMode, setRefineViewMode] = React.useState<'candidate' | 'original'>('candidate')
  const [refineConflict, setRefineConflict] = React.useState<{ candidateId: string; code: string; message: string } | null>(null)
  const [previewCandidateId, setPreviewCandidateId] = React.useState<string | undefined>(undefined)
  const [dismissedLiveJobId, setDismissedLiveJobId] = React.useState<string | undefined>(undefined)
  const [retryingSlotId, setRetryingSlotId] = React.useState<string | undefined>(undefined)
  const [viewingSnapshotId, setViewingSnapshotId] = React.useState<string | undefined>(undefined)
  const [snapshotLabel, setSnapshotLabel] = React.useState('')

  const stageRef = React.useRef<HTMLDivElement>(null)
  const shortcutsRef = React.useRef<HTMLDivElement>(null)
  const artboardElements = React.useRef(new Map<string, HTMLDivElement>())
  const fittedDocRef = React.useRef<string>('')
  const autoFittedBatchJobRef = React.useRef<string>('')
  const keepHistoryOnNextSyncRef = React.useRef(false)
  const seenRefineCandRef = React.useRef<string>('')
  const zoomPanRef = React.useRef({ zoom, pan })
  zoomPanRef.current = { zoom, pan }

  const dragRef = React.useRef<{
    kind: 'pan' | 'artboard' | 'free-node'
    startX: number
    startY: number
    originX: number
    originY: number
    artboardId?: string
    nodeId?: string
    recorded?: boolean
  } | null>(null)

  const focusMode = !leftOpen && !rightOpen
  const effectiveHand = toolMode === 'hand' || spacePanning

  const toggleFocusMode = React.useCallback(() => {
    if (leftOpen || rightOpen) {
      savedPanelsRef.current = { left: leftOpen, right: rightOpen }
      setLeftOpen(false)
      setRightOpen(false)
    } else {
      setLeftOpen(savedPanelsRef.current.left || !savedPanelsRef.current.right)
      setRightOpen(savedPanelsRef.current.right || !savedPanelsRef.current.left)
    }
  }, [leftOpen, rightOpen])

  // Observe live canvas stage dimensions for accurate auto-fit and minimap
  React.useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const sync = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({ width: Math.round(rect.width), height: Math.round(rect.height) })
      }
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const applyViewport = React.useCallback((nextZoom: number, nextPan: { x: number; y: number }, animate = false) => {
    const clampedZoom = Math.max(0.2, Math.min(2.5, Math.round(nextZoom * 1000) / 1000))
    setSmoothViewport(animate)
    setZoom(clampedZoom)
    setPan({ x: Math.round(nextPan.x), y: Math.round(nextPan.y) })
    if (animate) {
      window.setTimeout(() => setSmoothViewport(false), 240)
    }
  }, [])

  const fitBounds = React.useCallback((boards: readonly { x: number; y: number; width: number; height: number }[], animate = false) => {
    const el = stageRef.current
    const sw = el?.clientWidth || stageSize.width
    const sh = el?.clientHeight || stageSize.height
    if (!boards.length || sw < 60 || sh < 60) return
    const minX = Math.min(...boards.map(b => b.x))
    const minY = Math.min(...boards.map(b => b.y - 32))
    const maxX = Math.max(...boards.map(b => b.x + b.width))
    const maxY = Math.max(...boards.map(b => b.y + b.height))
    const bw = Math.max(200, maxX - minX)
    const bh = Math.max(200, maxY - minY)
    const padX = Math.min(64, Math.max(24, sw * 0.06))
    const padTop = 72
    const padBottom = 86
    const availW = Math.max(120, sw - padX * 2)
    const availH = Math.max(120, sh - padTop - padBottom)
    const nextZoom = Math.max(0.22, Math.min(1, Math.min(availW / bw, availH / bh)))
    const worldCenterX = (minX + maxX) / 2
    const worldCenterY = (minY + maxY) / 2
    const screenCenterX = sw / 2
    const screenCenterY = padTop + availH / 2
    applyViewport(nextZoom, {
      x: screenCenterX - worldCenterX * nextZoom,
      y: screenCenterY - worldCenterY * nextZoom,
    }, animate)
  }, [stageSize.width, stageSize.height, applyViewport])

  const focusArtboard = React.useCallback((board: UiArtboard, animate = true) => {
    fitBounds([board], animate)
  }, [fitBounds])

  // Apply deep-link focus when opened from Online PRD (?artboard=...&nodes=...)
  React.useEffect(() => {
    const targetBoardId = searchParams.get('artboard')
    const rawNodes = searchParams.get('nodes') ?? ''
    const key = `${doc.id}:${targetBoardId ?? ''}:${rawNodes}`
    if (!targetBoardId || appliedDeepLinkRef.current === key) return
    const targetBoard = doc.artboards.find(board => board.id === targetBoardId)
    if (!targetBoard) return
    appliedDeepLinkRef.current = key
    setSelectedArtboardId(targetBoard.id)
    const validNodes = rawNodes
      .split(',')
      .map(id => id.trim())
      .filter(id => id && findNodeLocation([targetBoard], id))
    if (validNodes.length > 0) setSelectedNodeIds(validNodes)
    window.requestAnimationFrame(() => focusArtboard(targetBoard, true))
  }, [doc.id, doc.artboards, searchParams, focusArtboard])

  const docIdRef = React.useRef(doc.id)
  React.useEffect(() => {
    if (docIdRef.current !== doc.id || !dirty) {
      const switched = docIdRef.current !== doc.id
      docIdRef.current = doc.id
      setDraft({
        title: doc.title,
        description: doc.description,
        styleRef: doc.styleRef,
        artboards: structuredClone(doc.artboards),
      })
      if (!dirty) {
        if (keepHistoryOnNextSyncRef.current) {
          keepHistoryOnNextSyncRef.current = false
        } else {
          setPast([])
          setFuture([])
        }
      }
      setSelectedArtboardId(prev => doc.artboards.some(b => b.id === prev) ? prev : doc.artboards[0]?.id)
      if (switched) {
        setSelectedNodeIds([])
        setViewingSnapshotId(undefined)
        fittedDocRef.current = ''
        autoFittedBatchJobRef.current = ''
        setPreviewCandidateId(undefined)
        setDismissedLiveJobId(undefined)
        setRefineConflict(null)
        setRefineModalOpen(false)
        setRefineBaseCandidate(undefined)
      }
    }
  }, [doc.id, doc.version, doc.title, doc.description, doc.styleRef, doc.artboards, dirty])

  const pendingCandidates = doc.candidates.filter(c => c.status === 'pending')
  const pendingRefineCandidates = pendingCandidates.filter(c => c.mode === 'refine-node' && !c.inProgress && Boolean(c.refinedNodes?.length))
  const activeRefineCandidate = pendingRefineCandidates[0]
  const readyCandidates = pendingCandidates.filter(c => c.mode !== 'refine-node' && !c.inProgress && c.artboards.length > 0)
  const runningJob = doc.jobs.find(j => j.status === 'running')
  const runningRefineJob = runningJob?.strategy === 'refine-node' ? runningJob : undefined
  const runningCandidate = runningJob?.candidateId
    ? pendingCandidates.find(c => c.id === runningJob.candidateId && c.mode !== 'refine-node')
    : undefined
  const autoLiveCandidateId = runningJob?.strategy === 'multi-batch'
    && runningJob.slots?.length
    && runningCandidate
    && !dirty
    && !viewingSnapshotId
    && dismissedLiveJobId !== runningJob.id
    ? runningCandidate.id
    : undefined
  const effectivePreviewCandidateId = previewCandidateId ?? autoLiveCandidateId
  const activeCandidate: UiDesignCandidate | undefined = effectivePreviewCandidateId
    ? pendingCandidates.find(c => c.id === effectivePreviewCandidateId && c.mode !== 'refine-node')
    : undefined
  const activeCandidateJob = activeCandidate
    ? doc.jobs.find(j => j.id === activeCandidate.jobId)
    : undefined
  const activeSkeletonSlots: UiDesignJobSlot[] = activeCandidate && activeCandidateJob?.slots
    ? activeCandidateJob.slots.filter(slot => slot.status !== 'completed')
    : []
  const activeSnapshot: UiDocumentSnapshot | undefined = viewingSnapshotId
    ? doc.snapshots.find(s => s.snapshotId === viewingSnapshotId)
    : undefined

  // Switch inline comparison automatically to 'candidate' whenever a new local refinement candidate arrives
  React.useEffect(() => {
    if (!activeRefineCandidate) {
      seenRefineCandRef.current = ''
      setRefineConflict(null)
      return
    }
    if (seenRefineCandRef.current !== activeRefineCandidate.id) {
      seenRefineCandRef.current = activeRefineCandidate.id
      setRefineViewMode('candidate')
      setRefineConflict(null)
    }
  }, [activeRefineCandidate])

  // Auto-fit canvas once when a multi-page batch reveals its planned skeleton slots
  React.useEffect(() => {
    if (!runningJob || !autoLiveCandidateId || !runningJob.slots?.length) return
    if (autoFittedBatchJobRef.current === runningJob.id) return
    autoFittedBatchJobRef.current = runningJob.id
    const slotsToFit = runningJob.slots
    window.requestAnimationFrame(() => fitBounds(slotsToFit, true))
  }, [runningJob, autoLiveCandidateId, fitBounds])

  const inlineRefinePreviewActive = Boolean(!activeCandidate && !activeSnapshot && activeRefineCandidate && refineViewMode === 'candidate')
  const inlinePreviewResult = React.useMemo(() => {
    if (!inlineRefinePreviewActive || !activeRefineCandidate?.refinedNodes?.length) {
      return { artboards: draft.artboards, highlightBoardId: undefined as string | undefined, highlightNodeIds: [] as string[] }
    }
    let highlightNodeIds: string[] = []
    const targetIds = activeRefineCandidate.targetNodeIds?.length
      ? activeRefineCandidate.targetNodeIds
      : (activeRefineCandidate.targetNodeId ? [activeRefineCandidate.targetNodeId] : [])
    const nextArtboards = draft.artboards.map(board => {
      if (board.id !== activeRefineCandidate.targetArtboardId) return board
      const previewed = previewRefinedRegionOnArtboard(
        board,
        targetIds,
        activeRefineCandidate.targetParentNodeId,
        activeRefineCandidate.refinedNodes!,
      )
      highlightNodeIds = previewed.highlightNodeIds
      return previewed.artboard
    })
    return { artboards: nextArtboards, highlightBoardId: activeRefineCandidate.targetArtboardId, highlightNodeIds }
  }, [inlineRefinePreviewActive, activeRefineCandidate, draft.artboards])

  const displayedArtboards = activeCandidate
    ? activeCandidate.artboards
    : activeSnapshot
      ? activeSnapshot.artboards
      : inlinePreviewResult.artboards
  const displayedStyleRef = activeCandidate
    ? activeCandidate.styleRef
    : activeSnapshot
      ? activeSnapshot.styleRef
      : draft.styleRef
  const isReadOnlyCanvas = Boolean(activeCandidate || activeSnapshot || inlineRefinePreviewActive)

  const { style: activeStyle, version: activeStyleVersion, tokens } = resolveStyleVersion(styles, displayedStyleRef)

  // Auto-fit canvas viewport on first open of each document
  React.useEffect(() => {
    if (stageSize.width < 120 || !displayedArtboards.length) return
    if (fittedDocRef.current !== doc.id) {
      fittedDocRef.current = doc.id
      fitBounds(displayedArtboards, false)
    }
  }, [doc.id, stageSize.width, displayedArtboards, fitBounds])

  // Cursor-centered Ctrl/Cmd+Wheel zoom + natural Wheel/Trackpad pan
  React.useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const { zoom: curZoom, pan: curPan } = zoomPanRef.current
      if (event.ctrlKey || event.metaKey) {
        const rect = el.getBoundingClientRect()
        const mx = event.clientX - rect.left
        const my = event.clientY - rect.top
        const factor = Math.exp(-event.deltaY * 0.0022)
        const nextZoom = Math.max(0.2, Math.min(2.5, Math.round(curZoom * factor * 1000) / 1000))
        const wx = (mx - curPan.x) / curZoom
        const wy = (my - curPan.y) / curZoom
        setSmoothViewport(false)
        setZoom(nextZoom)
        setPan({ x: Math.round(mx - wx * nextZoom), y: Math.round(my - wy * nextZoom) })
      } else {
        setSmoothViewport(false)
        setPan({ x: Math.round(curPan.x - event.deltaX), y: Math.round(curPan.y - event.deltaY) })
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // Outside-click & Escape dismissal for shortcuts popover
  React.useEffect(() => {
    if (!shortcutsOpen) return
    const onDown = (event: PointerEvent) => {
      if (!shortcutsRef.current?.contains(event.target as Node)) setShortcutsOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setShortcutsOpen(false)
      }
    }
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [shortcutsOpen])

  // Panel resize via drag on divider
  const startPanelResize = (side: 'left' | 'right', event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const startX = event.clientX
    const startW = side === 'left' ? leftWidth : rightWidth
    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX
      if (side === 'left') setLeftWidth(Math.max(180, Math.min(380, Math.round(startW + dx))))
      else setRightWidth(Math.max(220, Math.min(420, Math.round(startW - dx))))
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const commitDraft = React.useCallback((updater: (prev: DraftState) => DraftState, recordHistory = true) => {
    setDraft(prev => {
      const next = updater(prev)
      if (recordHistory) {
        setPast(history => [...history.slice(-39), structuredClone(prev)])
        setFuture([])
      }
      return next
    })
    setDirty(true)
  }, [])

  const undo = React.useCallback(() => {
    setPast(prevPast => {
      if (!prevPast.length) return prevPast
      const previous = prevPast[prevPast.length - 1]
      setFuture(prevFuture => [structuredClone(draft), ...prevFuture.slice(0, 39)])
      setDraft(previous)
      setDirty(true)
      return prevPast.slice(0, -1)
    })
  }, [draft])

  const redo = React.useCallback(() => {
    setFuture(prevFuture => {
      if (!prevFuture.length) return prevFuture
      const next = prevFuture[0]
      setPast(prevPast => [...prevPast.slice(-39), structuredClone(draft)])
      setDraft(next)
      setDirty(true)
      return prevFuture.slice(1)
    })
  }, [draft])

  // Keyboard shortcuts: Space pan, V/H tools, Shift+1/2 fit/focus, Ctrl+\ focus mode, Undo/Redo, Delete, Arrow nudge
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing = target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)
      if ((event.ctrlKey || event.metaKey) && event.key === '\\') {
        event.preventDefault()
        toggleFocusMode()
        return
      }
      if (typing) return
      if (event.code === 'Space' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault()
        if (!event.repeat) setSpacePanning(true)
        return
      }
      if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.key.toLowerCase() === 'v') {
          setToolMode('select')
          return
        }
        if (event.key.toLowerCase() === 'h') {
          setToolMode('hand')
          return
        }
        if (event.shiftKey && (event.code === 'Digit1' || event.key === '!')) {
          event.preventDefault()
          fitBounds(displayedArtboards, true)
          return
        }
        if (event.shiftKey && (event.code === 'Digit2' || event.key === '@')) {
          event.preventDefault()
          const targetBoard = displayedArtboards.find(b => b.id === selectedArtboardId) ?? displayedArtboards[0]
          if (targetBoard) focusArtboard(targetBoard, true)
          return
        }
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        redo()
        return
      }
      if (isReadOnlyCanvas) return
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedNodeId && selectedArtboardId) {
        event.preventDefault()
        commitDraft(prev => ({
          ...prev,
          artboards: prev.artboards.map(board => board.id === selectedArtboardId ? { ...board, children: removeNodeInList(board.children, selectedNodeId) } : board),
        }))
        setSelectedNodeId(undefined)
        return
      }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key) && selectedArtboardId) {
        const step = event.shiftKey ? 16 : 8
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
        if (!selectedNodeId) {
          event.preventDefault()
          commitDraft(prev => ({
            ...prev,
            artboards: prev.artboards.map(board => board.id === selectedArtboardId ? { ...board, x: board.x + dx, y: board.y + dy } : board),
          }))
        } else {
          const found = findNodeLocation(draft.artboards, selectedNodeId)
          if (found && found.artboard.layout.direction === 'free') {
            event.preventDefault()
            commitDraft(prev => ({
              ...prev,
              artboards: prev.artboards.map(board => board.id === found.artboard.id
                ? {
                  ...board,
                  children: updateNodeInList(board.children, selectedNodeId, node => ({
                    ...node,
                    style: { ...(node.style ?? {}), x: (node.style?.x ?? 0) + dx, y: (node.style?.y ?? 0) + dy },
                  })),
                }
                : board),
            }))
          }
        }
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpacePanning(false)
    }
    const onBlur = () => setSpacePanning(false)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [undo, redo, toggleFocusMode, fitBounds, focusArtboard, displayedArtboards, isReadOnlyCanvas, selectedArtboardId, selectedNodeId, setSelectedNodeId, draft.artboards, commitDraft])

  const handleSaveDraft = async (): Promise<UiDesignDocument | undefined> => {
    setSaving(true)
    try {
      const updated = await uiDesignApi.updateDocumentDraft(doc.id, {
        version: doc.version,
        title: draft.title,
        description: draft.description,
        styleId: draft.styleRef.styleId,
        styleVersionId: draft.styleRef.styleVersionId,
        artboards: draft.artboards,
      })
      setDirty(false)
      onDocumentUpdated(updated)
      onNotice(`已保存草稿（版本 #${updated.version}）`)
      return updated
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : '保存草稿失败')
      return undefined
    } finally {
      setSaving(false)
    }
  }

  const handleCreateSnapshot = async () => {
    setSaving(true)
    try {
      let currentDoc = doc
      if (dirty) {
        const saved = await handleSaveDraft()
        if (!saved) return
        currentDoc = saved
      }
      const nextNum = (currentDoc.snapshots.at(-1)?.versionNumber ?? 0) + 1
      const updated = await uiDesignApi.createSnapshot(currentDoc.id, currentDoc.version, snapshotLabel.trim() || `冻结版本 v${nextNum}`)
      setSnapshotLabel('')
      onDocumentUpdated(updated)
      onNotice(`已保存不可变版本快照 v${nextNum}`)
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : '保存快照失败')
    } finally {
      setSaving(false)
    }
  }

  const handleConfirmSnapshot = async (snapshotId: string) => {
    setSaving(true)
    try {
      const updated = await uiDesignApi.confirmSnapshot(doc.id, snapshotId, doc.version)
      onDocumentUpdated(updated)
      onNotice('已人工确认该设计版本，可导出设计包或交付规范')
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : '确认设计版本失败')
    } finally {
      setSaving(false)
    }
  }

  const handleAiGenerateSubmit = async (payload: {
    prompt: string
    mode: 'new-artboard' | 'regenerate-artboard'
    targetArtboardId?: string
    styleId: string
    styleVersionId: string
    modelId: string
    requiredAssets: { assetId: string; versionId: string; kind: UiAsset['kind'] }[]
    referenceAssets: { assetId: string; versionId: string; kind: UiAsset['kind'] }[]
  }) => {
    setSaving(true)
    try {
      let currentDoc = doc
      if (dirty) {
        const saved = await handleSaveDraft()
        if (!saved) return
        currentDoc = saved
      }
      const updated = await uiDesignApi.startDesignGeneration(currentDoc.id, {
        version: currentDoc.version,
        ...payload,
      })
      setDismissedLiveJobId(undefined)
      onDocumentUpdated(updated)
      setAiModalOpen(false)
      const startedJob = updated.jobs[0]
      onNotice(startedJob?.strategy === 'multi-batch'
        ? '已检测到多页面需求，后台将自动拆分为多个并行会话并逐页渲染到画布'
        : '已提交 AI 设计生成任务，你可以继续编辑当前草稿，完成后将以独立候选呈现')
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : '提交 AI 设计生成失败')
    } finally {
      setSaving(false)
    }
  }

  const handleRetrySlot = async (jobId: string, slotId: string, slotName: string) => {
    setRetryingSlotId(slotId)
    try {
      const updated = await uiDesignApi.retryDocumentJobSlot(doc.id, jobId, slotId)
      setDismissedLiveJobId(undefined)
      onDocumentUpdated(updated)
      onNotice(`已重新发起「${slotName}」的独立生成任务`)
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : `重试「${slotName}」失败`)
    } finally {
      setRetryingSlotId(undefined)
    }
  }

  const handleResolveCandidate = async (candidateId: string, action: 'adopt' | 'discard') => {
    setSaving(true)
    try {
      let currentDoc = doc
      if (dirty && action === 'adopt') {
        const saved = await handleSaveDraft()
        if (!saved) return
        currentDoc = saved
      }
      const wasPreviewing = Boolean(effectivePreviewCandidateId === candidateId)
      const updated = await uiDesignApi.resolveCandidate(currentDoc.id, candidateId, { version: currentDoc.version, action })
      setPreviewCandidateId(undefined)
      if (action === 'adopt') {
        setDirty(false)
        window.requestAnimationFrame(() => fitBounds(updated.artboards, true))
      } else if (wasPreviewing) {
        window.requestAnimationFrame(() => fitBounds(draft.artboards, true))
      }
      onDocumentUpdated(updated)
      onNotice(action === 'adopt' ? '已采纳候选画板到当前设计稿，可继续自由编辑' : '已丢弃该候选设计稿')
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : '处理候选设计稿失败')
    } finally {
      setSaving(false)
    }
  }

  const ensureArtboardVisible = React.useCallback((board: UiArtboard | undefined) => {
    if (!board) return
    const el = stageRef.current
    const sw = el?.clientWidth || stageSize.width
    const sh = el?.clientHeight || stageSize.height
    if (sw < 60 || sh < 60) return
    const { zoom: curZoom, pan: curPan } = zoomPanRef.current
    const screenLeft = board.x * curZoom + curPan.x
    const screenTop = board.y * curZoom + curPan.y
    const screenRight = (board.x + board.width) * curZoom + curPan.x
    const screenBottom = (board.y + board.height) * curZoom + curPan.y
    const visible = screenRight > 40 && screenLeft < sw - 40 && screenBottom > 40 && screenTop < sh - 40
    if (!visible) focusArtboard(board, true)
  }, [stageSize.width, stageSize.height, focusArtboard])

  const handleSelectNode = React.useCallback((artboardId: string, nodeId: string, additive = false) => {
    const board = displayedArtboards.find(b => b.id === artboardId)
    if (!additive || selectedArtboardId !== artboardId || selectedNodeIds.length === 0) {
      setSelectedArtboardId(artboardId)
      setSelectedNodeIds([nodeId])
      ensureArtboardVisible(board)
      return
    }
    if (selectedNodeIds.includes(nodeId)) {
      if (selectedNodeIds.length > 1) {
        setSelectedNodeIds(prev => prev.filter(id => id !== nodeId))
      }
      return
    }
    if (!board) {
      setSelectedArtboardId(artboardId)
      setSelectedNodeIds([nodeId])
      return
    }
    const firstInfo = findNodeParentInfo(board, selectedNodeIds[0])
    const nextInfo = findNodeParentInfo(board, nodeId)
    if (firstInfo && nextInfo && firstInfo.parentId === nextInfo.parentId) {
      setSelectedNodeIds(orderSiblingNodeIds(board, [...selectedNodeIds, nodeId]))
      ensureArtboardVisible(board)
    } else {
      setSelectedNodeIds([nodeId])
      ensureArtboardVisible(board)
      onNotice('多选局部优化仅支持同一容器下的同级节点，已切换为当前节点')
    }
  }, [selectedArtboardId, selectedNodeIds, displayedArtboards, ensureArtboardVisible, onNotice])

  const openRefineForCurrentSelection = React.useCallback((baseCand?: UiDesignCandidate) => {
    if (baseCand) {
      setRefineBaseCandidate(baseCand)
      if (baseCand.targetArtboardId) setSelectedArtboardId(baseCand.targetArtboardId)
      if (baseCand.targetNodeIds?.length) setSelectedNodeIds(baseCand.targetNodeIds)
      else if (baseCand.targetNodeId) setSelectedNodeIds([baseCand.targetNodeId])
    } else {
      setRefineBaseCandidate(undefined)
    }
    setRefineModalOpen(true)
  }, [])

  const handleRefineRegionSubmit = async (payload: {
    prompt: string
    modelId: string
    requiredAssets: { assetId: string; versionId: string; kind: UiAsset['kind'] }[]
    referenceAssets: { assetId: string; versionId: string; kind: UiAsset['kind'] }[]
    baseCandidateId?: string
  }) => {
    const targetBoardId = refineBaseCandidate?.targetArtboardId ?? selectedArtboardId ?? draft.artboards[0]?.id
    const targetIds = refineBaseCandidate?.targetNodeIds?.length
      ? refineBaseCandidate.targetNodeIds
      : selectedNodeIds
    if (!targetBoardId || !targetIds.length) {
      onError('请先在画布或图层中选中要优化的节点')
      return
    }
    setSaving(true)
    try {
      let currentDoc = doc
      if (dirty) {
        const saved = await handleSaveDraft()
        if (!saved) return
        currentDoc = saved
      }
      const updated = await uiDesignApi.startDesignGeneration(currentDoc.id, {
        version: currentDoc.version,
        mode: 'refine-node',
        targetArtboardId: targetBoardId,
        targetNodeIds: targetIds,
        styleId: draft.styleRef.styleId,
        styleVersionId: draft.styleRef.styleVersionId,
        ...payload,
      })
      onDocumentUpdated(updated)
      setRefineModalOpen(false)
      setRefineBaseCandidate(undefined)
      onNotice(payload.baseCandidateId
        ? '已提交新一轮局部微调，生成完成将自动替换上一轮候选'
        : '已提交 AI 局部区域优化，你可以继续编辑画板其他区域')
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : '提交局部区域优化失败')
    } finally {
      setSaving(false)
    }
  }

  const handleResolveRefineCandidate = async (
    candidate: UiDesignCandidate,
    action: 'adopt' | 'discard',
    conflictStrategy: UiRefineConflictStrategy = 'strict',
  ) => {
    setSaving(true)
    try {
      let currentDoc = doc
      const preAdoptDraft = structuredClone(draft)
      if (dirty && action === 'adopt') {
        const saved = await handleSaveDraft()
        if (!saved) return
        currentDoc = saved
      }
      const updated = await uiDesignApi.resolveCandidate(currentDoc.id, candidate.id, {
        version: currentDoc.version,
        action,
        conflictStrategy,
      })
      setRefineConflict(null)
      if (action === 'adopt') {
        keepHistoryOnNextSyncRef.current = true
        setPast(history => [...history.slice(-39), preAdoptDraft])
        setFuture([])
        setDirty(false)
        setDraft({
          title: updated.title,
          description: updated.description,
          styleRef: updated.styleRef,
          artboards: structuredClone(updated.artboards),
        })
      }
      onDocumentUpdated(updated)
      onNotice(action === 'adopt' ? '已将局部优化结果应用到画布（按 Ctrl+Z 可撤销）' : '已丢弃局部优化候选')
    } catch (caught) {
      if (caught instanceof UiDesignApiError && caught.status === 409 && (caught.code === 'TARGET_MODIFIED' || caught.code === 'TARGET_MISSING')) {
        setRefineConflict({ candidateId: candidate.id, code: caught.code, message: caught.message })
      } else {
        onError(caught instanceof Error ? caught.message : '处理局部优化候选失败')
      }
    } finally {
      setSaving(false)
    }
  }

  const handleExportPng = async () => {
    const targetId = selectedArtboardId ?? displayedArtboards[0]?.id
    if (!targetId) {
      onError('当前没有可导出的画板')
      return
    }
    const element = artboardElements.current.get(targetId)
    const board = displayedArtboards.find(b => b.id === targetId)
    if (!element || !board) {
      onError('请先切换到画布视图再导出 PNG')
      return
    }
    try {
      await exportArtboardElementToPng(element, `${draft.title}-${board.name}.png`, zoom)
      onNotice(`已导出画板「${board.name}」为 2x PNG`)
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : '导出 PNG 失败')
    }
  }

  // Pointer drag handling for pan, artboard move, and free-node move
  const handleStagePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button === 1 || effectiveHand) {
      event.preventDefault()
      setSmoothViewport(false)
      dragRef.current = { kind: 'pan', startX: event.clientX, startY: event.clientY, originX: pan.x, originY: pan.y }
      ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    }
  }

  const handleStagePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (drag.kind === 'pan') {
      setPan({ x: Math.round(drag.originX + dx), y: Math.round(drag.originY + dy) })
    } else if (drag.kind === 'artboard' && drag.artboardId) {
      const nx = Math.round(drag.originX + dx / zoom)
      const ny = Math.round(drag.originY + dy / zoom)
      const record = !drag.recorded && (Math.abs(dx) > 1 || Math.abs(dy) > 1)
      if (record) drag.recorded = true
      commitDraft(prev => ({
        ...prev,
        artboards: prev.artboards.map(b => b.id === drag.artboardId ? { ...b, x: nx, y: ny } : b),
      }), record)
    } else if (drag.kind === 'free-node' && drag.artboardId && drag.nodeId) {
      const nx = Math.round(drag.originX + dx / zoom)
      const ny = Math.round(drag.originY + dy / zoom)
      const record = !drag.recorded && (Math.abs(dx) > 1 || Math.abs(dy) > 1)
      if (record) drag.recorded = true
      commitDraft(prev => ({
        ...prev,
        artboards: prev.artboards.map(b => b.id === drag.artboardId
          ? { ...b, children: updateNodeInList(b.children, drag.nodeId!, n => ({ ...n, style: { ...(n.style ?? {}), x: nx, y: ny } })) }
          : b),
      }), record)
    }
  }

  const handleStagePointerUp = () => {
    dragRef.current = null
  }

  const addArtboard = (preset: 'desktop' | 'tablet' | 'mobile') => {
    const dims = preset === 'desktop' ? { w: 1200, h: 760, label: '桌面画板' } : preset === 'tablet' ? { w: 834, h: 900, label: '平板画板' } : { w: 390, h: 844, label: '移动画板' }
    const maxRight = draft.artboards.reduce((acc, b) => Math.max(acc, b.x + b.width + 80), 80)
    const nextBoard: UiArtboard = {
      id: createNodeId('board'),
      name: `${dims.label} ${draft.artboards.length + 1}`,
      x: maxRight,
      y: 80,
      width: dims.w,
      height: dims.h,
      devicePreset: preset,
      backgroundToken: 'background',
      layout: { direction: 'vertical', gap: 16, padding: { top: 24, right: 24, bottom: 24, left: 24 } },
      children: [
        { id: createNodeId('txt'), type: 'text', name: '标题', text: `${dims.label} ${draft.artboards.length + 1}`, style: { fontSizeToken: 'xl', fontWeight: 700, textToken: 'ink' } },
      ],
    }
    commitDraft(prev => ({ ...prev, artboards: [...prev.artboards, nextBoard] }))
    setSelectedArtboardId(nextBoard.id)
    setSelectedNodeId(undefined)
    window.requestAnimationFrame(() => focusArtboard(nextBoard, true))
  }

  const addBasicNode = (kind: 'frame' | 'text' | 'image') => {
    const targetBoard = draft.artboards.find(b => b.id === selectedArtboardId) ?? draft.artboards[0]
    if (!targetBoard) return
    const selectedLoc = selectedNodeId ? findNodeLocation(draft.artboards, selectedNodeId) : undefined
    const parentId = selectedLoc?.artboard.id === targetBoard.id && selectedLoc.node.type === 'frame' ? selectedLoc.node.id : undefined

    const newNode: UiDesignNode = kind === 'frame'
      ? {
        id: createNodeId('frame'),
        type: 'frame',
        name: '卡片容器',
        layout: { direction: 'vertical', gap: 10, padding: { top: 16, right: 16, bottom: 16, left: 16 } },
        style: { width: 'fill', height: 'hug', backgroundToken: 'surface', borderToken: 'border', borderWidth: 1, radiusToken: 'md' },
        children: [{ id: createNodeId('txt'), type: 'text', name: '容器标题', text: '新建区块标题', style: { fontSizeToken: 'md', fontWeight: 600, textToken: 'ink' } }],
      }
      : kind === 'text'
        ? {
          id: createNodeId('txt'),
          type: 'text',
          name: '文本节点',
          text: '双击右侧属性栏编辑文案',
          style: { fontSizeToken: 'md', textToken: 'ink' },
        }
        : {
          id: createNodeId('img'),
          type: 'image',
          name: '图片区域',
          style: { width: 240, height: 140, radiusToken: 'md', borderToken: 'border', borderWidth: 1 },
        }

    commitDraft(prev => ({
      ...prev,
      artboards: prev.artboards.map(b => b.id === targetBoard.id ? insertChildNode(b, parentId, newNode) : b),
    }))
    setSelectedArtboardId(targetBoard.id)
    setSelectedNodeId(newNode.id)
  }

  const insertAssetIntoCanvas = (assetId: string, versionId: string, targetBoardId?: string, parentNodeId?: string) => {
    const { asset, version } = resolveAssetVersion(assets, assetId, versionId)
    if (!asset || !version) return
    const boardId = targetBoardId ?? selectedArtboardId ?? draft.artboards[0]?.id
    if (!boardId) return
    const selectedLoc = !parentNodeId && selectedNodeId ? findNodeLocation(draft.artboards, selectedNodeId) : undefined
    const resolvedParent = parentNodeId ?? (selectedLoc?.artboard.id === boardId && selectedLoc.node.type === 'frame' ? selectedLoc.node.id : undefined)

    const newNode: UiDesignNode = asset.kind === 'component'
      ? {
        id: createNodeId('cmp'),
        type: 'component-instance',
        name: asset.name,
        assetRef: { assetId: asset.id, versionId: version.versionId, kind: 'component' },
        variant: version.component?.variants[0]?.name,
        style: { width: version.component?.root.style?.width ?? version.component?.defaultWidth ?? 220 },
      }
      : asset.kind === 'image'
        ? {
          id: createNodeId('img'),
          type: 'image',
          name: asset.name,
          assetRef: { assetId: asset.id, versionId: version.versionId, kind: 'image' },
          style: { width: 240, height: 150, radiusToken: 'md' },
        }
        : {
          id: createNodeId('ico'),
          type: 'icon',
          name: asset.name,
          assetRef: { assetId: asset.id, versionId: version.versionId, kind: asset.kind },
          style: { width: asset.kind === 'logo' ? 32 : 20, height: asset.kind === 'logo' ? 32 : 20, textToken: 'primary' },
        }

    commitDraft(prev => ({
      ...prev,
      artboards: prev.artboards.map(b => b.id === boardId ? insertChildNode(b, resolvedParent, newNode) : b),
    }))
    setSelectedArtboardId(boardId)
    setSelectedNodeId(newNode.id)
    onNotice(`已插入「${asset.name}」v${version.versionNumber} 到画布`)
  }

  const selectedArtboard = displayedArtboards.find(b => b.id === selectedArtboardId) ?? displayedArtboards[0]
  const selectedLocation = selectedNodeId ? findNodeLocation(displayedArtboards, selectedNodeId) : undefined
  const selectedNode = selectedLocation?.node
  const selectedMultiNodes = React.useMemo(() => {
    if (!selectedArtboard || selectedNodeIds.length === 0) return []
    return selectedNodeIds
      .map(id => findNodeLocation([selectedArtboard], id)?.node)
      .filter((node): node is UiDesignNode => Boolean(node))
  }, [selectedArtboard, selectedNodeIds])

  const updateSelectedArtboard = (updater: (board: UiArtboard) => UiArtboard) => {
    if (!selectedArtboard || isReadOnlyCanvas) return
    commitDraft(prev => ({
      ...prev,
      artboards: prev.artboards.map(b => b.id === selectedArtboard.id ? updater(b) : b),
    }))
  }

  const updateSelectedNode = (updater: (node: UiDesignNode) => UiDesignNode) => {
    if (!selectedNode || !selectedLocation || isReadOnlyCanvas) return
    commitDraft(prev => ({
      ...prev,
      artboards: prev.artboards.map(b => b.id === selectedLocation.artboard.id ? { ...b, children: updateNodeInList(b.children, selectedNode.id, updater) } : b),
    }))
  }

  const renderLayerItems = (nodes: readonly UiDesignNode[], artboardId: string, depth = 0): React.ReactNode => nodes.map(node => {
    const active = selectedArtboardId === artboardId && selectedNodeIds.includes(node.id)
    const IconComp = node.type === 'frame' ? Frame : node.type === 'text' ? Type : node.type === 'component-instance' ? Component : node.type === 'image' ? ImageIcon : Square
    return <React.Fragment key={node.id}>
      <div className={`ui-layer-row${active ? ' is-selected' : ''}`} style={{ paddingLeft: `${10 + depth * 14}px` }}>
        <button
          type="button"
          className="ui-layer-select"
          title="点击选中；按住 Shift 或 Ctrl 点击可多选同级节点"
          onClick={event => handleSelectNode(artboardId, node.id, event.shiftKey || event.ctrlKey || event.metaKey)}
        >
          <IconComp size={13} aria-hidden="true" />
          <span>{node.name}</span>
        </button>
        {!isReadOnlyCanvas && (
          <div className="ui-layer-actions">
            <button type="button" aria-label={`上移图层 ${node.name}`} title="上移" onClick={() => commitDraft(prev => ({ ...prev, artboards: prev.artboards.map(b => b.id === artboardId ? { ...b, children: reorderNodeInList(b.children, node.id, -1) } : b) }))}>
              <ArrowUp size={12} aria-hidden="true" />
            </button>
            <button type="button" aria-label={`下移图层 ${node.name}`} title="下移" onClick={() => commitDraft(prev => ({ ...prev, artboards: prev.artboards.map(b => b.id === artboardId ? { ...b, children: reorderNodeInList(b.children, node.id, 1) } : b) }))}>
              <ArrowDown size={12} aria-hidden="true" />
            </button>
            <button type="button" aria-label={node.visible === false ? `显示图层 ${node.name}` : `隐藏图层 ${node.name}`} title={node.visible === false ? '显示' : '隐藏'} onClick={() => commitDraft(prev => ({ ...prev, artboards: prev.artboards.map(b => b.id === artboardId ? { ...b, children: updateNodeInList(b.children, node.id, n => ({ ...n, visible: n.visible === false })) } : b) }))}>
              {node.visible === false ? <EyeOff size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
            </button>
          </div>
        )}
      </div>
      {node.children?.length ? renderLayerItems(node.children, artboardId, depth + 1) : null}
    </React.Fragment>
  })

  const filteredAssets = assets.filter(a => {
    if (a.status !== 'active' || !a.versions.length) return false
    if (assetKind !== 'all' && a.kind !== assetKind) return false
    if (assetSearch.trim() && !a.name.toLowerCase().includes(assetSearch.trim().toLowerCase())) return false
    return true
  })

  const resolvedSelectedAsset = selectedNode?.assetRef
    ? resolveAssetVersion(assets, selectedNode.assetRef.assetId, selectedNode.assetRef.versionId)
    : undefined

  const handleLogout = async () => {
    try { await logout() }
    catch (caught) { onError(caught instanceof Error ? caught.message : '退出失败') }
  }

  return <div className="ui-editor-root is-immersive" data-mobile-pane={mobilePane} data-focus-mode={focusMode || undefined}>
    {/* Unified Single-Row 48px Figma-style Editor Topbar */}
    <header className="ui-editor-topbar" role="banner">
      <div className="ui-topbar-section ui-topbar-left">
        <button type="button" className="ui-topbar-btn" onClick={() => onChangeView('documents')} title="返回全部设计稿">
          <ArrowLeft size={14} aria-hidden="true" />
          <span>设计稿</span>
        </button>
        <input
          type="text"
          className="ui-doc-title-input"
          aria-label="设计稿名称"
          value={draft.title}
          disabled={isReadOnlyCanvas}
          onChange={e => commitDraft(prev => ({ ...prev, title: e.target.value }))}
        />
        {dirty && <span className="ui-dirty-pill" role="status">未保存</span>}
        {documents.length > 1 && (
          <FilterSelect
            label="快捷切换设计稿"
            className="ui-doc-switcher"
            value={doc.id}
            options={documents.map(item => ({ value: item.id, label: `${item.title} (${item.artboards.length} 屏)` }))}
            onChange={id => { if (id !== doc.id) onSelectDocument(id) }}
          />
        )}
        <div className="ui-topbar-subnav" role="navigation" aria-label="工作室库切换">
          <button type="button" className="ui-topbar-btn" onClick={() => onChangeView('styles')}>
            <Palette size={13} aria-hidden="true" />
            <span>风格库</span>
          </button>
          <button type="button" className="ui-topbar-btn" onClick={() => onChangeView('assets')}>
            <Shapes size={13} aria-hidden="true" />
            <span>资产库{pendingAssetCount > 0 ? ` +${pendingAssetCount}` : ''}</span>
          </button>
        </div>
      </div>

      {activeStyle && activeStyleVersion && (
        <button
          type="button"
          className="ui-style-pill ui-style-pill-btn"
          title="点击在右侧检查器切换风格版本"
          onClick={() => {
            setSelectedNodeId(undefined)
            setInspectorTab('design')
            setRightOpen(true)
            setMobilePane('inspector')
          }}
        >
          风格：{activeStyle.name} v{activeStyleVersion.versionNumber}
        </button>
      )}

      <div className="ui-topbar-section ui-topbar-right">
        <button type="button" className="primary-button ui-topbar-primary" disabled={saving || Boolean(runningJob)} onClick={() => setAiModalOpen(true)}>
          {runningJob ? <LoaderCircle className="spin" size={14} aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}
          <span>{runningJob ? 'AI 生成中…' : 'AI 生成设计稿'}</span>
        </button>
        <button type="button" className="ui-topbar-btn" disabled={saving || isReadOnlyCanvas} onClick={() => void handleSaveDraft()}>
          <Save size={14} aria-hidden="true" />
          <span>保存草稿</span>
        </button>
        <ExportMenu
          jsonUrl={uiDesignApi.exportUrl(doc.id, 'json', activeSnapshot?.snapshotId)}
          markdownUrl={uiDesignApi.exportUrl(doc.id, 'markdown', activeSnapshot?.snapshotId)}
          onExportPng={() => void handleExportPng()}
        />
        <button
          type="button"
          className={`ui-topbar-btn ui-topbar-focus-btn${focusMode ? ' is-active' : ''}`}
          aria-pressed={focusMode}
          aria-label={focusMode ? '退出专注画布' : '专注画布'}
          title="专注画布 / 隐藏面板 (Ctrl+\)"
          onClick={toggleFocusMode}
        >
          <Maximize2 size={14} aria-hidden="true" />
          <span className="ui-topbar-hide-md">{focusMode ? '恢复面板' : '专注画布'}</span>
        </button>
        <span className="ui-topbar-status-dot" data-online={connected || undefined} title={connected ? '本地服务已连接' : '连接中断'} aria-hidden="true" />
        {auth?.authenticated && (
          <button type="button" className="ui-topbar-btn ui-topbar-auth" onClick={() => void handleLogout()} title="退出 GitHub 登录">
            <span>{auth.login || 'GitHub'}</span>
            <LogOut size={13} aria-hidden="true" />
          </button>
        )}
      </div>
    </header>

    {/* Mobile / Narrow-screen Pane Switcher */}
    <div className="ui-mobile-pane-tabs" role="tablist" aria-label="编辑器视图切换">
      <button type="button" role="tab" aria-selected={mobilePane === 'canvas'} onClick={() => setMobilePane('canvas')}>画布预览</button>
      <button type="button" role="tab" aria-selected={mobilePane === 'layers'} onClick={() => setMobilePane('layers')}>画板与资产</button>
      <button type="button" role="tab" aria-selected={mobilePane === 'inspector'} onClick={() => setMobilePane('inspector')}>属性检查</button>
    </div>

    {/* Full-Bleed Figma-Style Workspace */}
    <div className="ui-editor-workspace">
      {/* Resizable & Collapsible Left Panel */}
      <aside
        className={`ui-left-panel${leftOpen ? '' : ' is-collapsed'}`}
        style={{ width: `${leftWidth}px` }}
        aria-label="画板图层与资产面板"
      >
        <div className="ui-panel-header-bar">
          <div className="ui-panel-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={leftTab === 'artboards'} onClick={() => setLeftTab('artboards')}>画板 ({displayedArtboards.length})</button>
            <button type="button" role="tab" aria-selected={leftTab === 'layers'} onClick={() => setLeftTab('layers')}>图层</button>
            <button type="button" role="tab" aria-selected={leftTab === 'assets'} onClick={() => setLeftTab('assets')}>资产</button>
          </div>
          <button
            type="button"
            className="ui-panel-collapse-btn"
            aria-label="收起左侧面板"
            title="收起左侧面板"
            onClick={() => setLeftOpen(false)}
          >
            <PanelLeftClose size={14} aria-hidden="true" />
          </button>
        </div>

        {leftTab === 'artboards' && (
          <div className="ui-panel-scroll">
            {!isReadOnlyCanvas && (
              <div className="ui-quick-add-row">
                <button type="button" className="ui-mini-btn" onClick={() => addArtboard('desktop')}><Plus size={12} aria-hidden="true" /> 桌面</button>
                <button type="button" className="ui-mini-btn" onClick={() => addArtboard('tablet')}><Plus size={12} aria-hidden="true" /> 平板</button>
                <button type="button" className="ui-mini-btn" onClick={() => addArtboard('mobile')}><Plus size={12} aria-hidden="true" /> 移动</button>
              </div>
            )}
            {displayedArtboards.map(board => (
              <div key={board.id} className={`ui-layer-row${selectedArtboardId === board.id && !selectedNodeId ? ' is-selected' : ''}`}>
                <button
                  type="button"
                  className="ui-layer-select"
                  onClick={() => {
                    setSelectedArtboardId(board.id)
                    setSelectedNodeId(undefined)
                    focusArtboard(board, true)
                  }}
                >
                  <Layers size={13} aria-hidden="true" />
                  <span>{board.name}</span>
                  <small>{board.width}×{board.height}</small>
                </button>
                {!isReadOnlyCanvas && (
                  <div className="ui-layer-actions">
                    <button type="button" aria-label={`复制画板 ${board.name}`} title="复制画板" onClick={() => {
                      const copy = cloneArtboardWithFreshIds(board)
                      commitDraft(prev => ({ ...prev, artboards: [...prev.artboards, copy] }))
                      setSelectedArtboardId(copy.id)
                      setSelectedNodeId(undefined)
                      window.requestAnimationFrame(() => focusArtboard(copy, true))
                    }}><Copy size={12} aria-hidden="true" /></button>
                    {displayedArtboards.length > 1 && (
                      <button type="button" aria-label={`删除画板 ${board.name}`} title="删除画板" onClick={() => {
                        commitDraft(prev => ({ ...prev, artboards: prev.artboards.filter(b => b.id !== board.id) }))
                        setSelectedArtboardId(displayedArtboards.find(b => b.id !== board.id)?.id)
                        setSelectedNodeId(undefined)
                      }}><Trash2 size={12} aria-hidden="true" /></button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {leftTab === 'layers' && (
          <div className="ui-panel-scroll">
            {!isReadOnlyCanvas && (
              <div className="ui-quick-add-row">
                <button type="button" className="ui-mini-btn" onClick={() => addBasicNode('frame')}><Frame size={12} aria-hidden="true" /> 容器</button>
                <button type="button" className="ui-mini-btn" onClick={() => addBasicNode('text')}><Type size={12} aria-hidden="true" /> 文本</button>
                <button type="button" className="ui-mini-btn" onClick={() => addBasicNode('image')}><ImageIcon size={12} aria-hidden="true" /> 图片</button>
              </div>
            )}
            {selectedArtboard ? (
              <>
                <div className="ui-layer-section-head">{selectedArtboard.name}</div>
                {renderLayerItems(selectedArtboard.children, selectedArtboard.id)}
              </>
            ) : <p className="ui-empty-hint">请先选择画板</p>}
          </div>
        )}

        {leftTab === 'assets' && (
          <div className="ui-panel-scroll">
            <div className="ui-left-asset-filters">
              <div className="ui-search-field">
                <Search size={13} aria-hidden="true" />
                <input type="search" aria-label="筛选画布资产" value={assetSearch} placeholder="搜索资产…" onChange={e => setAssetSearch(e.target.value)} />
              </div>
              <FilterSelect
                label="画布资产类型"
                value={assetKind}
                options={[
                  { value: 'all', label: '全部' },
                  { value: 'component', label: '组件' },
                  { value: 'icon', label: '图标' },
                  { value: 'logo', label: 'Logo' },
                  { value: 'image', label: '图片' },
                ]}
                onChange={setAssetKind}
              />
            </div>
            <div className="ui-left-asset-list">
              {filteredAssets.map(asset => {
                const latest = asset.versions.at(-1)!
                return <div
                  key={asset.id}
                  className="ui-left-asset-item"
                  draggable={!isReadOnlyCanvas}
                  onDragStart={event => {
                    event.dataTransfer.setData('application/x-codeflow-asset', JSON.stringify({ assetId: asset.id, versionId: latest.versionId }))
                  }}
                >
                  <div className="ui-left-asset-icon" aria-hidden="true">
                    {latest.svg ? <img src={svgToDataUrl(latest.svg, tokens.colors.primary)} alt="" /> : latest.imageFile ? <img src={uiDesignApi.fileUrl(latest.imageFile.fileId)} alt="" /> : <Component size={16} />}
                  </div>
                  <div className="ui-left-asset-info">
                    <strong>{asset.name}</strong>
                    <small>v{latest.versionNumber} · {asset.kind}</small>
                  </div>
                  {!isReadOnlyCanvas && (
                    <button type="button" className="ui-mini-btn" onClick={() => insertAssetIntoCanvas(asset.id, latest.versionId)}>
                      插入
                    </button>
                  )}
                </div>
              })}
            </div>
          </div>
        )}
      </aside>

      {leftOpen && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整左侧面板宽度"
          aria-valuenow={leftWidth}
          aria-valuemin={180}
          aria-valuemax={380}
          tabIndex={0}
          className="ui-resize-handle"
          onPointerDown={e => startPanelResize('left', e)}
          onKeyDown={e => {
            if (e.key === 'ArrowLeft') setLeftWidth(w => Math.max(180, w - 16))
            if (e.key === 'ArrowRight') setLeftWidth(w => Math.min(380, w + 16))
          }}
        />
      )}

      {/* Center Full-Bleed Canvas Stage */}
      <div
        ref={stageRef}
        className={`ui-canvas-stage${effectiveHand ? ' is-hand' : ''}`}
        tabIndex={0}
        aria-label="设计画布（支持缩放、平移与方向键微调）"
        onClick={() => setSelectedNodeId(undefined)}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
      >
        {/* Floating Panel Restore Buttons */}
        {!leftOpen && (
          <button
            type="button"
            className="ui-float-pill ui-restore-left"
            aria-label="展开左侧面板"
            title="展开画板与图层面板"
            onClick={e => { e.stopPropagation(); setLeftOpen(true) }}
          >
            <PanelLeftOpen size={14} aria-hidden="true" />
            <span>图层</span>
          </button>
        )}
        {!rightOpen && (
          <button
            type="button"
            className="ui-float-pill ui-restore-right"
            aria-label="展开属性面板"
            title="展开右侧属性面板"
            onClick={e => { e.stopPropagation(); setRightOpen(true) }}
          >
            <PanelRightOpen size={14} aria-hidden="true" />
            <span>属性</span>
          </button>
        )}

        {/* Top-Center Floating Toasts & Decision Strips (zero layout shift!) */}
        <div className="ui-canvas-top-stack" onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
          {error && (
            <div className="ui-floating-toast is-error" role="alert">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{error}</span>
              <button type="button" aria-label="关闭错误提示" onClick={onClearError}><X size={13} aria-hidden="true" /></button>
            </div>
          )}
          {notice && (
            <div className="ui-floating-toast is-notice" role="status">
              <CheckCircle2 size={14} aria-hidden="true" />
              <span>{notice}</span>
              <button type="button" aria-label="关闭通知" onClick={onClearNotice}><X size={13} aria-hidden="true" /></button>
            </div>
          )}
          {runningJob && (
            <div className="ui-floating-strip is-running" role="status" aria-live="polite">
              <div className="ui-batch-strip-copy">
                <div className="ui-batch-strip-head">
                  <LoaderCircle className="spin" size={14} aria-hidden="true" />
                  {runningJob.strategy === 'refine-node' ? (
                    <span>
                      <strong>AI 正在局部优化选中区域</strong>（{runningJob.prompt.slice(0, 46)}），其余区域可照常编辑
                    </span>
                  ) : runningJob.strategy === 'multi-batch' && runningJob.slots?.length ? (() => {
                    const total = runningJob.slots.length
                    const done = runningJob.slots.filter(s => s.status === 'completed').length
                    const activeCount = runningJob.slots.filter(s => s.status === 'running').length
                    const failedCount = runningJob.slots.filter(s => s.status === 'failed').length
                    return <span>
                      <strong>多会话并行生成中</strong>：已完成 {done}/{total} 页
                      {activeCount > 0 ? ` · ${activeCount} 页并行绘制中` : ''}
                      {failedCount > 0 ? ` · ${failedCount} 页失败` : ''}
                    </span>
                  })() : runningJob.strategy === 'multi-batch' ? (
                    <span><strong>AI 正在拆分多页结构并规划共享布局</strong>（{runningJob.prompt.slice(0, 40)}）…</span>
                  ) : (
                    <span>AI 正在生成候选设计稿（{runningJob.prompt.slice(0, 46)}），可继续编辑当前草稿</span>
                  )}
                </div>
                {runningJob.slots && runningJob.slots.length > 0 && (
                  <div className="ui-slot-chip-row" aria-label="子页面生成进度">
                    {runningJob.slots.map(slot => (
                      <span key={slot.slotId} className={`ui-slot-chip is-${slot.status}`} title={slot.error || slot.description || slot.name}>
                        {slot.status === 'completed'
                          ? <CheckCircle2 size={11} aria-hidden="true" />
                          : slot.status === 'failed'
                            ? <AlertTriangle size={11} aria-hidden="true" />
                            : slot.status === 'running'
                              ? <LoaderCircle className="spin" size={11} aria-hidden="true" />
                              : <Square size={10} aria-hidden="true" />}
                        <span>{slot.name}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="ui-candidate-banner-actions">
                {runningCandidate && (
                  <button
                    type="button"
                    className={`ui-mini-btn${effectivePreviewCandidateId === runningCandidate.id ? ' is-accent' : ''}`}
                    onClick={() => {
                      if (effectivePreviewCandidateId === runningCandidate.id) {
                        setDismissedLiveJobId(runningJob.id)
                        setPreviewCandidateId(undefined)
                        window.requestAnimationFrame(() => fitBounds(draft.artboards, true))
                      } else {
                        setDismissedLiveJobId(undefined)
                        setPreviewCandidateId(runningCandidate.id)
                        const targets = runningJob.slots?.length ? runningJob.slots : runningCandidate.artboards
                        window.requestAnimationFrame(() => fitBounds(targets, true))
                      }
                    }}
                  >
                    {effectivePreviewCandidateId === runningCandidate.id ? '切回编辑草稿' : '查看实时画布进度'}
                  </button>
                )}
                <button
                  type="button"
                  className="ui-mini-btn"
                  onClick={() => {
                    const keepCandId = effectivePreviewCandidateId === runningCandidate?.id ? runningCandidate?.id : undefined
                    void uiDesignApi.cancelDocumentJob(doc.id, runningJob.id).then(updated => {
                      if (keepCandId && updated.candidates.some(c => c.id === keepCandId && c.status === 'pending')) {
                        setPreviewCandidateId(keepCandId)
                      }
                      onDocumentUpdated(updated)
                    }).catch(e => onError(e.message))
                  }}
                >
                  取消生成
                </button>
              </div>
            </div>
          )}
          {activeRefineCandidate && (
            <div className="ui-floating-strip is-refine-candidate" role="region" aria-label="AI 局部优化候选待确认">
              <div className="ui-candidate-banner-copy">
                <strong>
                  <Sparkles size={13} aria-hidden="true" /> 局部优化候选：{activeRefineCandidate.targetNodeLabel || '选中区域'}
                  {(activeRefineCandidate.refinementHistory?.length ?? 1) > 1 ? `（第 ${activeRefineCandidate.refinementHistory!.length} 轮）` : ''}
                </strong>
                <span className="ui-compliance-summary">
                  {activeRefineCandidate.refinementHistory?.at(-1)?.summary
                    ? <span>{activeRefineCandidate.refinementHistory.at(-1)!.summary} · </span>
                    : null}
                  {activeRefineCandidate.compliance.requiredSatisfied
                    ? <><CheckCircle2 size={13} aria-hidden="true" /> 必用资产核对通过</>
                    : <><AlertTriangle size={13} aria-hidden="true" /> {activeRefineCandidate.compliance.missingRequiredAssets.map(m => `${m.name}: ${m.reason}`).join('；')}</>}
                </span>
                {refineConflict && refineConflict.candidateId === activeRefineCandidate.id && (
                  <div className="ui-refine-conflict-box" role="alert">
                    <span><AlertTriangle size={13} aria-hidden="true" /> {refineConflict.message}</span>
                    <div className="ui-candidate-banner-actions">
                      {refineConflict.code === 'TARGET_MODIFIED' && (
                        <button
                          type="button"
                          className="ui-mini-btn is-accent"
                          disabled={saving}
                          onClick={() => void handleResolveRefineCandidate(activeRefineCandidate, 'adopt', 'force-replace')}
                        >
                          覆盖替换原区域
                        </button>
                      )}
                      <button
                        type="button"
                        className="ui-mini-btn"
                        disabled={saving}
                        onClick={() => void handleResolveRefineCandidate(activeRefineCandidate, 'adopt', 'insert-as-new')}
                      >
                        作为新节点插入
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <div className="ui-candidate-banner-actions">
                <div className="ui-compare-toggle" role="group" aria-label="原样与候选切换对比">
                  <button
                    type="button"
                    aria-pressed={refineViewMode === 'original'}
                    onClick={() => setRefineViewMode('original')}
                  >
                    对比原样
                  </button>
                  <button
                    type="button"
                    aria-pressed={refineViewMode === 'candidate'}
                    onClick={() => setRefineViewMode('candidate')}
                  >
                    预览候选
                  </button>
                </div>
                <button
                  type="button"
                  className="ui-mini-btn"
                  disabled={saving || Boolean(runningJob)}
                  onClick={() => openRefineForCurrentSelection(activeRefineCandidate)}
                >
                  <Sparkles size={12} aria-hidden="true" />
                  <span>继续微调</span>
                </button>
                <button
                  type="button"
                  className="ui-mini-btn is-accent"
                  disabled={saving || Boolean(runningJob)}
                  onClick={() => void handleResolveRefineCandidate(activeRefineCandidate, 'adopt')}
                >
                  <Check size={13} aria-hidden="true" />
                  <span>应用到画布</span>
                </button>
                <button
                  type="button"
                  className="ui-mini-btn"
                  disabled={saving || Boolean(runningJob)}
                  onClick={() => void handleResolveRefineCandidate(activeRefineCandidate, 'discard')}
                >
                  丢弃
                </button>
              </div>
            </div>
          )}
          {readyCandidates.length > 0 && (
            <div className="ui-floating-strip is-candidate" role="region" aria-label="AI 候选设计稿待审查">
              {(() => {
                const c = (activeCandidate && !activeCandidate.inProgress ? activeCandidate : readyCandidates[0])
                const candJob = doc.jobs.find(j => j.id === c.jobId)
                const failedSlots = candJob?.slots?.filter(s => s.status === 'failed' || s.status === 'cancelled') ?? []
                const previewingThis = previewCandidateId === c.id
                return <>
                  <div className="ui-candidate-banner-copy">
                    <strong>
                      <Sparkles size={13} aria-hidden="true" /> {readyCandidates.length} 份 AI 候选稿待审查（已生成 {c.artboards.length} 页{failedSlots.length > 0 ? `，${failedSlots.length} 页未完成` : ''}）
                    </strong>
                    <span className="ui-compliance-summary">
                      {c.compliance.requiredSatisfied
                        ? <><CheckCircle2 size={13} aria-hidden="true" /> 必用资产核对通过（{c.compliance.usedAssets.length} 个引用）</>
                        : <><AlertTriangle size={13} aria-hidden="true" /> 核对提醒：{c.compliance.missingRequiredAssets.map(m => `${m.name}: ${m.reason}`).join('；')}</>}
                    </span>
                    {failedSlots.length > 0 && candJob && (
                      <div className="ui-slot-chip-row" aria-label="失败页面可单独重试">
                        {failedSlots.map(slot => (
                          <button
                            key={slot.slotId}
                            type="button"
                            className="ui-slot-retry-chip"
                            disabled={Boolean(runningJob) || Boolean(retryingSlotId)}
                            title={slot.error || '点击单独重试此页面'}
                            onClick={() => void handleRetrySlot(candJob.id, slot.slotId, slot.name)}
                          >
                            <RotateCcw size={11} aria-hidden="true" />
                            <span>重试「{slot.name}」</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="ui-candidate-banner-actions">
                    <button
                      type="button"
                      className={`ui-mini-btn${previewingThis ? ' is-accent' : ''}`}
                      onClick={() => {
                        const nextId = previewingThis ? undefined : c.id
                        setPreviewCandidateId(nextId)
                        const boards = nextId
                          ? [...c.artboards, ...(candJob?.slots?.filter(s => s.status !== 'completed') ?? [])]
                          : draft.artboards
                        window.requestAnimationFrame(() => fitBounds(boards, true))
                      }}
                    >
                      {previewingThis ? '切回当前草稿' : '在画布预览候选稿'}
                    </button>
                    <button type="button" className="ui-mini-btn is-accent" disabled={saving || Boolean(runningJob)} onClick={() => void handleResolveCandidate(c.id, 'adopt')}>
                      <Check size={13} aria-hidden="true" />
                      <span>{failedSlots.length > 0 ? `采纳已生成的 ${c.artboards.length} 页` : '采纳到画布'}</span>
                    </button>
                    <button type="button" className="ui-mini-btn" disabled={saving || Boolean(runningJob)} onClick={() => void handleResolveCandidate(c.id, 'discard')}>
                      丢弃
                    </button>
                  </div>
                </>
              })()}
            </div>
          )}
          {activeSnapshot && (
            <div className="ui-floating-strip is-snapshot" role="status">
              <span><History size={14} aria-hidden="true" /> 只读快照「{activeSnapshot.label}」(v{activeSnapshot.versionNumber}){activeSnapshot.confirmedForHandoff ? ' · 已确认' : ''}</span>
              <div className="ui-candidate-banner-actions">
                {!activeSnapshot.confirmedForHandoff && (
                  <button type="button" className="ui-mini-btn is-accent" disabled={saving} onClick={() => void handleConfirmSnapshot(activeSnapshot.snapshotId)}>
                    <Check size={13} aria-hidden="true" />
                    <span>确认用于交付</span>
                  </button>
                )}
                <button type="button" className="ui-mini-btn" onClick={() => setViewingSnapshotId(undefined)}>返回当前草稿</button>
              </div>
            </div>
          )}
        </div>

        {/* World Canvas */}
        <div
          className={`ui-canvas-world${smoothViewport ? ' is-smooth' : ''}`}
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
        >
          {displayedArtboards.map(board => (
            <CanvasArtboard
              key={board.id}
              artboard={board}
              tokens={tokens}
              assets={assets}
              zoom={zoom}
              selectedArtboardId={selectedArtboardId}
              selectedNodeIds={selectedNodeIds}
              refiningNodeIds={runningRefineJob?.targetArtboardId === board.id ? runningRefineJob.targetNodeIds : undefined}
              previewHighlightNodeIds={inlinePreviewResult.highlightBoardId === board.id ? inlinePreviewResult.highlightNodeIds : undefined}
              readOnly={isReadOnlyCanvas}
              canRefine={!runningJob && !activeRefineCandidate}
              artboardRef={el => {
                if (el) artboardElements.current.set(board.id, el)
                else artboardElements.current.delete(board.id)
              }}
              onSelectArtboard={id => { setSelectedArtboardId(id); setSelectedNodeId(undefined) }}
              onSelectNode={handleSelectNode}
              onOpenRefine={() => openRefineForCurrentSelection()}
              onStartDragArtboard={(event, target) => {
                if (effectiveHand || isReadOnlyCanvas) return
                event.stopPropagation()
                setSmoothViewport(false)
                dragRef.current = { kind: 'artboard', startX: event.clientX, startY: event.clientY, originX: target.x, originY: target.y, artboardId: target.id }
              }}
              onStartDragFreeNode={(event, boardId, targetNode) => {
                if (effectiveHand || isReadOnlyCanvas) return
                setSmoothViewport(false)
                dragRef.current = { kind: 'free-node', startX: event.clientX, startY: event.clientY, originX: targetNode.style?.x ?? 0, originY: targetNode.style?.y ?? 0, artboardId: boardId, nodeId: targetNode.id }
              }}
              onDropAsset={(boardId, parentId, assetId, versionId) => insertAssetIntoCanvas(assetId, versionId, boardId, parentId)}
            />
          ))}
          {activeSkeletonSlots.map(slot => (
            <div
              key={slot.slotId}
              className={`ui-skeleton-artboard is-${slot.status}`}
              style={{ left: slot.x, top: slot.y, width: slot.width, height: slot.height }}
              role="region"
              aria-label={`画板占位：${slot.name}`}
              onPointerDown={e => e.stopPropagation()}
            >
              <div className="ui-skeleton-label">
                <strong>{slot.name}</strong>
                <span>{slot.width} × {slot.height}</span>
                <span className={`ui-slot-chip is-${slot.status}`}>
                  {slot.status === 'running'
                    ? <><LoaderCircle className="spin" size={11} aria-hidden="true" /> 正在生成…</>
                    : slot.status === 'queued'
                      ? '排队等待并行会话…'
                      : slot.status === 'failed'
                        ? <><AlertTriangle size={11} aria-hidden="true" /> 生成失败</>
                        : '已取消'}
                </span>
              </div>
              <div className="ui-skeleton-surface">
                {slot.status === 'failed' || slot.status === 'cancelled' ? (
                  <div className="ui-skeleton-failure">
                    <AlertTriangle size={28} aria-hidden="true" />
                    <h4>{slot.name} {slot.status === 'cancelled' ? '已取消生成' : '生成失败'}</h4>
                    <p>{slot.error || '该子页面未能完成生成，可单独重试而不影响其他已生成画板。'}</p>
                    {activeCandidateJob && (
                      <button
                        type="button"
                        className="primary-button"
                        disabled={Boolean(runningJob) || Boolean(retryingSlotId)}
                        onClick={() => void handleRetrySlot(activeCandidateJob.id, slot.slotId, slot.name)}
                      >
                        <RotateCcw size={14} aria-hidden="true" />
                        <span>{retryingSlotId === slot.slotId ? '正在重试…' : '仅重试此页'}</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="ui-skeleton-wireframe" aria-hidden="true">
                    <div className="ui-skel-bar is-header" />
                    <div className="ui-skel-row">
                      <div className="ui-skel-card" />
                      <div className="ui-skel-card" />
                      <div className="ui-skel-card" />
                    </div>
                    <div className="ui-skel-bar is-toolbar" />
                    <div className="ui-skel-table">
                      <div className="ui-skel-line" />
                      <div className="ui-skel-line" />
                      <div className="ui-skel-line" />
                      <div className="ui-skel-line is-short" />
                    </div>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Unified Bottom Floating Bar (Minimap + Tool Dock + Zoom/Shortcuts — never collides at any width) */}
        <div className="ui-canvas-bottom-bar" onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
          <div className="ui-canvas-bottom-left">
            <CanvasMinimap
              artboards={displayedArtboards}
              selectedArtboardId={selectedArtboardId}
              pan={pan}
              zoom={zoom}
              stageSize={stageSize}
              open={minimapOpen}
              onToggle={() => setMinimapOpen(v => !v)}
              onNavigate={(worldX, worldY) => {
                const sw = stageRef.current?.clientWidth || stageSize.width
                const sh = stageRef.current?.clientHeight || stageSize.height
                applyViewport(zoom, { x: sw / 2 - worldX * zoom, y: sh / 2 - worldY * zoom }, false)
              }}
            />
          </div>

          <div
            className="ui-floating-dock"
            role="toolbar"
            aria-label="画布快捷工具栏"
          >
            <button type="button" className={`ui-dock-btn${!effectiveHand ? ' is-active' : ''}`} aria-label="选择工具" title="选择工具 (V)" aria-pressed={!effectiveHand} onClick={() => setToolMode('select')}>
              <MousePointer2 size={15} aria-hidden="true" />
            </button>
            <button type="button" className={`ui-dock-btn${effectiveHand ? ' is-active' : ''}`} aria-label="抓手平移" title="抓手平移 (H / 按住空格拖拽)" aria-pressed={effectiveHand} onClick={() => setToolMode('hand')}>
              <Hand size={15} aria-hidden="true" />
            </button>
            {!isReadOnlyCanvas && (
              <>
                <span className="ui-dock-divider" aria-hidden="true" />
                <button type="button" className="ui-dock-btn" aria-label="新建画板" title="新建桌面画板" onClick={() => addArtboard('desktop')}>
                  <Layers size={15} aria-hidden="true" />
                </button>
                <button type="button" className="ui-dock-btn" aria-label="插入容器" title="插入容器节点" onClick={() => addBasicNode('frame')}>
                  <Frame size={15} aria-hidden="true" />
                </button>
                <button type="button" className="ui-dock-btn" aria-label="插入文本" title="插入文本节点" onClick={() => addBasicNode('text')}>
                  <Type size={15} aria-hidden="true" />
                </button>
                <button type="button" className="ui-dock-btn" aria-label="插入图片" title="插入图片节点" onClick={() => addBasicNode('image')}>
                  <ImageIcon size={15} aria-hidden="true" />
                </button>
              </>
            )}
            <span className="ui-dock-divider" aria-hidden="true" />
            <button type="button" className="ui-dock-btn" aria-label="撤销" title="撤销 (Ctrl+Z)" disabled={!past.length || isReadOnlyCanvas} onClick={undo}>
              <Undo2 size={15} aria-hidden="true" />
            </button>
            <button type="button" className="ui-dock-btn" aria-label="重做" title="重做 (Ctrl+Shift+Z)" disabled={!future.length || isReadOnlyCanvas} onClick={redo}>
              <Redo2 size={15} aria-hidden="true" />
            </button>
          </div>

          <div
            ref={shortcutsRef}
            className="ui-canvas-bottom-right"
          >
            {shortcutsOpen && (
              <div className="ui-shortcuts-popover" role="dialog" aria-label="画布快捷键说明">
                <div className="ui-shortcuts-head">
                  <strong>画布快捷键</strong>
                  <button type="button" aria-label="关闭快捷键说明" onClick={() => setShortcutsOpen(false)}><X size={13} aria-hidden="true" /></button>
                </div>
                <dl>
                  <dt><kbd>Space</kbd> + 拖拽</dt><dd>临时平移画布</dd>
                  <dt><kbd>Ctrl</kbd> + 滚轮</dt><dd>以指针为中心缩放</dd>
                  <dt><kbd>V</kbd> / <kbd>H</kbd></dt><dd>选择 / 抓手工具</dd>
                  <dt><kbd>Shift</kbd> + <kbd>1</kbd></dt><dd>适应全部画板</dd>
                  <dt><kbd>Shift</kbd> + <kbd>2</kbd></dt><dd>聚焦当前画板</dd>
                  <dt><kbd>Ctrl</kbd> + <kbd>\</kbd></dt><dd>专注画布（隐藏面板）</dd>
                  <dt><kbd>Ctrl</kbd> + <kbd>Z</kbd></dt><dd>撤销 / Shift+Z 重做</dd>
                  <dt><kbd>Shift</kbd> + 点击</dt><dd>多选同级节点合并优化</dd>
                <dt><kbd>↑↓←→</kbd></dt><dd>微调画板或自由节点</dd>
                </dl>
              </div>
            )}
            <div className="ui-zoom-pill">
              <button type="button" className="ui-dock-btn" aria-label="缩小画布" title="缩小" onClick={() => applyViewport(zoom - 0.1, pan, false)}>
                <ZoomOut size={14} aria-hidden="true" />
              </button>
              <button type="button" className="ui-zoom-readout-btn" title="点击重置为 100%" onClick={() => applyViewport(1, pan, true)}>
                {Math.round(zoom * 100)}%
              </button>
              <button type="button" className="ui-dock-btn" aria-label="放大画布" title="放大" onClick={() => applyViewport(zoom + 0.1, pan, false)}>
                <ZoomIn size={14} aria-hidden="true" />
              </button>
              <span className="ui-dock-divider" aria-hidden="true" />
              <button type="button" className="ui-dock-btn" aria-label="适应全部画板" title="适应全部画板 (Shift+1)" onClick={() => fitBounds(displayedArtboards, true)}>
                <Maximize2 size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="ui-dock-btn"
                aria-label="聚焦当前画板"
                title="聚焦当前画板 (Shift+2)"
                onClick={() => {
                  const target = displayedArtboards.find(b => b.id === selectedArtboardId) ?? displayedArtboards[0]
                  if (target) focusArtboard(target, true)
                }}
              >
                <Crosshair size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={`ui-dock-btn${shortcutsOpen ? ' is-active' : ''}`}
                aria-label="画布快捷键说明"
                aria-expanded={shortcutsOpen}
                title="快捷键说明"
                onClick={() => setShortcutsOpen(v => !v)}
              >
                <HelpCircle size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {rightOpen && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整右侧属性面板宽度"
          aria-valuenow={rightWidth}
          aria-valuemin={220}
          aria-valuemax={420}
          tabIndex={0}
          className="ui-resize-handle"
          onPointerDown={e => startPanelResize('right', e)}
          onKeyDown={e => {
            if (e.key === 'ArrowLeft') setRightWidth(w => Math.min(420, w + 16))
            if (e.key === 'ArrowRight') setRightWidth(w => Math.max(220, w - 16))
          }}
        />
      )}

      {/* Resizable & Collapsible Right Inspector Pane */}
      <aside
        className={`ui-right-panel${rightOpen ? '' : ' is-collapsed'}`}
        style={{ width: `${rightWidth}px` }}
        aria-label="属性与版本检查器"
      >
        <div className="ui-panel-header-bar">
          {selectedNode || selectedMultiNodes.length > 1 ? (
            <button type="button" className="ui-inspector-back-btn" onClick={() => setSelectedNodeId(undefined)}>
              <ArrowLeft size={13} aria-hidden="true" />
              <span>返回画板属性</span>
            </button>
          ) : (
            <div className="ui-panel-tabs ui-inspector-tabs" role="tablist">
              <button type="button" role="tab" aria-selected={inspectorTab === 'design'} onClick={() => setInspectorTab('design')}>画板与风格</button>
              <button type="button" role="tab" aria-selected={inspectorTab === 'snapshots'} onClick={() => setInspectorTab('snapshots')}>版本 ({doc.snapshots.length})</button>
            </div>
          )}
          <button
            type="button"
            className="ui-panel-collapse-btn"
            aria-label="收起属性面板"
            title="收起属性面板"
            onClick={() => setRightOpen(false)}
          >
            <PanelRightClose size={14} aria-hidden="true" />
          </button>
        </div>
        {selectedMultiNodes.length > 1 ? (
          <div className="ui-inspector-content">
            <div className="ui-inspector-head">
              <div>
                <strong>已多选 {selectedMultiNodes.length} 个同级节点</strong>
                <small>可作为一个局部切片由 AI 统一优化或合并重构</small>
              </div>
            </div>
            {!isReadOnlyCanvas && (
              <button
                type="button"
                className="primary-button ui-compact-btn ui-inspector-refine-cta"
                disabled={saving || Boolean(runningJob)}
                onClick={() => openRefineForCurrentSelection()}
              >
                <Sparkles size={14} aria-hidden="true" />
                <span>AI 合并 / 优化已选区域</span>
              </button>
            )}
            <div className="ui-inspector-group">
              <h4>选中清单（按渲染顺序）</h4>
              <ul className="ui-multi-select-list">
                {selectedMultiNodes.map(node => (
                  <li key={node.id}>
                    <span>{node.name}</span>
                    <small>{node.type}</small>
                  </li>
                ))}
              </ul>
              <p className="ui-muted-note">按住 Shift 或 Ctrl 点击其他同级节点可继续增减选区。</p>
            </div>
          </div>
        ) : selectedNode ? (
          <div className="ui-inspector-content">
            <div className="ui-inspector-head">
              <div>
                <strong>{selectedNode.name}</strong>
                <small>{selectedNode.type}</small>
              </div>
              {!isReadOnlyCanvas && (
                <div className="ui-inspector-quick-btns">
                  <button type="button" className="ui-mini-btn" aria-label="复制节点" title="复制节点" onClick={() => {
                    if (!selectedLocation) return
                    const copy = cloneNodeWithFreshIds(selectedNode)
                    commitDraft(prev => ({
                      ...prev,
                      artboards: prev.artboards.map(b => b.id === selectedLocation.artboard.id ? { ...b, children: [...b.children, copy] } : b),
                    }))
                    setSelectedNodeId(copy.id)
                  }}><Copy size={13} aria-hidden="true" /></button>
                  <button type="button" className="ui-mini-btn is-danger" aria-label="删除节点" title="删除节点" onClick={() => {
                    if (!selectedLocation) return
                    commitDraft(prev => ({
                      ...prev,
                      artboards: prev.artboards.map(b => b.id === selectedLocation.artboard.id ? { ...b, children: removeNodeInList(b.children, selectedNode.id) } : b),
                    }))
                    setSelectedNodeId(undefined)
                  }}><Trash2 size={13} aria-hidden="true" /></button>
                </div>
              )}
            </div>
            {!isReadOnlyCanvas && (
              <button
                type="button"
                className="primary-button ui-compact-btn ui-inspector-refine-cta"
                disabled={saving || Boolean(runningJob)}
                onClick={() => openRefineForCurrentSelection()}
              >
                <Sparkles size={14} aria-hidden="true" />
                <span>AI 优化此局部区域</span>
              </button>
            )}

            <div className="ui-inspector-group">
              <div className="ui-field">
                <label htmlFor="insp-node-name">节点名称</label>
                <input id="insp-node-name" type="text" disabled={isReadOnlyCanvas} value={selectedNode.name} onChange={e => updateSelectedNode(n => ({ ...n, name: e.target.value }))} />
              </div>

              {selectedNode.type === 'text' && (
                <div className="ui-field">
                  <label htmlFor="insp-node-text">文案内容</label>
                  <textarea id="insp-node-text" rows={3} disabled={isReadOnlyCanvas} value={selectedNode.text ?? ''} onChange={e => updateSelectedNode(n => ({ ...n, text: e.target.value }))} />
                </div>
              )}
            </div>

            {/* Pinned Asset & Component Instance Controls */}
            {selectedNode.assetRef && resolvedSelectedAsset?.asset && (
              <div className="ui-inspector-group">
                <h4>引用资产版本</h4>
                <div className="ui-asset-pin-box">
                  <span>{resolvedSelectedAsset.asset.name} · 固定 v{resolvedSelectedAsset.version?.versionNumber ?? '?'}</span>
                  {resolvedSelectedAsset.isOutdated && resolvedSelectedAsset.latestVersion && !isReadOnlyCanvas && (
                    <button
                      type="button"
                      className="ui-mini-btn is-accent"
                      onClick={() => updateSelectedNode(n => ({
                        ...n,
                        assetRef: { ...n.assetRef!, versionId: resolvedSelectedAsset.latestVersion!.versionId },
                      }))}
                    >
                      升级至 v{resolvedSelectedAsset.latestVersion.versionNumber}
                    </button>
                  )}
                </div>

                {selectedNode.type === 'component-instance' && resolvedSelectedAsset.version?.component && (
                  <>
                    <div className="ui-field">
                      <span className="ui-field-caption">组件变体</span>
                      <FilterSelect
                        label="组件变体"
                        value={selectedNode.variant ?? resolvedSelectedAsset.version.component.variants[0]?.name ?? ''}
                        options={resolvedSelectedAsset.version.component.variants.map(v => ({ value: v.name, label: v.label }))}
                        onChange={variant => updateSelectedNode(n => ({ ...n, variant }))}
                      />
                    </div>
                    {resolvedSelectedAsset.version.component.props.map(propDef => {
                      const currentVal = selectedNode.propOverrides?.[propDef.name] ?? propDef.defaultValue
                      return <div key={propDef.name} className="ui-field">
                        <label htmlFor={`prop-${propDef.name}`}>{propDef.label}</label>
                        {propDef.type === 'boolean' ? (
                          <input
                            id={`prop-${propDef.name}`}
                            type="checkbox"
                            disabled={isReadOnlyCanvas}
                            checked={Boolean(currentVal)}
                            onChange={e => updateSelectedNode(n => ({ ...n, propOverrides: { ...(n.propOverrides ?? {}), [propDef.name]: e.target.checked } }))}
                          />
                        ) : propDef.type === 'enum' && propDef.options ? (
                          <FilterSelect
                            label={propDef.label}
                            value={String(currentVal)}
                            options={propDef.options.map(opt => ({ value: opt, label: opt }))}
                            onChange={val => updateSelectedNode(n => ({ ...n, propOverrides: { ...(n.propOverrides ?? {}), [propDef.name]: val } }))}
                          />
                        ) : (
                          <input
                            id={`prop-${propDef.name}`}
                            type="text"
                            disabled={isReadOnlyCanvas}
                            value={String(currentVal)}
                            onChange={e => updateSelectedNode(n => ({ ...n, propOverrides: { ...(n.propOverrides ?? {}), [propDef.name]: e.target.value } }))}
                          />
                        )}
                      </div>
                    })}
                  </>
                )}
              </div>
            )}

            {/* Frame Layout Controls */}
            {selectedNode.type === 'frame' && (
              <div className="ui-inspector-group">
                <h4>容器布局</h4>
                <div className="ui-field">
                  <span className="ui-field-caption">排布方向</span>
                  <FilterSelect
                    label="容器布局方向"
                    value={selectedNode.layout?.direction ?? 'vertical'}
                    options={[
                      { value: 'vertical', label: '纵向 Flex' },
                      { value: 'horizontal', label: '横向 Flex' },
                      { value: 'free', label: '自由坐标' },
                    ]}
                    onChange={dir => updateSelectedNode(n => ({ ...n, layout: { ...(n.layout ?? {}), direction: dir as UiNodeLayout['direction'] } }))}
                  />
                </div>
                <div className="ui-two-col">
                  <div className="ui-field">
                    <label htmlFor="insp-gap">间距 gap</label>
                    <input id="insp-gap" type="number" min={0} max={120} disabled={isReadOnlyCanvas} value={selectedNode.layout?.gap ?? 0} onChange={e => updateSelectedNode(n => ({ ...n, layout: { ...(n.layout ?? {}), gap: Number(e.target.value) || 0 } }))} />
                  </div>
                  <div className="ui-field">
                    <label htmlFor="insp-pad">内边距</label>
                    <input id="insp-pad" type="number" min={0} max={120} disabled={isReadOnlyCanvas} value={selectedNode.layout?.padding?.top ?? 0} onChange={e => {
                      const v = Number(e.target.value) || 0
                      updateSelectedNode(n => ({ ...n, layout: { ...(n.layout ?? {}), padding: { top: v, right: v, bottom: v, left: v } } }))
                    }} />
                  </div>
                </div>
              </div>
            )}

            {/* Node Visual Token Styling */}
            <div className="ui-inspector-group">
              <h4>样式变量与尺寸</h4>
              <div className="ui-two-col">
                <div className="ui-field">
                  <label htmlFor="insp-w">宽 (px/fill/hug)</label>
                  <input
                    id="insp-w"
                    type="text"
                    disabled={isReadOnlyCanvas}
                    value={selectedNode.style?.width ?? ''}
                    placeholder="fill / hug / 240"
                    onChange={e => {
                      const raw = e.target.value.trim()
                      const val: UiNodeStyle['width'] = raw === 'fill' || raw === 'hug' ? raw : /^\d+$/.test(raw) ? Number(raw) : undefined
                      updateSelectedNode(n => ({ ...n, style: { ...(n.style ?? {}), width: val } }))
                    }}
                  />
                </div>
                <div className="ui-field">
                  <label htmlFor="insp-h">高 (px/fill/hug)</label>
                  <input
                    id="insp-h"
                    type="text"
                    disabled={isReadOnlyCanvas}
                    value={selectedNode.style?.height ?? ''}
                    placeholder="hug / 44"
                    onChange={e => {
                      const raw = e.target.value.trim()
                      const val: UiNodeStyle['height'] = raw === 'fill' || raw === 'hug' ? raw : /^\d+$/.test(raw) ? Number(raw) : undefined
                      updateSelectedNode(n => ({ ...n, style: { ...(n.style ?? {}), height: val } }))
                    }}
                  />
                </div>
              </div>

              <div className="ui-field">
                <span className="ui-field-caption">背景色变量</span>
                <FilterSelect
                  label="背景色变量"
                  value={selectedNode.style?.backgroundToken ?? ''}
                  options={colorTokenOptions}
                  onChange={v => updateSelectedNode(n => ({ ...n, style: { ...(n.style ?? {}), backgroundToken: (v || undefined) as UiColorTokenName | undefined } }))}
                />
              </div>
              <div className="ui-field">
                <span className="ui-field-caption">文字 / 图标色变量</span>
                <FilterSelect
                  label="文字色变量"
                  value={selectedNode.style?.textToken ?? ''}
                  options={colorTokenOptions}
                  onChange={v => updateSelectedNode(n => ({ ...n, style: { ...(n.style ?? {}), textToken: (v || undefined) as UiColorTokenName | undefined } }))}
                />
              </div>
              <div className="ui-field">
                <span className="ui-field-caption">边框色变量</span>
                <FilterSelect
                  label="边框色变量"
                  value={selectedNode.style?.borderToken ?? ''}
                  options={colorTokenOptions}
                  onChange={v => updateSelectedNode(n => ({ ...n, style: { ...(n.style ?? {}), borderToken: (v || undefined) as UiColorTokenName | undefined, borderWidth: v ? (n.style?.borderWidth || 1) : 0 } }))}
                />
              </div>
              <div className="ui-two-col">
                <div className="ui-field">
                  <span className="ui-field-caption">圆角变量</span>
                  <FilterSelect
                    label="圆角变量"
                    value={selectedNode.style?.radiusToken ?? ''}
                    options={radiusTokenOptions}
                    onChange={v => updateSelectedNode(n => ({ ...n, style: { ...(n.style ?? {}), radiusToken: (v || undefined) as UiRadiusTokenName | undefined } }))}
                  />
                </div>
                <div className="ui-field">
                  <span className="ui-field-caption">字号变量</span>
                  <FilterSelect
                    label="字号变量"
                    value={selectedNode.style?.fontSizeToken ?? ''}
                    options={fontScaleOptions}
                    onChange={v => updateSelectedNode(n => ({ ...n, style: { ...(n.style ?? {}), fontSizeToken: (v || undefined) as UiFontScaleName | undefined } }))}
                  />
                </div>
              </div>
              <div className="ui-field">
                <span className="ui-field-caption">阴影层级</span>
                <FilterSelect
                  label="阴影层级"
                  value={selectedNode.style?.shadow ?? 'none'}
                  options={[
                    { value: 'none', label: '无阴影' },
                    { value: 'sm', label: '轻阴影 sm' },
                    { value: 'md', label: '浮层阴影 md' },
                  ]}
                  onChange={v => updateSelectedNode(n => ({ ...n, style: { ...(n.style ?? {}), shadow: v as UiShadowLevel } }))}
                />
              </div>
            </div>
          </div>
        ) : inspectorTab === 'design' ? (
          <div className="ui-inspector-content">
            {/* Artboard & Document Settings */}
            {selectedArtboard && (
              <div className="ui-inspector-group">
                <h4>画板属性：{selectedArtboard.name}</h4>
                <div className="ui-field">
                  <label htmlFor="board-name">画板名称</label>
                  <input id="board-name" type="text" disabled={isReadOnlyCanvas} value={selectedArtboard.name} onChange={e => updateSelectedArtboard(b => ({ ...b, name: e.target.value }))} />
                </div>
                <div className="ui-two-col">
                  <div className="ui-field">
                    <label htmlFor="board-x">X 坐标</label>
                    <input id="board-x" type="number" disabled={isReadOnlyCanvas} value={selectedArtboard.x} onChange={e => updateSelectedArtboard(b => ({ ...b, x: Number(e.target.value) || 0 }))} />
                  </div>
                  <div className="ui-field">
                    <label htmlFor="board-y">Y 坐标</label>
                    <input id="board-y" type="number" disabled={isReadOnlyCanvas} value={selectedArtboard.y} onChange={e => updateSelectedArtboard(b => ({ ...b, y: Number(e.target.value) || 0 }))} />
                  </div>
                  <div className="ui-field">
                    <label htmlFor="board-w">宽 (px)</label>
                    <input id="board-w" type="number" min={240} max={3840} disabled={isReadOnlyCanvas} value={selectedArtboard.width} onChange={e => updateSelectedArtboard(b => ({ ...b, width: Math.max(240, Number(e.target.value) || 1200) }))} />
                  </div>
                  <div className="ui-field">
                    <label htmlFor="board-h">高 (px)</label>
                    <input id="board-h" type="number" min={240} max={6000} disabled={isReadOnlyCanvas} value={selectedArtboard.height} onChange={e => updateSelectedArtboard(b => ({ ...b, height: Math.max(240, Number(e.target.value) || 760) }))} />
                  </div>
                </div>
                <div className="ui-field">
                  <span className="ui-field-caption">画板底色变量</span>
                  <FilterSelect
                    label="画板底色"
                    value={selectedArtboard.backgroundToken ?? 'background'}
                    options={(Object.keys(colorTokenLabels) as UiColorTokenName[]).map(key => ({ value: key, label: colorTokenLabels[key] }))}
                    onChange={v => updateSelectedArtboard(b => ({ ...b, backgroundToken: v as UiColorTokenName }))}
                  />
                </div>
              </div>
            )}

            <div className="ui-inspector-group">
              <h4>设计稿绑定风格（仅影响画板）</h4>
              <div className="ui-field">
                <span className="ui-field-caption">风格</span>
                <FilterSelect
                  label="设计稿风格"
                  value={draft.styleRef.styleId}
                  options={styles.map(s => ({ value: s.id, label: `${s.name} (最新 v${s.latestVersionNumber})` }))}
                  onChange={nextStyleId => {
                    const found = styles.find(s => s.id === nextStyleId)
                    if (!found?.versions.length || isReadOnlyCanvas) return
                    commitDraft(prev => ({ ...prev, styleRef: { styleId: found.id, styleVersionId: found.versions.at(-1)!.versionId } }))
                  }}
                />
              </div>
              {activeStyle && (
                <div className="ui-field">
                  <span className="ui-field-caption">风格版本</span>
                  <FilterSelect
                    label="设计稿风格版本"
                    value={draft.styleRef.styleVersionId}
                    options={[...activeStyle.versions].reverse().map(v => ({
                      value: v.versionId,
                      label: `v${v.versionNumber}${v.versionNumber === activeStyle.latestVersionNumber ? ' (最新)' : ''}`,
                      description: v.summary,
                    }))}
                    onChange={versionId => {
                      if (isReadOnlyCanvas) return
                      commitDraft(prev => ({ ...prev, styleRef: { ...prev.styleRef, styleVersionId: versionId } }))
                    }}
                  />
                </div>
              )}
              {doc.requirementLink && (
                <div className="ui-req-link-box">
                  <strong>关联需求：</strong>
                  <a
                    href={`/requirements/${encodeURIComponent(doc.requirementLink.projectId)}?revision=${encodeURIComponent(doc.requirementLink.revisionId)}`}
                    onClick={event => {
                      if (!event.metaKey && !event.ctrlKey && !event.shiftKey) {
                        event.preventDefault()
                        navigate(`/requirements/${encodeURIComponent(doc.requirementLink!.projectId)}?revision=${encodeURIComponent(doc.requirementLink!.revisionId)}`)
                      }
                    }}
                  >
                    <span>{doc.requirementLink.title}</span>
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="ui-inspector-content">
            <div className="ui-inspector-group">
              <h4><History size={14} aria-hidden="true" /> 不可变版本快照 ({doc.snapshots.length})</h4>
              <div className="ui-snapshot-create-row">
                <input
                  type="text"
                  aria-label="版本快照名称"
                  placeholder="如：评审定稿 v1"
                  value={snapshotLabel}
                  onChange={e => setSnapshotLabel(e.target.value)}
                />
                <button type="button" className="ui-mini-btn is-accent" disabled={saving} onClick={() => void handleCreateSnapshot()}>
                  冻结版本
                </button>
              </div>
              <div className="ui-snapshot-list">
                {doc.snapshots.length === 0 && <p className="ui-empty-hint">尚未冻结快照；冻结后可回看并确认交付版本。</p>}
                {[...doc.snapshots].reverse().map(snap => (
                  <div key={snap.snapshotId} className={`ui-snapshot-row${viewingSnapshotId === snap.snapshotId ? ' is-selected' : ''}`}>
                    <button type="button" className="ui-layer-select" onClick={() => setViewingSnapshotId(snap.snapshotId)}>
                      <span>v{snap.versionNumber} · {snap.label}</span>
                      {snap.confirmedForHandoff && <small className="ui-confirmed-tag">已确认</small>}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </aside>
    </div>

    <AiGenerateModal
      open={aiModalOpen}
      busy={saving}
      styles={styles}
      assets={assets}
      artboards={draft.artboards}
      selectedArtboardId={selectedArtboardId}
      defaultStyleId={draft.styleRef.styleId}
      defaultStyleVersionId={draft.styleRef.styleVersionId}
      defaultModelId={doc.modelId || defaultModelId || 'auto'}
      models={models}
      initialPrompt={doc.description}
      onClose={() => setAiModalOpen(false)}
      onSubmit={handleAiGenerateSubmit}
    />

    <RefineRegionModal
      open={refineModalOpen}
      busy={saving}
      artboardName={selectedArtboard?.name ?? '当前画板'}
      targetNodes={refineBaseCandidate?.refinedNodes?.length ? refineBaseCandidate.refinedNodes : selectedMultiNodes}
      baseCandidate={refineBaseCandidate}
      activeStyle={activeStyle}
      assets={assets}
      defaultModelId={doc.modelId || defaultModelId || 'auto'}
      models={models}
      onClose={() => { setRefineModalOpen(false); setRefineBaseCandidate(undefined) }}
      onSubmit={handleRefineRegionSubmit}
    />
  </div>
}
