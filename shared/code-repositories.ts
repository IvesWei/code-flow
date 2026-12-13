import type { RequirementSource } from './requirements.js'

export const repositoryRoles = ['frontend', 'backend', 'fullstack'] as const
export type RepositoryRole = typeof repositoryRoles[number]
export const repositoryLabels = { frontend: '前端', backend: '后端', fullstack: '全栈' } as const
export interface RepositoryConfig { repository: string; branch?: string; directory?: string }
export type RepositoryConfigs = Partial<Record<RepositoryRole, RepositoryConfig>>
export interface CodingRepositorySelection extends RepositoryConfig { role: RepositoryRole; writable: boolean; reviewedHead?: string; baseCommit?: string }
export interface CodingRepositoryTarget extends RepositoryConfig { role: RepositoryRole; writable: boolean; baseCommit: string; designCommits: string[] }
export function repositoryUrl(input: string): string | undefined {
  let url: URL
  try { url = new URL(input) } catch { return undefined }
  const github = url.hostname === 'github.com' && url.protocol === 'https:'
  const internal = url.hostname === 'code.sunmi.com' && ['http:', 'https:'].includes(url.protocol)
  const path = github ? /^\/[\w.-]+\/[\w.-]+\/?$/ : /^\/[\w.-]+(?:\/[\w.-]+)+\/?$/
  if ((!github && !internal) || url.username || url.password || url.port || url.search || url.hash || !path.test(url.pathname)) return undefined
  return url.toString()
}
export function repositoryGroups(targets: CodingRepositoryTarget[]) {
  const groups: CodingRepositoryTarget[][] = []
  for (const target of targets) {
    const existing = groups.find(group => sameRepository(group[0], target))
    if (existing) existing.push(target); else groups.push([target])
  }
  return groups
}
export function roleBranch(id: string, role: RepositoryRole) { return `copilot/task-${id.slice(0, 8)}-${role}` }
export function repositoryKey(repository: string) { return repository.replace(/\/$/, '').replace(/\.git$/, '') }
export function sameRepository(left: RepositoryConfig, right: RepositoryConfig) {
  return repositoryKey(left.repository) === repositoryKey(right.repository) && (left.branch || '') === (right.branch || '')
}
export function sameSource(left: RepositoryConfig, right: RepositoryConfig) {
  return sameRepository(left, right) && (left.directory || '') === (right.directory || '')
}
export function currentRepositorySources(sources: RequirementSource[], configs?: RepositoryConfigs) {
  if (!configs) return sources
  const latest = new Set(repositoryRoles.map(role => sources.findLast(source => source.repositoryRole === role && source.remoteCode && configs[role] && sameSource(configs[role], source.remoteCode))?.id))
  return sources.filter(source => !source.repositoryRole || latest.has(source.id))
}
export function backendOnlyInputs(project: { sources: RequirementSource[]; repositories?: RepositoryConfigs }) {
  return !!project.repositories?.backend && !project.repositories.frontend && !project.repositories.fullstack && !currentRepositorySources(project.sources, project.repositories).some(source => !source.repositoryRole && source.name === 'existing-project-code.md')
}
export function isRepositoryRole(value: unknown): value is RepositoryRole { return value === 'frontend' || value === 'backend' || value === 'fullstack' }
export function repositoryConfigsConflict(configs?: RepositoryConfigs): boolean {
  if (!configs) return false
  const hasFullstack = !!configs.fullstack?.repository?.trim()
  const hasSplit = !!configs.frontend?.repository?.trim() || !!configs.backend?.repository?.trim()
  return hasFullstack && hasSplit
}