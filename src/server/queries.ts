import { z } from 'zod'
import {
  type Check,
  type ClosedPage,
  type Comment,
  type FeedEvent,
  Issue,
  type IssueDetail,
  type ItemKind,
  Label,
  MergeMethod,
  Pr,
  type PrDetail,
  User,
} from '../shared/schema.ts'
import { type GitHub, GitHubError } from './github.ts'
import type { CommentRef } from './tracker.ts'

// ---- Response shapes ----

const Actor = z.object({ login: z.string() }).nullable()
const login = (actor: z.infer<typeof Actor>) => actor?.login ?? 'ghost'

/** GitHub lists may contain nulls for things the token can't see. */
const nodes = <T extends z.ZodType>(item: T) =>
  z.object({ nodes: z.array(item.nullable()).nullable() }).transform(c => (c.nodes ?? []).filter(n => n !== null))

const page = <T extends z.ZodType>(item: T) =>
  z.object({
    nodes: z.array(item.nullable()).nullable(),
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
  })

const EventNode = z.object({
  __typename: z.enum(['ClosedEvent', 'ReopenedEvent', 'MergedEvent']),
  createdAt: z.string(),
  actor: Actor,
})

const eventFields = {
  number: z.number(),
  title: z.string(),
  author: Actor,
  createdAt: z.string(),
  updatedAt: z.string(),
  timelineItems: nodes(EventNode),
}
const PrEvents = z.object({ __typename: z.literal('PullRequest'), ...eventFields })
const IssueEvents = z.object({ __typename: z.literal('Issue'), ...eventFields })

const itemFields = {
  number: z.number(),
  title: z.string(),
  author: Actor,
  viewerDidAuthor: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  labels: nodes(Label).nullable(),
  assignees: nodes(User),
}
const PrNode = z.object({
  __typename: z.literal('PullRequest'),
  ...itemFields,
  state: Pr.shape.state,
  isDraft: z.boolean(),
  headRefOid: z.string(),
  mergeable: Pr.shape.mergeable,
  // A value we don't know must not break the board, nor look mergeable.
  mergeStateStatus: Pr.shape.mergeState.catch('UNKNOWN'),
  reviewDecision: Pr.shape.reviewDecision,
  statusCheckRollup: z.object({ state: Pr.shape.checks.unwrap() }).nullable(),
})
const IssueNode = z.object({ __typename: z.literal('Issue'), ...itemFields, state: Issue.shape.state })

const authored = { id: z.string(), author: Actor, viewerDidAuthor: z.boolean() }
const CommentRefNode = z.object({ ...authored, createdAt: z.string() })
const ReviewNode = z.object({ ...authored, submittedAt: z.string().nullable(), body: z.string(), state: z.string() })
const PrTalk = { comments: nodes(CommentRefNode), reviews: nodes(ReviewNode) }
const IssueTalk = { comments: nodes(CommentRefNode) }

type EventSource = z.infer<typeof PrEvents> | z.infer<typeof IssueEvents>

// ---- Fragments ----

const EVENT_FRAGMENTS = `
fragment PrEvents on PullRequest {
  __typename number title createdAt updatedAt author { login }
  timelineItems(last: 20, itemTypes: [CLOSED_EVENT, REOPENED_EVENT, MERGED_EVENT]) {
    nodes {
      __typename
      ... on ClosedEvent { createdAt actor { login } }
      ... on ReopenedEvent { createdAt actor { login } }
      ... on MergedEvent { createdAt actor { login } }
    }
  }
}
fragment IssueEvents on Issue {
  __typename number title createdAt updatedAt author { login }
  timelineItems(last: 20, itemTypes: [CLOSED_EVENT, REOPENED_EVENT]) {
    nodes {
      __typename
      ... on ClosedEvent { createdAt actor { login } }
      ... on ReopenedEvent { createdAt actor { login } }
    }
  }
}`

const PR_FIELDS = `
fragment PrFields on PullRequest {
  __typename number title createdAt updatedAt author { login } viewerDidAuthor
  state isDraft headRefOid mergeable mergeStateStatus reviewDecision
  statusCheckRollup { state }
  labels(first: 20) { nodes { id name color } }
  assignees(first: 10) { nodes { id login } }
}`

const ISSUE_FIELDS = `
fragment IssueFields on Issue {
  __typename number title createdAt updatedAt author { login } viewerDidAuthor state
  labels(first: 20) { nodes { id name color } }
  assignees(first: 10) { nodes { id login } }
}`

