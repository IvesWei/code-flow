import assert from 'node:assert/strict'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { CopilotSession, SessionConfig, SessionEvent } from '@github/copilot-sdk'
import type { UiArtboard, UiStyleDetectionResult } from '../../shared/ui-design.js'
import {
  autoFixStyleContrast,
  diffStyleVersionDraft,
  evaluateStyleContrast,
  pickReadableForeground,
} from '../../shared/ui-style-contrast.js'
import {
  CopilotUiDesignModel,
  normalizeShadowCss,
  parseStyleDetectionResponse,
  type UiAssetGenerationInput,
  type UiDesignGenerationInput,
  type UiDesignModel,
  type UiStyleDetectionInput,
} from './model.js'
import { createStarterLibrary } from './presets.js'
import { createUiDesignRepository, JsonUiDesignRepository, UiDesignConflictError } from './repository.js'
import { UiDesignService, UiDesignServiceError } from './service.js'
import { UiDesignValidationError, validateSafeSvg } from './validation.js'

function mockArtboard(requiredAssetId?: string, requiredVersionId?: string): UiArtboard {
  return {
    id: 'board-ai-1',
    name: '订单列表页',
    description: 'AI 生成的订单管理界面',
    x: 80,
    y: 80,
    width: 1200,
    height: 760,
    devicePreset: 'desktop',
    backgroundToken: 'background',
    layout: { direction: 'vertical', gap: 16, padding: { top: 24, right: 24, bottom: 24, left: 24 } },
    children: [
      {
        id: 'ai-header',
        type: 'frame',
        name: '顶栏',
        layout: { direction: 'horizontal', gap: 12, alignItems: 'center', justifyContent: 'between' },
        style: { width: 'fill', height: 'hug', backgroundToken: 'surface', borderToken: 'border', borderWidth: 1, radiusToken: 'md' },
        children: [
          { id: 'ai-title', type: 'text', name: '标题', text: '订单列表', style: { fontSizeToken: 'xl', fontWeight: 700, textToken: 'ink' } },
          ...(requiredAssetId && requiredVersionId ? [{
            id: 'ai-req-comp',
            type: 'component-instance' as const,
            name: '搜索输入框实例',
            assetRef: { assetId: requiredAssetId, versionId: requiredVersionId, kind: 'component' as const },
            variant: 'default',
            propOverrides: { placeholder: '按订单号筛选' },
          }] : []),
        ],
      },
    ],
  }
}

