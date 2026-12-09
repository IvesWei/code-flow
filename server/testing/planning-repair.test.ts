import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PlanningDraft, PlanningReviewBatch } from '../../shared/testing.js'
import { checkPlanningSamples, planningRequestBudget, reviewAndRepair } from './planning-repair.js'
import { replacePlanningCase } from './planning-case.js'
import { qualifiedPlanning } from './planning-model.js'

const initial: PlanningDraft = { baseline: [{ id: 'REQ-001', criterion: 'Persist note', required: true, scenarios: ['normal'], source: 'PRD' }], cases: [{ id: 'TC-1', title: 'Persist note', requirementIds: ['REQ-001'], scenario: 'normal', source: 'PRD', steps: 'Save and reopen', preconditions: 'Own record', testData: '说明（3字）：甲乙', expected: 'Saved note', assertions: ['Note is visible after reopening'], cleanup: 'Restore note' }] }
const pass = JSON.stringify({ qualified: true, issues: [], caseIssues: [] })
const idle = async () => {}

test('exact sample checks reject bad candidates, count code points and retain evidence after manual editing', async () => {
  let repairs = 0, reviews = 0
  const accepted = await reviewAndRepair(initial, { batchSize: 8, save: idle, progress: idle, review: async (_batch, _all, _previous, changes) => {
    if (++reviews === 2) assert.deepEqual(changes[0].priorAssertions, initial.cases[0].assertions)
    return pass
  }, repair: async (item, issues, discarded) => {
    if (++repairs === 2) {
      assert.deepEqual(issues, ['测试数据「说明（3字）」声明 3 个字符，实际 2 个；保留目标长度并校正样本。'])
      assert.equal(discarded[0].diagnostics?.[0].field, 'testData')
      assert.match(discarded[0].diagnostics?.[0].message ?? '', /实际 1 个/)
    }
    return JSON.stringify({ ...item, testData: repairs === 1 ? '说明（3字）：甲' : '说明（3字）：甲\u{20000}乙' })
  } })
  assert.equal(reviews, 2); assert.equal(repairs, 2); assert.equal(accepted.repairFlow!.discarded!.length, 1)
  assert.equal(qualifiedPlanning(accepted).assessment.status, 'qualified')
  const edited = replacePlanningCase(accepted, 'TC-1', { ...accepted.cases[0], title: 'Edited' })
  assert.deepEqual(edited.repairFlow!.changes, accepted.repairFlow!.changes)
  assert.equal(edited.repairFlow!.phase, 'review'); assert.equal(edited.assessment, undefined); assert.throws(() => qualifiedPlanning(edited))
})

test('factual risk reason corrections pass platform checks without letting repairs change classification policy or weaken assertions', async () => {
  const item = { ...initial.cases[0], testData: 'Software task', assertions: ['Note is visible after reopening', 'Task remains unchanged'], classification: { testType: 'functional', priority: 'P1', tags: ['state'], executionPolicy: 'always', riskReason: 'Software task restriction' } } as const
  const original = { ...item, assertions: [...item.assertions], classification: { ...item.classification, tags: [...item.classification.tags] } }
  const draft = { ...initial, cases: [original] }
  const finding = 'Use the documented firmware fixture'
  const rejection = JSON.stringify({ qualified: false, issues: [finding], caseIssues: [{ caseId: original.id, message: finding }] })
  let reviews = 0, repairs = 0
  const corrected = { ...original, testData: 'Firmware task', classification: { ...original.classification, riskReason: 'Firmware task restriction' } }
  const result = await reviewAndRepair(draft, { batchSize: 8, save: idle, progress: idle, review: async batch => {
    if (++reviews === 1) return rejection
    assert.deepEqual(batch, [corrected])
    return pass
  }, repair: async (_item, issues, discarded) => {
    assert.deepEqual(issues, [finding])
    if (++repairs === 1) return JSON.stringify({ ...corrected, assertions: original.assertions.slice(1), classification: { ...corrected.classification, priority: 'P3' } })
    assert.deepEqual(discarded[0].diagnostics?.map(({ field }) => field), ['classification.priority', 'assertions'])
    return JSON.stringify(corrected)
  } })
  assert.equal(reviews, 2); assert.equal(repairs, 2)
  assert.equal(qualifiedPlanning(result).assessment.status, 'qualified')
})

test('invalid candidates stop at two without re-reviewing unchanged definitions or resetting the budget', async () => {
  let saved: PlanningDraft = initial, attempts = 0, reviews = 0
  const callbacks = { batchSize: 8, progress: idle, save: async (value: PlanningDraft) => { saved = structuredClone(value) }, review: async () => { reviews++; return pass }, repair: async () => { attempts++; return JSON.stringify(attempts === 1 ? { ...initial.cases[0], id: 'TC-99' } : { ...initial.cases[0], testData: '说明（2字）：甲乙' }) } }
  await assert.rejects(reviewAndRepair(initial, callbacks), /qualified design review/)
  assert.equal(attempts, 2); assert.equal(saved.repairFlow!.phase, 'blocked'); assert.deepEqual(saved.cases, initial.cases)
  assert.deepEqual(saved.repairFlow!.pending, [])
  assert.deepEqual(saved.repairFlow!.manual?.map(item => item.caseId), ['TC-1'])
  assert.deepEqual(saved.repairFlow!.discarded?.flatMap(item => item.diagnostics?.map(diagnostic => diagnostic.field)), ['id', 'testData'])
  await assert.rejects(reviewAndRepair(saved, callbacks)); assert.equal(attempts, 2); assert.equal(reviews, 1)
})

