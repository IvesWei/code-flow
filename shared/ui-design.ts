export type UiColorTokenName =
  | 'primary'
  | 'secondary'
  | 'accent'
  | 'background'
  | 'surface'
  | 'surfaceSubtle'
  | 'ink'
  | 'muted'
  | 'border'
  | 'success'
  | 'warning'
  | 'danger'

export type UiFontScaleName = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'xxl'
export type UiSpacingTokenName = 'xs' | 'sm' | 'md' | 'lg' | 'xl'
export type UiRadiusTokenName = 'sm' | 'md' | 'lg' | 'pill'
export type UiShadowLevel = 'none' | 'sm' | 'md'
export type UiAssetKind = 'icon' | 'logo' | 'image' | 'component'
export type UiNodeType = 'frame' | 'text' | 'image' | 'icon' | 'component-instance'
export type UiDevicePreset = 'desktop' | 'tablet' | 'mobile' | 'custom'
export type UiRecordStatus = 'active' | 'archived'
export type UiDesignJobKind = 'generate-design' | 'generate-asset'
export type UiDesignJobStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
export type UiCandidateStatus = 'pending' | 'adopted' | 'discarded'
export type UiAssetCandidateStatus = 'pending' | 'approved' | 'rejected'

export interface UiStyleTokens {
  colors: Record<UiColorTokenName, string>
  typography: {
    fontFamily: string
    headingFont: string
    baseSize: number
    scale: Record<UiFontScaleName, number>
    lineHeight: number
    headingWeight: 500 | 600 | 700
  }
  spacing: Record<UiSpacingTokenName, number>
  radius: Record<UiRadiusTokenName, number>
  shadow: {
    sm: string
    md: string
  }
}

export interface UiStyleRef {
  styleId: string
  styleVersionId: string
}

export interface UiAssetRef {
  assetId: string
  versionId: string
  kind: UiAssetKind
}

export interface UiStyleVersion {
  versionId: string
  versionNumber: number
  summary: string
  rules: string[]
  forbiddenRules: string[]
  tokens: UiStyleTokens
  createdAt: string
  fingerprint: string
}

export type UiStyleThemeMode = 'light' | 'dark'
export type UiStyleDensity = 'compact' | 'comfortable' | 'spacious'
export type UiStyleTokenSource = 'observed' | 'inferred'

export interface UiStylePaletteHint {
  hex: string
  ratio: number
  roleHint?: 'background' | 'surface' | 'text' | 'accent' | 'border'
  saturation?: number
  lightness?: number
}

export interface UiStyleContrastCheck {
  id: 'ink-on-background' | 'ink-on-surface' | 'muted-on-surface' | 'primary-button'
  label: string
  foreground: string
  background: string
  ratio: number
  minimum: number
  passed: boolean
  suggestedColor?: string
  targetToken?: UiColorTokenName
}

export interface UiStyleDetectionDraft {
  name: string
  description: string
  summary: string
  rules: string[]
  forbiddenRules: string[]
  tokens: UiStyleTokens
}

export interface UiStyleDetectionAnalysis {
  themeMode: UiStyleThemeMode
  density: UiStyleDensity
  visualTags: string[]
  styleNotes: string
  tokenSources: Record<UiColorTokenName, UiStyleTokenSource>
  warnings: string[]
}

export interface UiStyleDetectionResult {
  draft: UiStyleDetectionDraft
  analysis: UiStyleDetectionAnalysis
  contrastChecks: UiStyleContrastCheck[]
  agentRunId: string
  model: string
  providerId: string
}

export interface UiStyle {
  id: string
  ownerId: number
  name: string
  description: string
  status: UiRecordStatus
  version: number
  latestVersionNumber: number
  versions: UiStyleVersion[]
  createdAt: string
  updatedAt: string
}

export interface UiNodePadding {
  top: number
  right: number
  bottom: number
  left: number
}

export interface UiNodeLayout {
  direction?: 'vertical' | 'horizontal' | 'free'
  gap?: number
  padding?: UiNodePadding
  alignItems?: 'start' | 'center' | 'end' | 'stretch'
  justifyContent?: 'start' | 'center' | 'end' | 'between'
  wrap?: boolean
}

