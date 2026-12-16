import { createHash } from 'node:crypto'
import type { RequirementProject, RequirementSourceAnchor } from '../../shared/requirements.js'
import { bareRepoPath, knowledgeCardsPath, readJsonFile, withRepoLock, writeJsonAtomic } from './cache.js'
import { expandAffectedFiles } from './indexer/outline.js'
import type { GitNativeProvider } from './providers/git-native.js'
import type { DependencyGraph, LogicCard, LogicCardLookupResult } from './types.js'

interface StoredKnowledgeFile {
  schemaVersion: 1
  repoHash: string
  cards: LogicCard[]
}

const MAX_CARDS_PER_REPO = 80
const MAX_PROMPT_CARDS = 12
const MAX_PROMPT_CHARS = 6000

function moduleKeyOf(path: string): string {
  const parts = path.split('/').filter(Boolean)
  if (parts.length <= 1) return '(root)'
  if (parts.length === 2) return parts[0]
  // Group Java packages by feature directory or frontend pages by page folder
  const javaIdx = parts.indexOf('java')
  if (javaIdx >= 0 && parts.length > javaIdx + 4) {
    return parts.slice(0, Math.min(parts.length - 1, javaIdx + 6)).join('/')
  }
  return parts.slice(0, Math.min(parts.length - 1, 3)).join('/')
}

function cardIdFor(directory: string | undefined, moduleName: string): string {
  return createHash('sha256').update(`${directory || ''}:${moduleName}`).digest('hex').slice(0, 16)
}

export class KnowledgeCache {
  constructor(
    private readonly dataRoot: string,
    private readonly provider: GitNativeProvider,
  ) {}

  async loadRaw(repoHash: string): Promise<LogicCard[]> {
    const stored = await readJsonFile<StoredKnowledgeFile>(knowledgeCardsPath(this.dataRoot, repoHash))
    if (!stored || stored.schemaVersion !== 1 || !Array.isArray(stored.cards)) return []
    return stored.cards
  }

  async lookupValidCards(
    repoHash: string,
    currentCommit: string,
    graph: DependencyGraph,
    directory?: string,
    signal?: AbortSignal,
  ): Promise<LogicCardLookupResult> {
    const cards = await this.loadRaw(repoHash)
    if (!cards.length) return { valid: [], invalidatedIds: [] }
    const scoped = cards.filter(card => (card.directory || '') === (directory || ''))
    if (!scoped.length) return { valid: [], invalidatedIds: [] }

    const repoDir = bareRepoPath(this.dataRoot, repoHash)
    const affectedByCommit = new Map<string, Set<string> | null>()
    const valid: LogicCard[] = []
    const invalidatedIds: string[] = []

    for (const card of scoped) {
      if (card.commit === currentCommit) {
        valid.push(card)
        continue
      }
      if (!affectedByCommit.has(card.commit)) {
        const diff = await this.provider.diffCommits(repoDir, card.commit, currentCommit, directory, signal)
        if (!diff) {
          affectedByCommit.set(card.commit, null)
        } else {
          const directlyChanged = [...diff.added, ...diff.modified, ...diff.deleted]
          affectedByCommit.set(card.commit, expandAffectedFiles(directlyChanged, graph, 3))
        }
      }
      const affected = affectedByCommit.get(card.commit)
      if (!affected) {
        invalidatedIds.push(card.id)
        continue
      }
      const touched = card.keyFiles.some(file => affected.has(file))
      if (touched) invalidatedIds.push(card.id)
      else valid.push(card)
    }

    return { valid, invalidatedIds }
  }

