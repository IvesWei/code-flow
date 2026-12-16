import type {
  UiColorTokenName,
  UiFontScaleName,
  UiRadiusTokenName,
  UiSpacingTokenName,
  UiStyleContrastCheck,
  UiStyleTokens,
} from './ui-design.js'

const COLOR_KEYS: readonly UiColorTokenName[] = [
  'primary', 'secondary', 'accent', 'background', 'surface', 'surfaceSubtle',
  'ink', 'muted', 'border', 'success', 'warning', 'danger',
]

const FONT_SCALE_KEYS: readonly UiFontScaleName[] = ['xs', 'sm', 'md', 'lg', 'xl', 'xxl']
const SPACING_KEYS: readonly UiSpacingTokenName[] = ['xs', 'sm', 'md', 'lg', 'xl']
const RADIUS_KEYS: readonly UiRadiusTokenName[] = ['sm', 'md', 'lg', 'pill']

export function normalizeHexColor(raw: string): string | undefined {
  const trimmed = raw.trim()
  const shortMatch = /^#([0-9a-fA-F]{3})$/.exec(trimmed)
  if (shortMatch) {
    const [r, g, b] = shortMatch[1]
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase()
  }
  const fullMatch = /^#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$/.exec(trimmed)
  if (fullMatch) return `#${fullMatch[1]}`.toLowerCase()
  return undefined
}

export function parseHexRgb(hex: string): [number, number, number] | undefined {
  const normalized = normalizeHexColor(hex)
  if (!normalized) return undefined
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
  ]
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
  return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g).toString(16).padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
  else if (max === gn) h = (bn - rn) / d + 2
  else h = (rn - gn) / d + 4
  return [h / 6, s, l]
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255)
    return [v, v, v]
  }
  const hue2rgb = (p: number, q: number, tInput: number) => {
    let t = tInput
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ]
}

function channelLuminance(value: number): number {
  const srgb = value / 255
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
}

export function relativeLuminance(hex: string): number {
  const rgb = parseHexRgb(hex)
  if (!rgb) return 0
  return 0.2126 * channelLuminance(rgb[0]) + 0.7152 * channelLuminance(rgb[1]) + 0.0722 * channelLuminance(rgb[2])
}

export function contrastRatio(foregroundHex: string, backgroundHex: string): number {
  const l1 = relativeLuminance(foregroundHex)
  const l2 = relativeLuminance(backgroundHex)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100
}

export function pickReadableForeground(backgroundHex: string, light = '#ffffff', dark = '#0f172a'): string {
  return contrastRatio(light, backgroundHex) >= contrastRatio(dark, backgroundHex) ? light : dark
}

function nudgeColorForContrast(colorHex: string, againstHex: string, minimum: number): string {
  const rgb = parseHexRgb(colorHex)
  const bgLum = relativeLuminance(againstHex)
  if (!rgb) return bgLum > 0.5 ? '#111827' : '#f8fafc'
  const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2])
  const shouldGoDarker = bgLum > 0.35
  const direction = shouldGoDarker ? -1 : 1
  for (let step = 1; step <= 45; step += 1) {
    const nextL = Math.max(0.04, Math.min(0.96, l + direction * step * 0.02))
    const candidate = rgbToHex(...hslToRgb(h, s, nextL))
    if (contrastRatio(candidate, againstHex) >= minimum) return candidate
  }
  return shouldGoDarker ? '#111827' : '#f8fafc'
}

