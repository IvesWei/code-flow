import { createRequire } from 'node:module'
import { dirname, join, posix } from 'node:path'
import Parser from 'web-tree-sitter'
import type { DependencyGraph, FileOutline, SymbolOutline } from '../types.js'

type TreeNode = Parser.SyntaxNode

const require = createRequire(import.meta.url)

let initPromise: Promise<string | undefined> | undefined
const loadedLanguages = new Map<string, Promise<Parser.Language | undefined>>()

const languageToWasm: Record<string, string> = {
  typescript: 'tree-sitter-typescript.wasm',
  tsx: 'tree-sitter-tsx.wasm',
  javascript: 'tree-sitter-javascript.wasm',
  jsx: 'tree-sitter-tsx.wasm',
  java: 'tree-sitter-java.wasm',
  vue: 'tree-sitter-vue.wasm',
  python: 'tree-sitter-python.wasm',
  go: 'tree-sitter-go.wasm',
}

async function ensureParserInit(): Promise<string | undefined> {
  initPromise ??= (async () => {
    try {
      await Parser.init()
      const pkgPath = require.resolve('tree-sitter-wasms/package.json')
      return join(dirname(pkgPath), 'out')
    } catch {
      return undefined
    }
  })()
  return initPromise
}

async function loadGrammar(language: string): Promise<Parser.Language | undefined> {
  const wasmFile = languageToWasm[language]
  if (!wasmFile) return undefined
  let pending = loadedLanguages.get(wasmFile)
  if (!pending) {
    pending = (async () => {
      const dir = await ensureParserInit()
      if (!dir) return undefined
      try {
        return await Parser.Language.load(join(dir, wasmFile))
      } catch {
        return undefined
      }
    })()
    loadedLanguages.set(wasmFile, pending)
  }
  return pending
}

function firstLine(text: string, maxLen = 140): string {
  const clean = text.replace(/\r\n?/g, '\n').split('\n')[0]?.trim() ?? ''
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean
}

function signatureOf(node: TreeNode, source: string, maxLen = 160): string {
  const raw = source.slice(node.startIndex, Math.min(node.endIndex, node.startIndex + 600))
  const brace = raw.indexOf('{')
  const head = (brace > 0 ? raw.slice(0, brace) : raw.split('\n')[0] ?? raw)
    .replace(/\s+/g, ' ')
    .trim()
  return head.length > maxLen ? `${head.slice(0, maxLen - 1)}…` : head
}

