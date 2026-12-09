import type { AcceptanceAssessment, AcceptanceRequirement, SelfTestCase } from './task.js'
import type { PlaywrightExecutionBinding, TestExecutionResult } from './test-execution.js'
import type { BrowserBlockReason, BrowserCaseBinding, BrowserCaseResult, BrowserCheckResult, BrowserEnvironmentOption, BrowserSourceCandidate, BrowserSourceRevision } from './testing-browser.js'

export type CaseDefinition = Omit<SelfTestCase, 'status' | 'output' | 'startedAt' | 'finishedAt' | 'evidenceInputFingerprint' | 'executionBinding' | 'executionResult'>
export type PlanningStatus = 'draft' | 'running' | 'needs_input' | 'completed' | 'failed' | 'interrupted' | 'cancelled'
export type ExecutionStatus = 'draft' | 'preparing' | 'ready' | 'running' | 'passed' | 'failed' | 'incomplete' | 'blocked' | 'cancelled' | 'interrupted'

export interface TestingSource {
  id: string
  name: string
  kind: 'requirements' | 'design'
  sha256: string
  sizeBytes: number
  storageKey: string
}

export interface PlanningInput {
  title: string
  requirements: string
  instruction: string
  modelId: string
  sources: TestingSource[]
  referenceRepository?: string
  referenceBranch?: string
  reviewClarification?: string
}

export interface TestingEvent {
  at: string
  kind: 'info' | 'warning' | 'error'
  text: string
  stage?: 'prepare' | 'implementation' | 'dependencies' | 'approval' | 'execution'
  ai?: boolean
}

export interface PlanningPrompt {
  text: string
  choices: string[]
  allowFreeform: boolean
}

export interface PlanningQuestion extends PlanningPrompt {
  id: string
  createdAt: string
  reviewLoop?: boolean
}

export interface PlanningReviewBatch {
  caseIds: string[]
  reused?: true
  result: { qualified: boolean; issues: string[]; caseIssues: { caseId: string; message: string }[]; caseVerdicts?: { caseId: string; status: 'qualified' | 'rejected' | 'unknown' }[] }
}

export interface PlanningReviewReversal {
  previousCheckedAt: string
  reportedAt: string
  finding: string
  evidence?: { requirementId: string; requirementQuote: string; field: string; caseQuote: string; consequence: string }
}

export interface PlanningCaseReviewRecord {
  caseId: string
  definitionFingerprint: string
  contextFingerprint: string
  sourceContextFingerprint: string
  checkedAt: string
  status: 'qualified' | 'rejected' | 'unknown'
  lastQualifiedAt?: string
  transition?: 'repaired' | 'still_rejected'
  messages?: string[]
  reversal?: PlanningReviewReversal
}

export interface PlanningCandidateDiagnostic {
  field: string
  message: string
}

export interface PlanningRepairFlow {
  round: number
  requests: number
  phase: 'review' | 'repair' | 'blocked' | 'complete'
  pending: string[]
  history: { round: number; definitionFingerprint: string; batches: PlanningReviewBatch[] }[]
  changes: { round: number; caseId: string; before: string; after: string; issueKey: string; priorAssertions: string[] }[]
  discarded?: { round: number; caseId: string; reason: string; diagnostics?: PlanningCandidateDiagnostic[] }[]
  manual?: { round: number; caseId: string; reason: string }[]
  stopReason?: string
}

export interface PlanningDraft {
  baseline: AcceptanceRequirement[]
  cases: CaseDefinition[]
  generationRequests?: number
  assessment?: AcceptanceAssessment
  sourceFingerprint?: string
  definitionFingerprint?: string
  reviewBatches?: PlanningReviewBatch[]
  caseReviewRecords?: PlanningCaseReviewRecord[]
  repairFlow?: PlanningRepairFlow
  customReview?: {
    caseIds: string[]
    reason: string
    definitionFingerprint: string
    assessment?: AcceptanceAssessment
    batches: PlanningReviewBatch[]
  }
}

export interface PlanningOperation {
  mode: 'continue' | 'review' | 'optimize'
  version: number
  caseIds?: string[]
  reason?: string
  regenerate?: boolean
  fullAudit?: true
}

export interface PlanningProject {
  id: string
  origin?: { kind: 'requirement'; projectId: string; revisionId: string; revisionNumber: number } | { kind: 'coding'; taskId: string }
  ownerId: number
  version: number
  createdAt: string
  updatedAt: string
  input: PlanningInput
  status: PlanningStatus
  events: TestingEvent[]
  draft?: PlanningDraft
  caseSetIds: string[]
  error?: string
  question?: PlanningQuestion
  clarifications?: { question: PlanningQuestion; answer: string; answeredAt: string }[]
}

