import type { AcceptanceAssessment } from '../../shared/task.js'
import type { CaseDefinition, PlanningCandidateDiagnostic, PlanningDraft, PlanningRepairFlow, PlanningReviewBatch } from '../../shared/testing.js'
import { jsonDigest } from '../storage/json-digest.js'
import { assessAcceptance } from '../verification/acceptance.js'
import { applyPlanningReview } from '../verification/planning-review.js'
import { batches } from '../verification/test-plan-policy.js'
import { checkPlanningCase } from './planning-case.js'
import { PlanningError, planningCases } from './planning-model.js'

const maxRepairsPerCase = 2
export const planningRequestBudget = 128
type ReviewResult = PlanningReviewBatch['result']
type RepairContext = {
  batchSize: number
  review(batch: CaseDefinition[], all: CaseDefinition[], previous: PlanningReviewBatch[], changes: PlanningRepairFlow['changes']): Promise<string>
  repair(item: CaseDefinition, issues: string[], discarded: NonNullable<PlanningRepairFlow['discarded']>): Promise<string>
  save(draft: PlanningDraft): Promise<void>
  progress(message: string): Promise<void>
}

export const manualRepairReason = (count: number) => `仍有 ${count} 条用例待人工核对，请逐条处理后重新审查。`

export function applyManualRepairHolds(assessment: AcceptanceAssessment, flow?: PlanningRepairFlow): AcceptanceAssessment {
  if (!flow?.manual?.length) return assessment
  const heldIds = new Set(flow.manual.map(item => item.caseId))
  return { ...assessment, status: 'rejected', caseReviews: assessment.caseReviews?.map(item => heldIds.has(item.caseId) && item.status === 'qualified' ? { ...item, status: 'unknown' } : item) }
}

function unresolvedReview(result: ReviewResult) {
  return !result.qualified && !result.caseIssues.length || result.caseVerdicts?.some(item => item.status === 'unknown')
}

function labeledSamples(item: CaseDefinition) {
  return (item.testData ?? '').split(/\r?\n/).flatMap(line => {
    const pair = /^([^:：\n]{1,100})[:：](.+)$/u.exec(line.trim())
    if (!pair) return []
    const count = /[（(](\d+)\s*(?:字|字符|characters?)[）)]/iu.exec(pair[1]) ?? /^(\d+)\s*(?:个字符|字符|字)(?!符|节|以内|以上|以下|到|至|[-~～])/u.exec(pair[1])
    return count ? [{ label: pair[1].trim(), expected: Number(count[1]), actual: [...pair[2].trim()].length }] : []
  })
}

function sampleIssues(item: CaseDefinition) {
  return labeledSamples(item).filter(sample => sample.actual !== sample.expected).map(sample => `测试数据「${sample.label}」声明 ${sample.expected} 个字符，实际 ${sample.actual} 个；保留目标长度并校正样本。`)
}

function verdict(result: ReviewResult, caseId: string) {
  return result.caseVerdicts?.find(item => item.caseId === caseId)?.status ?? (result.caseIssues.some(issue => issue.caseId === caseId) ? 'rejected' : result.qualified ? 'qualified' : 'unknown')
}

function mergeReview(original: ReviewResult, supplement: ReviewResult, all: string[], subset: string[]): ReviewResult {
  const global = !supplement.qualified && !supplement.caseIssues.length
  return { qualified: original.qualified && supplement.qualified, issues: [...new Set([...original.issues, ...supplement.issues])], caseIssues: [...original.caseIssues, ...supplement.caseIssues], caseVerdicts: all.map(caseId => ({ caseId, status: subset.includes(caseId) && global ? 'unknown' : verdict(subset.includes(caseId) ? supplement : original, caseId) })) }
}

export function checkPlanningSamples(result: ReviewResult, batch: CaseDefinition[]): ReviewResult {
  if (unresolvedReview(result) || batch.some(item => verdict(result, item.id) === 'unknown')) return result
  const details = batch.flatMap(item => sampleIssues(item).map(message => ({ caseId: item.id, message }))).filter(issue => !result.caseIssues.some(existing => existing.caseId === issue.caseId && existing.message === issue.message))
  return details.length ? mergeReview(result, { qualified: false, issues: details.map(issue => issue.message), caseIssues: details }, batch.map(item => item.id), details.map(issue => issue.caseId)) : result
}

