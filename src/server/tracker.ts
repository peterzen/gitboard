import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { prStatus } from '../shared/rules.ts'
import type { Comment, Issue, Pr, Unread } from '../shared/schema.ts'

/** Tracking starts a little early, in case GitHub's clock is behind ours. */
const OVERLAP_MS = 5 * 60_000

export type CommentRef = Pick<Comment, 'id' | 'author' | 'at' | 'reviewState' | 'own'>
export interface Observation {
  item: Pr | Issue
  comments: CommentRef[]
}

/**
 * Remembers what the user has seen, and what happened since. It learns what
 * happened by comparing each load with the last known state. Its failures are
 * logged, never thrown: the board must work without it.
 */
export interface Tracker {
  /**
   * Takes a full load of a repo's open items. The first one only sets the
   * starting point. Items in `skip` have been observed more recently.
   * Returns the items last known as open that are missing.
   */
  observeRepo(repo: string, startedAt: number, seen: Observation[], skip?: Set<number>): number[]
  /** The item's latest activity, or 0. */
  latest(repo: string, number: number): number
  /**
   * Returns the latest activity that `seen` is sure to include. Pass `before`,
   * the latest one when its load began: if more was recorded meanwhile, that
   * may be missing from `seen`.
   */
  observeItem(seen: Observation, source: 'board' | 'detail', before?: number): number
  /** Marks changes to a field after `since` as the user's own. */
  claim(repo: string, number: number, since: number, field: TrackedField): void
  /** For items that no longer exist. */
  forget(repo: string, number: number): void
  /** `through` is the latest activity the user was shown. */
  markViewed(repo: string, number: number, through: number): void
  unread(repo: string): Unread[]
}

export type TrackedField = keyof State
interface State {
  status: string
  labels: string[]
}

function stateOf(item: Pr | Issue): State {
  const open = item.kind === 'pr' ? prStatus(item) : 'open'
  return {
    status: item.state === 'OPEN' ? open : item.state.toLowerCase(),
    // By ID, so that renaming a label isn't a change to every item.
    labels: item.labels.map(l => l.id).sort(),
  }
}
const isOpen = (status: string) => status !== 'closed' && status !== 'merged'
/** These pass by themselves. */
const isPassing = (status: string) => status === 'running' || status === 'checking'

const keyOf = (repo: string, number: number) => `${repo}#${number}`
const numberOf = (key: string) => Number(key.slice(key.lastIndexOf('#') + 1))

const UNREAD = `
WITH item AS (
  SELECT i.id, i.key, COALESCE(v.seen_activity_id, 0) AS seen
  FROM entity r JOIN entity i ON i.parent_id = r.id LEFT JOIN view v ON v.entity_id = i.id
  WHERE r.type = 'repo' AND r.key = ?
)
SELECT a.id, item.key, NULL AS child, a.field, a.old_value, a.new_value
FROM item JOIN activity a ON a.entity_id = item.id AND a.id > item.seen
WHERE a.own = 0
UNION ALL
SELECT a.id, item.key, c.type, a.field, a.old_value, a.new_value
FROM item JOIN entity c ON c.parent_id = item.id JOIN activity a ON a.entity_id = c.id AND a.id > item.seen
WHERE a.own = 0
ORDER BY 1`
interface UnreadRow {
  id: number
  key: string
  child: 'comment' | 'review' | null
  field: keyof State | null
  old_value: string | null
  new_value: string | null
}

