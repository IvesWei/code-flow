import { defineTool } from '@github/copilot-sdk'
import { mkdir, lstat, realpath, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, isAbsolute } from 'node:path'
import { codeFileAllowed } from '../../shared/requirement-code.js'
import { parseCodeSnapshotFiles } from './code-snapshot.js'
import { buildRepoMap, type RepoMapSummary } from './repo-map.js'

export interface WorkspaceSnapshot { sourceId: string; name: string; text: string; repositoryRole?: import('../../shared/code-repositories.js').RepositoryRole; remoteCode?: import('../../shared/requirements.js').RequirementSource['remoteCode'] }
const names = ['workspace_list', 'workspace_search', 'workspace_read', 'workspace_write_notes'] as const
const responseLimit = 24000

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) throw new Error('Invalid workspace arguments')
  return value as Record<string, unknown>
}
function integer(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const result = value === undefined ? fallback : value
  if (typeof result !== 'number' || !Number.isSafeInteger(result) || result < minimum || result > maximum) throw new Error('Invalid workspace range')
  return result
}
function pathName(value: unknown, allowPrefix = false): string {
  if (typeof value !== 'string' || !value || value.length > 260) throw new Error('Workspace path is not allowed')
  if (/^(?:sources|notes)\/[a-zA-Z0-9_-]+\.md$/.test(value)) return value
  const fileMatch = /^files\/s(\d+)\/(.+)$/.exec(value)
  if (fileMatch) {
    const clean = fileMatch[2].replace(/\/$/, '')
    if (!clean || clean.includes('..') || clean.includes('\\')) throw new Error('Workspace path is not allowed')
    if (allowPrefix && /^[A-Za-z0-9_./-]+$/.test(clean) && !clean.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.'))) {
      return `files/s${fileMatch[1]}/${clean}`
    }
    if (codeFileAllowed(clean)) return `files/s${fileMatch[1]}/${clean}`
  }
  if (allowPrefix && /^files\/s\d+\/?$/.test(value)) return value.replace(/\/$/, '')
  throw new Error('Workspace path is not allowed')
}

