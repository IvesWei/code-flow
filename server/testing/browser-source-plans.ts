import { buildAssertionManifest } from '../../shared/test-execution.js'
import type { SelfTestCase } from '../../shared/task.js'
import { browserPlanLimits, type BrowserAssertionKind, type BrowserCasePlan, type BrowserSourceCandidate, type BrowserSourceIssue, type BrowserSourceLocation, type BrowserTargetKind } from '../../shared/testing-browser.js'
import { parseBrowserApproval, type BrowserEnvironment } from './browser-environment.js'
import type { indexBrowserSource } from './browser-source-index.js'

const quotes: ReadonlyMap<string, string> = new Map([['「', '」'], ['『', '』'], ['“', '”'], ['‘', '’'], ['"', '"'], ['`', '`']])
const protectedName = /密码|验证码|口令|密钥|凭证|登录|登出|退出|注销|上传|下载|导入|导出|password|passcode|sign[\s_-]*(?:in|out)|log[\s_-]*(?:in|out)|\b(?:otp|token|secret|upload|download)\b/iu
const explicitKinds = new Map<string, BrowserTargetKind>([
  ['按钮', 'button'], ['链接', 'link'], ['菜单项', 'menuitem'], ['标题', 'heading'], ['字段', 'label'], ['输入框', 'label'], ['可见文字', 'text'],
  ['button', 'button'], ['link', 'link'], ['menu item', 'menuitem'], ['heading', 'heading'], ['field', 'label'],
])
const suffixes = [...explicitKinds.keys()]
const actionKinds: BrowserTargetKind[] = ['button', 'link', 'menuitem']
type SourceIndex = ReturnType<typeof indexBrowserSource>

function unquote(value: string) {
  const trimmed = value.trim(), end = quotes.get(trimmed[0])
  return end && trimmed.length >= 2 && trimmed.endsWith(end) && !trimmed.slice(1, -1).includes(end) ? trimmed.slice(1, -1) : undefined
}

function clauses(value: string, separators: string): string[] {
  const parts: string[] = []
  let start = 0, quote: string | undefined
  for (let i = 0; i < value.length; i++) {
    const character = value[i]
    if (quote) { if (quote === character) quote = undefined; continue }
    quote = quotes.get(character)
    if (!quote && separators.includes(character)) { parts.push(value.slice(start, i)); start = i + 1 }
  }
  parts.push(value.slice(start))
  return parts.map(part => part.trim()).filter(Boolean)
}

function targetName(raw: string): { name: string; kind?: BrowserTargetKind } {
  const clean = raw.trim()
  const quoted = unquote(clean)
  if (quoted !== undefined) return { name: quoted.trim() }
  const suffix = suffixes.find(word => /^[a-z]/.test(word) ? clean.toLowerCase().endsWith(` ${word}`) : clean.endsWith(word))
  if (suffix) return { name: (unquote(clean.slice(0, -suffix.length)) ?? clean.slice(0, -suffix.length)).trim(), kind: explicitKinds.get(suffix) }
  const prefix = suffixes.find(word => clean.startsWith(word) && unquote(clean.slice(word.length)) !== undefined)
  return prefix ? { name: unquote(clean.slice(prefix.length))!.trim(), kind: explicitKinds.get(prefix) } : { name: clean }
}

function matchTarget(index: SourceIndex, raw: string, kinds?: readonly BrowserTargetKind[]) {
  const { name, kind } = targetName(raw)
  const matches = (index.names.get(name.replace(/\s+/gu, ' ')) ?? []).filter(entry =>
    (!kinds || kinds.includes(entry.target.kind)) && (!kind || kind === entry.target.kind))
  return matches.length === 1 ? matches[0] : matches.length ? 'ambiguous_target' as const : 'missing_target' as const
}

function literalValue(raw: string) {
  const value = unquote(raw) ?? (/^-?\d+(?:\.\d+)?$/.test(raw.trim()) ? raw.trim() : undefined)
  return value !== undefined && value.length <= browserPlanLimits.text && !/[\p{Cc}]/u.test(value) ? value : undefined
}

function testValue(raw: string, data: string) {
  const name = targetName(raw).name
  const values = clauses(data, ';；\r\n').flatMap(entry => {
    const pair = /^(.+?)\s*[:：=]\s*(.+)$/.exec(entry)
    if (!pair || targetName(pair[1]).name !== name) return []
    return [literalValue(pair[2])]
  })
  return values.length === 1 ? values[0] : undefined
}

function plannedAssertion(raw: string): { target: string; kind: BrowserAssertionKind; expected?: string } | undefined {
  const value = raw.trim().replace(/[。；;.]$/u, '').replace(/^(?:确认|验证|检查|断言|Verify\s+(?:that\s+)?|Assert\s+(?:that\s+)?)/iu, '').trim()
  const contains = /^(.+?)(?:的(?:文字|文本|内容))?\s*(?:包含|contains\s+)\s*(.+)$/iu.exec(value)
  if (contains) {
    const expected = literalValue(contains[2])
    return expected ? { target: contains[1], kind: 'contains', expected } : undefined
  }
  const leading = /^(?:页面(?:上)?\s*)?(?:应(?:当)?\s*)?(不显示|未显示|未出现|显示|出现|看不到|看得到)\s*(.+)$/u.exec(value)
  if (leading) return { target: leading[2], kind: /^(?:不|未|看不到)/.test(leading[1]) ? 'hidden' : 'visible' }
  const trailing = /^(.+?)\s*(?:应(?:当)?(?:为)?\s*)?(不可见|不可用|不可点击|未显示|已显示|可见|禁用|可用|可点击|启用)$/u.exec(value)
  if (trailing) {
    const kind = /^(?:不可见|未显示)$/.test(trailing[2]) ? 'hidden' : /^(?:不可用|不可点击|禁用)$/.test(trailing[2]) ? 'disabled'
      : /^(?:可用|可点击|启用)$/.test(trailing[2]) ? 'enabled' : 'visible'
    return { target: trailing[1], kind }
  }
  const english = /^(?:the\s+)?(.+?)\s+(?:is\s+)?(visible|hidden|disabled|enabled)$/i.exec(value)
  if (!english) return
  const kind = english[2].toLowerCase()
  if (kind === 'visible' || kind === 'hidden' || kind === 'disabled' || kind === 'enabled') return { target: english[1], kind }
}