export function evaluateStyleContrast(tokens: UiStyleTokens): UiStyleContrastCheck[] {
  const inkOnBg = contrastRatio(tokens.colors.ink, tokens.colors.background)
  const inkOnSurface = contrastRatio(tokens.colors.ink, tokens.colors.surface)
  const mutedOnSurface = contrastRatio(tokens.colors.muted, tokens.colors.surface)

  const primaryLum = relativeLuminance(tokens.colors.primary)
  const primaryFg = primaryLum >= 0.36 ? '#0f172a' : '#ffffff'
  const primaryRatio = contrastRatio(primaryFg, tokens.colors.primary)

  return [
    {
      id: 'ink-on-background',
      label: '正文 / 画布底色',
      foreground: tokens.colors.ink,
      background: tokens.colors.background,
      ratio: inkOnBg,
      minimum: 4.5,
      passed: inkOnBg >= 4.5,
      targetToken: 'ink',
      ...(inkOnBg < 4.5 ? { suggestedColor: nudgeColorForContrast(tokens.colors.ink, tokens.colors.background, 4.6) } : {}),
    },
    {
      id: 'ink-on-surface',
      label: '正文 / 卡片表面',
      foreground: tokens.colors.ink,
      background: tokens.colors.surface,
      ratio: inkOnSurface,
      minimum: 4.5,
      passed: inkOnSurface >= 4.5,
      targetToken: 'ink',
      ...(inkOnSurface < 4.5 ? { suggestedColor: nudgeColorForContrast(tokens.colors.ink, tokens.colors.surface, 4.6) } : {}),
    },
    {
      id: 'muted-on-surface',
      label: '辅助文字 / 卡片表面',
      foreground: tokens.colors.muted,
      background: tokens.colors.surface,
      ratio: mutedOnSurface,
      minimum: 3.0,
      passed: mutedOnSurface >= 3.0,
      targetToken: 'muted',
      ...(mutedOnSurface < 3.0 ? { suggestedColor: nudgeColorForContrast(tokens.colors.muted, tokens.colors.surface, 3.2) } : {}),
    },
    {
      id: 'primary-button',
      label: primaryFg === '#ffffff' ? '白字 / 主色按钮' : '深字 / 主色按钮',
      foreground: primaryFg,
      background: tokens.colors.primary,
      ratio: primaryRatio,
      minimum: 4.5,
      passed: primaryRatio >= 4.5,
      targetToken: 'primary',
      ...(primaryRatio < 4.5 ? { suggestedColor: nudgeColorForContrast(tokens.colors.primary, primaryFg, 4.6) } : {}),
    },
  ]
}

export function autoFixStyleContrast(tokens: UiStyleTokens): UiStyleTokens {
  const next: UiStyleTokens = structuredClone(tokens)

  // Ensure ink passes on both surface and background
  const bgLum = relativeLuminance(next.colors.background)
  const surfLum = relativeLuminance(next.colors.surface)
  const inkMinTarget = 4.6
  if (contrastRatio(next.colors.ink, next.colors.surface) < 4.5 || contrastRatio(next.colors.ink, next.colors.background) < 4.5) {
    // Anchor against the closer-luminance surface so both pass
    const anchor = Math.abs(relativeLuminance(next.colors.ink) - surfLum) <= Math.abs(relativeLuminance(next.colors.ink) - bgLum)
      ? next.colors.surface
      : next.colors.background
    let fixedInk = nudgeColorForContrast(next.colors.ink, anchor, inkMinTarget)
    if (contrastRatio(fixedInk, next.colors.background) < 4.5) {
      fixedInk = nudgeColorForContrast(fixedInk, next.colors.background, inkMinTarget)
    }
    if (contrastRatio(fixedInk, next.colors.surface) < 4.5) {
      fixedInk = nudgeColorForContrast(fixedInk, next.colors.surface, inkMinTarget)
    }
    next.colors.ink = fixedInk
  }

  if (contrastRatio(next.colors.muted, next.colors.surface) < 3.0) {
    next.colors.muted = nudgeColorForContrast(next.colors.muted, next.colors.surface, 3.3)
  }

  const primaryLum = relativeLuminance(next.colors.primary)
  const primaryFg = primaryLum >= 0.36 ? '#0f172a' : '#ffffff'
  if (contrastRatio(primaryFg, next.colors.primary) < 4.5) {
    next.colors.primary = nudgeColorForContrast(next.colors.primary, primaryFg, 4.6)
  }

  return next
}

