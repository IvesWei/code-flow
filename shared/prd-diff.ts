import type { PrdFunctionSpecification, PrdRequirement, StructuredPrd } from './requirements.js'

export type PrdDiffStatus = 'added' | 'removed' | 'changed' | 'unchanged'

export interface PrdFieldChangeEntry {
  field: string
  label: string
  before?: string
  after?: string
}

export interface PrdSpecItemDiff {
  section: keyof PrdFunctionSpecification | 'acceptance'
  sectionLabel: string
  itemId: string
  title: string
  status: Exclude<PrdDiffStatus, 'unchanged'>
  before?: string
  after?: string
}

export interface PrdRequirementDiff {
  id: string
  title: string
  moduleName: string
  blockTitle: string
  status: PrdDiffStatus
  narrativeChanges: PrdFieldChangeEntry[]
  specChanges: PrdSpecItemDiff[]
}

export interface PrdDiffResult {
  hasChanges: boolean
  metaChanges: PrdFieldChangeEntry[]
  summary: {
    added: number
    removed: number
    changed: number
    unchanged: number
  }
  requirements: PrdRequirementDiff[]
}

function normalizeText(value: string | undefined): string {
  return (value ?? '').replace(/\r\n?/g, '\n').trim()
}

function formatSpecItem(section: PrdSpecItemDiff['section'], item: Record<string, unknown>): { title: string; detail: string } {
  switch (section) {
    case 'fields': {
      const options = Array.isArray(item.options) && item.options.length ? `；选项：${item.options.join(' / ')}` : ''
      const change = item.change ? `【${String(item.change)}】` : ''
      return {
        title: `${String(item.id)} ${change}${String(item.name)}`,
        detail: `类型：${String(item.type)}；必填：${String(item.required)}；来源：${String(item.source)}${options}`,
      }
    }
    case 'transitions':
      return {
        title: `${String(item.id)} ${String(item.from)} → ${String(item.to)}`,
        detail: `事件：${String(item.event)}；前置：${String(item.precondition)}；角色：${String(item.role)}；副作用：${String(item.effects)}`,
      }
    case 'rules':
      return {
        title: `${String(item.id)} ${String(item.kind)}`,
        detail: `业务：${String(item.business)}；实现：${String(item.detail)}；校验：${String(item.validation)}；范围：${String(item.scope)}`,
      }
    case 'exceptions':
      return {
        title: `${String(item.id)} 异常场景`,
        detail: `触发：${String(item.condition)}；结果：${String(item.outcome)}；数据影响：${String(item.dataImpact)}`,
      }
    case 'permissions':
      return {
        title: `${String(item.id)} ${String(item.role)}`,
        detail: `操作：${String(item.operation)}（${String(item.availability)}）；范围：${String(item.scope)}`,
      }
    case 'criteria': {
      const refs = Array.isArray(item.refs) ? item.refs.join(' / ') : ''
      return {
        title: `${String(item.id)} 验收标准`,
        detail: `Given ${String(item.given)}，When ${String(item.when)}，Then ${String(item.then)}（示例：${String(item.example)}；关联：${refs}）`,
      }
    }
    case 'acceptance':
      return {
        title: `${String(item.id)} 验收项`,
        detail: String(item.text ?? ''),
      }
  }
}

const specSectionMeta: { key: keyof PrdFunctionSpecification; label: string }[] = [
  { key: 'fields', label: '字段规格' },
  { key: 'transitions', label: '状态流转' },
  { key: 'rules', label: '业务规则' },
  { key: 'exceptions', label: '异常场景' },
  { key: 'permissions', label: '权限矩阵' },
  { key: 'criteria', label: '验收标准' },
]