const stepStart = /^(?:步骤\s*)?\d{1,2}\s*[.)）、:：]\s*|^[-*]\s+/u
const openPage = /^(?:(?:打开|访问|导航至|进入)\s*|(?:Open|Visit|Navigate to)\s+)(.+)$/iu
const configuredPage = /^(?:已登录(?:系统|测试环境)?|(?:登录后)?业务页(?:面)?|登记的业务页(?:面)?|测试业务页(?:面)?|registered business page)$/iu
const click = /^(?:(?:点击|单击|按下)\s*|Click\s+)(.+)$/iu
const enter = /^(?:在)\s*(.+?)\s*(?:中|内)\s*(?:输入|填写)\s*(.*)$/u
const fill = /^(?:(?:填写|输入)\s*(.+?)(?:\s*(?:为|[:：=])\s*(.+))?|Fill\s+(.+?)\s+with\s+(.+))$/iu
const clear = /^(?:清空\s*|Clear\s+)(.+)$/iu

export function compileBrowserSourcePlan(testCase: SelfTestCase, index: SourceIndex, environment: BrowserEnvironment): BrowserSourceCandidate {
  const issue = (value: BrowserSourceIssue, at?: { step: number } | { assertionId: string }): BrowserSourceCandidate => ({ issue: value, ...at })
  const manifest = buildAssertionManifest(testCase)
  if (!manifest.assertions.length || testCase.classification && testCase.classification.testType !== 'functional') return issue('unsupported_case')
  const evidence = new Map<string, BrowserSourceLocation>()
  const cite = (location: BrowserSourceLocation) => evidence.set(`${location.file}:${location.line}`, location)
  const plan: BrowserCasePlan = { path: '', actions: [], assertions: [] }
  const steps = clauses(testCase.steps, ';；\r\n。').map(step => step.replace(stepStart, '').replace(/^(?:然后|接着|再)\s*/u, '').replace(/[。.]$/u, '').trim())
  let opened = false
  for (const [i, text] of steps.entries()) {
    const step = i + 1
    const open = openPage.exec(text)
    if (open || configuredPage.test(text)) {
      if (opened || plan.actions.length) return issue('unsupported_step', { step })
      const raw = open ? open[1].trim() : text
      const target = unquote(raw) ?? raw
      const label = raw.replace(/(?:页面|页)$/u, '').trim()
      if (!configuredPage.test(target) && target !== environment.ready.name && (unquote(label) ?? label) !== environment.ready.name) {
        const found = index.routes.get(target)
        if (!found && target !== new URL(environment.checkUrl).pathname) return issue('unverified_path', { step })
        if (found) cite(found)
        plan.path = target
      }
      opened = true
      continue
    }

    const clicked = click.exec(text)
    const entered = enter.exec(text)
    const filled = fill.exec(text)
    const cleared = clear.exec(text)
    const field = entered?.[1] ?? filled?.[1] ?? filled?.[3] ?? cleared?.[1]
    const raw = clicked?.[1] ?? field
    if (!raw || protectedName.test(targetName(raw).name)) return issue('unsupported_step', { step })
    const found = matchTarget(index, raw, clicked ? actionKinds : ['label'])
    if (typeof found === 'string') return issue(found, { step })
    if (clicked) plan.actions.push({ kind: 'click', target: found.target })
    else if (found.target.kind === 'label') {
      const rawValue = entered?.[2] || filled?.[2] || filled?.[4]
      const value = cleared ? '' : rawValue ? literalValue(rawValue) : testValue(raw, testCase.testData ?? '')
      if (value === undefined) return issue('missing_data', { step })
      plan.actions.push({ kind: 'fill', target: { kind: 'label', name: found.target.name }, value })
    }
    cite(found.location)
    if (plan.actions.length > browserPlanLimits.actions) return issue('unsupported_step', { step })
  }

  for (const { id, definition } of manifest.assertions) {
    const parsed = plannedAssertion(definition)
    if (!parsed) return issue('unsupported_assertion', { assertionId: id })
    const kinds = parsed.kind === 'enabled' || parsed.kind === 'disabled' ? [...actionKinds, 'label' as const] : undefined
    const found = matchTarget(index, parsed.target, kinds)
    if (typeof found === 'string') return issue(found, { assertionId: id })
    if (parsed.kind === 'contains') {
      if (!parsed.expected) return issue('unsupported_assertion', { assertionId: id })
      plan.assertions.push({ id, kind: 'contains', expected: parsed.expected, target: found.target })
    } else plan.assertions.push({ id, kind: parsed.kind, target: found.target })
    cite(found.location)
  }

  try {
    const result = parseBrowserApproval({ version: 1, confirm: true, plan }, manifest.assertions.map(item => item.id), environment)
    if ('plan' in result) return { plan: result.plan, evidence: [...evidence.values()] }
  } catch {
    return issue('invalid_plan')
  }
  return issue('invalid_plan')
}
