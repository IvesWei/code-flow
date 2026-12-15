import * as React from 'react'
import { createPortal } from 'react-dom'
import { filterSlashCommands, type SlashCommandItem } from './slash-commands'

interface SlashCommandMenuProps {
  open: boolean
  commands: readonly SlashCommandItem[]
  query: string
  anchorRect: { left: number; top: number; bottom: number } | null
  activeIndex: number
  onSelect: (item: SlashCommandItem) => void
  onHover: (index: number) => void
  onClose: () => void
}

export function SlashCommandMenu({
  open,
  commands,
  query,
  anchorRect,
  activeIndex,
  onSelect,
  onHover,
  onClose,
}: SlashCommandMenuProps) {
  const items = React.useMemo(() => filterSlashCommands(commands, query), [commands, query])
  const menuRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) onClose()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open, onClose])

  if (!open || !anchorRect) return null

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const menuWidth = Math.min(300, vw - 16)
  const left = Math.max(8, Math.min(anchorRect.left, vw - menuWidth - 8))
  const spaceBelow = vh - anchorRect.bottom - 12
  const openUpward = spaceBelow < 240 && anchorRect.top > 260
  const maxHeight = Math.max(160, Math.min(340, openUpward ? anchorRect.top - 16 : spaceBelow))
  const top = openUpward ? Math.max(8, anchorRect.top - maxHeight - 6) : Math.min(vh - 180, anchorRect.bottom + 6)

  const groups: string[] = []
  for (const item of items) {
    if (!groups.includes(item.group)) groups.push(item.group)
  }
  let runningIdx = 0

  return createPortal(
    <div
      ref={menuRef}
      className="prd-rt-slash-popover"
      role="listbox"
      aria-label="插入文档块命令菜单"
      style={{ left, top, width: menuWidth, maxHeight }}
      onMouseDown={e => e.preventDefault()}
    >
      <div className="prd-rt-slash-header">
        <span>输入关键词筛选 · ↑↓ 选择 · Enter 插入</span>
        {query && <code>/{query}</code>}
      </div>
      {items.length === 0 ? (
        <p className="prd-rt-slash-empty">没有匹配的文档块类型</p>
      ) : (
        groups.map(groupName => {
          const groupItems = items.filter(item => item.group === groupName)
          if (!groupItems.length) return null
          return (
            <div key={groupName} className="prd-rt-slash-group" role="group" aria-label={groupName}>
              <div className="prd-rt-slash-group-label">{groupName}</div>
              {groupItems.map(item => {
                const idx = runningIdx++
                const Icon = item.icon
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={idx === activeIndex}
                    className={`prd-rt-slash-item${idx === activeIndex ? ' is-active' : ''}`}
                    onMouseEnter={() => onHover(idx)}
                    onClick={() => onSelect(item)}
                  >
                    <span className="prd-rt-slash-icon" aria-hidden="true"><Icon size={15} /></span>
                    <span className="prd-rt-slash-copy">
                      <strong>{item.title}</strong>
                      <small>{item.description}</small>
                    </span>
                  </button>
                )
              })}
            </div>
          )
        })
      )}
    </div>,
    document.body,
  )
}
