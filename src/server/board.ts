import { isDeepStrictEqual } from 'node:util'
import type { FeedEvent, Health, Issue, Pr, RepoState, ServerMessage, Snapshot, Unread } from '../shared/schema.ts'

const FEED_LIMIT = 500

/** Everything the page shows, held in memory. Tells subscribers what changed. */
export interface Board {
  snapshot(): Snapshot
  /** Shows a repo before its first load. */
  addRepo(name: string): void
  /** Replaces the repo's open items and clears its error. */
  setRepo(name: string, prs: Pr[], issues: Issue[]): void
  /** Keeps the last known items. */
  setRepoError(name: string, error: string): void
  removeRepo(name: string): void
  /** Removes the item instead when it isn't open. */
  upsertItem(item: Pr | Issue): void
  removeItem(repo: string, number: number): void
  /** Returns the events that were new and fit in the feed. */
  addEvents(events: FeedEvent[]): FeedEvent[]
  /** Replaces all of the repo's flags. */
  setUnread(repo: string, items: Unread[]): void
  findPrByHead(repo: string, sha: string): number | null
  setHealth(patch: Partial<Health>): void
  subscribe(fn: (m: ServerMessage) => void): () => void
}

const newestFirst = <T extends { updatedAt: string }>(items: T[]) =>
  [...items].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))

export function createBoard(org: string): Board {
  const repos = new Map<string, RepoState>()
  const subscribers = new Set<(m: ServerMessage) => void>()
  const unread = new Map<string, Unread[]>()
  let feed: FeedEvent[] = []
  let health: Health = { state: 'connecting', reason: null, lastContactAt: null, quota: null }

  const publish = (m: ServerMessage) => {
    for (const fn of subscribers) fn(m)
  }
  const snapshot = (): Snapshot => ({
    org,
    repos: [...repos.values()],
    feed,
    unread: Object.fromEntries(unread),
    health,
  })

  function put(repo: RepoState) {
    if (isDeepStrictEqual(repos.get(repo.name), repo)) return
    repos.set(repo.name, repo)
    publish({ type: 'repo', repo })
  }

  function removeItem(name: string, number: number) {
    const repo = repos.get(name)
    if (!repo) return
    put({
      ...repo,
      prs: repo.prs.filter(p => p.number !== number),
      issues: repo.issues.filter(i => i.number !== number),
    })
  }

  return {
    snapshot,
    removeItem,

    addRepo(name) {
      if (!repos.has(name)) put({ name, prs: [], issues: [], error: null, loaded: false })
    },

    setRepo(name, prs, issues) {
      put({ name, prs: newestFirst(prs), issues: newestFirst(issues), error: null, loaded: true })
    },

    setRepoError(name, error) {
      put({ ...(repos.get(name) ?? { name, prs: [], issues: [], loaded: false }), error })
    },

    removeRepo(name) {
      if (!repos.delete(name)) return
      unread.delete(name)
      feed = feed.filter(e => e.repo !== name)
      publish({ type: 'snapshot', snapshot: snapshot() })
    },

    upsertItem(item) {
      const repo = repos.get(item.repo)
      if (!repo) return
      if (item.state !== 'OPEN') return removeItem(item.repo, item.number)
      const others = <T extends { number: number }>(list: T[]) => list.filter(i => i.number !== item.number)
      if (item.kind === 'pr') put({ ...repo, prs: newestFirst([item, ...others(repo.prs)]) })
      else put({ ...repo, issues: newestFirst([item, ...others(repo.issues)]) })
    },

    addEvents(events) {
      const known = new Set(feed.map(e => e.id))
      const unseen = events.filter(e => !known.has(e.id))
      feed = [...unseen, ...feed].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, FEED_LIMIT)
      const kept = new Set(feed.map(e => e.id))
      const added = unseen.filter(e => kept.has(e.id))
      if (added.length) publish({ type: 'feed', events: added })
      return added
    },

    setUnread(name, items) {
      if (!repos.has(name) || isDeepStrictEqual(unread.get(name) ?? [], items)) return
      unread.set(name, items)
      publish({ type: 'unread', repo: name, items })
    },

    findPrByHead: (name, sha) => repos.get(name)?.prs.find(p => p.headOid === sha)?.number ?? null,

    setHealth(patch) {
      const next = { ...health, ...patch }
      if (isDeepStrictEqual(next, health)) return
      health = next
      publish({ type: 'health', health })
    },

    subscribe(fn) {
      subscribers.add(fn)
      return () => subscribers.delete(fn)
    },
  }
}
