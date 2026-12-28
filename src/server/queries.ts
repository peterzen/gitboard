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
  __typename number title createdAt updatedAt author { login }
  state isDraft headRefOid mergeable mergeStateStatus reviewDecision
  statusCheckRollup { state }
  labels(first: 20) { nodes { id name color } }
  assignees(first: 10) { nodes { id login } }
}`

const ISSUE_FIELDS = `
fragment IssueFields on Issue {
  __typename number title createdAt updatedAt author { login } state
  labels(first: 20) { nodes { id name color } }
  assignees(first: 10) { nodes { id login } }
}`

const ITEM_FRAGMENTS = PR_FIELDS + ISSUE_FIELDS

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

// ---- Repos ----

export async function listOrgRepos(gh: GitHub, org: string): Promise<string[]> {
  const schema = z.object({
    organization: z.object({ repositories: page(z.object({ name: z.string(), isArchived: z.boolean() })) }),
  })
  const names: string[] = []
  let after: string | null = null
  do {
    const data: z.infer<typeof schema> = await gh.query(
      schema,
      `query OrgRepos($org: String!, $after: String) {
        organization(login: $org) {
          repositories(first: 100, after: $after, orderBy: { field: NAME, direction: ASC }) {
            nodes { name isArchived } ${PAGE_INFO}
          }
        }
      }`,
      { org, after },
    )
    const { nodes: found, pageInfo } = data.organization.repositories
    for (const r of found ?? []) if (r && !r.isArchived) names.push(r.name)
    after = pageInfo.hasNextPage ? pageInfo.endCursor : null
  } while (after)
  return names.sort((a, b) => a.localeCompare(b))
}

const RepoBoard = z.object({
  repository: z.object({
    openPrs: page(PrNode).optional(),
    openIssues: page(IssueNode).optional(),
    recentPrs: page(PrEvents).optional(),
    recentIssues: page(IssueEvents).optional(),
  }),
})

// One query per repo. Later pages reuse it, leaving out the lists that are finished.
const REPO_BOARD = `query RepoBoard(
  $org: String!, $repo: String!, $since: DateTime!,
  $openPrsAfter: String, $openIssuesAfter: String, $recentPrsAfter: String, $recentIssuesAfter: String,
  $wantOpenPrs: Boolean!, $wantOpenIssues: Boolean!, $wantRecentPrs: Boolean!, $wantRecentIssues: Boolean!
) {
  rateLimit { cost }
  repository(owner: $org, name: $repo, followRenames: false) {
    openPrs: pullRequests(first: 25, after: $openPrsAfter, states: OPEN, orderBy: { field: CREATED_AT, direction: DESC })
      @include(if: $wantOpenPrs) { nodes { ...PrFields } ${PAGE_INFO} }
    openIssues: issues(first: 25, after: $openIssuesAfter, states: OPEN, orderBy: { field: CREATED_AT, direction: DESC })
      @include(if: $wantOpenIssues) { nodes { ...IssueFields } ${PAGE_INFO} }
    recentPrs: pullRequests(first: 20, after: $recentPrsAfter, orderBy: { field: UPDATED_AT, direction: DESC })
      @include(if: $wantRecentPrs) { nodes { ...PrEvents } ${PAGE_INFO} }
    recentIssues: issues(first: 20, after: $recentIssuesAfter, filterBy: { since: $since }, orderBy: { field: UPDATED_AT, direction: DESC })
      @include(if: $wantRecentIssues) { nodes { ...IssueEvents } ${PAGE_INFO} }
  }
}
${ITEM_FRAGMENTS}
${EVENT_FRAGMENTS}`

export async function fetchRepo(
  gh: GitHub,
  org: string,
  repo: string,
  since: Date,
): Promise<{ prs: Pr[]; issues: Issue[]; events: FeedEvent[] }> {
  // Keyed by number: an item can move between pages while we read them.
  const prs = new Map<number, Pr>()
  const issues = new Map<number, Issue>()
  const events = new Map<string, FeedEvent>()
  const cursors = {
    openPrs: null as string | null,
    openIssues: null as string | null,
    recentPrs: null as string | null,
    recentIssues: null as string | null,
  }
  const want = { openPrs: true, openIssues: true, recentPrs: true, recentIssues: true }

  while (Object.values(want).some(Boolean)) {
    const { repository: r } = await gh.query(RepoBoard, REPO_BOARD, {
      org,
      repo,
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
  return { prs: [...prs.values()], issues: [...issues.values()], events: [...events.values()].sort(byTime) }
}

/** The number GitHub's upload service knows the repo by. */
export async function fetchRepoId(gh: GitHub, org: string, repo: string): Promise<number> {
  const { repository } = await gh.query(
    z.object({ repository: z.object({ databaseId: z.number() }) }),
    `query RepoId($org: String!, $repo: String!) {
      repository(owner: $org, name: $repo, followRenames: false) { databaseId }
    }`,
    { org, repo },
  )
  return repository.databaseId
}

// ---- Closed items ----

const CLOSED_PAGE = 50

/** One page of closed items. The board holds only open ones, so these are fetched when asked for. */
export async function fetchClosed(
  gh: GitHub,
  org: string,
  repo: string,
  kind: ItemKind,
  after: string | null,
): Promise<ClosedPage> {
  const total = { totalCount: z.number() }
  const list = (field: string, states: string, fields: string) => `(
      $org: String!, $repo: String!, $after: String
    ) {
      repository(owner: $org, name: $repo, followRenames: false) {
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
  const variables = { org, repo, after }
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
      PrNode.extend({ timelineItems: PrEvents.shape.timelineItems }),
      IssueNode.extend({ timelineItems: IssueEvents.shape.timelineItems }),
    ]).nullable(),
  }),
})

