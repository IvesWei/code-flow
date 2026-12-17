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
import type { RequirementProject, StructuredPrd } from '../../../shared/requirements.js'
import { requirementPrdClarification } from '../../../shared/requirement-progress.js'
import { dualPrdFixture } from '../fixtures/dual-prd.js'
import { zipSync, strToU8 } from 'fflate'
import type { CodingTask } from '../../../shared/task.js'
import { resolveRepositoryPlan } from '../../git/repository-plan.js'

const at = '2026-10-29T10:00:00.000Z'
const projectId = '11111111-1111-4111-8111-111111111111'
const root = '/api/requirements/projects'
const prd: StructuredPrd = {
  title: '订单 PRD', summary: '保存并检索订单',
  blocks: [
    { id: 'B1', module: '订单维护及最长中文模块名称以验证多行布局', title: '订单字段及最长中文需求章节标题以验证多行布局', content: Array(70).fill('保存和检索的详细约束').join('\n'), sourceIds: ['S1'], requirementIds: ['REQ1'], table: { columns: ['名称', '约束'], rows: [['订单号', '唯一']] } },
    { id: 'B2', module: '订单检索', title: '订单检索页面', content: '按订单号查询结果', sourceIds: [], requirementIds: ['REQ2'] },
  ],
  requirements: [
    { id: 'REQ1', title: '保存订单', description: '保存后可查询', sourceIds: ['S1'], acceptance: [{ id: 'AC1', text: '返回订单号' }] },
    { id: 'REQ2', title: '检索订单', scenario: '订单列表筛选', description: '按订单号检索\n修改条件后重新查询，展示匹配结果', fields: [{ name: '订单号', description: '精确匹配' }, { name: '订单状态', description: '待处理\n处理中\n已完成' }], sourceIds: [], acceptance: [{ id: 'AC2', text: '返回订单' }] },
  ],
}
const screens = [
  { id: 'screen1', title: '订单保存页面最长中文标签用于验证窄屏展开菜单边界', state: '默认', requirementIds: ['REQ1'], acceptanceIds: ['AC1'], html: '<meta http-equiv="refresh" content="0;url=https://forbidden.invalid"><base href="https://forbidden.invalid"><style>@import "https://forbidden.invalid/import";body{background-image:url(https://forbidden.invalid/css)}</style><button data-requirement-id="REQ1">保存订单</button><a href="https://forbidden.invalid/link">外部链接</a><img src="https://forbidden.invalid/tracker"><input type="file"><input type="password">' },
  { id: 'screen2', title: '检索订单', state: '结果', requirementIds: ['REQ2'], acceptanceIds: ['AC2'], html: '<button data-requirement-id="REQ2">检索订单</button>' },
]

test('optional coding handoff never starts on confirm or reload, supports missing settings and returns to the exact historical revision', { timeout: 120000 }, async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'codeflow-handoff-ui-'))
  const server = await createServer({ configFile: false, envDir: false, cacheDir: join(temporary, '.vite'), plugins: [react()], server: { host: '127.0.0.1', port: 0, watch: null } })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  const revisionId = '11111111-2222-4333-8444-555555555555', taskId = '22222222-2222-4222-8222-222222222222'
  const repo = 'https://github.com/example/orders', old = 'a'.repeat(40), head = 'b'.repeat(40)
  const proposal = structuredClone(prd); proposal.requirements.forEach(item => { item.nonVisualReason = '后台审计，不涉及界面' })
  const project: RequirementProject = { schemaVersion: 1, id: projectId, ownerId: 7, version: 3, title: '订单审计', description: '后台审计', modelId: 'auto', createdAt: at, updatedAt: at, status: 'prd_review', sources: [], evidence: [], questions: [], decisions: [], jobs: [{ id: 'analysis', stage: 'analyze', status: 'succeeded', startedAt: at }], events: [{ id: 'analysis', at, text: 'analysis:analysis' }, { id: 'prd', at, text: `prd:${revisionId}` }], revisions: [{ id: revisionId, createdAt: at, confirmedAt: at, prd: proposal, screens: [] }] }
  const task = { id: taskId, repository: repo, instruction: '实现订单审计', status: 'CODING', createdAt: at, updatedAt: at, entries: [], prdName: 'prd.md', designNames: [], requirementOrigin: { projectId, revisionId, projectTitle: project.title, revisionNumber: 1, baseCommit: old } }
  const starts: Record<string, unknown>[] = [], violations: string[] = []
  try {
    await server.listen(); const address = server.httpServer?.address(); assert.ok(address && typeof address !== 'string')
    browser = await chromium.launch({ channel: 'chrome', headless: true, env: executionEnvironment() })
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const origin = `http://127.0.0.1:${address.port}`
    page.on('pageerror', error => violations.push(error.message))
    await page.route('**/api/**', async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method()
      const reply = (json: unknown, status = 200) => route.fulfill({ json, status })
      if (method === 'GET') {
        if (path === '/api/auth/status') return reply({ configured: true, authenticated: true, login: 'fixture', userId: 7 })
        if (path === '/api/copilot/models') return reply({ defaultModelId: 'auto', models: [{ id: 'dev', name: '开发模型', vision: true }] })
        if (path === root) return reply([project]); if (path === `${root}/${projectId}`) return reply(project)
        if (path === `${root}/${projectId}/coding` && url.searchParams.get('revision') === revisionId) return reply({ task: project.codingHandoffs?.length ? { id: taskId, status: task.status, baseCommit: old } : null })
        if (path === '/api/tasks') return reply({ busy: true, items: [] }); if (path === `/api/tasks/${taskId}`) return reply(task)
        if (path.startsWith(`/api/tasks/${taskId}/`) && path.endsWith('/events')) return reply({ items: [] })
      }
      if (method === 'POST' && path === `${root}/${projectId}/confirm`) {
        assert.deepEqual(request.postDataJSON(), { version: 3, target: 'no-design' }); project.version++; project.status = 'completed'; project.revisions[0].noDesignConfirmedAt = at; return reply(project)
      }
      if (method === 'POST' && path === `${root}/${projectId}/coding`) {
        const body = request.postDataJSON(); starts.push(body)
        if (!body.baseCommit) return reply({ kind: 'choose-base', head, designCommits: [old] })
        project.remoteCodeConfig = { repository: repo, branch: 'release' }; project.codingHandoffs = [{ revisionId, taskId }]; project.version++
        return reply({ kind: 'task', created: true, task: { id: taskId, status: task.status, baseCommit: old } }, 201)
      }
      violations.push(`${method} ${path}`); return reply({ error: 'Unexpected fixture route' }, 404)
    })
    await page.goto(`${origin}/requirements/${projectId}`, { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: '确认无需界面设计', exact: true }).click()
    const panel = page.getByRole('region', { name: '开发交接' })
    await expect(panel.getByRole('status')).toHaveText('未启动开发'); await page.reload({ waitUntil: 'networkidle' }); assert.equal(starts.length, 0)
    await panel.getByRole('button', { name: '补充仓库并启动' }).click(); assert.equal(starts.length, 0)
    await panel.getByRole('textbox', { name: '开发仓库' }).fill(repo); await panel.getByRole('textbox', { name: '本次源分支' }).fill('release')
    for (const width of [1440, 1367, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 })
      const picker = panel.locator('summary[aria-label="本次开发模型"]'); await picker.click()
      const bounds = await panel.getByRole('group', { name: '本次开发模型' }).boundingBox()
      assert.ok(bounds && bounds.x >= -1 && bounds.x + bounds.width <= width + 1, `Model menu at ${width}`)
      await page.screenshot({ path: join(temporary, `handoff-expanded-${width}.png`) }); await page.keyboard.press('Escape'); await expect(picker).toBeFocused()
    }
    await panel.getByRole('button', { name: '启动开发', exact: true }).click()
    await expect(panel.getByRole('button', { name: '确认基线并启动开发' })).toBeDisabled()
    assert.deepEqual(starts, [{ version: 4, revisionId, repository: repo, branch: 'release' }])
    await panel.getByRole('radio', { name: /沿用设计快照/ }).check()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await panel.getByRole('button', { name: '确认基线并启动开发' }).click()
    assert.deepEqual(starts[1], { ...starts[0], reviewedHead: head, baseCommit: old })
    await expect(panel.getByRole('status')).toHaveText('正在编码'); await panel.getByRole('link', { name: '查看开发任务' }).click()
    await expect(page).toHaveURL(`${origin}/?task=${taskId}`)
    project.revisions.push({ ...project.revisions[0], id: 'new-revision', noDesignConfirmedAt: undefined }); project.version++
    await page.getByRole('link', { name: /查看设计修订 R1/ }).click(); await expect(page).toHaveURL(`${origin}/requirements/${projectId}?revision=${revisionId}`)
    await page.reload({ waitUntil: 'networkidle' }); await expect(panel).toContainText('开发交接 · R1'); await expect(panel.getByRole('link', { name: '查看开发任务' })).toBeVisible()
    assert.equal(starts.length, 2); assert.deepEqual(violations, [])
  } finally { await browser?.close(); await server.close(); rmSync(temporary, { recursive: true, force: true }) }
})

test('dual repository handoff, separate approvals and direct backend creation keep explicit scopes', { timeout: 120000 }, async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'codeflow-repos-ui-'))
  const server = await createServer({ configFile: false, envDir: false, cacheDir: join(temporary, '.vite'), plugins: [react()], server: { host: '127.0.0.1', port: 0, watch: null } })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  const frontend = { repository: 'https://github.com/example/orders-web', directory: 'client' }, backend = { repository: 'https://github.com/example/orders-server', directory: 'api' }
  const roles = ['frontend', 'backend'] as const, revisionId = 'reviewed', old = 'a'.repeat(40), head = 'b'.repeat(40), taskId = '12345678-2222-4333-8444-555555555555'
  const project: RequirementProject = { schemaVersion: 1, id: projectId, ownerId: 7, version: 1, title: '订单', description: '订单审计', modelId: 'auto', createdAt: at, updatedAt: at, status: 'completed', repositories: { frontend, backend }, sources: roles.map(role => ({ id: role, kind: 'file', name: 'existing-project-code.md', sizeBytes: 10, sha256: '1'.repeat(64), repositoryRole: role, remoteCode: { ...({ frontend, backend }[role]), commit: old } })), evidence: [], questions: [], decisions: [], jobs: [{ id: 'analysis', stage: 'analyze', status: 'succeeded', startedAt: at }], events: [{ id: 'analysis', at, text: 'analysis:analysis' }, { id: 'prd', at, text: `prd:${revisionId}` }], revisions: [{ id: revisionId, createdAt: at, confirmedAt: at, noDesignConfirmedAt: at, prd, screens: [] }] }
  const task: CodingTask = { id: taskId, ownerId: 7, repository: frontend.repository, instruction: 'Update rules', prdName: 'prd.md', designNames: [], workflow: 'coding-delivery-v1', status: 'PUBLISH_PENDING', createdAt: at, updatedAt: at, entries: [], changes: ['frontend/client/form.ts', 'backend/api/Order.java'], publications: { frontend: { files: ['client/form.ts'], snapshot: '1'.repeat(64) }, backend: { files: ['api/Order.java'], snapshot: '2'.repeat(64) } } }
  const calls: string[] = [], unexpected: string[] = []; let direct = false, retry = false
  try {
    await server.listen(); const address = server.httpServer?.address(); assert.ok(address && typeof address !== 'string'); const origin = `http://127.0.0.1:${address.port}`
    browser = await chromium.launch({ channel: 'chrome', headless: true, env: executionEnvironment() }); const page = await browser.newPage(); page.setDefaultTimeout(8000)
    page.on('pageerror', error => unexpected.push(error.message)); page.on('dialog', dialog => dialog.accept())
    await page.route('**/api/**', async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname, reply = (json: unknown, status = 200) => route.fulfill({ json, status })
      if (request.method() === 'GET') {
        if (path === '/api/auth/status') return reply({ authenticated: true, configured: true, login: 'fixture', userId: 7 })
        if (path === '/api/copilot/models') return reply({ defaultModelId: 'auto', models: [{ id: 'auto', name: 'Auto', vision: true }] })
        if (path === root) return reply([project]); if (path === `${root}/${project.id}`) return reply(project)
        if (path === `${root}/${project.id}/coding`) return reply({ task: { id: task.id, status: task.status, baseCommit: old } })
        if (path === '/api/tasks') return reply({ items: [], busy: false }); if (path === `/api/tasks/${taskId}`) return reply(task)
        if (path.endsWith('/events')) return reply({ items: [] })
        if (path.endsWith('/diff') && url.searchParams.get('path') === 'backend/api/Order.java') return reply({ diff: '+String reference;' })
      } else if (request.method() === 'POST') {
        if (path === `${root}/${project.id}/coding`) {
          const body = request.postDataJSON(); assert.equal(body.version, 1); assert.equal(body.revisionId, revisionId); assert.ok(body.repositories.every((item: { writable: boolean }) => item.writable))
          const plan = await resolveRepositoryPlan(body.repositories, project.sources, async () => head, project.repositories); calls.push('start')
          if ('kind' in plan) return reply(plan); assert.deepEqual(plan.targets.map(item => item.baseCommit), [old, head]); task.repositoryTargets = plan.targets; project.codingHandoffs = [{ taskId, revisionId }]
          return reply({ kind: 'task', created: true, task: { id: taskId, status: task.status, baseCommit: old } }, 201)
        }
        if (path === `/api/tasks/${taskId}/publication/confirm`) {
          const { role, snapshot } = request.postDataJSON(); assert.ok(role === 'frontend' || role === 'backend'); const publication = task.publications![role as 'frontend' | 'backend']!; assert.equal(publication.snapshot, snapshot); calls.push(role)
          publication.commit = (role === 'frontend' ? 'c' : 'd').repeat(40)
          if (role === 'backend' && !retry) { retry = true; publication.error = '暂时不能推送'; return reply({ error: publication.error }, 409) }
          publication.pushedAt = at; delete publication.error; if (role === 'backend') task.status = 'SUCCESS'; return reply(task)
        }
        if (path === '/api/tasks') {
          const form = await new Response(request.postDataBuffer(), { headers: { 'Content-Type': request.headers()['content-type'] } }).formData()
          assert.equal(form.has('repository'), false); assert.deepEqual(JSON.parse(String(form.get('repositories'))), [{ role: 'backend', ...backend, writable: true }]); direct = true; return reply(task, 201)
        }
      }
      unexpected.push(`${request.method()} ${path}`); return reply({ error: 'Unexpected request' }, 404)
    })
    await page.goto(`${origin}/requirements/${projectId}`, { waitUntil: 'networkidle' })
    const panel = page.getByRole('region', { name: '开发交接' }), start = panel.getByRole('button', { name: '启动开发', exact: true })
    for (const width of [1440, 1367, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 }); await expect(start).toBeDisabled()
      const group = panel.getByRole('group', { name: '本次修改范围' }), bounds = await group.boundingBox(); assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1)
      await page.screenshot({ path: join(temporary, `scope-${width}.png`) })
    }
    await panel.getByRole('radio', { name: '前后端联动' }).focus(); await page.keyboard.press('Space'); await start.click()
    const confirm = panel.getByRole('button', { name: '确认基线并启动开发' }); await expect(panel.getByText('前端代码起点与设计快照不一致')).toBeVisible(); await panel.getByRole('radio', { name: /沿用设计快照/ }).check(); await confirm.click()
    await expect(panel.getByText('后端代码起点与设计快照不一致')).toBeVisible(); await panel.getByRole('radio', { name: /已复核当前分支提交/ }).check(); await confirm.click()
    await panel.getByRole('link', { name: '查看开发任务' }).click(); const delivery = page.getByRole('region', { name: '分仓交付' }), web = delivery.getByRole('group', { name: '前端仓库' }), api = delivery.getByRole('group', { name: '后端仓库' })
    await page.getByRole('button', { name: 'backend/api/Order.java' }).click(); await expect(page.getByRole('region', { name: 'backend/api/Order.java 的变更内容' })).toContainText('+String reference;')
    await web.getByRole('button', { name: '确认提交并推送' }).click(); await expect(web).toContainText('已推送'); await expect(web.getByRole('button')).toHaveCount(0)
    await api.getByRole('button', { name: '确认提交并推送' }).click(); await api.getByRole('button', { name: '重试推送' }).click(); await expect(api).toContainText('已推送'); await expect(page.getByRole('link', { name: '发起送测' })).toHaveCount(0)
    assert.deepEqual(calls, ['start', 'start', 'start', 'frontend', 'backend', 'backend']); await page.getByRole('button', { name: '新建任务' }).click()
    await page.getByLabel('后端仓库地址').fill(backend.repository); await page.getByLabel('后端模块目录').fill(backend.directory); await expect(page.getByText('修改范围：仅改后端')).toBeVisible()
    await page.locator('#instruction').fill('更新订单服务中的业务规则'); await page.locator('input[type=file]').first().setInputFiles({ name: 'prd.md', mimeType: 'text/markdown', buffer: Buffer.from('Order reference') }); await page.getByRole('button', { name: '拉取并开始编码' }).click()
    await expect.poll(() => direct).toBe(true); assert.deepEqual(unexpected, [])
  } finally { await browser?.close(); await server.close(); rmSync(temporary, { recursive: true, force: true }) }
})

