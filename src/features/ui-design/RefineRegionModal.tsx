import * as React from 'react'
import { Check, ChevronDown, ChevronRight, History, Layers, Sparkles, X } from 'lucide-react'
import type { UiAsset, UiAssetRef, UiDesignCandidate, UiDesignNode, UiStyle } from '../../../shared/ui-design'
import { ModelPicker, type ModelOption } from '../../components/ModelPicker'

interface RefineRegionModalProps {
  open: boolean
  busy: boolean
  artboardName: string
  targetNodes: readonly UiDesignNode[]
  baseCandidate?: UiDesignCandidate
  activeStyle?: UiStyle
  assets: UiAsset[]
  defaultModelId: string
  models: ModelOption[]
  onClose: () => void
  onSubmit: (payload: {
    prompt: string
    modelId: string
    requiredAssets: UiAssetRef[]
    referenceAssets: UiAssetRef[]
    baseCandidateId?: string
  }) => Promise<void>
}

const quickRefineChips = [
  { label: '优化排版层次与间距', text: '保持原有业务信息不变，优化该区域的视觉层次、留白间距与对齐方式，使主次更清晰。' },
  { label: '重构为紧凑栅格卡片', text: '将该区域重构为更紧凑清晰的横向卡片栅格布局，补充关键指标副文案与状态标识。' },
  { label: '补齐交互与筛选操作', text: '在保持风格一致的前提下，补充常用的快捷操作按钮、筛选或状态反馈元素。' },
  { label: '精简文案强化 CTA', text: '精简冗长文案，突出核心标题和主要行动按钮（CTA），提升扫读效率。' },
]

