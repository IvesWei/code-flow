import { codebaseLimits } from '../security.js'
import type { FileOutline, ManifestFile, RepoIndex, RepoManifest } from '../types.js'
import type { GitDiffResult, GitNativeProvider } from '../providers/git-native.js'
import { buildDependencyGraph, extractFileOutline } from './outline.js'
import { buildIndexedRepoMap } from './repo-map.js'

export interface IncrementalIndexOptions {
  provider: GitNativeProvider
  repoDir: string
  manifest: RepoManifest
  previousIndex?: RepoIndex
  diff?: GitDiffResult
  signal?: AbortSignal
}

export interface IncrementalIndexResult {
  index: RepoIndex
  stats: {
    reusedOutlines: number
    parsedOutlines: number
    skippedOutlines: number
    incremental: boolean
  }
}

function shouldIndexAst(file: ManifestFile): boolean {
  if (file.size > codebaseLimits.maxAstFileBytes) return false
  return ['typescript', 'tsx', 'javascript', 'jsx', 'vue', 'java', 'python', 'go', 'sql', 'prisma', 'graphql', 'proto'].includes(file.language)
}

export async function buildOrUpdateRepoIndex(options: IncrementalIndexOptions): Promise<IncrementalIndexResult> {
  const { provider, repoDir, manifest, previousIndex, diff, signal } = options
  const prevOutlines = previousIndex?.outlines ?? {}
  const changedSet = diff ? new Set([...diff.added, ...diff.modified]) : undefined
  const deletedSet = diff ? new Set(diff.deleted) : undefined

  const outlines: Record<string, FileOutline> = {}
  const toParse: ManifestFile[] = []
  let reusedOutlines = 0
  let skippedOutlines = 0

  for (const file of manifest.files) {
    if (!shouldIndexAst(file)) {
      skippedOutlines++
      continue
    }
    const prev = prevOutlines[file.path]
    if (prev && prev.oid === file.oid && !changedSet?.has(file.path) && !deletedSet?.has(file.path)) {
      outlines[file.path] = prev
      reusedOutlines++
    } else if (toParse.length + reusedOutlines < codebaseLimits.maxAstIndexedFiles) {
      toParse.push(file)
    } else {
      skippedOutlines++
    }
  }

  let parsedOutlines = 0
  if (toParse.length > 0) {
    const contents = await provider.readBlobsBatch(
      repoDir,
      toParse.map(f => ({ path: f.path, oid: f.oid, size: f.size })),
      signal,
    )
    for (const file of toParse) {
      signal?.throwIfAborted()
      const content = contents.get(file.path)
      if (content === undefined) {
        skippedOutlines++
        continue
      }
      outlines[file.path] = await extractFileOutline(file.path, file.oid, file.language, content)
      parsedOutlines++
    }
  }

  const allPaths = manifest.files.map(f => f.path)
  const graph = buildDependencyGraph(outlines, allPaths)
  const map = buildIndexedRepoMap(manifest, outlines, graph, {
    repoMapPath: 'sources/repo-map-1.md',
    filesPrefix: 'files/s1/',
    sourceId: manifest.repoHash,
    repository: manifest.repository,
    commit: manifest.commit,
  })
  const { repoMapPath: _p, filesPrefix: _f, ...summaryWithoutPrefix } = map.summary

  const index: RepoIndex = {
    schemaVersion: 1,
    repoHash: manifest.repoHash,
    commit: manifest.commit,
    ...(manifest.directory ? { directory: manifest.directory } : {}),
    generatedAt: new Date().toISOString(),
    outlines,
    graph,
    repoMapMarkdown: map.markdown,
    repoMapSummary: summaryWithoutPrefix,
  }

  return {
    index,
    stats: {
      reusedOutlines,
      parsedOutlines,
      skippedOutlines,
      incremental: !!previousIndex && reusedOutlines > 0,
    },
  }
}
