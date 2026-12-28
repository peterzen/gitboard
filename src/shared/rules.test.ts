import { describe, expect, it } from 'vitest'
import { mergeGate, needsAttention, prStatus } from './rules.ts'
import type { Check, PrDetail } from './schema.ts'

const pr = (overrides: Partial<PrDetail> = {}): PrDetail => ({
  kind: 'pr',
  repo: 'api',
  number: 412,
  title: 'Fix auth',
  author: 'ana',
  updatedAt: '2026-12-28T10:00:00Z',
  createdAt: '2026-12-28T09:00:00Z',
  labels: [],
  assignees: [],
  state: 'OPEN',
  isDraft: false,
  headOid: 'abc',
  mergeable: 'MERGEABLE',
  mergeState: 'CLEAN',
  reviewDecision: null,
  checks: 'SUCCESS',
  id: 'PR_412',
  body: '',
  headRef: 'fix-auth',
  baseRef: 'main',
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  commitCount: 1,
  lastCommit: { oid: 'abc', headline: 'Fix', at: '2026-12-28T09:00:00Z' },
  checkRuns: [],
  reviews: [],
  comments: [],
  linkedIssues: [],
  mergeMethods: ['SQUASH'],
  mergeQueue: false,
  ...overrides,
})
const check = (state: Check['state'], required: boolean): Check => ({ name: 'e2e', state, url: null, required })

describe('prStatus', () => {
  it.each<[Partial<PrDetail>, string]>([
    [{ isDraft: true, checks: 'FAILURE' }, 'draft'],
    [{ mergeable: 'CONFLICTING', checks: 'FAILURE' }, 'conflicts'],
    [{ checks: 'FAILURE', mergeState: 'UNSTABLE' }, 'failing'],
    [{ checks: 'ERROR' }, 'failing'],
    [{ reviewDecision: 'CHANGES_REQUESTED', checks: 'PENDING' }, 'changes_requested'],
    [{ checks: 'PENDING' }, 'running'],
    [{ checks: 'EXPECTED' }, 'running'],
    [{ mergeState: 'CLEAN' }, 'ready'],
    [{ mergeState: 'HAS_HOOKS' }, 'ready'],
    [{ mergeState: 'UNSTABLE' }, 'ready'],
    [{ checks: null }, 'ready'],
    [{ mergeState: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED' }, 'review_needed'],
    [{ mergeState: 'UNKNOWN' }, 'checking'],
    [{ mergeState: 'BLOCKED' }, 'blocked'],
    [{ mergeState: 'BEHIND' }, 'blocked'],
  ])('%j is %s', (overrides, want) => expect(prStatus(pr(overrides))).toBe(want))
})

describe('needsAttention', () => {
  it.each<[Partial<PrDetail>, boolean]>([
    [{ checks: 'FAILURE' }, true],
    [{ reviewDecision: 'CHANGES_REQUESTED' }, true],
    [{}, true],
    [{ isDraft: true }, false],
    [{ checks: 'PENDING' }, false],
    [{ mergeState: 'BLOCKED' }, false],
  ])('%j is %s', (overrides, want) => expect(needsAttention(pr(overrides))).toBe(want))
})

describe('mergeGate', () => {
  it.each<[Partial<PrDetail>, string]>([
    [{ state: 'CLOSED' }, 'This pull request is not open'],
    [{ state: 'MERGED' }, 'This pull request is not open'],
    [{ mergeQueue: true }, 'This repo uses a merge queue; merge on GitHub'],
    [{ isDraft: true }, "Draft pull requests can't be merged"],
    [{ mergeable: 'CONFLICTING' }, 'Conflicts with the base branch'],
    [{ mergeState: 'UNKNOWN' }, 'GitHub is checking whether this can merge'],
    [{ mergeMethods: [] }, 'This repo allows no merge method'],
    [{ mergeState: 'BEHIND' }, 'Branch is out of date with the base branch'],
    [{ mergeState: 'BLOCKED', checkRuns: [check('failed', true)] }, 'A required check failed'],
    [{ mergeState: 'BLOCKED', checkRuns: [check('running', true)] }, 'A required check is still running'],
    [{ mergeState: 'BLOCKED', reviewDecision: 'CHANGES_REQUESTED' }, 'Changes were requested'],
    [{ mergeState: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED' }, 'An approving review is required'],
    [{ mergeState: 'BLOCKED', checkRuns: [check('failed', false)] }, 'Branch rules block this merge'],
  ])('%j is refused: %s', (overrides, reason) =>
    expect(mergeGate(pr(overrides))).toEqual({ allowed: false, reason, warning: null }),
  )

  it('allows a failing optional check with a warning', () => {
    expect(mergeGate(pr({ mergeState: 'UNSTABLE', checkRuns: [check('failed', false)] }))).toEqual({
      allowed: true,
      reason: null,
      warning: 'An optional check failed',
    })
  })
  it('allows a clean PR', () => {
    expect(mergeGate(pr())).toEqual({ allowed: true, reason: null, warning: null })
  })
})