export function RefineRegionModal({
  open,
  busy,
  artboardName,
  targetNodes,
  baseCandidate,
  activeStyle,
  assets,
  defaultModelId,
  models,
  onClose,
  onSubmit,
}: RefineRegionModalProps) {
  const [prompt, setPrompt] = React.useState('')
  const [modelId, setModelId] = React.useState<string>(defaultModelId || 'auto')
  const [assetsExpanded, setAssetsExpanded] = React.useState(false)
  const [requiredIds, setRequiredIds] = React.useState<Set<string>>(() => new Set())
  const [referenceIds, setReferenceIds] = React.useState<Set<string>>(() => new Set())
  const textareaRef = React.useRef<HTMLTextAreaElement>(null)

  React.useEffect(() => {
    if (!open) return
    setPrompt('')
    setModelId(defaultModelId || 'auto')
    setRequiredIds(new Set(baseCandidate?.requiredAssets.map(a => a.assetId) ?? []))
    setReferenceIds(new Set(baseCandidate?.referenceAssets.map(a => a.assetId) ?? []))
    setAssetsExpanded(Boolean(baseCandidate?.requiredAssets.length))
    window.requestAnimationFrame(() => textareaRef.current?.focus())
  }, [open, defaultModelId, baseCandidate])

  React.useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  const activeAssets = assets.filter(a => a.status === 'active' && a.versions.length > 0)
  const isMulti = targetNodes.length > 1
  const priorTurns = baseCandidate
    ? (baseCandidate.refinementHistory?.length
      ? baseCandidate.refinementHistory
      : [{ prompt: baseCandidate.prompt, at: baseCandidate.createdAt }])
    : []

  const toggleAsset = (assetId: string, bucket: 'required' | 'reference') => {
    if (bucket === 'required') {
      setRequiredIds(prev => {
        const next = new Set(prev)
        if (next.has(assetId)) next.delete(assetId)
        else next.add(assetId)
        return next
      })
      setReferenceIds(prev => {
        const next = new Set(prev)
        next.delete(assetId)
        return next
      })
    } else {
      setReferenceIds(prev => {
        const next = new Set(prev)
        if (next.has(assetId)) next.delete(assetId)
        else next.add(assetId)
        return next
      })
      setRequiredIds(prev => {
        const next = new Set(prev)
        next.delete(assetId)
        return next
      })
    }
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!prompt.trim()) return
    const toRefs = (ids: Set<string>): UiAssetRef[] => activeAssets
      .filter(a => ids.has(a.id))
      .map(a => ({ assetId: a.id, versionId: a.versions.at(-1)!.versionId, kind: a.kind }))
    await onSubmit({
      prompt: prompt.trim(),
      modelId: modelId || defaultModelId || 'auto',
      requiredAssets: toRefs(requiredIds),
      referenceAssets: toRefs(referenceIds),
      ...(baseCandidate ? { baseCandidateId: baseCandidate.id } : {}),
    })
  }

  return <div className="ui-modal-backdrop" role="presentation" onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="ui-modal-panel ui-refine-modal" role="dialog" aria-modal="true" aria-labelledby="refine-region-title">
      <div className="ui-modal-head">
        <div>
          <h2 id="refine-region-title">
            <Sparkles size={17} aria-hidden="true" />
            {baseCandidate
              ? `继续微调局部候选（第 ${priorTurns.length + 1} 轮）`
              : isMulti
                ? `AI 合并 / 优化已选 ${targetNodes.length} 个同级节点`
                : `AI 优化局部区域：${targetNodes[0]?.name ?? '目标节点'}`}
          </h2>
          <p className="ui-muted-note">
            仅替换选中节点子树，画板「{artboardName}」的其余区域保持字节级不变；完成后在画布原地对比，确认后再应用并支持 Ctrl+Z 撤销。
          </p>
        </div>
        <button type="button" className="record-sidebar-icon-btn" aria-label="关闭局部优化弹窗" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <form className="ui-modal-body" onSubmit={handleSubmit}>
        <div className="ui-refine-target-summary">
          <Layers size={14} aria-hidden="true" />
          <div className="ui-refine-target-chips">
            {targetNodes.map(node => (
              <span key={node.id} className="ui-refine-target-chip">
                <strong>{node.name}</strong>
                <small>{node.type}</small>
              </span>
            ))}
          </div>
        </div>

        {priorTurns.length > 0 && (
          <div className="ui-refine-history-box" aria-label="已有微调轮次记录">
            <div className="ui-refine-history-head">
              <History size={13} aria-hidden="true" />
              <span>将在第 {priorTurns.length} 轮候选结果上继续增量微调</span>
            </div>
            <ol className="ui-refine-history-list">
              {priorTurns.map((turn, idx) => (
                <li key={`${turn.at}-${idx}`}>
                  <strong>第 {idx + 1} 轮：</strong>
                  <span>{turn.prompt}</span>
                  {turn.summary && <em>（{turn.summary}）</em>}
                </li>
              ))}
            </ol>
          </div>
        )}

        <div className="ui-field">
          <label htmlFor="refine-region-prompt">局部优化要求</label>
          <div className="ui-template-chips">
            {quickRefineChips.map(chip => (
              <button key={chip.label} type="button" className="ui-chip-btn" onClick={() => setPrompt(chip.text)}>
                {chip.label}
              </button>
            ))}
          </div>
          <textarea
            ref={textareaRef}
            id="refine-region-prompt"
            rows={4}
            required
            value={prompt}
            placeholder={isMulti
              ? '说明希望如何合并或重排这组同级元素，例如：将两张卡片合并为左右分栏的重点概览区，并补充环比趋势…'
              : '说明希望如何调整该局部区域的排版、内容或组件组合，例如：把筛选栏改成两行紧凑布局并加入“导出”次按钮…'}
            onChange={e => setPrompt(e.target.value)}
          />
        </div>

        <div className="ui-field">
          <span className="ui-field-caption">模型选择</span>
          <ModelPicker
            label="局部优化模型"
            value={modelId}
            models={models}
            hasImages={false}
            disabled={busy}
            onSelect={setModelId}
          />
        </div>

        <div className="ui-refine-assets-toggle">
          <button
            type="button"
            className="ui-secondary-btn ui-refine-collapse-trigger"
            aria-expanded={assetsExpanded}
            onClick={() => setAssetsExpanded(v => !v)}
          >
            {assetsExpanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
            <span>引入资产库元素（可选{requiredIds.size + referenceIds.size > 0 ? ` · 已选 ${requiredIds.size + referenceIds.size} 项` : ''}）</span>
          </button>
          {assetsExpanded && (
            <div className="ui-asset-pick-list">
              {activeAssets.map(asset => {
                const latest = asset.versions.at(-1)!
                const incompatible = Boolean(activeStyle && latest.compatibleStyleIds?.length && !latest.compatibleStyleIds.includes(activeStyle.id))
                const isRequired = requiredIds.has(asset.id)
                const isRef = referenceIds.has(asset.id)
                return <div key={asset.id} className={`ui-asset-pick-row${incompatible ? ' is-incompatible' : ''}`}>
                  <div className="ui-asset-pick-info">
                    <strong>{asset.name}</strong>
                    <small>v{latest.versionNumber} · {asset.kind}{incompatible ? ' · 与当前风格不兼容' : ''}</small>
                  </div>
                  <div className="ui-asset-pick-controls">
                    <button
                      type="button"
                      className={`ui-pick-toggle${isRequired ? ' is-required' : ''}`}
                      aria-pressed={isRequired}
                      onClick={() => toggleAsset(asset.id, 'required')}
                    >
                      {isRequired && <Check size={12} aria-hidden="true" />}
                      <span>必用</span>
                    </button>
                    <button
                      type="button"
                      className={`ui-pick-toggle${isRef ? ' is-reference' : ''}`}
                      aria-pressed={isRef}
                      onClick={() => toggleAsset(asset.id, 'reference')}
                    >
                      {isRef && <Check size={12} aria-hidden="true" />}
                      <span>参考</span>
                    </button>
                  </div>
                </div>
              })}
            </div>
          )}
        </div>

        <div className="ui-modal-foot">
          <button type="button" className="ui-secondary-btn" onClick={onClose}>取消</button>
          <button type="submit" className="primary-button ui-compact-btn" disabled={busy || !prompt.trim()}>
            <Sparkles size={15} aria-hidden="true" />
            <span>{busy ? '正在提交…' : baseCandidate ? '开始新一轮微调' : '开始局部优化'}</span>
          </button>
        </div>
      </form>
    </div>
  </div>
}
