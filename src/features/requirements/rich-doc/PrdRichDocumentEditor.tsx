import * as React from 'react'
import {
  AlertTriangle,
  CheckSquare,
  FilePlus2,
  GitBranch,
  Layers,
  Loader2,
  Lock,
  ShieldCheck,
  Sparkles,
  Table2,
  Wand2,
} from 'lucide-react'
import type {
  PrdRequirement,
  PrdRichDocument,
  RequirementDocComment,
  RequirementInlineAiAction,
  RequirementInlineAiOutput,
  RequirementRevision,
  RequirementUiDesignPreviewItem,
  StructuredPrd,
} from '../../../../shared/requirements'
import type { PrdEdition } from '../../../../shared/prd-template'
import { buildRequirementSectionNodes, prdToRichDoc } from '../../../../shared/prd-rich-doc'
import type { BaseRichDocExtensionOptions } from '../../../components/rich-doc/base-extensions'
import { RichDocumentEditor } from '../../../components/rich-doc/RichDocumentEditor'
import type { SlashCommandItem } from '../../../components/rich-doc/slash-commands'
import {
  PrdBulletList,
  PrdHeading,
  PrdParagraph,
  PrdSectionContext,
  PrdSectionNode,
  PrdTable,
  UiDesignEmbedNode,
  UiEmbedContext,
} from './extensions'

interface PrdRichDocumentEditorProps {
  prd: StructuredPrd
  revision?: RequirementRevision
  projectId?: string
  readOnly: boolean
  busy: boolean
  focusedWide: boolean
  edition?: PrdEdition
  density?: 'full' | 'compact'
  reviewMode?: boolean
  selectedId: string
  comments: RequirementDocComment[]
  uiPreviews: RequirementUiDesignPreviewItem[]
  onToggleWide?: (wide: boolean) => void
  onSelectRequirement?: (requirementId: string) => void
  onReadRequirement?: (requirementId: string) => void
  onReady?: () => void
  onSaveRichDoc?: (doc: PrdRichDocument, editMode: 'in-place' | 'new-revision', options?: { silent?: boolean }) => Promise<void>
  onInlineAiRewrite?: (payload: {
    action: RequirementInlineAiAction
    selectedText: string
    instruction: string
    surroundingContext?: string
    requirementId?: string
  }) => Promise<RequirementInlineAiOutput>
  onAlignPrd?: () => Promise<void>
  onAddInlineComment?: (payload: {
    quote: string
    body: string
    requirementId?: string
    label: string
  }) => Promise<string | undefined>
  onOpenCommentThread?: (commentId: string, requirementId?: string) => void
  onOpenRefine?: (requirement: PrdRequirement) => void
  onOpenBindUi?: (requirement: PrdRequirement) => void
  onSyncUiSnapshot?: (linkId: string, latestSnapshotId: string) => void
  onRemoveUiLink?: (linkId: string) => void
  onOpenUiStudio?: (href: string) => void
  onExportRichDoc?: (format: 'docx' | 'md') => void
  renderSectionActions?: (requirementId: string) => React.ReactNode
  renderSectionFooter?: (requirementId: string) => React.ReactNode
  sectionRenderKey?: string
}

