import * as React from 'react'
import { Check, History, MessageSquare, Sparkles, X } from 'lucide-react'
import type {
  PrdRequirement,
  RequirementDocComment,
  RequirementPrdRefinementCandidate,
} from '../../../shared/requirements'

interface PrdRefineModalProps {
  open: boolean
  busy: boolean
  requirement?: PrdRequirement
  openComments: RequirementDocComment[]
  baseCandidate?: RequirementPrdRefinementCandidate
  initialSelectedCommentIds?: string[]
  initialInstruction?: string
  onClose: () => void
  onSubmit: (payload: {
    requirementId: string
    instruction: string
    commentIds: string[]
    baseCandidateId?: string
  }) => Promise<void>
}

const presetPrompts = [
  { label: '润色业务表达', text: '保持原有核心语义与字段不变，润色功能描述和对应场景，使业务人员更易快速阅读理解。' },
  { label: '补齐异常与边界', text: '补充常见的网络超时、重复提交、空数据与权限不足等异常场景与数据影响策略。' },
  { label: '强化校验与权限', text: '完善关键字段的前后端双端校验规则，明确各角色的数据范围与操作可用性。' },
  { label: '细化数值验收示例', text: '优化 GWT 验收标准，确保每条验收标准都包含清晰可测的具体数值示例与准确关联编号。' },
]

export function PrdRefineModal({
  open,
  busy,
  requirement,
  openComments,
  baseCandidate,
  initialSelectedCommentIds,
  initialInstruction,
  onClose,
  onSubmit,
}: PrdRefineModalProps) {
  const [instruction, setInstruction] = React.useState('')
  const [selectedCommentIds, setSelectedCommentIds] = React.useState<Set<string>>(() => new Set())
  const [error, setError] = React.useState('')
  const inputRef = React.useRef<HTMLTextAreaElement>(null)

  React.useEffect(() => {
    if (!open) return
    setInstruction(initialInstruction ?? '')
    setError('')
    const presetIds = initialSelectedCommentIds?.length
      ? initialSelectedCommentIds
      : (baseCandidate?.commentIds ?? openComments.map(c => c.id))
    setSelectedCommentIds(new Set(presetIds))
    window.requestAnimationFrame(() => inputRef.current?.focus())
  }, [open, baseCandidate, initialSelectedCommentIds, initialInstruction, openComments])

  React.useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open || !requirement) return null

  const toggleComment = (id: string) => {
    setSelectedCommentIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = instruction.trim()
    if (!trimmed) return
    setError('')
    try {
      await onSubmit({
        requirementId: requirement.id,
        instruction: trimmed,
        commentIds: [...selectedCommentIds],
        ...(baseCandidate ? { baseCandidateId: baseCandidate.id } : {}),
      })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '局部改写失败')
    }
  }

  return <div className="prd-modal-backdrop" role="presentation" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
    <div className="prd-modal-panel" role="dialog" aria-modal="true" aria-labelledby="prd-refine-modal-title">
      <header className="prd-modal-head">
        <div>
          <h3 id="prd-refine-modal-title">
            <Sparkles size={16} aria-hidden="true" />
            {baseCandidate
              ? `继续微调功能「${requirement.title}」（第 ${baseCandidate.history.length + 1} 轮）`
              : `AI 局部改写功能「${requirement.title}」`}
          </h3>
          <p className="prd-modal-note">仅修改当前单条功能的需求描述与规格表，其余章节保持不变；生成后原地对比 Diff，经你确认才写入草稿。</p>
        </div>
        <button type="button" className="prd-icon-btn" aria-label="关闭局部改写弹窗" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      <form className="prd-modal-body" onSubmit={handleSubmit}>
        {baseCandidate && baseCandidate.history.length > 0 && (
          <div className="prd-refine-history">
            <div className="prd-refine-history-title"><History size={13} aria-hidden="true" /> 已完成微调轮次</div>
            <ol>
              {baseCandidate.history.map((turn, idx) => (
                <li key={`${turn.at}-${idx}`}>
                  <strong>第 {idx + 1} 轮：</strong>{turn.instruction}
                  {turn.summary && <em>（{turn.summary}）</em>}
                </li>
              ))}
            </ol>
          </div>
        )}

        {openComments.length > 0 && (
          <fieldset className="prd-refine-comments-box">
            <legend><MessageSquare size={13} aria-hidden="true" /> 附带未解决评审批注 ({selectedCommentIds.size}/{openComments.length})</legend>
            <div className="prd-refine-comment-list">
              {openComments.map(comment => {
                const checked = selectedCommentIds.has(comment.id)
                return <button
                  key={comment.id}
                  type="button"
                  className={`prd-refine-comment-item${checked ? ' is-checked' : ''}`}
                  aria-pressed={checked}
                  onClick={() => toggleComment(comment.id)}
                >
                  <span className="prd-check-box" aria-hidden="true">{checked && <Check size={12} />}</span>
                  <span className="prd-refine-comment-copy">
                    <strong>{comment.anchor.label} · @{comment.authorLogin}</strong>
                    <small>{comment.body}</small>
                  </span>
                </button>
              })}
            </div>
          </fieldset>
        )}

        <div className="prd-online-field">
          <label htmlFor="prd-refine-instruction">改写要求</label>
          <div className="prd-preset-chips">
            {presetPrompts.map(item => (
              <button key={item.label} type="button" className="prd-chip-btn" onClick={() => setInstruction(item.text)}>
                {item.label}
              </button>
            ))}
          </div>
          <textarea
            ref={inputRef}
            id="prd-refine-instruction"
            rows={4}
            required
            maxLength={4000}
            value={instruction}
            disabled={busy}
            placeholder="输入具体改写意图，例如：补充按时间区间筛选字段，明确空结果与接口超时的提示策略…"
            onChange={e => setInstruction(e.target.value)}
          />
        </div>

        {error && <p role="alert" className="requirements-error">{error}</p>}

        <footer className="prd-modal-foot">
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button type="submit" className="requirements-primary-action" disabled={busy || !instruction.trim()}>
            <Sparkles size={14} aria-hidden="true" />
            <span>{busy ? 'AI 改写中…' : baseCandidate ? '发起新一轮改写' : '开始局部改写'}</span>
          </button>
        </footer>
      </form>
    </div>
  </div>
}
