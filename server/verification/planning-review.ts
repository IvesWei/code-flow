import type { AcceptanceAssessment, AcceptanceRequirement } from '../../shared/task.js'
import type { CaseDefinition, PlanningCaseReviewRecord, PlanningReviewBatch, PlanningReviewReversal } from '../../shared/testing.js'
import { jsonDigest } from '../storage/json-digest.js'
import { applyQualityReview } from './acceptance.js'

export const planningReviewRulesVersion = 'design-review-v2-case-evidence'

export function planningReviewBindings(sourceFingerprint: string, baseline: AcceptanceRequirement[], cases: CaseDefinition[]) {
  const entries = cases.map(item => ({
    id: item.id,
    definitionFingerprint: jsonDigest(item),
    requirements: new Set(item.requirementIds),
    fixtures: new Set([item.preconditions, item.testData, item.cleanup].map(value => value?.trim().toLowerCase()).filter(value => value && !/^(?:none|n\/?a|not applicable|-|\u65e0)[.!\u3002]?$/i.test(value))),
    references: new Set([item.preconditions, item.testData, item.steps, item.expected, item.cleanup, ...item.assertions ?? []].join('\n').match(/\bTC-\d{1,6}\b/g)),
  }))
  return new Map(entries.map(entry => {
    const requirementIds = Array.from(entry.requirements)
    const fixtureValues = Array.from(entry.fixtures)
    const peers = entries.filter(peer => peer !== entry && (
      requirementIds.some(id => peer.requirements.has(id)) || fixtureValues.some(value => peer.fixtures.has(value)) ||
      entry.references.has(peer.id) || peer.references.has(entry.id)
    ))
    const sourceContextFingerprint = jsonDigest({ sourceFingerprint, rulesVersion: planningReviewRulesVersion, requirements: baseline.filter(item => entry.requirements.has(item.id)) })
    return [entry.id, {
      definitionFingerprint: entry.definitionFingerprint,
      sourceContextFingerprint,
      contextFingerprint: jsonDigest({ sourceContextFingerprint, peers: peers.map(peer => peer.definitionFingerprint) }),
    }] as const
  }))
}

const pendingReversalMessage = '用例未修改，改判证据待人工核实。'

export function reusablePlanningCaseIds({ caseIds, result }: PlanningReviewBatch): string[] {
  if (result.qualified && !result.issues.length && !result.caseIssues.length) return caseIds
  const verdicts = result.caseVerdicts
  if (!verdicts || !result.issues.every(issue => result.caseIssues.some(detail => issue === detail.message || issue === `${detail.caseId}：${detail.message}`) || verdicts.some(item => item.status === 'unknown' && issue === `${item.caseId}：${pendingReversalMessage}`))) return []
  return verdicts.filter(item => item.status === 'qualified').map(item => item.caseId)
}

export function applyPlanningReview(assessment: AcceptanceAssessment, content: string, caseIds: string[]): { assessment: AcceptanceAssessment; result: PlanningReviewBatch['result']; reversalEvidence?: unknown } {
  const parsed = JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''))
  if (parsed?.qualified === false && Array.isArray(parsed.issues) && !parsed.issues.length && Array.isArray(parsed.caseIssues) && parsed.caseIssues.length) {
    parsed.issues = parsed.caseIssues.map((item: { caseId?: unknown; message?: unknown }) => `${item?.caseId}：${item?.message}`)
  }
  if (Array.isArray(parsed?.issues) && parsed.issues.some((issue: unknown) => typeof issue === 'string' && [...issue.matchAll(/\bTC-\d+\b/g)].some(match => !caseIds.includes(match[0])))) throw new Error('Review summary references cases outside the batch')
  const reviewed = applyQualityReview(assessment, JSON.stringify(parsed), caseIds)
  const result: PlanningReviewBatch['result'] = { qualified: parsed.qualified, issues: parsed.issues, caseIssues: (parsed.caseIssues || []).map(({ caseId, message }: { caseId: string; message: string }) => ({ caseId, message })) }
  if (result.qualified && result.caseIssues.length) throw new Error('Passing review contains rejected cases')
  if (parsed.caseVerdicts !== undefined) {
    const verdicts: NonNullable<typeof result.caseVerdicts> = parsed.caseVerdicts
    const rejected = new Set(result.caseIssues.map(issue => issue.caseId))
    if (!Array.isArray(verdicts) || verdicts.length !== caseIds.length || new Set(verdicts.map(item => item?.caseId)).size !== caseIds.length || verdicts.some(item => !item || !caseIds.includes(item.caseId) || !['qualified', 'rejected', 'unknown'].includes(item.status) || (item.status === 'rejected') !== rejected.has(item.caseId) || result.qualified && item.status !== 'qualified')) throw new Error('Invalid per-case review verdicts')
    result.caseVerdicts = verdicts.map(({ caseId, status }) => ({ caseId, status }))
    reviewed.caseReviews = reviewed.caseReviews?.map(item => result.caseVerdicts!.find(verdict => verdict.caseId === item.caseId) ?? item)
  }
  return { assessment: reviewed, result, ...(parsed.reversalEvidence !== undefined ? { reversalEvidence: parsed.reversalEvidence as unknown } : {}) }
}

