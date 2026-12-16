import * as React from 'react'
import {
  AlertTriangle,
  ImagePlus,
  LoaderCircle,
  Pipette,
  ScanEye,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import type {
  UiColorTokenName,
  UiStyle,
  UiStyleDetectionResult,
  UiStylePaletteHint,
} from '../../../shared/ui-design'
import { ModelPicker, type ModelOption } from '../../components/ModelPicker'
import { colorTokenLabels } from './node-utils'
import { drawImageToPreviewCanvas, readCanvasPixelHex } from './screenshot-palette'

interface StyleScreenshotDetectorProps {
  mode: 'create' | 'update'
  targetStyle?: UiStyle
  models: ModelOption[]
  modelId: string
  hint: string
  selectedFile: File | null
  previewUrl: string
  imageDimensions: { width: number; height: number } | null
  sampledPalette: UiStylePaletteHint[]
  detection: UiStyleDetectionResult | null
  eyedropperTarget: UiColorTokenName | null
  detecting: boolean
  canvasWrapRef?: React.RefObject<HTMLDivElement | null>
  onModelChange: (modelId: string) => void
  onHintChange: (hint: string) => void
  onSelectFile: (file: File) => void
  onClearFile: () => void
  onStartDetect: () => void
  onCancelDetect: () => void
  onClose: () => void
  onSelectEyedropperTarget: (target: UiColorTokenName | null) => void
  onPickEyedropperColor: (target: UiColorTokenName, hex: string) => void
}

const quickEyedropperTokens: readonly UiColorTokenName[] = [
  'primary',
  'background',
  'surface',
  'ink',
  'border',
  'accent',
]

const densityLabels = {
  compact: '紧凑密度',
  comfortable: '标准均衡',
  spacious: '舒展留白',
} as const

export function StyleScreenshotDetector({
  mode,
  targetStyle,
  models,
  modelId,
  hint,
  selectedFile,
  previewUrl,
  imageDimensions,
  sampledPalette,
  detection,
  eyedropperTarget,
  detecting,
  canvasWrapRef,
  onModelChange,
  onHintChange,
  onSelectFile,
  onClearFile,
  onStartDetect,
  onCancelDetect,
  onClose,
  onSelectEyedropperTarget,
  onPickEyedropperColor,
}: StyleScreenshotDetectorProps) {
  const fileInputRef = React.useRef<HTMLInputElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const [dragging, setDragging] = React.useState(false)
  const [hoverSample, setHoverSample] = React.useState<{ hex: string; x: number; y: number } | null>(null)
  const [lastPickedHex, setLastPickedHex] = React.useState<string>('')

  // Render preview image onto interactive eyedropper canvas whenever previewUrl changes
  React.useEffect(() => {
    if (!previewUrl || !canvasRef.current) return
    let cancelled = false
    void drawImageToPreviewCanvas(canvasRef.current, previewUrl).catch(() => {
      if (!cancelled) setHoverSample(null)
    })
    return () => { cancelled = true }
  }, [previewUrl])

  // Support Ctrl+V / Cmd+V pasting screenshots directly while detector is open
  React.useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const items = event.clipboardData?.items
      if (!items) return
      for (const item of items) {
        if (item.kind === 'file' && /^image\/(png|jpeg|webp)$/i.test(item.type)) {
          const blob = item.getAsFile()
          if (!blob) continue
          event.preventDefault()
          const ext = item.type === 'image/jpeg' ? 'jpg' : item.type === 'image/webp' ? 'webp' : 'png'
          const file = blob instanceof File && blob.name
            ? blob
            : new File([blob], `pasted-screenshot.${ext}`, { type: item.type })
          onSelectFile(file)
          return
        }
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [onSelectFile])

  // Allow Escape to cleanly exit eyedropper mode
  React.useEffect(() => {
    if (!eyedropperTarget) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onSelectEyedropperTarget(null)
        setHoverSample(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [eyedropperTarget, onSelectEyedropperTarget])

  const handleFilePicked = (file: File | undefined | null) => {
    if (!file) return
    setLastPickedHex('')
    onSelectFile(file)
  }

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    const file = event.dataTransfer.files?.[0]
    if (file) handleFilePicked(file)
  }

  const handleCanvasPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!eyedropperTarget || !canvasRef.current) return
    const sampled = readCanvasPixelHex(canvasRef.current, event.clientX, event.clientY)
    setHoverSample(sampled ?? null)
  }

  const handleCanvasClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (!canvasRef.current) return
    const activeTarget = eyedropperTarget ?? 'primary'
    const sampled = readCanvasPixelHex(canvasRef.current, event.clientX, event.clientY)
    if (!sampled) return
    if (!eyedropperTarget) onSelectEyedropperTarget(activeTarget)
    onPickEyedropperColor(activeTarget, sampled.hex)
    setLastPickedHex(sampled.hex)
  }

  const quickTargets = React.useMemo(() => {
    if (eyedropperTarget && !quickEyedropperTokens.includes(eyedropperTarget)) {
      return [eyedropperTarget, ...quickEyedropperTokens]
    }
    return [...quickEyedropperTokens]
  }, [eyedropperTarget])

  return <section className="ui-detector-card" aria-label="从截图自动检测风格">
    <div className="ui-detector-head">
      <div className="ui-detector-title-group">
        <span className="ui-detector-icon" aria-hidden="true">
          <ScanEye size={16} />
        </span>
        <div>
          <h3>
            {mode === 'update' && targetStyle
              ? `基于截图迭代「${targetStyle.name}」→ v${targetStyle.latestVersionNumber + 1}`
              : '从参考截图自动检测风格'}
          </h3>
          <p className="ui-muted-note">
            上传、拖拽或按 Ctrl+V 粘贴一张 UI 截图，先采样像素主色，再由视觉模型提取语义配色、排版、圆角、阴影与设计规范为可编辑草稿。
          </p>
        </div>
      </div>
      <button type="button" className="ui-icon-close-btn" aria-label="收起截图检测面板" onClick={onClose}>
        <X size={15} aria-hidden="true" />
      </button>
    </div>

    <input
      ref={fileInputRef}
      type="file"
      accept="image/png,image/jpeg,image/webp"
      className="ui-visually-hidden"
      aria-label="选择参考截图文件"
      onChange={e => {
        handleFilePicked(e.target.files?.[0])
        e.target.value = ''
      }}
    />

    {!selectedFile ? (
      <div
        className={`ui-detector-dropzone${dragging ? ' is-dragging' : ''}`}
        onDragOver={e => { e.preventDefault(); setDragging(true) }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
      >
        <ImagePlus size={22} aria-hidden="true" />
        <div className="ui-detector-drop-copy">
          <strong>拖拽 UI 截图到此处，或直接按 Ctrl+V 粘贴</strong>
          <span>支持 PNG、JPG、WebP（最大 4 MB）；截图仅用于本次风格识别，不会自动污染资产库或直接入库。</span>
        </div>
        <button
          type="button"
          className="ui-secondary-btn"
          onClick={() => fileInputRef.current?.click()}
        >
          <ImagePlus size={14} aria-hidden="true" />
          <span>选择截图文件</span>
        </button>
      </div>
    ) : (
      <div className="ui-detector-workspace">
        <div className="ui-detector-controls">
          <div className="ui-detector-model-slot">
            <span className="ui-field-caption">视觉模型</span>
            <ModelPicker
              value={modelId}
              models={models}
              hasImages={true}
              disabled={detecting}
              onSelect={onModelChange}
              label="风格检测视觉模型"
            />
          </div>
          <div className="ui-detector-hint-slot">
            <label htmlFor="style-detect-hint">提取偏好（可选）</label>
            <input
              id="style-detect-hint"
              type="text"
              value={hint}
              disabled={detecting}
              maxLength={400}
              placeholder="如：提取暗黑工作台风格 / 忽略图中运营横幅"
              onChange={e => onHintChange(e.target.value)}
            />
          </div>
          <div className="ui-detector-run-actions">
            {detecting ? (
              <button type="button" className="ui-secondary-btn" onClick={onCancelDetect}>
                <LoaderCircle size={14} className="spin" aria-hidden="true" />
                <span>取消检测</span>
              </button>
            ) : (
              <button type="button" className="primary-button ui-compact-btn" onClick={onStartDetect}>
                <Sparkles size={14} aria-hidden="true" />
                <span>{detection ? '重新检测风格' : '开始检测风格'}</span>
              </button>
            )}
            <button
              type="button"
              className="ui-secondary-btn"
              disabled={detecting}
              onClick={() => fileInputRef.current?.click()}
            >
              <span>换一张图</span>
            </button>
            <button
              type="button"
              className="ui-secondary-btn"
              disabled={detecting}
              aria-label="移除已选截图"
              onClick={onClearFile}
            >
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="ui-detector-stage" ref={canvasWrapRef}>
          <div className="ui-detector-canvas-col">
            <div className="ui-eyedropper-bar">
              <div className="ui-eyedropper-status">
                <Pipette size={14} aria-hidden="true" />
                <span>
                  {eyedropperTarget
                    ? `吸管取色中：点击截图替换「${colorTokenLabels[eyedropperTarget]}」`
                    : '原图对照与吸管取色（选中下方变量后点击原图像素即可校准）'}
                </span>
              </div>
              <div className="ui-eyedropper-readout">
                {hoverSample && eyedropperTarget && (
                  <span className="ui-hex-loupe" aria-live="polite">
                    <i style={{ backgroundColor: hoverSample.hex }} aria-hidden="true" />
                    <code>{hoverSample.hex}</code>
                  </span>
                )}
                {!hoverSample && lastPickedHex && (
                  <span className="ui-hex-loupe">
                    <i style={{ backgroundColor: lastPickedHex }} aria-hidden="true" />
                    <code>已取 {lastPickedHex}</code>
                  </span>
                )}
                {eyedropperTarget && (
                  <button
                    type="button"
                    className="ui-mini-btn"
                    onClick={() => { onSelectEyedropperTarget(null); setHoverSample(null) }}
                  >
                    退出取色
                  </button>
                )}
              </div>
            </div>

            <div className="ui-eyedropper-targets" role="group" aria-label="快捷选择吸管目标颜色变量">
              {quickTargets.map(key => {
                const active = eyedropperTarget === key
                return <button
                  key={key}
                  type="button"
                  className={`ui-chip-btn${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => onSelectEyedropperTarget(active ? null : key)}
                >
                  <Pipette size={11} aria-hidden="true" />
                  <span>{colorTokenLabels[key]}</span>
                </button>
              })}
            </div>

            <div
              className={`ui-detector-canvas-frame${eyedropperTarget ? ' is-picking' : ''}`}
              onDragOver={e => { e.preventDefault(); setDragging(true) }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
            >
              <canvas
                ref={canvasRef}
                className="ui-detector-canvas"
                data-eyedropper-active={eyedropperTarget ? 'true' : 'false'}
                aria-label={eyedropperTarget
                  ? `参考截图吸管取色画布，点击以设置${colorTokenLabels[eyedropperTarget]}`
                  : '参考截图预览画布，点击以使用吸管取色'}
                onPointerMove={handleCanvasPointerMove}
                onPointerLeave={() => setHoverSample(null)}
                onClick={handleCanvasClick}
              />
            </div>

            <div className="ui-detector-file-meta">
              <span title={selectedFile.name}>{selectedFile.name}</span>
              <span>
                {imageDimensions ? `${imageDimensions.width} × ${imageDimensions.height} px · ` : ''}
                {(selectedFile.size / 1024).toFixed(selectedFile.size > 1024 * 100 ? 0 : 1)} KB
              </span>
            </div>
          </div>

          <div className="ui-detector-info-col">
            {sampledPalette.length > 0 && (
              <div className="ui-sampled-palette-box">
                <div className="ui-sampled-palette-head">
                  <strong>本地像素采样主色（{sampledPalette.length} 色）</strong>
                  <small>{eyedropperTarget ? `点击色块直接赋给「${eyedropperTarget}」` : '作为精确 Hex 参考提交给视觉模型'}</small>
                </div>
                <div className="ui-sampled-swatches">
                  {sampledPalette.map(item => (
                    <button
                      key={item.hex}
                      type="button"
                      className="ui-sampled-swatch-btn"
                      title={`${item.hex}${item.roleHint ? ` (${item.roleHint})` : ''} · 占比 ${(item.ratio * 100).toFixed(1)}%`}
                      onClick={() => {
                        const target = eyedropperTarget ?? 'primary'
                        if (!eyedropperTarget) onSelectEyedropperTarget(target)
                        onPickEyedropperColor(target, item.hex)
                        setLastPickedHex(item.hex)
                      }}
                    >
                      <span className="ui-sampled-swatch-dot" style={{ backgroundColor: item.hex }} aria-hidden="true" />
                      <code>{item.hex}</code>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {detection ? (
              <div className="ui-detection-summary" role="status">
                <div className="ui-detection-summary-head">
                  <strong>视觉识别报告</strong>
                  <span className="ui-version-tag">{detection.model}</span>
                </div>
                <div className="ui-tag-row">
                  <span className="ui-analysis-chip">
                    {detection.analysis.themeMode === 'dark' ? '深色模式' : '浅色模式'}
                  </span>
                  <span className="ui-analysis-chip">
                    {densityLabels[detection.analysis.density]}
                  </span>
                  {detection.analysis.visualTags.map(tag => (
                    <span key={tag} className="ui-tag-chip">{tag}</span>
                  ))}
                </div>
                {detection.analysis.styleNotes && (
                  <p className="ui-detection-notes">{detection.analysis.styleNotes}</p>
                )}
                <p className="ui-detection-hint">
                  下方颜色变量已标注「实测 / 推导」来源；可继续用吸管或色盘微调，确认后点击右上角按钮入库。
                </p>
                {detection.analysis.warnings.length > 0 && (
                  <ul className="ui-detection-warnings">
                    {detection.analysis.warnings.map(warn => (
                      <li key={warn}>
                        <AlertTriangle size={13} aria-hidden="true" />
                        <span>{warn}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <div className="ui-detection-placeholder">
                <p>
                  {detecting
                    ? '正在调用视觉模型识别语义配色、字体层级、圆角阴影与设计规范…'
                    : '点击上方「开始检测风格」即可自动填充整套风格变量；也可以直接点击左侧截图上的像素手动吸色。'}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    )}
  </section>
}