test('capture entry settings retain query context, save by keyboard and fit four widths with explicit errors', { timeout: 120000 }, async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'requirements-capture-entries-ui-'))
  const server = await createServer({ configFile: false, envDir: false, cacheDir: join(temporary, '.vite'), plugins: [react()], server: { host: '127.0.0.1', port: 0, watch: null } })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  const project: RequirementProject = { schemaVersion: 1, id: projectId, ownerId: 7, version: 1, title: '隔离取证入口', description: '页面依赖项目上下文', modelId: 'auto', createdAt: at, updatedAt: at, status: 'draft', preview: { origin: 'https://tmp.test.sunmi.com', generation: 1 }, sources: [], evidence: [], questions: [], decisions: [], jobs: [], events: [], revisions: [] }
  const submissions: { origin: string; entryPaths: string[] }[] = []
  try {
    await server.listen()
    const address = server.httpServer?.address()
    assert.ok(address && typeof address !== 'string')
    browser = await chromium.launch({ channel: 'chrome', headless: true, env: executionEnvironment() })
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/api/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname
      if (path === '/api/auth/status') return route.fulfill({ json: { configured: true, authenticated: true, login: 'fixture', userId: 7 } })
      if (path === '/api/copilot/models' || path === '/api/models') return route.fulfill({ json: { defaultModelId: 'auto', models: [{ id: 'auto', name: 'Auto', vision: true }] } })
      if (path === '/api/tasks') return route.fulfill({ json: { items: [], busy: false } })
      if (request.method() === 'GET' && path === root) return route.fulfill({ json: [project] })
      if (request.method() === 'GET' && path === `${root}/${projectId}`) return route.fulfill({ json: project })
      if (request.method() === 'PATCH' && path === `${root}/${projectId}/preview`) {
        const body = request.postDataJSON() as { origin: string; entryPaths: string[] }
        submissions.push(body)
        if (body.entryPaths.some(path => path.includes('evil.invalid'))) return route.fulfill({ status: 400, json: { error: '完整业务入口需属于现有系统地址' } })
        project.preview = { origin: body.origin, generation: project.preview!.generation + 1, entryPaths: body.entryPaths.map(path => path.startsWith('/') ? path : new URL(path).pathname + new URL(path).search) }
        project.version++
        return route.fulfill({ json: project })
      }
      errors.push(`${request.method()} ${path}`)
      return route.fulfill({ status: 400, json: { error: 'Unexpected fixture endpoint' } })
    })
    await page.goto(`http://127.0.0.1:${address.port}/requirements/${projectId}`, { waitUntil: 'networkidle' })
    const entries = page.getByRole('textbox', { name: '完整业务入口（可选，每行一个）', exact: true })
    await entries.fill('https://tmp.test.sunmi.com/plans?projectId=42\n/plans/detail?projectId=42&testPlanId=7')
    await page.getByRole('button', { name: '保存取证地址', exact: true }).focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => project.preview!.generation).toBe(2)
    assert.deepEqual(submissions[0].entryPaths, ['https://tmp.test.sunmi.com/plans?projectId=42', '/plans/detail?projectId=42&testPlanId=7'])
    await expect(entries).toHaveValue('/plans?projectId=42\n/plans/detail?projectId=42&testPlanId=7')
    for (const width of [1440, 1367, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 })
      await entries.focus()
      assert.equal(await entries.evaluate(element => element.matches(':focus-visible')), true)
      const box = await entries.boundingBox()
      assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      await page.screenshot({ path: join(temporary, `capture-entry-${width}.png`), fullPage: true })
    }
    await entries.fill('https://evil.invalid/plans?projectId=42')
    await page.getByRole('button', { name: '保存取证地址', exact: true }).click()
    await expect(page.getByRole('region', { name: '现有系统取证', exact: true }).getByRole('alert')).toContainText('完整业务入口需属于现有系统地址')
    await expect(entries).toHaveValue('https://evil.invalid/plans?projectId=42')
    assert.equal(project.preview!.generation, 2)
    assert.deepEqual(errors, [])
  } finally { await browser?.close(); await server.close(); rmSync(temporary, { recursive: true, force: true }) }
})

