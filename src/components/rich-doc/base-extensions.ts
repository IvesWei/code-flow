import { Mark, mergeAttributes, Node, type AnyExtension } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import { Color, TextStyle } from '@tiptap/extension-text-style'
import Highlight from '@tiptap/extension-highlight'
import TextAlign from '@tiptap/extension-text-align'
import Image from '@tiptap/extension-image'
import { Placeholder } from '@tiptap/extensions'

/* 1. DingTalk-style Callout Block */
export const CalloutNode = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  draggable: true,

  addAttributes() {
    return {
      tone: {
        default: 'info',
        parseHTML: el => el.getAttribute('data-callout-tone') || 'info',
        renderHTML: attrs => ({ 'data-callout-tone': String(attrs.tone || 'info') }),
      },
      prdRole: {
        default: null,
        parseHTML: el => el.getAttribute('data-prd-role'),
        renderHTML: attrs => attrs.prdRole ? { 'data-prd-role': String(attrs.prdRole) } : {},
      },
    }
  },

  parseHTML() {
    return [{ tag: 'div[data-callout]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes({ 'data-callout': 'true', class: 'prd-rt-callout' }, HTMLAttributes), 0]
  },
})

/* 2. Inline Text-Selection Comment Highlight Mark */
export const CommentMark = Mark.create({
  name: 'comment',
  inclusive: false,
  spanning: true,

  addAttributes() {
    return {
      commentId: {
        default: null,
        parseHTML: el => el.getAttribute('data-comment-id'),
        renderHTML: attrs => attrs.commentId ? { 'data-comment-id': String(attrs.commentId) } : {},
      },
      resolved: {
        default: false,
        parseHTML: el => el.getAttribute('data-comment-resolved') === 'true',
        renderHTML: attrs => attrs.resolved ? { 'data-comment-resolved': 'true' } : {},
      },
    }
  },

  parseHTML() {
    return [{ tag: 'mark[data-comment-id]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['mark', mergeAttributes({ class: 'prd-rt-comment-mark' }, HTMLAttributes), 0]
  },
})

export interface BaseRichDocExtensionOptions {
  /** Override built-in heading, paragraph, bulletList or table nodes when a domain adds semantic attributes */
  overrideHeading?: AnyExtension
  overrideParagraph?: AnyExtension
  overrideBulletList?: AnyExtension
  overrideTable?: AnyExtension
  extraExtensions?: AnyExtension[]
  placeholder?: string
}

export function createBaseRichDocExtensions(options: BaseRichDocExtensionOptions = {}): AnyExtension[] {
  const placeholderText = options.placeholder ?? '输入正文，按 Enter 换行，或输入 / 插入标题、列表、表格、高亮块…'
  return [
    StarterKit.configure({
      heading: options.overrideHeading ? false : { levels: [1, 2, 3] },
      paragraph: options.overrideParagraph ? false : {},
      bulletList: options.overrideBulletList ? false : {},
      link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' } },
      underline: {},
    }),
    CalloutNode,
    CommentMark,
    ...(options.overrideHeading ? [options.overrideHeading] : []),
    ...(options.overrideParagraph ? [options.overrideParagraph] : []),
    ...(options.overrideBulletList ? [options.overrideBulletList] : []),
    options.overrideTable ?? Table.configure({ resizable: true, HTMLAttributes: { class: 'prd-rt-table' } }),
    TableRow,
    TableHeader,
    TableCell,
    TaskList,
    TaskItem.configure({ nested: true }),
    TextStyle,
    Color,
    Highlight.configure({ multicolor: true }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    Image.configure({ inline: false, allowBase64: true, HTMLAttributes: { class: 'prd-rt-image' } }),
    Placeholder.configure({
      placeholder: ({ node }) => node.type.name === 'heading' ? '输入标题…' : placeholderText,
    }),
    ...(options.extraExtensions ?? []),
  ]
}
