import * as React from 'react'
import { mergeAttributes, Node } from '@tiptap/core'
import Heading from '@tiptap/extension-heading'
import Paragraph from '@tiptap/extension-paragraph'
import BulletList from '@tiptap/extension-bullet-list'
import { Table } from '@tiptap/extension-table'
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { Layers, Trash2 } from 'lucide-react'
import type { RequirementUiDesignPreviewItem } from '../../../../shared/requirements'
import { EmbeddedUiDesignCard } from '../EmbeddedUiDesignCard'

export interface UiEmbedContextValue {
  previews: RequirementUiDesignPreviewItem[]
  readOnly: boolean
  busy: boolean
  onSyncLatestSnapshot?: (linkId: string, latestSnapshotId: string) => void
  onRemoveLink?: (linkId: string) => void
  onOpenStudio?: (href: string) => void
}

export const UiEmbedContext = React.createContext<UiEmbedContextValue>({
  previews: [],
  readOnly: true,
  busy: false,
})

export interface PrdSectionContextValue {
  selectedId: string
  renderVersion?: string
  renderSectionActions?: (requirementId: string) => React.ReactNode
  renderSectionFooter?: (requirementId: string) => React.ReactNode
}

export const PrdSectionContext = React.createContext<PrdSectionContextValue>({
  selectedId: '',
})

/* 1. Transparent Semantic PRD Feature Section Container with Scoped Contextual Actions */
function PrdSectionNodeView({ node }: NodeViewProps) {
  const ctx = React.useContext(PrdSectionContext)
  const reqId = typeof node.attrs.requirementId === 'string' ? node.attrs.requirementId : ''
  const blockId = typeof node.attrs.blockId === 'string' ? node.attrs.blockId : ''
  const isSelected = Boolean(reqId && ctx.selectedId === reqId)
  const actions = reqId ? ctx.renderSectionActions?.(reqId) : null
  const footer = reqId ? ctx.renderSectionFooter?.(reqId) : null

  return React.createElement(
    NodeViewWrapper,
    {
      as: 'section',
      className: `prd-rt-section${isSelected ? ' is-selected' : ''}`,
      id: reqId || undefined,
      'data-prd-requirement': reqId || undefined,
      'data-prd-page': blockId || undefined,
      'data-selected': isSelected ? 'true' : 'false',
      tabIndex: -1,
    },
    actions
      ? React.createElement(
        'div',
        { className: 'prd-rt-section-actions', contentEditable: false },
        actions,
      )
      : null,
    React.createElement(NodeViewContent, { className: 'prd-rt-section-content' }),
    footer
      ? React.createElement(
        'div',
        { className: 'prd-rt-section-footer', contentEditable: false },
        footer,
      )
      : null,
  )
}

