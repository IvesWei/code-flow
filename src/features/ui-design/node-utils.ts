import type {
  UiArtboard,
  UiAsset,
  UiAssetVersion,
  UiColorTokenName,
  UiDesignNode,
  UiFontScaleName,
  UiRadiusTokenName,
  UiStyle,
  UiStyleRef,
  UiStyleTokens,
  UiStyleVersion,
} from '../../../shared/ui-design'

export const colorTokenLabels: Record<UiColorTokenName, string> = {
  primary: '主色 primary',
  secondary: '辅助色 secondary',
  accent: '强调色 accent',
  background: '画布底色 background',
  surface: '表面色 surface',
  surfaceSubtle: '次级表面 surfaceSubtle',
  ink: '正文墨色 ink',
  muted: '弱化文字 muted',
  border: '边框色 border',
  success: '成功色 success',
  warning: '警告色 warning',
  danger: '危险色 danger',
}

export const radiusTokenLabels: Record<UiRadiusTokenName, string> = {
  sm: '小圆角 sm',
  md: '中圆角 md',
  lg: '大圆角 lg',
  pill: '胶囊 pill',
}

export const fontScaleLabels: Record<UiFontScaleName, string> = {
  xs: '极小 xs',
  sm: '小号 sm',
  md: '正文 md',
  lg: '副标题 lg',
  xl: '标题 xl',
  xxl: '主标题 xxl',
}

export const defaultFallbackTokens: UiStyleTokens = {
  colors: {
    primary: '#286b4e',
    secondary: '#3c5247',
    accent: '#1d7a5f',
    background: '#f5f6f5',
    surface: '#ffffff',
    surfaceSubtle: '#f0f3f1',
    ink: '#252b2a',
    muted: '#626c67',
    border: '#dfe4e1',
    success: '#247a52',
    warning: '#b7791f',
    danger: '#c53f34',
  },
  typography: {
    fontFamily: '"IBM Plex Sans", "Noto Sans SC", system-ui, sans-serif',
    headingFont: '"IBM Plex Sans", "Noto Sans SC", system-ui, sans-serif',
    baseSize: 14,
    scale: { xs: 11, sm: 12, md: 14, lg: 16, xl: 20, xxl: 26 },
    lineHeight: 1.5,
    headingWeight: 600,
  },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 },
  radius: { sm: 4, md: 6, lg: 10, pill: 999 },
  shadow: {
    sm: '0px 1px 2px rgba(24, 34, 29, 0.06)',
    md: '0px 8px 20px rgba(24, 34, 29, 0.08)',
  },
}

export function resolveStyleVersion(styles: readonly UiStyle[], ref?: UiStyleRef): { style?: UiStyle; version?: UiStyleVersion; tokens: UiStyleTokens } {
  if (!ref) {
    const first = styles[0]
    const ver = first?.versions.at(-1)
    return { style: first, version: ver, tokens: ver?.tokens ?? defaultFallbackTokens }
  }
  const style = styles.find(item => item.id === ref.styleId)
  const version = style?.versions.find(v => v.versionId === ref.styleVersionId) ?? style?.versions.at(-1)
  return { style, version, tokens: version?.tokens ?? defaultFallbackTokens }
}

export function resolveAssetVersion(assets: readonly UiAsset[], assetId?: string, versionId?: string): {
  asset?: UiAsset
  version?: UiAssetVersion
  latestVersion?: UiAssetVersion
  isOutdated: boolean
} {
  if (!assetId) return { isOutdated: false }
  const asset = assets.find(item => item.id === assetId)
  if (!asset) return { isOutdated: false }
  const latestVersion = asset.versions.at(-1)
  const version = versionId ? asset.versions.find(v => v.versionId === versionId) : latestVersion
  const isOutdated = Boolean(version && latestVersion && version.versionId !== latestVersion.versionId)
  return { asset, version, latestVersion, isOutdated }
}

export function svgToDataUrl(svg: string, color?: string): string {
  const colored = color ? svg.replace(/currentColor/gi, color) : svg
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(colored)}`
}

export function interpolateTemplate(text: string, props: Record<string, string | boolean>): string {
  return text.replace(/\{\{\s*([A-Za-z0-9_-]+)(?:\|\|([A-Za-z0-9_-]+))?\s*\}\}/g, (_match, first: string, fallback?: string) => {
    const firstVal = props[first]
    if (typeof firstVal === 'string' && firstVal.length > 0) return firstVal
    if (typeof firstVal === 'boolean') return firstVal ? '是' : '否'
    if (fallback) {
      const secondVal = props[fallback]
      if (typeof secondVal === 'string') return secondVal
    }
    return ''
  })
}

export function createNodeId(prefix = 'node'): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`
}

export function findNodeInTree(nodes: readonly UiDesignNode[], targetId: string): UiDesignNode | undefined {
  for (const node of nodes) {
    if (node.id === targetId) return node
    if (node.children?.length) {
      const found = findNodeInTree(node.children, targetId)
      if (found) return found
    }
  }
  return undefined
}

export function findNodeLocation(artboards: readonly UiArtboard[], nodeId: string): { artboard: UiArtboard; node: UiDesignNode } | undefined {
  for (const artboard of artboards) {
    const node = findNodeInTree(artboard.children, nodeId)
    if (node) return { artboard, node }
  }
  return undefined
}

export function updateNodeInList(nodes: readonly UiDesignNode[], targetId: string, updater: (node: UiDesignNode) => UiDesignNode): UiDesignNode[] {
  return nodes.map(node => {
    if (node.id === targetId) return updater(node)
    if (node.children?.length) {
      const nextChildren = updateNodeInList(node.children, targetId, updater)
      if (nextChildren !== node.children) return { ...node, children: nextChildren }
    }
    return node
  })
}

