import * as React from 'react'
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  ChevronDown,
  GitCompareArrows,
  Layers,
  Palette,
  Pipette,
  Plus,
  RotateCcw,
  ScanEye,
  Search,
  Wand2,
} from 'lucide-react'
import type {
  UiColorTokenName,
  UiFontScaleName,
  UiRadiusTokenName,
  UiSpacingTokenName,
  UiStyle,
  UiStyleDetectionResult,
  UiStylePaletteHint,
  UiStyleTokens,
} from '../../../shared/ui-design'
import {
  autoFixStyleContrast,
  diffStyleVersionDraft,
  evaluateStyleContrast,
  pickReadableForeground,
} from '../../../shared/ui-style-contrast'
import { FilterSelect } from '../../components/FilterSelect'
import type { ModelOption } from '../../components/ModelPicker'
import { uiDesignApi } from './api'
import { colorTokenLabels, defaultFallbackTokens, fontScaleLabels, radiusTokenLabels } from './node-utils'
import { sampleScreenshotPalette } from './screenshot-palette'
import { StyleScreenshotDetector } from './StyleScreenshotDetector'

interface StyleLibraryPanelProps {
  styles: UiStyle[]
  models?: ModelOption[]
  defaultModelId?: string
  onRefresh: () => Promise<void>
  onError: (message: string) => void
  onNotice: (message: string) => void
}

const colorKeys = Object.keys(colorTokenLabels) as UiColorTokenName[]
const fontScaleKeys = Object.keys(fontScaleLabels) as UiFontScaleName[]
const spacingKeys: readonly UiSpacingTokenName[] = ['xs', 'sm', 'md', 'lg', 'xl']
const radiusKeys = Object.keys(radiusTokenLabels) as UiRadiusTokenName[]

