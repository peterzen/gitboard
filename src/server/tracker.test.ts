import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeIssue, makePr } from '../../test/items.ts'
import type { Issue, Pr, Unread } from '../shared/schema.ts'
import { openDatabase } from './database.ts'
import { type CommentRef, createTracker, type Observation, type Tracker } from './tracker.ts'

const T0 = Date.parse('2026-12-28T12:00:00Z')
const HOUR = 3_600_000
const later = (ms: number) => new Date(T0 + ms).toISOString()

let dir: string
let db: DatabaseSync
let t: Tracker
let clock: number
let published: [string, Unread[]][]

const open = () => {
  db = openDatabase(dir)
  t = createTracker({ db, onChange: (repo, unread) => published.push([repo, unread]), now: () => clock })
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gitboard-'))
  clock = T0
  published = []
  open()
})
afterEach(() => {
  if (db.isOpen) db.close()
  vi.restoreAllMocks()
})

const comment = (id: string, o: Partial<CommentRef> = {}): CommentRef => ({
  id,
  author: 'sam',
  at: later(1000),
  reviewState: null,
  own: false,
  ...o,
})
const obs = (item: Pr | Issue, ...comments: CommentRef[]): Observation => ({ item, comments })
const see = (...seen: Observation[]) => t.observeRepo('o/api', clock, seen)
const pr = (o: Partial<Pr> = {}) => makePr(o)
const failing = pr({ checks: 'FAILURE' })
const running = pr({ checks: 'PENDING' })
const count = (table: string) => db.prepare(`SELECT COUNT(*) n FROM ${table}`).get()!.n

