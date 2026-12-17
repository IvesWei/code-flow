import type {
  PrdFieldChange,
  PrdFunctionSpecification,
  PrdRequirement,
  PrdRichDocMark,
  PrdRichDocNode,
  PrdRichDocument,
  RequirementRevision,
  StructuredPrd,
} from './requirements.js'
import { prdSections, prdTextItems } from './prd-sections.js'
import { prdFunctionCode, PrdTemplateError, validatePrdTemplate } from './prd-template.js'
import {
  countRichDocumentStats,
  extractRichDocTableMatrix,
  extractRichDocumentOutline,
  richDocPlainText,
  richDocumentToMarkdown,
  sanitizeRichDocument,
} from './rich-doc.js'

export { RICH_DOC_MAX_BYTES, RICH_DOC_MAX_DEPTH, RICH_DOC_MAX_NODES } from './rich-doc.js'

export const PRD_RICH_DOC_EXTRA_NODES = ['prdSection', 'uiDesignEmbed'] as const

export function sanitizePrdRichDoc(value: unknown): PrdRichDocument {
  return sanitizeRichDocument(value, {
    extraNodeTypes: PRD_RICH_DOC_EXTRA_NODES,
    allowedImagePrefixes: ['/api/requirements/', '/api/ui-design/'],
  })
}

export const sanitizeRichDoc = sanitizePrdRichDoc
export const nodePlainText = richDocPlainText

/* ============================================================================
   Helpers for constructing ProseMirror / Tiptap JSON nodes cleanly
   ============================================================================ */

function textNode(text: string, marks?: PrdRichDocMark[]): PrdRichDocNode {
  return marks?.length ? { type: 'text', text, marks } : { type: 'text', text }
}

function paragraphNode(text?: string, attrs?: Record<string, unknown>, marks?: PrdRichDocMark[]): PrdRichDocNode {
  const clean = text ?? ''
  return {
    type: 'paragraph',
    ...(attrs ? { attrs } : {}),
    ...(clean ? { content: [textNode(clean, marks)] } : {}),
  }
}

function labeledParagraph(label: string, value: string, attrs?: Record<string, unknown>): PrdRichDocNode {
  const content: PrdRichDocNode[] = [textNode(label, [{ type: 'bold' }])]
  if (value) content.push(textNode(value))
  return {
    type: 'paragraph',
    ...(attrs ? { attrs } : {}),
    content,
  }
}

function headingNode(level: 1 | 2 | 3, text: string, attrs?: Record<string, unknown>): PrdRichDocNode {
  return {
    type: 'heading',
    attrs: { level, ...(attrs ?? {}) },
    ...(text ? { content: [textNode(text)] } : {}),
  }
}

function cellNode(text: string, isHeader = false): PrdRichDocNode {
  return {
    type: isHeader ? 'tableHeader' : 'tableCell',
    content: [paragraphNode(text)],
  }
}

function tableNode(headers: string[], rows: string[][], attrs?: Record<string, unknown>): PrdRichDocNode {
  const headerRow: PrdRichDocNode = {
    type: 'tableRow',
    content: headers.map(h => cellNode(h, true)),
  }
  const bodyRows: PrdRichDocNode[] = rows.map(cells => ({
    type: 'tableRow',
    content: headers.map((_, idx) => cellNode(cells[idx] ?? '', false)),
  }))
  return {
    type: 'table',
    ...(attrs ? { attrs } : {}),
    content: [headerRow, ...bodyRows],
  }
}

function bulletListNode(items: string[], attrs?: Record<string, unknown>): PrdRichDocNode {
  return {
    type: 'bulletList',
    ...(attrs ? { attrs } : {}),
    content: (items.length ? items : ['']).map(item => ({
      type: 'listItem',
      content: [paragraphNode(item)],
    })),
  }
}

