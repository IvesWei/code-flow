import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { expect } from '@playwright/test'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import type { CasePackage, ExecutionRunDetail } from '../../../shared/testing.js'
import type { BrowserCasePlan, BrowserEnvironmentOption } from '../../../shared/testing-browser.js'
import { executionEnvironment } from '../../execution/execution-environment.js'

test('environment workbench uses manual login, complete form mapping and explicit run without repository fields', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'codeflow-browser-workspace-'))
  const vite = await createServer({ configFile: false, envDir: false, plugins: [react()], cacheDir: join(temporary, 'vite'), server: { host: '127.0.0.1', port: 0, watch: null } })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  const at = new Date().toISOString()
  const selectedPackage: CasePackage = {
    schemaVersion: 1, id: 'orders-kit', projectId: 'orders-planning', revision: 3, createdAt: at, sourceFingerprint: 'source', definitionFingerprint: 'definition',
    rulesVersion: 'test', modelId: 'auto', baseline: [{ id: 'REQ-1', required: true, source: '需求', criterion: '核对保存结果', scenarios: ['normal'] }],
    cases: [{ id: 'TC-1', title: '核对订单详情的保存结果和处理状态', source: '需求', steps: '打开订单并点击保存', expected: '显示保存成功的提示和完成状态',
      assertions: ['显示保存成功', '订单状态仍显示在详情区域'], preconditions: '有一条隔离测试订单', testData: '样例订单', cleanup: '恢复样例订单', requirementIds: ['REQ-1'] }],
    assessment: { status: 'qualified', issues: [], coveredIds: ['REQ-1'], missingIds: [], checkedAt: at },
  }
  const target = { id: 'orders-local', name: '订单业务测试环境 · 已授权的长名称用于验证紧凑布局', origin: 'https://qa.example.invalid' }
  let run: ExecutionRunDetail | undefined
  const posts: string[] = []
  let loggedIn = false, batchReads = 0
  try {
    await vite.listen()
    const port = (vite.httpServer!.address() as { port: number }).port
    browser = await chromium.launch({ channel: 'chrome', headless: true, env: executionEnvironment() })
    const page = await browser.newPage({ viewport: { width: 1440, height: 980 } })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/api/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname
      const reply = (data: unknown, status = 200) => route.fulfill({ contentType: 'application/json', status, body: JSON.stringify(data) })
      if (request.method() === 'GET') {
        if (path === '/api/auth/status') return reply({ configured: true, authenticated: true, login: 'isolated-user' })
        if (path === '/api/health') return reply({ ok: true })
        if (path === '/api/testing/packages') return reply([selectedPackage])
        if (path === `/api/testing/packages/${selectedPackage.id}`) return reply(selectedPackage)
        if (path === '/api/testing/browser-environments') return reply([target])
        if (path === '/api/testing/execution-environments') return reply([])
        if (path === '/api/testing/executions') return reply(run ? [run] : [])
        if (path === '/api/testing/executions/orders-run' && run) {
          if (run.status === 'running' && ++batchReads >= 2) {
            run = { ...run, version: run.version + 1, browserSessionOpen: false, phase: 'finished', status: 'passed',
              cases: run.cases.map(item => ({ ...item, status: 'passed', browserResult: { version: 1, runner: 'browser-session', status: 'passed', code: 'verified',
                completedActions: 1, caseFingerprint: 'fingerprint', startedAt: at, finishedAt: at, assertions: item.browserBinding!.assertions.map(({ id }) => ({ id, status: 'passed' })) } })) }
          }
          return reply(run)
        }
      } else {
        const body = request.postDataJSON()
        posts.push(path.split('/').at(-1)!)
        if (path === '/api/testing/executions') {
          assert.deepEqual(body, { targetMode: 'browser', title: '订单测试批次', caseSetId: selectedPackage.id, browserEnvironmentId: target.id, scope: { mode: 'default', caseIds: [], reason: '' } })
          run = { version: 1, ownerId: 1, id: 'orders-run', input: body, status: 'draft', phase: 'browser_login', executionMode: 'environment',
            browserEnvironment: { ...target, revision: 'r' }, packageFingerprint: 'fingerprint', createdAt: at, updatedAt: at, events: [],
            cases: [{ caseId: 'TC-1', selected: true, blocking: true, status: 'pending' }] }
          return reply(run, 201)
        }
        assert.ok(run)
        assert.equal(body.version, run.version)
        const update = (patch: Partial<ExecutionRunDetail>, status = 200) => {
          run = { ...run!, ...patch, version: run!.version + 1 }
          return reply(run, status)
        }
        if (path.endsWith('/browser/open')) {
          assert.deepEqual(Object.keys(body), ['version'])
          return update({ status: 'blocked', phase: 'browser_login', browserSessionOpen: true, browserCheck: { at, code: 'static_resources_blocked', staticIssues: [
            { kind: 'unlisted', origin: 'https://static-assets-for-isolated-workbench-test.example.invalid' },
            { kind: 'redirect', origin: 'https://redirect.example.invalid' },
            { kind: 'load_failed', origin: 'https://unavailable.example.invalid' },
          ] } })
        }
        if (path.endsWith('/browser/check')) {
          assert.deepEqual(Object.keys(body), ['version'])
          return loggedIn
            ? update({ phase: 'browser_review', browserCheck: { at, code: 'ready', marker: 'visible_text_match' } })
            : update({ phase: 'browser_login', browserCheck: { at, code: 'login_unverified', marker: 'ambiguous' } })
        }
        if (path.endsWith('/browser/bindings/TC-1')) {
          assert.equal(body.confirm, true)
          assert.deepEqual(body.plan, { path: '', actions: [{ kind: 'click', target: { kind: 'button', name: '保存' } }], assertions: [
            { id: 'TC-1:A001', kind: 'contains', target: { kind: 'text', name: '保存成功的提示' }, expected: '保存成功' },
            { id: 'TC-1:A002', kind: 'visible', target: { kind: 'text', name: '订单状态' } },
          ] })
          return update({ status: 'ready', phase: 'ready', cases: [{ ...run.cases[0], browserBinding: { ...body.plan, version: 1, approvedBy: '1', approvedAt: at, caseFingerprint: 'fingerprint' } }] })
        }
        if (path.endsWith('/browser/start')) {
          assert.deepEqual(body, { version: run.version, confirm: true })
          return update({ status: 'running', phase: 'executing' }, 202)
        }
      }
      return reply({ error: `Unexpected fixture request: ${path}` }, 404)
    })
    await page.goto(`http://127.0.0.1:${port}/execution?view=execution&package=${selectedPackage.id}`)
    await expect(page.getByRole('radio', { name: '按测试环境执行' })).toBeChecked()
    await expect(page.getByLabel('目标仓库', { exact: true })).toHaveCount(0)
    const form = page.getByRole('form', { name: '新建执行', exact: true })
    const combo = (name: string) => page.getByRole('combobox', { name, exact: true })
    const select = async (name: string, option: string) => {
      await combo(name).click()
      await page.getByRole('option', { name: option, exact: true }).click()
    }
    const checkExpanded = async (name: string, screenshot: string) => {
      const trigger = combo(name)
      await trigger.focus(); await trigger.press('Enter')
      const menu = page.getByRole('listbox')
      await expect(menu).toBeVisible()
      const box = (await menu.boundingBox())!, triggerBox = (await trigger.boundingBox())!
      const viewport = page.viewportSize()!
      assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 1 && box.y >= 0 && box.y + box.height <= viewport.height + 1)
      assert.ok(box.y + box.height <= triggerBox.y + 1 || box.y >= triggerBox.y + triggerBox.height - 1)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      assert.equal(await page.locator('.browser-binding-target, .browser-binding-target label, .browser-binding-row, .testing-workspace .filter-select').evaluateAll(nodes => nodes.every(node => {
        const rect = node.getBoundingClientRect(), parent = node.parentElement!.getBoundingClientRect()
        return rect.left >= parent.left - 1 && rect.right <= parent.right + 1
      })), true)
      await page.screenshot({ path: join(temporary, `${screenshot}-${viewport.width}.png`) })
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0); await expect(trigger).toBeFocused()
    }
    const widths = [1440, 1367, 1024, 768, 390, 320]
    for (const width of widths) {
      await page.setViewportSize({ width, height: 920 })
      await checkExpanded('测试环境', 'target')
    }
    await page.setViewportSize({ width: 1440, height: 980 })
    await combo('测试环境').press('Enter')
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter')
    await expect(combo('测试环境')).toContainText(target.name)
    await form.getByLabel('执行标题').fill('订单测试批次')
    await form.getByRole('button', { name: '创建执行' }).click()
    const detail = page.getByRole('region', { name: '测试环境执行详情' })
    const start = detail.getByRole('button', { name: '确认执行已选用例' })
    const configure = detail.getByRole('button', { name: '配置页面用例 TC-1' })
    await expect(detail.getByText('测试环境验收 · 版本未核验')).toBeVisible()
    await expect(detail.getByRole('button', { name: '准备代码' })).toHaveCount(0)
    await expect(start).toBeDisabled()
    await detail.getByRole('button', { name: '打开测试浏览器' }).click()
    await expect(detail.getByRole('alert')).toContainText('页面可能空白或不完整')
    await expect(detail.getByRole('status')).toContainText('静态资源加载受阻')
    const issues = detail.getByRole('list', { name: '静态资源加载问题' })
    await expect(issues.getByRole('listitem')).toHaveCount(3)
    await expect(issues).toContainText('https://static-assets-for-isolated-workbench-test.example.invalid · 未登记到静态资源白名单')
    await expect(issues).toContainText('资源重定向被拦截')
    await expect(issues).toContainText('已登记但加载失败')
    await expect(detail.getByText(/使用同一用例包新建批次/)).toBeVisible()
    await page.setViewportSize({ width: 320, height: 920 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.setViewportSize({ width: 1440, height: 980 })
    await expect(start).toBeDisabled()
    await detail.getByRole('button', { name: '已登录，检查' }).click()
    await expect(issues).toHaveCount(0)
    await expect(detail.getByRole('status')).toContainText('登录待核验')
    await expect(detail.getByRole('alert')).toContainText('多个可见的同名标记')
    await expect(configure).toBeDisabled()
    loggedIn = true
    await detail.getByRole('button', { name: '已登录，检查' }).click()
    await expect(configure).toBeEnabled()
    await expect(detail.getByText(/唯一可见的同名标记文字/)).toBeVisible()
    await expect(detail.locator('input[type=password]')).toHaveCount(0)
    await configure.click()
    const binding = detail.getByRole('form', { name: '配置页面用例 TC-1' })
    await binding.getByRole('button', { name: '添加操作' }).click()
    for (const width of widths) {
      await page.setViewportSize({ width, height: 920 })
      await checkExpanded('操作 1 控件类型', 'binding')
    }
    await page.setViewportSize({ width: 1440, height: 980 })
    await select('操作 1 控件类型', '按钮')
    await binding.getByRole('group', { name: '操作 1', exact: true }).getByLabel('控件名称').fill('保存')
    await select('断言 1 的检查方式', '包含预期文字')
    await binding.getByRole('group', { name: '断言 1 · TC-1:A001' }).getByLabel('控件名称').fill('保存成功的提示')
    await binding.getByLabel('预期出现的文字').fill('保存成功')
    await binding.getByRole('checkbox', { name: '我已核对操作、测试数据和全部原用例断言' }).check()
    const save = binding.getByRole('button', { name: '保存页面绑定' })
    await expect(save).toBeDisabled()
    await binding.getByRole('group', { name: '断言 2 · TC-1:A002' }).getByLabel('控件名称').fill('订单状态')
    await binding.getByRole('checkbox').check()
    await save.click()
    await expect(binding).toHaveCount(0)
    await expect(start).toBeEnabled()
    assert.deepEqual(posts, ['executions', 'open', 'check', 'check', 'TC-1'])
    await start.click()
    await expect(detail.getByRole('status')).toContainText('正在执行')
    await expect(detail.getByRole('status')).toContainText('批次已结束 · 通过', { timeout: 10000 })
    await expect(detail.getByRole('list', { name: '页面断言结果 TC-1' })).toContainText('TC-1:A002 · 通过')
    assert.deepEqual(posts, ['executions', 'open', 'check', 'check', 'TC-1', 'start'])
    assert.deepEqual(errors, [])
  } finally { await browser?.close(); await vite.close(); rmSync(temporary, { recursive: true, force: true }) }
})

