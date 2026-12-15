import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, LoaderCircle } from 'lucide-react'

export interface ModelOption {
  id: string
  name: string
  provider?: string
  providerLabel?: string
  providerKind?: 'copilot' | 'openai-compatible'
  policy?: string
  vision: boolean
  tools?: boolean
  reasoning?: boolean
  contextWindow?: number
  multiplier?: number
  supportsAgentSession?: boolean
}

interface ModelPickerProps {
  value: string
  models?: ModelOption[]
  hasImages: boolean
  /** When true (e.g. stateful coding runtime), non-agent-session providers are visibly disabled. */
  requireAgentSession?: boolean
  disabled?: boolean
  loading?: boolean
  onSelect: (modelId: string) => void
  label: string
}

export function ModelPicker({ value, models, hasImages, requireAgentSession = false, disabled, loading, onSelect, label }: ModelPickerProps) {
  const menu = useRef<HTMLDetailsElement>(null)
  const [openUp, setOpenUp] = useState(false)
  const selected = models?.find((model) => model.id === value)

  const grouped = useMemo(() => {
    const items = (models || []).filter((model) => model.id !== 'auto')
    const groups = new Map<string, { key: string; label: string; items: ModelOption[] }>()
    for (const item of items) {
      const key = item.provider || 'copilot'
      const groupLabel = item.providerLabel || (key === 'copilot' ? 'GitHub Copilot' : key)
      const existing = groups.get(key)
      if (existing) existing.items.push(item)
      else groups.set(key, { key, label: groupLabel, items: [item] })
    }
    return [...groups.values()]
  }, [models])

  const multiProvider = grouped.length > 1

  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [])

  const selectedDisplay = value === 'auto'
    ? '自动选择'
    : selected
      ? (multiProvider && selected.providerLabel && selected.provider !== 'copilot' ? `${selected.providerLabel} · ${selected.name}` : selected.name)
      : value

  const renderModelButton = (model: ModelOption) => {
    const unavailable = (model.policy === 'disabled' || model.policy === 'unconfigured')
      ? '不可用'
      : requireAgentSession && model.supportsAgentSession === false
        ? '仅支持轻量生成'
        : hasImages && !model.vision
          ? '不支持图片'
          : ''
    return <button type="button" key={model.id} disabled={!!unavailable || disabled} className={value === model.id ? 'selected' : ''} onClick={() => {
      menu.current?.removeAttribute('open')
      if (model.id !== value) onSelect(model.id)
    }}>
      <span className="model-option-name">{model.name}</span>
      {!unavailable && model.reasoning && <small className="model-option-tag">推理</small>}
      {model.multiplier !== undefined && <small>{model.multiplier}x</small>}
      {unavailable && <small>{unavailable}</small>}
      {value === model.id && <Check size={14} />}
    </button>
  }

  return <details className={`model-picker${openUp ? ' open-up' : ''}`} ref={menu} onToggle={(event) => {
    if (event.currentTarget.open) {
      const box = event.currentTarget.getBoundingClientRect()
      setOpenUp(window.innerHeight - box.bottom < Math.min(270, window.innerHeight / 2) && box.top > window.innerHeight - box.bottom)
    }
  }} onKeyDown={(event) => {
    if (event.key === 'Escape') { menu.current?.removeAttribute('open'); menu.current?.querySelector('summary')?.focus() }
  }}>
    <summary aria-label={label} aria-disabled={disabled || undefined} onClick={(event) => { if (disabled) event.preventDefault() }}>
      <span>{selectedDisplay}</span>
      {loading ? <LoaderCircle className="spin" size={15} /> : <ChevronDown size={16} />}
    </summary>
    <div className="model-picker-options" role="group" aria-label={label}>
      {renderModelButton({ id: 'auto', name: '自动选择', vision: true })}
      {multiProvider
        ? grouped.map(group => (
          <div key={group.key} className="model-provider-section" role="group" aria-label={group.label}>
            <div className="model-provider-heading">{group.label}</div>
            {group.items.map(renderModelButton)}
          </div>
        ))
        : grouped.flatMap(group => group.items).map(renderModelButton)}
    </div>
  </details>
}