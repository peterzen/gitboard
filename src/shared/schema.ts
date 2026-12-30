import { z } from 'zod'

/** A `repo` is always the full `owner/name`. Dates are ISO strings. */

export const Label = z.object({ id: z.string(), name: z.string(), color: z.string() })
export type Label = z.infer<typeof Label>

export const User = z.object({ id: z.string(), login: z.string() })
export type User = z.infer<typeof User>

export const PrStatus = z.enum([
  'draft',
  'conflicts',
  'failing',
  'changes_requested',
  'running',
  'ready',
  'review_needed',
  'checking',
  'blocked',
])
export type PrStatus = z.infer<typeof PrStatus>

export const MergeMethod = z.enum(['MERGE', 'SQUASH', 'REBASE'])
export type MergeMethod = z.infer<typeof MergeMethod>

const itemFields = {
  repo: z.string(),
  number: z.number().int(),
  title: z.string(),
  author: z.string(),
  updatedAt: z.string(),
  createdAt: z.string(),
  labels: z.array(Label),
  assignees: z.array(User),
  /** The user opened it. */
  own: z.boolean(),
}

export const Pr = z.object({
  kind: z.literal('pr'),
  ...itemFields,
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: z.boolean(),
  headOid: z.string(),
  mergeable: z.enum(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']),
  mergeState: z.enum(['DIRTY', 'UNKNOWN', 'BLOCKED', 'BEHIND', 'UNSTABLE', 'HAS_HOOKS', 'CLEAN']),
  reviewDecision: z.enum(['CHANGES_REQUESTED', 'APPROVED', 'REVIEW_REQUIRED']).nullable(),
  checks: z.enum(['EXPECTED', 'ERROR', 'FAILURE', 'PENDING', 'SUCCESS']).nullable(),
})
export type Pr = z.infer<typeof Pr>

export const Issue = z.object({
  kind: z.literal('issue'),
  ...itemFields,
  state: z.enum(['OPEN', 'CLOSED']),
})
export type Issue = z.infer<typeof Issue>

export const Comment = z.object({
  id: z.string(),
  author: z.string(),
  at: z.string(),
  body: z.string(),
  reviewState: z.string().nullable(),
  own: z.boolean(),
})
export type Comment = z.infer<typeof Comment>

export const Check = z.object({
  name: z.string(),
  state: z.enum(['ok', 'failed', 'running']),
  url: z.string().nullable(),
  required: z.boolean(),
})
export type Check = z.infer<typeof Check>

export const PrDetail = Pr.extend({
  id: z.string(),
  body: z.string(),
  headRef: z.string(),
  baseRef: z.string(),
  additions: z.number(),
  deletions: z.number(),
  changedFiles: z.number(),
  commitCount: z.number(),
  lastCommit: z.object({ oid: z.string(), headline: z.string(), at: z.string() }),
  checkRuns: z.array(Check),
  reviews: z.array(z.object({ author: z.string(), state: z.string() })),
  comments: z.array(Comment),
  linkedIssues: z.array(z.number()),
  mergeMethods: z.array(MergeMethod),
  mergeQueue: z.boolean(),
  /** Null while auto-merge is off. */
  autoMerge: z.object({ method: MergeMethod, enabledBy: z.string() }).nullable(),
  canEnableAutoMerge: z.boolean(),
  canDisableAutoMerge: z.boolean(),
})
export type PrDetail = z.infer<typeof PrDetail>

export const IssueDetail = Issue.extend({
  id: z.string(),
  body: z.string(),
  comments: z.array(Comment),
  linkedPrs: z.array(z.number()),
})
export type IssueDetail = z.infer<typeof IssueDetail>

export const Detail = z.discriminatedUnion('kind', [PrDetail, IssueDetail])
export type Detail = z.infer<typeof Detail>

export const FeedEvent = z.object({
  id: z.string(),
  repo: z.string(),
  kind: z.enum(['pr', 'issue']),
  number: z.number(),
  title: z.string(),
  action: z.enum(['opened', 'closed', 'reopened', 'merged']),
  actor: z.string(),
  at: z.string(),
})
export type FeedEvent = z.infer<typeof FeedEvent>

/** What happened to an item since the user last viewed it. */
export const Unread = z.object({
  number: z.number().int(),
  /** The latest activity it covers. */
  activityId: z.number().int(),
  created: z.boolean(),
  comments: z.number().int(),
  reviews: z.number().int(),
  status: z.object({ from: z.string(), to: z.string() }).nullable(),
  labels: z.boolean(),
})
export type Unread = z.infer<typeof Unread>

/** Holds open items only. */
export const RepoState = z.object({
  name: z.string(),
  prs: z.array(Pr),
  issues: z.array(Issue),
  error: z.string().nullable(),
  /** False until the first load succeeds. */
  loaded: z.boolean(),
})
export type RepoState = z.infer<typeof RepoState>

export const Health = z.object({
  /** "connecting" until GitHub first answers. */
  state: z.enum(['connecting', 'live', 'quiet', 'disconnected']),
  reason: z.string().nullable(),
  lastContactAt: z.string().nullable(),
  quota: z.object({ remaining: z.number(), limit: z.number(), resetAt: z.string() }).nullable(),
})
export type Health = z.infer<typeof Health>

export const Snapshot = z.object({
  repos: z.array(RepoState),
  feed: z.array(FeedEvent),
  /** By repo. */
  unread: z.record(z.string(), z.array(Unread)),
  health: Health,
})
export type Snapshot = z.infer<typeof Snapshot>

export const ServerMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('snapshot'), snapshot: Snapshot }),
  z.object({ type: z.literal('repo'), repo: RepoState }),
  z.object({ type: z.literal('feed'), events: z.array(FeedEvent) }),
  /** Replaces all of the repo's flags. */
  z.object({ type: z.literal('unread'), repo: z.string(), items: z.array(Unread) }),
  z.object({ type: z.literal('health'), health: Health }),
])
export type ServerMessage = z.infer<typeof ServerMessage>

