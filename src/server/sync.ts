import type { Board } from './board.ts'
import { type GitHub, GitHubError } from './github.ts'
import { fetchItem, fetchRepo } from './queries.ts'

const HOUR = 3_600_000
/** Refreshes look back a little, in case GitHub was slow to list a change. */
const OVERLAP_MS = 5 * 60_000
const WEBHOOK_GRACE_MS = 15_000
const CLOCK_TOLERANCE_MS = 5_000
const PARALLEL_REPOS = 4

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

export function createSync(deps: {
  gh: GitHub
  board: Board
  org: string
  now?: () => number
  minIntervalMs?: number
}): Sync {
  const { gh, board, org, now = Date.now, minIntervalMs = 60_000 } = deps
  const feedStart = now() - 24 * HOUR

  let selected = new Set<string>()
  const refreshedAt = new Map<string, number>()
  const webhookAt = new Map<string, number>()
  const missTimers = new Map<string, NodeJS.Timeout>()
  /** Items synced while their repo's refresh was in flight. */
  const syncedDuring = new Map<string, Set<number>>()

  let failure: string | null = null
  let quiet = false
  let pausedUntil = 0
  let refreshing: Promise<void> | null = null
  let timer: NodeJS.Timeout | null = null
  let running = false

  // ---- Health ----

  function publishHealth(contact = false) {
    const seconds = Math.round(minIntervalMs / 1000)
    const interval = seconds > 60 && seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`
    board.setHealth({
      state: failure ? 'disconnected' : quiet ? 'quiet' : 'live',
      reason: failure ?? (quiet ? `Webhooks quiet, refreshing every ${interval}` : null),
      quota: gh.quota,
      ...(contact && { lastContactAt: new Date(now()).toISOString() }),
    })
  }

  /** Records errors that affect everything. Returns false for errors about one repo or item. */
  function noteGlobalError(e: unknown): boolean {
    if (!(e instanceof GitHubError) || e.kind === 'not_found' || e.kind === 'rejected') return false
    if (e.kind === 'rate_limit') pausedUntil = e.retryAt?.getTime() ?? now() + 60_000
    failure = e.message
    publishHealth()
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

  const runs = new Map<string, { again: boolean; done: Promise<void> }>()
  /** While `work` runs, further calls for the same key share one follow-up run. */
  function coalesce(key: string, work: () => Promise<void>): Promise<void> {
    const current = runs.get(key)
    if (current) {
      current.again = true
      return current.done
    }
    const run = { again: false, done: Promise.resolve() }
    runs.set(key, run)
    run.done = (async () => {
      try {
        do {
          run.again = false
          await work()
        } while (run.again)
      } finally {
        runs.delete(key)
      }
    })()
    return run.done
  }

  /** Returns false if an error affecting everything stopped it. */
  async function loadRepo(repo: string): Promise<boolean> {
    const startedAt = now()
    const previous = refreshedAt.get(repo)
    const since = previous === undefined ? startedAt - 24 * HOUR : previous - OVERLAP_MS
    const synced = new Set<number>()
    syncedDuring.set(repo, synced)
    try {
      const loaded = await fetchRepo(gh, org, repo, new Date(since))
      if (!selected.has(repo)) return true
      board.setRepo(repo, loaded.prs, loaded.issues)
      const added = board.addEvents(loaded.events)
      refreshedAt.set(repo, startedAt)
      publishHealth(true)
      if (previous !== undefined) checkForMissedWebhook(repo, added.map(e => Date.parse(e.at)))
    } catch (e) {
      if (!selected.has(repo)) return true
      if (noteGlobalError(e)) return false
      console.warn(`Couldn't load ${repo}: ${e instanceof Error ? e.message : e}`)
      board.setRepoError(repo, describe(e))
    } finally {
      syncedDuring.delete(repo)
    }
    // Those items are newer than what this refresh just wrote.
    await Promise.all([...synced].map(n => sync.syncItem(repo, n)))
    return true
  }

  async function loadRepos(names: string[]) {
    const queue = [...names]
    let ok = true
    const worker = async () => {
      while (ok && queue.length) {
        const repo = queue.shift()!
        await coalesce(repo, async () => {
          if (!(await loadRepo(repo))) ok = false
        })
      }
    }
    await Promise.all(Array.from({ length: PARALLEL_REPOS }, worker))
    if (ok && names.length) {
      failure = null
      pausedUntil = 0
      publishHealth()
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
            board.addEvents(found.events.filter(e => Date.parse(e.at) >= feedStart))
          } else {
            board.removeItem(repo, number)
          }
          syncedDuring.get(repo)?.add(number)
          failure = null
          publishHealth(true)
        } catch (e) {
          if (!noteGlobalError(e)) console.warn(`Couldn't load ${repo}#${number}: ${describe(e)}`)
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
