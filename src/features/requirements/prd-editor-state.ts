import { prdFunctionCode, PrdTemplateError, validatePrdTemplate } from '../../../shared/prd-template'
import type { PrdFieldChange, PrdFunctionSpecification, PrdRequirement, StructuredPrd } from '../../../shared/requirements'

export interface UnifiedPrdFieldRow {
  id: string
  name: string
  description: string
  type: string
  required: '是' | '否' | '待确认'
  source: string
  change?: PrdFieldChange
  options: string[]
}

export function nextSpecCode(prd: StructuredPrd, prefix: 'FLD' | 'TR' | 'BR' | 'EX' | 'RM' | 'AC' | 'ACC' | 'REQ'): string {
  const used = new Set<string>()
  const pattern = new RegExp(`^${prefix}-(\\d+)$`)
  let maxNum = 0
  const track = (value: string) => {
    used.add(value)
    const match = pattern.exec(value)
    if (match) maxNum = Math.max(maxNum, Number(match[1]))
  }
  for (const req of prd.requirements) {
    track(req.id)
    for (const acc of req.acceptance) track(acc.id)
    if (req.specification) {
      for (const entry of [
        ...req.specification.fields,
        ...req.specification.transitions,
        ...req.specification.rules,
        ...req.specification.exceptions,
        ...req.specification.permissions,
        ...req.specification.criteria,
      ]) {
        track(entry.id)
      }
    }
  }
  let candidateNum = maxNum + 1
  let code = `${prefix}-${String(candidateNum).padStart(2, '0')}`
  while (used.has(code)) {
    candidateNum += 1
    code = `${prefix}-${String(candidateNum).padStart(2, '0')}`
  }
  return code
}

export function readUnifiedFields(req: PrdRequirement): UnifiedPrdFieldRow[] {
  const specFields = req.specification?.fields ?? []
  const simpleFields = req.fields ?? []
  return specFields.map((spec, index) => ({
    id: spec.id,
    name: spec.name,
    description: simpleFields[index]?.description ?? '',
    type: spec.type,
    required: spec.required,
    source: spec.source,
    ...(spec.change ? { change: spec.change } : {}),
    options: [...spec.options],
  }))
}

export function syncRequirementFields(req: PrdRequirement, rows: UnifiedPrdFieldRow[]): PrdRequirement {
  const nextFields = rows.map(row => ({ name: row.name, description: row.description }))
  const nextSpecFields: PrdFunctionSpecification['fields'] = rows.map(row => ({
    id: row.id,
    name: row.name,
    type: row.type,
    required: row.required,
    source: row.source,
    ...(row.change ? { change: row.change } : {}),
    options: row.options.map(item => item.trim()).filter(Boolean),
  }))
  return {
    ...req,
    fields: nextFields,
    ...(req.specification ? { specification: { ...req.specification, fields: nextSpecFields } } : {}),
  }
}

export function syncRequirementCriteria(
  req: PrdRequirement,
  criteria: PrdFunctionSpecification['criteria'],
): PrdRequirement {
  const acceptance = criteria.map(entry => ({ id: entry.acceptanceId, text: entry.then }))
  return {
    ...req,
    acceptance,
    ...(req.specification ? { specification: { ...req.specification, criteria } } : {}),
  }
}

export function addRequirementToBlock(
  prd: StructuredPrd,
  blockId: string,
  defaultSourceIds: string[],
): { prd: StructuredPrd; requirementId: string } {
  const nextPrd = structuredClone(prd)
  const block = nextPrd.blocks.find(item => item.id === blockId)
  if (!block) return { prd: nextPrd, requirementId: '' }
  const reqId = nextSpecCode(nextPrd, 'REQ')
  const accId = nextSpecCode(nextPrd, 'ACC')
  const featureCode = prdFunctionCode(nextPrd.requirements.length)
  const sourceIds = defaultSourceIds.length ? [defaultSourceIds[0]] : []

  const newReq: PrdRequirement = nextPrd.templateVersion === 2
    ? {
      id: reqId,
      title: '新增功能项',
      capability: '待补充该功能的核心业务目标',
      scenario: '待确认适用业务场景',
      description: '待补充功能交互与业务流程描述',
      fields: [],
      acceptance: [{ id: accId, text: '系统按预期完成处理并返回明确结果' }],
      sourceIds,
      specification: {
        fields: [],
        transitions: [],
        rules: [{
          id: nextSpecCode(nextPrd, 'BR'),
          kind: '校验规则',
          business: '待确认核心业务校验规则',
          detail: '前端与服务端按一致规则校验输入合法性',
          validation: '双端',
          scope: block.title,
          businessVisible: true,
        }],
        exceptions: [{
          id: nextSpecCode(nextPrd, 'EX'),
          condition: '接口调用失败或参数不合法',
          outcome: '给出明确中文提示并保留已填写内容',
          dataImpact: '只读保留',
        }],
        permissions: [{
          id: nextSpecCode(nextPrd, 'RM'),
          role: '业务操作员',
          operation: '执行本功能操作',
          availability: '待确认',
          scope: '待确认数据范围',
        }],
        criteria: [{
          id: nextSpecCode(nextPrd, 'AC'),
          acceptanceId: accId,
          given: '用户具备合法访问状态且处于目标页面',
          when: '提交合法参数触发该功能',
          then: '系统按预期完成处理并返回明确结果',
          example: '待确认具体数值示例',
          refs: [featureCode],
        }],
      },
    }
    : {
      id: reqId,
      title: '新增功能项',
      scenario: '待确认',
      description: '待补充功能描述',
      acceptance: [{ id: accId, text: '系统返回预期结果' }],
      sourceIds,
    }

  nextPrd.requirements.push(newReq)
  block.requirementIds.push(reqId)
  return { prd: nextPrd, requirementId: reqId }
}

