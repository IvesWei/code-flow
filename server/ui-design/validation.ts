import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import type {
  UiArtboard,
  UiAsset,
  UiAssetKind,
  UiAssetRef,
  UiColorTokenName,
  UiComplianceIssue,
  UiComplianceReport,
  UiComponentPropDef,
  UiComponentSpec,
  UiComponentVariant,
  UiDesignNode,
  UiDevicePreset,
  UiFontScaleName,
  UiNodeLayout,
  UiNodePadding,
  UiNodeStyle,
  UiNodeType,
  UiRadiusTokenName,
  UiShadowLevel,
  UiSpacingTokenName,
  UiStyleTokens,
} from '../../shared/ui-design.js'

export class UiDesignValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UiDesignValidationError'
  }
}

export const UI_DESIGN_BODY_LIMIT = 4 * 1024 * 1024
export const UI_IMAGE_MAX_BYTES = 4 * 1024 * 1024
export const UI_SVG_MAX_BYTES = 64 * 1024
export const UI_MAX_ARTBOARDS = 24
export const UI_MAX_NODES_PER_ARTBOARD = 250
export const UI_MAX_TREE_DEPTH = 10
export const UI_MAX_SNAPSHOTS = 40
export const UI_MAX_CANDIDATES = 20
export const UI_MAX_JOBS = 40
export const UI_MAX_VERSIONS = 60

export const colorTokenNames: readonly UiColorTokenName[] = [
  'primary', 'secondary', 'accent', 'background', 'surface', 'surfaceSubtle',
  'ink', 'muted', 'border', 'success', 'warning', 'danger',
]
export const fontScaleNames: readonly UiFontScaleName[] = ['xs', 'sm', 'md', 'lg', 'xl', 'xxl']
export const spacingTokenNames: readonly UiSpacingTokenName[] = ['xs', 'sm', 'md', 'lg', 'xl']
export const radiusTokenNames: readonly UiRadiusTokenName[] = ['sm', 'md', 'lg', 'pill']
export const shadowLevels: readonly UiShadowLevel[] = ['none', 'sm', 'md']
export const assetKinds: readonly UiAssetKind[] = ['icon', 'logo', 'image', 'component']
export const nodeTypes: readonly UiNodeType[] = ['frame', 'text', 'image', 'icon', 'component-instance']
export const devicePresets: readonly UiDevicePreset[] = ['desktop', 'tablet', 'mobile', 'custom']

const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype'])
const hexColorPattern = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const shadowPattern = /^(?:none|(?:inset\s+)?(?:-?\d{1,3}(?:\.\d{1,2})?px\s+){2,4}(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d{1,3}))?\s*\))(?:\s*,\s*(?:inset\s+)?(?:-?\d{1,3}(?:\.\d{1,2})?px\s+){2,4}(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d{1,3}))?\s*\)))*)$/
const idPattern = /^[A-Za-z0-9_-]{1,80}$/
const fontFamilyPattern = /^[A-Za-z0-9\u4e00-\u9fff ,'"-]{1,160}$/

function fail(message: string): never {
  throw new UiDesignValidationError(message)
}

export function requireRecord(value: unknown, label: string, allowedKeys?: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} 必须是对象`)
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (forbiddenKeys.has(key)) fail(`${label} 包含非法字段名`)
    if (allowedKeys && !allowedKeys.includes(key)) fail(`${label} 包含未定义字段：${key}`)
  }
  return record
}

export function requireString(value: unknown, label: string, maxLength: number, allowEmpty = false): string {
  if (typeof value !== 'string') fail(`${label} 必须是字符串`)
  const trimmed = value.trim()
  if (!allowEmpty && !trimmed) fail(`${label} 不能为空`)
  if (trimmed.length > maxLength) fail(`${label} 超过最大长度 ${maxLength}`)
  return trimmed
}

export function optionalString(value: unknown, label: string, maxLength: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') fail(`${label} 必须是字符串`)
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (trimmed.length > maxLength) fail(`${label} 超过最大长度 ${maxLength}`)
  return trimmed
}

export function requireNumber(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${label} 必须是有效数字`)
  if (value < min || value > max) fail(`${label} 必须在 ${min} 到 ${max} 之间`)
  return Math.round(value * 100) / 100
}

