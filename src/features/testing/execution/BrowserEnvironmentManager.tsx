import * as React from 'react'
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react'
import { FilterSelect } from '../../../components/FilterSelect'
import { browserEnvironmentLimits, browserPlanLimits, browserTargetKinds, type BrowserEnvironmentInput, type BrowserEnvironmentOption, type BrowserTargetKind } from '../../../../shared/testing-browser'

const readyKindLabels: Record<BrowserTargetKind, string> = {
  heading: '标题',
  text: '可见文字',
  button: '按钮',
  link: '链接',
  menuitem: '菜单项',
  label: '字段标签',
}
const readyKindOptions = (['heading', 'text', 'button', 'link', 'menuitem', 'label'] as const)
  .filter(kind => browserTargetKinds.includes(kind))
  .map(value => ({ value, label: readyKindLabels[value] }))

interface DraftEnvironment {
  name: string
  loginUrl: string
  checkUrl: string
  staticOrigins: string
  allowCrossOrigin: boolean
  readyKind: BrowserTargetKind
  readyName: string
}

const emptyDraft = (): DraftEnvironment => ({ name: '', loginUrl: '', checkUrl: '', staticOrigins: '', allowCrossOrigin: false, readyKind: 'heading', readyName: '' })
const draftFromOption = (entry: BrowserEnvironmentOption): DraftEnvironment => ({
  name: entry.name,
  loginUrl: entry.loginUrl || '',
  checkUrl: entry.checkUrl || '',
  staticOrigins: entry.staticOrigins?.join('\n') ?? '',
  allowCrossOrigin: entry.allowCrossOrigin === true,
  readyKind: entry.ready?.kind || 'heading',
  readyName: entry.ready?.name || '',
})

