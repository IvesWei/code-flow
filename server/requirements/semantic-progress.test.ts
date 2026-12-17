import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  summarizeRequirementProgress,
  translateRequirementEventText,
} from '../../shared/requirement-semantic-progress.js'

test('translateRequirementEventText suppresses internal markers & model activity while translating technical events to Chinese business progress', () => {
  // Internal markers must be skipped
  assert.equal(translateRequirementEventText('agent:{"type":"start"}', 'analyze').kind, 'skip')
  assert.equal(translateRequirementEventText('inputs:changed', 'analyze').kind, 'skip')
  assert.equal(translateRequirementEventText('analysis:job-1', 'analyze').kind, 'skip')
  assert.equal(translateRequirementEventText('prd:rev-12345678', 'prd').kind, 'skip')

  // Repetitive model activity is classified as activity (not noisy timeline entry)
  assert.equal(translateRequirementEventText('Requirements analyze: model activity', 'analyze').kind, 'activity')
  assert.equal(translateRequirementEventText('Requirements prd: model activity', 'prd').kind, 'activity')

  // Technical session header becomes readable Chinese summary
  const fresh = translateRequirementEventText(
    'Requirements analyze: fresh supplied-data session; prompt characters=26693; source bytes=780331; code snapshots=2',
    'analyze',
  )
  assert.equal(fresh.kind, 'semantic')
  assert.match(fresh.text!, /2 份代码仓库上下文/)
  assert.doesNotMatch(fresh.text!, /prompt characters|source bytes/)

  // File read semantic line extracts shortened path
  const fileRead = translateRequirementEventText(
    '正在核对代码文件：files/s1/server/requirements/service.ts（已查阅 4 个文件）',
    'analyze',
  )
  assert.equal(fileRead.kind, 'semantic')
  assert.equal(fileRead.icon, 'read')
  assert.equal(fileRead.file, 'server/requirements/service.ts')

  // Legacy workspace summary translates cleanly
  const summary = translateRequirementEventText(
    'Requirements prd: workspace calls=12; accessed files=7; returned characters=84200',
    'prd',
  )
  assert.equal(summary.kind, 'semantic')
  assert.match(summary.text!, /7 个核心源码文件/)
})

test('summarizeRequirementProgress collapses noisy events, tracks read files, and advances stage milestones accurately', () => {
  const startedAt = '2026-12-17T01:00:00.000Z'
  const job = { id: 'job-1', stage: 'analyze' as const, startedAt }
  const events = [
    { id: 'e0', at: '2026-12-17T00:59:00.000Z', text: '旧作业噪音不应混入' },
    { id: 'e1', at: '2026-12-17T01:00:01.000Z', jobId: 'job-1', text: 'agent:{"type":"session"}' },
    { id: 'e2', at: '2026-12-17T01:00:02.000Z', jobId: 'job-1', text: 'Requirements analyze: fresh supplied-data session; prompt characters=12000; source bytes=50000; code snapshots=1' },
    { id: 'e3', at: '2026-12-17T01:00:05.000Z', jobId: 'job-1', text: '正在核对代码文件：src/pages/OrderList.tsx（已查阅 1 个文件）' },
    { id: 'e4', at: '2026-12-17T01:00:08.000Z', jobId: 'job-1', text: 'workspace:workspace_read calls=2 returned=4000' },
    { id: 'e5', at: '2026-12-17T01:00:09.000Z', jobId: 'job-1', text: 'workspace:workspace_read calls=3 returned=8000' },
    { id: 'e6', at: '2026-12-17T01:00:15.000Z', jobId: 'job-1', text: 'Requirements analyze: model activity' },
    { id: 'e7', at: '2026-12-17T01:00:25.000Z', jobId: 'job-1', text: 'Requirements analyze: model activity' },
    { id: 'e8', at: '2026-12-17T01:00:35.000Z', jobId: 'job-1', text: '正在核对代码文件：server/orders/OrderService.java（已查阅 2 个文件）' },
  ]

  const result = summarizeRequirementProgress(events, job)
  assert.equal(result.stage, 'analyze')
  assert.equal(result.modelActivityCount, 2)
  assert.equal(result.hiddenInternalCount, 3) // 1 agent + 2 model activity
  assert.deepEqual(result.filesRead, ['src/pages/OrderList.tsx', 'server/orders/OrderService.java'])
  // Consecutive legacy workspace_read events must collapse into a single item
  assert.equal(result.items.filter(item => item.text.includes('代码工具核对源码实现')).length, 1)
  assert.equal(result.items.some(item => item.text.includes('model activity')), false)
  assert.equal(result.items.some(item => item.text.includes('旧作业噪音')), false)
  // Active milestone advanced to synthesis stage (index 2)
  assert.equal(result.milestones[0].done, true)
  assert.equal(result.milestones[1].done, true)
  assert.equal(result.milestones[2].active, true)
})
