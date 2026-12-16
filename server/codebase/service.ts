import type { RepositoryRole } from '../../shared/code-repositories.js'
import type { RequirementProject, RequirementSourceAnchor } from '../../shared/requirements.js'
import {
  RemoteCodeError,
  validateRemoteCodeInput,
  type RemoteCodeInput,
  type RemoteCodeResult,
  type RemoteGitRunner,
} from '../requirements/remote-code.js'
import {
  LruContentCache,
  bareRepoPath,
  indexPath,
  latestIndexMetaPath,
  manifestPath,
  readJsonFile,
  withRepoLock,
  writeJsonAtomic,
} from './cache.js'
import {
  GitCodebaseHandle,
  LegacySnapshotHandle,
  formatCodebaseSnapshotDocument,
  parseCodebaseRefFromSnapshot,
} from './handle.js'
import { buildOrUpdateRepoIndex } from './indexer/diff-update.js'
import { parseManifestFromTree } from './indexer/manifest.js'
import { KnowledgeCache } from './knowledge-cache.js'
import { GitNativeProvider } from './providers/git-native.js'
import { indexKeyFor, repoHashFor, scopeKeyFor } from './security.js'
import type {
  CodebaseHandle,
  CodebaseRef,
  LogicCard,
  LogicCardLookupResult,
  RepoIndex,
  RepoManifest,
} from './types.js'

interface LatestIndexPointer {
  schemaVersion: 1
  commit: string
  indexKey: string
  updatedAt: string
}

export interface SnapshotRemoteResult {
  ref: CodebaseRef
  manifest: RepoManifest
  index: RepoIndex
  document: Buffer
  incremental: boolean
  reusedRepoCache: boolean
}

export class CodebaseService {
  readonly provider: GitNativeProvider
  readonly lru: LruContentCache
  readonly knowledge: KnowledgeCache

  constructor(
    private readonly dataRoot: string,
    options: { runner?: RemoteGitRunner } = {},
  ) {
    this.provider = new GitNativeProvider(dataRoot, options)
    this.lru = new LruContentCache()
    this.knowledge = new KnowledgeCache(dataRoot, this.provider)
  }

  async resolveHead(input: RemoteCodeInput, signal?: AbortSignal): Promise<string> {
    return await this.provider.resolveRemoteHead(input, signal)
  }

