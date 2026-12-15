import type * as React from 'react'
import {
  CheckSquare,
  Code2,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  List,
  ListOrdered,
  MessageSquareQuote,
  Minus,
  Sparkles,
  Table2,
  Type,
} from 'lucide-react'
import type { Editor } from '@tiptap/react'

export interface SlashCommandContext {
  triggerImageUpload: () => void
  getCurrentSectionId: () => string | undefined
}

export interface SlashCommandItem {
  id: string
  group: string
  title: string
  description: string
  keywords: string[]
  icon: React.ComponentType<{ size?: number; 'aria-hidden'?: boolean }>
  run: (editor: Editor, ctx: SlashCommandContext) => void
}

export const BASE_SLASH_COMMANDS: SlashCommandItem[] = [
  {
    id: 'paragraph',
    group: '基础块',
    title: '正文段落',
    description: '普通文本段落',
    keywords: ['text', 'p', 'paragraph', '正文', '段落'],
    icon: Type,
    run: editor => { editor.chain().focus().setParagraph().run() },
  },
  {
    id: 'h1',
    group: '基础块',
    title: '一级标题 (H1)',
    description: '文档主标题',
    keywords: ['h1', 'heading', 'title', '标题', '一级'],
    icon: Heading1,
    run: editor => { editor.chain().focus().toggleHeading({ level: 1 }).run() },
  },
  {
    id: 'h2',
    group: '基础块',
    title: '二级标题 (H2)',
    description: '模块或大章节标题',
    keywords: ['h2', 'heading', 'module', '模块', '二级'],
    icon: Heading2,
    run: editor => { editor.chain().focus().toggleHeading({ level: 2 }).run() },
  },
  {
    id: 'h3',
    group: '基础块',
    title: '三级标题 (H3)',
    description: '子章节标题',
    keywords: ['h3', 'heading', 'section', '三级', '小节'],
    icon: Heading3,
    run: editor => { editor.chain().focus().toggleHeading({ level: 3 }).run() },
  },
  {
    id: 'bullet',
    group: '基础块',
    title: '无序列表',
    description: '项目符号要点列表',
    keywords: ['ul', 'bullet', 'list', '无序', '列表'],
    icon: List,
    run: editor => { editor.chain().focus().toggleBulletList().run() },
  },
  {
    id: 'ordered',
    group: '基础块',
    title: '有序列表',
    description: '编号步骤列表',
    keywords: ['ol', 'ordered', 'number', '有序', '编号'],
    icon: ListOrdered,
    run: editor => { editor.chain().focus().toggleOrderedList().run() },
  },
  {
    id: 'task',
    group: '基础块',
    title: '待办勾选清单',
    description: '可勾选的任务列表',
    keywords: ['todo', 'task', 'check', '待办', '任务', '勾选'],
    icon: CheckSquare,
    run: editor => { editor.chain().focus().toggleTaskList().run() },
  },
  {
    id: 'callout',
    group: '基础块',
    title: '高亮提示块',
    description: '钉钉文档式重点摘要框',
    keywords: ['callout', 'info', 'alert', '高亮', '提示', '摘要'],
    icon: Sparkles,
    run: editor => {
      editor.chain().focus().insertContent({
        type: 'callout',
        attrs: { tone: 'info' },
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '在此输入重点提示或背景说明…' }] }],
      }).run()
    },
  },
  {
    id: 'quote',
    group: '基础块',
    title: '引用块',
    description: '引用依据或原文摘录',
    keywords: ['quote', 'blockquote', '引用'],
    icon: MessageSquareQuote,
    run: editor => { editor.chain().focus().toggleBlockquote().run() },
  },
  {
    id: 'table',
    group: '基础块',
    title: '自由表格 (3×3)',
    description: '可调列宽、合并单元格的文档表格',
    keywords: ['table', 'grid', '表格'],
    icon: Table2,
    run: editor => { editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  },
  {
    id: 'code',
    group: '基础块',
    title: '代码块',
    description: '接口报文、SQL 或配置示例',
    keywords: ['code', 'json', 'sql', '代码'],
    icon: Code2,
    run: editor => { editor.chain().focus().toggleCodeBlock().run() },
  },
  {
    id: 'hr',
    group: '基础块',
    title: '分割线',
    description: '分隔不同章节内容',
    keywords: ['hr', 'divider', 'line', '分割线'],
    icon: Minus,
    run: editor => { editor.chain().focus().setHorizontalRule().run() },
  },
  {
    id: 'image',
    group: '媒体与嵌入',
    title: '插入图片',
    description: '上传本地截图或流程图到正文',
    keywords: ['image', 'img', 'pic', '图片', '截图'],
    icon: ImageIcon,
    run: (_editor, ctx) => { ctx.triggerImageUpload() },
  },
]

export function filterSlashCommands(commands: readonly SlashCommandItem[], query: string): SlashCommandItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...commands]
  return commands.filter(item =>
    item.title.toLowerCase().includes(q)
    || item.description.toLowerCase().includes(q)
    || item.keywords.some(k => k.toLowerCase().includes(q)),
  )
}
