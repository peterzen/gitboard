import type { Detail, FeedEvent, Issue, IssueDetail, ItemReply, Pr, PrDetail, Unread } from '../src/shared/schema.ts'

/** Sample items for tests. */

const base = {
  repo: 'o/api',
  author: 'ana',
  createdAt: '2026-12-28T09:00:00Z',
  updatedAt: '2026-12-28T10:00:00Z',
  labels: [],
  assignees: [],
  own: false,
}

export const makePr = (o: Partial<Pr> = {}): Pr => ({
  kind: 'pr',
  ...base,
  number: 412,
  title: 'Fix auth',
  state: 'OPEN',
  isDraft: false,
  headOid: 'abc',
  mergeable: 'MERGEABLE',
  mergeState: 'CLEAN',
  reviewDecision: null,
  checks: 'SUCCESS',
  ...o,
})

export const makeIssue = (o: Partial<Issue> = {}): Issue => ({
  kind: 'issue',
  ...base,
  number: 88,
  title: 'Login loops on Safari',
  state: 'OPEN',
  ...o,
})

export const makePrDetail = (o: Partial<PrDetail> = {}): PrDetail => ({
  ...makePr(),
  id: 'PR_412',
  body: '',
  headRef: 'fix-auth',
  baseRef: 'main',
  additions: 120,
  deletions: 34,
  changedFiles: 6,
  commitCount: 1,
  lastCommit: { oid: 'abc', headline: 'Fix auth', at: '2026-12-28T09:00:00Z' },
  checkRuns: [],
  reviews: [],
  comments: [],
  linkedIssues: [],
  mergeMethods: ['SQUASH'],
  mergeQueue: false,
  autoMerge: null,
  canEnableAutoMerge: false,
  canDisableAutoMerge: false,
  ...o,
})

export const makeIssueDetail = (o: Partial<IssueDetail> = {}): IssueDetail => ({
  ...makeIssue(),
  id: 'ISSUE_88',
  body: '',
  comments: [],
  linkedPrs: [],
  ...o,
})

export const makeEvent = (o: Partial<FeedEvent> = {}): FeedEvent => {
  const e: FeedEvent = {
    id: '',
    repo: 'o/api',
    kind: 'issue',
    number: 88,
    title: 'Login loops on Safari',
    action: 'opened',
    actor: 'ana',
    at: '2026-12-28T09:00:00Z',
    ...o,
  }
  return { ...e, id: `${e.repo}#${e.number}:${e.action}:${e.at}` }
}

export const makeUnread = (o: Partial<Unread> = {}): Unread => ({
  number: 88,
  activityId: 1,
  created: false,
  comments: 0,
  reviews: 0,
  status: null,
  labels: false,
  ...o,
})

/** What the server answers when asked for an item. */
export const makeReply = (detail: Detail, activityId = 0): ItemReply => ({ ...detail, activityId })
