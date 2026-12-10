import { randomUUID } from 'node:crypto'
import type { UiArtboard, UiAsset, UiAssetVersion, UiComponentSpec, UiStyle, UiStyleTokens, UiStyleVersion } from '../../shared/ui-design.js'
import { jsonDigest } from '../storage/json-digest.js'
import { validateComponentSpec, validateSafeSvg, validateStyleTokens } from './validation.js'

export function buildStyleVersion(versionNumber: number, input: {
  summary: string
  rules: string[]
  forbiddenRules: string[]
  tokens: UiStyleTokens
  createdAt: string
}): UiStyleVersion {
  const tokens = validateStyleTokens(input.tokens)
  const payload = { summary: input.summary, rules: input.rules, forbiddenRules: input.forbiddenRules, tokens }
  return {
    versionId: randomUUID(),
    versionNumber,
    summary: input.summary,
    rules: input.rules,
    forbiddenRules: input.forbiddenRules,
    tokens,
    createdAt: input.createdAt,
    fingerprint: jsonDigest(payload),
  }
}

export function buildAssetVersion(versionNumber: number, input: {
  source: UiAssetVersion['source']
  compatibleStyleIds?: string[]
  styleRef?: UiAssetVersion['styleRef']
  svg?: string
  imageFile?: UiAssetVersion['imageFile']
  component?: UiComponentSpec
  tags: string[]
  notes?: string
  createdAt: string
}): UiAssetVersion {
  const svg = input.svg !== undefined ? validateSafeSvg(input.svg) : undefined
  const component = input.component !== undefined ? validateComponentSpec(input.component) : undefined
  const payload = {
    source: input.source,
    compatibleStyleIds: input.compatibleStyleIds,
    styleRef: input.styleRef,
    svg,
    imageFile: input.imageFile,
    component,
    tags: input.tags,
    notes: input.notes,
  }
  return {
    versionId: randomUUID(),
    versionNumber,
    source: input.source,
    ...(input.compatibleStyleIds?.length ? { compatibleStyleIds: input.compatibleStyleIds } : {}),
    ...(input.styleRef ? { styleRef: input.styleRef } : {}),
    ...(svg ? { svg } : {}),
    ...(input.imageFile ? { imageFile: input.imageFile } : {}),
    ...(component ? { component } : {}),
    tags: input.tags,
    ...(input.notes ? { notes: input.notes } : {}),
    createdAt: input.createdAt,
    fingerprint: jsonDigest(payload),
  }
}

