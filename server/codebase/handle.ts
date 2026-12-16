import type { RepositoryRole } from '../../shared/code-repositories.js'
import {
  codeSnapshotContainsExcerpt,
  codeSnapshotContainsPath,
  normalizeCodeSnapshotText,
  parseCodeSnapshotFiles,
  type ParsedSnapshotFile,
} from '../requirements/code-snapshot.js'
import type { RemoteCodeInput } from '../requirements/remote-code.js'
import type { LruContentCache } from './cache.js'
import { buildDependencyGraph, extractFileOutline } from './indexer/outline.js'
import { buildIndexedRepoMap, buildRepoMap } from './indexer/repo-map.js'
import type { GitNativeProvider } from './providers/git-native.js'
import { detectLanguage, isAllowedCodePath, normalizeExcerptText } from './security.js'
import type {
  CodebaseHandle,
  CodebaseRef,
  DependencyGraph,
  FileOutline,
  ManifestFile,
  RepoIndex,
  RepoManifest,
  RepoMapSummary,
  SearchHit,
  SearchResult,
} from './types.js'

const CODEBASE_SNAPSHOT_MARKER = '# CODEBASE INDEX SNAPSHOT'

export function formatCodebaseSnapshotDocument(
  ref: CodebaseRef,
  manifest: RepoManifest,
  repoMapMarkdown: string,
): Buffer {
  const header = [
    `Repository: ${JSON.stringify(ref.repository)}`,
    `Commit: ${ref.commit}`,
    `Branch: ${JSON.stringify(ref.branch || 'default')}`,
    `Directory: ${JSON.stringify(ref.directory || '')}`,
    `Excluded entries: ${ref.excluded}`,
    ...(manifest.oversizedFiles.length
      ? [`Oversized files skipped (>512 KiB): ${JSON.stringify(manifest.oversizedFiles.slice(0, 20).map(item => item.path))}`]
      : []),
    `Codebase-Ref: ${JSON.stringify(ref)}`,
    '',
    CODEBASE_SNAPSHOT_MARKER,
    '',
    'Read-only indexed repository reference. Source files are fetched on demand from the pinned commit cache and verified against commit blobs.',
    'No repository code was executed, installed, compiled, tested or runtime-validated.',
    '',
    repoMapMarkdown.trim(),
    '',
  ].join('\n')
  return Buffer.from(header, 'utf8')
}

export function parseCodebaseRefFromSnapshot(text: string): CodebaseRef | undefined {
  if (!text.includes(CODEBASE_SNAPSHOT_MARKER)) return undefined
  const match = /^Codebase-Ref:\s*(\{[^\r\n]+\})$/m.exec(text)
  if (!match) return undefined
  try {
    const parsed = JSON.parse(match[1]) as Partial<CodebaseRef>
    if (
      parsed.schemaVersion !== 1
      || typeof parsed.repoHash !== 'string' || !/^[a-f0-9]{16,64}$/.test(parsed.repoHash)
      || typeof parsed.repository !== 'string' || !parsed.repository
      || typeof parsed.commit !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(parsed.commit)
      || typeof parsed.indexKey !== 'string' || !/^[a-f0-9]{40,64}-[a-z0-9]+$/.test(parsed.indexKey)
    ) {
      return undefined
    }
    return parsed as CodebaseRef
  } catch {
    return undefined
  }
}

export class GitCodebaseHandle implements CodebaseHandle {
  readonly kind = 'git' as const
  private readonly fileByPath: Map<string, ManifestFile>
  private readonly fileByLower: Map<string, ManifestFile>

  constructor(
    readonly sourceId: string,
    readonly ref: CodebaseRef,
    readonly manifest: RepoManifest,
    readonly index: RepoIndex,
    private readonly repoDir: string,
    private readonly provider: GitNativeProvider,
    private readonly lru: LruContentCache,
    readonly repositoryRole?: RepositoryRole,
    readonly remoteCode?: RemoteCodeInput & { commit: string },
  ) {
    this.fileByPath = new Map(manifest.files.map(file => [file.path, file]))
    this.fileByLower = new Map(manifest.files.map(file => [file.path.toLowerCase(), file]))
  }

  private cacheKey(oid: string): string {
    return `${this.ref.repoHash}:${oid}`
  }

  listPaths(prefix?: string): ManifestFile[] {
    if (!prefix) return this.manifest.files
    const clean = prefix.replace(/\/$/, '')
    const withSlash = `${clean}/`
    return this.manifest.files.filter(file => file.path === clean || file.path.startsWith(withSlash))
  }

  getFileMeta(path: string): ManifestFile | undefined {
    return this.fileByPath.get(path) ?? this.fileByLower.get(path.toLowerCase())
  }