export function requireHexColor(value: unknown, label: string): string {
  const color = requireString(value, label, 16)
  if (!hexColorPattern.test(color)) fail(`${label} 必须是合法的十六进制颜色值`)
  return color
}

export function requireId(value: unknown, label: string): string {
  const id = requireString(value, label, 80)
  if (!idPattern.test(id)) fail(`${label} 格式无效`)
  return id
}

export function requireStringArray(value: unknown, label: string, maxItems: number, maxItemLength: number): string[] {
  if (!Array.isArray(value)) fail(`${label} 必须是数组`)
  if (value.length > maxItems) fail(`${label} 数量不能超过 ${maxItems}`)
  const out: string[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    const item = requireString(entry, label, maxItemLength)
    if (!seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return out
}

export function safeJsonParse(raw: string, label = 'JSON'): unknown {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n?```\s*$/i, '$1').trim()
  if (!cleaned) fail(`${label} 为空`)
  if (cleaned.length > UI_DESIGN_BODY_LIMIT) fail(`${label} 超过体积限制`)
  try {
    return JSON.parse(cleaned, (key, value: unknown) => {
      if (forbiddenKeys.has(key)) fail(`${label} 包含禁止的键 ${key}`)
      return value
    })
  } catch (error) {
    if (error instanceof UiDesignValidationError) throw error
    fail(`${label} 不是合法 JSON`)
  }
}

export function validateStyleTokens(value: unknown): UiStyleTokens {
  const root = requireRecord(value, '风格变量', ['colors', 'typography', 'spacing', 'radius', 'shadow'])
  const rawColors = requireRecord(root.colors, 'colors', colorTokenNames)
  const colors = {} as Record<UiColorTokenName, string>
  for (const name of colorTokenNames) colors[name] = requireHexColor(rawColors[name], `colors.${name}`)

  const rawType = requireRecord(root.typography, 'typography', ['fontFamily', 'headingFont', 'baseSize', 'scale', 'lineHeight', 'headingWeight'])
  const fontFamily = requireString(rawType.fontFamily, 'typography.fontFamily', 160)
  const headingFont = requireString(rawType.headingFont, 'typography.headingFont', 160)
  if (!fontFamilyPattern.test(fontFamily) || !fontFamilyPattern.test(headingFont)) fail('字体名称包含不支持的字符')
  const baseSize = requireNumber(rawType.baseSize, 'typography.baseSize', 10, 32)
  const lineHeight = requireNumber(rawType.lineHeight, 'typography.lineHeight', 1, 2.5)
  const headingWeight = rawType.headingWeight
  if (headingWeight !== 500 && headingWeight !== 600 && headingWeight !== 700) fail('typography.headingWeight 必须为 500、600 或 700')
  const rawScale = requireRecord(rawType.scale, 'typography.scale', fontScaleNames)
  const scale = {} as Record<UiFontScaleName, number>
  for (const name of fontScaleNames) scale[name] = requireNumber(rawScale[name], `typography.scale.${name}`, 10, 72)

  const rawSpacing = requireRecord(root.spacing, 'spacing', spacingTokenNames)
  const spacing = {} as Record<UiSpacingTokenName, number>
  for (const name of spacingTokenNames) spacing[name] = requireNumber(rawSpacing[name], `spacing.${name}`, 0, 128)

  const rawRadius = requireRecord(root.radius, 'radius', radiusTokenNames)
  const radius = {} as Record<UiRadiusTokenName, number>
  for (const name of radiusTokenNames) radius[name] = requireNumber(rawRadius[name], `radius.${name}`, 0, 999)

  const rawShadow = requireRecord(root.shadow, 'shadow', ['sm', 'md'])
  const sm = requireString(rawShadow.sm, 'shadow.sm', 160)
  const md = requireString(rawShadow.md, 'shadow.md', 160)
  if (!shadowPattern.test(sm) || !shadowPattern.test(md)) fail('shadow 格式不符合安全规则')

  return {
    colors,
    typography: { fontFamily, headingFont, baseSize, scale, lineHeight, headingWeight },
    spacing,
    radius,
    shadow: { sm, md },
  }
}

const allowedSvgTags = new Set([
  'svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon',
  'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'title',
])

const canonicalSvgTags: Record<string, string> = {
  lineargradient: 'linearGradient',
  radialgradient: 'radialGradient',
  clippath: 'clipPath',
}

const allowedSvgAttrs = new Set([
  'viewbox', 'width', 'height', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity', 'fill-opacity', 'fill-rule', 'clip-rule',
  'opacity', 'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'points', 'transform',
  'id', 'offset', 'stop-color', 'stop-opacity', 'gradientunits', 'clip-path', 'preserveaspectratio', 'xmlns',
])

const canonicalSvgAttrs: Record<string, string> = {
  viewbox: 'viewBox',
  gradientunits: 'gradientUnits',
  preserveaspectratio: 'preserveAspectRatio',
}

const safeLocalUrlPattern = /^url\(#[A-Za-z0-9_-]{1,64}\)$/
const unsafeValuePattern = /(?:javascript:|vbscript:|data:|expression\s*\(|https?:|\/\/)/i

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export function validateSafeSvg(raw: unknown): string {
  const input = requireString(raw, 'SVG 源码', UI_SVG_MAX_BYTES)
  if (Buffer.byteLength(input, 'utf8') > UI_SVG_MAX_BYTES) fail('SVG 文件不能超过 64 KB')
  const fragment = parseFragment(input)
  const rootElements: DefaultTreeAdapterTypes.Element[] = []
  for (const child of fragment.childNodes) {
    if ('tagName' in child) rootElements.push(child)
    else if ('value' in child && child.value.trim()) fail('SVG 根节点之外不能包含杂散文本')
  }
  if (rootElements.length !== 1 || rootElements[0].tagName.toLowerCase() !== 'svg') {
    fail('SVG 必须包含且仅包含一个 <svg> 根元素')
  }

  let elementCount = 0
  const serializeNode = (node: DefaultTreeAdapterTypes.Element, isRoot: boolean): string => {
    elementCount += 1
    if (elementCount > 300) fail('SVG 元素数量不能超过 300')
    const lowerTag = node.tagName.toLowerCase()
    if (!allowedSvgTags.has(lowerTag)) fail(`SVG 包含禁止的标签：<${lowerTag}>`)
    const tag = canonicalSvgTags[lowerTag] ?? lowerTag

    const attrs: string[] = []
    let hasXmlns = false
    let hasViewBox = false
    for (const attr of node.attrs) {
      const lowerName = attr.name.toLowerCase()
      if (lowerName.startsWith('on') || !allowedSvgAttrs.has(lowerName)) {
        fail(`SVG 包含禁止的属性：${attr.name}`)
      }
      const value = attr.value.trim()
      if (value.length > 8000) fail(`SVG 属性 ${attr.name} 过长`)
      if (lowerName === 'xmlns') {
        if (value !== 'http://www.w3.org/2000/svg') fail('SVG xmlns 必须为 http://www.w3.org/2000/svg')
        hasXmlns = true
        attrs.push('xmlns="http://www.w3.org/2000/svg"')
        continue
      }
      if (unsafeValuePattern.test(value)) fail(`SVG 属性 ${attr.name} 包含不安全的值`)
      if (/url\s*\(/i.test(value) && !safeLocalUrlPattern.test(value)) {
        fail(`SVG 属性 ${attr.name} 仅允许引用本地 #id`)
      }
      if (lowerName === 'viewbox') {
        if (!/^-?\d+(?:\.\d+)?(?:\s+|,)-?\d+(?:\.\d+)?(?:\s+|,)\d+(?:\.\d+)?(?:\s+|,)\d+(?:\.\d+)?$/.test(value)) {
          fail('SVG viewBox 格式无效')
        }
        hasViewBox = true
      }
      const canonical = canonicalSvgAttrs[lowerName] ?? lowerName
      attrs.push(`${canonical}="${escapeXml(value)}"`)
    }
    if (isRoot && !hasXmlns) attrs.unshift('xmlns="http://www.w3.org/2000/svg"')
    if (isRoot && !hasViewBox) attrs.push('viewBox="0 0 24 24"')

    const childParts: string[] = []
    for (const child of node.childNodes) {
      if ('tagName' in child) {
        childParts.push(serializeNode(child, false))
      } else if (lowerTag === 'title' && 'value' in child) {
        const text = child.value.trim()
        if (text) childParts.push(escapeXml(text.slice(0, 120)))
      }
    }
    const attrString = attrs.length ? ` ${attrs.join(' ')}` : ''
    if (!childParts.length) return `<${tag}${attrString}/>`
    return `<${tag}${attrString}>${childParts.join('')}</${tag}>`
  }

  return serializeNode(rootElements[0], true)
}

