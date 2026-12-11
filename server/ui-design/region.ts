import { randomUUID } from 'node:crypto'
import type {
  UiArtboard,
  UiColorTokenName,
  UiDesignNode,
  UiNodeLayout,
  UiNodeType,
  UiRefineConflictStrategy,
} from '../../shared/ui-design.js'
import { jsonDigest } from '../storage/json-digest.js'
import {
  UI_MAX_NODES_PER_ARTBOARD,
  UI_MAX_TREE_DEPTH,
  UiDesignValidationError,
  validateArtboard,
} from './validation.js'

export type RegionConflictCode = 'TARGET_MODIFIED' | 'TARGET_MISSING'

export class UiDesignRegionConflictError extends Error {
  constructor(readonly code: RegionConflictCode, message: string) {
    super(message)
    this.name = 'UiDesignRegionConflictError'
  }
}

export interface RegionAncestorSummary {
  id: string
  name: string
  type: 'artboard' | 'frame'
  width?: number | 'fill' | 'hug'
  height?: number | 'fill' | 'hug'
  backgroundToken?: UiColorTokenName
  layout?: UiNodeLayout
}

export interface RegionSiblingSummary {
  index: number
  id: string
  name: string
  type: UiNodeType
  isTarget: boolean
  summary: string
}

export interface LocatedTargetRegion {
  parentNodeId?: string
  parentDepth: number
  orderedNodeIds: string[]
  targetNodes: UiDesignNode[]
  targetLabel: string
  targetFingerprint: string
  ancestorPath: RegionAncestorSummary[]
  siblings: RegionSiblingSummary[]
  nonTargetNodeIds: Set<string>
  nonTargetNodeCount: number
  remainingNodeBudget: number
  remainingDepthBudget: number
}

export function countDesignNodes(nodes: readonly UiDesignNode[]): number {
  let total = 0
  for (const node of nodes) {
    total += 1
    if (node.children?.length) total += countDesignNodes(node.children)
  }
  return total
}

export function maxDesignNodeDepth(nodes: readonly UiDesignNode[], startDepth = 0): number {
  let deepest = startDepth
  for (const node of nodes) {
    if (startDepth > deepest) deepest = startDepth
    if (node.children?.length) {
      const childDepth = maxDesignNodeDepth(node.children, startDepth + 1)
      if (childDepth > deepest) deepest = childDepth
    }
  }
  return deepest
}

export function collectDesignNodeIds(nodes: readonly UiDesignNode[], into = new Set<string>()): Set<string> {
  for (const node of nodes) {
    into.add(node.id)
    if (node.children?.length) collectDesignNodeIds(node.children, into)
  }
  return into
}

function summarizeNodeCompact(node: UiDesignNode): string {
  if (node.type === 'text') {
    const snippet = (node.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 56)
    return snippet ? `文本：「${snippet}」` : '文本节点'
  }
  if (node.type === 'frame') {
    const dir = node.layout?.direction ?? 'vertical'
    const count = node.children?.length ?? 0
    return `容器 (${dir}, ${count} 个子节点)`
  }
  if (node.type === 'component-instance') {
    return `组件实例${node.variant ? ` (${node.variant})` : ''}`
  }
  if (node.type === 'icon') return '图标节点'
  return '图片节点'
}

interface NodeIndexEntry {
  node: UiDesignNode
  parentId?: string
  depth: number
  indexInParent: number
  siblingList: readonly UiDesignNode[]
  ancestorPath: RegionAncestorSummary[]
}

