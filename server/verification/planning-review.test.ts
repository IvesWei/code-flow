import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyPlanningReview } from './planning-review.js'
import type { AcceptanceAssessment } from '../../shared/task.js'

const assessment: AcceptanceAssessment = { status: 'qualified', issues: [], checkedAt: '', coveredIds: [], missingIds: [], caseReviews: [{ caseId: 'TC-29', status: 'unreviewed' }] }

test('planning review retains concrete rejection even when summary is omitted', () => {
  const reviewed = applyPlanningReview(assessment, JSON.stringify({ qualified: false, issues: [], caseIssues: [{ caseId: 'TC-29', message: 'Assertion conflicts with blur validation' }] }), ['TC-29'])
  assert.equal(reviewed.assessment.status, 'rejected')
  assert.equal(reviewed.assessment.caseReviews?.[0].status, 'rejected')
  assert.deepEqual(reviewed.result.issues, ['TC-29：Assertion conflicts with blur validation'])
  assert.deepEqual(assessment.issues, [])
})

test('planning review rejects invalid contracts and out of scope details, not valid success', () => {
  for (const content of ['not json', '{"qualified":false,"issues":[]}', '{"qualified":true,"issues":["contradiction"]}', '{"qualified":false,"issues":["TC-03 unselected failure"],"caseIssues":[]}', '{"qualified":false,"issues":[],"caseIssues":[{"caseId":"TC-03","message":"Unselected"}]}']) {
    assert.throws(() => applyPlanningReview(assessment, content, ['TC-29']))
  }
  assert.equal(applyPlanningReview(assessment, '{"qualified":true,"issues":[],"caseIssues":[]}', ['TC-29']).assessment.status, 'qualified')
})

test('mixed review credits only explicit verdicts and rejects incomplete or conflicting verdicts', () => {
  const ids = ['TC-29', 'TC-30', 'TC-31']
  const initial: AcceptanceAssessment = { ...assessment, caseReviews: ids.map(caseId => ({ caseId, status: 'unreviewed' })) }
  const legacy = { qualified: false, issues: ['Missing persistence check'], caseIssues: [{ caseId: ids[0], message: 'Check the stored value after reload' }] }
  const verdicts = ids.map((caseId, index) => ({ caseId, status: ['rejected', 'qualified', 'unknown'][index] }))
  assert.deepEqual(applyPlanningReview(initial, JSON.stringify(legacy), ids).assessment.caseReviews?.map(item => item.status), ['rejected', 'unknown', 'unknown'])
  const explicit = applyPlanningReview(initial, JSON.stringify({ ...legacy, caseVerdicts: verdicts }), ids)
  assert.deepEqual(explicit.assessment.caseReviews, verdicts)
  assert.deepEqual(explicit.result.caseVerdicts, verdicts)
  for (const invalid of [verdicts.slice(1), [...verdicts.slice(1), verdicts[1]], verdicts.map(item => ({ ...item, status: 'qualified' }))]) {
    assert.throws(() => applyPlanningReview(initial, JSON.stringify({ ...legacy, caseVerdicts: invalid }), ids))
  }
})