import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright-core'
import type { BrowserCasePlan } from '../../shared/testing-browser.js'
import { BrowserEnvironmentStore, BrowserEnvironmentValidationError, browserEnvironments, parseBrowserApproval, parseBrowserEnvironmentInput } from './browser-environment.js'
import { openTestBrowser } from './browser-sessions.js'
import { planningEnvironment } from './planning-model.js'

const config = (origin: string) => ({
  id: 'orders-qa', name: 'Orders QA', loginUrl: `${origin}/login`, checkUrl: `${origin}/orders`,
  ownerIds: [1], ready: { kind: 'heading', name: '订单测试' },
})
const plan: BrowserCasePlan = {
  path: '',
  actions: [{ kind: 'fill', target: { kind: 'label', name: '订单备注' }, value: 'sample-21' }, { kind: 'click', target: { kind: 'button', name: '保存' } }],
  assertions: [{ id: 'TC-1:A001', kind: 'contains', target: { kind: 'text', name: '已保存 sample-21' }, expected: '已保存' }],
}

test('environment registry and approval require exact owner configuration and full declared assertion order', () => {
  const source = config('https://qa.example.invalid')
  const [entry] = browserEnvironments(JSON.stringify([source]))
  const request = { version: 3, confirm: true, plan }
  assert.deepEqual(parseBrowserApproval(request, ['TC-1:A001'], entry), { version: 3, plan })
  assert.deepEqual(parseBrowserApproval({ version: 3, confirm: true, blocked: 'data' }, [], entry), { version: 3, blocked: 'data' })
  assert.throws(() => parseBrowserApproval(request, ['TC-1:A001', 'TC-1:A002'], entry))
  assert.throws(() => parseBrowserApproval({ ...request, approvedBy: '1' }, ['TC-1:A001'], entry))
  for (const path of ['//example.invalid/', 'https://example.invalid/', '/\\other', '/login', '/orders/../login', '/orders?token=x', '/orders#secret']) {
    assert.throws(() => parseBrowserApproval({ ...request, plan: { ...plan, path } }, ['TC-1:A001'], entry))
  }
  for (const override of [{ loginUrl: 'https://other.invalid/login' }, { loginUrl: 'https://user:test@qa.example.invalid/login' }, { loginUrl: `${source.loginUrl}?x=1` }, { ownerIds: [] }, { password: 'no' }]) {
    assert.throws(() => browserEnvironments(JSON.stringify([{ ...source, ...override }])))
  }
  assert.throws(() => browserEnvironments(JSON.stringify([config('http://qa.example.invalid')])))
})

test('only exact HTTPS static origins are accepted and an empty allowlist preserves legacy revisions', () => {
  const source = config('https://qa.example.invalid')
  const registry = (staticOrigins?: unknown) => browserEnvironments(JSON.stringify([{ ...source, staticOrigins }]))[0]
  assert.equal(registry([]).revision, registry().revision)
  assert.equal(registry([]).staticOrigins, undefined)
  const allowed = registry([' https://Z.cdn.example.invalid:443/ ', 'https://a.cdn.example.invalid:8443', 'https://z.cdn.example.invalid'])
  assert.deepEqual(allowed.staticOrigins, ['https://a.cdn.example.invalid:8443', 'https://z.cdn.example.invalid'])
  assert.notEqual(allowed.revision, registry().revision)
  assert.equal(allowed.revision, registry(allowed.staticOrigins?.slice().reverse()).revision)
  for (const bad of [null, 'https://cdn.example.invalid', [true], ['http://cdn.example.invalid'],
    ['https://*.example.invalid'], ['https://qa.example.invalid:443/'], ['https://cdn.example.invalid/assets'],
    ['https://cdn.example.invalid?'], ['https://cdn.example.invalid#'], ['https://name:password@cdn.example.invalid'],
    ['https://cdn.example.invalid\\assets'], ['https://cdn.example.invalid:90000'], Array(9).fill('https://cdn.example.invalid')]) {
    assert.throws(() => registry(bad), { issue: 'static_origins' })
  }
})

