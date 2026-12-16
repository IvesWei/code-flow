import type { RepositoryRole } from '../../../shared/code-repositories.js'
import type { ParsedSnapshotFile } from '../../requirements/code-snapshot.js'
import type { DependencyGraph, FileOutline, RepoManifest, RepoMapResult, RepoMapSummary } from '../types.js'

export type { RepoMapResult, RepoMapSummary }

interface RouteHit {
  label: string
  file: string
  line: number
}

interface ContractHit {
  file: string
  kind: string
  symbols: string[]
}

const MAX_MARKDOWN_CHARS = 24000

function dirOf(path: string): string {
  const parts = path.split('/')
  if (parts.length <= 1) return '(root)'
  if (parts.length === 2) return parts[0]
  return `${parts[0]}/${parts[1]}`
}

function isTestFile(path: string): boolean {
  return /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[^./]+$/i.test(path)
    || /\/src\/test\//i.test(path)
}

function isFrontendFile(path: string): boolean {
  return /\.(?:tsx|jsx|vue|svelte|astro|css|scss|less|html)$/i.test(path)
    || /^(?:src|web|client|frontend|app|pages)\//i.test(path)
}

function isBackendFile(path: string): boolean {
  return /^(?:server|api|backend|services|controllers|handlers|cmd|internal)\//i.test(path)
    || /\.(?:java|kt|go|py|rb|php|cs|rs)$/i.test(path)
}

function isSharedContractFile(path: string): boolean {
  return /^(?:shared|types|contracts|schemas?|models?|proto|openapi|swagger|common)\//i.test(path)
    || /\.(?:sql|prisma|graphql|gql|proto)$/i.test(path)
    || /(?:openapi|swagger).*\.(?:ya?ml|json)$/i.test(path)
    || /(?:dto|vo|entity|request|response|enum)\.(?:java|ts|kt)$/i.test(path)
}

