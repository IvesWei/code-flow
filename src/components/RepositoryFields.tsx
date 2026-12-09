import * as React from 'react'
import { repositoryLabels, repositoryRoles, type RepositoryConfig, type RepositoryConfigs, type RepositoryRole } from '../../shared/code-repositories'

export function repositoryIssue(input: string) {
  if (!input.trim()) return ''
  try {
    const url = new URL(input.trim())
    if ((url.hostname === 'github.com' && url.protocol === 'https:' || url.hostname === 'code.sunmi.com' && ['http:', 'https:'].includes(url.protocol)) && !url.username && !url.password && !url.port && !url.search && !url.hash && /^\/[\w.-]+\/[\w.-]+\/?$/.test(url.pathname)) return ''
  } catch {}
  return '请输入 GitHub HTTPS 或 code.sunmi.com 仓库地址'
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
  return roles.map(role => ({ role, ...saved[role]!, writable: roles.length === 1 || scope === 'both' || role === scope }))
}
export function RepositoryScope({ configs, scope, onChange }: { configs: RepositoryConfigs; scope: WriteScope; onChange(scope: WriteScope): void }) {
  const roles = repositoryRoles.filter(role => configs[role]?.repository.trim()), name = React.useId()
  if (roles.length < 2) return roles.length ? <p className="repo-access-note">修改范围：仅改{repositoryLabels[roles[0]]}</p> : null
  return <fieldset className="repository-scope"><legend>本次修改范围</legend>{(['frontend', 'backend', 'both'] as const).map(role => <label key={role}><input type="radio" required name={name} checked={scope === role} onChange={() => onChange(role)} />{role === 'both' ? '前后端联动' : `仅改${repositoryLabels[role]}`}</label>)}</fieldset>
}
export function RepositoryFields({ role, config = { repository: '' }, onChange }: { role: RepositoryRole; config?: RepositoryConfig; onChange(config: RepositoryConfig): void }) {
  const label = repositoryLabels[role], errorId = React.useId(), issue = repositoryIssue(config.repository) || (!config.repository.trim() && (config.branch?.trim() || config.directory?.trim()) ? '请同时填写仓库地址' : '')
  return <fieldset className="repository-fields"><legend>{label}仓库</legend>
    <label>{label}仓库地址<input type="url" aria-invalid={!!issue} aria-describedby={issue ? errorId : undefined} placeholder="https://github.com/team/repository" value={config.repository} onChange={event => onChange({ ...config, repository: event.target.value })} /></label>
    {issue && <small id={errorId} role="alert">{issue}</small>}
    <div className="repository-ref"><label>{label}源分支<input placeholder="默认分支" value={config.branch ?? ''} onChange={event => onChange({ ...config, branch: event.target.value })} /></label><label>{label}模块目录<input placeholder="仓库根目录" value={config.directory ?? ''} onChange={event => onChange({ ...config, directory: event.target.value })} /></label></div>
  </fieldset>
}
export function repositoryFieldsValid(configs: RepositoryConfigs) {
  return Object.values(configs).every(config => !repositoryIssue(config.repository) && (!!config.repository.trim() || !config.branch?.trim() && !config.directory?.trim()))
}