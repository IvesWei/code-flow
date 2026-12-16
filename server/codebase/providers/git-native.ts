import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, lstat, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  RemoteCodeError,
  gitConfiguration,
  isolatedEnvironment,
  parseBatchBlobs,
  runRemoteGit,
  validateRemoteCodeInput,
  type RemoteCodeInput,
  type RemoteGitRunner,
} from '../../requirements/remote-code.js'
import { bareRepoPath, withRepoLock } from '../cache.js'
import {
  codebaseLimits,
  decodeSafeFileBuffer,
  decodeStrictUtf8,
  isAllowedCodePath,
  isSafeTextContent,
  repoHashFor,
} from '../security.js'
import type { SearchHit, SearchResult } from '../types.js'

const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

export interface GitSyncResult {
  repoHash: string
  repoDir: string
  commit: string
  reusedCache: boolean
}

export interface GitDiffResult {
  added: string[]
  modified: string[]
  deleted: string[]
}

export class GitNativeProvider {
  private readonly emptyDir: string
  private readonly tempDir: string
  private readonly runner: RemoteGitRunner

  constructor(
    private readonly dataRoot: string,
    options: { runner?: RemoteGitRunner } = {},
  ) {
    this.emptyDir = join(dataRoot, 'codebase', '.empty-template')
    this.tempDir = join(dataRoot, 'codebase', '.tmp')
    this.runner = options.runner ?? runRemoteGit
  }

  private async ensureDirs(): Promise<{ empty: string; temp: string }> {
    await mkdir(this.emptyDir, { recursive: true })
    await mkdir(this.tempDir, { recursive: true })
    return { empty: this.emptyDir, temp: this.tempDir }
  }

  private async exec(
    args: string[],
    cwd: string,
    signal: AbortSignal | undefined,
    maxBuffer: number,
    timeoutMs: number,
    input?: Buffer | string,
  ): Promise<Buffer> {
    const { empty, temp } = await this.ensureDirs()
    const env = Object.freeze(isolatedEnvironment(temp))
    const configuration = gitConfiguration(empty)
    const effectiveSignal = signal ?? AbortSignal.timeout(timeoutMs + 5000)
    effectiveSignal.throwIfAborted()
    return await this.runner([...configuration, ...args], {
      cwd,
      env,
      signal: effectiveSignal,
      timeoutMs,
      maxBuffer,
      ...(input !== undefined ? { input } : {}),
    })
  }

  private async pathExists(path: string): Promise<boolean> {
    try { await stat(path); return true } catch { return false }
  }

  private async checkBareSize(root: string): Promise<void> {
    let bytes = 0
    let count = 0
    async function visit(directory: string): Promise<void> {
      let entries
      try { entries = await readdir(directory, { withFileTypes: true }) } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
      for (const entry of entries) {
        if (++count > codebaseLimits.maxTreeEntries) throw new RemoteCodeError('仓库对象缓存条目过多')
        const full = join(directory, entry.name)
        if (entry.isSymbolicLink()) throw new RemoteCodeError('仓库缓存检测到不安全的符号链接')
        if (entry.isDirectory()) await visit(full)
        else {
          let info
          try { info = await lstat(full) } catch { continue }
          bytes += info.size
          if (bytes > codebaseLimits.maxBareRepoBytes) {
            throw new RemoteCodeError('仓库对象缓存超过 512 MiB 限制，请指定更小的模块目录或仓库')
          }
        }
      }
    }
    await visit(root)
  }

  async resolveRemoteHead(input: RemoteCodeInput, signal?: AbortSignal): Promise<string> {
    const config = validateRemoteCodeInput(input)
    const { temp } = await this.ensureDirs()
    const ref = config.branch ? `refs/heads/${config.branch}` : 'HEAD'
    const output = await this.exec(
      ['ls-remote', '--exit-code', '--', config.repository, ref],
      temp,
      signal,
      16384,
      25000,
    )
    const lines = output.toString('utf8').trim().split(/\r?\n/).filter(Boolean)
    const exact = lines.map(line => line.split('\t')).find(([, name]) => name === ref)
    const commit = exact?.[0]?.trim() ?? ''
    if (!objectId.test(commit)) {
      throw new RemoteCodeError(config.branch ? '远程分支不存在，请检查分支名称' : '无法核实远程仓库默认分支提交')
    }
    return commit
  }

