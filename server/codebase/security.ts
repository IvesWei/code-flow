import { createHash } from 'node:crypto'
import { extname } from 'node:path'
import { codeFileAllowed } from '../../shared/requirement-code.js'
import { repositoryKey } from '../../shared/code-repositories.js'

export const codebaseLimits = Object.freeze({
  maxTreeEntries: 100_000,
  maxManifestFiles: 20_000,
  maxSingleFileBytes: 512 * 1024,
  maxTreeBytes: 16 * 1024 * 1024,
  maxBareRepoBytes: 512 * 1024 * 1024,
  maxBatchChunkBytes: 4 * 1024 * 1024,
  maxBatchChunkFiles: 500,
  maxAstIndexedFiles: 4000,
  maxAstFileBytes: 256 * 1024,
  lruMaxEntries: 400,
  lruMaxBytes: 32 * 1024 * 1024,
})

const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function decodeStrictUtf8(bytes: Buffer): string {
  return utf8Decoder.decode(bytes)
}

export function containsSensitiveCredentials(content: string): boolean {
  return /-----BEGIN[ A-Z0-9_-]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b|\bhttps?:\/\/[^\s/@:]+:[^\s/@]+@/i.test(content)
}

export function isSafeTextContent(content: string, maxBytes = codebaseLimits.maxSingleFileBytes): boolean {
  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > maxBytes) return false
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(content)) return false
  if (containsSensitiveCredentials(content)) return false
  return true
}

export function decodeSafeFileBuffer(bytes: Buffer, maxBytes = codebaseLimits.maxSingleFileBytes): string | undefined {
  if (bytes.length > maxBytes) return undefined
  let content: string
  try { content = decodeStrictUtf8(bytes) } catch { return undefined }
  return isSafeTextContent(content, maxBytes) ? content : undefined
}

export function isAllowedCodePath(path: string): boolean {
  return codeFileAllowed(path)
}

export function repoHashFor(repository: string): string {
  return createHash('sha256').update(repositoryKey(repository).toLowerCase()).digest('hex').slice(0, 24)
}

export function indexKeyFor(commit: string, directory?: string): string {
  const scope = directory ? createHash('sha256').update(directory).digest('hex').slice(0, 12) : 'root'
  return `${commit}-${scope}`
}

export function scopeKeyFor(directory?: string): string {
  return directory ? createHash('sha256').update(directory).digest('hex').slice(0, 12) : 'root'
}

export function detectLanguage(path: string): string {
  const lower = path.toLowerCase()
  const ext = extname(lower).slice(1)
  switch (ext) {
    case 'ts': case 'mts': case 'cts': return 'typescript'
    case 'tsx': return 'tsx'
    case 'js': case 'mjs': case 'cjs': return 'javascript'
    case 'jsx': return 'jsx'
    case 'vue': return 'vue'
    case 'java': return 'java'
    case 'kt': case 'kts': return 'kotlin'
    case 'py': case 'pyi': return 'python'
    case 'go': return 'go'
    case 'rs': return 'rust'
    case 'cs': return 'csharp'
    case 'sql': return 'sql'
    case 'prisma': return 'prisma'
    case 'graphql': case 'gql': return 'graphql'
    case 'proto': return 'proto'
    case 'json': case 'jsonc': return 'json'
    case 'yaml': case 'yml': return 'yaml'
    case 'md': case 'mdx': case 'markdown': return 'markdown'
    case 'css': case 'scss': case 'sass': case 'less': return 'css'
    case 'html': case 'htm': return 'html'
    case 'xml': return 'xml'
    default: return ext || 'text'
  }
}

export function normalizeExcerptText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/^\d+\t/gm, '')
}