test('dual PRD editions switch with pointer and keyboard, preserve mappings, fit six widths and download both Word files', { timeout: 120000 }, async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'requirements-dual-prd-ui-'))
  const server = await createServer({ configFile: false, envDir: false, cacheDir: join(temporary, '.vite'), plugins: [react()], server: { host: '127.0.0.1', port: 0, watch: null } })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  try {
    await server.listen()
    const address = server.httpServer?.address()
    assert.ok(address && typeof address !== 'string')
    const origin = `http://127.0.0.1:${address.port}`
    browser = await chromium.launch({ channel: 'chrome', headless: true, env: executionEnvironment() })
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const dual = dualPrdFixture(prd)
    dual.requirements[0].title += '（包含多个约束的较长中文功能标题，用于验证多行排版与编号不会发生重叠）'
    const revision = { id: 'dual-revision', createdAt: at, confirmedAt: at, prd: dual, screens: structuredClone(screens), screenshots: screens.map(screen => ({ screenId: screen.id, storageKey: `${screen.id}.png`, sha256: 'fixture' })) }
    const project: RequirementProject = { schemaVersion: 1, id: projectId, ownerId: 7, version: 1, title: '隔离双模板 PRD', description: '订单需求', modelId: 'auto', createdAt: at, updatedAt: at, status: 'design_review', sources: [{ id: 'S1', name: 'source.md', kind: 'file', sha256: 'fixture', sizeBytes: 12 }], evidence: [], questions: [], decisions: [], jobs: [{ id: 'analysis', stage: 'analyze', status: 'succeeded', startedAt: at }], events: [{ id: 'analysis', at, text: 'analysis:analysis' }, { id: 'prd', at, text: `prd:${revision.id}` }], revisions: [revision] }
    const review: NonNullable<RequirementProject['revisions'][number]['businessReview']> = { revisionId: revision.id, changes: [
      { requirementId: 'REQ1', kind: '新增', scope: 'ui', text: '提交后显示订单号', basis: '返回订单号', screenIds: ['screen1'] },
      { requirementId: 'REQ1', kind: '删除', scope: 'logic', text: '取消重复记录写入', basis: '保存后可查询', screenIds: [] },
      { requirementId: 'REQ2', kind: '变更', scope: 'ui', text: '修改条件后只显示匹配订单', basis: '展示匹配结果', screenIds: ['screen2'] },
    ], pending: [{ requirementId: 'REQ2', text: '历史订单的适用范围尚待确认' }] }
    const artwork = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
    await artwork.setContent('<html lang="zh"><style>body{margin:0;font:22px sans-serif;color:#203a32;background:#f4f7f6}header{padding:24px 48px;background:#1f463a;color:white}main{margin:48px}section{padding:32px;background:white;border:1px solid #ccd7d3}p{padding:16px;border-bottom:1px solid #e2e8e4}</style><header>订单管理</header><main><h1>订单详情</h1><section><h2>提交结果</h2><p>订单号　 SO-2026-001</p><p>订单状态　 已提交</p></section></main></html>')
    const savedOrder = await artwork.screenshot()
    await artwork.locator('h1').evaluate(node => { node.textContent = '检索订单' }); await artwork.locator('h2').evaluate(node => { node.textContent = '匹配结果' })
    const matchingOrders = await artwork.screenshot(); await artwork.close()
    let submissions = 0
    let failImages = false
    const exports: string[] = [], violations: string[] = [], errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/api/**', async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname
      const reply = (json: unknown, status = 200) => route.fulfill({ json, status })
      if (path === '/api/auth/status') return reply({ configured: true, authenticated: true, login: 'fixture', userId: 7 })
      if (path === '/api/copilot/models' || path === '/api/models') return reply({ defaultModelId: 'auto', models: [{ id: 'auto', name: 'Auto', vision: true }] })
      if (path === '/api/tasks') return reply({ items: [], busy: false })
      if (request.method() === 'GET' && path === root) return reply([project])
      if (request.method() === 'GET' && path === `${root}/${projectId}`) {
        if (project.jobs.at(-1)?.status === 'running') { project.jobs.at(-1)!.status = 'succeeded'; project.revisions[0].businessReview = review; project.version++ }
        return reply(project)
      }
      if (request.method() === 'POST' && path === `${root}/${projectId}/jobs`) {
        assert.deepEqual(request.postDataJSON(), { stage: 'business-review', revisionId: revision.id, version: project.version })
        submissions++; project.jobs.push({ id: 'review', stage: 'business-review', revisionId: revision.id, status: 'running', startedAt: at }); project.version++
        return reply(project)
      }
      if (path.includes('/screenshots/')) return failImages ? route.fulfill({ status: 503, body: 'Isolated screenshot failure' }) : route.fulfill({ contentType: 'image/png', body: path.endsWith('screen2') ? matchingOrders : savedOrder })
      if (path.endsWith('/exports')) {
        assert.equal(url.searchParams.get('scope'), 'prd')
        assert.equal(url.searchParams.get('format'), 'zip')
        assert.equal(url.searchParams.get('revision'), revision.id)
        exports.push(url.search)
        return route.fulfill({ contentType: 'application/zip', body: Buffer.from(zipSync({ '业务评审版.docx': strToU8('Isolated business Word'), '开发规格版.docx': strToU8('Isolated development Word') })) })
      }
      violations.push(`${request.method()} ${path}`)
      return reply({ error: 'Unexpected endpoint' }, 404)
    })
    await page.goto(`${origin}/requirements/${projectId}`, { waitUntil: 'networkidle' })
    await expect(page.getByText(/本修订尚未整理业务变更清单/)).toBeVisible()
    assert.equal(submissions, 0)
    await page.getByRole('button', { name: '整理业务变更', exact: true }).click()
    await expect(page.locator('.business-note-text').first()).toHaveText('提交后显示订单号', { timeout: 10000 })
    assert.equal(submissions, 1)
    for (const width of [1440, 1367, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 })
      await page.goto(`${origin}/requirements/${projectId}`, { waitUntil: 'networkidle' })
      const mobilePrd = page.getByRole('button', { name: 'PRD', exact: true })
      if (await mobilePrd.isVisible()) await mobilePrd.click()
      const pane = page.locator('.requirements-prd-pane')
      const business = pane.getByRole('radio', { name: '业务评审版', exact: true })
      const development = pane.getByRole('radio', { name: '开发规格版', exact: true })
      await expect(business).toBeChecked()
      await expect(pane).not.toContainText('验收标准：')
      await expect(pane).not.toContainText('FR-01')
      await expect(page.getByRole('link', { name: 'DOCX', exact: true })).toHaveCount(0)
      const target = pane.locator('[data-prd-requirement="REQ2"]')
      const change = target.getByRole('button', { name: /修改条件后只显示匹配订单/ })
      await change.click()
      await expect(change).toHaveAttribute('aria-pressed', 'true')
      await development.click()
      await expect(development).toBeChecked()
      await expect(development).toBeFocused()
      await expect(target).toContainText('FR-02')
      await expect(target).toContainText('验收标准：')
      const anchorOffset = await target.evaluate(element => element.getBoundingClientRect().top - element.closest('.requirements-prd-pane')!.getBoundingClientRect().top)
      assert.ok(Math.abs(anchorOffset - 16) < 3, `${width}: switching lost function anchor ${anchorOffset}`)
      await development.press('ArrowLeft')
      await expect(business).toBeChecked()
      await expect(business).toBeFocused()
      await expect(pane).not.toContainText('验收标准：')
      await business.press('ArrowRight')
      await expect(development).toBeChecked()
      await expect(development).toBeFocused()
      await pane.evaluate(element => { element.scrollTop = 0 })
      const bounds = await pane.getByRole('group', { name: 'PRD 版本' }).boundingBox()
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1, `${width}: edition controls overflow`)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)
      assert.equal(overflow, false, `${width}: horizontal overflow`)
      await page.screenshot({ path: join(temporary, `dual-prd-development-${width}.png`), fullPage: true })
      const download = page.waitForEvent('download')
      await page.getByRole('button', { name: '导出 PRD', exact: true }).click()
      assert.equal((await download).suggestedFilename(), `prd-${projectId}-${revision.id}.zip`)
      await expect(page.getByRole('status').filter({ hasText: '业务评审版和开发规格版' })).toBeVisible()
      await business.click()
      const trigger = page.getByRole('button', { name: '宽屏评审', exact: true })
      await trigger.click()
      const dialog = page.locator('dialog[data-business-focus]:modal'), left = dialog.getByRole('region', { name: '设计评审' }), right = dialog.getByRole('region', { name: 'PRD 评审' })
      await expect(dialog.getByRole('heading', { name: '审阅模式' })).toHaveCount(0)
      await expect(dialog.getByRole('slider')).toHaveCount(0)
      await expect(dialog.getByRole('group', { name: 'PRD 版本' })).toHaveCount(0)
      await expect(dialog.getByRole('button', { name: '导出 PRD' })).toHaveCount(0)
      assert.equal(await dialog.evaluate(element => getComputedStyle(element, '::backdrop').backdropFilter.includes('blur(')), true)
      const viewport = await dialog.boundingBox(); assert.ok(viewport && viewport.x === 0 && viewport.y === 0 && viewport.width === width && viewport.height === 1000)
      if (width > 760) {
        const designBox = await left.boundingBox(), noteBox = await right.boundingBox()
        assert.ok(designBox && noteBox && designBox.x + designBox.width <= noteBox.x + 1 && designBox.width > noteBox.width, `${width}: design must be on the left`)
        assert.equal(await right.evaluate(element => getComputedStyle(element).borderLeftStyle), 'dashed')
      }
      for (const [kind, color] of [['新增', 'rgb(20, 99, 63)'], ['变更', 'rgb(129, 77, 6)'], ['删除', 'rgb(166, 50, 72)']]) await expect(right.locator(`[data-kind="${kind}"] .business-note-text`)).toHaveCSS('color', color)
      await right.getByRole('button', { name: /取消重复记录写入/ }).click()
      if (width <= 760) await dialog.getByRole('radio', { name: '设计', exact: true }).check()
      await expect(left).toContainText('仅调整后台逻辑，无界面设计稿')
      await expect(left.locator('img')).toHaveCount(0)
      if (width <= 760) await dialog.getByRole('radio', { name: 'PRD', exact: true }).check()
      const directory = right.getByLabel('业务评审目录', { exact: true }); await directory.click()
      const menu = right.getByRole('navigation', { name: '业务变更目录' }), menuBox = await menu.boundingBox(), container = await right.boundingBox()
      assert.ok(menuBox && container && menuBox.x >= container.x && menuBox.x + menuBox.width <= Math.min(width, container.x + container.width) + 1)
      await page.screenshot({ path: join(temporary, `business-directory-${width}.png`) })
      await menu.getByRole('button', { name: '检索订单' }).click()
      await right.getByRole('button', { name: /修改条件后只显示匹配订单/ }).focus(); await page.keyboard.press('Enter')
      assert.equal(await right.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true)
      await page.screenshot({ path: join(temporary, `business-notes-${width}.png`) })
      if (width <= 760) await dialog.getByRole('radio', { name: '设计', exact: true }).check()
      const image = left.locator('img'); await expect(image).toHaveAttribute('src', /screenshots\/screen2\?revision=dual-revision/)
      await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(1600)
      await page.screenshot({ path: join(temporary, `business-design-${width}.png`) })
      if (width === 1440) await dialog.getByRole('button', { name: '关闭宽屏评审' }).click(); else await page.keyboard.press('Escape')
      await expect(trigger).toBeFocused()
    }
    assert.equal(exports.length, 6)
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('radio', { name: '开发规格版' }).click()
    await page.getByRole('button', { name: '宽屏评审', exact: true }).click()
    const modal = page.getByRole('dialog', { name: '审阅模式', exact: true })
    await expect(modal.locator('.requirements-prd-pane')).toContainText('验收标准：')
    await modal.getByRole('radio', { name: '业务评审版' }).click()
    await expect(modal.locator('.requirements-prd-pane')).not.toContainText('验收标准：')
    await page.keyboard.press('Escape')
    delete project.revisions[0].confirmedAt
    project.status = 'prd_review'
    project.version++
    await page.reload({ waitUntil: 'networkidle' })
    await page.getByRole('button', { name: '更多文档视图', exact: true }).click()
    await page.getByRole('menuitem', { name: '编辑 JSON', exact: true }).click()
    await page.getByRole('textbox', { name: 'PRD JSON' }).fill(JSON.stringify(prd))
    await page.getByRole('button', { name: '保存 PRD', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('不能移除 templateVersion')
    await page.getByRole('button', { name: '放弃编辑', exact: true }).click()
    failImages = true
    await page.reload({ waitUntil: 'networkidle' })
    await expect(page.getByRole('alert').filter({ hasText: '设计稿截图加载失败' }).first()).toBeVisible()
    assert.deepEqual(violations, [])
    assert.deepEqual(errors, [])
  } finally { await browser?.close(); await server.close(); if (process.env.KEEP_UI_SCREENSHOTS) console.log(temporary); else rmSync(temporary, { recursive: true, force: true }) }
})

test('prototype adjustment shows asynchronous receipts, polling errors, progress and persistent terminal states inside its modal', { timeout: 120000 }, async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'requirements-adjustment-feedback-'))
  const server = await createServer({ configFile: false, envDir: false, cacheDir: join(temporary, '.vite'), plugins: [react()], server: { host: '127.0.0.1', port: 0, watch: null } })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  let releaseSubmission!: () => void
  const submissionGate = new Promise<void>(resolve => { releaseSubmission = resolve })
  try {
    await server.listen()
    const address = server.httpServer?.address()
    assert.ok(address && typeof address !== 'string')
    const origin = `http://127.0.0.1:${address.port}`
    browser = await chromium.launch({ channel: 'chrome', headless: true, env: executionEnvironment() })
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const project: RequirementProject = {
      schemaVersion: 1, id: projectId, ownerId: 7, version: 1, title: '隔离异步原型任务', description: '订单需求', modelId: 'auto', createdAt: at, updatedAt: at, status: 'design_review',
      sources: [{ id: 'S1', name: 'source.md', kind: 'file', sha256: 'fixture', sizeBytes: 12 }], evidence: [], questions: [], decisions: [],
      jobs: [{ id: 'analysis', stage: 'analyze', status: 'succeeded', startedAt: at }],
      events: [{ id: 'analysis', at, text: 'analysis:analysis' }, { id: 'prd', at, text: 'prd:original' }],
      revisions: [{ id: 'original', createdAt: at, confirmedAt: at, prd: structuredClone(prd), screens: screens.map(screen => ({ ...screen, html: `<main data-requirement-id="${screen.requirementIds[0]}">Original preview</main>` })) }],
    }
    const submissions: Record<string, unknown>[] = []
    let rejectReads = false
    const violations: string[] = []
    await page.route('**/api/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname
      const reply = (json: unknown, status = 200) => route.fulfill({ json, status })
      if (path === '/api/auth/status') return reply({ configured: true, authenticated: true, login: 'fixture', userId: 7 })
      if (path === '/api/copilot/models' || path === '/api/models') return reply({ defaultModelId: 'auto', models: [{ id: 'auto', name: 'Auto', vision: true }] })
      if (path === '/api/tasks') return reply({ items: [], busy: false })
      if (path === root && request.method() === 'GET') return reply([project])
      if (path === `${root}/${projectId}` && request.method() === 'GET') return rejectReads ? reply({ error: 'Fixture polling unavailable' }, 503) : reply(project)
      if (request.method() === 'POST' && (path === `${root}/${projectId}/jobs` || path.endsWith('/cancel'))) {
        const body = request.postDataJSON() as Record<string, unknown>
        assert.equal(body.version, project.version)
        if (path.endsWith('/cancel')) {
          project.jobs.at(-1)!.status = 'cancelled'
          project.jobs.at(-1)!.endedAt = new Date().toISOString()
          project.status = 'cancelled'
        } else {
          submissions.push(body)
          await submissionGate
          const startedAt = new Date().toISOString()
          project.jobs.push({ id: `async-adjustment-${submissions.length}`, stage: 'design', status: 'running', startedAt })
          project.status = 'running'
          project.events.push({ id: `accepted-${submissions.length}`, at: startedAt, text: '原型 UI 调整：SDK 已接收请求，等待模型响应' })
        }
        project.version++
        return reply(project, path.endsWith('/cancel') ? 200 : 202)
      }
      violations.push(`${request.method()} ${path}`)
      return reply({ error: 'Unexpected endpoint' }, 404)
    })
    await page.goto(`${origin}/requirements/${projectId}`, { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: '调整原型', exact: true }).click()
    const modal = page.getByRole('dialog', { name: '原型调整', exact: true })
    const status = modal.getByRole('region', { name: '设计任务执行状态' })
    const instruction = '请调整字段布局，保留已经确认的需求和全部状态。'.repeat(100)
    await modal.getByRole('textbox', { name: '原型修改意见' }).fill(instruction)
    await modal.getByRole('button', { name: '发送并调整原型', exact: true }).click()
    await expect.poll(() => submissions.length).toBe(1)
    await expect(status).toContainText('正在提交调整请求')
    await expect(modal.getByRole('button', { name: '正在提交…', exact: true })).toBeDisabled()
    rejectReads = true
    releaseSubmission()
    await expect(status).toContainText('任务已接收')
    await expect(status).toContainText('async-adjustment-1')
    await expect(status.getByRole('progressbar', { name: '设计任务进度' })).toBeVisible()
    await expect(modal.getByRole('alert')).toContainText('Fixture polling unavailable', { timeout: 10000 })
    await expect(modal.getByRole('alert')).toContainText('后台任务可能仍在执行')
    assert.equal(submissions.length, 1)
    assert.equal(submissions[0].instruction, instruction)
    rejectReads = false
    project.events.push({ id: 'retry', at: new Date().toISOString(), text: '原型静态检查未通过，自动重试 1/1：携带失败原因，原稿未变更' })
    project.version++
    await modal.getByRole('button', { name: '重新读取状态', exact: true }).click()
    await expect(status).toContainText('自动重试 1/1')
    await expect(modal.getByRole('alert')).toHaveCount(0)
    for (const width of [1440, 1367, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 })
      await status.scrollIntoViewIfNeeded()
      assert.equal(await modal.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true)
      const bounds = await modal.boundingBox()
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      await page.screenshot({ path: join(temporary, `adjustment-feedback-${width}.png`), fullPage: true })
    }
    const finish = (result: 'succeeded' | 'failed' | 'interrupted') => {
      const job = project.jobs.at(-1)!
      job.status = result; job.endedAt = new Date().toISOString()
      project.status = result === 'succeeded' ? 'design_review' : result
      if (result === 'failed') job.error = 'Fixture static validation failed; original preserved'
      project.version++
    }
    project.revisions.push({ ...structuredClone(project.revisions[0]), id: 'adjusted', screens: project.revisions[0].screens.map(screen => ({ ...screen, id: `${screen.id}-adjusted`, html: '<main>Adjusted asynchronously</main>' })) })
    project.events.push({ id: 'updated', at: new Date().toISOString(), text: 'prd:adjusted' })
    finish('succeeded')
    await expect(status).toContainText('最近设计任务已完成', { timeout: 10000 })
    await expect(modal.getByRole('log')).toContainText('原型和各状态截图已更新')
    assert.equal(await modal.getByRole('log').evaluate(element => element.scrollTop + element.clientHeight >= element.scrollHeight - 2), true)
    await expect(modal.frameLocator('iframe').getByText('Adjusted asynchronously')).toBeVisible()
    await page.reload({ waitUntil: 'networkidle' })
    await page.getByRole('radio', { name: '设计', exact: true }).check()
    await page.getByRole('button', { name: '调整原型', exact: true }).click()
    await expect(status).toContainText('最近设计任务已完成')
    assert.equal(submissions.length, 1)
    for (const result of ['failed', 'cancelled', 'interrupted'] as const) {
      await modal.getByRole('textbox', { name: '原型修改意见' }).fill(`仅本轮修改：${result}`)
      await modal.getByRole('button', { name: '发送并调整原型', exact: true }).click()
      await expect(status).toContainText('任务已接收')
      assert.equal(submissions.at(-1)!.instruction, `仅本轮修改：${result}`)
      if (result === 'cancelled') await modal.getByRole('button', { name: '取消任务', exact: true }).click()
      else finish(result)
      await expect(status).toContainText(result === 'failed' ? '设计任务失败' : result === 'cancelled' ? '设计任务已取消' : '设计任务已中断', { timeout: 10000 })
      if (result === 'failed') await expect(modal.getByRole('alert')).toContainText('Fixture static validation failed')
      assert.equal(project.revisions.length, 2)
    }
    assert.equal(submissions.length, 4)
    assert.deepEqual(violations, [])
  } finally {
    releaseSubmission()
    await browser?.close(); await server.close()
    if (process.env.KEEP_UI_SCREENSHOTS === '1') console.log(`Adjustment feedback screenshots: ${temporary}`)
    else rmSync(temporary, { recursive: true, force: true })
  }
})
screens[0].html += '<section data-requirement-id="REQ1"><details><summary>Static details</summary>Hidden content</details><label><input id="static-check" type="checkbox">Static check</label><input id="static-text" aria-label="Static text" value="Original"><textarea aria-label="Static area">Original area</textarea><select aria-label="Static select"><option>First</option><option>Second</option></select><form><input value="Form data"><button>Static submit</button></form></section>'
screens[1].html += '<svg data-requirement-id="REQ2" viewBox="0 0 24 24" width="48" height="48" aria-label="Static chart"><circle cx="12" cy="12" r="10" fill="#287650" /></svg>'
screens[1].html = `<style>body{margin:0;min-height:100vh}.fluid-table{width:100%;table-layout:fixed}.fluid-table td{width:25%}@media(max-width:1000px){.fluid-table{font-size:30px}}</style><main style="width:100%;min-height:1800px;background:#f2f6f4">${screens[1].html}<table class="fluid-table"><tr><td>CASE-1041</td><td>Payment successful</td><td>High priority</td><td><span class="fluid-actions">View Edit Move Delete</span></td></tr></table><button data-requirement-id="REQ2" style="display:block;margin-left:1100px;width:160px">Right edge</button><footer style="margin-top:1400px">Design bottom</footer></main>`