export interface UiNodeStyle {
  width?: number | 'fill' | 'hug'
  height?: number | 'fill' | 'hug'
  minWidth?: number
  minHeight?: number
  x?: number
  y?: number
  backgroundToken?: UiColorTokenName
  backgroundColor?: string
  textToken?: UiColorTokenName
  textColor?: string
  borderToken?: UiColorTokenName
  borderColor?: string
  borderWidth?: number
  radiusToken?: UiRadiusTokenName
  radius?: number
  shadow?: UiShadowLevel
  fontSizeToken?: UiFontScaleName
  fontSize?: number
  fontWeight?: 400 | 500 | 600 | 700
  textAlign?: 'left' | 'center' | 'right'
  opacity?: number
}

export interface UiDesignNode {
  id: string
  type: UiNodeType
  name: string
  visible?: boolean
  locked?: boolean
  layout?: UiNodeLayout
  style?: UiNodeStyle
  text?: string
  assetRef?: UiAssetRef
  variant?: string
  propOverrides?: Record<string, string | boolean>
  children?: UiDesignNode[]
}

export interface UiComponentPropDef {
  name: string
  label: string
  type: 'text' | 'boolean' | 'enum' | 'token-color'
  defaultValue: string | boolean
  options?: string[]
}

export interface UiComponentVariant {
  name: string
  label: string
  propOverrides?: Record<string, string | boolean>
  styleOverrides?: UiNodeStyle
}

export interface UiComponentSpec {
  root: UiDesignNode
  props: UiComponentPropDef[]
  variants: UiComponentVariant[]
  defaultWidth: number
  defaultHeight: number
}

export interface UiAssetImageFile {
  fileId: string
  fileName: string
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/svg+xml'
  sizeBytes: number
  sha256: string
  width?: number
  height?: number
}

export interface UiAssetVersion {
  versionId: string
  versionNumber: number
  source: 'manual' | 'preset' | 'ai-approved'
  compatibleStyleIds?: string[]
  styleRef?: UiStyleRef
  svg?: string
  imageFile?: UiAssetImageFile
  component?: UiComponentSpec
  tags: string[]
  notes?: string
  createdAt: string
  fingerprint: string
}

export interface UiAsset {
  id: string
  ownerId: number
  name: string
  kind: UiAssetKind
  description: string
  status: UiRecordStatus
  version: number
  latestVersionNumber: number
  versions: UiAssetVersion[]
  createdAt: string
  updatedAt: string
}

export interface UiAssetCandidate {
  id: string
  ownerId: number
  jobId: string
  kind: 'icon' | 'logo' | 'component'
  name: string
  description: string
  targetAssetId?: string
  styleRef: UiStyleRef
  tags: string[]
  svg?: string
  component?: UiComponentSpec
  status: UiAssetCandidateStatus
  version: number
  approvedAssetId?: string
  approvedVersionId?: string
  createdAt: string
  updatedAt: string
  reviewedAt?: string
}

export interface UiArtboard {
  id: string
  name: string
  description?: string
  x: number
  y: number
  width: number
  height: number
  devicePreset?: UiDevicePreset
  backgroundToken?: UiColorTokenName
  layout: UiNodeLayout
  children: UiDesignNode[]
}

export interface UiDocumentSnapshot {
  snapshotId: string
  versionNumber: number
  label: string
  createdAt: string
  styleRef: UiStyleRef
  artboards: UiArtboard[]
  fingerprint: string
  confirmedForHandoff?: boolean
  confirmedAt?: string
}

export interface UiComplianceIssue {
  assetId: string
  versionId: string
  name: string
  reason: string
}

export interface UiComplianceReport {
  requiredSatisfied: boolean
  usedAssets: { assetId: string; versionId: string; kind: UiAssetKind; count: number }[]
  missingRequiredAssets: UiComplianceIssue[]
  incompatibleAssets: UiComplianceIssue[]
  warnings: string[]
}

export type UiDesignGenerationMode = 'new-artboard' | 'regenerate-artboard' | 'refine-node'
export type UiRefineConflictStrategy = 'strict' | 'force-replace' | 'insert-as-new'

export interface UiRefinementTurn {
  prompt: string
  at: string
  summary?: string
}