function makeSpecTableJson(kind: 'fields' | 'transitions' | 'rules' | 'exceptions' | 'permissions' | 'criteria', reqId?: string) {
  const specs = {
    fields: {
      heading: '字段规格：',
      headers: ['编号', '字段名称', '业务说明', '类型', '必填', '变更', '来源', '枚举选项'],
      sample: ['FLD-01', '新字段', '填写字段业务说明', '字符串', '是', '新增', '用户输入', ''],
    },
    transitions: {
      heading: '状态流转：',
      headers: ['编号', '原状态', '目标状态', '触发事件', '前置条件', '触发角色', '副作用'],
      sample: ['TR-01', '草稿', '已提交', '点击提交', '必填字段完整', '操作员', '记录提交时间'],
    },
    rules: {
      heading: '业务规则与生成逻辑：',
      headers: ['编号', '规则类型', '业务规则说明', '实现要求', '校验层级', '适用范围'],
      sample: ['BR-01', '校验规则', '核心业务校验说明', '前后端一致校验输入合法性', '双端', '当前功能'],
    },
    exceptions: {
      heading: '异常场景与边界条件：',
      headers: ['编号', '异常触发条件', '系统处理结果', '数据影响'],
      sample: ['EX-01', '网络超时或参数非法', '展示明确中文提示并保留输入', '只读保留'],
    },
    permissions: {
      heading: '权限：',
      headers: ['编号', '角色', '操作项', '可用性', '数据范围'],
      sample: ['RM-01', '业务操作员', '执行当前操作', '可用', '本租户数据'],
    },
    criteria: {
      heading: '验收标准：',
      headers: ['编号', 'Given (前置条件)', 'When (操作)', 'Then (预期结果)', '具体数值示例', '关联编号'],
      sample: ['AC-01', '用户处于目标页面', '提交合法请求', '系统处理成功并反馈', '耗时 <= 2 秒，返回 1 条记录', 'FR-01'],
    },
  }[kind]

  const makeRow = (cells: string[], header: boolean) => ({
    type: 'tableRow',
    content: cells.map(text => ({
      type: header ? 'tableHeader' : 'tableCell',
      content: [{ type: 'paragraph', ...(text ? { content: [{ type: 'text', text }] } : {}) }],
    })),
  })

  return [
    {
      type: 'paragraph',
      attrs: { prdRole: 'spec-heading', specKind: kind, ...(reqId ? { requirementId: reqId } : {}) },
      content: [{ type: 'text', text: specs.heading, marks: [{ type: 'bold' }] }],
    },
    {
      type: 'table',
      attrs: { specKind: kind, ...(reqId ? { requirementId: reqId } : {}) },
      content: [makeRow(specs.headers, true), makeRow(specs.sample, false)],
    },
  ]
}

function isEmptyFieldsTable(node: PrdRichDocument['content'][number] | undefined): boolean {
  if (!node || node.type !== 'table' || node.attrs?.specKind !== 'fields') return false
  return (node.content?.length ?? 0) <= 1
}

function normalizeLegacyRichDoc(doc: PrdRichDocument): PrdRichDocument {
  const cleanChildren = (nodes: PrdRichDocument['content']): PrdRichDocument['content'] => {
    const out: PrdRichDocument['content'] = []
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      if (node.type === 'paragraph' && node.attrs?.specKind === 'fields' && isEmptyFieldsTable(nodes[i + 1])) {
        i += 1
        continue
      }
      if (isEmptyFieldsTable(node)) continue
      out.push(cleanNode(node))
    }
    return out
  }
  const cleanNode = (node: PrdRichDocument['content'][number]): PrdRichDocument['content'][number] => {
    if (node.type === 'heading' && node.content?.length) {
      const level = Number(node.attrs?.level)
      const fullText = node.content.map(c => (c.type === 'text' && c.text ? c.text : '')).join('')
      if (level === 2) {
        const match = /^\s*(?:(MOD-\d+)\s+)?模块[：:]\s*(.+)$/u.exec(fullText)
        if (match) {
          return {
            ...node,
            attrs: {
              ...(node.attrs ?? {}),
              ...(match[1] && !node.attrs?.moduleCode ? { moduleCode: match[1] } : {}),
            },
            content: [{ type: 'text', text: match[2].trim() }],
          }
        }
      }
      if (level === 3) {
        const match = /^\s*(?:(FR-\d+)\s+)?功能名称[：:]\s*(.+)$/u.exec(fullText)
        if (match) {
          return {
            ...node,
            attrs: {
              ...(node.attrs ?? {}),
              ...(match[1] && !node.attrs?.featureCode ? { featureCode: match[1] } : {}),
            },
            content: [{ type: 'text', text: match[2].trim() }],
          }
        }
      }
    }
    if (node.content?.length) {
      return { ...node, content: cleanChildren(node.content) }
    }
    return node
  }
  return { ...doc, content: cleanChildren(doc.content) }
}

