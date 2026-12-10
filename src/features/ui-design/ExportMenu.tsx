import * as React from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Download, FileCode2, FileJson } from 'lucide-react'

interface ExportMenuProps {
  jsonUrl: string
  markdownUrl: string
  onExportPng: () => void
}

export function ExportMenu({ jsonUrl, markdownUrl, onExportPng }: ExportMenuProps) {
  const id = React.useId()
  const triggerRef = React.useRef<HTMLButtonElement>(null)
  const menuRef = React.useRef<HTMLDivElement>(null)
  const [open, setOpen] = React.useState(false)
  const [position, setPosition] = React.useState({ top: 0, left: 0, width: 216, maxHeight: 220 })

  const close = React.useCallback((restoreFocus = true) => {
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus()
  }, [])

  React.useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    const reposition = () => {
      if (!triggerRef.current) return
      const box = triggerRef.current.getBoundingClientRect()
      const width = Math.min(224, window.innerWidth - 24)
      const height = 136
      const below = window.innerHeight - box.bottom - 12
      const above = box.top - 12
      const upwards = below < height && above > below
      const maxHeight = Math.max(80, Math.min(height, upwards ? above : below))
      const top = Math.max(8, Math.min(window.innerHeight - maxHeight - 8, upwards ? box.top - maxHeight - 4 : box.bottom + 4))
      const left = Math.max(12, Math.min(box.right - width, window.innerWidth - width - 12))
      setPosition({ top, left, width, maxHeight })
    }
    reposition()
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true })
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, true)
    return () => {
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, true)
    }
  }, [open])

  React.useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!triggerRef.current?.contains(event.target as Node) && !menuRef.current?.contains(event.target as Node)) {
        close(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open, close])

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
    if (!items.length) return
    const currentIndex = items.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
    } else if (event.key === 'Tab') {
      close(false)
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      items[(currentIndex + 1) % items.length]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      items[(currentIndex - 1 + items.length) % items.length]?.focus()
    } else if (event.key === 'Home') {
      event.preventDefault()
      items[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      items[items.length - 1]?.focus()
    }
  }

  return <>
    <button
      ref={triggerRef}
      type="button"
      className="ui-topbar-btn"
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? id : undefined}
      onClick={() => setOpen(v => !v)}
      onKeyDown={event => {
        if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
          event.preventDefault()
          setOpen(true)
        }
      }}
    >
      <Download size={14} aria-hidden="true" />
      <span>导出</span>
      <ChevronDown size={13} aria-hidden="true" />
    </button>
    {open && createPortal(
      <div
        ref={menuRef}
        id={id}
        role="menu"
        aria-label="导出设计稿选项"
        className="ui-portal-menu"
        style={position}
        onKeyDown={handleMenuKeyDown}
      >
        <button
          type="button"
          role="menuitem"
          className="ui-portal-menu-item"
          onClick={() => {
            close(true)
            onExportPng()
          }}
        >
          <Download size={14} aria-hidden="true" />
          <span>导出当前画板 PNG (2x)</span>
        </button>
        <a
          role="menuitem"
          className="ui-portal-menu-item"
          href={jsonUrl}
          download
          onClick={() => close(false)}
        >
          <FileJson size={14} aria-hidden="true" />
          <span>导出设计包 (JSON)</span>
        </a>
        <a
          role="menuitem"
          className="ui-portal-menu-item"
          href={markdownUrl}
          download
          onClick={() => close(false)}
        >
          <FileCode2 size={14} aria-hidden="true" />
          <span>导出交付规范 (Markdown)</span>
        </a>
      </div>,
      document.body,
    )}
  </>
}