  getRepoMapMarkdown(repoMapPath: string, filesPrefix: string): string {
    return buildIndexedRepoMap(this.manifest, this.index.outlines, this.index.graph, {
      repoMapPath,
      filesPrefix,
      sourceId: this.sourceId,
      repositoryRole: this.repositoryRole,
      repository: this.ref.repository,
      commit: this.ref.commit,
    }).markdown
  }

  getRepoMapSummary(repoMapPath: string, filesPrefix: string): RepoMapSummary {
    return {
      ...this.index.repoMapSummary,
      repoMapPath,
      filesPrefix,
    }
  }

  async readFile(path: string, signal?: AbortSignal): Promise<{ path: string; content: string; lines: string[]; bytes: number } | undefined> {
    const meta = this.getFileMeta(path)
    if (!meta || !isAllowedCodePath(meta.path)) return undefined
    const key = this.cacheKey(meta.oid)
    let content = this.lru.get(key)
    if (content === undefined) {
      const batch = await this.provider.readBlobsBatch(this.repoDir, [{ path: meta.path, oid: meta.oid, size: meta.size }], signal)
      content = batch.get(meta.path)
      if (content === undefined) return undefined
      this.lru.set(key, content)
    }
    const normalized = content.replace(/\r\n?/g, '\n')
    return {
      path: meta.path,
      content: normalized,
      lines: normalized.split('\n'),
      bytes: Buffer.byteLength(normalized, 'utf8'),
    }
  }

  readFileSync(path: string): string | undefined {
    const meta = this.getFileMeta(path)
    if (!meta || !isAllowedCodePath(meta.path)) return undefined
    const key = this.cacheKey(meta.oid)
    let content = this.lru.get(key)
    if (content === undefined) {
      content = this.provider.readBlobSync(this.repoDir, meta.oid)
      if (content === undefined) return undefined
      this.lru.set(key, content)
    }
    return content
  }

  async getOutline(path: string, signal?: AbortSignal): Promise<FileOutline | undefined> {
    const meta = this.getFileMeta(path)
    if (!meta) return undefined
    const indexed = this.index.outlines[meta.path]
    if (indexed) return indexed
    const file = await this.readFile(meta.path, signal)
    if (!file) return undefined
    return await extractFileOutline(meta.path, meta.oid, meta.language, file.content)
  }

  listOutlines(prefix?: string, limit = 30): FileOutline[] {
    const candidates = this.listPaths(prefix)
      .map(file => this.index.outlines[file.path])
      .filter((outline): outline is FileOutline => !!outline)
    candidates.sort((a, b) => (this.index.graph.scores[b.path] ?? 0) - (this.index.graph.scores[a.path] ?? 0) || a.path.localeCompare(b.path))
    return candidates.slice(0, limit)
  }

  getDependencyInfo(path: string): { imports: string[]; importedBy: string[]; score: number } {
    const meta = this.getFileMeta(path)
    const canonical = meta?.path ?? path
    return {
      imports: this.index.graph.importsByFile[canonical] ?? [],
      importedBy: this.index.graph.importedByFile[canonical] ?? [],
      score: this.index.graph.scores[canonical] ?? 0,
    }
  }

  async search(query: string, options: { pathPrefix?: string; offset?: number; limit?: number; maxChars?: number; signal?: AbortSignal }): Promise<SearchResult> {
    return await this.provider.grepCommit(this.repoDir, this.ref.commit, query, {
      directory: this.ref.directory,
      pathPrefix: options.pathPrefix,
      offset: options.offset,
      limit: options.limit,
      maxChars: options.maxChars,
      signal: options.signal,
    })
  }

  hasPath(path: string): boolean {
    return !!this.getFileMeta(path)
  }

  containsExcerpt(path: string, quote: string): boolean {
    if (!quote.trim()) return false
    const content = this.readFileSync(path)
    if (content === undefined) return false
    return content.includes(quote) || normalizeExcerptText(content).includes(normalizeExcerptText(quote))
  }

  containsText(literal: string): boolean {
    if (!literal) return false
    return this.provider.grepCommitHasLiteralSync(this.repoDir, this.ref.commit, literal, this.ref.directory)
  }
}

export class LegacySnapshotHandle implements CodebaseHandle {
  readonly kind = 'legacy' as const
  private readonly parsedFiles: ParsedSnapshotFile[]
  private readonly byPath: Map<string, ParsedSnapshotFile>
  private readonly manifestFiles: ManifestFile[]
  private readonly outlineCache = new Map<string, FileOutline>()
  private cachedGraph?: DependencyGraph

  constructor(
    readonly sourceId: string,
    readonly text: string,
    readonly repositoryRole?: RepositoryRole,
    readonly remoteCode?: RemoteCodeInput & { commit: string },
  ) {
    this.parsedFiles = parseCodeSnapshotFiles(text)
    this.byPath = new Map(this.parsedFiles.map(file => [file.path, file]))
    this.manifestFiles = this.parsedFiles.map(file => ({
      path: file.path,
      oid: file.sha256,
      size: Buffer.byteLength(file.content, 'utf8'),
      language: detectLanguage(file.path),
      mode: '100644',
    }))
  }