const reversalFields = ['title', 'source', 'steps', 'expected', 'requirementIds', 'scenario', 'preconditions', 'testData', 'assertions', 'cleanup', 'classification.riskReason'] as const

function groundedReversal(value: unknown, item: CaseDefinition, baseline: AcceptanceRequirement[]): PlanningReviewReversal['evidence'] {
  const candidates = Array.isArray(value) ? value.filter(entry => entry?.caseId === item.id) : []
  if (candidates.length !== 1) return
  const { requirementId, requirementQuote, field, caseQuote, consequence } = candidates[0]
  const requirement = baseline.find(entry => entry.id === requirementId)
  const target = reversalFields.find(candidate => candidate === field)
  const text = (input: unknown, limit: number): input is string => typeof input === 'string' && !!input.trim() && input.length <= limit
  if (!requirement || !target || target !== 'requirementIds' && !item.requirementIds?.includes(requirement.id) ||
    !text(requirementQuote, 800) || !requirement.criterion.includes(requirementQuote) || !text(caseQuote, 800) || !text(consequence, 1000)) return
  const fieldValue = target === 'classification.riskReason' ? item.classification?.riskReason : item[target]
  const values = Array.isArray(fieldValue) ? fieldValue : [fieldValue]
  if (!values.some(value => value?.includes(caseQuote))) return
  return { requirementId: requirement.id, requirementQuote, field: target, caseQuote, consequence }
}

export function reconcilePlanningReview(assessment: AcceptanceAssessment, reviewed: ReturnType<typeof applyPlanningReview>, batch: CaseDefinition[], baseline: AcceptanceRequirement[], prior: ReadonlyMap<string, PlanningCaseReviewRecord>, bindings: ReturnType<typeof planningReviewBindings> | undefined) {
  const reversals = new Map<string, PlanningReviewReversal>()
  for (const item of batch) {
    const record = prior.get(item.id)
    const binding = bindings?.get(item.id)
    if (!record || !binding || record.definitionFingerprint !== binding.definitionFingerprint) continue
    if (record.reversal && record.sourceContextFingerprint === binding.sourceContextFingerprint) { reversals.set(item.id, record.reversal); continue }
    const previousCheckedAt = record.reversal?.previousCheckedAt ?? (record.status === 'qualified' ? record.checkedAt : record.lastQualifiedAt)
    const finding = reviewed.result.caseIssues.find(detail => detail.caseId === item.id)?.message
    if (!previousCheckedAt || !finding) continue
    const evidence = groundedReversal(reviewed.reversalEvidence, item, baseline)
    reversals.set(item.id, { previousCheckedAt, reportedAt: reviewed.assessment.checkedAt, finding, ...(evidence ? { evidence } : {}) })
  }
  if (!reversals.size) return { ...reviewed, reversals }
  const original = reviewed.result
  const caseIssues = original.caseIssues.filter(issue => !reversals.has(issue.caseId))
  const issues = original.issues.filter(issue => !original.caseIssues.some(detail => reversals.has(detail.caseId) && (issue === detail.message || issue === `${detail.caseId}：${detail.message}`)))
  for (const [caseId, reversal] of reversals) {
    if (reversal.evidence) caseIssues.push({ caseId, message: reversal.finding })
    issues.push(`${caseId}：${reversal.evidence ? reversal.finding : pendingReversalMessage}`)
  }
  const caseVerdicts = batch.map(({ id: caseId }) => ({ caseId, status: reversals.has(caseId) ? reversals.get(caseId)?.evidence ? 'rejected' : 'unknown'
    : original.caseVerdicts?.find(item => item.caseId === caseId)?.status ?? (original.qualified ? 'qualified' : original.caseIssues.some(item => item.caseId === caseId) ? 'rejected' : 'unknown') }))
  return { ...applyPlanningReview(assessment, JSON.stringify({ qualified: false, issues: [...new Set(issues)], caseIssues, caseVerdicts }), batch.map(item => item.id)), reversals }
}