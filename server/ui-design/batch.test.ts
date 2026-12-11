import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { CopilotSession, SessionConfig, SessionEvent } from '@github/copilot-sdk'
import type { UiArtboard } from '../../shared/ui-design.js'
import { hasRepetitionLoop, SessionProgressWaiter, SessionStreamGuardError } from '../execution/session-progress.js'
import { CopilotUiDesignModel, type UiDesignGenerationInput, type UiDesignModel, type UiDesignPlanInput } from './model.js'
import { buildFallbackScreenPlan, materializePlannedSlots, shouldUseMultiPageBatch } from './planner.js'
import { createStarterLibrary } from './presets.js'
import { createUiDesignRepository } from './repository.js'
import { UiDesignService, UiDesignServiceError } from './service.js'

function sampleArtboard(name: string, id = 'board-sample', requiredRef?: { assetId: string; versionId: string }): UiArtboard {
  return {
    id,
    name,
    x: 80,
    y: 80,
    width: 1200,
    height: 780,
    devicePreset: 'desktop',
    backgroundToken: 'background',
    layout: { direction: 'vertical', gap: 16, padding: { top: 24, right: 24, bottom: 24, left: 24 } },
    children: [
      { id: `${id}-title`, type: 'text', name: '标题', text: name, style: { fontSizeToken: 'xl', fontWeight: 700, textToken: 'ink' } },
      ...(requiredRef ? [{
        id: `${id}-comp`,
        type: 'component-instance' as const,
        name: '必用组件',
        assetRef: { assetId: requiredRef.assetId, versionId: requiredRef.versionId, kind: 'component' as const },
        variant: 'default',
        propOverrides: { placeholder: '搜索' },
      }] : []),
    ],
  }
}

test('shouldUseMultiPageBatch automatically distinguishes single-screen vs multi-page/multi-state requests', () => {
  // Exact real-world prompt from the 128K incident
  const incident = shouldUseMultiPageBatch(
    '生成运营后台订单列表页，包含顶部汇总指标卡、搜索筛选工具栏、状态标签与列表区域，并同时给出空态提示设计。',
    'new-artboard',
  )
  assert.equal(incident.multiPage, true)
  assert.ok(incident.estimatedCount >= 2)

  assert.equal(shouldUseMultiPageBatch('设计登录、注册、找回密码三个页面', 'new-artboard').multiPage, true)
  assert.equal(shouldUseMultiPageBatch('生成订单列表页和订单详情页', 'new-artboard').multiPage, true)
  assert.equal(shouldUseMultiPageBatch('Create 3 screens for onboarding flow', 'new-artboard').multiPage, true)

  // Single screen prompts stay on fast path
  assert.equal(shouldUseMultiPageBatch('生成运营后台订单列表页，包含顶部指标卡和表格', 'new-artboard').multiPage, false)
  assert.equal(shouldUseMultiPageBatch('生成 390px 移动端数据概览画板', 'new-artboard').multiPage, false)

  // Regenerating a specific target artboard never splits
  assert.equal(shouldUseMultiPageBatch('生成列表页和详情页并给出空态', 'regenerate-artboard').multiPage, false)
})