export function StyleLibraryPanel({
  styles,
  models = [],
  defaultModelId = 'auto',
  onRefresh,
  onError,
  onNotice,
}: StyleLibraryPanelProps) {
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

  // Screenshot style detection & eyedropper state
  const [detectorOpen, setDetectorOpen] = React.useState(false)
  const [detectModelId, setDetectModelId] = React.useState('')
  const effectiveDetectModelId = detectModelId || defaultModelId || 'auto'
  const [detectHint, setDetectHint] = React.useState('')
  const [selectedFile, setSelectedFile] = React.useState<File | null>(null)
  const [previewUrl, setPreviewUrl] = React.useState('')
  const [imageDimensions, setImageDimensions] = React.useState<{ width: number; height: number } | null>(null)
  const [sampledPalette, setSampledPalette] = React.useState<UiStylePaletteHint[]>([])
  const [detection, setDetection] = React.useState<UiStyleDetectionResult | null>(null)
  const [detecting, setDetecting] = React.useState(false)
  const [eyedropperTarget, setEyedropperTarget] = React.useState<UiColorTokenName | null>(null)
  const detectAbortRef = React.useRef<AbortController | null>(null)
  const canvasWrapRef = React.useRef<HTMLDivElement | null>(null)

  React.useEffect(() => {
    return () => {
      detectAbortRef.current?.abort()
    }
  }, [])

  React.useEffect(() => {
    if (!previewUrl) return
    return () => URL.revokeObjectURL(previewUrl)
  }, [previewUrl])

  const filtered = React.useMemo(() => styles.filter(style => {
    if (statusFilter !== 'all' && style.status !== statusFilter) return false
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      return style.name.toLowerCase().includes(q) || style.description.toLowerCase().includes(q)
    }
    return true
  }), [styles, statusFilter, search])

  const selectedStyle = styles.find(item => item.id === selectedId) ?? filtered[0]

  const resetDetectorResults = React.useCallback((clearImage = false) => {
    detectAbortRef.current?.abort()
    detectAbortRef.current = null
    setDetecting(false)
    setDetection(null)
    setEyedropperTarget(null)
    if (clearImage) {
      setSelectedFile(null)
      setPreviewUrl('')
      setImageDimensions(null)
      setSampledPalette([])
      setDetectHint('')
    }
  }, [])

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

  const startCreate = (openDetector = false) => {
    resetDetectorResults(true)
    setCreating(true)
    setDetectorOpen(openDetector)
    setName('')
    setDescription('')
    setSummary(openDetector ? '初始版本 v1：从参考截图检测生成' : '初始版本 v1')
    setRulesText('主色仅用于关键行动与当前选中态\n文字与背景保持 >= 4.5:1 对比度')
    setForbiddenText('禁止使用高饱和彩虹渐变遮挡正文\n禁止使用 Emoji 代替系统图标')
    setTokens(structuredClone(defaultFallbackTokens))
  }

  const handleSelectStyle = (style: UiStyle) => {
    const latest = style.versions.at(-1)!
    resetDetectorResults(true)
    setDetectorOpen(false)
    setCreating(false)
    setSelectedId(style.id)
    setViewingVersionId(latest.versionId)
  }

  const handleSelectScreenshot = React.useCallback((file: File) => {
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      onError('仅支持 PNG、JPG 或 WebP 格式的截图文件')
      return
    }
    if (file.size > 4 * 1024 * 1024) {
      onError('截图文件不能超过 4 MB')
      return
    }
    onError('')
    resetDetectorResults(false)
    setSelectedFile(file)
    setPreviewUrl(URL.createObjectURL(file))
    void sampleScreenshotPalette(file)
      .then(sampled => {
        setImageDimensions({ width: sampled.width, height: sampled.height })
        setSampledPalette(sampled.paletteHints)
      })
      .catch(() => {
        setImageDimensions(null)
        setSampledPalette([])
      })
  }, [onError, resetDetectorResults])

  const handleStartDetect = async () => {
    if (!selectedFile) return
    detectAbortRef.current?.abort()
    const controller = new AbortController()
    detectAbortRef.current = controller
    setDetecting(true)
    onError('')
    try {
      const form = new FormData()
      form.append('file', selectedFile, selectedFile.name || 'screenshot.png')
      form.append('modelId', effectiveDetectModelId)
      if (detectHint.trim()) form.append('hint', detectHint.trim())
      if (sampledPalette.length > 0) form.append('paletteHints', JSON.stringify(sampledPalette))
      if (!creating && selectedStyle) form.append('targetStyleId', selectedStyle.id)

      const result = await uiDesignApi.detectStyleFromImage(form, controller.signal)
      setDetection(result)
      setName(result.draft.name)
      setDescription(result.draft.description)
      setSummary(result.draft.summary)
      setRulesText(result.draft.rules.join('\n'))
      setForbiddenText(result.draft.forbiddenRules.join('\n'))
      setTokens(structuredClone(result.draft.tokens))
      onNotice(
        creating
          ? `已从截图提取风格草稿「${result.draft.name}」，可继续微调或吸管取色后点击「创建风格 v1」入库`
          : `已生成「${selectedStyle?.name ?? result.draft.name}」v${(selectedStyle?.latestVersionNumber ?? 1) + 1} 候选变更，请核对下方差异后发布`,
      )
    } catch (caught) {
      if (controller.signal.aborted) return
      onError(caught instanceof Error ? caught.message : '截图风格检测失败')
    } finally {
      if (detectAbortRef.current === controller) detectAbortRef.current = null
      setDetecting(false)
    }
  }

  const handleCancelDetect = () => {
    detectAbortRef.current?.abort()
    detectAbortRef.current = null
    setDetecting(false)
    onNotice('已取消截图风格检测')
  }

  const handlePickEyedropperColor = (target: UiColorTokenName, hex: string) => {
    setTokens(prev => ({
      ...prev,
      colors: { ...prev.colors, [target]: hex },
    }))
    if (detection) {
      setDetection(prev => prev ? {
        ...prev,
        analysis: {
          ...prev.analysis,
          tokenSources: { ...prev.analysis.tokenSources, [target]: 'observed' },
        },
      } : null)
    }
    onNotice(`已从截图取色 ${hex} → ${colorTokenLabels[target]}`)
  }

  const activateEyedropperFromRow = (key: UiColorTokenName) => {
    const next = eyedropperTarget === key ? null : key
    setEyedropperTarget(next)
    if (next) {
      if (!detectorOpen) setDetectorOpen(true)
      canvasWrapRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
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
        setDetectorOpen(false)
        resetDetectorResults(true)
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
        setDetectorOpen(false)
        resetDetectorResults(true)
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
  const latestExistingVersion = !creating && selectedStyle ? selectedStyle.versions.at(-1) : undefined

  const currentRulesList = React.useMemo(
    () => rulesText.split('\n').map(l => l.trim()).filter(Boolean),
    [rulesText],
  )
  const currentForbiddenList = React.useMemo(
    () => forbiddenText.split('\n').map(l => l.trim()).filter(Boolean),
    [forbiddenText],
  )

  const versionDiff = React.useMemo(() => {
    if (!latestExistingVersion) return null
    return diffStyleVersionDraft(
      {
        tokens: latestExistingVersion.tokens,
        rules: latestExistingVersion.rules,
        forbiddenRules: latestExistingVersion.forbiddenRules,
      },
      {
        tokens,
        rules: currentRulesList,
        forbiddenRules: currentForbiddenList,
      },
    )
  }, [latestExistingVersion, tokens, currentRulesList, currentForbiddenList])

  const contrastChecks = React.useMemo(() => evaluateStyleContrast(tokens), [tokens])
  const failedContrastCount = contrastChecks.filter(item => !item.passed).length
  const primaryButtonInk = React.useMemo(() => pickReadableForeground(tokens.colors.primary), [tokens.colors.primary])

  const handleAutoFixContrast = () => {
    const fixed = autoFixStyleContrast(tokens)
    setTokens(fixed)
    onNotice('已按 WCAG 对比度标准微调文字与主色亮度')
  }

  const handleRestoreLatestVersion = () => {
    if (!selectedStyle || !latestExistingVersion) return
    setName(selectedStyle.name)
    setDescription(selectedStyle.description)
    setSummary(`v${selectedStyle.latestVersionNumber + 1} 样式变量更新`)
    setRulesText(latestExistingVersion.rules.join('\n'))
    setForbiddenText(latestExistingVersion.forbiddenRules.join('\n'))
    setTokens(structuredClone(latestExistingVersion.tokens))
    setDetection(null)
    onNotice(`已还原为当前版本 v${latestExistingVersion.versionNumber}`)
  }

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
        <div className="ui-style-list-actions">
          <button type="button" className="primary-button ui-compact-btn" onClick={() => startCreate(false)}>
            <Plus size={15} aria-hidden="true" />
            <span>新建风格</span>
          </button>
          <button type="button" className="ui-secondary-btn ui-compact-btn" onClick={() => startCreate(true)}>
            <ScanEye size={15} aria-hidden="true" />
            <span>截图提风格</span>
          </button>
        </div>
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
            onClick={() => handleSelectStyle(style)}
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
                ? '可手动定义或从 UI 截图自动检测颜色、字体、间距、圆角与设计规范，保存后生成 v1 版本。'
                : '每次发布都会追加不可变新版本；已引用旧版本的设计稿不会被动改动。'}
            </p>
          </div>
          <div className="ui-detail-actions">
            {creating ? (
              <button
                type="button"
                className={`ui-secondary-btn${detectorOpen ? ' is-active' : ''}`}
                onClick={() => setDetectorOpen(prev => !prev)}
              >
                <ScanEye size={15} aria-hidden="true" />
                <span>{detectorOpen ? '收起截图检测' : '从截图检测'}</span>
              </button>
            ) : selectedStyle && (
              <>
                <button
                  type="button"
                  className={`ui-secondary-btn${detectorOpen ? ' is-active' : ''}`}
                  onClick={() => setDetectorOpen(prev => !prev)}
                >
                  <ScanEye size={15} aria-hidden="true" />
                  <span>{detectorOpen ? '收起截图迭代' : '截图迭代'}</span>
                </button>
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

        {detectorOpen && (
          <StyleScreenshotDetector
            mode={creating ? 'create' : 'update'}
            targetStyle={creating ? undefined : selectedStyle}
            models={models}
            modelId={effectiveDetectModelId}
            hint={detectHint}
            selectedFile={selectedFile}
            previewUrl={previewUrl}
            imageDimensions={imageDimensions}
            sampledPalette={sampledPalette}
            detection={detection}
            eyedropperTarget={eyedropperTarget}
            detecting={detecting}
            canvasWrapRef={canvasWrapRef}
            onModelChange={setDetectModelId}
            onHintChange={setDetectHint}
            onSelectFile={handleSelectScreenshot}
            onClearFile={() => resetDetectorResults(true)}
            onStartDetect={() => void handleStartDetect()}
            onCancelDetect={handleCancelDetect}
            onClose={() => { setDetectorOpen(false); setEyedropperTarget(null) }}
            onSelectEyedropperTarget={setEyedropperTarget}
            onPickEyedropperColor={handlePickEyedropperColor}
          />
        )}

        {/* Existing Style Version Diff Panel */}
        {!creating && selectedStyle && latestExistingVersion && versionDiff && versionDiff.totalChanges > 0 && (
          <section className="ui-style-diff-card" aria-label={`与当前版本 v${latestExistingVersion.versionNumber} 变更对比`}>
            <div className="ui-style-diff-head">
              <div className="ui-style-diff-title">
                <GitCompareArrows size={15} aria-hidden="true" />
                <strong>
                  待发布 v{selectedStyle.latestVersionNumber + 1} 相对 v{latestExistingVersion.versionNumber} 有 {versionDiff.totalChanges} 项变更
                </strong>
              </div>
              <button type="button" className="ui-mini-btn" onClick={handleRestoreLatestVersion}>
                <RotateCcw size={12} aria-hidden="true" />
                <span>还原为 v{latestExistingVersion.versionNumber}</span>
              </button>
            </div>

            {versionDiff.colors.length > 0 && (
              <div className="ui-style-diff-colors">
                {versionDiff.colors.map(item => (
                  <div key={item.key} className="ui-diff-color-chip">
                    <span className="ui-diff-token-name">{item.key}</span>
                    <span className="ui-diff-swatch" style={{ backgroundColor: item.before }} aria-hidden="true" />
                    <code>{item.before}</code>
                    <span className="ui-diff-arrow" aria-hidden="true">→</span>
                    <span className="ui-diff-swatch" style={{ backgroundColor: item.after }} aria-hidden="true" />
                    <code>{item.after}</code>
                  </div>
                ))}
              </div>
            )}

            {versionDiff.scalars.length > 0 && (
              <div className="ui-style-diff-scalars">
                {versionDiff.scalars.slice(0, 8).map(item => (
                  <span key={item.field} className="ui-diff-scalar-chip">
                    <strong>{item.label}</strong>：{item.before} → {item.after}
                  </span>
                ))}
                {versionDiff.scalars.length > 8 && (
                  <span className="ui-diff-scalar-chip">其余 {versionDiff.scalars.length - 8} 项排版/间距变量变更</span>
                )}
              </div>
            )}

            {(versionDiff.rules.added.length > 0 || versionDiff.rules.removed.length > 0 || versionDiff.forbiddenRules.added.length > 0 || versionDiff.forbiddenRules.removed.length > 0) && (
              <div className="ui-style-diff-rules">
                <span>
                  设计规范：+{versionDiff.rules.added.length} / -{versionDiff.rules.removed.length}
                </span>
                <span>
                  禁用规则：+{versionDiff.forbiddenRules.added.length} / -{versionDiff.forbiddenRules.removed.length}
                </span>
              </div>
            )}
          </section>
        )}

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
                <div
                  style={{
                    fontFamily: tokens.typography.headingFont,
                    fontSize: `${tokens.typography.scale.lg}px`,
                    fontWeight: tokens.typography.headingWeight,
                    lineHeight: tokens.typography.lineHeight,
                    color: tokens.colors.ink,
                  }}
                >
                  订单管理概览卡片
                </div>
                <div style={{ fontSize: `${tokens.typography.scale.sm}px`, color: tokens.colors.muted, marginTop: '4px' }}>
                  字体基准 {tokens.typography.baseSize}px · 间距 md={tokens.spacing.md}px · 圆角 md={tokens.radius.md}px
                </div>
              </div>
              <div className="ui-preview-btn-group">
                <span
                  style={{
                    backgroundColor: tokens.colors.surfaceSubtle,
                    color: tokens.colors.secondary,
                    border: `1px solid ${tokens.colors.border}`,
                    borderRadius: `${tokens.radius.md}px`,
                    padding: `${tokens.spacing.xs + 2}px ${tokens.spacing.md}px`,
                    fontSize: `${tokens.typography.scale.sm}px`,
                    fontWeight: 600,
                  }}
                >
                  次操作
                </span>
                <span
                  style={{
                    backgroundColor: tokens.colors.primary,
                    color: primaryButtonInk,
                    borderRadius: `${tokens.radius.md}px`,
                    padding: `${tokens.spacing.xs + 2}px ${tokens.spacing.md}px`,
                    fontSize: `${tokens.typography.scale.sm}px`,
                    fontWeight: 600,
                  }}
                >
                  主操作按钮
                </span>
              </div>
            </div>
            <div
              className="ui-preview-mock-input"
              style={{
                backgroundColor: tokens.colors.surfaceSubtle,
                border: `1px solid ${tokens.colors.border}`,
                borderRadius: `${tokens.radius.sm}px`,
                color: tokens.colors.muted,
                fontSize: `${tokens.typography.scale.sm}px`,
                marginTop: `${tokens.spacing.sm}px`,
              }}
            >
              筛选输入框示例（surfaceSubtle + border + muted）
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

        {/* Live WCAG Contrast Strip */}
        <div className="ui-contrast-strip" aria-label="WCAG 对比度检查">
          <div className="ui-contrast-items">
            {contrastChecks.map(check => (
              <span
                key={check.id}
                className={`ui-contrast-pill${check.passed ? ' is-pass' : ' is-warn'}`}
                title={`${check.label}：前景 ${check.foreground} / 背景 ${check.background}，建议 >= ${check.minimum}:1`}
              >
                {check.passed ? <CheckCircle2 size={13} aria-hidden="true" /> : <AlertTriangle size={13} aria-hidden="true" />}
                <span>{check.label}</span>
                <strong>{check.ratio}:1</strong>
              </span>
            ))}
          </div>
          {failedContrastCount > 0 && (
            <button type="button" className="ui-mini-btn ui-contrast-fix-btn" onClick={handleAutoFixContrast}>
              <Wand2 size={12} aria-hidden="true" />
              <span>一键优化对比度</span>
            </button>
          )}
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
            {colorKeys.map(key => {
              const source = detection?.analysis.tokenSources[key]
              const picking = eyedropperTarget === key
              return <div key={key} className="ui-color-token-row">
                <div className="ui-color-token-head">
                  <label htmlFor={`color-${key}`}>{colorTokenLabels[key]}</label>
                  {source && (
                    <span className={`ui-token-source-tag is-${source}`}>
                      {source === 'observed' ? '实测' : '推导'}
                    </span>
                  )}
                </div>
                <div className={`ui-color-input-group${selectedFile ? ' has-pipette' : ''}`}>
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
                  {selectedFile && (
                    <button
                      type="button"
                      className={`ui-pipette-btn${picking ? ' is-active' : ''}`}
                      aria-label={`从截图吸取 ${colorTokenLabels[key]}`}
                      aria-pressed={picking}
                      title="点击后在上方截图中点选像素取色"
                      onClick={() => activateEyedropperFromRow(key)}
                    >
                      <Pipette size={13} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            })}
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

          <details className="ui-advanced-tokens">
            <summary>
              <ChevronDown size={14} aria-hidden="true" />
              <span>高级设计变量（标题字体、完整字阶、间距、圆角与阴影）</span>
            </summary>
            <div className="ui-advanced-tokens-body">
              <div className="ui-form-grid">
                <div className="ui-field">
                  <label htmlFor="style-heading-font">标题字体 headingFont</label>
                  <input
                    id="style-heading-font"
                    type="text"
                    value={tokens.typography.headingFont}
                    onChange={e => setTokens(prev => ({ ...prev, typography: { ...prev.typography, headingFont: e.target.value } }))}
                  />
                </div>
                <div className="ui-field">
                  <label htmlFor="style-line-height">行高 lineHeight</label>
                  <input
                    id="style-line-height"
                    type="number"
                    step={0.05}
                    min={1}
                    max={2.5}
                    value={tokens.typography.lineHeight}
                    onChange={e => setTokens(prev => ({ ...prev, typography: { ...prev.typography, lineHeight: Number(e.target.value) || 1.5 } }))}
                  />
                </div>
                <div className="ui-field">
                  <span className="ui-field-caption">标题字重 headingWeight</span>
                  <FilterSelect
                    label="标题字重"
                    value={String(tokens.typography.headingWeight)}
                    options={[
                      { value: '500', label: '500 (Medium)' },
                      { value: '600', label: '600 (SemiBold)' },
                      { value: '700', label: '700 (Bold)' },
                    ]}
                    onChange={val => {
                      const weight = Number(val) === 700 ? 700 : Number(val) === 500 ? 500 : 600
                      setTokens(prev => ({ ...prev, typography: { ...prev.typography, headingWeight: weight } }))
                    }}
                  />
                </div>
              </div>

              <div className="ui-advanced-mini-grid">
                {fontScaleKeys.map(key => (
                  <div key={key} className="ui-field">
                    <label htmlFor={`style-scale-${key}`}>字阶 {key} (px)</label>
                    <input
                      id={`style-scale-${key}`}
                      type="number"
                      min={10}
                      max={72}
                      value={tokens.typography.scale[key]}
                      onChange={e => setTokens(prev => ({
                        ...prev,
                        typography: { ...prev.typography, scale: { ...prev.typography.scale, [key]: Number(e.target.value) || 14 } },
                      }))}
                    />
                  </div>
                ))}
              </div>

              <div className="ui-advanced-mini-grid">
                {spacingKeys.map(key => (
                  <div key={key} className="ui-field">
                    <label htmlFor={`style-spacing-${key}`}>间距 {key} (px)</label>
                    <input
                      id={`style-spacing-${key}`}
                      type="number"
                      min={0}
                      max={128}
                      value={tokens.spacing[key]}
                      onChange={e => setTokens(prev => ({
                        ...prev,
                        spacing: { ...prev.spacing, [key]: Number(e.target.value) || 0 },
                      }))}
                    />
                  </div>
                ))}
              </div>

              <div className="ui-advanced-mini-grid">
                {radiusKeys.map(key => (
                  <div key={key} className="ui-field">
                    <label htmlFor={`style-radius-${key}`}>圆角 {key} (px)</label>
                    <input
                      id={`style-radius-${key}`}
                      type="number"
                      min={0}
                      max={999}
                      value={tokens.radius[key]}
                      onChange={e => setTokens(prev => ({
                        ...prev,
                        radius: { ...prev.radius, [key]: Number(e.target.value) || 0 },
                      }))}
                    />
                  </div>
                ))}
              </div>

              <div className="ui-form-grid">
                <div className="ui-field">
                  <label htmlFor="style-shadow-sm">轻阴影 shadow.sm</label>
                  <input
                    id="style-shadow-sm"
                    type="text"
                    value={tokens.shadow.sm}
                    onChange={e => setTokens(prev => ({ ...prev, shadow: { ...prev.shadow, sm: e.target.value } }))}
                  />
                </div>
                <div className="ui-field">
                  <label htmlFor="style-shadow-md">中阴影 shadow.md</label>
                  <input
                    id="style-shadow-md"
                    type="text"
                    value={tokens.shadow.md}
                    onChange={e => setTokens(prev => ({ ...prev, shadow: { ...prev.shadow, md: e.target.value } }))}
                  />
                </div>
              </div>
            </div>
          </details>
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
