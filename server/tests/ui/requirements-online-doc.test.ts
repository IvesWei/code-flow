import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright-core'
import { expect } from '@playwright/test'
import { executionEnvironment } from '../../execution/execution-environment.js'
import type {
  RequirementProject,
  RequirementUiDesignPreviewItem,
  StructuredPrd,
} from '../../../shared/requirements.js'
import { createStarterLibrary } from '../../ui-design/presets.js'
import { dualPrdFixture } from '../fixtures/dual-prd.js'

const at = '2026-12-12T08:00:00.000Z'
const projectId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const rev1Id = '11111111-1111-4111-8111-111111111111'
const rev2Id = '22222222-2222-4222-8222-222222222222'
const uiDocId = '33333333-3333-4333-8333-333333333333'
const root = '/api/requirements/projects'

const basePrd: StructuredPrd = {
  title: '订单中心在线 PRD',
  summary: '支持订单列表查询与快速创建，包含字段约束、异常策略与活体 UI 关联。',
  blocks: [
    { id: 'B1', module: '订单维护', title: '订单主列表', content: '订单创建与查询主流程', sourceIds: [], requirementIds: ['REQ1', 'REQ2'] },
  ],
  requirements: [
    {
      id: 'REQ1',
      title: '新建订单',
      scenario: '运营人员点击新建订单按钮录入单据',
      description: '录入客户与商品信息并提交保存',
      fields: [{ name: '订单号', description: '唯一业务单号' }],
      sourceIds: [],
      acceptance: [{ id: 'ACC1', text: '返回新生成的订单号并刷新列表' }],
    },
    {
      id: 'REQ2',
      title: '按状态筛选订单',
      scenario: '在订单列表按状态筛选记录',
      description: '选择订单状态后重新拉取匹配订单列表',
      fields: [{ name: '订单状态', description: '待处理或已完成' }],
      sourceIds: [],
      acceptance: [{ id: 'ACC2', text: '仅展示符合所选状态的订单记录' }],
    },
  ],
}

function makePrdV2(titleSuffix = ''): StructuredPrd {
  const base = dualPrdFixture(basePrd)
  if (titleSuffix) base.title = `${base.title}${titleSuffix}`
  return base
}