test('validateSafeSvg sanitizes valid vector icons and rejects unsafe elements, attributes and external urls', () => {
  const safe = validateSafeSvg('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="12" cy="12" r="8"/><path d="M9 12l2 2 4-4"/></svg>')
  assert.match(safe, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 24 24"/)
  assert.throws(() => validateSafeSvg('<svg viewBox="0 0 24 24"><script>alert(1)</script></svg>'), UiDesignValidationError)
  assert.throws(() => validateSafeSvg('<svg viewBox="0 0 24 24" onload="alert(1)"><rect width="10" height="10"/></svg>'), UiDesignValidationError)
  assert.throws(() => validateSafeSvg('<svg viewBox="0 0 24 24"><foreignObject><div>html</div></foreignObject></svg>'), UiDesignValidationError)
  assert.throws(() => validateSafeSvg('<svg viewBox="0 0 24 24"><path fill="url(https://evil.test/x.svg#a)" d="M0 0h10"/></svg>'), UiDesignValidationError)
})

test('style and asset version publishing is immutable and does not mutate existing documents or snapshots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-ui-design-imm-'))
  try {
    const repo = await createUiDesignRepository('json', root)
    const service = new UiDesignService(repo, root)
    const styles = await service.listStyles(101)
    const assets = await service.listAssets(101)
    const opsStyle = styles[0]
    const v1StyleId = opsStyle.versions[0].versionId
    const searchComp = assets.find(a => a.kind === 'component' && a.name === '搜索输入框')!
    const v1AssetId = searchComp.versions[0].versionId

    const doc = await service.createDocument(101, {
      title: '订单工作台',
      styleId: opsStyle.id,
      styleVersionId: v1StyleId,
      artboards: [mockArtboard(searchComp.id, v1AssetId)],
    })
    const withSnap = await service.createSnapshot(101, doc.id, { version: doc.version, label: 'v1 冻结版' })

    // Publish v2 of the style with a brand-new primary color
    const updatedStyle = await service.publishStyleVersion(101, opsStyle.id, {
      version: opsStyle.version,
      summary: 'v2 换色升级',
      tokens: { ...opsStyle.versions[0].tokens, colors: { ...opsStyle.versions[0].tokens.colors, primary: '#991b1b' } },
    })
    assert.equal(updatedStyle.versions.length, 2)
    assert.equal(updatedStyle.versions[0].tokens.colors.primary, opsStyle.versions[0].tokens.colors.primary)
    assert.equal(updatedStyle.versions[1].tokens.colors.primary, '#991b1b')

    // Publish v2 of the component asset
    const updatedAsset = await service.publishAssetVersion(101, searchComp.id, {
      version: searchComp.version,
      notes: 'v2 组件升级',
      tags: ['input', 'search', 'v2'],
    })
    assert.equal(updatedAsset.versions.length, 2)

    // Verify existing document and snapshot still pin v1 style & v1 asset!
    const reloaded = await service.getDocument(101, doc.id)
    assert.equal(reloaded.styleRef.styleVersionId, v1StyleId)
    assert.equal(reloaded.snapshots[0].styleRef.styleVersionId, v1StyleId)
    const exported = await service.exportPackage(101, doc.id, withSnap.snapshots[0].snapshotId)
    assert.equal(exported.style.version.versionNumber, 1)
    assert.equal(exported.style.version.tokens.colors.primary, opsStyle.versions[0].tokens.colors.primary)
    assert.equal(exported.assets[0].version.versionNumber, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('AI generation preserves concurrent draft edits as an independent candidate, validates required assets and enforces style compatibility', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-ui-design-gen-'))
  try {
    const repo = await createUiDesignRepository('json', root)
    let releaseModel!: () => void
    const gate = new Promise<void>(resolve => { releaseModel = resolve })

    const fakeModel: UiDesignModel = {
      async generateDesign(input: UiDesignGenerationInput) {
        await gate
        const req = input.requiredAssets[0]?.ref
        return { artboards: [mockArtboard(req?.assetId, req?.versionId)], agentRunId: 'run-design-1' }
      },
      async generateAssets(_input: UiAssetGenerationInput) {
        return {
          agentRunId: 'run-asset-1',
          candidates: [{
            name: '订单图标候选',
            description: 'AI 设计的线性订单图标',
            tags: ['order', 'icon'],
            svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 9h8M8 13h6"/></svg>',
          }],
        }
      },
    }

    const service = new UiDesignService(repo, root, { model: fakeModel })
    const styles = await service.listStyles(202)
    const assets = await service.listAssets(202)
    const styleA = styles[0]
    const styleB = styles[1]
    const searchComp = assets.find(a => a.kind === 'component' && a.name === '搜索输入框')!

    // Create an asset restricted ONLY to styleB to test style incompatibility rejection
    const styleBOnlyIcon = await service.createAsset(202, {
      name: '仅消费端可用图标',
      kind: 'icon',
      compatibleStyleIds: [styleB.id],
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>',
    })

    const doc = await service.createDocument(202, { title: '订单中心', styleId: styleA.id })

    // Pre-flight incompatibility check: must reject clearly without silent substitution
    await assert.rejects(
      service.startDesignGeneration(202, doc.id, {
        version: doc.version,
        prompt: '订单列表',
        styleId: styleA.id,
        styleVersionId: styleA.versions[0].versionId,
        requiredAssets: [{ assetId: styleBOnlyIcon.id, versionId: styleBOnlyIcon.versions[0].versionId, kind: 'icon' }],
      }, 'tok'),
      (error: unknown) => error instanceof UiDesignServiceError && error.statusCode === 400 && error.message.includes('不兼容'),
    )

    // Start valid generation referencing required component
    const started = await service.startDesignGeneration(202, doc.id, {
      version: doc.version,
      prompt: '生成订单列表页',
      styleId: styleA.id,
      styleVersionId: styleA.versions[0].versionId,
      requiredAssets: [{ assetId: searchComp.id, versionId: searchComp.versions[0].versionId, kind: 'component' }],
    }, 'tok')
    assert.equal(started.jobs[0].status, 'running')

    // User edits the draft while AI is still running!
    const edited = await service.updateDocumentDraft(202, doc.id, {
      version: started.version,
      title: '订单中心（人工修订中）',
    })
    assert.equal(edited.title, '订单中心（人工修订中）')

    // Release AI generation and await completion
    releaseModel()
    await service.waitForIdle()

    const afterGen = await service.getDocument(202, doc.id)
    assert.equal(afterGen.title, '订单中心（人工修订中）', 'AI must not overwrite active draft edits')
    assert.equal(afterGen.artboards.length, 1, 'Original artboard count unchanged until user explicitly adopts')
    assert.equal(afterGen.candidates.length, 1)
    assert.equal(afterGen.candidates[0].status, 'pending')
    assert.equal(afterGen.candidates[0].compliance.requiredSatisfied, true)
    assert.equal(afterGen.candidates[0].compliance.usedAssets[0].assetId, searchComp.id)

    // Explicitly adopt candidate
    const adopted = await service.resolveCandidate(202, doc.id, afterGen.candidates[0].id, {
      version: afterGen.version,
      action: 'adopt',
    })
    assert.equal(adopted.artboards.length, 2)
    assert.equal(adopted.candidates[0].status, 'adopted')

    // AI asset candidate generation requires explicit approval before entering Asset Library
    const beforeCount = (await service.listAssets(202)).length
    await service.generateAssetCandidates(202, {
      kind: 'icon',
      count: 1,
      prompt: '生成订单图标',
      styleId: styleA.id,
      styleVersionId: styleA.versions[0].versionId,
    }, 'tok')
    await service.waitForIdle()
    assert.equal((await service.listAssets(202)).length, beforeCount, 'Unapproved candidates must not auto-enter asset library')
    const { candidates } = await service.listAssetCandidates(202)
    assert.equal(candidates.length, 1)
    const review = await service.reviewAssetCandidate(202, candidates[0].id, { version: candidates[0].version, action: 'approve' })
    assert.equal(review.candidate.status, 'approved')
    assert.ok(review.asset)
    assert.equal(review.asset!.versions[0].source, 'ai-approved')
    assert.equal((await service.listAssets(202)).length, beforeCount + 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('owner isolation, CAS conflict detection, and startup recovery of interrupted jobs work correctly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-ui-design-iso-'))
  try {
    const repo = new JsonUiDesignRepository(root)
    await repo.verify()
    const service = new UiDesignService(repo, root)

    const docA = await service.createDocument(1001, { title: '用户 A 的设计稿' })
    const stylesA = await service.listStyles(1001)
    const assetsA = await service.listAssets(1001)

    // Owner B cannot read or mutate Owner A's records
    await assert.rejects(service.getDocument(2002, docA.id), { statusCode: 404 })
    await assert.rejects(service.getStyle(2002, stylesA[0].id), { statusCode: 404 })
    await assert.rejects(service.getAsset(2002, assetsA[0].id), { statusCode: 404 })

    // CAS conflict rejects stale version writes
    const v2 = await service.updateDocumentDraft(1001, docA.id, { version: docA.version, title: 'v2 标题' })
    await assert.rejects(
      service.updateDocumentDraft(1001, docA.id, { version: docA.version, title: '过期写入' }),
      UiDesignConflictError,
    )
    assert.equal((await service.getDocument(1001, docA.id)).title, v2.title)

    // Simulate a running job left over before server crash, then call recover()
    const withRunningJob = {
      ...v2,
      version: v2.version + 1,
      jobs: [{
        id: '11111111-1111-4111-8111-111111111111',
        ownerId: 1001,
        kind: 'generate-design' as const,
        documentId: v2.id,
        modelId: 'auto',
        prompt: 'test',
        styleRef: v2.styleRef,
        requiredAssets: [],
        referenceAssets: [],
        status: 'running' as const,
        startedAt: new Date().toISOString(),
      }],
    }
    await repo.replaceDocument(withRunningJob, v2.version)
    await repo.recover()
    const recovered = await service.getDocument(1001, docA.id)
    assert.equal(recovered.jobs[0].status, 'interrupted')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('CopilotUiDesignModel enforces zero-tool ui-design role, repairs invalid first turn, and rejects missing required assets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-ui-design-model-'))
  try {
    const starter = createStarterLibrary(303)
    const style = starter.styles[0]
    const searchComp = starter.assets.find(a => a.kind === 'component' && a.name === '搜索输入框')!
    const requiredRef = { assetId: searchComp.id, versionId: searchComp.versions[0].versionId, kind: 'component' as const }

    const capturedConfigs: SessionConfig[] = []
    const makeModel = (replies: string[]) => new CopilotUiDesignModel({
      clientFactory: () => ({
        async createSession(config: SessionConfig) {
          capturedConfigs.push(config)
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

    // First turn returns malformed JSON; second turn returns valid artboard referencing the required component
    const repaired = makeModel([
      'not valid json',
      JSON.stringify({ artboards: [mockArtboard(requiredRef.assetId, requiredRef.versionId)] }),
    ])
    const output = await repaired.generateDesign({
      resourceId: 'doc-1',
      revision: 1,
      modelId: 'auto',
      prompt: '生成订单列表页',
      mode: 'new-artboard',
      nextArtboardX: 80,
      nextArtboardY: 80,
      style,
      styleVersion: style.versions[0],
      requiredAssets: [{ ref: requiredRef, asset: searchComp }],
      referenceAssets: [],
      catalog: starter.assets,
    }, { token: 'tok', root, signal: new AbortController().signal })

    assert.equal(output.artboards.length, 1)
    assert.ok(output.agentRunId)
    assert.deepEqual(capturedConfigs[0].availableTools, [])
    assert.equal((await capturedConfigs[0].onPermissionRequest!({ kind: 'shell', fullCommandText: 'ls' }, { sessionId: 's' })).kind, 'reject')

    // Missing required asset on both turns must fail with clear validation error
    const missingRequired = makeModel([
      JSON.stringify({ artboards: [mockArtboard()] }),
      JSON.stringify({ artboards: [mockArtboard()] }),
    ])
    await assert.rejects(
      missingRequired.generateDesign({
        resourceId: 'doc-2',
        revision: 1,
        modelId: 'auto',
        prompt: '生成订单列表页',
        mode: 'new-artboard',
        nextArtboardX: 80,
        nextArtboardY: 80,
        style,
        styleVersion: style.versions[0],
        requiredAssets: [{ ref: requiredRef, asset: searchComp }],
        referenceAssets: [],
        catalog: starter.assets,
      }, { token: 'tok', root, signal: new AbortController().signal }),
      /未完整使用必用资产/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('screenshot style detection normalizes shadows/fonts, evaluates & fixes WCAG contrast, computes diffs, and cleans up temp images', async () => {
  const samplePng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  )

  // 1. Shadow normalizer converts CSS4 rgb slash notation & unitless zeros into strict validation format
  assert.equal(normalizeShadowCss('0 2px 8px rgb(15 23 42 / 0.12)', 'none'), '0px 2px 8px rgba(15, 23, 42, 0.12)')
  assert.equal(normalizeShadowCss('0 1px 2px rgb(0 0 0 / 8%)', 'none'), '0px 1px 2px rgba(0, 0, 0, 0.08)')
  assert.equal(normalizeShadowCss('none', '0px 1px 2px rgba(0, 0, 0, 0.08)'), 'none')

  // 2. Response parser normalizes short hex, font stack, headingWeight, and evaluates contrast
  const rawDetectionJson = JSON.stringify({
    draft: {
      name: '暗夜霓虹工作台',
      description: '适用于高信息密度监控与分析后台',
      summary: '初始版本 v1：从暗黑工作台截图检测',
      rules: ['使用 1px 低对比度边框替代厚重投影', '深色画布上主按钮使用高亮度青色'],
      forbiddenRules: ['禁止纯黑底配低对比度深灰正文'],
      tokens: {
        colors: {
          primary: '#38bdf8',
          secondary: '#94a3b8',
          accent: '#a78bfa',
          background: '#0b1220',
          surface: '#111827',
          surfaceSubtle: '#1e293b',
          ink: '#475569', // intentionally low contrast against #111827 to verify WCAG check + auto-fix
          muted: '#334155',
          border: '#1f2937',
          success: '#22c55e',
          warning: '#f59e0b',
          danger: '#ef4444',
        },
        typography: {
          fontFamily: '"Inter", "Noto Sans SC", sans-serif;',
          headingFont: '"Inter", sans-serif',
          baseSize: 14,
          scale: { xs: 11, sm: 12, md: 14, lg: 16, xl: 20, xxl: 26 },
          lineHeight: 1.5,
          headingWeight: 800,
        },
        spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 },
        radius: { sm: 4, md: 8, lg: 12, pill: 999 },
        shadow: {
          sm: '0 1px 3px rgb(0 0 0 / 0.35)',
          md: '0 10px 24px rgb(0 0 0 / 0.45)',
        },
      },
    },
    analysis: {
      themeMode: 'dark',
      density: 'compact',
      visualTags: ['深色工作台', '极简描边'],
      styleNotes: '低亮度冷蓝灰画布配青色主操作。',
      tokenSources: {
        primary: 'observed', secondary: 'observed', accent: 'inferred',
        background: 'observed', surface: 'observed', surfaceSubtle: 'observed',
        ink: 'observed', muted: 'observed', border: 'observed',
        success: 'inferred', warning: 'inferred', danger: 'inferred',
      },
      warnings: ['状态色未出现在截图中，已按暗色体系推导补全'],
    },
  })

  const parsed = parseStyleDetectionResponse(rawDetectionJson)
  assert.equal(parsed.draft.tokens.typography.headingWeight, 700)
  assert.equal(parsed.draft.tokens.shadow.sm, '0px 1px 3px rgba(0, 0, 0, 0.35)')
  assert.equal(parsed.analysis.themeMode, 'dark')
  assert.equal(parsed.analysis.tokenSources.warning, 'inferred')
  assert.equal(pickReadableForeground('#38bdf8'), '#0f172a')
  assert.equal(parsed.contrastChecks.some(c => !c.passed), true)

  const fixedTokens = autoFixStyleContrast(parsed.draft.tokens)
  const afterFix = evaluateStyleContrast(fixedTokens)
  assert.equal(afterFix.every(c => c.passed), true)

  // 3. Version diff detects color, scalar and rule changes
  const starter = createStarterLibrary(404)
  const baseVersion = starter.styles[0].versions[0]
  const diff = diffStyleVersionDraft(
    { tokens: baseVersion.tokens, rules: baseVersion.rules, forbiddenRules: baseVersion.forbiddenRules },
    { tokens: fixedTokens, rules: parsed.draft.rules, forbiddenRules: parsed.draft.forbiddenRules },
  )
  assert.ok(diff.colors.length >= 6)
  assert.ok(diff.rules.added.length >= 2)
  assert.ok(diff.totalChanges > diff.colors.length)

  // 4. UiDesignService.detectStyleFromImage validates format, rejects non-vision model, passes targetStyle, cleans up temp file, and does NOT mutate styles
  const root = await mkdtemp(join(tmpdir(), 'codeflow-ui-design-detect-'))
  try {
    const repo = await createUiDesignRepository('json', root)
    let seenInput: UiStyleDetectionInput | undefined
    const mockModel: UiDesignModel = {
      async generateDesign() { throw new Error('unused') },
      async generateAssets() { throw new Error('unused') },
      async detectStyleFromImage(input): Promise<UiStyleDetectionResult> {
        seenInput = input
        // Verify temp file exists while model runs
        await access(input.imagePath)
        return {
          ...parsed,
          agentRunId: 'run-detect-1',
          model: input.modelId,
          providerId: 'copilot',
        }
      },
    }
    const service = new UiDesignService(repo, root, {
      model: mockModel,
      validateVisionModel: async modelId => {
        if (modelId === 'deepseek-chat') throw new Error('所选模型不支持设计截图，请选择支持图片的模型')
        return modelId
      },
    })

    const initialStyles = await service.listStyles(404)
    const target = initialStyles[0]

    // Reject SVG / non-raster upload
    await assert.rejects(
      service.detectStyleFromImage(404, 'bad.svg', Buffer.from('<svg></svg>'), {}, 'tok'),
      /PNG、JPG 或 WebP/,
    )

    // Reject non-vision model
    await assert.rejects(
      service.detectStyleFromImage(404, 'ref.png', samplePng, { modelId: 'deepseek-chat' }, 'tok'),
      /不支持设计截图/,
    )

    // Successful detection targeting an existing style
    const detected = await service.detectStyleFromImage(
      404,
      'dark-ui.png',
      samplePng,
      {
        modelId: 'gpt-4.1',
        hint: '保留紧凑后台风',
        paletteHints: JSON.stringify([{ hex: '#0b1220', ratio: 0.6, roleHint: 'background' }]),
        targetStyleId: target.id,
      },
      'tok',
    )
    assert.equal(detected.draft.name, '暗夜霓虹工作台')
    assert.equal(seenInput?.targetStyle?.id, target.id)
    assert.equal(seenInput?.paletteHints?.[0]?.hex, '#0b1220')

    // Temp screenshot must be cleaned up immediately after detection
    await assert.rejects(access(seenInput!.imagePath))

    // Stored styles must remain completely untouched until human saves/publishes
    const afterStyles = await service.listStyles(404)
    assert.equal(afterStyles.length, initialStyles.length)
    assert.equal(afterStyles[0].latestVersionNumber, 1)

    // 5. CopilotUiDesignModel.detectStyleFromImage attaches screenshot file on turn 1 and repairs invalid JSON on turn 2
    const seenAttachments: Array<unknown> = []
    const model = new CopilotUiDesignModel({
      clientFactory: () => ({
        async createSession() {
          let handler: ((event: SessionEvent) => void) | undefined
          let turn = 0
          return {
            on(cb: (event: SessionEvent) => void) { handler = cb; return () => { handler = undefined } },
            async send(opts: { prompt: string; attachments?: unknown[] }) {
              seenAttachments.push(opts.attachments ?? [])
              const content = turn++ === 0 ? 'broken json' : rawDetectionJson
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
    const localShot = join(root, 'shot.png')
    await writeFile(localShot, samplePng)
    const modelOut = await model.detectStyleFromImage({
      resourceId: '404:new',
      revision: 1,
      modelId: 'auto',
      imagePath: localShot,
      fileName: 'shot.png',
    }, { token: 'tok', root, signal: new AbortController().signal })
    assert.equal(modelOut.draft.name, '暗夜霓虹工作台')
    assert.equal((seenAttachments[0] as Array<{ path: string }>).length, 1)
    assert.equal((seenAttachments[0] as Array<{ path: string }>)[0].path, localShot)
    assert.equal((seenAttachments[1] as Array<unknown>).length, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
