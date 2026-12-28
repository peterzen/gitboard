import type { Board } from './board.ts'
import { type GitHub, GitHubError } from './github.ts'
import { fetchItem, fetchRepo, listOrgRepos } from './queries.ts'
import type { Tracker } from './tracker.ts'

const HOUR = 3_600_000
/** Refreshes look back a little, in case GitHub was slow to list a change. */
const OVERLAP_MS = 5 * 60_000
const WEBHOOK_GRACE_MS = 15_000
const CLOCK_TOLERANCE_MS = 5_000
const PARALLEL_REPOS = 4
const PARALLEL_ITEMS = 4

/** Keeps the board in step with GitHub. Webhooks say what to look at; a slow refresh catches the rest. */
export interface Sync {
  /** Loads added repos and removes dropped ones. */
  setRepos(names: string[]): Promise<void>
  repos(): string[]
  refreshAll(): Promise<void>
  refreshRepo(repo: string): Promise<void>
  syncItem(repo: string, number: number): Promise<void>
  /** Call for every valid delivery about a repo. */
  noteWebhook(repo: string): void
  start(): void
  stop(): void
}

/** Uses at most half of the remaining quota before it resets. */
export function nextDelayMs(a: { cost: number; remaining: number; msToReset: number }, minMs = 60_000): number {
  if (a.remaining <= 0) return Math.max(minMs, a.msToReset)
  return Math.max(minMs, Math.min(a.msToReset, (a.cost * a.msToReset) / (a.remaining / 2)))
}

/** "stop" is for errors that would affect every repo alike. */
type Loaded = { result: 'ok' | 'failed' | 'unreachable' } | { result: 'stop'; message: string }

