export interface BrowserEnvironmentOption {
  id: string
  name: string
  origin: string
  loginUrl?: string
  checkUrl?: string
  ready?: BrowserTarget
  staticOrigins?: string[]
  allowCrossOrigin?: boolean
  managed?: boolean
}

export interface BrowserEnvironmentInput {
  name: string
  loginUrl: string
  checkUrl: string
  ready: BrowserTarget
  staticOrigins?: string[]
  allowCrossOrigin?: boolean
}

export const browserEnvironmentLimits = { maxPerOwner: 50, name: 100, url: 2048, staticOrigins: 8, staticOrigin: 300 } as const

export const browserTargetKinds = ['text', 'button', 'link', 'menuitem', 'heading', 'label'] as const
export type BrowserTargetKind = typeof browserTargetKinds[number]
export interface BrowserTarget {
  kind: BrowserTargetKind
  name: string
}

export const browserAssertionKinds = ['visible', 'hidden', 'contains', 'disabled', 'enabled'] as const
export type BrowserAssertionKind = typeof browserAssertionKinds[number]
export type BrowserAction =
  | { kind: 'click'; target: BrowserTarget }
  | { kind: 'fill'; target: { kind: 'label'; name: string }; value: string }
export type BrowserAssertion = { id: string; target: BrowserTarget } &
  ({ kind: 'contains'; expected: string } | { kind: Exclude<BrowserAssertionKind, 'contains'> })
export interface BrowserCasePlan {
  path: string
  actions: BrowserAction[]
  assertions: BrowserAssertion[]
}

export interface BrowserSourceInput {
  repository: string
  branch?: string
  directory?: string
}

export interface BrowserSourceRevision extends BrowserSourceInput {
  commit: string
}

export interface BrowserSourceLocation {
  file: string
  line: number
}

export type BrowserSourceIssue = 'unsupported_case' | 'unsupported_step' | 'unsupported_assertion' | 'missing_target'
  | 'ambiguous_target' | 'missing_data' | 'unverified_path' | 'invalid_plan'
export type BrowserSourceCandidate = { plan: BrowserCasePlan; evidence: BrowserSourceLocation[] }
  | { issue: BrowserSourceIssue; step?: number; assertionId?: string }

export interface BrowserCaseBinding extends BrowserCasePlan {
  version: 1
  caseFingerprint: string
  approvedBy: string
  approvedAt: string
  source?: BrowserSourceRevision
}

export const browserBlockReasons = ['role', 'data', 'unsupported'] as const
export type BrowserBlockReason = typeof browserBlockReasons[number]
export type BrowserCheckCode = 'ready' | 'login_required' | 'login_unverified' | 'session_closed' | 'browser_unavailable'
  | 'environment_changed' | 'origin_blocked' | 'outside_environment' | 'static_resources_blocked' | 'unreachable' | 'access_denied'

export interface BrowserStaticIssue {
  origin: string
  kind: 'unlisted' | 'redirect' | 'load_failed'
}

export type BrowserMarkerOutcome = 'exact_match' | 'visible_text_match' | 'not_found' | 'not_visible' | 'ambiguous' | 'different_page' | 'inspection_failed'

export interface BrowserCheckResult {
  code: BrowserCheckCode
  staticIssues?: BrowserStaticIssue[]
  marker?: BrowserMarkerOutcome
}

export type BrowserCaseCode = BrowserCheckCode | 'verified' | 'assertion_failed' | 'action_failed' | 'target_ambiguous' | 'protected_control'
export interface BrowserCaseResult {
  version: 1
  runner: 'browser-session'
  caseFingerprint: string
  status: 'passed' | 'failed' | 'incomplete' | 'blocked'
  code: BrowserCaseCode
  startedAt: string
  finishedAt: string
  completedActions: number
  assertions: { id: string; status: 'passed' | 'failed' | 'missing' }[]
  staticIssues?: BrowserStaticIssue[]
}

export const browserPlanLimits = { actions: 20, target: 200, text: 500, path: 250 } as const