export function BrowserEnvironmentManager({
  environments,
  selectedId,
  busy,
  onSelect,
  onCreate,
  onUpdate,
  onDelete,
  onClose,
}: {
  environments: BrowserEnvironmentOption[]
  selectedId: string
  busy: boolean
  onSelect: (id: string) => void
  onCreate: (input: BrowserEnvironmentInput) => Promise<BrowserEnvironmentOption>
  onUpdate: (id: string, input: BrowserEnvironmentInput) => Promise<BrowserEnvironmentOption>
  onDelete: (id: string) => Promise<void>
  onClose: () => void
}) {
  const [editingId, setEditingId] = React.useState<string | null>(null)
  const [draft, setDraft] = React.useState<DraftEnvironment>(emptyDraft)
  const [confirmDeleteId, setConfirmDeleteId] = React.useState<string | null>(null)
  const [formError, setFormError] = React.useState('')
  const [staticError, setStaticError] = React.useState('')
  const [statusMessage, setStatusMessage] = React.useState('')
  const [saving, setSaving] = React.useState(false)
  const nameInput = React.useRef<HTMLInputElement>(null)
  const staticInput = React.useRef<HTMLTextAreaElement>(null)
  const staticHelp = React.useId()
  const networkHelp = React.useId()
  const disabled = busy || saving

  React.useEffect(() => { nameInput.current?.focus() }, [])
  React.useEffect(() => { if (!disabled && staticError) staticInput.current?.focus() }, [disabled, staticError])

  const startCreate = () => {
    setEditingId(null)
    setDraft(emptyDraft())
    setFormError('')
    setStaticError('')
    setStatusMessage('')
    setConfirmDeleteId(null)
    nameInput.current?.focus()
  }

  const startEdit = (entry: BrowserEnvironmentOption) => {
    setEditingId(entry.id)
    setDraft(draftFromOption(entry))
    setFormError('')
    setStaticError('')
    setStatusMessage('')
    setConfirmDeleteId(null)
    nameInput.current?.focus()
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (disabled) return
    const payload: BrowserEnvironmentInput = {
      name: draft.name.trim(),
      loginUrl: draft.loginUrl.trim(),
      checkUrl: draft.checkUrl.trim(),
      staticOrigins: draft.staticOrigins.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
      allowCrossOrigin: draft.allowCrossOrigin,
      ready: { kind: draft.readyKind, name: draft.readyName.trim() },
    }
    setSaving(true)
    setFormError('')
    setStaticError('')
    setStatusMessage('')
    try {
      if (editingId) {
        const updated = await onUpdate(editingId, payload)
        setEditingId(null)
        setDraft(emptyDraft())
        setStatusMessage(`已更新测试环境「${updated.name}」。`)
      } else {
        const created = await onCreate(payload)
        onSelect(created.id)
        setDraft(emptyDraft())
        setStatusMessage(`已保存测试环境「${created.name}」，并已选中用于本次执行。`)
      }
    } catch (caught) {
      if (caught instanceof Error && 'issue' in caught && caught.issue === 'static_origins') setStaticError(caught.message)
      else setFormError(caught instanceof Error ? caught.message : '保存测试环境失败，请检查输入后重试。')
    } finally {
      setSaving(false)
    }
  }

  const remove = async (entry: BrowserEnvironmentOption) => {
    if (disabled) return
    setSaving(true)
    setFormError('')
    setStaticError('')
    setStatusMessage('')
    try {
      await onDelete(entry.id)
      setConfirmDeleteId(null)
      if (editingId === entry.id) { setEditingId(null); setDraft(emptyDraft()) }
      setStatusMessage(`已删除测试环境「${entry.name}」。`)
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : '删除测试环境失败，请稍后重试。')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="testing-form-card browser-env-manager" aria-label="测试环境管理">
      <div className="testing-detail-header">
        <div>
          <h2>测试环境管理</h2>
          <p className="testing-repo-meta">按当前账号持久化保存测试环境配置，新建执行时可直接选择。请勿在此填写账号密码，登录操作仅在测试浏览器中手动完成。</p>
        </div>
        <div className="testing-actions">
          {editingId && <button type="button" disabled={disabled} onClick={startCreate}><Plus size={16} aria-hidden="true" />新增环境</button>}
          <button type="button" disabled={disabled} onClick={onClose}><X size={16} aria-hidden="true" />收起管理</button>
        </div>
      </div>

      {statusMessage && <p role="status" className="execution-gate-hint">{statusMessage}</p>}
      {formError && <p role="alert" className="testing-error">{formError}</p>}

      {environments.length > 0 && (
        <div className="browser-env-list" role="region" aria-label="已保存测试环境">
          <h3>已保存环境（{environments.length}）</h3>
          <ul>
            {environments.map(entry => {
              const selected = entry.id === selectedId
              const confirming = confirmDeleteId === entry.id
              return (
                <li key={entry.id} className="browser-env-item" data-selected={selected ? 'true' : undefined}>
                  <div className="browser-env-meta">
                    <div className="browser-env-title">
                      <strong>{entry.name}</strong>
                      <span className="testing-status-pill" data-tone={entry.managed ? 'success' : 'neutral'}>
                        {entry.managed ? '账号配置' : '系统登记'}
                      </span>
                      {selected && <span className="testing-status-pill" data-tone="running">当前已选</span>}
                    </div>
                    <p className="testing-repo-meta">
                      来源：<code>{entry.origin}</code>
                      {entry.loginUrl && <> · 登录页：<code>{entry.loginUrl}</code></>}
                      {entry.checkUrl && <> · 业务页：<code>{entry.checkUrl}</code></>}
                      {entry.ready && <> · 登录标记：{readyKindLabels[entry.ready.kind]}「{entry.ready.name}」</>}
                      {entry.allowCrossOrigin ? ' · 已允许访问非同源域名'
                        : !!entry.staticOrigins?.length && <> · 静态资源来源 {entry.staticOrigins.length} 个</>}
                    </p>
                  </div>
                  <div className="testing-actions browser-env-actions">
                    {!selected && (
                      <button type="button" disabled={disabled} onClick={() => onSelect(entry.id)}>
                        <Check size={15} aria-hidden="true" />选用
                      </button>
                    )}
                    {entry.managed && !confirming && (
                      <>
                        <button type="button" disabled={disabled} onClick={() => startEdit(entry)}>
                          <Pencil size={15} aria-hidden="true" />编辑
                        </button>
                        <button type="button" disabled={disabled} onClick={() => setConfirmDeleteId(entry.id)}>
                          <Trash2 size={15} aria-hidden="true" />删除
                        </button>
                      </>
                    )}
                    {entry.managed && confirming && (
                      <>
                        <button type="button" disabled={disabled} className="browser-env-danger-btn" onClick={() => void remove(entry)}>
                          确认删除
                        </button>
                        <button type="button" disabled={disabled} onClick={() => setConfirmDeleteId(null)}>
                          取消
                        </button>
                      </>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <form className="browser-env-form" aria-label={editingId ? '编辑测试环境' : '新增测试环境'} onSubmit={event => void submit(event)}>
        <fieldset disabled={disabled}>
          <legend>{editingId ? '编辑测试环境' : '新增测试环境'}</legend>
          {editingId && <p className="testing-notice">旧执行批次不会自动使用修改后的配置。保存后请关闭旧测试浏览器，再新建批次。</p>}
          <label>
            环境名称
            <input
              ref={nameInput}
              required
              maxLength={browserEnvironmentLimits.name}
              placeholder="例如：金融研发测试环境"
              value={draft.name}
              onChange={event => setDraft(previous => ({ ...previous, name: event.target.value }))}
            />
          </label>
          <div className="testing-fields">
            <label>
              登录页地址
              <input
                required
                type="url"
                maxLength={browserEnvironmentLimits.url}
                placeholder="https://qa.example.com/login"
                value={draft.loginUrl}
                onChange={event => setDraft(previous => ({ ...previous, loginUrl: event.target.value }))}
              />
            </label>
            <label>
              登录后业务页地址
              <input
                required
                type="url"
                maxLength={browserEnvironmentLimits.url}
                placeholder="https://qa.example.com/dashboard"
                value={draft.checkUrl}
                onChange={event => setDraft(previous => ({ ...previous, checkUrl: event.target.value }))}
              />
            </label>
          </div>
          <p className="testing-repo-meta">登录页与业务页必须同源且路径不同，不能包含账号密码、? 参数或 # 锚点；外部站点须使用 https://（本机回环支持 http://）。</p>
          <div className="testing-fields browser-binding-target">
            <FilterSelect
              label="登录成功标记类型"
              value={draft.readyKind}
              options={readyKindOptions}
              onChange={value => setDraft(previous => ({ ...previous, readyKind: value as BrowserTargetKind }))}
            />
            <label>
              登录成功标记名称
              <input
                required
                maxLength={browserPlanLimits.target}
                placeholder="例如：数据统计概览"
                value={draft.readyName}
                onChange={event => setDraft(previous => ({ ...previous, readyName: event.target.value }))}
              />
            </label>
          </div>
          <p className="testing-repo-meta">填写登记业务页上仅在登录后才会出现的唯一完整名称。检查优先匹配所选控件类型，类型不符时再核对唯一可见的同名文字。</p>
          <label className="testing-check">
            <input type="checkbox" checked={draft.allowCrossOrigin} aria-describedby={networkHelp}
              onChange={event => setDraft(previous => ({ ...previous, allowCrossOrigin: event.target.checked }))} />
            允许访问非同源域名
          </label>
          <p id={networkHelp} className={draft.allowCrossOrigin ? 'testing-notice' : 'testing-repo-meta'}>
            {draft.allowCrossOrigin
              ? '开启后，Code/Flow 不再拦截跨域资源、接口请求或登录跳转。Chrome 仍会检查跨域响应、Cookie 和证书。请只对可信测试环境开启，并在输入账号前核对登录页地址。'
              : '默认限制跨域访问。仅需加载 CDN 资源时，请保留关闭并填写下方白名单；需要跨域登录或调用跨域接口时可开启。'}
          </p>
          <label>
            允许的静态资源域名（可选）
            <textarea
              ref={staticInput}
              rows={2}
              spellCheck={false}
              aria-invalid={!!staticError || undefined}
              aria-describedby={staticError ? `${staticHelp} ${staticHelp}-error` : staticHelp}
              maxLength={browserEnvironmentLimits.staticOrigins * (browserEnvironmentLimits.staticOrigin + 1)}
              placeholder="https://cdn.example.com"
              value={draft.staticOrigins}
              onChange={event => { setStaticError(''); setDraft(previous => ({ ...previous, staticOrigins: event.target.value })) }}
            />
          </label>
          <p id={staticHelp} className="testing-repo-meta">
            {draft.allowCrossOrigin && '允许访问非同源域名时不使用此名单，关闭后恢复生效。'}
            每行一个可信 HTTPS 来源，最多 {browserEnvironmentLimits.staticOrigins} 个。只填协议、域名及可选端口，不填文件路径。同源资源不需要填写；白名单仅适用于脚本、样式、图片和字体。
          </p>
          {staticError && <p id={`${staticHelp}-error`} role="alert" className="testing-error">{staticError}</p>}
          <div className="testing-actions">
            <button type="submit" className="testing-primary-btn">
              <Check size={16} aria-hidden="true" />{editingId ? '保存修改' : '保存环境'}
            </button>
            {editingId && (
              <button type="button" onClick={startCreate}>取消编辑</button>
            )}
          </div>
        </fieldset>
      </form>
    </section>
  )
}