function diffSpecArray(
  section: PrdSpecItemDiff['section'],
  sectionLabel: string,
  beforeList: readonly Record<string, unknown>[],
  afterList: readonly Record<string, unknown>[],
): PrdSpecItemDiff[] {
  const beforeMap = new Map(beforeList.map(item => [String(item.id ?? item.name ?? ''), item]))
  const afterMap = new Map(afterList.map(item => [String(item.id ?? item.name ?? ''), item]))
  const orderedIds: string[] = []
  for (const id of beforeMap.keys()) orderedIds.push(id)
  for (const id of afterMap.keys()) if (!beforeMap.has(id)) orderedIds.push(id)

  const diffs: PrdSpecItemDiff[] = []
  for (const itemId of orderedIds) {
    const prev = beforeMap.get(itemId)
    const next = afterMap.get(itemId)
    if (!prev && next) {
      const formatted = formatSpecItem(section, next)
      diffs.push({ section, sectionLabel, itemId, title: formatted.title, status: 'added', after: formatted.detail })
    } else if (prev && !next) {
      const formatted = formatSpecItem(section, prev)
      diffs.push({ section, sectionLabel, itemId, title: formatted.title, status: 'removed', before: formatted.detail })
    } else if (prev && next) {
      const prevFmt = formatSpecItem(section, prev)
      const nextFmt = formatSpecItem(section, next)
      if (prevFmt.title !== nextFmt.title || prevFmt.detail !== nextFmt.detail) {
        diffs.push({
          section,
          sectionLabel,
          itemId,
          title: nextFmt.title,
          status: 'changed',
          before: prevFmt.title === nextFmt.title ? prevFmt.detail : `${prevFmt.title}｜${prevFmt.detail}`,
          after: prevFmt.title === nextFmt.title ? nextFmt.detail : `${nextFmt.title}｜${nextFmt.detail}`,
        })
      }
    }
  }
  return diffs
}

export function diffSingleRequirement(
  before: PrdRequirement | undefined,
  after: PrdRequirement | undefined,
  location: { moduleName: string; blockTitle: string },
): PrdRequirementDiff {
  const id = after?.id ?? before?.id ?? ''
  const title = after?.title ?? before?.title ?? ''
  if (!before && after) {
    const specChanges: PrdSpecItemDiff[] = []
    if (after.specification) {
      for (const meta of specSectionMeta) {
        specChanges.push(...diffSpecArray(meta.key, meta.label, [], after.specification[meta.key] as unknown as Record<string, unknown>[]))
      }
    } else {
      specChanges.push(...diffSpecArray('acceptance', '验收项', [], after.acceptance as unknown as Record<string, unknown>[]))
    }
    return {
      id,
      title,
      moduleName: location.moduleName,
      blockTitle: location.blockTitle,
      status: 'added',
      narrativeChanges: [{ field: 'description', label: '功能描述', after: normalizeText(after.description) }],
      specChanges,
    }
  }
  if (before && !after) {
    const specChanges: PrdSpecItemDiff[] = []
    if (before.specification) {
      for (const meta of specSectionMeta) {
        specChanges.push(...diffSpecArray(meta.key, meta.label, before.specification[meta.key] as unknown as Record<string, unknown>[], []))
      }
    } else {
      specChanges.push(...diffSpecArray('acceptance', '验收项', before.acceptance as unknown as Record<string, unknown>[], []))
    }
    return {
      id,
      title,
      moduleName: location.moduleName,
      blockTitle: location.blockTitle,
      status: 'removed',
      narrativeChanges: [{ field: 'description', label: '功能描述', before: normalizeText(before.description) }],
      specChanges,
    }
  }

  const prev = before!
  const next = after!
  const narrativeChanges: PrdFieldChangeEntry[] = []
  const compareScalar = (field: string, label: string, a: string | undefined, b: string | undefined) => {
    const na = normalizeText(a)
    const nb = normalizeText(b)
    if (na !== nb) narrativeChanges.push({ field, label, ...(na ? { before: na } : {}), ...(nb ? { after: nb } : {}) })
  }
  compareScalar('title', '功能名称', prev.title, next.title)
  compareScalar('scenario', '对应场景', prev.scenario, next.scenario)
  compareScalar('capability', '能力概述', prev.capability, next.capability)
  compareScalar('description', '功能描述', prev.description, next.description)
  compareScalar('nonVisualReason', '非视觉说明', prev.nonVisualReason, next.nonVisualReason)

  // Check simple field descriptions that live in requirement.fields[]
  const prevFieldDesc = new Map((prev.fields ?? []).map(f => [f.name, normalizeText(f.description)]))
  const nextFieldDesc = new Map((next.fields ?? []).map(f => [f.name, normalizeText(f.description)]))
  for (const [name, desc] of nextFieldDesc.entries()) {
    const oldDesc = prevFieldDesc.get(name)
    if (oldDesc !== undefined && oldDesc !== desc) {
      narrativeChanges.push({ field: `field:${name}`, label: `字段说明：${name}`, before: oldDesc, after: desc })
    }
  }

  const specChanges: PrdSpecItemDiff[] = []
  if (prev.specification || next.specification) {
    for (const meta of specSectionMeta) {
      const prevItems = (prev.specification?.[meta.key] ?? []) as unknown as Record<string, unknown>[]
      const nextItems = (next.specification?.[meta.key] ?? []) as unknown as Record<string, unknown>[]
      specChanges.push(...diffSpecArray(meta.key, meta.label, prevItems, nextItems))
    }
  } else {
    specChanges.push(...diffSpecArray(
      'acceptance',
      '验收项',
      prev.acceptance as unknown as Record<string, unknown>[],
      next.acceptance as unknown as Record<string, unknown>[],
    ))
  }

  const status: PrdDiffStatus = narrativeChanges.length || specChanges.length ? 'changed' : 'unchanged'
  return {
    id,
    title,
    moduleName: location.moduleName,
    blockTitle: location.blockTitle,
    status,
    narrativeChanges,
    specChanges,
  }
}

