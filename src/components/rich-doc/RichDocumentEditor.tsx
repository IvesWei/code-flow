import * as React from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import { DragHandle } from '@tiptap/extension-drag-handle-react'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  AlertTriangle,
  Bold,
  Check,
  CheckCircle2,
  CheckSquare,
  Code,
  Code2,
  Columns2,
  Download,
  FilePlus2,
  GripVertical,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  ListTree,
  Loader2,
  Maximize2,
  MessageSquare,
  MessageSquarePlus,
  MessageSquareQuote,
  Minimize2,
  Minus,
  MoreHorizontal,
  Palette,
  Plus,
  Redo2,
  Replace,
  Rows2,
  Save,
  Search,
  Sparkles,
  Strikethrough,
  Table2,
  TableCellsMerge,
  TableCellsSplit,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
  X,
} from 'lucide-react'
import {
  countRichDocumentStats,
  extractRichDocumentOutline,
  type RichDocInlineAiAction,
  type RichDocInlineAiOutput,
  type RichDocOutlineItem,
  type RichDocument,
} from '../../../shared/rich-doc'
import { FilterSelect } from '../FilterSelect'
import { createBaseRichDocExtensions, type BaseRichDocExtensionOptions } from './base-extensions'
import {
  BASE_SLASH_COMMANDS,
  filterSlashCommands,
  type SlashCommandContext,
  type SlashCommandItem,
} from './slash-commands'
import { SlashCommandMenu } from './SlashCommandMenu'

const TEXT_COLORS = [
  { label: '默认墨色', value: '' },
  { label: '品牌森绿', value: '#1f6444' },
  { label: '沉稳深蓝', value: '#1d4ed8' },
  { label: '警示琥珀', value: '#a16207' },
  { label: '强调绯红', value: '#b91c1c' },
  { label: '次要灰', value: '#5c6b63' },
]

const HIGHLIGHT_COLORS = [
  { label: '清除高亮', value: '' },
  { label: '浅黄荧光', value: '#fef08a' },
  { label: '柔绿高亮', value: '#dcfce7' },
  { label: '柔蓝高亮', value: '#dbeafe' },
  { label: '浅粉高亮', value: '#fce7f3' },
]

const HEADING_OPTIONS = [
  { value: 'p', label: '正文' },
  { value: 'h1', label: '标题 1' },
  { value: 'h2', label: '标题 2' },
  { value: 'h3', label: '标题 3' },
]

function formatOutlineLabel(raw: string): string {
  const cleaned = raw
    .replace(/^\s*(?:MOD|FR)-\d+\s+/i, '')
    .replace(/^\s*(?:模块|功能名称)[：:]\s*/u, '')
    .trim()
  return cleaned || raw
}

export interface RichDocumentEditorProps {
  initialDoc: RichDocument
  /** Changing this key syncs external doc updates when editor is clean */
  syncKey?: string
  readOnly?: boolean
  busy?: boolean
  focusedWide?: boolean
  hideChrome?: boolean
  selectedSectionId?: string
  openCommentCount?: number
  containerAriaLabel?: string
  documentAriaLabel?: string
  outlineNavAriaLabel?: string
  saveLabel?: string
  saveAsNewLabel?: string
  sectionLabel?: string
  sectionNodeType?: string
  sectionIdAttr?: string
  sectionDomAttr?: string
  extensionOptions?: BaseRichDocExtensionOptions
  extraSlashCommands?: readonly SlashCommandItem[]
  onToggleWide?: (wide: boolean) => void
  onSelectSection?: (sectionId: string) => void
  onActiveSectionChange?: (sectionId: string) => void
  onReady?: () => void
  onSave?: (doc: RichDocument, mode: 'in-place' | 'new-revision', options?: { silent?: boolean }) => Promise<void>
  onInlineAiRewrite?: (payload: {
    action: RichDocInlineAiAction
    selectedText: string
    instruction: string
    surroundingContext?: string
    sectionId?: string
  }) => Promise<RichDocInlineAiOutput>
  onAddInlineComment?: (payload: {
    quote: string
    body: string
    sectionId?: string
  }) => Promise<string | undefined>
  onOpenCommentThread?: (commentId: string, sectionId?: string) => void
  onExport?: (format: 'docx' | 'md') => void
  renderTopBanner?: () => React.ReactNode
  renderOutlineItemActions?: (item: RichDocOutlineItem) => React.ReactNode
}

