import * as React from 'react'
import { repositoryConfigsConflict, repositoryLabels, repositoryRoles, repositoryUrl, type RepositoryConfig, type RepositoryConfigs, type RepositoryRole } from '../../shared/code-repositories'

export function repositoryIssue(input: string) {
  if (!input.trim()) return ''
  return repositoryUrl(input.trim()) ? '' : '请输入 GitHub HTTPS 或 code.sunmi.com 仓库地址'
}
export function configuredRepositories(configs: RepositoryConfigs): RepositoryConfigs {
  return Object.fromEntries(repositoryRoles.flatMap(role => {
    const item = configs[role], repository = item?.repository.trim()
    return item && repository ? [[role, { repository, ...(item.branch?.trim() ? { branch: item.branch.trim() } : {}), ...(item.directory?.trim() ? { directory: item.directory.trim() } : {}) }]] : []
  }))
}
export type WriteScope = RepositoryRole | 'both' | ''
export function codingSelections(configs: RepositoryConfigs, scope: WriteScope) {
  const saved = configuredRepositories(configs), roles = repositoryRoles.filter(role => saved[role])
  if (repositoryConfigsConflict(saved)) return []
  return roles.map(role => ({ role, ...saved[role]!, writable: roles.length === 1 || scope === 'both' || role === scope }))
}
export function RepositoryScope({ configs, scope, onChange }: { configs: RepositoryConfigs; scope: WriteScope; onChange(scope: WriteScope): void }) {
  const name = React.useId()
  if (repositoryConfigsConflict(configs)) return <p className="requirements-error" role="alert">全栈单仓与前后端分仓不可同时填写，请保留其中一种仓库模式。</p>
  const roles = repositoryRoles.filter(role => configs[role]?.repository.trim())
  if (roles.length < 2) return roles.length ? <p className="repo-access-note">修改范围：仅改{repositoryLabels[roles[0]]}</p> : null
  return <fieldset className="repository-scope"><legend>本次修改范围</legend>{(['frontend', 'backend', 'both'] as const).map(role => <label key={role}><input type="radio" required name={name} checked={scope === role} onChange={() => onChange(role)} />{role === 'both' ? '前后端联动' : `仅改${repositoryLabels[role]}`}</label>)}</fieldset>
}
export function RepositoryFields({ role, config = { repository: '' }, onChange }: { role: RepositoryRole; config?: RepositoryConfig; onChange(config: RepositoryConfig): void }) {
  const label = repositoryLabels[role], errorId = React.useId(), issue = repositoryIssue(config.repository) || (!config.repository.trim() && (config.branch?.trim() || config.directory?.trim()) ? '请同时填写仓库地址' : '')
  const directoryPlaceholder = role === 'fullstack' ? '建议填模块目录或留空（全栈由结构地图引导）' : '建议填模块子目录以聚焦分析（默认根目录）'
  return <fieldset className="repository-fields"><legend>{label}仓库{role === 'fullstack' ? '（单仓含前后端代码时推荐）' : ''}</legend>
    <label>{label}仓库地址<input type="url" aria-invalid={!!issue} aria-describedby={issue ? errorId : undefined} placeholder="https://github.com/team/repository" value={config.repository} onChange={event => onChange({ ...config, repository: event.target.value })} /></label>
    {issue && <small id={errorId} role="alert">{issue}</small>}
    <div className="repository-ref"><label>{label}源分支<input placeholder="默认分支" value={config.branch ?? ''} onChange={event => onChange({ ...config, branch: event.target.value })} /></label><label>{label}模块目录<input placeholder={directoryPlaceholder} value={config.directory ?? ''} onChange={event => onChange({ ...config, directory: event.target.value })} /></label></div>
  </fieldset>
}
export function repositoryFieldsValid(configs: RepositoryConfigs) {
  if (repositoryConfigsConflict(configs)) return false
  return Object.values(configs).every(config => !repositoryIssue(config.repository) && (!!config.repository.trim() || !config.branch?.trim() && !config.directory?.trim()))
}