function validatePadding(value: unknown): UiNodePadding | undefined {
  if (value === undefined) return undefined
  const p = requireRecord(value, 'padding', ['top', 'right', 'bottom', 'left'])
  return {
    top: requireNumber(p.top, 'padding.top', 0, 240),
    right: requireNumber(p.right, 'padding.right', 0, 240),
    bottom: requireNumber(p.bottom, 'padding.bottom', 0, 240),
    left: requireNumber(p.left, 'padding.left', 0, 240),
  }
}

export function validateLayout(value: unknown): UiNodeLayout {
  const layout = requireRecord(value, 'layout', ['direction', 'gap', 'padding', 'alignItems', 'justifyContent', 'wrap'])
  const out: UiNodeLayout = {}
  if (layout.direction !== undefined) {
    if (layout.direction !== 'vertical' && layout.direction !== 'horizontal' && layout.direction !== 'free') fail('layout.direction 无效')
    out.direction = layout.direction
  }
  if (layout.gap !== undefined) out.gap = requireNumber(layout.gap, 'layout.gap', 0, 240)
  if (layout.padding !== undefined) out.padding = validatePadding(layout.padding)
  if (layout.alignItems !== undefined) {
    if (!['start', 'center', 'end', 'stretch'].includes(String(layout.alignItems))) fail('layout.alignItems 无效')
    out.alignItems = layout.alignItems as UiNodeLayout['alignItems']
  }
  if (layout.justifyContent !== undefined) {
    if (!['start', 'center', 'end', 'between'].includes(String(layout.justifyContent))) fail('layout.justifyContent 无效')
    out.justifyContent = layout.justifyContent as UiNodeLayout['justifyContent']
  }
  if (layout.wrap !== undefined) {
    if (typeof layout.wrap !== 'boolean') fail('layout.wrap 必须是布尔值')
    out.wrap = layout.wrap
  }
  return out
}