export function removeNodeInList(nodes: readonly UiDesignNode[], targetId: string): UiDesignNode[] {
  const out: UiDesignNode[] = []
  for (const node of nodes) {
    if (node.id === targetId) continue
    if (node.children?.length) {
      out.push({ ...node, children: removeNodeInList(node.children, targetId) })
    } else {
      out.push(node)
    }
  }
  return out
}

export function reorderNodeInList(nodes: readonly UiDesignNode[], targetId: string, delta: -1 | 1): UiDesignNode[] {
  const index = nodes.findIndex(item => item.id === targetId)
  if (index !== -1) {
    const targetIndex = index + delta
    if (targetIndex < 0 || targetIndex >= nodes.length) return [...nodes]
    const next = [...nodes]
    const [moved] = next.splice(index, 1)
    next.splice(targetIndex, 0, moved)
    return next
  }
  return nodes.map(node => node.children?.length ? { ...node, children: reorderNodeInList(node.children, targetId, delta) } : node)
}

export function insertChildNode(artboard: UiArtboard, parentNodeId: string | undefined, child: UiDesignNode): UiArtboard {
  if (!parentNodeId) return { ...artboard, children: [...artboard.children, child] }
  let inserted = false
  const insert = (nodes: readonly UiDesignNode[]): UiDesignNode[] => nodes.map(node => {
    if (node.id === parentNodeId && node.type === 'frame') {
      inserted = true
      return { ...node, children: [...(node.children ?? []), child] }
    }
    if (node.children?.length) return { ...node, children: insert(node.children) }
    return node
  })
  const nextChildren = insert(artboard.children)
  if (inserted) return { ...artboard, children: nextChildren }
  return { ...artboard, children: [...artboard.children, child] }
}

export function cloneNodeWithFreshIds(node: UiDesignNode): UiDesignNode {
  return {
    ...structuredClone(node),
    id: createNodeId(node.type === 'frame' ? 'frame' : node.type === 'text' ? 'txt' : 'node'),
    ...(node.children ? { children: node.children.map(cloneNodeWithFreshIds) } : {}),
  }
}

export function cloneArtboardWithFreshIds(artboard: UiArtboard, offsetX = 60, offsetY = 40): UiArtboard {
  return {
    ...structuredClone(artboard),
    id: createNodeId('board'),
    name: `${artboard.name} (副本)`,
    x: artboard.x + offsetX,
    y: artboard.y + offsetY,
    children: artboard.children.map(cloneNodeWithFreshIds),
  }
}

export function findNodeParentInfo(
  artboard: UiArtboard,
  targetId: string,
): { parentId: string | undefined; index: number; siblingIds: string[] } | undefined {
  const walk = (nodes: readonly UiDesignNode[], parentId: string | undefined): { parentId: string | undefined; index: number; siblingIds: string[] } | undefined => {
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].id === targetId) {
        return { parentId, index: i, siblingIds: nodes.map(n => n.id) }
      }
      if (nodes[i].children?.length) {
        const found = walk(nodes[i].children!, nodes[i].id)
        if (found) return found
      }
    }
    return undefined
  }
  return walk(artboard.children, undefined)
}

export function orderSiblingNodeIds(artboard: UiArtboard, nodeIds: readonly string[]): string[] {
  if (nodeIds.length <= 1) return [...nodeIds]
  const first = findNodeParentInfo(artboard, nodeIds[0])
  if (!first) return [...nodeIds]
  const selectedSet = new Set(nodeIds)
  return first.siblingIds.filter(id => selectedSet.has(id))
}

export function previewRefinedRegionOnArtboard(
  artboard: UiArtboard,
  targetNodeIds: readonly string[],
  targetParentNodeId: string | undefined,
  refinedNodes: readonly UiDesignNode[],
): { artboard: UiArtboard; highlightNodeIds: string[] } {
  if (!refinedNodes.length) return { artboard, highlightNodeIds: [] }
  const targetSet = new Set(targetNodeIds)
  const previewNodes = refinedNodes.map(node => structuredClone(node))
  const highlightNodeIds = previewNodes.map(node => node.id)

  const spliceIn = (nodes: readonly UiDesignNode[]): { next: UiDesignNode[]; spliced: boolean } => {
    let spliced = false
    const out: UiDesignNode[] = []
    for (const node of nodes) {
      if (targetSet.has(node.id)) {
        if (!spliced) {
          out.push(...previewNodes)
          spliced = true
        }
        continue
      }
      out.push(node)
    }
    return { next: out, spliced }
  }

  if (!targetParentNodeId) {
    const res = spliceIn(artboard.children)
    if (res.spliced) return { artboard: { ...artboard, children: res.next }, highlightNodeIds }
    return { artboard: { ...artboard, children: [...artboard.children, ...previewNodes] }, highlightNodeIds }
  }

  let matched = false
  const walk = (nodes: readonly UiDesignNode[]): UiDesignNode[] => nodes.map(node => {
    if (node.id === targetParentNodeId && node.type === 'frame') {
      const res = spliceIn(node.children ?? [])
      matched = true
      return { ...node, children: res.spliced ? res.next : [...(node.children ?? []), ...previewNodes] }
    }
    if (node.children?.length) {
      const nextChildren = walk(node.children)
      if (nextChildren !== node.children) return { ...node, children: nextChildren }
    }
    return node
  })
  const updatedChildren = walk(artboard.children)
  if (matched) return { artboard: { ...artboard, children: updatedChildren }, highlightNodeIds }
  return { artboard: { ...artboard, children: [...artboard.children, ...previewNodes] }, highlightNodeIds }
}