export interface CasePackage {
  schemaVersion: 1
  id: string
  projectId: string
  revision: number
  createdAt: string
  sourceFingerprint: string
  definitionFingerprint: string
  rulesVersion: string
  modelId: string
  scope?: {
    mode: 'custom'
    caseIds: string[]
    reason: string
    originalDefinitionFingerprint: string
    originalCaseCount?: number
  }
  baseline: AcceptanceRequirement[]
  cases: CaseDefinition[]
  assessment: AcceptanceAssessment
}

interface ExecutionInputBase {
  title: string
  caseSetId: string
  scope: { mode: 'default' | 'custom'; caseIds: string[]; reason: string }
}

export interface RepositoryExecutionInput extends ExecutionInputBase {
  targetMode?: 'repository'
  browserEnvironmentId?: never
  repository: string
  branch?: string
  commit?: string
  previewUrl?: string
  environmentId?: string
  companionCommits?: Record<string, string>
}

export interface BrowserExecutionInput extends ExecutionInputBase {
  targetMode: 'browser'
  browserEnvironmentId: string
  repository?: never
  branch?: never
  commit?: never
  previewUrl?: never
  environmentId?: never
  companionCommits?: never
}

export type ExecutionInput = RepositoryExecutionInput | BrowserExecutionInput

export interface ExecutionEnvironmentOption {
  id: string
  name: string
  components: string[]
}

export interface ExecutionEnvironmentCheck {
  at: string
  status: 'ready' | 'unverified' | 'blocked'
  code: 'ready' | 'registry_changed' | 'browser_unavailable' | 'unreachable' | 'login_not_ready' | 'data_not_ready' | 'version_unknown' | 'version_mismatch'
  deploymentId?: string
  observedCommits?: Record<string, string>
}

export type ExecutionPreparationFailure = 'repository_access' | 'branch_unavailable' | 'clone_failed' | 'commit_unavailable' | 'workspace_failed'

export interface ExecutionCase {
  caseId: string
  selected: boolean
  blocking: boolean
  status: 'pending' | 'passed' | 'failed' | 'incomplete' | 'blocked' | 'skipped' | 'cancelled'
  binding?: PlaywrightExecutionBinding
  implementation?: { testFile: string; testTitle: string; project: string }
  result?: TestExecutionResult
  browserBinding?: BrowserCaseBinding
  browserCandidate?: BrowserSourceCandidate
  browserBlockReason?: BrowserBlockReason
  browserResult?: BrowserCaseResult
  reason?: string
  diagnostic?: 'environment' | 'script_or_fixture' | 'assertion' | 'evidence'
}

export interface ExecutionRun {
  id: string
  ownerId: number
  version: number
  createdAt: string
  updatedAt: string
  input: ExecutionInput
  status: ExecutionStatus
  phase?: 'cloning' | 'implementing' | 'installing' | 'awaiting_implementation' | 'awaiting_installation' | 'awaiting_approval' | 'ready' | 'executing' | 'finished'
    | 'browser_login' | 'browser_review'
  packageFingerprint: string
  actualCommit?: string
  environment?: ExecutionEnvironmentOption & { revision: string }
  environmentCheck?: ExecutionEnvironmentCheck
  environmentEndCheck?: ExecutionEnvironmentCheck
  executionMode?: 'formal' | 'debug' | 'repository' | 'environment'
  browserEnvironment?: BrowserEnvironmentOption & { revision: string }
  browserSource?: BrowserSourceRevision & { generatedAt: string }
  browserCheck?: { at: string } & BrowserCheckResult
  codingTaskId?: string
  workspaceFingerprint?: string
  preparationFailure?: ExecutionPreparationFailure
  sourceFingerprint?: string
  installComplete?: boolean
  readiness?: AcceptanceAssessment
  cases: ExecutionCase[]
  events: TestingEvent[]
  error?: string
}

export type ExecutionRunDetail = ExecutionRun & { browserSessionOpen?: boolean }

export interface ExecutionReport {
  schemaVersion: 1
  run: ExecutionRun
  casePackage: CasePackage
  scope: ExecutionInput['scope']
  versionVerified?: false
}

export interface TestingRecordMap {
  project: PlanningProject
  package: CasePackage
  execution: ExecutionRun
}

export type TestingRecordKind = keyof TestingRecordMap

export interface TestingRepository {
  list<Kind extends TestingRecordKind>(kind: Kind, ownerId: number): Promise<TestingRecordMap[Kind][]>
  get<Kind extends TestingRecordKind>(kind: Kind, id: string, ownerId: number): Promise<TestingRecordMap[Kind] | undefined>
  create<Kind extends TestingRecordKind>(kind: Kind, value: TestingRecordMap[Kind], ownerId: number): Promise<void>
  replace<Kind extends 'project' | 'execution'>(kind: Kind, value: TestingRecordMap[Kind], expectedVersion: number, ownerId: number): Promise<void>
  recover(): Promise<void>
}