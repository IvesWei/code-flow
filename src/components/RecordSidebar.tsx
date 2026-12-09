import * as React from 'react'
import { Search, X } from 'lucide-react'
import { FilterSelect } from './FilterSelect'

const STORAGE_KEY = 'codeflow:record-sidebar-collapsed'

export function useRecordSidebar() {
  const [isMobile, setIsMobile] = React.useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 768px)').matches : false)
  const [desktopCollapsed, setDesktopCollapsed] = React.useState(() => {
    if (typeof window === 'undefined') return false
    try { return window.localStorage.getItem(STORAGE_KEY) === '1' } catch { return false }
  })
  const [mobileOpen, setMobileOpen] = React.useState(false)
  const triggerRef = React.useRef<HTMLButtonElement>(null)

  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(max-width: 768px)')
    const sync = (event: MediaQueryListEvent | MediaQueryList) => {
      setIsMobile(event.matches)
      if (!event.matches) setMobileOpen(false)
    }
    sync(media)
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])

  const isOpen = isMobile ? mobileOpen : !desktopCollapsed
  const toggleSidebar = React.useCallback(() => {
    const mobile = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 768px)').matches
    if (mobile) {
      setMobileOpen(previous => !previous)
      return
    }
    setDesktopCollapsed(previous => {
      const next = !previous
      try { window.localStorage.setItem(STORAGE_KEY, next ? '1' : '0') } catch {}
      return next
    })
  }, [])
  const closeMobile = React.useCallback(() => setMobileOpen(false), [])

  return { isOpen, desktopCollapsed, mobileOpen, toggleSidebar, closeMobile, triggerRef }
}

export interface RecordSidebarProps {
  ariaLabel: string
  heading: string
  count: number
  desktopCollapsed: boolean
  mobileOpen: boolean
  onCloseMobile: () => void
  triggerRef?: React.RefObject<HTMLButtonElement | null>
  primaryAction?: React.ReactNode
  headerAction?: React.ReactNode
  search: string
  onSearchChange: (value: string) => void
  searchLabel: string
  searchPlaceholder?: string
  statusFilter?: {
    label: string
    value: string
    options: { value: string; label: string }[]
    onChange: (value: string) => void
  }
  feedback?: React.ReactNode
  emptyText: string
  hasItems: boolean
  children: React.ReactNode
  footer?: React.ReactNode
  className?: string
}

export function RecordSidebar({
  ariaLabel,
  heading,
  count,
  desktopCollapsed,
  mobileOpen,
  onCloseMobile,
  triggerRef,
  primaryAction,
  headerAction,
  search,
  onSearchChange,
  searchLabel,
  searchPlaceholder = '搜索记录名称或编号…',
  statusFilter,
  feedback,
  emptyText,
  hasItems,
  children,
  footer,
  className = '',
}: RecordSidebarProps) {
  React.useEffect(() => {
    if (!mobileOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseMobile()
        triggerRef?.current?.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [mobileOpen, onCloseMobile, triggerRef])

  return <>
    {mobileOpen && <div className="record-sidebar-backdrop" aria-hidden="true" onClick={onCloseMobile} />}
    <aside className={`record-sidebar${desktopCollapsed ? ' is-desktop-collapsed' : ''}${mobileOpen ? ' is-mobile-open' : ''}${className ? ` ${className}` : ''}`} aria-label={ariaLabel}>
      <div className="record-sidebar-head">
        <div className="record-sidebar-title">
          <h2>{heading}</h2>
          <span className="record-sidebar-count">{count}</span>
        </div>
        <div className="record-sidebar-head-actions">
          {headerAction}
          <button type="button" className="record-sidebar-icon-btn record-sidebar-mobile-close" aria-label="关闭记录抽屉" title="关闭记录抽屉" onClick={() => { onCloseMobile(); triggerRef?.current?.focus() }}><X size={15} aria-hidden="true" /></button>
        </div>
      </div>
      {primaryAction && <div className="record-sidebar-create">{primaryAction}</div>}
      <div className="record-sidebar-filters">
        <div className="record-sidebar-search">
          <Search size={14} aria-hidden="true" />
          <input aria-label={searchLabel} type="search" placeholder={searchPlaceholder} value={search} onChange={event => onSearchChange(event.target.value)} />
        </div>
        {statusFilter && <FilterSelect label={statusFilter.label} value={statusFilter.value} options={statusFilter.options} onChange={statusFilter.onChange} />}
      </div>
      {feedback}
      <div className="record-sidebar-list">
        {!hasItems ? <p className="record-sidebar-empty">{emptyText}</p> : children}
      </div>
      {footer && <div className="record-sidebar-footer">{footer}</div>}
    </aside>
  </>
}
