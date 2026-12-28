import type { Pr, PrDetail, PrStatus } from './schema.ts'

/** What to show for an open PR. The first match wins. */
export function prStatus(pr: Pr): PrStatus {
  if (pr.isDraft) return 'draft'
  if (pr.mergeable === 'CONFLICTING') return 'conflicts'
  if (pr.checks === 'FAILURE' || pr.checks === 'ERROR') return 'failing'
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return 'changes_requested'
  if (pr.checks === 'PENDING' || pr.checks === 'EXPECTED') return 'running'
  if (['CLEAN', 'HAS_HOOKS', 'UNSTABLE'].includes(pr.mergeState)) return 'ready'
  if (pr.reviewDecision === 'REVIEW_REQUIRED') return 'review_needed'
  if (pr.mergeState === 'UNKNOWN') return 'checking'
  return 'blocked'
}

export function needsAttention(pr: Pr): boolean {
  return ['failing', 'changes_requested', 'ready'].includes(prStatus(pr))
}

export interface MergeGate {
  allowed: boolean
  reason: string | null
  warning: string | null
}

/** Whether GitHub's normal rules allow the merge. Admin bypass is never offered. */
export function mergeGate(pr: PrDetail): MergeGate {
  const reason = refusal(pr)
  const optionalFailed = pr.checkRuns.some(c => c.state === 'failed' && !c.required)
  return {
    allowed: reason === null,
    reason,
    warning: reason === null && optionalFailed ? 'An optional check failed' : null,
  }
}

export const NO_AUTO_MERGE = "Auto-merge isn't available for this PR now"

/** Whether to offer auto-merge: only while something keeps the PR from being merged right away. */
export function canAutoMerge(pr: PrDetail): boolean {
  return (
    pr.state === 'OPEN' &&
    pr.canEnableAutoMerge &&
    pr.autoMerge === null &&
    !pr.mergeQueue &&
    pr.mergeState !== 'UNKNOWN' &&
    pr.mergeMethods.length > 0 &&
    !mergeGate(pr).allowed
  )
}

function refusal(pr: PrDetail): string | null {
  if (pr.state !== 'OPEN') return 'This pull request is not open'
  if (pr.mergeQueue) return 'This repo uses a merge queue; merge on GitHub'
  if (pr.isDraft) return "Draft pull requests can't be merged"
  if (pr.mergeable === 'CONFLICTING' || pr.mergeState === 'DIRTY') return 'Conflicts with the base branch'
  if (pr.mergeState === 'UNKNOWN') return 'GitHub is checking whether this can merge'
  if (pr.mergeMethods.length === 0) return 'This repo allows no merge method'
  if (pr.mergeState === 'BEHIND') return 'Branch is out of date with the base branch'
  if (pr.mergeState !== 'BLOCKED') return null

  const required = pr.checkRuns.filter(c => c.required)
  if (required.some(c => c.state === 'failed')) return 'A required check failed'
  if (required.some(c => c.state === 'running')) return 'A required check is still running'
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return 'Changes were requested'
  if (pr.reviewDecision === 'REVIEW_REQUIRED') return 'An approving review is required'
  return 'Branch rules block this merge'
}
