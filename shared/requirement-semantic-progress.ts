import type { RequirementJob, RequirementJobStage, RequirementProject } from './requirements.js'

export type RequirementSemanticIcon =
  | 'context'
  | 'read'
  | 'search'
  | 'scope'
  | 'capture'
  | 'write'
  | 'verify'
  | 'warning'

export interface RequirementSemanticItem {
  id: string
  at: string
  icon: RequirementSemanticIcon
  text: string
  tone?: 'normal' | 'warning'
  file?: string
}

export interface RequirementProgressMilestone {
  id: string
  label: string
  done: boolean
  active: boolean
}

export interface RequirementProgressSummary {
  stage: RequirementJobStage
  headline: string
  subline: string
  milestones: RequirementProgressMilestone[]
  items: RequirementSemanticItem[]
  filesRead: string[]
  hiddenInternalCount: number
  modelActivityCount: number
}

const stageChineseName: Record<RequirementJobStage, string> = {
  analyze: '需求分析',
  prd: 'PRD 撰写',
  design: '界面设计',
  validate: '静态检查',
  reconstruct: '现状复刻',
  'business-review': '业务整理',
}

const internalMarkerPattern = /^(?:agent:|inputs:changed$|prd:inputs_changed$|analysis:|prd:(?:edited:|scope_confirmed|mapping_retained|[A-Za-z0-9_-]{3,}$)|clarification:)/i

interface ClassifiedEvent {
  kind: 'skip' | 'activity' | 'semantic'
  icon?: RequirementSemanticIcon
  text?: string
  tone?: 'normal' | 'warning'
  file?: string
  phaseHint?: number
}

