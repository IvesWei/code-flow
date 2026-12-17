import * as React from 'react'
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Compass,
  FileCode2,
  FileText,
  Save,
  Sparkles,
} from 'lucide-react'
import type { RequirementProject, RequirementQuestion } from '../../../shared/requirements'
import { repositoryLabels } from '../../../shared/code-repositories'

interface RequirementClarificationStageProps {
  project: RequirementProject
  unresolved: RequirementQuestion[]
  currentQuestion?: RequirementQuestion
  questionIndex: number
  answers: Record<string, string>
  answeredCount: number
  prdClarification: boolean
  canAutoGeneratePrd: boolean
  disabled: boolean
  storageError: string
  feedbackNode?: React.ReactNode
  questionHeadingRef: React.RefObject<HTMLLegendElement | null>
  onShowQuestion: (index: number, input: 'pointer' | 'keyboard') => void
  onChangeAnswer: (questionId: string, answer: string) => void
  onChooseAnswer: (choice: string, input: 'pointer' | 'keyboard') => void
  onSubmitAnswers: (submitted: { questionId: string; answer: string }[], autoContinue: boolean) => void
  onAcceptRecommendedAndGenerate?: (submitted: { questionId: string; answer: string }[], allResolved: boolean) => void
  onOpenEvidenceDrawer?: () => void
}

function extractTokens(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/i)
    .filter(token => token.length >= 2)
  return [...new Set(tokens)].slice(0, 16)
}

function scoreRelevance(question: RequirementQuestion | undefined, text: string): number {
  if (!question || !text) return 0
  const haystack = text.toLowerCase()
  const keywords = extractTokens(`${question.text} ${question.impact}`)
  let hits = 0
  for (const token of keywords) {
    if (haystack.includes(token)) hits += 1
  }
  return hits
}

