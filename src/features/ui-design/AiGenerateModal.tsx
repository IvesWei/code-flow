import * as React from 'react'
import { Check, Sparkles, X } from 'lucide-react'
import type { UiArtboard, UiAsset, UiAssetRef, UiStyle } from '../../../shared/ui-design'
import { FilterSelect } from '../../components/FilterSelect'
import { ModelPicker, type ModelOption } from '../../components/ModelPicker'

interface AiGenerateModalProps {
  open: boolean
  busy: boolean
  styles: UiStyle[]
  assets: UiAsset[]
  artboards: UiArtboard[]
  selectedArtboardId?: string
  defaultStyleId: string
  defaultStyleVersionId: string
  defaultModelId: string
  models: ModelOption[]
  initialPrompt?: string
  onClose: () => void
  onSubmit: (payload: {
    prompt: string
    mode: 'new-artboard' | 'regenerate-artboard'
    targetArtboardId?: string
    styleId: string
    styleVersionId: string
    modelId: string
    requiredAssets: UiAssetRef[]
    referenceAssets: UiAssetRef[]
  }) => Promise<void>
}

const promptTemplates = [
  { label: '订单列表（含空态与加载态）', text: '生成运营后台订单列表页，包含顶部汇总指标卡、搜索筛选工具栏、状态标签与列表区域，并同时给出空态提示设计。' },
  { label: '新建与审核表单页', text: '生成桌面端创建与审核表单页，包含分组基础信息、操作按钮栏和清晰的状态反馈区域。' },
  { label: '移动端数据概览页', text: '生成 390px 移动端数据概览画板，包含品牌标识顶栏、关键指标卡片与快捷入口列表。' },
]

