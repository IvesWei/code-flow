export interface RichDocMark {
  type: string
  attrs?: Record<string, unknown>
}

export interface RichDocNode {
  type: string
  attrs?: Record<string, unknown>
  content?: RichDocNode[]
  marks?: RichDocMark[]
  text?: string
}

export interface RichDocument {
  type: 'doc'
  content: RichDocNode[]
}

export type RichDocInlineAiAction = 'rewrite' | 'expand' | 'concise' | 'polish' | 'to-spec-table' | 'custom'

export interface RichDocInlineAiOutput {
  replacementText: string
  summary?: string
}

export interface RichDocOutlineItem {
  id: string
  level: 1 | 2 | 3
  text: string
  sectionId?: string
  index: number
}

export interface RichDocStats {
  chars: number
  headings: number
  tables: number
  sections: number
}

export interface RichDocSanitizeOptions {
  extraNodeTypes?: readonly string[]
  extraMarkTypes?: readonly string[]
  allowedImagePrefixes?: readonly string[]
  maxBytes?: number
  maxNodes?: number
  maxDepth?: number
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export const BASE_RICH_DOC_NODE_TYPES = [
  'doc',
  'heading',
  'paragraph',
  'text',
  'bulletList',
  'orderedList',
  'listItem',
  'taskList',
  'taskItem',
  'blockquote',
  'callout',
  'codeBlock',
  'horizontalRule',
  'hardBreak',
  'table',
  'tableRow',
  'tableHeader',
  'tableCell',
  'image',
] as const

export const BASE_RICH_DOC_MARK_TYPES = [
  'bold',
  'italic',
  'underline',
  'strike',
  'code',
  'link',
  'textStyle',
  'highlight',
  'comment',
] as const

export const RICH_DOC_MAX_BYTES = 3 * 1024 * 1024
export const RICH_DOC_MAX_NODES = 12_000
export const RICH_DOC_MAX_DEPTH = 24

function isSafeLinkHref(href: string): boolean {
  const trimmed = href.trim()
  if (!trimmed || trimmed.length > 2000) return false
  if (trimmed.startsWith('/') || trimmed.startsWith('#')) return true
  return /^https?:\/\/[^\s"'<>]+$/i.test(trimmed)
}

function isSafeImageSrc(src: string, allowedPrefixes: readonly string[]): boolean {
  const trimmed = src.trim()
  if (!trimmed || trimmed.length > 1_500_000) return false
  if (allowedPrefixes.some(prefix => trimmed.startsWith(prefix))) return true
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) return true
  return false
}

function cleanAttrs(
  raw: unknown,
  nodeOrMarkType: string,
  allowedImagePrefixes: readonly string[],
): Record<string, unknown> | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('文档属性格式无效')
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key) || value === undefined) continue
    if (nodeOrMarkType === 'link' && key === 'href') {
      if (typeof value !== 'string' || !isSafeLinkHref(value)) continue
      out[key] = value.trim()
      continue
    }
    if (nodeOrMarkType === 'image' && key === 'src') {
      if (typeof value !== 'string' || !isSafeImageSrc(value, allowedImagePrefixes)) continue
      out[key] = value.trim()
      continue
    }
    if (typeof value === 'string') {
      if (value.includes('\0') || value.length > 8000) throw new Error(`文档属性 ${key} 超出长度限制`)
      out[key] = value
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value
    } else if (typeof value === 'boolean' || value === null) {
      out[key] = value
    } else if (Array.isArray(value) && value.length <= 64 && value.every(item => typeof item === 'number' || typeof item === 'string')) {
      out[key] = [...value]
    }
  }
  return Object.keys(out).length ? out : undefined
}