  async snapshotRemoteRepository(
    input: RemoteCodeInput,
    signal?: AbortSignal,
    options: { preferPartialClone?: boolean } = {},
  ): Promise<SnapshotRemoteResult> {
    const normalized = validateRemoteCodeInput(input)
    const synced = await this.provider.syncRepository(normalized, signal, options)
    const scopeKey = scopeKeyFor(normalized.directory)
    const idxKey = indexKeyFor(synced.commit, normalized.directory)
    const mPath = manifestPath(this.dataRoot, synced.repoHash, idxKey)
    const iPath = indexPath(this.dataRoot, synced.repoHash, idxKey)

    return await withRepoLock(`index:${synced.repoHash}:${scopeKey}`, async () => {
      const existingManifest = await readJsonFile<RepoManifest>(mPath)
      const existingIndex = await readJsonFile<RepoIndex>(iPath)
      if (existingManifest && existingIndex && existingManifest.commit === synced.commit && existingIndex.commit === synced.commit) {
        const ref: CodebaseRef = {
          schemaVersion: 1,
          repoHash: synced.repoHash,
          repository: normalized.repository,
          ...(normalized.branch ? { branch: normalized.branch } : {}),
          ...(normalized.directory ? { directory: normalized.directory } : {}),
          commit: synced.commit,
          indexKey: idxKey,
          fileCount: existingManifest.files.length,
          totalBytes: existingManifest.totalBytes,
          excluded: existingManifest.excluded,
          ...(existingManifest.oversizedFiles.length ? { oversizedCount: existingManifest.oversizedFiles.length } : {}),
        }
        return {
          ref,
          manifest: existingManifest,
          index: existingIndex,
          document: formatCodebaseSnapshotDocument(ref, existingManifest, existingIndex.repoMapMarkdown),
          incremental: true,
          reusedRepoCache: synced.reusedCache,
        }
      }

      const treeBytes = await this.provider.listTree(synced.repoDir, synced.commit, normalized.directory, signal)
      const manifest = parseManifestFromTree(treeBytes, {
        repoHash: synced.repoHash,
        repository: normalized.repository,
        branch: normalized.branch,
        directory: normalized.directory,
        commit: synced.commit,
      })

      const latestPointer = await readJsonFile<LatestIndexPointer>(latestIndexMetaPath(this.dataRoot, synced.repoHash, scopeKey))
      let previousIndex: RepoIndex | undefined
      let diff
      if (latestPointer && latestPointer.commit !== synced.commit) {
        previousIndex = await readJsonFile<RepoIndex>(indexPath(this.dataRoot, synced.repoHash, latestPointer.indexKey))
        if (previousIndex) {
          diff = await this.provider.diffCommits(synced.repoDir, latestPointer.commit, synced.commit, normalized.directory, signal)
        }
      }

      const { index, stats } = await buildOrUpdateRepoIndex({
        provider: this.provider,
        repoDir: synced.repoDir,
        manifest,
        previousIndex,
        diff,
        signal,
      })

      await writeJsonAtomic(mPath, manifest)
      await writeJsonAtomic(iPath, index)
      await writeJsonAtomic(latestIndexMetaPath(this.dataRoot, synced.repoHash, scopeKey), {
        schemaVersion: 1,
        commit: synced.commit,
        indexKey: idxKey,
        updatedAt: new Date().toISOString(),
      } satisfies LatestIndexPointer)

      const ref: CodebaseRef = {
        schemaVersion: 1,
        repoHash: synced.repoHash,
        repository: normalized.repository,
        ...(normalized.branch ? { branch: normalized.branch } : {}),
        ...(normalized.directory ? { directory: normalized.directory } : {}),
        commit: synced.commit,
        indexKey: idxKey,
        fileCount: manifest.files.length,
        totalBytes: manifest.totalBytes,
        excluded: manifest.excluded,
        ...(manifest.oversizedFiles.length ? { oversizedCount: manifest.oversizedFiles.length } : {}),
      }

      return {
        ref,
        manifest,
        index,
        document: formatCodebaseSnapshotDocument(ref, manifest, index.repoMapMarkdown),
        incremental: stats.incremental,
        reusedRepoCache: synced.reusedCache,
      }
    })
  }

  async openSnapshot(
    sourceId: string,
    text: string,
    options: {
      repositoryRole?: RepositoryRole
      remoteCode?: RemoteCodeInput & { commit: string }
    } = {},
  ): Promise<CodebaseHandle> {
    const ref = parseCodebaseRefFromSnapshot(text)
    if (ref) {
      const mPath = manifestPath(this.dataRoot, ref.repoHash, ref.indexKey)
      const iPath = indexPath(this.dataRoot, ref.repoHash, ref.indexKey)
      const [manifest, index] = await Promise.all([
        readJsonFile<RepoManifest>(mPath),
        readJsonFile<RepoIndex>(iPath),
      ])
      const repoDir = bareRepoPath(this.dataRoot, ref.repoHash)
      if (manifest && index && await this.provider.hasCommit(repoDir, ref.commit)) {
        return new GitCodebaseHandle(
          sourceId,
          ref,
          manifest,
          index,
          repoDir,
          this.provider,
          this.lru,
          options.repositoryRole,
          options.remoteCode ?? {
            repository: ref.repository,
            ...(ref.branch ? { branch: ref.branch } : {}),
            ...(ref.directory ? { directory: ref.directory } : {}),
            commit: ref.commit,
          },
        )
      }
    }
    return new LegacySnapshotHandle(sourceId, text, options.repositoryRole, options.remoteCode)
  }