function indexArtboardNodes(artboard: UiArtboard): Map<string, NodeIndexEntry> {
  const index = new Map<string, NodeIndexEntry>()
  const rootSummary: RegionAncestorSummary = {
    id: artboard.id,
    name: artboard.name,
    type: 'artboard',
    width: artboard.width,
    height: artboard.height,
    backgroundToken: artboard.backgroundToken,
    layout: artboard.layout,
  }
  const walk = (
    nodes: readonly UiDesignNode[],
    parentId: string | undefined,
    depth: number,
    ancestors: RegionAncestorSummary[],
  ) => {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      index.set(node.id, {
        node,
        parentId,
        depth,
        indexInParent: i,
        siblingList: nodes,
        ancestorPath: ancestors,
      })
      if (node.type === 'frame' && node.children?.length) {
        walk(node.children, node.id, depth + 1, [
          ...ancestors,
          {
            id: node.id,
            name: node.name,
            type: 'frame',
            width: node.style?.width,
            height: node.style?.height,
            backgroundToken: node.style?.backgroundToken,
            layout: node.layout,
          },
        ])
      }
    }
  }
  walk(artboard.children, undefined, 0, [rootSummary])
  return index
}

export function locateTargetRegion(artboard: UiArtboard, requestedNodeIds: readonly string[]): LocatedTargetRegion {
  const uniqueIds = [...new Set(requestedNodeIds.map(id => id.trim()).filter(Boolean))]
  if (uniqueIds.length === 0) throw new UiDesignValidationError('请先选择至少 1 个要优化的节点')
  if (uniqueIds.length > 12) throw new UiDesignValidationError('单次局部优化最多选择 12 个同级节点')

  const index = indexArtboardNodes(artboard)
  const entries: NodeIndexEntry[] = []
  for (const id of uniqueIds) {
    const entry = index.get(id)
    if (!entry) throw new UiDesignRegionConflictError('TARGET_MISSING', `画板中未找到目标节点：${id}`)
    entries.push(entry)
  }

  const firstParentId = entries[0].parentId
  if (entries.some(entry => entry.parentId !== firstParentId)) {
    throw new UiDesignValidationError('多选局部优化仅支持同一容器下的同级节点；如需跨区域调整，请直接选中它们的公共父容器')
  }

  entries.sort((a, b) => a.indexInParent - b.indexInParent)
  const orderedNodeIds = entries.map(entry => entry.node.id)
  const targetIdSet = new Set(orderedNodeIds)
  const targetNodes = entries.map(entry => structuredClone(entry.node))

  const excludedIds = collectDesignNodeIds(targetNodes)
  const allIds = collectDesignNodeIds(artboard.children)
  const nonTargetNodeIds = new Set<string>()
  for (const id of allIds) {
    if (!excludedIds.has(id)) nonTargetNodeIds.add(id)
  }

  const totalCount = countDesignNodes(artboard.children)
  const targetSubtreeCount = countDesignNodes(targetNodes)
  const nonTargetNodeCount = Math.max(0, totalCount - targetSubtreeCount)
  const parentDepth = entries[0].depth
  const siblingList = entries[0].siblingList

  const siblings: RegionSiblingSummary[] = siblingList.map((sibling, siblingIndex) => ({
    index: siblingIndex,
    id: sibling.id,
    name: sibling.name,
    type: sibling.type,
    isTarget: targetIdSet.has(sibling.id),
    summary: summarizeNodeCompact(sibling),
  }))

  const targetLabel = targetNodes.length === 1
    ? targetNodes[0].name
    : `${targetNodes[0].name} 等 ${targetNodes.length} 个同级节点`

  return {
    parentNodeId: firstParentId,
    parentDepth,
    orderedNodeIds,
    targetNodes,
    targetLabel,
    targetFingerprint: jsonDigest(targetNodes),
    ancestorPath: entries[0].ancestorPath,
    siblings,
    nonTargetNodeIds,
    nonTargetNodeCount,
    remainingNodeBudget: Math.max(0, UI_MAX_NODES_PER_ARTBOARD - nonTargetNodeCount),
    remainingDepthBudget: Math.max(0, UI_MAX_TREE_DEPTH - parentDepth),
  }
}