  async upsertCards(repoHash: string, incoming: readonly LogicCard[]): Promise<LogicCard[]> {
    if (!incoming.length) return []
    return await withRepoLock(`knowledge:${repoHash}`, async () => {
      const existing = await this.loadRaw(repoHash)
      const byId = new Map<string, LogicCard>(existing.map(card => [card.id, card]))
      for (const card of incoming) {
        byId.set(card.id, card)
      }
      const merged = [...byId.values()]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, MAX_CARDS_PER_REPO)
      await writeJsonAtomic(knowledgeCardsPath(this.dataRoot, repoHash), {
        schemaVersion: 1,
        repoHash,
        cards: merged,
      } satisfies StoredKnowledgeFile)
      return merged
    })
  }

  distillCardsFromAnalysis(input: {
    repoHash: string
    repository: string
    branch?: string
    directory?: string
    commit: string
    sourceId: string
    evidence: RequirementProject['evidence']
    sourceAnchors?: RequirementSourceAnchor[]
  }): LogicCard[] {
    const now = new Date().toISOString()
    const byModule = new Map<string, {
      entrypoints: Set<string>
      keyFiles: Set<string>
      rules: Set<string>
      summaries: string[]
      limitations: string[]
    }>()

    const ensure = (mod: string) => {
      let bucket = byModule.get(mod)
      if (!bucket) {
        bucket = { entrypoints: new Set(), keyFiles: new Set(), rules: new Set(), summaries: [], limitations: [] }
        byModule.set(mod, bucket)
      }
      return bucket
    }

    for (const item of input.evidence) {
      if (item.sourceId !== input.sourceId) continue
      const refs = item.references ?? []
      if (!refs.length) continue
      const modules = new Set(refs.map(ref => moduleKeyOf(ref.path)))
      for (const mod of modules) {
        const bucket = ensure(mod)
        if (item.summary.trim() && !bucket.summaries.includes(item.summary.trim())) {
          bucket.summaries.push(item.summary.trim().slice(0, 600))
        }
        if (item.limitations.trim() && !bucket.limitations.includes(item.limitations.trim())) {
          bucket.limitations.push(item.limitations.trim().slice(0, 300))
        }
        for (const ref of refs) {
          if (moduleKeyOf(ref.path) === mod) {
            bucket.keyFiles.add(ref.path)
            const firstQuoteLine = ref.quote.replace(/\r\n?/g, '\n').split('\n')[0]?.trim()
            if (firstQuoteLine) bucket.rules.add(`${ref.path}: ${firstQuoteLine.slice(0, 140)}`)
          }
        }
      }
    }

    for (const anchor of input.sourceAnchors ?? []) {
      if (anchor.sourceId !== input.sourceId) continue
      const mod = moduleKeyOf(anchor.pageFile)
      const bucket = ensure(mod)
      bucket.keyFiles.add(anchor.pageFile)
      if (anchor.layout) bucket.keyFiles.add(anchor.layout)
      if (anchor.route) bucket.entrypoints.add(anchor.route)
      bucket.entrypoints.add(anchor.pageFile)
      if (anchor.summary.trim()) bucket.summaries.push(`${anchor.domain}: ${anchor.summary.trim().slice(0, 400)}`)
    }

    const cards: LogicCard[] = []
    for (const [mod, bucket] of byModule.entries()) {
      if (!bucket.keyFiles.size) continue
      cards.push({
        id: cardIdFor(input.directory, mod),
        repoHash: input.repoHash,
        repository: input.repository,
        ...(input.branch ? { branch: input.branch } : {}),
        ...(input.directory ? { directory: input.directory } : {}),
        commit: input.commit,
        module: mod,
        title: mod,
        summary: bucket.summaries.join(' | ').slice(0, 1000) || `Verified module ${mod}`,
        entrypoints: [...bucket.entrypoints].slice(0, 12),
        keyFiles: [...bucket.keyFiles].slice(0, 24),
        rules: [...bucket.rules].slice(0, 16),
        ...(bucket.limitations.length ? { limitations: bucket.limitations.join('; ').slice(0, 400) } : {}),
        updatedAt: now,
      })
    }
    return cards
  }
}

export function formatLogicCardsForManifest(cards: readonly LogicCard[]): {
  count: number
  cards: { module: string; commit: string; summary: string; entrypoints: string[]; keyFiles: string[] }[]
} | undefined {
  if (!cards.length) return undefined
  const selected: { module: string; commit: string; summary: string; entrypoints: string[]; keyFiles: string[] }[] = []
  let chars = 0
  for (const card of cards.slice(0, MAX_PROMPT_CARDS)) {
    const entry = {
      module: card.module,
      commit: card.commit.slice(0, 12),
      summary: card.summary.slice(0, 360),
      entrypoints: card.entrypoints.slice(0, 6),
      keyFiles: card.keyFiles.slice(0, 10),
    }
    const serialized = JSON.stringify(entry)
    if (chars + serialized.length > MAX_PROMPT_CHARS && selected.length > 0) break
    selected.push(entry)
    chars += serialized.length
  }
  return { count: selected.length, cards: selected }
}