function validateDimension(value: unknown, label: string): number | 'fill' | 'hug' | undefined {
  if (value === undefined) return undefined
  if (value === 'fill' || value === 'hug') return value
  return requireNumber(value, label, 1, 8000)
}

export function validateNodeStyle(value: unknown): UiNodeStyle {
  const raw = requireRecord(value, 'style', [
    'width', 'height', 'minWidth', 'minHeight', 'x', 'y',
    'backgroundToken', 'backgroundColor', 'textToken', 'textColor',
    'borderToken', 'borderColor', 'borderWidth', 'radiusToken', 'radius',
    'shadow', 'fontSizeToken', 'fontSize', 'fontWeight', 'textAlign', 'opacity',
  ])
  const out: UiNodeStyle = {}
  if (raw.width !== undefined) out.width = validateDimension(raw.width, 'style.width')
  if (raw.height !== undefined) out.height = validateDimension(raw.height, 'style.height')
  if (raw.minWidth !== undefined) out.minWidth = requireNumber(raw.minWidth, 'style.minWidth', 0, 8000)
  if (raw.minHeight !== undefined) out.minHeight = requireNumber(raw.minHeight, 'style.minHeight', 0, 8000)
  if (raw.x !== undefined) out.x = requireNumber(raw.x, 'style.x', -4000, 8000)
  if (raw.y !== undefined) out.y = requireNumber(raw.y, 'style.y', -4000, 8000)
  if (raw.backgroundToken !== undefined) {
    if (!colorTokenNames.includes(raw.backgroundToken as UiColorTokenName)) fail('style.backgroundToken 无效')
    out.backgroundToken = raw.backgroundToken as UiColorTokenName
  }
  if (raw.backgroundColor !== undefined) out.backgroundColor = requireHexColor(raw.backgroundColor, 'style.backgroundColor')
  if (raw.textToken !== undefined) {
    if (!colorTokenNames.includes(raw.textToken as UiColorTokenName)) fail('style.textToken 无效')
    out.textToken = raw.textToken as UiColorTokenName
  }
  if (raw.textColor !== undefined) out.textColor = requireHexColor(raw.textColor, 'style.textColor')
  if (raw.borderToken !== undefined) {
    if (!colorTokenNames.includes(raw.borderToken as UiColorTokenName)) fail('style.borderToken 无效')
    out.borderToken = raw.borderToken as UiColorTokenName
  }
  if (raw.borderColor !== undefined) out.borderColor = requireHexColor(raw.borderColor, 'style.borderColor')
  if (raw.borderWidth !== undefined) out.borderWidth = requireNumber(raw.borderWidth, 'style.borderWidth', 0, 16)
  if (raw.radiusToken !== undefined) {
    if (!radiusTokenNames.includes(raw.radiusToken as UiRadiusTokenName)) fail('style.radiusToken 无效')
    out.radiusToken = raw.radiusToken as UiRadiusTokenName
  }
  if (raw.radius !== undefined) out.radius = requireNumber(raw.radius, 'style.radius', 0, 999)
  if (raw.shadow !== undefined) {
    if (!shadowLevels.includes(raw.shadow as UiShadowLevel)) fail('style.shadow 无效')
    out.shadow = raw.shadow as UiShadowLevel
  }
  if (raw.fontSizeToken !== undefined) {
    if (!fontScaleNames.includes(raw.fontSizeToken as UiFontScaleName)) fail('style.fontSizeToken 无效')
    out.fontSizeToken = raw.fontSizeToken as UiFontScaleName
  }
  if (raw.fontSize !== undefined) out.fontSize = requireNumber(raw.fontSize, 'style.fontSize', 10, 96)
  if (raw.fontWeight !== undefined) {
    if (![400, 500, 600, 700].includes(Number(raw.fontWeight))) fail('style.fontWeight 必须为 400、500、600 或 700')
    out.fontWeight = Number(raw.fontWeight) as 400 | 500 | 600 | 700
  }
  if (raw.textAlign !== undefined) {
    if (!['left', 'center', 'right'].includes(String(raw.textAlign))) fail('style.textAlign 无效')
    out.textAlign = raw.textAlign as 'left' | 'center' | 'right'
  }
  if (raw.opacity !== undefined) out.opacity = requireNumber(raw.opacity, 'style.opacity', 0, 1)
  return out
}