export function createStarterLibrary(ownerId: number, now = new Date().toISOString()): { styles: UiStyle[]; assets: UiAsset[] } {
  const opsStyleId = randomUUID()
  const brandStyleId = randomUUID()

  const opsTokens: UiStyleTokens = {
    colors: {
      primary: '#286b4e',
      secondary: '#3c5247',
      accent: '#1d7a5f',
      background: '#f5f6f5',
      surface: '#ffffff',
      surfaceSubtle: '#f0f3f1',
      ink: '#252b2a',
      muted: '#626c67',
      border: '#dfe4e1',
      success: '#247a52',
      warning: '#b7791f',
      danger: '#c53f34',
    },
    typography: {
      fontFamily: '"IBM Plex Sans", "Noto Sans SC", system-ui, sans-serif',
      headingFont: '"IBM Plex Sans", "Noto Sans SC", system-ui, sans-serif',
      baseSize: 14,
      scale: { xs: 11, sm: 12, md: 14, lg: 16, xl: 20, xxl: 26 },
      lineHeight: 1.5,
      headingWeight: 600,
    },
    spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 },
    radius: { sm: 4, md: 6, lg: 10, pill: 999 },
    shadow: {
      sm: '0px 1px 2px rgba(24, 34, 29, 0.06)',
      md: '0px 8px 20px rgba(24, 34, 29, 0.08)',
    },
  }

  const brandTokens: UiStyleTokens = {
    colors: {
      primary: '#2563eb',
      secondary: '#334155',
      accent: '#f97316',
      background: '#f8fafc',
      surface: '#ffffff',
      surfaceSubtle: '#f1f5f9',
      ink: '#0f172a',
      muted: '#64748b',
      border: '#e2e8f0',
      success: '#16a34a',
      warning: '#d97706',
      danger: '#dc2626',
    },
    typography: {
      fontFamily: '"Inter", "Noto Sans SC", system-ui, sans-serif',
      headingFont: '"Inter", "Noto Sans SC", system-ui, sans-serif',
      baseSize: 14,
      scale: { xs: 11, sm: 12, md: 14, lg: 17, xl: 22, xxl: 28 },
      lineHeight: 1.55,
      headingWeight: 700,
    },
    spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 36 },
    radius: { sm: 6, md: 10, lg: 14, pill: 999 },
    shadow: {
      sm: '0px 1px 3px rgba(15, 23, 42, 0.08)',
      md: '0px 10px 24px rgba(15, 23, 42, 0.1)',
    },
  }

  const opsStyle: UiStyle = {
    id: opsStyleId,
    ownerId,
    name: '运营工作台 · 极简瑞士风',
    description: '适用于后台列表、表单与数据看板，强调高对比度、紧凑栅格与克制的边框层次。',
    status: 'active',
    version: 1,
    latestVersionNumber: 1,
    versions: [buildStyleVersion(1, {
      summary: '预置 v1：克制的灰白基底 + 森林绿主操作色，4/8px 紧凑间距。',
      rules: [
        '工作区以白底和浅灰底为主，主色仅用于首要操作与选中态',
        '正文对比度 >= 4.5:1，列表与表单优先使用纵向与横向弹性布局',
        '状态反馈结合图标/文字与语义色，不单靠颜色传递状态',
      ],
      forbiddenRules: [
        '禁止使用大面积高饱和霓虹渐变或重度毛玻璃遮挡文字',
        '禁止在同一层级混用 3 种以上圆角或装饰性 Emoji 替代图标',
      ],
      tokens: opsTokens,
      createdAt: now,
    })],
    createdAt: now,
    updatedAt: now,
  }

  const brandStyle: UiStyle = {
    id: brandStyleId,
    ownerId,
    name: '消费端明亮品牌风',
    description: '适合面向 C 端与营销运营页面，强调清晰的蓝橙行动号召与柔和卡片圆角。',
    status: 'active',
    version: 1,
    latestVersionNumber: 1,
    versions: [buildStyleVersion(1, {
      summary: '预置 v1：明亮浅蓝灰画布 + 品牌蓝与活力橙强调色。',
      rules: [
        '卡片圆角统一使用 10-14px，留白舒展',
        '主要 CTA 使用主色或强调色，次要操作使用浅底边框按钮',
      ],
      forbiddenRules: [
        '禁止正文低于 12px 或使用低对比度浅灰正文',
      ],
      tokens: brandTokens,
      createdAt: now,
    })],
    createdAt: now,
    updatedAt: now,
  }

  const opsRef = { styleId: opsStyleId, styleVersionId: opsStyle.versions[0].versionId }

  const makeSvgAsset = (name: string, kind: 'icon' | 'logo', description: string, tags: string[], svg: string): UiAsset => ({
    id: randomUUID(),
    ownerId,
    name,
    kind,
    description,
    status: 'active',
    version: 1,
    latestVersionNumber: 1,
    versions: [buildAssetVersion(1, { source: 'preset', svg, tags, notes: '预置矢量资产', createdAt: now })],
    createdAt: now,
    updatedAt: now,
  })

  const iconSearch = makeSvgAsset(
    '搜索图标',
    'icon',
    '24x24 线性搜索图标，stroke-width 2px',
    ['search', 'filter', 'toolbar'],
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
  )
  const iconPlus = makeSvgAsset(
    '新建加号图标',
    'icon',
    '24x24 线性加号图标，适用于主操作按钮',
    ['plus', 'create', 'action'],
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
  )
  const iconCheck = makeSvgAsset(
    '状态通过图标',
    'icon',
    '24x24 圆形勾选图标，适用于成功状态与验收完成提示',
    ['check', 'success', 'status'],
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/></svg>',
  )
  const iconBell = makeSvgAsset(
    '通知铃铛图标',
    'icon',
    '24x24 顶栏消息通知图标',
    ['bell', 'notification', 'header'],
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>',
  )
  const brandLogo = makeSvgAsset(
    '品牌几何徽标',
    'logo',
    '32x32 品牌几何标识，支持跟随风格主色着色',
    ['logo', 'brand', 'header'],
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none"><rect x="2" y="2" width="28" height="28" rx="7" fill="currentColor"/><path d="M10 12.5 14.5 16 10 19.5" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M16.5 19.5H22" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round"/></svg>',
  )

  const makeComponentAsset = (name: string, description: string, tags: string[], spec: UiComponentSpec, styleRef = opsRef): UiAsset => ({
    id: randomUUID(),
    ownerId,
    name,
    kind: 'component',
    description,
    status: 'active',
    version: 1,
    latestVersionNumber: 1,
    versions: [buildAssetVersion(1, {
      source: 'preset',
      styleRef,
      component: spec,
      tags,
      notes: '预置组件规范 v1',
      createdAt: now,
    })],
    createdAt: now,
    updatedAt: now,
  })

  const searchInputComponent = makeComponentAsset(
    '搜索输入框',
    '工具栏与筛选区标准搜索输入框，支持默认态与聚焦态',
    ['input', 'search', 'filter'],
    {
      defaultWidth: 280,
      defaultHeight: 40,
      props: [
        { name: 'placeholder', label: '占位提示', type: 'text', defaultValue: '搜索订单号、客户名称…' },
        { name: 'value', label: '输入文本', type: 'text', defaultValue: '' },
      ],
      variants: [
        { name: 'default', label: '默认态' },
        { name: 'focused', label: '聚焦态', styleOverrides: { borderToken: 'primary', borderWidth: 2 } },
      ],
      root: {
        id: 'cmp-search-root',
        type: 'frame',
        name: '搜索输入框容器',
        layout: { direction: 'horizontal', gap: 8, padding: { top: 8, right: 12, bottom: 8, left: 12 }, alignItems: 'center' },
        style: { width: 'fill', height: 40, backgroundToken: 'surface', borderToken: 'border', borderWidth: 1, radiusToken: 'md' },
        children: [
          {
            id: 'cmp-search-icon',
            type: 'icon',
            name: '搜索图标',
            assetRef: { assetId: iconSearch.id, versionId: iconSearch.versions[0].versionId, kind: 'icon' },
            style: { width: 16, height: 16, textToken: 'muted' },
          },
          {
            id: 'cmp-search-text',
            type: 'text',
            name: '占位文本',
            text: '{{value||placeholder}}',
            style: { width: 'fill', fontSizeToken: 'sm', textToken: 'muted' },
          },
        ],
      },
    },
  )

  const statusBadgeComponent = makeComponentAsset(
    '状态标签',
    '列表行、详情页通用语义状态胶囊，包含成功/警告/异常/中性 4 种变体',
    ['badge', 'status', 'table'],
    {
      defaultWidth: 88,
      defaultHeight: 26,
      props: [
        { name: 'label', label: '状态文案', type: 'text', defaultValue: '已完成' },
      ],
      variants: [
        { name: 'success', label: '成功态', styleOverrides: { backgroundToken: 'surfaceSubtle', borderToken: 'success', textToken: 'success' } },
        { name: 'warning', label: '待处理', styleOverrides: { backgroundToken: 'surfaceSubtle', borderToken: 'warning', textToken: 'warning' } },
        { name: 'danger', label: '异常态', styleOverrides: { backgroundToken: 'surfaceSubtle', borderToken: 'danger', textToken: 'danger' } },
        { name: 'neutral', label: '中性态', styleOverrides: { backgroundToken: 'surfaceSubtle', borderToken: 'border', textToken: 'muted' } },
      ],
      root: {
        id: 'cmp-badge-root',
        type: 'frame',
        name: '状态标签',
        layout: { direction: 'horizontal', gap: 6, padding: { top: 4, right: 10, bottom: 4, left: 10 }, alignItems: 'center', justifyContent: 'center' },
        style: { width: 'hug', height: 26, backgroundToken: 'surfaceSubtle', borderToken: 'success', borderWidth: 1, radiusToken: 'pill', textToken: 'success' },
        children: [
          {
            id: 'cmp-badge-label',
            type: 'text',
            name: '标签文案',
            text: '{{label}}',
            style: { fontSizeToken: 'xs', fontWeight: 600 },
          },
        ],
      },
    },
  )

  const primaryButtonComponent = makeComponentAsset(
    '操作按钮',
    '主按钮、次按钮与幽灵按钮，用于页面顶栏和表单提交',
    ['button', 'cta', 'action'],
    {
      defaultWidth: 120,
      defaultHeight: 38,
      props: [
        { name: 'label', label: '按钮文字', type: 'text', defaultValue: '新建订单' },
      ],
      variants: [
        { name: 'primary', label: '主操作', styleOverrides: { backgroundToken: 'primary', borderToken: 'primary', textColor: '#ffffff' } },
        { name: 'secondary', label: '次操作', styleOverrides: { backgroundToken: 'surface', borderToken: 'border', textToken: 'ink' } },
        { name: 'ghost', label: '幽灵态', styleOverrides: { backgroundToken: 'surfaceSubtle', borderWidth: 0, textToken: 'primary' } },
      ],
      root: {
        id: 'cmp-btn-root',
        type: 'frame',
        name: '按钮容器',
        layout: { direction: 'horizontal', gap: 6, padding: { top: 8, right: 16, bottom: 8, left: 16 }, alignItems: 'center', justifyContent: 'center' },
        style: { width: 'hug', height: 38, backgroundToken: 'primary', borderToken: 'primary', borderWidth: 1, radiusToken: 'md', textColor: '#ffffff' },
        children: [
          {
            id: 'cmp-btn-label',
            type: 'text',
            name: '按钮文案',
            text: '{{label}}',
            style: { fontSizeToken: 'sm', fontWeight: 600 },
          },
        ],
      },
    },
  )

  const metricCardComponent = makeComponentAsset(
    '指标卡片',
    '顶部 KPI 概览卡片，展示指标标题、核心数值与趋势变化',
    ['card', 'kpi', 'dashboard'],
    {
      defaultWidth: 220,
      defaultHeight: 104,
      props: [
        { name: 'title', label: '指标名称', type: 'text', defaultValue: '今日订单总数' },
        { name: 'value', label: '核心数值', type: 'text', defaultValue: '1,284' },
        { name: 'delta', label: '环比说明', type: 'text', defaultValue: '较昨日 +12.4%' },
      ],
      variants: [
        { name: 'default', label: '标准卡片', styleOverrides: { backgroundToken: 'surface', borderToken: 'border', borderWidth: 1 } },
        { name: 'highlight', label: '重点高亮', styleOverrides: { backgroundToken: 'surfaceSubtle', borderToken: 'primary', borderWidth: 1 } },
      ],
      root: {
        id: 'cmp-kpi-root',
        type: 'frame',
        name: '指标卡容器',
        layout: { direction: 'vertical', gap: 6, padding: { top: 16, right: 18, bottom: 16, left: 18 } },
        style: { width: 'fill', height: 'hug', backgroundToken: 'surface', borderToken: 'border', borderWidth: 1, radiusToken: 'md', shadow: 'sm' },
        children: [
          { id: 'cmp-kpi-title', type: 'text', name: '指标标题', text: '{{title}}', style: { fontSizeToken: 'xs', textToken: 'muted', fontWeight: 600 } },
          { id: 'cmp-kpi-value', type: 'text', name: '核心数值', text: '{{value}}', style: { fontSizeToken: 'xl', textToken: 'ink', fontWeight: 700 } },
          { id: 'cmp-kpi-delta', type: 'text', name: '环比说明', text: '{{delta}}', style: { fontSizeToken: 'xs', textToken: 'success', fontWeight: 500 } },
        ],
      },
    },
  )

  return {
    styles: [opsStyle, brandStyle],
    assets: [iconSearch, iconPlus, iconCheck, iconBell, brandLogo, searchInputComponent, statusBadgeComponent, primaryButtonComponent, metricCardComponent],
  }
}