export function deduplicateRefinedNodeIds(
  nodes: readonly UiDesignNode[],
  forbiddenIds: ReadonlySet<string>,
  preserveSingleRootId?: string,
): UiDesignNode[] {
  const used = new Set(forbiddenIds)
  const makeFreshId = (rawId: string, type: UiNodeType): string => {
    const cleanBase = rawId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || type
    let candidate = cleanBase
    while (!candidate || used.has(candidate)) {
      candidate = `${cleanBase.slice(0, 60)}-${randomUUID().slice(0, 6)}`
    }
    used.add(candidate)
    return candidate
  }

  const rewrite = (node: UiDesignNode, isSingleRoot: boolean): UiDesignNode => {
    const cloned = structuredClone(node)
    if (isSingleRoot && preserveSingleRootId && !used.has(preserveSingleRootId)) {
      cloned.id = preserveSingleRootId
      used.add(preserveSingleRootId)
    } else if (!cloned.id || used.has(cloned.id)) {
      cloned.id = makeFreshId(cloned.id || cloned.type, cloned.type)
    } else {
      used.add(cloned.id)
    }
    if (cloned.children?.length) {
      cloned.children = cloned.children.map(child => rewrite(child, false))
    }
    return cloned
  }

  const keepRoot = Boolean(preserveSingleRootId && nodes.length === 1)
  return nodes.map((node, idx) => rewrite(node, keepRoot && idx === 0))
}

function spliceSiblingChildren(
  nodes: readonly UiDesignNode[],
  targetNodeIds: readonly string[],
  replacement: readonly UiDesignNode[],
): UiDesignNode[] {
  const targetSet = new Set(targetNodeIds)
  const out: UiDesignNode[] = []
  let replaced = false
  for (const node of nodes) {
    if (targetSet.has(node.id)) {
      if (!replaced) {
        out.push(...replacement)
        replaced = true
      }
      continue
    }
    out.push(node)
  }
  return out
}

function updateContainerChildren(
  nodes: readonly UiDesignNode[],
  parentNodeId: string,
  updater: (children: readonly UiDesignNode[]) => UiDesignNode[],
): { nodes: UiDesignNode[]; found: boolean } {
  let found = false
  const walk = (list: readonly UiDesignNode[]): UiDesignNode[] => list.map(node => {
    if (node.id === parentNodeId && node.type === 'frame') {
      found = true
      return { ...node, children: updater(node.children ?? []) }
    }
    if (node.children?.length) {
      const nextChildren = walk(node.children)
      if (nextChildren !== node.children) return { ...node, children: nextChildren }
    }
    return node
  })
  return { nodes: walk(nodes), found }
}