  async lookupValidLogicCards(handle: CodebaseHandle, signal?: AbortSignal): Promise<LogicCardLookupResult> {
    if (!(handle instanceof GitCodebaseHandle)) return { valid: [], invalidatedIds: [] }
    return await this.knowledge.lookupValidCards(
      handle.ref.repoHash,
      handle.ref.commit,
      handle.index.graph,
      handle.ref.directory,
      signal,
    )
  }

  async recordLogicCardsFromAnalysis(
    handles: readonly CodebaseHandle[],
    evidence: RequirementProject['evidence'],
    sourceAnchors?: RequirementSourceAnchor[],
  ): Promise<LogicCard[]> {
    const saved: LogicCard[] = []
    for (const handle of handles) {
      if (!(handle instanceof GitCodebaseHandle)) continue
      const cards = this.knowledge.distillCardsFromAnalysis({
        repoHash: handle.ref.repoHash,
        repository: handle.ref.repository,
        branch: handle.ref.branch,
        directory: handle.ref.directory,
        commit: handle.ref.commit,
        sourceId: handle.sourceId,
        evidence,
        sourceAnchors,
      })
      if (cards.length) {
        await this.knowledge.upsertCards(handle.ref.repoHash, cards)
        saved.push(...cards)
      }
    }
    return saved
  }

  /**
   * Read scoped source files via the shared bare cache + batch cat-file.
   * Used by server/testing/execution-service.ts (browser source candidate generation)
   * without the old 8 MiB / 90s single-clone bottleneck.
   */
  async readScopedFiles(
    input: RemoteCodeInput,
    signal?: AbortSignal,
    options: {
      languages?: readonly string[]
      maxFiles?: number
      maxTotalBytes?: number
    } = {},
  ): Promise<RemoteCodeResult> {
    const normalized = validateRemoteCodeInput(input)
    const synced = await this.provider.syncRepository(normalized, signal)
    const treeBytes = await this.provider.listTree(synced.repoDir, synced.commit, normalized.directory, signal)
    const manifest = parseManifestFromTree(treeBytes, {
      repoHash: synced.repoHash,
      repository: normalized.repository,
      branch: normalized.branch,
      directory: normalized.directory,
      commit: synced.commit,
    })

    const langSet = options.languages ? new Set(options.languages) : undefined
    const maxFiles = options.maxFiles ?? 4000
    const maxTotalBytes = options.maxTotalBytes ?? 32 * 1024 * 1024

    const selected = []
    let skipped = manifest.excluded
    let total = 0
    for (const file of manifest.files) {
      if (langSet && !langSet.has(file.language)) { skipped++; continue }
      if (selected.length >= maxFiles || total + file.size > maxTotalBytes) { skipped++; continue }
      selected.push(file)
      total += file.size
    }
    if (!selected.length) {
      throw new RemoteCodeError('指定范围内没有符合规则的源码文件，请选择正确的模块目录')
    }

    const batch = await this.provider.readBlobsBatch(
      synced.repoDir,
      selected.map(f => ({ path: f.path, oid: f.oid, size: f.size })),
      signal,
    )
    const files: { path: string; content: string }[] = []
    const excludedFiles: string[] = []
    for (const file of selected) {
      const content = batch.get(file.path)
      if (content === undefined) {
        excludedFiles.push(file.path)
        continue
      }
      this.lru.set(`${synced.repoHash}:${file.oid}`, content)
      files.push({ path: file.path, content })
    }
    if (!files.length) {
      throw new RemoteCodeError('指定范围内没有通过内容安全校验的代码文件，请选择其他模块目录')
    }

    return {
      ...normalized,
      files,
      commit: synced.commit,
      excluded: skipped + excludedFiles.length,
      ...(excludedFiles.length ? { excludedFiles } : {}),
    }
  }

  repoHashFor(repository: string): string {
    return repoHashFor(repository)
  }
}