test('repeated finding stops a changed proposal; exhausted total budget never sends a model request', async () => {
  const draft = { ...initial, cases: [{ ...initial.cases[0], testData: 'A note' }] }
  const rejection = JSON.stringify({ qualified: false, issues: ['Persistence'], caseIssues: [{ caseId: 'TC-1', message: 'Check persistence after reload' }] })
  let saved: PlanningDraft = draft, requests = 0
  const callbacks = { batchSize: 8, progress: idle, save: async (value: PlanningDraft) => { saved = structuredClone(value) }, review: async () => { requests++; return rejection }, repair: async () => { requests++; return JSON.stringify({ ...draft.cases[0], steps: 'Reopen the saved note' }) } }
  await assert.rejects(reviewAndRepair(draft, callbacks)); assert.equal(requests, 3); assert.match(saved.repairFlow!.manual?.[0].reason ?? '', /同一问题/)
  requests = 0
  await assert.rejects(reviewAndRepair({ ...draft, generationRequests: planningRequestBudget }, callbacks)); assert.equal(requests, 0); assert.match(saved.repairFlow!.stopReason!, /128/)
})

for (const kind of ['unchanged', 'reverted'] as const) test(`a proposal that is ${kind} preserves the current case without reviewing the same snapshot again`, async () => {
  const original = { ...initial.cases[0], testData: 'A note' }
  const amended = { ...original, steps: 'Reopen the saved note' }
  let saved: PlanningDraft = { ...initial, cases: [original] }, reviews = 0, repairs = 0
  await assert.rejects(reviewAndRepair(saved, { batchSize: 8, progress: idle, save: async value => { saved = structuredClone(value) }, review: async () => {
    const message = `Gap ${++reviews}`
    return JSON.stringify({ qualified: false, issues: [message], caseIssues: [{ caseId: original.id, message }] })
  }, repair: async item => {
    if (++repairs === 1 && kind === 'reverted') return JSON.stringify(amended)
    return JSON.stringify(kind === 'reverted' ? original : item)
  } }), /qualified design review/)
  assert.equal(reviews, kind === 'reverted' ? 2 : 1)
  assert.equal(repairs, reviews)
  assert.deepEqual(saved.cases, [kind === 'reverted' ? amended : original])
  assert.match(saved.repairFlow?.manual?.[0].reason ?? '', kind === 'reverted' ? /退回/ : /未产生变化/)
  assert.equal(saved.repairFlow?.discarded?.length, 1)
})

test('a global review conflict cannot be hidden behind a deterministically repairable sample', async () => {
  const result: PlanningReviewBatch['result'] = { qualified: false, issues: ['Unresolved cross-case conflict'], caseIssues: [], caseVerdicts: [{ caseId: 'TC-1', status: 'unknown' }] }
  assert.equal(checkPlanningSamples(result, initial.cases), result)
  let saved: PlanningDraft = initial
  await assert.rejects(reviewAndRepair(initial, { batchSize: 8, progress: idle, save: async value => { saved = structuredClone(value) }, review: async () => JSON.stringify(result), repair: async () => assert.fail('Global conflict cannot be automatically repaired') }), /qualified design review/)
  assert.deepEqual(saved.repairFlow?.pending, [])
  assert.equal(saved.repairFlow?.manual, undefined)
  assert.match(saved.repairFlow?.stopReason ?? '', /无法判定/)
  assert.equal(saved.assessment?.caseReviews?.[0].status, 'unknown')
})

test('a legacy mixed review needs supplemental evidence and preserves any supplemental global rejection', async () => {
  const draft = { ...initial, cases: [initial.cases[0], { ...initial.cases[0], id: 'TC-2' }] }
  const mixed: PlanningReviewBatch['result'] = { qualified: false, issues: ['Check persistence'], caseIssues: [{ caseId: 'TC-1', message: 'Check persistence' }] }
  const global: PlanningReviewBatch['result'] = { qualified: false, issues: ['Conflict between case assumptions'], caseIssues: [], caseVerdicts: [{ caseId: 'TC-2', status: 'qualified' }] }
  assert.equal(checkPlanningSamples(mixed, draft.cases), mixed)
  let saved: PlanningDraft = draft
  const reviews: string[][] = []
  await assert.rejects(reviewAndRepair(draft, { batchSize: 8, progress: idle, save: async value => { saved = structuredClone(value) }, review: async batch => {
    reviews.push(batch.map(item => item.id))
    return JSON.stringify(reviews.length === 1 ? mixed : global)
  }, repair: async () => assert.fail('Supplemental global rejection must pause repair') }), /qualified design review/)
  assert.deepEqual(reviews, [['TC-1', 'TC-2'], ['TC-2']])
  assert.deepEqual(saved.assessment?.caseReviews, [{ caseId: 'TC-1', status: 'rejected' }, { caseId: 'TC-2', status: 'unknown' }])
  assert.ok(saved.assessment?.issues.includes(global.issues[0]))
})