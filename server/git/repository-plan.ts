import { currentRepositorySources, isRepositoryRole, repositoryRoles, sameRepository, sameSource, type CodingRepositorySelection, type CodingRepositoryTarget, type RepositoryConfigs } from '../../shared/code-repositories.js'
import type { RequirementCodingResult, RequirementSource } from '../../shared/requirements.js'
import { resolveCodingHead, validateRemoteCodeInput } from '../requirements/remote-code.js'

const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
export async function resolveRepositoryPlan(value: unknown, sources: RequirementSource[], head = resolveCodingHead, configured?: RepositoryConfigs): Promise<{ targets: CodingRepositoryTarget[] } | Extract<RequirementCodingResult, { kind: 'choose-base' }>> {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2) throw new Error('请配置一个或两个仓库并选择修改范围')
  const selections = value.map((item): CodingRepositorySelection => {
    if (!item || typeof item !== 'object' || !isRepositoryRole(item.role) || typeof item.writable !== 'boolean') throw new Error('无效的仓库角色或写入授权')
    const { role, writable, reviewedHead, baseCommit, ...settings } = item
    if ((reviewedHead !== undefined || baseCommit !== undefined) && (![reviewedHead, baseCommit].every(commit => typeof commit === 'string' && sha.test(commit)))) throw new Error('无效的仓库基线确认')
    return { ...validateRemoteCodeInput(settings), role, writable, reviewedHead, baseCommit }
  }).sort((left, right) => repositoryRoles.indexOf(left.role) - repositoryRoles.indexOf(right.role))
  if (!selections.some(item => item.writable) || new Set(selections.map(item => item.role)).size !== selections.length) throw new Error('请至少授权修改一端，仓库角色不能重复')
  if (selections.some(item => item.role === 'fullstack') && selections.length > 1) throw new Error('全栈仓库与前后端分仓配置不可同时混用')
  if (configured && (Object.keys(configured).length !== selections.length || selections.some(item => !configured[item.role] || !sameSource(configured[item.role]!, item)))) throw new Error('项目仓库配置已变化，请刷新后重新确认')
  const targets: CodingRepositoryTarget[] = []
  for (const selection of selections) {
    if (targets.some(item => item.role === selection.role)) continue
    const group = selections.filter(item => sameRepository(item, selection))
    if (group.length === 2 && group[0].writable !== group[1].writable) {
      const [first, second] = group.map(item => item.directory?.toLowerCase())
      if (!first || !second || first === second || first.startsWith(`${second}/`) || second.startsWith(`${first}/`)) throw new Error('同仓单端修改必须指定两个互不重叠的模块目录')
    }
    const current = await head(validateRemoteCodeInput({ repository: selection.repository, branch: selection.branch, directory: selection.directory }))
    if (!sha.test(current)) throw new Error('无法核实仓库基线，未启动开发')
    const materials = group.flatMap(item => currentRepositorySources(sources, configured).filter(source => source.repositoryRole === item.role && source.remoteCode).slice(-1))
    const designCommits = [...new Set(materials.filter(source => group.some(item => sameSource(item, source.remoteCode!))).map(source => source.remoteCode!.commit))]
    const reviewed = group.find(item => item.reviewedHead !== undefined)
    if (group.some(item => item.reviewedHead !== undefined && (item.reviewedHead !== reviewed?.reviewedHead || item.baseCommit !== reviewed?.baseCommit))) throw new Error('同一仓库的基线选择不一致')
    if ((reviewed || materials.some(source => !group.some(item => sameSource(item, source.remoteCode!)) || source.remoteCode!.commit !== current)) && (reviewed?.reviewedHead !== current || ![current, ...designCommits].includes(reviewed.baseCommit!))) return { kind: 'choose-base', role: selection.role, head: current, designCommits }
    for (const item of group) targets.push({ ...validateRemoteCodeInput({ repository: item.repository, branch: item.branch, directory: item.directory }), role: item.role, writable: item.writable, baseCommit: reviewed?.baseCommit ?? current, designCommits })
  }
  return { targets }
}