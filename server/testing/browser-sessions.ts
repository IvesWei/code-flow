import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Browser, type BrowserContext, type Frame, type Locator, type Page, type Request, type Route } from 'playwright-core'
import { browserEnvironmentLimits, type BrowserAssertion, type BrowserCaseCode, type BrowserCasePlan, type BrowserCaseResult, type BrowserCheckCode, type BrowserCheckResult, type BrowserMarkerOutcome, type BrowserStaticIssue, type BrowserTarget } from '../../shared/testing-browser.js'
import type { BrowserEnvironment } from './browser-environment.js'
import { planningEnvironment } from './planning-model.js'

const actionTimeout = 4000
const navigationTimeout = 12000
const sessionLifetime = 30 * 60_000
const staticBodyLimit = 16 * 1024 * 1024
const staticIssueLimit = 5
const staticMime = {
  script: /^(?:application|text)\/(?:x-)?(?:java|ecma)script$/,
  stylesheet: /^text\/css$/,
  image: /^image\/[\w.+-]+$/,
  font: /^(?:font\/[\w.+-]+|application\/(?:font-(?:woff|sfnt)|vnd\.ms-fontobject|x-font-(?:woff|ttf|otf)|octet-stream))$/,
}
const isStaticType = (type: string): type is keyof typeof staticMime => Object.hasOwn(staticMime, type)
const loginField = 'input:is([type=password], [autocomplete~="current-password"], [autocomplete~="one-time-code"])'

type Outcome = Pick<BrowserCaseResult, 'code' | 'status' | 'assertions' | 'completedActions' | 'staticIssues'>
export type OpenTestBrowser = (config: BrowserEnvironment, signal: AbortSignal) => Promise<TestBrowser>
export interface TestBrowser {
  isOpen(): boolean
  showLogin(): Promise<BrowserCheckResult>
  check(): Promise<BrowserCheckResult>
  run(plan: BrowserCasePlan): Promise<Outcome>
  close(): Promise<void>
}

class BrowserStop extends Error {
  constructor(readonly code: BrowserCaseCode) { super(code) }
}

function locate(page: Page, target: BrowserTarget, includeHidden = false): Locator {
  if (target.kind === 'text') return page.getByText(target.name, { exact: true })
  if (target.kind === 'label') return page.getByLabel(target.name, { exact: true })
  return page.getByRole(target.kind, { name: target.name, exact: true, includeHidden })
}

const pagePath = (url: string) => new URL(url).pathname.replace(/\/+$/, '') || '/'

function inspectLoginMarker(page: Page, target: BrowserTarget) {
  const configured = locate(page, target).filter({ visible: true })
  const text = target.kind === 'text' ? undefined : page.getByText(target.name, { exact: true })
  const visibleText = text?.filter({ visible: true })
  const includingHidden = locate(page, target, true)
  return async (): Promise<BrowserMarkerOutcome> => {
    const preferred = await configured.count()
    if (preferred) return preferred === 1 ? 'exact_match' : 'ambiguous'
    const fallback = await visibleText?.count()
    if (fallback) return fallback === 1 ? 'visible_text_match' : 'ambiguous'
    return await includingHidden.count() || await text?.count() ? 'not_visible' : 'not_found'
  }
}

function controlIssue(element: Element, { fill, origin }: { fill: boolean; origin?: string }): 'outside_environment' | 'protected_control' | undefined {
  if (origin && element.ownerDocument.location?.origin !== origin) return 'outside_environment'
  const control = element instanceof HTMLLabelElement ? element.control ?? element : element
  const type = control.getAttribute('type') ?? ''
  const metadata = ['name', 'id', 'autocomplete', 'placeholder', 'aria-label'].map(key => control.getAttribute(key) ?? '').join(' ')
  const allowed = (!fill || (control instanceof HTMLInputElement && /^(text|search|number|tel|email|url)$/i.test(control.type)) || control instanceof HTMLTextAreaElement)
    && !/^(?:password|hidden|file)$/i.test(type)
    && !/password|passwd|(?:^|[\s_:-])(?:pwd|otp|username)(?:$|[\s_:-])|token|secret|credential|one[-_ ]?time[-_ ]?code|api[-_ ]?key|密码|验证码|口令/i.test(metadata)
  if (!allowed) return 'protected_control'
}