export const PrdSectionNode = Node.create({
  name: 'prdSection',
  group: 'block',
  content: 'block+',
  defining: false,
  isolating: false,
  draggable: true,

  addAttributes() {
    return {
      requirementId: {
        default: null,
        parseHTML: el => el.getAttribute('data-prd-requirement'),
        renderHTML: attrs => attrs.requirementId ? { 'data-prd-requirement': String(attrs.requirementId), id: String(attrs.requirementId) } : {},
      },
      blockId: {
        default: null,
        parseHTML: el => el.getAttribute('data-prd-page'),
        renderHTML: attrs => attrs.blockId ? { 'data-prd-page': String(attrs.blockId) } : {},
      },
    }
  },

  parseHTML() {
    return [{ tag: 'section[data-prd-requirement]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['section', mergeAttributes({ class: 'prd-rt-section', tabindex: '-1' }, HTMLAttributes), 0]
  },

  addNodeView() {
    return ReactNodeViewRenderer(PrdSectionNodeView)
  },
})

/* 2. Live Embedded UI Design Studio Artboard NodeView */
function UiDesignEmbedNodeView({ node, deleteNode }: NodeViewProps) {
  const ctx = React.useContext(UiEmbedContext)
  const linkId = String(node.attrs.linkId ?? '')
  const documentId = String(node.attrs.documentId ?? '')
  const artboardId = String(node.attrs.artboardId ?? '')
  const caption = String(node.attrs.caption ?? '')

  const preview = ctx.previews.find(item =>
    (linkId && item.link.id === linkId)
    || (documentId && artboardId && item.link.documentId === documentId && item.link.artboardId === artboardId),
  )

  return React.createElement(
    NodeViewWrapper,
    { className: 'prd-rt-ui-embed-wrapper', contentEditable: false },
    preview
      ? React.createElement(EmbeddedUiDesignCard, {
        item: preview,
        highlighted: false,
        busy: ctx.busy,
        onSyncLatestSnapshot: !ctx.readOnly ? ctx.onSyncLatestSnapshot : undefined,
        onRemoveLink: !ctx.readOnly
          ? (id: string) => {
            ctx.onRemoveLink?.(id)
            deleteNode()
          }
          : undefined,
        onOpenStudio: ctx.onOpenStudio,
      })
      : React.createElement(
        'div',
        { className: 'prd-rt-ui-embed-placeholder' },
        React.createElement(Layers, { size: 16, 'aria-hidden': true }),
        React.createElement(
          'div',
          { className: 'prd-rt-ui-embed-meta' },
          React.createElement('strong', null, caption || 'UI 设计工作室画板'),
          React.createElement('small', null, documentId ? `设计稿 ${documentId.slice(0, 8)} · 画板 ${artboardId}` : '未关联画板'),
        ),
        documentId && ctx.onOpenStudio
          ? React.createElement(
            'button',
            {
              type: 'button',
              className: 'prd-mini-action',
              onClick: () => ctx.onOpenStudio?.(`/ui-design/${encodeURIComponent(documentId)}${artboardId ? `?artboard=${encodeURIComponent(artboardId)}` : ''}`),
            },
            '打开画板',
          )
          : null,
        !ctx.readOnly
          ? React.createElement(
            'button',
            {
              type: 'button',
              className: 'prd-doc-ghost-btn is-danger',
              'aria-label': '移除画板嵌入块',
              onClick: () => deleteNode(),
            },
            React.createElement(Trash2, { size: 13, 'aria-hidden': true }),
          )
          : null,
      ),
  )
}

export const UiDesignEmbedNode = Node.create({
  name: 'uiDesignEmbed',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      linkId: { default: '' },
      requirementId: { default: '' },
      documentId: { default: '' },
      artboardId: { default: '' },
      caption: { default: '' },
    }
  },

  parseHTML() {
    return [{ tag: 'div[data-ui-design-embed]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes({ 'data-ui-design-embed': 'true' }, HTMLAttributes)]
  },

  addNodeView() {
    return ReactNodeViewRenderer(UiDesignEmbedNodeView)
  },
})

/* 5. Semantic-Attribute Preserving Standard Nodes (Zero Editing Friction) */
export const PrdHeading = Heading.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      prdRole: { default: null, parseHTML: el => el.getAttribute('data-prd-role'), renderHTML: attrs => attrs.prdRole ? { 'data-prd-role': String(attrs.prdRole) } : {} },
      moduleName: { default: null, parseHTML: el => el.getAttribute('data-prd-module'), renderHTML: attrs => attrs.moduleName ? { 'data-prd-module': String(attrs.moduleName), tabindex: '-1' } : {} },
      moduleCode: { default: null, parseHTML: el => el.getAttribute('data-module-code'), renderHTML: attrs => attrs.moduleCode ? { 'data-module-code': String(attrs.moduleCode) } : {} },
      featureCode: { default: null, parseHTML: el => el.getAttribute('data-feature-code'), renderHTML: attrs => attrs.featureCode ? { 'data-feature-code': String(attrs.featureCode) } : {} },
      requirementId: { default: null, parseHTML: el => el.getAttribute('data-heading-req'), renderHTML: attrs => attrs.requirementId ? { 'data-heading-req': String(attrs.requirementId) } : {} },
      blockId: { default: null, parseHTML: el => el.getAttribute('data-heading-block'), renderHTML: attrs => attrs.blockId ? { 'data-heading-block': String(attrs.blockId) } : {} },
    }
  },
})

export const PrdParagraph = Paragraph.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      prdRole: { default: null, parseHTML: el => el.getAttribute('data-prd-role'), renderHTML: attrs => attrs.prdRole ? { 'data-prd-role': String(attrs.prdRole) } : {} },
      specKind: { default: null, parseHTML: el => el.getAttribute('data-spec-kind'), renderHTML: attrs => attrs.specKind ? { 'data-spec-kind': String(attrs.specKind) } : {} },
      requirementId: { default: null, parseHTML: el => el.getAttribute('data-p-req'), renderHTML: attrs => attrs.requirementId ? { 'data-p-req': String(attrs.requirementId) } : {} },
      blockId: { default: null, parseHTML: el => el.getAttribute('data-p-block'), renderHTML: attrs => attrs.blockId ? { 'data-p-block': String(attrs.blockId) } : {} },
    }
  },
})

export const PrdBulletList = BulletList.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      prdRole: { default: null, parseHTML: el => el.getAttribute('data-prd-role'), renderHTML: attrs => attrs.prdRole ? { 'data-prd-role': String(attrs.prdRole) } : {} },
      requirementId: { default: null, parseHTML: el => el.getAttribute('data-list-req'), renderHTML: attrs => attrs.requirementId ? { 'data-list-req': String(attrs.requirementId) } : {} },
    }
  },
})

export const PrdTable = Table.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      specKind: { default: null, parseHTML: el => el.getAttribute('data-spec-kind'), renderHTML: attrs => attrs.specKind ? { 'data-spec-kind': String(attrs.specKind) } : {} },
      requirementId: { default: null, parseHTML: el => el.getAttribute('data-table-req'), renderHTML: attrs => attrs.requirementId ? { 'data-table-req': String(attrs.requirementId) } : {} },
    }
  },
})
