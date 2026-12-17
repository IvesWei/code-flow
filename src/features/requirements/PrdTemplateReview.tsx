import * as React from 'react'
import { FileText, RefreshCw, Sparkles } from 'lucide-react'
import type { PrdRequirement, RequirementRevision, StructuredPrd } from '../../../shared/requirements'
import { prdTemplateOutline, type PrdEdition, type PrdOutlineLine } from '../../../shared/prd-template'
import { businessReviewSections } from '../../../shared/business-review'
import { BusinessNotes } from './BusinessReview'

function PrdScreenshot({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = React.useState(false)
  return failed ? <p role="alert">设计稿截图加载失败，请刷新页面或重新验证该修订。</p> : <img loading="lazy" width={1600} height={1000} src={src} alt={alt} onError={() => setFailed(true)} />
}

function stripBusinessLabelPrefix(raw: string): string {
  return raw.replace(/^(?:模块|功能名称|对应场景)[：:]\s*/u, '').trim()
}

export function PrdTemplateReview({
  prd,
  edition,
  selectedId,
  onSelect,
  revision,
  projectId,
  focused = false,
  activeNote,
  onNote,
  renderRequirementExtras,
  businessActions,
}: {
  prd: StructuredPrd
  edition: PrdEdition
  selectedId: string
  onSelect: (id: string, pointer: boolean) => void
  revision?: RequirementRevision
  projectId?: string
  focused?: boolean
  activeNote?: string
  onNote?(key: string, selectedRequirement?: string): void
  renderRequirementExtras?(requirement: PrdRequirement): React.ReactNode
  businessActions?: {
    canOrganize?: boolean
    canEdit?: boolean
    busy?: boolean
    onOrganizeBusinessReview?: () => void
    onEnterOnlineEdit?: () => void
  }
}) {
  if (edition === 'business' && revision && revision.businessReview?.revisionId === revision.id) {
    return <BusinessNotes revision={revision} projectId={projectId ?? ''} sections={businessReviewSections(revision)} focused={focused} active={activeNote} onActivate={onNote} />
  }
  const reqById = new Map(prd.requirements.map(item => [item.id, item]))
  const design = (id: string) => {
    const screens = revision?.screens.filter(screen => screen.requirementIds.includes(id)) || []
    if (!screens.length) return <li>{prd.requirements.find(item => item.id === id)?.nonVisualReason || '待生成设计稿'}</li>
    return screens.map(screen => <li key={screen.id}><figure><figcaption>{screen.title} · {screen.state}</figcaption>
      {projectId && revision?.screenshots?.some(shot => shot.screenId === screen.id)
        ? <PrdScreenshot key={revision.id} alt={`${screen.title} · ${screen.state}设计稿`} src={`/api/requirements/projects/${encodeURIComponent(projectId)}/screenshots/${encodeURIComponent(screen.id)}?revision=${encodeURIComponent(revision.id)}`} />
        : <p>该状态尚无截图，请先检查静态设计。</p>}
    </figure></li>)
  }
  const renderLine = (entry: PrdOutlineLine, index: number) => <li key={index}>
    {entry.bold ? <strong>{entry.text}</strong> : entry.text}
    {entry.designFor ? <ul>{design(entry.designFor)}</ul> : !!entry.children?.length && <ul>{entry.children.map(renderLine)}</ul>}
  </li>

  if (edition === 'business') {
    const outline = prdTemplateOutline(prd, 'business')
    return (
      <article className="prd-business-readable-doc" aria-label="业务评审版正文">
        <header className="prd-business-doc-header">
          <div className="prd-business-doc-title-row">
            <h3>{prd.title}</h3>
            <span className="prd-business-doc-badge">业务评审视角</span>
          </div>
          {prd.summary && <p className="prd-business-doc-summary requirements-prewrap">{prd.summary}</p>}
          <div className="prd-business-notice-strip" role="status">
            <span className="prd-business-notice-copy">
              <Sparkles size={13} aria-hidden="true" />
              <span>本修订尚未整理业务变更清单，已自动呈现去技术编号的业务可读版（{outline.length} 个模块 · {prd.requirements.length} 项功能）。</span>
            </span>
            {businessActions && (
              <div className="prd-business-notice-actions">
                {businessActions.canOrganize && businessActions.onOrganizeBusinessReview && (
                  <button type="button" disabled={businessActions.busy} onClick={businessActions.onOrganizeBusinessReview}>
                    <RefreshCw size={13} aria-hidden="true" />
                    <span>整理业务变更</span>
                  </button>
                )}
                {businessActions.canEdit && businessActions.onEnterOnlineEdit && (
                  <button type="button" disabled={businessActions.busy} onClick={businessActions.onEnterOnlineEdit}>
                    <FileText size={13} aria-hidden="true" />
                    <span>在线编辑业务版</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </header>

        <div className="prd-business-module-list">
          {outline.map((module, modIndex) => (
            <section key={module.name} className="prd-business-module" data-prd-module={module.name} tabIndex={-1} aria-label={module.name}>
              <h4 className="prd-business-module-heading">
                <span className="prd-business-module-num">{String(modIndex + 1).padStart(2, '0')}</span>
                <span>{stripBusinessLabelPrefix(module.title)}</span>
              </h4>
              <div className="prd-business-feature-list">
                {module.functions.map(item => {
                  const fullReq = reqById.get(item.id)
                  const visibleLines = item.lines.filter(entry => !entry.designFor || (revision?.screens.some(screen => screen.requirementIds.includes(entry.designFor!)) || Boolean(fullReq?.nonVisualReason)))
                  return (
                    <article
                      key={item.id}
                      id={item.id}
                      className="prd-business-feature-card"
                      data-prd-requirement={item.id}
                      data-prd-page={prd.blocks.find(block => block.requirementIds.includes(item.id))?.id}
                      data-selected={selectedId === item.id}
                      tabIndex={-1}
                    >
                      <header className="prd-business-feature-head">
                        <button
                          type="button"
                          className="prd-business-feature-title"
                          aria-pressed={selectedId === item.id}
                          onClick={event => onSelect(item.id, event.detail > 0)}
                        >
                          {stripBusinessLabelPrefix(item.title)}
                        </button>
                        {item.scenario && (
                          <span className="prd-business-feature-scenario">{stripBusinessLabelPrefix(item.scenario)}</span>
                        )}
                      </header>
                      {item.capability && <p className="prd-business-feature-capability">{item.capability}</p>}
                      {visibleLines.length > 0 && (
                        <ul className="prd-business-feature-lines">
                          {visibleLines.map(renderLine)}
                        </ul>
                      )}
                      {fullReq && renderRequirementExtras?.(fullReq)}
                    </article>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
      </article>
    )
  }

  return <>
    <h3>{prd.title}</h3>
    <ul className="requirements-template-outline">{prdTemplateOutline(prd, edition).map(module => <li key={module.name}>
      <section className="requirements-template-module" data-prd-module={module.name} tabIndex={-1} aria-label={module.name}>
        <strong>{module.title}</strong>
        {module.functions.map(item => {
          const fullReq = reqById.get(item.id)
          return <article key={item.id} id={item.id} className="requirements-template-function" data-prd-requirement={item.id} data-prd-page={prd.blocks.find(block => block.requirementIds.includes(item.id))?.id} data-selected={selectedId === item.id} tabIndex={-1}>
            <ul className="requirements-template-function-lines">
              <li><button type="button" aria-pressed={selectedId === item.id} onClick={event => onSelect(item.id, event.detail > 0)}>{item.title}</button></li>
              <li>{item.scenario}</li>
              <li>{item.capability ? `功能描述：${item.capability}` : '功能描述：'}<ul>{item.lines.map(renderLine)}</ul></li>
            </ul>
            {fullReq && renderRequirementExtras?.(fullReq)}
          </article>
        })}
      </section>
    </li>)}</ul>
  </>
}