it('starts quiet', () => {
  see(obs(pr(), comment('o/old', { at: later(-1000) })), obs(makeIssue()))
  expect(t.unread('o/api')).toEqual([])
  expect(count('activity')).toBe(0)
  expect(published).toEqual([['o/api', []]])
})
it('records nothing before the first full load', () => {
  expect(t.observeItem(obs(pr()), 'board')).toBe(0)
  expect(count('entity')).toBe(0)
  see(obs(pr()))
  expect(t.unread('o/api')).toEqual([])
})
it('flags an item created later', () => {
  see()
  t.observeItem(obs(makeIssue({ createdAt: later(1000) }), comment('c1')), 'board')
  expect(t.unread('o/api')).toMatchObject([{ number: 88, created: true, comments: 1, status: null }])
  expect(published.at(-1)).toEqual(['o/api', t.unread('o/api')])
})
it("doesn't flag an item the user created", () => {
  see()
  t.observeItem(obs(makeIssue({ createdAt: later(1000), own: true })), 'board')
  expect(t.unread('o/api')).toEqual([])
})
it('flags an old item that turns up open as reopened', () => {
  see()
  see(obs(makeIssue()))
  expect(t.unread('o/api')).toMatchObject([{ created: false, status: { from: 'closed', to: 'open' } }])
})
it("doesn't flag an old closed item opened from View all", () => {
  see()
  t.observeItem(obs(makeIssue({ state: 'CLOSED' }), comment('c1', { at: later(-HOUR) })), 'detail')
  expect(t.unread('o/api')).toEqual([])
})
it('flags a new comment on an old closed item', () => {
  see()
  t.observeItem(obs(makeIssue({ state: 'CLOSED' }), comment('c1')), 'board')
  expect(t.unread('o/api')).toMatchObject([{ comments: 1, created: false, status: null }])
})
it('keeps a conflict while GitHub works out if a PR can merge', () => {
  const conflict = { mergeable: 'CONFLICTING', mergeState: 'DIRTY', reviewDecision: 'REVIEW_REQUIRED' } as const
  see(obs(pr(conflict)))
  see(obs(pr({ ...conflict, mergeable: 'UNKNOWN', mergeState: 'UNKNOWN' })))
  expect(t.unread('o/api')).toEqual([])
  see(obs(pr({ ...conflict, mergeable: 'MERGEABLE', mergeState: 'BLOCKED' })))
  expect(t.unread('o/api')).toMatchObject([{ status: { from: 'conflicts', to: 'review_needed' } }])
})
it("returns the earlier position when something else was recorded during a detail's load", () => {
  see(obs(makeIssue()))
  t.observeItem(obs(makeIssue(), comment('c1')), 'board')
  const before = t.latest('o/api', 88)
  t.observeItem(obs(makeIssue(), comment('c1'), comment('c2')), 'board')
  expect(t.observeItem(obs(makeIssue(), comment('c1')), 'detail', before)).toBe(before)
  expect(t.observeItem(obs(makeIssue(), comment('c1')), 'detail', t.latest('o/api', 88))).toBe(before + 1)
})
it("claims only the action's own field, after its start", () => {
  const bug = { id: 'L1', name: 'bug', color: 'f00' }
  see(obs(pr()))
  t.observeItem(obs(pr({ labels: [bug] })), 'board')
  const before = t.latest('o/api', 412)
  t.observeItem(obs(pr({ state: 'MERGED', labels: [bug] }), comment('c1')), 'board')
  t.claim('o/api', 412, before, 'status')
  expect(t.unread('o/api')).toMatchObject([{ labels: true, comments: 1, status: null }])
  expect(published.at(-1)).toEqual(['o/api', t.unread('o/api')])
})
it('says how the status changed', () => {
  see(obs(failing))
  t.observeItem(obs(pr()), 'board')
  expect(t.unread('o/api')).toMatchObject([{ number: 412, status: { from: 'failing', to: 'ready' } }])
  t.observeItem(obs(pr({ state: 'MERGED' })), 'board')
  expect(t.unread('o/api')).toMatchObject([{ status: { from: 'failing', to: 'merged' } }])
})
it('ignores running and checking after a known status', () => {
  see(obs(pr()))
  see(obs(running))
  see(obs(pr({ mergeState: 'UNKNOWN' })))
  see(obs(pr()))
  expect(count('activity')).toBe(0)
})
it('notices a reopened PR even while its checks run', () => {
  see(obs(pr()))
  t.observeItem(obs(pr({ state: 'CLOSED' })), 'board')
  t.markViewed('o/api', 412, 1)
  t.observeItem(obs(running), 'board')
  expect(t.unread('o/api')).toMatchObject([{ status: { from: 'closed', to: 'running' } }])
})
it('leaves running for the first result', () => {
  see(obs(running))
  see(obs(pr()))
  expect(t.unread('o/api')).toMatchObject([{ status: { from: 'running', to: 'ready' } }])
})
it("doesn't flag changes that cancelled out", () => {
  see(obs(pr()))
  see(obs(failing))
  expect(t.unread('o/api')).toHaveLength(1)
  see(obs(pr()))
  expect(t.unread('o/api')).toEqual([])
  expect(count('activity')).toBe(2)
})
it('flags labels by id', () => {
  const bug = { id: 'L1', name: 'bug', color: 'f00' }
  see(obs(makeIssue({ labels: [bug] })))
  see(obs(makeIssue({ labels: [{ ...bug, name: 'defect' }] })))
  expect(t.unread('o/api')).toEqual([])
  see(obs(makeIssue({ labels: [bug, { ...bug, id: 'L2' }] })))
  expect(t.unread('o/api')).toMatchObject([{ labels: true, status: null }])
})
it('counts new comments and reviews apart, each once', () => {
  see(obs(pr()))
  const talk = [comment('c1'), comment('c2'), comment('r1', { reviewState: 'APPROVED' })]
  see(obs(pr(), ...talk))
  see(obs(pr(), ...talk))
  expect(t.unread('o/api')).toMatchObject([{ comments: 2, reviews: 1 }])
})
it("doesn't flag old comments that come into view later", () => {
  see(obs(pr()))
  t.observeItem(obs(pr(), comment('ancient', { at: later(-3_600_000) })), 'detail')
  expect(t.unread('o/api')).toEqual([])
})
it('records own comments without flagging them', () => {
  see(obs(pr()))
  see(obs(pr(), comment('c1', { own: true })))
  expect(t.unread('o/api')).toEqual([])
  expect(db.prepare('SELECT own, actor, at FROM activity').all()).toEqual([{ own: 1, actor: 'sam', at: later(1000) }])
})
it('clears flags once viewed, and flags only what comes after', () => {
  see(obs(makeIssue()))
  t.markViewed('o/api', 88, t.observeItem(obs(makeIssue(), comment('c1')), 'detail'))
  expect(t.unread('o/api')).toEqual([])
  expect(published.at(-1)).toEqual(['o/api', []])
  t.observeItem(obs(makeIssue(), comment('c1'), comment('c2')), 'board')
  expect(t.unread('o/api')).toMatchObject([{ comments: 1 }])
})
it('keeps a comment that arrived after the item was loaded', () => {
  see(obs(makeIssue()))
  const through = t.observeItem(obs(makeIssue(), comment('c1')), 'detail')
  t.observeItem(obs(makeIssue(), comment('c1'), comment('c2')), 'board')
  t.markViewed('o/api', 88, through)
  expect(t.unread('o/api')).toMatchObject([{ comments: 1 }])
})
it('never moves the seen position back or past the latest activity', () => {
  see(obs(makeIssue()))
  t.observeItem(obs(makeIssue(), comment('c1')), 'board')
  t.markViewed('o/api', 88, 999_999)
  t.markViewed('o/api', 88, 0)
  expect(t.unread('o/api')).toEqual([])
  t.observeItem(obs(makeIssue(), comment('c2')), 'board')
  expect(t.unread('o/api')).toMatchObject([{ comments: 1 }])
})
it('keeps the first view time and updates the last', () => {
  see(obs(makeIssue()))
  t.markViewed('o/api', 88, 0)
  clock += 5000
  t.markViewed('o/api', 88, 0)
  expect(db.prepare('SELECT first_viewed_at a, last_viewed_at b FROM view').all()).toEqual([{ a: later(0), b: later(5000) }])
  t.markViewed('o/api', 1, 0) // unknown
  expect(count('view')).toBe(1)
})
it('returns open items missing from a load, except skipped ones', () => {
  see(obs(pr()), obs(makeIssue()), obs(makeIssue({ number: 89 })))
  expect(t.observeRepo('o/api', T0, [obs(pr())], new Set([89]))).toEqual([88])
  t.observeItem(obs(makeIssue({ state: 'CLOSED' })), 'board')
  expect(see(obs(pr()), obs(makeIssue({ number: 89 })))).toEqual([])
})
it("doesn't compare skipped items", () => {
  see(obs(pr()))
  t.observeRepo('o/api', T0, [obs(failing)], new Set([412]))
  expect(t.unread('o/api')).toEqual([])
})
it('forgets an item with its comments and views', () => {
  see(obs(makeIssue()))
  t.observeItem(obs(makeIssue(), comment('c1')), 'board')
  t.markViewed('o/api', 88, 0)
  t.forget('o/api', 88)
  expect([count('entity'), count('activity'), count('view')]).toEqual([1, 0, 0]) // the repo stays
  expect(published.at(-1)).toEqual(['o/api', []])
})
it('keeps repos apart', () => {
  see(obs(makeIssue()))
  t.observeRepo('o/web', T0, [obs(makeIssue({ repo: 'o/web' }))])
  t.observeItem(obs(makeIssue({ repo: 'o/web' }), comment('c1')), 'board')
  expect(t.unread('o/api')).toEqual([])
  expect(t.unread('o/web')).toHaveLength(1)
})
it('keeps its state after reopening the database', () => {
  see(obs(failing))
  db.close()
  open()
  see(obs(pr()))
  expect(t.unread('o/api')).toMatchObject([{ status: { from: 'failing', to: 'ready' } }])
})
it('warns instead of throwing when the database fails', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  db.close()
  expect(see(obs(pr()))).toEqual([])
  expect(t.observeItem(obs(pr()), 'board')).toBe(0)
  t.forget('o/api', 412)
  t.markViewed('o/api', 412, 1)
  expect(t.unread('o/api')).toEqual([])
  expect(warn).toHaveBeenCalled()
})
