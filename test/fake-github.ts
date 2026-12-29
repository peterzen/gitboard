import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { GitHubErrorKind } from '../src/server/github.ts'
import type { Label, User } from '../src/shared/schema.ts'

/**
 * A local stand-in for GitHub's GraphQL API. It answers by operation name and
 * returns whole nodes, so it can't tell whether a query selects the right
 * fields. Queries are checked against the real API separately.
 */

type Raw = Record<string, any>
export interface FakeRepo {
  isArchived: boolean
  items: Map<number, Raw>
  labels: Label[]
  users: User[]
  settings: { mergeCommitAllowed: boolean; squashMergeAllowed: boolean; rebaseMergeAllowed: boolean; viewerDefaultMergeMethod: string }
}
interface Failure {
  kind: GitHubErrorKind
  message: string
  operation?: string
}

export interface FakeGitHub {
  url: string
  repos: Map<string, FakeRepo>
  /** Operation names, in the order received. */
  requests: string[]
  mutations: { name: string; input: Raw }[]
  afterMutation: (() => void) | null
  /** Uploaded files, by ID. */
  attachments: Map<string, { type: string; data: Buffer }>
  addRepo(name: string, partial?: Partial<FakeRepo>): FakeRepo
  addPr(repo: string, partial: Raw): Raw
  addIssue(repo: string, partial: Raw): Raw
  addEvent(repo: string, number: number, typename: string, at: string, actor: string): void
  /** Fails the next request, or the next one for the given operation. */
  failNext(kind: GitHubErrorKind, message?: string, operation?: string): void
  useQuota(points: number): void
  /** Computes the next answer for an operation, then holds it until released. */
  hold(operation: string): { reached: Promise<void>; release(): void }
  close(): Promise<void>
}

