import type { RepositoryConfig, RepositoryConfigs, RepositoryRole } from './code-repositories.js'
import type { RichDocInlineAiAction, RichDocInlineAiOutput, RichDocMark, RichDocNode, RichDocument } from './rich-doc.js'
export type RequirementRemoteCodeConfig = RepositoryConfig
export type RequirementCodingResult = { kind: 'task'; task: { id: string; status: import('./task.js').TaskStatus; baseCommit: string }; created: boolean } | { kind: 'choose-base'; role?: RepositoryRole; head: string; designCommits: string[] }
export interface RequirementSource {
  id: string
  name: string
  kind: 'file' | 'url'
  sha256: string
  sizeBytes: number
  storageKey?: string
  url?: string
  remoteCode?: RequirementRemoteCodeConfig & { commit: string }
  repositoryRole?: RepositoryRole
}
export interface RequirementQuestion {
  id: string
  priority: 'P0' | 'P1' | 'P2'
  text: string
  impact: string
  choices: string[]
  recommendation: string
  capture?: { fingerprint: string; blockIds: string[] }
}
export type RequirementClarificationMode = 'interactive' | 'auto-recommended'
export interface RequirementDecision {
  question: RequirementQuestion
  answer: string
  at: string
  autoAccepted?: boolean
}
export interface PrdBlock {
  id: string
  title: string
  module?: string
  content: string
  requirementIds: string[]
  sourceIds: string[]
  table?: { columns: string[]; rows: string[][] }
}
export interface PrdRequirement {
  id: string
  title: string
  capability?: string
  description: string
  fields?: { name: string; description: string }[]
  scenario?: string
  acceptance: { id: string; text: string }[]
  sourceIds: string[]
  nonVisualReason?: string
  specification?: PrdFunctionSpecification
}
export type PrdFieldChange = '新增' | '变更' | '删除' | '既有'
export interface BusinessReviewChange {
  requirementId: string
  kind: Exclude<PrdFieldChange, '既有'>
  scope: 'ui' | 'logic'
  text: string
  basis: string
  screenIds: string[]
}
export interface BusinessReview {
  changes: BusinessReviewChange[]
  pending: { requirementId: string; text: string }[]
}
export interface PrdFunctionSpecification {
  fields: { name: string; id: string; type: string; required: '是' | '否' | '待确认'; source: string; change?: PrdFieldChange; options: string[] }[]
  transitions: { id: string; from: string; to: string; event: string; precondition: string; role: string; effects: string }[]
  rules: { id: string; kind: '校验规则' | '计算 / 编号生成规则'; business: string; detail: string; validation: '双端' | '仅后端' | '待确认'; scope: string; businessVisible?: boolean }[]
  exceptions: { id: string; condition: string; outcome: string; dataImpact: '整体回滚' | '部分成功' | '只读保留' | '待确认' }[]
  permissions: { id: string; role: string; operation: string; availability: '可用' | '仅查看' | '不可见' | '待确认'; scope: string }[]
  criteria: { id: string; acceptanceId: string; given: string; when: string; then: string; example: string; refs: string[] }[]
}
export interface StructuredPrd {
  templateVersion?: 2
  title: string
  summary: string
  blocks: PrdBlock[]
  requirements: PrdRequirement[]
}
export interface RequirementScopeBlock {
  blockId: string
  kind: 'existing' | 'new'
  reason: string
}
export interface RequirementCapturePlan {
  version: 1
  fingerprint: string
  blocks: RequirementScopeBlock[]
  views?: { blockId: string; viewId: string }[]
  sourceFallback?: { code: string; blocks: { blockId: string; fields: string[]; content: string[] }[]; images?: { blockId: string; createdAt: string; image: RequirementSource }[] }
}
export interface RequirementScopeCheckpoint extends RequirementCapturePlan {
  prd: StructuredPrd
  mapping?: RequirementCaptureMappingPage[]
}
export interface RequirementCaptureMappingPage {
  blockId: string
  kind: 'existing'
  path: string
  sourceId: string
  quote: string
  openDialog?: string
  activate?: { kind: 'tab' | 'dialog'; name: string }[]
  expectedFields?: string[]
  expectedContent?: string[]
  discover?: RequirementCaptureDiscovery[]
}
export interface RequirementCaptureDiscovery {
  fromPath: string
  path: string
  column: string
  queryKeys: string[]
  sourceId: string
  quote: string
  columnQuote: string
  handler?: string
  tabs?: string[]
  expectedFields?: string[]
  expectedContent?: string[]
}
export interface RequirementPrototypeCapture {
  mode?: 'viewport' | 'element' | 'fullPage'
  scrollTo?: string
  selector?: string
  padding?: number
}
export interface RequirementScreen {
  id: string
  prototypeId?: string
  title: string
  state: string
  proves?: string
  capture?: RequirementPrototypeCapture
  requirementIds: string[]
  acceptanceIds: string[]
  html: string
}
export interface RequirementPrototype {
  id: string
  title: string
  mode?: 'incremental' | 'redesign'
  sourceAnchor?: { route: string; layout: string; pageFile: string }
  html: string
  states: {
    id: string
    name: string
    proves?: string
    capture?: RequirementPrototypeCapture
    requirementIds: string[]
    acceptanceIds: string[]
    changes: { node: string; text?: string; value?: string; hidden?: boolean }[]
  }[]
}
export interface RequirementSourceAnchor {
  domain: string
  sourceId: string
  route?: string
  layout?: string
  menu?: string
  pageFile: string
  position?: 'viewport' | 'lower' | 'dialog' | 'drawer' | 'tab'
  summary: string
}
export interface RequirementStageState {
  analysisFingerprint?: string
  prdInputFingerprint?: string
  prdRevisionId?: string
  prdClarificationJobId?: string
}
export interface RequirementDocCommentAnchor {
  kind: 'prd' | 'requirement' | 'spec-item' | 'ui-link' | 'text-selection'
  requirementId?: string
  itemId?: string
  label: string
  quote?: string
}
export type PrdRichDocMark = RichDocMark
export type PrdRichDocNode = RichDocNode
export type PrdRichDocument = RichDocument
export type RequirementInlineAiAction = RichDocInlineAiAction
export type RequirementInlineAiOutput = RichDocInlineAiOutput
export interface RequirementInlineAiInput {
  project: RequirementProject
  revision: RequirementRevision
  action: RequirementInlineAiAction
  selectedText: string
  instruction: string
  surroundingContext?: string
  requirementId?: string
}
export interface RequirementAlignPrdInput {
  project: RequirementProject
  revision: RequirementRevision
  richDocMarkdown: string
  syncIssues: string[]
}
export interface RequirementAlignPrdOutput {
  prd: StructuredPrd
  summary?: string
}
export interface RequirementDocCommentReply {
  id: string
  authorLogin: string
  body: string
  createdAt: string
}
export interface RequirementDocComment {
  id: string
  anchor: RequirementDocCommentAnchor
  authorLogin: string
  body: string
  status: 'open' | 'resolved'
  replies: RequirementDocCommentReply[]
  createdAt: string
  updatedAt: string
  resolvedAt?: string
}
export interface RequirementUiDesignLink {
  id: string
  requirementId: string
  documentId: string
  artboardId: string
  snapshotId?: string
  snapshotVersionNumber?: number
  pinnedNodeIds?: string[]
  caption?: string
  linkedAt: string
}
export interface RequirementUiDesignPreviewItem {
  link: RequirementUiDesignLink
  available: boolean
  unavailableReason?: string
  documentTitle?: string
  artboard?: import('./ui-design.js').UiArtboard
  style?: import('./ui-design.js').UiStyle
  styleVersion?: import('./ui-design.js').UiStyleVersion
  assets?: import('./ui-design.js').UiAsset[]
  hasNewerSnapshot?: boolean
  latestSnapshotId?: string
  latestSnapshotVersionNumber?: number
  latestSnapshotLabel?: string
}
export interface RequirementPrdRefinementTurn {
  instruction: string
  at: string
  summary?: string
}
export interface RequirementPrdRefinementCandidate {
  id: string
  targetRequirementId: string
  targetTitle: string
  targetFingerprint: string
  instruction: string
  summary?: string
  refinedRequirement: PrdRequirement
  history: RequirementPrdRefinementTurn[]
  commentIds?: string[]
  parentCandidateId?: string
  status: 'pending' | 'adopted' | 'discarded'
  createdAt: string
  resolvedAt?: string
}
export interface RequirementRevision {
  id: string
  createdAt: string
  prd: StructuredPrd
  richDoc?: PrdRichDocument
  richDocSyncIssues?: string[]
  businessReview?: BusinessReview & { revisionId: string }
  confirmedAt?: string
  screens: RequirementScreen[]
  prototypes?: RequirementPrototype[]
  designConfirmedAt?: string
  noDesignConfirmedAt?: string
  screenshots?: { screenId: string; storageKey: string; sha256: string }[]
  validation?: { at: string; errors: string[] }
  existingPages?: { blockId: string; viewId?: string; path: string; capturedAt: string; fingerprint: string; image: RequirementSource; structure: string }[]
  capturePlan?: RequirementCapturePlan
  comments?: RequirementDocComment[]
  uiDesignLinks?: RequirementUiDesignLink[]
  prdRefinements?: RequirementPrdRefinementCandidate[]
}
export type RequirementJobStage = 'analyze' | 'prd' | 'design' | 'validate' | 'reconstruct' | 'business-review'
export interface RequirementJob {
  id: string
  stage: RequirementJobStage
  revisionId?: string
  status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'
  startedAt: string
  endedAt?: string
  error?: string
  interaction?: { kind: 'browser_login'; phase: 'ready' | 'opened'; origin: string; expiresAt: string }
}
export interface RequirementLoginControls {
  origin: string
  expiresAt: string
  open(): Promise<void>
}
export interface RequirementProject {
  schemaVersion: 1
  id: string
  ownerId: number
  version: number
  title: string
  description: string
  modelId: string
  clarificationMode?: RequirementClarificationMode
  webResearchEnabled?: boolean
  remoteCodeConfig?: RequirementRemoteCodeConfig
  repositories?: RepositoryConfigs
  codingHandoffs?: { revisionId: string; taskId: string }[]
  planningHandoffs?: { revisionId: string; planningId: string }[]
  preview?: { origin: string; generation: number; entryPaths?: string[] }
  scopeCheckpoint?: RequirementScopeCheckpoint
  sourceAnchors?: RequirementSourceAnchor[]
  stageState?: RequirementStageState
  createdAt: string
  updatedAt: string
  status: 'draft' | 'running' | 'needs_input' | 'prd_review' | 'design_review' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
  sources: RequirementSource[]
  evidence: { sourceId: string; summary: string; limitations: string; references?: { path: string; quote: string }[] }[]
  questions: RequirementQuestion[]
  decisions: RequirementDecision[]
  revisions: RequirementRevision[]
  prototypeConversations?: RequirementPrototypeConversation[]
  jobs: RequirementJob[]
  events: { id: string; at: string; text: string; jobId?: string }[]
}
export interface RequirementPrototypeConversation {
  prototypeId: string
  conversationId: string
  sdkSessionId: string
  modelId: string
  contextFingerprint?: string
  prototypeFingerprint?: string
  skillFingerprint?: string
}
export interface RequirementRepository {
  list(ownerId: number): Promise<RequirementProject[]>
  get(id: string, ownerId: number): Promise<RequirementProject | undefined>
  create(project: RequirementProject): Promise<void>
  replace(project: RequirementProject, expectedVersion: number): Promise<void>
  recover(): Promise<void>
  appendConversation?(ownerId: number, projectId: string, jobId: string, entry: RequirementConversationEntry): Promise<void>
  readJobTrace?(ownerId: number, projectId: string, jobId: string, after?: string): Promise<RequirementTracePage>
  readJobReply?(ownerId: number, projectId: string, jobId: string, entryId: string, offset: number): Promise<RequirementReplyPage | undefined>
  readPrdAudit?(ownerId: number, projectId: string, jobId: string): Promise<RequirementPrdAudit | undefined>
}
export interface RequirementPrdGrounding {
  blocks: RequirementScopeBlock[]
  pages: NonNullable<RequirementRevision['existingPages']>
  sourceFallback?: NonNullable<RequirementCapturePlan['sourceFallback']>
}
export interface RequirementPrdCheckpoint {
  version: 1
  fingerprint: string
  grounding?: RequirementPrdGrounding
  candidate?: string
}
export interface RequirementPrdAudit {
  checkpoint?: Record<string, unknown>
  legacy?: { start: Record<string, unknown>; prompt: string; candidate: string }
}
export interface RequirementConversationEntry {
  conversationId: string
  sdkSessionId?: string
  sequence: number
  requestIndex: number
  createdAt: string
  kind: string
  body: Record<string, unknown>
}
export interface RequirementTraceEntry {
  id: string
  at: string
  conversationId: string
  requestIndex: number
  kind: string
  title: string
  detail?: string
  toolCallId?: string
  tone?: 'error' | 'warning'
  truncated?: boolean
}
export interface RequirementTracePage {
  entries: RequirementTraceEntry[]
  cursor?: string
  hasMore: boolean
}
export const requirementReplyPageSize = 4000
export interface RequirementReplyPage { text: string; nextOffset?: number }
export type RequirementContextSourceKind = 'requirement-prd' | 'ui-design' | 'testing-package'
export interface RequirementContextCatalogItem {
  kind: RequirementContextSourceKind
  id: string
  title: string
  subtitle: string
  updatedAt: string
  revisionId?: string
  snapshotId?: string
}
export interface RequirementContextCatalog {
  requirementPrds: RequirementContextCatalogItem[]
  uiDesigns: RequirementContextCatalogItem[]
  testingPackages: RequirementContextCatalogItem[]
}
export interface RequirementModelResult {
  businessReview?: BusinessReview
  evidence?: RequirementProject['evidence']
  sourceAnchors?: RequirementSourceAnchor[]
  questions?: RequirementQuestion[]
  prd?: StructuredPrd
  screens?: RequirementScreen[]
  prototypes?: RequirementPrototype[]
  existingPages?: RequirementRevision['existingPages']
  capturePlan?: RequirementCapturePlan
}
export interface RequirementDesignValidationFeedback {
  reason: string
  candidate: Pick<RequirementModelResult, 'screens' | 'prototypes'>
  states: {
    screenId: string
    state: string
    viewports: { width: number; height: number; errors: string[] }[]
  }[]
}
export interface RequirementDesignAdjustment {
  screenId: string
  instruction: string
  validationFeedback?: RequirementDesignValidationFeedback
}
export interface RequirementPrdLocalRefineInput {
  project: RequirementProject
  revision: RequirementRevision
  targetRequirement: PrdRequirement
  targetIndex: number
  blockTitle: string
  moduleName: string
  instruction: string
  comments?: RequirementDocComment[]
  history?: RequirementPrdRefinementTurn[]
  existingCodes: string[]
}
export interface RequirementPrdLocalRefineOutput {
  requirement: PrdRequirement
  summary?: string
}
export interface RequirementPartialPrdBlock {
  id: string
  title: string
  module?: string
  content?: string
  status: 'writing' | 'done'
}
export interface RequirementPartialPrdRequirement {
  id: string
  title: string
  capability?: string
  scenario?: string
  description?: string
  status: 'writing' | 'done'
}
export interface RequirementPartialPrd {
  title?: string
  summary?: string
  blocks: RequirementPartialPrdBlock[]
  requirements: RequirementPartialPrdRequirement[]
  receivedChars: number
}
export interface RequirementPartialAnalysis {
  evidenceSummaries: { sourceId: string; summary: string }[]
  anchors: { domain: string; route?: string; pageFile?: string; summary: string }[]
  questions: { id: string; priority?: string; text: string }[]
  receivedChars: number
}
export type RequirementStreamEvent =
  | { seq: number; at: string; kind: 'progress'; text: string }
  | { seq: number; at: string; kind: 'prd_partial'; prd: RequirementPartialPrd }
  | { seq: number; at: string; kind: 'analysis_partial'; analysis: RequirementPartialAnalysis }
  | { seq: number; at: string; kind: 'done'; status: RequirementJob['status']; error?: string }

