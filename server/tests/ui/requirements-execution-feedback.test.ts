import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright-core'
import { expect } from '@playwright/test'
import { executionEnvironment } from '../../execution/execution-environment.js'
import type { RequirementJobStage, RequirementProject } from '../../../shared/requirements.js'

test('long operations provide contextual feedback before completion and preserve retry, navigation and background polling', { timeout: 180000 }, async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'requirements-execution-feedback-'))
  const directory = join(temporary, 'sample-code')
  mkdirSync(directory)
  writeFileSync(join(directory, 'example.ts'), 'export const value = 1\n')
  const server = await createServer({ configFile: false, envDir: false, cacheDir: join(temporary, '.vite'), plugins: [react()], server: { host: '127.0.0.1', port: 0, watch: null } })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  const at = '2026-11-12T08:00:00.000Z'
  const root = '/api/requirements/projects'
  const fixture: RequirementProject = {
    schemaVersion: 1, id: 'execution-feedback', ownerId: 7, version: 1, title: '隔离长耗时任务反馈', description: '保持既有数据与任务执行规则。', modelId: 'auto', createdAt: at, updatedAt: at, status: 'draft',
    preview: { origin: 'https://example.com', generation: 1 }, sources: [], evidence: [], questions: [], decisions: [], revisions: [], jobs: [], events: [],
  }
  try {
    await server.listen()
    const address = server.httpServer?.address()
    assert.ok(address && typeof address !== 'string')
    browser = await chromium.launch({ channel: 'chrome', headless: true, env: executionEnvironment() })
    for (const width of [1440, 1367, 390, 320]) {
      let project = structuredClone(fixture)
      let pending: { path: string; finish: (fail: boolean) => void } | undefined
      const writes: string[] = [], unexpected: string[] = [], errors: string[] = []
      const traceReads: string[] = [], replyReads: string[] = []
      let failHistory = true
      const prdRetries: Record<string, unknown>[] = []
      const page = await browser.newPage({ viewport: { width, height: 1000 } })
      page.on('pageerror', error => errors.push(error.message))
      await page.route('**/api/**', async route => {
        const request = route.request(), path = new URL(request.url()).pathname
        const reply = (json: unknown, status = 200) => route.fulfill({ json, status })
        if (request.method() === 'GET') {
          if (path === '/api/auth/status') return reply({ configured: true, authenticated: true, login: 'fixture', userId: 7 })
          if (path === '/api/copilot/models' || path === '/api/models') return reply({ defaultModelId: 'auto', models: [{ id: 'auto', name: 'Auto', vision: true }] })
          if (path === '/api/tasks') return reply({ items: [], busy: false })
          if (path === root) return reply([project])
          if (path === `${root}/${project.id}`) return reply(project)
          if (path.startsWith(`${root}/${project.id}/jobs/`) && path.endsWith('/stream')) return reply({ error: 'Polling fallback test' }, 503)
          if (path === `${root}/${project.id}/jobs/prd/trace/prd-5` && new URL(request.url()).searchParams.get('offset') === '4000') { replyReads.push(path); return reply({ text: '末尾校验' }) }
          const traceJob = project.jobs.find(job => path === `${root}/${project.id}/jobs/${job.id}/trace`)
          if (traceJob) {
            const after = new URL(request.url()).searchParams.get('after')
            traceReads.push(traceJob.id)
            if (traceJob.id === 'prior-prd' && failHistory) return reply({ error: '隔离读取失败' }, 503)
            const step = (kind: string, title: string, index: number, detail?: string) => ({ id: `${traceJob.id}-${index}`, kind, title, detail, at, requestIndex: 1, conversationId: traceJob.id })
            if (after === 'last') return reply({ entries: [], hasMore: false })
            if (traceJob.id !== 'prd') return reply({ entries: [step('assistant.message', 'AI 回复', 1, '仅属于上一轮的模型回复')], hasMore: false, cursor: 'last' })
            if (after === 'next') return reply({ entries: [step('assistant.turn_end', '模型轮次结束', 6)], hasMore: false, cursor: 'last' })
            return reply({ entries: [step('request', '向模型发送请求', 1), step('assistant.turn_start', '模型轮次开始', 2), { ...step('tool.execution_start', '调用工具：workspace_read', 3), toolCallId: 'tool-1' }, { ...step('tool.execution_complete', '工具执行成功', 4), toolCallId: 'tool-1' }, { ...step('assistant.message', 'AI 回复', 5, '本次取证回复'.repeat(800).slice(0, 4000)), truncated: true }], hasMore: true, cursor: 'next' })
          }
        }
        const operation = path.slice(`${root}/${project.id}`.length)
        if ((request.method() === 'POST' && ['/code-snapshot', '/remote-code-snapshot', '/jobs'].includes(operation)) || (request.method() === 'PATCH' && operation === '/preview')) {
          writes.push(operation)
          assert.equal(pending, undefined, 'Only one mutation may be active')
          const body = request.postDataJSON() as { version: number; stage?: RequirementJobStage; origin?: string; repository?: string; files?: { path: string; content: string }[] }
          assert.equal(body.version, project.version)
          if (operation === '/jobs' && body.stage === 'prd') { prdRetries.push({ ...body }); return reply(project, 202) }
          const fail = await new Promise<boolean>(finish => { pending = { path: operation, finish } })
          pending = undefined
          if (fail) return reply({ error: '隔离测试：快照读取失败，请重试' }, 503)
          if (operation === '/code-snapshot' || operation === '/remote-code-snapshot') {
            if (operation === '/code-snapshot') assert.deepEqual(body.files, [{ path: 'example.ts', content: 'export const value = 1\n' }])
            else {
              assert.equal(body.repository, 'https://github.com/example/sample')
              project.remoteCodeConfig = { repository: body.repository! }
            }
            project.sources.push({ id: `code-${project.version}`, name: 'existing-project-code.md', kind: 'file', sha256: 'fixture', sizeBytes: 32 })
          } else if (operation === '/preview') {
            project.preview = { origin: body.origin!, generation: project.preview!.generation + 1 }
          } else {
            assert.equal(body.stage, 'analyze')
            project.status = 'running'
            project.jobs.push({ id: 'analysis', stage: 'analyze', status: 'running', startedAt: at })
          }
          project.version++
          return reply(project)
        }
        unexpected.push(`${request.method()} ${path}`)
        return reply({ error: 'Unexpected endpoint' }, 404)
      })
      const drawerBtn = (name: string) => page.locator('.req-drawer-triggers button').filter({ hasText: name }).first()
      const finish = async (path: string, fail = false) => {
        await expect.poll(() => pending?.path).toBe(path)
        pending!.finish(fail)
      }
      const assertFit = async (locator: ReturnType<typeof drawerBtn>) => {
        const box = await locator.boundingBox()
        assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, `${width}: feedback stays within viewport`)
        assert.equal(await locator.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true)
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      }
      const assertLive = async (locator: ReturnType<typeof drawerBtn>) => {
        await expect(locator).toHaveAttribute('aria-live', 'polite')
        assert.equal(await locator.evaluate(element => !!element.closest('[aria-busy=true]')), false, 'Busy containers must not defer live feedback')
      }
      await page.goto(`http://127.0.0.1:${address.port}/requirements/${project.id}`, { waitUntil: 'networkidle' })
      await page.getByText('添加已有项目代码', { exact: true }).click()
      const local = page.getByRole('form', { name: '本地已有项目代码', exact: true })
      const remote = page.getByRole('form', { name: '远程仓库代码', exact: true })
      await local.getByLabel('项目目录', { exact: true }).setInputFiles(directory)
      await local.getByRole('button', { name: '添加代码快照', exact: true }).focus()
      await page.keyboard.press('Enter')
      const localPending = local.getByRole('status').filter({ hasText: '正在读取并保存本地代码快照' })
      await expect(localPending).toBeVisible()
      await expect(local.locator('button[type="submit"]')).toBeDisabled()
      await expect(local.locator('button[type="submit"]')).toContainText('正在添加代码快照…')
      await assertLive(localPending)
      await assertFit(localPending)
      await finish('/code-snapshot', true)
      await expect(local.getByRole('alert')).toContainText('快照读取失败')
      assert.equal(await local.getByLabel('项目目录').evaluate(element => (element as HTMLInputElement).files?.length), 1, 'Failed snapshots retain the chosen directory')
      await local.getByRole('button', { name: '添加代码快照', exact: true }).click()
      await finish('/code-snapshot')
      await expect(local.getByRole('status').filter({ hasText: '本地代码快照已添加' })).toBeVisible()
      await expect(local.locator('[aria-busy=true]')).toHaveCount(0)
      assert.equal(await local.getByLabel('项目目录').evaluate(element => (element as HTMLInputElement).files?.length), 0)

      await remote.getByRole('textbox', { name: '仓库地址', exact: true }).fill('https://github.com/example/sample')
      await remote.getByRole('button', { name: '拉取代码快照', exact: true }).click()
      await expect.poll(() => pending?.path).toBe('/remote-code-snapshot')
      const remotePending = remote.getByRole('status')
      await expect(remotePending).toContainText('正在拉取远程仓库代码快照')
      await expect(remote.locator('button[type="submit"]')).toBeDisabled()
      await expect(remote.locator('button[type="submit"]')).toContainText('正在拉取快照…')
      await expect(remote.getByRole('textbox', { name: '仓库地址', exact: true })).toBeDisabled()
      await assertLive(remotePending)
      const started = Date.now()
      await new Promise(resolve => setTimeout(resolve, 2200))
      assert.ok(Date.now() - started > 2000, 'Observe the actual in-flight UI after more than two seconds')
      await expect(remotePending).toBeVisible()
      await remote.evaluate(form => (form as HTMLFormElement).requestSubmit())
      assert.equal(writes.filter(path => path === '/remote-code-snapshot').length, 1, 'Repeated submits cannot start another snapshot request')
      await drawerBtn('执行诊断').click()
      await page.keyboard.press('Escape')
      await expect(remotePending).toBeVisible()
      await assertFit(remotePending)
      await remote.scrollIntoViewIfNeeded()
      await page.screenshot({ path: join(temporary, `remote-pending-${width}.png`), fullPage: true })
      await finish('/remote-code-snapshot', true)
      await expect(remote.getByRole('alert')).toContainText('快照读取失败')
      await expect(remote.getByRole('textbox', { name: '仓库地址', exact: true })).toHaveValue('https://github.com/example/sample')
      await remote.getByRole('button', { name: '拉取代码快照', exact: true }).click()
      await finish('/remote-code-snapshot')
      await expect(remote.getByRole('status')).toContainText('远程仓库代码快照已添加')
      await expect(remote.getByRole('textbox', { name: '仓库地址', exact: true })).toHaveValue('https://github.com/example/sample')
      await expect(remote.locator('[aria-busy=true]')).toHaveCount(0)
      await expect(page.getByRole('list', { name: '原始资料列表' }).getByText('existing-project-code.md', { exact: true })).toHaveCount(2)

      const preview = page.getByRole('region', { name: '现有系统取证', exact: true })
      await preview.getByRole('button', { name: '保存取证地址', exact: true }).focus()
      await page.keyboard.press('Enter')
      await expect(preview.getByRole('status').filter({ hasText: '正在保存取证配置' })).toBeVisible()
      await expect(preview.getByRole('button', { name: '保存取证地址', exact: true })).toBeDisabled()
      await finish('/preview')
      await expect(preview.getByRole('status').filter({ hasText: '取证配置已保存' })).toBeVisible()

      const overview = page.getByRole('region', { name: '项目概况', exact: true })
      await overview.getByRole('button', { name: '分析需求', exact: true }).click()
      await expect(overview.getByRole('status').filter({ hasText: '正在提交需求分析任务' })).toBeVisible()
      await expect(overview).not.toContainText('需求分析请求已提交')
      await finish('/jobs')
      // Phase A: running analyze automatically focuses unified semantic generating stage
      const analyzeStage = page.getByRole('region', { name: '正在分析需求与排查上下文', exact: true })
      await expect(analyzeStage).toBeVisible()
      await expect(analyzeStage.getByRole('status').first()).toContainText('正在分析需求与排查上下文')
      await assertFit(analyzeStage.locator('.req-gen-now-banner'))
      await page.reload({ waitUntil: 'networkidle' })
      await expect(analyzeStage).toBeVisible()
      project.jobs.at(-1)!.status = 'succeeded'
      project.events.push({ id: 'analysis', at, text: 'analysis:analysis' })
      project.status = 'draft'
      project.version++
      await expect(analyzeStage).toHaveCount(0, { timeout: 10000 })

      project.jobs.push({ id: 'prior-prd', stage: 'prd', status: 'failed', startedAt: at, endedAt: at, error: '上一次 PRD 失败' }, { id: 'prd', stage: 'prd', status: 'running', startedAt: at })
      project.status = 'running'
      project.events.push(
        { id: 'legacy', at, text: '无法归属的旧进度' },
        { id: 'old-capture', at, jobId: 'prior-prd', text: '上一次取证进度' },
        { id: 'agent', at, jobId: 'prd', text: 'agent:{"kind":"started","role":"RequirementAgent","runId":"fixture-run"}' },
        { id: 'noisy-1', at, jobId: 'prd', text: 'Requirements prd: model activity' },
        { id: 'noisy-2', at, jobId: 'prd', text: 'Requirements prd: model activity' },
        { id: 'capture', at, jobId: 'prd', text: '正在获取客户列表页面快照，等待页面渲染完成' },
      )
      project.version++
      await page.reload({ waitUntil: 'networkidle' })
      const prdStage = page.getByRole('region', { name: '正在生成在线 PRD 文档', exact: true })
      await expect(prdStage).toBeVisible()
      await expect(prdStage).toContainText('正在获取客户列表页面快照')
      await expect(prdStage).not.toContainText('model activity')
      await assertFit(prdStage.locator('.req-gen-now-banner'))
      assert.deepEqual(traceReads, [], 'No audit traffic before the diagnostics drawer is opened')
      await drawerBtn('执行诊断').click()
      const activity = page.getByRole('dialog', { name: '执行诊断抽屉' })
      await expect(activity).toBeVisible()
      await expect(activity.getByRole('status')).toContainText('正在获取客户列表页面快照')
      const history = activity.getByRole('region', { name: '阶段任务', exact: true }), records = activity.getByRole('region', { name: '阶段执行记录', exact: true })
      const selected = history.getByRole('button', { name: /生成 PRD.*第 2 次/ }), prior = history.getByRole('button', { name: /生成 PRD.*第 1 次/ })
      await expect(selected).toHaveAttribute('aria-pressed', 'true')
      await expect(records).not.toContainText('上一次取证进度'); await expect(records).not.toContainText('无法归属的旧进度')
      const agent = records.locator('.requirements-trace-note').first(); await expect(agent.locator('pre')).toBeHidden()
      await agent.locator('summary').click(); await expect(agent.locator('pre')).toContainText('fixture-run'); await agent.locator('summary').click()
      const group = records.locator('details.requirements-trace-request'), summary = group.locator(':scope > summary')
      await expect(summary).toContainText('1 个模型轮次 · 1 次工具调用'); await expect(group).not.toHaveAttribute('open', '')
      await summary.focus(); await page.keyboard.press('Enter')
      await expect(group.getByText('第 1 轮 · 模型轮次开始')).toBeVisible(); await expect(group.getByText('工具执行成功 · workspace_read')).toBeVisible()
      const response = group.locator('.requirements-trace-reply'); await expect(response.locator('pre')).toBeHidden()
      await response.locator('summary').click(); await expect(response.locator('pre')).not.toContainText('末尾校验'); assert.equal(replyReads.length, 0)
      await response.getByRole('button', { name: '继续读取回复' }).press('Enter'); await expect(response.locator('pre')).toContainText('末尾校验'); assert.equal(replyReads.length, 1); await assertFit(records)
      await page.screenshot({ path: join(temporary, `job-trace-expanded-${width}.png`), fullPage: true })
      await records.getByRole('button', { name: '加载后续记录' }).click(); await expect(group.getByText('第 1 轮 · 模型轮次结束')).toBeVisible()
      await records.getByRole('button', { name: '全部', exact: true }).click(); await expect(records.locator('.requirements-trace-reply pre')).toBeVisible(); await expect(agent.locator('pre')).toBeVisible()
      await records.getByRole('button', { name: '重点', exact: true }).click(); await expect(summary).toBeVisible(); await expect(group.locator('pre')).toBeHidden()
      await prior.focus(); await page.keyboard.press('Enter'); await expect(prior).toHaveAttribute('aria-pressed', 'true')
      await expect(records).toContainText('上一次取证进度'); await expect(records).not.toContainText('正在获取客户列表页面快照'); await expect(records).not.toContainText('末尾校验')
      await expect(records.getByRole('alert')).toContainText('隔离读取失败'); failHistory = false; await records.getByRole('button', { name: '重试', exact: true }).click()
      await records.getByRole('button', { name: '全部', exact: true }).click(); await expect(records.locator('pre')).toHaveText('仅属于上一轮的模型回复')
      await activity.locator('.requirements-unassigned-events > summary').click(); await expect(activity.getByText('无法归属的旧进度', { exact: true })).toBeVisible()
      await selected.click(); await expect(records.getByRole('button', { name: '重点', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('Escape')
      await expect(activity).toHaveCount(0)
      await expect(prdStage).toContainText('正在获取客户列表页面快照')
      await page.screenshot({ path: join(temporary, `capture-pending-${width}.png`), fullPage: true })
      project.jobs.at(-1)!.interaction = { kind: 'browser_login', phase: 'ready', origin: 'https://example.com', expiresAt: '2026-11-12T09:00:00.000Z' }
      project.version++
      await expect(page.getByRole('dialog', { name: '需要你完成系统登录', exact: true })).toBeVisible({ timeout: 10000 })
      await page.getByRole('button', { name: '收起登录提示', exact: true }).click()
      await expect(prdStage).toContainText('页面取证等待人工登录')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      project.jobs.at(-1)!.interaction = undefined
      project.version++
      await expect(prdStage).toContainText('正在获取客户列表页面快照', { timeout: 10000 })
      assert.equal(await prdStage.locator('.requirements-spinner').evaluate(element => getComputedStyle(element).animationName), 'none')
      project.jobs.at(-1)!.status = 'failed'
      project.jobs.at(-1)!.error = '[PAGE_CAPTURE_TIMEOUT] 隔离测试页面快照获取超时'
      project.status = 'failed'
      project.version++
      await expect(prdStage).toHaveCount(0, { timeout: 10000 })
      await expect(overview.getByRole('alert')).toContainText('页面快照获取超时')
      assert.equal(prdRetries.length, 0)
      await overview.getByRole('button', { name: '继续生成 PRD', exact: true }).click()
      await expect.poll(() => prdRetries.length).toBe(1)
      const captureRestart = overview.getByRole('button', { name: '重新取证并生成 PRD', exact: true })
      await assertFit(captureRestart)
      await captureRestart.focus()
      await page.keyboard.press('Enter')
      await expect.poll(() => prdRetries.length).toBe(2)
      assert.deepEqual(prdRetries, [{ stage: 'prd', version: project.version }, { stage: 'prd', version: project.version, restartPrd: true }])
      project.jobs.at(-1)!.error = '[OUTPUT_VALIDATION] 字段缺少 options'
      project.version++
      await page.reload({ waitUntil: 'networkidle' })
      await expect(captureRestart).toHaveCount(0)
      await overview.getByRole('button', { name: '更多项目操作', exact: true }).click()
      const menuRestart = page.getByRole('menuitem', { name: '重新取证并生成 PRD', exact: true })
      await assertFit(menuRestart)
      await menuRestart.click()
      await expect.poll(() => prdRetries.at(-1)).toEqual({ stage: 'prd', version: project.version, restartPrd: true })
      assert.deepEqual(errors, [])
      assert.deepEqual(unexpected, [])
      await page.close()
    }
  } finally {
    await browser?.close()
    await server.close()
    if (process.env.KEEP_UI_SCREENSHOTS !== '1') rmSync(temporary, { recursive: true, force: true })
    else console.log(`execution feedback screenshots: ${temporary}`)
  }
})