export function sanitizeRichDocument(value: unknown, options?: RichDocSanitizeOptions): RichDocument {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('在线文档数据必须是 JSON 对象')
  }
  const maxBytes = options?.maxBytes ?? RICH_DOC_MAX_BYTES
  const maxNodes = options?.maxNodes ?? RICH_DOC_MAX_NODES
  const maxDepth = options?.maxDepth ?? RICH_DOC_MAX_DEPTH
  const allowedImagePrefixes = options?.allowedImagePrefixes ?? ['/api/']

  const serializedLen = new TextEncoder().encode(JSON.stringify(value)).byteLength
  if (serializedLen > maxBytes) {
    throw new Error(`在线文档体积超过 ${Math.round(maxBytes / (1024 * 1024))} MiB 上限`)
  }

  const allowedNodes = new Set<string>([...BASE_RICH_DOC_NODE_TYPES, ...(options?.extraNodeTypes ?? [])])
  const allowedMarks = new Set<string>([...BASE_RICH_DOC_MARK_TYPES, ...(options?.extraMarkTypes ?? [])])
  const counter = { count: 0 }

  const walk = (raw: unknown, depth: number): RichDocNode => {
    if (depth > maxDepth) throw new Error('在线文档嵌套层级过深')
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('在线文档节点必须是对象')
    const rec = raw as Record<string, unknown>
    for (const key of Object.keys(rec)) {
      if (FORBIDDEN_KEYS.has(key)) throw new Error('在线文档包含禁止键名')
    }
    const type = typeof rec.type === 'string' ? rec.type : ''
    if (!allowedNodes.has(type)) throw new Error(`在线文档包含不支持的节点类型：${type || 'unknown'}`)
    counter.count += 1
    if (counter.count > maxNodes) throw new Error('在线文档节点总数超过上限')

    const node: RichDocNode = { type }
    const attrs = cleanAttrs(rec.attrs, type, allowedImagePrefixes)
    if (attrs) node.attrs = attrs

    if (type === 'text') {
      if (typeof rec.text !== 'string' || rec.text.includes('\0') || rec.text.length > 50_000) {
        throw new Error('在线文档文本节点无效')
      }
      node.text = rec.text
    }

    if (rec.marks !== undefined) {
      if (!Array.isArray(rec.marks) || rec.marks.length > 16) throw new Error('在线文档标记格式无效')
      const marks: RichDocMark[] = []
      for (const mark of rec.marks) {
        if (!mark || typeof mark !== 'object' || Array.isArray(mark)) throw new Error('在线文档标记项必须是对象')
        const mRec = mark as Record<string, unknown>
        const mType = typeof mRec.type === 'string' ? mRec.type : ''
        if (!allowedMarks.has(mType)) continue
        const mAttrs = cleanAttrs(mRec.attrs, mType, allowedImagePrefixes)
        if (mType === 'link' && !mAttrs?.href) continue
        marks.push(mAttrs ? { type: mType, attrs: mAttrs } : { type: mType })
      }
      if (marks.length) node.marks = marks
    }

    if (rec.content !== undefined) {
      if (!Array.isArray(rec.content)) throw new Error('在线文档 content 必须是数组')
      node.content = rec.content.map(child => walk(child, depth + 1))
    }

    if (type === 'image' && !node.attrs?.src) {
      return { type: 'paragraph' }
    }
    return node
  }

  const root = walk(value, 0)
  if (root.type !== 'doc') throw new Error('在线文档根节点必须为 doc')
  return {
    type: 'doc',
    content: root.content && root.content.length > 0 ? root.content : [{ type: 'paragraph' }],
  }
}

export function richDocPlainText(node: RichDocNode | undefined): string {
  if (!node) return ''
  if (node.type === 'text') return node.text ?? ''
  if (node.type === 'hardBreak') return '\n'
  if (!node.content?.length) return ''
  const sep = ['paragraph', 'heading', 'listItem', 'taskItem', 'blockquote', 'callout', 'codeBlock'].includes(node.type) ? '\n' : ''
  return node.content.map(child => richDocPlainText(child)).join(sep)
}

export function extractRichDocTableMatrix(table: RichDocNode): { headers: string[]; rows: string[][] } {
  const trNodes = (table.content ?? []).filter(n => n.type === 'tableRow')
  if (!trNodes.length) return { headers: [], rows: [] }
  const readRow = (tr: RichDocNode) => (tr.content ?? []).map(cell => richDocPlainText(cell).replace(/\s*\n\s*/g, '\n').trim())
  const headers = readRow(trNodes[0])
  const rows = trNodes.slice(1).map(readRow).filter(cells => cells.some(c => c.trim().length > 0))
  return { headers, rows }
}

export function extractRichDocumentOutline(
  doc: RichDocument,
  options?: { sectionNodeType?: string; sectionIdAttr?: string; headingSectionAttr?: string },
): RichDocOutlineItem[] {
  const items: RichDocOutlineItem[] = []
  let idx = 0
  const sectionNodeType = options?.sectionNodeType
  const sectionIdAttr = options?.sectionIdAttr ?? 'sectionId'
  const headingSectionAttr = options?.headingSectionAttr ?? sectionIdAttr

  const walk = (nodes: readonly RichDocNode[], currentSectionId?: string) => {
    for (const node of nodes) {
      if (sectionNodeType && node.type === sectionNodeType) {
        const sid = typeof node.attrs?.[sectionIdAttr] === 'string' ? String(node.attrs[sectionIdAttr]) : currentSectionId
        if (node.content) walk(node.content, sid)
        continue
      }
      if (node.type === 'heading') {
        const rawLevel = Number(node.attrs?.level)
        if (rawLevel === 1 || rawLevel === 2 || rawLevel === 3) {
          const text = richDocPlainText(node).trim()
          if (text) {
            const explicitSection = typeof node.attrs?.[headingSectionAttr] === 'string'
              ? String(node.attrs[headingSectionAttr])
              : currentSectionId
            items.push({
              id: `outline-${idx}`,
              level: rawLevel,
              text,
              ...(explicitSection ? { sectionId: explicitSection } : {}),
              index: idx,
            })
            idx += 1
          }
        }
      } else if (node.content?.length) {
        walk(node.content, currentSectionId)
      }
    }
  }
  walk(doc.content)
  return items
}