export interface UiStyleColorDiffItem {
  key: UiColorTokenName
  before: string
  after: string
}

export interface UiStyleScalarDiffItem {
  field: string
  label: string
  before: string
  after: string
}

export interface UiStyleRuleDiff {
  added: string[]
  removed: string[]
}

export interface UiStyleVersionDiff {
  colors: UiStyleColorDiffItem[]
  scalars: UiStyleScalarDiffItem[]
  rules: UiStyleRuleDiff
  forbiddenRules: UiStyleRuleDiff
  totalChanges: number
}

function diffStringList(before: readonly string[], after: readonly string[]): UiStyleRuleDiff {
  const beforeSet = new Set(before.map(s => s.trim()).filter(Boolean))
  const afterSet = new Set(after.map(s => s.trim()).filter(Boolean))
  return {
    added: [...afterSet].filter(item => !beforeSet.has(item)),
    removed: [...beforeSet].filter(item => !afterSet.has(item)),
  }
}

export function diffStyleVersionDraft(
  before: { tokens: UiStyleTokens; rules: readonly string[]; forbiddenRules: readonly string[] },
  after: { tokens: UiStyleTokens; rules: readonly string[]; forbiddenRules: readonly string[] },
): UiStyleVersionDiff {
  const colors: UiStyleColorDiffItem[] = []
  for (const key of COLOR_KEYS) {
    const prev = (normalizeHexColor(before.tokens.colors[key]) ?? before.tokens.colors[key]).toLowerCase()
    const next = (normalizeHexColor(after.tokens.colors[key]) ?? after.tokens.colors[key]).toLowerCase()
    if (prev !== next) {
      colors.push({ key, before: before.tokens.colors[key], after: after.tokens.colors[key] })
    }
  }

  const scalars: UiStyleScalarDiffItem[] = []
  const pushScalar = (field: string, label: string, b: string | number, a: string | number) => {
    const bs = String(b).trim()
    const as = String(a).trim()
    if (bs !== as) scalars.push({ field, label, before: bs, after: as })
  }

  pushScalar('typography.fontFamily', '正文字体', before.tokens.typography.fontFamily, after.tokens.typography.fontFamily)
  pushScalar('typography.headingFont', '标题字体', before.tokens.typography.headingFont, after.tokens.typography.headingFont)
  pushScalar('typography.baseSize', '基准字号', `${before.tokens.typography.baseSize}px`, `${after.tokens.typography.baseSize}px`)
  pushScalar('typography.lineHeight', '行高', before.tokens.typography.lineHeight, after.tokens.typography.lineHeight)
  pushScalar('typography.headingWeight', '标题字重', before.tokens.typography.headingWeight, after.tokens.typography.headingWeight)
  for (const key of FONT_SCALE_KEYS) {
    pushScalar(`typography.scale.${key}`, `字阶 ${key}`, `${before.tokens.typography.scale[key]}px`, `${after.tokens.typography.scale[key]}px`)
  }
  for (const key of SPACING_KEYS) {
    pushScalar(`spacing.${key}`, `间距 ${key}`, `${before.tokens.spacing[key]}px`, `${after.tokens.spacing[key]}px`)
  }
  for (const key of RADIUS_KEYS) {
    pushScalar(`radius.${key}`, `圆角 ${key}`, `${before.tokens.radius[key]}px`, `${after.tokens.radius[key]}px`)
  }
  pushScalar('shadow.sm', '轻阴影 sm', before.tokens.shadow.sm, after.tokens.shadow.sm)
  pushScalar('shadow.md', '中阴影 md', before.tokens.shadow.md, after.tokens.shadow.md)

  const rules = diffStringList(before.rules, after.rules)
  const forbiddenRules = diffStringList(before.forbiddenRules, after.forbiddenRules)
  const totalChanges = colors.length + scalars.length + rules.added.length + rules.removed.length + forbiddenRules.added.length + forbiddenRules.removed.length

  return { colors, scalars, rules, forbiddenRules, totalChanges }
}
