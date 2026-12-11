import type { UiAssetRef, UiDesignJobSlot, UiDevicePreset } from '../../shared/ui-design.js'

export const UI_MAX_BATCH_SLOTS = 6
export const UI_DEFAULT_BATCH_CONCURRENCY = 3

export interface MultiPageAssessment {
  multiPage: boolean
  estimatedCount: number
  reason: string
}

export interface PlannedScreenSpec {
  name: string
  description: string
  devicePreset: UiDevicePreset
  requiredAssetIds: string[]
}

const deviceDimensions: Record<UiDevicePreset, { width: number; height: number }> = {
  desktop: { width: 1200, height: 780 },
  tablet: { width: 834, height: 1024 },
  mobile: { width: 390, height: 844 },
  custom: { width: 1200, height: 780 },
}

const chineseDigits: Record<string, number> = {
  二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6,
}

const screenArchetypeMatchers: { key: string; label: string; pattern: RegExp }[] = [
  { key: 'list', label: '列表页', pattern: /(?:列表页|管理页|查询页|台账页|\blist\s*(?:page|view|screen)\b)/i },
  { key: 'detail', label: '详情页', pattern: /(?:详情页|明细页|查看页|\bdetail\s*(?:page|view|screen)\b)/i },
  { key: 'form', label: '表单页', pattern: /(?:表单页|新建页|创建页|新增页|编辑页|配置页|\b(?:create|edit|form)\s*(?:page|view|screen)\b)/i },
  { key: 'review', label: '审核页', pattern: /(?:审核页|审批页|复核页|\breview\s*(?:page|view|screen)\b)/i },
  { key: 'empty', label: '空态页', pattern: /(?:空态|空状态|无数据态|缺省页|\bempty\s*state\b)/i },
  { key: 'loading', label: '加载态', pattern: /(?:加载态|骨架屏|\bloading\s*state\b)/i },
  { key: 'error', label: '异常态', pattern: /(?:异常态|错误页|失败页|无权限页|\berror\s*(?:state|page)\b)/i },
  { key: 'modal', label: '弹窗视图', pattern: /(?:弹窗页|模态框|抽屉页|确认弹窗|\b(?:modal|dialog|drawer)\s*(?:view|screen)\b)/i },
  { key: 'login', label: '登录页', pattern: /(?:登录页|\blogin\s*(?:page|screen)\b)/i },
  { key: 'register', label: '注册页', pattern: /(?:注册页|\b(?:register|sign\s*up)\s*(?:page|screen)\b)/i },
  { key: 'reset', label: '找回密码页', pattern: /(?:找回密码|重置密码|\breset\s*password\b)/i },
  { key: 'dashboard', label: '概览页', pattern: /(?:概览页|仪表盘|数据看板|首页|工作台|\b(?:dashboard|overview|home)\s*(?:page|screen)?\b)/i },
  { key: 'settings', label: '设置页', pattern: /(?:设置页|系统设置|个人中心|\bsettings?\s*(?:page|screen)\b)/i },
  { key: 'result', label: '结果页', pattern: /(?:结果页|成功页|完成页|\b(?:result|success)\s*(?:page|screen)\b)/i },
]

const explicitMultiScreenConnectors = [
  /并同时(?:给出|提供|生成|包含|设计)/,
  /同时(?:给出|提供|生成|设计).{0,18}(?:页|态|视图|画板|弹窗|抽屉)/,
  /(?:以及|还有|另外|外加|附带).{0,14}(?:空态|异常态|加载态|详情页|编辑页|新建页|表单页|审核页|弹窗|抽屉|结果页|页面|画板|视图)/,
  /(?:多页|多屏|多画板|完整流程|全流程|整套页面|一组页面)/,
  /\b(?:multi-?page|multi-?screen|user\s+flow|all\s+states|with\s+empty\s+state)\b/i,
]

export function detectDevicePresetFromPrompt(prompt: string): UiDevicePreset {
  if (/(?:移动端|手机端|小程序|h5|390px|375px|\bmobile\b|\bios\b|\bandroid\b)/i.test(prompt)) return 'mobile'
  if (/(?:平板|ipad|834px|\btablet\b)/i.test(prompt)) return 'tablet'
  return 'desktop'
}

