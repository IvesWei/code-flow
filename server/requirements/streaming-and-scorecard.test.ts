import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import express from 'express'
import type { RequirementModel, StructuredPrd } from '../../shared/requirements.js'
import { computePrdScorecard } from '../../shared/prd-scorecard.js'
import { registerRequirementsRoutes } from '../http/requirements.js'
import { dualPrdFixture } from '../tests/fixtures/dual-prd.js'
import { RequirementJobStreamHub } from './job-stream.js'
import { extractPartialAnalysis, extractPartialPrd } from './partial-prd-parser.js'
import { JsonRequirementRepository } from './repository.js'
import { RequirementService } from './service.js'

test('extractPartialPrd incrementally parses fenced/partial PRD JSON and ignores preflight scope JSON', () => {
  // Preflight scope response must not falsely render as PRD
  assert.equal(extractPartialPrd('{"pages":[{"id":"B1","title":"订单页","kind":"existing"}]}'), undefined)

  // Mid-stream fenced JSON with 1 closed block, 1 writing block, and 1 writing requirement
  const chunk = '```json\n' +
    '{"prd":{"templateVersion":2,"title":"订单中心改造 PRD","summary":"聚焦审批流与批量导出。",' +
    '"blocks":[{"id":"B1","module":"订单管理","title":"订单主列表","content":"保留现有筛选项，新增审批状态列。"},' +
    '{"id":"B2","module":"审批流","title":"审批详情弹窗","content":"支持退回草稿与重新'
  const first = extractPartialPrd(chunk)
  assert.ok(first)
  assert.equal(first.title, '订单中心改造 PRD')
  assert.equal(first.summary, '聚焦审批流与批量导出。')
  assert.equal(first.blocks.length, 2)
  assert.equal(first.blocks[0].status, 'done')
  assert.equal(first.blocks[0].module, '订单管理')
  assert.equal(first.blocks[1].status, 'writing')
  assert.equal(first.blocks[1].title, '审批详情弹窗')
  assert.equal(first.blocks[1].content, '支持退回草稿与重新')

  const more = chunk + '提交。"}],"requirements":[{"id":"REQ-1","title":"批量导出订单","capability":"导出选中筛选结果","description":"最多支持导出 5000 条'
  const second = extractPartialPrd(more)
  assert.ok(second)
  assert.equal(second.blocks.length, 2)
  assert.equal(second.blocks[1].status, 'done')
  assert.equal(second.requirements.length, 1)
  assert.equal(second.requirements[0].status, 'writing')
  assert.equal(second.requirements[0].title, '批量导出订单')
  assert.equal(second.requirements[0].description, '最多支持导出 5000 条')
})

test('extractPartialAnalysis incrementally extracts anchors, evidence summaries and questions', () => {
  const partial = '{"evidence":[{"sourceId":"S1","summary":"后端 OrderService 已实现草稿校验。"}],' +
    '"sourceAnchors":[{"domain":"订单中心","route":"/orders","pageFile":"src/Orders.tsx","summary":"主列表页"}],' +
    '"questions":[{"id":"Q1","priority":"P0","text":"驳回后是否允许重新'
  const parsed = extractPartialAnalysis(partial)
  assert.ok(parsed)
  assert.equal(parsed.evidenceSummaries.length, 1)
  assert.equal(parsed.anchors.length, 1)
  assert.equal(parsed.anchors[0].route, '/orders')
  assert.equal(parsed.questions.length, 1)
  assert.equal(parsed.questions[0].priority, 'P0')
  assert.equal(parsed.questions[0].text, '驳回后是否允许重新')
})