test('requirements real router: strict mocked contracts, revisions, safe previews and four responsive widths', { timeout: 180000 }, async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'requirements-workspace-ui-'))
  const server = await createServer({ configFile: false, envDir: false, cacheDir: join(temporary, '.vite'), plugins: [react()], server: { host: '127.0.0.1', port: 0, watch: null } })
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  let releaseExport: (() => void) | undefined
  try {
    await server.listen()
    const address = server.httpServer?.address()
    assert.ok(address && typeof address !== 'string')
    const origin = `http://127.0.0.1:${address.port}`
    browser = await chromium.launch({ channel: 'chrome', headless: true, env: executionEnvironment() })
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    const page = await context.newPage()
    let project: RequirementProject = { schemaVersion: 1, id: projectId, ownerId: 7, version: 1, title: '隔离需求项目', description: '订单需求', modelId: 'auto', createdAt: at, updatedAt: at, status: 'draft', sources: [], evidence: [], questions: [], decisions: [], revisions: [], jobs: [], events: [] }
    let created = false
    let analyzeCount = 0
    let prdCount = 0
    let authReads = 0
    let failSave = true
    let heldJob = false
    let adjustmentCount = 0
    const prdExports: string[] = []
    let exportGate: Promise<void> | undefined
    let prdExportError: string | undefined
    const writes: { path: string; body: Record<string, unknown> }[] = []
    const violations: string[] = []
    const external: string[] = []
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) { if (request.frame().parentFrame()) external.push(url.href); return route.abort() }
      const path = url.pathname
      if (!path.startsWith('/api/')) return route.continue()
      const reply = (json: unknown, status = 200) => route.fulfill({ json, status })
      if (path === '/api/auth/status') { authReads++; return reply({ configured: true, authenticated: true, login: 'fixture', userId: 7 }) }
      if (path === '/api/copilot/models' || path === '/api/models') return reply({ defaultModelId: 'auto', models: [{ id: 'auto', name: 'Auto', vision: true }] })
      if (path === '/api/tasks') return reply({ items: [], busy: false })
      if (path.includes('/exports')) {
        assert.ok(project.revisions.some(revision => revision.id === url.searchParams.get('revision')))
        if (url.searchParams.get('scope') === 'prd') {
          assert.equal(url.searchParams.get('format'), 'docx')
          const revision = project.revisions.find(revision => revision.id === url.searchParams.get('revision'))!
          prdExports.push(revision.id)
          if (exportGate) await exportGate
          if (prdExportError) return reply({ error: prdExportError }, 409)
          if (!revision.screens.length || revision.screenshots?.length !== revision.screens.length) return reply({ error: '当前修订缺少完整的原型截图，请先生成或验证设计后再导出 PRD。' }, 409)
          return route.fulfill({ contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', body: 'isolated Word fixture' })
        }
        return route.fulfill({ contentType: 'application/octet-stream', headers: { 'Content-Disposition': 'attachment; filename="requirements.txt"' }, body: `fixture ${url.searchParams.get('format')}` })
      }
      if (path.includes('/screenshots/')) return route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0AAAAABJRU5ErkJggg==', 'base64') })
      if (request.method() === 'GET') {
        if (path === root) return reply(created ? [project] : [])
        if (path === `${root}/${projectId}`) return reply(project)
        if (project.jobs.some(job => path === `${root}/${projectId}/jobs/${job.id}/trace`)) return reply({ entries: [], hasMore: false })
        if (project.jobs.some(job => path === `${root}/${projectId}/jobs/${job.id}/stream`)) return route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' })
        violations.push(`Unexpected GET ${path}`); return reply({ error: 'Unexpected endpoint' }, 404)
      }
      if (request.headers()['content-type']?.startsWith('multipart/form-data')) {
        const body = request.postDataBuffer()!.toString()
        assert.match(body, /name="version"/)
        assert.match(body, new RegExp(`\\r\\n${project.version}\\r\\n`))
        assert.match(body, /filename="source.md"/)
        assert.doesNotMatch(body, /name="expectedVersion"/)
        project.sources.push({ id: 'S1', name: 'source.md', kind: 'file', sha256: 'fixture', sizeBytes: 12 })
        project.events.push({ id: `E${project.version}`, at, text: 'inputs:changed' }); project.version++
        return reply(project)
      }
      const body = request.postDataJSON() as Record<string, unknown>
      const previousRevision = project.revisions.at(-1)?.id
      writes.push({ path, body })
      const suffix = path.slice(`${root}/${projectId}`.length)
      const allowed = path === root ? ['title', 'description', 'modelId'] : /\/login$/.test(suffix) ? ['version', 'action'] : suffix === '/preview' ? ['version', 'origin', 'entryPaths'] : suffix === '/jobs' ? ['version', 'stage', 'instruction', 'screenId'] : suffix === '/sources' ? ['version', 'url'] : suffix === '/answers' ? ['version', 'answers'] : suffix === '/prd' ? ['version', 'prd'] : suffix === '/confirm' ? ['version', 'target'] : suffix === '/revisions' ? ['version', 'instruction'] : /\/cancel$/.test(suffix) ? ['version'] : []
      if (!allowed.length || Object.keys(body).some(key => !allowed.includes(key))) { violations.push(`Invalid fields ${path}: ${Object.keys(body)}`); return reply({ error: 'Invalid request fields' }, 400) }
      if (path === root) {
        project.title = String(body.title); project.description = String(body.description); created = true
        return reply(project, 201)
      }
      if (body.version !== project.version) { violations.push('Stale version'); return reply({ error: '版本冲突' }, 409) }
      if (suffix.endsWith('/login')) {
        assert.ok(project.jobs.at(-1)?.interaction)
        if (body.action === 'open') project.jobs.at(-1)!.interaction!.phase = 'opened'
        else { assert.equal(body.action, 'continue'); delete project.jobs.at(-1)!.interaction }
      } else if (suffix === '/preview') {
        assert.equal(request.method(), 'PATCH')
        if (body.origin === '') delete project.preview
        else project.preview = { origin: String(body.origin), generation: (project.preview?.generation ?? 0) + 1 }
      } else if (suffix === '/sources') {
        project.sources.push({ id: 'S2', name: String(body.url), url: String(body.url), kind: 'url', sha256: 'fixture', sizeBytes: 0 })
        project.events.push({ id: `E${project.version}`, at, text: 'inputs:changed' })
      } else if (suffix === '/answers') {
        const prdClarification = requirementPrdClarification(project)
        for (const answer of body.answers as { questionId: string; answer: string }[]) project.decisions.push({ question: project.questions.find(question => question.id === answer.questionId)!, answer: answer.answer, at })
        project.events.push({ id: `E${project.version}`, at, text: prdClarification ? 'prd:inputs_changed' : 'inputs:changed' }); project.status = 'draft'
      } else if (suffix === '/prd') {
        assert.equal(request.method(), 'PATCH')
        if (failSave) { failSave = false; return reply({ error: '模拟保存失败' }, 400) }
        project.revisions.push({ id: 'edited', createdAt: at, prd: body.prd as StructuredPrd, screens: [] })
      } else if (suffix === '/confirm') {
        if (body.target === 'prd') project.revisions.at(-1)!.confirmedAt = at
        else { project.revisions.at(-1)!.designConfirmedAt = at; project.status = 'completed' }
      } else if (suffix === '/revisions') {
        project.revisions.push({ id: 'requested', createdAt: at, prd: structuredClone(project.revisions.at(-1)!.prd), screens: [] })
        project.events.push({ id: `E${project.version}`, at, text: 'inputs:changed' }); project.status = 'draft'
      } else if (suffix.endsWith('/cancel')) {
        delete project.jobs.at(-1)!.interaction
        project.jobs.at(-1)!.status = 'cancelled'; project.status = 'cancelled'
      } else if (suffix === '/jobs') {
        assert.ok(!body.instruction || body.stage === 'analyze' || (body.stage === 'design' && body.screenId))
        const id = `J${project.jobs.length}`
        project.jobs.push({ id, stage: body.stage as 'analyze', status: heldJob ? 'running' : 'succeeded', startedAt: at })
        if (heldJob) project.status = 'running'
        else if (body.stage === 'analyze') {
          analyzeCount++; project.events.push({ id: `E${project.version}`, at, text: `analysis:${id}` })
          project.questions = analyzeCount === 1 ? [{ id: 'Q1', priority: 'P0', text: '允许重复订单吗？', impact: '影响唯一性', choices: ['不允许', '允许'], recommendation: '不允许' }] : []
          project.status = project.questions.length ? 'needs_input' : 'draft'
        } else if (body.stage === 'prd') {
          prdCount++
          if (prdCount === 1) {
            project.jobs.at(-1)!.endedAt = at
            project.questions = [{ id: 'PRD-Q', priority: 'P0', text: '这是独立新增页面吗？', impact: '确定取证范围', choices: ['独立新增', '已有调整'], recommendation: '独立新增' }]
            project.events.push({ id: `scope-${id}`, at, text: 'PRD 范围待确认：请回答澄清问题，补充资料后重新分析；未生成或覆盖 PRD' })
            project.status = 'needs_input'
          } else {
            project.revisions.push({ id: 'original', createdAt: at, prd: structuredClone(prd), screens: [] }); project.status = 'prd_review'
          }
        } else if (body.stage === 'design') {
          if (body.screenId) {
            assert.equal(body.screenId, 'screen1')
            adjustmentCount++
            assert.equal(body.instruction, adjustmentCount === 1 ? '调整字段间距，保留其他页面' : '标题再紧凑一些')
            const previous = structuredClone(project.revisions.at(-1)!)
            project.revisions.push({ ...previous, id: `adjusted-${adjustmentCount}`, screens: previous.screens.map(screen => screen.title === screens[0].title ? { ...screen, html: screen.html + `<p>Adjusted ${adjustmentCount}</p>` } : screen), screenshots: previous.screens.map(screen => ({ screenId: screen.id, sha256: `fixture-${adjustmentCount}`, storageKey: `fixture-${adjustmentCount}` })) })
          } else project.revisions.push({ ...structuredClone(project.revisions.at(-1)!), id: 'designed', screens: [...structuredClone(screens), { ...structuredClone(screens[0]), id: 'screen-empty', state: '无数据', html: '<main data-requirement-id="REQ1">暂无订单</main>' }] })
          project.status = 'design_review'
        } else if (body.stage === 'validate') {
          const validation = { at, errors: [], artifactVersion: 1, allScreensValidated: true, interactionVerified: false, mode: 'static-script-disabled', screens: screens.map(screen => ({ screenId: screen.id, visual: 'passed', interaction: 'not_verified' })), limitations: ['Fixture: JavaScript disabled; static screenshots only.'] }
          project.revisions.push({ ...structuredClone(project.revisions.at(-1)!), id: 'validated', screens: [{ ...structuredClone(screens[0]), html: '<script>fetch("https://forbidden.invalid/credentials")</script><button>Unsafe</button>' }, structuredClone(screens[1])], screenshots: screens.map(screen => ({ screenId: screen.id, sha256: 'fixture', storageKey: 'fixture' })), validation })
        }
      }
      if (project.revisions.at(-1)?.id && project.revisions.at(-1)!.id !== previousRevision) project.events.push({ id: `revision-${project.version}`, at, text: `prd:${project.revisions.at(-1)!.id}` })
      project.version++
      return reply(project)
    })
    await page.goto(`${origin}/requirements`, { waitUntil: 'networkidle' })
    await page.evaluate(() => { (window as unknown as { requirementsMarker: string }).requirementsMarker = 'same-document' })
    const menuLink = page.getByRole('link', { name: '需求与设计', exact: true })
    await expect(menuLink).toHaveAttribute('aria-current', 'page')
    await page.getByRole('textbox', { name: '项目名称', exact: true }).fill('订单需求项目')
    await page.getByRole('textbox', { name: '需求描述', exact: true }).fill('隔离订单需求说明')
    await page.getByRole('button', { name: '创建项目', exact: true }).click()
    await expect(page.getByRole('heading', { name: '订单需求项目', exact: true })).toBeVisible()
    await page.getByRole('textbox', { name: '现有系统地址', exact: true }).fill('http://localhost:5173')
    await page.getByRole('button', { name: '保存取证地址', exact: true }).click()
    await expect(page.getByText('http://localhost:5173 · 取证版本 1', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '下次重新取证', exact: true }).click()
    await expect(page.getByText('http://localhost:5173 · 取证版本 2', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '停用取证', exact: true }).click()
    await expect(page.getByRole('textbox', { name: '现有系统地址', exact: true })).toHaveValue('')
    const historyPanel = page.getByRole('complementary', { name: '需求项目', exact: true })
    for (const width of [1440, 1367, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 })
      if (width > 768) {
        await expect(historyPanel).toBeVisible()
        const statusCombo = historyPanel.getByRole('combobox', { name: '需求状态筛选', exact: true })
        await statusCombo.click()
        const statusMenu = page.getByRole('listbox', { name: '需求状态筛选', exact: true })
        await expect(statusMenu).toBeVisible()
        const menuBox = await statusMenu.boundingBox(), triggerBox = await statusCombo.boundingBox()
        assert.ok(menuBox && triggerBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= width + 1 && menuBox.y >= 0 && menuBox.y + menuBox.height <= 1001)
        assert.ok(menuBox.y >= triggerBox.y + triggerBox.height - 1 || menuBox.y + menuBox.height <= triggerBox.y + 1)
        await page.screenshot({ path: join(temporary, `requirements-history-expanded-${width}.png`) })
        await statusMenu.press('Escape')
        await expect(statusCombo).toBeFocused()
        await page.getByRole('button', { name: '收起记录列表', exact: true }).click()
        await expect(historyPanel).toBeHidden()
        await page.getByRole('button', { name: '展开记录列表', exact: true }).click()
        await expect(historyPanel).toBeVisible()
      } else {
        await expect(historyPanel).toBeHidden()
        const openToggle = page.getByRole('button', { name: '展开记录列表', exact: true })
        await openToggle.focus()
        await openToggle.press('Enter')
        await expect(historyPanel).toBeVisible()
        const panel = await historyPanel.boundingBox()
        assert.ok(panel && panel.x >= 0 && panel.x + panel.width <= width + 1 && panel.y >= 0 && panel.y + panel.height <= 1001)
        const statusCombo = historyPanel.getByRole('combobox', { name: '需求状态筛选', exact: true })
        await statusCombo.click()
        const statusMenu = page.getByRole('listbox', { name: '需求状态筛选', exact: true })
        const menuBox = await statusMenu.boundingBox(), triggerBox = await statusCombo.boundingBox()
        assert.ok(menuBox && triggerBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= width + 1)
        assert.ok(menuBox.y >= triggerBox.y + triggerBox.height - 1 || menuBox.y + menuBox.height <= triggerBox.y + 1)
        await page.screenshot({ path: join(temporary, `requirements-history-expanded-${width}.png`) })
        await statusMenu.press('Escape')
        await page.keyboard.press('Escape')
        await expect(historyPanel).toBeHidden()
        await expect(openToggle).toBeFocused()
        await openToggle.press('Enter')
        await page.locator('.record-sidebar-backdrop').click({ position: { x: width - 4, y: 20 } })
        await expect(historyPanel).toBeHidden()
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByText('补充文件与链接', { exact: true }).click()
    await page.getByLabel('补充文件', { exact: true }).setInputFiles({ name: 'source.md', mimeType: 'text/markdown', buffer: Buffer.from('order source') })
    await page.getByRole('button', { name: '上传资料', exact: true }).click()
    await expect(page.getByLabel('补充文件', { exact: true })).toHaveValue('')
    await page.getByRole('textbox', { name: '补充链接', exact: true }).fill('https://example.com/spec')
    await page.getByRole('button', { name: '添加链接', exact: true }).click()
    await expect(page.getByRole('textbox', { name: '补充链接', exact: true })).toHaveValue('')
    await page.getByRole('button', { name: '分析需求', exact: true }).click()
    // Phase A: unresolved question automatically opens clarification stage without clicking "去填写答案"
    await page.getByRole('radio', { name: '不允许', exact: true }).check()
    const autoContinueCheck = page.getByRole('checkbox', { name: /自动接着执行/ })
    if (await autoContinueCheck.isVisible() && await autoContinueCheck.isChecked()) await autoContinueCheck.uncheck()
    await page.getByRole('button', { name: '提交已填写答案', exact: true }).click()
    await page.locator('.req-stage-pills button').filter({ hasText: '澄清确认' }).click()
    await expect(page.getByText('已确认决策 · 1', { exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: '允许重复订单吗？', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '分析需求', exact: true }).click()
    await expect(page.getByRole('button', { name: '生成 PRD', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '生成 PRD', exact: true }).click()
    await expect(page.getByText('这些问题来自 PRD 范围与取证阶段。提交全部答案后可直接继续生成 PRD，无需重新分析。', { exact: true })).toBeVisible()
    await page.getByRole('radio', { name: '独立新增', exact: true }).check()
    const autoContinuePrdCheck = page.getByRole('checkbox', { name: /自动接着执行/ })
    if (await autoContinuePrdCheck.isVisible() && await autoContinuePrdCheck.isChecked()) await autoContinuePrdCheck.uncheck()
    await page.getByRole('button', { name: '提交已填写答案', exact: true }).click()
    await expect(page.getByText('PRD 澄清答案已保存，可继续生成 PRD，无需重新分析。', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '继续生成 PRD', exact: true }).first()).toBeEnabled()
    assert.equal(analyzeCount, 2)
    await page.getByRole('button', { name: '继续生成 PRD', exact: true }).first().click()
    // Phase A: new PRD revision automatically lands in PRD artifacts stage without clicking a tab!
    await expect(page.getByRole('button', { name: '确认 PRD', exact: true })).toBeEnabled()
    assert.equal(analyzeCount, 2, 'PRD continuation must not submit another analysis job')
    await page.getByRole('button', { name: '更多文档视图', exact: true }).click()
    await page.getByRole('menuitem', { name: '编辑 JSON', exact: true }).click()
    const editor = page.getByRole('textbox', { name: 'PRD JSON', exact: true })
    const edited = { ...structuredClone(prd), summary: '保存后的新修订' }
    await editor.fill('{ invalid')
    const beforeInvalid = writes.length
    await page.getByRole('button', { name: '保存 PRD', exact: true }).click()
    await expect(page.getByRole('alert')).toBeVisible()
    assert.equal(writes.length, beforeInvalid)
    await editor.fill(JSON.stringify(edited))
    await page.getByRole('button', { name: '保存 PRD', exact: true }).click()
    await expect(page.getByText('模拟保存失败', { exact: true }).first()).toBeVisible()
    await expect(editor).toHaveValue(JSON.stringify(edited))
    await page.getByRole('button', { name: '保存 PRD', exact: true }).click()
    await expect(page.getByText('保存后的新修订', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '确认 PRD', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '确认 PRD', exact: true }).click()
    await page.locator('.requirements-revision-feedback > summary').click()
    await page.getByRole('textbox', { name: '修订意见', exact: true }).fill('尚未提交的修订草稿')
    await page.getByRole('button', { name: '生成设计', exact: true }).click()
    await expect(page.getByRole('button', { name: '调整原型', exact: true })).toBeEnabled()
    for (const width of [1440, 1367, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 })
      if (width < 760) await page.getByRole('radio', { name: '设计', exact: true }).check()
      await page.getByRole('button', { name: '调整原型', exact: true }).click()
      const adjustment = page.getByRole('dialog', { name: '原型调整', exact: true })
      await expect(page.getByRole('textbox', { name: '原型修改意见' })).toBeFocused()
      await page.getByRole('textbox', { name: '原型修改意见' }).fill('')
      await expect(adjustment.getByRole('button', { name: '发送并调整原型' })).toBeDisabled()
      await page.getByRole('textbox', { name: '原型修改意见' }).fill('调整字段间距，保留其他页面')
      await expect(adjustment.getByRole('list', { name: '同步调整状态' }).getByRole('listitem')).toHaveCount(2)
      const stateSelector = adjustment.getByRole('combobox', { name: '原型状态', exact: true })
      await stateSelector.click()
      const stateMenu = adjustment.getByRole('listbox')
      await expect(stateMenu.getByRole('option')).toHaveCount(2)
      const menuBounds = await stateMenu.boundingBox()
      const stateBounds = await stateSelector.boundingBox()
      assert.ok(menuBounds && stateBounds && menuBounds.x >= 0 && menuBounds.x + menuBounds.width <= width + 1 && menuBounds.y >= 0 && menuBounds.y + menuBounds.height <= 1001)
      assert.ok(menuBounds.y >= stateBounds.y + stateBounds.height - 1 || menuBounds.y + menuBounds.height <= stateBounds.y + 1)
      await page.screenshot({ path: join(temporary, `prototype-states-expanded-${width}.png`), fullPage: true })
      await stateMenu.getByRole('option', { name: '无数据', exact: true }).click()
      await expect(adjustment.frameLocator('iframe').getByText('暂无订单', { exact: true })).toBeVisible()
      await stateSelector.click()
      await stateMenu.press('Home'); await stateMenu.press('Enter')
      await expect(stateSelector).toBeFocused()
      await expect(stateSelector).toContainText('默认')
      await stateSelector.click(); await stateMenu.press('Escape')
      await expect(stateSelector).toBeFocused()
      const bounds = await adjustment.boundingBox()
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1)
      assert.equal(await adjustment.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      await page.screenshot({ path: join(temporary, `single-page-adjustment-${width}.png`), fullPage: true })
      await page.keyboard.press('Escape')
      await expect(adjustment).not.toBeVisible()
      await expect(page.getByRole('button', { name: '调整原型', exact: true })).toBeFocused()
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: '调整原型', exact: true }).click()
    const untouched = structuredClone(project.revisions.at(-1)!.screens[1])
    await page.getByRole('button', { name: '发送并调整原型', exact: true }).click()
    await expect(page.getByRole('dialog', { name: '原型调整', exact: true })).toBeVisible()
    await expect(page.getByRole('log', { name: '调整对话记录' })).toContainText('调整字段间距，保留其他页面')
    await expect(page.getByRole('log', { name: '调整对话记录' })).toContainText('原型和各状态截图已更新')
    assert.ok(project.revisions.at(-1)!.screens.filter(screen => screen.title === screens[0].title).every(screen => screen.html.includes('Adjusted 1')))
    assert.equal(project.revisions.at(-1)!.screenshots!.length, 3)
    await page.getByRole('textbox', { name: '原型修改意见' }).fill('标题再紧凑一些')
    await page.getByRole('button', { name: '发送并调整原型', exact: true }).click()
    await expect.poll(() => adjustmentCount).toBe(2)
    await expect(page.getByRole('log', { name: '调整对话记录' }).getByText('原型和各状态截图已更新。', { exact: false })).toHaveCount(2)
    await page.getByRole('button', { name: '关闭原型调整', exact: true }).click()
    assert.deepEqual(project.revisions.at(-1)!.screens[1], untouched)
    await expect(page.getByRole('slider', { name: '设计区域宽度', exact: true })).toHaveValue('56')
    await expect(page.locator('[aria-label="页面关联需求"], [aria-label="页面验收标准"]')).toHaveCount(0)
    const wideTrigger = page.getByRole('button', { name: '宽屏评审', exact: true })
    await wideTrigger.click()
    const reviewModal = page.locator('dialog:modal')
    await expect(reviewModal).toBeVisible()
    const designSelector = page.getByRole('combobox', { name: '设计页面', exact: true, includeHidden: true })
    const prdPane = page.locator('.requirements-prd-pane')
    const settleReading = () => page.evaluate(async () => { for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame) })
    const scrollPrdTo = async (id: string) => {
      await page.locator(`[data-prd-requirement="${id}"]`).evaluate(element => {
        const pane = element.closest<HTMLElement>('.requirements-prd-pane')!
        pane.scrollTop += element.getBoundingClientRect().top - pane.getBoundingClientRect().top - 16
      })
      await settleReading()
    }
    const assertReading = async (id: string) => {
      if (id === 'REQ2') await expect(designSelector).toContainText('检索订单')
      else await expect(designSelector).toHaveText('订单保存页面最长中文标签页')
    }
    const prdState = () => prdPane.evaluate(element => ({
      scrollTop: element.scrollTop,
      selected: Array.from(element.querySelectorAll('[data-selected="true"]'), item => item.getAttribute('data-prd-requirement')),
      focused: element.contains(document.activeElement),
      mobileView: element.closest('.requirements-review')!.getAttribute('data-mobile-view'),
    }))
    const pageContextSummary = reviewModal.locator('.requirements-page-context').first().locator('summary')
    if (await pageContextSummary.count() > 0) await pageContextSummary.click()
    await designSelector.focus()
    for (const id of ['REQ2', 'REQ1', 'REQ2', 'REQ1']) {
      await scrollPrdTo(id)
      await assertReading(id)
      const state = await prdState()
      assert.ok(state.scrollTop >= 0)
      assert.deepEqual(state.selected, [])
      assert.equal(state.focused, false)
      await expect(designSelector).toBeFocused()
      await settleReading()
      assert.deepEqual(await prdState(), state)
      assert.equal(await reviewModal.evaluate(element => element.scrollTop), 0)
    }
    if (await pageContextSummary.count() > 0) await pageContextSummary.click()
    await expect(reviewModal.getByRole('heading', { name: '审阅模式', exact: true })).toBeVisible()
    assert.equal(await page.locator('iframe').count(), 1)
    const modalBounds = await reviewModal.boundingBox()
    assert.ok(modalBounds && modalBounds.width >= 1400 && modalBounds.x >= 0)
    exportGate = new Promise<void>(resolve => { releaseExport = resolve })
    prdExportError = '当前修订缺少完整的原型截图，请先生成或验证设计后再导出 PRD。'
    const writesBeforeExport = writes.length
    const exportBefore = await reviewModal.getByRole('button', { name: '导出 PRD', exact: true }).boundingBox()
    await reviewModal.getByRole('button', { name: '导出 PRD', exact: true }).press('Enter')
    await expect(reviewModal.getByRole('button', { name: '正在导出…', exact: true })).toBeDisabled()
    const exportDuring = await reviewModal.getByRole('button', { name: '正在导出…', exact: true }).boundingBox()
    assert.ok(exportBefore && exportDuring && Math.abs(exportBefore.width - exportDuring.width) < 1 && Math.abs(exportBefore.x - exportDuring.x) < 1)
    await expect(reviewModal.getByRole('status').filter({ hasText: '正在生成 PRD Word 文档' })).toBeVisible()
    releaseExport?.(); exportGate = undefined
    await expect(reviewModal.getByRole('alert')).toContainText('缺少完整的原型截图')
    prdExportError = undefined
    await expect(reviewModal.getByRole('button', { name: '导出 PRD', exact: true })).toBeEnabled()
    assert.equal(prdExports.at(-1), project.revisions.at(-1)!.id)
    assert.equal(writes.length, writesBeforeExport)
    await expect(reviewModal).toBeVisible()
    for (const width of [1440, 1367, 390, 320]) {
      await page.setViewportSize({ width, height: 640 })
      assert.equal(await reviewModal.evaluate(element => element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight <= element.clientHeight + 1), true)
      await page.screenshot({ path: join(temporary, `requirements-prd-export-error-${width}.png`), fullPage: true })
    }
    await reviewModal.getByRole('button', { name: '关闭导出提示', exact: true }).press('Enter')
    await expect(reviewModal.getByRole('button', { name: '导出 PRD', exact: true })).toBeFocused()
    await expect(reviewModal.getByRole('alert')).toHaveCount(0)
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('combobox', { name: '设计页面', exact: true }).click()
    await expect(reviewModal.getByRole('listbox')).toBeVisible()
    await reviewModal.getByRole('listbox').press('Escape')
    await expect(reviewModal).toBeVisible()
    for (const [width, height] of [[1440, 1000], [1367, 1000], [390, 1000], [320, 1000], [1367, 640], [320, 640]]) {
      await page.setViewportSize({ width, height })
      if (width < 760) await page.getByRole('radio', { name: '设计', exact: true }).check()
      const bounds = await reviewModal.boundingBox()
      assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= height)
      assert.equal(await reviewModal.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true)
      assert.equal(await reviewModal.evaluate(element => element.scrollHeight <= element.clientHeight + 1), true)
      if (width < 760) await page.getByRole('radio', { name: 'PRD', exact: true }).check()
      if (await pageContextSummary.count() > 0) await pageContextSummary.click()
      const directoryTrigger = reviewModal.getByRole('button', { name: 'PRD 目录', exact: true })
      const directory = reviewModal.getByRole('navigation', { name: 'PRD 目录', exact: true })
      await expect(directoryTrigger).toHaveAttribute('aria-expanded', 'false')
      await expect(directory).toBeHidden()
      const edge = await reviewModal.locator('.requirements-prd-directory').boundingBox()
      assert.ok(edge)
      await page.mouse.move(edge.x + 5, edge.y + 70)
      await expect(directory).toBeVisible()
      await expect(directoryTrigger).toHaveAttribute('aria-expanded', 'true')
      await directory.getByRole('button', { name: '订单检索', exact: true }).click()
      await expect(reviewModal.locator('[data-prd-module="订单检索"]')).toBeFocused()
      await expect(reviewModal.locator('[data-prd-module="订单检索"]')).toHaveCSS('outline-style', 'none')
      await directory.getByRole('button', { name: '订单检索页面', exact: true }).click()
      await expect(reviewModal.locator('[data-prd-page="B2"]')).toBeFocused()
      await expect(reviewModal.locator('[data-prd-page="B2"]')).toHaveCSS('outline-style', 'none')
      await directory.getByRole('button', { name: '检索订单', exact: true }).click()
      await expect(reviewModal.locator('[data-prd-requirement="REQ2"]')).toBeFocused()
      await expect(reviewModal.locator('[data-prd-requirement="REQ2"]')).toHaveCSS('outline-style', 'none')
      await expect.poll(() => reviewModal.locator('[data-prd-requirement="REQ2"]').evaluate(element => {
        const target = element.getBoundingClientRect()
        const pane = element.closest('.requirements-prd-pane')!.getBoundingClientRect()
        return target.top >= pane.top - 1 && (target.height > pane.height ? target.top <= pane.top + 48 : target.bottom <= pane.bottom + 1)
      })).toBe(true)
      await expect(directory.getByRole('button', { name: '检索订单', exact: true })).toHaveAttribute('aria-current', 'location')
      await assertReading('REQ2')
      const drawerBounds = await directory.boundingBox()
      assert.ok(drawerBounds && drawerBounds.x >= 0 && drawerBounds.x + drawerBounds.width <= width && drawerBounds.y + drawerBounds.height <= height)
      assert.equal(await directory.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true)
      assert.equal(await reviewModal.evaluate(element => element.scrollTop), 0)
      await page.screenshot({ path: join(temporary, `requirements-prd-directory-${width}-${height}.png`), fullPage: true })
      await reviewModal.getByRole('heading', { name: '审阅模式', exact: true }).hover()
      await expect(directory).toBeHidden()
      await page.screenshot({ path: join(temporary, `requirements-prd-directory-located-${width}-${height}.png`), fullPage: true })
      await directoryTrigger.focus()
      await directoryTrigger.press('Enter')
      await expect(directory).toBeVisible()
      await directory.getByRole('button', { name: '检索订单', exact: true }).focus()
      await page.keyboard.press('Escape')
      await expect(directory).toBeHidden()
      await expect(directoryTrigger).toBeFocused()
      await expect(reviewModal).toBeVisible()
      await scrollPrdTo('REQ1')
      await assertReading('REQ1')
      if (await pageContextSummary.count() > 0) await pageContextSummary.click()
      if (width < 760) await page.getByRole('radio', { name: '设计', exact: true }).check()
      const closeBounds = await reviewModal.getByRole('button', { name: '关闭宽屏评审', exact: true }).boundingBox()
      assert.ok(closeBounds && closeBounds.width <= 30 && closeBounds.height <= 30)
      const exportBounds = await reviewModal.getByRole('button', { name: '导出 PRD', exact: true }).boundingBox()
      assert.ok(exportBounds && bounds && closeBounds && exportBounds.x >= bounds.x && exportBounds.x + exportBounds.width <= closeBounds.x && exportBounds.y >= bounds.y && exportBounds.y + exportBounds.height <= bounds.y + bounds.height)
      if (width > 760) {
        const heading = await reviewModal.getByRole('heading', { name: '审阅模式', exact: true }).boundingBox()
        const slider = await reviewModal.locator('.requirements-divider').boundingBox()
        assert.ok(heading && slider && bounds && Math.abs(slider.x + slider.width / 2 - (bounds.x + bounds.width / 2)) <= 2)
        assert.ok(Math.abs(heading.y + heading.height / 2 - (slider.y + slider.height / 2)) <= 2)
        const prdBounds = await reviewModal.locator('.requirements-prd-pane').boundingBox()
        const designBounds = await reviewModal.locator('.requirements-design-pane').boundingBox()
        assert.ok(prdBounds && designBounds && prdBounds.x + prdBounds.width <= designBounds.x + 1)
        assert.ok(bounds && designBounds.y + designBounds.height <= bounds.y + bounds.height && prdBounds.y + prdBounds.height <= bounds.y + bounds.height)
        for (const split of ['35', '54', '70']) {
          await reviewModal.getByRole('slider', { name: '设计区域宽度', exact: true }).fill(split)
          const ratio = await reviewModal.locator('.requirements-design-pane').evaluate(element => element.getBoundingClientRect().width / element.parentElement!.getBoundingClientRect().width)
          assert.ok(Math.abs(ratio - Number(split) / 100) < 0.01)
          assert.equal(await reviewModal.evaluate(element => element.scrollHeight <= element.clientHeight + 1), true)
        }
        const pageContext = reviewModal.locator('.requirements-page-context').first()
        if (await pageContext.count() > 0) await pageContext.locator('summary').click()
        const prdPane = reviewModal.locator('.requirements-prd-pane')
        assert.ok(await prdPane.evaluate(element => { element.scrollTop = element.scrollHeight; return element.scrollTop }) > 0)
        assert.equal(await reviewModal.evaluate(element => element.scrollTop), 0)
        await prdPane.evaluate(element => { element.scrollTop = 0 })
        if (await pageContext.count() > 0) await pageContext.locator('summary').click()
      }
      await reviewModal.getByRole('combobox', { name: '设计页面', exact: true }).click()
      const menu = reviewModal.getByRole('listbox')
      const modules = reviewModal.getByRole('group', { name: '功能模块', exact: true })
      await expect(modules.getByRole('button')).toHaveCount(2)
      await modules.getByRole('button', { name: '订单检索', exact: true }).hover()
      await expect(menu.getByRole('option')).toHaveCount(1)
      await expect(menu.getByRole('option')).toContainText('检索订单页')
      await expect(reviewModal.getByRole('combobox', { name: '设计页面', exact: true })).not.toContainText('检索订单')
      await menu.press('ArrowLeft')
      await expect(modules.getByRole('button', { name: '订单检索', exact: true })).toBeFocused()
      await page.keyboard.press('Home')
      await page.keyboard.press('ArrowRight')
      await expect(menu).toBeFocused()
      await expect(menu.getByRole('option').first()).not.toContainText('检索订单')
      await menu.getByRole('option').first().click()
      await expect(menu).toBeVisible()
      await expect(menu.getByRole('option').first()).toHaveAttribute('aria-selected', 'true')
      await modules.getByRole('button', { name: '订单检索', exact: true }).click()
      await menu.getByRole('option').click()
      await expect(menu).toBeVisible()
      await expect(menu.getByRole('option')).toHaveAttribute('aria-selected', 'true')
      await expect(reviewModal.getByRole('combobox', { name: '设计页面', exact: true })).toContainText('检索订单')
      const designPane = reviewModal.locator('.requirements-design-pane')
      await expect.poll(() => designPane.evaluate(element => {
        element.scrollTop = element.scrollHeight
        return element.scrollHeight <= element.clientHeight + 1 || element.scrollTop > 0
      })).toBe(true)
      assert.equal(await reviewModal.evaluate(element => element.scrollTop), 0)
      await designPane.evaluate(element => { element.scrollTop = 0 })
      const reviewBounds = await reviewModal.locator('.requirements-review').boundingBox()
      assert.ok(reviewBounds && bounds && Math.abs(reviewBounds.y + reviewBounds.height - (bounds.y + bounds.height - (width < 760 ? 13 : 17))) <= 2)
      const menuBounds = await reviewModal.locator('.filter-select-cascade').boundingBox()
      const triggerBounds = await reviewModal.getByRole('combobox', { name: '设计页面', exact: true }).boundingBox()
      assert.ok(menuBounds && triggerBounds && menuBounds.x >= 0 && menuBounds.x + menuBounds.width <= width && menuBounds.y >= 0 && menuBounds.y + menuBounds.height <= height)
      await expect.poll(async () => {
        const overlay = await reviewModal.locator('.filter-select-cascade').boundingBox()
        const trigger = await reviewModal.getByRole('combobox', { name: '设计页面', exact: true }).boundingBox()
        return !!overlay && !!trigger && (overlay.y >= trigger.y + trigger.height - 1 || overlay.y + overlay.height <= trigger.y + 1)
      }).toBe(true)
      await page.screenshot({ path: join(temporary, `requirements-wide-review-${width}-${height}.png`), fullPage: true })
      await reviewModal.getByRole('heading', { name: '设计原型', exact: true }).click()
      await expect(menu).toHaveCount(0)
      await reviewModal.getByRole('combobox', { name: '设计页面', exact: true }).click()
      await menu.press('ArrowLeft'); await page.keyboard.press('Home'); await page.keyboard.press('ArrowRight'); await menu.press('Enter')
      await expect(menu).toBeVisible()
      await menu.press('Escape')
      await expect(reviewModal).toBeVisible()
      await page.getByRole('button', { name: '关闭宽屏评审', exact: true }).focus()
      await page.keyboard.press('Tab')
      assert.equal(await reviewModal.evaluate(element => element.contains(document.activeElement)), true)
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: '关闭宽屏评审', exact: true }).click()
    await expect(reviewModal).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'PRD 目录', exact: true })).toHaveCount(0)
    await expect(wideTrigger).toBeFocused()
    await wideTrigger.click()
    await page.getByRole('button', { name: '关闭宽屏评审', exact: true }).press('Escape')
    await expect(reviewModal).toHaveCount(0)
    await expect(wideTrigger).toBeFocused()
    await expect(page.getByRole('button', { name: '编辑设计', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '保存设计', exact: true })).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: '元素文字', exact: true })).toHaveCount(0)
    const preview = page.frameLocator('iframe')
    const clickPreview = async (target: ReturnType<typeof preview.locator>) => {
      await page.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame) })
      await target.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }))
      const local = await target.evaluate(element => { const rect = element.getBoundingClientRect(); return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } })
      const before = await page.locator('iframe').boundingBox()
      assert.ok(before)
      await page.evaluate(point => window.scrollBy({ top: point - innerHeight / 2, behavior: 'instant' }), before.y + local.y * before.width / 1600)
      await page.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame) })
      const bounds = await page.locator('iframe').boundingBox()
      assert.ok(bounds)
      const scale = bounds.width / 1600
      await page.mouse.click(bounds.x + local.x * scale, bounds.y + local.y * scale)
    }
    const assertNoReverseNavigation = async (activate: () => Promise<void>) => {
      const before = await prdState()
      await activate()
      await settleReading()
      const after = await prdState()
      assert.equal(after.scrollTop, before.scrollTop)
      assert.deepEqual(after.selected, before.selected)
      assert.equal(after.mobileView, before.mobileView)
      await expect(preview.locator('[data-platform-selection], mask')).toHaveCount(0)
      await expect(prdPane.locator('[data-selected="true"]')).toHaveCount(0)
    }
    await prdPane.scrollIntoViewIfNeeded()
    if (await prdPane.locator('.requirements-page-context').count() > 0) await prdPane.locator('.requirements-page-context').first().locator('summary').click()
    await scrollPrdTo('REQ1')
    await assertReading('REQ1')
    await assertNoReverseNavigation(() => clickPreview(preview.getByRole('button', { name: '保存订单', exact: true })))
    await wideTrigger.click()
    await expect(reviewModal).toBeVisible()
    await expect(prdPane.locator('[data-selected="true"]')).toHaveCount(0)
    await expect(preview.locator('[data-platform-selection], mask')).toHaveCount(0)
    await page.getByRole('button', { name: '关闭宽屏评审', exact: true }).click()
    await page.getByRole('heading', { name: 'PRD', exact: true }).click()
    await expect(prdPane.locator('[data-selected="true"]')).toHaveCount(0)
    await page.getByRole('heading', { name: '设计原型', exact: true }).click()
    await assertNoReverseNavigation(() => clickPreview(preview.getByRole('button', { name: '保存订单', exact: true })))
    await scrollPrdTo('REQ2')
    await assertReading('REQ2')
    await expect(preview.locator('[data-platform-selection], mask')).toHaveCount(0)
    await expect(preview.getByRole('button', { name: '检索订单', exact: true })).not.toHaveAttribute('style', /outline/)
    await designSelector.scrollIntoViewIfNeeded()
    const beforeManualPage = await prdPane.evaluate(element => element.scrollTop)
    await designSelector.press('ArrowDown')
    await expect(designSelector).toHaveAttribute('aria-expanded', 'true')
    await page.getByRole('listbox').press('ArrowLeft'); await page.keyboard.press('Home'); await page.keyboard.press('ArrowRight')
    await page.getByRole('listbox').press('Home'); await page.getByRole('listbox').press('Enter')
    await expect(page.getByRole('listbox')).toBeVisible()
    await page.getByRole('listbox').press('Escape')
    await expect(designSelector).toHaveText('订单保存页面最长中文标签页')
    assert.equal(await prdPane.evaluate(element => element.scrollTop), beforeManualPage)
    await expect(preview.locator('meta[http-equiv="refresh"],base,a[href],img[src^="http"]')).toHaveCount(0)
    await expect(page.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts')
    await expect(page.locator('iframe')).toHaveAttribute('referrerpolicy', 'no-referrer')
    await expect(preview.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute('content', /script-src 'nonce-.*connect-src 'none'/)
    const isolated = await page.frames().find(frame => frame.parentFrame())!.evaluate(() => {
      let blocked = false
      try { void parent.document.cookie } catch { blocked = true }
      return { origin: location.origin, blocked }
    })
    assert.equal(isolated.blocked, true)
    await expect(page.getByRole('radio', { name: '交互', exact: true })).toHaveCount(0)
    await assertNoReverseNavigation(() => clickPreview(preview.getByRole('button', { name: '保存订单', exact: true })))
    const nativeFrame = page.frames().find(frame => frame.parentFrame())!
    await expect(preview.locator('form input')).toHaveValue('Form data')
    await clickPreview(preview.locator('summary'))
    await expect(preview.locator('details')).not.toHaveAttribute('open')
    await clickPreview(preview.getByRole('checkbox', { name: 'Static check', exact: true }))
    await expect(preview.getByRole('checkbox')).not.toBeChecked()
    await preview.getByRole('checkbox').press('Space')
    await expect(preview.getByRole('checkbox')).not.toBeChecked()
    await preview.getByRole('textbox', { name: 'Static text', exact: true }).pressSequentially('Changed')
    await expect(preview.getByRole('textbox', { name: 'Static text', exact: true })).toHaveValue('Original')
    await preview.getByRole('textbox', { name: 'Static area', exact: true }).pressSequentially('Changed')
    await expect(preview.getByRole('textbox', { name: 'Static area', exact: true })).toHaveValue('Original area')
    await preview.getByRole('combobox', { name: 'Static select', exact: true }).press('ArrowDown')
    await expect(preview.getByRole('combobox', { name: 'Static select', exact: true })).toHaveValue('First')
    const frameUrl = nativeFrame.url()
    await clickPreview(preview.getByRole('button', { name: 'Static submit', exact: true }))
    assert.equal(nativeFrame.url(), frameUrl)
    await expect(preview.getByRole('button', { name: 'Static submit', exact: true })).toBeVisible()
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.locator('.requirements-prd-pane').evaluate(element => { element.scrollTop = 0 })
      await settleReading()
      await assertNoReverseNavigation(() => clickPreview(preview.getByRole('button', { name: '保存订单', exact: true })))
    }
    for (const width of [1440, 1367, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 })
      if (width < 760) await page.getByRole('radio', { name: 'PRD', exact: true }).check()
      await scrollPrdTo(width < 760 ? 'REQ2' : 'REQ1')
      await assertReading(width < 760 ? 'REQ2' : 'REQ1')
      if (width < 760) await page.getByRole('radio', { name: '设计', exact: true }).check()
      await designSelector.scrollIntoViewIfNeeded(); await designSelector.click()
      const listbox = page.getByRole('listbox')
      await expect(listbox.getByRole('group')).toHaveCount(1)
      await expect(listbox.getByRole('option').first()).toContainText('页')
      const headingLayout = await designSelector.evaluate(element => {
        const bounds = element.getBoundingClientRect()
        const container = element.closest('.requirements-design-heading')!
        const heading = container.querySelector('h2')!.getBoundingClientRect()
        const parent = container.getBoundingClientRect()
        return { width: bounds.width, ownRow: bounds.top >= heading.bottom, contained: bounds.left >= parent.left && bounds.right <= parent.right + 1, border: getComputedStyle(element).borderTopWidth, background: getComputedStyle(element).backgroundColor }
      })
      assert.ok(headingLayout.contained && headingLayout.ownRow && headingLayout.width > 140)
      assert.equal(headingLayout.border, '0px')
      assert.notEqual(headingLayout.background, 'rgba(0, 0, 0, 0)')
      const bounds = await page.locator('.filter-select-cascade').boundingBox(); const trigger = await designSelector.boundingBox()
      assert.ok(bounds && trigger && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= 1001)
      assert.ok(bounds.y + bounds.height <= trigger.y + 1 || bounds.y >= trigger.y + trigger.height - 1)
      await page.screenshot({ path: join(temporary, `requirements-expanded-${width}.png`), fullPage: true })
      await listbox.press('Escape'); await expect(designSelector).toBeFocused()
      await designSelector.press('ArrowDown'); await listbox.press('ArrowLeft'); await page.keyboard.press('End'); await page.keyboard.press('ArrowRight'); await listbox.press('Enter')
      await expect(designSelector).toContainText('检索订单')
      await expect(listbox).toBeVisible()
      await page.getByRole('heading', { name: '设计原型', exact: true }).click()
      await expect(listbox).toHaveCount(0)
      const assertFit = async () => {
        await scrollPrdTo('REQ2')
        await assertReading('REQ2')
        await expect.poll(() => page.locator('.requirements-design-pane').evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true)
        await expect.poll(() => page.locator('.requirements-artboard iframe').evaluate(element => {
          const frame = element.getBoundingClientRect()
          const container = element.parentElement!.getBoundingClientRect()
          return frame.width <= container.width + 1 && frame.height <= container.height + 1
        })).toBe(true)
        await expect.poll(() => preview.locator('body').evaluate(body => {
          const right = body.querySelector('button[style]')!.getBoundingClientRect().right
          const footer = body.querySelector('footer')!.getBoundingClientRect().bottom
          return right <= document.documentElement.clientWidth + 1 && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 && footer <= innerHeight + 1
        })).toBe(true)
        const layout = await preview.locator('.fluid-table').evaluate(element => {
          const action = element.querySelector('.fluid-actions')!
          return { viewport: innerWidth, width: element.getBoundingClientRect().width, actionHeight: action.getBoundingClientRect().height, fontSize: getComputedStyle(element).fontSize }
        })
        assert.equal(layout.viewport, 1600)
        assert.ok(layout.width >= 1590)
        assert.ok(layout.actionHeight < 25)
        assert.notEqual(layout.fontSize, '30px')
        const heights = await page.locator('iframe').evaluate(async element => {
          const samples: number[] = []
          for (let frame = 0; frame < 12; frame++) {
            await new Promise(requestAnimationFrame)
            samples.push(element.clientHeight)
          }
          return samples
        })
        assert.equal(new Set(heights).size, 1, 'Viewport-relative content must not cause height feedback')
      }
      await assertFit()
      if (width > 760) {
        for (const split of ['35', '70']) {
          await page.getByRole('slider', { name: '设计区域宽度', exact: true }).fill(split)
          await assertFit()
        }
      }
      await designSelector.click()
      await expect(listbox).toBeVisible()
      if (width > 760) await clickPreview(preview.locator('footer'))
      else await page.getByRole('heading', { name: '设计原型', exact: true }).click()
      await expect(listbox).toHaveCount(0)
      await assertNoReverseNavigation(() => clickPreview(preview.getByRole('button', { name: 'Right edge', exact: true })))
      await page.screenshot({ path: join(temporary, `requirements-fit-width-${width}.png`), fullPage: true })
      await expect(preview.locator('svg circle')).toHaveAttribute('r', '10')
      await assertNoReverseNavigation(() => clickPreview(preview.locator('svg[data-requirement-id]')))
      await designSelector.click(); await page.getByRole('heading', { name: '设计原型', exact: true }).click()
      await expect(listbox).toHaveCount(0)
      await preview.getByRole('button', { name: '检索订单', exact: true }).focus()
      await assertNoReverseNavigation(() => preview.getByRole('button', { name: '检索订单', exact: true }).press('Enter'))
      if (width < 760) {
        await expect(page.getByRole('radio', { name: '设计', exact: true })).toBeChecked()
        await expect(prdPane).toBeHidden()
        await prdPane.evaluate(element => { element.scrollTop = 0 })
        await page.evaluate(() => window.dispatchEvent(new Event('resize')))
        await settleReading()
        await assertReading('REQ2')
        await page.getByRole('radio', { name: 'PRD', exact: true }).check()
        await prdPane.locator('[data-prd-requirement="REQ1"]').scrollIntoViewIfNeeded()
        await assertReading('REQ1')
        await page.getByRole('radio', { name: '设计', exact: true }).check()
      } else await expect(prdPane).toBeVisible()
      await page.screenshot({ path: join(temporary, `requirements-static-preview-${width}.png`), fullPage: true })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      const exportBounds = await page.getByRole('button', { name: '导出 PRD', exact: true }).boundingBox()
      const controlBounds = await page.locator('.requirements-review-controls').boundingBox()
      assert.ok(exportBounds && controlBounds && controlBounds.x >= 0 && controlBounds.x + controlBounds.width <= width + 1 && exportBounds.x >= controlBounds.x && exportBounds.x + exportBounds.width <= controlBounds.x + controlBounds.width + 1)
      const boxes = await page.locator('.requirements-stage-actions button').evaluateAll(elements => elements.map(element => { const rect = element.getBoundingClientRect(); return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom } }))
      for (const [index, box] of boxes.entries()) {
        assert.ok(box.x >= 0 && box.right <= width + 1)
        for (const other of boxes.slice(index + 1)) assert.ok(box.right <= other.x + 1 || other.right <= box.x + 1 || box.bottom <= other.y + 1 || other.bottom <= box.y + 1)
      }
      if (width < 760) await page.getByRole('radio', { name: 'PRD', exact: true }).check()
      await expect(prdPane.getByRole('heading', { name: '订单检索', exact: true, level: 2 })).toBeVisible()
      const functionOutline = prdPane.locator('[data-prd-requirement="REQ2"]')
      await expect(functionOutline.getByText('对应场景：订单列表筛选', { exact: true })).toBeVisible()
      await expect(functionOutline.getByRole('heading', { name: '检索订单', exact: true, level: 3 })).toBeVisible()
      await expect(functionOutline).toContainText('待处理')
      await expect(functionOutline).toContainText('处理中')
      await expect(functionOutline).toContainText('已完成')
      assert.equal(await prdPane.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true)
      assert.doesNotMatch(await prdPane.innerText(), /REQ[12]|AC[12]/)
      await page.locator('[data-prd-requirement="REQ2"]').scrollIntoViewIfNeeded()
      await page.screenshot({ path: join(temporary, `requirements-prd-hierarchy-${width}.png`), fullPage: true })
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
    const validateButton = page.getByRole('button', { name: '检查静态设计', exact: true })
    await validateButton.scrollIntoViewIfNeeded()
    await validateButton.click({ trial: true })
    await validateButton.click()
    await expect(page.getByText('静态检查未报告错误 · 交互未验证', { exact: true })).toBeVisible()
    await expect(page.getByRole('list', { name: '验证局限', exact: true })).toContainText('static screenshots only')
    await designSelector.press('ArrowDown')
    await page.getByRole('listbox').press('ArrowLeft'); await page.keyboard.press('Home'); await page.keyboard.press('ArrowRight')
    await page.getByRole('listbox').press('Home'); await page.getByRole('listbox').press('Enter')
    await expect(page.getByRole('img', { name: /截图$/ })).toBeVisible()
    assert.equal(await page.getByRole('img', { name: /截图$/ }).evaluate(image => (image as HTMLImageElement).naturalWidth > 0), true)
    await expect(page.locator('iframe')).toHaveCount(0)
    await page.getByRole('button', { name: '确认设计', exact: true }).click()
    await expect(page.getByRole('button', { name: '确认设计', exact: true })).toHaveCount(0)
    const downloadPrd = page.waitForEvent('download')
    await page.getByRole('button', { name: '导出 PRD', exact: true }).click()
    assert.equal((await downloadPrd).suggestedFilename(), `prd-${projectId}-${project.revisions.at(-1)!.id}.docx`)
    await expect(page.getByRole('status').filter({ hasText: 'PRD Word 文档已开始下载' })).toBeVisible()
    assert.equal(prdExports.at(-1), project.revisions.at(-1)!.id)
    for (const format of ['MD', 'DOCX', 'HTML', 'ZIP']) {
      const download = page.waitForEvent('download')
      await page.getByRole('link', { name: format, exact: true }).click()
      await download
    }
    await page.getByRole('combobox', { name: '修订历史', exact: true }).click()
    await page.getByRole('listbox').press('Home'); await page.getByRole('listbox').press('Enter')
    await expect(page.getByText('历史修订 · 只读', { exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'MD', exact: true })).toHaveAttribute('href', /revision=original/)
    await expect(page.locator('.requirements-review')).toHaveAttribute('data-single-column', 'true')
    await expect(page.getByRole('button', { name: '导出 PRD', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '导出 PRD', exact: true }).click()
    await expect(page.locator('.requirements-review-export-status[role="alert"]')).toContainText('缺少完整的原型截图')
    assert.equal(prdExports.at(-1), 'original')
    await page.getByRole('combobox', { name: '修订历史', exact: true }).click()
    await page.getByRole('listbox').press('End'); await page.getByRole('listbox').press('Enter')
    const exportableRevision = project.revisions.at(-1)!.id
    await page.getByRole('button', { name: '创建修订', exact: true }).click()
    await expect(page.getByRole('textbox', { name: '修订意见', exact: true })).toHaveValue('')
    await expect(page.getByRole('button', { name: '分析需求', exact: true })).toBeEnabled()
    await page.getByRole('combobox', { name: '修订历史', exact: true }).click()
    await page.getByRole('listbox').press('End'); await page.getByRole('listbox').press('ArrowUp'); await page.getByRole('listbox').press('Enter')
    await expect(page.getByText('历史修订 · 只读', { exact: true })).toBeVisible()
    const historicalDownload = page.waitForEvent('download')
    await page.getByRole('button', { name: '导出 PRD', exact: true }).click()
    assert.equal((await historicalDownload).suggestedFilename(), `prd-${projectId}-${exportableRevision}.docx`)
    assert.equal(prdExports.at(-1), exportableRevision)
    await page.getByRole('combobox', { name: '修订历史', exact: true }).click()
    await page.getByRole('listbox').press('End'); await page.getByRole('listbox').press('Enter')
    const jobErrors = ['Historical analysis failure', 'Historical PRD failure', 'Last design failure']
    project.jobs.push(
      { id: 'failed-analysis', stage: 'analyze', status: 'failed', startedAt: at, error: jobErrors[0] },
      { id: 'failed-prd', stage: 'prd', status: 'failed', startedAt: at, error: jobErrors[1] },
      { id: 'failed-design', stage: 'design', status: 'failed', startedAt: at, error: jobErrors[2] },
    )
    project.status = 'failed'; project.version++
    await page.getByRole('button', { name: '刷新项目列表', exact: true }).click()
    const overview = page.getByRole('region', { name: '项目概况', exact: true })
    await expect(overview.getByRole('alert')).toHaveCount(1)
    await expect(overview.getByRole('alert')).toHaveText(`生成设计 · ${jobErrors[2]}`)
    for (const message of jobErrors.slice(0, -1)) await expect(overview).not.toContainText(message)
    project.jobs.at(-1)!.error = '[PAGE_MAPPING_SCHEMA] 取证范围必须仅返回 pages 页面列表，不是 PRD 正文'
    project.version++
    await page.getByRole('button', { name: '刷新项目列表', exact: true }).click()
    const supplement = page.getByRole('region', { name: '取证待补充', exact: true })
    await expect(supplement).toBeVisible()
    await expect(supplement.getByRole('button', { name: '重新取证并生成 PRD', exact: true })).toBeVisible()
    await expect(supplement.getByRole('button', { name: '重新取证并生成设计', exact: true })).toHaveCount(0)
    await expect(supplement).toContainText('本次取证已停止')
    await supplement.getByRole('textbox', { name: '修正取证地址', exact: true }).fill('https://tmp.test.sunmi.com')
    await supplement.getByRole('button', { name: '保存地址', exact: true }).click()
    assert.equal(project.preview?.origin, 'https://tmp.test.sunmi.com')
    await supplement.getByRole('textbox', { name: '页面访问补充说明', exact: true }).fill('password=not-a-real-secret')
    await supplement.getByRole('button', { name: '提交补充资料', exact: true }).click()
    await expect(supplement.getByRole('alert')).toContainText('请移除密码')
    for (const width of [1440, 1367, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 })
      await supplement.scrollIntoViewIfNeeded()
      assert.equal(await supplement.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true)
      await page.screenshot({ path: join(temporary, `requirements-capture-supplement-${width}.png`), fullPage: true })
    }
    project.jobs.at(-1)!.error = jobErrors[2]; project.version++
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: '刷新项目列表', exact: true }).click()
    await expect(supplement).toHaveCount(0)
    await page.locator('.req-drawer-triggers button').filter({ hasText: '执行诊断' }).click()
    const jobHistory = page.getByRole('region', { name: '阶段任务', exact: true })
    for (const message of jobErrors) await expect(jobHistory.getByText(message, { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    for (const status of ['failed', 'cancelled', 'interrupted'] as const) {
      project.status = status; project.version++
      await page.getByRole('button', { name: '刷新项目列表', exact: true }).click()
      await expect(page.getByRole('status').filter({ hasText: `v${project.version}` })).toBeVisible()
      await expect(page.getByRole('button', { name: '分析需求', exact: true })).toBeEnabled()
    }
    heldJob = true
    await page.getByRole('button', { name: '分析需求', exact: true }).click()
    await expect(page.getByRole('region', { name: '正在分析需求与排查上下文' })).toBeVisible()
    project.jobs.at(-1)!.stage = 'design'
    project.jobs.at(-1)!.interaction = { kind: 'browser_login', phase: 'ready', origin: 'https://tmp.test.sunmi.com', expiresAt: new Date(Date.now() + 300000).toISOString() }
    project.version++
    await page.getByRole('button', { name: '刷新项目列表', exact: true }).click()
    const loginDialog = page.getByRole('dialog', { name: '需要你完成系统登录', exact: true })
    await expect(loginDialog).toBeVisible()
    assert.equal(await loginDialog.evaluate(element => element.contains(document.activeElement)), true)
    for (const width of [1440, 1367, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 })
      const bounds = await loginDialog.boundingBox()
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y >= 0 && bounds.y + bounds.height <= 1001)
      assert.equal(await loginDialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true)
      await page.screenshot({ path: join(temporary, `requirements-login-${width}.png`) })
    }
    await loginDialog.press('Escape')
    await expect(loginDialog).not.toBeVisible()
    await expect(page.getByRole('button', { name: '处理登录请求', exact: true })).toBeFocused()
    await page.getByRole('button', { name: '处理登录请求', exact: true }).click()
    await loginDialog.getByRole('button', { name: '打开登录窗口', exact: true }).click()
    await expect(loginDialog.getByRole('button', { name: '我已完成登录，继续取证', exact: true })).toBeVisible()
    await loginDialog.getByRole('button', { name: '我已完成登录，继续取证', exact: true }).click()
    await expect(loginDialog).toHaveCount(0)
    assert.equal(project.jobs.at(-1)?.status, 'running')
    project.jobs.at(-1)!.interaction = { kind: 'browser_login', phase: 'ready', origin: 'https://tmp.test.sunmi.com', expiresAt: new Date(Date.now() + 299000).toISOString() }
    project.version++
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.getByRole('button', { name: '刷新项目列表', exact: true }).click()
    await expect(loginDialog).toBeVisible()
    await loginDialog.getByRole('button', { name: '取消取证', exact: true }).click()
    await expect(loginDialog).toHaveCount(0)
    assert.equal(project.jobs.at(-1)?.interaction, undefined)
    await page.getByRole('button', { name: '分析需求', exact: true }).click()
    await expect(overview.getByRole('alert')).toHaveCount(0)
    await page.locator('.req-drawer-triggers button').filter({ hasText: '执行诊断' }).click()
    for (const message of jobErrors) {
      await expect(overview).not.toContainText(message)
      await expect(jobHistory.getByText(message, { exact: true })).toBeVisible()
    }
    await page.keyboard.press('Escape')
    await overview.getByRole('button', { name: '取消任务', exact: true }).click()
    await expect(page.getByRole('button', { name: '分析需求', exact: true })).toBeEnabled()
    heldJob = false
    await page.getByRole('button', { name: '分析需求', exact: true }).click()
    await expect(page.getByRole('button', { name: '确认 PRD', exact: true })).toBeEnabled()
    assert.equal(project.jobs.at(-1)?.status, 'succeeded')
    await expect(overview.getByRole('alert')).toHaveCount(0)
    await page.locator('.req-drawer-triggers button').filter({ hasText: '执行诊断' }).click()
    for (const message of jobErrors) {
      await expect(overview).not.toContainText(message)
      await expect(jobHistory.getByText(message, { exact: true })).toBeVisible()
    }
    await page.keyboard.press('Escape')
    await menuLink.click()
    await expect(page.getByRole('heading', { name: '新建需求项目', exact: true })).toBeVisible()
    await page.getByRole('link', { name: /订单需求项目/ }).click()
    await page.goBack()
    await expect(page.getByRole('heading', { name: '新建需求项目', exact: true })).toBeVisible()
    assert.equal(await page.evaluate(() => (window as unknown as { requirementsMarker: string }).requirementsMarker), 'same-document')
    assert.equal(authReads, 1)
    assert.deepEqual(violations, [])
    assert.deepEqual(external, [])
  } finally {
    releaseExport?.()
    await browser?.close(); await server.close()
    if (process.env.KEEP_UI_SCREENSHOTS === '1') console.log(`Requirements screenshots: ${temporary}`)
    else rmSync(temporary, { recursive: true, force: true })
  }
})