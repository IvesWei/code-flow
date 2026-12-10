import * as React from 'react'
import { Archive, Check, Layers, Palette, Plus, RotateCcw, Search } from 'lucide-react'
import type { UiColorTokenName, UiStyle, UiStyleTokens } from '../../../shared/ui-design'
import { FilterSelect } from '../../components/FilterSelect'
import { uiDesignApi } from './api'
import { colorTokenLabels, defaultFallbackTokens } from './node-utils'

interface StyleLibraryPanelProps {
  styles: UiStyle[]
  onRefresh: () => Promise<void>
  onError: (message: string) => void
  onNotice: (message: string) => void
}

const colorKeys = Object.keys(colorTokenLabels) as UiColorTokenName[]

export function StyleLibraryPanel({ styles, onRefresh, onError, onNotice }: StyleLibraryPanelProps) {
  const [search, setSearch] = React.useState('')
  const [statusFilter, setStatusFilter] = React.useState('active')
  const [selectedId, setSelectedId] = React.useState<string>(() => styles[0]?.id ?? '')
  const [viewingVersionId, setViewingVersionId] = React.useState<string>('')
  const [creating, setCreating] = React.useState(false)
  const [saving, setSaving] = React.useState(false)

  const [name, setName] = React.useState('')
  const [description, setDescription] = React.useState('')
  const [summary, setSummary] = React.useState('')
  const [rulesText, setRulesText] = React.useState('')
  const [forbiddenText, setForbiddenText] = React.useState('')
  const [tokens, setTokens] = React.useState<UiStyleTokens>(() => structuredClone(defaultFallbackTokens))

  const filtered = React.useMemo(() => styles.filter(style => {
    if (statusFilter !== 'all' && style.status !== statusFilter) return false
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      return style.name.toLowerCase().includes(q) || style.description.toLowerCase().includes(q)
    }
    return true
  }), [styles, statusFilter, search])

  const selectedStyle = styles.find(item => item.id === selectedId) ?? filtered[0]

  React.useEffect(() => {
    if (creating) return
    if (!selectedStyle) return
    if (selectedStyle.id !== selectedId) setSelectedId(selectedStyle.id)
    const activeVersion = selectedStyle.versions.find(v => v.versionId === viewingVersionId) ?? selectedStyle.versions.at(-1)!
    setName(selectedStyle.name)
    setDescription(selectedStyle.description)
    setSummary(`v${selectedStyle.latestVersionNumber + 1} 样式变量更新`)
    setRulesText(activeVersion.rules.join('\n'))
    setForbiddenText(activeVersion.forbiddenRules.join('\n'))
    setTokens(structuredClone(activeVersion.tokens))
  }, [selectedStyle, viewingVersionId, creating, selectedId])

  const startCreate = () => {
    setCreating(true)
    setName('')
    setDescription('')
    setSummary('初始版本 v1')
    setRulesText('主色仅用于关键行动与当前选中态\n文字与背景保持 >= 4.5:1 对比度')
    setForbiddenText('禁止使用高饱和彩虹渐变遮挡正文\n禁止使用 Emoji 代替系统图标')
    setTokens(structuredClone(defaultFallbackTokens))
  }

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault()
    setSaving(true)
    try {
      const rules = rulesText.split('\n').map(l => l.trim()).filter(Boolean)
      const forbiddenRules = forbiddenText.split('\n').map(l => l.trim()).filter(Boolean)
      if (creating) {
        const created = await uiDesignApi.createStyle({ name, description, summary, rules, forbiddenRules, tokens })
        setCreating(false)
        setSelectedId(created.id)
        setViewingVersionId(created.versions.at(-1)!.versionId)
        await onRefresh()
        onNotice(`已创建风格「${created.name}」v1`)
      } else if (selectedStyle) {
        const updated = await uiDesignApi.publishStyleVersion(selectedStyle.id, {
          version: selectedStyle.version,
          name,
          description,
          summary,
          rules,
          forbiddenRules,
          tokens,
        })
        setViewingVersionId(updated.versions.at(-1)!.versionId)
        await onRefresh()
        onNotice(`已发布风格「${updated.name}」v${updated.latestVersionNumber}，旧设计稿仍固定原版本不受影响`)
      }
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : '保存风格失败')
    } finally {
      setSaving(false)
    }
  }

  const toggleArchive = async () => {
    if (!selectedStyle) return
    setSaving(true)
    try {
      const nextStatus = selectedStyle.status === 'active' ? 'archived' : 'active'
      await uiDesignApi.setStyleStatus(selectedStyle.id, selectedStyle.version, nextStatus)
      await onRefresh()
      onNotice(nextStatus === 'archived' ? '已归档风格' : '已恢复风格')
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : '更新风格状态失败')
    } finally {
      setSaving(false)
    }
  }

  const viewedVersion = !creating && selectedStyle
    ? selectedStyle.versions.find(v => v.versionId === viewingVersionId) ?? selectedStyle.versions.at(-1)
    : undefined

  return <section className="ui-library-layout" aria-label="风格库管理">
    <aside className="ui-library-list-pane">
      <div className="ui-library-filter-bar">
        <div className="ui-search-field">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={search}
            aria-label="搜索风格"
            placeholder="搜索风格名称或描述"
            onChange={e => setSearch(e.target.value)}
          />
        </div>
        <FilterSelect
          label="风格状态"
          value={statusFilter}
          options={[
            { value: 'active', label: '启用中' },
            { value: 'archived', label: '已归档' },
            { value: 'all', label: '全部状态' },
          ]}
          onChange={setStatusFilter}
        />
        <button type="button" className="primary-button ui-compact-btn" onClick={startCreate}>
          <Plus size={15} aria-hidden="true" />
          <span>新建风格</span>
        </button>
      </div>

      <div className="ui-library-cards">
        {filtered.length === 0 && <p className="ui-empty-hint">暂无符合条件的风格</p>}
        {filtered.map(style => {
          const latest = style.versions.at(-1)!
          const active = !creating && selectedStyle?.id === style.id
          return <button
            key={style.id}
            type="button"
            className={`ui-style-card${active ? ' is-selected' : ''}`}
            onClick={() => { setCreating(false); setSelectedId(style.id); setViewingVersionId(latest.versionId) }}
          >
            <div className="ui-style-card-head">
              <strong>{style.name}</strong>
              <span className="ui-version-tag">v{style.latestVersionNumber}</span>
            </div>
            <p>{style.description || '无描述'}</p>
            <div className="ui-swatch-strip" aria-hidden="true">
              {(['primary', 'secondary', 'accent', 'background', 'surface', 'ink'] as UiColorTokenName[]).map(key => (
                <span key={key} style={{ backgroundColor: latest.tokens.colors[key] }} />
              ))}
            </div>
          </button>
        })}
      </div>
    </aside>

    <div className="ui-library-detail-pane">
      <form className="ui-style-editor" onSubmit={handleSave}>
        <div className="ui-detail-head">
          <div>
            <h2>{creating ? '新建设计风格' : selectedStyle?.name || '选择一套风格'}</h2>
            <p className="ui-muted-note">
              {creating
                ? '定义颜色、字体、间距、圆角与风格规则，保存后自动生成 v1 版本。'
                : '每次发布都会追加不可变新版本；已引用旧版本的设计稿不会被动改动。'}
            </p>
          </div>
          <div className="ui-detail-actions">
            {!creating && selectedStyle && (
              <>
                <FilterSelect
                  label="查看历史版本"
                  value={viewedVersion?.versionId ?? ''}
                  options={[...selectedStyle.versions].reverse().map(v => ({
                    value: v.versionId,
                    label: `v${v.versionNumber}${v.versionNumber === selectedStyle.latestVersionNumber ? ' (最新)' : ''}`,
                    description: v.summary,
                  }))}
                  onChange={setViewingVersionId}
                />
                <button type="button" className="ui-secondary-btn" disabled={saving} onClick={() => void toggleArchive()}>
                  {selectedStyle.status === 'active' ? <Archive size={15} aria-hidden="true" /> : <RotateCcw size={15} aria-hidden="true" />}
                  <span>{selectedStyle.status === 'active' ? '归档' : '恢复'}</span>
                </button>
              </>
            )}
            <button type="submit" className="primary-button ui-compact-btn" disabled={saving || (!creating && !selectedStyle)}>
              <Check size={15} aria-hidden="true" />
              <span>{creating ? '创建风格 v1' : `发布新版本 v${(selectedStyle?.latestVersionNumber ?? 0) + 1}`}</span>
            </button>
          </div>
        </div>

        {/* Live Token Preview Board */}
        <div
          className="ui-style-live-preview"
          style={{
            backgroundColor: tokens.colors.background,
            color: tokens.colors.ink,
            fontFamily: tokens.typography.fontFamily,
            borderRadius: `${tokens.radius.lg}px`,
            borderColor: tokens.colors.border,
          }}
        >
          <div className="ui-preview-caption" style={{ color: tokens.colors.muted }}>
            <Palette size={14} aria-hidden="true" />
            <span>实时风格样板（画板渲染将直接应用此处设计变量）</span>
          </div>
          <div
            className="ui-preview-card"
            style={{
              backgroundColor: tokens.colors.surface,
              border: `1px solid ${tokens.colors.border}`,
              borderRadius: `${tokens.radius.md}px`,
              boxShadow: tokens.shadow.sm,
              padding: `${tokens.spacing.md}px`,
            }}
          >
            <div className="ui-preview-card-top">
              <div>
                <div style={{ fontSize: `${tokens.typography.scale.lg}px`, fontWeight: tokens.typography.headingWeight, color: tokens.colors.ink }}>
                  订单管理概览卡片
                </div>
                <div style={{ fontSize: `${tokens.typography.scale.sm}px`, color: tokens.colors.muted, marginTop: '4px' }}>
                  字体基准 {tokens.typography.baseSize}px · 间距 md={tokens.spacing.md}px · 圆角 md={tokens.radius.md}px
                </div>
              </div>
              <span
                style={{
                  backgroundColor: tokens.colors.primary,
                  color: '#ffffff',
                  borderRadius: `${tokens.radius.md}px`,
                  padding: `${tokens.spacing.xs + 2}px ${tokens.spacing.md}px`,
                  fontSize: `${tokens.typography.scale.sm}px`,
                  fontWeight: 600,
                }}
              >
                主操作按钮
              </span>
            </div>
            <div className="ui-preview-badges">
              {(['success', 'warning', 'danger', 'accent'] as UiColorTokenName[]).map(key => (
                <span
                  key={key}
                  style={{
                    backgroundColor: tokens.colors.surfaceSubtle,
                    border: `1px solid ${tokens.colors[key]}`,
                    color: tokens.colors[key],
                    borderRadius: `${tokens.radius.pill}px`,
                    padding: '2px 10px',
                    fontSize: `${tokens.typography.scale.xs}px`,
                    fontWeight: 600,
                  }}
                >
                  {key}
                </span>
              ))}
            </div>
          </div>
        </div>

        <div className="ui-form-grid">
          <div className="ui-field">
            <label htmlFor="style-name">风格名称</label>
            <input id="style-name" type="text" required value={name} onChange={e => setName(e.target.value)} placeholder="如：运营后台 · 极简瑞士风" />
          </div>
          <div className="ui-field">
            <label htmlFor="style-summary">本次发布说明</label>
            <input id="style-summary" type="text" required value={summary} onChange={e => setSummary(e.target.value)} placeholder="说明本次变量调整原因" />
          </div>
          <div className="ui-field ui-field-wide">
            <label htmlFor="style-desc">适用场景描述</label>
            <input id="style-desc" type="text" value={description} onChange={e => setDescription(e.target.value)} placeholder="描述目标产品形态与视觉定位" />
          </div>
        </div>

        <fieldset className="ui-token-section">
          <legend><Layers size={14} aria-hidden="true" /> 语义颜色变量</legend>
          <div className="ui-color-grid">
            {colorKeys.map(key => (
              <div key={key} className="ui-color-token-row">
                <label htmlFor={`color-${key}`}>{colorTokenLabels[key]}</label>
                <div className="ui-color-input-group">
                  <input
                    type="color"
                    aria-label={`${colorTokenLabels[key]} 调色板`}
                    value={/^#[0-9a-fA-F]{6}$/.test(tokens.colors[key]) ? tokens.colors[key] : '#286b4e'}
                    onChange={e => setTokens(prev => ({ ...prev, colors: { ...prev.colors, [key]: e.target.value } }))}
                  />
                  <input
                    id={`color-${key}`}
                    type="text"
                    value={tokens.colors[key]}
                    onChange={e => setTokens(prev => ({ ...prev, colors: { ...prev.colors, [key]: e.target.value } }))}
                  />
                </div>
              </div>
            ))}
          </div>
        </fieldset>

        <fieldset className="ui-token-section">
          <legend>排版、间距与圆角</legend>
          <div className="ui-form-grid">
            <div className="ui-field">
              <label htmlFor="style-font">正文字体</label>
              <input id="style-font" type="text" value={tokens.typography.fontFamily} onChange={e => setTokens(prev => ({ ...prev, typography: { ...prev.typography, fontFamily: e.target.value } }))} />
            </div>
            <div className="ui-field">
              <label htmlFor="style-base-size">基准字号 (px)</label>
              <input id="style-base-size" type="number" min={10} max={32} value={tokens.typography.baseSize} onChange={e => setTokens(prev => ({ ...prev, typography: { ...prev.typography, baseSize: Number(e.target.value) || 14 } }))} />
            </div>
            <div className="ui-field">
              <label htmlFor="style-radius-md">中圆角 radius.md (px)</label>
              <input id="style-radius-md" type="number" min={0} max={64} value={tokens.radius.md} onChange={e => setTokens(prev => ({ ...prev, radius: { ...prev.radius, md: Number(e.target.value) || 0 } }))} />
            </div>
            <div className="ui-field">
              <label htmlFor="style-space-md">标准间距 spacing.md (px)</label>
              <input id="style-space-md" type="number" min={4} max={64} value={tokens.spacing.md} onChange={e => setTokens(prev => ({ ...prev, spacing: { ...prev.spacing, md: Number(e.target.value) || 16 } }))} />
            </div>
          </div>
        </fieldset>

        <div className="ui-form-grid">
          <div className="ui-field">
            <label htmlFor="style-rules">设计规范（每行一条，AI 生成时必须遵守）</label>
            <textarea id="style-rules" rows={4} value={rulesText} onChange={e => setRulesText(e.target.value)} />
          </div>
          <div className="ui-field">
            <label htmlFor="style-forbidden">禁用规则（每行一条）</label>
            <textarea id="style-forbidden" rows={4} value={forbiddenText} onChange={e => setForbiddenText(e.target.value)} />
          </div>
        </div>
      </form>
    </div>
  </section>
}
