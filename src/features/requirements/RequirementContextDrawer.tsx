import * as React from 'react'
import { X } from 'lucide-react'

interface RequirementContextDrawerProps {
  open: boolean
  title: string
  subtitle?: string
  ariaLabel: string
  onClose: () => void
  children: React.ReactNode
}

export function RequirementContextDrawer({
  open,
  title,
  subtitle,
  ariaLabel,
  onClose,
  children,
}: RequirementContextDrawerProps) {
  const closeButtonRef = React.useRef<HTMLButtonElement>(null)
  const previousFocusRef = React.useRef<HTMLElement | null>(null)

  React.useEffect(() => {
    if (!open) return
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const raf = window.requestAnimationFrame(() => closeButtonRef.current?.focus({ preventScroll: true }))
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.cancelAnimationFrame(raf)
      window.removeEventListener('keydown', onKeyDown)
      previousFocusRef.current?.focus({ preventScroll: true })
    }
  }, [open, onClose])

  if (!open) return null

  return (
    <div className="req-drawer-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
      <aside
        className="req-context-drawer"
        role="dialog"
        aria-modal="false"
        aria-label={ariaLabel}
      >
        <header className="req-context-drawer-head">
          <div className="req-context-drawer-title">
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="req-drawer-close-btn"
            aria-label={`关闭${title}`}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        <div className="req-context-drawer-body">
          {children}
        </div>
      </aside>
    </div>
  )
}