export function applyRefinedRegionToArtboard(
  artboard: UiArtboard,
  options: {
    targetNodeIds: readonly string[]
    targetParentNodeId?: string
    expectedFingerprint?: string
    refinedNodes: readonly UiDesignNode[]
    conflictStrategy?: UiRefineConflictStrategy
  },
): { artboard: UiArtboard; appliedNodeIds: string[] } {
  const {
    targetNodeIds,
    targetParentNodeId,
    expectedFingerprint,
    refinedNodes,
    conflictStrategy = 'strict',
  } = options

  if (!refinedNodes.length) throw new UiDesignValidationError('候选优化结果不包含有效节点')

  if (conflictStrategy === 'insert-as-new') {
    const existingIds = collectDesignNodeIds(artboard.children)
    const existingCount = countDesignNodes(artboard.children)
    const incomingCount = countDesignNodes(refinedNodes)
    if (existingCount + incomingCount > UI_MAX_NODES_PER_ARTBOARD) {
      throw new UiDesignValidationError(`插入后画板总节点数将超过上限 (${UI_MAX_NODES_PER_ARTBOARD})，请精简画板后重试`)
    }
    const deduped = deduplicateRefinedNodeIds(refinedNodes, existingIds)
    const index = indexArtboardNodes(artboard)
    const parentEntry = targetParentNodeId ? index.get(targetParentNodeId) : undefined
    let nextChildren: UiDesignNode[]
    if (parentEntry && parentEntry.node.type === 'frame' && maxDesignNodeDepth(deduped, parentEntry.depth + 1) <= UI_MAX_TREE_DEPTH) {
      const targetSet = new Set(targetNodeIds)
      const updated = updateContainerChildren(artboard.children, targetParentNodeId!, children => {
        let lastMatchIndex = -1
        children.forEach((child, idx) => { if (targetSet.has(child.id)) lastMatchIndex = idx })
        if (lastMatchIndex >= 0) {
          return [...children.slice(0, lastMatchIndex + 1), ...deduped, ...children.slice(lastMatchIndex + 1)]
        }
        return [...children, ...deduped]
      })
      nextChildren = updated.found ? updated.nodes : [...artboard.children, ...deduped]
    } else {
      if (maxDesignNodeDepth(deduped, 0) > UI_MAX_TREE_DEPTH) {
        throw new UiDesignValidationError(`插入后节点嵌套深度超过上限 (${UI_MAX_TREE_DEPTH})`)
      }
      nextChildren = [...artboard.children, ...deduped]
    }
    const nextArtboard = validateArtboard({ ...artboard, children: nextChildren })
    return { artboard: nextArtboard, appliedNodeIds: deduped.map(node => node.id) }
  }

  let located: LocatedTargetRegion
  try {
    located = locateTargetRegion(artboard, targetNodeIds)
  } catch (error) {
    if (error instanceof UiDesignRegionConflictError) {
      throw new UiDesignRegionConflictError(
        'TARGET_MISSING',
        '原选中的目标节点已被删除或移动，无法原位替换；你可以选择「作为新节点插入」或丢弃候选。',
      )
    }
    throw error
  }

  if (targetParentNodeId !== located.parentNodeId) {
    throw new UiDesignRegionConflictError(
      'TARGET_MISSING',
      '目标节点已移动到其他容器，无法原位替换；你可以选择「作为新节点插入」或丢弃候选。',
    )
  }

  if (expectedFingerprint && located.targetFingerprint !== expectedFingerprint && conflictStrategy === 'strict') {
    throw new UiDesignRegionConflictError(
      'TARGET_MODIFIED',
      '目标区域在 AI 生成期间已被手动修改。请确认是否强制覆盖替换，或选择「作为新节点插入」。',
    )
  }

  const incomingCount = countDesignNodes(refinedNodes)
  if (located.nonTargetNodeCount + incomingCount > UI_MAX_NODES_PER_ARTBOARD) {
    throw new UiDesignValidationError(`替换后画板总节点数将超过上限 (${UI_MAX_NODES_PER_ARTBOARD})`)
  }
  if (maxDesignNodeDepth(refinedNodes, located.parentDepth) > UI_MAX_TREE_DEPTH) {
    throw new UiDesignValidationError(`替换后节点嵌套深度将超过上限 (${UI_MAX_TREE_DEPTH})`)
  }

  const preserveRootId = located.orderedNodeIds.length === 1 && refinedNodes.length === 1
    ? located.orderedNodeIds[0]
    : undefined
  const deduped = deduplicateRefinedNodeIds(refinedNodes, located.nonTargetNodeIds, preserveRootId)

  let nextChildren: UiDesignNode[]
  if (!located.parentNodeId) {
    nextChildren = spliceSiblingChildren(artboard.children, located.orderedNodeIds, deduped)
  } else {
    const updated = updateContainerChildren(artboard.children, located.parentNodeId, children =>
      spliceSiblingChildren(children, located.orderedNodeIds, deduped),
    )
    if (!updated.found) {
      throw new UiDesignRegionConflictError('TARGET_MISSING', '原目标父容器已不存在，无法原位替换')
    }
    nextChildren = updated.nodes
  }

  const nextArtboard = validateArtboard({ ...artboard, children: nextChildren })
  return { artboard: nextArtboard, appliedNodeIds: deduped.map(node => node.id) }
}