export function PrdRichDocumentEditor({
  prd,
  revision,
  projectId,
  readOnly,
  busy,
  focusedWide,
  edition = 'development',
  density = 'full',
  reviewMode = false,
  selectedId,
  comments,
  uiPreviews,
  onToggleWide,
  onSelectRequirement,
  onReadRequirement,
  onReady,
  onSaveRichDoc,
  onInlineAiRewrite,
  onAlignPrd,
  onAddInlineComment,
  onOpenCommentThread,
  onOpenRefine,
  onOpenBindUi,
  onSyncUiSnapshot,
  onRemoveUiLink,
  onOpenUiStudio,
  onExportRichDoc,
  renderSectionActions,
  renderSectionFooter,
  sectionRenderKey = '',
}: PrdRichDocumentEditorProps) {
  const [aligning, setAligning] = React.useState(false)

  const initialDoc = React.useMemo<PrdRichDocument>(
    () => (revision?.richDoc ? normalizeLegacyRichDoc(revision.richDoc) : prdToRichDoc(prd, { revision, projectId })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [revision?.id, revision?.richDoc, prd],
  )
  const syncKey = React.useMemo(
    () => `${revision?.id ?? 'none'}:${JSON.stringify(revision?.richDoc ?? prd)}`,
    [revision?.id, revision?.richDoc, prd],
  )

  const extensionOptions = React.useMemo<BaseRichDocExtensionOptions>(() => ({
    overrideHeading: PrdHeading.configure({ levels: [1, 2, 3] }),
    overrideParagraph: PrdParagraph,
    overrideBulletList: PrdBulletList,
    overrideTable: PrdTable.configure({ resizable: true, HTMLAttributes: { class: 'prd-rt-table' } }),
    extraExtensions: [PrdSectionNode, UiDesignEmbedNode],
    placeholder: '输入正文，按 Enter 换行，或输入 / 插入标题、列表、表格、高亮块、PRD 功能点…',
  }), [])

  const prdSlashCommands = React.useMemo<SlashCommandItem[]>(() => [
    {
      id: 'prd-feature',
      group: 'PRD 业务块',
      title: '标准 PRD 功能区块',
      description: '插入包含场景、描述、字段、规则与验收表的完整功能',
      keywords: ['prd', 'feature', 'req', '功能', '需求'],
      icon: FilePlus2,
      run: editor => {
        const nextIdx = prd.requirements.length
        const reqId = `REQ-${Date.now().toString().slice(-4)}`
        const accId = `ACC-${Date.now().toString().slice(-4)}`
        const newReq: PrdRequirement = {
          id: reqId,
          title: '新增功能点',
          capability: '简要说明该功能的核心业务价值',
          scenario: '待确认适用场景',
          description: '补充核心业务流程与页面交互行为',
          fields: [],
          acceptance: [{ id: accId, text: '系统完成处理并展示清晰反馈' }],
          sourceIds: [],
          ...(prd.templateVersion === 2 ? {
            specification: {
              fields: [],
              transitions: [],
              rules: [{ id: `BR-${nextIdx + 10}`, kind: '校验规则', business: '待补充业务规则', detail: '前后端按统一规则校验输入', validation: '双端', scope: '新增功能点', businessVisible: true }],
              exceptions: [{ id: `EX-${nextIdx + 10}`, condition: '参数不合法或接口失败', outcome: '提示具体原因并保留已填内容', dataImpact: '只读保留' }],
              permissions: [{ id: `RM-${nextIdx + 10}`, role: '业务操作员', operation: '执行功能操作', availability: '待确认', scope: '待确认数据范围' }],
              criteria: [{ id: `AC-${nextIdx + 10}`, acceptanceId: accId, given: '用户处于目标功能页面', when: '提交合法请求', then: '系统完成处理并展示清晰反馈', example: '待确认具体数值示例', refs: [`FR-${String(nextIdx + 1).padStart(2, '0')}`] }],
            },
          } : {}),
        }
        editor.chain().focus().insertContent(buildRequirementSectionNodes(newReq, nextIdx, { isV2: prd.templateVersion === 2 })).run()
      },
    },
    {
      id: 'spec-fields',
      group: 'PRD 业务块',
      title: '字段规格表',
      description: '插入含编号/名称/类型/必填/来源/枚举的标准表',
      keywords: ['field', 'fld', '字段', '表单'],
      icon: Table2,
      run: (editor, ctx) => { editor.chain().focus().insertContent(makeSpecTableJson('fields', ctx.getCurrentSectionId() ?? prd.requirements[0]?.id)).run() },
    },
    {
      id: 'spec-transitions',
      group: 'PRD 业务块',
      title: '状态流转表',
      description: '插入原状态 → 目标状态流转表',
      keywords: ['transition', 'state', 'tr', '状态', '流转'],
      icon: GitBranch,
      run: (editor, ctx) => { editor.chain().focus().insertContent(makeSpecTableJson('transitions', ctx.getCurrentSectionId() ?? prd.requirements[0]?.id)).run() },
    },
    {
      id: 'spec-rules',
      group: 'PRD 业务块',
      title: '业务规则表',
      description: '插入校验/计算与校验层级表',
      keywords: ['rule', 'br', '规则', '校验'],
      icon: ShieldCheck,
      run: (editor, ctx) => { editor.chain().focus().insertContent(makeSpecTableJson('rules', ctx.getCurrentSectionId() ?? prd.requirements[0]?.id)).run() },
    },
    {
      id: 'spec-exceptions',
      group: 'PRD 业务块',
      title: '异常场景表',
      description: '插入异常触发条件与数据影响表',
      keywords: ['exception', 'ex', '异常', '边界'],
      icon: AlertTriangle,
      run: (editor, ctx) => { editor.chain().focus().insertContent(makeSpecTableJson('exceptions', ctx.getCurrentSectionId() ?? prd.requirements[0]?.id)).run() },
    },
    {
      id: 'spec-permissions',
      group: 'PRD 业务块',
      title: '权限矩阵表',
      description: '插入角色/操作/可用性/数据范围矩阵',
      keywords: ['permission', 'rm', 'role', '权限', '角色'],
      icon: Lock,
      run: (editor, ctx) => { editor.chain().focus().insertContent(makeSpecTableJson('permissions', ctx.getCurrentSectionId() ?? prd.requirements[0]?.id)).run() },
    },
    {
      id: 'spec-criteria',
      group: 'PRD 业务块',
      title: 'GWT 验收标准表',
      description: '插入 Given-When-Then 验收标准表',
      keywords: ['ac', 'gwt', 'criteria', '验收'],
      icon: CheckSquare,
      run: (editor, ctx) => { editor.chain().focus().insertContent(makeSpecTableJson('criteria', ctx.getCurrentSectionId() ?? prd.requirements[0]?.id)).run() },
    },
    {
      id: 'ui-embed',
      group: '媒体与嵌入',
      title: '嵌入 UI 工作台画板',
      description: '在正文嵌入可联动同步的活体设计画板',
      keywords: ['ui', 'figma', 'design', '画板', '设计稿'],
      icon: Layers,
      run: (_editor, ctx) => {
        const reqId = ctx.getCurrentSectionId()
        const target = prd.requirements.find(r => r.id === reqId) ?? prd.requirements[0]
        if (target) onOpenBindUi?.(target)
      },
    },
  ], [prd, onOpenBindUi])

  const syncIssues = revision?.richDocSyncIssues ?? []
  const openCommentCount = comments.filter(c => c.status === 'open').length

  const uiEmbedCtx = React.useMemo(() => ({
    previews: uiPreviews,
    readOnly,
    busy,
    onSyncLatestSnapshot: onSyncUiSnapshot,
    onRemoveLink: onRemoveUiLink,
    onOpenStudio: onOpenUiStudio,
  }), [uiPreviews, readOnly, busy, onSyncUiSnapshot, onRemoveUiLink, onOpenUiStudio])

  const renderSectionActionsRef = React.useRef(renderSectionActions)
  renderSectionActionsRef.current = renderSectionActions
  const renderSectionFooterRef = React.useRef(renderSectionFooter)
  renderSectionFooterRef.current = renderSectionFooter
  const stableRenderActions = React.useCallback((reqId: string) => renderSectionActionsRef.current?.(reqId), [])
  const stableRenderFooter = React.useCallback((reqId: string) => renderSectionFooterRef.current?.(reqId), [])

  const sectionCtx = React.useMemo(() => ({
    selectedId,
    renderVersion: `${sectionRenderKey}:${comments.length}:${uiPreviews.length}:${prd.requirements.length}:${readOnly ? 1 : 0}:${busy ? 1 : 0}`,
    renderSectionActions: reviewMode ? undefined : stableRenderActions,
    renderSectionFooter: reviewMode ? undefined : stableRenderFooter,
  }), [selectedId, sectionRenderKey, comments.length, uiPreviews.length, prd.requirements.length, readOnly, busy, reviewMode, stableRenderActions, stableRenderFooter])

  return (
    <UiEmbedContext.Provider value={uiEmbedCtx}>
      <PrdSectionContext.Provider value={sectionCtx}>
        <div className="prd-rt-density-host" data-prd-density={density} data-prd-edition={edition}>
          <RichDocumentEditor
        initialDoc={initialDoc}
        syncKey={syncKey}
        readOnly={readOnly}
        busy={busy}
        focusedWide={focusedWide}
        hideChrome={reviewMode}
        selectedSectionId={selectedId}
        openCommentCount={openCommentCount}
        containerAriaLabel="PRD 在线文档"
        documentAriaLabel="PRD 在线文档正文"
        outlineNavAriaLabel="PRD 文档目录"
        sectionNodeType="prdSection"
        sectionIdAttr="requirementId"
        sectionDomAttr="data-prd-requirement"
        sectionLabel="个功能区块"
        extensionOptions={extensionOptions}
        extraSlashCommands={prdSlashCommands}
        onToggleWide={onToggleWide}
        onSelectSection={onSelectRequirement}
        onActiveSectionChange={onReadRequirement}
        onReady={onReady}
        onSave={onSaveRichDoc}
        onInlineAiRewrite={onInlineAiRewrite
          ? payload => onInlineAiRewrite({
            action: payload.action,
            selectedText: payload.selectedText,
            instruction: payload.instruction,
            surroundingContext: payload.surroundingContext,
            requirementId: payload.sectionId ?? prd.requirements[0]?.id,
          })
          : undefined}
        onAddInlineComment={onAddInlineComment
          ? payload => {
            const reqId = payload.sectionId ?? prd.requirements[0]?.id
            const reqTitle = prd.requirements.find(r => r.id === reqId)?.title
            return onAddInlineComment({
              quote: payload.quote,
              body: payload.body,
              requirementId: reqId,
              label: reqTitle ? `${reqTitle} · 划词批注` : '正文划词批注',
            })
          }
          : undefined}
        onOpenCommentThread={onOpenCommentThread}
        onExport={onExportRichDoc}
        renderTopBanner={() => syncIssues.length > 0 && !readOnly ? (
          <div className="prd-rt-sync-banner" role="status">
            <div className="prd-rt-sync-copy">
              <strong><AlertTriangle size={14} aria-hidden="true" /> 在线文档草稿已安全保存 · 发现 {syncIssues.length} 处开发规格待同步对齐</strong>
              <p>{syncIssues.slice(0, 2).join('；')}{syncIssues.length > 2 ? '…' : ''}</p>
            </div>
            {onAlignPrd && (
              <button
                type="button"
                className="requirements-primary-action"
                disabled={busy || aligning}
                onClick={() => {
                  setAligning(true)
                  void onAlignPrd().finally(() => setAligning(false))
                }}
              >
                {aligning ? <Loader2 size={14} className="requirements-spinner" aria-hidden="true" /> : <Wand2 size={14} aria-hidden="true" />}
                <span>{aligning ? '正在 AI 对齐…' : 'AI 一键对齐双模板 PRD'}</span>
              </button>
            )}
          </div>
        ) : null}
        renderOutlineItemActions={item => {
          if (readOnly || item.level !== 3 || !item.sectionId) return null
          const req = prd.requirements.find(r => r.id === item.sectionId)
          if (!req) return null
          return (
            <div className="prd-rt-outline-quick">
              {onOpenRefine && (
                <button type="button" title="整条功能 AI 局部优化" aria-label={`AI 优化 ${req.title}`} onClick={() => onOpenRefine(req)}>
                  <Sparkles size={11} aria-hidden="true" />
                </button>
              )}
              {onOpenBindUi && (
                <button type="button" title="关联 UI 设计工作台画板" aria-label={`为 ${req.title} 关联画板`} onClick={() => onOpenBindUi(req)}>
                  <Layers size={11} aria-hidden="true" />
                </button>
              )}
            </div>
          )
        }}
      />
        </div>
      </PrdSectionContext.Provider>
    </UiEmbedContext.Provider>
  )
}

export default PrdRichDocumentEditor
