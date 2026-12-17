import type {
  RequirementPartialAnalysis,
  RequirementPartialPrd,
  RequirementPartialPrdBlock,
  RequirementPartialPrdRequirement,
} from '../../shared/requirements.js'

const MAX_SCAN_CHARS = 500_000

function stripLeadingFence(raw: string): string {
  const trimmed = raw.trimStart()
  if (trimmed.startsWith('```')) {
    const firstNewline = trimmed.indexOf('\n')
    if (firstNewline === -1) return ''
    return trimmed.slice(firstNewline + 1)
  }
  return trimmed
}

/**
 * Decodes a JSON string literal starting at `openQuoteIdx` (which must point to `"`).
 * If the string is still streaming (no closing quote yet), decodes the partial prefix cleanly.
 */
function readJsonStringAt(src: string, openQuoteIdx: number): { value: string; endIndex: number; closed: boolean } {
  let out = ''
  let i = openQuoteIdx + 1
  const len = src.length
  while (i < len) {
    const ch = src[i]
    if (ch === '"') return { value: out, endIndex: i + 1, closed: true }
    if (ch === '\\') {
      if (i + 1 >= len) break
      const next = src[i + 1]
      if (next === '"') { out += '"'; i += 2 }
      else if (next === '\\') { out += '\\'; i += 2 }
      else if (next === '/') { out += '/'; i += 2 }
      else if (next === 'n') { out += '\n'; i += 2 }
      else if (next === 'r') { out += '\r'; i += 2 }
      else if (next === 't') { out += '\t'; i += 2 }
      else if (next === 'b') { out += '\b'; i += 2 }
      else if (next === 'f') { out += '\f'; i += 2 }
      else if (next === 'u') {
        if (i + 6 > len) break
        const hex = src.slice(i + 2, i + 6)
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16))
        }
        i += 6
      } else {
        out += next
        i += 2
      }
      continue
    }
    out += ch
    i += 1
  }
  return { value: out, endIndex: len, closed: false }
}

function skipWhitespace(src: string, idx: number): number {
  let i = idx
  while (i < src.length && (src[i] === ' ' || src[i] === '\n' || src[i] === '\r' || src[i] === '\t')) i += 1
  return i
}

/**
 * Finds the start index of the value for a direct key inside a JSON object starting at `objectStartIdx` (`{`).
 * Never descends into nested objects or arrays when matching the target key.
 */
function findDirectKeyValueStart(src: string, objectStartIdx: number, targetKey: string): number {
  let i = objectStartIdx + 1
  let depth = 0
  let inString = false
  let escaped = false
  const len = src.length

  while (i < len) {
    const ch = src[i]
    if (inString) {
      if (escaped) { escaped = false; i += 1; continue }
      if (ch === '\\') { escaped = true; i += 1; continue }
      if (ch === '"') inString = false
      i += 1
      continue
    }

    if (depth === 0 && ch === '"') {
      const keyResult = readJsonStringAt(src, i)
      if (!keyResult.closed) return -1
      const colonIdx = skipWhitespace(src, keyResult.endIndex)
      if (colonIdx < len && src[colonIdx] === ':') {
        const valStart = skipWhitespace(src, colonIdx + 1)
        if (keyResult.value === targetKey) {
          return valStart < len ? valStart : -1
        }
        i = valStart
        continue
      }
      i = keyResult.endIndex
      continue
    }

    if (ch === '"') { inString = true; i += 1; continue }
    if (ch === '{' || ch === '[') { depth += 1; i += 1; continue }
    if (ch === '}' || ch === ']') {
      if (depth === 0) return -1
      depth -= 1
      i += 1
      continue
    }
    i += 1
  }
  return -1
}

function readDirectStringField(src: string, objectStartIdx: number, key: string, maxLen = 600): string | undefined {
  const valStart = findDirectKeyValueStart(src, objectStartIdx, key)
  if (valStart === -1 || src[valStart] !== '"') return undefined
  const parsed = readJsonStringAt(src, valStart)
  const trimmed = parsed.value.trim()
  return trimmed ? trimmed.slice(0, maxLen) : undefined
}

interface ScannedArrayObject {
  slice: string
  closed: boolean
}

/**
 * Extracts all top-level `{ ... }` object slices inside a JSON array starting at `arrayStartIdx` (`[`).
 */
