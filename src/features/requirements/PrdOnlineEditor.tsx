import * as React from 'react'
import { AlertTriangle, CheckCircle2, FilePlus2, Plus, Redo2, Save, Trash2, Undo2, X } from 'lucide-react'
import { prdSections } from '../../../shared/prd-sections'
import { prdFunctionCode } from '../../../shared/prd-template'
import type { PrdFieldChange, PrdFunctionSpecification, PrdRequirement, StructuredPrd } from '../../../shared/requirements'
import { FilterSelect } from '../../components/FilterSelect'
import {
  addRequirementToBlock,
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

export function PrdOnlineEditor({ initialPrd, sourceIds, busy, onSave, onCancel }: PrdOnlineEditorProps) {
  const [draft, setDraft] = React.useState<StructuredPrd>(() => structuredClone(initialPrd))
  const [past, setPast] = React.useState<StructuredPrd[]>([])
  const [future, setFuture] = React.useState<StructuredPrd[]>([])
  const [savingMode, setSavingMode] = React.useState<'in-place' | 'new-revision' | null>(null)
  const [serverError, setServerError] = React.useState('')

  const isV2 = draft.templateVersion === 2
  const validation = React.useMemo(() => validateDraftPrdClient(draft), [draft])
  const { modules, unassigned } = React.useMemo(() => prdSections(draft), [draft])

  const updateDraft = React.useCallback((mutate: (prev: StructuredPrd) => StructuredPrd) => {
    setDraft(prev => {
      const next = mutate(prev)
      setPast(stack => [...stack.slice(-29), structuredClone(prev)])
      setFuture([])
      return next
    })
    setServerError('')
  }, [])

  const undo = React.useCallback(() => {
    setPast(stack => {
      if (!stack.length) return stack
      const previous = stack[stack.length - 1]
      setFuture(f => [structuredClone(draft), ...f.slice(0, 29)])
      setDraft(previous)
      return stack.slice(0, -1)
    })
  }, [draft])

  const redo = React.useCallback(() => {
    setFuture(stack => {
      if (!stack.length) return stack
      const next = stack[0]
      setPast(p => [...p.slice(-29), structuredClone(draft)])
      setDraft(next)
      return stack.slice(1)
    })
  }, [draft])

  const updateRequirement = (reqId: string, updater: (req: PrdRequirement) => PrdRequirement) => {
    updateDraft(prev => ({
      ...prev,
      requirements: prev.requirements.map(item => item.id === reqId ? updater(item) : item),
    }))
  }

  const removeRequirement = (reqId: string) => {
    if (draft.requirements.length <= 1) return
    updateDraft(prev => ({
      ...prev,
      requirements: prev.requirements.filter(item => item.id !== reqId),
      blocks: prev.blocks.map(block => ({ ...block, requirementIds: block.requirementIds.filter(id => id !== reqId) })),
    }))
  }

  const submit = async (editMode: 'in-place' | 'new-revision') => {
    if (!validation.valid || busy || savingMode) return
    setSavingMode(editMode)
    setServerError('')
    try {
      await onSave(draft, editMode)
    } catch (caught) {
      setServerError(caught instanceof Error ? caught.message : '保存 PRD 失败')
    } finally {
      setSavingMode(null)
    }
  }

  const renderRequirementEditor = (req: PrdRequirement) => {
    const reqIndex = draft.requirements.findIndex(item => item.id === req.id)
    const featureCode = prdFunctionCode(Math.max(0, reqIndex))
    const spec = req.specification
    const unifiedFields = isV2 && spec ? readUnifiedFields(req) : []

    return <article key={req.id} className="prd-online-card" data-prd-requirement={req.id}>
      <header className="prd-online-card-head">
        <div className="prd-online-card-title-row">
          <span className="prd-code-chip">{isV2 ? featureCode : req.id}</span>
          <input
            type="text"
            aria-label={`${req.id} 功能名称`}
            className="prd-inline-heading-input"
            value={req.title}
            disabled={busy}
            onChange={e => updateRequirement(req.id, r => ({ ...r, title: e.target.value }))}
            placeholder="输入功能名称"
          />
        </div>
        {draft.requirements.length > 1 && (
          <button
            type="button"
            className="prd-icon-danger-btn"
            aria-label={`删除功能 ${req.title}`}
            title="删除该功能"
            disabled={busy}
            onClick={() => removeRequirement(req.id)}
          >
            <Trash2 size={14} aria-hidden="true" />
          </button>
        )}
      </header>

      <div className="prd-online-fields-grid">
        <div className="prd-online-field">
          <label htmlFor={`prd-scenario-${req.id}`}>对应场景</label>
          <input
            id={`prd-scenario-${req.id}`}
            type="text"
            value={req.scenario ?? ''}
            disabled={busy}
            onChange={e => updateRequirement(req.id, r => ({ ...r, scenario: e.target.value }))}
            placeholder="描述触发此功能的角色与业务场景"
          />
        </div>
        <div className="prd-online-field">
          <label htmlFor={`prd-cap-${req.id}`}>功能概述（可选）</label>
          <input
            id={`prd-cap-${req.id}`}
            type="text"
            value={req.capability ?? ''}
            disabled={busy}
            onChange={e => {
              const value = e.target.value
              updateRequirement(req.id, r => value.trim() ? { ...r, capability: value } : { ...r, capability: undefined })
            }}
            placeholder="一句话概括核心业务价值"
          />
        </div>
        <div className="prd-online-field prd-online-field-wide">
          <label htmlFor={`prd-desc-${req.id}`}>功能描述（每行一条核心要点）</label>
          <textarea
            id={`prd-desc-${req.id}`}
            rows={3}
            value={req.description}
            disabled={busy}
            onChange={e => updateRequirement(req.id, r => ({ ...r, description: e.target.value }))}
          />
        </div>
      </div>

      {isV2 && spec ? (
        <div className="prd-spec-tables-stack">
          {/* 1. Fields Table */}
          <section className="prd-spec-table-section" aria-label={`${req.title} 字段规格`}>
            <div className="prd-spec-table-head">
              <h4>字段规格 ({unifiedFields.length})</h4>
              <button
                type="button"
                className="prd-table-add-btn"
                disabled={busy}
                onClick={() => {
                  const id = nextSpecCode(draft, 'FLD')
                  updateRequirement(req.id, r => syncRequirementFields(r, [
                    ...readUnifiedFields(r),
                    { id, name: '新字段', description: '', type: '字符串', required: '待确认', source: '用户输入', change: '新增', options: [] },
                  ]))
                }}
              >
                <Plus size={13} aria-hidden="true" /> 新增字段
              </button>
            </div>
            {unifiedFields.length > 0 && (
              <div className="prd-table-scroll">
                <table className="prd-spec-table">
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
          </section>

          {/* 2. Transitions Table */}
          <section className="prd-spec-table-section" aria-label={`${req.title} 状态流转`}>
            <div className="prd-spec-table-head">
              <h4>状态流转 ({spec.transitions.length})</h4>
              <button
                type="button"
                className="prd-table-add-btn"
                disabled={busy}
                onClick={() => {
                  const id = nextSpecCode(draft, 'TR')
                  updateRequirement(req.id, r => ({
                    ...r,
                    specification: {
                      ...r.specification!,
                      transitions: [...r.specification!.transitions, { id, from: '待处理', to: '已完成', event: '用户提交', precondition: '参数校验通过', role: '操作员', effects: '更新记录状态' }],
                    },
                  }))
                }}
              >
                <Plus size={13} aria-hidden="true" /> 新增流转
              </button>
            </div>
            {spec.transitions.length > 0 && (
              <div className="prd-table-scroll">
                <table className="prd-spec-table">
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
          </section>

          {/* 3. Business Rules Table */}
          <section className="prd-spec-table-section" aria-label={`${req.title} 业务规则`}>
            <div className="prd-spec-table-head">
              <h4>业务规则 ({spec.rules.length})</h4>
              <button
                type="button"
                className="prd-table-add-btn"
                disabled={busy}
                onClick={() => {
                  const id = nextSpecCode(draft, 'BR')
                  updateRequirement(req.id, r => ({
                    ...r,
                    specification: {
                      ...r.specification!,
                      rules: [...r.specification!.rules, { id, kind: '校验规则', business: '待补充业务规则', detail: '待补充技术校验细节', validation: '双端', scope: req.title, businessVisible: true }],
                    },
                  }))
                }}
              >
                <Plus size={13} aria-hidden="true" /> 新增规则
              </button>
            </div>
            <div className="prd-table-scroll">
              <table className="prd-spec-table">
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
          </section>

          {/* 4. Exceptions Table */}
          <section className="prd-spec-table-section" aria-label={`${req.title} 异常场景`}>
            <div className="prd-spec-table-head">
              <h4>异常场景与边界 ({spec.exceptions.length})</h4>
              <button
                type="button"
                className="prd-table-add-btn"
                disabled={busy}
                onClick={() => {
                  const id = nextSpecCode(draft, 'EX')
                  updateRequirement(req.id, r => ({
                    ...r,
                    specification: {
                      ...r.specification!,
                      exceptions: [...r.specification!.exceptions, { id, condition: '触发异常条件', outcome: '系统给出明确提示', dataImpact: '只读保留' }],
                    },
                  }))
                }}
              >
                <Plus size={13} aria-hidden="true" /> 新增异常
              </button>
            </div>
            <div className="prd-table-scroll">
              <table className="prd-spec-table">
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
          </section>

          {/* 5. Permissions Table */}
          <section className="prd-spec-table-section" aria-label={`${req.title} 权限矩阵`}>
            <div className="prd-spec-table-head">
              <h4>权限矩阵 ({spec.permissions.length})</h4>
              <button
                type="button"
                className="prd-table-add-btn"
                disabled={busy}
                onClick={() => {
                  const id = nextSpecCode(draft, 'RM')
                  updateRequirement(req.id, r => ({
                    ...r,
                    specification: {
                      ...r.specification!,
                      permissions: [...r.specification!.permissions, { id, role: '运营人员', operation: '执行功能操作', availability: '可用', scope: '本租户数据' }],
                    },
                  }))
                }}
              >
                <Plus size={13} aria-hidden="true" /> 新增权限
              </button>
            </div>
            <div className="prd-table-scroll">
              <table className="prd-spec-table">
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
          </section>

          {/* 6. GWT Criteria Table */}
          <section className="prd-spec-table-section" aria-label={`${req.title} 验收标准`}>
            <div className="prd-spec-table-head">
              <h4>GWT 验收标准 ({spec.criteria.length})</h4>
              <button
                type="button"
                className="prd-table-add-btn"
                disabled={busy}
                onClick={() => {
                  const id = nextSpecCode(draft, 'AC')
                  const acceptanceId = nextSpecCode(draft, 'ACC')
                  updateRequirement(req.id, r => syncRequirementCriteria(r, [
                    ...r.specification!.criteria,
                    { id, acceptanceId, given: '用户已进入当前功能页面', when: '提交有效请求', then: '系统成功处理并展示反馈', example: '响应耗时 <= 2 秒，返回 1 条记录', refs: [featureCode] },
                  ]))
                }}
              >
                <Plus size={13} aria-hidden="true" /> 新增验收标准
              </button>
            </div>
            <div className="prd-table-scroll">
              <table className="prd-spec-table">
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
          </section>
        </div>
      ) : (
        <section className="prd-spec-table-section" aria-label={`${req.title} 验收项`}>
          <div className="prd-spec-table-head">
            <h4>验收标准 ({req.acceptance.length})</h4>
            <button
              type="button"
              className="prd-table-add-btn"
              disabled={busy}
              onClick={() => updateRequirement(req.id, r => ({ ...r, acceptance: [...r.acceptance, { id: nextSpecCode(draft, 'ACC'), text: '待补充验收结果' }] }))}
            >
              <Plus size={13} aria-hidden="true" /> 新增验收项
            </button>
          </div>
          <div className="prd-table-scroll">
            <table className="prd-spec-table">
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
        </section>
      )}
    </article>
  }

  return <div className="prd-online-editor" role="region" aria-label="在线结构化 PRD 编辑器">
    <div className="prd-online-bar">
      <div className="prd-online-bar-left">
        <span className={`prd-validation-pill${validation.valid ? ' is-valid' : ' is-invalid'}`} role="status">
          {validation.valid
            ? <><CheckCircle2 size={14} aria-hidden="true" /> 结构与双模板校验通过</>
            : <><AlertTriangle size={14} aria-hidden="true" /> 发现 {validation.errors.length} 处校验问题</>}
        </span>
        <button type="button" className="prd-bar-icon-btn" aria-label="撤销文档修改" title="撤销" disabled={!past.length || busy} onClick={undo}>
          <Undo2 size={14} aria-hidden="true" />
        </button>
        <button type="button" className="prd-bar-icon-btn" aria-label="重做文档修改" title="重做" disabled={!future.length || busy} onClick={redo}>
          <Redo2 size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="prd-online-bar-actions">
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

    <section className="prd-online-meta-card" aria-label="文档标题与摘要">
      <div className="prd-online-field">
        <label htmlFor="prd-online-title">PRD 文档标题</label>
        <input
          id="prd-online-title"
          type="text"
          className="prd-doc-title-input"
          value={draft.title}
          disabled={busy}
          onChange={e => updateDraft(prev => ({ ...prev, title: e.target.value }))}
        />
      </div>
      <div className="prd-online-field">
        <label htmlFor="prd-online-summary">文档背景与摘要</label>
        <textarea
          id="prd-online-summary"
          rows={3}
          value={draft.summary}
          disabled={busy}
          onChange={e => updateDraft(prev => ({ ...prev, summary: e.target.value }))}
        />
      </div>
    </section>

    <div className="prd-online-modules">
      {Array.from(modules, ([moduleName, pages]) => (
        <section key={moduleName} className="prd-online-module">
          <h3 className="prd-online-module-title">模块：{moduleName}</h3>
          {pages.map(({ block, requirements }) => (
            <div key={block.id} className="prd-online-block">
              <div className="prd-online-block-head">
                <div>
                  <strong>页面区块：{block.title}</strong>
                  <small>{block.id}</small>
                </div>
                <button
                  type="button"
                  className="prd-table-add-btn"
                  disabled={busy}
                  onClick={() => updateDraft(prev => addRequirementToBlock(prev, block.id, sourceIds).prd)}
                >
                  <Plus size={13} aria-hidden="true" /> 新增功能
                </button>
              </div>
              <div className="prd-online-card-list">
                {requirements.map(renderRequirementEditor)}
              </div>
            </div>
          ))}
        </section>
      ))}
      {unassigned.length > 0 && (
        <section className="prd-online-module">
          <h3 className="prd-online-module-title">其他功能</h3>
          <div className="prd-online-card-list">
            {unassigned.map(renderRequirementEditor)}
          </div>
        </section>
      )}
    </div>
  </div>
}
