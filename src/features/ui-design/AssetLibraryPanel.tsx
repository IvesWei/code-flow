import * as React from 'react'
import { Archive, Check, Component, Image as ImageIcon, LoaderCircle, Plus, RotateCcw, Search, Shapes, Sparkles, Upload, X } from 'lucide-react'
import type {
  UiAsset,
  UiAssetCandidate,
  UiAssetKind,
  UiComponentSpec,
  UiDesignJob,
  UiStyle,
} from '../../../shared/ui-design'
import { FilterSelect } from '../../components/FilterSelect'
import { ModelPicker, type ModelOption } from '../../components/ModelPicker'
import { uiDesignApi } from './api'
import { defaultFallbackTokens, svgToDataUrl } from './node-utils'

interface AssetLibraryPanelProps {
  assets: UiAsset[]
  styles: UiStyle[]
  candidates: UiAssetCandidate[]
  assetJobs: UiDesignJob[]
  models: ModelOption[]
  defaultModelId: string
  onRefresh: () => Promise<void>
  onError: (message: string) => void
  onNotice: (message: string) => void
}

const kindLabels: Record<UiAssetKind, string> = {
  icon: '图标',
  logo: 'Logo 元素',
  image: '图片',
  component: '组件',
}

const starterSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="m9 12 2 2 4-4"/></svg>'

const starterComponent: UiComponentSpec = {
  defaultWidth: 220,
  defaultHeight: 44,
  props: [
    { name: 'label', label: '文案', type: 'text', defaultValue: '示例组件文案' },
  ],
  variants: [
    { name: 'default', label: '默认态' },
    { name: 'accent', label: '强调态', styleOverrides: { borderToken: 'primary', backgroundToken: 'surfaceSubtle' } },
  ],
  root: {
    id: 'cmp-custom-root',
    type: 'frame',
    name: '组件容器',
    layout: { direction: 'horizontal', gap: 8, padding: { top: 8, right: 14, bottom: 8, left: 14 }, alignItems: 'center' },
    style: { width: 'fill', height: 44, backgroundToken: 'surface', borderToken: 'border', borderWidth: 1, radiusToken: 'md' },
    children: [
      { id: 'cmp-custom-text', type: 'text', name: '文本', text: '{{label}}', style: { fontSizeToken: 'sm', fontWeight: 600, textToken: 'ink' } },
    ],
  },
}