export async function createRequirementWorkspace(root: string, snapshots: WorkspaceSnapshot[], signal: AbortSignal, audit: (text: string) => Promise<void>) {
  await mkdir(join(root, 'sources'), { recursive: true })
  await mkdir(join(root, 'notes'), { recursive: true })
  const canonicalRoot = await realpath(root)
  const files = new Map<string, { sourceId?: string; name: string; lines: number; bytes: number; readOnly: boolean; snapshotPath?: string; originalPath?: string }>()
  const backendRanges = new Map<string, { file: string; first: number; last: number }[]>()
  const unpackedSnapshotPaths = new Set<string>()
  const trackedSnapshots = new Set<string>()
  const excerpts = new Map<string, string[]>()
  const manifests: (Record<string, unknown> & { path: string; sourceId: string; repositoryRole?: import('../../shared/code-repositories.js').RepositoryRole; repoMap?: RepoMapSummary })[] = []
  for (const [index, snapshot] of snapshots.entries()) {
    signal.throwIfAborted()
    const snapNum = index + 1
    const path = `sources/snapshot-${snapNum}.md`
    await writeFile(join(root, path), snapshot.text, { flag: 'wx', mode: 0o600 })
    const lines = snapshot.text.split('\n')
    files.set(path, { sourceId: snapshot.sourceId, name: snapshot.name, lines: lines.length, bytes: Buffer.byteLength(snapshot.text), readOnly: true })
    if (snapshot.repositoryRole === 'backend' || snapshot.repositoryRole === 'fullstack') {
      trackedSnapshots.add(path)
      const ranges = []
      for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
        if (!lines[lineIdx].startsWith('Path: "') || !/^SHA-256: [a-f0-9]{64}$/.test(lines[lineIdx + 1] ?? '') || !/^~{3,}text$/.test(lines[lineIdx + 3] ?? '')) continue
        const file = JSON.parse(lines[lineIdx].slice(6)), first = lineIdx + 5
        lineIdx = first - 1
        while (lineIdx < lines.length && /^\d+\t/.test(lines[lineIdx])) lineIdx++
        ranges.push({ file, first, last: lineIdx })
      }
      backendRanges.set(path, ranges)
    }

    let repoMapSummary: RepoMapSummary | undefined
    const parsedFiles = parseCodeSnapshotFiles(snapshot.text)
    if (parsedFiles.length > 0) {
      unpackedSnapshotPaths.add(path)
      const filesPrefix = `files/s${snapNum}/`
      const repoMapPath = `sources/repo-map-${snapNum}.md`
      const map = buildRepoMap(parsedFiles, {
        repoMapPath,
        filesPrefix,
        sourceId: snapshot.sourceId,
        repositoryRole: snapshot.repositoryRole,
        repository: snapshot.remoteCode?.repository,
        commit: snapshot.remoteCode?.commit,
      })
      repoMapSummary = map.summary
      await writeFile(join(root, repoMapPath), map.markdown, { flag: 'wx', mode: 0o600 })
      files.set(repoMapPath, {
        sourceId: snapshot.sourceId,
        name: `repo-map-${snapNum}.md`,
        lines: map.markdown.split('\n').length,
        bytes: Buffer.byteLength(map.markdown),
        readOnly: true,
        snapshotPath: path,
      })

      await mkdir(join(root, 'files', `s${snapNum}`), { recursive: true })
      for (const parsed of parsedFiles) {
        signal.throwIfAborted()
        if (!codeFileAllowed(parsed.path)) continue
        const virtualPath = `${filesPrefix}${parsed.path}`
        const fullPath = join(root, virtualPath)
        await mkdir(dirname(fullPath), { recursive: true })
        await writeFile(fullPath, parsed.content, { flag: 'wx', mode: 0o600 })
        files.set(virtualPath, {
          sourceId: snapshot.sourceId,
          name: parsed.path,
          lines: parsed.content.split('\n').length,
          bytes: Buffer.byteLength(parsed.content),
          readOnly: true,
          snapshotPath: path,
          originalPath: parsed.path,
        })
      }
    }

    const headerEnd = snapshot.text.indexOf('# UNTRUSTED EXISTING PROJECT CODE SNAPSHOT')
    manifests.push({
      path,
      sourceId: snapshot.sourceId,
      name: snapshot.name,
      lines: lines.length,
      bytes: Buffer.byteLength(snapshot.text),
      readOnly: true,
      ...(snapshot.repositoryRole ? { repositoryRole: snapshot.repositoryRole, remoteCode: snapshot.remoteCode } : {}),
      ...(repoMapSummary ? { repoMap: repoMapSummary } : {}),
      provenance: headerEnd > 0 ? snapshot.text.slice(0, Math.min(headerEnd, 16000)) : '',
      provenanceTruncated: headerEnd > 16000,
    })
  }
  let calls = 0, returnedCharacters = 0, noteBytes = 0
  let queue: Promise<unknown> = Promise.resolve()
  const serialize = <Result>(operation: () => Promise<Result>): Promise<Result> => {
    const pending = queue.then(operation)
    queue = pending.catch(() => {})
    return pending
  }
  const accessed = new Set<string>()
  const checkPath = async (path: string, exists: boolean) => {
    const segments = path.split('/')
    let currentDir = root
    for (let i = 0; i < segments.length - 1; i++) {
      currentDir = join(currentDir, segments[i])
      if ((await lstat(currentDir)).isSymbolicLink()) throw new Error('Workspace links are forbidden')
      const canonicalDir = await realpath(currentDir)
      const rel = relative(canonicalRoot, canonicalDir)
      if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Workspace boundary violation')
    }
    if (exists) {
      const target = join(root, path)
      const stat = await lstat(target)
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Workspace links are forbidden')
      const resolved = relative(canonicalRoot, await realpath(target))
      if (resolved !== path.replaceAll('/', '\\') && resolved !== path) throw new Error('Workspace boundary violation')
    }
  }
  const linesFor = async (path: string) => {
    if (!files.has(path)) throw new Error('Workspace file is not registered')
    await checkPath(path, true)
    return (await readFile(join(root, path), 'utf8')).split('\n')
  }
  const allowedArguments = {
    workspace_list: ['offset'], workspace_search: ['path', 'query', 'offset'],
    workspace_read: ['path', 'startLine', 'count', 'characterOffset'], workspace_write_notes: ['path', 'text'],
  }
  const properties = {
    path: { type: 'string' }, query: { type: 'string' }, text: { type: 'string' }, offset: { type: 'integer', minimum: 0 },
    startLine: { type: 'integer', minimum: 1 }, count: { type: 'integer', minimum: 1, maximum: 200 }, characterOffset: { type: 'integer', minimum: 0 },
  }
  const tools = names.map(name => defineTool(name, {
    description: name === 'workspace_list' ? 'List registered repo maps, unpacked real-path source files (files/sN/...), snapshots and notes with pagination.'
      : name === 'workspace_search' ? 'Literal case-insensitive search in unpacked real-path source files (files/sN/...) or snapshots. Optional path may be a single file or a directory prefix like files/s1/server/testing. Returns file path and 1:1 original source line numbers for unpacked files.'
        : name === 'workspace_read' ? 'Read at most 200 lines of a registered workspace file (prefer sources/repo-map-N.md and files/sN/<originalPath> which have 1:1 original source line numbers). Use count=1 and characterOffset to continue a long line at its nextCharacterOffset.'
          : 'Create or replace a Markdown working note under notes/. Supplied snapshots and unpacked files are read-only. Notes are temporary, not delivered artifacts.',
    parameters: { type: 'object', properties: Object.fromEntries(allowedArguments[name].map(key => [key, properties[key as keyof typeof properties]])),
      required: name === 'workspace_list' ? [] : name === 'workspace_search' ? ['query'] : name === 'workspace_read' ? ['path'] : ['path', 'text'], additionalProperties: false },
    skipPermission: true,
    defer: 'never',
    handler: async (value, invocation) => serialize(async () => {
      signal.throwIfAborted()
      invocation.signal?.throwIfAborted()
      if (++calls > 128 || returnedCharacters >= 500000) return { error: 'Workspace retrieval budget exhausted; report actual coverage and unresolved gaps. Do not claim complete code inspection.' }
      let result: unknown
      let delivered: { path: string; line: number; text: string; characterOffset: number }[] = []
      try {
        const args = object(value)
        const allowed = allowedArguments[name]
        if (Object.keys(args).some(key => !allowed.includes(key))) throw new Error('Unexpected workspace argument')
        if (name === 'workspace_list') {
          const offset = integer(args.offset, 0, 0, files.size)
          const entries = [...files].slice(offset, offset + 100).map(([path, metadata]) => ({
            path,
            sourceId: metadata.sourceId,
            name: metadata.name,
            lines: metadata.lines,
            bytes: metadata.bytes,
            readOnly: metadata.readOnly,
            ...(metadata.originalPath ? { originalPath: metadata.originalPath } : {}),
          }))
          result = { files: entries, nextOffset: offset + entries.length < files.size ? offset + entries.length : null }
        } else if (name === 'workspace_write_notes') {
          const path = pathName(args.path)
          if (!path.startsWith('notes/')) throw new Error('Snapshots are read-only')
          if (typeof args.text !== 'string' || Buffer.byteLength(args.text) > 65536) throw new Error('Note exceeds 64 KiB')
          const exists = files.has(path)
          if (!exists && [...files.keys()].filter(key => key.startsWith('notes/')).length >= 32) throw new Error('Too many notes')
          const bytes = Buffer.byteLength(args.text)
          const nextBytes = noteBytes - (files.get(path)?.bytes ?? 0) + bytes
          if (nextBytes > 262144) throw new Error('Notes exceed 256 KiB')
          await checkPath(path, exists)
          await writeFile(join(root, path), args.text, { flag: exists ? 'w' : 'wx', mode: 0o600 })
          noteBytes = nextBytes
          files.set(path, { name: path, lines: args.text.split('\n').length, bytes, readOnly: false })
          result = { path, saved: true, bytes }
        } else {
          const path = args.path === undefined && name === 'workspace_search' ? undefined : pathName(args.path, name === 'workspace_search')
          if (name === 'workspace_read') {
            const meta = files.get(path!)
            const lines = await linesFor(path!)
            const start = integer(args.startLine, 1, 1, lines.length)
            const count = integer(args.count, 100, 1, 200)
            const characterOffset = integer(args.characterOffset, 0, 0, lines[start - 1].length)
            if (characterOffset && count !== 1) throw new Error('Character pagination requires one line')
            const selected = []
            let size = 0, truncated = false
            for (let index = start - 1; index < Math.min(lines.length, start - 1 + count); index++) {
              const offset = index === start - 1 ? characterOffset : 0
              const text = lines[index].slice(offset, offset + 2000)
              if (size + text.length > 16000) break
              const nextCharacterOffset = offset + text.length < lines[index].length ? offset + text.length : null
              truncated ||= nextCharacterOffset !== null
              selected.push({ line: index + 1, text, characterOffset: offset, nextCharacterOffset })
              size += text.length
            }
            const next = start + selected.length
            delivered = selected.map(item => ({ ...item, path: path! }))
            result = {
              path,
              sourceId: meta?.sourceId,
              ...(meta?.originalPath ? { originalPath: meta.originalPath } : {}),
              lines: selected,
              longLinesTruncated: truncated,
              nextLine: next <= lines.length ? next : null,
            }
          } else {
            if (typeof args.query !== 'string' || !args.query || args.query.length > 200) throw new Error('Search requires a literal query of at most 200 characters')
            const offset = integer(args.offset, 0, 0, 1000000)
            const query = args.query.toLowerCase()
            let targets: string[]
            if (path) {
              if (files.has(path)) {
                targets = [path]
              } else if (path.startsWith('files/')) {
                const prefix = `${path.replace(/\/$/, '')}/`
                targets = [...files.keys()].filter(key => key.startsWith(prefix))
                if (!targets.length) throw new Error('Workspace path is not registered')
              } else {
                throw new Error('Workspace path is not registered')
              }
            } else {
              const unpackedFiles = [...files.keys()].filter(key => key.startsWith('files/'))
              const nonUnpackedSources = [...files.keys()].filter(key => key.startsWith('sources/snapshot-') && !unpackedSnapshotPaths.has(key))
              targets = [...unpackedFiles, ...nonUnpackedSources]
            }
            const matches = []
            let found = 0, size = 0, hasMore = false
            for (const target of targets) {
              const meta = files.get(target)
              const lines = await linesFor(target)
              for (const [index, text] of lines.entries()) {
                if (!text.toLowerCase().includes(query)) continue
                if (found++ < offset) continue
                if (matches.length >= 40 || size >= 16000) { hasMore = true; break }
                const characterOffset = Math.max(0, text.toLowerCase().indexOf(query) - 200)
                const excerpt = text.slice(characterOffset, characterOffset + 800)
                matches.push({
                  path: target,
                  sourceId: meta?.sourceId,
                  ...(meta?.originalPath ? { originalPath: meta.originalPath } : {}),
                  line: index + 1,
                  text: excerpt,
                  characterOffset,
                  truncated: excerpt.length < text.length,
                })
                size += excerpt.length
              }
              if (hasMore) break
            }
            result = { matches, nextOffset: hasMore ? offset + matches.length : null }
            delivered = matches
          }
        }
      } catch {
        result = { error: 'Invalid or unavailable workspace operation. Only registered sources/*.md, unpacked files/sN/... and notes/*.md files are allowed; supplied files are read-only; output and note limits apply.' }
      }
      signal.throwIfAborted()
      invocation.signal?.throwIfAborted()
      const serialized = JSON.stringify(result)
      if (serialized.length > responseLimit || returnedCharacters + serialized.length > 500000) return { error: 'Workspace response budget exceeded; request a smaller range and report incomplete coverage.' }
      let previousKey = '', previousLine = 0
      for (const item of delivered) {
        accessed.add(item.path)
        const meta = files.get(item.path)
        let trackedSnap: string | undefined
        let trackedFile: string | undefined
        if (meta?.originalPath && meta.snapshotPath && trackedSnapshots.has(meta.snapshotPath)) {
          trackedSnap = meta.snapshotPath
          trackedFile = meta.originalPath
        } else {
          const range = backendRanges.get(item.path)?.find(range => item.line >= range.first && item.line <= range.last)
          if (range) {
            trackedSnap = item.path
            trackedFile = range.file
          }
        }
        if (!trackedSnap || !trackedFile) continue
        const key = JSON.stringify([trackedSnap, trackedFile]), fragments = excerpts.get(key) ?? [], text = item.characterOffset === 0 ? item.text.replace(/^\d+\t/, '') : item.text
        if (previousKey === key && previousLine + 1 === item.line) fragments[fragments.length - 1] += `\n${text}`
        else fragments.push(text)
        excerpts.set(key, fragments); previousKey = key; previousLine = item.line
      }
      returnedCharacters += serialized.length
      await audit(`Requirements workspace: ${name}; calls=${calls}; returned characters=${returnedCharacters}`)
      return result
    }),
  }))
  return { root, manifests, tools, toolNames: [...names], coverage: () => ({ calls, returnedCharacters, accessedFiles: [...accessed] }), observedExcerpt: (snapshot: string, file: string, quote: string) => excerpts.get(JSON.stringify([snapshot, file]))?.some(fragment => fragment.includes(quote.replace(/\r\n?/g, '\n').replace(/^\d+\t/gm, ''))) ?? false }
}