export async function reviewAndRepair(initial: PlanningDraft, context: RepairContext): Promise<PlanningDraft> {
  const draft = structuredClone(initial)
  const flow: PlanningRepairFlow = draft.repairFlow ?? { round: 1, requests: draft.generationRequests ?? 0, phase: 'review', pending: [], history: [], changes: [] }
  draft.repairFlow = flow
  const fingerprint = () => jsonDigest({ baseline: draft.baseline, cases: draft.cases })
  const structure = () => assessAcceptance(draft.baseline, planningCases(draft.cases))
  const save = async () => { draft.definitionFingerprint = fingerprint(); await context.save(draft) }
  const stop = async (reason: string): Promise<never> => {
    flow.phase = 'blocked'; flow.stopReason = reason
    await save(); await context.progress(`自动修复暂停：${reason}`)
    throw new PlanningError('UNQUALIFIED')
  }
  const reserve = async () => {
    if (flow.requests >= planningRequestBudget) await stop(`已达到本次规划 ${planningRequestBudget} 次模型调用上限，请人工核对。`)
    flow.requests++; await save()
  }
  const discard = (caseId: string, diagnostics: PlanningCandidateDiagnostic[]) => {
    const reason = diagnostics.map(({ field, message }) => `${field}：${message}`).join(' ').slice(0, 1000)
    flow.discarded ??= []; flow.discarded.push({ round: flow.round, caseId, reason, diagnostics })
  }
  const defer = async (caseId: string, reason: string) => {
    flow.manual ??= []; flow.manual.push({ round: flow.round, caseId, reason }); flow.pending.shift()
    await save(); await context.progress(`${caseId} 待人工核对：${reason}`)
  }
  const parse = (assessment: AcceptanceAssessment, content: string, ids: string[]) => {
    try { return applyPlanningReview(assessment, content, ids) } catch { throw new PlanningError('REVIEW_INVALID') }
  }
  const evaluate = async (batch: CaseDefinition[]) => {
    await reserve()
    await context.progress(`设计审查批次：${batch.map(item => item.id).join('、')}；第 ${flow.round} 轮`)
    return parse(structure(), await context.review(batch, draft.cases, flow.history.at(-1)?.batches ?? [], flow.changes.filter(change => change.round === flow.round - 1)), batch.map(item => item.id)).result
  }
  const aggregate = () => applyManualRepairHolds((draft.reviewBatches ?? []).reduce((current, batch) => parse(current, JSON.stringify(batch.result), batch.caseIds).assessment, structure()), flow)
  const paused = '存在未定位到用例或无法判定的审查意见，请核对原始需求与本轮意见。'
  if (flow.phase === 'blocked') throw new PlanningError('UNQUALIFIED')
  for (;;) {
    if (flow.phase !== 'repair') {
      flow.phase = 'review'
      const groups = batches(draft.cases, context.batchSize)
      const validGroups = new Set(groups.map(group => jsonDigest(group.map(item => item.id))))
      draft.reviewBatches = (draft.reviewBatches ?? []).filter(entry => validGroups.has(jsonDigest(entry.caseIds)))
      draft.assessment = aggregate()
      if (structure().status !== 'qualified') await stop('草稿结构或需求覆盖不完整，请核对列出的缺项。')
      for (const batch of groups) {
        const ids = batch.map(item => item.id)
        if (draft.reviewBatches.some(entry => jsonDigest(entry.caseIds) === jsonDigest(ids))) continue
        const result = await evaluate(batch)
        draft.reviewBatches.push({ caseIds: ids, result }); draft.assessment = aggregate(); await save()
      }
      for (const entry of draft.reviewBatches) {
        const prior = entry.result
        const unknown = entry.caseIds.filter(caseId => verdict(entry.result, caseId) === 'unknown')
        if (!entry.result.caseVerdicts && entry.result.caseIssues.length && unknown.length) {
          const supplement = await evaluate(draft.cases.filter(item => unknown.includes(item.id)))
          entry.result = mergeReview(entry.result, supplement, entry.caseIds, unknown)
        }
        entry.result = checkPlanningSamples(entry.result, draft.cases.filter(item => entry.caseIds.includes(item.id)))
        if (entry.result !== prior) { draft.assessment = aggregate(); await save() }
      }
      if (draft.assessment.status === 'qualified' && draft.assessment.caseReviews?.every(item => item.status === 'qualified')) {
        flow.phase = 'complete'; delete flow.stopReason; await save(); return draft
      }
      flow.history.push({ round: flow.round, definitionFingerprint: fingerprint(), batches: structuredClone(draft.reviewBatches) })
      if (draft.reviewBatches.some(entry => unresolvedReview(entry.result))) await stop(paused)
      const heldIds = new Set(flow.manual?.map(item => item.caseId))
      flow.pending = draft.cases.filter(item => !heldIds.has(item.id) && draft.assessment!.caseIssues?.some(issue => issue.caseId === item.id)).map(item => item.id)
      if (!flow.pending.length) await stop(heldIds.size ? manualRepairReason(heldIds.size) : paused)
      flow.phase = 'repair'; await save()
    }
    const evidence = flow.history.at(-1)!
    while (flow.pending.length) {
      const caseId = flow.pending[0]
      const original = draft.cases.find(item => item.id === caseId)!
      const issues = [...new Set(evidence.batches.flatMap(batch => batch.result.caseIssues.filter(issue => issue.caseId === caseId).map(issue => issue.message)))].sort()
      const issueKey = jsonDigest(issues)
      const previous = flow.changes.filter(change => change.caseId === caseId)
      const discarded = flow.discarded?.filter(attempt => attempt.caseId === caseId) ?? []
      if (previous.some(change => change.issueKey === issueKey)) { await defer(caseId, '同一问题在修订后再次出现。'); continue }
      if (previous.length + discarded.length >= maxRepairsPerCase) { await defer(caseId, `已达到单条用例 ${maxRepairsPerCase} 次修复上限。`); continue }
      await reserve(); await context.progress(`定向修复 ${caseId}：第 ${previous.length + discarded.length + 1} 次，第 ${flow.round} 轮`)
      const content = await context.repair(original, issues, discarded)
      let value: unknown
      try { value = JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')) }
      catch {
        discard(caseId, [{ field: 'json', message: '返回一个可解析的 JSON 用例定义。' }]); await save(); continue
      }
      const checked = checkPlanningCase(value, caseId, draft.baseline)
      if ('diagnostic' in checked) { discard(caseId, [checked.diagnostic]); await save(); continue }
      const candidate = checked.definition
      const before = jsonDigest(original), after = jsonDigest(candidate)
      const measurements = labeledSamples(candidate)
      if (before === after || previous.some(change => change.before === after)) {
        const reason = before === after ? '修订未产生变化，原用例已保留。' : '修订退回了旧版本，当前用例已保留。'
        discard(caseId, [{ field: 'definition', message: reason }]); await defer(caseId, reason); continue
      }
      const errors = sampleIssues(candidate).map(message => ({ field: 'testData', message }))
      if (jsonDigest(original.requirementIds) !== jsonDigest(candidate.requirementIds)) errors.push({ field: 'requirementIds', message: '保留原需求映射及顺序。' })
      if (original.scenario !== candidate.scenario) errors.push({ field: 'scenario', message: '保留原场景。' })
      if (!!original.classification !== !!candidate.classification) errors.push({ field: 'classification', message: '不得新增或移除分类。' })
      if (original.classification && candidate.classification) {
        for (const field of ['testType', 'priority', 'tags', 'executionPolicy'] as const) {
          if (jsonDigest(original.classification[field] ?? null) !== jsonDigest(candidate.classification[field] ?? null)) errors.push({ field: `classification.${field}`, message: '保留原值，不得自动修改。' })
        }
      }
      if (candidate.assertions!.length < original.assertions!.length) errors.push({ field: 'assertions', message: `不得减少原有 ${original.assertions!.length} 条断言（候选 ${candidate.assertions!.length} 条）。` })
      if (labeledSamples(original).some(sample => !measurements.some(next => next.label === sample.label && next.expected === sample.expected))) errors.push({ field: 'testData', message: '保留原精确长度样本的标签及目标长度，只修改样本文本。' })
      if (errors.length) { discard(caseId, errors); await save(); continue }
      draft.cases = draft.cases.map(item => item.id === caseId ? candidate : item)
      delete draft.assessment; delete draft.customReview; draft.reviewBatches = []
      flow.changes.push({ round: flow.round, caseId, before, after, issueKey, priorAssertions: [...original.assertions!] }); flow.pending.shift(); await save()
    }
    if (fingerprint() === evidence.definitionFingerprint) await stop(manualRepairReason(flow.manual?.length ?? 0))
    flow.phase = 'review'; flow.round++; await save()
  }
}