export function validateAssetRef(value: unknown, label = 'assetRef'): UiAssetRef {
  const raw = requireRecord(value, label, ['assetId', 'versionId', 'kind'])
  const assetId = requireId(raw.assetId, `${label}.assetId`)
  const versionId = requireId(raw.versionId, `${label}.versionId`)
  if (!assetKinds.includes(raw.kind as UiAssetKind)) fail(`${label}.kind 无效`)
  return { assetId, versionId, kind: raw.kind as UiAssetKind }
}

function validatePropOverrides(value: unknown): Record<string, string | boolean> | undefined {
  if (value === undefined) return undefined
  const raw = requireRecord(value, 'propOverrides')
  const keys = Object.keys(raw)
  if (keys.length > 32) fail('propOverrides 字段数量不能超过 32')
  const out: Record<string, string | boolean> = {}
  for (const key of keys) {
    if (!idPattern.test(key)) fail(`propOverrides 键名无效：${key}`)
    const val = raw[key]
    if (typeof val === 'boolean') out[key] = val
    else if (typeof val === 'string') {
      if (val.length > 500) fail(`propOverrides.${key} 超过长度限制`)
      out[key] = val
    } else {
      fail(`propOverrides.${key} 必须为字符串或布尔值`)
    }
  }
  return out
}