export function addModuleBlock(
  prd: StructuredPrd,
  defaultSourceIds: string[],
  moduleName = '新功能模块',
  blockTitle = '新业务页面',
): { prd: StructuredPrd; blockId: string; requirementId: string } {
  const nextPrd = structuredClone(prd)
  const usedBlockIds = new Set(nextPrd.blocks.map(b => b.id))
  let num = nextPrd.blocks.length + 1
  let blockId = `B-${num}`
  while (usedBlockIds.has(blockId)) {
    num += 1
    blockId = `B-${num}`
  }
  nextPrd.blocks.push({
    id: blockId,
    module: moduleName,
    title: blockTitle,
    content: '待补充该页面或模块的核心职责说明',
    requirementIds: [],
    sourceIds: defaultSourceIds.length ? [defaultSourceIds[0]] : [],
  })
  const added = addRequirementToBlock(nextPrd, blockId, defaultSourceIds)
  return { prd: added.prd, blockId, requirementId: added.requirementId }
}

export function moveRequirementInBlock(
  prd: StructuredPrd,
  blockId: string,
  requirementId: string,
  delta: -1 | 1,
): StructuredPrd {
  const nextPrd = structuredClone(prd)
  const block = nextPrd.blocks.find(b => b.id === blockId)
  if (!block) return nextPrd
  const idx = block.requirementIds.indexOf(requirementId)
  const targetIdx = idx + delta
  if (idx < 0 || targetIdx < 0 || targetIdx >= block.requirementIds.length) return nextPrd
  const otherId = block.requirementIds[targetIdx]
  block.requirementIds[idx] = otherId
  block.requirementIds[targetIdx] = requirementId

  const reqA = nextPrd.requirements.findIndex(r => r.id === requirementId)
  const reqB = nextPrd.requirements.findIndex(r => r.id === otherId)
  if (reqA >= 0 && reqB >= 0) {
    const temp = nextPrd.requirements[reqA]
    nextPrd.requirements[reqA] = nextPrd.requirements[reqB]
    nextPrd.requirements[reqB] = temp
  }
  return nextPrd
}

export function countPrdStats(prd: StructuredPrd): {
  moduleCount: number
  requirementCount: number
  charCount: number
  fieldCount: number
  criteriaCount: number
} {
  const moduleNames = new Set(prd.blocks.map(b => b.module?.trim() || '未分组功能'))
  let charCount = (prd.title?.length ?? 0) + (prd.summary?.length ?? 0)
  let fieldCount = 0
  let criteriaCount = 0
  for (const req of prd.requirements) {
    charCount += (req.title?.length ?? 0) + (req.capability?.length ?? 0) + (req.scenario?.length ?? 0) + (req.description?.length ?? 0)
    fieldCount += req.specification ? req.specification.fields.length : (req.fields?.length ?? 0)
    criteriaCount += req.specification ? req.specification.criteria.length : req.acceptance.length
    if (req.specification) {
      for (const f of req.specification.fields) charCount += f.name.length + f.type.length + f.source.length
      for (const r of req.specification.rules) charCount += r.business.length + r.detail.length
      for (const e of req.specification.exceptions) charCount += e.condition.length + e.outcome.length
      for (const c of req.specification.criteria) charCount += c.given.length + c.when.length + c.then.length
    }
  }
  return {
    moduleCount: moduleNames.size,
    requirementCount: prd.requirements.length,
    charCount,
    fieldCount,
    criteriaCount,
  }
}

export function validateDraftPrdClient(prd: StructuredPrd): { valid: boolean; errors: string[] } {
  const errors: string[] = []
  if (!prd.title.trim()) errors.push('文档标题不能为空')
  if (!prd.summary.trim()) errors.push('文档摘要不能为空')
  if (!prd.requirements.length) errors.push('至少需要保留 1 条功能需求')
  for (const req of prd.requirements) {
    if (!req.title.trim()) errors.push(`功能 ${req.id} 的名称不能为空`)
    if (!req.description.trim()) errors.push(`功能 ${req.title || req.id} 的功能描述不能为空`)
    if (!req.acceptance.length) errors.push(`功能 ${req.title || req.id} 至少需要 1 条验收标准`)
  }
  if (prd.templateVersion === 2 && errors.length === 0) {
    try {
      validatePrdTemplate(prd)
    } catch (caught) {
      if (caught instanceof PrdTemplateError) errors.push(caught.message)
      else errors.push(caught instanceof Error ? caught.message : '双模板 PRD 校验失败')
    }
  }
  return { valid: errors.length === 0, errors }
}