  async hasCommit(repoDir: string, commit: string, signal?: AbortSignal): Promise<boolean> {
    if (!objectId.test(commit) || !(await this.pathExists(repoDir))) return false
    try {
      await this.exec(['cat-file', '-e', `${commit}^{commit}`], repoDir, signal, 4096, 10000)
      return true
    } catch {
      return false
    }
  }

  async syncRepository(input: RemoteCodeInput, signal?: AbortSignal, options: { preferPartialClone?: boolean } = {}): Promise<GitSyncResult> {
    const config = validateRemoteCodeInput(input)
    const repoHash = repoHashFor(config.repository)
    const repoDir = bareRepoPath(this.dataRoot, repoHash)

    return await withRepoLock(repoHash, async () => {
      const deadline = AbortSignal.timeout(120000)
      const opSignal = signal ? AbortSignal.any([signal, deadline]) : deadline
      opSignal.throwIfAborted()

      const remoteCommit = await this.resolveRemoteHead(config, opSignal)
      if (await this.hasCommit(repoDir, remoteCommit, opSignal)) {
        return { repoHash, repoDir, commit: remoteCommit, reusedCache: true }
      }

      const { empty } = await this.ensureDirs()
      await mkdir(join(this.dataRoot, 'codebase', 'repos'), { recursive: true })
      const exists = await this.pathExists(repoDir)

      if (!exists) {
        const stagingParent = await mkdtemp(join(this.dataRoot, 'codebase', 'repos', `.stage-${repoHash}-`))
        const stagingRepo = join(stagingParent, 'repo.git')
        try {
          const baseCloneArgs = [
            'clone', '--bare', '--depth=1', '--single-branch', '--no-tags', '--no-local',
            `--template=${empty}`,
            ...(config.branch ? ['--branch', config.branch] : []),
          ]
          let cloned = false
          if (options.preferPartialClone) {
            try {
              await this.exec([...baseCloneArgs, '--filter=blob:none', '--', config.repository, stagingRepo], stagingParent, opSignal, 65536, 90000)
              cloned = true
            } catch (error) {
              if (signal?.aborted) throw error
              await rm(stagingRepo, { recursive: true, force: true }).catch(() => {})
            }
          }
          if (!cloned) {
            await this.exec([...baseCloneArgs, '--', config.repository, stagingRepo], stagingParent, opSignal, 65536, 90000)
          }
          await this.checkBareSize(stagingRepo)
          const { rename } = await import('node:fs/promises')
          await rename(stagingRepo, repoDir)
        } finally {
          await rm(stagingParent, { recursive: true, force: true }).catch(() => {})
        }
      } else {
        const fetchRef = config.branch ? `refs/heads/${config.branch}` : 'HEAD'
        await this.exec(
          ['fetch', '--depth=1', '--no-tags', '--', config.repository, fetchRef],
          repoDir,
          opSignal,
          65536,
          90000,
        )
        await this.checkBareSize(repoDir)
      }

      const resolved = decodeStrictUtf8(
        await this.exec(['rev-parse', '--verify', exists ? 'FETCH_HEAD^{commit}' : 'HEAD^{commit}'], repoDir, opSignal, 256, 10000),
      ).trim()
      if (!objectId.test(resolved)) throw new RemoteCodeError('无法核实仓库提交标识')
      return { repoHash, repoDir, commit: resolved, reusedCache: false }
    })
  }

  async listTree(repoDir: string, commit: string, directory?: string, signal?: AbortSignal): Promise<Buffer> {
    if (!objectId.test(commit)) throw new RemoteCodeError('无效的仓库提交标识')
    return await this.exec(
      ['ls-tree', '-r', '-z', '-l', '--full-tree', commit, ...(directory ? ['--', `${directory}/`] : [])],
      repoDir,
      signal,
      codebaseLimits.maxTreeBytes,
      30000,
    )
  }

