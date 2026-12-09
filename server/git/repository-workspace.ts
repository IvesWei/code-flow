import { defineTool } from '@github/copilot-sdk'
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { repositoryGroups, repositoryKey, roleBranch, type CodingRepositoryTarget, type RepositoryRole } from '../../shared/code-repositories.js'
import { codeFileAllowed } from '../../shared/requirement-code.js'
import type { CodingTask } from '../../shared/task.js'
import { changedFiles } from './changes.js'
import { run, createCodingBranch } from './git.js'
import { publicationSnapshot } from './publish.js'

export function targetTask(task: CodingTask, workspace: string, group: CodingRepositoryTarget[]): CodingTask {
  const target = group[0]
  return { ...task, workspace: join(workspace, target.role), repository: target.repository, createdBranch: roleBranch(task.id, target.role), publication: task.publications?.[target.role], changes: task.publications?.[target.role]?.files ?? [] }
}

async function normalPath(path: string) {
  const info = await lstat(path)
  if (info.isSymbolicLink() || await realpath(path) !== resolve(path) || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1))) throw new Error('仓库路径包含链接或非普通文件')
  return info
}
const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
async function prepareClone(target: CodingRepositoryTarget, directory: string) {
  await run('git', ['clone', '--depth=1', '--no-recurse-submodules', ...(target.branch ? ['--branch', target.branch, '--single-branch'] : []), '--', target.repository, directory], dirname(directory), 120000)
}
export async function prepareRepositoryWorkspaces(task: CodingTask, root: string, clone = prepareClone) {
  await mkdir(root, { recursive: true }); await normalPath(root)
  for (const group of repositoryGroups(task.repositoryTargets!)) {
    const target = group[0], directory = join(root, target.role), branch = roleBranch(task.id, target.role)
    try { await normalPath(directory) } catch (error) {
      if (!absent(error)) throw error
      const temporary = await mkdtemp(join(root, '.preparing-'))
      try {
        await clone(target, temporary); await createCodingBranch(temporary, branch, target.baseCommit); await rename(temporary, directory)
      } catch { throw new Error(`${target.role} 仓库拉取或基线签出失败，未改用其他提交`) }
      finally { await rm(temporary, { recursive: true, force: true }) }
    }
    if (repositoryKey(await run('git', ['config', '--get', 'remote.origin.url'], directory, 15000)) !== repositoryKey(target.repository) || await run('git', ['branch', '--show-current'], directory, 15000) !== branch || await run('git', ['rev-parse', 'HEAD'], directory, 15000) !== target.baseCommit) throw new Error('仓库、分支或开发基线已变化，不能继续编码')
    for (const entry of group) if (entry.directory && !(await normalPath(join(directory, entry.directory))).isDirectory()) throw new Error('仓库模块目录不可用')
  }
}

export async function reviewRepository(task: CodingTask, root: string, group: CodingRepositoryTarget[]) {
  const local = targetTask(task, root, group), directory = local.workspace!
  await normalPath(directory)
  if (await run('git', ['rev-parse', 'HEAD'], directory, 15000) !== group[0].baseCommit || await run('git', ['branch', '--show-current'], directory, 15000) !== local.createdBranch) throw new Error('仓库基线或任务分支已变化，请重新核对')
  const files = await changedFiles(directory)
  if (files.some(file => !codeFileAllowed(file) || !group.some(item => item.writable && (!item.directory || file.startsWith(`${item.directory}/`))))) throw new Error('检测到未授权范围的变更，已阻止交付')
  if (!files.length) return { files: [], snapshot: '', baseCommit: group[0].baseCommit, unchanged: true }
  return publicationSnapshot(local, directory)
}

export function codingPrdTool(content: string) {
  return defineTool('read_prd', { description: 'Read the frozen text PRD for this task. Offset is a character index; there is no filesystem path argument.', defer: 'never', skipPermission: true,
    parameters: { type: 'object', properties: { offset: { type: 'integer', minimum: 0 } }, additionalProperties: false },
    handler: async (args: { offset?: number }) => {
      const offset = args.offset ?? 0
      if (!Number.isSafeInteger(offset) || offset < 0) return { error: '读取位置无效' }
      return { content: content.slice(offset, offset + 24000), nextOffset: content.length > offset + 24000 ? offset + 24000 : null }
    },
  })
}