const ITEM_FRAGMENTS = PR_FIELDS + ISSUE_FIELDS

const COMMENT_FIELDS = 'id author { login } viewerDidAuthor createdAt'
const REVIEW_FIELDS = 'id author { login } viewerDidAuthor submittedAt body state'

/** Enough to notice new comments between two refreshes. */
const TALK_FRAGMENTS = `
fragment PrTalk on PullRequest {
  comments(last: 20) { nodes { ${COMMENT_FIELDS} } }
  reviews(last: 20) { nodes { ${REVIEW_FIELDS} } }
}
fragment IssueTalk on Issue {
  comments(last: 20) { nodes { ${COMMENT_FIELDS} } }
}`

const PAGE_INFO = 'pageInfo { hasNextPage endCursor }'

// ---- Mapping ----

function toPr(repo: string, n: z.infer<typeof PrNode>): Pr {
  return {
    kind: 'pr',
    repo,
    number: n.number,
    title: n.title,
    author: login(n.author),
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
    labels: n.labels ?? [],
    assignees: n.assignees,
    own: n.viewerDidAuthor,
    state: n.state,
    isDraft: n.isDraft,
    headOid: n.headRefOid,
    mergeable: n.mergeable,
    mergeState: n.mergeStateStatus,
    reviewDecision: n.reviewDecision,
    checks: n.statusCheckRollup?.state ?? null,
  }
}

function toIssue(repo: string, n: z.infer<typeof IssueNode>): Issue {
  return {
    kind: 'issue',
    repo,
    number: n.number,
    title: n.title,
    author: login(n.author),
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
    labels: n.labels ?? [],
    assignees: n.assignees,
    own: n.viewerDidAuthor,
    state: n.state,
  }
}

const ACTIONS = { ClosedEvent: 'closed', ReopenedEvent: 'reopened', MergedEvent: 'merged' } as const

function toEvents(repo: string, n: EventSource): FeedEvent[] {
  const kind = n.__typename === 'PullRequest' ? 'pr' : 'issue'
  const event = (action: FeedEvent['action'], actor: string, at: string): FeedEvent => ({
    id: `${repo}#${n.number}:${action}:${at}`,
    repo,
    kind,
    number: n.number,
    title: n.title,
    action,
    actor,
    at,
  })
  // GitHub records a close beside every merge. Show only the merge.
  const merges = n.timelineItems.filter(t => t.__typename === 'MergedEvent').map(t => Date.parse(t.createdAt))
  const besideMerge = (at: string) => merges.some(m => Math.abs(m - Date.parse(at)) <= 5000)

  return [
    event('opened', login(n.author), n.createdAt),
    ...n.timelineItems
      .filter(t => !(t.__typename === 'ClosedEvent' && besideMerge(t.createdAt)))
      .map(t => event(ACTIONS[t.__typename], login(t.actor), t.createdAt)),
  ]
}

const byTime = (a: { at: string }, b: { at: string }) => Date.parse(a.at) - Date.parse(b.at)

const toCommentRef = (c: z.infer<typeof CommentRefNode>): CommentRef => ({
  id: c.id,
  author: login(c.author),
  at: c.createdAt,
  reviewState: null,
  own: c.viewerDidAuthor,
})

/** Leaves out reviews that are pending or say nothing by themselves. */
const toReviews = (reviews: z.infer<typeof ReviewNode>[]): Comment[] =>
  reviews
    .filter(v => v.submittedAt !== null && (v.body !== '' || v.state !== 'COMMENTED'))
    .map(v => ({
      id: v.id,
      author: login(v.author),
      at: v.submittedAt!,
      body: v.body,
      reviewState: v.state,
      own: v.viewerDidAuthor,
    }))

const toTalk = (n: {
  comments: z.infer<typeof CommentRefNode>[]
  reviews?: z.infer<typeof ReviewNode>[]
}): CommentRef[] =>
  [...n.comments.map(toCommentRef), ...toReviews(n.reviews ?? []).map(({ body: _, ...ref }) => ref)].sort(byTime)

// ---- Repos ----

/** Splits `owner/name` into the variables a query needs. */
function split(repo: string) {
  const [owner, name] = repo.split('/')
  return { owner, name }
}