export function validateDesignNode(value: unknown, depth = 0, counter = { count: 0 }, seenIds = new Set<string>()): UiDesignNode {
  if (depth > UI_MAX_TREE_DEPTH) fail(`节点嵌套深度不能超过 ${UI_MAX_TREE_DEPTH}`)
  counter.count += 1
  if (counter.count > UI_MAX_NODES_PER_ARTBOARD) fail(`单个画板节点数不能超过 ${UI_MAX_NODES_PER_ARTBOARD}`)
  const raw = requireRecord(value, '节点', [
    'id', 'type', 'name', 'visible', 'locked', 'layout', 'style', 'text', 'assetRef', 'variant', 'propOverrides', 'children',
  ])
  const id = requireId(raw.id, '节点 id')
  if (seenIds.has(id)) fail(`画板内存在重复节点 id：${id}`)
  seenIds.add(id)

  if (!nodeTypes.includes(raw.type as UiNodeType)) fail(`不支持的节点类型：${String(raw.type)}`)
  const type = raw.type as UiNodeType
  const name = requireString(raw.name, '节点名称', 80)
  const node: UiDesignNode = { id, type, name }
  if (raw.visible !== undefined) {
    if (typeof raw.visible !== 'boolean') fail('visible 必须是布尔值')
    node.visible = raw.visible
  }
  if (raw.locked !== undefined) {
    if (typeof raw.locked !== 'boolean') fail('locked 必须是布尔值')
    node.locked = raw.locked
  }
  if (raw.layout !== undefined) node.layout = validateLayout(raw.layout)
  if (raw.style !== undefined) node.style = validateNodeStyle(raw.style)

  if (type === 'text') {
    node.text = requireString(raw.text ?? '', '文本内容', 2000, true)
  } else if (type === 'icon' || type === 'image') {
    if (raw.assetRef !== undefined) {
      const ref = validateAssetRef(raw.assetRef, `${name}.assetRef`)
      if (type === 'icon' && ref.kind !== 'icon' && ref.kind !== 'logo') fail('icon 节点仅可引用 icon 或 logo 资产')
      if (type === 'image' && ref.kind !== 'image' && ref.kind !== 'logo') fail('image 节点仅可引用 image 或 logo 资产')
      node.assetRef = ref
    }
  } else if (type === 'component-instance') {
    if (raw.assetRef === undefined) fail(`组件实例 ${name} 必须提供 assetRef`)
    const ref = validateAssetRef(raw.assetRef, `${name}.assetRef`)
    if (ref.kind !== 'component') fail(`组件实例 ${name} 只能引用 component 类型资产`)
    node.assetRef = ref
    node.variant = optionalString(raw.variant, `${name}.variant`, 64)
    node.propOverrides = validatePropOverrides(raw.propOverrides)
  } else if (type === 'frame') {
    if (raw.children !== undefined) {
      if (!Array.isArray(raw.children)) fail(`容器 ${name} 的 children 必须是数组`)
      node.children = raw.children.map(child => validateDesignNode(child, depth + 1, counter, seenIds))
    } else {
      node.children = []
    }
  }
  return node
}

export function validateArtboard(value: unknown, seenBoardIds = new Set<string>()): UiArtboard {
  const raw = requireRecord(value, '画板', [
    'id', 'name', 'description', 'x', 'y', 'width', 'height', 'devicePreset', 'backgroundToken', 'layout', 'children',
  ])
  const id = requireId(raw.id, '画板 id')
  if (seenBoardIds.has(id)) fail(`存在重复画板 id：${id}`)
  seenBoardIds.add(id)
  const name = requireString(raw.name, '画板名称', 100)
  const description = optionalString(raw.description, '画板说明', 300)
  const x = requireNumber(raw.x, '画板 x', -8000, 16000)
  const y = requireNumber(raw.y, '画板 y', -8000, 16000)
  const width = requireNumber(raw.width, '画板 width', 240, 3840)
  const height = requireNumber(raw.height, '画板 height', 240, 6000)
  const devicePreset = raw.devicePreset === undefined ? 'desktop' : raw.devicePreset
  if (!devicePresets.includes(devicePreset as UiDevicePreset)) fail('devicePreset 无效')
  const backgroundToken = raw.backgroundToken === undefined ? 'background' : raw.backgroundToken
  if (!colorTokenNames.includes(backgroundToken as UiColorTokenName)) fail('画板 backgroundToken 无效')
  const layout = raw.layout === undefined ? { direction: 'vertical' as const, gap: 16, padding: { top: 24, right: 24, bottom: 24, left: 24 } } : validateLayout(raw.layout)
  if (!Array.isArray(raw.children)) fail('画板 children 必须是数组')
  const counter = { count: 0 }
  const seenNodeIds = new Set<string>()
  const children = raw.children.map(child => validateDesignNode(child, 0, counter, seenNodeIds))
  return {
    id, name, ...(description ? { description } : {}), x, y, width, height,
    devicePreset: devicePreset as UiDevicePreset,
    backgroundToken: backgroundToken as UiColorTokenName,
    layout, children,
  }
}

