import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import express from 'express'
import type { CopilotSession, SessionConfig, SessionEvent } from '@github/copilot-sdk'
import type { UiArtboard, UiDesignNode } from '../../shared/ui-design.js'
import { registerUiDesignRoutes } from '../http/ui-design.js'
import { CopilotUiDesignModel, type UiDesignModel, type UiDesignRegionRefinementInput } from './model.js'
import { createStarterLibrary } from './presets.js'
import { applyRefinedRegionToArtboard, locateTargetRegion, UiDesignRegionConflictError } from './region.js'
import { createUiDesignRepository } from './repository.js'
import { UiDesignService, UiDesignServiceError } from './service.js'
import { UiDesignValidationError } from './validation.js'

function sampleArtboard(): UiArtboard {
  return {
    id: 'board-orders',
    name: '订单列表页',
    x: 80,
    y: 80,
    width: 1200,
    height: 780,
    devicePreset: 'desktop',
    backgroundToken: 'background',
    layout: { direction: 'vertical', gap: 16, padding: { top: 24, right: 24, bottom: 24, left: 24 } },
    children: [
      {
        id: 'header-bar',
        type: 'frame',
        name: '顶栏',
        layout: { direction: 'horizontal', gap: 12, alignItems: 'center', justifyContent: 'between' },
        style: { width: 'fill', height: 'hug', backgroundToken: 'surface' },
        children: [
          { id: 'header-title', type: 'text', name: '标题', text: '订单管理中心', style: { fontSizeToken: 'xl', fontWeight: 700 } },
        ],
      },
      {
        id: 'kpi-row',
        type: 'frame',
        name: '指标卡行',
        layout: { direction: 'horizontal', gap: 12 },
        style: { width: 'fill', height: 'hug' },
        children: [
          { id: 'kpi-1', type: 'frame', name: '今日订单', style: { width: 'fill', backgroundToken: 'surface' }, children: [{ id: 'kpi-1-t', type: 'text', name: '数值1', text: '128' }] },
          { id: 'kpi-2', type: 'frame', name: '待发货', style: { width: 'fill', backgroundToken: 'surface' }, children: [{ id: 'kpi-2-t', type: 'text', name: '数值2', text: '16' }] },
          { id: 'kpi-3', type: 'frame', name: '异常单', style: { width: 'fill', backgroundToken: 'surface' }, children: [{ id: 'kpi-3-t', type: 'text', name: '数值3', text: '2' }] },
        ],
      },
      {
        id: 'table-section',
        type: 'frame',
        name: '订单表格区',
        layout: { direction: 'vertical', gap: 8 },
        style: { width: 'fill', height: 'hug', backgroundToken: 'surface' },
        children: [
          { id: 'table-row-1', type: 'text', name: '首行数据', text: 'ORD-001 · 已完成' },
        ],
      },
    ],
  }
}

test('locateTargetRegion extracts ancestor layout, folded siblings, and enforces same-parent multi-select', () => {
  const board = sampleArtboard()

  // Single node inside kpi-row
  const single = locateTargetRegion(board, ['kpi-2'])
  assert.equal(single.parentNodeId, 'kpi-row')
  assert.equal(single.parentDepth, 1)
  assert.deepEqual(single.orderedNodeIds, ['kpi-2'])
  assert.equal(single.ancestorPath.length, 2)
  assert.equal(single.ancestorPath[0].type, 'artboard')
  assert.equal(single.ancestorPath[1].id, 'kpi-row')
  assert.equal(single.ancestorPath[1].layout?.direction, 'horizontal')
  assert.equal(single.siblings.length, 3)
  assert.equal(single.siblings[1].isTarget, true)
  assert.equal(single.siblings[0].isTarget, false)
  assert.ok(!single.nonTargetNodeIds.has('kpi-2'))
  assert.ok(!single.nonTargetNodeIds.has('kpi-2-t'))
  assert.ok(single.nonTargetNodeIds.has('kpi-1'))
  assert.ok(single.nonTargetNodeIds.has('table-section'))

  // Multi-select out-of-order siblings -> sorted into DOM sibling order
  const multi = locateTargetRegion(board, ['kpi-3', 'kpi-1'])
  assert.deepEqual(multi.orderedNodeIds, ['kpi-1', 'kpi-3'])
  assert.equal(multi.parentNodeId, 'kpi-row')

  // Cross-parent multi-select -> rejected with clear validation error
  assert.throws(
    () => locateTargetRegion(board, ['kpi-1', 'table-row-1']),
    (err: unknown) => err instanceof UiDesignValidationError && err.message.includes('同一容器下的同级节点'),
  )

  // Missing node -> TARGET_MISSING
  assert.throws(
    () => locateTargetRegion(board, ['non-existent']),
    (err: unknown) => err instanceof UiDesignRegionConflictError && err.code === 'TARGET_MISSING',
  )
})