  listPaths(prefix?: string): ManifestFile[] {
    if (!prefix) return this.manifestFiles
    const clean = prefix.replace(/\/$/, '')
    const withSlash = `${clean}/`
    return this.manifestFiles.filter(file => file.path === clean || file.path.startsWith(withSlash))
  }

  getFileMeta(path: string): ManifestFile | undefined {
    return this.manifestFiles.find(file => file.path === path)
  }

  getRepoMapMarkdown(repoMapPath: string, filesPrefix: string): string {
    return buildRepoMap(this.parsedFiles, {
      repoMapPath,
      filesPrefix,
      sourceId: this.sourceId,
      repositoryRole: this.repositoryRole,
      repository: this.remoteCode?.repository,
      commit: this.remoteCode?.commit,
    }).markdown
  }

  getRepoMapSummary(repoMapPath: string, filesPrefix: string): RepoMapSummary {
    return buildRepoMap(this.parsedFiles, {
      repoMapPath,
      filesPrefix,
      sourceId: this.sourceId,
      repositoryRole: this.repositoryRole,
      repository: this.remoteCode?.repository,
      commit: this.remoteCode?.commit,
    }).summary
  }

  async readFile(path: string): Promise<{ path: string; content: string; lines: string[]; bytes: number } | undefined> {
    const file = this.byPath.get(path)
    if (!file) return undefined
    const normalized = file.content.replace(/\r\n?/g, '\n')
    return {
      path: file.path,
      content: normalized,
      lines: normalized.split('\n'),
      bytes: Buffer.byteLength(normalized, 'utf8'),
    }
  }

  readFileSync(path: string): string | undefined {
    return this.byPath.get(path)?.content
  }

  async getOutline(path: string): Promise<FileOutline | undefined> {
    const cached = this.outlineCache.get(path)
    if (cached) return cached
    const file = this.byPath.get(path)
    if (!file) return undefined
    const outline = await extractFileOutline(file.path, file.sha256, detectLanguage(file.path), file.content)
    this.outlineCache.set(path, outline)
    return outline
  }

  listOutlines(prefix?: string, limit = 30): FileOutline[] {
    const paths = new Set(this.listPaths(prefix).map(f => f.path))
    return [...this.outlineCache.values()].filter(o => paths.has(o.path)).slice(0, limit)
  }

  getDependencyInfo(path: string): { imports: string[]; importedBy: string[]; score: number } {
    if (!this.cachedGraph && this.outlineCache.size > 0) {
      this.cachedGraph = buildDependencyGraph(Object.fromEntries(this.outlineCache), this.manifestFiles.map(f => f.path))
    }
    return {
      imports: this.cachedGraph?.importsByFile[path] ?? [],
      importedBy: this.cachedGraph?.importedByFile[path] ?? [],
      score: this.cachedGraph?.scores[path] ?? 0,
    }
  }

  async search(query: string, options: { pathPrefix?: string; offset?: number; limit?: number; maxChars?: number }): Promise<SearchResult> {
    const lower = query.toLowerCase()
    const offset = options.offset ?? 0
    const limit = options.limit ?? 40
    const maxChars = options.maxChars ?? 16000
    const prefix = options.pathPrefix?.replace(/\/$/, '')
    const targets = prefix
      ? this.parsedFiles.filter(f => f.path === prefix || f.path.startsWith(`${prefix}/`))
      : this.parsedFiles
    const matches: SearchHit[] = []
    let found = 0
    let size = 0
    let hasMore = false
    for (const file of targets) {
      const lines = file.content.split('\n')
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (!line.toLowerCase().includes(lower)) continue
        if (found++ < offset) continue
        if (matches.length >= limit || size >= maxChars) { hasMore = true; break }
        const characterOffset = Math.max(0, line.toLowerCase().indexOf(lower) - 200)
        const excerpt = line.slice(characterOffset, characterOffset + 800)
        matches.push({ path: file.path, line: i + 1, text: excerpt, characterOffset })
        size += excerpt.length
      }
      if (hasMore) break
    }
    return { matches, hasMore }
  }

  hasPath(path: string): boolean {
    return codeSnapshotContainsPath(this.text, path)
  }

  containsExcerpt(path: string, quote: string): boolean {
    return codeSnapshotContainsExcerpt(this.text, path, quote)
  }

  containsText(literal: string): boolean {
    if (!literal) return false
    return this.text.includes(literal) || normalizeCodeSnapshotText(this.text).includes(normalizeCodeSnapshotText(literal))
  }
}
