import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { codebaseLimits } from './security.js'

const repoLocks = new Map<string, Promise<void>>()

export async function withRepoLock<Result>(key: string, work: () => Promise<Result>): Promise<Result> {
  const previous = repoLocks.get(key) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>(resolve => { release = resolve })
  const tail = previous.catch(() => {}).then(() => current)
  repoLocks.set(key, tail)
  await previous.catch(() => {})
  try {
    return await work()
  } finally {
    release()
    if (repoLocks.get(key) === tail) repoLocks.delete(key)
  }
}

export class LruContentCache {
  private readonly entries = new Map<string, { content: string; bytes: number }>()
  private totalBytes = 0

  constructor(
    private readonly maxEntries = codebaseLimits.lruMaxEntries,
    private readonly maxBytes = codebaseLimits.lruMaxBytes,
  ) {}

  get(key: string): string | undefined {
    const found = this.entries.get(key)
    if (!found) return undefined
    this.entries.delete(key)
    this.entries.set(key, found)
    return found.content
  }

  has(key: string): boolean {
    return this.entries.has(key)
  }

  set(key: string, content: string): void {
    const bytes = Buffer.byteLength(content, 'utf8')
    if (bytes > this.maxBytes) return
    const existing = this.entries.get(key)
    if (existing) {
      this.totalBytes -= existing.bytes
      this.entries.delete(key)
    }
    while (this.entries.size >= this.maxEntries || this.totalBytes + bytes > this.maxBytes) {
      const oldest = this.entries.keys().next()
      if (oldest.done) break
      const item = this.entries.get(oldest.value)!
      this.totalBytes -= item.bytes
      this.entries.delete(oldest.value)
    }
    this.entries.set(key, { content, bytes })
    this.totalBytes += bytes
  }

  clear(): void {
    this.entries.clear()
    this.totalBytes = 0
  }

  stats(): { entries: number; bytes: number } {
    return { entries: this.entries.size, bytes: this.totalBytes }
  }
}

export async function readJsonFile<Value>(path: string): Promise<Value | undefined> {
  try {
    const raw = await readFile(path, 'utf8')
    return JSON.parse(raw) as Value
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    return undefined
  }
}

export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

export function codebaseRoot(dataRoot: string): string {
  return join(dataRoot, 'codebase')
}

export function bareRepoPath(dataRoot: string, repoHash: string): string {
  return join(codebaseRoot(dataRoot), 'repos', `${repoHash}.git`)
}

export function manifestPath(dataRoot: string, repoHash: string, indexKey: string): string {
  return join(codebaseRoot(dataRoot), 'manifests', repoHash, `${indexKey}.json`)
}

export function indexPath(dataRoot: string, repoHash: string, indexKey: string): string {
  return join(codebaseRoot(dataRoot), 'indexes', repoHash, `${indexKey}.json`)
}

export function latestIndexMetaPath(dataRoot: string, repoHash: string, scopeKey: string): string {
  return join(codebaseRoot(dataRoot), 'indexes', repoHash, `latest-${scopeKey}.json`)
}

export function knowledgeCardsPath(dataRoot: string, repoHash: string): string {
  return join(codebaseRoot(dataRoot), 'knowledge', `${repoHash}.json`)
}