function requirementLocationMap(prd: StructuredPrd): Map<string, { moduleName: string; blockTitle: string }> {
  const map = new Map<string, { moduleName: string; blockTitle: string }>()
  for (const block of prd.blocks) {
    for (const reqId of block.requirementIds) {
      map.set(reqId, { moduleName: block.module || '未分组模块', blockTitle: block.title })
    }
  }
  return map
}

export function diffStructuredPrd(before: StructuredPrd, after: StructuredPrd): PrdDiffResult {
  const metaChanges: PrdFieldChangeEntry[] = []
  if (normalizeText(before.title) !== normalizeText(after.title)) {
    metaChanges.push({ field: 'title', label: 'PRD 标题', before: normalizeText(before.title), after: normalizeText(after.title) })
  }
  if (normalizeText(before.summary) !== normalizeText(after.summary)) {
    metaChanges.push({ field: 'summary', label: '文档摘要', before: normalizeText(before.summary), after: normalizeText(after.summary) })
  }

  const beforeMap = new Map(before.requirements.map(req => [req.id, req]))
  const afterMap = new Map(after.requirements.map(req => [req.id, req]))
  const beforeLoc = requirementLocationMap(before)
  const afterLoc = requirementLocationMap(after)

  const orderedIds: string[] = []
  for (const req of after.requirements) orderedIds.push(req.id)
  for (const req of before.requirements) if (!afterMap.has(req.id)) orderedIds.push(req.id)

  const requirements: PrdRequirementDiff[] = []
  const summary = { added: 0, removed: 0, changed: 0, unchanged: 0 }

  for (const id of orderedIds) {
    const loc = afterLoc.get(id) ?? beforeLoc.get(id) ?? { moduleName: '未分组模块', blockTitle: '其他功能' }
    const diff = diffSingleRequirement(beforeMap.get(id), afterMap.get(id), loc)
    requirements.push(diff)
    summary[diff.status] += 1
  }

  const hasChanges = metaChanges.length > 0 || summary.added > 0 || summary.removed > 0 || summary.changed > 0
  return { hasChanges, metaChanges, summary, requirements }
}