  async readBlobsBatch(
    repoDir: string,
    items: readonly { path: string; oid: string; size?: number }[],
    signal?: AbortSignal,
  ): Promise<Map<string, string | undefined>> {
    const result = new Map<string, string | undefined>()
    if (!items.length) return result
    let index = 0
    while (index < items.length) {
      signal?.throwIfAborted()
      const chunk: { path: string; oid: string; size?: number }[] = []
      let chunkBytes = 0
      while (index < items.length && chunk.length < codebaseLimits.maxBatchChunkFiles) {
        const next = items[index]
        const nextSize = next.size ?? codebaseLimits.maxSingleFileBytes
        if (chunk.length > 0 && chunkBytes + nextSize > codebaseLimits.maxBatchChunkBytes) break
        chunk.push(next)
        chunkBytes += nextSize
        index++
      }
      const stdin = Buffer.from(chunk.map(item => `${item.oid}\n`).join(''), 'ascii')
      const maxBuffer = chunkBytes + chunk.length * 128 + 4096
      const raw = await this.exec(['cat-file', '--batch'], repoDir, signal, maxBuffer, 45000, stdin)
      const buffers = parseBatchBlobs(raw, chunk, codebaseLimits.maxSingleFileBytes)
      for (let i = 0; i < chunk.length; i++) {
        result.set(chunk[i].path, decodeSafeFileBuffer(buffers[i], codebaseLimits.maxSingleFileBytes))
      }
    }
    return result
  }

  readBlobSync(repoDir: string, oid: string): string | undefined {
    if (!objectId.test(oid)) return undefined
    try {
      const env = isolatedEnvironment(this.tempDir)
      const args = [...gitConfiguration(this.emptyDir), 'cat-file', 'blob', oid]
      const bytes = execFileSync('git', args, {
        cwd: repoDir,
        env,
        windowsHide: true,
        maxBuffer: codebaseLimits.maxSingleFileBytes + 4096,
        timeout: 10000,
      })
      return decodeSafeFileBuffer(bytes, codebaseLimits.maxSingleFileBytes)
    } catch {
      return undefined
    }
  }

  async grepCommit(
    repoDir: string,
    commit: string,
    query: string,
    options: {
      directory?: string
      pathPrefix?: string
      offset?: number
      limit?: number
      maxChars?: number
      signal?: AbortSignal
    } = {},
  ): Promise<SearchResult> {
    if (!objectId.test(commit) || !query) return { matches: [], hasMore: false }
    const offset = options.offset ?? 0
    const limit = options.limit ?? 40
    const maxChars = options.maxChars ?? 16000
    const scopePath = options.pathPrefix || options.directory
    const args = ['grep', '-F', '-i', '-n', '-I', '--no-color', '-z', '-e', query, commit]
    if (scopePath) args.push('--', scopePath)

    let raw: Buffer
    try {
      raw = await this.exec(args, repoDir, options.signal, 8 * 1024 * 1024, 20000)
    } catch (error) {
      // git grep exits with code 1 when no matches are found
      if (error instanceof RemoteCodeError && /远程 Git 读取失败/.test(error.message)) {
        return { matches: [], hasMore: false }
      }
      return { matches: [], hasMore: false }
    }

    const lines = raw.toString('utf8').split('\n')
    const matches: SearchHit[] = []
    let found = 0
    let size = 0
    let hasMore = false
    const lowerQuery = query.toLowerCase()

    for (const rawLine of lines) {
      if (!rawLine) continue
      // Format with -z -n: <commit>:<path>\0<lineNum>\0<lineText>
      const firstNull = rawLine.indexOf('\0')
      if (firstNull < 0) continue
      const secondNull = rawLine.indexOf('\0', firstNull + 1)
      if (secondNull < 0) continue
      const refAndPath = rawLine.slice(0, firstNull)
      const colonIdx = refAndPath.indexOf(':')
      if (colonIdx < 0) continue
      const path = refAndPath.slice(colonIdx + 1)
      if (!isAllowedCodePath(path)) continue
      if (options.directory && path !== options.directory && !path.startsWith(`${options.directory}/`)) continue
      const lineNum = Number(rawLine.slice(firstNull + 1, secondNull))
      if (!Number.isSafeInteger(lineNum) || lineNum < 1) continue
      const lineText = rawLine.slice(secondNull + 1).replace(/\r$/, '')
      if (!isSafeTextContent(lineText, 65536)) continue

      if (found++ < offset) continue
      if (matches.length >= limit || size >= maxChars) {
        hasMore = true
        break
      }
      const hitPos = lineText.toLowerCase().indexOf(lowerQuery)
      const characterOffset = Math.max(0, (hitPos >= 0 ? hitPos : 0) - 200)
      const excerpt = lineText.slice(characterOffset, characterOffset + 800)
      matches.push({ path, line: lineNum, text: excerpt, characterOffset })
      size += excerpt.length
    }

    return { matches, hasMore }
  }