function scanArrayObjects(src: string, arrayStartIdx: number, maxItems = 40): ScannedArrayObject[] {
  const items: ScannedArrayObject[] = []
  if (arrayStartIdx < 0 || src[arrayStartIdx] !== '[') return items

  let i = arrayStartIdx + 1
  let depth = 0
  let inString = false
  let escaped = false
  let currentObjStart = -1
  const len = src.length

  while (i < len && items.length < maxItems) {
    const ch = src[i]
    if (inString) {
      if (escaped) { escaped = false; i += 1; continue }
      if (ch === '\\') { escaped = true; i += 1; continue }
      if (ch === '"') inString = false
      i += 1
      continue
    }

    if (ch === '"') { inString = true; i += 1; continue }

    if (ch === '{') {
      if (depth === 0) currentObjStart = i
      depth += 1
      i += 1
      continue
    }

    if (ch === '}') {
      if (depth > 0) {
        depth -= 1
        if (depth === 0 && currentObjStart !== -1) {
          items.push({ slice: src.slice(currentObjStart, i + 1), closed: true })
          currentObjStart = -1
        }
      }
      i += 1
      continue
    }

    if (ch === '[') { depth += 1; i += 1; continue }
    if (ch === ']') {
      if (depth === 0) break
      depth -= 1
      i += 1
      continue
    }
    i += 1
  }

  if (currentObjStart !== -1 && items.length < maxItems) {
    items.push({ slice: src.slice(currentObjStart), closed: false })
  }

  return items
}

function safeParseObject(slice: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(slice)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Incomplete or malformed chunk
  }
  return undefined
}

export function extractPartialPrd(rawBuffer: string): RequirementPartialPrd | undefined {
  if (!rawBuffer) return undefined
  const cleaned = stripLeadingFence(rawBuffer.slice(0, MAX_SCAN_CHARS))
  const rootStart = cleaned.indexOf('{')
  if (rootStart === -1) return undefined

  // Expected envelope is {"prd": { ... }}, also tolerate bare {"title":..., "blocks":[...]}
  const prdValStart = findDirectKeyValueStart(cleaned, rootStart, 'prd')
  const prdObjStart = prdValStart !== -1 && cleaned[prdValStart] === '{'
    ? prdValStart
    : (findDirectKeyValueStart(cleaned, rootStart, 'blocks') !== -1 || findDirectKeyValueStart(cleaned, rootStart, 'requirements') !== -1)
      ? rootStart
      : -1
  if (prdObjStart === -1) return undefined

  const title = readDirectStringField(cleaned, prdObjStart, 'title', 160)
  const summary = readDirectStringField(cleaned, prdObjStart, 'summary', 600)

  const blocks: RequirementPartialPrdBlock[] = []
  const blocksStart = findDirectKeyValueStart(cleaned, prdObjStart, 'blocks')
  if (blocksStart !== -1 && cleaned[blocksStart] === '[') {
    const scanned = scanArrayObjects(cleaned, blocksStart, 32)
    for (let idx = 0; idx < scanned.length; idx += 1) {
      const entry = scanned[idx]
      if (entry.closed) {
        const obj = safeParseObject(entry.slice)
        if (obj) {
          const bTitle = typeof obj.title === 'string' ? obj.title.trim().slice(0, 140) : ''
          if (!bTitle) continue
          blocks.push({
            id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 80) : `block-${idx + 1}`,
            title: bTitle,
            ...(typeof obj.module === 'string' && obj.module.trim() ? { module: obj.module.trim().slice(0, 80) } : {}),
            ...(typeof obj.content === 'string' && obj.content.trim() ? { content: obj.content.trim().slice(0, 600) } : {}),
            status: 'done',
          })
          continue
        }
      }
      const bTitle = readDirectStringField(entry.slice, 0, 'title', 140)
      const bModule = readDirectStringField(entry.slice, 0, 'module', 80)
      const bContent = readDirectStringField(entry.slice, 0, 'content', 600)
      const bId = readDirectStringField(entry.slice, 0, 'id', 80) ?? `block-${idx + 1}`
      if (bTitle || bModule || bContent) {
        blocks.push({
          id: bId,
          title: bTitle || bModule || `章节 ${idx + 1}`,
          ...(bModule ? { module: bModule } : {}),
          ...(bContent ? { content: bContent } : {}),
          status: 'writing',
        })
      }
    }
  }

  const requirements: RequirementPartialPrdRequirement[] = []
  const reqsStart = findDirectKeyValueStart(cleaned, prdObjStart, 'requirements')
  if (reqsStart !== -1 && cleaned[reqsStart] === '[') {
    const scanned = scanArrayObjects(cleaned, reqsStart, 40)
    for (let idx = 0; idx < scanned.length; idx += 1) {
      const entry = scanned[idx]
      if (entry.closed) {
        const obj = safeParseObject(entry.slice)
        if (obj) {
          const rTitle = typeof obj.title === 'string' ? obj.title.trim().slice(0, 140) : ''
          if (!rTitle) continue
          requirements.push({
            id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 80) : `REQ-${idx + 1}`,
            title: rTitle,
            ...(typeof obj.capability === 'string' && obj.capability.trim() ? { capability: obj.capability.trim().slice(0, 220) } : {}),
            ...(typeof obj.scenario === 'string' && obj.scenario.trim() ? { scenario: obj.scenario.trim().slice(0, 220) } : {}),
            ...(typeof obj.description === 'string' && obj.description.trim() ? { description: obj.description.trim().slice(0, 600) } : {}),
            status: 'done',
          })
          continue
        }
      }
      const rTitle = readDirectStringField(entry.slice, 0, 'title', 140)
      const rCapability = readDirectStringField(entry.slice, 0, 'capability', 220)
      const rScenario = readDirectStringField(entry.slice, 0, 'scenario', 220)
      const rDesc = readDirectStringField(entry.slice, 0, 'description', 600)
      const rId = readDirectStringField(entry.slice, 0, 'id', 80) ?? `REQ-${idx + 1}`
      if (rTitle || rDesc) {
        requirements.push({
          id: rId,
          title: rTitle || `功能点 ${idx + 1}`,
          ...(rCapability ? { capability: rCapability } : {}),
          ...(rScenario ? { scenario: rScenario } : {}),
          ...(rDesc ? { description: rDesc } : {}),
          status: 'writing',
        })
      }
    }
  }

  if (!title && !summary && blocks.length === 0 && requirements.length === 0) return undefined
  return {
    ...(title ? { title } : {}),
    ...(summary ? { summary } : {}),
    blocks,
    requirements,
    receivedChars: rawBuffer.length,
  }
}