export function createTracker(deps: {
  db: DatabaseSync
  /** Called with all of a repo's flags after they may have changed. */
  onChange(repo: string, unread: Unread[]): void
  now?: () => number
}): Tracker {
  const { db, onChange, now = Date.now } = deps

  const findRepo = db.prepare("SELECT id, state FROM entity WHERE type = 'repo' AND key = ?")
  const findItem = db.prepare("SELECT id, state FROM entity WHERE type IN ('pr', 'issue') AND key = ?")
  const itemsOf = db.prepare('SELECT key, state FROM entity WHERE parent_id = ?')
  const insertEntity = db.prepare(
    'INSERT INTO entity (type, key, parent_id, state) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
  )
  const updateState = db.prepare('UPDATE entity SET state = ? WHERE id = ?')
  const deleteEntity = db.prepare('DELETE FROM entity WHERE id = ?')
  const insertActivity = db.prepare(
    'INSERT INTO activity (entity_id, field, old_value, new_value, actor, own, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
  const claimActivity = db.prepare('UPDATE activity SET own = 1 WHERE entity_id = ? AND id > ? AND field = ?')
  const latestActivity = db.prepare(`
    SELECT COALESCE(MAX(id), 0) AS id FROM activity
    WHERE entity_id = :item OR entity_id IN (SELECT id FROM entity WHERE parent_id = :item)`)
  const upsertView = db.prepare(`
    INSERT INTO view (entity_id, first_viewed_at, last_viewed_at, seen_activity_id) VALUES (:item, :at, :at, :seen)
    ON CONFLICT (entity_id) DO UPDATE SET
      last_viewed_at = excluded.last_viewed_at,
      seen_activity_id = MAX(seen_activity_id, excluded.seen_activity_id)`)
  const unreadRows = db.prepare(UNREAD)

  const at = () => new Date(now()).toISOString()
  const latest = (item: number) => latestActivity.get({ item })!.id as number

  function attempt<T>(fallback: T, work: () => T): T {
    try {
      db.exec('BEGIN')
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (e) {
      if (db.isOpen && db.isTransaction) db.exec('ROLLBACK')
      console.warn(`Couldn't track activity: ${e instanceof Error ? e.message : e}`)
      return fallback
    }
  }

  function repoRow(name: string): { id: number; since: number } | null {
    const row = findRepo.get(name)
    return row ? { id: row.id as number, since: Date.parse(JSON.parse(row.state as string).trackedSince) } : null
  }
  function itemRow(repo: string, number: number): { id: number; state: State } | null {
    const row = findItem.get(keyOf(repo, number))
    return row ? { id: row.id as number, state: JSON.parse(row.state as string) } : null
  }
  /** Null if it is already known. */
  function addEntity(type: string, key: string, parent: number | null, state: object): number | null {
    const { changes, lastInsertRowid } = insertEntity.run(type, key, parent, JSON.stringify(state))
    return changes ? Number(lastInsertRowid) : null
  }
  const addCreated = (entity: number, by: { author: string; own: boolean; at: string }) =>
    insertActivity.run(entity, null, null, null, by.author, Number(by.own), by.at)
  const addChange = (entity: number, field: keyof State, from: unknown, to: unknown) =>
    insertActivity.run(entity, field, JSON.stringify(from), JSON.stringify(to), null, 0, at())

  function record(repo: { id: number; since: number }, { item, comments }: Observation, source: 'board' | 'detail') {
    const known = itemRow(item.repo, item.number)
    const state = stateOf(item)
    let id: number
    if (known) {
      id = known.id
      // GitHub forgets whether a PR conflicts each time its base changes, then works it out again.
      const undecided = item.kind === 'pr' && !item.isDraft && item.mergeable === 'UNKNOWN' && known.state.status === 'conflicts'
      const passing = isPassing(state.status) && isOpen(known.state.status)
      if (isOpen(state.status) && (undecided || passing)) state.status = known.state.status
      for (const field of ['status', 'labels'] as const) {
        if (!isDeepStrictEqual(known.state[field], state[field])) addChange(id, field, known.state[field], state[field])
      }
      if (!isDeepStrictEqual(known.state, state)) updateState.run(JSON.stringify(state), id)
    } else {
      id = addEntity(item.kind, keyOf(item.repo, item.number), repo.id, state)!
      if (Date.parse(item.createdAt) > repo.since) {
        addCreated(id, { author: item.author, own: item.own, at: item.createdAt })
      } else if (source === 'board' && item.state === 'OPEN') {
        // Every item that was open is known, so this one was closed.
        addChange(id, 'status', 'closed', state.status)
      }
    }
    for (const c of comments) {
      const added = addEntity(c.reviewState === null ? 'comment' : 'review', c.id, id, {})
      if (added !== null && Date.parse(c.at) > repo.since) addCreated(added, c)
    }
    return id
  }

  function unread(repo: string): Unread[] {
    return attempt([], () => {
      const byItem = Map.groupBy(unreadRows.all(repo) as unknown as UnreadRow[], r => r.key)
      return [...byItem]
        .map(([key, rows]) => summarize(numberOf(key), rows))
        .filter(u => u.created || u.comments || u.reviews || u.status || u.labels)
        .sort((a, b) => a.number - b.number)
    })
  }

  return {
    unread,

    observeRepo(repo, startedAt, seen, skip = new Set()) {
      const missing = attempt([], () => {
        const known = repoRow(repo)
        if (!known) {
          const trackedSince = new Date(startedAt - OVERLAP_MS).toISOString()
          const id = addEntity('repo', repo, null, { trackedSince })!
          // Nothing is newer than this, so nothing is recorded as new.
          for (const o of seen) record({ id, since: Infinity }, o, 'detail')
          return []
        }
        for (const o of seen) if (!skip.has(o.item.number)) record(known, o, 'board')
        const present = new Set([...skip, ...seen.map(o => o.item.number)])
        return itemsOf
          .all(known.id)
          .filter(row => isOpen(JSON.parse(row.state as string).status))
          .map(row => numberOf(row.key as string))
          .filter(number => !present.has(number))
      })
      onChange(repo, unread(repo))
      return missing
    },

    latest: (repo, number) =>
      attempt(0, () => {
        const item = itemRow(repo, number)
        return item ? latest(item.id) : 0
      }),

    observeItem(seen, source, before) {
      const { repo, number } = seen.item
      const result = attempt({ latest: 0, changed: false }, () => {
        const known = repoRow(repo)
        if (!known) return { latest: 0, changed: false }
        const item = itemRow(repo, number)
        const previous = item ? latest(item.id) : 0
        const after = latest(record(known, seen, source))
        const overtaken = before !== undefined && before !== previous
        return { latest: overtaken ? before : after, changed: after !== previous }
      })
      if (result.changed) onChange(repo, unread(repo))
      return result.latest
    },

    claim(repo, number, since, field) {
      const claimed = attempt(false, () => {
        const item = itemRow(repo, number)
        return item !== null && claimActivity.run(item.id, since, field).changes > 0
      })
      if (claimed) onChange(repo, unread(repo))
    },

    forget(repo, number) {
      const forgotten = attempt(false, () => {
        const item = itemRow(repo, number)
        if (item) deleteEntity.run(item.id)
        return item !== null
      })
      if (forgotten) onChange(repo, unread(repo))
    },

    markViewed(repo, number, through) {
      const viewed = attempt(false, () => {
        const item = itemRow(repo, number)
        if (item) upsertView.run({ item: item.id, at: at(), seen: Math.min(through, latest(item.id)) })
        return item !== null
      })
      if (viewed) onChange(repo, unread(repo))
    },
  }
}

/** `rows` are one item's unseen activities, oldest first. */
function summarize(number: number, rows: UnreadRow[]): Unread {
  /** The first old value and the last new one, unless they are equal. */
  const net = (field: keyof State) => {
    const changes = rows.filter(r => r.field === field)
    const from = changes[0]?.old_value
    const to = changes.at(-1)?.new_value
    return from && to && from !== to ? { from: JSON.parse(from), to: JSON.parse(to) } : null
  }
  const created = rows.some(r => r.child === null && r.field === null)
  return {
    number,
    activityId: rows.at(-1)!.id,
    created,
    comments: rows.filter(r => r.child === 'comment').length,
    reviews: rows.filter(r => r.child === 'review').length,
    // A new item is new as a whole.
    status: created ? null : net('status'),
    labels: !created && net('labels') !== null,
  }
}