export function RequirementClarificationStage({
  project,
  unresolved,
  currentQuestion,
  questionIndex,
  answers,
  answeredCount,
  prdClarification,
  canAutoGeneratePrd,
  disabled,
  storageError,
  feedbackNode,
  questionHeadingRef,
  onShowQuestion,
  onChangeAnswer,
  onChooseAnswer,
  onSubmitAnswers,
  onAcceptRecommendedAndGenerate,
  onOpenEvidenceDrawer,
}: RequirementClarificationStageProps) {
  const rankedEvidence = React.useMemo(() => {
    return project.evidence
      .map(item => {
        const source = project.sources.find(s => s.id === item.sourceId)
        const refText = (item.references ?? []).map(r => `${r.path} ${r.quote}`).join(' ')
        const score = scoreRelevance(currentQuestion, `${source?.name ?? ''} ${item.summary} ${refText}`)
        return { item, source, score }
      })
      .sort((a, b) => b.score - a.score)
  }, [project.evidence, project.sources, currentQuestion])

  const rankedAnchors = React.useMemo(() => {
    return (project.sourceAnchors ?? [])
      .map(anchor => ({
        anchor,
        score: scoreRelevance(currentQuestion, `${anchor.domain} ${anchor.route ?? ''} ${anchor.pageFile} ${anchor.summary}`),
      }))
      .sort((a, b) => b.score - a.score)
  }, [project.sourceAnchors, currentQuestion])

  // Compute one-click payload: preserve user's manual answers, auto-fill remaining questions with AI recommendation
  const recommendedBundle = React.useMemo(() => {
    const entries: { questionId: string; answer: string }[] = []
    let missingCount = 0
    for (const q of unresolved) {
      const manual = answers[q.id]?.trim()
      if (manual) {
        entries.push({ questionId: q.id, answer: manual })
      } else if (q.recommendation?.trim()) {
        entries.push({ questionId: q.id, answer: q.recommendation.trim() })
      } else {
        missingCount += 1
      }
    }
    return { entries, allResolved: missingCount === 0 && entries.length === unresolved.length, missingCount }
  }, [unresolved, answers])

  const [autoContinue, setAutoContinue] = React.useState(true)
  const hasRecommendations = unresolved.some(q => Boolean(q.recommendation?.trim()))
  const willResolveAll = answeredCount === unresolved.length && unresolved.length > 0

  const handleSubmitForm = (event: React.FormEvent) => {
    event.preventDefault()
    const submitted = unresolved
      .filter(item => answers[item.id]?.trim())
      .map(item => ({ questionId: item.id, answer: answers[item.id].trim() }))
    if (submitted.length) onSubmitAnswers(submitted, autoContinue && submitted.length === unresolved.length)
  }

  return (
    <div className="req-clarify-stage">
      {!unresolved.length ? (
        <div className="requirements-card req-clarify-empty">
          <div className="requirements-empty">
            <Check size={20} aria-hidden="true" />
            <strong>当前没有待澄清问题</strong>
            <p>所有关键业务约束均已确认，已提交的答案保存在下方决策记录中。</p>
          </div>
          {project.decisions.length > 0 && (
            <details className="requirements-decisions" open>
              <summary>已确认决策 · {project.decisions.length}</summary>
              <div className="requirements-decision-list">
                {project.decisions.map((decision, index) => (
                  <article key={`${decision.question.id}:${index}`}>
                    <div className="requirements-decision-head">
                      <span className="requirements-priority-tag" data-priority={decision.question.priority}>{decision.question.priority}</span>
                      <h3>{decision.question.text}</h3>
                      {decision.autoAccepted && <span className="req-auto-accepted-pill">推荐自动采纳</span>}
                    </div>
                    <p className="requirements-prewrap">{decision.answer}</p>
                    <time dateTime={decision.at}>{new Date(decision.at).toLocaleString()}</time>
                  </article>
                ))}
              </div>
            </details>
          )}
        </div>
      ) : (
        <div className="req-clarify-split">
          <div className="req-clarify-main">
            {currentQuestion && (
              <section className="requirements-card requirements-clarification" aria-label="待澄清问题">
                <div className="requirements-card-heading">
                  <h3>待澄清问题 · {unresolved.length}</h3>
                  <span className="requirements-badge" role="status" aria-live="polite" aria-atomic="true">
                    第 {questionIndex + 1} / {unresolved.length} 条 · 已填写 {answeredCount} / {unresolved.length}
                  </span>
                </div>

                <div className="requirements-question-meter" aria-hidden="true">
                  <span style={{ width: `${Math.round((answeredCount / unresolved.length) * 100)}%` }} />
                </div>

                {unresolved.length > 1 && (
                  <div className="req-question-pills" role="navigation" aria-label="快速跳转澄清问题">
                    {unresolved.map((q, idx) => {
                      const filled = Boolean(answers[q.id]?.trim())
                      const current = idx === questionIndex
                      return (
                        <button
                          key={q.id}
                          type="button"
                          className="req-question-pill"
                          data-active={current || undefined}
                          data-filled={filled || undefined}
                          aria-current={current ? 'step' : undefined}
                          onClick={event => onShowQuestion(idx, event.detail ? 'pointer' : 'keyboard')}
                        >
                          <span className="req-pill-priority" data-priority={q.priority}>{q.priority}</span>
                          <span>Q{idx + 1}</span>
                          {filled && <Check size={11} aria-hidden="true" />}
                        </button>
                      )
                    })}
                  </div>
                )}

                {prdClarification && (
                  <p className="requirements-prd-clarification-note">
                    这些问题来自 PRD 范围与取证阶段。提交全部答案后可直接继续生成 PRD，无需重新分析。
                  </p>
                )}

                <p id="requirements-question-help" className="requirements-card-description">
                  选择选项后自动进入下一条，可随时回退修改；手动填写后点击「下一条」。方向键浏览选项，空格键确认。
                </p>

                {storageError && <p className="requirements-error" role="alert">{storageError}</p>}

                <form onSubmit={handleSubmitForm}>
                  <fieldset disabled={disabled}>
                    <fieldset key={currentQuestion.id} className="requirements-question" aria-describedby="requirements-question-help">
                      <legend ref={questionHeadingRef} tabIndex={-1}>
                        <span className="requirements-priority-tag" data-priority={currentQuestion.priority}>{currentQuestion.priority}</span>
                        <span>{currentQuestion.text}</span>
                      </legend>
                      <p className="requirements-question-impact">{currentQuestion.impact}</p>
                      <div className="requirements-question-choices">
                        {currentQuestion.choices.map((choice, index) => (
                          <label className="requirements-choice" key={index}>
                            <input
                              type="radio"
                              name={`question-${currentQuestion.id}`}
                              aria-label={choice}
                              aria-describedby={choice === currentQuestion.recommendation ? `requirements-recommendation-${index}` : undefined}
                              checked={answers[currentQuestion.id] === choice}
                              onChange={() => onChangeAnswer(currentQuestion.id, choice)}
                              onClick={event => onChooseAnswer(choice, event.detail ? 'pointer' : 'keyboard')}
                              onKeyDown={event => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                  event.preventDefault()
                                  onChooseAnswer(choice, 'keyboard')
                                  return
                                }
                                const offset = ['ArrowDown', 'ArrowRight'].includes(event.key)
                                  ? 1
                                  : ['ArrowUp', 'ArrowLeft'].includes(event.key)
                                    ? -1
                                    : 0
                                if (offset) {
                                  event.preventDefault()
                                  const next = (index + offset + currentQuestion.choices.length) % currentQuestion.choices.length
                                  onChangeAnswer(currentQuestion.id, currentQuestion.choices[next])
                                  event.currentTarget.closest('fieldset')?.querySelectorAll<HTMLInputElement>('input[type=radio]')[next]?.focus()
                                }
                              }}
                            />
                            <span>
                              {choice}
                              {choice === currentQuestion.recommendation && (
                                <span id={`requirements-recommendation-${index}`} className="requirements-recommendation">【推荐】</span>
                              )}
                            </span>
                          </label>
                        ))}
                      </div>
                      <label>
                        回答 · {currentQuestion.id}
                        <textarea
                          rows={3}
                          placeholder="选择上方推荐项，或在此输入具体业务约束与补充说明…"
                          value={answers[currentQuestion.id] || ''}
                          onChange={event => onChangeAnswer(currentQuestion.id, event.target.value)}
                        />
                      </label>
                    </fieldset>
                  </fieldset>

                  <div className="requirements-question-footer">
                    <nav className="requirements-question-navigation" aria-label="澄清问题切换">
                      <button
                        type="button"
                        disabled={questionIndex === 0}
                        onClick={event => onShowQuestion(questionIndex - 1, event.detail ? 'pointer' : 'keyboard')}
                      >
                        <ChevronLeft size={15} aria-hidden="true" />上一条
                      </button>
                      <button
                        type="button"
                        disabled={questionIndex === unresolved.length - 1}
                        onClick={event => onShowQuestion(questionIndex + 1, event.detail ? 'pointer' : 'keyboard')}
                      >
                        下一条<ChevronRight size={15} aria-hidden="true" />
                      </button>
                    </nav>
                    <button
                      className={hasRecommendations && onAcceptRecommendedAndGenerate ? undefined : 'requirements-primary-action'}
                      type="submit"
                      disabled={disabled || !answeredCount}
                    >
                      <Save size={15} aria-hidden="true" />
                      {willResolveAll && autoContinue
                        ? (canAutoGeneratePrd ? '提交并自动生成 PRD' : '提交并自动继续')
                        : '提交已填写答案'}
                    </button>
                    {hasRecommendations && onAcceptRecommendedAndGenerate && (
                      <button
                        type="button"
                        className="requirements-primary-action req-accept-recommended-btn"
                        disabled={disabled || !recommendedBundle.entries.length}
                        onClick={() => onAcceptRecommendedAndGenerate(recommendedBundle.entries, recommendedBundle.allResolved)}
                      >
                        <Sparkles size={15} aria-hidden="true" />
                        <span>
                          {recommendedBundle.allResolved && canAutoGeneratePrd
                            ? '采纳推荐并生成 PRD'
                            : recommendedBundle.allResolved
                              ? '一键采纳推荐并继续'
                              : `采纳 ${recommendedBundle.entries.length} 项推荐`}
                        </span>
                        {recommendedBundle.allResolved && <ArrowRight size={14} aria-hidden="true" />}
                      </button>
                    )}
                  </div>
                  <label className="req-auto-continue-check">
                    <input
                      type="checkbox"
                      checked={autoContinue}
                      disabled={disabled}
                      onChange={event => setAutoContinue(event.target.checked)}
                    />
                    <span>全部问题答完提交后自动接着执行{canAutoGeneratePrd ? '生成 PRD' : '需求分析'}（无需手动再点启动）</span>
                  </label>
                </form>
              </section>
            )}

            {feedbackNode}

            {project.decisions.length > 0 && (
              <details className="requirements-card requirements-decisions">
                <summary>已确认决策 · {project.decisions.length}</summary>
                <div className="requirements-decision-list">
                  {project.decisions.map((decision, index) => (
                    <article key={`${decision.question.id}:${index}`}>
                      <div className="requirements-decision-head">
                        <span className="requirements-priority-tag" data-priority={decision.question.priority}>{decision.question.priority}</span>
                        <h3>{decision.question.text}</h3>
                        {decision.autoAccepted && <span className="req-auto-accepted-pill">推荐自动采纳</span>}
                      </div>
                      <p className="requirements-prewrap">{decision.answer}</p>
                      <time dateTime={decision.at}>{new Date(decision.at).toLocaleString()}</time>
                    </article>
                  ))}
                </div>
              </details>
            )}
          </div>

          <aside className="req-clarify-evidence-pane" aria-label="联动证据与代码参考">
            <div className="requirements-card req-linked-evidence-card">
              <div className="requirements-card-heading">
                <h3><FileCode2 size={16} aria-hidden="true" />联动代码与资料证据</h3>
                {onOpenEvidenceDrawer && (
                  <button type="button" className="req-inline-link-btn" onClick={onOpenEvidenceDrawer}>查看全部</button>
                )}
              </div>
              <p className="requirements-card-description">
                根据当前澄清问题自动优先展示相关源码摘录与页面坐标，答题时无需切换页面查证据。
              </p>

              {rankedAnchors.length > 0 && (
                <div className="req-linked-anchors">
                  <strong><Compass size={13} aria-hidden="true" />涉及业务页面与模块 ({rankedAnchors.length})</strong>
                  <ul>
                    {rankedAnchors.slice(0, 5).map(({ anchor, score }, idx) => (
                      <li key={`${anchor.domain}:${anchor.pageFile}:${idx}`} data-matched={score > 0 || undefined}>
                        <div className="req-anchor-top">
                          <span>{anchor.domain}</span>
                          {anchor.route && <code>{anchor.route}</code>}
                        </div>
                        <small>{anchor.pageFile} · {anchor.summary}</small>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {rankedEvidence.length > 0 ? (
                <div className="req-linked-evidence-list">
                  {rankedEvidence.slice(0, 4).map(({ item, source, score }) => (
                    <article key={item.sourceId} className="requirements-evidence-item" data-matched={score > 0 || undefined}>
                      <div className="req-evidence-item-head">
                        <h4>
                          <FileText size={13} aria-hidden="true" />
                          {source?.repositoryRole ? `${repositoryLabels[source.repositoryRole]}代码证据` : source?.name || item.sourceId}
                        </h4>
                        {score > 0 && <span className="req-match-pill">当前问题相关</span>}
                      </div>
                      <p className="requirements-prewrap">{item.summary}</p>
                      {item.references?.slice(0, 3).map((ref, idx) => (
                        <details key={idx} open={score > 0 && idx === 0}>
                          <summary>{ref.path}</summary>
                          <pre className="requirements-prewrap">{ref.quote}</pre>
                        </details>
                      ))}
                    </article>
                  ))}
                </div>
              ) : (
                <p className="requirements-empty">当前项目尚未提取外部代码或文件证据；可参考右侧「资料与代码」抽屉随时补充。</p>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  )
}