export function buildRequirementSectionNodes(
  req: PrdRequirement,
  reqIndex: number,
  options?: {
    blockId?: string
    isV2?: boolean
    revision?: RequirementRevision
    projectId?: string
  },
): PrdRichDocNode {
  const isV2 = options?.isV2 ?? Boolean(req.specification)
  const featureCode = prdFunctionCode(Math.max(0, reqIndex))
  const children: PrdRichDocNode[] = []

  // H3 Feature Heading (clean Chinese title; dev code kept as semantic metadata badge)
  children.push(headingNode(3, req.title, {
    prdRole: 'requirement',
    requirementId: req.id,
    ...(isV2 ? { featureCode } : {}),
  }))

  // Scenario & Capability
  children.push(labeledParagraph('对应场景：', req.scenario || '待确认', { prdRole: 'scenario', requirementId: req.id }))
  if (req.capability?.trim()) {
    children.push(labeledParagraph('功能概述：', req.capability, { prdRole: 'capability', requirementId: req.id }))
  }

  // Description list
  const descItems = prdTextItems(req.description)
  children.push(paragraphNode('功能描述：', { prdRole: 'description-label', requirementId: req.id }, [{ type: 'bold' }]))
  children.push(bulletListNode(descItems.length ? descItems : [req.description || '待补充功能描述'], { prdRole: 'description', requirementId: req.id }))

  if (req.nonVisualReason) {
    children.push(labeledParagraph('非视觉说明：', req.nonVisualReason, { prdRole: 'non-visual', requirementId: req.id }))
  }

  const spec = req.specification
  if (isV2 && spec) {
    // 1. Fields Table (only emit when fields actually exist to avoid empty 8-column header clutter)
    if (spec.fields.length > 0) {
      children.push(paragraphNode('字段规格：', { prdRole: 'spec-heading', specKind: 'fields', requirementId: req.id }, [{ type: 'bold' }]))
      const fieldRows = spec.fields.map((meta, idx) => [
        meta.id,
        meta.name,
        req.fields?.[idx]?.description ?? '',
        meta.type,
        meta.required,
        meta.change ?? '',
        meta.source,
        meta.options.join(' / '),
      ])
      children.push(tableNode(
        ['编号', '字段名称', '业务说明', '类型', '必填', '变更', '来源', '枚举选项'],
        fieldRows,
        { specKind: 'fields', requirementId: req.id },
      ))
    }

    // 2. Transitions Table (when present)
    if (spec.transitions.length > 0) {
      children.push(paragraphNode('状态流转：', { prdRole: 'spec-heading', specKind: 'transitions', requirementId: req.id }, [{ type: 'bold' }]))
      children.push(tableNode(
        ['编号', '原状态', '目标状态', '触发事件', '前置条件', '触发角色', '副作用'],
        spec.transitions.map(t => [t.id, t.from, t.to, t.event, t.precondition, t.role, t.effects]),
        { specKind: 'transitions', requirementId: req.id },
      ))
    }

    // 3. Linked UI Design Studio cards & Prototype screenshots
    const linkedUi = options?.revision?.uiDesignLinks?.filter(link => link.requirementId === req.id) ?? []
    const screens = options?.revision?.screens.filter(screen => screen.requirementIds.includes(req.id)) ?? []
    if (linkedUi.length > 0 || screens.length > 0) {
      children.push(paragraphNode('设计稿：', { prdRole: 'design-heading', requirementId: req.id }, [{ type: 'bold' }]))
      for (const link of linkedUi) {
        children.push({
          type: 'uiDesignEmbed',
          attrs: {
            linkId: link.id,
            requirementId: req.id,
            documentId: link.documentId,
            artboardId: link.artboardId,
            caption: link.caption ?? '',
          },
        })
      }
      if (options?.projectId && options?.revision) {
        for (const screen of screens) {
          const hasShot = options.revision.screenshots?.some(shot => shot.screenId === screen.id)
          if (hasShot) {
            children.push(paragraphNode(`${screen.title} · ${screen.state}`))
            children.push({
              type: 'image',
              attrs: {
                src: `/api/requirements/projects/${encodeURIComponent(options.projectId)}/screenshots/${encodeURIComponent(screen.id)}?revision=${encodeURIComponent(options.revision.id)}`,
                alt: `${screen.title} · ${screen.state}设计稿`,
                title: `${screen.title} · ${screen.state}`,
              },
            })
          }
        }
      }
    }

    // 4. Business Rules Table
    children.push(paragraphNode('业务规则与生成逻辑：', { prdRole: 'spec-heading', specKind: 'rules', requirementId: req.id }, [{ type: 'bold' }]))
    children.push(tableNode(
      ['编号', '规则类型', '业务规则说明', '实现要求', '校验层级', '适用范围'],
      spec.rules.map(r => [r.id, r.kind, r.business, r.detail, r.validation, r.scope]),
      { specKind: 'rules', requirementId: req.id },
    ))

    // 5. Exceptions Table
    children.push(paragraphNode('异常场景与边界条件：', { prdRole: 'spec-heading', specKind: 'exceptions', requirementId: req.id }, [{ type: 'bold' }]))
    children.push(tableNode(
      ['编号', '异常触发条件', '系统处理结果', '数据影响'],
      spec.exceptions.map(e => [e.id, e.condition, e.outcome, e.dataImpact]),
      { specKind: 'exceptions', requirementId: req.id },
    ))

    // 6. Permissions Table
    children.push(paragraphNode('权限：', { prdRole: 'spec-heading', specKind: 'permissions', requirementId: req.id }, [{ type: 'bold' }]))
    children.push(tableNode(
      ['编号', '角色', '操作项', '可用性', '数据范围'],
      spec.permissions.map(p => [p.id, p.role, p.operation, p.availability, p.scope]),
      { specKind: 'permissions', requirementId: req.id },
    ))

    // 7. GWT Acceptance Criteria Table
    children.push(paragraphNode('验收标准：', { prdRole: 'spec-heading', specKind: 'criteria', requirementId: req.id }, [{ type: 'bold' }]))
    children.push(tableNode(
      ['编号', 'Given (前置条件)', 'When (操作)', 'Then (预期结果)', '具体数值示例', '关联编号'],
      spec.criteria.map(c => [c.id, c.given, c.when, c.then, c.example, c.refs.join(' / ')]),
      { specKind: 'criteria', requirementId: req.id },
    ))
  } else {
    // v1 fallback
    if (req.fields?.length) {
      children.push(paragraphNode('字段说明：', { prdRole: 'spec-heading', specKind: 'fields', requirementId: req.id }, [{ type: 'bold' }]))
      children.push(tableNode(
        ['字段名称', '业务说明'],
        req.fields.map(f => [f.name, f.description]),
        { specKind: 'fields', requirementId: req.id },
      ))
    }
    children.push(paragraphNode('验收标准：', { prdRole: 'spec-heading', specKind: 'acceptance', requirementId: req.id }, [{ type: 'bold' }]))
    children.push(tableNode(
      ['序号', '验收结果'],
      req.acceptance.map((a, idx) => [String(idx + 1), a.text]),
      { specKind: 'acceptance', requirementId: req.id },
    ))
  }

  return {
    type: 'prdSection',
    attrs: {
      requirementId: req.id,
      ...(options?.blockId ? { blockId: options.blockId } : {}),
    },
    content: children,
  }
}