function shortenPath(raw: string): string {
  const cleaned = raw.replace(/^files\/s\d+\//, '').replace(/^sources\//, '').trim()
  if (cleaned.length <= 56) return cleaned
  const parts = cleaned.split('/')
  if (parts.length <= 2) return `…${cleaned.slice(-52)}`
  return `${parts[0]}/…/${parts.slice(-2).join('/')}`
}

export function translateRequirementEventText(rawText: string, stage: RequirementJobStage): ClassifiedEvent {
  const text = rawText.trim()
  if (!text || internalMarkerPattern.test(text)) {
    if (text.startsWith('prd:scope_confirmed')) {
      return { kind: 'semantic', icon: 'scope', text: '已保存功能范围分类，继续核对入口与基线', phaseHint: 1 }
    }
    if (text.startsWith('prd:mapping_retained')) {
      const m = /已保存\s*(\d+)\s*个/.exec(text)
      return {
        kind: 'semantic',
        icon: 'scope',
        text: m ? `已核实 ${m[1]} 个已有模块的源码路由映射` : '已保留源码验证的页面映射',
        phaseHint: 1,
      }
    }
    return { kind: 'skip' }
  }

  // Collapse repetitive model activity heartbeats
  if (/^Requirements\s+\w+:\s*model activity$/i.test(text) || /^模型持续推理与撰写中/.test(text)) {
    return { kind: 'activity', phaseHint: 2 }
  }

  // Fresh session technical header -> human summary
  const freshMatch = /^Requirements\s+(\w+):\s*fresh supplied-data session;.*code snapshots=(\d+)/i.exec(text)
  if (freshMatch) {
    const snapCount = Number(freshMatch[2])
    const actionLabel = stage === 'analyze'
      ? '开始分析需求与梳理上下文'
      : stage === 'prd'
        ? '开始规划并撰写结构化 PRD'
        : '开始生成设计方案'
    return {
      kind: 'semantic',
      icon: 'context',
      text: snapCount > 0 ? `已装载需求资料与 ${snapCount} 份代码仓库上下文，${actionLabel}` : `已装载需求资料，${actionLabel}`,
      phaseHint: 0,
    }
  }

  // New semantic Chinese code reading / outline / search lines
  const readFileMatch = /^正在核对代码文件：(.+?)（已查阅\s*(\d+)\s*个文件）$/.exec(text)
  if (readFileMatch) {
    const file = shortenPath(readFileMatch[1])
    return {
      kind: 'semantic',
      icon: 'read',
      text: `正在核对源码：${file}（已查阅 ${readFileMatch[2]} 个文件）`,
      file,
      phaseHint: 1,
    }
  }

  const outlineMatch = /^正在梳理代码结构：(.+?)(?:（|$)/.exec(text)
  if (outlineMatch) {
    return { kind: 'semantic', icon: 'read', text, phaseHint: 0 }
  }

  const searchMatch = /^正在检索代码关键字|^正在联网检索/.exec(text)
  if (searchMatch) {
    return { kind: 'semantic', icon: 'search', text, phaseHint: 1 }
  }

  if (/^正在读取公开网页/.test(text)) {
    return { kind: 'semantic', icon: 'read', text, phaseHint: 1 }
  }

  if (/^已按「推荐默认模式」自动采纳/.test(text)) {
    return { kind: 'semantic', icon: 'verify', text, phaseHint: 2 }
  }

  // Legacy workspace tool spam -> summarize without flooding
  const legacyToolMatch = /^workspace:(workspace_\w+)\s+calls=(\d+)/i.exec(text)
  if (legacyToolMatch) {
    const toolName = legacyToolMatch[1]
    const calls = Number(legacyToolMatch[2])
    if (toolName === 'workspace_read' || toolName === 'workspace_outline') {
      return {
        kind: 'semantic',
        icon: 'read',
        text: `正在通过代码工具核对源码实现（第 ${calls} 次查阅）`,
        phaseHint: 1,
      }
    }
    if (toolName === 'workspace_search') {
      return {
        kind: 'semantic',
        icon: 'search',
        text: `正在检索代码库相关实现（第 ${calls} 次检索）`,
        phaseHint: 1,
      }
    }
    return { kind: 'skip' }
  }

  // Legacy workspace summary
  const coverageMatch = /^Requirements\s+\w+:\s*workspace calls=(\d+);\s*accessed files=(\d+)/i.exec(text)
  if (coverageMatch) {
    const files = Number(coverageMatch[2])
    return {
      kind: 'semantic',
      icon: 'write',
      text: files > 0 ? `已完成代码回溯（共查阅 ${files} 个核心源码文件），正在整理结构化结果` : '资料查阅完成，正在整理结构化结果',
      phaseHint: 2,
    }
  }

  // Style baseline / capture progress
  if (/^Requirements\s+\w+:\s*inspecting existing page and brand style/i.test(text)) {
    return { kind: 'semantic', icon: 'capture', text: '正在核对现有页面结构与视觉样式基线', phaseHint: 1 }
  }
  const styleVerified = /^Requirements\s+\w+:\s*existing style baseline verified;\s*tokens=(\d+)/i.exec(text)
  if (styleVerified) {
    return { kind: 'semantic', icon: 'verify', text: `已校验现有系统样式基线（提取 ${styleVerified[1]} 项视觉特征）`, phaseHint: 1 }
  }
  const capturingMatch = /^Requirements\s+\w+:\s*capturing\s+(\d+)\s+existing business pages/i.exec(text)
  if (capturingMatch) {
    return { kind: 'semantic', icon: 'capture', text: `正在采集 ${capturingMatch[1]} 个现有业务页面的真实截图基线`, phaseHint: 1 }
  }
  const reusingMatch = /^Requirements\s+\w+:\s*reusing\s+(\d+)\s+unchanged page captures/i.exec(text)
  if (reusingMatch) {
    return { kind: 'semantic', icon: 'capture', text: `复用 ${reusingMatch[1]} 张未变更的现有页面基线截图，跳过重复取证`, phaseHint: 1 }
  }

  // Format / contract correction retries
  if (/^Requirements\s+\w+:.*correcting (?:final JSON|PRD contract|prototype contract)/i.test(text)) {
    return { kind: 'semantic', icon: 'verify', text: '模型输出触发结构校验自动修正，正在补齐规范字段…', tone: 'warning', phaseHint: 3 }
  }

  // Already clean Chinese progress messages
  if (/^已装载|^已载入/.test(text)) {
    return { kind: 'semantic', icon: 'context', text, phaseHint: 0 }
  }
  if (/^已完成代码回溯|^正在综合已查阅资料/.test(text)) {
    return { kind: 'semantic', icon: 'write', text, phaseHint: 2 }
  }
  if (/范围分类|新增区块|宿主页面|功能分类|复用已确认/.test(text)) {
    return { kind: 'semantic', icon: 'scope', text, phaseHint: 1 }
  }
  if (/截图|取证|真实业务页面/.test(text)) {
    return {
      kind: 'semantic',
      icon: 'capture',
      text,
      tone: /未通过|降级|仍需核实/.test(text) ? 'warning' : 'normal',
      phaseHint: 1,
    }
  }
  if (/恢复上次|补丁|修正|复验|校验/.test(text)) {
    return {
      kind: 'semantic',
      icon: 'verify',
      text,
      tone: /未通过|不足|失败|不匹配/.test(text) ? 'warning' : 'normal',
      phaseHint: 3,
    }
  }

  return { kind: 'semantic', icon: 'write', text, phaseHint: 2 }
}

function buildMilestones(stage: RequirementJobStage, activeIndex: number): RequirementProgressMilestone[] {
  const templates: Record<RequirementJobStage, { id: string; label: string }[]> = {
    analyze: [
      { id: 'context', label: '装载资料与代码地图' },
      { id: 'inspect', label: '查阅源码与业务线索' },
      { id: 'synthesize', label: '提炼证据与待澄清项' },
      { id: 'verify', label: '核验引用并生成结论' },
    ],
    prd: [
      { id: 'context', label: '装载已确认决策与上下文' },
      { id: 'scope', label: '核对模块范围与页面基线' },
      { id: 'draft', label: '撰写结构化在线 PRD' },
      { id: 'verify', label: '双模板规格校验与落盘' },
    ],
    design: [
      { id: 'context', label: '读取已确认 PRD 与样式基线' },
      { id: 'layout', label: '规划多状态页面结构' },
      { id: 'render', label: '生成静态交互原型' },
      { id: 'verify', label: '校验映射完整性' },
    ],
    validate: [
      { id: 'load', label: '装载原型页面' },
      { id: 'check', label: '执行静态视口检查' },
      { id: 'capture', label: '渲染隔离截图证据' },
      { id: 'save', label: '归档验证报告' },
    ],
    reconstruct: [
      { id: 'context', label: '读取源码降级基线' },
      { id: 'layout', label: '复刻现状页面结构' },
      { id: 'capture', label: '生成现状对照截图' },
      { id: 'save', label: '关联至当前修订' },
    ],
    'business-review': [
      { id: 'context', label: '读取完整开发规格 PRD' },
      { id: 'diff', label: '梳理增量业务变更' },
      { id: 'verify', label: '核对逐项变更依据' },
      { id: 'save', label: '生成业务评审清单' },
    ],
  }
  const list = templates[stage]
  const clamped = Math.max(0, Math.min(list.length - 1, activeIndex))
  return list.map((step, idx) => ({
    ...step,
    done: idx < clamped,
    active: idx === clamped,
  }))
}

export function summarizeRequirementProgress(
  events: readonly RequirementProject['events'][number][],
  job: Pick<RequirementJob, 'id' | 'stage' | 'startedAt' | 'interaction'>,
): RequirementProgressSummary {
  const scoped = events.filter(event => (event.jobId ? event.jobId === job.id : event.at >= job.startedAt))
  const items: RequirementSemanticItem[] = []
  const filesRead: string[] = []
  const seenFiles = new Set<string>()
  let hiddenInternalCount = 0
  let modelActivityCount = 0
  let maxPhase = 0

  for (const event of scoped) {
    const classified = translateRequirementEventText(event.text, job.stage)
    if (classified.kind === 'skip') {
      hiddenInternalCount += 1
      continue
    }
    if (classified.kind === 'activity') {
      modelActivityCount += 1
      hiddenInternalCount += 1
      if (classified.phaseHint !== undefined) maxPhase = Math.max(maxPhase, classified.phaseHint)
      continue
    }
    if (classified.phaseHint !== undefined) maxPhase = Math.max(maxPhase, classified.phaseHint)
    if (classified.file && !seenFiles.has(classified.file)) {
      seenFiles.add(classified.file)
      filesRead.push(classified.file)
    }

    const nextText = classified.text!
    const prev = items.at(-1)
    // Collapse consecutive legacy counter updates or identical messages so the timeline stays crisp
    const bothLegacyRead = prev && prev.icon === 'read' && classified.icon === 'read'
      && /^正在通过代码工具核对源码实现/.test(prev.text) && /^正在通过代码工具核对源码实现/.test(nextText)
    const bothLegacySearch = prev && prev.icon === 'search' && classified.icon === 'search'
      && /^正在检索代码库相关实现/.test(prev.text) && /^正在检索代码库相关实现/.test(nextText)
    if (bothLegacyRead || bothLegacySearch) {
      items[items.length - 1] = {
        id: event.id,
        at: event.at,
        icon: classified.icon!,
        text: nextText,
        tone: classified.tone,
      }
      continue
    }
    if (prev && prev.text === nextText) continue

    items.push({
      id: event.id,
      at: event.at,
      icon: classified.icon!,
      text: nextText,
      ...(classified.tone ? { tone: classified.tone } : {}),
      ...(classified.file ? { file: classified.file } : {}),
    })
  }

  const milestones = buildMilestones(job.stage, maxPhase)
  const activeStep = milestones.find(step => step.active) ?? milestones[0]
  const latestItem = items.at(-1)

  const headline = job.interaction
    ? '页面取证等待人工登录'
    : job.stage === 'analyze'
      ? '正在分析需求与排查上下文…'
      : job.stage === 'prd'
        ? '正在撰写结构化在线 PRD…'
        : `正在执行${stageChineseName[job.stage]}…`

  const subline = job.interaction
    ? `请在弹窗中打开取证窗口完成 ${job.interaction.origin} 登录，后台任务将继续推进。`
    : latestItem
      ? latestItem.text
      : modelActivityCount > 0
        ? `模型持续深度推理中（当前阶段：${activeStep.label}）…`
        : `任务已启动，正在${activeStep.label}…`

  return {
    stage: job.stage,
    headline,
    subline,
    milestones,
    items,
    filesRead,
    hiddenInternalCount,
    modelActivityCount,
  }
}