export function shouldUseMultiPageBatch(
  prompt: string,
  mode: 'new-artboard' | 'regenerate-artboard',
): MultiPageAssessment {
  if (mode === 'regenerate-artboard') {
    return { multiPage: false, estimatedCount: 1, reason: 'single-target-regenerate' }
  }
  const text = prompt.trim()
  if (!text) return { multiPage: false, estimatedCount: 1, reason: 'empty' }

  const explicitDigit = text.match(/(?:^|[^\d])([2-9])\s*(?:个|张|套|屏|页|套页面|个页面|个画板|张画板|个视图|种状态)/)
  if (explicitDigit) {
    const count = Math.min(UI_MAX_BATCH_SLOTS, Math.max(2, Number(explicitDigit[1])))
    return { multiPage: true, estimatedCount: count, reason: 'explicit-count-zh' }
  }

  const explicitEn = text.match(/\b([2-9])\s*(?:pages?|screens?|artboards?|views?|states?)\b/i)
  if (explicitEn) {
    const count = Math.min(UI_MAX_BATCH_SLOTS, Math.max(2, Number(explicitEn[1])))
    return { multiPage: true, estimatedCount: count, reason: 'explicit-count-en' }
  }

  const explicitChineseCount = text.match(/([二两三四五六])\s*(?:个|张|套|屏|页|种)(?:页面|画板|视图|状态|界面)?/)
  if (explicitChineseCount) {
    const count = Math.min(UI_MAX_BATCH_SLOTS, chineseDigits[explicitChineseCount[1]] ?? 2)
    return { multiPage: true, estimatedCount: count, reason: 'explicit-count-cn-word' }
  }

  const matchedArchetypes = screenArchetypeMatchers.filter(item => item.pattern.test(text))
  if (matchedArchetypes.length >= 2) {
    return {
      multiPage: true,
      estimatedCount: Math.min(UI_MAX_BATCH_SLOTS, matchedArchetypes.length),
      reason: `multiple-archetypes:${matchedArchetypes.map(m => m.key).join(',')}`,
    }
  }

  if (explicitMultiScreenConnectors.some(pattern => pattern.test(text))) {
    return {
      multiPage: true,
      estimatedCount: Math.min(UI_MAX_BATCH_SLOTS, Math.max(2, matchedArchetypes.length + 1)),
      reason: 'multi-screen-connector',
    }
  }

  const numberedItems = text.match(/(?:^|\n)\s*(?:\d+[.、)）]|[一二三四五六][、.）)])\s*[^\n]{2,}/g)
  if (numberedItems && numberedItems.length >= 2 && /(?:页|屏|画板|视图|态|界面|流程|page|screen|view)/i.test(text)) {
    return {
      multiPage: true,
      estimatedCount: Math.min(UI_MAX_BATCH_SLOTS, numberedItems.length),
      reason: 'numbered-screens',
    }
  }

  const slashSeparatedPages = text.match(/[^\s、，,。；;]{1,8}(?:页|态|视图)[、/与和及][^\s、，,。；;]{1,8}(?:页|态|视图)/)
  if (slashSeparatedPages) {
    return { multiPage: true, estimatedCount: 2, reason: 'paired-page-nouns' }
  }

  return { multiPage: false, estimatedCount: 1, reason: 'single-screen-default' }
}

export function buildFallbackScreenPlan(
  prompt: string,
  estimatedCount: number,
  requiredAssets: UiAssetRef[],
): { sharedLayout: string; screens: PlannedScreenSpec[] } {
  const devicePreset = detectDevicePresetFromPrompt(prompt)
  const matched = screenArchetypeMatchers.filter(item => item.pattern.test(prompt))
  const requiredAssetIds = requiredAssets.map(item => item.assetId)
  const screens: PlannedScreenSpec[] = []

  if (matched.length >= 2) {
    for (const [index, archetype] of matched.slice(0, UI_MAX_BATCH_SLOTS).entries()) {
      screens.push({
        name: archetype.label,
        description: `围绕原始需求生成的「${archetype.label}」独立画板，保持与整套页面一致的信息架构与样式规范。`,
        devicePreset,
        requiredAssetIds: index === 0 ? requiredAssetIds : [],
      })
    }
  } else {
    const count = Math.min(UI_MAX_BATCH_SLOTS, Math.max(2, estimatedCount))
    for (let i = 0; i < count; i++) {
      const isSecondEmpty = i === 1 && /(?:空态|空状态|无数据|empty)/i.test(prompt)
      screens.push({
        name: i === 0 ? '主页面视图' : isSecondEmpty ? '空态提示视图' : `扩展页面视图 ${i + 1}`,
        description: i === 0
          ? '覆盖原始需求中的核心主流程与主要内容区域。'
          : isSecondEmpty
            ? '复用主页面顶部框架与筛选区，内容区呈现清晰的空态提示与操作引导。'
            : `覆盖原始需求中的第 ${i + 1} 个子页面或状态视图，保持统一视觉壳层。`,
        devicePreset,
        requiredAssetIds: i === 0 ? requiredAssetIds : [],
      })
    }
  }

  return {
    sharedLayout: '所有页面保持统一顶栏/导航结构、相同风格变量与业务术语口径，列表展示 3-5 条真实代表数据。',
    screens,
  }
}

export function materializePlannedSlots(
  screens: PlannedScreenSpec[],
  nextArtboardX: number,
  nextArtboardY: number,
  requiredAssets: UiAssetRef[],
  maxSlots: number,
): UiDesignJobSlot[] {
  const capped = screens.slice(0, Math.max(1, Math.min(UI_MAX_BATCH_SLOTS, maxSlots)))
  const validRequiredIds = new Set(requiredAssets.map(item => item.assetId))
  const assigned = new Set<string>()

  const normalized = capped.map(screen => {
    const ids = [...new Set((screen.requiredAssetIds ?? []).filter(id => validRequiredIds.has(id)))]
    for (const id of ids) assigned.add(id)
    return { ...screen, requiredAssetIds: ids }
  })

  // Guarantee every required asset is assigned to at least one slot
  const unassigned = [...validRequiredIds].filter(id => !assigned.has(id))
  if (unassigned.length > 0 && normalized.length > 0) {
    normalized[0] = {
      ...normalized[0],
      requiredAssetIds: [...normalized[0].requiredAssetIds, ...unassigned],
    }
  }

  let cursorX = nextArtboardX
  return normalized.map((screen, index) => {
    const dims = deviceDimensions[screen.devicePreset] ?? deviceDimensions.desktop
    const slot: UiDesignJobSlot = {
      slotId: `slot-${index + 1}`,
      name: screen.name,
      description: screen.description,
      x: cursorX,
      y: nextArtboardY,
      width: dims.width,
      height: dims.height,
      devicePreset: screen.devicePreset,
      requiredAssetIds: screen.requiredAssetIds,
      status: 'queued',
    }
    cursorX += dims.width + 80
    return slot
  })
}
