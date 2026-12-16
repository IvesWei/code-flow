import type { RepositoryRole } from '../../shared/code-repositories.js'
import type { RemoteCodeInput } from '../requirements/remote-code.js'

export interface CodebaseRef {
  schemaVersion: 1
  repoHash: string
  repository: string
  branch?: string
  directory?: string
  commit: string
  indexKey: string
  fileCount: number
  totalBytes: number
  excluded: number
  oversizedCount?: number
}

export interface ManifestFile {
  path: string
  oid: string
  size: number
  language: string
  mode: string
}

export interface RepoManifest {
  schemaVersion: 1
  repoHash: string
  repository: string
  branch?: string
  directory?: string
  commit: string
  generatedAt: string
  files: ManifestFile[]
  excluded: number
  oversizedFiles: { path: string; size: number }[]
  totalBytes: number
}

export interface SymbolOutline {
  name: string
  kind: 'class' | 'interface' | 'type' | 'enum' | 'function' | 'method' | 'route' | 'table' | 'export' | 'component'
  signature: string
  line: number
  endLine: number
  decorators?: string[]
}

export interface FileOutline {
  path: string
  oid: string
  language: string
  lineCount: number
  symbols: SymbolOutline[]
  imports: string[]
  skeleton: string
  parser: 'tree-sitter' | 'fallback'
}

export interface DependencyGraph {
  /** file path -> resolved repo-relative paths it imports/references */
  importsByFile: Record<string, string[]>
  /** file path -> repo-relative paths that import/reference it */
  importedByFile: Record<string, string[]>
  /** normalized centrality score (0..1) combining PageRank + in-degree */
  scores: Record<string, number>
}

export interface RepoMapSummary {
  fileCount: number
  detectedLayers: ('frontend' | 'backend' | 'shared' | 'sql' | 'api-spec' | 'tests')[]
  topDirectories: { directory: string; files: number }[]
  frontendRouteCount: number
  backendRouteCount: number
  contractFileCount: number
  repoMapPath: string
  filesPrefix: string
  indexedWithAst?: boolean
  dependencyEdges?: number
}

export interface RepoMapResult {
  markdown: string
  summary: RepoMapSummary
}

export interface RepoIndex {
  schemaVersion: 1
  repoHash: string
  commit: string
  directory?: string
  generatedAt: string
  outlines: Record<string, FileOutline>
  graph: DependencyGraph
  repoMapMarkdown: string
  repoMapSummary: Omit<RepoMapSummary, 'repoMapPath' | 'filesPrefix'>
}

export interface SearchHit {
  path: string
  line: number
  text: string
  characterOffset: number
}

export interface SearchResult {
  matches: SearchHit[]
  hasMore: boolean
}

export interface LogicCard {
  id: string
  repoHash: string
  repository: string
  branch?: string
  directory?: string
  commit: string
  module: string
  title: string
  summary: string
  entrypoints: string[]
  keyFiles: string[]
  rules: string[]
  limitations?: string
  updatedAt: string
}

export interface LogicCardLookupResult {
  valid: LogicCard[]
  invalidatedIds: string[]
}

export interface CodebaseVerifier {
  hasPath(path: string): boolean
  containsExcerpt(path: string, quote: string): boolean
  containsText(literal: string): boolean
}

export interface CodebaseHandle extends CodebaseVerifier {
  readonly kind: 'git' | 'legacy'
  readonly sourceId: string
  readonly repositoryRole?: RepositoryRole
  readonly remoteCode?: RemoteCodeInput & { commit: string }
  readonly ref?: CodebaseRef
  listPaths(prefix?: string): ManifestFile[]
  getFileMeta(path: string): ManifestFile | undefined
  getRepoMapMarkdown(repoMapPath: string, filesPrefix: string): string
  getRepoMapSummary(repoMapPath: string, filesPrefix: string): RepoMapSummary
  readFile(path: string, signal?: AbortSignal): Promise<{ path: string; content: string; lines: string[]; bytes: number } | undefined>
  readFileSync(path: string): string | undefined
  getOutline(path: string, signal?: AbortSignal): Promise<FileOutline | undefined>
  listOutlines(prefix?: string, limit?: number): FileOutline[]
  getDependencyInfo(path: string): { imports: string[]; importedBy: string[]; score: number }
  search(query: string, options: { pathPrefix?: string; offset?: number; limit?: number; maxChars?: number; signal?: AbortSignal }): Promise<SearchResult>
}