/** Every repo the token's user owns, collaborates on or reaches through an organization. */
export async function listRepos(gh: GitHub): Promise<string[]> {
  const schema = z.object({
    viewer: z.object({ repositories: page(z.object({ nameWithOwner: z.string(), isArchived: z.boolean() })) }),
  })
  const names: string[] = []
  let after: string | null = null
  do {
    // ownerAffiliations is needed: its default leaves out organization repos.
    const data: z.infer<typeof schema> = await gh.query(
      schema,
      `query Repos($after: String) {
        viewer {
          repositories(
            first: 100, after: $after,
            affiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER],
            ownerAffiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER],
            orderBy: { field: NAME, direction: ASC }
          ) {
            nodes { nameWithOwner isArchived } ${PAGE_INFO}
          }
        }
      }`,
      { after },
    )
    const { nodes: found, pageInfo } = data.viewer.repositories
    for (const r of found ?? []) if (r && !r.isArchived) names.push(r.nameWithOwner)
    after = pageInfo.hasNextPage ? pageInfo.endCursor : null
  } while (after)
  return names.sort((a, b) => a.localeCompare(b))
}

const RepoBoard = z.object({
  repository: z.object({
    openPrs: page(PrNode.extend(PrTalk)).optional(),
    openIssues: page(IssueNode.extend(IssueTalk)).optional(),
    recentPrs: page(PrEvents).optional(),
    recentIssues: page(IssueEvents).optional(),
  }),
})

// One query per repo. Later pages reuse it, leaving out the lists that are finished.
const REPO_BOARD = `query RepoBoard(
  $owner: String!, $name: String!, $since: DateTime!,
  $openPrsAfter: String, $openIssuesAfter: String, $recentPrsAfter: String, $recentIssuesAfter: String,
  $wantOpenPrs: Boolean!, $wantOpenIssues: Boolean!, $wantRecentPrs: Boolean!, $wantRecentIssues: Boolean!
) {
  rateLimit { cost }
  repository(owner: $owner, name: $name, followRenames: false) {
    openPrs: pullRequests(first: 25, after: $openPrsAfter, states: OPEN, orderBy: { field: CREATED_AT, direction: DESC })
      @include(if: $wantOpenPrs) { nodes { ...PrFields ...PrTalk } ${PAGE_INFO} }
    openIssues: issues(first: 25, after: $openIssuesAfter, states: OPEN, orderBy: { field: CREATED_AT, direction: DESC })
      @include(if: $wantOpenIssues) { nodes { ...IssueFields ...IssueTalk } ${PAGE_INFO} }
    recentPrs: pullRequests(first: 20, after: $recentPrsAfter, orderBy: { field: UPDATED_AT, direction: DESC })
      @include(if: $wantRecentPrs) { nodes { ...PrEvents } ${PAGE_INFO} }
    recentIssues: issues(first: 20, after: $recentIssuesAfter, filterBy: { since: $since }, orderBy: { field: UPDATED_AT, direction: DESC })
      @include(if: $wantRecentIssues) { nodes { ...IssueEvents } ${PAGE_INFO} }
  }
}
${ITEM_FRAGMENTS}
${TALK_FRAGMENTS}
${EVENT_FRAGMENTS}`

export async function fetchRepo(
  gh: GitHub,
  repo: string,
  since: Date,
): Promise<{ prs: Pr[]; issues: Issue[]; events: FeedEvent[]; comments: Map<number, CommentRef[]> }> {
  // Keyed by number: an item can move between pages while we read them.
  const prs = new Map<number, Pr>()
  const issues = new Map<number, Issue>()
  const events = new Map<string, FeedEvent>()
  const comments = new Map<number, CommentRef[]>()
  const cursors = {
    openPrs: null as string | null,
    openIssues: null as string | null,
    recentPrs: null as string | null,
    recentIssues: null as string | null,
  }
  const want = { openPrs: true, openIssues: true, recentPrs: true, recentIssues: true }

  while (Object.values(want).some(Boolean)) {
    const { repository: r } = await gh.query(RepoBoard, REPO_BOARD, {
      ...split(repo),
      since: since.toISOString(),
      openPrsAfter: cursors.openPrs,
      openIssuesAfter: cursors.openIssues,
      recentPrsAfter: cursors.recentPrs,
      recentIssuesAfter: cursors.recentIssues,
      wantOpenPrs: want.openPrs,
      wantOpenIssues: want.openIssues,
      wantRecentPrs: want.recentPrs,
      wantRecentIssues: want.recentIssues,
    })
    for (const n of r.openPrs?.nodes ?? []) if (n) prs.set(n.number, toPr(repo, n))
    for (const n of r.openIssues?.nodes ?? []) if (n) issues.set(n.number, toIssue(repo, n))
    for (const n of [...(r.openPrs?.nodes ?? []), ...(r.openIssues?.nodes ?? [])]) if (n) comments.set(n.number, toTalk(n))

    let passedSince = false
    for (const n of [...(r.recentPrs?.nodes ?? []), ...(r.recentIssues?.nodes ?? [])]) {
      if (!n) continue
      if (n.__typename === 'PullRequest' && Date.parse(n.updatedAt) < since.getTime()) passedSince = true
      for (const e of toEvents(repo, n)) if (Date.parse(e.at) >= since.getTime()) events.set(e.id, e)
    }

    for (const key of Object.keys(want) as (keyof typeof want)[]) {
      const info = r[key]?.pageInfo
      want[key] = !!info?.hasNextPage && !(key === 'recentPrs' && passedSince)
      cursors[key] = info?.endCursor ?? null
    }
  }
  return {
    prs: [...prs.values()],
    issues: [...issues.values()],
    events: [...events.values()].sort(byTime),
    comments,
  }
}