export function prdToRichDoc(
  prd: StructuredPrd,
  options?: { revision?: RequirementRevision; projectId?: string },
): PrdRichDocument {
  const isV2 = prd.templateVersion === 2
  const content: PrdRichDocNode[] = [
    headingNode(1, prd.title, { prdRole: 'title' }),
    {
      type: 'callout',
      attrs: { tone: 'info', prdRole: 'summary' },
      content: prdTextItems(prd.summary).length
        ? prdTextItems(prd.summary).map(line => paragraphNode(line))
        : [paragraphNode(prd.summary || '在此输入文档摘要与建设范围')],
    },
  ]

  const { modules, unassigned } = prdSections(prd)
  let moduleIndex = 0
  for (const [moduleName, pages] of modules) {
    moduleIndex += 1
    const moduleCode = `MOD-${String(moduleIndex).padStart(2, '0')}`
    const firstBlock = pages[0]?.block
    content.push(headingNode(
      2,
      moduleName,
      { prdRole: 'module', moduleName, ...(isV2 ? { moduleCode } : {}), ...(firstBlock ? { blockId: firstBlock.id } : {}) },
    ))
    for (const { block, requirements } of pages) {
      if (pages.length > 1 && block.title && block.title !== moduleName) {
        content.push(paragraphNode(`页面范围：${block.title}${block.content ? ` — ${block.content}` : ''}`, { prdRole: 'block-note', blockId: block.id }))
      }
      for (const req of requirements) {
        const reqIndex = prd.requirements.findIndex(item => item.id === req.id)
        content.push(buildRequirementSectionNodes(req, reqIndex, {
          blockId: block.id,
          isV2,
          revision: options?.revision,
          projectId: options?.projectId,
        }))
      }
    }
  }

  if (unassigned.length > 0) {
    content.push(headingNode(2, '其他功能', { prdRole: 'module', moduleName: '其他功能' }))
    for (const req of unassigned) {
      const reqIndex = prd.requirements.findIndex(item => item.id === req.id)
      content.push(buildRequirementSectionNodes(req, reqIndex, {
        isV2,
        revision: options?.revision,
        projectId: options?.projectId,
      }))
    }
  }

  return { type: 'doc', content }
}