test('SSE stream renders real-time PRD outline milestones and streamed sections directly on the generating paper', { timeout: 120000 }, async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'requirements-sse-stream-ui-'))
  const server = await createServer({ configFile: false, envDir: false, cacheDir: join(temporary, '.vite'), plugins: [react()], server: { host: '127.0.0.1', port: 0, watch: null } })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  const at = '2026-12-17T10:00:00.000Z'
  const root = '/api/requirements/projects'
  const project: RequirementProject = {
    schemaVersion: 1,
    id: 'sse-live-ui',
    ownerId: 7,
    version: 3,
    title: '订单审批中心改版',
    description: '新增多级审批流与批量导出能力',
    modelId: 'auto',
    createdAt: at,
    updatedAt: at,
    status: 'running',
    sources: [],
    evidence: [],
    questions: [],
    decisions: [],
    revisions: [],
    jobs: [{ id: 'prd-sse-1', stage: 'prd', status: 'running', startedAt: at }],
    events: [],
  }
  try {
    await server.listen()
    const address = server.httpServer?.address()
    assert.ok(address && typeof address !== 'string')
    browser = await chromium.launch({ channel: 'chrome', headless: true, env: executionEnvironment() })
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))

    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url())
      const path = url.pathname
      if (path === '/api/auth/status') return route.fulfill({ json: { configured: true, authenticated: true, login: 'fixture', userId: 7 } })
      if (path === '/api/copilot/models') return route.fulfill({ json: { defaultModelId: 'auto', models: [{ id: 'auto', name: 'Auto', vision: true }] } })
      if (path === root) return route.fulfill({ json: [project] })
      if (path === `${root}/${project.id}`) return route.fulfill({ json: project })
      if (path === `${root}/${project.id}/jobs/prd-sse-1/stream`) {
        const ssePayload = [
          `id: 1\nevent: progress\ndata: ${JSON.stringify({ seq: 1, at, kind: 'progress', text: '正在核对代码文件：server/orders/ApprovalService.ts（已查阅 1 个文件）' })}\n\n`,
          `id: 2\nevent: prd_partial\ndata: ${JSON.stringify({
            seq: 2,
            at,
            kind: 'prd_partial',
            prd: {
              title: '订单审批中心改版 PRD',
              summary: '围绕多级审批流转与批量导出提供完整前后端规格。',
              blocks: [
                { id: 'B1', module: '审批中心', title: '审批主列表', content: '支持按审批状态与提交人组合筛选。', status: 'done' },
                { id: 'B2', module: '数据导出', title: '批量导出任务', content: '异步生成 Excel 导出记录…', status: 'writing' },
              ],
              requirements: [
                { id: 'REQ-1', title: '多级审批流转', capability: '按金额阈值匹配审批链', description: '超过 1 万元触发二级主管审批', status: 'done' },
              ],
              receivedChars: 840,
            },
          })}\n\n`,
        ].join('')
        return route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' },
          body: ssePayload,
        })
      }
      return route.fulfill({ status: 404, json: { error: 'Unexpected' } })
    })

    await page.goto(`http://127.0.0.1:${address.port}/requirements/${project.id}`, { waitUntil: 'domcontentloaded' })
    const genStage = page.getByRole('region', { name: '正在生成在线 PRD 文档', exact: true })
    await expect(genStage).toBeVisible()
    // Live outline shows completed + writing chapters
    const outline = genStage.getByRole('complementary', { name: '生成中的文档大纲' })
    await expect(outline).toContainText('✓ 审批中心 · 审批主列表')
    await expect(outline).toContainText('◌ 数据导出 · 批量导出任务')
    await expect(outline).toContainText('ApprovalService.ts')
    // Right paper renders real streamed PRD content instead of static shimmer placeholders
    const streamedBody = genStage.getByLabel('实时流式 PRD 正文预览')
    await expect(streamedBody).toBeVisible()
    await expect(genStage).toContainText('订单审批中心改版 PRD')
    await expect(streamedBody).toContainText('多级审批流转')
    await expect(streamedBody).toContainText('超过 1 万元触发二级主管审批')
    assert.deepEqual(errors, [])
    await page.close()
  } finally {
    await browser?.close()
    await server.close()
    rmSync(temporary, { recursive: true, force: true })
  }
})