/** The number GitHub's upload service knows the repo by. */
export async function fetchRepoId(gh: GitHub, repo: string): Promise<number> {
  const { repository } = await gh.query(
    z.object({ repository: z.object({ databaseId: z.number() }) }),
    `query RepoId($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name, followRenames: false) { databaseId }
    }`,
    split(repo),
  )
  return repository.databaseId
}

// ---- Closed items ----

const CLOSED_PAGE = 50

/** One page of closed items. The board holds only open ones, so these are fetched when asked for. */
export async function fetchClosed(
  gh: GitHub,
  repo: string,
  kind: ItemKind,
  after: string | null,
): Promise<ClosedPage> {
  const total = { totalCount: z.number() }
  const list = (field: string, states: string, fields: string) => `(
      $owner: String!, $name: String!, $after: String
    ) {
      repository(owner: $owner, name: $name, followRenames: false) {
        list: ${field}(first: ${CLOSED_PAGE}, after: $after, states: ${states}, orderBy: { field: UPDATED_AT, direction: DESC }) {
          totalCount nodes { ...${fields} } ${PAGE_INFO}
        }
      }
    }`
  const toPage = <N>(
    l: { totalCount: number; nodes: (N | null)[] | null; pageInfo: { hasNextPage: boolean; endCursor: string | null } },
    map: (n: N) => Pr | Issue,
  ): ClosedPage => ({
    items: (l.nodes ?? []).filter(n => n !== null).map(n => map(n as N)),
    total: l.totalCount,
    next: l.pageInfo.hasNextPage ? l.pageInfo.endCursor : null,
  })
  const variables = { ...split(repo), after }
  if (kind === 'pr') {
    const schema = z.object({ repository: z.object({ list: page(PrNode).extend(total) }) })
    const query = `query ClosedPrs${list('pullRequests', '[CLOSED, MERGED]', 'PrFields')} ${PR_FIELDS}`
    return toPage((await gh.query(schema, query, variables)).repository.list, n => toPr(repo, n))
  }
  const schema = z.object({ repository: z.object({ list: page(IssueNode).extend(total) }) })
  const query = `query ClosedIssues${list('issues', 'CLOSED', 'IssueFields')} ${ISSUE_FIELDS}`
  return toPage((await gh.query(schema, query, variables)).repository.list, n => toIssue(repo, n))
}

// ---- One item ----

const Item = z.object({
  repository: z.object({
    issueOrPullRequest: z.discriminatedUnion('__typename', [
      PrNode.extend({ ...PrTalk, timelineItems: PrEvents.shape.timelineItems }),
      IssueNode.extend({ ...IssueTalk, timelineItems: IssueEvents.shape.timelineItems }),
    ]).nullable(),
  }),
})

export async function fetchItem(
  gh: GitHub,
  repo: string,
  number: number,
): Promise<{ item: Pr | Issue; events: FeedEvent[]; comments: CommentRef[] } | null> {
  try {
    const data = await gh.query(
      Item,
      `query Item($owner: String!, $name: String!, $number: Int!) {
        repository(owner: $owner, name: $name, followRenames: false) {
          issueOrPullRequest(number: $number) {
            ... on PullRequest { ...PrFields ...PrTalk ...PrEvents }
            ... on Issue { ...IssueFields ...IssueTalk ...IssueEvents }
          }
        }
      }
      ${ITEM_FRAGMENTS}
      ${TALK_FRAGMENTS}
      ${EVENT_FRAGMENTS}`,
      { ...split(repo), number },
    )
    const n = data.repository.issueOrPullRequest
    if (!n) return null
    return {
      item: n.__typename === 'PullRequest' ? toPr(repo, n) : toIssue(repo, n),
      events: toEvents(repo, n).sort(byTime),
      comments: toTalk(n),
    }
  } catch (e) {
    if (e instanceof GitHubError && e.kind === 'not_found') return null
    throw e
  }
}