export function createBlankArtboard(name = '主页面', x = 80, y = 80): UiArtboard {
  return {
    id: `board-${randomUUID().slice(0, 8)}`,
    name,
    description: '空白画板，可从左侧添加图层、组件或使用 AI 生成布局。',
    x,
    y,
    width: 1200,
    height: 760,
    devicePreset: 'desktop',
    backgroundToken: 'background',
    layout: { direction: 'vertical', gap: 16, padding: { top: 24, right: 24, bottom: 24, left: 24 } },
    children: [
      {
        id: `node-${randomUUID().slice(0, 8)}`,
        type: 'frame',
        name: '顶部导航区',
        layout: { direction: 'horizontal', gap: 12, padding: { top: 14, right: 20, bottom: 14, left: 20 }, alignItems: 'center', justifyContent: 'between' },
        style: { width: 'fill', height: 'hug', backgroundToken: 'surface', borderToken: 'border', borderWidth: 1, radiusToken: 'md' },
        children: [
          {
            id: `node-${randomUUID().slice(0, 8)}`,
            type: 'text',
            name: '页面标题',
            text: name,
            style: { fontSizeToken: 'xl', fontWeight: 700, textToken: 'ink' },
          },
          {
            id: `node-${randomUUID().slice(0, 8)}`,
            type: 'text',
            name: '页面副标题',
            text: '点击节点即可在右侧调整文案、布局与设计变量',
            style: { fontSizeToken: 'sm', textToken: 'muted' },
          },
        ],
      },
    ],
  }
}
