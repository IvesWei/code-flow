import { requirementReplyPageSize, type RequirementConversationEntry, type RequirementReplyPage, type RequirementTraceEntry } from '../../shared/requirements.js'

const titles = {
  'session.start': '开始模型会话', 'session.created': '已创建模型会话', 'session.resumed': '已恢复模型会话',
  request: '向模型发送请求', 'request.accepted': '模型已接收请求',
  'assistant.turn_start': '模型轮次开始', 'assistant.turn_end': '模型轮次结束',
  'assistant.message': 'AI 回复', 'assistant.partial': 'AI 回复（未完成）', 'assistant.usage': '模型用量',
  'tool.execution_start': '调用工具', 'tool.execution_complete': '工具返回',
  'session.compaction_start': '开始压缩上下文', 'session.compaction_complete': '上下文压缩结束',
  'session.truncation': '上下文被截断', 'session.idle': '模型会话空闲', 'session.error': '模型会话错误', 'session.finish': '模型会话结束',
} as const

export const traceKinds = Object.keys(titles)
export function replyPage(text: string, offset = 0): RequirementReplyPage {
  let position = 0, part = ''
  for (const character of text) {
    if (position === offset + requirementReplyPageSize) return { text: part, nextOffset: position }
    if (position++ >= offset) part += character
  }
  return { text: part }
}
const identifier = (value: unknown) => typeof value === 'string' && /^[\w./:-]{1,128}$/.test(value) ? value : undefined
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined

export function projectTraceEntry(entry: RequirementConversationEntry): RequirementTraceEntry | undefined {
  if (!Object.hasOwn(titles, entry.kind)) return
  const { body, kind } = entry
  const result: RequirementTraceEntry = { id: `${entry.conversationId}:${entry.sequence}`, at: entry.createdAt, conversationId: entry.conversationId, requestIndex: entry.requestIndex, kind, title: titles[kind as keyof typeof titles] }
  if (kind === 'session.start') result.detail = identifier(body.model)
  const attachments = Array.isArray(body.attachments) ? body.attachments.length : count(body.attachmentCount)
  if (kind === 'request' && attachments !== undefined) result.detail = `随附材料：${attachments} 份`
  if (kind === 'assistant.message' || kind === 'assistant.partial') {
    if (typeof body.content === 'string') {
      const page = replyPage(body.content)
      result.detail = page.text
      if (page.nextOffset) result.truncated = true
    }
  }
  if (kind === 'assistant.usage') result.detail = [['输入', count(body.inputTokens)], ['输出', count(body.outputTokens)]].filter(([, value]) => value !== undefined).map(([label, value]) => `${label} ${value} tokens`).join(' · ')
  if (kind.startsWith('tool.')) {
    result.toolCallId = identifier(body.toolCallId)
    if (kind === 'tool.execution_start' && identifier(body.toolName)) result.title = `调用工具：${body.toolName}`
    if (kind === 'tool.execution_complete' && typeof body.success === 'boolean') {
      result.title = body.success ? '工具执行成功' : '工具执行失败'
      if (!body.success) result.tone = 'error'
    }
  }
  if (kind === 'session.error' || kind === 'session.finish' && body.status === 'failed') result.tone = 'error'
  if (kind === 'assistant.partial' || kind === 'session.truncation' || kind === 'session.finish' && body.status === 'cancelled') result.tone = 'warning'
  if (kind === 'session.finish') result.detail = body.status === 'succeeded' ? '成功' : body.status === 'cancelled' ? '已取消' : body.status === 'failed' ? '失败' : undefined
  return result
}