export function validateArtboards(value: unknown): UiArtboard[] {
  if (!Array.isArray(value)) fail('artboards 必须是数组')
  if (value.length > UI_MAX_ARTBOARDS) fail(`画板数量不能超过 ${UI_MAX_ARTBOARDS}`)
  const seen = new Set<string>()
  return value.map(item => validateArtboard(item, seen))
}

export function validateComponentSpec(value: unknown): UiComponentSpec {
  const raw = requireRecord(value, '组件规范', ['root', 'props', 'variants', 'defaultWidth', 'defaultHeight'])
  const root = validateDesignNode(raw.root, 0, { count: 0 }, new Set<string>())
  if (root.type !== 'frame') fail('组件根节点必须是 frame')
  if (!Array.isArray(raw.props) || raw.props.length > 24) fail('组件 props 必须是长度不超过 24 的数组')
  const seenProp = new Set<string>()
  const props: UiComponentPropDef[] = raw.props.map(item => {
    const def = requireRecord(item, '组件属性', ['name', 'label', 'type', 'defaultValue', 'options'])
    const name = requireId(def.name, '属性名')
    if (seenProp.has(name)) fail(`组件存在重复属性：${name}`)
    seenProp.add(name)
    const label = requireString(def.label, '属性标题', 60)
    if (!['text', 'boolean', 'enum', 'token-color'].includes(String(def.type))) fail(`属性 ${name} 类型无效`)
    const type = def.type as UiComponentPropDef['type']
    let options: string[] | undefined
    if (type === 'enum') {
      options = requireStringArray(def.options, `属性 ${name} 选项`, 20, 60)
      if (!options.length) fail(`枚举属性 ${name} 至少需要一个选项`)
    }
    if (type === 'boolean') {
      if (typeof def.defaultValue !== 'boolean') fail(`布尔属性 ${name} 默认值必须为布尔值`)
    } else {
      if (typeof def.defaultValue !== 'string' || def.defaultValue.length > 300) fail(`属性 ${name} 默认值必须为字符串`)
      if (type === 'enum' && options && !options.includes(def.defaultValue)) fail(`枚举属性 ${name} 默认值不在选项中`)
      if (type === 'token-color' && !colorTokenNames.includes(def.defaultValue as UiColorTokenName)) fail(`颜色变量属性 ${name} 默认值无效`)
    }
    return { name, label, type, defaultValue: def.defaultValue as string | boolean, ...(options ? { options } : {}) }
  })

  if (!Array.isArray(raw.variants) || raw.variants.length < 1 || raw.variants.length > 16) fail('组件至少需要 1 个、最多 16 个变体')
  const seenVariant = new Set<string>()
  const variants: UiComponentVariant[] = raw.variants.map(item => {
    const v = requireRecord(item, '组件变体', ['name', 'label', 'propOverrides', 'styleOverrides'])
    const name = requireId(v.name, '变体名')
    if (seenVariant.has(name)) fail(`组件存在重复变体：${name}`)
    seenVariant.add(name)
    const label = requireString(v.label, '变体标题', 60)
    const propOverrides = validatePropOverrides(v.propOverrides)
    const styleOverrides = v.styleOverrides === undefined ? undefined : validateNodeStyle(v.styleOverrides)
    return { name, label, ...(propOverrides ? { propOverrides } : {}), ...(styleOverrides ? { styleOverrides } : {}) }
  })

  const defaultWidth = requireNumber(raw.defaultWidth, '组件默认宽度', 24, 1440)
  const defaultHeight = requireNumber(raw.defaultHeight, '组件默认高度', 20, 1200)
  return { root, props, variants, defaultWidth, defaultHeight }
}