  grepCommitHasLiteralSync(repoDir: string, commit: string, literal: string, directory?: string): boolean {
    if (!objectId.test(commit) || !literal) return false
    const normalized = literal.replace(/\r\n?/g, '\n')
    const lines = normalized.split('\n')
    const needle = lines.length > 1
      ? lines.reduce((best, line) => (line.trim().length > best.trim().length ? line : best), lines[0]).trim()
      : normalized
    if (!needle) return false
    try {
      const env = isolatedEnvironment(this.tempDir)
      const args = [...gitConfiguration(this.emptyDir), 'grep', '-F', '-l', '-I', '-z', '-e', needle, commit]
      if (directory) args.push('--', `${directory}/`)
      const out = execFileSync('git', args, {
        cwd: repoDir,
        env,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
        timeout: 10000,
      }).toString('utf8')
      const entries = out.split('\0').filter(Boolean)
      for (const entry of entries) {
        const colonIdx = entry.indexOf(':')
        const path = colonIdx >= 0 ? entry.slice(colonIdx + 1) : entry
        if (!isAllowedCodePath(path)) continue
        if (lines.length <= 1) return true
        // Multi-line literal: verify full normalized substring against the matched file blob
        try {
          const blob = execFileSync('git', [...gitConfiguration(this.emptyDir), 'cat-file', 'blob', `${commit}:${path}`], {
            cwd: repoDir,
            env,
            windowsHide: true,
            maxBuffer: codebaseLimits.maxSingleFileBytes + 4096,
            timeout: 10000,
          })
          const text = decodeSafeFileBuffer(blob, codebaseLimits.maxSingleFileBytes)
          if (text && text.replace(/\r\n?/g, '\n').includes(normalized)) return true
        } catch { continue }
      }
      return false
    } catch {
      return false
    }
  }

  async diffCommits(
    repoDir: string,
    fromCommit: string,
    toCommit: string,
    directory?: string,
    signal?: AbortSignal,
  ): Promise<GitDiffResult | undefined> {
    if (!objectId.test(fromCommit) || !objectId.test(toCommit)) return undefined
    if (fromCommit === toCommit) return { added: [], modified: [], deleted: [] }
    try {
      const args = ['diff-tree', '-r', '--no-commit-id', '--name-status', '-z', fromCommit, toCommit]
      if (directory) args.push('--', `${directory}/`)
      const out = (await this.exec(args, repoDir, signal, 4 * 1024 * 1024, 15000)).toString('utf8')
      const tokens = out.split('\0')
      const added: string[] = []
      const modified: string[] = []
      const deleted: string[] = []
      for (let i = 0; i < tokens.length - 1; ) {
        const status = tokens[i++]
        if (!status) continue
        if (status.startsWith('R') || status.startsWith('C')) {
          const oldPath = tokens[i++]
          const newPath = tokens[i++]
          if (status.startsWith('R') && oldPath) deleted.push(oldPath)
          if (newPath) added.push(newPath)
        } else {
          const path = tokens[i++]
          if (!path) continue
          if (status === 'A') added.push(path)
          else if (status === 'D') deleted.push(path)
          else modified.push(path)
        }
      }
      return { added, modified, deleted }
    } catch {
      return undefined
    }
  }
}
