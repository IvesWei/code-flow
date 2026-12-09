import { useState } from 'react'
import { FileCode2 } from 'lucide-react'
import type { ExecutionRun } from '../../../../shared/testing'
import type { BrowserSourceInput } from '../../../../shared/testing-browser'

export function BrowserSourceSetup({ source, pending, candidates, issues, busy, onGenerate }: {
  source?: ExecutionRun['browserSource']; pending: number; candidates: number; issues: number; busy: boolean
  onGenerate: (value: BrowserSourceInput) => void
}) {
  const [repository, setRepository] = useState(source?.repository ?? '')
  const [branch, setBranch] = useState(source?.branch ?? '')
  const [directory, setDirectory] = useState(source?.directory ?? '')
  const form = <form aria-label="从前端源码生成用例" onSubmit={event => {
    event.preventDefault()
    if (!busy && repository.trim()) onGenerate({ repository: repository.trim(),
      ...(branch.trim() ? { branch: branch.trim() } : {}), ...(directory.trim() ? { directory: directory.trim() } : {}) })
  }}>
    <label>前端源码仓库<input required maxLength={2048} value={repository} disabled={busy}
      placeholder="GitHub HTTPS 或 code.sunmi.com 克隆地址" onChange={event => setRepository(event.target.value)} /></label>
    <div className="testing-fields browser-source-fields">
      <label>源码分支（可选）<input maxLength={240} value={branch} disabled={busy} placeholder="留空使用默认分支" onChange={event => setBranch(event.target.value)} /></label>
      <label>前端模块目录（可选）<input maxLength={240} value={directory} disabled={busy} placeholder="如 src/views/orders" onChange={event => setDirectory(event.target.value)} /></label>
    </div>
    <p className="testing-binding-lead">建议填写业务模块所在目录，减少不同页面的同名控件。使用本机 Git 已有的读取权限，不在这里填写凭证。</p>
    <button type="submit" className="testing-primary-btn" disabled={busy || !repository.trim()}><FileCode2 size={16} aria-hidden="true" />读取源码并生成候选</button>
  </form>

  return <section className="browser-source-setup" aria-label="前端源码辅助生成">
    <h3>前端源码辅助生成</h3>
    <p>从前端源码匹配控件和路由，一次处理 {pending} 条未确认用例。不部署、不安装依赖，也不需要等浏览器登录。</p>
    {source && <>
      <p className="testing-repo-meta">源码参考：<code>{source.repository}{source.directory ? ` · ${source.directory}` : ''}</code> · 提交 <code title={source.commit}>{source.commit.slice(0, 12)}</code>（不是测试环境部署版本）</p>
      <p>{candidates} 条候选待审查 · {issues} 条需人工处理。生成结果不代表用例通过。</p>
      <details className="browser-source-details"><summary>更换源码或重新生成</summary>{form}</details>
    </>}
    {!source && form}
    <p className="testing-binding-lead">已经确认或执行的用例不会被覆盖。没有合适的源码时，仍可手动配置。</p>
  </section>
}