test('computePrdScorecard detects pending items, missing numeric examples and unlinked visual requirements', () => {
  const prd: StructuredPrd = dualPrdFixture({
    title: '体检测试 PRD',
    summary: '验证零模型成本体检规则',
    blocks: [{ id: 'B1', module: '审批', title: '审批页', content: '审批操作', requirementIds: ['REQ1'], sourceIds: [] }],
    requirements: [{
      id: 'REQ1',
      title: '提交审批',
      description: '提交订单进入审批流程',
      sourceIds: [],
      acceptance: [{ id: 'ACC1', text: '提交成功' }],
    }],
  })
  // Normalize baseline specification so only our explicitly injected items are pending
  const spec = prd.requirements[0].specification!
  for (const r of spec.rules) { r.business = '提交前校验单据必填字段'; r.detail = '前后端同步非空校验'; r.validation = '双端'; r.scope = '当前功能' }
  for (const ex of spec.exceptions) { ex.condition = '网络超时'; ex.outcome = '提示用户稍后重试'; ex.dataImpact = '只读保留' }
  for (const p of spec.permissions) { p.role = '业务操作员'; p.operation = '提交审批'; p.availability = '可用'; p.scope = '当前业务数据' }
  for (const c of spec.criteria) c.example = '响应耗时 <= 500ms，返回 1 条记录'

  // Inject 待确认 field, missing numeric example, and pending permission
  spec.fields.push({
    name: '审批人', id: 'FLD-99', type: '字符串', required: '待确认', source: '用户输入', options: [],
  })
  spec.permissions[0].availability = '待确认'
  spec.criteria[0].example = '待确认具体数值'

  const attention = computePrdScorecard(prd, {
    id: 'rev-1',
    createdAt: '2026-12-17T00:00:00.000Z',
    prd,
    screens: [{ id: 'scr-1', title: '其他页', state: '默认', requirementIds: ['OTHER'], acceptanceIds: [], html: '<main/>' }],
  })
  assert.equal(attention.level, 'attention')
  assert.equal(attention.pendingCount, 2)
  assert.equal(attention.missingExampleCount, 1)
  assert.equal(attention.unlinkedVisualCount, 1)
  assert.ok(attention.score < 90)
  assert.ok(attention.issues.some(i => i.kind === 'pending-field' && i.suggestedInstruction.includes('审批人')))

  // Fix all issues -> score becomes 100 & level 'good'
  spec.fields.pop()
  spec.permissions[0].availability = '可用'
  spec.criteria[0].example = '响应耗时 <= 500ms，返回 1 条记录'
  const clean = computePrdScorecard(prd, {
    id: 'rev-1',
    createdAt: '2026-12-17T00:00:00.000Z',
    prd,
    screens: [{ id: 'scr-1', title: '审批页', state: '默认', requirementIds: ['REQ1'], acceptanceIds: ['ACC1'], html: '<main/>' }],
  })
  assert.equal(clean.level, 'good')
  assert.equal(clean.score, 100)
  assert.equal(clean.issues.length, 0)
})

test('RequirementJobStreamHub replays buffered history + latest partial snapshot respecting Last-Event-ID', () => {
  const hub = new RequirementJobStreamHub()
  hub.open(7, 'proj-1', 'job-1', 'prd')
  hub.publishProgress('job-1', '正在核对源码')
  hub.publishPrdPartial('job-1', { title: '第一稿', blocks: [], requirements: [], receivedChars: 30 })
  hub.publishPrdPartial('job-1', { title: '更新稿', blocks: [{ id: 'B1', title: '列表', status: 'done' }], requirements: [], receivedChars: 120 })

  const seen: string[] = []
  const unsub = hub.subscribe(7, 'proj-1', 'job-1', 0, event => {
    seen.push(`${event.seq}:${event.kind}`)
  })
  assert.ok(unsub)
  assert.deepEqual(seen, ['1:progress', '3:prd_partial'])

  // Wrong owner is rejected
  assert.equal(hub.subscribe(999, 'proj-1', 'job-1', 0, () => {}), undefined)

  // Replay from seq 2 only receives newer partial snapshot
  const fromSeq2: string[] = []
  const unsub2 = hub.subscribe(7, 'proj-1', 'job-1', 2, event => fromSeq2.push(`${event.seq}:${event.kind}`))
  assert.deepEqual(fromSeq2, ['3:prd_partial'])

  hub.finish('job-1', 'succeeded')
  assert.equal(seen.at(-1), '4:done')
  unsub!()
  unsub2!()
})