test('applyRefinedRegionToArtboard splices single/multi targets, deduplicates IDs, tolerates unrelated edits, and detects target drift', () => {
  const board = sampleArtboard()
  const located = locateTargetRegion(board, ['kpi-2'])

  // 1. Unrelated sibling edited concurrently -> strict splice still succeeds and preserves unrelated edit byte-for-byte
  const boardWithUnrelatedEdit = structuredClone(board)
  boardWithUnrelatedEdit.children[2].children![0].text = 'ORD-001 · 人工已修改'

  const replacement: UiDesignNode = {
    id: 'ai-custom-id',
    type: 'frame',
    name: '待发货（优化）',
    style: { width: 'fill', backgroundToken: 'surfaceSubtle' },
    children: [
      // Deliberately collide with an existing non-target ID ('header-title') to verify safe deduplication
      { id: 'header-title', type: 'text', name: '新指标值', text: '16 笔 (+2)' },
    ],
  }
  const merged = applyRefinedRegionToArtboard(boardWithUnrelatedEdit, {
    targetNodeIds: located.orderedNodeIds,
    targetParentNodeId: located.parentNodeId,
    expectedFingerprint: located.targetFingerprint,
    refinedNodes: [replacement],
    conflictStrategy: 'strict',
  })

  const kpiChildren = merged.artboard.children[1].children!
  assert.equal(kpiChildren.length, 3)
  assert.equal(kpiChildren[1].id, 'kpi-2', 'Single-node replacement preserves target root ID')
  assert.equal(kpiChildren[1].name, '待发货（优化）')
  assert.notEqual(kpiChildren[1].children![0].id, 'header-title', 'Colliding descendant ID must be rewritten')
  assert.equal(merged.artboard.children[2].children![0].text, 'ORD-001 · 人工已修改', 'Untouched sibling edits must remain intact')

  // 2. Concurrent edit to TARGET node -> strict throws TARGET_MODIFIED; force-replace and insert-as-new both work
  const boardWithTargetEdit = structuredClone(board)
  boardWithTargetEdit.children[1].children![1].name = '人工修改后的待发货'

  assert.throws(
    () => applyRefinedRegionToArtboard(boardWithTargetEdit, {
      targetNodeIds: located.orderedNodeIds,
      targetParentNodeId: located.parentNodeId,
      expectedFingerprint: located.targetFingerprint,
      refinedNodes: [replacement],
      conflictStrategy: 'strict',
    }),
    (err: unknown) => err instanceof UiDesignRegionConflictError && err.code === 'TARGET_MODIFIED',
  )

  const forced = applyRefinedRegionToArtboard(boardWithTargetEdit, {
    targetNodeIds: located.orderedNodeIds,
    targetParentNodeId: located.parentNodeId,
    expectedFingerprint: located.targetFingerprint,
    refinedNodes: [replacement],
    conflictStrategy: 'force-replace',
  })
  assert.equal(forced.artboard.children[1].children![1].name, '待发货（优化）')

  const inserted = applyRefinedRegionToArtboard(boardWithTargetEdit, {
    targetNodeIds: located.orderedNodeIds,
    targetParentNodeId: located.parentNodeId,
    expectedFingerprint: located.targetFingerprint,
    refinedNodes: [replacement],
    conflictStrategy: 'insert-as-new',
  })
  assert.equal(inserted.artboard.children[1].children!.length, 4)
  assert.equal(inserted.artboard.children[1].children![1].name, '人工修改后的待发货')
  assert.equal(inserted.artboard.children[1].children![2].name, '待发货（优化）')

  // 3. Multi-select sibling slice consolidation (merge kpi-1 + kpi-2 into 1 composite card while keeping kpi-3)
  const multiLoc = locateTargetRegion(board, ['kpi-1', 'kpi-2'])
  const multiMerged = applyRefinedRegionToArtboard(board, {
    targetNodeIds: multiLoc.orderedNodeIds,
    targetParentNodeId: multiLoc.parentNodeId,
    expectedFingerprint: multiLoc.targetFingerprint,
    refinedNodes: [{
      id: 'kpi-combined',
      type: 'frame',
      name: '核心订单合并卡',
      style: { width: 'fill', backgroundToken: 'surface' },
      children: [{ id: 'kpi-combined-txt', type: 'text', name: '摘要', text: '总 128 / 待发 16' }],
    }],
  })
  assert.deepEqual(multiMerged.artboard.children[1].children!.map(n => n.id), ['kpi-combined', 'kpi-3'])
})