test('SessionProgressWaiter stream circuit breakers abort runaway output, repetition loops, extra turns, and total timeout', async () => {
  // 1. Output char limit
  let handler: ((e: SessionEvent) => void) | undefined
  const fakeSession = {
    on(cb: (e: SessionEvent) => void) { handler = cb; return () => { handler = undefined } },
    async send() {
      queueMicrotask(() => {
        handler?.({ type: 'assistant.turn_start', data: { turnId: '0' } } as SessionEvent)
        handler?.({ type: 'assistant.message_delta', data: { deltaContent: 'x'.repeat(500) } } as SessionEvent)
        handler?.({ type: 'assistant.message_delta', data: { deltaContent: 'x'.repeat(600) } } as SessionEvent)
      })
      return 'id'
    },
  }
  const waiter = new SessionProgressWaiter(fakeSession)
  await assert.rejects(
    waiter.send({ prompt: 'test' }, 30_000, undefined, { maxOutputChars: 800, maxTurns: 1 }),
    (err: unknown) => err instanceof SessionStreamGuardError && err.code === 'OUTPUT_LIMIT',
  )

  // 2. Extra turn limit (prevents silent turn 1 continuation after truncation)
  const turnSession = {
    on(cb: (e: SessionEvent) => void) { handler = cb; return () => { handler = undefined } },
    async send() {
      queueMicrotask(() => {
        handler?.({ type: 'assistant.turn_start', data: { turnId: '0' } } as SessionEvent)
        handler?.({ type: 'assistant.turn_end', data: { turnId: '0' } } as SessionEvent)
        handler?.({ type: 'assistant.turn_start', data: { turnId: '1' } } as SessionEvent)
      })
      return 'id'
    },
  }
  await assert.rejects(
    new SessionProgressWaiter(turnSession).send({ prompt: 'test' }, 30_000, undefined, { maxTurns: 1 }),
    (err: unknown) => err instanceof SessionStreamGuardError && err.code === 'TURN_LIMIT',
  )

  // 3. Repetition loop detector
  const chunk = '{"id":"row-1","type":"text","text":"repeat-entry-payload-data"},'
  assert.equal(hasRepetitionLoop(chunk.repeat(40)), true)
  assert.equal(hasRepetitionLoop('{"artboards":[{"id":"b1","name":"Normal Page","children":[]}]}'), false)

  // 4. Total wall-clock timeout even if deltas arrive
  const slowSession = {
    on(cb: (e: SessionEvent) => void) { handler = cb; return () => { handler = undefined } },
    async send() { return 'id' },
  }
  await assert.rejects(
    new SessionProgressWaiter(slowSession).send({ prompt: 'test' }, 30_000, undefined, { maxTotalMs: 40 }),
    (err: unknown) => err instanceof SessionStreamGuardError && err.code === 'TOTAL_TIMEOUT',
  )
})

