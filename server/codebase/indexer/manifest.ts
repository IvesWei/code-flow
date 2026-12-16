import { RemoteCodeError } from '../../requirements/remote-code.js'
import { codebaseLimits, decodeStrictUtf8, detectLanguage, isAllowedCodePath } from '../security.js'
import type { ManifestFile, RepoManifest } from '../types.js'

const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

export function parseManifestFromTree(
  bytes: Buffer,
  meta: {
    repoHash: string
    repository: string
    branch?: string
    directory?: string
    commit: string
  },
): RepoManifest {
  if (bytes.length > codebaseLimits.maxTreeBytes) {
    throw new RemoteCodeError('仓库文件清单体积超出 16 MiB 上限，请指定更小的模块目录')
  }
  const text = decodeStrictUtf8(bytes)
  if (text && !text.endsWith('\0')) {
    throw new RemoteCodeError('仓库文件树格式无效')
  }
  const entries = text ? text.slice(0, -1).split('\0') : []
  if (entries.length > codebaseLimits.maxTreeEntries) {
    throw new RemoteCodeError(`仓库条目数（${entries.length}）超过 ${codebaseLimits.maxTreeEntries} 上限，请指定更小的模块目录`)
  }

  const files: ManifestFile[] = []
  const oversizedFiles: { path: string; size: number }[] = []
  const seen = new Set<string>()
  let excluded = 0
  let totalBytes = 0

  for (const entry of entries) {
    const match = /^(\d{6}) (blob|commit|tree) ([a-f0-9]+) +(-|\d+)\t([^\0]+)$/.exec(entry)
    if (!match || !objectId.test(match[3])) {
      throw new RemoteCodeError('仓库文件树包含无效条目')
    }
    const [, mode, type, oid, sizeText, path] = match
    if (meta.directory && !path.startsWith(`${meta.directory}/`)) {
      throw new RemoteCodeError('仓库文件树路径超出指定目录范围')
    }
    if (!['100644', '100755'].includes(mode) || type !== 'blob' || !isAllowedCodePath(path)) {
      excluded++
      continue
    }
    if (sizeText === '-') { excluded++; continue }
    const size = Number(sizeText)
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new RemoteCodeError('仓库文件大小元数据无效')
    }
    if (size > codebaseLimits.maxSingleFileBytes) {
      oversizedFiles.push({ path, size })
      excluded++
      continue
    }
    const identity = path.normalize('NFC').toLowerCase()
    if (seen.has(identity)) {
      excluded++
      continue
    }
    seen.add(identity)
    if (files.length >= codebaseLimits.maxManifestFiles) {
      throw new RemoteCodeError(`受支持代码文件数超过 ${codebaseLimits.maxManifestFiles} 上限，请填写更小的模块目录`)
    }
    totalBytes += size
    files.push({
      path,
      oid,
      size,
      language: detectLanguage(path),
      mode,
    })
  }

  if (!files.length) {
    if (!excluded) {
      throw new RemoteCodeError(
        meta.directory
          ? '所选分支的模块目录没有文件，请核对仓库相对路径及大小写，或留空检查仓库根目录'
          : '所选分支的提交没有文件，请确认仓库和分支是否正确',
      )
    }
    throw new RemoteCodeError(
      `所选范围的 ${excluded} 个 Git 条目均不符合代码分析规则。请选择包含受支持源码的目录；依赖、构建产物、敏感路径、超大文件、链接和子模块不纳入索引`,
    )
  }

  return {
    schemaVersion: 1,
    repoHash: meta.repoHash,
    repository: meta.repository,
    ...(meta.branch ? { branch: meta.branch } : {}),
    ...(meta.directory ? { directory: meta.directory } : {}),
    commit: meta.commit,
    generatedAt: new Date().toISOString(),
    files,
    excluded,
    oversizedFiles: oversizedFiles.slice(0, 100),
    totalBytes,
  }
}