/* ============================================================================
   Deterministic Reverse Sync: RichDocument -> StructuredPrd
   ============================================================================ */

function stripDevCodePrefix(raw: string): string {
  return raw
    .replace(/^\s*(?:MOD|FR|FLD|TR|BR|EX|RM|AC)-\d+(?:-\d+)?\s+/i, '')
    .replace(/^\s*(?:模块|功能名称|对应场景|功能概述|非视觉说明)[：:]\s*/u, '')
    .replace(/\b(?:MOD|FR|FLD|TR|BR|EX|RM|AC)-\d+\b/g, '')
    .trim()
}

const extractTableMatrix = extractRichDocTableMatrix

function detectSpecKindFromTable(table: PrdRichDocNode, headers: string[]): string | undefined {
  const explicit = typeof table.attrs?.specKind === 'string' ? table.attrs.specKind : undefined
  if (explicit) return explicit
  const joined = headers.join('|')
  if (joined.includes('字段名称') && joined.includes('必填')) return 'fields'
  if (joined.includes('原状态') && joined.includes('目标状态')) return 'transitions'
  if (joined.includes('规则类型') || joined.includes('校验层级')) return 'rules'
  if (joined.includes('异常触发条件') || joined.includes('数据影响')) return 'exceptions'
  if (joined.includes('角色') && joined.includes('可用性')) return 'permissions'
  if (joined.includes('Given') || joined.includes('前置条件')) return 'criteria'
  if (joined.includes('验收结果')) return 'acceptance'
  return undefined
}

function pickChoice<T extends string>(raw: string, allowed: readonly T[], fallback: T): T {
  const clean = raw.trim()
  return (allowed.find(item => item === clean) ?? fallback)
}

function makeCodeGenerator(used: Set<string>) {
  return (prefix: string, preferred?: string): string => {
    const clean = preferred?.trim().toUpperCase() ?? ''
    if (clean && new RegExp(`^${prefix}-[0-9]{2,}$`).test(clean) && !used.has(clean)) {
      used.add(clean)
      return clean
    }
    let idx = 1
    let candidate = `${prefix}-${String(idx).padStart(2, '0')}`
    while (used.has(candidate)) {
      idx += 1
      candidate = `${prefix}-${String(idx).padStart(2, '0')}`
    }
    used.add(candidate)
    return candidate
  }
}

