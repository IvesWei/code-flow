import type { PrdRequirement, RequirementRevision, StructuredPrd } from './requirements.js'

export type PrdScorecardIssueKind =
  | 'pending-field'
  | 'pending-rule'
  | 'pending-exception'
  | 'pending-permission'
  | 'missing-example'
  | 'unlinked-design'

export interface PrdScorecardIssue {
  id: string
  kind: PrdScorecardIssueKind
  requirementId: string
  requirementTitle: string
  categoryLabel: string
  itemId?: string
  detail: string
  suggestedInstruction: string
}

export interface PrdScorecard {
  moduleCount: number
  blockCount: number
  coveredBlockCount: number
  requirementCount: number
  acceptanceCount: number
  pendingCount: number
  missingExampleCount: number
  unlinkedVisualCount: number
  openCommentCount: number
  syncIssueCount: number
  score: number
  level: 'good' | 'attention'
  issues: PrdScorecardIssue[]
}

const pendingTokenPattern = /待确认/
const numericExamplePattern = /\d/

function hasPending(...values: readonly (string | undefined)[]): boolean {
  return values.some(val => typeof val === 'string' && pendingTokenPattern.test(val))
}

function requirementHasVisualDesign(req: PrdRequirement, revision?: RequirementRevision): boolean {
  if (!revision) return false
  if (revision.screens.some(screen => screen.requirementIds.includes(req.id))) return true
  if (revision.uiDesignLinks?.some(link => link.requirementId === req.id)) return true
  return false
}

export function computePrdScorecard(prd: StructuredPrd, revision?: RequirementRevision): PrdScorecard {
  const modules = new Set<string>()
  const reqIdSet = new Set(prd.requirements.map(req => req.id))
  let coveredBlockCount = 0

  for (const block of prd.blocks) {
    if (block.module?.trim()) modules.add(block.module.trim())
    if (block.requirementIds.some(id => reqIdSet.has(id))) coveredBlockCount += 1
  }

  let acceptanceCount = 0
  let pendingCount = 0
  let missingExampleCount = 0
  let unlinkedVisualCount = 0
  const issues: PrdScorecardIssue[] = []

  const hasAnyDesignArtifacts = Boolean(
    revision && (revision.screens.length > 0 || (revision.uiDesignLinks?.length ?? 0) > 0),
  )

  for (const req of prd.requirements) {
    acceptanceCount += req.acceptance.length
    const spec = req.specification

    if (spec) {
      for (const field of spec.fields) {
        if (field.required === '待确认' || hasPending(field.source, field.type, ...field.options)) {
          pendingCount += 1
          issues.push({
            id: `${req.id}:field:${field.id}`,
            kind: 'pending-field',
            requirementId: req.id,
            requirementTitle: req.title,
            categoryLabel: '字段待确认',
            itemId: field.id,
            detail: `字段「${field.name}」存在待确认属性（必填：${field.required}，来源：${field.source || '未填'}）`,
            suggestedInstruction: `请补全字段「${field.name}」(${field.id}) 的必填约束、来源及枚举选项，消除「待确认」占位。`,
          })
        }
      }

      for (const rule of spec.rules) {
        if (rule.validation === '待确认' || hasPending(rule.business, rule.detail, rule.scope)) {
          pendingCount += 1
          issues.push({
            id: `${req.id}:rule:${rule.id}`,
            kind: 'pending-rule',
            requirementId: req.id,
            requirementTitle: req.title,
            categoryLabel: '规则待确认',
            itemId: rule.id,
            detail: `业务规则「${rule.business.slice(0, 40)}」包含待确认校验口径`,
            suggestedInstruction: `请明确规则 ${rule.id}（${rule.business.slice(0, 40)}）的具体业务判定条件与前后端校验层级，消除「待确认」。`,
          })
        }
      }

      for (const ex of spec.exceptions) {
        if (ex.dataImpact === '待确认' || hasPending(ex.condition, ex.outcome)) {
          pendingCount += 1
          issues.push({
            id: `${req.id}:ex:${ex.id}`,
            kind: 'pending-exception',
            requirementId: req.id,
            requirementTitle: req.title,
            categoryLabel: '异常流待确认',
            itemId: ex.id,
            detail: `异常分支「${ex.condition.slice(0, 36)}」数据影响为「${ex.dataImpact}」`,
            suggestedInstruction: `请明确异常场景 ${ex.id}（${ex.condition.slice(0, 36)}）的系统处理文案与数据影响策略（整体回滚/部分成功/只读保留）。`,
          })
        }
      }

      for (const perm of spec.permissions) {
        if (perm.availability === '待确认' || hasPending(perm.role, perm.operation, perm.scope)) {
          pendingCount += 1
          issues.push({
            id: `${req.id}:perm:${perm.id}`,
            kind: 'pending-permission',
            requirementId: req.id,
            requirementTitle: req.title,
            categoryLabel: '权限待确认',
            itemId: perm.id,
            detail: `角色「${perm.role}」对「${perm.operation}」权限仍标为待确认`,
            suggestedInstruction: `请明确角色「${perm.role}」执行「${perm.operation}」(${perm.id}) 的可用性与数据范围，消除「待确认」。`,
          })
        }
      }

      for (const crit of spec.criteria) {
        const example = crit.example?.trim() ?? ''
        if (!example || pendingTokenPattern.test(example) || !numericExamplePattern.test(example)) {
          missingExampleCount += 1
          issues.push({
            id: `${req.id}:ac:${crit.id}`,
            kind: 'missing-example',
            requirementId: req.id,
            requirementTitle: req.title,
            categoryLabel: '验收缺数值示例',
            itemId: crit.id,
            detail: `验收标准 ${crit.id} 缺少具体可量化数值示例`,
            suggestedInstruction: `请为验收标准 ${crit.id}（${crit.then.slice(0, 40)}）补充具体的边界数值或耗时示例。`,
          })
        }
      }
    }

    if (hasAnyDesignArtifacts && !req.nonVisualReason?.trim() && !requirementHasVisualDesign(req, revision)) {
      unlinkedVisualCount += 1
      issues.push({
        id: `${req.id}:design`,
        kind: 'unlinked-design',
        requirementId: req.id,
        requirementTitle: req.title,
        categoryLabel: '未关联界面设计',
        detail: `功能「${req.title}」尚未关联设计原型或 UI 工作室画板`,
        suggestedInstruction: `若功能「${req.title}」无界面变化，请补充 nonVisualReason；否则请关联对应的 UI 画板。`,
      })
    }
  }

  const openCommentCount = (revision?.comments ?? []).filter(c => c.status === 'open').length
  const syncIssueCount = revision?.richDocSyncIssues?.length ?? 0

  // Deterministic completeness score (0..100)
  const penalty = Math.min(45, pendingCount * 6)
    + Math.min(20, missingExampleCount * 4)
    + Math.min(15, unlinkedVisualCount * 5)
    + Math.min(10, syncIssueCount * 5)
    + Math.min(10, openCommentCount * 2)
  const score = Math.max(0, Math.min(100, 100 - penalty))
  const level: PrdScorecard['level'] = (pendingCount === 0 && missingExampleCount === 0 && syncIssueCount === 0 && score >= 85)
    ? 'good'
    : 'attention'

  return {
    moduleCount: modules.size || (prd.blocks.length > 0 ? 1 : 0),
    blockCount: prd.blocks.length,
    coveredBlockCount,
    requirementCount: prd.requirements.length,
    acceptanceCount,
    pendingCount,
    missingExampleCount,
    unlinkedVisualCount,
    openCommentCount,
    syncIssueCount,
    score,
    level,
    issues,
  }
}
