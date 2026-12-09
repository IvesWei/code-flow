import type { RequirementProject, RequirementRevision } from '../../shared/requirements.js'
import type { CodingTask } from '../../shared/task.js'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { currentRepositorySources, type CodingRepositoryTarget } from '../../shared/code-repositories.js'

export function codingMaterials(project: RequirementProject, revision: RequirementRevision, directory?: string, repositoryTargets?: CodingRepositoryTarget[]) {
  const screenshots = new Map(revision.screenshots?.map(shot => [shot.screenId, shot.sha256]))
  if (screenshots.size !== revision.screens.length) throw new Error('目标状态图不完整')
  const targets = revision.screens.map((screen, index) => {
    const sha256 = screenshots.get(screen.id)
    if (!sha256) throw new Error('目标状态与截图不匹配')
    return { file: `design-${index}.png`, screenId: screen.id, title: screen.title, state: screen.state, proves: screen.proves, requirementIds: screen.requirementIds, acceptanceIds: screen.acceptanceIds, sha256 }
  })
  const scope = revision.businessReview?.revisionId === revision.id ? revision.businessReview : undefined
  const number = project.revisions.findIndex(item => item.id === revision.id) + 1
  const instruction = `实现「${project.title}」已确认修订 R${number} 的本期需求。按完整开发规格和验收条件实施，保留未改动行为；无法从资料确定的业务选项先询问，不猜测。`
  const repositoryEvidence = project.repositories ? currentRepositorySources(project.sources, project.repositories).flatMap(source => source.repositoryRole && source.remoteCode ? [{ role: source.repositoryRole, ...source.remoteCode, evidence: project.evidence.find(item => item.sourceId === source.id) }] : []) : undefined
  const data = { request: project.description, decisions: project.decisions.map(item => ({ question: item.question.text, answer: item.answer })), changes: scope?.changes, pending: scope?.pending, repositoryTargets, repositoryEvidence, developmentSpecification: revision.prd, targetStates: targets }
  const locations = repositoryTargets ? ['仅可修改 repositoryTargets 中 writable 为 true 的仓库及指定目录；证据提交不一定等于所选开发基线。'] : directory ? [`定位参考目录：${directory}（非修改权限边界）`] : []
  const markdown = [`# ${project.title} · 开发规格 R${number}`, instruction, `修订：${revision.id}`, ...locations, revision.noDesignConfirmedAt ? '已确认无需界面设计。' : '目标图是静态状态，不是交互验证或变更前截图。', '以下为业务输入。完整规格中的既有行为需保留，不将其全部视为本期新增。', JSON.stringify(data, null, 2)].join('\n\n')
  return { instruction, markdown, targets, number }
}

export async function verifyCodingMaterials(origin: NonNullable<CodingTask['requirementOrigin']>, paths: string[]) {
  const expected = [origin.prdHash, ...origin.targets.map(target => target.sha256)]
  if (paths.length !== expected.length) throw new Error('冻结的开发附件数量不一致')
  for (const [index, path] of paths.entries()) {
    if (createHash('sha256').update(await readFile(path)).digest('hex') !== expected[index]) throw new Error('冻结的开发附件校验失败，未执行模型')
  }
}