export async function startFakeGitHub(): Promise<FakeGitHub> {
  const repos = new Map<string, FakeRepo>()
  const requests: string[] = []
  const mutations: { name: string; input: Raw }[] = []
  const failures: Failure[] = []
  const holds: { operation: string; reach(): void; released: Promise<void> }[] = []
  const attachments: FakeGitHub['attachments'] = new Map()
  let used = 0

  const now = () => new Date().toISOString()
  const allItems = () => [...repos.values()].flatMap(r => [...r.items.values()])
  const byId = (id: string) => allItems().find(i => i.id === id)!

  function paged(items: Raw[], first: number, after: string | null) {
    const start = after ? Number(after) : 0
    const end = start + first
    return {
      nodes: items.slice(start, end),
      pageInfo: { hasNextPage: end < items.length, endCursor: String(Math.min(end, items.length)) },
    }
  }

  /** Adds what every real node has, but tests may leave out. */
  function complete(item: Raw): Raw {
    const own = (n: Raw) => ({ viewerDidAuthor: n.author?.login === 'me', ...n })
    const all = (list: Raw | undefined, prefix: string) =>
      list && { nodes: list.nodes.map((n: Raw, i: number) => ({ id: `${prefix}_${item.id}_${i}`, ...own(n) })) }
    return { ...own(item), comments: all(item.comments, 'C'), reviews: all(item.reviews, 'R') }
  }

  function answer(operation: string, v: Raw): Raw | null {
    if (operation === 'Repos') {
      const list = [...repos].map(([nameWithOwner, r]) => ({ nameWithOwner, isArchived: r.isArchived }))
      return { viewer: { repositories: paged(list, 100, v.after) } }
    }
    const repo = repos.get(`${v.owner}/${v.name}`)
    if (v.owner !== undefined && !repo) return null
    const items = [...(repo?.items.values() ?? [])].map(complete)
    const item = repo?.items.has(v.number) ? complete(repo.items.get(v.number)!) : null
    const recent = [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const isPr = (i: Raw) => i.__typename === 'PullRequest'
    switch (operation) {
      case 'RepoBoard': {
        const r: Raw = {}
        const open = items.filter(i => i.state === 'OPEN')
        if (v.wantOpenPrs) r.openPrs = paged(open.filter(isPr), 25, v.openPrsAfter)
        if (v.wantOpenIssues) r.openIssues = paged(open.filter(i => !isPr(i)), 25, v.openIssuesAfter)
        if (v.wantRecentPrs) r.recentPrs = paged(recent.filter(isPr), 20, v.recentPrsAfter)
        if (v.wantRecentIssues) {
          const changed = recent.filter(i => !isPr(i) && Date.parse(i.updatedAt) >= Date.parse(v.since))
          r.recentIssues = paged(changed, 20, v.recentIssuesAfter)
        }
        return { repository: r }
      }
      case 'RepoId':
        return { repository: { databaseId: 1 } }
      case 'ClosedPrs':
      case 'ClosedIssues': {
        const closed = recent.filter(i => i.state !== 'OPEN' && isPr(i) === (operation === 'ClosedPrs'))
        return { repository: { list: { totalCount: closed.length, ...paged(closed, 50, v.after) } } }
      }
      case 'Item':
        return item && { repository: { issueOrPullRequest: item } }
      case 'PrDetail':
        return item && { repository: { ...repo!.settings, pullRequest: item } }
      case 'IssueDetail':
        return item && { repository: { issue: item } }
      case 'PickerLabels':
        return { repository: { list: paged(repo!.labels, 100, v.after) } }
      case 'PickerUsers':
        return { repository: { list: paged(repo!.users, 100, v.after) } }
      default:
        return mutate(operation, v.input)
    }
  }

  function mutate(name: string, input: Raw): Raw {
    mutations.push({ name, input })
    const item = byId(input.labelableId ?? input.assignableId ?? input.issueId ?? input.pullRequestId ?? input.id ?? input.subjectId)
    const record = (typename: string) =>
      item.timelineItems.nodes.push({ __typename: typename, createdAt: now(), actor: { login: 'me' } })
    const options = [...repos.values()]
    if (name === 'addLabelsToLabelable') {
      item.labels.nodes.push(...options.flatMap(r => r.labels).filter(l => input.labelIds.includes(l.id)))
    } else if (name === 'removeLabelsFromLabelable') {
      item.labels.nodes = item.labels.nodes.filter((l: Label) => !input.labelIds.includes(l.id))
    } else if (name === 'addAssigneesToAssignable') {
      item.assignees.nodes.push(...options.flatMap(r => r.users).filter(u => input.assigneeIds.includes(u.id)))
    } else if (name === 'removeAssigneesFromAssignable') {
      item.assignees.nodes = item.assignees.nodes.filter((u: User) => !input.assigneeIds.includes(u.id))
    } else if (name === 'addComment') {
      item.comments.nodes.push({ author: { login: 'me' }, createdAt: now(), body: input.body })
    } else if (name === 'updateIssue' || name === 'updatePullRequest') {
      item.body = input.body
    } else if (name === 'closeIssue' || name === 'closePullRequest') {
      item.state = 'CLOSED'
      record('ClosedEvent')
    } else if (name === 'reopenIssue' || name === 'reopenPullRequest') {
      item.state = 'OPEN'
      record('ReopenedEvent')
    } else if (name === 'convertPullRequestToDraft' || name === 'markPullRequestReadyForReview') {
      item.isDraft = name === 'convertPullRequestToDraft'
    } else if (name === 'updatePullRequestBranch') {
      item.headRefOid = 'updated'
      item.mergeStateStatus = 'CLEAN'
    } else if (name === 'enablePullRequestAutoMerge' || name === 'disablePullRequestAutoMerge') {
      const on = name === 'enablePullRequestAutoMerge'
      item.autoMergeRequest = on ? { mergeMethod: input.mergeMethod, enabledBy: { login: 'me' } } : null
      item.viewerCanEnableAutoMerge = !on
      item.viewerCanDisableAutoMerge = on
    } else if (name === 'mergePullRequest') {
      item.state = 'MERGED'
      record('MergedEvent')
    } else {
      throw new Error(`The fake doesn't know ${name}`)
    }
    item.updatedAt = now()
    fake.afterMutation?.()
    return { [name]: { clientMutationId: null } }
  }

  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url!.startsWith('/user-attachments/assets?')) {
      const query = new URL(req.url!, 'http://fake').searchParams
      const chunks: Buffer[] = []
      req.on('data', chunk => chunks.push(chunk))
      req.on('end', () => {
        // Like GitHub, answer 404 when the token can't write to the repo.
        if (!req.headers.authorization || query.get('repository_id') !== '1') return void res.writeHead(404).end('{}')
        const id = randomUUID()
        attachments.set(id, { type: query.get('content_type')!, data: Buffer.concat(chunks) })
        res.writeHead(201, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ url: `https://github.com/user-attachments/assets/${id}` }))
      })
      return
    }
    if (req.method === 'GET') {
      const file = attachments.get(req.url!.replace('/user-attachments/assets/', ''))
      // Like a private repo's attachments, hidden without a token.
      if (!file || !req.headers.authorization) return void res.writeHead(404).end('Not Found')
      return void res.writeHead(200, { 'content-type': file.type }).end(file.data)
    }
    let text = ''
    req.on('data', chunk => (text += chunk))
    req.on('end', async () => {
      const { query, variables } = JSON.parse(text)
      const operation = /(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? 'unnamed'
      requests.push(operation)
      used += 2
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, {
          'content-type': 'application/json',
          'x-ratelimit-limit': '5000',
          'x-ratelimit-remaining': String(Math.max(0, 5000 - used)),
          'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600),
        })
        res.end(JSON.stringify(body))
      }

      // Like GitHub, refuse unused fragments, and leave out `data` when a query is invalid.
      const unused = [...query.matchAll(/fragment (\w+) on/g)].map(m => m[1]).filter(f => !query.includes(`...${f}`))
      if (unused.length) {
        return reply(200, { errors: [{ message: `Fragment ${unused[0]} was defined, but not used` }] })
      }

      const i = failures.findIndex(f => !f.operation || f.operation === operation)
      if (i >= 0) {
        const { kind, message } = failures.splice(i, 1)[0]!
        if (kind === 'auth') return reply(401, { message })
        if (kind === 'network') return reply(502, { message })
        const type = { not_found: 'NOT_FOUND', rate_limit: 'RATE_LIMITED', rejected: 'UNPROCESSABLE' }[kind]
        return reply(200, { data: null, errors: [{ type, message }] })
      }

      const data = structuredClone(answer(operation, variables))
      const h = holds.findIndex(x => x.operation === operation)
      if (h >= 0) {
        const [held] = holds.splice(h, 1)
        held!.reach()
        await held!.released
      }
      if (data === null) {
        return reply(200, { data: null, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve: not found' }] })
      }
      if (query.includes('rateLimit')) data.rateLimit = { cost: 2 }
      reply(200, { data })
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))

  function add(repo: string, typename: string, partial: Raw, defaults: Raw): Raw {
    const createdAt = partial.createdAt ?? now()
    const node: Raw = {
      __typename: typename,
      title: `Item ${partial.number}`,
      body: '',
      state: 'OPEN',
      author: { login: 'ana' },
      createdAt,
      updatedAt: createdAt,
      labels: { nodes: [] },
      assignees: { nodes: [] },
      timelineItems: { nodes: [] },
      comments: { nodes: [] },
      ...defaults,
      ...partial,
    }
    if (node.statusCheckRollup) node.statusCheckRollup.contexts ??= { nodes: [] }
    repos.get(repo)!.items.set(partial.number, node)
    return node
  }

  const fake: FakeGitHub = {
    afterMutation: null,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    repos,
    requests,
    mutations,
    attachments,
    addRepo(name, partial = {}) {
      const repo: FakeRepo = {
        isArchived: false,
        items: new Map(),
        labels: [],
        users: [],
        settings: { mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, viewerDefaultMergeMethod: 'SQUASH' },
        ...partial,
      }
      repos.set(name, repo)
      return repo
    },
    addPr: (repo, partial) =>
      add(repo, 'PullRequest', partial, {
        id: `PR_${partial.number}`,
        isDraft: false,
        headRefOid: 'abc',
        headRefName: 'feature',
        baseRefName: 'main',
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        reviewDecision: null,
        statusCheckRollup: null,
        additions: 1,
        deletions: 1,
        changedFiles: 1,
        commits: {
          totalCount: 1,
          nodes: [{ commit: { oid: 'abc', messageHeadline: 'Work', committedDate: '2026-01-01T00:00:00Z' } }],
        },
        reviews: { nodes: [] },
        latestOpinionatedReviews: { nodes: [] },
        closingIssuesReferences: { nodes: [] },
        mergeQueue: null,
        autoMergeRequest: null,
        viewerCanEnableAutoMerge: false,
        viewerCanDisableAutoMerge: false,
      }),
    addIssue: (repo, partial) =>
      add(repo, 'Issue', partial, {
        id: `ISSUE_${partial.number}`,
        closedByPullRequestsReferences: { nodes: [] },
      }),
    addEvent(repo, number, typename, at, actor) {
      const item = repos.get(repo)!.items.get(number)!
      item.timelineItems.nodes.push({ __typename: typename, createdAt: at, actor: { login: actor } })
      if (at > item.updatedAt) item.updatedAt = at
    },
    failNext(kind, message = `Simulated ${kind}`, operation) {
      failures.push({ kind, message, operation })
    },
    useQuota(points) {
      used += points
    },
    hold(operation) {
      let reach!: () => void
      let release!: () => void
      const reached = new Promise<void>(r => (reach = r))
      const released = new Promise<void>(r => (release = r))
      holds.push({ operation, reach, released })
      return { reached, release }
    },
    close: () =>
      new Promise(resolve => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
  return fake
}