export function countRichDocumentStats(
  doc: RichDocument,
  options?: { sectionNodeType?: string },
): RichDocStats {
  let chars = 0
  let headings = 0
  let tables = 0
  let sections = 0
  const sectionNodeType = options?.sectionNodeType

  const walk = (node: RichDocNode) => {
    if (node.type === 'text' && node.text) chars += node.text.replace(/\s+/g, '').length
    if (node.type === 'heading') headings += 1
    if (node.type === 'table') tables += 1
    if (sectionNodeType && node.type === sectionNodeType) sections += 1
    if (node.content) node.content.forEach(walk)
  }
  doc.content.forEach(walk)
  return { chars, headings, tables, sections }
}

function renderInlineMarkdown(nodes: readonly RichDocNode[] | undefined): string {
  if (!nodes?.length) return ''
  return nodes.map(node => {
    if (node.type === 'hardBreak') return '  \n'
    if (node.type !== 'text') return richDocPlainText(node)
    let text = node.text ?? ''
    for (const mark of node.marks ?? []) {
      if (mark.type === 'code') text = `\`${text}\``
      else if (mark.type === 'bold') text = `**${text}**`
      else if (mark.type === 'italic') text = `*${text}*`
      else if (mark.type === 'strike') text = `~~${text}~~`
      else if (mark.type === 'link' && typeof mark.attrs?.href === 'string') text = `[${text}](${mark.attrs.href})`
    }
    return text
  }).join('')
}

function renderCellMarkdown(cell: RichDocNode): string {
  const parts = (cell.content ?? [])
    .map(child => (child.type === 'paragraph' || child.type === 'heading' ? renderInlineMarkdown(child.content) : richDocPlainText(child)).trim())
    .filter(Boolean)
  return escapeMdCell(parts.join(' / '))
}

function escapeMdCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' / ').trim()
}

export function richDocumentToMarkdown(
  doc: RichDocument,
  options?: {
    containerNodeTypes?: readonly string[]
    renderCustomNode?: (node: RichDocNode) => string | undefined
  },
): string {
  const lines: string[] = []
  const containerSet = new Set(options?.containerNodeTypes ?? [])

  const visit = (nodes: readonly RichDocNode[]) => {
    for (const node of nodes) {
      if (containerSet.has(node.type)) {
        if (node.content) visit(node.content)
        continue
      }
      switch (node.type) {
        case 'heading': {
          const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 2))
          lines.push(`${'#'.repeat(level)} ${renderInlineMarkdown(node.content)}`, '')
          break
        }
        case 'paragraph': {
          const text = renderInlineMarkdown(node.content).trim()
          if (text) lines.push(text, '')
          break
        }
        case 'blockquote':
        case 'callout': {
          const inner = (node.content ?? []).map(c => renderInlineMarkdown(c.content).trim()).filter(Boolean)
          if (inner.length) {
            for (const line of inner) lines.push(`> ${line}`)
            lines.push('')
          }
          break
        }
        case 'bulletList':
          for (const li of node.content ?? []) {
            const text = (li.content ?? []).map(c => renderInlineMarkdown(c.content).trim()).filter(Boolean).join(' ')
            lines.push(`- ${text}`)
          }
          lines.push('')
          break
        case 'orderedList':
          (node.content ?? []).forEach((li, index) => {
            const text = (li.content ?? []).map(c => renderInlineMarkdown(c.content).trim()).filter(Boolean).join(' ')
            lines.push(`${index + 1}. ${text}`)
          })
          lines.push('')
          break
        case 'taskList':
          for (const li of node.content ?? []) {
            const checked = li.attrs?.checked === true ? 'x' : ' '
            const text = (li.content ?? []).map(c => renderInlineMarkdown(c.content).trim()).filter(Boolean).join(' ')
            lines.push(`- [${checked}] ${text}`)
          }
          lines.push('')
          break
        case 'codeBlock': {
          const lang = typeof node.attrs?.language === 'string' ? node.attrs.language : ''
          lines.push(`\`\`\`${lang}`, richDocPlainText(node), '```', '')
          break
        }
        case 'horizontalRule':
          lines.push('---', '')
          break
        case 'table': {
          const rawRows = (node.content ?? []).filter(r => r.type === 'tableRow')
          const matrix = rawRows.map(r => (r.content ?? []).map(renderCellMarkdown))
          const headers = matrix[0] ?? []
          const rows = matrix.slice(1)
          if (headers.length) {
            lines.push(`| ${headers.join(' | ')} |`)
            lines.push(`| ${headers.map(() => '---').join(' | ')} |`)
            for (const row of rows) {
              lines.push(`| ${headers.map((_, i) => row[i] ?? '').join(' | ')} |`)
            }
            lines.push('')
          }
          break
        }
        case 'image':
          if (typeof node.attrs?.src === 'string') {
            lines.push(`![${String(node.attrs.alt ?? '图片')}](${node.attrs.src})`, '')
          }
          break
        default: {
          const rendered = options?.renderCustomNode?.(node)
          if (rendered) lines.push(rendered, '')
          else if (node.content?.length) visit(node.content)
          break
        }
      }
    }
  }
  visit(doc.content)
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
}