export interface UiDesignCandidate {
  id: string
  jobId: string
  mode: UiDesignGenerationMode
  targetArtboardId?: string
  targetNodeId?: string
  targetNodeIds?: string[]
  targetParentNodeId?: string
  targetNodeLabel?: string
  targetFingerprint?: string
  refinedNodes?: UiDesignNode[]
  refinementHistory?: UiRefinementTurn[]
  parentCandidateId?: string
  baseDocumentVersion: number
  prompt: string
  styleRef: UiStyleRef
  requiredAssets: UiAssetRef[]
  referenceAssets: UiAssetRef[]
  artboards: UiArtboard[]
  compliance: UiComplianceReport
  status: UiCandidateStatus
  inProgress?: boolean
  createdAt: string
  resolvedAt?: string
}

export type UiDesignJobSlotStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface UiDesignJobSlot {
  slotId: string
  name: string
  description?: string
  x: number
  y: number
  width: number
  height: number
  devicePreset?: UiDevicePreset
  requiredAssetIds?: string[]
  status: UiDesignJobSlotStatus
  startedAt?: string
  endedAt?: string
  error?: string
  artboardId?: string
  agentRunId?: string
}

export interface UiDesignJob {
  id: string
  ownerId: number
  kind: UiDesignJobKind
  documentId?: string
  targetAssetKind?: 'icon' | 'logo' | 'component'
  baseDocumentVersion?: number
  modelId: string
  prompt: string
  styleRef: UiStyleRef
  requiredAssets: UiAssetRef[]
  referenceAssets: UiAssetRef[]
  status: UiDesignJobStatus
  strategy?: 'single' | 'multi-batch' | 'refine-node'
  targetArtboardId?: string
  targetNodeIds?: string[]
  baseCandidateId?: string
  sharedLayout?: string
  slots?: UiDesignJobSlot[]
  startedAt: string
  endedAt?: string
  error?: string
  candidateId?: string
  assetCandidateIds?: string[]
  agentRunId?: string
}

export interface UiRequirementLink {
  projectId: string
  revisionId: string
  title: string
  summary: string
}

export interface UiDesignDocument {
  id: string
  ownerId: number
  title: string
  description: string
  status: UiRecordStatus
  version: number
  modelId: string
  styleRef: UiStyleRef
  artboards: UiArtboard[]
  snapshots: UiDocumentSnapshot[]
  candidates: UiDesignCandidate[]
  jobs: UiDesignJob[]
  requirementLink?: UiRequirementLink
  createdAt: string
  updatedAt: string
}

export interface UiDesignExportPackage {
  schemaVersion: 1
  exportedAt: string
  document: {
    id: string
    title: string
    description: string
    version: number
    snapshotId?: string
    snapshotLabel?: string
    confirmedForHandoff?: boolean
    requirementLink?: UiRequirementLink
  }
  style: {
    styleId: string
    name: string
    version: UiStyleVersion
  }
  assets: {
    assetId: string
    name: string
    kind: UiAssetKind
    version: UiAssetVersion
  }[]
  artboards: UiArtboard[]
}

export interface UiConfirmedRequirementSource {
  projectId: string
  revisionId: string
  title: string
  summary: string
  confirmedAt: string
  requirementCount: number
}

export type UiDesignRecordKind = 'style' | 'asset' | 'document' | 'asset-candidate'

export interface UiDesignRepository {
  verify(): Promise<void>
  recover(): Promise<void>
  listStyles(ownerId: number): Promise<UiStyle[]>
  getStyle(id: string, ownerId: number): Promise<UiStyle | undefined>
  createStyle(style: UiStyle): Promise<void>
  replaceStyle(style: UiStyle, expectedVersion: number): Promise<void>
  listAssets(ownerId: number): Promise<UiAsset[]>
  getAsset(id: string, ownerId: number): Promise<UiAsset | undefined>
  createAsset(asset: UiAsset): Promise<void>
  replaceAsset(asset: UiAsset, expectedVersion: number): Promise<void>
  listDocuments(ownerId: number): Promise<UiDesignDocument[]>
  getDocument(id: string, ownerId: number): Promise<UiDesignDocument | undefined>
  createDocument(document: UiDesignDocument): Promise<void>
  replaceDocument(document: UiDesignDocument, expectedVersion: number): Promise<void>
  listAssetCandidates(ownerId: number): Promise<UiAssetCandidate[]>
  getAssetCandidate(id: string, ownerId: number): Promise<UiAssetCandidate | undefined>
  createAssetCandidate(candidate: UiAssetCandidate): Promise<void>
  replaceAssetCandidate(candidate: UiAssetCandidate, expectedVersion: number): Promise<void>
}