export async function fetchItem(
  gh: GitHub,
  org: string,
  repo: string,
  number: number,
): Promise<{ item: Pr | Issue; events: FeedEvent[] } | null> {
  try {
    const data = await gh.query(
      Item,
      `query Item($org: String!, $repo: String!, $number: Int!) {
        repository(owner: $org, name: $repo, followRenames: false) {
          issueOrPullRequest(number: $number) {
            ... on PullRequest { ...PrFields ...PrEvents }
            ... on Issue { ...IssueFields ...IssueEvents }
          }
        }
      }
      ${ITEM_FRAGMENTS}
      ${EVENT_FRAGMENTS}`,
      { org, repo, number },
    )
    const n = data.repository.issueOrPullRequest
    if (!n) return null
    return {
      item: n.__typename === 'PullRequest' ? toPr(repo, n) : toIssue(repo, n),
      events: toEvents(repo, n).sort(byTime),
    }
  } catch (e) {
    if (e instanceof GitHubError && e.kind === 'not_found') return null
    throw e
  }
}

// ---- Details ----

const CommentNode = z.object({ author: Actor, createdAt: z.string(), body: z.string() })
const toComment = (c: z.infer<typeof CommentNode>): Comment => ({
  author: login(c.author),
  at: c.createdAt,
  body: c.body,
  reviewState: null,
})
const Links = nodes(z.object({ number: z.number(), repository: z.object({ nameWithOwner: z.string() }) }))
/** Links can point to other repos, where the number would mean something else. */
const inRepo = (links: z.infer<typeof Links> | null, org: string, repo: string) =>
  (links ?? [])
    .filter(l => l.repository.nameWithOwner.toLowerCase() === `${org}/${repo}`.toLowerCase())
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
  reviews: nodes(z.object({ author: Actor, submittedAt: z.string().nullable(), body: z.string(), state: z.string() })),
  latestOpinionatedReviews: nodes(z.object({ author: Actor, state: z.string() })).nullable(),
  closingIssuesReferences: Links.nullable(),
  mergeQueue: z.object({ id: z.string() }).nullable(),
})

export async function fetchPrDetail(gh: GitHub, org: string, repo: string, number: number): Promise<PrDetail> {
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
    `query PrDetail($org: String!, $repo: String!, $number: Int!) {
      repository(owner: $org, name: $repo, followRenames: false) {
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
          comments(last: 50) { nodes { author { login } createdAt body } }
          reviews(last: 50) { nodes { author { login } submittedAt body state } }
          latestOpinionatedReviews(first: 50) { nodes { author { login } state } }
          closingIssuesReferences(first: 20) { nodes { number repository { nameWithOwner } } }
          mergeQueue { id }
        }
      }
    }
    ${PR_FIELDS}`,
    { org, repo, number },
  )
  const n = r.pullRequest
  const commit = n.commits.nodes[0]?.commit
  const reviewComments = n.reviews
    .filter(v => v.submittedAt !== null && (v.body !== '' || v.state !== 'COMMENTED'))
    .map((v): Comment => ({ author: login(v.author), at: v.submittedAt!, body: v.body, reviewState: v.state }))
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
    comments: [...n.comments.map(toComment), ...reviewComments].sort(byTime).slice(-50),
    linkedIssues: inRepo(n.closingIssuesReferences, org, repo),
    mergeMethods,
    mergeQueue: n.mergeQueue !== null,
  }
}

export async function fetchIssueDetail(gh: GitHub, org: string, repo: string, number: number): Promise<IssueDetail> {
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
    `query IssueDetail($org: String!, $repo: String!, $number: Int!) {
      repository(owner: $org, name: $repo, followRenames: false) {
        issue(number: $number) {
          ...IssueFields
          id body
          comments(last: 50) { nodes { author { login } createdAt body } }
          closedByPullRequestsReferences(first: 20, includeClosedPrs: true) { nodes { number repository { nameWithOwner } } }
        }
      }
    }
    ${ISSUE_FIELDS}`,
    { org, repo, number },
  )
  const n = r.issue
  return {
    ...toIssue(repo, n),
    id: n.id,
    body: n.body,
    comments: n.comments.map(toComment),
    linkedPrs: inRepo(n.closedByPullRequestsReferences, org, repo),
  }
}

// ---- Pickers ----

export async function fetchPickers(
  gh: GitHub,
  org: string,
  repo: string,
): Promise<{ labels: Label[]; assignable: User[] }> {
  const [labels, assignable] = await Promise.all([
    all(gh, org, repo, 'PickerLabels', 'labels', 'id name color', Label),
    all(gh, org, repo, 'PickerUsers', 'assignableUsers', 'id login', User),
  ])
  return { labels, assignable }
}

async function all<T>(
  gh: GitHub,
  org: string,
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
      `query ${operation}($org: String!, $repo: String!, $after: String) {
        repository(owner: $org, name: $repo, followRenames: false) {
          list: ${field}(first: 100, after: $after) { nodes { ${selection} } ${PAGE_INFO} }
        }
      }`,
      { org, repo, after },
    )
    const list = data.repository.list
    for (const n of list?.nodes ?? []) if (n) found.push(n as T)
    after = list?.pageInfo.hasNextPage ? list.pageInfo.endCursor : null
  } while (after)
  return found
}
