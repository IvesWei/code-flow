import { createHash } from 'node:crypto'
import type { ExecutionEnvironmentCheck, ExecutionEnvironmentOption } from '../../shared/testing.js'

export interface QaEnvironment extends ExecutionEnvironmentOption {
  revision: string
  baseUrl: string
  readinessUrl: string
  repository: string
  ownerIds: number[]
}

const key = /^[a-z][a-z0-9-]{0,39}$/
const sha = /^[a-f0-9]{40}$/i
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

export function qaEnvironments(source = process.env.CODEFLOW_QA_ENVIRONMENTS): QaEnvironment[] {
  if (!source) return []
  const entries: unknown = JSON.parse(source)
  if (!Array.isArray(entries) || entries.length > 50) throw new Error('Invalid CODEFLOW_QA_ENVIRONMENTS')
  const ids = new Set<string>()
  return entries.map((entry: unknown) => {
    if (!plain(entry) || typeof entry.id !== 'string' || !key.test(entry.id) || ids.has(entry.id)
      || typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 100
      || typeof entry.repository !== 'string' || !entry.repository
      || !Array.isArray(entry.ownerIds) || !entry.ownerIds.length
      || !entry.ownerIds.every((owner: unknown) => typeof owner === 'number' && Number.isSafeInteger(owner) && owner > 0)
      || typeof entry.baseUrl !== 'string' || typeof entry.readinessUrl !== 'string'
      || !Array.isArray(entry.components) || !entry.components.length || entry.components.length > 8
      || !entry.components.every((item: unknown) => typeof item === 'string' && key.test(item))
      || new Set(entry.components).size !== entry.components.length) throw new Error('Invalid CODEFLOW_QA_ENVIRONMENTS entry')
    const base = new URL(entry.baseUrl), readiness = new URL(entry.readinessUrl)
    if (!['http:', 'https:'].includes(base.protocol) || base.origin !== readiness.origin
      || [base, readiness].some(url => url.username || url.password || url.search || url.hash)) throw new Error('Invalid QA endpoint')
    ids.add(entry.id)
    const config = { id: entry.id, name: entry.name, repository: entry.repository, ownerIds: [...new Set<number>(entry.ownerIds)].sort((a, b) => a - b), components: [...entry.components] as string[],
      baseUrl: base.href, readinessUrl: readiness.href }
    return { ...config, revision: createHash('sha256').update(JSON.stringify(config)).digest('hex') }
  })
}

export async function inspectQaEnvironment(config: QaEnvironment, expected: Record<string, string>, signal: AbortSignal): Promise<ExecutionEnvironmentCheck> {
  const at = new Date().toISOString()
  const blocked = (code: ExecutionEnvironmentCheck['code']): ExecutionEnvironmentCheck => ({ at, status: 'blocked', code })
  let value: unknown
  try {
    const options = { redirect: 'error' as const, cache: 'no-store' as const, signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]) }
    const base = await fetch(config.baseUrl, { ...options, method: 'HEAD' })
    if (!base.ok && ![401, 403, 405].includes(base.status)) return blocked('unreachable')
    const response = await fetch(config.readinessUrl, options)
    if (!response.ok || !response.body) { await response.body?.cancel(); return blocked('unreachable') }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let size = 0, text = ''
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        size += chunk.value.byteLength
        if (size > 16384) return blocked('unreachable')
        text += decoder.decode(chunk.value, { stream: true })
      }
    } finally { await reader.cancel() }
    value = JSON.parse(text + decoder.decode())
  } catch {
    signal.throwIfAborted()
    return blocked('unreachable')
  }
  if (!plain(value) || value.loginReady !== true) return blocked('login_not_ready')
  if (value.dataReady !== true) return blocked('data_not_ready')
  const deploymentId = typeof value.deploymentId === 'string' && /^[a-z0-9_.-]{1,100}$/i.test(value.deploymentId) ? value.deploymentId : undefined
  const commits = plain(value.commits) ? value.commits : {}
  const observedCommits: Record<string, string> = {}
  for (const component of config.components) {
    const observed = commits[component]
    if (typeof observed === 'string' && sha.test(observed)) observedCommits[component] = observed.toLowerCase()
  }
  const detail = { at, deploymentId, observedCommits }
  if (config.components.some(component => observedCommits[component] && expected[component] && observedCommits[component] !== expected[component])) {
    return { ...detail, status: 'blocked', code: 'version_mismatch' }
  }
  if (!deploymentId || config.components.some(component => !observedCommits[component] || !expected[component])) {
    return { ...detail, status: 'unverified', code: 'version_unknown' }
  }
  return { ...detail, status: 'ready', code: 'ready' }
}