test('workbench reviews source candidates in bulk and keeps unmatched cases explicit', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'codeflow-browser-source-ui-'))
  const vite = await createServer({ configFile: false, envDir: false, plugins: [react()], cacheDir: join(temporary, 'vite'), server: { host: '127.0.0.1', port: 0, watch: null } })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  const at = new Date().toISOString()
  const plan: BrowserCasePlan = { path: '/orders', actions: [{ kind: 'click', target: { kind: 'button', name: '查询' } }],
    assertions: [{ id: 'TC-1:A001', kind: 'visible', target: { kind: 'heading', name: '订单结果' } }] }
  const selectedPackage: CasePackage = {
    schemaVersion: 1, id: 'candidate-kit', projectId: 'candidate-planning', revision: 1, createdAt: at, sourceFingerprint: 'source', definitionFingerprint: 'definition',
    rulesVersion: 'test', modelId: 'auto', baseline: [],
    cases: ['TC-1', 'TC-2'].map(id => ({ id, title: `核对订单查询结果 ${id}`, source: '需求', steps: '点击「查询」按钮', expected: '显示订单结果',
      assertions: ['显示「订单结果」标题'], preconditions: '有一条隔离测试订单', cleanup: '无' })),
    assessment: { status: 'qualified', issues: [], coveredIds: [], missingIds: [], checkedAt: at },
  }
  let run: ExecutionRunDetail = { id: 'source-run', ownerId: 1, version: 1, createdAt: at, updatedAt: at, status: 'draft', phase: 'browser_login',
    input: { title: '按源码批量配置页面用例', targetMode: 'browser', caseSetId: selectedPackage.id, browserEnvironmentId: 'orders-qa', scope: { mode: 'default', caseIds: [], reason: '' } },
    browserEnvironment: { id: 'orders-qa', name: '订单测试环境', origin: 'https://qa.example.invalid', revision: 'r' },
    cases: selectedPackage.cases.map(item => ({ caseId: item.id, selected: true, blocking: true, status: 'pending' })),
    packageFingerprint: 'fingerprint', events: [] }
  const source = { repository: 'https://github.com/example/isolated-test-only-frontend-repository-for-long-labels', branch: 'release/test', directory: 'src/views/orders' }
  const posts: string[] = []
  try {
    await vite.listen()
    const port = (vite.httpServer!.address() as { port: number }).port
    browser = await chromium.launch({ channel: 'chrome', headless: true, env: executionEnvironment() })
    const page = await browser.newPage({ viewport: { width: 1440, height: 980 } })
    await page.route('**/api/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname
      const reply = (data: unknown, status = 200) => route.fulfill({ contentType: 'application/json', status, body: JSON.stringify(data) })
      if (request.method() === 'GET') {
        if (path === '/api/auth/status') return reply({ configured: true, authenticated: true, login: 'isolated-user' })
        if (path === '/api/health') return reply({ ok: true })
        if (path === '/api/testing/packages') return reply([selectedPackage])
        if (path === `/api/testing/packages/${selectedPackage.id}`) return reply(selectedPackage)
        if (path === '/api/testing/executions') return reply([run])
        if (path === '/api/testing/browser-environments' || path === '/api/testing/execution-environments') return reply([])
        if (path === `/api/testing/executions/${run.id}`) return reply(run)
      } else {
        const body = request.postDataJSON()
        posts.push(path.split('/').at(-1)!)
        assert.equal(body.version, run.version)
        const update = (patch: Partial<ExecutionRunDetail>) => { run = { ...run, ...patch, version: run.version + 1 }; return reply(run) }
        if (path.endsWith('/source-plans')) {
          assert.deepEqual(body.source, source)
          return update({ browserSource: { ...source, commit: 'a'.repeat(40), generatedAt: at }, cases: [
            { ...run.cases[0], browserCandidate: { plan, evidence: [{ file: 'src/views/orders/Orders.vue', line: 42 }] } },
            { ...run.cases[1], browserCandidate: { issue: 'ambiguous_target', step: 1 } },
          ] })
        }
        if (path.endsWith('/open')) return update({ browserSessionOpen: true, status: 'blocked', browserCheck: { at, code: 'login_required' } })
        if (path.endsWith('/check')) return update({ browserCheck: { at, code: 'ready' }, phase: 'browser_review' })
        if (path.endsWith('/source-approval')) {
          assert.deepEqual(body, { version: run.version, confirm: true, caseIds: ['TC-1'] })
          return update({ cases: [{ ...run.cases[0], browserCandidate: undefined, browserBinding: { ...plan, version: 1, approvedBy: '1',
            approvedAt: at, caseFingerprint: 'fingerprint', source: { ...source, commit: 'a'.repeat(40) } } }, run.cases[1]] })
        }
      }
      return reply({ error: `Unexpected fixture request: ${path}` }, 404)
    })
    await page.goto(`http://127.0.0.1:${port}/execution?execution=${run.id}`)
    const detail = page.getByRole('region', { name: '测试环境执行详情' })
    const generator = detail.getByRole('form', { name: '从前端源码生成用例' })
    const start = detail.getByRole('button', { name: '确认执行已选用例' })
    await generator.getByLabel('前端源码仓库').fill(source.repository)
    await generator.getByLabel('源码分支（可选）').fill(source.branch)
    await generator.getByLabel('前端模块目录（可选）').fill(source.directory)
    await generator.getByRole('button', { name: '读取源码并生成候选' }).click()
    await expect(detail.getByText('1 条候选待审查 · 1 条需人工处理。生成结果不代表用例通过。')).toBeVisible()
    await expect(detail.getByText(/源码中存在同名控件/)).toBeVisible()
    await detail.getByText('查看候选步骤和原用例', { exact: true }).click()
    await expect(detail.getByText('src/views/orders/Orders.vue:42', { exact: true })).toBeVisible()
    await expect(detail.getByText('点击按钮「查询」', { exact: true })).toBeVisible()
    await expect(detail.getByRole('form', { name: '批量确认源码候选' })).toHaveCount(0)
    await expect(start).toBeDisabled()
    for (const width of [1440, 1367, 390, 320]) {
      await page.setViewportSize({ width, height: 920 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    }
    await detail.getByRole('button', { name: '打开测试浏览器' }).click()
    await detail.getByRole('button', { name: '已登录，检查' }).click()
    await detail.getByRole('button', { name: '编辑候选页面用例 TC-1' }).click()
    const edit = detail.getByRole('form', { name: '配置页面用例 TC-1' })
    await expect(edit.getByLabel('业务起始路径（可选）')).toHaveValue('/orders')
    await expect(edit.getByRole('group', { name: '操作 1', exact: true }).getByLabel('控件名称')).toHaveValue('查询')
    await edit.getByRole('button', { name: '收起', exact: true }).click()
    const review = detail.getByRole('form', { name: '批量确认源码候选' })
    await review.getByRole('button', { name: '选择全部 1 条候选' }).click()
    await expect(detail.getByRole('checkbox', { name: '纳入本次确认 · TC-1' })).toBeChecked()
    const confirm = review.getByRole('button', { name: '确认选中的 1 条候选' })
    await expect(confirm).toBeDisabled()
    await review.getByRole('checkbox').check()
    await confirm.click()
    await expect(detail.getByText(/已确认源码候选 · 提交/)).toBeVisible()
    await expect(detail.getByRole('button', { name: '配置页面用例 TC-2' })).toBeEnabled()
    await expect(start).toBeDisabled()
    assert.deepEqual(posts, ['source-plans', 'open', 'check', 'source-approval'])
  } finally { await browser?.close(); await vite.close(); rmSync(temporary, { recursive: true, force: true }) }
})

