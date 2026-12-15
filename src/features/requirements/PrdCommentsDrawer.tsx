import * as React from 'react'
import { Check, MessageSquare, RotateCcw, Send, Sparkles, X } from 'lucide-react'
import type { PrdRequirement, RequirementDocComment, RequirementDocCommentAnchor } from '../../../shared/requirements'
import { FilterSelect } from '../../components/FilterSelect'

interface PrdCommentsDrawerProps {
  open: boolean
  busy: boolean
  canRefine: boolean
  comments: RequirementDocComment[]
  requirements: PrdRequirement[]
  focusRequirementId?: string
  focusCommentId?: string
  onClose: () => void
  onAddComment: (anchor: RequirementDocCommentAnchor, body: string) => Promise<void>
  onReplyComment: (commentId: string, body: string) => Promise<void>
  onToggleStatus: (commentId: string, nextStatus: 'open' | 'resolved') => Promise<void>
  onRefineWithComments?: (requirementId: string, commentIds: string[]) => void
  onLocateInlineComment?: (commentId: string) => void
}

export function PrdCommentsDrawer({
  open,
  busy,
  canRefine,
  comments,
  requirements,
  focusRequirementId,
  focusCommentId,
  onClose,
  onAddComment,
  onReplyComment,
  onToggleStatus,
  onRefineWithComments,
  onLocateInlineComment,
}: PrdCommentsDrawerProps) {
  const [statusFilter, setStatusFilter] = React.useState<'all' | 'open' | 'resolved'>('open')
  const [scopeReqId, setScopeReqId] = React.useState<string>(focusRequirementId ?? 'all')
  const [draftBody, setDraftBody] = React.useState('')
  const [replyDrafts, setReplyDrafts] = React.useState<Record<string, string>>({})
  const [error, setError] = React.useState('')

  React.useEffect(() => {
    if (open) {
      setScopeReqId(focusRequirementId || 'all')
      setError('')
    }
  }, [open, focusRequirementId])

  if (!open) return null

  const filtered = comments.filter(item => {
    if (statusFilter !== 'all' && item.status !== statusFilter) return false
    if (scopeReqId !== 'all' && item.anchor.requirementId !== scopeReqId) return false
    return true
  })

  const activeRequirement = scopeReqId !== 'all' ? requirements.find(r => r.id === scopeReqId) : undefined
  const openScopedComments = activeRequirement
    ? comments.filter(c => c.status === 'open' && c.anchor.requirementId === activeRequirement.id)
    : []

  const submitNew = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!draftBody.trim() || busy) return
    setError('')
    const anchor: RequirementDocCommentAnchor = activeRequirement
      ? { kind: 'requirement', requirementId: activeRequirement.id, label: activeRequirement.title }
      : { kind: 'prd', label: '整份 PRD 文档' }
    try {
      await onAddComment(anchor, draftBody.trim())
      setDraftBody('')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '发表批注失败')
    }
  }

  const submitReply = async (commentId: string) => {
    const text = (replyDrafts[commentId] ?? '').trim()
    if (!text || busy) return
    setError('')
    try {
      await onReplyComment(commentId, text)
      setReplyDrafts(prev => ({ ...prev, [commentId]: '' }))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '回复批注失败')
    }
  }

  return <aside className="prd-comments-drawer" aria-label="在线文档评审批注">
    <header className="prd-comments-head">
      <div>
        <h3><MessageSquare size={15} aria-hidden="true" /> 评审批注 ({comments.filter(c => c.status === 'open').length} 未解决)</h3>
        <small>异步块级批注，支持一键汇总至局部 AI 改写</small>
      </div>
      <button type="button" className="prd-icon-btn" aria-label="关闭批注面板" onClick={onClose}>
        <X size={16} aria-hidden="true" />
      </button>
    </header>

    <div className="prd-comments-filters">
      <FilterSelect
        label="按功能筛选批注"
        value={scopeReqId}
        options={[
          { value: 'all', label: '全部章节 / 功能' },
          ...requirements.map(r => ({ value: r.id, label: r.title })),
        ]}
        onChange={setScopeReqId}
      />
      <FilterSelect
        label="按状态筛选批注"
        value={statusFilter}
        options={[
          { value: 'open', label: '未解决' },
          { value: 'resolved', label: '已解决' },
          { value: 'all', label: '全部状态' },
        ]}
        onChange={v => setStatusFilter(v as 'all' | 'open' | 'resolved')}
      />
    </div>

    {canRefine && activeRequirement && openScopedComments.length > 0 && onRefineWithComments && (
      <div className="prd-comments-ai-banner">
        <span>「{activeRequirement.title}」有 {openScopedComments.length} 条未解决批注</span>
        <button
          type="button"
          className="requirements-primary-action"
          disabled={busy}
          onClick={() => onRefineWithComments(activeRequirement.id, openScopedComments.map(c => c.id))}
        >
          <Sparkles size={13} aria-hidden="true" />
          <span>按批注 AI 局部改写</span>
        </button>
      </div>
    )}

    <form className="prd-comment-composer" onSubmit={submitNew}>
      <label htmlFor="prd-new-comment">
        新增批注（锚点：{activeRequirement ? activeRequirement.title : '整份 PRD 文档'}）
      </label>
      <textarea
        id="prd-new-comment"
        rows={3}
        maxLength={4000}
        disabled={busy}
        value={draftBody}
        placeholder="记录评审意见、缺失规则或字段疑问…"
        onChange={e => setDraftBody(e.target.value)}
      />
      <button type="submit" className="requirements-primary-action" disabled={busy || !draftBody.trim()}>
        <Send size={13} aria-hidden="true" /> 发表批注
      </button>
    </form>

    {error && <p role="alert" className="requirements-error">{error}</p>}

    <div className="prd-comments-list">
      {filtered.length === 0 && <p className="prd-comments-empty">当前筛选条件下暂无批注。</p>}
      {filtered.map(comment => (
        <article key={comment.id} className={`prd-comment-thread is-${comment.status}${focusCommentId === comment.id ? ' is-focused' : ''}`}>
          <header className="prd-comment-thread-head">
            <div>
              <span className="prd-comment-anchor-badge">{comment.anchor.label}</span>
              <strong>@{comment.authorLogin}</strong>
              <time dateTime={comment.createdAt}>{new Date(comment.createdAt).toLocaleString()}</time>
            </div>
            <button
              type="button"
              className="prd-comment-status-btn"
              disabled={busy}
              onClick={() => void onToggleStatus(comment.id, comment.status === 'open' ? 'resolved' : 'open')}
            >
              {comment.status === 'open'
                ? <><Check size={12} aria-hidden="true" /> 标为已解决</>
                : <><RotateCcw size={12} aria-hidden="true" /> 重新打开</>}
            </button>
          </header>
          {comment.anchor.quote && (
            <button
              type="button"
              className="prd-comment-quote-chip"
              title="点击定位正文中的划词批注"
              onClick={() => onLocateInlineComment?.(comment.id)}
            >
              “{comment.anchor.quote}”
            </button>
          )}
          <p className="prd-comment-body">{comment.body}</p>
          {comment.replies.length > 0 && (
            <ul className="prd-comment-replies">
              {comment.replies.map(reply => (
                <li key={reply.id}>
                  <strong>@{reply.authorLogin}</strong>
                  <time dateTime={reply.createdAt}>{new Date(reply.createdAt).toLocaleTimeString()}</time>
                  <p>{reply.body}</p>
                </li>
              ))}
            </ul>
          )}
          <div className="prd-reply-row">
            <input
              type="text"
              aria-label={`回复 @${comment.authorLogin} 的批注`}
              value={replyDrafts[comment.id] ?? ''}
              disabled={busy}
              placeholder="回复此批注…"
              onChange={e => setReplyDrafts(prev => ({ ...prev, [comment.id]: e.target.value }))}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void submitReply(comment.id) } }}
            />
            <button type="button" disabled={busy || !(replyDrafts[comment.id] ?? '').trim()} onClick={() => void submitReply(comment.id)}>
              回复
            </button>
          </div>
        </article>
      ))}
    </div>
  </aside>
}
