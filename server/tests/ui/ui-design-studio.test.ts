import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { deflateSync } from 'node:zlib'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import type { UiAsset, UiAssetCandidate, UiDesignDocument, UiStyle } from '../../../shared/ui-design.js'
import { evaluateStyleContrast } from '../../../shared/ui-style-contrast.js'
import { executionEnvironment } from '../../execution/execution-environment.js'
import { createBlankArtboard, createStarterLibrary } from '../../ui-design/presets.js'
import { applyRefinedRegionToArtboard, locateTargetRegion } from '../../ui-design/region.js'

function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]
    for (let j = 0; j < 8; j += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 4, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, crcBuf])
}

function makeSolidPng(width: number, height: number, r: number, g: number, b: number): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 3 + 1)
    raw[rowStart] = 0
    for (let x = 0; x < width; x += 1) {
      raw[rowStart + 1 + x * 3] = r
      raw[rowStart + 1 + x * 3 + 1] = g
      raw[rowStart + 1 + x * 3 + 2] = b
    }
  }
  return Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))])
}

test('UI Design Studio supports documents, expanded filters, style/asset libraries, canvas editing, AI candidate adoption and responsive widths', { timeout: 120_000 }, async () => {
  const screenshots = mkdtempSync(join(tmpdir(), 'codeflow-ui-design-browser-'))
  const server = await createServer({
    configFile: false,
    envDir: false,
    cacheDir: join(screenshots, '.vite'),
    plugins: [react()],
    server: { host: '127.0.0.1', port: 0, watch: null },
  })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  try {
    await server.listen()
    const address = server.httpServer?.address()
    if (!address || typeof address === 'string') throw new Error('Missing UI design test port')

    const now = new Date().toISOString()
    const starter = createStarterLibrary(77, now)
    let styles: UiStyle[] = starter.styles
    let assets: UiAsset[] = starter.assets
    const searchComp = assets.find(a => a.kind === 'component' && a.name === '搜索输入框')!
    const styleA = styles[0]

    let assetCandidates: UiAssetCandidate[] = [{
      id: 'cand-asset-1',
      ownerId: 77,
      jobId: 'job-asset-1',
      kind: 'icon',
      name: '仓储包裹图标',
      description: 'AI 生成的 24x24 线性包裹图标候选',
      styleRef: { styleId: styleA.id, styleVersionId: styleA.versions[0].versionId },
      tags: ['package', 'order'],
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="M12 12 20 7.5M12 12v9M12 12 4 7.5"/></svg>',
      status: 'pending',
      version: 1,
      createdAt: now,
      updatedAt: now,
    }]

    const board = createBlankArtboard('订单列表主视图')
    let documents: UiDesignDocument[] = [{
      id: '11111111-1111-4111-8111-111111111111',
      ownerId: 77,
      title: '订单中心改版设计稿',
      description: '运营后台订单列表与详情页面设计',
      status: 'active',
      version: 1,
      modelId: 'auto',
      styleRef: { styleId: styleA.id, styleVersionId: styleA.versions[0].versionId },
      artboards: [board],
      snapshots: [],
      candidates: [{
        id: 'cand-doc-1',
        jobId: 'job-doc-1',
        mode: 'new-artboard',
        baseDocumentVersion: 1,
        prompt: '生成包含搜索框组件的订单空态页面',
        styleRef: { styleId: styleA.id, styleVersionId: styleA.versions[0].versionId },
        requiredAssets: [{ assetId: searchComp.id, versionId: searchComp.versions[0].versionId, kind: 'component' }],
        referenceAssets: [],
        artboards: [{
          id: 'board-ai-empty',
          name: '订单空态页（AI 候选）',
          x: 1360,
          y: 80,
          width: 1200,
          height: 760,
          devicePreset: 'desktop',
          backgroundToken: 'background',
          layout: { direction: 'vertical', gap: 16, padding: { top: 24, right: 24, bottom: 24, left: 24 } },
          children: [
            { id: 'ai-empty-title', type: 'text', name: '空态标题', text: '暂无符合条件的订单', style: { fontSizeToken: 'xl', fontWeight: 700, textToken: 'ink' } },
            {
              id: 'ai-empty-search',
              type: 'component-instance',
              name: '搜索输入框',
              assetRef: { assetId: searchComp.id, versionId: searchComp.versions[0].versionId, kind: 'component' },
              variant: 'default',
              propOverrides: { placeholder: '输入订单编号重新查询' },
            },
          ],
        }],
        compliance: {
          requiredSatisfied: true,
          usedAssets: [{ assetId: searchComp.id, versionId: searchComp.versions[0].versionId, kind: 'component', count: 1 }],
          missingRequiredAssets: [],
          incompatibleAssets: [],
          warnings: [],
        },
        status: 'pending',
        createdAt: now,
      }],
      jobs: [],
      createdAt: now,
      updatedAt: now,
    }]

    browser = await chromium.launch({ channel: 'chrome', headless: true, env: executionEnvironment() })
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
    const pageErrors: string[] = []
    page.on('pageerror', err => pageErrors.push(err.message))

    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url())
      const method = route.request().method()
      const path = url.pathname
      if (path === '/api/auth/status') return route.fulfill({ json: { configured: true, authenticated: true, login: 'designer' } })
      if (path === '/api/copilot/models') {
        return route.fulfill({
          json: {
            defaultModelId: 'auto',
            models: [
              { id: 'auto', name: 'Auto', vision: true },
              { id: 'gpt-4.1', name: 'GPT-4.1', vision: true },
              { id: 'deepseek-chat', name: 'DeepSeek Chat', vision: false },
            ],
          },
        })
      }
      if (path === '/api/ui-design/styles' && method === 'GET') return route.fulfill({ json: styles })
      if (path === '/api/ui-design/styles' && method === 'POST') {
        const body = route.request().postDataJSON() as { name: string; description: string; summary: string; rules: string[]; forbiddenRules: string[]; tokens: UiStyle['versions'][0]['tokens'] }
        const createdStyle: UiStyle = {
          id: `style-created-${styles.length + 1}`,
          ownerId: 77,
          name: body.name,
          description: body.description,
          status: 'active',
          version: 1,
          latestVersionNumber: 1,
          versions: [{
            versionId: `style-created-ver-${styles.length + 1}`,
            versionNumber: 1,
            summary: body.summary,
            rules: body.rules,
            forbiddenRules: body.forbiddenRules,
            tokens: body.tokens,
            createdAt: now,
            fingerprint: 'b'.repeat(64),
          }],
          createdAt: now,
          updatedAt: now,
        }
        styles = [createdStyle, ...styles]
        return route.fulfill({ status: 201, json: createdStyle })
      }
      if (path === '/api/ui-design/styles/detect-from-image' && method === 'POST') {
        const postBody = route.request().postData() ?? ''
        const isUpdate = postBody.includes('name="targetStyleId"')
        const detectedTokens: UiStyle['versions'][0]['tokens'] = isUpdate
          ? {
            ...styleA.versions[0].tokens,
            colors: {
              ...styleA.versions[0].tokens.colors,
              primary: '#1d4ed8',
              accent: '#0891b2',
              background: '#f8fafc',
            },
            radius: { sm: 6, md: 10, lg: 14, pill: 999 },
          }
          : {
            colors: {
              primary: '#38bdf8',
              secondary: '#94a3b8',
              accent: '#a78bfa',
              background: '#0b1220',
              surface: '#111827',
              surfaceSubtle: '#1e293b',
              ink: '#475569',
              muted: '#64748b',
              border: '#1f2937',
              success: '#22c55e',
              warning: '#f59e0b',
              danger: '#ef4444',
            },
            typography: {
              fontFamily: '"Inter", "Noto Sans SC", system-ui, sans-serif',
              headingFont: '"Inter", "Noto Sans SC", system-ui, sans-serif',
              baseSize: 14,
              scale: { xs: 11, sm: 12, md: 14, lg: 16, xl: 20, xxl: 26 },
              lineHeight: 1.5,
              headingWeight: 700,
            },
            spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 },
            radius: { sm: 4, md: 8, lg: 12, pill: 999 },
            shadow: {
              sm: '0px 1px 3px rgba(0, 0, 0, 0.35)',
              md: '0px 10px 24px rgba(0, 0, 0, 0.45)',
            },
          }
        return route.fulfill({
          json: {
            draft: {
              name: isUpdate ? styleA.name : '暗夜指挥台风格',
              description: isUpdate ? '基于新参考图升级的企业蓝灰主题' : '从参考截图检测生成的深色高对比监控风格',
              summary: isUpdate ? 'v2 基于参考截图更新主色与圆角' : '初始版本 v1：从参考截图自动检测',
              rules: ['使用 1px 细腻边框区分卡片层级', '正文保持 >= 4.5:1 对比度'],
              forbiddenRules: ['禁止低对比度暗灰文字叠在深蓝画布上'],
              tokens: detectedTokens,
            },
            analysis: {
              themeMode: isUpdate ? 'light' : 'dark',
              density: 'compact',
              visualTags: isUpdate ? ['浅色升级', '清晰圆角'] : ['深色工作台', '极简描边'],
              styleNotes: isUpdate ? '整体从森林绿切换为理性企业蓝，圆角略更柔和。' : '深蓝灰基底搭配高亮度主色。',
              tokenSources: {
                primary: 'observed', secondary: 'observed', accent: 'observed',
                background: 'observed', surface: 'observed', surfaceSubtle: 'observed',
                ink: 'observed', muted: 'observed', border: 'observed',
                success: 'inferred', warning: 'inferred', danger: 'inferred',
              },
              warnings: isUpdate ? [] : ['状态色未直接出现在截图中，已按暗黑体系协调推导'],
            },
            contrastChecks: evaluateStyleContrast(detectedTokens),
            agentRunId: 'run-ui-detect-1',
            model: 'gpt-4.1',
            providerId: 'copilot',
          },
        })
      }
      if (path === '/api/ui-design/assets' && method === 'GET') return route.fulfill({ json: assets })
      if (path === '/api/ui-design/asset-candidates' && method === 'GET') return route.fulfill({ json: { candidates: assetCandidates, jobs: [] } })
      if (path === '/api/ui-design/requirement-sources' && method === 'GET') return route.fulfill({ json: [] })
      if (path === '/api/ui-design/documents' && method === 'GET') return route.fulfill({ json: documents })

      if (path.endsWith('/versions') && path.startsWith('/api/ui-design/styles/') && method === 'POST') {
        const id = path.split('/')[4]
        const body = route.request().postDataJSON() as { name: string; description: string; summary: string; rules: string[]; forbiddenRules: string[]; tokens: UiStyle['versions'][0]['tokens'] }
        styles = styles.map(s => s.id !== id ? s : {
          ...s,
          name: body.name,
          description: body.description,
          version: s.version + 1,
          latestVersionNumber: s.latestVersionNumber + 1,
          versions: [...s.versions, {
            versionId: `style-ver-${s.latestVersionNumber + 1}`,
            versionNumber: s.latestVersionNumber + 1,
            summary: body.summary,
            rules: body.rules,
            forbiddenRules: body.forbiddenRules,
            tokens: body.tokens,
            createdAt: now,
            fingerprint: 'a'.repeat(64),
          }],
        })
        return route.fulfill({ json: styles.find(s => s.id === id) })
      }

      if (path.startsWith('/api/ui-design/asset-candidates/') && path.endsWith('/review') && method === 'POST') {
        const id = path.split('/')[4]
        const cand = assetCandidates.find(c => c.id === id)!
        const createdAsset: UiAsset = {
          id: 'asset-approved-1',
          ownerId: 77,
          name: cand.name,
          kind: cand.kind,
          description: cand.description,
          status: 'active',
          version: 1,
          latestVersionNumber: 1,
          versions: [{
            versionId: 'asset-ver-approved-1',
            versionNumber: 1,
            source: 'ai-approved',
            svg: cand.svg,
            tags: cand.tags,
            createdAt: now,
            fingerprint: 'b'.repeat(64),
          }],
          createdAt: now,
          updatedAt: now,
        }
        assets = [createdAsset, ...assets]
        assetCandidates = assetCandidates.map(c => c.id === id ? { ...c, status: 'approved', version: c.version + 1, approvedAssetId: createdAsset.id } : c)
        return route.fulfill({ json: { candidate: assetCandidates.find(c => c.id === id), asset: createdAsset } })
      }

      if (path.startsWith('/api/ui-design/documents/') && path.endsWith('/resolve') && method === 'POST') {
        const docId = path.split('/')[4]
        const candId = path.split('/')[6]
        const body = route.request().postDataJSON() as { action: 'adopt' | 'discard'; conflictStrategy?: 'strict' | 'force-replace' | 'insert-as-new' }
        documents = documents.map(d => {
          if (d.id !== docId) return d
          const cand = d.candidates.find(c => c.id === candId)!
          if (body.action === 'adopt' && cand.mode === 'refine-node' && cand.refinedNodes?.length) {
            return {
              ...d,
              version: d.version + 1,
              artboards: d.artboards.map(b => b.id !== cand.targetArtboardId ? b : applyRefinedRegionToArtboard(b, {
                targetNodeIds: cand.targetNodeIds ?? (cand.targetNodeId ? [cand.targetNodeId] : []),
                targetParentNodeId: cand.targetParentNodeId,
                expectedFingerprint: cand.targetFingerprint,
                refinedNodes: cand.refinedNodes!,
                conflictStrategy: body.conflictStrategy ?? 'strict',
              }).artboard),
              candidates: d.candidates.map(c => c.id === candId ? { ...c, status: 'adopted' } : c),
            }
          }
          return {
            ...d,
            version: d.version + 1,
            artboards: body.action === 'adopt' ? [...d.artboards, ...cand.artboards] : d.artboards,
            candidates: d.candidates.map(c => c.id === candId ? { ...c, status: body.action === 'adopt' ? 'adopted' : 'discarded' } : c),
          }
        })
        return route.fulfill({ json: documents.find(d => d.id === docId) })
      }

      if (path.startsWith('/api/ui-design/documents/') && path.endsWith('/generate') && method === 'POST') {
        const docId = path.split('/')[4]
        const body = route.request().postDataJSON() as {
          prompt: string
          mode?: 'new-artboard' | 'regenerate-artboard' | 'refine-node'
          targetArtboardId?: string
          targetNodeIds?: string[]
          baseCandidateId?: string
        }
        if (body.mode === 'refine-node' && body.targetArtboardId && body.targetNodeIds?.length) {
          const targetDoc = documents.find(d => d.id === docId)!
          const targetBoard = targetDoc.artboards.find(b => b.id === body.targetArtboardId)!
          const located = locateTargetRegion(targetBoard, body.targetNodeIds)
          const baseCand = body.baseCandidateId ? targetDoc.candidates.find(c => c.id === body.baseCandidateId) : undefined
          const priorHistory = baseCand?.refinementHistory ?? (baseCand ? [{ prompt: baseCand.prompt, at: baseCand.createdAt }] : [])
          const turnNum = priorHistory.length + 1
          const refineCandId = `cand-refine-${turnNum}`
          const refinedNodeId = located.orderedNodeIds.length === 1 ? located.orderedNodeIds[0] : `merged-region-${turnNum}`
          documents = documents.map(d => d.id !== docId ? d : {
            ...d,
            version: d.version + 1,
            candidates: [
              {
                id: refineCandId,
                jobId: `job-refine-${turnNum}`,
                mode: 'refine-node',
                targetArtboardId: targetBoard.id,
                targetNodeId: located.orderedNodeIds[0],
                targetNodeIds: located.orderedNodeIds,
                ...(located.parentNodeId ? { targetParentNodeId: located.parentNodeId } : {}),
                targetNodeLabel: located.targetLabel,
                targetFingerprint: baseCand?.targetFingerprint ?? located.targetFingerprint,
                refinedNodes: [{
                  id: refinedNodeId,
                  type: 'text',
                  name: `优化标题第${turnNum}轮`,
                  text: `局部优化第 ${turnNum} 轮：${body.prompt.slice(0, 24)}`,
                  style: { fontSizeToken: 'xl', fontWeight: 700, textToken: 'primary' },
                }],
                refinementHistory: [...priorHistory, { prompt: body.prompt, at: now, summary: `第 ${turnNum} 轮局部微调完成` }],
                ...(baseCand ? { parentCandidateId: baseCand.id } : {}),
                baseDocumentVersion: d.version,
                prompt: body.prompt,
                styleRef: d.styleRef,
                requiredAssets: [],
                referenceAssets: [],
                artboards: [],
                compliance: { requiredSatisfied: true, usedAssets: [], missingRequiredAssets: [], incompatibleAssets: [], warnings: [] },
                status: 'pending',
                createdAt: now,
              },
              ...d.candidates.map(c => baseCand && c.id === baseCand.id ? { ...c, status: 'discarded' as const } : c),
            ],
            jobs: [{
              id: `job-refine-${turnNum}`,
              ownerId: 77,
              kind: 'generate-design',
              documentId: docId,
              baseDocumentVersion: d.version,
              modelId: 'auto',
              prompt: body.prompt,
              styleRef: d.styleRef,
              requiredAssets: [],
              referenceAssets: [],
              status: 'completed',
              strategy: 'refine-node',
              targetArtboardId: targetBoard.id,
              targetNodeIds: located.orderedNodeIds,
              candidateId: refineCandId,
              startedAt: now,
              endedAt: now,
            }, ...d.jobs],
          })
          return route.fulfill({ status: 202, json: documents.find(d => d.id === docId) })
        }
        const batchJobId = 'job-batch-1'
        const batchCandId = 'cand-batch-1'
        documents = documents.map(d => d.id !== docId ? d : {
          ...d,
          version: d.version + 1,
          candidates: [{
            id: batchCandId,
            jobId: batchJobId,
            mode: 'new-artboard',
            baseDocumentVersion: d.version,
            prompt: body.prompt,
            styleRef: d.styleRef,
            requiredAssets: [],
            referenceAssets: [],
            artboards: [{
              id: 'slot-1-list',
              name: '订单列表页（默认态）',
              x: 2640,
              y: 80,
              width: 1200,
              height: 780,
              devicePreset: 'desktop',
              backgroundToken: 'background',
              layout: { direction: 'vertical', gap: 16, padding: { top: 24, right: 24, bottom: 24, left: 24 } },
              children: [{ id: 'batch-list-h1', type: 'text', name: '标题', text: '订单列表（已逐页渲染）', style: { fontSizeToken: 'xl', fontWeight: 700, textToken: 'ink' } }],
            }],
            compliance: { requiredSatisfied: true, usedAssets: [], missingRequiredAssets: [], incompatibleAssets: [], warnings: [] },
            status: 'pending',
            inProgress: true,
            createdAt: now,
          }, ...d.candidates],
          jobs: [{
            id: batchJobId,
            ownerId: 77,
            kind: 'generate-design',
            documentId: docId,
            baseDocumentVersion: d.version,
            modelId: 'auto',
            prompt: body.prompt,
            styleRef: d.styleRef,
            requiredAssets: [],
            referenceAssets: [],
            status: 'running',
            strategy: 'multi-batch',
            sharedLayout: '统一顶部导航栏与筛选栏',
            candidateId: batchCandId,
            slots: [
              { slotId: 'slot-1', name: '订单列表页（默认态）', x: 2640, y: 80, width: 1200, height: 780, devicePreset: 'desktop', status: 'completed', artboardId: 'slot-1-list' },
              { slotId: 'slot-2', name: '订单列表页（空态）', x: 3920, y: 80, width: 1200, height: 780, devicePreset: 'desktop', status: 'running' },
            ],
            startedAt: now,
          }, ...d.jobs],
        })
        return route.fulfill({ status: 202, json: documents.find(d => d.id === docId) })
      }

      if (path.startsWith('/api/ui-design/documents/') && path.endsWith('/cancel') && method === 'POST') {
        const docId = path.split('/')[4]
        const jobId = path.split('/')[6]
        documents = documents.map(d => d.id !== docId ? d : {
          ...d,
          version: d.version + 1,
          candidates: d.candidates.map(c => c.jobId === jobId ? { ...c, inProgress: false } : c),
          jobs: d.jobs.map(j => j.id !== jobId ? j : {
            ...j,
            status: 'cancelled',
            endedAt: now,
            slots: j.slots?.map(s => s.status === 'running' ? { ...s, status: 'failed', error: '模拟单页超时熔断' } : s),
          }),
        })
        return route.fulfill({ json: documents.find(d => d.id === docId) })
      }

      if (path.startsWith('/api/ui-design/documents/') && path.endsWith('/retry') && method === 'POST') {
        const docId = path.split('/')[4]
        const jobId = path.split('/')[6]
        const slotId = path.split('/')[8]
        documents = documents.map(d => d.id !== docId ? d : {
          ...d,
          version: d.version + 1,
          candidates: d.candidates.map(c => c.jobId !== jobId ? c : {
            ...c,
            inProgress: false,
            artboards: [...c.artboards, {
              id: `${slotId}-empty`,
              name: '订单列表页（空态）',
              x: 3920,
              y: 80,
              width: 1200,
              height: 780,
              devicePreset: 'desktop',
              backgroundToken: 'background',
              layout: { direction: 'vertical', gap: 16, padding: { top: 24, right: 24, bottom: 24, left: 24 } },
              children: [{ id: 'batch-empty-h1', type: 'text', name: '空态标题', text: '重试生成的空态提示', style: { fontSizeToken: 'xl', fontWeight: 700, textToken: 'ink' } }],
            }],
          }),
          jobs: d.jobs.map(j => j.id !== jobId ? j : {
            ...j,
            status: 'completed',
            slots: j.slots?.map(s => s.slotId === slotId ? { ...s, status: 'completed', artboardId: `${slotId}-empty`, error: undefined } : s),
          }),
        })
        return route.fulfill({ status: 202, json: documents.find(d => d.id === docId) })
      }

      if (path.startsWith('/api/ui-design/documents/') && method === 'PATCH') {
        const docId = path.split('/')[4]
        const body = route.request().postDataJSON() as Partial<UiDesignDocument>
        documents = documents.map(d => d.id !== docId ? d : { ...d, ...body, version: d.version + 1 })
        return route.fulfill({ json: documents.find(d => d.id === docId) })
      }

      return route.fulfill({ json: {} })
    })

    const base = `http://127.0.0.1:${address.port}`
    await page.goto(`${base}/ui-design`)
    await page.getByRole('heading', { name: 'UI 设计工作室', exact: true }).waitFor()

    // 1. Validate expanded FilterSelect dropdown geometry, typography, keyboard dismissal, outside-click dismissal, and focus restoration
    const docStatusTrigger = page.getByRole('combobox', { name: '设计稿状态筛选', exact: true })
    assert.ok(await docStatusTrigger.evaluate(el => parseFloat(getComputedStyle(el).fontSize)) <= 13, 'Documents FilterSelect must be <=13px')
    await docStatusTrigger.click()
    const menu = page.locator('.filter-select-menu').last()
    await menu.waitFor()
    const triggerBox = await docStatusTrigger.boundingBox()
    const menuBox = await menu.boundingBox()
    assert.ok(triggerBox && menuBox, 'Expanded menu and trigger must have valid bounds')
    assert.ok(menuBox.y >= triggerBox.y + triggerBox.height - 1 || menuBox.y + menuBox.height <= triggerBox.y + 1, 'Dropdown menu must not cover its trigger')
    assert.ok(menuBox.x >= 0 && menuBox.x + menuBox.width <= 1440, 'Dropdown menu must stay inside viewport width')
    await page.screenshot({ path: join(screenshots, 'ui-design-filter-expanded-1440.png') })
    await page.keyboard.press('Escape')
    await assert.doesNotReject(() => menu.waitFor({ state: 'detached' }))
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '设计稿状态筛选')

    // Outside-click dismissal & keyboard selection check
    await docStatusTrigger.click()
    await menu.waitFor()
    await page.getByRole('heading', { name: 'UI 设计工作室', exact: true }).click()
    await assert.doesNotReject(() => menu.waitFor({ state: 'detached' }))
    await docStatusTrigger.focus()
    await page.keyboard.press('ArrowDown')
    await menu.waitFor()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await assert.doesNotReject(() => menu.waitFor({ state: 'detached' }))
    // Reset back to active
    await docStatusTrigger.click()
    await menu.getByRole('option', { name: '进行中' }).click()

    // 2. Test Style Library: screenshot auto-detection (create v1) + WCAG auto-fix + eyedropper + update existing style v2 with diff
    await page.getByRole('button', { name: /风格库/ }).click()
    assert.ok(await page.evaluate(() => Math.max(0, ...Array.from(document.querySelectorAll<HTMLElement>('.filter-select-trigger')).map(el => parseFloat(getComputedStyle(el).fontSize)))) <= 13, 'Style library FilterSelects must be <=13px')

    // 2a. Create new style from screenshot -> local Canvas palette sampling -> AI detection -> WCAG auto-fix -> eyedropper pixel pick -> create v1
    const rosePng = makeSolidPng(24, 24, 0xe1, 0x1d, 0x48) // #e11d48
    await page.getByRole('button', { name: '截图提风格' }).click()
    await page.getByRole('region', { name: '从截图自动检测风格' }).waitFor()
    await page.locator('input[type="file"][aria-label="选择参考截图文件"]').setInputFiles({
      name: 'rose-ref.png',
      mimeType: 'image/png',
      buffer: rosePng,
    })
    await page.getByText(/本地像素采样主色/).waitFor()
    await page.getByRole('button', { name: '开始检测风格' }).click()
    await page.getByText('视觉识别报告').waitFor()
    assert.equal(await page.locator('#style-name').inputValue(), '暗夜指挥台风格')
    await page.getByText('实测').first().waitFor()
    await page.getByText('推导').first().waitFor()

    // Verify WCAG warning renders and one-click auto-fix resolves all failures
    const fixContrastBtn = page.getByRole('button', { name: '一键优化对比度' })
    await fixContrastBtn.waitFor()
    await fixContrastBtn.click()
    await assert.doesNotReject(() => fixContrastBtn.waitFor({ state: 'detached' }))

    // Verify eyedropper picks exact #e11d48 pixel from the uploaded PNG canvas
    await page.getByRole('button', { name: '从截图吸取 主色 primary' }).click()
    const detectorCanvas = page.locator('.ui-detector-canvas')
    assert.equal(await detectorCanvas.getAttribute('data-eyedropper-active'), 'true')
    await detectorCanvas.click({ position: { x: 10, y: 10 } })
    assert.equal((await page.locator('#color-primary').inputValue()).toLowerCase(), '#e11d48')
    await page.keyboard.press('Escape')
    assert.equal(await detectorCanvas.getAttribute('data-eyedropper-active'), 'false')

    // Verify collapsible advanced tokens expose headingFont & shadow.sm
    await page.locator('.ui-advanced-tokens summary').click()
    assert.equal(await page.locator('#style-shadow-sm').inputValue(), '0px 1px 3px rgba(0, 0, 0, 0.35)')

    // Save newly detected style v1 into library
    await page.getByRole('button', { name: '创建风格 v1' }).click()
    await page.getByText('已创建风格「暗夜指挥台风格」v1').waitFor()

    // 2b. Select existing style -> iterate via screenshot -> verify version Diff -> publish immutable v2
    await page.locator('.ui-style-card').filter({ hasText: styleA.name }).click()
    await page.getByRole('button', { name: '截图迭代' }).click()
    await page.locator('input[type="file"][aria-label="选择参考截图文件"]').setInputFiles({
      name: 'enterprise-v2.png',
      mimeType: 'image/png',
      buffer: rosePng,
    })
    await page.getByRole('button', { name: '开始检测风格' }).click()
    await page.getByText(/待发布 v2 相对 v1 有 \d+ 项变更/).waitFor()
    await page.screenshot({ path: join(screenshots, 'ui-design-style-detect-diff-1440.png') })

    // Verify style library + open screenshot detector stays within bounds across 1440, 1367, 390 and 320px
    for (const [width, height] of [[1440, 960], [1367, 768], [390, 844], [320, 760]] as const) {
      await page.setViewportSize({ width, height })
      const styleOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)
      assert.equal(styleOverflow, false, `Style library + screenshot detector must not horizontally overflow at ${width}px`)
      await page.screenshot({ path: join(screenshots, `ui-design-styles-detector-${width}.png`) })
    }
    await page.setViewportSize({ width: 1440, height: 960 })

    await page.getByRole('button', { name: /发布新版本 v2/ }).click()
    await page.getByText(/已发布风格.*v2/).waitFor()

    // 3. Test Asset Library expanded filter + AI candidate approval into library
    await page.getByRole('button', { name: /资产库/ }).click()
    assert.ok(await page.evaluate(() => Math.max(0, ...Array.from(document.querySelectorAll<HTMLElement>('.filter-select-trigger')).map(el => parseFloat(getComputedStyle(el).fontSize)))) <= 13, 'Asset library FilterSelects must be <=13px')
    const assetKindTrigger = page.getByRole('combobox', { name: '资产类型', exact: true })
    await assetKindTrigger.click()
    const assetMenu = page.locator('.filter-select-menu').last()
    await assetMenu.waitFor()
    await page.screenshot({ path: join(screenshots, 'ui-design-assets-expanded-1440.png') })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /AI 生成候选/ }).click()
    await page.getByText('仓储包裹图标', { exact: true }).waitFor()
    await page.getByRole('button', { name: '审核入库' }).click()
    await page.getByText(/已审核入库/).waitFor()

    // 4. Open Editor — verify Figma-grade full-bleed canvas layout, collapsed rail/sidebar, Export portal, Focus Mode, Minimap, and Shortcuts
    await page.getByRole('button', { name: /设计稿/ }).first().click()
    await page.getByRole('button', { name: '打开画布' }).click()
    await page.getByText('必用资产核对通过').waitFor()

    // Assert immersive space budget & consistent compact typography at 1440x960
    const editorMetrics = await page.evaluate(() => {
      const rail = document.querySelector<HTMLElement>('.feature-rail')!.getBoundingClientRect()
      const topbar = document.querySelector<HTMLElement>('.ui-editor-topbar')!.getBoundingClientRect()
      const stage = document.querySelector<HTMLElement>('.ui-canvas-stage')!.getBoundingClientRect()
      const sidebarCount = document.querySelectorAll('.record-sidebar').length
      const maxSelectFont = Math.max(0, ...Array.from(document.querySelectorAll<HTMLElement>('.filter-select-trigger')).map(el => parseFloat(getComputedStyle(el).fontSize)))
      const maxInspectorSelectHeight = Math.max(0, ...Array.from(document.querySelectorAll<HTMLElement>('.ui-right-panel .filter-select-trigger')).map(el => el.getBoundingClientRect().height))
      return { railW: rail.width, topbarH: topbar.height, stageW: stage.width, stageH: stage.height, sidebarCount, maxSelectFont, maxInspectorSelectHeight }
    })
    assert.equal(editorMetrics.sidebarCount, 0, 'RecordSidebar must auto-hide in editor mode')
    assert.ok(editorMetrics.railW <= 72, `Global rail should collapse to compact icon rail (got ${editorMetrics.railW}px)`)
    assert.ok(editorMetrics.topbarH <= 58, `Editor topbar should be single-row compact (got ${editorMetrics.topbarH}px)`)
    assert.ok(editorMetrics.stageW >= 820, `Canvas stage width must exceed 820px at 1440px viewport (got ${editorMetrics.stageW}px)`)
    assert.ok(editorMetrics.stageH >= 850, `Canvas stage height must span full viewport below topbar (got ${editorMetrics.stageH}px)`)
    assert.ok(editorMetrics.maxSelectFont <= 13, `All FilterSelect triggers must stay <=13px (got ${editorMetrics.maxSelectFont}px)`)
    assert.ok(editorMetrics.maxInspectorSelectHeight <= 52, `Inspector dropdown triggers should stay compact (got ${editorMetrics.maxInspectorSelectHeight}px)`)

    // Verify minimap renders
    await page.getByRole('region', { name: '画布小地图' }).waitFor()

    // Verify Export portal dropdown geometry & Escape focus restoration
    const exportBtn = page.getByRole('button', { name: '导出', exact: true })
    await exportBtn.click()
    const exportMenu = page.locator('.ui-portal-menu')
    await exportMenu.waitFor()
    const exportBtnBox = await exportBtn.boundingBox()
    const exportMenuBox = await exportMenu.boundingBox()
    assert.ok(exportBtnBox && exportMenuBox, 'Export menu must have valid bounds')
    assert.ok(exportMenuBox.y >= exportBtnBox.y + exportBtnBox.height - 1, 'Export menu must not cover trigger')
    assert.ok(exportMenuBox.x >= 0 && exportMenuBox.x + exportMenuBox.width <= 1440, 'Export menu must stay inside viewport')
    await page.screenshot({ path: join(screenshots, 'ui-design-export-menu-1440.png') })
    await page.keyboard.press('Escape')
    await assert.doesNotReject(() => exportMenu.waitFor({ state: 'detached' }))
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), '导出')

    // Verify Focus Mode (hides both sidebars -> >92% canvas width) and Ctrl+\ restore
    await page.getByRole('button', { name: '专注画布', exact: true }).click()
    const focusStageW = await page.evaluate(() => document.querySelector<HTMLElement>('.ui-canvas-stage')!.getBoundingClientRect().width)
    assert.ok(focusStageW >= 1340, `Focus mode canvas must expand above 1340px at 1440px viewport (got ${focusStageW}px)`)
    await page.getByRole('button', { name: '展开左侧面板', exact: true }).waitFor()
    await page.getByRole('button', { name: '展开属性面板', exact: true }).waitFor()
    await page.keyboard.press('Control+\\')
    await page.locator('.ui-left-panel:not(.is-collapsed)').waitFor()

    // Verify Shortcuts popover opens & dismisses with Escape
    await page.getByRole('button', { name: '画布快捷键说明', exact: true }).click()
    const shortcutsDialog = page.getByRole('dialog', { name: '画布快捷键说明' })
    await shortcutsDialog.waitFor()
    await page.keyboard.press('Escape')
    await assert.doesNotReject(() => shortcutsDialog.waitFor({ state: 'detached' }))

    // Verify Right Inspector tabs (画板与风格 / 版本)
    await page.getByRole('tab', { name: /版本 \(0\)/ }).click()
    await page.getByPlaceholder('如：评审定稿 v1').waitFor()
    await page.getByRole('tab', { name: '画板与风格' }).click()

    // Select a text node in Layers, edit text, undo, then adopt AI candidate & verify auto-fit
    await page.locator('.ui-layer-select').filter({ hasText: '页面标题' }).click()
    const textInput = page.getByLabel('文案内容')
    await textInput.fill('订单列表（已手动编辑）')
    await page.getByText('订单列表（已手动编辑）').first().waitFor()
    await page.getByRole('button', { name: '撤销', exact: true }).click()
    assert.equal(await textInput.inputValue(), '订单列表主视图')

    // Preview candidate on canvas then adopt
    await page.getByRole('button', { name: '在画布预览候选稿' }).click()
    await page.getByText('暂无符合条件的订单').waitFor()
    await page.getByRole('button', { name: '采纳到画布' }).click()
    await page.getByText(/已采纳候选画板/).waitFor()
    await page.getByRole('button', { name: '保存草稿' }).click()
    await page.getByText(/已保存草稿/).waitFor()

    // 4b. Verify multi-page batch progressive rendering (no manual single/multi toggle in modal, skeleton placeholder + live artboard + failed slot retry)
    await page.getByRole('button', { name: 'AI 生成设计稿' }).click()
    const generateDialog = page.getByRole('dialog', { name: /AI 生成可编辑设计稿/ })
    await generateDialog.waitFor()
    assert.equal(await generateDialog.getByText(/单页\s*\/\s*多页/).count(), 0, 'Must not expose manual single/multi-page toggle in modal')
    await generateDialog.getByRole('button', { name: '订单列表（含空态与加载态）' }).click()
    await generateDialog.getByRole('button', { name: /开始生成候选稿/ }).click()
    await page.getByText('多会话并行生成中').waitFor()
    await page.getByText('订单列表（已逐页渲染）').waitFor()
    await page.getByRole('region', { name: '画板占位：订单列表页（空态）' }).waitFor()
    await page.screenshot({ path: join(screenshots, 'ui-design-progressive-skeleton-1440.png') })
    // Cancel running slot -> becomes failed skeleton with per-slot retry button -> click retry -> renders 2nd artboard
    await page.getByRole('button', { name: '取消生成' }).click()
    await page.getByRole('button', { name: '仅重试此页' }).click()
    await page.getByText('重试生成的空态提示').waitFor()
    await page.getByRole('button', { name: '丢弃' }).click()

    // 4c. Verify local region refinement (single-node floating CTA -> inline compare -> multi-turn follow-up -> apply & Ctrl+Z undo + Shift multi-select)
    await page.locator('.ui-layer-select').filter({ hasText: '页面标题' }).click()
    const floatRefineBtn = page.getByRole('button', { name: 'AI 优化此区域', exact: true })
    await floatRefineBtn.waitFor()
    await floatRefineBtn.click()
    const refineDialog = page.getByRole('dialog', { name: /AI 优化局部区域/ })
    await refineDialog.waitFor()
    await refineDialog.getByLabel('局部优化要求').fill('把主标题改为突出数据概览')
    await refineDialog.getByRole('button', { name: '开始局部优化' }).click()
    await page.getByText(/局部优化第 1 轮：把主标题改为突出数据概览/).first().waitFor()

    // Toggle inline comparison between original and candidate directly on canvas
    await page.getByRole('button', { name: '对比原样', exact: true }).click()
    await page.getByText('订单列表主视图', { exact: true }).first().waitFor()
    await page.getByRole('button', { name: '预览候选', exact: true }).click()
    await page.getByText(/局部优化第 1 轮：把主标题改为突出数据概览/).first().waitFor()

    // Multi-turn follow-up on the pending candidate
    await page.getByRole('button', { name: '继续微调', exact: true }).click()
    const followUpDialog = page.getByRole('dialog', { name: /继续微调局部候选（第 2 轮）/ })
    await followUpDialog.waitFor()
    await followUpDialog.getByText(/把主标题改为突出数据概览/).waitFor()
    await followUpDialog.getByLabel('局部优化要求').fill('再把语气收紧为专业运营风格')
    await followUpDialog.getByRole('button', { name: '开始新一轮微调' }).click()
    await page.getByText(/局部优化第 2 轮：再把语气收紧为专业运营风格/).first().waitFor()

    // Apply to canvas & verify Ctrl+Z undo restores original text!
    await page.getByRole('button', { name: '应用到画布', exact: true }).click()
    await page.getByText(/已将局部优化结果应用到画布/).waitFor()
    await page.getByText(/局部优化第 2 轮：再把语气收紧为专业运营风格/).first().waitFor()
    await page.locator('.ui-canvas-stage').focus()
    await page.keyboard.press('Control+z')
    await page.getByText('订单列表主视图', { exact: true }).first().waitFor()
    await page.getByRole('button', { name: '保存草稿' }).click()

    // Sibling multi-select via Shift+Click in Layers panel -> shows multi-select inspector & floating merge CTA
    await page.locator('.ui-layer-select').filter({ hasText: '页面标题' }).click()
    await page.locator('.ui-layer-select').filter({ hasText: '页面副标题' }).click({ modifiers: ['Shift'] })
    await page.getByText('已多选 2 个同级节点').waitFor()
    await page.getByRole('button', { name: 'AI 合并优化 (2)', exact: true }).waitFor()
    await page.getByRole('button', { name: 'AI 合并 / 优化已选区域', exact: true }).waitFor()
    await page.getByRole('button', { name: '返回画板属性' }).click()

    // 5. Verify responsive layout, bottom floating chrome non-overlap & expanded menu bounds across 1440, 1367, 390 and 320px
    for (const [width, height] of [[1440, 960], [1367, 768], [390, 844], [320, 760]] as const) {
      await page.setViewportSize({ width, height })
      const editorCheck = await page.evaluate((vw) => {
        const overflow = document.documentElement.scrollWidth > innerWidth + 1
        const dock = document.querySelector<HTMLElement>('.ui-floating-dock')?.getBoundingClientRect()
        const zoom = document.querySelector<HTMLElement>('.ui-zoom-pill')?.getBoundingClientRect()
        const map = vw >= 1200 ? document.querySelector<HTMLElement>('.ui-minimap-card')?.getBoundingClientRect() : null
        const rects = [dock, zoom, map].filter((r): r is DOMRect => Boolean(r && r.width > 0 && r.height > 0))
        let overlap = false
        for (let i = 0; i < rects.length; i++) {
          for (let j = i + 1; j < rects.length; j++) {
            const a = rects[i], b = rects[j]
            if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) overlap = true
          }
        }
        const dockVisible = Boolean(dock && dock.width > 120 && dock.height >= 34 && dock.right <= innerWidth + 1)
        return { overflow, overlap, dockVisible }
      }, width)
      assert.deepEqual(editorCheck, { overflow: false, overlap: false, dockVisible: true }, `Editor bounds at ${width}px`)
      await page.screenshot({ path: join(screenshots, `ui-design-editor-${width}.png`) })
    }

    // Return to Documents view via topbar back button and check filter bar bounds at 1440, 1367, 390 and 320px
    await page.getByRole('button', { name: '设计稿', exact: true }).click()
    for (const [width, height] of [[1440, 960], [1367, 768], [390, 844], [320, 760]] as const) {
      await page.setViewportSize({ width, height })
      const filterCheck = await page.evaluate(() => {
        const bar = document.querySelector<HTMLElement>('.ui-gallery-filter-bar')!
        const barRect = bar.getBoundingClientRect()
        const children = Array.from(bar.children).map(el => el.getBoundingClientRect())
        let overlap = false
        for (let i = 0; i < children.length; i++) {
          for (let j = i + 1; j < children.length; j++) {
            const a = children[i], b = children[j]
            if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) overlap = true
          }
        }
        const outsideBar = children.some(r => r.left < barRect.left - 1 || r.right > barRect.right + 1)
        return { overflow: document.documentElement.scrollWidth > innerWidth + 1, overlap, outsideBar }
      })
      assert.deepEqual(filterCheck, { overflow: false, overlap: false, outsideBar: false }, `Filter bar bounds at ${width}px`)
      const trigger = page.getByRole('combobox', { name: '设计稿状态筛选', exact: true })
      await trigger.click()
      const openMenu = page.locator('.filter-select-menu').last()
      await openMenu.waitFor()
      const tBox = await trigger.boundingBox()
      const box = await openMenu.boundingBox()
      assert.ok(tBox && box && box.x >= 0 && box.x + box.width <= width + 1, `Expanded dropdown must fit inside ${width}px viewport`)
      assert.ok(box.y >= tBox.y + tBox.height - 1 || box.y + box.height <= tBox.y + 1, `Expanded dropdown must not cover trigger at ${width}px`)
      await page.screenshot({ path: join(screenshots, `ui-design-docs-expanded-${width}.png`) })
      await page.keyboard.press('Escape')
    }

    assert.deepEqual(pageErrors, [], 'No uncaught page errors in UI Design Studio')
  } finally {
    await browser?.close()
    await server.close()
    if (process.env.KEEP_UI_SCREENSHOTS === '1') console.log(`UI Design screenshots: ${screenshots}`)
    else rmSync(screenshots, { recursive: true, force: true })
  }
})