export function AiGenerateModal({
  open,
  busy,
  styles,
  assets,
  artboards,
  selectedArtboardId,
  defaultStyleId,
  defaultStyleVersionId,
  defaultModelId,
  models,
  initialPrompt = '',
  onClose,
  onSubmit,
}: AiGenerateModalProps) {
  const [mode, setMode] = React.useState<'new-artboard' | 'regenerate-artboard'>('new-artboard')
  const [targetArtboardId, setTargetArtboardId] = React.useState<string>(selectedArtboardId ?? artboards[0]?.id ?? '')
  const [styleId, setStyleId] = React.useState<string>(defaultStyleId)
  const [styleVersionId, setStyleVersionId] = React.useState<string>(defaultStyleVersionId)
  const [modelId, setModelId] = React.useState<string>(defaultModelId || 'auto')
  const [prompt, setPrompt] = React.useState<string>(initialPrompt)
  const [requiredIds, setRequiredIds] = React.useState<Set<string>>(() => new Set())
  const [referenceIds, setReferenceIds] = React.useState<Set<string>>(() => new Set())

  React.useEffect(() => {
    if (!open) return
    setStyleId(defaultStyleId)
    setStyleVersionId(defaultStyleVersionId)
    setTargetArtboardId(selectedArtboardId ?? artboards[0]?.id ?? '')
    if (initialPrompt && !prompt) setPrompt(initialPrompt)
  }, [open, defaultStyleId, defaultStyleVersionId, selectedArtboardId, artboards, initialPrompt, prompt])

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

  const activeStyles = styles.filter(s => s.status === 'active')
  const selectedStyle = styles.find(s => s.id === styleId) ?? activeStyles[0]
  const activeAssets = assets.filter(a => a.status === 'active' && a.versions.length > 0)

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
    if (!selectedStyle) return
    const toRefs = (ids: Set<string>): UiAssetRef[] => activeAssets
      .filter(a => ids.has(a.id))
      .map(a => ({ assetId: a.id, versionId: a.versions.at(-1)!.versionId, kind: a.kind }))
    await onSubmit({
      prompt,
      mode,
      ...(mode === 'regenerate-artboard' ? { targetArtboardId } : {}),
      styleId: selectedStyle.id,
      styleVersionId: selectedStyle.versions.some(v => v.versionId === styleVersionId) ? styleVersionId : selectedStyle.versions.at(-1)!.versionId,
      modelId: modelId || defaultModelId || 'auto',
      requiredAssets: toRefs(requiredIds),
      referenceAssets: toRefs(referenceIds),
    })
  }

  return <div className="ui-modal-backdrop" role="presentation" onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="ui-modal-panel" role="dialog" aria-modal="true" aria-labelledby="ai-generate-title">
      <div className="ui-modal-head">
        <div>
          <h2 id="ai-generate-title"><Sparkles size={17} aria-hidden="true" /> AI 生成可编辑设计稿</h2>
          <p className="ui-muted-note">结果以独立候选画板返回，不会覆盖你正在编辑的草稿；可对比并核对必用资产后再采纳。</p>
        </div>
        <button type="button" className="record-sidebar-icon-btn" aria-label="关闭弹窗" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <form className="ui-modal-body" onSubmit={handleSubmit}>
        <div className="ui-form-grid">
          <div className="ui-field">
            <span className="ui-field-caption">生成模式</span>
            <FilterSelect
              label="设计生成模式"
              value={mode}
              options={[
                { value: 'new-artboard', label: '新增画板（保留现有画板）' },
                ...(artboards.length > 0 ? [{ value: 'regenerate-artboard', label: '重生成指定画板' }] : []),
              ]}
              onChange={v => setMode(v as 'new-artboard' | 'regenerate-artboard')}
            />
          </div>

          {mode === 'regenerate-artboard' && artboards.length > 0 && (
            <div className="ui-field">
              <span className="ui-field-caption">目标画板</span>
              <FilterSelect
                label="要重生成的画板"
                value={targetArtboardId}
                options={artboards.map(b => ({ value: b.id, label: `${b.name} (${b.width}×${b.height})` }))}
                onChange={setTargetArtboardId}
              />
            </div>
          )}

          <div className="ui-field">
            <span className="ui-field-caption">风格</span>
            <FilterSelect
              label="选择设计风格"
              value={selectedStyle?.id ?? ''}
              options={activeStyles.map(s => ({ value: s.id, label: s.name }))}
              onChange={nextId => {
                setStyleId(nextId)
                const found = styles.find(s => s.id === nextId)
                if (found?.versions.length) setStyleVersionId(found.versions.at(-1)!.versionId)
              }}
            />
          </div>

          {selectedStyle && (
            <div className="ui-field">
              <span className="ui-field-caption">风格版本</span>
              <FilterSelect
                label="选择风格版本"
                value={styleVersionId}
                options={[...selectedStyle.versions].reverse().map(v => ({
                  value: v.versionId,
                  label: `v${v.versionNumber}${v.versionNumber === selectedStyle.latestVersionNumber ? ' (最新)' : ''}`,
                  description: v.summary,
                }))}
                onChange={setStyleVersionId}
              />
            </div>
          )}

          <div className="ui-field ui-field-wide">
            <span className="ui-field-caption">模型选择</span>
            <ModelPicker
              label="AI 设计生成模型"
              value={modelId}
              models={models}
              hasImages={false}
              disabled={busy}
              onSelect={setModelId}
            />
          </div>

          <div className="ui-field ui-field-wide">
            <label htmlFor="ai-design-prompt">页面与交互需求描述</label>
            <div className="ui-template-chips">
              {promptTemplates.map(tpl => (
                <button key={tpl.label} type="button" className="ui-chip-btn" onClick={() => setPrompt(tpl.text)}>
                  {tpl.label}
                </button>
              ))}
            </div>
            <textarea
              id="ai-design-prompt"
              rows={4}
              required
              value={prompt}
              placeholder="描述目标页面结构、核心业务数据、状态变体（如空态/加载态）以及布局偏好…"
              onChange={e => setPrompt(e.target.value)}
            />
          </div>
        </div>

        <fieldset className="ui-asset-selector-box">
          <legend>选择已维护资产：区分「必用资产」与「参考资产」</legend>
          <p className="ui-muted-note">必用资产由平台强制核验是否按精确版本引用，且与当前风格兼容；不兼容将明确报错，不会静默替换。</p>
          <div className="ui-asset-pick-list">
            {activeAssets.map(asset => {
              const latest = asset.versions.at(-1)!
              const incompatible = Boolean(selectedStyle && latest.compatibleStyleIds?.length && !latest.compatibleStyleIds.includes(selectedStyle.id))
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
        </fieldset>

        <div className="ui-modal-foot">
          <button type="button" className="ui-secondary-btn" onClick={onClose}>取消</button>
          <button type="submit" className="primary-button ui-compact-btn" disabled={busy || !selectedStyle}>
            <Sparkles size={15} aria-hidden="true" />
            <span>{busy ? '正在提交…' : '开始生成候选稿'}</span>
          </button>
        </div>
      </form>
    </div>
  </div>
}