// ---- Details ----

const CommentNode = CommentRefNode.extend({ body: z.string() })
const toComment = (c: z.infer<typeof CommentNode>): Comment => ({ ...toCommentRef(c), body: c.body })
const Links = nodes(z.object({ number: z.number(), repository: z.object({ nameWithOwner: z.string() }) }))
/** Links can point to other repos, where the number would mean something else. */
const inRepo = (links: z.infer<typeof Links> | null, repo: string) =>
  (links ?? [])
    .filter(l => l.repository.nameWithOwner.toLowerCase() === repo.toLowerCase())
    .map(l => l.number)

const CheckNode = z
  .discriminatedUnion('__typename', [
    z.object({
      __typename: z.literal('CheckRun'),
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      detailsUrl: z.string().nullable(),
      isRequired: z.boolean(),
    }),
    z.object({
      __typename: z.literal('StatusContext'),
      context: z.string(),
      state: z.string(),
      targetUrl: z.string().nullable(),
      isRequired: z.boolean(),
    }),
  ])
  .transform((c): Check => {
    if (c.__typename === 'StatusContext') {
      const state = c.state === 'SUCCESS' ? 'ok' : c.state === 'PENDING' || c.state === 'EXPECTED' ? 'running' : 'failed'
      return { name: c.context, state, url: c.targetUrl, required: c.isRequired }
    }
    const ok = ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion ?? '')
    const state = c.status !== 'COMPLETED' ? 'running' : ok ? 'ok' : 'failed'
    return { name: c.name, state, url: c.detailsUrl, required: c.isRequired }
  })

const PrDetailNode = PrNode.extend({
  id: z.string(),
  body: z.string(),
  headRefName: z.string(),
  baseRefName: z.string(),
  additions: z.number(),
  deletions: z.number(),
  changedFiles: z.number(),
  statusCheckRollup: z.object({ state: Pr.shape.checks.unwrap(), contexts: nodes(CheckNode) }).nullable(),
  commits: z.object({
    totalCount: z.number(),
    nodes: z.array(
      z.object({ commit: z.object({ oid: z.string(), messageHeadline: z.string(), committedDate: z.string() }) }),
    ),
  }),
  comments: nodes(CommentNode),
  reviews: nodes(ReviewNode),
  latestOpinionatedReviews: nodes(z.object({ author: Actor, state: z.string() })).nullable(),
  closingIssuesReferences: Links.nullable(),
  mergeQueue: z.object({ id: z.string() }).nullable(),
  autoMergeRequest: z.object({ mergeMethod: MergeMethod, enabledBy: Actor }).nullable(),
  viewerCanEnableAutoMerge: z.boolean(),
  viewerCanDisableAutoMerge: z.boolean(),
})