export interface RequirementModel {
  prepareBusinessReview?(project: RequirementProject, context: Parameters<RequirementModel['generate']>[2]): Promise<BusinessReview>
  refinePrdRequirement?(input: RequirementPrdLocalRefineInput, context: {
    root: string
    token: string
    signal: AbortSignal
  }): Promise<RequirementPrdLocalRefineOutput>
  inlineRewritePrd?(input: RequirementInlineAiInput, context: {
    root: string
    token: string
    signal: AbortSignal
  }): Promise<RequirementInlineAiOutput>
  alignRichDocToPrd?(input: RequirementAlignPrdInput, context: {
    root: string
    token: string
    signal: AbortSignal
  }): Promise<RequirementAlignPrdOutput>
  generate(stage: 'analyze' | 'prd' | 'design', project: RequirementProject, context: {
    root: string
    token: string
    signal: AbortSignal
    onProgress(text: string): Promise<void>
    onDelta?(delta: string): void
    onTurnReset?(): void
    recordConversation(entry: RequirementConversationEntry): Promise<void>
    loadPrdAudit?(): Promise<RequirementPrdAudit | undefined>
    restartPrd?: boolean
    savePrototypeConversation?(binding: RequirementPrototypeConversation): Promise<void>
    claimPrototypeCorrection?(): boolean
    assertCurrent?(): Promise<void>
    saveScopeCheckpoint?(checkpoint: RequirementScopeCheckpoint): Promise<void>
    designAdjustment?: RequirementDesignAdjustment
    sourceReconstruction?: boolean
    businessReviewOnly?: { previous?: BusinessReview }
    designValidationFeedback?: RequirementDesignValidationFeedback
    onLoginRequired?(controls: RequirementLoginControls): Promise<void>
  }): Promise<RequirementModelResult>
}