function extractFrontendRoutes(files: readonly ParsedSnapshotFile[]): RouteHit[] {
  const hits: RouteHit[] = []
  const seen = new Set<string>()
  const add = (label: string, file: string, line: number) => {
    const key = `${label}@${file}`
    if (seen.has(key) || hits.length >= 80) return
    seen.add(key)
    hits.push({ label, file, line })
  }

  for (const file of files) {
    if (isTestFile(file.path) || !/\.(?:tsx|jsx|ts|js|vue|svelte)$/i.test(file.path)) continue
    const lines = file.content.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      for (const match of line.matchAll(/<Route\b[^>]*\bpath\s*=\s*["'`]([^"'`]+)["'`]/g)) {
        add(match[1], file.path, i + 1)
      }
      if (/(?:router|routes|AppRouter|navigation|menu)/i.test(file.path) || /\bcomponent\s*:|\belement\s*:|\bchildren\s*:/.test(line)) {
        for (const match of line.matchAll(/\bpath\s*:\s*["'`](\/[^"'`\s]*)["'`]/g)) {
          add(match[1], file.path, i + 1)
        }
      }
    }
  }
  return hits
}

function extractBackendRoutes(files: readonly ParsedSnapshotFile[]): RouteHit[] {
  const hits: RouteHit[] = []
  const seen = new Set<string>()
  const add = (label: string, file: string, line: number) => {
    const key = `${label}@${file}`
    if (seen.has(key) || hits.length >= 120) return
    seen.add(key)
    hits.push({ label, file, line })
  }

  for (const file of files) {
    if (isTestFile(file.path) || !/\.(?:ts|js|mts|cts|mjs|cjs|py|java|kt|go|cs|php|rb)$/i.test(file.path)) continue
    const lines = file.content.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      for (const match of line.matchAll(/\b(?:app|router|server)\.(get|post|put|patch|delete)\s*\(\s*["'`](\/[^"'`]*)["'`]/gi)) {
        add(`${match[1].toUpperCase()} ${match[2]}`, file.path, i + 1)
      }
      for (const match of line.matchAll(/\broute\s*\(\s*["'`](get|post|put|patch|delete)["'`]\s*,\s*["'`](\/[^"'`]*)["'`]/gi)) {
        add(`${match[1].toUpperCase()} ${match[2]}`, file.path, i + 1)
      }
      for (const match of line.matchAll(/@(?:app|router|bp)\.(get|post|put|patch|delete|route)\s*\(\s*["'](\/[^"']*)["']/gi)) {
        add(`${match[1].toUpperCase()} ${match[2]}`, file.path, i + 1)
      }
      for (const match of line.matchAll(/@(Get|Post|Put|Patch|Delete|Request)Mapping\s*\(\s*(?:value\s*=\s*|path\s*=\s*)?["']([^"']+)["']/g)) {
        add(`${match[1].toUpperCase()} ${match[2]}`, file.path, i + 1)
      }
    }
  }
  return hits
}

function extractContracts(files: readonly ParsedSnapshotFile[]): ContractHit[] {
  const hits: ContractHit[] = []
  for (const file of files) {
    if (isTestFile(file.path) || !isSharedContractFile(file.path)) continue
    const symbols: string[] = []
    let kind = 'contract'

    if (/\.sql$/i.test(file.path)) {
      kind = 'SQL DDL'
      for (const match of file.content.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([A-Za-z0-9_.-]+)[`"']?/gi)) {
        if (symbols.length < 20) symbols.push(`TABLE ${match[1]}`)
      }
    } else if (/\.prisma$/i.test(file.path)) {
      kind = 'Prisma Schema'
      for (const match of file.content.matchAll(/^\s*(?:model|enum)\s+([A-Za-z0-9_]+)/gm)) {
        if (symbols.length < 24) symbols.push(match[1])
      }
    } else if (/\.(?:graphql|gql)$/i.test(file.path)) {
      kind = 'GraphQL'
      for (const match of file.content.matchAll(/^\s*(?:type|input|enum|interface)\s+([A-Za-z0-9_]+)/gm)) {
        if (symbols.length < 24) symbols.push(match[1])
      }
    } else if (/\.proto$/i.test(file.path)) {
      kind = 'Protobuf'
      for (const match of file.content.matchAll(/^\s*(?:service|message|enum)\s+([A-Za-z0-9_]+)/gm)) {
        if (symbols.length < 24) symbols.push(match[1])
      }
    } else if (/(?:openapi|swagger).*\.(?:ya?ml|json)$/i.test(file.path) || /["']openapi["']\s*:|^openapi\s*:/m.test(file.content)) {
      kind = 'OpenAPI'
      for (const match of file.content.matchAll(/^\s{2,6}["']?(\/[A-Za-z0-9_{}./-]+)["']?\s*:/gm)) {
        if (symbols.length < 24 && !symbols.includes(match[1])) symbols.push(match[1])
      }
    } else if (/\.(?:ts|tsx|mts|cts)$/i.test(file.path)) {
      kind = 'TypeScript Types'
      for (const match of file.content.matchAll(/^\s*export\s+(?:interface|type|enum|class)\s+([A-Za-z0-9_]+)/gm)) {
        if (symbols.length < 24) symbols.push(match[1])
      }
    }

    if (symbols.length > 0 || /(?:openapi|swagger)|\.(?:sql|prisma|graphql|gql|proto)$/i.test(file.path)) {
      hits.push({ file: file.path, kind, symbols })
      if (hits.length >= 60) break
    }
  }
  return hits
}

export function buildRepoMap(
  files: readonly ParsedSnapshotFile[],
  options: {
    repoMapPath: string
    filesPrefix: string
    sourceId: string
    repositoryRole?: RepositoryRole
    repository?: string
    commit?: string
  },
): RepoMapResult {
  const dirCounts = new Map<string, number>()
  const dirSamples = new Map<string, string[]>()
  const layers = new Set<RepoMapSummary['detectedLayers'][number]>()

  for (const file of files) {
    const dir = dirOf(file.path)
    dirCounts.set(dir, (dirCounts.get(dir) ?? 0) + 1)
    const sample = dirSamples.get(dir) ?? []
    if (sample.length < 4) sample.push(file.path)
    dirSamples.set(dir, sample)

    if (isTestFile(file.path)) layers.add('tests')
    else {
      if (isFrontendFile(file.path)) layers.add('frontend')
      if (isBackendFile(file.path)) layers.add('backend')
      if (/\.sql$/i.test(file.path) || /\.prisma$/i.test(file.path)) layers.add('sql')
      if (/(?:openapi|swagger)|\.(?:graphql|gql|proto)$/i.test(file.path)) layers.add('api-spec')
      if (/^(?:shared|types|contracts)\//i.test(file.path)) layers.add('shared')
    }
  }

  const topDirectories = [...dirCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 30)
    .map(([directory, count]) => ({ directory, files: count }))

  const frontendRoutes = extractFrontendRoutes(files)
  const backendRoutes = extractBackendRoutes(files)
  const contracts = extractContracts(files)

  const lines: string[] = [
    '# DETERMINISTIC REPO MAP (Structured Index — Read First)',
    '',
    `- Source ID: \`${options.sourceId}\``,
    ...(options.repositoryRole ? [`- Repository Role: \`${options.repositoryRole}\``] : []),
    ...(options.repository ? [`- Repository: \`${options.repository}\``] : []),
    ...(options.commit ? [`- Commit: \`${options.commit}\``] : []),
    `- Files indexed: ${files.length}`,
    `- Detected layers: ${layers.size ? [...layers].join(', ') : 'unknown'}`,
    `- File access prefix: \`${options.filesPrefix}<originalPath>\` (1:1 original line numbers)`,
    '',
    '## How to use this workspace efficiently',
    `1. Start from this map instead of scanning the full snapshot.`,
    `2. Use \`workspace_outline\` with \`path: "${options.filesPrefix}<dirOrFile>"\` to inspect class/function signatures & imports at low token cost.`,
    `3. Use \`workspace_read\` with \`path: "${options.filesPrefix}<originalPath>"\` to read any source file with exact 1:1 line numbers.`,
    `4. Use \`workspace_search\` with \`path: "${options.filesPrefix}<directory>"\` to search narrowly inside one module/directory.`,
    '',
    '## Directory & Module Layout',
  ]

  for (const dir of topDirectories) {
    const samples = (dirSamples.get(dir.directory) ?? []).map(p => `\`${p}\``).join(', ')
    lines.push(`- **${dir.directory}/** (${dir.files} files) — e.g. ${samples}`)
  }

  if (frontendRoutes.length) {
    lines.push('', `## Frontend Routes & Views (${frontendRoutes.length})`)
    for (const hit of frontendRoutes) {
      lines.push(`- \`${hit.label}\` → \`${options.filesPrefix}${hit.file}\` (L${hit.line})`)
    }
  }

  if (backendRoutes.length) {
    lines.push('', `## Backend API Endpoints (${backendRoutes.length})`)
    for (const hit of backendRoutes) {
      lines.push(`- \`${hit.label}\` → \`${options.filesPrefix}${hit.file}\` (L${hit.line})`)
    }
  }

  if (contracts.length) {
    lines.push('', `## Data Contracts & Schemas (${contracts.length})`)
    for (const hit of contracts) {
      const symbolList = hit.symbols.length ? `: ${hit.symbols.slice(0, 12).join(', ')}${hit.symbols.length > 12 ? ', …' : ''}` : ''
      lines.push(`- [${hit.kind}] \`${options.filesPrefix}${hit.file}\`${symbolList}`)
    }
  }

  let markdown = `${lines.join('\n')}\n`
  if (markdown.length > MAX_MARKDOWN_CHARS) {
    markdown = `${markdown.slice(0, MAX_MARKDOWN_CHARS - 80)}\n\n... [repo map truncated at ${MAX_MARKDOWN_CHARS} chars; use workspace_list / workspace_outline / workspace_search]\n`
  }

  return {
    markdown,
    summary: {
      fileCount: files.length,
      detectedLayers: [...layers],
      topDirectories: topDirectories.slice(0, 12),
      frontendRouteCount: frontendRoutes.length,
      backendRouteCount: backendRoutes.length,
      contractFileCount: contracts.length,
      repoMapPath: options.repoMapPath,
      filesPrefix: options.filesPrefix,
    },
  }
}

export function buildIndexedRepoMap(
  manifest: RepoManifest,
  outlines: Record<string, FileOutline>,
  graph: DependencyGraph,
  options: {
    repoMapPath: string
    filesPrefix: string
    sourceId: string
    repositoryRole?: RepositoryRole
    repository?: string
    commit?: string
  },
): RepoMapResult {
  const dirCounts = new Map<string, number>()
  const dirSamples = new Map<string, string[]>()
  const layers = new Set<RepoMapSummary['detectedLayers'][number]>()

  for (const file of manifest.files) {
    const dir = dirOf(file.path)
    dirCounts.set(dir, (dirCounts.get(dir) ?? 0) + 1)
    const sample = dirSamples.get(dir) ?? []
    if (sample.length < 4) sample.push(file.path)
    dirSamples.set(dir, sample)

    if (isTestFile(file.path)) layers.add('tests')
    else {
      if (isFrontendFile(file.path)) layers.add('frontend')
      if (isBackendFile(file.path)) layers.add('backend')
      if (/\.sql$/i.test(file.path) || /\.prisma$/i.test(file.path)) layers.add('sql')
      if (/(?:openapi|swagger)|\.(?:graphql|gql|proto)$/i.test(file.path)) layers.add('api-spec')
      if (/^(?:shared|types|contracts|common)\//i.test(file.path)) layers.add('shared')
    }
  }

  const topDirectories = [...dirCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 30)
    .map(([directory, count]) => ({ directory, files: count }))

  const backendRoutes: RouteHit[] = []
  const frontendRoutes: RouteHit[] = []
  const contracts: ContractHit[] = []

  for (const outline of Object.values(outlines)) {
    if (isTestFile(outline.path)) continue
    // Extract Spring / Controller routes from AST decorators
    if (outline.language === 'java') {
      let classPrefix = ''
      for (const sym of outline.symbols) {
        if (sym.kind === 'class') {
          const req = sym.decorators?.find(d => /@RequestMapping\b/.test(d))
          const m = req && /["']([^"']+)["']/.exec(req)
          classPrefix = m ? m[1] : ''
        } else if (sym.kind === 'route') {
          const dec = sym.decorators?.find(d => /@(?:Get|Post|Put|Patch|Delete|Request)Mapping\b/.test(d))
          if (dec && backendRoutes.length < 120) {
            const method = /@(Get|Post|Put|Patch|Delete|Request)Mapping/.exec(dec)?.[1]?.toUpperCase() || 'REQUEST'
            const pathMatch = /["']([^"']+)["']/.exec(dec)
            const fullPath = `${classPrefix}${pathMatch ? pathMatch[1] : ''}` || sym.name
            backendRoutes.push({ label: `${method} ${fullPath}`, file: outline.path, line: sym.line })
          }
        }
      }
    }
    if (isSharedContractFile(outline.path) && contracts.length < 60) {
      const syms = outline.symbols.map(s => s.name).slice(0, 16)
      if (syms.length || outline.language === 'sql') {
        contracts.push({ file: outline.path, kind: outline.language.toUpperCase(), symbols: syms })
      }
    }
    if (/(?:router|routes|AppRouter|menu|navigation)/i.test(outline.path) && frontendRoutes.length < 60) {
      frontendRoutes.push({ label: outline.symbols[0]?.name || outline.path, file: outline.path, line: outline.symbols[0]?.line ?? 1 })
    }
  }

  // PageRank top files (excluding tests)
  const rankedFiles = Object.entries(graph.scores)
    .filter(([path]) => !isTestFile(path) && (outlines[path]?.symbols.length ?? 0) > 0)
    .sort((a, b) => b[1] - a[1] || ((graph.importedByFile[b[0]]?.length ?? 0) - (graph.importedByFile[a[0]]?.length ?? 0)))
    .slice(0, 28)

  const dependencyEdges = Object.values(graph.importsByFile).reduce((sum, list) => sum + list.length, 0)
  const astCount = Object.values(outlines).filter(o => o.parser === 'tree-sitter').length

  const lines: string[] = [
    '# DETERMINISTIC REPO MAP (AST-Indexed Codebase Map — Read First)',
    '',
    `- Source ID: \`${options.sourceId}\``,
    ...(options.repositoryRole ? [`- Repository Role: \`${options.repositoryRole}\``] : []),
    ...(options.repository ? [`- Repository: \`${options.repository}\``] : []),
    ...(options.commit ? [`- Commit: \`${options.commit}\``] : []),
    `- Files in scope: ${manifest.files.length} (${(manifest.totalBytes / (1024 * 1024)).toFixed(2)} MiB; excluded: ${manifest.excluded}${manifest.oversizedFiles.length ? `, oversized >512KiB: ${manifest.oversizedFiles.length}` : ''})`,
    `- AST-indexed files: ${astCount} / ${Object.keys(outlines).length} outlined; dependency edges: ${dependencyEdges}`,
    `- Detected layers: ${layers.size ? [...layers].join(', ') : 'unknown'}`,
    `- File access prefix: \`${options.filesPrefix}<originalPath>\` (on-demand read, 1:1 original line numbers)`,
    '',
    '## Recommended Exploration Flow (Token-Efficient)',
    `1. Read this map to locate relevant modules, entrypoints and central files.`,
    `2. Call \`workspace_outline\` on candidate directories/files (\`${options.filesPrefix}<dirOrFile>\`) to view class/method signatures & dependencies without loading full bodies.`,
    `3. Call \`workspace_search\` (backed by fast commit grep) to locate exact symbols/strings.`,
    `4. Call \`workspace_read\` only on the 3–10 core files needed for exact behavior and verbatim quotes.`,
    '',
    '## Directory & Module Layout',
  ]

  for (const dir of topDirectories) {
    const samples = (dirSamples.get(dir.directory) ?? []).map(p => `\`${p}\``).join(', ')
    lines.push(`- **${dir.directory}/** (${dir.files} files) — e.g. ${samples}`)
  }

  if (rankedFiles.length) {
    lines.push('', `## Central Modules & Key Symbols (Ranked by Dependency Centrality)`)
    for (const [path] of rankedFiles) {
      const outline = outlines[path]
      const refs = graph.importedByFile[path]?.length ?? 0
      const topSyms = outline.symbols.slice(0, 6).map(s => s.name).join(', ')
      lines.push(`- \`${options.filesPrefix}${path}\` (${outline.lineCount}L, referenced by ${refs}) — ${topSyms}`)
    }
  }

  if (frontendRoutes.length) {
    lines.push('', `## Frontend Route / Navigation Files (${frontendRoutes.length})`)
    for (const hit of frontendRoutes) {
      lines.push(`- \`${hit.label}\` → \`${options.filesPrefix}${hit.file}\` (L${hit.line})`)
    }
  }

  if (backendRoutes.length) {
    lines.push('', `## Backend API Endpoints (${backendRoutes.length})`)
    for (const hit of backendRoutes) {
      lines.push(`- \`${hit.label}\` → \`${options.filesPrefix}${hit.file}\` (L${hit.line})`)
    }
  }

  if (contracts.length) {
    lines.push('', `## Data Contracts & Schemas (${contracts.length})`)
    for (const hit of contracts) {
      const symbolList = hit.symbols.length ? `: ${hit.symbols.slice(0, 10).join(', ')}${hit.symbols.length > 10 ? ', …' : ''}` : ''
      lines.push(`- [${hit.kind}] \`${options.filesPrefix}${hit.file}\`${symbolList}`)
    }
  }

  let markdown = `${lines.join('\n')}\n`
  if (markdown.length > MAX_MARKDOWN_CHARS) {
    markdown = `${markdown.slice(0, MAX_MARKDOWN_CHARS - 80)}\n\n... [repo map truncated at ${MAX_MARKDOWN_CHARS} chars; use workspace_list / workspace_outline / workspace_search]\n`
  }

  return {
    markdown,
    summary: {
      fileCount: manifest.files.length,
      detectedLayers: [...layers],
      topDirectories: topDirectories.slice(0, 12),
      frontendRouteCount: frontendRoutes.length,
      backendRouteCount: backendRoutes.length,
      contractFileCount: contracts.length,
      repoMapPath: options.repoMapPath,
      filesPrefix: options.filesPrefix,
      indexedWithAst: astCount > 0,
      dependencyEdges,
    },
  }
}

export function summarizeTechnicalContract(name: string, text: string): string | undefined {
  const lower = name.toLowerCase()
  if (lower.endsWith('.sql')) {
    const tables = [...text.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([A-Za-z0-9_.-]+)[`"']?/gi)].map(m => m[1]).slice(0, 20)
    return tables.length ? `SQL DDL (${tables.length} tables: ${tables.join(', ')})` : 'SQL DDL script'
  }
  if (lower.endsWith('.graphql') || lower.endsWith('.gql')) {
    const types = [...text.matchAll(/^\s*(?:type|input|enum|interface)\s+([A-Za-z0-9_]+)/gm)].map(m => m[1]).slice(0, 20)
    return types.length ? `GraphQL Schema (${types.join(', ')})` : 'GraphQL Schema'
  }
  if (lower.endsWith('.proto')) {
    const items = [...text.matchAll(/^\s*(?:service|message)\s+([A-Za-z0-9_]+)/gm)].map(m => m[1]).slice(0, 20)
    return items.length ? `Protobuf Contract (${items.join(', ')})` : 'Protobuf Contract'
  }
  if (lower.endsWith('.json')) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if ((typeof parsed.openapi === 'string' || typeof parsed.swagger === 'string') && parsed.paths && typeof parsed.paths === 'object') {
          const paths = Object.keys(parsed.paths as Record<string, unknown>).slice(0, 20)
          return `OpenAPI/Swagger JSON (${paths.length} endpoints: ${paths.join(', ')})`
        }
        const keys = Object.keys(parsed).slice(0, 12)
        return `JSON specification (top-level keys: ${keys.join(', ')})`
      }
    } catch { /* ignore */ }
  }
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) {
    if (/^(?:openapi|swagger)\s*:/m.test(text)) {
      const paths = [...new Set([...text.matchAll(/^\s{2,6}["']?(\/[A-Za-z0-9_{}./-]+)["']?\s*:/gm)].map(m => m[1]))].slice(0, 20)
      return paths.length ? `OpenAPI/Swagger YAML (${paths.length} endpoints: ${paths.join(', ')})` : 'OpenAPI/Swagger YAML'
    }
    return 'YAML technical configuration/spec'
  }
  return undefined
}