export async function fetchPrDetail(gh: GitHub, repo: string, number: number): Promise<PrDetail> {
  const { repository: r } = await gh.query(
    z.object({
      repository: z.object({
        mergeCommitAllowed: z.boolean(),
        squashMergeAllowed: z.boolean(),
        rebaseMergeAllowed: z.boolean(),
        viewerDefaultMergeMethod: MergeMethod,
        pullRequest: PrDetailNode,
      }),
    }),
    `query PrDetail($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name, followRenames: false) {
        mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod
        pullRequest(number: $number) {
          ...PrFields
          id body headRefName baseRefName additions deletions changedFiles
          statusCheckRollup {
            contexts(first: 100) {
              nodes {
                __typename
                ... on CheckRun { name status conclusion detailsUrl isRequired(pullRequestNumber: $number) }
                ... on StatusContext { context state targetUrl isRequired(pullRequestNumber: $number) }
              }
            }
          }
          commits(last: 1) { totalCount nodes { commit { oid messageHeadline committedDate } } }
          comments(last: 50) { nodes { ${COMMENT_FIELDS} body } }
          reviews(last: 50) { nodes { ${REVIEW_FIELDS} } }
          latestOpinionatedReviews(first: 50) { nodes { author { login } state } }
          closingIssuesReferences(first: 20) { nodes { number repository { nameWithOwner } } }
          mergeQueue { id }
          autoMergeRequest { mergeMethod enabledBy { login } }
          viewerCanEnableAutoMerge viewerCanDisableAutoMerge
        }
      }
    }
    ${PR_FIELDS}`,
    { ...split(repo), number },
  )
  const n = r.pullRequest
  const commit = n.commits.nodes[0]?.commit
  const mergeMethods: MergeMethod[] = []
  if (r.mergeCommitAllowed) mergeMethods.push('MERGE')
  if (r.squashMergeAllowed) mergeMethods.push('SQUASH')
  if (r.rebaseMergeAllowed) mergeMethods.push('REBASE')
  const isDefault = (m: MergeMethod) => Number(m === r.viewerDefaultMergeMethod)
  mergeMethods.sort((a, b) => isDefault(b) - isDefault(a))

  return {
    ...toPr(repo, n),
    id: n.id,
    body: n.body,
    headRef: n.headRefName,
    baseRef: n.baseRefName,
    additions: n.additions,
    deletions: n.deletions,
    changedFiles: n.changedFiles,
    commitCount: n.commits.totalCount,
    lastCommit: {
      oid: commit?.oid ?? n.headRefOid,
      headline: commit?.messageHeadline ?? '',
      at: commit?.committedDate ?? n.updatedAt,
    },
    checkRuns: n.statusCheckRollup?.contexts ?? [],
    reviews: (n.latestOpinionatedReviews ?? []).map(v => ({ author: login(v.author), state: v.state })),
    comments: [...n.comments.map(toComment), ...toReviews(n.reviews)].sort(byTime).slice(-50),
    linkedIssues: inRepo(n.closingIssuesReferences, repo),
    mergeMethods,
    mergeQueue: n.mergeQueue !== null,
    autoMerge: n.autoMergeRequest && {
      method: n.autoMergeRequest.mergeMethod,
      enabledBy: login(n.autoMergeRequest.enabledBy),
    },
    canEnableAutoMerge: n.viewerCanEnableAutoMerge,
    canDisableAutoMerge: n.viewerCanDisableAutoMerge,
  }
}

export async function fetchIssueDetail(gh: GitHub, repo: string, number: number): Promise<IssueDetail> {
  const { repository: r } = await gh.query(
    z.object({
      repository: z.object({
        issue: IssueNode.extend({
          id: z.string(),
          body: z.string(),
          comments: nodes(CommentNode),
          closedByPullRequestsReferences: Links.nullable(),
        }),
      }),
    }),
    `query IssueDetail($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name, followRenames: false) {
        issue(number: $number) {
          ...IssueFields
          id body
          comments(last: 50) { nodes { ${COMMENT_FIELDS} body } }
          closedByPullRequestsReferences(first: 20, includeClosedPrs: true) { nodes { number repository { nameWithOwner } } }
        }
      }
    }
    ${ISSUE_FIELDS}`,
    { ...split(repo), number },
  )
  const n = r.issue
  return {
    ...toIssue(repo, n),
    id: n.id,
    body: n.body,
    comments: n.comments.map(toComment),
    linkedPrs: inRepo(n.closedByPullRequestsReferences, repo),
  }
}

// ---- Pickers ----

export async function fetchPickers(
  gh: GitHub,
  repo: string,
): Promise<{ labels: Label[]; assignable: User[] }> {
  const [labels, assignable] = await Promise.all([
    all(gh, repo, 'PickerLabels', 'labels', 'id name color', Label),
    all(gh, repo, 'PickerUsers', 'assignableUsers', 'id login', User),
  ])
  return { labels, assignable }
}

async function all<T>(
  gh: GitHub,
  repo: string,
  operation: string,
  field: string,
  selection: string,
  item: z.ZodType<T>,
): Promise<T[]> {
  const schema = z.object({ repository: z.object({ list: page(item).nullable() }) })
  const found: T[] = []
  let after: string | null = null
  do {
    const data: z.infer<typeof schema> = await gh.query(
      schema,
      `query ${operation}($owner: String!, $name: String!, $after: String) {
        repository(owner: $owner, name: $name, followRenames: false) {
          list: ${field}(first: 100, after: $after) { nodes { ${selection} } ${PAGE_INFO} }
        }
      }`,
      { ...split(repo), after },
    )
    const list = data.repository.list
    for (const n of list?.nodes ?? []) if (n) found.push(n as T)
    after = list?.pageInfo.hasNextPage ? list.pageInfo.endCursor : null
  } while (after)
  return found
}