async function guardControl(locator: Locator, fill = false) {
  const issue = await locator.evaluate(controlIssue, { fill }, { timeout: actionTimeout })
  if (issue) throw new BrowserStop(issue)
}

const launchChrome = () => chromium.launch({
  channel: 'chrome', headless: false, chromiumSandbox: true, env: planningEnvironment(), timeout: navigationTimeout,
})

async function staticBody(response: Response): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader(), chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return Buffer.concat(chunks, bytes)
      bytes += value.byteLength
      if (bytes > staticBodyLimit) throw new Error('Static resource exceeds size limit')
      chunks.push(value)
    }
  } finally { await reader.cancel() }
}

async function serveStatic(route: Route, url: URL, type: keyof typeof staticMime, pageOrigin: string, lifetime: AbortSignal, fetchStatic: typeof fetch): Promise<BrowserStaticIssue['kind'] | undefined> {
  const request = route.request()
  const origin = request.headers().origin
  if (origin && origin !== pageOrigin) return 'load_failed'
  // Do not share Playwright's browser cookie jar or forward browser credentials and referrers to CDNs.
  const response = await fetchStatic(url, {
    method: request.method(), redirect: 'manual', credentials: 'omit',
    headers: origin ? { origin } : {},
    signal: AbortSignal.any([lifetime, AbortSignal.timeout(navigationTimeout)]),
  })
  const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ?? ''
  const cors = response.headers.get('access-control-allow-origin')
  // Playwright's fulfill can add missing CORS headers. Do not extend the CDN's stated permissions.
  if (!response.ok || !staticMime[type].test(mime) || (origin && cors !== '*' && cors !== origin) || Number(response.headers.get('content-length')) > staticBodyLimit) {
    await response.body?.cancel()
    return response.status >= 300 && response.status < 400 && response.headers.has('location') ? 'redirect' : 'load_failed'
  }
  const headers: Record<string, string> = {}
  for (const name of ['content-type', 'access-control-allow-origin', 'cross-origin-resource-policy', 'x-content-type-options']) {
    const value = response.headers.get(name)
    if (value) headers[name] = value
  }
  await route.fulfill({ status: response.status, headers, body: await staticBody(response) })
}

const observe = () => ({ foreignNavigation: false, leftEnvironment: false, unauthorized: false, staticIssues: [] as BrowserStaticIssue[] })
type Observation = ReturnType<typeof observe>

async function restrictNetwork(context: BrowserContext, config: BrowserEnvironment, current: () => Observation, lifetime: AbortSignal, fetchStatic: typeof fetch) {
  const staticOrigins = new Set(config.staticOrigins)
  const staticFailures = new WeakMap<Request, () => void>()
  context.on('requestfailed', request => {
    if (request.failure()?.errorText !== 'net::ERR_ABORTED') staticFailures.get(request)?.()
  })
  await context.routeWebSocket('**/*', socket => socket.close())
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const navigation = request.isNavigationRequest()
    const observed = current()
    const type = request.resourceType()
    const recordStaticIssue = (source: URL, kind: BrowserStaticIssue['kind']) => {
      if (navigation || (type !== 'script' && type !== 'stylesheet') || !['https:', 'http:'].includes(source.protocol)
        || source.origin.length > browserEnvironmentLimits.staticOrigin || observed.staticIssues.length >= staticIssueLimit
        || observed.staticIssues.some(issue => issue.kind === kind && issue.origin === source.origin)) return
      observed.staticIssues.push({ kind, origin: source.origin })
    }
    const deny = () => { if (navigation) observed.foreignNavigation = true; return route.abort('blockedbyclient') }
    if (url.username || url.password) return deny()
    if (url.origin !== config.origin) {
      if (navigation || !isStaticType(type) || !['GET', 'HEAD'].includes(request.method())) return deny()
      if (url.protocol !== 'https:' || !staticOrigins.has(url.origin)) {
        recordStaticIssue(url, 'unlisted')
        return deny()
      }
      try {
        // Chrome may reject a fetched script or stylesheet even after the runner's checks.
        if (type === 'script' || type === 'stylesheet') staticFailures.set(request, () => recordStaticIssue(url, 'load_failed'))
        const issue = await serveStatic(route, url, type, config.origin, lifetime, fetchStatic)
        if (!issue) return
        recordStaticIssue(url, issue)
      } catch { recordStaticIssue(url, 'load_failed') }
      staticFailures.delete(request)
      return route.abort('blockedbyclient').catch(() => undefined)
    }
    try {
      // Inspect redirects before Chrome can follow them, including POST redirects during login.
      const response = await route.fetch({ maxRedirects: 0, timeout: navigationTimeout })
      try {
        const location = response.headers().location
        if (response.status() >= 300 && response.status() < 400 && location) {
          const destination = new URL(location, url)
          if (destination.origin !== config.origin || destination.username || destination.password) {
            recordStaticIssue(destination, 'redirect')
            return await deny()
          }
        }
        if (response.status() === 401) observed.unauthorized = true
        await route.fulfill({ response })
      } finally { await response.dispose() }
    } catch {
      // The navigation/locator caller receives the failed request, not server or page content.
      await route.abort('failed').catch(() => undefined)
    }
  })
}