export function AssetLibraryPanel({
  assets,
  styles,
  candidates,
  assetJobs,
  models,
  defaultModelId,
  onRefresh,
  onError,
  onNotice,
}: AssetLibraryPanelProps) {
  const [search, setSearch] = React.useState('')
  const [kindFilter, setKindFilter] = React.useState('all')
  const [statusFilter, setStatusFilter] = React.useState('active')
  const [selectedId, setSelectedId] = React.useState<string>(() => assets[0]?.id ?? '')
  const [mode, setMode] = React.useState<'inspect' | 'create' | 'ai'>('inspect')
  const [busy, setBusy] = React.useState(false)

  // Manual create / publish fields
  const [kind, setKind] = React.useState<UiAssetKind>('icon')
  const [name, setName] = React.useState('')
  const [description, setDescription] = React.useState('')
  const [tagsText, setTagsText] = React.useState('')
  const [notes, setNotes] = React.useState('')
  const [svgCode, setSvgCode] = React.useState(starterSvg)
  const [componentJson, setComponentJson] = React.useState(() => JSON.stringify(starterComponent, null, 2))
  const [imageFile, setImageFile] = React.useState<File | null>(null)
  const [compatibleStyleId, setCompatibleStyleId] = React.useState<string>('all')

  // AI candidate generation fields
  const [aiKind, setAiKind] = React.useState<'icon' | 'logo' | 'component'>('icon')
  const [aiCount, setAiCount] = React.useState(2)
  const [aiStyleId, setAiStyleId] = React.useState<string>(() => styles[0]?.id ?? '')
  const [aiModelId, setAiModelId] = React.useState<string>(defaultModelId || 'auto')
  const [aiPrompt, setAiPrompt] = React.useState('')

  React.useEffect(() => {
    if (!aiStyleId && styles[0]) setAiStyleId(styles[0].id)
  }, [aiStyleId, styles])

  const filtered = React.useMemo(() => assets.filter(asset => {
    if (kindFilter !== 'all' && asset.kind !== kindFilter) return false
    if (statusFilter !== 'all' && asset.status !== statusFilter) return false
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      const latestTags = asset.versions.at(-1)?.tags.join(' ') ?? ''
      return asset.name.toLowerCase().includes(q) || asset.description.toLowerCase().includes(q) || latestTags.toLowerCase().includes(q)
    }
    return true
  }), [assets, kindFilter, statusFilter, search])

  const selectedAsset = assets.find(item => item.id === selectedId) ?? filtered[0]
  const pendingCandidates = candidates.filter(c => c.status === 'pending')
  const runningAssetJob = assetJobs.find(j => j.status === 'running')

  React.useEffect(() => {
    if (mode !== 'inspect' || !selectedAsset) return
    if (selectedAsset.id !== selectedId) setSelectedId(selectedAsset.id)
    const latest = selectedAsset.versions.at(-1)!
    setKind(selectedAsset.kind)
    setName(selectedAsset.name)
    setDescription(selectedAsset.description)
    setTagsText(latest.tags.join(', '))
    setNotes(`发布 v${selectedAsset.latestVersionNumber + 1}`)
    setSvgCode(latest.svg ?? starterSvg)
    setComponentJson(latest.component ? JSON.stringify(latest.component, null, 2) : JSON.stringify(starterComponent, null, 2))
    setCompatibleStyleId(latest.compatibleStyleIds?.length === 1 ? latest.compatibleStyleIds[0] : 'all')
    setImageFile(null)
  }, [mode, selectedAsset, selectedId])

  const startCreate = () => {
    setMode('create')
    setKind('icon')
    setName('')
    setDescription('')
    setTagsText('ui, custom')
    setNotes('手工入库 v1')
    setSvgCode(starterSvg)
    setComponentJson(JSON.stringify(starterComponent, null, 2))
    setImageFile(null)
    setCompatibleStyleId('all')
  }

  const handleSaveAsset = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    try {
      const tags = tagsText.split(/[,，\s]+/).map(t => t.trim()).filter(Boolean)
      const compatibleStyleIds = compatibleStyleId === 'all' ? undefined : [compatibleStyleId]
      if (kind === 'image') {
        if (!imageFile) throw new Error('请选择要上传的图片文件 (PNG/JPG/WebP/SVG)')
        const form = new FormData()
        form.append('file', imageFile)
        if (name.trim()) form.append('name', name.trim())
        form.append('description', description)
        form.append('tags', JSON.stringify(tags))
        if (notes.trim()) form.append('notes', notes.trim())
        if (compatibleStyleIds) form.append('compatibleStyleIds', JSON.stringify(compatibleStyleIds))
        if (mode === 'inspect' && selectedAsset) {
          form.append('targetAssetId', selectedAsset.id)
          form.append('version', String(selectedAsset.version))
        }
        const saved = await uiDesignApi.uploadImageAsset(form)
        setMode('inspect')
        setSelectedId(saved.id)
        await onRefresh()
        onNotice(`已保存图片资产「${saved.name}」v${saved.latestVersionNumber}`)
      } else {
        const component = kind === 'component' ? JSON.parse(componentJson) : undefined
        const body = {
          name,
          description,
          tags,
          notes,
          ...(compatibleStyleIds ? { compatibleStyleIds } : {}),
          ...(kind === 'component' ? { component } : { svg: svgCode }),
        }
        if (mode === 'create') {
          const created = await uiDesignApi.createAsset({ ...body, kind })
          setMode('inspect')
          setSelectedId(created.id)
          await onRefresh()
          onNotice(`已创建${kindLabels[kind]}「${created.name}」v1`)
        } else if (selectedAsset) {
          const updated = await uiDesignApi.publishAssetVersion(selectedAsset.id, { ...body, version: selectedAsset.version })
          await onRefresh()
          onNotice(`已发布资产「${updated.name}」v${updated.latestVersionNumber}，已有设计稿保持原版本`)
        }
      }
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : '保存资产失败')
    } finally {
      setBusy(false)
    }
  }

  const handleGenerateCandidates = async (event: React.FormEvent) => {
    event.preventDefault()
    const style = styles.find(s => s.id === aiStyleId) ?? styles[0]
    if (!style) {
      onError('请先在风格库中创建至少一套风格')
      return
    }
    setBusy(true)
    try {
      await uiDesignApi.generateAssetCandidates({
        kind: aiKind,
        count: aiCount,
        prompt: aiPrompt,
        styleId: style.id,
        styleVersionId: style.versions.at(-1)!.versionId,
        modelId: aiModelId || defaultModelId || 'auto',
      })
      await onRefresh()
      onNotice('已提交 AI 资产候选生成任务，生成后需人工审核方可入库')
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : '提交 AI 资产生成失败')
    } finally {
      setBusy(false)
    }
  }

  const handleReviewCandidate = async (candidate: UiAssetCandidate, action: 'approve' | 'reject') => {
    setBusy(true)
    try {
      const result = await uiDesignApi.reviewAssetCandidate(candidate.id, { version: candidate.version, action })
      await onRefresh()
      if (action === 'approve' && result.asset) {
        setSelectedId(result.asset.id)
        onNotice(`候选「${candidate.name}」已审核入库，可在画布与 AI 生成中复用`)
      } else {
        onNotice(`已驳回候选「${candidate.name}」`)
      }
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : '审核候选资产失败')
    } finally {
      setBusy(false)
    }
  }

  const toggleArchive = async () => {
    if (!selectedAsset) return
    setBusy(true)
    try {
      const nextStatus = selectedAsset.status === 'active' ? 'archived' : 'active'
      await uiDesignApi.setAssetStatus(selectedAsset.id, selectedAsset.version, nextStatus)
      await onRefresh()
      onNotice(nextStatus === 'archived' ? '已归档资产' : '已恢复资产')
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : '更新资产状态失败')
    } finally {
      setBusy(false)
    }
  }

  return <section className="ui-library-layout" aria-label="资产库管理">
    <aside className="ui-library-list-pane">
      <div className="ui-library-filter-bar ui-asset-filters">
        <div className="ui-search-field">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={search}
            aria-label="搜索资产"
            placeholder="搜索图标、Logo、组件或标签"
            onChange={e => setSearch(e.target.value)}
          />
        </div>
        <FilterSelect
          label="资产类型"
          value={kindFilter}
          options={[
            { value: 'all', label: '全部类型' },
            { value: 'icon', label: '图标' },
            { value: 'logo', label: 'Logo 元素' },
            { value: 'image', label: '图片' },
            { value: 'component', label: '组件库' },
          ]}
          onChange={setKindFilter}
        />
        <FilterSelect
          label="资产状态"
          value={statusFilter}
          options={[
            { value: 'active', label: '启用中' },
            { value: 'archived', label: '已归档' },
            { value: 'all', label: '全部状态' },
          ]}
          onChange={setStatusFilter}
        />
      </div>

      <div className="ui-asset-list-actions">
        <button type="button" className="primary-button ui-compact-btn" onClick={startCreate}>
          <Plus size={15} aria-hidden="true" />
          <span>手工入库</span>
        </button>
        <button type="button" className={`ui-secondary-btn${mode === 'ai' ? ' is-active' : ''}`} onClick={() => setMode('ai')}>
          <Sparkles size={15} aria-hidden="true" />
          <span>AI 生成候选{pendingCandidates.length > 0 ? ` (${pendingCandidates.length})` : ''}</span>
        </button>
      </div>

      <div className="ui-asset-grid">
        {filtered.length === 0 && <p className="ui-empty-hint">暂无匹配资产</p>}
        {filtered.map(asset => {
          const latest = asset.versions.at(-1)!
          const active = mode === 'inspect' && selectedAsset?.id === asset.id
          return <button
            key={asset.id}
            type="button"
            className={`ui-asset-card${active ? ' is-selected' : ''}`}
            onClick={() => { setMode('inspect'); setSelectedId(asset.id) }}
          >
            <div className="ui-asset-thumb" aria-hidden="true">
              {latest.svg ? (
                <img src={svgToDataUrl(latest.svg, '#286b4e')} alt="" />
              ) : latest.imageFile ? (
                <img src={uiDesignApi.fileUrl(latest.imageFile.fileId)} alt="" />
              ) : (
                <Component size={22} />
              )}
            </div>
            <div className="ui-asset-card-meta">
              <div className="ui-asset-card-head">
                <strong>{asset.name}</strong>
                <span className="ui-version-tag">v{asset.latestVersionNumber}</span>
              </div>
              <small>{kindLabels[asset.kind]} · {latest.source === 'ai-approved' ? 'AI 审核入库' : latest.source === 'preset' ? '预置' : '手工'}</small>
            </div>
          </button>
        })}
      </div>
    </aside>

    <div className="ui-library-detail-pane">
      {mode === 'ai' ? (
        <div className="ui-asset-ai-pane">
          <div className="ui-detail-head">
            <div>
              <h2>AI 生成风格化资产候选</h2>
              <p className="ui-muted-note">按已维护的风格变量生成图标、Logo 元素或组件规范候选；仅在人工审核入库后才进入共享资产库。</p>
            </div>
          </div>

          <form className="ui-style-editor" onSubmit={handleGenerateCandidates}>
            <div className="ui-form-grid">
              <div className="ui-field">
                <span className="ui-field-caption">候选类型</span>
                <FilterSelect
                  label="候选资产类型"
                  value={aiKind}
                  options={[
                    { value: 'icon', label: '图标 (安全矢量 SVG)' },
                    { value: 'logo', label: 'Logo 元素 (安全矢量 SVG)' },
                    { value: 'component', label: '组件规范 (含变体与属性)' },
                  ]}
                  onChange={v => setAiKind(v as 'icon' | 'logo' | 'component')}
                />
              </div>
              <div className="ui-field">
                <span className="ui-field-caption">遵循风格</span>
                <FilterSelect
                  label="绑定风格"
                  value={aiStyleId}
                  options={styles.filter(s => s.status === 'active').map(s => ({
                    value: s.id,
                    label: `${s.name} (v${s.latestVersionNumber})`,
                  }))}
                  onChange={setAiStyleId}
                />
              </div>
              <div className="ui-field">
                <label htmlFor="ai-asset-count">候选数量 (1-4)</label>
                <input id="ai-asset-count" type="number" min={1} max={4} value={aiCount} onChange={e => setAiCount(Math.max(1, Math.min(4, Number(e.target.value) || 1)))} />
              </div>
              <div className="ui-field">
                <span className="ui-field-caption">生成模型</span>
                <ModelPicker
                  label="AI 资产生成模型"
                  value={aiModelId}
                  models={models}
                  hasImages={false}
                  disabled={busy}
                  onSelect={setAiModelId}
                />
              </div>
              <div className="ui-field ui-field-wide">
                <label htmlFor="ai-asset-prompt">资产设计描述</label>
                <textarea
                  id="ai-asset-prompt"
                  rows={3}
                  required
                  value={aiPrompt}
                  placeholder="例如：生成 2 个 24x24 线性风格电商仓储图标（订单包裹、物流发货），stroke-width 2px，圆角端点。"
                  onChange={e => setAiPrompt(e.target.value)}
                />
              </div>
            </div>
            <div className="ui-detail-actions">
              <button type="submit" className="primary-button ui-compact-btn" disabled={busy || Boolean(runningAssetJob)}>
                {runningAssetJob ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <Sparkles size={15} aria-hidden="true" />}
                <span>{runningAssetJob ? '正在生成候选…' : '生成候选资产'}</span>
              </button>
            </div>
          </form>

          {assetJobs.length > 0 && (
            <div className="ui-job-strip">
              <strong>近期资产生成任务</strong>
              {assetJobs.slice(0, 3).map(job => (
                <div key={job.id} className="ui-job-row" data-status={job.status}>
                  <span>{job.targetAssetKind ? kindLabels[job.targetAssetKind] : '资产'} · {job.prompt.slice(0, 48)}</span>
                  <small>{job.status === 'running' ? '运行中…' : job.status === 'completed' ? `已完成 (${job.assetCandidateIds?.length ?? 0} 条候选)` : job.error || job.status}</small>
                </div>
              ))}
            </div>
          )}

          <div className="ui-candidate-review-list">
            <h3>待审核候选资产 ({pendingCandidates.length})</h3>
            {pendingCandidates.length === 0 && <p className="ui-empty-hint">暂无待审核候选。提交生成任务后，候选会显示在此处供审查。</p>}
            {pendingCandidates.map(candidate => (
              <article key={candidate.id} className="ui-candidate-card">
                <div className="ui-candidate-preview">
                  {candidate.svg ? (
                    <img src={svgToDataUrl(candidate.svg, defaultFallbackTokens.colors.primary)} alt={candidate.name} />
                  ) : (
                    <Component size={28} aria-hidden="true" />
                  )}
                </div>
                <div className="ui-candidate-body">
                  <div className="ui-asset-card-head">
                    <strong>{candidate.name}</strong>
                    <span className="ui-version-tag">{kindLabels[candidate.kind]}</span>
                  </div>
                  <p>{candidate.description || '无描述'}</p>
                  <div className="ui-tag-row">
                    {candidate.tags.map(tag => <span key={tag} className="ui-tag-chip">{tag}</span>)}
                    {candidate.component && <span className="ui-tag-chip">{candidate.component.variants.length} 变体 · {candidate.component.props.length} 属性</span>}
                  </div>
                </div>
                <div className="ui-candidate-actions">
                  <button type="button" className="primary-button ui-compact-btn" disabled={busy} onClick={() => void handleReviewCandidate(candidate, 'approve')}>
                    <Check size={14} aria-hidden="true" />
                    <span>审核入库</span>
                  </button>
                  <button type="button" className="ui-secondary-btn" disabled={busy} onClick={() => void handleReviewCandidate(candidate, 'reject')}>
                    <X size={14} aria-hidden="true" />
                    <span>驳回</span>
                  </button>
                </div>
              </article>
            ))}
          </div>
        </div>
      ) : (
        <form className="ui-style-editor" onSubmit={handleSaveAsset}>
          <div className="ui-detail-head">
            <div>
              <h2>{mode === 'create' ? '手工入库资产' : selectedAsset?.name || '选择一个资产'}</h2>
              <p className="ui-muted-note">
                {mode === 'create'
                  ? '支持安全矢量 SVG 图标/Logo、PNG/JPG/WebP 图片上传，或含变体与属性的结构化组件。'
                  : '发布新版本后，已有设计稿仍保持原引用版本，可在编辑器属性栏显式选择升级。'}
              </p>
            </div>
            <div className="ui-detail-actions">
              {mode === 'inspect' && selectedAsset && (
                <button type="button" className="ui-secondary-btn" disabled={busy} onClick={() => void toggleArchive()}>
                  {selectedAsset.status === 'active' ? <Archive size={15} aria-hidden="true" /> : <RotateCcw size={15} aria-hidden="true" />}
                  <span>{selectedAsset.status === 'active' ? '归档' : '恢复'}</span>
                </button>
              )}
              <button type="submit" className="primary-button ui-compact-btn" disabled={busy || (mode === 'inspect' && !selectedAsset)}>
                <Check size={15} aria-hidden="true" />
                <span>{mode === 'create' ? '创建资产 v1' : `发布新版本 v${(selectedAsset?.latestVersionNumber ?? 0) + 1}`}</span>
              </button>
            </div>
          </div>

          <div className="ui-form-grid">
            {mode === 'create' && (
              <div className="ui-field">
                <span className="ui-field-caption">资产类型</span>
                <FilterSelect
                  label="新建资产类型"
                  value={kind}
                  options={[
                    { value: 'icon', label: '图标 (安全 SVG)' },
                    { value: 'logo', label: 'Logo 元素 (安全 SVG)' },
                    { value: 'image', label: '图片文件 (上传)' },
                    { value: 'component', label: '可复用组件 (JSON 规范)' },
                  ]}
                  onChange={v => setKind(v as UiAssetKind)}
                />
              </div>
            )}
            <div className="ui-field">
              <label htmlFor="asset-name">资产名称</label>
              <input id="asset-name" type="text" required value={name} onChange={e => setName(e.target.value)} placeholder="如：搜索框、订单状态标签、主徽标" />
            </div>
            <div className="ui-field">
              <span className="ui-field-caption">风格兼容约束</span>
              <FilterSelect
                label="风格兼容范围"
                value={compatibleStyleId}
                options={[
                  { value: 'all', label: '通用（兼容全部风格）' },
                  ...styles.map(s => ({ value: s.id, label: `仅兼容：${s.name}` })),
                ]}
                onChange={setCompatibleStyleId}
              />
            </div>
            <div className="ui-field">
              <label htmlFor="asset-tags">标签（逗号分隔）</label>
              <input id="asset-tags" type="text" value={tagsText} onChange={e => setTagsText(e.target.value)} placeholder="search, toolbar, order" />
            </div>
            <div className="ui-field ui-field-wide">
              <label htmlFor="asset-desc">用途说明</label>
              <input id="asset-desc" type="text" value={description} onChange={e => setDescription(e.target.value)} placeholder="说明适用位置与视觉约定，AI 生成设计稿时会参考" />
            </div>
            <div className="ui-field ui-field-wide">
              <label htmlFor="asset-notes">版本备注</label>
              <input id="asset-notes" type="text" value={notes} onChange={e => setNotes(e.target.value)} placeholder="记录此次版本变更要点" />
            </div>
          </div>

          {(kind === 'icon' || kind === 'logo') && (
            <div className="ui-svg-editor-box">
              <div className="ui-svg-preview-stage">
                <Shapes size={14} aria-hidden="true" />
                <span>矢量预览（服务端将按白名单净化 SVG）</span>
                <div className="ui-svg-preview-frame">
                  <img src={svgToDataUrl(svgCode, '#286b4e')} alt="SVG 预览" />
                </div>
              </div>
              <div className="ui-field">
                <label htmlFor="asset-svg">SVG 矢量代码</label>
                <textarea id="asset-svg" rows={7} className="ui-code-textarea" value={svgCode} onChange={e => setSvgCode(e.target.value)} />
              </div>
            </div>
          )}

          {kind === 'image' && (
            <div className="ui-image-upload-panel">
              {mode === 'inspect' && selectedAsset?.versions.at(-1)?.imageFile && (
                <div className="ui-existing-image-preview">
                  <img src={uiDesignApi.fileUrl(selectedAsset.versions.at(-1)!.imageFile!.fileId)} alt={selectedAsset.name} />
                  <span>当前版本 v{selectedAsset.latestVersionNumber}：{selectedAsset.versions.at(-1)!.imageFile!.fileName}</span>
                </div>
              )}
              <div className="ui-field">
                <label htmlFor="asset-image-file"><Upload size={14} aria-hidden="true" /> 选择图片文件 (PNG / JPG / WebP / SVG，≤ 4MB)</label>
                <input
                  id="asset-image-file"
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml"
                  onChange={e => setImageFile(e.target.files?.[0] ?? null)}
                />
                {imageFile && <small className="ui-muted-note"><ImageIcon size={13} aria-hidden="true" /> 已选：{imageFile.name}</small>}
              </div>
            </div>
          )}

          {kind === 'component' && (
            <div className="ui-field">
              <label htmlFor="asset-component-json">组件规范 JSON（包含 root 节点树、props 属性定义、variants 变体）</label>
              <textarea
                id="asset-component-json"
                rows={14}
                className="ui-code-textarea"
                value={componentJson}
                onChange={e => setComponentJson(e.target.value)}
              />
            </div>
          )}
        </form>
      )}
    </div>
  </section>
}