test('online PRD editor, revision diff, block comments, local AI refine & live UI embed work across 4 responsive widths', { timeout: 120000 }, async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'codeflow-online-doc-ui-'))
  const server = await createServer({
    configFile: false,
    envDir: false,
    cacheDir: join(temporary, '.vite'),
    plugins: [react()],
    server: { host: '127.0.0.1', port: 0, watch: null },
  })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined

  const prdRev1 = makePrdV2(' · 初版')
  const prdRev2 = makePrdV2(' · 在线修订草稿')
  prdRev2.requirements[0].specification!.permissions[0].availability = '待确认'
  const firstReqId = prdRev2.requirements[0].id

  const project: RequirementProject = {
    schemaVersion: 1,
    id: projectId,
    ownerId: 7,
    version: 5,
    title: '在线文档协作与活体设计联调项目',
    description: '验证结构化在线编辑、修订 Diff、块级批注、局部 AI 改写与 UI 活体画板嵌入',
    modelId: 'auto',
    createdAt: at,
    updatedAt: at,
    status: 'prd_review',
    sources: [],
    evidence: [],
    questions: [],
    decisions: [],
    jobs: [{ id: 'analysis', stage: 'analyze', status: 'succeeded', startedAt: at }],
    events: [{ id: 'analysis', at, text: 'analysis:analysis' }, { id: 'prd', at, text: `prd:${rev2Id}` }],
    revisions: [
      { id: rev1Id, createdAt: at, confirmedAt: at, prd: prdRev1, screens: [] },
      {
        id: rev2Id,
        createdAt: '2026-12-12T09:00:00.000Z',
        prd: prdRev2,
        screens: [],
        comments: [],
        prdRefinements: [],
        uiDesignLinks: [{
          id: 'link-1',
          requirementId: firstReqId,
          documentId: uiDocId,
          artboardId: 'ab-1',
          snapshotId: 'snap-1',
          snapshotVersionNumber: 1,
          pinnedNodeIds: ['node-cta'],
          caption: '首页筛选与提交区设计稿',
          linkedAt: at,
        }],
      },
    ],
  }

  const starterStyle = createStarterLibrary(7, at).styles[0]
  const buildPreviews = (): RequirementUiDesignPreviewItem[] => {
    const links = project.revisions[1].uiDesignLinks ?? []
    return links.map(link => ({
      link,
      available: true,
      documentTitle: '订单中心设计稿',
      artboard: {
        id: 'ab-1',
        name: '订单主列表',
        width: 960,
        height: 540,
        x: 0,
        y: 0,
        layout: { direction: 'vertical', gap: 16, padding: { top: 20, right: 20, bottom: 20, left: 20 } },
        children: [{
          id: 'node-cta',
          type: 'button',
          name: '新建订单按钮',
          text: '新建订单',
          style: { backgroundToken: 'primary', textToken: 'surface', radiusToken: 'sm' },
        }],
      },
      style: starterStyle,
      styleVersion: starterStyle.versions[0],
      assets: [],
      latestSnapshotId: 'snap-2',
      latestSnapshotVersionNumber: 2,
      latestSnapshotLabel: '评审定稿 v2',
      hasNewerSnapshot: link.snapshotId === 'snap-1',
    }))
  }

  const savedEditModes: string[] = []
  let resolveAttempts = 0
  const violations: string[] = []

  try {
    await server.listen()
    const address = server.httpServer?.address()
    assert.ok(address && typeof address !== 'string')
    browser = await chromium.launch({ channel: 'chrome', headless: true, env: executionEnvironment() })
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const origin = `http://127.0.0.1:${address.port}`
    page.on('pageerror', error => violations.push(error.message))

    await page.route('**/api/**', async route => {
      const req = route.request()
      const url = new URL(req.url())
      const path = url.pathname
      const method = req.method()
      const reply = (json: unknown, status = 200) => route.fulfill({ json, status })

      if (method === 'GET') {
        if (path === '/api/auth/status') return reply({ configured: true, authenticated: true, login: 'reviewer', userId: 7 })
        if (path === '/api/copilot/models') return reply({ defaultModelId: 'auto', models: [{ id: 'dev', name: '开发模型', vision: true }] })
        if (path === root) return reply([project])
        if (path === `${root}/${projectId}`) return reply(project)
        if (path === `${root}/${projectId}/ui-design-previews`) return reply(buildPreviews())
        if (path === `${root}/${projectId}/context-catalog`) {
          return reply({
            requirementPrds: [{ kind: 'requirement-prd', id: 'req-ref-1', revisionId: 'rev-ref-1', title: '订单主流程 · R2', subtitle: '4 项功能 · 订单系统 PRD', updatedAt: at }],
            uiDesigns: [{ kind: 'ui-design', id: uiDocId, snapshotId: 'snap-2', title: '订单中心设计稿', subtitle: '3 屏画板 · 最新快照 v2', updatedAt: at }],
            testingPackages: [{ kind: 'testing-package', id: 'pkg-ref-1', title: '订单回归用例集 · v1', subtitle: '18 条已发布用例 · 6 项验收基线', updatedAt: at }],
          })
        }
        if (path === '/api/ui-design/documents') return reply([])
      }
      if (method === 'POST' && path === `${root}/${projectId}/context-sources`) {
        const body = req.postDataJSON() as { kind: string; targetId: string }
        project.sources.push({
          id: `ctx-${project.sources.length + 1}`,
          name: `context-${body.kind}-${body.targetId}.md`,
          kind: 'file',
          sha256: 'a'.repeat(64),
          sizeBytes: 2048,
        })
        project.version++
        return reply(project, 201)
      }
      if (method === 'PATCH' && path === `${root}/${projectId}/prd`) {
        const body = req.postDataJSON() as { prd: StructuredPrd; editMode?: string }
        savedEditModes.push(body.editMode ?? 'new-revision')
        project.revisions[1].prd = body.prd
        project.version++
        return reply(project)
      }
      if (method === 'PATCH' && path === `${root}/${projectId}/rich-doc`) {
        const body = req.postDataJSON() as { richDoc: NonNullable<RequirementProject['revisions'][number]['richDoc']>; editMode?: string }
        savedEditModes.push(body.editMode ?? 'in-place')
        project.revisions[1].richDoc = body.richDoc
        project.version++
        return reply(project)
      }
      if (method === 'POST' && path === `${root}/${projectId}/rich-doc/ai`) {
        const body = req.postDataJSON() as { selectedText: string; action: string }
        return reply({
          replacementText: `${body.selectedText}（AI 选区已润色）`,
          summary: `已完成 ${body.action} 润色`,
        })
      }
      if (method === 'POST' && path === `${root}/${projectId}/comments`) {
        const body = req.postDataJSON() as { anchor: { kind: 'requirement' | 'prd' | 'text-selection'; requirementId?: string; label: string; quote?: string }; body: string }
        project.revisions[1].comments = [
          ...(project.revisions[1].comments ?? []),
          {
            id: `cmt-${(project.revisions[1].comments?.length ?? 0) + 1}`,
            anchor: body.anchor,
            authorLogin: 'reviewer',
            body: body.body,
            status: 'open',
            createdAt: at,
            updatedAt: at,
            replies: [],
          },
        ]
        project.version++
        return reply(project, 201)
      }
      if (method === 'POST' && path === `${root}/${projectId}/prd/refine`) {
        const body = req.postDataJSON() as { requirementId: string; instruction: string; commentIds?: string[] }
        const orig = project.revisions[1].prd.requirements.find(r => r.id === body.requirementId)!
        const nextReq = structuredClone(orig)
        nextReq.description = `${orig.description}\n补充：支持空状态提示与防重复提交校验。`
        project.revisions[1].prdRefinements = [{
          id: 'cand-1',
          targetRequirementId: body.requirementId,
          targetTitle: orig.title,
          targetFingerprint: 'fp-1',
          instruction: body.instruction,
          status: 'pending',
          refinedRequirement: nextReq,
          summary: '补充了空状态与防重复提交说明',
          commentIds: body.commentIds ?? [],
          history: [{ instruction: body.instruction, summary: '补充了空状态与防重复提交说明', at }],
          createdAt: at,
        }]
        project.version++
        return reply(project)
      }
      if (method === 'POST' && path === `${root}/${projectId}/prd/refine/cand-1/resolve`) {
        const body = req.postDataJSON() as { action: string; force?: boolean; resolveComments?: boolean }
        assert.equal(body.action, 'adopt')
        resolveAttempts++
        if (resolveAttempts === 1 && !body.force) {
          return reply({ code: 'TARGET_MODIFIED', error: '目标功能在改写生成期间已被修改，请确认是否强制覆盖。' }, 409)
        }
        const cand = project.revisions[1].prdRefinements![0]
        const idx = project.revisions[1].prd.requirements.findIndex(r => r.id === cand.targetRequirementId)
        project.revisions[1].prd.requirements[idx] = cand.refinedRequirement
        delete project.revisions[1].richDoc
        cand.status = 'adopted'
        cand.resolvedAt = at
        if (body.resolveComments !== false) {
          for (const c of project.revisions[1].comments ?? []) {
            if (cand.commentIds?.includes(c.id)) c.status = 'resolved'
          }
        }
        project.version++
        return reply(project)
      }
      if (method === 'PUT' && path === `${root}/${projectId}/ui-design-links`) {
        const body = req.postDataJSON() as { links: { id?: string; requirementId: string; documentId: string; artboardId: string; snapshotId?: string; pinnedNodeIds?: string[]; caption?: string }[] }
        project.revisions[1].uiDesignLinks = body.links.map((item, idx) => ({
          id: item.id ?? `link-${idx + 1}`,
          requirementId: item.requirementId,
          documentId: item.documentId,
          artboardId: item.artboardId,
          ...(item.snapshotId ? { snapshotId: item.snapshotId, snapshotVersionNumber: item.snapshotId === 'snap-2' ? 2 : 1 } : {}),
          ...(item.pinnedNodeIds ? { pinnedNodeIds: item.pinnedNodeIds } : {}),
          ...(item.caption ? { caption: item.caption } : {}),
          linkedAt: at,
        }))
        project.version++
        return reply(project)
      }
      violations.push(`${method} ${path}`)
      return reply({ error: 'Unexpected fixture route' }, 404)
    })

    await page.goto(`${origin}/requirements/${projectId}`, { waitUntil: 'networkidle' })
    // Phase B: Unconfirmed draft PRD opens directly into live editable Tiptap online document with zero extra clicks!
    const richCanvas = page.getByRole('textbox', { name: 'PRD 在线文档正文' })
    await expect(richCanvas).toBeVisible()

    // Regression check: hidden image file input MUST stay hidden and ProseMirror MUST NOT get a harsh focus outline
    await expect(page.locator('input[aria-label="选择要插入在线文档的图片"]')).toBeHidden()
    await richCanvas.click()
    const editorOutline = await richCanvas.evaluate(el => {
      const style = window.getComputedStyle(el)
      return { style: style.outlineStyle, width: style.outlineWidth }
    })
    assert.ok(editorOutline.style === 'none' || editorOutline.width === '0px', `Unexpected editor outline: ${JSON.stringify(editorOutline)}`)

    // Step 3 check: When design previews exist, [仅看文档 | 文档+设计对照] toggle & center separator work cleanly
    const layoutSwitch = page.getByRole('group', { name: '文档与设计视图模式' })
    await expect(layoutSwitch).toBeVisible()
    await expect(page.getByRole('separator', { name: '拖拽调整文档与设计宽度比例' })).toBeVisible()
    await layoutSwitch.getByRole('button', { name: '仅看文档', exact: true }).click()
    await expect(page.locator('.requirements-review')).toHaveAttribute('data-single-column', 'true')
    await expect(page.getByRole('region', { name: '设计评审' })).toHaveCount(0)
    await layoutSwitch.getByRole('button', { name: '文档+设计对照', exact: true }).click()
    await expect(page.getByRole('region', { name: '设计评审' })).toBeVisible()

    // Step 1 check: Business Review renders deterministic readable view even when businessReview checklist is absent,
    // and clicking「在线编辑」keeps Business edition active (never forces switching to 开发规格版)
    await page.getByRole('radio', { name: '业务评审版', exact: true }).click()
    const businessDoc = page.getByRole('article', { name: '业务评审版正文' })
    await expect(businessDoc).toBeVisible()
    const businessPadding = await businessDoc.evaluate(el => {
      const style = window.getComputedStyle(el)
      return { left: parseFloat(style.paddingLeft), right: parseFloat(style.paddingRight), top: parseFloat(style.paddingTop) }
    })
    assert.ok(businessPadding.left >= 36 && businessPadding.right >= 36 && businessPadding.top >= 28, `Business doc paper padding collapsed: ${JSON.stringify(businessPadding)}`)
    await expect(businessDoc).toContainText('新建订单')
    await expect(businessDoc).not.toContainText('FR-01')
    await expect(businessDoc).not.toContainText('验收标准：')
    await page.getByRole('button', { name: '在线编辑', exact: true }).click()
    await expect(page.getByRole('radio', { name: '业务评审版', exact: true })).toBeChecked()
    await expect(page.locator('.prd-rt-density-host')).toHaveAttribute('data-prd-edition', 'business')
    await expect(richCanvas).toBeVisible()
    await expect(richCanvas.locator('table[data-spec-kind="criteria"]').first()).toBeHidden()
    await page.getByRole('button', { name: '完成编辑', exact: true }).click()
    await expect(businessDoc).toBeVisible()

    // Switch to Development edition: live editable immediately with NO redundant「在线编辑」or permanent save button
    await page.getByRole('radio', { name: '开发规格版', exact: true }).click()
    await expect(richCanvas).toBeVisible()
    await expect(page.getByRole('button', { name: '在线编辑', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '保存在线文档' })).toHaveCount(0)
    await expect(page.getByText(/自动保存已开启|已自动保存/)).toBeVisible()

    // Phase B: In-place information density switch (简洁视图 <-> 完整规格) preserves same editor without remounting
    const densitySwitch = page.getByRole('group', { name: '信息密度切换' })
    await expect(densitySwitch).toBeVisible()
    await densitySwitch.getByRole('button', { name: '简洁视图', exact: true }).click()
    await expect(page.locator('.prd-rt-density-host')).toHaveAttribute('data-prd-density', 'compact')
    await expect(richCanvas).toBeVisible()
    await densitySwitch.getByRole('button', { name: '完整规格', exact: true }).click()
    await expect(page.locator('.prd-rt-density-host')).toHaveAttribute('data-prd-density', 'full')

    // Phase B: Zero-model-cost PRD Scorecard bar detects pending items and opens AI Refine pre-filled
    const scorecard = page.getByRole('region', { name: 'PRD 完整性体检' })
    await expect(scorecard).toBeVisible()
    await expect(scorecard).toContainText('2 项功能')
    await scorecard.getByRole('button', { name: /\d+ 处待确认/ }).click()
    await expect(scorecard.getByRole('region', { name: 'PRD 体检待处理项列表' })).toBeVisible()
    await scorecard.getByRole('button', { name: '用 AI 补齐' }).first().click()
    await expect(page.getByRole('textbox', { name: '改写要求' })).toHaveValue(/待确认/)
    await page.keyboard.press('Escape')

    // Outline drawer & in-doc find bar
    await page.getByRole('button', { name: '切换文档大纲' }).click()
    await expect(page.getByRole('navigation', { name: 'PRD 文档目录' })).toBeVisible()
    await page.getByRole('button', { name: '文档内查找' }).click()
    await page.getByRole('searchbox', { name: '查找正文内容' }).fill('创建订单')
    await expect(page.locator('.prd-rt-find-badge')).toContainText('处匹配')
    await page.getByRole('button', { name: '关闭查找栏' }).click()
    await page.getByRole('button', { name: '切换文档大纲' }).click()

    // Phase 3 check: Live embedded UI Design card with snapshot drift badge & one-click sync
    await expect(page.getByText('订单中心设计稿 · 订单主列表').first()).toBeVisible()
    await expect(page.getByRole('button', { name: '同步至 v2' }).first()).toBeVisible()
    await page.getByRole('button', { name: '同步至 v2' }).first().click()
    await expect(page.getByText('快照 v2').first()).toBeVisible()

    // Enter full-width focused document mode via toolbar maximize button, use slash command + direct typing + immediate save
    await page.getByRole('button', { name: '全宽专注文档', exact: true }).click()
    await expect(page.getByRole('toolbar', { name: '在线文档格式工具栏' })).toBeVisible()
    await page.getByRole('button', { name: '插入', exact: true }).click()
    const slashMenu = page.getByRole('listbox', { name: '插入文档块命令菜单' })
    await expect(slashMenu).toBeVisible()
    const slashBox = await slashMenu.boundingBox()
    assert.ok(slashBox && slashBox.x >= 0 && slashBox.x + slashBox.width <= 1441, 'Slash menu must fit viewport')
    await slashMenu.getByRole('option', { name: /自由表格/ }).click()
    const tableToolbar = page.getByRole('toolbar', { name: '文档表格操作栏' })
    await expect(tableToolbar).toBeVisible()
    assert.equal(await tableToolbar.evaluate(el => window.getComputedStyle(el).position), 'absolute', 'Table toolbar must float without shifting page flow')

    // Type directly into rich text canvas -> immediate save button appears while dirty -> saves via PATCH /rich-doc
    await richCanvas.locator('h1').click()
    await page.keyboard.type('（已校对）')
    await page.getByRole('button', { name: '保存在线文档' }).click()
    await expect.poll(() => savedEditModes.length).toBeGreaterThanOrEqual(1)
    assert.equal(savedEditModes[0], 'in-place')

    // Phase 2 check: Select text inside Tiptap -> BubbleMenu -> Inline AI polish -> replace selection & inline CommentMark
    await richCanvas.locator('h1').click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+End')
    const bubbleAiBtn = page.getByRole('button', { name: 'AI 写作', exact: true })
    await expect(bubbleAiBtn).toBeVisible()
    await bubbleAiBtn.click()
    await page.getByRole('button', { name: '润色表达', exact: true }).click()
    await expect(page.getByText(/AI 选区已润色/)).toBeVisible()
    await page.getByRole('button', { name: '替换选中内容' }).click()
    await expect(richCanvas.locator('h1')).toContainText('AI 选区已润色')

    // Inline text-selection comment via BubbleMenu -> adds <mark data-comment-id> highlight
    await richCanvas.locator('h1').click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+End')
    await page.getByRole('toolbar', { name: '选中文本快捷工具栏' }).getByRole('button', { name: '批注', exact: true }).click()
    await page.getByRole('textbox', { name: '划词批注内容' }).fill('标题需确认版本号口径')
    await page.getByRole('button', { name: '提交批注' }).click()
    await expect(richCanvas.locator('mark[data-comment-id]').first()).toBeVisible()

    // Exit full-width mode back to side-by-side collaboration
    await page.getByRole('button', { name: '退出全宽编辑', exact: true }).click()

    // Phase 2 check: Comments Drawer -> AI Local Refine -> 409 Conflict -> Force Adopt
    await page.getByRole('button', { name: /^批注/ }).first().click()
    await page.getByRole('textbox', { name: /新增批注/ }).fill('请补充空状态提示和防重复提交')
    await page.getByRole('button', { name: '发表批注' }).click()
    await expect(page.getByText('请补充空状态提示和防重复提交')).toBeVisible()
    await page.getByRole('button', { name: '关闭批注面板' }).click()

    await page.getByRole('button', { name: 'AI 局部优化' }).first().click()
    await page.getByRole('textbox', { name: '改写要求' }).fill('结合批注补充空状态与防重校验')
    await page.getByRole('button', { name: '开始局部改写' }).click()
    await expect(page.getByText(/AI 局部改写建议 · 第 1 轮/)).toBeVisible()

    await page.getByRole('button', { name: '采纳到草稿' }).click()
    await expect(page.getByRole('alert').filter({ hasText: '强制覆盖' })).toBeVisible()
    await page.getByRole('button', { name: '强制覆盖采纳' }).click()
    await expect(page.getByText(/防重复提交校验/).first()).toBeVisible()

    // Verify Tiptap online document responsive layout & zero horizontal overflow at 1440, 1367, 390 and 320px
    for (const width of [1440, 1367, 390, 320]) {
      await page.setViewportSize({ width, height: 960 })
      const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
      assert.equal(noOverflow, true, `Tiptap rich doc horizontal overflow at ${width}px`)
      await page.screenshot({ path: join(temporary, `tiptap-online-doc-${width}.png`) })
    }
    await page.setViewportSize({ width: 1440, height: 960 })

    // Phase 1 Diff check + Responsive widths (1440, 1367, 390, 320) & expanded FilterSelect bounds
    await page.getByRole('button', { name: '版本对比', exact: true }).click()
    await expect(page.getByRole('region', { name: 'PRD 修订版本对比' })).toBeVisible()
    for (const width of [1440, 1367, 390, 320]) {
      await page.setViewportSize({ width, height: 960 })
      const combo = page.getByRole('combobox', { name: '基准修订' })
      await combo.click()
      const listbox = page.getByRole('listbox', { name: '基准修订' })
      const bounds = await listbox.boundingBox()
      assert.ok(bounds && bounds.x >= -1 && bounds.x + bounds.width <= width + 1, `Diff FilterSelect clipped at ${width}px`)
      await page.screenshot({ path: join(temporary, `online-doc-diff-${width}.png`) })
      await page.keyboard.press('Escape')
      await expect(combo).toBeFocused()
      const noHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
      assert.equal(noHorizontalOverflow, true, `Horizontal overflow at ${width}px`)
    }

    // Step 2 check: Workbench Context Importer inside Right "资料与代码" Drawer (FilterSelect bounds at 4 widths + import action)
    await page.getByRole('button', { name: /^资料与代码/ }).click()
    const sourcesDrawer = page.getByRole('dialog', { name: '资料与代码抽屉' })
    await expect(sourcesDrawer).toBeVisible()
    await sourcesDrawer.locator('.requirements-context-importer > summary').click()
    await expect(sourcesDrawer.getByRole('combobox', { name: '站内上下文类型' })).toBeVisible()
    for (const width of [1440, 1367, 390, 320]) {
      await page.setViewportSize({ width, height: 960 })
      const typeCombo = sourcesDrawer.getByRole('combobox', { name: '站内上下文类型' })
      await typeCombo.click()
      const listbox = page.getByRole('listbox', { name: '站内上下文类型' })
      const bounds = await listbox.boundingBox()
      assert.ok(bounds && bounds.x >= -1 && bounds.x + bounds.width <= width + 1, `Context kind FilterSelect clipped at ${width}px`)
      await page.screenshot({ path: join(temporary, `context-importer-${width}.png`) })
      await page.keyboard.press('Escape')
      await expect(typeCombo).toBeFocused()
      const noHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
      assert.equal(noHorizontalOverflow, true, `Context importer overflow at ${width}px`)
    }
    await page.setViewportSize({ width: 1440, height: 960 })
    await sourcesDrawer.getByRole('button', { name: '导入为需求资料' }).click()
    await expect(sourcesDrawer.getByText('context-requirement-prd-req-ref-1.md')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sourcesDrawer).toHaveCount(0)

    assert.deepEqual(violations, [])
  } finally {
    await browser?.close()
    await server.close()
    rmSync(temporary, { recursive: true, force: true })
  }
})