export function richDocToStructuredPrd(
  doc: PrdRichDocument,
  basePrd: StructuredPrd,
): { prd: StructuredPrd; synced: boolean; issues: string[] } {
  const nextPrd = structuredClone(basePrd)
  const isV2 = nextPrd.templateVersion === 2
  const issues: string[] = []

  // 1. Title & summary
  const firstH1 = doc.content.find(n => n.type === 'heading' && Number(n.attrs?.level) === 1)
  if (firstH1) {
    const cleanTitle = stripDevCodePrefix(nodePlainText(firstH1))
    if (cleanTitle) nextPrd.title = cleanTitle.slice(0, 300)
  }
  const summaryCallout = doc.content.find(n => n.type === 'callout' && n.attrs?.prdRole === 'summary')
    ?? doc.content.find(n => n.type === 'callout')
  if (summaryCallout) {
    const summaryText = (summaryCallout.content ?? []).map(c => nodePlainText(c).trim()).filter(Boolean).join('\n')
    if (summaryText) nextPrd.summary = summaryText.slice(0, 12_000)
  }

  // 2. Track module headings & prdSection blocks in document order
  const baseReqById = new Map(basePrd.requirements.map(req => [req.id, req]))
  const baseBlockById = new Map(basePrd.blocks.map(b => [b.id, b]))
  const usedGlobalCodes = new Set<string>()
  const nextCode = makeCodeGenerator(usedGlobalCodes)

  const parsedSections: {
    requirementId: string
    blockId?: string
    moduleName: string
    node: PrdRichDocNode
  }[] = []

  let currentModuleName = basePrd.blocks[0]?.module || '核心功能'
  let currentBlockId = basePrd.blocks[0]?.id

  for (const node of doc.content) {
    if (node.type === 'heading' && Number(node.attrs?.level) === 2) {
      const modText = stripDevCodePrefix(nodePlainText(node))
      if (modText) currentModuleName = modText.slice(0, 300)
      if (typeof node.attrs?.blockId === 'string' && node.attrs.blockId.trim()) {
        currentBlockId = node.attrs.blockId.trim()
      }
      continue
    }
    if (node.type === 'prdSection') {
      const reqId = typeof node.attrs?.requirementId === 'string' && node.attrs.requirementId.trim()
        ? node.attrs.requirementId.trim()
        : nextCode('REQ')
      const blockId = typeof node.attrs?.blockId === 'string' && node.attrs.blockId.trim()
        ? node.attrs.blockId.trim()
        : currentBlockId
      parsedSections.push({ requirementId: reqId, blockId, moduleName: currentModuleName, node })
    }
  }

  if (parsedSections.length === 0) {
    issues.push('文档中未检测到结构化功能区块（prdSection），已保留原结构化 PRD 并仅保存富文本文档')
    return { prd: basePrd, synced: false, issues }
  }

  // First pass: collect requirement slots and rebuild each PrdRequirement
  const nextRequirements: PrdRequirement[] = []
  const blockReqMap = new Map<string, { id: string; module: string; title: string; content: string; sourceIds: string[]; requirementIds: string[] }>()

  const seenReqIds = new Set<string>()
  for (const [secIndex, section] of parsedSections.entries()) {
    let reqId = section.requirementId
    if (seenReqIds.has(reqId)) reqId = nextCode('REQ')
    seenReqIds.add(reqId)

    const existing = baseReqById.get(reqId)
    const featureCode = prdFunctionCode(secIndex)
    usedGlobalCodes.add(featureCode)

    const children = section.node.content ?? []
    let title = existing?.title ?? '新增功能'
    let scenario = existing?.scenario ?? '待确认'
    let capability = existing?.capability
    let nonVisualReason = existing?.nonVisualReason
    const descLines: string[] = []
    const tablesByKind = new Map<string, { headers: string[]; rows: string[][] }>()

    for (const child of children) {
      if (child.type === 'heading' && Number(child.attrs?.level) === 3) {
        const clean = stripDevCodePrefix(nodePlainText(child))
        if (clean) title = clean.slice(0, 300)
        continue
      }
      if (child.type === 'paragraph') {
        const text = nodePlainText(child).trim()
        if (!text) continue
        if (/^对应场景[：:]/.test(text) || child.attrs?.prdRole === 'scenario') {
          scenario = stripDevCodePrefix(text) || '待确认'
          continue
        }
        if (/^功能概述[：:]/.test(text) || child.attrs?.prdRole === 'capability') {
          const cap = stripDevCodePrefix(text)
          capability = cap || undefined
          continue
        }
        if (/^非视觉说明[：:]/.test(text) || child.attrs?.prdRole === 'non-visual') {
          nonVisualReason = stripDevCodePrefix(text) || undefined
          continue
        }
        if (
          child.attrs?.prdRole === 'description-label'
          || child.attrs?.prdRole === 'spec-heading'
          || child.attrs?.prdRole === 'design-heading'
          || /^(?:功能描述|字段规格|状态流转|设计稿|业务规则与生成逻辑|异常场景与边界条件|权限|验收标准|字段说明)[：:]$/.test(text)
        ) {
          continue
        }
        // Extra prose paragraphs inside a feature section become part of its description
        if (!text.includes(' · ')) descLines.push(stripDevCodePrefix(text))
        continue
      }
      if (child.type === 'bulletList' || child.type === 'orderedList') {
        for (const li of child.content ?? []) {
          const itemText = stripDevCodePrefix(nodePlainText(li).replace(/\s*\n\s*/g, ' ').trim())
          if (itemText) descLines.push(itemText)
        }
        continue
      }
      if (child.type === 'table') {
        const matrix = extractTableMatrix(child)
        const kind = detectSpecKindFromTable(child, matrix.headers)
        if (kind) tablesByKind.set(kind, matrix)
      }
    }

    const description = (descLines.length ? descLines.join('\n') : existing?.description || '待补充功能描述').slice(0, 12_000)

    if (isV2) {
      const baseSpec = existing?.specification

      // Fields
      const fieldsMatrix = tablesByKind.get('fields')
      const fieldsSimple: { name: string; description: string }[] = []
      const fieldsSpec: PrdFunctionSpecification['fields'] = []
      if (fieldsMatrix) {
        const seenFieldNames = new Set<string>()
        for (const row of fieldsMatrix.rows) {
          const name = stripDevCodePrefix(row[1] ?? '')
          if (!name || seenFieldNames.has(name)) continue
          seenFieldNames.add(name)
          const id = nextCode('FLD', row[0])
          const desc = stripDevCodePrefix(row[2] ?? '')
          const type = stripDevCodePrefix(row[3] ?? '') || '字符串'
          const required = pickChoice(row[4] ?? '', ['是', '否', '待确认'] as const, '待确认')
          const rawChange = (row[5] ?? '').trim()
          const change = (['新增', '变更', '删除', '既有'] as const).find(c => c === rawChange) as PrdFieldChange | undefined
          const source = stripDevCodePrefix(row[6] ?? '') || '用户输入'
          const options = (row[7] ?? '').split(/[/、,，]/).map(s => stripDevCodePrefix(s)).filter(Boolean)
          fieldsSimple.push({ name, description: desc })
          fieldsSpec.push({ id, name, type, required, source, ...(change ? { change } : {}), options })
        }
      } else if (existing?.fields && baseSpec) {
        for (let idx = 0; idx < existing.fields.length; idx++) {
          const meta = baseSpec.fields[idx]
          if (!meta) continue
          fieldsSimple.push({ ...existing.fields[idx] })
          fieldsSpec.push({ ...meta, id: nextCode('FLD', meta.id), options: [...meta.options] })
        }
      }

      // Transitions
      const trMatrix = tablesByKind.get('transitions')
      const transitions: PrdFunctionSpecification['transitions'] = trMatrix
        ? trMatrix.rows.map(row => ({
          id: nextCode('TR', row[0]),
          from: stripDevCodePrefix(row[1] ?? '') || '待确认',
          to: stripDevCodePrefix(row[2] ?? '') || '待确认',
          event: stripDevCodePrefix(row[3] ?? '') || '待确认',
          precondition: stripDevCodePrefix(row[4] ?? '') || '待确认',
          role: stripDevCodePrefix(row[5] ?? '') || '待确认',
          effects: stripDevCodePrefix(row[6] ?? '') || '待确认',
        }))
        : (baseSpec?.transitions ?? []).map(t => ({ ...t, id: nextCode('TR', t.id) }))

      // Rules
      const rulesMatrix = tablesByKind.get('rules')
      const rules: PrdFunctionSpecification['rules'] = rulesMatrix && rulesMatrix.rows.length > 0
        ? rulesMatrix.rows.map(row => ({
          id: nextCode('BR', row[0]),
          kind: pickChoice(row[1] ?? '', ['校验规则', '计算 / 编号生成规则'] as const, '校验规则'),
          business: stripDevCodePrefix(row[2] ?? '') || '待确认业务规则',
          detail: (row[3] ?? '').trim() || '待确认实现细节',
          validation: pickChoice(row[4] ?? '', ['双端', '仅后端', '待确认'] as const, '双端'),
          scope: (row[5] ?? '').trim() || title,
          businessVisible: true,
        }))
        : (baseSpec?.rules?.length
          ? baseSpec.rules.map(r => ({ ...r, id: nextCode('BR', r.id) }))
          : [{ id: nextCode('BR'), kind: '校验规则', business: '待确认业务规则', detail: '待确认实现细节', validation: '双端', scope: title, businessVisible: true }])

      // Exceptions
      const exMatrix = tablesByKind.get('exceptions')
      const exceptions: PrdFunctionSpecification['exceptions'] = exMatrix && exMatrix.rows.length > 0
        ? exMatrix.rows.map(row => ({
          id: nextCode('EX', row[0]),
          condition: stripDevCodePrefix(row[1] ?? '') || '参数不合法或服务异常',
          outcome: stripDevCodePrefix(row[2] ?? '') || '返回明确中文提示',
          dataImpact: pickChoice(row[3] ?? '', ['整体回滚', '部分成功', '只读保留', '待确认'] as const, '只读保留'),
        }))
        : (baseSpec?.exceptions?.length
          ? baseSpec.exceptions.map(e => ({ ...e, id: nextCode('EX', e.id) }))
          : [{ id: nextCode('EX'), condition: '参数不合法或服务异常', outcome: '返回明确中文提示', dataImpact: '只读保留' }])

      // Permissions
      const rmMatrix = tablesByKind.get('permissions')
      const permissions: PrdFunctionSpecification['permissions'] = rmMatrix && rmMatrix.rows.length > 0
        ? rmMatrix.rows.map(row => {
          const role = (row[1] ?? '').trim() || '待确认'
          const operation = (row[2] ?? '').trim() || '待确认'
          const scope = (row[4] ?? '').trim() || '待确认'
          const rawAvail = pickChoice(row[3] ?? '', ['可用', '仅查看', '不可见', '待确认'] as const, '待确认')
          const availability = [role, operation, scope].some(v => v.includes('待确认')) ? '待确认' : rawAvail
          return { id: nextCode('RM', row[0]), role, operation, availability, scope }
        })
        : (baseSpec?.permissions?.length
          ? baseSpec.permissions.map(p => ({ ...p, id: nextCode('RM', p.id) }))
          : [{ id: nextCode('RM'), role: '待确认', operation: '待确认', availability: '待确认', scope: '待确认' }])

      // Criteria & Acceptance
      const acMatrix = tablesByKind.get('criteria')
      const criteria: PrdFunctionSpecification['criteria'] = []
      const acceptance: PrdRequirement['acceptance'] = []
      const allowedLocalRefs = new Set([
        featureCode,
        ...fieldsSpec.map(f => f.id),
        ...transitions.map(t => t.id),
        ...rules.map(r => r.id),
        ...exceptions.map(e => e.id),
      ])

      if (acMatrix && acMatrix.rows.length > 0) {
        for (let idx = 0; idx < acMatrix.rows.length; idx++) {
          const row = acMatrix.rows[idx]
          const acId = nextCode('AC', row[0])
          const baseAccId = existing?.specification?.criteria[idx]?.acceptanceId ?? existing?.acceptance[idx]?.id
          const accId = baseAccId && !usedGlobalCodes.has(baseAccId)
            ? (usedGlobalCodes.add(baseAccId), baseAccId)
            : nextCode('ACC')
          const given = (row[1] ?? '').trim() || '用户具备合法访问权限'
          const when = (row[2] ?? '').trim() || '执行该功能操作'
          const then = (row[3] ?? '').trim() || '系统完成处理并给出反馈'
          let example = (row[4] ?? '').trim() || '待确认'
          if (!/[0-9０-９]|待确认/.test(example)) example = `${example}（待确认）`
          const parsedRefs = (row[5] ?? '')
            .split(/[/,，\s]+/)
            .map(s => s.trim())
            .filter(ref => allowedLocalRefs.has(ref))
          const refs = [...new Set(parsedRefs.includes(featureCode) ? parsedRefs : [featureCode, ...parsedRefs])]
          criteria.push({ id: acId, acceptanceId: accId, given, when, then, example, refs })
          acceptance.push({ id: accId, text: then })
        }
      } else if (baseSpec?.criteria?.length) {
        for (const c of baseSpec.criteria) {
          const acId = nextCode('AC', c.id)
          const accId = !usedGlobalCodes.has(c.acceptanceId) ? (usedGlobalCodes.add(c.acceptanceId), c.acceptanceId) : nextCode('ACC')
          const refs = [...new Set(c.refs.filter(r => allowedLocalRefs.has(r)).concat(featureCode))]
          criteria.push({ ...c, id: acId, acceptanceId: accId, refs })
          acceptance.push({ id: accId, text: c.then })
        }
      } else {
        const acId = nextCode('AC')
        const accId = nextCode('ACC')
        criteria.push({ id: acId, acceptanceId: accId, given: '用户处于目标页面', when: '提交有效请求', then: '系统处理成功', example: '待确认', refs: [featureCode] })
        acceptance.push({ id: accId, text: '系统处理成功' })
      }

      nextRequirements.push({
        id: reqId,
        title,
        ...(capability ? { capability } : {}),
        scenario,
        description,
        fields: fieldsSimple,
        acceptance,
        sourceIds: existing?.sourceIds ? [...existing.sourceIds] : [],
        ...(nonVisualReason ? { nonVisualReason } : {}),
        specification: {
          fields: fieldsSpec,
          transitions,
          rules,
          exceptions,
          permissions,
          criteria,
        },
      })
    } else {
      // v1 PRD sync
      const fieldsMatrix = tablesByKind.get('fields')
      const fields = fieldsMatrix
        ? fieldsMatrix.rows.map(r => ({ name: (r[0] ?? '').trim() || '字段', description: (r[1] ?? '').trim() }))
        : existing?.fields
      const accMatrix = tablesByKind.get('acceptance')
      const acceptance = accMatrix && accMatrix.rows.length > 0
        ? accMatrix.rows.map((r, i) => ({ id: (r[0] ?? '').trim() || `ACC-${i + 1}`, text: (r[1] ?? '').trim() || '系统返回预期结果' }))
        : (existing?.acceptance ?? [{ id: nextCode('ACC'), text: '系统返回预期结果' }])
      nextRequirements.push({
        id: reqId,
        title,
        ...(capability ? { capability } : {}),
        scenario,
        description,
        ...(fields ? { fields } : {}),
        acceptance,
        sourceIds: existing?.sourceIds ? [...existing.sourceIds] : [],
        ...(nonVisualReason ? { nonVisualReason } : {}),
      })
    }

    // Group into block
    const targetBlockId = section.blockId || `B-${blockReqMap.size + 1}`
    const existingBlock = baseBlockById.get(targetBlockId)
    const entry = blockReqMap.get(targetBlockId) ?? {
      id: targetBlockId,
      module: section.moduleName || existingBlock?.module || '核心功能',
      title: existingBlock?.title || section.moduleName || '功能页面',
      content: existingBlock?.content || `${section.moduleName}相关功能说明`,
      sourceIds: existingBlock?.sourceIds ? [...existingBlock.sourceIds] : [],
      requirementIds: [],
    }
    entry.module = section.moduleName || entry.module
    entry.requirementIds.push(reqId)
    blockReqMap.set(targetBlockId, entry)
  }

  nextPrd.requirements = nextRequirements
  nextPrd.blocks = [...blockReqMap.values()]

  // Validate canonical PRD contract
  if (!nextPrd.title.trim()) issues.push('文档标题不能为空')
  if (!nextPrd.summary.trim()) issues.push('文档摘要不能为空')
  if (isV2) {
    try {
      validatePrdTemplate(nextPrd)
    } catch (caught) {
      if (caught instanceof PrdTemplateError) issues.push(caught.message)
      else issues.push(caught instanceof Error ? caught.message : '双模板结构校验未通过')
    }
  }

  return {
    prd: issues.length === 0 ? nextPrd : basePrd,
    synced: issues.length === 0,
    issues,
  }
}