test('workbench browser environment manager supports create, edit, delete and responsive overlays from empty state', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'codeflow-browser-env-ui-'))
  const vite = await createServer({ configFile: false, envDir: false, plugins: [react()], cacheDir: join(temporary, 'vite'), server: { host: '127.0.0.1', port: 0, watch: null } })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  const at = new Date().toISOString()
  const selectedPackage: CasePackage = {
    schemaVersion: 1, id: 'finance-kit', projectId: 'finance-planning', revision: 1, createdAt: at, sourceFingerprint: 'source', definitionFingerprint: 'definition',
    rulesVersion: 'test', modelId: 'auto', baseline: [{ id: 'REQ-1', required: true, source: '需求', criterion: '核对数据统计', scenarios: ['normal'] }],
    cases: [{ id: 'TC-1', title: '验证金融数据统计页展示', source: '需求', steps: '进入统计页', expected: '显示统计概览',
      assertions: ['显示统计概览'], preconditions: '已准备测试数据', testData: '示例统计', cleanup: '无', requirementIds: ['REQ-1'] }],
    assessment: { status: 'qualified', issues: [], coveredIds: ['REQ-1'], missingIds: [], checkedAt: at },
  }
  let envs: BrowserEnvironmentOption[] = []
  let createdRun: ExecutionRunDetail | undefined
  let sequence = 1
  try {
    await vite.listen()
    const port = (vite.httpServer!.address() as { port: number }).port
    browser = await chromium.launch({ channel: 'chrome', headless: true, env: executionEnvironment() })
    const page = await browser.newPage({ viewport: { width: 1440, height: 980 } })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/api/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname, method = request.method()
      const reply = (data: unknown, status = 200) => route.fulfill({ contentType: 'application/json', status, body: JSON.stringify(data) })
      if (method === 'GET') {
        if (path === '/api/auth/status') return reply({ configured: true, authenticated: true, login: 'isolated-user' })
        if (path === '/api/health') return reply({ ok: true })
        if (path === '/api/testing/packages') return reply([selectedPackage])
        if (path === `/api/testing/packages/${selectedPackage.id}`) return reply(selectedPackage)
        if (path === '/api/testing/browser-environments') return reply(envs)
        if (path === '/api/testing/execution-environments') return reply([])
        if (path === '/api/testing/executions') return reply(createdRun ? [createdRun] : [])
        if (path === '/api/testing/executions/finance-run' && createdRun) return reply(createdRun)
      }
      if (method === 'POST' && path === '/api/testing/browser-environments') {
        const body = request.postDataJSON()
        if (body.staticOrigins.includes('https://cdn.example.invalid/assets')) return reply({ issue: 'static_origins', error: '请只填写 HTTPS 来源，不要填写资源路径。' }, 400)
        const origin = new URL(body.loginUrl).origin
        assert.equal(body.allowCrossOrigin, false)
        const entry: BrowserEnvironmentOption = { id: `env-local-${sequence++}`, name: body.name, origin, loginUrl: body.loginUrl, checkUrl: body.checkUrl, ready: body.ready, staticOrigins: body.staticOrigins, managed: true }
        envs = [...envs, entry]
        return reply(entry, 201)
      }
      if (method === 'PUT' && path.startsWith('/api/testing/browser-environments/')) {
        const id = path.split('/').at(-1)!
        const body = request.postDataJSON()
        const origin = new URL(body.loginUrl).origin
        const updated: BrowserEnvironmentOption = { id, name: body.name, origin, loginUrl: body.loginUrl, checkUrl: body.checkUrl, ready: body.ready, staticOrigins: body.staticOrigins, allowCrossOrigin: body.allowCrossOrigin, managed: true }
        envs = envs.map(item => item.id === id ? updated : item)
        return reply(updated)
      }
      if (method === 'DELETE' && path.startsWith('/api/testing/browser-environments/')) {
        const id = path.split('/').at(-1)!
        envs = envs.filter(item => item.id !== id)
        return reply({ deleted: true })
      }
      if (method === 'POST' && path === '/api/testing/executions') {
        const body = request.postDataJSON()
        const chosen = envs.find(item => item.id === body.browserEnvironmentId)!
        assert.equal(Object.hasOwn(body, 'allowCrossOrigin'), false)
        createdRun = { version: 1, ownerId: 1, id: 'finance-run', input: body, status: 'draft', phase: 'browser_login', executionMode: 'environment',
          browserEnvironment: { id: chosen.id, name: chosen.name, origin: chosen.origin, allowCrossOrigin: chosen.allowCrossOrigin, revision: 'r'.repeat(64) }, packageFingerprint: 'fingerprint', createdAt: at, updatedAt: at, events: [],
          cases: [{ caseId: 'TC-1', selected: true, blocking: true, status: 'pending' }] }
        return reply(createdRun, 201)
      }
      if (method === 'POST' && createdRun && (path.endsWith('/finance-run/browser/open') || path.endsWith('/finance-run/browser/check'))) {
        assert.deepEqual(request.postDataJSON(), { version: createdRun.version })
        assert.equal(createdRun.browserEnvironment?.allowCrossOrigin, true)
        const opened = path.endsWith('/open')
        createdRun = { ...createdRun, version: createdRun.version + 1, status: 'blocked', phase: opened ? 'browser_login' : 'browser_review',
          browserSessionOpen: true, browserCheck: { at, code: opened ? 'outside_environment' : 'ready' } }
        return reply(createdRun)
      }
      return reply({ error: `Unexpected fixture request: ${method} ${path}` }, 404)
    })

    await page.goto(`http://127.0.0.1:${port}/execution?view=execution&package=${selectedPackage.id}`)
    await page.getByRole('radio', { name: '按测试环境执行' }).check()
    const addTrigger = page.getByRole('button', { name: '新增测试环境' })
    await expect(addTrigger).toBeVisible()
    await addTrigger.click()

    const manager = page.getByRole('region', { name: '测试环境管理', exact: true })
    await expect(manager).toBeVisible()
    await expect(manager.locator('input[type=password]')).toHaveCount(0)

    const combo = (name: string) => page.getByRole('combobox', { name, exact: true })
    for (const width of [1440, 1367, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 920 })
      const trigger = combo('登录成功标记类型')
      await trigger.focus(); await trigger.press('Enter')
      const menu = page.getByRole('listbox')
      await expect(menu).toBeVisible()
      const box = (await menu.boundingBox())!, triggerBox = (await trigger.boundingBox())!
      const viewport = page.viewportSize()!
      assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 1 && box.y >= 0 && box.y + box.height <= viewport.height + 1)
      assert.ok(box.y + box.height <= triggerBox.y + 1 || box.y >= triggerBox.y + triggerBox.height - 1)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      await page.screenshot({ path: join(temporary, `env-manager-${width}.png`) })
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
      await expect(trigger).toBeFocused()
    }

    await page.setViewportSize({ width: 1440, height: 980 })
    const envForm = manager.getByRole('form', { name: '新增测试环境', exact: true })
    const policyToggle = (form: typeof envForm) => form.getByRole('checkbox', { name: '允许访问非同源域名', exact: true })
    await expect(policyToggle(envForm)).not.toBeChecked()
    await envForm.getByLabel('环境名称').fill('金融研发测试环境')
    await envForm.getByLabel('登录页地址').fill('https://finance-qa.example.invalid/login')
    await envForm.getByLabel('登录后业务页地址').fill('https://finance-qa.example.invalid/stats')
    await envForm.getByLabel('登录成功标记名称').fill('数据统计概览')
    const staticOrigins = envForm.getByLabel('允许的静态资源域名（可选）')
    await staticOrigins.fill('https://cdn.example.invalid/assets')
    await envForm.getByRole('button', { name: '保存环境' }).click()
    await expect(envForm.getByRole('alert')).toContainText('不要填写资源路径')
    await expect(staticOrigins).toHaveAttribute('aria-invalid', 'true')
    await expect(staticOrigins).toBeFocused()
    await staticOrigins.fill(' https://cdn.example.invalid \n\nhttps://assets.example.invalid:8443')
    await expect(envForm.getByRole('alert')).toHaveCount(0)
    await envForm.getByRole('button', { name: '保存环境' }).click()

    await expect(manager.getByRole('status')).toContainText('金融研发测试环境')
    await expect(combo('测试环境')).toContainText('金融研发测试环境')
    assert.deepEqual(envs[0].staticOrigins, ['https://cdn.example.invalid', 'https://assets.example.invalid:8443'])

    await manager.getByRole('button', { name: '编辑' }).click()
    const editForm = manager.getByRole('form', { name: '编辑测试环境', exact: true })
    const editOrigins = editForm.getByLabel('允许的静态资源域名（可选）')
    await expect(editOrigins).toHaveValue('https://cdn.example.invalid\nhttps://assets.example.invalid:8443')
    const editPolicy = policyToggle(editForm)
    await expect(editPolicy).not.toBeChecked()
    await page.setViewportSize({ width: 320, height: 920 })
    await editPolicy.focus()
    await editPolicy.press('Space')
    await expect(editPolicy).toBeChecked()
    await expect(editPolicy).toHaveAccessibleDescription(/Chrome 仍会检查跨域响应/)
    await expect(editOrigins).toHaveAccessibleDescription(/关闭后恢复生效/)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.setViewportSize({ width: 1440, height: 980 })
    await editOrigins.fill('https://cdn.example.invalid')
    await editForm.getByLabel('环境名称').fill('金融研发测试环境 · 已更新')
    await editForm.getByRole('button', { name: '保存修改' }).click()
    await expect(combo('测试环境')).toContainText('金融研发测试环境 · 已更新')
    assert.deepEqual(envs[0].staticOrigins, ['https://cdn.example.invalid'])
    assert.equal(envs[0].allowCrossOrigin, true)
    await expect(manager.getByText(/已允许访问非同源域名/)).toBeVisible()
    await manager.getByRole('button', { name: '编辑' }).click()
    await expect(policyToggle(editForm)).toBeChecked()
    await expect(editOrigins).toHaveValue('https://cdn.example.invalid')
    await editForm.getByRole('button', { name: '取消编辑' }).click()

    // Add a second environment and delete it via two-step inline confirmation
    const createAgain = manager.getByRole('form', { name: '新增测试环境', exact: true })
    await expect(policyToggle(createAgain)).not.toBeChecked()
    await createAgain.getByLabel('环境名称').fill('临时测试环境')
    await createAgain.getByLabel('登录页地址').fill('https://temp-qa.example.invalid/login')
    await createAgain.getByLabel('登录后业务页地址').fill('https://temp-qa.example.invalid/home')
    await createAgain.getByLabel('登录成功标记名称').fill('工作台')
    await createAgain.getByRole('button', { name: '保存环境' }).click()
    await expect(combo('测试环境')).toContainText('临时测试环境')

    const tempRow = manager.locator('.browser-env-item', { hasText: '临时测试环境' })
    await tempRow.getByRole('button', { name: '删除' }).click()
    await tempRow.getByRole('button', { name: '确认删除' }).click()
    await expect(manager.locator('.browser-env-item')).toHaveCount(1)

    // Re-select the remaining environment and create an execution batch
    await manager.locator('.browser-env-item', { hasText: '金融研发测试环境 · 已更新' }).getByRole('button', { name: '选用' }).click()
    await manager.getByRole('button', { name: '收起管理' }).click()
    await expect(manager).toHaveCount(0)

    const createExecutionForm = page.getByRole('form', { name: '新建执行', exact: true })
    await expect(createExecutionForm.getByText(/所选环境已允许访问非同源域名/)).toBeVisible()
    await createExecutionForm.getByLabel('执行标题').fill('金融研发数据统计计划执行')
    await createExecutionForm.getByRole('button', { name: '创建执行' }).click()
    const detail = page.getByRole('region', { name: '测试环境执行详情' })
    await expect(detail).toContainText('金融研发数据统计计划执行')
    await expect(detail).toContainText('已允许访问非同源域名')
    await detail.getByRole('button', { name: '打开测试浏览器' }).click()
    await expect(detail.getByRole('status')).toContainText('等待返回测试站点')
    await expect(detail.getByRole('button', { name: '关闭测试浏览器' })).toBeEnabled()
    await expect(detail.getByRole('button', { name: '确认执行已选用例' })).toBeDisabled()
    await detail.getByRole('button', { name: '已登录，检查' }).click()
    await expect(detail.getByRole('button', { name: '配置页面用例 TC-1' })).toBeEnabled()
    assert.deepEqual(errors, [])
  } finally { await browser?.close(); await vite.close(); rmSync(temporary, { recursive: true, force: true }) }
})
