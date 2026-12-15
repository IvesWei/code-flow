import { richDocPlainText, type RichDocNode, type RichDocument } from '../../shared/rich-doc.js'

export interface RichDocDocxOptions {
  title?: string
  creator?: string
  containerNodeTypes?: readonly string[]
  resolveImage?: (src: string) => { data: Buffer; type: 'png' | 'jpg' } | undefined
  renderCustomNode?: (node: RichDocNode) => { text: string; color?: string; fill?: string } | undefined
}

export async function richDocToDocxBuffer(
  richDoc: RichDocument,
  options: RichDocDocxOptions = {},
): Promise<Buffer> {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, ImageRun, ShadingType, BorderStyle } = await import('docx')
  type DocChild = InstanceType<typeof Paragraph> | InstanceType<typeof Table>
  const children: DocChild[] = []
  const containerSet = new Set(options.containerNodeTypes ?? [])

  const runsFromInline = (nodes: readonly RichDocNode[] | undefined): InstanceType<typeof TextRun>[] => {
    if (!nodes?.length) return []
    const out: InstanceType<typeof TextRun>[] = []
    for (const node of nodes) {
      if (node.type === 'hardBreak') {
        out.push(new TextRun({ text: '', break: 1 }))
        continue
      }
      if (node.type !== 'text' || !node.text) continue
      const marks = node.marks ?? []
      const bold = marks.some(m => m.type === 'bold')
      const italics = marks.some(m => m.type === 'italic')
      const strike = marks.some(m => m.type === 'strike')
      const underline = marks.some(m => m.type === 'underline') ? {} : undefined
      const code = marks.some(m => m.type === 'code')
      const colorMark = marks.find(m => m.type === 'textStyle' && typeof m.attrs?.color === 'string')
      const rawColor = typeof colorMark?.attrs?.color === 'string' ? colorMark.attrs.color.replace(/^#/, '') : undefined
      const color = rawColor && /^[0-9a-f]{6}$/i.test(rawColor) ? rawColor.toUpperCase() : undefined
      const hasHighlight = marks.some(m => m.type === 'highlight')
      out.push(new TextRun({
        text: node.text,
        bold,
        italics,
        strike,
        ...(underline ? { underline } : {}),
        ...(code ? { font: 'Consolas', shading: { type: ShadingType.CLEAR, fill: 'F0F5F2' } } : {}),
        ...(color ? { color } : {}),
        ...(hasHighlight ? { highlight: 'yellow' as const } : {}),
      }))
    }
    return out
  }

  const visitNodes = (nodes: readonly RichDocNode[]) => {
    for (const node of nodes) {
      if (containerSet.has(node.type)) {
        if (node.content) visitNodes(node.content)
        continue
      }
      switch (node.type) {
        case 'heading': {
          const level = Number(node.attrs?.level) || 2
          const heading = level === 1 ? HeadingLevel.TITLE : level === 2 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2
          children.push(new Paragraph({ heading, children: runsFromInline(node.content), spacing: { before: level === 1 ? 0 : 200, after: 100 } }))
          break
        }
        case 'paragraph': {
          const runs = runsFromInline(node.content)
          children.push(new Paragraph({ children: runs.length ? runs : [new TextRun('')], spacing: { after: 90 } }))
          break
        }
        case 'callout':
        case 'blockquote': {
          const inner = (node.content ?? []).map(child => runsFromInline(child.content)).filter(r => r.length > 0)
          for (const runs of inner) {
            children.push(new Paragraph({
              children: runs,
              indent: { left: 260 },
              border: { left: { style: BorderStyle.SINGLE, size: 18, color: '286B4E', space: 10 } },
              shading: { type: ShadingType.CLEAR, fill: 'F4FAF6' },
              spacing: { after: 100 },
            }))
          }
          break
        }
        case 'bulletList':
          for (const li of node.content ?? []) {
            const runs = (li.content ?? []).flatMap(child => runsFromInline(child.content))
            children.push(new Paragraph({ bullet: { level: 0 }, children: runs.length ? runs : [new TextRun(richDocPlainText(li))], spacing: { after: 50 } }))
          }
          break
        case 'orderedList':
          (node.content ?? []).forEach((li, idx) => {
            const runs = (li.content ?? []).flatMap(child => runsFromInline(child.content))
            children.push(new Paragraph({ children: [new TextRun({ text: `${idx + 1}. `, bold: true }), ...(runs.length ? runs : [new TextRun(richDocPlainText(li))])], indent: { left: 240 }, spacing: { after: 50 } }))
          })
          break
        case 'taskList':
          for (const li of node.content ?? []) {
            const mark = li.attrs?.checked === true ? '☑ ' : '☐ '
            const runs = (li.content ?? []).flatMap(child => runsFromInline(child.content))
            children.push(new Paragraph({ children: [new TextRun(mark), ...(runs.length ? runs : [new TextRun(richDocPlainText(li))])], indent: { left: 240 }, spacing: { after: 50 } }))
          }
          break
        case 'codeBlock':
          children.push(new Paragraph({
            children: [new TextRun({ text: richDocPlainText(node), font: 'Consolas', size: 18 })],
            shading: { type: ShadingType.CLEAR, fill: 'F3F6F4' },
            spacing: { after: 100 },
          }))
          break
        case 'horizontalRule':
          children.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'D5E0D9' } }, spacing: { before: 100, after: 100 } }))
          break
        case 'table': {
          const rows = (node.content ?? []).filter(n => n.type === 'tableRow').map((tr, rIdx) => new TableRow({
            tableHeader: rIdx === 0,
            children: (tr.content ?? []).map(cell => new TableCell({
              ...(cell.type === 'tableHeader' || rIdx === 0 ? { shading: { type: ShadingType.CLEAR, fill: 'EFF6F2' } } : {}),
              children: (cell.content ?? []).map(p => new Paragraph({ children: runsFromInline(p.content) })),
            })),
          }))
          if (rows.length) {
            children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows }))
            children.push(new Paragraph({ children: [new TextRun('')], spacing: { after: 60 } }))
          }
          break
        }
        case 'image': {
          const src = typeof node.attrs?.src === 'string' ? node.attrs.src : ''
          let resolved = options.resolveImage?.(src)
          if (!resolved && /^data:image\/(png|jpeg|jpg);base64,/i.test(src)) {
            try {
              const data = Buffer.from(src.split(',')[1] ?? '', 'base64')
              if (data.length > 0) resolved = { data, type: /^data:image\/jpe?g/i.test(src) ? 'jpg' : 'png' }
            } catch {
              resolved = undefined
            }
          }
          if (resolved && resolved.data.length > 0) {
            children.push(new Paragraph({
              children: [new ImageRun({ data: resolved.data, type: resolved.type, transformation: { width: 540, height: 338 } })],
              spacing: { after: 100 },
            }))
          }
          break
        }
        default: {
          const custom = options.renderCustomNode?.(node)
          if (custom) {
            children.push(new Paragraph({
              children: [new TextRun({ text: custom.text, bold: true, color: custom.color ?? '286B4E' })],
              shading: { type: ShadingType.CLEAR, fill: custom.fill ?? 'EEF8F2' },
              spacing: { after: 100 },
            }))
          } else if (node.content?.length) {
            visitNodes(node.content)
          }
          break
        }
      }
    }
  }

  visitNodes(richDoc.content)
  const docTitle = options.title || '在线文档'
  return Packer.toBuffer(new Document({
    creator: options.creator ?? 'Code/Flow',
    title: docTitle,
    styles: { default: { document: { run: { font: 'Microsoft YaHei', size: 21, color: '182321' }, paragraph: { spacing: { line: 320 } } } } },
    sections: [{ children: children.length ? children : [new Paragraph(docTitle)] }],
  }))
}