test('UiDesignService supports single/multi-select refine-node, iterative multi-turn follow-up, and HTTP 409 conflict codes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-ui-refine-svc-'))
  try {
    const repo = await createUiDesignRepository('json', root)
    const receivedInputs: UiDesignRegionRefinementInput[] = []
    let failNextRefine = false

    const fakeModel: UiDesignModel = {
      async generateDesign() {
        return { artboards: [sampleArtboard()], agentRunId: 'gen-1' }
      },
      async generateAssets() {
        return { candidates: [], agentRunId: 'asset-1' }
      },
      async refineDesignRegion(input: UiDesignRegionRefinementInput) {
        receivedInputs.push(structuredClone(input))
        if (failNextRefine) throw new Error('模拟第二轮优化超时')
        const turnNum = (input.refinementHistory?.length ?? 0) + 1
        const reqAsset = input.requiredAssets[0]?.ref
        return {
          agentRunId: `refine-run-${turnNum}`,
          summary: `第 ${turnNum} 轮优化完成`,
          nodes: [{
            id: input.isMultiSelect ? `merged-turn-${turnNum}` : input.targetNodes[0].id,
            type: 'frame',
            name: `优化结果第 ${turnNum} 轮`,
            layout: { direction: 'horizontal', gap: 10 },
            style: { width: 'fill', backgroundToken: 'surface' },
            children: [
              { id: `turn-${turnNum}-txt`, type: 'text', name: '文案', text: `第 ${turnNum} 轮：${input.prompt}` },
              ...(reqAsset ? [{
                id: `turn-${turnNum}-comp`,
                type: 'component-instance' as const,
                name: '必用组件实例',
                assetRef: reqAsset,
              }] : []),
            ],
          }],
        }
      },
    }

    const service = new UiDesignService(repo, root, { model: fakeModel })
    const styles = await service.listStyles(801)
    const assets = await service.listAssets(801)
    const searchComp = assets.find(a => a.kind === 'component' && a.name === '搜索输入框')!

    const doc = await service.createDocument(801, {
      title: '局部优化测试稿',
      styleId: styles[0].id,
      artboards: [sampleArtboard()],
    })

    // Turn 1: single-node refine with a required component asset
    const t1Start = await service.startDesignGeneration(801, doc.id, {
      version: doc.version,
      mode: 'refine-node',
      targetArtboardId: 'board-orders',
      targetNodeId: 'kpi-row',
      prompt: '改成 4 列指标卡并加入搜索输入框',
      requiredAssets: [{ assetId: searchComp.id, versionId: searchComp.versions[0].versionId, kind: 'component' }],
    }, 'tok')
    assert.equal(t1Start.jobs[0].strategy, 'refine-node')
    await service.waitForIdle()

    const afterT1 = await service.getDocument(801, doc.id)
    assert.equal(afterT1.candidates.length, 1)
    const c1 = afterT1.candidates[0]
    assert.equal(c1.mode, 'refine-node')
    assert.equal(c1.status, 'pending')
    assert.equal(c1.compliance.requiredSatisfied, true)
    assert.equal(c1.refinementHistory?.length, 1)

    // Turn 2 (failure case): must keep c1 pending and usable!
    failNextRefine = true
    await service.startDesignGeneration(801, doc.id, {
      version: afterT1.version,
      mode: 'refine-node',
      targetArtboardId: 'board-orders',
      baseCandidateId: c1.id,
      prompt: '把字号再放大一点',
    }, 'tok')
    await service.waitForIdle()
    const afterFailedT2 = await service.getDocument(801, doc.id)
    assert.equal(afterFailedT2.candidates.find(c => c.id === c1.id)?.status, 'pending', 'Failed follow-up must keep previous candidate intact')

    // Turn 2 (success case): receives turn 1 refinedNodes + history, supersedes c1 atomically
    failNextRefine = false
    await service.startDesignGeneration(801, doc.id, {
      version: afterFailedT2.version,
      mode: 'refine-node',
      targetArtboardId: 'board-orders',
      baseCandidateId: c1.id,
      prompt: '把主指标高亮显示',
    }, 'tok')
    await service.waitForIdle()

    const afterT2 = await service.getDocument(801, doc.id)
    const latestInput = receivedInputs.at(-1)!
    assert.equal(latestInput.targetNodes[0].name, '优化结果第 1 轮', 'Turn 2 must build on Turn 1 refinedNodes')
    assert.equal(latestInput.refinementHistory?.length, 1)

    const c2 = afterT2.candidates.find(c => c.status === 'pending')!
    assert.ok(c2)
    assert.equal(c2.parentCandidateId, c1.id)
    assert.equal(c2.refinementHistory?.length, 2)
    assert.equal(afterT2.candidates.find(c => c.id === c1.id)?.status, 'discarded', 'Turn 1 candidate superseded once Turn 2 succeeds')

    // Expose through HTTP routes and verify 409 TARGET_MODIFIED when user mutates target node before adopting
    const app = express()
    app.use('/api/ui-design', express.json({ limit: '4mb' }))
    registerUiDesignRoutes(app, repo, {
      root,
      service,
      authenticate: async () => ({ ownerId: 801, token: 'tok' }),
    })
    const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s))
    })
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

    try {
      const mutatedArtboards = structuredClone(afterT2.artboards)
      mutatedArtboards[0].children[1].name = '用户手动重命名指标行'
      const patched = await service.updateDocumentDraft(801, doc.id, {
        version: afterT2.version,
        artboards: mutatedArtboards,
      })

      // Strict resolve returns 409 with code: 'TARGET_MODIFIED'
      const conflictRes = await fetch(`${baseUrl}/api/ui-design/documents/${doc.id}/candidates/${c2.id}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5174' },
        body: JSON.stringify({ version: patched.version, action: 'adopt' }),
      })
      assert.equal(conflictRes.status, 409)
      const conflictBody = await conflictRes.json() as { code?: string; error: string }
      assert.equal(conflictBody.code, 'TARGET_MODIFIED')

      // Force-replace resolves cleanly
      const forceRes = await fetch(`${baseUrl}/api/ui-design/documents/${doc.id}/candidates/${c2.id}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5174' },
        body: JSON.stringify({ version: patched.version, action: 'adopt', conflictStrategy: 'force-replace' }),
      })
      assert.equal(forceRes.status, 200)
      const resolvedDoc = await forceRes.json() as { artboards: UiArtboard[] }
      assert.equal(resolvedDoc.artboards[0].children[1].id, 'kpi-row')
      assert.equal(resolvedDoc.artboards[0].children[1].name, '优化结果第 2 轮')
      assert.equal(resolvedDoc.artboards[0].children[0].name, '顶栏', 'Untouched header preserved')
      assert.equal(resolvedDoc.artboards[0].children[2].name, '订单表格区', 'Untouched table preserved')
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('CopilotUiDesignModel.refineDesignRegion validates JSON, repairs malformed first turn, and rejects missing required assets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-ui-refine-model-'))
  try {
    const starter = createStarterLibrary(901)
    const style = starter.styles[0]
    const searchComp = starter.assets.find(a => a.kind === 'component' && a.name === '搜索输入框')!
    const requiredRef = { assetId: searchComp.id, versionId: searchComp.versions[0].versionId, kind: 'component' as const }
    const board = sampleArtboard()
    const located = locateTargetRegion(board, ['kpi-1', 'kpi-2'])

    const makeModel = (replies: string[]) => new CopilotUiDesignModel({
      clientFactory: () => ({
        async createSession(_config: SessionConfig) {
          let handler: ((event: SessionEvent) => void) | undefined
          let turn = 0
          return {
            on(cb: (event: SessionEvent) => void) { handler = cb; return () => { handler = undefined } },
            async send() {
              const content = replies[turn++] ?? ''
              queueMicrotask(() => {
                handler?.({ type: 'assistant.message', data: { content } } as SessionEvent)
                handler?.({ type: 'session.idle', data: {} } as SessionEvent)
              })
              return 'receipt'
            },
            async abort() {},
            async disconnect() {},
          } as unknown as CopilotSession
        },
        async stop() {},
      }),
    })

    const baseInput: UiDesignRegionRefinementInput = {
      resourceId: 'doc-refine-1',
      revision: 1,
      modelId: 'auto',
      prompt: '把两张指标卡合并为一个带搜索的摘要区块',
      artboard: { id: board.id, name: board.name, width: board.width, height: board.height, devicePreset: board.devicePreset, backgroundToken: board.backgroundToken },
      ancestorPath: located.ancestorPath,
      siblings: located.siblings,
      targetNodes: located.targetNodes,
      isMultiSelect: true,
      parentDepth: located.parentDepth,
      nonTargetNodeCount: located.nonTargetNodeCount,
      nonTargetNodeIds: [...located.nonTargetNodeIds],
      remainingNodeBudget: located.remainingNodeBudget,
      remainingDepthBudget: located.remainingDepthBudget,
      style,
      styleVersion: style.versions[0],
      requiredAssets: [{ ref: requiredRef, asset: searchComp }],
      referenceAssets: [],
      catalog: starter.assets,
    }

    const validReply = JSON.stringify({
      summary: '合并两张指标卡并加入搜索输入框',
      nodes: [{
        id: 'header-title', // colliding ID should be deduplicated automatically
        type: 'frame',
        name: '订单摘要与查询',
        layout: { direction: 'horizontal', gap: 12 },
        style: { width: 'fill', backgroundToken: 'surface' },
        children: [{
          id: 'refined-search',
          type: 'component-instance',
          name: '搜索输入框',
          assetRef: requiredRef,
        }],
      }],
    })

    // First turn malformed, second turn valid -> auto-repairs cleanly
    const repaired = makeModel(['{bad json', validReply])
    const output = await repaired.refineDesignRegion(baseInput, { token: 'tok', root, signal: new AbortController().signal })
    assert.equal(output.nodes.length, 1)
    assert.equal(output.summary, '合并两张指标卡并加入搜索输入框')
    assert.notEqual(output.nodes[0].id, 'header-title', 'Model output ID colliding with non-target artboard ID must be rewritten')

    // Missing required asset fails with clear error
    const missingAsset = makeModel([
      JSON.stringify({ nodes: [{ id: 'plain-1', type: 'text', name: '纯文本', text: '无组件' }] }),
      JSON.stringify({ nodes: [{ id: 'plain-1', type: 'text', name: '纯文本', text: '无组件' }] }),
    ])
    await assert.rejects(
      missingAsset.refineDesignRegion(baseInput, { token: 'tok', root, signal: new AbortController().signal }),
      /局部优化未完整使用必用资产/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('UiDesignService rejects invalid cross-parent multi-select refine-node request with 400', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-ui-refine-err-'))
  try {
    const repo = await createUiDesignRepository('json', root)
    const service = new UiDesignService(repo, root)
    const styles = await service.listStyles(902)
    const doc = await service.createDocument(902, { title: '校验测试', styleId: styles[0].id, artboards: [sampleArtboard()] })
    await assert.rejects(
      service.startDesignGeneration(902, doc.id, {
        version: doc.version,
        mode: 'refine-node',
        targetArtboardId: 'board-orders',
        targetNodeIds: ['kpi-1', 'table-row-1'],
        prompt: '合并优化',
      }, 'tok'),
      (err: unknown) => err instanceof UiDesignValidationError && err.message.includes('同一容器下的同级节点'),
    )
    await assert.rejects(
      service.startDesignGeneration(902, doc.id, {
        version: doc.version,
        mode: 'refine-node',
        targetArtboardId: 'board-orders',
        targetNodeId: 'missing-id',
        prompt: '优化',
      }, 'tok'),
      (err: unknown) => err instanceof UiDesignServiceError && err.statusCode === 404,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