function extractTsJsSymbols(root: TreeNode, source: string): { symbols: SymbolOutline[]; imports: string[] } {
  const symbols: SymbolOutline[] = []
  const imports: string[] = []
  const add = (symbol: SymbolOutline) => {
    if (symbols.length < 120) symbols.push(symbol)
  }

  function visit(node: TreeNode, className?: string) {
    const type = node.type
    if (type === 'import_statement') {
      const src = node.childForFieldName('source')
      if (src) {
        const val = src.text.replace(/^['"`]|['"`]$/g, '')
        if (val && imports.length < 80) imports.push(val)
      }
      return
    }
    if (type === 'export_statement') {
      const src = node.childForFieldName('source')
      if (src) {
        const val = src.text.replace(/^['"`]|['"`]$/g, '')
        if (val && imports.length < 80) imports.push(val)
      }
      for (const child of node.namedChildren) visit(child, className)
      return
    }
    if (type === 'class_declaration' || type === 'abstract_class_declaration') {
      const name = node.childForFieldName('name')?.text || 'AnonymousClass'
      add({ name, kind: 'class', signature: signatureOf(node, source), line: node.startPosition.row + 1, endLine: node.endPosition.row + 1 })
      const body = node.childForFieldName('body')
      if (body) for (const child of body.namedChildren) visit(child, name)
      return
    }
    if (type === 'interface_declaration') {
      const name = node.childForFieldName('name')?.text || 'AnonymousInterface'
      add({ name, kind: 'interface', signature: signatureOf(node, source), line: node.startPosition.row + 1, endLine: node.endPosition.row + 1 })
      return
    }
    if (type === 'type_alias_declaration') {
      const name = node.childForFieldName('name')?.text || 'AnonymousType'
      add({ name, kind: 'type', signature: firstLine(node.text), line: node.startPosition.row + 1, endLine: node.endPosition.row + 1 })
      return
    }
    if (type === 'enum_declaration') {
      const name = node.childForFieldName('name')?.text || 'AnonymousEnum'
      add({ name, kind: 'enum', signature: signatureOf(node, source), line: node.startPosition.row + 1, endLine: node.endPosition.row + 1 })
      return
    }
    if (type === 'function_declaration') {
      const name = node.childForFieldName('name')?.text || 'anonymous'
      const kind = /^[A-Z]/.test(name) ? 'component' : 'function'
      add({ name, kind, signature: signatureOf(node, source), line: node.startPosition.row + 1, endLine: node.endPosition.row + 1 })
      return
    }
    if (type === 'method_definition' || type === 'public_field_definition' || type === 'method_signature') {
      const name = node.childForFieldName('name')?.text
      if (name && name !== 'constructor') {
        add({
          name: className ? `${className}.${name}` : name,
          kind: 'method',
          signature: signatureOf(node, source),
          line: node.startPosition.row + 1,
          endLine: node.endPosition.row + 1,
        })
      }
      return
    }
    if (type === 'lexical_declaration' || type === 'variable_declaration') {
      for (const decl of node.namedChildren) {
        if (decl.type !== 'variable_declarator') continue
        const name = decl.childForFieldName('name')?.text
        const val = decl.childForFieldName('value')
        if (!name || !val) continue
        if (val.type === 'arrow_function' || val.type === 'function_expression' || val.type === 'function') {
          add({
            name,
            kind: /^[A-Z]/.test(name) ? 'component' : 'function',
            signature: signatureOf(decl, source),
            line: decl.startPosition.row + 1,
            endLine: decl.endPosition.row + 1,
          })
        } else if (val.type === 'call_expression') {
          const fnText = val.childForFieldName('function')?.text ?? ''
          if (/require$/.test(fnText)) {
            const arg = val.childForFieldName('arguments')?.namedChild(0)?.text?.replace(/^['"`]|['"`]$/g, '')
            if (arg && imports.length < 80) imports.push(arg)
          } else if (/(?:memo|forwardRef|defineComponent|createContext|createSlice|defineStore)/.test(fnText)) {
            add({
              name,
              kind: /^[A-Z]/.test(name) ? 'component' : 'export',
              signature: firstLine(decl.text),
              line: decl.startPosition.row + 1,
              endLine: decl.endPosition.row + 1,
            })
          }
        }
      }
      return
    }
    if (type === 'program') {
      for (const child of node.namedChildren) visit(child, className)
    }
  }

  visit(root)
  return { symbols, imports }
}

function extractJavaAnnotations(node: TreeNode): string[] {
  const modifiers = node.namedChildren.find(child => child.type === 'modifiers')
  if (!modifiers) return []
  return modifiers.namedChildren
    .filter(child => child.type === 'marker_annotation' || child.type === 'annotation')
    .map(child => firstLine(child.text, 100))
}

function extractJavaSymbols(root: TreeNode, source: string): { symbols: SymbolOutline[]; imports: string[] } {
  const symbols: SymbolOutline[] = []
  const imports: string[] = []
  const add = (symbol: SymbolOutline) => {
    if (symbols.length < 150) symbols.push(symbol)
  }

  function visitType(node: TreeNode, outerClass?: string) {
    const name = node.childForFieldName('name')?.text || 'Anonymous'
    const fullName = outerClass ? `${outerClass}.${name}` : name
    const decorators = extractJavaAnnotations(node)
    const kind: SymbolOutline['kind'] = node.type === 'interface_declaration' ? 'interface'
      : node.type === 'enum_declaration' ? 'enum'
        : 'class'
    add({
      name: fullName,
      kind,
      signature: signatureOf(node, source),
      line: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      ...(decorators.length ? { decorators } : {}),
    })
    const body = node.childForFieldName('body')
    if (!body) return
    for (const member of body.namedChildren) {
      if (member.type === 'method_declaration' || member.type === 'constructor_declaration') {
        const mName = member.childForFieldName('name')?.text
        if (!mName) continue
        const mDecorators = extractJavaAnnotations(member)
        const isRoute = mDecorators.some(d => /@(?:Get|Post|Put|Patch|Delete|Request)Mapping\b/.test(d))
        add({
          name: `${fullName}.${mName}`,
          kind: isRoute ? 'route' : 'method',
          signature: signatureOf(member, source),
          line: member.startPosition.row + 1,
          endLine: member.endPosition.row + 1,
          ...(mDecorators.length ? { decorators: mDecorators } : {}),
        })
      } else if (['class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration'].includes(member.type)) {
        visitType(member, fullName)
      }
    }
  }

  for (const child of root.namedChildren) {
    if (child.type === 'import_declaration') {
      const cleaned = child.text.replace(/^import\s+(?:static\s+)?/, '').replace(/;\s*$/, '').trim()
      if (cleaned && imports.length < 100) imports.push(cleaned)
    } else if (['class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration'].includes(child.type)) {
      visitType(child)
    }
  }

  return { symbols, imports }
}

function extractPythonSymbols(root: TreeNode, source: string): { symbols: SymbolOutline[]; imports: string[] } {
  const symbols: SymbolOutline[] = []
  const imports: string[] = []
  for (const child of root.namedChildren) {
    if (child.type === 'import_statement' || child.type === 'import_from_statement') {
      const mod = child.childForFieldName('module_name')?.text || child.text.replace(/^import\s+/, '').trim()
      if (mod && imports.length < 80) imports.push(mod)
    } else if (child.type === 'class_definition') {
      const name = child.childForFieldName('name')?.text || 'Class'
      symbols.push({ name, kind: 'class', signature: firstLine(child.text), line: child.startPosition.row + 1, endLine: child.endPosition.row + 1 })
    } else if (child.type === 'function_definition') {
      const name = child.childForFieldName('name')?.text || 'func'
      symbols.push({ name, kind: 'function', signature: firstLine(child.text), line: child.startPosition.row + 1, endLine: child.endPosition.row + 1 })
    } else if (child.type === 'decorated_definition') {
      const decorators = child.namedChildren.filter(n => n.type === 'decorator').map(n => firstLine(n.text, 80))
      const def = child.childForFieldName('definition')
      const name = def?.childForFieldName('name')?.text
      if (def && name) {
        symbols.push({
          name,
          kind: def.type === 'class_definition' ? 'class' : 'function',
          signature: firstLine(def.text),
          line: child.startPosition.row + 1,
          endLine: child.endPosition.row + 1,
          ...(decorators.length ? { decorators } : {}),
        })
      }
    }
  }
  return { symbols, imports }
}

function extractGoSymbols(root: TreeNode, source: string): { symbols: SymbolOutline[]; imports: string[] } {
  const symbols: SymbolOutline[] = []
  const imports: string[] = []
  for (const child of root.namedChildren) {
    if (child.type === 'import_declaration') {
      for (const match of child.text.matchAll(/"([^"]+)"/g)) {
        if (imports.length < 80) imports.push(match[1])
      }
    } else if (child.type === 'type_declaration') {
      for (const spec of child.namedChildren) {
        const name = spec.childForFieldName('name')?.text
        if (name) symbols.push({ name, kind: 'type', signature: signatureOf(spec, source), line: spec.startPosition.row + 1, endLine: spec.endPosition.row + 1 })
      }
    } else if (child.type === 'function_declaration' || child.type === 'method_declaration') {
      const name = child.childForFieldName('name')?.text || 'func'
      symbols.push({
        name,
        kind: child.type === 'method_declaration' ? 'method' : 'function',
        signature: signatureOf(child, source),
        line: child.startPosition.row + 1,
        endLine: child.endPosition.row + 1,
      })
    }
  }
  return { symbols, imports }
}

function fallbackExtract(path: string, language: string, content: string): { symbols: SymbolOutline[]; imports: string[] } {
  const symbols: SymbolOutline[] = []
  const imports: string[] = []
  const lines = content.replace(/\r\n?/g, '\n').split('\n')

  for (let i = 0; i < lines.length && symbols.length < 100; i++) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*')) continue
    const imp = /^(?:import\s+.*?\s+from\s+['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"])/.exec(trimmed)
    if (imp) {
      const target = imp[1] || imp[2]
      if (target && imports.length < 80) imports.push(target)
      continue
    }
    if (language === 'sql') {
      const tbl = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([A-Za-z0-9_.-]+)[`"']?/i.exec(trimmed)
      if (tbl) symbols.push({ name: tbl[1], kind: 'table', signature: firstLine(trimmed), line: i + 1, endLine: i + 1 })
      continue
    }
    const decl = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:(class|interface|type|enum|function)\s+([A-Za-z_$][A-Za-z0-9_$]*))/.exec(trimmed)
    if (decl) {
      symbols.push({
        name: decl[2],
        kind: decl[1] as SymbolOutline['kind'],
        signature: firstLine(trimmed),
        line: i + 1,
        endLine: i + 1,
      })
    }
  }

  return { symbols, imports }
}

function renderSkeleton(path: string, language: string, lineCount: number, symbols: readonly SymbolOutline[], imports: readonly string[], content: string): string {
  const out: string[] = [`# ${path} (${language}, ${lineCount} lines)`]
  if (imports.length) {
    const shown = imports.slice(0, 12)
    out.push(`Imports (${imports.length}): ${shown.join(', ')}${imports.length > shown.length ? ', …' : ''}`)
  }
  if (symbols.length) {
    out.push('Symbols:')
    for (const sym of symbols.slice(0, 60)) {
      if (sym.decorators?.length) {
        out.push(`  L${sym.line} ${sym.decorators.join(' ')}`)
      }
      const range = sym.endLine > sym.line ? `L${sym.line}-${sym.endLine}` : `L${sym.line}`
      out.push(`  [${sym.kind}] ${range}: ${sym.signature}`)
    }
    if (symbols.length > 60) out.push(`  … (+${symbols.length - 60} more symbols)`)
  } else {
    const head = content.replace(/\r\n?/g, '\n').split('\n').slice(0, 15).map((l, idx) => `  ${idx + 1}\t${l.slice(0, 120)}`)
    out.push('Preview (head):', ...head)
  }
  const text = out.join('\n')
  return text.length > 4000 ? `${text.slice(0, 3980)}\n… [truncated]` : text
}

export async function extractFileOutline(
  path: string,
  oid: string,
  language: string,
  content: string,
): Promise<FileOutline> {
  const normalized = content.replace(/\r\n?/g, '\n')
  const lineCount = normalized.split('\n').length

  let targetLanguage = language
  let targetSource = normalized
  let lineOffset = 0

  // For Vue SFCs, parse the <script> block with TS/JS grammar so symbols & imports are exact
  if (language === 'vue') {
    const scriptMatch = /<script\b([^>]*)>([\s\S]*?)<\/script>/i.exec(normalized)
    if (scriptMatch) {
      const attrs = scriptMatch[1] || ''
      targetLanguage = /\blang\s*=\s*["']tsx?["']/i.test(attrs) ? 'typescript' : 'javascript'
      const before = normalized.slice(0, scriptMatch.index + scriptMatch[0].indexOf('>') + 1)
      lineOffset = before.split('\n').length - 1
      targetSource = scriptMatch[2]
    }
  }

  const grammar = await loadGrammar(targetLanguage)
  let symbols: SymbolOutline[] = []
  let imports: string[] = []
  let parserKind: 'tree-sitter' | 'fallback' = 'fallback'

  if (grammar) {
    const parser = new Parser()
    try {
      parser.setLanguage(grammar)
      const tree = parser.parse(targetSource)
      if (tree) {
        try {
          if (['typescript', 'tsx', 'javascript', 'jsx'].includes(targetLanguage)) {
            ({ symbols, imports } = extractTsJsSymbols(tree.rootNode, targetSource))
          } else if (targetLanguage === 'java') {
            ({ symbols, imports } = extractJavaSymbols(tree.rootNode, targetSource))
          } else if (targetLanguage === 'python') {
            ({ symbols, imports } = extractPythonSymbols(tree.rootNode, targetSource))
          } else if (targetLanguage === 'go') {
            ({ symbols, imports } = extractGoSymbols(tree.rootNode, targetSource))
          }
          if (lineOffset > 0) {
            symbols = symbols.map(s => ({ ...s, line: s.line + lineOffset, endLine: s.endLine + lineOffset }))
          }
          parserKind = 'tree-sitter'
        } finally {
          tree.delete()
        }
      }
    } catch {
      ({ symbols, imports } = fallbackExtract(path, language, normalized))
    } finally {
      parser.delete()
    }
  } else {
    ({ symbols, imports } = fallbackExtract(path, language, normalized))
  }

  return {
    path,
    oid,
    language,
    lineCount,
    symbols,
    imports,
    skeleton: renderSkeleton(path, language, lineCount, symbols, imports, normalized),
    parser: parserKind,
  }
}

export function buildDependencyGraph(
  outlines: Record<string, FileOutline>,
  allPaths: readonly string[],
): DependencyGraph {
  const pathSet = new Set(allPaths)
  const lowerMap = new Map<string, string>()
  const javaSuffixMap = new Map<string, string>()

  for (const p of allPaths) {
    lowerMap.set(p.toLowerCase(), p)
    if (p.endsWith('.java')) {
      const marker = '/java/'
      const idx = p.indexOf(marker)
      if (idx >= 0) {
        const fqn = p.slice(idx + marker.length, -5).replaceAll('/', '.')
        javaSuffixMap.set(fqn, p)
      }
    }
  }

  const resolveJsImport = (fromPath: string, specifier: string): string | undefined => {
    const clean = specifier.replace(/[?#].*$/, '')
    let base: string | undefined
    if (clean.startsWith('./') || clean.startsWith('../')) {
      base = posix.normalize(posix.join(posix.dirname(fromPath), clean))
    } else if (clean.startsWith('@/')) {
      base = `src/${clean.slice(2)}`
    } else if (clean.startsWith('~/')) {
      base = `src/${clean.slice(2)}`
    }
    if (!base) return undefined
    const candidates = [
      base,
      base.replace(/\.js$/, '.ts'),
      base.replace(/\.js$/, '.tsx'),
      `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, `${base}.vue`,
      `${base}/index.ts`, `${base}/index.tsx`, `${base}/index.js`, `${base}/index.vue`,
    ]
    for (const candidate of candidates) {
      if (pathSet.has(candidate)) return candidate
      const hit = lowerMap.get(candidate.toLowerCase())
      if (hit) return hit
    }
    return undefined
  }

  const importsByFile: Record<string, string[]> = {}
  const importedByMap = new Map<string, Set<string>>()

  for (const [filePath, outline] of Object.entries(outlines)) {
    const resolved = new Set<string>()
    for (const spec of outline.imports) {
      let target: string | undefined
      if (outline.language === 'java') {
        target = javaSuffixMap.get(spec)
      } else {
        target = resolveJsImport(filePath, spec)
      }
      if (target && target !== filePath) {
        resolved.add(target)
        let incoming = importedByMap.get(target)
        if (!incoming) {
          incoming = new Set()
          importedByMap.set(target, incoming)
        }
        incoming.add(filePath)
      }
    }
    if (resolved.size) importsByFile[filePath] = [...resolved].sort()
  }

  const importedByFile: Record<string, string[]> = {}
  for (const [target, callers] of importedByMap.entries()) {
    importedByFile[target] = [...callers].sort()
  }

  // PageRank over file dependency graph (d = 0.85, 10 iterations)
  const nodes = Object.keys(outlines)
  const n = nodes.length
  const scores: Record<string, number> = {}
  if (n > 0) {
    let rank = new Map<string, number>(nodes.map(node => [node, 1 / n]))
    const damping = 0.85
    for (let iter = 0; iter < 10; iter++) {
      const next = new Map<string, number>(nodes.map(node => [node, (1 - damping) / n]))
      for (const node of nodes) {
        const targets = importsByFile[node]
        if (!targets?.length) continue
        const share = (damping * (rank.get(node) ?? 0)) / targets.length
        for (const t of targets) {
          if (next.has(t)) next.set(t, (next.get(t) ?? 0) + share)
        }
      }
      rank = next
    }
    let maxScore = 0
    for (const v of rank.values()) if (v > maxScore) maxScore = v
    for (const [node, v] of rank.entries()) {
      const normalizedScore = maxScore > 0 ? v / maxScore : 0
      scores[node] = Number(normalizedScore.toFixed(4))
    }
  }

  return { importsByFile, importedByFile, scores }
}

export function expandAffectedFiles(
  changedPaths: readonly string[],
  graph: DependencyGraph,
  maxDepth = 3,
): Set<string> {
  const affected = new Set<string>(changedPaths)
  let frontier = [...changedPaths]
  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
    const next: string[] = []
    for (const file of frontier) {
      for (const dependent of graph.importedByFile[file] ?? []) {
        if (!affected.has(dependent)) {
          affected.add(dependent)
          next.push(dependent)
        }
      }
    }
    frontier = next
  }
  return affected
}
