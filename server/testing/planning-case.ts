import type { AcceptanceRequirement } from '../../shared/task.js'
import type { CaseDefinition, PlanningCandidateDiagnostic, PlanningDraft } from '../../shared/testing.js'
import { PlanningError, planningDigest } from './planning-model.js'

const fields = ['id', 'title', 'source', 'steps', 'expected', 'requirementIds', 'scenario', 'preconditions', 'testData', 'assertions', 'cleanup', 'classification']
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 2000
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.length <= 1000 && value.every(text) && new Set(value).size === value.length

export function checkPlanningCase(value: unknown, caseId: string, baseline: AcceptanceRequirement[]): { definition: CaseDefinition } | { diagnostic: PlanningCandidateDiagnostic } {
  const invalid = (field: string, message: string) => ({ diagnostic: { field, message } })
  if (!record(value) || Object.keys(value).some(key => !fields.includes(key))) return invalid('definition', '仅返回一个完整用例定义，不得包含额外或运行时字段。')
  if (value.id !== caseId || !/^TC-\d{1,6}$/.test(caseId)) return invalid('id', '保留原用例 ID。')
  for (const field of ['title', 'source', 'steps', 'expected', 'preconditions', 'testData', 'cleanup']) {
    if (!text(value[field])) return invalid(field, '须为非空字符串，且不超过 2000 个字符。')
  }
  if (!strings(value.assertions)) return invalid('assertions', '须为非空、无重复的有效字符串数组。')
  if (!strings(value.requirementIds)) return invalid('requirementIds', '须为非空、无重复的需求 ID 数组。')
  if (!['normal', 'boundary', 'negative', 'permission', 'state'].includes(value.scenario as string)) return invalid('scenario', '须使用有效的测试场景。')
  if (value.requirementIds.some(id => !baseline.some(requirement => requirement.id === id && requirement.scenarios.includes(value.scenario as NonNullable<CaseDefinition['scenario']>)))) return invalid('requirementIds', '需求 ID 须存在于基线，且适用于该场景。')
  if (value.classification !== undefined) {
    const classification = value.classification
    if (!record(classification) || Object.keys(classification).some(key => !['testType', 'tags', 'priority', 'riskReason', 'executionPolicy'].includes(key))) return invalid('classification', '分类必须为有效对象且不能新增字段。')
    if (!['functional', 'performance', 'security', 'compatibility', 'reliability'].includes(classification.testType as string)) return invalid('classification.testType', '须使用有效的测试类型。')
    if (!['P0', 'P1', 'P2', 'P3'].includes(classification.priority as string)) return invalid('classification.priority', '须为 P0、P1、P2 或 P3。')
    if (!text(classification.riskReason)) return invalid('classification.riskReason', '须为非空字符串，且不超过 2000 个字符。')
    if (!['always', 'on_demand'].includes(classification.executionPolicy as string)) return invalid('classification.executionPolicy', '须为 always 或 on_demand。')
    if (!Array.isArray(classification.tags) || classification.tags.length > 1000 || !classification.tags.every(text) || new Set(classification.tags).size !== classification.tags.length) return invalid('classification.tags', '须为无重复的有效标签数组。')
  }
  return { definition: structuredClone(value) as unknown as CaseDefinition }
}

export function validatePlanningCase(value: unknown, caseId: string, baseline: AcceptanceRequirement[]): CaseDefinition {
  const checked = checkPlanningCase(value, caseId, baseline)
  if ('diagnostic' in checked) throw new PlanningError('INVALID_INPUT')
  return checked.definition
}

export function replacePlanningCase(draft: PlanningDraft, caseId: string, value: unknown): PlanningDraft {
  const original = draft.cases.find(item => item.id === caseId)
  if (!original) throw new PlanningError('INVALID_INPUT')
  const replacement = validatePlanningCase(value, caseId, draft.baseline)
  const cases = draft.cases.map(item => item.id === caseId ? replacement : structuredClone(item))
  const repairFlow = draft.repairFlow && structuredClone(draft.repairFlow)
  if (repairFlow) {
    if (draft.reviewBatches?.length && draft.definitionFingerprint && repairFlow.history.at(-1)?.definitionFingerprint !== draft.definitionFingerprint) repairFlow.history.push({ round: repairFlow.round, definitionFingerprint: draft.definitionFingerprint, batches: structuredClone(draft.reviewBatches) })
    if (repairFlow.manual && planningDigest(original) !== planningDigest(replacement)) repairFlow.manual = repairFlow.manual.filter(item => item.caseId !== caseId)
    repairFlow.round++; repairFlow.phase = 'review'; repairFlow.pending = []; delete repairFlow.stopReason
  }
  return { baseline: structuredClone(draft.baseline), cases, sourceFingerprint: draft.sourceFingerprint, definitionFingerprint: planningDigest({ baseline: draft.baseline, cases }), reviewBatches: [], ...(draft.caseReviewRecords ? { caseReviewRecords: structuredClone(draft.caseReviewRecords) } : {}), ...(draft.generationRequests !== undefined ? { generationRequests: draft.generationRequests } : {}), ...(repairFlow ? { repairFlow } : {}) }
}