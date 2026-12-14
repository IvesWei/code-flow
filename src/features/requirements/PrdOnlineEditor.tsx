import * as React from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  CheckSquare,
  ChevronRight,
  FilePlus2,
  FolderPlus,
  GitBranch,
  ListTree,
  Lock,
  Plus,
  Redo2,
  Save,
  Search,
  ShieldCheck,
  Table2,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { prdSections } from '../../../shared/prd-sections'
import { prdFunctionCode } from '../../../shared/prd-template'
import type { PrdFieldChange, PrdFunctionSpecification, PrdRequirement, StructuredPrd } from '../../../shared/requirements'
import { FilterSelect } from '../../components/FilterSelect'
import {
  addModuleBlock,
  addRequirementToBlock,
  countPrdStats,
  moveRequirementInBlock,
  nextSpecCode,
  readUnifiedFields,
  syncRequirementCriteria,
  syncRequirementFields,
  validateDraftPrdClient,
} from './prd-editor-state'

interface PrdOnlineEditorProps {
  initialPrd: StructuredPrd
  sourceIds: string[]
  busy: boolean
  onSave: (prd: StructuredPrd, editMode: 'in-place' | 'new-revision') => Promise<void>
  onCancel: () => void
}

const requiredOptions = [
  { value: '是', label: '是' },
  { value: '否', label: '否' },
  { value: '待确认', label: '待确认' },
]

const changeOptions = [
  { value: '', label: '未标记' },
  { value: '新增', label: '新增' },
  { value: '变更', label: '变更' },
  { value: '删除', label: '删除' },
  { value: '既有', label: '既有' },
]

const ruleKindOptions = [
  { value: '校验规则', label: '校验规则' },
  { value: '计算 / 编号生成规则', label: '计算 / 编号生成规则' },
]

const validationScopeOptions = [
  { value: '双端', label: '双端' },
  { value: '仅后端', label: '仅后端' },
  { value: '待确认', label: '待确认' },
]

const dataImpactOptions = [
  { value: '整体回滚', label: '整体回滚' },
  { value: '部分成功', label: '部分成功' },
  { value: '只读保留', label: '只读保留' },
  { value: '待确认', label: '待确认' },
]

const permissionAvailabilityOptions = [
  { value: '可用', label: '可用' },
  { value: '仅查看', label: '仅查看' },
  { value: '不可见', label: '不可见' },
  { value: '待确认', label: '待确认' },
]

function AutoGrowTextarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const { value, className, onChange, ...rest } = props
  const ref = React.useRef<HTMLTextAreaElement>(null)

  React.useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.max(el.scrollHeight, 32)}px`
  }, [value])

  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      className={className}
      onChange={onChange}
      {...rest}
    />
  )
}

type InsertSpecKind = 'field' | 'transition' | 'rule' | 'exception' | 'permission' | 'criteria'

export function PrdOnlineEditor({ initialPrd, sourceIds, busy, onSave, onCancel }: PrdOnlineEditorProps) {
  const [draft, setDraft] = React.useState<StructuredPrd>(() => structuredClone(initialPrd))
  const [past, setPast] = React.useState<StructuredPrd[]>([])
  const [future, setFuture] = React.useState<StructuredPrd[]>([])
  const [savingMode, setSavingMode] = React.useState<'in-place' | 'new-revision' | null>(null)
  const [serverError, setServerError] = React.useState('')
  const [outlineOpen, setOutlineOpen] = React.useState(() => typeof window !== 'undefined' ? window.innerWidth >= 1120 : true)
  const [activeReqId, setActiveReqId] = React.useState(() => initialPrd.requirements[0]?.id ?? '')
  const [searchQuery, setSearchQuery] = React.useState('')
  const [insertMenuOpen, setInsertMenuOpen] = React.useState(false)
  const [slashReqId, setSlashReqId] = React.useState<string | null>(null)
  const [dirty, setDirty] = React.useState(false)

  const editorRootRef = React.useRef<HTMLDivElement>(null)
  const insertTriggerRef = React.useRef<HTMLButtonElement>(null)
  const insertMenuRef = React.useRef<HTMLDivElement>(null)

  const isV2 = draft.templateVersion === 2
  const validation = React.useMemo(() => validateDraftPrdClient(draft), [draft])
  const { modules, unassigned } = React.useMemo(() => prdSections(draft), [draft])
  const stats = React.useMemo(() => countPrdStats(draft), [draft])

  const normalizedSearch = searchQuery.trim().toLowerCase()
  const matchedRequirements = React.useMemo(() => {
    if (!normalizedSearch) return []
    return draft.requirements.filter(req => {
      const hay = [
        req.title,
        req.scenario ?? '',
        req.capability ?? '',
        req.description,
        ...(req.fields?.map(f => `${f.name} ${f.description}`) ?? []),
        ...(req.specification?.rules.map(r => `${r.business} ${r.detail}`) ?? []),
        ...(req.specification?.criteria.map(c => `${c.given} ${c.when} ${c.then}`) ?? []),
      ].join(' ').toLowerCase()
      return hay.includes(normalizedSearch)
    })
  }, [draft.requirements, normalizedSearch])

  const updateDraft = React.useCallback((mutate: (prev: StructuredPrd) => StructuredPrd) => {
    setDraft(prev => {
      const next = mutate(prev)
      setPast(stack => [...stack.slice(-29), structuredClone(prev)])
      setFuture([])
      return next
    })
    setDirty(true)
    setServerError('')
  }, [])

  const undo = React.useCallback(() => {
    setPast(stack => {
      if (!stack.length) return stack
      const previous = stack[stack.length - 1]
      setFuture(f => [structuredClone(draft), ...f.slice(0, 29)])
      setDraft(previous)
      setDirty(true)
      return stack.slice(0, -1)
    })
  }, [draft])

  const redo = React.useCallback(() => {
    setFuture(stack => {
      if (!stack.length) return stack
      const next = stack[0]
      setPast(p => [...p.slice(-29), structuredClone(draft)])
      setDraft(next)
      setDirty(true)
      return stack.slice(1)
    })
  }, [draft])

  const updateRequirement = React.useCallback((reqId: string, updater: (req: PrdRequirement) => PrdRequirement) => {
    updateDraft(prev => ({
      ...prev,
      requirements: prev.requirements.map(item => item.id === reqId ? updater(item) : item),
    }))
  }, [updateDraft])

  const removeRequirement = (reqId: string) => {
    if (draft.requirements.length <= 1) return
    updateDraft(prev => {
      const nextReqs = prev.requirements.filter(item => item.id !== reqId)
      const nextBlocks = prev.blocks
        .map(block => ({ ...block, requirementIds: block.requirementIds.filter(id => id !== reqId) }))
        .filter(block => block.requirementIds.length > 0)
      return { ...prev, requirements: nextReqs, blocks: nextBlocks.length ? nextBlocks : prev.blocks }
    })
  }

  const jumpToTarget = (selector: string) => {
    const el = editorRootRef.current?.querySelector<HTMLElement>(selector)
    if (!el) return
    el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' })
    const focusable = el.querySelector<HTMLElement>('input, textarea') ?? el
    focusable.focus({ preventScroll: true })
  }

  const insertSpecRow = (reqId: string, kind: InsertSpecKind) => {
    const reqIndex = draft.requirements.findIndex(item => item.id === reqId)
    if (reqIndex < 0) return
    const featureCode = prdFunctionCode(reqIndex)
    if (kind === 'field') {
      const id = nextSpecCode(draft, 'FLD')
      updateRequirement(reqId, r => syncRequirementFields(r, [
        ...readUnifiedFields(r),
        { id, name: '新字段', description: '', type: '字符串', required: '待确认', source: '用户输入', change: '新增', options: [] },
      ]))
    } else if (kind === 'transition') {
      const id = nextSpecCode(draft, 'TR')
      updateRequirement(reqId, r => r.specification ? {
        ...r,
        specification: {
          ...r.specification,
          transitions: [...r.specification.transitions, { id, from: '待处理', to: '已完成', event: '用户提交', precondition: '参数校验通过', role: '操作员', effects: '更新记录状态' }],
        },
      } : r)
    } else if (kind === 'rule') {
      const id = nextSpecCode(draft, 'BR')
      updateRequirement(reqId, r => r.specification ? {
        ...r,
        specification: {
          ...r.specification,
          rules: [...r.specification.rules, { id, kind: '校验规则', business: '待补充业务规则', detail: '待补充技术校验细节', validation: '双端', scope: r.title, businessVisible: true }],
        },
      } : r)
    } else if (kind === 'exception') {
      const id = nextSpecCode(draft, 'EX')
      updateRequirement(reqId, r => r.specification ? {
        ...r,
        specification: {
          ...r.specification,
          exceptions: [...r.specification.exceptions, { id, condition: '触发异常条件', outcome: '系统给出明确提示', dataImpact: '只读保留' }],
        },
      } : r)
    } else if (kind === 'permission') {
      const id = nextSpecCode(draft, 'RM')
      updateRequirement(reqId, r => r.specification ? {
        ...r,
        specification: {
          ...r.specification,
          permissions: [...r.specification.permissions, { id, role: '运营人员', operation: '执行功能操作', availability: '可用', scope: '本租户数据' }],
        },
      } : r)
    } else if (kind === 'criteria') {
      const id = nextSpecCode(draft, 'AC')
      const acceptanceId = nextSpecCode(draft, 'ACC')
      updateRequirement(reqId, r => r.specification
        ? syncRequirementCriteria(r, [
          ...r.specification.criteria,
          { id, acceptanceId, given: '用户已进入当前功能页面', when: '提交有效请求', then: '系统成功处理并展示反馈', example: '响应耗时 <= 2 秒，返回 1 条记录', refs: [featureCode] },
        ])
        : { ...r, acceptance: [...r.acceptance, { id: acceptanceId, text: '待补充验收结果' }] })
    }
    setActiveReqId(reqId)
    setInsertMenuOpen(false)
    setSlashReqId(null)
  }

  const handleInsertNewModule = () => {
    const added = addModuleBlock(draft, sourceIds)
    updateDraft(() => added.prd)
    setActiveReqId(added.requirementId)
    setInsertMenuOpen(false)
    setSlashReqId(null)
    window.requestAnimationFrame(() => jumpToTarget(`[data-doc-req="${added.requirementId}"]`))
  }

  const handleInsertFunctionInCurrentBlock = (preferredBlockId?: string) => {
    const targetBlockId = preferredBlockId
      ?? draft.blocks.find(b => b.requirementIds.includes(activeReqId))?.id
      ?? draft.blocks[0]?.id
    if (!targetBlockId) return
    const added = addRequirementToBlock(draft, targetBlockId, sourceIds)
    updateDraft(() => added.prd)
    setActiveReqId(added.requirementId)
    setInsertMenuOpen(false)
    setSlashReqId(null)
    window.requestAnimationFrame(() => jumpToTarget(`[data-doc-req="${added.requirementId}"]`))
  }

  const submit = React.useCallback(async (editMode: 'in-place' | 'new-revision') => {
    if (!validation.valid || busy || savingMode) return
    setSavingMode(editMode)
    setServerError('')
    try {
      await onSave(draft, editMode)
      setDirty(false)
    } catch (caught) {
      setServerError(caught instanceof Error ? caught.message : '保存 PRD 失败')
    } finally {
      setSavingMode(null)
    }
  }, [validation.valid, busy, savingMode, onSave, draft])

  // Keyboard shortcuts: Ctrl+S save, Escape closes insert/slash menus
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void submit('in-place')
        return
      }
      if (event.key === 'Escape') {
        if (insertMenuOpen) {
          event.preventDefault()
          setInsertMenuOpen(false)
          insertTriggerRef.current?.focus()
        } else if (slashReqId) {
          event.preventDefault()
          setSlashReqId(null)
        }
      }
    }
    const onPointerDown = (event: MouseEvent) => {
      if (insertMenuOpen && insertMenuRef.current && !insertMenuRef.current.contains(event.target as Node) && !insertTriggerRef.current?.contains(event.target as Node)) {
        setInsertMenuOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [submit, insertMenuOpen, slashReqId])

  const targetReqForInsert = draft.requirements.find(r => r.id === activeReqId) ?? draft.requirements[0]

  const renderRequirementDocBlock = (req: PrdRequirement, blockId: string, posInBlock: number, totalInBlock: number) => {
    const reqIndex = draft.requirements.findIndex(item => item.id === req.id)
    const featureCode = prdFunctionCode(Math.max(0, reqIndex))
    const spec = req.specification
    const unifiedFields = isV2 && spec ? readUnifiedFields(req) : []
    const isMatched = Boolean(normalizedSearch && matchedRequirements.some(m => m.id === req.id))
    const isSlashOpen = slashReqId === req.id

    return (
      <article
        key={req.id}
        className={`prd-doc-func-block${activeReqId === req.id ? ' is-active' : ''}${isMatched ? ' is-search-match' : ''}`}
        data-prd-requirement={req.id}
        data-doc-req={req.id}
        onFocusCapture={() => setActiveReqId(req.id)}
      >
        <div className="prd-doc-func-head">
          <div className="prd-doc-func-heading-row">
            <span className="prd-code-chip">{isV2 ? featureCode : req.id}</span>
            <input
              type="text"
              aria-label={`${req.id} 功能名称`}
              className="prd-doc-h3-input"
              value={req.title}
              disabled={busy}
              onChange={e => updateRequirement(req.id, r => ({ ...r, title: e.target.value }))}
              placeholder="输入功能标题…"
            />
          </div>
          <div className="prd-doc-block-actions" role="toolbar" aria-label={`${req.title || req.id} 区块操作`}>
            {posInBlock > 0 && (
              <button
                type="button"
                className="prd-doc-ghost-btn"
                title="上移功能"
                aria-label={`上移功能 ${req.title}`}
                disabled={busy}
                onClick={() => updateDraft(prev => moveRequirementInBlock(prev, blockId, req.id, -1))}
              >
                <ArrowUp size={13} aria-hidden="true" />
              </button>
            )}
            {posInBlock < totalInBlock - 1 && (
              <button
                type="button"
                className="prd-doc-ghost-btn"
                title="下移功能"
                aria-label={`下移功能 ${req.title}`}
                disabled={busy}
                onClick={() => updateDraft(prev => moveRequirementInBlock(prev, blockId, req.id, 1))}
              >
                <ArrowDown size={13} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="prd-doc-ghost-btn"
              title="在此功能快捷插入规格或模块"
              aria-label={`在 ${req.title} 中快捷插入`}
              aria-expanded={isSlashOpen}
              disabled={busy}
              onClick={() => setSlashReqId(prev => prev === req.id ? null : req.id)}
            >
              <Plus size={13} aria-hidden="true" />
            </button>
            {draft.requirements.length > 1 && (
              <button
                type="button"
                className="prd-doc-ghost-btn is-danger"
                aria-label={`删除功能 ${req.title}`}
                title="删除该功能"
                disabled={busy}
                onClick={() => removeRequirement(req.id)}
              >
                <Trash2 size={13} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        <div className="prd-doc-props-strip">
          <div className="prd-doc-prop-row">
            <label htmlFor={`prd-scenario-${req.id}`} className="prd-doc-prop-key">对应场景</label>
            <input
              id={`prd-scenario-${req.id}`}
              type="text"
              className="prd-doc-inline-input"
              value={req.scenario ?? ''}
              disabled={busy}
              onChange={e => updateRequirement(req.id, r => ({ ...r, scenario: e.target.value }))}
              placeholder="输入触发此功能的角色与业务场景…"
            />
          </div>
          <div className="prd-doc-prop-row">
            <label htmlFor={`prd-cap-${req.id}`} className="prd-doc-prop-key">功能概述</label>
            <input
              id={`prd-cap-${req.id}`}
              type="text"
              className="prd-doc-inline-input"
              value={req.capability ?? ''}
              disabled={busy}
              onChange={e => {
                const value = e.target.value
                updateRequirement(req.id, r => value.trim() ? { ...r, capability: value } : { ...r, capability: undefined })
              }}
              placeholder="一句话概括核心业务价值（可选）…"
            />
          </div>
        </div>

        <div className="prd-doc-prose-wrap">
          <label htmlFor={`prd-desc-${req.id}`} className="requirements-sr-only">{req.title} 功能描述</label>
          <AutoGrowTextarea
            id={`prd-desc-${req.id}`}
            className="prd-doc-prose-input"
            value={req.description}
            disabled={busy}
            placeholder="输入功能行为描述（每行一条核心要点）；在空行输入 / 可快速插入规格表格或新功能…"
            onKeyDown={e => {
              if (e.key === '/' && !e.ctrlKey && !e.metaKey) {
                const el = e.currentTarget
                const before = el.value.slice(0, el.selectionStart)
                const linePrefix = before.split('\n').at(-1) ?? ''
                if (!linePrefix.trim()) {
                  e.preventDefault()
                  setSlashReqId(req.id)
                }
              }
            }}
            onChange={e => updateRequirement(req.id, r => ({ ...r, description: e.target.value }))}
          />
          {isSlashOpen && (
            <div className="prd-slash-menu" role="menu" aria-label="快捷插入命令">
              <div className="prd-slash-head">
                <span>快捷插入到「{req.title || req.id}」</span>
                <button type="button" className="prd-doc-ghost-btn" aria-label="关闭快捷菜单" onClick={() => setSlashReqId(null)}>
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
              <div className="prd-slash-grid">
                {isV2 && (
                  <>
                    <button type="button" role="menuitem" onClick={() => insertSpecRow(req.id, 'field')}><Table2 size={13} aria-hidden="true" /><span>插入字段规格</span></button>
                    <button type="button" role="menuitem" onClick={() => insertSpecRow(req.id, 'transition')}><GitBranch size={13} aria-hidden="true" /><span>插入状态流转</span></button>
                    <button type="button" role="menuitem" onClick={() => insertSpecRow(req.id, 'rule')}><ShieldCheck size={13} aria-hidden="true" /><span>插入业务规则</span></button>
                    <button type="button" role="menuitem" onClick={() => insertSpecRow(req.id, 'exception')}><AlertTriangle size={13} aria-hidden="true" /><span>插入异常场景</span></button>
                    <button type="button" role="menuitem" onClick={() => insertSpecRow(req.id, 'permission')}><Lock size={13} aria-hidden="true" /><span>插入权限项</span></button>
                  </>
                )}
                <button type="button" role="menuitem" onClick={() => insertSpecRow(req.id, 'criteria')}><CheckSquare size={13} aria-hidden="true" /><span>插入验收标准</span></button>
                <button type="button" role="menuitem" onClick={() => handleInsertFunctionInCurrentBlock(blockId)}><FilePlus2 size={13} aria-hidden="true" /><span>在下方新增功能点</span></button>
                <button type="button" role="menuitem" onClick={handleInsertNewModule}><FolderPlus size={13} aria-hidden="true" /><span>新建功能模块</span></button>
              </div>
            </div>
          )}
        </div>

        {isV2 && spec ? (
          <div className="prd-doc-specs">
            {/* 1. Fields Table */}
            <details className="prd-doc-spec-details" open={unifiedFields.length > 0}>
              <summary>
                <ChevronRight size={14} className="prd-doc-chevron" aria-hidden="true" />
                <span>字段规格</span>
                <small className="prd-doc-count">{unifiedFields.length}</small>
                <button
                  type="button"
                  className="prd-doc-inline-add"
                  disabled={busy}
                  onClick={e => { e.preventDefault(); e.stopPropagation(); insertSpecRow(req.id, 'field') }}
                >
                  <Plus size={12} aria-hidden="true" /> 添加字段
                </button>
              </summary>
              {unifiedFields.length > 0 && (
                <div className="prd-table-scroll prd-doc-table-wrap">
                  <table className="prd-spec-table prd-doc-table">
                    <thead>
                      <tr>
                        <th>编号</th><th>字段名称</th><th>业务说明</th><th>类型</th><th>必填</th><th>变更</th><th>来源</th><th>枚举选项（/分隔）</th><th aria-label="操作" />
                      </tr>
                    </thead>
                    <tbody>
                      {unifiedFields.map((row, idx) => (
                        <tr key={row.id}>
                          <td className="prd-cell-code">{row.id}</td>
                          <td><input type="text" aria-label={`${row.id} 字段名称`} value={row.name} onChange={e => { const next = [...unifiedFields]; next[idx] = { ...row, name: e.target.value }; updateRequirement(req.id, r => syncRequirementFields(r, next)) }} /></td>
                          <td><input type="text" aria-label={`${row.id} 业务说明`} value={row.description} onChange={e => { const next = [...unifiedFields]; next[idx] = { ...row, description: e.target.value }; updateRequirement(req.id, r => syncRequirementFields(r, next)) }} /></td>
                          <td><input type="text" aria-label={`${row.id} 类型`} value={row.type} onChange={e => { const next = [...unifiedFields]; next[idx] = { ...row, type: e.target.value }; updateRequirement(req.id, r => syncRequirementFields(r, next)) }} /></td>
                          <td className="prd-cell-select">
                            <FilterSelect label={`${row.id} 是否必填`} value={row.required} options={requiredOptions} onChange={val => { const next = [...unifiedFields]; next[idx] = { ...row, required: val as '是' | '否' | '待确认' }; updateRequirement(req.id, r => syncRequirementFields(r, next)) }} />
                          </td>
                          <td className="prd-cell-select">
                            <FilterSelect label={`${row.id} 变更类型`} value={row.change ?? ''} options={changeOptions} onChange={val => { const next = [...unifiedFields]; next[idx] = { ...row, change: (val || undefined) as PrdFieldChange | undefined }; updateRequirement(req.id, r => syncRequirementFields(r, next)) }} />
                          </td>
                          <td><input type="text" aria-label={`${row.id} 来源`} value={row.source} onChange={e => { const next = [...unifiedFields]; next[idx] = { ...row, source: e.target.value }; updateRequirement(req.id, r => syncRequirementFields(r, next)) }} /></td>
                          <td><input type="text" aria-label={`${row.id} 枚举选项`} value={row.options.join(' / ')} placeholder="选项A / 选项B" onChange={e => { const next = [...unifiedFields]; next[idx] = { ...row, options: e.target.value.split(/[/、,，]/).map(s => s.trim()).filter(Boolean) }; updateRequirement(req.id, r => syncRequirementFields(r, next)) }} /></td>
                          <td><button type="button" className="prd-row-del-btn" aria-label={`删除字段 ${row.id}`} onClick={() => updateRequirement(req.id, r => syncRequirementFields(r, unifiedFields.filter((_, i) => i !== idx)))}><Trash2 size={13} aria-hidden="true" /></button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </details>

            {/* 2. Transitions Table */}
            <details className="prd-doc-spec-details" open={spec.transitions.length > 0}>
              <summary>
                <ChevronRight size={14} className="prd-doc-chevron" aria-hidden="true" />
                <span>状态流转</span>
                <small className="prd-doc-count">{spec.transitions.length}</small>
                <button
                  type="button"
                  className="prd-doc-inline-add"
                  disabled={busy}
                  onClick={e => { e.preventDefault(); e.stopPropagation(); insertSpecRow(req.id, 'transition') }}
                >
                  <Plus size={12} aria-hidden="true" /> 添加流转
                </button>
              </summary>
              {spec.transitions.length > 0 && (
                <div className="prd-table-scroll prd-doc-table-wrap">
                  <table className="prd-spec-table prd-doc-table">
                    <thead>
                      <tr><th>编号</th><th>原状态</th><th>目标状态</th><th>触发事件</th><th>前置条件</th><th>触发角色</th><th>副作用</th><th aria-label="操作" /></tr>
                    </thead>
                    <tbody>
                      {spec.transitions.map((entry, idx) => (
                        <tr key={entry.id}>
                          <td className="prd-cell-code">{entry.id}</td>
                          <td><input type="text" aria-label={`${entry.id} 原状态`} value={entry.from} onChange={e => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, transitions: r.specification!.transitions.map((t, i) => i === idx ? { ...t, from: e.target.value } : t) } }))} /></td>
                          <td><input type="text" aria-label={`${entry.id} 目标状态`} value={entry.to} onChange={e => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, transitions: r.specification!.transitions.map((t, i) => i === idx ? { ...t, to: e.target.value } : t) } }))} /></td>
                          <td><input type="text" aria-label={`${entry.id} 触发事件`} value={entry.event} onChange={e => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, transitions: r.specification!.transitions.map((t, i) => i === idx ? { ...t, event: e.target.value } : t) } }))} /></td>
                          <td><input type="text" aria-label={`${entry.id} 前置条件`} value={entry.precondition} onChange={e => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, transitions: r.specification!.transitions.map((t, i) => i === idx ? { ...t, precondition: e.target.value } : t) } }))} /></td>
                          <td><input type="text" aria-label={`${entry.id} 触发角色`} value={entry.role} onChange={e => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, transitions: r.specification!.transitions.map((t, i) => i === idx ? { ...t, role: e.target.value } : t) } }))} /></td>
                          <td><input type="text" aria-label={`${entry.id} 副作用`} value={entry.effects} onChange={e => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, transitions: r.specification!.transitions.map((t, i) => i === idx ? { ...t, effects: e.target.value } : t) } }))} /></td>
                          <td><button type="button" className="prd-row-del-btn" aria-label={`删除流转 ${entry.id}`} onClick={() => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, transitions: r.specification!.transitions.filter((_, i) => i !== idx) } }))}><Trash2 size={13} aria-hidden="true" /></button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </details>

            {/* 3. Business Rules Table */}
            <details className="prd-doc-spec-details" open>
              <summary>
                <ChevronRight size={14} className="prd-doc-chevron" aria-hidden="true" />
                <span>业务规则与生成逻辑</span>
                <small className="prd-doc-count">{spec.rules.length}</small>
                <button
                  type="button"
                  className="prd-doc-inline-add"
                  disabled={busy}
                  onClick={e => { e.preventDefault(); e.stopPropagation(); insertSpecRow(req.id, 'rule') }}
                >
                  <Plus size={12} aria-hidden="true" /> 添加规则
                </button>
              </summary>
              <div className="prd-table-scroll prd-doc-table-wrap">
                <table className="prd-spec-table prd-doc-table">
                  <thead>
                    <tr><th>编号</th><th>规则类型</th><th>业务规则说明</th><th>实现细节</th><th>校验层级</th><th>适用范围</th><th aria-label="操作" /></tr>
                  </thead>
                  <tbody>
                    {spec.rules.map((rule, idx) => (
                      <tr key={rule.id}>
                        <td className="prd-cell-code">{rule.id}</td>
                        <td className="prd-cell-select">
                          <FilterSelect label={`${rule.id} 规则类型`} value={rule.kind} options={ruleKindOptions} onChange={val => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, rules: r.specification!.rules.map((it, i) => i === idx ? { ...it, kind: val as PrdFunctionSpecification['rules'][number]['kind'] } : it) } }))} />
                        </td>
                        <td><input type="text" aria-label={`${rule.id} 业务规则`} value={rule.business} onChange={e => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, rules: r.specification!.rules.map((it, i) => i === idx ? { ...it, business: e.target.value } : it) } }))} /></td>
                        <td><input type="text" aria-label={`${rule.id} 实现细节`} value={rule.detail} onChange={e => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, rules: r.specification!.rules.map((it, i) => i === idx ? { ...it, detail: e.target.value } : it) } }))} /></td>
                        <td className="prd-cell-select">
                          <FilterSelect label={`${rule.id} 校验层级`} value={rule.validation} options={validationScopeOptions} onChange={val => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, rules: r.specification!.rules.map((it, i) => i === idx ? { ...it, validation: val as '双端' | '仅后端' | '待确认' } : it) } }))} />
                        </td>
                        <td><input type="text" aria-label={`${rule.id} 适用范围`} value={rule.scope} onChange={e => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, rules: r.specification!.rules.map((it, i) => i === idx ? { ...it, scope: e.target.value } : it) } }))} /></td>
                        <td>
                          {spec.rules.length > 1 && (
                            <button type="button" className="prd-row-del-btn" aria-label={`删除规则 ${rule.id}`} onClick={() => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, rules: r.specification!.rules.filter((_, i) => i !== idx) } }))}><Trash2 size={13} aria-hidden="true" /></button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>

            {/* 4. Exceptions Table */}
            <details className="prd-doc-spec-details" open>
              <summary>
                <ChevronRight size={14} className="prd-doc-chevron" aria-hidden="true" />
                <span>异常场景与边界条件</span>
                <small className="prd-doc-count">{spec.exceptions.length}</small>
                <button
                  type="button"
                  className="prd-doc-inline-add"
                  disabled={busy}
                  onClick={e => { e.preventDefault(); e.stopPropagation(); insertSpecRow(req.id, 'exception') }}
                >
                  <Plus size={12} aria-hidden="true" /> 添加异常
                </button>
              </summary>
              <div className="prd-table-scroll prd-doc-table-wrap">
                <table className="prd-spec-table prd-doc-table">
                  <thead>
                    <tr><th>编号</th><th>异常触发条件</th><th>系统处理结果</th><th>数据影响</th><th aria-label="操作" /></tr>
                  </thead>
                  <tbody>
                    {spec.exceptions.map((entry, idx) => (
                      <tr key={entry.id}>
                        <td className="prd-cell-code">{entry.id}</td>
                        <td><input type="text" aria-label={`${entry.id} 触发条件`} value={entry.condition} onChange={e => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, exceptions: r.specification!.exceptions.map((it, i) => i === idx ? { ...it, condition: e.target.value } : it) } }))} /></td>
                        <td><input type="text" aria-label={`${entry.id} 处理结果`} value={entry.outcome} onChange={e => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, exceptions: r.specification!.exceptions.map((it, i) => i === idx ? { ...it, outcome: e.target.value } : it) } }))} /></td>
                        <td className="prd-cell-select">
                          <FilterSelect label={`${entry.id} 数据影响`} value={entry.dataImpact} options={dataImpactOptions} onChange={val => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, exceptions: r.specification!.exceptions.map((it, i) => i === idx ? { ...it, dataImpact: val as PrdFunctionSpecification['exceptions'][number]['dataImpact'] } : it) } }))} />
                        </td>
                        <td>
                          {spec.exceptions.length > 1 && (
                            <button type="button" className="prd-row-del-btn" aria-label={`删除异常 ${entry.id}`} onClick={() => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, exceptions: r.specification!.exceptions.filter((_, i) => i !== idx) } }))}><Trash2 size={13} aria-hidden="true" /></button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>

            {/* 5. Permissions Table */}
            <details className="prd-doc-spec-details" open>
              <summary>
                <ChevronRight size={14} className="prd-doc-chevron" aria-hidden="true" />
                <span>权限矩阵</span>
                <small className="prd-doc-count">{spec.permissions.length}</small>
                <button
                  type="button"
                  className="prd-doc-inline-add"
                  disabled={busy}
                  onClick={e => { e.preventDefault(); e.stopPropagation(); insertSpecRow(req.id, 'permission') }}
                >
                  <Plus size={12} aria-hidden="true" /> 添加权限
                </button>
              </summary>
              <div className="prd-table-scroll prd-doc-table-wrap">
                <table className="prd-spec-table prd-doc-table">
                  <thead>
                    <tr><th>编号</th><th>角色</th><th>操作项</th><th>可用性</th><th>数据范围</th><th aria-label="操作" /></tr>
                  </thead>
                  <tbody>
                    {spec.permissions.map((entry, idx) => (
                      <tr key={entry.id}>
                        <td className="prd-cell-code">{entry.id}</td>
                        <td><input type="text" aria-label={`${entry.id} 角色`} value={entry.role} onChange={e => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, permissions: r.specification!.permissions.map((it, i) => i === idx ? { ...it, role: e.target.value } : it) } }))} /></td>
                        <td><input type="text" aria-label={`${entry.id} 操作`} value={entry.operation} onChange={e => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, permissions: r.specification!.permissions.map((it, i) => i === idx ? { ...it, operation: e.target.value } : it) } }))} /></td>
                        <td className="prd-cell-select">
                          <FilterSelect label={`${entry.id} 可用性`} value={entry.availability} options={permissionAvailabilityOptions} onChange={val => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, permissions: r.specification!.permissions.map((it, i) => i === idx ? { ...it, availability: val as PrdFunctionSpecification['permissions'][number]['availability'] } : it) } }))} />
                        </td>
                        <td><input type="text" aria-label={`${entry.id} 数据范围`} value={entry.scope} onChange={e => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, permissions: r.specification!.permissions.map((it, i) => i === idx ? { ...it, scope: e.target.value } : it) } }))} /></td>
                        <td>
                          {spec.permissions.length > 1 && (
                            <button type="button" className="prd-row-del-btn" aria-label={`删除权限 ${entry.id}`} onClick={() => updateRequirement(req.id, r => ({ ...r, specification: { ...r.specification!, permissions: r.specification!.permissions.filter((_, i) => i !== idx) } }))}><Trash2 size={13} aria-hidden="true" /></button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>

            {/* 6. GWT Criteria Table */}
            <details className="prd-doc-spec-details" open>
              <summary>
                <ChevronRight size={14} className="prd-doc-chevron" aria-hidden="true" />
                <span>GWT 验收标准</span>
                <small className="prd-doc-count">{spec.criteria.length}</small>
                <button
                  type="button"
                  className="prd-doc-inline-add"
                  disabled={busy}
                  onClick={e => { e.preventDefault(); e.stopPropagation(); insertSpecRow(req.id, 'criteria') }}
                >
                  <Plus size={12} aria-hidden="true" /> 添加验收
                </button>
              </summary>
              <div className="prd-table-scroll prd-doc-table-wrap">
                <table className="prd-spec-table prd-doc-table">
                  <thead>
                    <tr><th>编号</th><th>Given (前置)</th><th>When (操作)</th><th>Then (结果)</th><th>具体数值示例</th><th>关联编号</th><th aria-label="操作" /></tr>
                  </thead>
                  <tbody>
                    {spec.criteria.map((entry, idx) => (
                      <tr key={entry.id}>
                        <td className="prd-cell-code">{entry.id}</td>
                        <td><input type="text" aria-label={`${entry.id} Given`} value={entry.given} onChange={e => updateRequirement(req.id, r => syncRequirementCriteria(r, r.specification!.criteria.map((it, i) => i === idx ? { ...it, given: e.target.value } : it)))} /></td>
                        <td><input type="text" aria-label={`${entry.id} When`} value={entry.when} onChange={e => updateRequirement(req.id, r => syncRequirementCriteria(r, r.specification!.criteria.map((it, i) => i === idx ? { ...it, when: e.target.value } : it)))} /></td>
                        <td><input type="text" aria-label={`${entry.id} Then`} value={entry.then} onChange={e => updateRequirement(req.id, r => syncRequirementCriteria(r, r.specification!.criteria.map((it, i) => i === idx ? { ...it, then: e.target.value } : it)))} /></td>
                        <td><input type="text" aria-label={`${entry.id} 数值示例`} value={entry.example} onChange={e => updateRequirement(req.id, r => syncRequirementCriteria(r, r.specification!.criteria.map((it, i) => i === idx ? { ...it, example: e.target.value } : it)))} /></td>
                        <td><input type="text" aria-label={`${entry.id} 关联编号`} value={entry.refs.join(', ')} onChange={e => updateRequirement(req.id, r => syncRequirementCriteria(r, r.specification!.criteria.map((it, i) => i === idx ? { ...it, refs: e.target.value.split(/[,，/\s]+/).map(s => s.trim()).filter(Boolean) } : it)))} /></td>
                        <td>
                          {spec.criteria.length > 1 && (
                            <button type="button" className="prd-row-del-btn" aria-label={`删除验收 ${entry.id}`} onClick={() => updateRequirement(req.id, r => syncRequirementCriteria(r, r.specification!.criteria.filter((_, i) => i !== idx)))}><Trash2 size={13} aria-hidden="true" /></button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </div>
        ) : (
          <details className="prd-doc-spec-details" open>
            <summary>
              <ChevronRight size={14} className="prd-doc-chevron" aria-hidden="true" />
              <span>验收标准</span>
              <small className="prd-doc-count">{req.acceptance.length}</small>
              <button
                type="button"
                className="prd-doc-inline-add"
                disabled={busy}
                onClick={e => { e.preventDefault(); e.stopPropagation(); insertSpecRow(req.id, 'criteria') }}
              >
                <Plus size={12} aria-hidden="true" /> 添加验收项
              </button>
            </summary>
            <div className="prd-table-scroll prd-doc-table-wrap">
              <table className="prd-spec-table prd-doc-table">
                <thead><tr><th>编号</th><th>验收结果</th><th aria-label="操作" /></tr></thead>
                <tbody>
                  {req.acceptance.map((acc, idx) => (
                    <tr key={acc.id}>
                      <td className="prd-cell-code">{acc.id}</td>
                      <td><input type="text" aria-label={`${acc.id} 验收内容`} value={acc.text} onChange={e => updateRequirement(req.id, r => ({ ...r, acceptance: r.acceptance.map((it, i) => i === idx ? { ...it, text: e.target.value } : it) }))} /></td>
                      <td>
                        {req.acceptance.length > 1 && (
                          <button type="button" className="prd-row-del-btn" aria-label={`删除验收 ${acc.id}`} onClick={() => updateRequirement(req.id, r => ({ ...r, acceptance: r.acceptance.filter((_, i) => i !== idx) }))}><Trash2 size={13} aria-hidden="true" /></button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </article>
    )
  }

  return (
    <div ref={editorRootRef} className="prd-online-editor prd-doc-editor" role="region" aria-label="在线结构化 PRD 编辑器">
      <div className="prd-doc-toolbar">
        <div className="prd-doc-toolbar-left">
          <button
            type="button"
            className="prd-bar-icon-btn"
            aria-label="切换文档大纲"
            aria-expanded={outlineOpen}
            title="目录大纲"
            onClick={() => setOutlineOpen(v => !v)}
          >
            <ListTree size={14} aria-hidden="true" />
            <span>目录</span>
          </button>
          <button type="button" className="prd-bar-icon-btn" aria-label="撤销文档修改" title="撤销" disabled={!past.length || busy} onClick={undo}>
            <Undo2 size={14} aria-hidden="true" />
          </button>
          <button type="button" className="prd-bar-icon-btn" aria-label="重做文档修改" title="重做" disabled={!future.length || busy} onClick={redo}>
            <Redo2 size={14} aria-hidden="true" />
          </button>
          <div className="prd-doc-insert-anchor">
            <button
              ref={insertTriggerRef}
              type="button"
              className="prd-bar-icon-btn"
              aria-haspopup="menu"
              aria-expanded={insertMenuOpen}
              disabled={busy}
              onClick={() => setInsertMenuOpen(v => !v)}
            >
              <Plus size={14} aria-hidden="true" />
              <span>插入</span>
            </button>
            {insertMenuOpen && (
              <div ref={insertMenuRef} className="prd-doc-insert-popover" role="menu" aria-label="插入文档块">
                <button type="button" role="menuitem" onClick={handleInsertNewModule}>
                  <FolderPlus size={14} aria-hidden="true" /><span>新建功能模块</span>
                </button>
                <button type="button" role="menuitem" onClick={() => handleInsertFunctionInCurrentBlock()}>
                  <FilePlus2 size={14} aria-hidden="true" /><span>在当前模块新增功能点</span>
                </button>
                {targetReqForInsert && isV2 && (
                  <>
                    <div className="prd-doc-menu-divider" role="separator" />
                    <span className="prd-doc-menu-caption">插入到「{targetReqForInsert.title || targetReqForInsert.id}」</span>
                    <button type="button" role="menuitem" onClick={() => insertSpecRow(targetReqForInsert.id, 'field')}>
                      <Table2 size={14} aria-hidden="true" /><span>字段规格行</span>
                    </button>
                    <button type="button" role="menuitem" onClick={() => insertSpecRow(targetReqForInsert.id, 'transition')}>
                      <GitBranch size={14} aria-hidden="true" /><span>状态流转行</span>
                    </button>
                    <button type="button" role="menuitem" onClick={() => insertSpecRow(targetReqForInsert.id, 'rule')}>
                      <ShieldCheck size={14} aria-hidden="true" /><span>业务规则行</span>
                    </button>
                    <button type="button" role="menuitem" onClick={() => insertSpecRow(targetReqForInsert.id, 'exception')}>
                      <AlertTriangle size={14} aria-hidden="true" /><span>异常场景行</span>
                    </button>
                    <button type="button" role="menuitem" onClick={() => insertSpecRow(targetReqForInsert.id, 'permission')}>
                      <Lock size={14} aria-hidden="true" /><span>权限矩阵行</span>
                    </button>
                    <button type="button" role="menuitem" onClick={() => insertSpecRow(targetReqForInsert.id, 'criteria')}>
                      <CheckSquare size={14} aria-hidden="true" /><span>GWT 验收标准行</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
          <div className="prd-doc-search-box">
            <Search size={13} aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索文档内容"
              value={searchQuery}
              placeholder="查找功能或字段…"
              onChange={e => setSearchQuery(e.target.value)}
            />
            {normalizedSearch && (
              <small className="prd-doc-search-count">{matchedRequirements.length} 处</small>
            )}
          </div>
        </div>

        <div className="prd-online-bar-actions">
          <span className={`prd-validation-pill${validation.valid ? ' is-valid' : ' is-invalid'}`} role="status">
            {validation.valid
              ? <><CheckCircle2 size={13} aria-hidden="true" />{dirty ? '有未保存更改 · 校验通过' : '结构校验通过'}</>
              : <><AlertTriangle size={13} aria-hidden="true" /> {validation.errors.length} 处校验问题</>}
          </span>
          <button type="button" className="requirements-primary-action" disabled={!validation.valid || busy || !!savingMode} onClick={() => void submit('in-place')}>
            <Save size={14} aria-hidden="true" />
            <span>{savingMode === 'in-place' ? '保存中…' : '保存在线文档'}</span>
          </button>
          <button type="button" disabled={!validation.valid || busy || !!savingMode} onClick={() => void submit('new-revision')}>
            <FilePlus2 size={14} aria-hidden="true" />
            <span>{savingMode === 'new-revision' ? '保存中…' : '另存为新修订'}</span>
          </button>
          <button type="button" disabled={busy || !!savingMode} onClick={onCancel}>
            <X size={14} aria-hidden="true" />
            <span>退出编辑</span>
          </button>
        </div>
      </div>

      {normalizedSearch && matchedRequirements.length > 0 && (
        <div className="prd-doc-search-hits" role="region" aria-label="文档搜索命中列表">
          <span>定位命中：</span>
          {matchedRequirements.map(req => (
            <button
              key={req.id}
              type="button"
              className="prd-chip-btn"
              onClick={() => { setActiveReqId(req.id); jumpToTarget(`[data-doc-req="${req.id}"]`) }}
            >
              {req.title || req.id}
            </button>
          ))}
        </div>
      )}

      {(!validation.valid || serverError) && (
        <div className="prd-validation-alert" role="alert">
          {serverError && <p><strong>服务端校验提示：</strong>{serverError}</p>}
          {!validation.valid && (
            <ul>
              {validation.errors.map((err, index) => <li key={index}>{err}</li>)}
            </ul>
          )}
        </div>
      )}

      <div className={`prd-doc-shell${outlineOpen ? '' : ' is-outline-hidden'}`}>
        {outlineOpen && (
          <aside className="prd-doc-outline" aria-label="在线文档大纲">
            <div className="prd-doc-outline-head">
              <ListTree size={14} aria-hidden="true" />
              <strong>文档大纲</strong>
            </div>
            <nav aria-label="文档大纲">
              <ul className="prd-doc-outline-list">
                <li>
                  <button type="button" onClick={() => jumpToTarget('[data-doc-section="meta"]')}>
                    文档标题与摘要
                  </button>
                </li>
                {Array.from(modules, ([moduleName, pages]) => (
                  <li key={moduleName} className="prd-doc-outline-module">
                    <button type="button" className="is-module" onClick={() => jumpToTarget(`[data-doc-module="${CSS.escape(moduleName)}"]`)}>
                      {moduleName}
                    </button>
                    <ul>
                      {pages.flatMap(page => page.requirements).map(req => (
                        <li key={req.id}>
                          <button
                            type="button"
                            className={activeReqId === req.id ? 'is-active' : undefined}
                            onClick={() => { setActiveReqId(req.id); jumpToTarget(`[data-doc-req="${req.id}"]`) }}
                          >
                            {req.title || req.id}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </nav>
            <button type="button" className="prd-doc-outline-add" disabled={busy} onClick={handleInsertNewModule}>
              <FolderPlus size={13} aria-hidden="true" />
              <span>新建功能模块</span>
            </button>
          </aside>
        )}

        <div className="prd-doc-paper">
          <section className="prd-doc-hero" data-doc-section="meta" aria-label="文档标题与摘要">
            <label htmlFor="prd-online-title" className="requirements-sr-only">PRD 文档标题</label>
            <input
              id="prd-online-title"
              aria-label="PRD 文档标题"
              type="text"
              className="prd-doc-h1-input"
              value={draft.title}
              disabled={busy}
              placeholder="输入 PRD 文档标题…"
              onChange={e => updateDraft(prev => ({ ...prev, title: e.target.value }))}
            />
            <div className="prd-doc-meta-row" aria-label="文档统计信息">
              <span>{isV2 ? '双模板规范 v2' : '标准 PRD'}</span>
              <span>{stats.moduleCount} 个模块</span>
              <span>{stats.requirementCount} 项功能</span>
              <span>约 {stats.charCount} 字</span>
              <span className="prd-doc-hint-chip">空行输入 / 快捷插入 · Ctrl+S 保存</span>
            </div>
            <div className="prd-doc-callout">
              <label htmlFor="prd-online-summary" className="prd-doc-callout-label">文档摘要与目标范围</label>
              <AutoGrowTextarea
                id="prd-online-summary"
                aria-label="文档背景与摘要"
                className="prd-doc-callout-input"
                value={draft.summary}
                disabled={busy}
                placeholder="概述本期业务背景、建设目标与影响边界…"
                onChange={e => updateDraft(prev => ({ ...prev, summary: e.target.value }))}
              />
            </div>
          </section>

          <div className="prd-doc-body">
            {Array.from(modules, ([moduleName, pages]) => (
              <section key={moduleName} className="prd-doc-module-section" data-doc-module={moduleName}>
                {pages.map(({ block, requirements }) => (
                  <div key={block.id} className="prd-doc-block-group">
                    <header className="prd-doc-h2-row">
                      <div className="prd-doc-h2-inputs">
                        <input
                          type="text"
                          className="prd-doc-h2-input"
                          aria-label={`${block.id} 模块名称`}
                          value={block.module ?? moduleName}
                          disabled={busy}
                          onChange={e => updateDraft(prev => ({
                            ...prev,
                            blocks: prev.blocks.map(b => b.id === block.id ? { ...b, module: e.target.value } : b),
                          }))}
                          placeholder="模块名称…"
                        />
                        <input
                          type="text"
                          className="prd-doc-subtitle-input"
                          aria-label={`${block.id} 页面区块标题`}
                          value={block.title}
                          disabled={busy}
                          onChange={e => updateDraft(prev => ({
                            ...prev,
                            blocks: prev.blocks.map(b => b.id === block.id ? { ...b, title: e.target.value } : b),
                          }))}
                          placeholder="页面或子区块说明…"
                        />
                      </div>
                      <button
                        type="button"
                        className="prd-doc-inline-add"
                        disabled={busy}
                        onClick={() => handleInsertFunctionInCurrentBlock(block.id)}
                      >
                        <Plus size={12} aria-hidden="true" /> 新增功能
                      </button>
                    </header>

                    <div className="prd-doc-func-stack">
                      {requirements.map((req, pos) => renderRequirementDocBlock(req, block.id, pos, requirements.length))}
                    </div>
                  </div>
                ))}
              </section>
            ))}

            {unassigned.length > 0 && (
              <section className="prd-doc-module-section">
                <h2 className="prd-doc-h2-static">其他功能</h2>
                <div className="prd-doc-func-stack">
                  {unassigned.map((req, pos) => renderRequirementDocBlock(req, '', pos, unassigned.length))}
                </div>
              </section>
            )}

            <div className="prd-doc-bottom-insert">
              <button type="button" className="prd-doc-bottom-btn" disabled={busy} onClick={handleInsertNewModule}>
                <FolderPlus size={14} aria-hidden="true" />
                <span>添加新功能模块</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