// ---- API requests and replies ----

export const ItemKind = z.enum(['pr', 'issue'])
export type ItemKind = z.infer<typeof ItemKind>

export const RepoLists = z.object({ available: z.array(z.string()), selected: z.array(z.string()) })
export type RepoLists = z.infer<typeof RepoLists>

export const RepoName = z.string().regex(/^[\w.-]+\/[\w.-]+$/)

export const SelectBody = z.object({ selected: z.array(RepoName) })
export type SelectBody = z.infer<typeof SelectBody>

export const Pickers = z.object({ labels: z.array(Label), assignable: z.array(User) })
export type Pickers = z.infer<typeof Pickers>

/** Closed and merged items, most recently updated first. `next` loads the following page. */
export const ClosedPage = z.object({
  items: z.array(z.discriminatedUnion('kind', [Pr, Issue])),
  total: z.number(),
  next: z.string().nullable(),
})
export type ClosedPage = z.infer<typeof ClosedPage>

/** IDs to add and remove, so that nobody else's change is overwritten. */
export const ChangeBody = z.object({ kind: ItemKind, add: z.array(z.string()), remove: z.array(z.string()) })
export type ChangeBody = z.infer<typeof ChangeBody>

/** `was` is the description the user started from, so that nobody else's edit is overwritten. */
export const EditBody = z.object({ kind: ItemKind, body: z.string(), was: z.string() })
export type EditBody = z.infer<typeof EditBody>

export const CommentBody = z.object({ kind: ItemKind, body: z.string().refine(b => b.trim() !== '') })
export type CommentBody = z.infer<typeof CommentBody>

/** What GitHub accepts as an uploaded image. */
export const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024

export const Uploaded = z.object({ url: z.url() })
export type Uploaded = z.infer<typeof Uploaded>

export const CloseBody = z.union([
  z.object({ kind: z.literal('pr') }),
  z.object({ kind: z.literal('issue'), reason: z.enum(['COMPLETED', 'NOT_PLANNED']) }),
  z.object({ kind: z.literal('issue'), reason: z.literal('DUPLICATE'), duplicateOf: z.number().int().positive() }),
])
export type CloseBody = z.infer<typeof CloseBody>

export const ReopenBody = z.object({ kind: ItemKind })
export type ReopenBody = z.infer<typeof ReopenBody>

/** headOid, baseRef and commitCount describe what the user was looking at. */
export const MergeBody = z.object({
  method: MergeMethod,
  headOid: z.string(),
  baseRef: z.string(),
  commitCount: z.number().int(),
})
export type MergeBody = z.infer<typeof MergeBody>

/** Turning auto-merge on needs the same proof as a merge of what the user was looking at. */
export const AutoMergeBody = z.discriminatedUnion('enabled', [
  MergeBody.extend({ enabled: z.literal(true) }),
  z.object({ enabled: z.literal(false) }),
])
export type AutoMergeBody = z.infer<typeof AutoMergeBody>

export const UpdateMethod = z.enum(['MERGE', 'REBASE'])
export type UpdateMethod = z.infer<typeof UpdateMethod>

/** Brings a PR's branch up to date with its base. headOid is the commit the user was looking at. */
export const UpdateBranchBody = z.object({ method: UpdateMethod, headOid: z.string() })
export type UpdateBranchBody = z.infer<typeof UpdateBranchBody>

export const DraftBody = z.object({ draft: z.boolean() })
export type DraftBody = z.infer<typeof DraftBody>

/** The latest activity the user was shown. */
export const ViewedBody = z.object({ activityId: z.number().int().nonnegative() })
export type ViewedBody = z.infer<typeof ViewedBody>

/** `activityId` is the latest activity the detail includes. */
export const ItemReply = z.intersection(Detail, z.object({ activityId: z.number().int() }))
export type ItemReply = z.infer<typeof ItemReply>

export const ApiError = z.object({
  code: z.enum(['head_moved', 'body_changed', 'blocked', 'rejected', 'not_found', 'unavailable']),
  message: z.string(),
  newCommits: z.number().optional(),
})
export type ApiError = z.infer<typeof ApiError>