export async function openTestBrowser(config: BrowserEnvironment, signal: AbortSignal, launch: () => Promise<Browser> = launchChrome, fetchStatic: typeof fetch = fetch): Promise<TestBrowser> {
  const browser = await launch()
  const lifetime = new AbortController()
  browser.once('disconnected', () => lifetime.abort())
  try {
    signal.throwIfAborted()
    const context = await browser.newContext({
      viewport: null, acceptDownloads: false, permissions: [], serviceWorkers: 'block',
    })
    const allowCrossOrigin = config.allowCrossOrigin === true
    let observation = observe()
    if (allowCrossOrigin) {
      // Leave network transport, redirects and credentials to Chrome, not an API-side proxy.
      const requests = new WeakMap<Request, Observation>()
      context.on('request', request => {
        if (new URL(request.url()).origin === config.origin) requests.set(request, observation)
      })
      context.on('response', response => {
        if (response.status() !== 401) return
        const observed = requests.get(response.request())
        if (observed) observed.unauthorized = true
      })
    } else await restrictNetwork(context, config, () => observation, lifetime.signal, fetchStatic)
    const page = await context.newPage()
    const close = async () => { lifetime.abort(); if (browser.isConnected()) await browser.close() }
    page.once('close', () => { void close().catch(() => console.warn('[testing] Test browser could not close.')) })
    context.on('page', popup => { if (popup !== page) void popup.close().catch(() => console.warn('[testing] Test browser popup could not close.')) })
    const isOpen = () => browser.isConnected() && !page.isClosed()
    const loginPath = pagePath(config.loginUrl)
    const checkPath = pagePath(config.checkUrl)
    const loginInput = page.locator(loginField).filter({ visible: true }).first()
    const readMarker = inspectLoginMarker(page, config.ready)
    const pageScope = () => {
      if (observation.foreignNavigation) return 'origin_blocked'
      if (observation.leftEnvironment) return 'outside_environment'
      const url = new URL(page.url())
      if (url.origin === config.origin) return
      if (!allowCrossOrigin) return 'origin_blocked'
      return ['https:', 'http:'].includes(url.protocol) ? 'outside_environment' : 'unreachable'
    }
    const currentCode = async (): Promise<BrowserCheckCode> => {
      if (!isOpen()) return 'session_closed'
      const scope = pageScope()
      if (scope) return scope
      if (observation.unauthorized || pagePath(page.url()) === loginPath) return 'login_required'
      try {
        const passwordField = await loginInput.isVisible()
        return pageScope() ?? (observation.unauthorized || passwordField ? 'login_required' : 'ready')
      } catch {
        return isOpen() ? 'unreachable' : 'session_closed'
      }
    }
    const knownFailure = async (fallback: BrowserCheckCode) => {
      if (!isOpen()) return 'session_closed'
      if (observation.foreignNavigation) return 'origin_blocked'
      const scope = pageScope()
      if (scope === 'outside_environment') return scope
      if (observation.unauthorized) return 'login_required'
      if (scope) return fallback
      const code = await currentCode()
      return code === 'ready' ? fallback : code
    }
    const visit = async (url: string, login = false): Promise<BrowserCheckCode> => {
      observation = observe()
      try {
        const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: navigationTimeout })
        if (!isOpen()) return 'session_closed'
        const scope = pageScope()
        if (scope) return scope
        if (response?.status() === 403) return 'access_denied'
        if (response?.status() === 401) return 'login_required'
        if (!response?.ok()) return 'unreachable'
        return login ? 'login_required' : await currentCode()
      } catch { return knownFailure('unreachable') }
    }
    const diagnoseStatic = (code: BrowserCheckCode): BrowserCheckResult => observation.staticIssues.length && !observation.unauthorized
      && (code === 'ready' || code === 'login_required' || code === 'login_unverified' || code === 'unreachable')
      ? { code: 'static_resources_blocked', staticIssues: [...observation.staticIssues] } : { code }
    const checkNormalPage = async (checkResources = true) => {
      const code = await currentCode()
      const checked = checkResources ? diagnoseStatic(code).code : code
      if (checked !== 'ready') throw new BrowserStop(checked)
    }
    const assertion = async (entry: BrowserAssertion): Promise<boolean> => {
      const locator = locate(page, entry.target)
      const deadline = Date.now() + actionTimeout
      let hiddenSince: number | undefined
      do {
        await checkNormalPage()
        if (await locator.count() > 1) throw new BrowserStop('target_ambiguous')
        const visible = await locator.isVisible()
        if (entry.kind === 'hidden') {
          hiddenSince = visible ? undefined : hiddenSince ?? Date.now()
          if (hiddenSince !== undefined && Date.now() - hiddenSince >= 750) return true
        }
        if (entry.kind === 'visible' && visible) return true
        if (visible && entry.kind === 'contains') {
          await guardControl(locator)
          if ((await locator.innerText({ timeout: actionTimeout })).replace(/\s+/g, ' ').includes(entry.expected.replace(/\s+/g, ' '))) return true
        }
        if (visible && entry.kind === 'enabled' && await locator.isEnabled({ timeout: actionTimeout })) return true
        if (visible && entry.kind === 'disabled' && await locator.isDisabled({ timeout: actionTimeout })) return true
        await delay(120)
      } while (Date.now() < deadline)
      return false
    }
    return {
      isOpen,
      close,
      async showLogin() {
        const code = await visit(config.loginUrl, true)
        if (isOpen()) await page.bringToFront()
        return diagnoseStatic(code)
      },
      async check() {
        const code = await visit(config.checkUrl)
        if (code !== 'ready') return diagnoseStatic(code)
        const deadline = Date.now() + actionTimeout
        let marker: BrowserMarkerOutcome
        do {
          const before = await currentCode()
          if (before !== 'ready') return diagnoseStatic(before)
          if (pagePath(page.url()) !== checkPath) marker = 'different_page'
          else {
            try { marker = await readMarker() }
            catch { marker = 'inspection_failed'; break }
            if (marker === 'exact_match' || marker === 'visible_text_match') {
              const after = await currentCode()
              if (after !== 'ready') return diagnoseStatic(after)
              if (pagePath(page.url()) === checkPath) return { code: 'ready', marker }
              marker = 'different_page'
            }
          }
          const remaining = deadline - Date.now()
          if (remaining > 0) await delay(Math.min(120, remaining))
        } while (Date.now() < deadline)
        const result = diagnoseStatic(await knownFailure('login_unverified'))
        return result.code === 'login_unverified' ? { ...result, marker } : result
      },
      async run(plan) {
        const evidence: Outcome['assertions'] = plan.assertions.map(({ id }) => ({ id, status: 'missing' }))
        let completedActions = 0
        const result = (code: Outcome['code'], status: Outcome['status']): Outcome => ({ code, status, completedActions, assertions: evidence,
          ...(code === 'static_resources_blocked' ? { staticIssues: [...observation.staticIssues] } : {}) })
        const trackCaseNavigation = (frame: Frame) => {
          if (frame !== page.mainFrame()) return
          const url = new URL(frame.url())
          if (['https:', 'http:'].includes(url.protocol) && url.origin !== config.origin) observation.leftEnvironment = true
        }
        if (allowCrossOrigin) page.on('framenavigated', trackCaseNavigation)
        try {
          await checkNormalPage(false)
          const checked = diagnoseStatic(await visit(plan.path ? new URL(plan.path, config.origin).href : config.checkUrl)).code
          if (checked !== 'ready') return result(checked, 'blocked')
          for (const step of plan.actions) {
            await checkNormalPage()
            const element = locate(page, step.target)
            if (await element.count() > 1) throw new BrowserStop('target_ambiguous')
            await element.waitFor({ state: 'visible', timeout: actionTimeout })
            // Pin the reviewed document's element; a locator could resolve again after a cross-site navigation.
            const handle = allowCrossOrigin ? await element.elementHandle({ timeout: actionTimeout }) : undefined
            try {
              if (handle) {
                const issue = await handle.evaluate(controlIssue, { fill: step.kind === 'fill', origin: config.origin })
                if (issue) throw new BrowserStop(issue)
                await checkNormalPage()
              } else await guardControl(element, step.kind === 'fill')
              const control = handle ?? element
              if (step.kind === 'fill') await control.fill(step.value, { timeout: actionTimeout })
              else await control.click({ timeout: actionTimeout })
              completedActions++
            } finally { await handle?.dispose() }
          }
          for (const [index, entry] of plan.assertions.entries()) {
            const matches = await assertion(entry)
            await checkNormalPage()
            evidence[index].status = matches ? 'passed' : 'failed'
          }
          return evidence.every(item => item.status === 'passed') ? result('verified', 'passed') : result('assertion_failed', 'failed')
        } catch (error) {
          const code = diagnoseStatic(await knownFailure('ready')).code
          if (code !== 'ready') return result(code, 'blocked')
          const failure = error instanceof BrowserStop ? error.code : 'action_failed'
          return result(failure, failure === 'protected_control' || failure === 'outside_environment' ? 'blocked' : 'incomplete')
        } finally { if (allowCrossOrigin) page.off('framenavigated', trackCaseNavigation) }
      },
    }
  } catch (error) {
    await browser.close()
    throw error
  }
}