export function repositoryFileTools(targets: CodingRepositoryTarget[], root: string) {
  const groups = repositoryGroups(targets), limit = 512 * 1024
  const operations = ['repo_list', 'repo_read', 'repo_write', 'repo_delete'] as const
  let queue: Promise<unknown> = Promise.resolve()
  const execute = async (name: typeof operations[number], args: { role?: RepositoryRole; path?: string; content?: string; offset?: number }) => {
    const group = groups.find(items => items.some(item => item.role === args.role)), target = group?.find(item => item.role === args.role)
    if (!group || !target || !args || typeof args.path !== 'string' || args.path.length > 240) throw new Error('请选择已分配的仓库和相对路径')
    const listing = name === 'repo_list', writing = name === 'repo_write' || name === 'repo_delete'
    if (writing && !target.writable) throw new Error('此仓库只读')
    const local = [target.directory, args.path].filter(Boolean).join('/')
    if (!codeFileAllowed(listing ? [local, 'index.ts'].filter(Boolean).join('/') : local)) throw new Error('路径不在允许的源码范围')
    if (!listing && !args.path) throw new Error('请选择文件')
    let current = join(root, group[0].role); await normalPath(current)
    for (const part of local.split('/').filter(Boolean)) {
      current = join(current, part)
      try { await normalPath(current) } catch (error) { if (name !== 'repo_write' || !absent(error)) throw error }
    }
    const offset = args.offset ?? 0
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('读取位置无效')
    if (listing) {
      const entries = (await readdir(current, { withFileTypes: true })).filter(item => (item.isFile() || item.isDirectory()) && codeFileAllowed([local, item.name, ...(item.isDirectory() ? ['index.ts'] : [])].filter(Boolean).join('/'))).map(item => item.name + (item.isDirectory() ? '/' : '')).sort()
      return { entries: entries.slice(offset, offset + 200), nextOffset: entries.length > offset + 200 ? offset + 200 : null }
    }
    if (name === 'repo_read') {
      const info = await normalPath(current)
      if (!info.isFile() || info.size > limit) throw new Error('文件过大或不是普通文件')
      const content = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(current))
      return { content: content.slice(offset, offset + 24000), nextOffset: content.length > offset + 24000 ? offset + 24000 : null }
    }
    if (name === 'repo_delete') await unlink(current)
    else {
      if (typeof args.content !== 'string' || args.content.includes('\0') || Buffer.byteLength(args.content) > limit) throw new Error('文件内容无效或超过 512 KiB')
      await mkdir(dirname(current), { recursive: true }); await normalPath(dirname(current)); await writeFile(current, args.content)
    }
    return { role: target.role, path: args.path, saved: true }
  }
  return operations.map(name => defineTool(name, { description: `${name}: use role and a path relative to its configured module. List with path="". Reads and lists accept offset; writes replace complete UTF-8 source files.`, defer: 'never', skipPermission: true,
    parameters: { type: 'object', properties: { role: { type: 'string', enum: targets.map(item => item.role) }, path: { type: 'string' }, ...(name === 'repo_write' ? { content: { type: 'string' } } : name === 'repo_delete' ? {} : { offset: { type: 'integer', minimum: 0 } }) }, required: ['role', 'path', ...(name === 'repo_write' ? ['content'] : [])], additionalProperties: false },
    handler: async (args, invocation) => {
      const result = queue.then(async () => { invocation.signal?.throwIfAborted(); return execute(name, args as Parameters<typeof execute>[1]) })
      queue = result.catch(() => {})
      return result.catch(error => ({ error: (error as NodeJS.ErrnoException).code ? '仓库文件不可用' : error instanceof Error ? error.message : '操作失败' }))
    },
  }))
}