import type { PrdRequirement, RequirementProject, RequirementRevision } from '../../shared/requirements.js'
import type { UiArtboard, UiDesignNode } from '../../shared/ui-design.js'
import { prdTextItems } from '../../shared/prd-sections.js'
import { UI_MAX_ARTBOARDS, validateArtboards } from './validation.js'

interface LogicalPage {
  title: string
  moduleName: string
  summary: string
  states: string[]
  requirements: PrdRequirement[]
}

function sanitizeId(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
  return cleaned && /^[A-Za-z0-9]/.test(cleaned) ? cleaned : fallback
}

function truncateText(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function collectLogicalPages(project: RequirementProject, revision: RequirementRevision): LogicalPage[] {
  const reqById = new Map(revision.prd.requirements.map(req => [req.id, req]))
  const pages: LogicalPage[] = []

  if (revision.prototypes?.length) {
    for (const proto of revision.prototypes) {
      const reqIds = [...new Set(proto.states.flatMap(state => state.requirementIds))]
      const reqs = reqIds.map(id => reqById.get(id)).filter((item): item is PrdRequirement => Boolean(item))
      const firstBlock = revision.prd.blocks.find(block => block.requirementIds.some(id => reqIds.includes(id)))
      pages.push({
        title: proto.title,
        moduleName: firstBlock?.module || revision.prd.title || project.title,
        summary: firstBlock?.content || reqs[0]?.capability || reqs[0]?.scenario || revision.prd.summary,
        states: proto.states.map(state => state.name).filter(Boolean).slice(0, 6),
        requirements: reqs.length ? reqs : revision.prd.requirements.slice(0, 3),
      })
    }
  } else if (revision.screens.length) {
    const byTitle = new Map<string, { states: string[]; reqIds: Set<string> }>()
    for (const screen of revision.screens) {
      const entry = byTitle.get(screen.title) ?? { states: [], reqIds: new Set<string>() }
      if (screen.state && !entry.states.includes(screen.state)) entry.states.push(screen.state)
      screen.requirementIds.forEach(id => entry.reqIds.add(id))
      byTitle.set(screen.title, entry)
    }
    for (const [title, entry] of byTitle) {
      const reqs = [...entry.reqIds].map(id => reqById.get(id)).filter((item): item is PrdRequirement => Boolean(item))
      const firstBlock = revision.prd.blocks.find(block => block.requirementIds.some(id => entry.reqIds.has(id)))
      pages.push({
        title,
        moduleName: firstBlock?.module || revision.prd.title || project.title,
        summary: firstBlock?.content || revision.prd.summary,
        states: entry.states.slice(0, 6),
        requirements: reqs.length ? reqs : revision.prd.requirements.slice(0, 3),
      })
    }
  } else {
    for (const block of revision.prd.blocks) {
      const reqs = block.requirementIds
        .map(id => reqById.get(id))
        .filter((item): item is PrdRequirement => Boolean(item) && !item!.nonVisualReason)
      if (!reqs.length) continue
      pages.push({
        title: block.title,
        moduleName: block.module || revision.prd.title || project.title,
        summary: block.content || revision.prd.summary,
        states: ['默认视图', '编辑/提交态'],
        requirements: reqs,
      })
    }
  }

  if (!pages.length) {
    pages.push({
      title: revision.prd.title || project.title,
      moduleName: revision.prd.blocks[0]?.module || '核心业务',
      summary: revision.prd.summary || project.description,
      states: ['主视图'],
      requirements: revision.prd.requirements.slice(0, 4),
    })
  }

  return pages.slice(0, Math.min(8, UI_MAX_ARTBOARDS))
}

function buildRequirementCard(req: PrdRequirement, boardIndex: number, cardIndex: number): UiDesignNode {
  const prefix = `b${boardIndex}-r${cardIndex}`
  const cardChildren: UiDesignNode[] = [
    {
      id: `${prefix}-head`,
      type: 'frame',
      name: '功能标题栏',
      layout: { direction: 'horizontal', gap: 10, alignItems: 'center', justifyContent: 'between' },
      style: { width: 'fill', height: 'hug' },
      children: [
        {
          id: `${prefix}-title`,
          type: 'text',
          name: '功能名称',
          text: truncateText(req.title, 64),
          style: { fontSizeToken: 'lg', fontWeight: 700, textToken: 'ink' },
        },
        ...(req.scenario ? [{
          id: `${prefix}-scenario`,
          type: 'text' as const,
          name: '场景标签',
          text: truncateText(req.scenario, 48),
          style: { fontSizeToken: 'xs' as const, textToken: 'muted' as const },
        }] : []),
      ],
    },
  ]

  const summaryItems = prdTextItems(req.description).slice(0, 3)
  if (summaryItems.length) {
    cardChildren.push({
      id: `${prefix}-desc`,
      type: 'text',
      name: '核心行为说明',
      text: summaryItems.map(line => `• ${truncateText(line, 110)}`).join('\n'),
      style: { width: 'fill', fontSizeToken: 'sm', textToken: 'muted' },
    })
  }

  const fields = (req.fields ?? []).slice(0, 6)
  if (fields.length) {
    cardChildren.push({
      id: `${prefix}-fields`,
      type: 'frame',
      name: '表单字段区',
      layout: { direction: 'horizontal', gap: 8, wrap: true },
      style: { width: 'fill', height: 'hug' },
      children: fields.map((field, fIdx) => {
        const meta = req.specification?.fields[fIdx]
        const badge = meta?.required === '是' ? ' *' : ''
        const hint = meta?.type ? ` (${meta.type})` : ''
        return {
          id: `${prefix}-f-${fIdx}`,
          type: 'frame',
          name: truncateText(field.name, 40),
          layout: { direction: 'vertical', gap: 3, padding: { top: 8, right: 10, bottom: 8, left: 10 } },
          style: {
            width: 240,
            height: 'hug',
            backgroundToken: 'background',
            borderToken: 'border',
            borderWidth: 1,
            radiusToken: 'sm',
          },
          children: [
            {
              id: `${prefix}-fn-${fIdx}`,
              type: 'text',
              name: '字段标题',
              text: truncateText(`${field.name}${badge}${hint}`, 48),
              style: { fontSizeToken: 'xs', fontWeight: 600, textToken: 'ink' },
            },
            {
              id: `${prefix}-fv-${fIdx}`,
              type: 'text',
              name: '字段说明',
              text: truncateText(field.description || (meta?.options.length ? meta.options.slice(0, 3).join(' / ') : '输入或选择'), 54),
              style: { fontSizeToken: 'xs', textToken: 'muted' },
            },
          ],
        }
      }),
    })
  }

  const transitions = (req.specification?.transitions ?? []).slice(0, 3)
  if (transitions.length) {
    cardChildren.push({
      id: `${prefix}-tr`,
      type: 'text',
      name: '状态流转摘要',
      text: `状态流转：${transitions.map(t => `${t.from} → ${t.to}`).join(' ｜ ')}`,
      style: { width: 'fill', fontSizeToken: 'xs', textToken: 'primary' },
    })
  }

  return {
    id: `${prefix}-card`,
    type: 'frame',
    name: truncateText(req.title, 60),
    layout: { direction: 'vertical', gap: 10, padding: { top: 14, right: 16, bottom: 14, left: 16 } },
    style: {
      width: 'fill',
      height: 'hug',
      backgroundToken: 'surface',
      borderToken: 'border',
      borderWidth: 1,
      radiusToken: 'md',
    },
    children: cardChildren,
  }
}

export function buildArtboardsFromRequirementRevision(
  project: RequirementProject,
  revision: RequirementRevision,
): { artboards: UiArtboard[]; artboardByRequirement: Record<string, string> } {
  const pages = collectLogicalPages(project, revision)
  const artboardByRequirement: Record<string, string> = {}

  const rawArtboards: UiArtboard[] = pages.map((page, index) => {
    const col = index % 2
    const row = Math.floor(index / 2)
    const boardId = sanitizeId(`req-board-${index + 1}`, `board-${index + 1}`)
    for (const req of page.requirements) {
      if (!artboardByRequirement[req.id]) artboardByRequirement[req.id] = boardId
    }

    const children: UiDesignNode[] = [
      {
        id: `b${index}-topbar`,
        type: 'frame',
        name: '页面顶栏',
        layout: { direction: 'horizontal', gap: 12, alignItems: 'center', justifyContent: 'between', padding: { top: 14, right: 18, bottom: 14, left: 18 } },
        style: { width: 'fill', height: 'hug', backgroundToken: 'surface', borderToken: 'border', borderWidth: 1, radiusToken: 'md' },
        children: [
          {
            id: `b${index}-titles`,
            type: 'frame',
            name: '页面标题组',
            layout: { direction: 'vertical', gap: 4 },
            style: { width: 'fill', height: 'hug' },
            children: [
              {
                id: `b${index}-module`,
                type: 'text',
                name: '模块路径',
                text: truncateText(page.moduleName, 60),
                style: { fontSizeToken: 'xs', fontWeight: 600, textToken: 'primary' },
              },
              {
                id: `b${index}-heading`,
                type: 'text',
                name: '页面主标题',
                text: truncateText(page.title, 72),
                style: { fontSizeToken: 'xl', fontWeight: 700, textToken: 'ink' },
              },
            ],
          },
          {
            id: `b${index}-cta`,
            type: 'frame',
            name: '主操作按钮',
            layout: { direction: 'horizontal', gap: 6, alignItems: 'center', justifyContent: 'center', padding: { top: 8, right: 16, bottom: 8, left: 16 } },
            style: { width: 'hug', height: 36, backgroundToken: 'primary', radiusToken: 'md' },
            children: [
              {
                id: `b${index}-cta-txt`,
                type: 'text',
                name: '按钮文字',
                text: truncateText(page.requirements[0]?.title ?? '提交保存', 16),
                style: { fontSizeToken: 'sm', fontWeight: 600, textColor: '#ffffff' },
              },
            ],
          },
        ],
      },
    ]

    if (page.states.length > 0) {
      children.push({
        id: `b${index}-states`,
        type: 'frame',
        name: '页面状态视图切换条',
        layout: { direction: 'horizontal', gap: 8, wrap: true, padding: { top: 8, right: 12, bottom: 8, left: 12 } },
        style: { width: 'fill', height: 'hug', backgroundToken: 'surfaceSubtle', borderToken: 'border', borderWidth: 1, radiusToken: 'md' },
        children: page.states.map((stateName, sIdx) => ({
          id: `b${index}-st-${sIdx}`,
          type: 'frame',
          name: `状态：${truncateText(stateName, 36)}`,
          layout: { direction: 'horizontal', gap: 4, alignItems: 'center', padding: { top: 5, right: 12, bottom: 5, left: 12 } },
          style: {
            width: 'hug',
            height: 'hug',
            backgroundToken: sIdx === 0 ? 'surface' : 'surfaceSubtle',
            borderToken: sIdx === 0 ? 'primary' : 'border',
            borderWidth: 1,
            radiusToken: 'pill',
          },
          children: [
            {
              id: `b${index}-st-txt-${sIdx}`,
              type: 'text',
              name: '状态标签',
              text: truncateText(stateName, 30),
              style: { fontSizeToken: 'xs', fontWeight: sIdx === 0 ? 600 : 400, textToken: sIdx === 0 ? 'primary' : 'muted' },
            },
          ],
        })),
      })
    }

    const featuredReqs = page.requirements.slice(0, 4)
    children.push({
      id: `b${index}-body`,
      type: 'frame',
      name: '核心业务内容区',
      layout: { direction: 'vertical', gap: 12 },
      style: { width: 'fill', height: 'hug' },
      children: featuredReqs.map((req, rIdx) => buildRequirementCard(req, index, rIdx)),
    })

    return {
      id: boardId,
      name: truncateText(page.title, 80),
      description: truncateText(page.summary || revision.prd.summary, 240),
      x: 80 + col * 1280,
      y: 80 + row * 920,
      width: 1200,
      height: 820,
      devicePreset: 'desktop',
      backgroundToken: 'background',
      layout: { direction: 'vertical', gap: 14, padding: { top: 20, right: 20, bottom: 20, left: 20 } },
      children,
    }
  })

  const validated = validateArtboards(rawArtboards)
  if (validated.length > 0) {
    for (const req of revision.prd.requirements) {
      if (!artboardByRequirement[req.id]) artboardByRequirement[req.id] = validated[0].id
    }
  }
  return { artboards: validated, artboardByRequirement }
}