test('GET /api/requirements/projects/:id/jobs/:jobId/stream enforces auth/owner/origin and streams live SSE prd_partial + done', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-req-sse-http-'))
  const repo = new JsonRequirementRepository(root)
  await repo.verify()

  let releasePrd!: () => void
  const prdGate = new Promise<void>(resolve => { releasePrd = resolve })
  const prdPayload = dualPrdFixture({
    title: '流式 SSE 验证 PRD',
    summary: '实时推送增量章节内容',
    blocks: [{ id: 'B1', module: '审批', title: '审批主列表', content: '支持筛选与批量处理', requirementIds: ['REQ1'], sourceIds: [] }],
    requirements: [{
      id: 'REQ1',
      title: '批量审批订单',
      description: '勾选多条记录执行一键审批',
      sourceIds: [],
      acceptance: [{ id: 'ACC1', text: '审批成功后状态刷新为已通过' }],
    }],
  })

  const mockModel: RequirementModel = {
    async generate(stage, _project, ctx) {
      if (stage === 'analyze') {
        await ctx.onProgress('已完成需求分析')
        return { evidence: [], questions: [] }
      }
      await ctx.onProgress('正在核对代码文件：server/orders/OrderService.ts（已查阅 1 个文件）')
      ctx.onTurnReset?.()
      const serialized = JSON.stringify({ prd: prdPayload })
      const mid = Math.floor(serialized.length * 0.6)
      ctx.onDelta?.(serialized.slice(0, mid))
      await prdGate
      ctx.onDelta?.(serialized.slice(mid))
      return { prd: prdPayload }
    },
  }

  const service = new RequirementService(repo, root, {
    model: mockModel,
    availableModels: async () => [{ id: 'auto', name: 'Auto', vision: true }],
  })

  const app = express()
  app.use('/api/requirements', express.json({ limit: '4mb' }))
  let currentOwner: number | undefined = 7
  registerRequirementsRoutes(app, repo, {
    root,
    service,
    authenticate: async () => currentOwner ? { ownerId: currentOwner, token: 'tok', login: 'pm' } : undefined,
  })

  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
    const inst = app.listen(0, '127.0.0.1', () => resolve(inst))
  })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/requirements/projects`
  const origin = 'http://127.0.0.1:5174'

  try {
    const created = await service.create(7, { title: 'SSE 测试项目', description: '验证实时流式 PRD 推送', modelId: 'auto' }, 'tok')
    // Run analyze to completion first
    await service.launch(7, created.id, { expectedVersion: created.version, stage: 'analyze' }, 'tok')
    let ready = created
    for (let i = 0; i < 40; i += 1) {
      ready = await service.detail(7, created.id)
      if (ready.jobs.at(-1)?.status === 'succeeded') break
      await new Promise(r => setTimeout(r, 25))
    }
    assert.equal(ready.jobs.at(-1)?.status, 'succeeded')

    // Launch PRD job that streams partial JSON and pauses on prdGate
    const launched = await service.launch(7, created.id, { expectedVersion: ready.version, stage: 'prd' }, 'tok')
    const prdJobId = launched.jobs.at(-1)!.id
    const streamUrl = `${base}/${created.id}/jobs/${prdJobId}/stream`

    // Security checks: 401 unauthenticated, 403 bad origin, 404 other owner, 400 invalid cursor
    currentOwner = undefined
    assert.equal((await fetch(streamUrl, { headers: { Origin: origin } })).status, 401)
    currentOwner = 7
    assert.equal((await fetch(streamUrl, { headers: { Origin: 'https://evil.example' } })).status, 403)
    currentOwner = 999
    assert.equal((await fetch(streamUrl, { headers: { Origin: origin } })).status, 404)
    currentOwner = 7
    assert.equal((await fetch(`${streamUrl}?after=notanumber`, { headers: { Origin: origin } })).status, 400)

    // Subscribe to live SSE stream, release gate, and read until done closes stream
    const response = await fetch(streamUrl, { headers: { Origin: origin } })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') || '', /^text\/event-stream/)
    releasePrd()
    const bodyText = await response.text()
    assert.match(bodyText, /event: progress/)
    assert.match(bodyText, /OrderService\.ts/)
    assert.match(bodyText, /event: prd_partial/)
    assert.match(bodyText, /流式 SSE 验证 PRD/)
    assert.match(bodyText, /event: done/)
    assert.match(bodyText, /"status":"succeeded"/)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
})