/* ============================================================================
   PRD-Scoped Wrappers Delegating to Common shared/rich-doc.ts
   ============================================================================ */

export interface RichDocOutlineItem {
  id: string
  level: 1 | 2 | 3
  text: string
  requirementId?: string
  index: number
}

export function extractRichDocOutline(doc: PrdRichDocument): RichDocOutlineItem[] {
  return extractRichDocumentOutline(doc, {
    sectionNodeType: 'prdSection',
    sectionIdAttr: 'requirementId',
    headingSectionAttr: 'requirementId',
  }).map(({ sectionId, ...rest }) => ({
    ...rest,
    ...(sectionId ? { requirementId: sectionId } : {}),
  }))
}

export function countRichDocStats(doc: PrdRichDocument): {
  chars: number
  headings: number
  tables: number
  requirements: number
} {
  const stats = countRichDocumentStats(doc, { sectionNodeType: 'prdSection' })
  return {
    chars: stats.chars,
    headings: stats.headings,
    tables: stats.tables,
    requirements: stats.sections,
  }
}

export function richDocToMarkdown(doc: PrdRichDocument): string {
  return richDocumentToMarkdown(doc, {
    containerNodeTypes: ['prdSection'],
    renderCustomNode: node => node.type === 'uiDesignEmbed'
      ? `> [UI 设计工作室画板] ${String(node.attrs?.caption || node.attrs?.artboardId || '已关联画板')}`
      : undefined,
  })
}