interface Session {
  key: string
  revision: string
  browser?: TestBrowser
  launching?: Promise<TestBrowser>
  timer?: NodeJS.Timeout
  closing?: Promise<void>
}

export class BrowserSessionBusy extends Error {}

export class TestBrowserSessions {
  private session?: Session
  constructor(private readonly launch: OpenTestBrowser = openTestBrowser) {}

  get(key: string, revision: string) {
    const session = this.session
    return session?.key === key && session.revision === revision && !session.closing && session.browser?.isOpen() ? session.browser : undefined
  }

  async open(key: string, config: BrowserEnvironment, signal: AbortSignal): Promise<BrowserCheckResult> {
    const current = this.session
    if (current?.closing || current && !current.browser) throw new BrowserSessionBusy()
    if (current?.browser?.isOpen()) {
      if (current.key !== key || current.revision !== config.revision) throw new BrowserSessionBusy()
      return current.browser.showLogin()
    }
    if (current) await this.close(current.key)
    if (this.session) throw new BrowserSessionBusy()
    const session: Session = { key, revision: config.revision }
    this.session = session
    try {
      session.launching = Promise.resolve().then(() => this.launch(config, signal))
      const browser = await session.launching
      session.browser = browser
      if (signal.aborted || session.closing) { await this.close(key); return { code: 'session_closed' } }
      session.timer = setTimeout(() => { void this.close(key).catch(() => console.warn('[testing] Expired test browser could not close.')) }, sessionLifetime).unref()
      return await browser.showLogin()
    } catch {
      await this.close(key)
      return { code: signal.aborted ? 'session_closed' : 'browser_unavailable' }
    }
  }

  async close(key: string) {
    const session = this.session
    if (session?.key !== key) return
    if (!session.closing) {
      clearTimeout(session.timer)
      session.closing = Promise.resolve().then(async () => {
        const browser = session.browser ?? await session.launching?.catch(() => undefined)
        await browser?.close()
      }).finally(() => {
        if (this.session !== session) return
        if (session.browser?.isOpen()) session.closing = undefined
        else this.session = undefined
      })
    }
    await session.closing
  }
}