export function createSync(deps: {
  gh: GitHub
  board: Board
  tracker: Tracker
  org: string
  now?: () => number
  minIntervalMs?: number
}): Sync {
  const { gh, board, tracker, org, now = Date.now, minIntervalMs = 60_000 } = deps
  const feedStart = now() - 24 * HOUR

  let selected = new Set<string>()
  const refreshedAt = new Map<string, number>()
  const webhookAt = new Map<string, number>()
  const missTimers = new Map<string, NodeJS.Timeout>()
  /** Items synced while their repo's refresh was in flight. */
  const syncedDuring = new Map<string, Set<number>>()

  /** Only a full refresh clears this: until then, some repos may be out of date. */
  let refreshFailure: string | null = null
  let itemFailure: string | null = null
  let contacted = false
  let quiet = false
  let pausedUntil = 0
  let refreshing: Promise<void> | null = null
  let timer: NodeJS.Timeout | null = null
  let running = false

  // ---- Health ----

  function publishHealth(contact = false) {
    contacted ||= contact
    const failure = refreshFailure ?? itemFailure
    const seconds = Math.round(minIntervalMs / 1000)
    const interval = seconds > 60 && seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`
    board.setHealth({
      state: failure ? 'disconnected' : !contacted ? 'connecting' : quiet ? 'quiet' : 'live',
      reason: failure ?? (quiet ? `Webhooks quiet, refreshing every ${interval}` : null),
      quota: gh.quota,
      ...(contact && { lastContactAt: new Date(now()).toISOString() }),
    })
  }

  /** True for errors that would hit every request, not only this repo or item. */
  function affectsEverything(e: unknown): e is GitHubError {
    if (!(e instanceof GitHubError) || (e.kind !== 'auth' && e.kind !== 'rate_limit')) return false
    if (e.kind === 'rate_limit') pausedUntil = e.retryAt?.getTime() ?? now() + 60_000
    return true
  }

  function checkForMissedWebhook(repo: string, eventTimes: number[]) {
    const last = webhookAt.get(repo)
    // A repo that has never sent a webhook may simply not have the app installed.
    if (last === undefined || missTimers.has(repo)) return
    if (!eventTimes.some(at => last < at - CLOCK_TOLERANCE_MS)) return
    missTimers.set(
      repo,
      setTimeout(() => {
        missTimers.delete(repo)
        quiet = true
        publishHealth()
      }, WEBHOOK_GRACE_MS),
    )
  }

  // ---- Loading ----

  const runs = new Map<string, { again: boolean; done: Promise<unknown> }>()
  /** While `work` runs, further calls for the same key share one follow-up run and its result. */
  function coalesce<T>(key: string, work: () => Promise<T>): Promise<T> {
    const current = runs.get(key)
    if (current) {
      current.again = true
      return current.done as Promise<T>
    }
    const run = { again: false, done: Promise.resolve() as Promise<unknown> }
    runs.set(key, run)
    const done = (async () => {
      try {
        for (;;) {
          run.again = false
          const result = await work()
          if (!run.again) return result
        }
      } finally {
        runs.delete(key)
      }
    })()
    run.done = done
    return done
  }

  async function loadRepo(repo: string): Promise<Loaded> {
    const startedAt = now()
    const previous = refreshedAt.get(repo)
    const since = previous === undefined ? startedAt - 24 * HOUR : previous - OVERLAP_MS
    const synced = new Set<number>()
    let missing: number[]
    syncedDuring.set(repo, synced)
    try {
      const loaded = await fetchRepo(gh, org, repo, new Date(since))
      if (!selected.has(repo)) return { result: 'ok' }
      board.setRepo(repo, loaded.prs, loaded.issues)
      const seen = [...loaded.prs, ...loaded.issues].map(item => ({ item, comments: loaded.comments.get(item.number) ?? [] }))
      missing = tracker.observeRepo(repo, startedAt, seen, synced)
      const added = board.addEvents(loaded.events)
      refreshedAt.set(repo, startedAt)
      publishHealth(true)
      if (previous !== undefined) checkForMissedWebhook(repo, added.map(e => Date.parse(e.at)))
    } catch (e) {
      if (!selected.has(repo)) return { result: 'ok' }
      if (affectsEverything(e)) return { result: 'stop', message: e.message }
      console.warn(`Couldn't load ${repo}: ${e instanceof Error ? e.message : e}`)
      board.setRepoError(repo, describe(e))
      return { result: e instanceof GitHubError && e.kind === 'network' ? 'unreachable' : 'failed' }
    } finally {
      syncedDuring.delete(repo)
    }
    // Those items are newer than what this refresh just wrote.
    await Promise.all([...synced].map(n => sync.syncItem(repo, n)))
    // Those left the open list unannounced. After a long pause there can be many.
    const next = async () => {
      for (let n = missing.shift(); n !== undefined; n = missing.shift()) await sync.syncItem(repo, n)
    }
    await Promise.all(Array.from({ length: PARALLEL_ITEMS }, next))
    return { result: 'ok' }
  }

  async function loadRepos(names: string[]) {
    const everything = names.length === selected.size
    const queue = [...names]
    const results: Loaded['result'][] = []
    let stopped: string | null = null

    const worker = async () => {
      while (stopped === null && queue.length) {
        const repo = queue.shift()!
        const loaded = await coalesce(repo, () => loadRepo(repo))
        results.push(loaded.result)
        if (loaded.result === 'stop') stopped = loaded.message
      }
    }
    await Promise.all(Array.from({ length: PARALLEL_REPOS }, worker))
    if (names.length === 0 && everything) stopped = await checkConnection()

    if (stopped !== null) {
      refreshFailure = stopped
    } else if (everything) {
      const unreachable = results.length > 0 && results.every(r => r === 'unreachable')
      refreshFailure = unreachable ? "Can't reach GitHub" : null
      itemFailure = null
      pausedUntil = 0
    }
    publishHealth()
  }

  /** With no repos to load, this still tells whether the token and org work. */
  async function checkConnection(): Promise<string | null> {
    try {
      await listOrgRepos(gh, org)
      publishHealth(true)
      return null
    } catch (e) {
      affectsEverything(e)
      return describe(e)
    }
  }

  function schedule(delay: number) {
    if (!running) return
    timer = setTimeout(async () => {
      const before = gh.spent
      await sync.refreshAll()
      const quota = gh.quota
      const paced = quota
        ? nextDelayMs(
            { cost: gh.spent - before, remaining: quota.remaining, msToReset: Date.parse(quota.resetAt) - now() },
            minIntervalMs,
          )
        : minIntervalMs
      schedule(Math.max(paced, pausedUntil - now()))
    }, delay)
  }

  const sync: Sync = {
    async setRepos(names) {
      const next = new Set(names)
      const added = names.filter(n => !selected.has(n))
      const removed = [...selected].filter(n => !next.has(n))
      selected = next
      for (const repo of removed) {
        refreshedAt.delete(repo)
        webhookAt.delete(repo)
        clearTimeout(missTimers.get(repo))
        missTimers.delete(repo)
        board.removeRepo(repo)
      }
      for (const repo of added) board.addRepo(repo)
      await loadRepos(added)
    },

    repos: () => [...selected],

    refreshAll() {
      refreshing ??= loadRepos([...selected]).finally(() => {
        refreshing = null
      })
      return refreshing
    },

    async refreshRepo(repo) {
      if (selected.has(repo) && now() >= pausedUntil) await loadRepos([repo])
    },

    syncItem(repo, number) {
      return coalesce(`${repo}#${number}`, async () => {
        // While rate limited, leave it to the next refresh.
        if (!selected.has(repo) || now() < pausedUntil) return
        try {
          const found = await fetchItem(gh, org, repo, number)
          if (!selected.has(repo)) return
          if (found) {
            board.upsertItem(found.item)
            tracker.observeItem(found, 'board')
            board.addEvents(found.events.filter(e => Date.parse(e.at) >= feedStart))
          } else {
            board.removeItem(repo, number)
            tracker.forget(repo, number)
          }
          syncedDuring.get(repo)?.add(number)
          itemFailure = null
          publishHealth(true)
        } catch (e) {
          console.warn(`Couldn't load ${repo}#${number}: ${describe(e)}`)
          if (affectsEverything(e) || (e instanceof GitHubError && e.kind === 'network')) {
            itemFailure = e.message
            publishHealth()
          }
        }
      })
    },

    noteWebhook(repo) {
      webhookAt.set(repo, now())
      clearTimeout(missTimers.get(repo))
      missTimers.delete(repo)
      quiet = false
      publishHealth()
    },

    start() {
      running = true
      schedule(minIntervalMs)
    },

    stop() {
      running = false
      if (timer) clearTimeout(timer)
      for (const t of missTimers.values()) clearTimeout(t)
      missTimers.clear()
    },
  }
  return sync
}

function describe(e: unknown): string {
  if (!(e instanceof GitHubError)) return 'GitHub sent something unexpected'
  return e.kind === 'not_found' ? "Not found, or the token can't see it" : e.message
}