export function extractPartialAnalysis(rawBuffer: string): RequirementPartialAnalysis | undefined {
  if (!rawBuffer) return undefined
  const cleaned = stripLeadingFence(rawBuffer.slice(0, MAX_SCAN_CHARS))
  const rootStart = cleaned.indexOf('{')
  if (rootStart === -1) return undefined

  const evidenceSummaries: RequirementPartialAnalysis['evidenceSummaries'] = []
  const evidenceStart = findDirectKeyValueStart(cleaned, rootStart, 'evidence')
  if (evidenceStart !== -1 && cleaned[evidenceStart] === '[') {
    for (const entry of scanArrayObjects(cleaned, evidenceStart, 16)) {
      const obj = entry.closed ? safeParseObject(entry.slice) : undefined
      const sourceId = (typeof obj?.sourceId === 'string' ? obj.sourceId.trim() : readDirectStringField(entry.slice, 0, 'sourceId', 80)) ?? ''
      const summary = (typeof obj?.summary === 'string' ? obj.summary.trim().slice(0, 260) : readDirectStringField(entry.slice, 0, 'summary', 260)) ?? ''
      if (summary) evidenceSummaries.push({ sourceId: sourceId || `source-${evidenceSummaries.length + 1}`, summary })
    }
  }

  const anchors: RequirementPartialAnalysis['anchors'] = []
  const anchorsStart = findDirectKeyValueStart(cleaned, rootStart, 'sourceAnchors')
  if (anchorsStart !== -1 && cleaned[anchorsStart] === '[') {
    for (const entry of scanArrayObjects(cleaned, anchorsStart, 20)) {
      const obj = entry.closed ? safeParseObject(entry.slice) : undefined
      const domain = (typeof obj?.domain === 'string' ? obj.domain.trim().slice(0, 80) : readDirectStringField(entry.slice, 0, 'domain', 80)) ?? ''
      const route = typeof obj?.route === 'string' ? obj.route.trim().slice(0, 120) : readDirectStringField(entry.slice, 0, 'route', 120)
      const pageFile = typeof obj?.pageFile === 'string' ? obj.pageFile.trim().slice(0, 140) : readDirectStringField(entry.slice, 0, 'pageFile', 140)
      const summary = (typeof obj?.summary === 'string' ? obj.summary.trim().slice(0, 200) : readDirectStringField(entry.slice, 0, 'summary', 200)) ?? ''
      if (domain || pageFile) {
        anchors.push({
          domain: domain || pageFile || '业务页面',
          ...(route ? { route } : {}),
          ...(pageFile ? { pageFile } : {}),
          summary,
        })
      }
    }
  }

  const questions: RequirementPartialAnalysis['questions'] = []
  const questionsStart = findDirectKeyValueStart(cleaned, rootStart, 'questions')
  if (questionsStart !== -1 && cleaned[questionsStart] === '[') {
    for (const entry of scanArrayObjects(cleaned, questionsStart, 12)) {
      const obj = entry.closed ? safeParseObject(entry.slice) : undefined
      const id = (typeof obj?.id === 'string' ? obj.id.trim().slice(0, 40) : readDirectStringField(entry.slice, 0, 'id', 40)) ?? `Q${questions.length + 1}`
      const priority = typeof obj?.priority === 'string' ? obj.priority.trim().slice(0, 8) : readDirectStringField(entry.slice, 0, 'priority', 8)
      const text = (typeof obj?.text === 'string' ? obj.text.trim().slice(0, 220) : readDirectStringField(entry.slice, 0, 'text', 220)) ?? ''
      if (text) questions.push({ id, ...(priority ? { priority } : {}), text })
    }
  }

  if (!evidenceSummaries.length && !anchors.length && !questions.length) return undefined
  return {
    evidenceSummaries,
    anchors,
    questions,
    receivedChars: rawBuffer.length,
  }
}