export function collectReferencedAssets(artboards: readonly UiArtboard[], visibleOnly = false): Map<string, { assetId: string; versionId: string; kind: UiAssetKind; count: number }> {
  const used = new Map<string, { assetId: string; versionId: string; kind: UiAssetKind; count: number }>()
  const walk = (nodes: readonly UiDesignNode[]) => {
    for (const node of nodes) {
      if (visibleOnly && node.visible === false) continue
      if (node.assetRef) {
        const key = `${node.assetRef.assetId}@${node.assetRef.versionId}`
        const current = used.get(key)
        if (current) current.count += 1
        else used.set(key, { assetId: node.assetRef.assetId, versionId: node.assetRef.versionId, kind: node.assetRef.kind, count: 1 })
      }
      if (node.children?.length) walk(node.children)
    }
  }
  for (const board of artboards) walk(board.children)
  return used
}

export function evaluateCompliance(
  artboards: readonly UiArtboard[],
  styleId: string,
  requiredAssets: readonly UiAssetRef[],
  referenceAssets: readonly UiAssetRef[],
  catalog: readonly UiAsset[],
): UiComplianceReport {
  const byId = new Map(catalog.map(asset => [asset.id, asset]))
  const usedMap = collectReferencedAssets(artboards, true)
  const usedAssets = [...usedMap.values()]
  const missingRequiredAssets: UiComplianceIssue[] = []
  const incompatibleAssets: UiComplianceIssue[] = []
  const warnings: string[] = []

  const checkCompatibility = (ref: UiAssetRef): { asset?: UiAsset; compatible: boolean; reason?: string } => {
    const asset = byId.get(ref.assetId)
    if (!asset) return { compatible: false, reason: '指定资产不存在或不属于当前用户' }
    const version = asset.versions.find(v => v.versionId === ref.versionId)
    if (!version) return { asset, compatible: false, reason: '指定资产版本不存在' }
    if (version.compatibleStyleIds?.length && !version.compatibleStyleIds.includes(styleId)) {
      return { asset, compatible: false, reason: `该资产版本仅兼容指定风格，与当前所选风格不匹配` }
    }
    return { asset, compatible: true }
  }

  for (const req of requiredAssets) {
    const checked = checkCompatibility(req)
    const name = checked.asset?.name ?? req.assetId
    if (!checked.compatible) {
      incompatibleAssets.push({ assetId: req.assetId, versionId: req.versionId, name, reason: checked.reason! })
    }
    const exactKey = `${req.assetId}@${req.versionId}`
    if (!usedMap.has(exactKey)) {
      const sameAssetDifferentVersion = usedAssets.find(item => item.assetId === req.assetId)
      missingRequiredAssets.push({
        assetId: req.assetId,
        versionId: req.versionId,
        name,
        reason: sameAssetDifferentVersion
          ? `生成结果引用了资产的其他版本 (${sameAssetDifferentVersion.versionId})，未按指定版本 (${req.versionId}) 使用`
          : '生成结果未在可见节点中引用该必用资产',
      })
    }
  }

  for (const used of usedAssets) {
    const checked = checkCompatibility(used)
    if (!checked.compatible) {
      const alreadyRecorded = incompatibleAssets.some(item => item.assetId === used.assetId && item.versionId === used.versionId)
      if (!alreadyRecorded) {
        incompatibleAssets.push({
          assetId: used.assetId,
          versionId: used.versionId,
          name: checked.asset?.name ?? used.assetId,
          reason: checked.reason!,
        })
      }
    }
  }

  for (const ref of referenceAssets) {
    const checked = checkCompatibility(ref)
    if (!checked.compatible) {
      warnings.push(`参考资产「${checked.asset?.name ?? ref.assetId}」：${checked.reason}`)
    }
  }

  const requiredSatisfied = missingRequiredAssets.length === 0 && !incompatibleAssets.some(issue =>
    requiredAssets.some(req => req.assetId === issue.assetId && req.versionId === issue.versionId),
  )

  return { requiredSatisfied, usedAssets, missingRequiredAssets, incompatibleAssets, warnings }
}