export function RichDocumentEditor({
  initialDoc,
  syncKey = '',
  readOnly = false,
  busy = false,
  focusedWide = false,
  hideChrome = false,
  selectedSectionId = '',
  openCommentCount = 0,
  containerAriaLabel = '在线文档',
  documentAriaLabel = '在线文档正文',
  outlineNavAriaLabel = '文档目录',
  saveLabel = '保存在线文档',
  saveAsNewLabel = '另存新修订',
  sectionLabel = '个功能区块',
  sectionNodeType,
  sectionIdAttr = 'sectionId',
  sectionDomAttr,
  extensionOptions,
  extraSlashCommands,
  onToggleWide,
  onSelectSection,
  onActiveSectionChange,
  onReady,
  onSave,
  onInlineAiRewrite,
  onAddInlineComment,
  onOpenCommentThread,
  onExport,
  renderTopBanner,
  renderOutlineItemActions,
}: RichDocumentEditorProps) {
  const outlineOpts = React.useMemo(
    () => ({ sectionNodeType, sectionIdAttr, headingSectionAttr: sectionIdAttr }),
    [sectionNodeType, sectionIdAttr],
  )
  const statsOpts = React.useMemo(() => ({ sectionNodeType }), [sectionNodeType])

  const [outlineOpen, setOutlineOpen] = React.useState(() => focusedWide && typeof window !== 'undefined' && window.innerWidth >= 1024)
  const [outlineItems, setOutlineItems] = React.useState<RichDocOutlineItem[]>(() => extractRichDocumentOutline(initialDoc, outlineOpts))
  const [stats, setStats] = React.useState(() => countRichDocumentStats(initialDoc, statsOpts))
  const [dirty, setDirty] = React.useState(false)
  const [saveState, setSaveState] = React.useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [saveError, setSaveError] = React.useState('')
  const [lastSavedAt, setLastSavedAt] = React.useState('')

  const [colorMenu, setColorMenu] = React.useState<'format' | 'doc-more' | null>(null)
  const [linkPromptOpen, setLinkPromptOpen] = React.useState(false)
  const [linkUrl, setLinkUrl] = React.useState('')

  const [findOpen, setFindOpen] = React.useState(false)
  const [findQuery, setFindQuery] = React.useState('')
  const [replaceQuery, setReplaceQuery] = React.useState('')
  const [findCount, setFindCount] = React.useState(0)
  const [tableBarPos, setTableBarPos] = React.useState<{ top: number; left: number } | null>(null)

  const [slashState, setSlashState] = React.useState<{
    open: boolean
    query: string
    from: number
    to: number
    rect: { left: number; top: number; bottom: number } | null
    activeIndex: number
  }>({ open: false, query: '', from: 0, to: 0, rect: null, activeIndex: 0 })

  const [bubblePanel, setBubblePanel] = React.useState<'toolbar' | 'comment' | 'ai'>('toolbar')
  const [inlineCommentText, setInlineCommentText] = React.useState('')
  const [commentSubmitting, setCommentSubmitting] = React.useState(false)

  const [aiCustomInstruction, setAiCustomInstruction] = React.useState('')
  const [aiBusy, setAiBusy] = React.useState(false)
  const [aiResult, setAiResult] = React.useState<RichDocInlineAiOutput | null>(null)
  const [aiError, setAiError] = React.useState('')
  const [dragNodePos, setDragNodePos] = React.useState(-1)

  const imageInputRef = React.useRef<HTMLInputElement>(null)
  const containerRef = React.useRef<HTMLDivElement>(null)
  const paperRef = React.useRef<HTMLDivElement>(null)
  const toolbarRef = React.useRef<HTMLElement>(null)
  const autosaveTimerRef = React.useRef<number | null>(null)
  const dirtyRef = React.useRef(false)
  dirtyRef.current = dirty
  const onSaveRef = React.useRef(onSave)
  onSaveRef.current = onSave
  const readOnlyRef = React.useRef(readOnly)
  readOnlyRef.current = readOnly
  const lastExternalSigRef = React.useRef('')
  const slashStateRef = React.useRef(slashState)
  slashStateRef.current = slashState

  const allSlashCommands = React.useMemo(
    () => [...BASE_SLASH_COMMANDS, ...(extraSlashCommands ?? [])],
    [extraSlashCommands],
  )
  const allSlashCommandsRef = React.useRef(allSlashCommands)
  allSlashCommandsRef.current = allSlashCommands

  React.useEffect(() => {
    if (focusedWide && typeof window !== 'undefined' && window.innerWidth >= 1024) {
      setOutlineOpen(true)
    }
  }, [focusedWide])

  const extensions = React.useMemo(
    () => createBaseRichDocExtensions(extensionOptions),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  const editor = useEditor({
    extensions,
    content: initialDoc,
    editable: !readOnly,
    editorProps: {
      attributes: {
        class: 'prd-rt-prosemirror',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': documentAriaLabel,
        spellcheck: 'false',
      },
      handleKeyDown: (_view, event) => {
        const currentSlash = slashStateRef.current
        if (!currentSlash.open) return false
        const items = filterSlashCommands(allSlashCommandsRef.current, currentSlash.query)
        if (event.key === 'Escape') {
          event.preventDefault()
          setSlashState(prev => ({ ...prev, open: false }))
          return true
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          if (items.length) setSlashState(prev => ({ ...prev, activeIndex: (prev.activeIndex + 1) % items.length }))
          return true
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          if (items.length) setSlashState(prev => ({ ...prev, activeIndex: (prev.activeIndex - 1 + items.length) % items.length }))
          return true
        }
        if (event.key === 'Enter' && items.length > 0) {
          event.preventDefault()
          const chosen = items[currentSlash.activeIndex] ?? items[0]
          if (chosen) executeSlashRef.current(chosen)
          return true
        }
        return false
      },
      handleClick: (_view, _pos, event) => {
        const target = event.target instanceof HTMLElement ? event.target : null
        const commentEl = target?.closest<HTMLElement>('mark[data-comment-id]')
        if (commentEl) {
          const cid = commentEl.getAttribute('data-comment-id')
          const sectionId = sectionDomAttr
            ? commentEl.closest<HTMLElement>(`[${sectionDomAttr}]`)?.getAttribute(sectionDomAttr) || undefined
            : undefined
          if (cid) {
            onOpenCommentThread?.(cid, sectionId)
            return true
          }
        }
        if (sectionDomAttr) {
          const sectionEl = target?.closest<HTMLElement>(`[${sectionDomAttr}]`)
          const sid = sectionEl?.getAttribute(sectionDomAttr)
          if (sid) onActiveSectionChange?.(sid)
        }
        return false
      },
    },
    onUpdate: ({ editor: ed }) => {
      const json = ed.getJSON() as RichDocument
      setOutlineItems(extractRichDocumentOutline(json, outlineOpts))
      setStats(countRichDocumentStats(json, statsOpts))
      setDirty(true)
      setSaveState('idle')
      setSaveError('')

      if (!readOnly) {
        const { from, empty } = ed.state.selection
        if (empty) {
          const $from = ed.state.doc.resolve(from)
          const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc')
          const match = /(?:^|\s)\/([A-Za-z0-9\u4e00-\u9fa5_-]{0,20})$/.exec(textBefore)
          if (match) {
            const slashStart = from - match[1].length - 1
            const coords = ed.view.coordsAtPos(from)
            setSlashState({
              open: true,
              query: match[1],
              from: slashStart,
              to: from,
              rect: { left: coords.left, top: coords.top, bottom: coords.bottom },
              activeIndex: 0,
            })
            return
          }
        }
      }
      setSlashState(prev => prev.open ? { ...prev, open: false } : prev)
    },
    onSelectionUpdate: ({ editor: ed }) => {
      if (ed.state.selection.empty) {
        setBubblePanel('toolbar')
        setAiResult(null)
        setAiError('')
      }
      if (sectionNodeType) {
        const { from } = ed.state.selection
        const $pos = ed.state.doc.resolve(from)
        for (let d = $pos.depth; d >= 1; d--) {
          const node = $pos.node(d)
          if (node.type.name === sectionNodeType && typeof node.attrs[sectionIdAttr] === 'string') {
            onActiveSectionChange?.(node.attrs[sectionIdAttr] as string)
            break
          }
        }
      }
    },
  })

  React.useEffect(() => {
    if (!colorMenu) return
    const onPointerDown = (event: PointerEvent) => {
      if (toolbarRef.current && !toolbarRef.current.contains(event.target as Node)) setColorMenu(null)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [colorMenu])

  const syncTableBarPosition = React.useCallback(() => {
    if (!editor || readOnly || hideChrome || !editor.isActive('table') || !paperRef.current) {
      setTableBarPos(prev => (prev === null ? prev : null))
      return
    }
    try {
      const domAt = editor.view.domAtPos(editor.state.selection.from)
      const nodeEl = domAt.node instanceof HTMLElement ? domAt.node : domAt.node.parentElement
      const tableEl = nodeEl?.closest<HTMLElement>('.tableWrapper, table.prd-rt-table')
      if (!tableEl) {
        setTableBarPos(prev => (prev === null ? prev : null))
        return
      }
      const paperRect = paperRef.current.getBoundingClientRect()
      const tableRect = tableEl.getBoundingClientRect()
      const top = Math.round(Math.max(8, tableRect.top - paperRect.top - 38))
      const left = Math.round(Math.max(12, Math.min(tableRect.left - paperRect.left, Math.max(12, paperRect.width - 360))))
      setTableBarPos(prev => (prev && prev.top === top && prev.left === left ? prev : { top, left }))
    } catch {
      setTableBarPos(prev => (prev === null ? prev : null))
    }
  }, [editor, readOnly, hideChrome])

  React.useEffect(() => {
    if (!editor) return
    let raf = 0
    const handler = () => {
      syncTableBarPosition()
      if (raf) window.cancelAnimationFrame(raf)
      raf = window.requestAnimationFrame(() => {
        raf = 0
        syncTableBarPosition()
      })
    }
    editor.on('selectionUpdate', handler)
    editor.on('update', handler)
    window.addEventListener('resize', handler)
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      editor.off('selectionUpdate', handler)
      editor.off('update', handler)
      window.removeEventListener('resize', handler)
    }
  }, [editor, syncTableBarPosition])

  const onReadyRef = React.useRef(onReady)
  onReadyRef.current = onReady
  React.useEffect(() => {
    if (!editor) return
    onReadyRef.current?.()
    const frame = window.requestAnimationFrame(() => onReadyRef.current?.())
    return () => window.cancelAnimationFrame(frame)
  }, [editor])

  React.useEffect(() => {
    if (editor) editor.setEditable(!readOnly)
  }, [editor, readOnly])

  React.useEffect(() => {
    if (!editor || !syncKey) return
    if (lastExternalSigRef.current === '') {
      lastExternalSigRef.current = syncKey
      return
    }
    if (lastExternalSigRef.current === syncKey) return
    lastExternalSigRef.current = syncKey
    if (!dirty) {
      editor.commands.setContent(initialDoc, { emitUpdate: false })
      setOutlineItems(extractRichDocumentOutline(initialDoc, outlineOpts))
      setStats(countRichDocumentStats(initialDoc, statsOpts))
    }
  }, [editor, syncKey, initialDoc, dirty, outlineOpts, statsOpts])

  const getCurrentSectionId = React.useCallback((): string | undefined => {
    if (!editor || !sectionNodeType) return undefined
    const $pos = editor.state.doc.resolve(editor.state.selection.from)
    for (let d = $pos.depth; d >= 1; d--) {
      const node = $pos.node(d)
      if (node.type.name === sectionNodeType && typeof node.attrs[sectionIdAttr] === 'string') {
        return node.attrs[sectionIdAttr] as string
      }
    }
    return undefined
  }, [editor, sectionNodeType, sectionIdAttr])

  const triggerSave = React.useCallback(async (mode: 'in-place' | 'new-revision', silent = false) => {
    if (!editor || readOnly || !onSave) return
    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current)
      autosaveTimerRef.current = null
    }
    setSaveState('saving')
    setSaveError('')
    try {
      const doc = editor.getJSON() as RichDocument
      await onSave(doc, mode, { silent })
      setDirty(false)
      setSaveState('saved')
      setLastSavedAt(new Date().toLocaleTimeString())
    } catch (caught) {
      setSaveState('error')
      setSaveError(caught instanceof Error ? caught.message : '保存在线文档失败')
    }
  }, [editor, readOnly, onSave])

  React.useEffect(() => {
    if (!dirty || readOnly || busy || !onSave) return
    autosaveTimerRef.current = window.setTimeout(() => {
      void triggerSave('in-place', true)
    }, 1500)
    return () => {
      if (autosaveTimerRef.current) {
        window.clearTimeout(autosaveTimerRef.current)
        autosaveTimerRef.current = null
      }
    }
  }, [dirty, readOnly, busy, onSave, triggerSave])

  React.useEffect(() => () => {
    if (dirtyRef.current && !readOnlyRef.current && editor && onSaveRef.current) {
      dirtyRef.current = false
      void onSaveRef.current(editor.getJSON() as RichDocument, 'in-place', { silent: true }).catch(() => {})
    }
  }, [editor])

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!containerRef.current?.contains(document.activeElement)) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && !readOnly) {
        event.preventDefault()
        void triggerSave('in-place', false)
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setFindOpen(true)
      } else if (event.key === 'Escape') {
        setColorMenu(null)
        setLinkPromptOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [readOnly, triggerSave])

  const slashCtx = React.useMemo<SlashCommandContext>(() => ({
    triggerImageUpload: () => { imageInputRef.current?.click() },
    getCurrentSectionId,
  }), [getCurrentSectionId])

  const executeSlashCommand = React.useCallback((item: SlashCommandItem) => {
    if (!editor) return
    const current = slashStateRef.current
    if (current.open && current.to >= current.from) {
      editor.chain().focus().deleteRange({ from: current.from, to: current.to }).run()
    }
    setSlashState(prev => ({ ...prev, open: false }))
    item.run(editor, slashCtx)
  }, [editor, slashCtx])

  const executeSlashRef = React.useRef(executeSlashCommand)
  executeSlashRef.current = executeSlashCommand

  const handleImageFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !editor) return
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
      setSaveError('仅支持 PNG、JPG、WebP、GIF 格式图片')
      return
    }
    if (file.size > 1_000_000) {
      setSaveError('单张内嵌图片请控制在 1 MiB 以内')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        editor.chain().focus().setImage({ src: reader.result, alt: file.name }).run()
      }
    }
    reader.readAsDataURL(file)
  }

  React.useEffect(() => {
    if (!editor || !findQuery.trim()) { setFindCount(0); return }
    const text = editor.getText().toLowerCase()
    const needle = findQuery.trim().toLowerCase()
    let count = 0
    let pos = 0
    while (true) {
      const idx = text.indexOf(needle, pos)
      if (idx < 0) break
      count += 1
      pos = idx + needle.length
    }
    setFindCount(count)
  }, [editor, findQuery, stats.chars])

  const jumpToFindMatch = () => {
    if (!editor || !findQuery.trim()) return
    const needle = findQuery.trim().toLowerCase()
    let foundPos = -1
    editor.state.doc.descendants((node, pos) => {
      if (foundPos >= 0) return false
      if (node.isText && node.text) {
        const idx = node.text.toLowerCase().indexOf(needle)
        if (idx >= 0) { foundPos = pos + idx; return false }
      }
      return true
    })
    if (foundPos >= 0) {
      editor.chain().focus().setTextSelection({ from: foundPos, to: foundPos + needle.length }).scrollIntoView().run()
    }
  }

  const handleReplaceAll = () => {
    if (!editor || readOnly || !findQuery.trim()) return
    const needle = findQuery.trim()
    const tr = editor.state.tr
    const ranges: { from: number; to: number }[] = []
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text) {
        let start = 0
        while (true) {
          const idx = node.text.indexOf(needle, start)
          if (idx < 0) break
          ranges.push({ from: pos + idx, to: pos + idx + needle.length })
          start = idx + needle.length
        }
      }
      return true
    })
    for (let i = ranges.length - 1; i >= 0; i--) {
      tr.insertText(replaceQuery, ranges[i].from, ranges[i].to)
    }
    if (ranges.length > 0) editor.view.dispatch(tr)
  }

  const handleSubmitInlineComment = async () => {
    if (!editor || !onAddInlineComment || !inlineCommentText.trim()) return
    const { from, to } = editor.state.selection
    const quote = editor.state.doc.textBetween(from, to, ' ').trim()
    if (!quote) return
    setCommentSubmitting(true)
    try {
      const commentId = await onAddInlineComment({
        quote: quote.slice(0, 480),
        body: inlineCommentText.trim(),
        sectionId: getCurrentSectionId(),
      })
      if (commentId) {
        editor.chain().focus().setMark('comment', { commentId, resolved: false }).run()
        setInlineCommentText('')
        setBubblePanel('toolbar')
        void triggerSave('in-place', true)
      }
    } finally {
      setCommentSubmitting(false)
    }
  }

  const handleRunInlineAi = async (action: RichDocInlineAiAction, customPrompt?: string) => {
    if (!editor || !onInlineAiRewrite) return
    const { from, to } = editor.state.selection
    const selectedText = editor.state.doc.textBetween(from, to, '\n').trim()
    if (!selectedText) return
    const surroundingStart = Math.max(0, from - 400)
    const surroundingEnd = Math.min(editor.state.doc.content.size, to + 400)
    const surroundingContext = editor.state.doc.textBetween(surroundingStart, surroundingEnd, '\n')
    setAiBusy(true)
    setAiError('')
    setAiResult(null)
    try {
      const output = await onInlineAiRewrite({
        action,
        selectedText,
        instruction: customPrompt?.trim() || action,
        surroundingContext,
        sectionId: getCurrentSectionId(),
      })
      setAiResult(output)
    } catch (caught) {
      setAiError(caught instanceof Error ? caught.message : 'AI 选区写作失败')
    } finally {
      setAiBusy(false)
    }
  }

  const applyAiReplacement = (mode: 'replace' | 'insert-after') => {
    if (!editor || !aiResult) return
    const paragraphs = aiResult.replacementText.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    if (mode === 'replace') {
      if (paragraphs.length <= 1) {
        editor.chain().focus().insertContent(aiResult.replacementText).run()
      } else {
        editor.chain().focus().insertContent(paragraphs.map(text => ({ type: 'paragraph', content: [{ type: 'text', text }] }))).run()
      }
    } else {
      const { to } = editor.state.selection
      editor.chain().focus().setTextSelection(to).insertContent(paragraphs.map(text => ({ type: 'paragraph', content: [{ type: 'text', text }] }))).run()
    }
    setAiResult(null)
    setBubblePanel('toolbar')
  }

  const scrollToHeadingIndex = (item: RichDocOutlineItem) => {
    if (!containerRef.current) return
    if (item.sectionId) onSelectSection?.(item.sectionId)
    const headings = containerRef.current.querySelectorAll<HTMLElement>('.prd-rt-prosemirror h1, .prd-rt-prosemirror h2, .prd-rt-prosemirror h3')
    const el = headings[item.index]
    if (!el) return
    el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' })
  }

  const currentHeadingValue = editor?.isActive('heading', { level: 1 })
    ? 'h1'
    : editor?.isActive('heading', { level: 2 })
      ? 'h2'
      : editor?.isActive('heading', { level: 3 })
        ? 'h3'
        : 'p'

  return (
    <div ref={containerRef} className={`prd-rt-workspace${focusedWide ? ' is-wide' : ''}${readOnly ? ' is-readonly' : ''}`} role="region" aria-label={containerAriaLabel}>
      <input
        ref={imageInputRef}
        type="file"
        hidden
        style={{ display: 'none' }}
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="requirements-sr-only"
        aria-label="选择要插入在线文档的图片"
        onChange={handleImageFileChange}
      />

      {!hideChrome && (
        <header ref={toolbarRef} className="prd-rt-toolbar" role="toolbar" aria-label="在线文档格式工具栏">
          <div className="prd-rt-toolbar-group">
            <button
              type="button"
              className={`prd-rt-tool-btn${outlineOpen ? ' is-active' : ''}`}
              aria-label="切换文档大纲"
              aria-expanded={outlineOpen}
              title="文档目录大纲"
              onClick={() => setOutlineOpen(v => !v)}
            >
              <ListTree size={15} aria-hidden="true" />
            </button>

            {!readOnly && editor && (
              <>
                <span className="prd-rt-sep" aria-hidden="true" />
                <button type="button" className="prd-rt-tool-btn" aria-label="撤销" title="撤销 (Ctrl+Z)" disabled={!editor.can().undo()} onClick={() => editor.chain().focus().undo().run()}>
                  <Undo2 size={14} aria-hidden="true" />
                </button>
                <button type="button" className="prd-rt-tool-btn" aria-label="重做" title="重做 (Ctrl+Y)" disabled={!editor.can().redo()} onClick={() => editor.chain().focus().redo().run()}>
                  <Redo2 size={14} aria-hidden="true" />
                </button>

                <span className="prd-rt-sep" aria-hidden="true" />
                <div className="prd-rt-heading-select">
                  <FilterSelect
                    label="段落样式"
                    value={currentHeadingValue}
                    options={HEADING_OPTIONS}
                    onChange={val => {
                      if (val === 'p') editor.chain().focus().setParagraph().run()
                      else editor.chain().focus().toggleHeading({ level: Number(val.slice(1)) as 1 | 2 | 3 }).run()
                    }}
                  />
                </div>

                <span className="prd-rt-sep" aria-hidden="true" />
                <button type="button" className={`prd-rt-tool-btn${editor.isActive('bold') ? ' is-active' : ''}`} aria-label="加粗" title="加粗 (Ctrl+B)" onClick={() => editor.chain().focus().toggleBold().run()}>
                  <Bold size={14} aria-hidden="true" />
                </button>
                <button type="button" className={`prd-rt-tool-btn${editor.isActive('italic') ? ' is-active' : ''}`} aria-label="斜体" title="斜体 (Ctrl+I)" onClick={() => editor.chain().focus().toggleItalic().run()}>
                  <Italic size={14} aria-hidden="true" />
                </button>
                <button type="button" className={`prd-rt-tool-btn${editor.isActive('underline') ? ' is-active' : ''}`} aria-label="下划线" title="下划线 (Ctrl+U)" onClick={() => editor.chain().focus().toggleUnderline().run()}>
                  <UnderlineIcon size={14} aria-hidden="true" />
                </button>

                <span className="prd-rt-sep" aria-hidden="true" />
                <button type="button" className={`prd-rt-tool-btn${editor.isActive('bulletList') ? ' is-active' : ''}`} aria-label="无序列表" title="无序列表" onClick={() => editor.chain().focus().toggleBulletList().run()}>
                  <List size={14} aria-hidden="true" />
                </button>
                <button type="button" className={`prd-rt-tool-btn${editor.isActive('orderedList') ? ' is-active' : ''}`} aria-label="有序列表" title="有序列表" onClick={() => editor.chain().focus().toggleOrderedList().run()}>
                  <ListOrdered size={14} aria-hidden="true" />
                </button>
                <button type="button" className={`prd-rt-tool-btn${editor.isActive('taskList') ? ' is-active' : ''}`} aria-label="待办清单" title="待办勾选列表" onClick={() => editor.chain().focus().toggleTaskList().run()}>
                  <CheckSquare size={14} aria-hidden="true" />
                </button>

                <span className="prd-rt-sep" aria-hidden="true" />
                <button
                  type="button"
                  className="prd-rt-tool-btn prd-rt-insert-slash-btn"
                  title="插入文档块 (也可在正文直接输入 /)"
                  onClick={() => {
                    const coords = editor.view.coordsAtPos(editor.state.selection.from)
                    setSlashState({
                      open: true,
                      query: '',
                      from: editor.state.selection.from,
                      to: editor.state.selection.from,
                      rect: { left: coords.left, top: coords.top, bottom: coords.bottom },
                      activeIndex: 0,
                    })
                  }}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>插入</span>
                </button>

                <div className="prd-rt-pop-anchor">
                  <button
                    type="button"
                    className={`prd-rt-tool-btn${colorMenu === 'format' ? ' is-active' : ''}`}
                    aria-label="更多格式与对齐"
                    aria-expanded={colorMenu === 'format'}
                    title="更多格式、颜色、对齐与媒体"
                    onClick={() => setColorMenu(prev => prev === 'format' ? null : 'format')}
                  >
                    <Palette size={14} aria-hidden="true" />
                  </button>
                  {colorMenu === 'format' && (
                    <div className="prd-rt-color-popover prd-rt-format-popover" role="menu" aria-label="更多格式与样式">
                      <div className="prd-rt-popover-section">
                        <span className="prd-rt-popover-label">行内与对齐</span>
                        <div className="prd-rt-popover-icon-row">
                          <button type="button" className={editor.isActive('strike') ? 'is-active' : undefined} aria-label="删除线" title="删除线" onClick={() => { editor.chain().focus().toggleStrike().run(); setColorMenu(null) }}><Strikethrough size={13} /></button>
                          <button type="button" className={editor.isActive('code') ? 'is-active' : undefined} aria-label="行内代码" title="行内代码" onClick={() => { editor.chain().focus().toggleCode().run(); setColorMenu(null) }}><Code size={13} /></button>
                          <button type="button" className={editor.isActive({ textAlign: 'left' }) ? 'is-active' : undefined} aria-label="左对齐" title="左对齐" onClick={() => { editor.chain().focus().setTextAlign('left').run(); setColorMenu(null) }}><AlignLeft size={13} /></button>
                          <button type="button" className={editor.isActive({ textAlign: 'center' }) ? 'is-active' : undefined} aria-label="居中对齐" title="居中对齐" onClick={() => { editor.chain().focus().setTextAlign('center').run(); setColorMenu(null) }}><AlignCenter size={13} /></button>
                          <button type="button" className={editor.isActive({ textAlign: 'right' }) ? 'is-active' : undefined} aria-label="右对齐" title="右对齐" onClick={() => { editor.chain().focus().setTextAlign('right').run(); setColorMenu(null) }}><AlignRight size={13} /></button>
                        </div>
                      </div>
                      <div className="prd-rt-popover-section">
                        <span className="prd-rt-popover-label">快速块</span>
                        <div className="prd-rt-popover-icon-row">
                          <button type="button" aria-label="引用块" title="引用块" onClick={() => { editor.chain().focus().toggleBlockquote().run(); setColorMenu(null) }}><MessageSquareQuote size={13} /></button>
                          <button type="button" aria-label="高亮提示块" title="高亮提示块" onClick={() => { editor.chain().focus().insertContent({ type: 'callout', attrs: { tone: 'info' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: '在此输入重点提示…' }] }] }).run(); setColorMenu(null) }}><Sparkles size={13} /></button>
                          <button type="button" aria-label="代码块" title="代码块" onClick={() => { editor.chain().focus().toggleCodeBlock().run(); setColorMenu(null) }}><Code2 size={13} /></button>
                          <button type="button" aria-label="分割线" title="分割线" onClick={() => { editor.chain().focus().setHorizontalRule().run(); setColorMenu(null) }}><Minus size={13} /></button>
                          <button type="button" aria-label="插入表格" title="插入 3×3 表格" onClick={() => { editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); setColorMenu(null) }}><Table2 size={13} /></button>
                          <button type="button" aria-label="插入图片" title="插入本地图片" onClick={() => { setColorMenu(null); imageInputRef.current?.click() }}><ImageIcon size={13} /></button>
                        </div>
                      </div>
                      <div className="prd-rt-popover-section">
                        <span className="prd-rt-popover-label">文字颜色</span>
                        <div className="prd-rt-swatch-row">
                          {TEXT_COLORS.map(swatch => (
                            <button
                              key={swatch.label}
                              type="button"
                              role="menuitem"
                              className="prd-rt-swatch-chip"
                              aria-label={swatch.label}
                              title={swatch.label}
                              onClick={() => {
                                if (swatch.value) editor.chain().focus().setColor(swatch.value).run()
                                else editor.chain().focus().unsetColor().run()
                                setColorMenu(null)
                              }}
                            >
                              <span className="prd-rt-swatch-dot" style={{ background: swatch.value || '#182321' }} />
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="prd-rt-popover-section">
                        <span className="prd-rt-popover-label">背景高亮</span>
                        <div className="prd-rt-swatch-row">
                          {HIGHLIGHT_COLORS.map(swatch => (
                            <button
                              key={swatch.label}
                              type="button"
                              role="menuitem"
                              className="prd-rt-swatch-chip"
                              aria-label={swatch.label}
                              title={swatch.label}
                              onClick={() => {
                                if (swatch.value) editor.chain().focus().toggleHighlight({ color: swatch.value }).run()
                                else editor.chain().focus().unsetHighlight().run()
                                setColorMenu(null)
                              }}
                            >
                              <span className="prd-rt-swatch-dot" style={{ background: swatch.value || '#ffffff' }} />
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            <button
              type="button"
              className={`prd-rt-tool-btn${findOpen ? ' is-active' : ''}`}
              aria-label="文档内查找"
              aria-expanded={findOpen}
              title="查找与替换 (Ctrl+F)"
              onClick={() => setFindOpen(v => !v)}
            >
              <Search size={14} aria-hidden="true" />
            </button>
          </div>

          <div className="prd-rt-toolbar-right">
            {!readOnly && (
              <span className={`prd-rt-save-pill is-${saveState}`} role="status">
                {saveState === 'saving' ? (
                  <><Loader2 size={12} className="requirements-spinner" aria-hidden="true" /> 正在自动保存…</>
                ) : saveState === 'error' ? (
                  <><AlertTriangle size={12} aria-hidden="true" /> 自动保存失败</>
                ) : dirty ? (
                  '待自动保存…'
                ) : lastSavedAt ? (
                  <><CheckCircle2 size={12} aria-hidden="true" /> 已自动保存 {lastSavedAt}</>
                ) : (
                  <><CheckCircle2 size={12} aria-hidden="true" /> 自动保存已开启</>
                )}
              </span>
            )}

            {!readOnly && onSave && (dirty || saveState === 'error') && (
              <button
                type="button"
                className="prd-rt-action-btn"
                aria-label={saveLabel}
                title="已开启实时自动保存，可点击或按 Ctrl+S 立即保存"
                disabled={busy || saveState === 'saving'}
                onClick={() => void triggerSave('in-place', false)}
              >
                <Save size={13} aria-hidden="true" />
                <span>{saveState === 'error' ? '重试保存' : '立即保存'}</span>
              </button>
            )}

            {(onExport || (!readOnly && onSave)) && (
              <div className="prd-rt-pop-anchor">
                <button
                  type="button"
                  className="prd-rt-tool-btn"
                  aria-label="更多文档操作"
                  aria-expanded={colorMenu === 'doc-more'}
                  title="手动保存、另存新修订与导出文档"
                  onClick={() => setColorMenu(prev => prev === 'doc-more' ? null : 'doc-more')}
                >
                  <MoreHorizontal size={15} aria-hidden="true" />
                </button>
                {colorMenu === 'doc-more' && (
                  <div className="prd-rt-color-popover prd-rt-export-menu" role="menu" aria-label="文档版本与导出操作">
                    {!readOnly && onSave && (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          className="prd-rt-swatch-btn"
                          disabled={busy || saveState === 'saving'}
                          onClick={() => { setColorMenu(null); void triggerSave('in-place', false) }}
                        >
                          <Save size={13} aria-hidden="true" />
                          <span>立即保存 (Ctrl+S)</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="prd-rt-swatch-btn"
                          disabled={busy || saveState === 'saving'}
                          onClick={() => { setColorMenu(null); void triggerSave('new-revision', false) }}
                        >
                          <FilePlus2 size={13} aria-hidden="true" />
                          <span>{saveAsNewLabel}</span>
                        </button>
                      </>
                    )}
                    {onExport && (
                      <>
                        <button type="button" role="menuitem" className="prd-rt-swatch-btn" onClick={() => { setColorMenu(null); onExport('docx') }}>
                          <Download size={13} aria-hidden="true" />
                          <span>导出在线文档 Word (.docx)</span>
                        </button>
                        <button type="button" role="menuitem" className="prd-rt-swatch-btn" onClick={() => { setColorMenu(null); onExport('md') }}>
                          <Download size={13} aria-hidden="true" />
                          <span>导出在线文档 Markdown (.md)</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {onToggleWide && (
              <button
                type="button"
                className="prd-rt-tool-btn"
                aria-label={focusedWide ? '退出全宽文档' : '全宽专注文档'}
                title={focusedWide ? '退出专注宽屏' : '专注宽屏文档'}
                onClick={() => onToggleWide(!focusedWide)}
              >
                {focusedWide ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
              </button>
            )}
          </div>
        </header>
      )}

      {findOpen && (
        <div className="prd-rt-find-bar" role="region" aria-label="文档内查找与替换">
          <div className="prd-rt-find-inputs">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              aria-label="查找正文内容"
              placeholder="查找文档中的任意文字…"
              value={findQuery}
              onChange={e => setFindQuery(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); jumpToFindMatch() } }}
            />
            {findQuery.trim() && <span className="prd-rt-find-badge">{findCount} 处匹配</span>}
            <button type="button" className="prd-mini-action" disabled={!findQuery.trim()} onClick={jumpToFindMatch}>定位</button>
            {!readOnly && (
              <>
                <Replace size={14} aria-hidden="true" />
                <input type="text" aria-label="替换为" placeholder="替换为…" value={replaceQuery} onChange={e => setReplaceQuery(e.target.value)} />
                <button type="button" className="prd-mini-action" disabled={!findQuery.trim() || findCount === 0} onClick={handleReplaceAll}>全部替换</button>
              </>
            )}
          </div>
          <button type="button" className="prd-doc-ghost-btn" aria-label="关闭查找栏" onClick={() => setFindOpen(false)}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {renderTopBanner?.()}

      {saveError && (
        <div className="prd-validation-alert" role="alert">
          <p>{saveError}</p>
        </div>
      )}

      <div className={`prd-rt-body${outlineOpen && !hideChrome ? ' has-outline' : ''}`}>
        {outlineOpen && !hideChrome && (
          <aside className="prd-rt-outline" aria-label="在线文档实时大纲">
            <div className="prd-rt-outline-head">
              <ListTree size={14} aria-hidden="true" />
              <strong>文档目录</strong>
              <small>{outlineItems.length}</small>
            </div>
            <nav aria-label={outlineNavAriaLabel}>
              <ul className="prd-rt-outline-list">
                {outlineItems.map(item => (
                  <li key={item.id} data-level={item.level} className={item.sectionId && item.sectionId === selectedSectionId ? 'is-active' : undefined}>
                    <button type="button" className="prd-rt-outline-link" title={formatOutlineLabel(item.text)} onClick={() => scrollToHeadingIndex(item)}>
                      {formatOutlineLabel(item.text)}
                    </button>
                    {renderOutlineItemActions?.(item)}
                  </li>
                ))}
              </ul>
            </nav>
          </aside>
        )}

        <div className="prd-rt-paper-stage">
          <div ref={paperRef} className="prd-rt-paper">
            {!readOnly && !hideChrome && editor && editor.isActive('table') && (
              <div
                className="prd-rt-table-bar is-floating"
                role="toolbar"
                aria-label="文档表格操作栏"
                style={{ top: `${tableBarPos?.top ?? 10}px`, left: `${tableBarPos?.left ?? 16}px` }}
                onMouseDown={e => e.preventDefault()}
              >
                <span className="prd-rt-table-bar-label"><Table2 size={12} aria-hidden="true" /></span>
                <button type="button" title="上方插入行" onClick={() => editor.chain().focus().addRowBefore().run()}><Rows2 size={12} aria-hidden="true" /> +上行</button>
                <button type="button" title="下方插入行" onClick={() => editor.chain().focus().addRowAfter().run()}><Rows2 size={12} aria-hidden="true" /> +下行</button>
                <button type="button" title="删除当前行" onClick={() => editor.chain().focus().deleteRow().run()}>删行</button>
                <span className="prd-rt-sep" aria-hidden="true" />
                <button type="button" title="左侧插入列" onClick={() => editor.chain().focus().addColumnBefore().run()}><Columns2 size={12} aria-hidden="true" /> +左列</button>
                <button type="button" title="右侧插入列" onClick={() => editor.chain().focus().addColumnAfter().run()}><Columns2 size={12} aria-hidden="true" /> +右列</button>
                <button type="button" title="删除当前列" onClick={() => editor.chain().focus().deleteColumn().run()}>删列</button>
                <span className="prd-rt-sep" aria-hidden="true" />
                <button type="button" title="合并选中单元格" disabled={!editor.can().mergeCells()} onClick={() => editor.chain().focus().mergeCells().run()}><TableCellsMerge size={12} aria-hidden="true" /></button>
                <button type="button" title="拆分单元格" disabled={!editor.can().splitCell()} onClick={() => editor.chain().focus().splitCell().run()}><TableCellsSplit size={12} aria-hidden="true" /></button>
                <button type="button" className="is-danger" aria-label="删除表格" title="删除整个表格" onClick={() => editor.chain().focus().deleteTable().run()}><Trash2 size={12} aria-hidden="true" /></button>
              </div>
            )}
            {editor && !readOnly && !hideChrome && (
              <DragHandle
                editor={editor}
                className="prd-rt-drag-handle-portal"
                onNodeChange={({ pos }) => setDragNodePos(pos)}
              >
                <div className="prd-rt-gutter-controls">
                  <button
                    type="button"
                    className="prd-rt-gutter-btn"
                    aria-label="在下方插入块"
                    title="插入新块"
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => {
                      if (dragNodePos >= 0) {
                        const node = editor.state.doc.nodeAt(dragNodePos)
                        const insertPos = node ? dragNodePos + node.nodeSize : editor.state.selection.to
                        editor.chain().focus().insertContentAt(insertPos, { type: 'paragraph' }).setTextSelection(insertPos + 1).run()
                        window.requestAnimationFrame(() => {
                          const coords = editor.view.coordsAtPos(Math.min(insertPos + 1, editor.state.doc.content.size))
                          setSlashState({
                            open: true,
                            query: '',
                            from: insertPos + 1,
                            to: insertPos + 1,
                            rect: { left: coords.left, top: coords.top, bottom: coords.bottom },
                            activeIndex: 0,
                          })
                        })
                      }
                    }}
                  >
                    <Plus size={13} aria-hidden="true" />
                  </button>
                  <span className="prd-rt-gutter-grip" title="按住拖拽调整块顺序" aria-hidden="true">
                    <GripVertical size={13} />
                  </span>
                </div>
              </DragHandle>
            )}

            {editor && !readOnly && (
              <BubbleMenu
                editor={editor}
                shouldShow={({ editor: ed, state }) => !state.selection.empty && ed.isEditable && !ed.isActive('image') && !ed.isActive('uiDesignEmbed')}
                className="prd-rt-bubble-menu"
              >
                {bubblePanel === 'toolbar' && (
                  <div className="prd-rt-bubble-row" role="toolbar" aria-label="选中文本快捷工具栏">
                    <button type="button" className={editor.isActive('bold') ? 'is-active' : undefined} aria-label="加粗" onClick={() => editor.chain().focus().toggleBold().run()}><Bold size={13} /></button>
                    <button type="button" className={editor.isActive('italic') ? 'is-active' : undefined} aria-label="斜体" onClick={() => editor.chain().focus().toggleItalic().run()}><Italic size={13} /></button>
                    <button type="button" className={editor.isActive('underline') ? 'is-active' : undefined} aria-label="下划线" onClick={() => editor.chain().focus().toggleUnderline().run()}><UnderlineIcon size={13} /></button>
                    <button type="button" className={editor.isActive('strike') ? 'is-active' : undefined} aria-label="删除线" onClick={() => editor.chain().focus().toggleStrike().run()}><Strikethrough size={13} /></button>
                    <button type="button" className={editor.isActive('highlight') ? 'is-active' : undefined} aria-label="高亮" onClick={() => editor.chain().focus().toggleHighlight({ color: '#fef08a' }).run()}><Highlighter size={13} /></button>
                    <button
                      type="button"
                      className={editor.isActive('link') ? 'is-active' : undefined}
                      aria-label="链接"
                      onClick={() => {
                        setLinkUrl(String(editor.getAttributes('link').href || 'https://'))
                        setLinkPromptOpen(v => !v)
                      }}
                    >
                      <Link2 size={13} />
                    </button>
                    {onAddInlineComment && (
                      <>
                        <span className="prd-rt-sep" aria-hidden="true" />
                        <button type="button" className="prd-rt-bubble-pill" onClick={() => setBubblePanel('comment')}>
                          <MessageSquarePlus size={13} aria-hidden="true" />
                          <span>批注</span>
                        </button>
                      </>
                    )}
                    {onInlineAiRewrite && (
                      <button type="button" className="prd-rt-bubble-pill is-ai" onClick={() => { setBubblePanel('ai'); setAiResult(null); setAiError('') }}>
                        <Sparkles size={13} aria-hidden="true" />
                        <span>AI 写作</span>
                      </button>
                    )}
                  </div>
                )}

                {linkPromptOpen && bubblePanel === 'toolbar' && (
                  <div className="prd-rt-bubble-subpanel">
                    <input
                      type="url"
                      aria-label="链接地址"
                      value={linkUrl}
                      placeholder="https://example.com"
                      onChange={e => setLinkUrl(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          if (linkUrl.trim()) editor.chain().focus().setLink({ href: linkUrl.trim() }).run()
                          else editor.chain().focus().unsetLink().run()
                          setLinkPromptOpen(false)
                        }
                      }}
                    />
                    <button type="button" className="prd-mini-action" onClick={() => {
                      if (linkUrl.trim()) editor.chain().focus().setLink({ href: linkUrl.trim() }).run()
                      else editor.chain().focus().unsetLink().run()
                      setLinkPromptOpen(false)
                    }}>
                      <Check size={12} /> 确定
                    </button>
                  </div>
                )}

                {bubblePanel === 'comment' && (
                  <div className="prd-rt-bubble-card" role="region" aria-label="添加划词批注">
                    <div className="prd-rt-bubble-card-head">
                      <strong><MessageSquarePlus size={13} aria-hidden="true" /> 为选中文本添加批注</strong>
                      <button type="button" className="prd-doc-ghost-btn" aria-label="返回" onClick={() => setBubblePanel('toolbar')}><X size={12} /></button>
                    </div>
                    <textarea
                      rows={2}
                      aria-label="划词批注内容"
                      placeholder="输入评审意见，提交后正文将高亮标记…"
                      value={inlineCommentText}
                      onChange={e => setInlineCommentText(e.target.value)}
                    />
                    <div className="prd-rt-bubble-card-foot">
                      <button type="button" className="requirements-primary-action prd-mini-action" disabled={commentSubmitting || !inlineCommentText.trim()} onClick={() => void handleSubmitInlineComment()}>
                        {commentSubmitting ? '保存中…' : '提交批注'}
                      </button>
                    </div>
                  </div>
                )}

                {bubblePanel === 'ai' && (
                  <div className="prd-rt-bubble-card is-ai-card" role="region" aria-label="选区 AI 写作助手">
                    <div className="prd-rt-bubble-card-head">
                      <strong><Sparkles size={13} aria-hidden="true" /> AI 选区写作</strong>
                      <button type="button" className="prd-doc-ghost-btn" aria-label="关闭 AI 助手" onClick={() => setBubblePanel('toolbar')}><X size={12} /></button>
                    </div>
                    <div className="prd-rt-ai-chips">
                      <button type="button" disabled={aiBusy} onClick={() => void handleRunInlineAi('polish')}>润色表达</button>
                      <button type="button" disabled={aiBusy} onClick={() => void handleRunInlineAi('expand')}>适度扩写</button>
                      <button type="button" disabled={aiBusy} onClick={() => void handleRunInlineAi('concise')}>精简文案</button>
                      <button type="button" disabled={aiBusy} onClick={() => void handleRunInlineAi('to-spec-table')}>提炼要点</button>
                    </div>
                    <div className="prd-rt-ai-input-row">
                      <input
                        type="text"
                        aria-label="自定义 AI 写作指令"
                        placeholder="输入自定义改写要求，按 Enter 执行…"
                        value={aiCustomInstruction}
                        disabled={aiBusy}
                        onChange={e => setAiCustomInstruction(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter' && aiCustomInstruction.trim()) {
                            e.preventDefault()
                            void handleRunInlineAi('custom', aiCustomInstruction)
                          }
                        }}
                      />
                      <button type="button" className="prd-mini-action" disabled={aiBusy || !aiCustomInstruction.trim()} onClick={() => void handleRunInlineAi('custom', aiCustomInstruction)}>
                        {aiBusy ? <Loader2 size={12} className="requirements-spinner" /> : '执行'}
                      </button>
                    </div>
                    {aiError && <p className="prd-rt-ai-error" role="alert">{aiError}</p>}
                    {aiResult && (
                      <div className="prd-rt-ai-preview">
                        {aiResult.summary && <small>{aiResult.summary}</small>}
                        <p className="requirements-prewrap">{aiResult.replacementText}</p>
                        <div className="prd-rt-bubble-card-foot">
                          <button type="button" className="requirements-primary-action prd-mini-action" onClick={() => applyAiReplacement('replace')}>
                            <Check size={12} /> 替换选中内容
                          </button>
                          <button type="button" className="prd-mini-action" onClick={() => applyAiReplacement('insert-after')}>
                            插入到下方
                          </button>
                          <button type="button" className="prd-mini-action" onClick={() => setAiResult(null)}>
                            放弃
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </BubbleMenu>
            )}

            <EditorContent editor={editor} />

            <footer className="prd-rt-footer" aria-label="文档统计">
              <span>约 {stats.chars} 字</span>
              <span>{stats.headings} 个标题</span>
              <span>{stats.tables} 张文档表格</span>
              {sectionNodeType && <span>{stats.sections} {sectionLabel}</span>}
              {openCommentCount > 0 && (
                <span className="prd-rt-footer-comment"><MessageSquare size={12} aria-hidden="true" /> {openCommentCount} 条未解决批注</span>
              )}
              {!readOnly && <span className="prd-rt-footer-tip">输入 / 快捷插入块 · 划词可批注或 AI 写作 · Ctrl+S 保存</span>}
            </footer>
          </div>
        </div>
      </div>

      <SlashCommandMenu
        open={slashState.open}
        commands={allSlashCommands}
        query={slashState.query}
        anchorRect={slashState.rect}
        activeIndex={slashState.activeIndex}
        onHover={idx => setSlashState(prev => ({ ...prev, activeIndex: idx }))}
        onSelect={executeSlashCommand}
        onClose={() => setSlashState(prev => ({ ...prev, open: false }))}
      />
    </div>
  )
}