test('CopilotUiDesignModel aborts underlying session immediately on stream guard failure without wasting a repair turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-ui-design-guard-'))
  try {
    const starter = createStarterLibrary(404)
    const style = starter.styles[0]
    let sends = 0
    let aborts = 0
    const model = new CopilotUiDesignModel({
      clientFactory: () => ({
        async createSession(_config: SessionConfig) {
          let handler: ((e: SessionEvent) => void) | undefined
          return {
            on(cb: (e: SessionEvent) => void) { handler = cb; return () => { handler = undefined } },
            async send() {
              sends++
              queueMicrotask(() => {
                handler?.({ type: 'assistant.turn_start', data: { turnId: '0' } } as SessionEvent)
                handler?.({ type: 'assistant.turn_end', data: { turnId: '0' } } as SessionEvent)
                handler?.({ type: 'assistant.turn_start', data: { turnId: '1' } } as SessionEvent)
              })
              return 'receipt'
            },
            async abort() { aborts++ },
            async disconnect() {},
          } as unknown as CopilotSession
        },
        async stop() {},
      }),
    })

    await assert.rejects(
      model.generateDesign({
        resourceId: 'doc-guard',
        revision: 1,
        modelId: 'auto',
        prompt: '生成订单列表页',
        mode: 'new-artboard',
        nextArtboardX: 80,
        nextArtboardY: 80,
        singleArtboard: true,
        style,
        styleVersion: style.versions[0],
        requiredAssets: [],
        referenceAssets: [],
        catalog: starter.assets,
      }, { token: 'tok', root, signal: new AbortController().signal }),
      /单回合内完成输出/,
    )
    assert.equal(sends, 1, 'Must not waste a second repair turn after circuit-breaker abort')
    assert.ok(aborts >= 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('multi-page batch generation runs parallel sessions, streams completed artboards progressively, preserves partial results, and supports per-slot retry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-ui-design-batch-'))
  try {
    const repo = await createUiDesignRepository('json', root)
    let activeCalls = 0
    let maxConcurrency = 0
    const gates = new Map<string, { promise: Promise<void>; release: () => void }>()
    for (const slotId of ['slot-1', 'slot-2', 'slot-3']) {
      let release!: () => void
      const promise = new Promise<void>(resolve => { release = resolve })
      gates.set(slotId, { promise, release })
    }
    let failSlot3Once = true
    const capturedSharedLayouts: string[] = []
    const capturedResourceIds: string[] = []

    const fakeModel: UiDesignModel = {
      async planDesignScreens(input: UiDesignPlanInput) {
        return {
          agentRunId: 'run-plan-1',
          sharedLayout: '统一 56px 顶部导航栏与品牌蓝主按钮',
          screens: [
            { name: '订单列表页（默认态）', description: '含指标卡与搜索栏', devicePreset: 'desktop', requiredAssetIds: input.requiredAssets.map(r => r.ref.assetId) },
            { name: '订单列表页（空态）', description: '空态引导视图', devicePreset: 'desktop', requiredAssetIds: [] },
            { name: '订单详情抽屉页', description: '展示订单明细', devicePreset: 'desktop', requiredAssetIds: [] },
          ],
        }
      },
      async generateDesign(input: UiDesignGenerationInput) {
        activeCalls++
        maxConcurrency = Math.max(maxConcurrency, activeCalls)
        capturedResourceIds.push(input.resourceId)
        if (input.screenPlan?.sharedLayout) capturedSharedLayouts.push(input.screenPlan.sharedLayout)
        try {
          const slotId = input.screenPlan?.slotId ?? 'single'
          if (slotId !== 'slot-3' || failSlot3Once) {
            await gates.get(slotId)?.promise
          }
          if (slotId === 'slot-3' && failSlot3Once) {
            failSlot3Once = false
            throw new Error('模拟第 3 页生成熔断失败')
          }
          const req = input.requiredAssets[0]?.ref
          return {
            artboards: [sampleArtboard(input.screenPlan?.name ?? '页面', `art-${slotId}`, req)],
            agentRunId: `run-${slotId}`,
          }
        } finally {
          activeCalls--
        }
      },
      async generateAssets() {
        return { candidates: [], agentRunId: 'unused' }
      },
    }

    const service = new UiDesignService(repo, root, { model: fakeModel, batchConcurrency: 3 })
    const styles = await service.listStyles(505)
    const assets = await service.listAssets(505)
    const searchComp = assets.find(a => a.kind === 'component' && a.name === '搜索输入框')!
    const doc = await service.createDocument(505, { title: '订单多页改版', styleId: styles[0].id })

    // Trigger multi-page generation with natural Chinese prompt (no user toggle needed)
    const queued = await service.startDesignGeneration(505, doc.id, {
      version: doc.version,
      prompt: '生成运营后台订单列表页、订单详情页，并同时给出空态提示设计。',
      styleId: styles[0].id,
      styleVersionId: styles[0].versions[0].versionId,
      requiredAssets: [{ assetId: searchComp.id, versionId: searchComp.versions[0].versionId, kind: 'component' }],
    }, 'tok')
    assert.equal(queued.jobs[0].strategy, 'multi-batch')

    // Wait briefly until all 3 parallel workers are running
    for (let i = 0; i < 40 && maxConcurrency < 3; i++) {
      await new Promise(resolve => setTimeout(resolve, 15))
    }
    assert.equal(maxConcurrency, 3, 'All 3 screen sessions must execute in parallel')
    assert.equal(new Set(capturedResourceIds).size, 3, 'Each parallel slot must use a distinct agent resource key')

    // Release slot-2 FIRST (out of order) to verify progressive writeback while slot-1 & slot-3 are still running
    gates.get('slot-2')!.release()
    let midDoc = await service.getDocument(505, doc.id)
    for (let i = 0; i < 40 && (midDoc.candidates[0]?.artboards.length ?? 0) < 1; i++) {
      await new Promise(resolve => setTimeout(resolve, 15))
      midDoc = await service.getDocument(505, doc.id)
    }
    assert.equal(midDoc.candidates[0].inProgress, true)
    assert.equal(midDoc.candidates[0].artboards.length, 1)
    assert.equal(midDoc.candidates[0].artboards[0].name, '订单列表页（空态）')
    assert.equal(midDoc.jobs[0].slots?.find(s => s.slotId === 'slot-2')?.status, 'completed')

    // Adopting while batch is still in progress must be rejected with 409
    await assert.rejects(
      service.resolveCandidate(505, doc.id, midDoc.candidates[0].id, { version: midDoc.version, action: 'adopt' }),
      (e: unknown) => e instanceof UiDesignServiceError && e.statusCode === 409,
    )

    // Release slot-1 (succeeds) and slot-3 (fails once)
    gates.get('slot-1')!.release()
    gates.get('slot-3')!.release()
    await service.waitForIdle()

    const afterBatch = await service.getDocument(505, doc.id)
    const job = afterBatch.jobs[0]
    const cand = afterBatch.candidates[0]
    assert.equal(job.status, 'completed', 'Job completes with partial results when >=1 slot succeeds')
    assert.equal(cand.inProgress, false)
    assert.equal(cand.artboards.length, 2)
    // Artboards must be sorted by planned slot order (slot-1 before slot-2) and positioned at non-overlapping x coordinates
    assert.equal(cand.artboards[0].name, '订单列表页（默认态）')
    assert.equal(cand.artboards[1].name, '订单列表页（空态）')
    assert.ok(cand.artboards[1].x > cand.artboards[0].x + cand.artboards[0].width)
    assert.equal(cand.compliance.requiredSatisfied, true, 'Aggregate compliance across batch must recognize slot-1 required asset')
    assert.equal(job.slots?.find(s => s.slotId === 'slot-3')?.status, 'failed')
    assert.ok(capturedSharedLayouts.every(s => s.includes('顶部导航栏')))

    // Retry ONLY failed slot-3 and verify it merges cleanly into the existing candidate
    const retrying = await service.retryDocumentJobSlot(505, doc.id, job.id, 'slot-3', 'tok')
    assert.equal(retrying.jobs[0].status, 'running')
    await service.waitForIdle()

    const afterRetry = await service.getDocument(505, doc.id)
    assert.equal(afterRetry.jobs[0].status, 'completed')
    assert.equal(afterRetry.jobs[0].error, undefined)
    assert.equal(afterRetry.jobs[0].slots?.every(s => s.status === 'completed'), true)
    assert.equal(afterRetry.candidates[0].artboards.length, 3)
    assert.equal(afterRetry.candidates[0].artboards[2].name, '订单详情抽屉页')

    // Finally adopt all 3 artboards onto the document
    const adopted = await service.resolveCandidate(505, doc.id, afterRetry.candidates[0].id, {
      version: afterRetry.version,
      action: 'adopt',
    })
    assert.equal(adopted.artboards.length, 4) // 1 blank initial + 3 adopted
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('fallback planner and slot materialization preserve non-overlapping coordinates and required asset assignment', () => {
  const reqs = [
    { assetId: 'asset-a', versionId: 'v1', kind: 'component' as const },
    { assetId: 'asset-b', versionId: 'v1', kind: 'icon' as const },
  ]
  const fallback = buildFallbackScreenPlan('生成订单列表页，并同时给出空态提示设计', 2, reqs)
  assert.ok(fallback.screens.length >= 2)
  const slots = materializePlannedSlots(
    fallback.screens.map(s => ({ ...s, requiredAssetIds: [] })), // simulate planner omitting assets
    1360,
    80,
    reqs,
    6,
  )
  assert.equal(slots[0].x, 1360)
  assert.equal(slots[1].x, 1360 + slots[0].width + 80)
  // Unassigned required assets must be deterministically assigned to slot-1
  assert.deepEqual(slots[0].requiredAssetIds?.sort(), ['asset-a', 'asset-b'])
})