test('cross-origin access requires an explicit boolean and false preserves the old revision', () => {
  const source = { ...config('https://qa.example.invalid'), staticOrigins: ['https://cdn.example.invalid'] }
  const registry = (allowCrossOrigin?: unknown) => browserEnvironments(JSON.stringify([{ ...source, allowCrossOrigin }]))[0]
  assert.deepEqual(registry(false), registry())
  const open = registry(true)
  assert.equal(open.allowCrossOrigin, true)
  assert.notEqual(open.revision, registry().revision)
  assert.deepEqual(open.staticOrigins, source.staticOrigins)
  for (const bad of [null, 1, 'true', 'false', []]) assert.throws(() => registry(bad), { issue: 'allow_cross_origin' })
  assert.throws(() => browserEnvironments(JSON.stringify([{ ...source, allowCrossOrigin: true, loginUrl: 'https://auth.example.invalid/login' }])))
})

test('browser environment store validates input, isolates owners and updates revisions atomically', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-browser-env-store-'))
  try {
    const store = new BrowserEnvironmentStore(root)
    assert.deepEqual(await store.list(1), [])
    const valid = {
      name: '金融研发测试环境',
      loginUrl: 'https://finance-qa.example.invalid/login',
      checkUrl: 'https://finance-qa.example.invalid/stats',
      ready: { kind: 'heading', name: '数据统计概览' },
    }
    const created = await store.create(1, valid)
    assert.match(created.id, /^env-[a-f0-9]{12}$/)
    assert.equal(created.origin, 'https://finance-qa.example.invalid')
    assert.deepEqual(created.ownerIds, [1])
    assert.deepEqual((await store.list(1)).map(item => item.id), [created.id])
    assert.deepEqual(await store.list(2), [])

    const updated = await store.update(1, created.id, { ...valid, staticOrigins: [' https://ASSETS.example.invalid/ '], allowCrossOrigin: true })
    assert.ok(updated)
    assert.equal(updated.id, created.id)
    assert.notEqual(updated.revision, created.revision)
    assert.deepEqual(updated.staticOrigins, ['https://assets.example.invalid'])
    assert.equal(updated.allowCrossOrigin, true)
    assert.deepEqual(await new BrowserEnvironmentStore(root).list(1), [updated])
    assert.equal((await store.update(1, created.id, { ...valid, staticOrigins: [], allowCrossOrigin: false }))?.revision, created.revision)
    assert.equal(await store.update(2, created.id, valid), undefined)

    const invalidCases: [unknown, string][] = [
      [{ ...valid, password: 'secret' }, 'invalid_body'],
      [{ ...valid, name: '   ' }, 'name'],
      [{ ...valid, loginUrl: 'not-a-url' }, 'login_url'],
      [{ ...valid, loginUrl: 'http://finance-qa.example.invalid/login', checkUrl: 'http://finance-qa.example.invalid/stats' }, 'url_protocol'],
      [{ ...valid, loginUrl: 'https://finance-qa.example.invalid/login?next=1' }, 'url_credentials'],
      [{ ...valid, checkUrl: 'https://other.example.invalid/stats' }, 'url_origin_mismatch'],
      [{ ...valid, checkUrl: 'https://finance-qa.example.invalid/login' }, 'url_same_path'],
      [{ ...valid, ready: { kind: 'script', name: 'x' } }, 'ready_kind'],
      [{ ...valid, ready: { kind: 'heading', name: '' } }, 'ready_name'],
    ]
    for (const [bad, issue] of invalidCases) {
      assert.throws(
        () => parseBrowserEnvironmentInput(bad, 1, 'env-test'),
        error => error instanceof BrowserEnvironmentValidationError && error.issue === issue,
      )
    }

    assert.equal(await store.delete(2, created.id), false)
    assert.equal(await store.delete(1, created.id), true)
    assert.deepEqual(await store.list(1), [])

    await store.create(1, { ...valid, loginUrl: 'http://127.0.0.1:8080/login', checkUrl: 'http://127.0.0.1:8080/home' })
    await writeFile(join(root, 'testing-browser-environments', '1.json'), '{"schemaVersion":1,"environments":[{"id":"bad","name":"x","loginUrl":"http://evil.invalid/a","checkUrl":"http://evil.invalid/b","ready":{"kind":"text","name":"ok"}}]}')
    await assert.rejects(() => store.list(1))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('isolated Chrome uses only its manual login context and returns structured evidence without page data', async () => {
  let externalRequests = 0, signIns = 0
  const external = createServer((_request, reply) => { externalRequests++; reply.end('unexpected') })
  external.listen(0, '127.0.0.1')
  await once(external, 'listening')
  const foreign = `http://127.0.0.1:${(external.address() as { port: number }).port}`
  const login = '<form method="post"><label>测试账号<input name="login" required></label><label>测试密码<input name="password" type="password" required></label><button>登录</button></form>'
  const site = createServer((request, reply) => {
    const signedIn = request.headers.cookie?.includes('fixture_auth=1')
    reply.setHeader('content-type', 'text/html; charset=utf-8')
    if (request.url === '/login' && request.method === 'POST') {
      request.resume()
      request.once('end', () => {
        signIns++; reply.writeHead(303, { location: '/orders', 'set-cookie': 'fixture_auth=1; HttpOnly; SameSite=Lax; Path=/' }); reply.end()
      })
    } else if (request.url === '/login') reply.end(login)
    else if (!signedIn) { reply.writeHead(302, { location: '/login' }); reply.end() }
    else if (request.url === '/expired') {
      reply.writeHead(303, { location: '/login', 'set-cookie': 'fixture_auth=; Max-Age=0; Path=/' }); reply.end()
    } else if (request.url === '/foreign') { reply.writeHead(307, { location: foreign }); reply.end() }
    else reply.end(`<h1>订单测试</h1><label>订单备注<input name="memo"></label><button onclick="document.querySelector('output').textContent = '已保存 ' + document.querySelector('[name=memo]').value">保存</button><output>待保存</output><a href="/expired">会话过期</a><a href="/foreign">不可访问的目标</a>`)
  })
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')
  const origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`
  const launch = () => chromium.launch({ channel: 'chrome', headless: true, env: planningEnvironment() })
  let chrome: Awaited<ReturnType<typeof launch>> | undefined
  try {
    const [target] = browserEnvironments(JSON.stringify([config(origin)]))
    chrome = await launch()
    const session = await openTestBrowser(target, new AbortController().signal, async () => chrome!)
    assert.deepEqual(await session.showLogin(), { code: 'login_required' })
    assert.deepEqual(await session.check(), { code: 'login_required' })
    const page = chrome.contexts()[0].pages()[0]
    assert.equal(signIns, 0)
    const manuallySignIn = async () => {
      await page.getByLabel('测试账号', { exact: true }).fill('mock-user')
      await page.getByLabel('测试密码', { exact: true }).fill('mock-password-typed-only-in-browser')
      await Promise.all([page.waitForURL('**/orders'), page.getByRole('button', { name: '登录', exact: true }).click()])
      assert.deepEqual(await session.check(), { code: 'ready', marker: 'exact_match' })
    }
    await manuallySignIn()
    assert.deepEqual(await session.run(plan), { code: 'verified', status: 'passed', completedActions: 2, assertions: [{ id: 'TC-1:A001', status: 'passed' }] })
    const failed = await session.run({ ...plan, assertions: [{ ...plan.assertions[0], kind: 'contains', expected: '并未发生' }] })
    assert.equal(failed.code, 'assertion_failed')
    assert.equal(failed.assertions[0].status, 'failed')
    assert.ok(!JSON.stringify(failed).includes('sample-21'))
    const expired = await session.run({ ...plan, actions: [{ kind: 'click', target: { kind: 'link', name: '会话过期' } }] })
    assert.equal(expired.code, 'login_required')
    assert.deepEqual(expired.assertions, [{ id: 'TC-1:A001', status: 'missing' }])
    await manuallySignIn()
    const denied = await session.run({ ...plan, actions: [{ kind: 'click', target: { kind: 'link', name: '不可访问的目标' } }] })
    assert.equal(denied.code, 'origin_blocked')
    assert.equal(externalRequests, 0)
    await session.close()
    assert.equal(session.isOpen(), false)
    assert.equal(signIns, 2)
  } finally {
    await chrome?.close()
    await Promise.all([site, external].map(server => new Promise<void>(resolve => server.close(() => resolve()))))
  }
})

test('login check reads the rendered business page and requires a unique visible exact marker', async () => {
  const markerName = '订单业务概览'
  const menuItem = `<div role="menu"><div role="menuitem">${markerName}</div></div>`
  const link = `<a href="/orders">${markerName}</a>`
  let document: { body?: string; location?: string; status?: number } = { body: menuItem }
  const site = createServer((request, reply) => {
    reply.setHeader('content-type', 'text/html; charset=utf-8')
    if (request.url === '/elsewhere' || request.url === '/orders/?tab=summary') return reply.end(menuItem)
    if (request.url === '/session') return reply.writeHead(401).end()
    if (document.location) reply.setHeader('location', document.location)
    reply.writeHead(document.status ?? 200).end(document.body)
  })
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')
  const origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`
  const launch = () => chromium.launch({ channel: 'chrome', headless: true, env: planningEnvironment() })
  let chrome: Awaited<ReturnType<typeof launch>> | undefined
  try {
    const [target] = browserEnvironments(JSON.stringify([{ ...config(origin), allowCrossOrigin: true, ready: { kind: 'menuitem', name: markerName } }]))
    chrome = await launch()
    const session = await openTestBrowser(target, new AbortController().signal, async () => chrome!)
    assert.deepEqual(await session.check(), { code: 'ready', marker: 'exact_match' })

    document = { body: `<nav hidden>${link}</nav><main id="view"></main><script>
      setTimeout(() => { document.querySelector('#view').innerHTML = ${JSON.stringify(link)} }, 350)
    </script>` }
    assert.deepEqual(await session.check(), { code: 'ready', marker: 'visible_text_match' }, 'A rendered link can verify the exact marker even with a hidden duplicate')

    document = { body: `${link}<h1>${markerName}</h1>` }
    assert.deepEqual(await session.check(), { code: 'login_unverified', marker: 'ambiguous' })
    document = { body: `<nav hidden>${link}</nav>` }
    assert.deepEqual(await session.check(), { code: 'login_unverified', marker: 'not_visible' })
    document = { body: `<h1>${markerName}（公开预览）</h1>` }
    assert.deepEqual(await session.check(), { code: 'login_unverified', marker: 'not_found' }, 'Same-origin HTTP 200 and a partial label are not sufficient')

    document = { status: 302, location: '/elsewhere' }
    assert.deepEqual(await session.check(), { code: 'login_unverified', marker: 'different_page' })
    document = { status: 302, location: '/orders/?tab=summary' }
    assert.deepEqual(await session.check(), { code: 'ready', marker: 'exact_match' }, 'A trailing slash or query does not change the business path')

    document = { status: 403, body: menuItem }
    assert.deepEqual(await session.check(), { code: 'access_denied' })
    document = { body: `${link}<input type="password" hidden><label>测试密码<input type="password"></label>` }
    assert.deepEqual(await session.check(), { code: 'login_required' }, 'A hidden input cannot mask another visible login input')
    document = { body: `<script>
      setTimeout(async () => { await fetch('/session'); document.body.innerHTML = ${JSON.stringify(link)} }, 100)
    </script>` }
    assert.deepEqual(await session.check(), { code: 'login_required' }, 'Observed same-origin 401 takes priority over subsequently rendered text')
  } finally {
    await chrome?.close()
    await new Promise<void>(resolve => site.close(() => resolve()))
  }
})

test('isolated Chrome restores a blank login after registering its static origin without opening cross-site APIs or navigation', async () => {
  const cdn = 'https://cdn.example.invalid', other = 'https://other.example.invalid'
  let script = `${cdn}/startup.js?fixture=opaque`
  const site = createServer((request, reply) => {
    reply.setHeader('content-type', 'text/html; charset=utf-8')
    reply.setHeader('referrer-policy', 'unsafe-url')
    if (request.url === '/orders') reply.end('<h1>订单测试</h1>')
    else if (request.url === '/incomplete') reply.end(`<h1>订单测试</h1><script src="${other}/missing.js?fixture=opaque"></script>`)
    else reply.end(`<link rel="stylesheet" href="${cdn}/login.css"><script defer crossorigin="anonymous" src="${script}"></script>`)
  })
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')
  const origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`
  const requests: { url: string; init?: RequestInit }[] = []
  const fetchStatic: typeof fetch = async (input, init) => {
    requests.push({ url: String(input), init })
    const path = new URL(String(input)).pathname
    if (path === '/redirect.js') return new Response(null, { status: 302, headers: { location: `${other}/landing.js?fixture=opaque` } })
    if (path === '/not-script.js') return new Response('Not a script', { headers: { 'content-type': 'text/html' } })
    if (path === '/login.css') return new Response('h1 { color: rgb(11, 22, 33) }', { headers: { 'content-type': 'text/css' } })
    assert.ok(path === '/startup.js' || path === '/missing-cors.js', `Unexpected static request: ${path}`)
    return new Response(`document.body.innerHTML = '<h1>登录测试站点</h1><label>测试密码<input type="password"></label>'`, {
      headers: { 'content-type': 'application/javascript', ...(path === '/startup.js' ? { 'access-control-allow-origin': origin } : {}),
        'set-cookie': 'no_store=1; Secure; SameSite=None' },
    })
  }
  const launch = () => chromium.launch({ channel: 'chrome', headless: true, env: planningEnvironment() })
  let chrome: Awaited<ReturnType<typeof launch>> | undefined
  try {
    const open = async (staticOrigins?: string[]) => {
      const [target] = browserEnvironments(JSON.stringify([{ ...config(origin), staticOrigins }]))
      chrome = await launch()
      return openTestBrowser(target, new AbortController().signal, async () => chrome!, fetchStatic)
    }

    const blocked = await open()
    const blockedPage = chrome!.contexts()[0].pages()[0]
    const response = blockedPage.waitForResponse(`${origin}/login`)
    assert.deepEqual(await blocked.showLogin(), { code: 'static_resources_blocked', staticIssues: [{ origin: cdn, kind: 'unlisted' }] })
    assert.equal((await response).status(), 200)
    assert.equal(await blockedPage.locator('body').innerText(), '')
    assert.equal(requests.length, 0)
    await blocked.close()

    const allowed = await open([cdn])
    const context = chrome!.contexts()[0], page = context.pages()[0]
    const originalScript = page.waitForRequest(script)
    await page.setExtraHTTPHeaders({ authorization: 'Bearer fixture-only' })
    assert.deepEqual(await allowed.showLogin(), { code: 'login_required' })
    assert.equal(await page.getByLabel('测试密码').isVisible(), true)
    assert.equal(await page.getByRole('heading', { name: '登录测试站点' }).evaluate(node => getComputedStyle(node).color), 'rgb(11, 22, 33)')
    const originalHeaders = await (await originalScript).allHeaders()
    assert.equal(originalHeaders.authorization, 'Bearer fixture-only')
    assert.equal(originalHeaders.referer, `${origin}/login`)
    assert.deepEqual(requests.map(({ url }) => url).sort(), [`${cdn}/login.css`, script].sort())
    for (const { init } of requests) {
      assert.equal(init?.method, 'GET')
      assert.equal(init.credentials, 'omit')
      assert.equal(init.redirect, 'manual')
      assert.ok(Object.keys(init.headers ?? {}).every(name => name === 'origin'), 'Never forward browser credentials or referrers')
    }
    assert.deepEqual(requests.find(({ url }) => url === script)?.init?.headers, { origin })
    assert.deepEqual(await context.cookies(cdn), [])
    await page.setExtraHTTPHeaders({})

    const cdnCalls = requests.length
    assert.deepEqual(await page.evaluate(async url => Promise.all(['GET', 'POST'].map(method =>
      fetch(url, { method }).then(() => 'loaded', () => 'blocked'))), `${cdn}/business`), ['blocked', 'blocked'])
    assert.equal(requests.length, cdnCalls)
    assert.deepEqual(await allowed.check(), { code: 'ready', marker: 'exact_match' })
    const incomplete = await allowed.run({
      path: '/incomplete', actions: [], assertions: [{ id: 'TC-1:A001', kind: 'visible', target: { kind: 'heading', name: '订单测试' } }],
    })
    assert.deepEqual(incomplete, { code: 'static_resources_blocked', status: 'blocked', completedActions: 0,
      assertions: [{ id: 'TC-1:A001', status: 'missing' }], staticIssues: [{ origin: other, kind: 'unlisted' }] })
    assert.equal(requests.length, cdnCalls)

    for (const [path, kind] of [['redirect.js', 'redirect'], ['not-script.js', 'load_failed'], ['missing-cors.js', 'load_failed']]) {
      script = `${cdn}/${path}?fixture=opaque`
      assert.deepEqual(await allowed.showLogin(), { code: 'static_resources_blocked', staticIssues: [{ origin: cdn, kind }] }, path)
      assert.equal(requests.filter(({ url }) => url === script).length, 1)
      assert.ok(requests.every(({ url }) => new URL(url).origin === cdn))
    }
    const beforeNavigation = requests.length
    await assert.rejects(page.goto(`${cdn}/login`), /ERR_BLOCKED_BY_CLIENT/)
    assert.equal(requests.length, beforeNavigation)
    await allowed.close()
  } finally {
    await chrome?.close()
    await new Promise<void>(resolve => site.close(() => resolve()))
  }
})

test('cross-origin opt-in uses native Chrome for redirects and APIs while case evidence stays on the registered site', async () => {
  let origin: string
  let signIns = 0, apiPosts = 0, noCorsGets = 0, foreignClicks = 0, proxyCalls = 0
  const identity = createServer((request, reply) => {
    reply.setHeader('content-type', 'text/html; charset=utf-8')
    if (request.url === '/signin' && request.method === 'POST') {
      request.resume()
      request.once('end', () => { signIns++; reply.writeHead(303, { location: `${origin}/return` }).end() })
    } else if (request.url === '/signin') {
      reply.end('<h1>订单测试</h1><form method="post"><label>测试密码<input type="password" name="password" required></label><button>登录</button></form>')
    } else if (request.url === '/api') {
      if (request.headers.origin === origin) reply.setHeader('access-control-allow-origin', origin)
      if (request.method === 'OPTIONS') {
        reply.writeHead(204, { 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' }).end()
      } else {
        request.resume()
        request.once('end', () => { apiPosts++; reply.end('fixture API') })
      }
    } else if (request.url === '/no-cors') { noCorsGets++; reply.end('not CORS-readable') }
    else if (request.url === '/session') reply.writeHead(401, { 'access-control-allow-origin': origin }).end('external session expired')
    else if (request.url === '/clicked') { foreignClicks++; reply.end() }
    else reply.end('<h1>订单测试</h1><button onclick="fetch(\'/clicked\')">保存</button>')
  })
  identity.listen(0, '127.0.0.1')
  await once(identity, 'listening')
  const foreign = `http://127.0.0.1:${(identity.address() as { port: number }).port}`
  const site = createServer((request, reply) => {
    reply.setHeader('content-type', 'text/html; charset=utf-8')
    if (request.url === '/return') reply.writeHead(303, { location: '/orders', 'set-cookie': 'fixture_auth=1; HttpOnly; SameSite=Lax; Path=/' }).end()
    else if (request.url === '/session') reply.writeHead(401).end()
    else if (request.url === '/login' || !request.headers.cookie?.includes('fixture_auth=1')) reply.writeHead(302, { location: `${foreign}/signin` }).end()
    else if (request.url === '/redirect') reply.writeHead(302, { location: `${foreign}/outside` }).end()
    else reply.end(`<h1>订单测试</h1><label>订单备注<input name="memo"></label><button onclick="document.querySelector('output').textContent = '已保存 ' + document.querySelector('[name=memo]').value">保存</button><output>待保存</output><a href="/redirect">其他站点</a>`)
  })
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')
  origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`
  const launch = () => chromium.launch({ channel: 'chrome', headless: true, env: planningEnvironment() })
  const fetchStatic: typeof fetch = async () => { proxyCalls++; throw new Error('Unexpected API-side fetch') }
  let chrome: Awaited<ReturnType<typeof launch>> | undefined
  const open = async (allowCrossOrigin: boolean) => {
    const [target] = browserEnvironments(JSON.stringify([{ ...config(origin), allowCrossOrigin }]))
    chrome = await launch()
    return openTestBrowser(target, new AbortController().signal, async () => chrome!, fetchStatic)
  }
  try {
    const strict = await open(false)
    assert.deepEqual(await strict.showLogin(), { code: 'origin_blocked' })
    await strict.close()

    const session = await open(true)
    const page = chrome!.contexts()[0].pages()[0]
    assert.deepEqual(await session.showLogin(), { code: 'outside_environment' })
    assert.equal(page.url(), `${foreign}/signin`)
    assert.deepEqual(await session.check(), { code: 'outside_environment' }, 'A marker on the IdP is not business-page readiness')
    assert.equal(session.isOpen(), true)
    assert.equal(signIns, 0)
    await page.getByLabel('测试密码').fill('fixture-only-password')
    await Promise.all([page.waitForURL(`${origin}/orders`), page.getByRole('button', { name: '登录' }).click()])
    assert.equal(signIns, 1)
    assert.deepEqual(await session.check(), { code: 'ready', marker: 'exact_match' })

    const api = await page.evaluate(async base => {
      const post = await fetch(`${base}/api`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })
      const noCors = await fetch(`${base}/no-cors`).then(() => 'readable', () => 'blocked by Chrome')
      return { post: await post.text(), noCors, expiredOtherSite: (await fetch(`${base}/session`)).status }
    }, foreign)
    assert.deepEqual(api, { post: 'fixture API', noCors: 'blocked by Chrome', expiredOtherSite: 401 })
    assert.equal(apiPosts, 1)
    assert.equal(noCorsGets, 1)
    assert.deepEqual(await session.run(plan), { code: 'verified', status: 'passed', completedActions: 2, assertions: [{ id: 'TC-1:A001', status: 'passed' }] })

    const left = await session.run({ path: '', actions: [
      { kind: 'click', target: { kind: 'link', name: '其他站点' } },
      { kind: 'click', target: { kind: 'button', name: '保存' } },
    ], assertions: [{ id: 'TC-1:A001', kind: 'visible', target: { kind: 'heading', name: '订单测试' } }] })
    assert.equal(page.url(), `${foreign}/outside`, 'Chrome did not block the cross-origin navigation')
    assert.deepEqual(left, { code: 'outside_environment', status: 'blocked', completedActions: 1, assertions: [{ id: 'TC-1:A001', status: 'missing' }] })
    assert.equal(foreignClicks, 0)
    assert.equal(session.isOpen(), true)
    assert.deepEqual(await session.check(), { code: 'ready', marker: 'exact_match' })

    assert.equal(await page.evaluate(async () => (await fetch('/session')).status), 401)
    assert.deepEqual(await session.run(plan), { code: 'login_required', status: 'blocked', completedActions: 0, assertions: [{ id: 'TC-1:A001', status: 'missing' }] })
    assert.equal(proxyCalls, 0)
    await session.close()
  } finally {
    await chrome?.close()
    await Promise.all([identity, site].map(server => new Promise<void>(resolve => server.close(() => resolve()))))
  }
})
