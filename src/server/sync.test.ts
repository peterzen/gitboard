import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { type FakeGitHub, startFakeGitHub } from '../../test/fake-github.ts'
import { type Board, createBoard } from './board.ts'
import { openDatabase } from './database.ts'
import { createGitHub } from './github.ts'
import { createSync, nextDelayMs, type Sync } from './sync.ts'
import { createTracker } from './tracker.ts'

const HOUR = 3_600_000
let fake: FakeGitHub
let board: Board
let sync: Sync
let db: DatabaseSync

const feed = () => board.snapshot().feed
const health = () => board.snapshot().health
const repo = (name: string) => board.snapshot().repos.find(r => r.name === name)!
const later = (ms: number) => new Date(Date.now() + ms).toISOString()
const unread = () => board.snapshot().unread['o/api'] ?? []
const start = () => {
  board = createBoard()
  const tracker = createTracker({ db, onChange: board.setUnread })
  sync = createSync({ gh: createGitHub({ token: 't', apiUrl: fake.url }), board, tracker })
}
const comment = (number: number, author = 'sam') =>
  fake.repos.get('o/api')!.items.get(number)!.comments.nodes.push({ author: { login: author }, createdAt: later(0), body: 'Hi' })
const requests = (operation: string) => fake.requests.filter(r => r === operation).length

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  fake = await startFakeGitHub()
  fake.addRepo('o/api')
  db = openDatabase(mkdtempSync(join(tmpdir(), 'gitboard-')))
  start()
  await sync.setRepos(['o/api'])
  fake.requests.length = 0
})
afterEach(async () => {
  sync.stop()
  vi.useRealTimers()
  if (db.isOpen) db.close()
  await fake.close()
})

it.each([
  [{ cost: 40, remaining: 5000, msToReset: HOUR }, 60_000],
  [{ cost: 40, remaining: 5000, msToReset: -5_000 }, 60_000],
  [{ cost: 100, remaining: 1000, msToReset: HOUR }, 720_000],
  [{ cost: 100, remaining: 0, msToReset: 600_000 }, 600_000],
  [{ cost: 100, remaining: 0, msToReset: -1 }, 60_000],
])('paces refreshes: %j', (a, ms) => expect(nextDelayMs(a)).toBe(ms))

it('loads a repo with the last 24 hours of events', async () => {
  fake.addRepo('o/web')
  fake.addIssue('o/web', { number: 1, createdAt: later(-23 * HOUR) })
  fake.addIssue('o/web', { number: 2, createdAt: later(-25 * HOUR), updatedAt: later(-HOUR) })
  await sync.setRepos(['o/api', 'o/web'])
  expect(repo('o/web').issues.map(i => i.number).sort()).toEqual([1, 2])
  expect(feed().map(e => e.number)).toEqual([1])
})
it('shows a repo as loading until its first load finishes', async () => {
  fake.addRepo('o/web')
  const held = fake.hold('RepoBoard')
  const adding = sync.setRepos(['o/api', 'o/web'])
  await held.reached
  expect(repo('o/web').loaded).toBe(false)
  held.release()
  await adding
  expect(repo('o/web').loaded).toBe(true)
})
it('finds an event no webhook announced', async () => {
  fake.addIssue('o/api', { number: 9 })
  await sync.refreshAll()
  expect(feed()[0]).toMatchObject({ number: 9, action: 'opened' })
})
it('shows one feed line when both webhook and refresh see an event', async () => {
  fake.addIssue('o/api', { number: 9 })
  await sync.syncItem('o/api', 9)
  await sync.refreshAll()
  expect(feed().filter(e => e.number === 9)).toHaveLength(1)
})
it('removes an item that is gone', async () => {
  fake.addIssue('o/api', { number: 9 })
  await sync.syncItem('o/api', 9)
  fake.repos.get('o/api')!.items.delete(9)
  await sync.syncItem('o/api', 9)
  expect(repo('o/api').issues).toEqual([])
})
it('keeps updating other repos when one is gone', async () => {
  await sync.setRepos(['o/old', 'o/api'])
  fake.addIssue('o/api', { number: 9 })
  await sync.refreshAll()
  expect(repo('o/old').error).toMatch(/not found/i)
  expect(repo('o/api').issues).toHaveLength(1)
  expect(health().state).toBe('live')
})
it.each(['auth', 'network', 'rate_limit'] as const)('reports a global %s error and recovers', async kind => {
  fake.failNext(kind)
  await sync.refreshAll()
  expect(health()).toMatchObject({ state: 'disconnected', reason: expect.any(String) })
  await sync.refreshAll()
  expect(health()).toMatchObject({ state: 'live', reason: null })
})
it('keeps refreshing other repos when one keeps failing, and says so on its card', async () => {
  const names = ['o/bad', 'o/r2', 'o/r3', 'o/r4', 'o/r5', 'o/r6', 'o/r7']
  for (const n of names.slice(1)) fake.addRepo(n)
  fake.addRepo('o/bad')
  fake.failNext('network', 'x', 'RepoBoard')
  await sync.setRepos(names)
  expect(repo('o/bad')).toMatchObject({ loaded: false, error: expect.stringMatching(/unavailable/) })
  expect(names.slice(1).every(n => repo(n).loaded)).toBe(true)
  expect(health().state).toBe('live')
})
it('stays disconnected after a failed refresh, even if one item then loads', async () => {
  fake.addIssue('o/api', { number: 9 })
  fake.failNext('auth')
  await sync.refreshAll()
  await sync.syncItem('o/api', 9)
  expect(health().state).toBe('disconnected')
  await sync.refreshAll()
  expect(health().state).toBe('live')
})
it('reports a failure even when it joined a load already under way', async () => {
  fake.failNext('auth', 'Bad token', 'RepoBoard')
  await Promise.all([sync.refreshRepo('o/api'), sync.refreshAll()])
  // The joined run failed first and then succeeded in its follow-up.
  expect(health().state).toBe('live')
  fake.failNext('auth', 'Bad token', 'RepoBoard')
  fake.failNext('auth', 'Bad token', 'RepoBoard')
  await Promise.all([sync.refreshRepo('o/api'), sync.refreshAll()])
  expect(health().state).toBe('disconnected')
})
it('checks the token even when no repos are selected', async () => {
  const empty = createBoard()
  const tracker = createTracker({ db, onChange: empty.setUnread })
  const other = createSync({ gh: createGitHub({ token: 't', apiUrl: fake.url }), board: empty, tracker })
  expect(empty.snapshot().health.state).toBe('connecting')
  fake.failNext('auth')
  await other.setRepos([])
  expect(empty.snapshot().health.state).toBe('disconnected')
  await other.refreshAll()
  expect(empty.snapshot().health.state).toBe('live')
})
it('goes quiet after a missed event, then live on the next webhook', async () => {
  sync.noteWebhook('o/api')
  vi.setSystemTime(Date.now() + 20_000)
  fake.addIssue('o/api', { number: 10 })
  await sync.refreshAll()
  expect(health().state).toBe('live')
  await vi.advanceTimersByTimeAsync(15_000)
  expect(health()).toMatchObject({ state: 'quiet', reason: 'Webhooks quiet, refreshing every 60s' })
  sync.noteWebhook('o/api')
  expect(health()).toMatchObject({ state: 'live', reason: null })
})
it('stays live when a late webhook arrives in time', async () => {
  sync.noteWebhook('o/api')
  vi.setSystemTime(Date.now() + 20_000)
  fake.addIssue('o/api', { number: 10 })
  await sync.refreshAll()
  await vi.advanceTimersByTimeAsync(10_000)
  sync.noteWebhook('o/api')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(health().state).toBe('live')
})
it('stays live when the webhook beat the refresh', async () => {
  sync.noteWebhook('o/api')
  vi.setSystemTime(Date.now() + 20_000)
  fake.addIssue('o/api', { number: 10 })
  sync.noteWebhook('o/api')
  await sync.refreshAll()
  await vi.advanceTimersByTimeAsync(15_000)
  expect(health().state).toBe('live')
})
it('never goes quiet for a repo that has sent no webhook', async () => {
  fake.addIssue('o/api', { number: 10 })
  await sync.refreshAll()
  await vi.advanceTimersByTimeAsync(15_000)
  expect(health().state).toBe('live')
})
it('collapses a burst for one item into two queries', async () => {
  fake.addIssue('o/api', { number: 9 })
  await Promise.all(Array.from({ length: 10 }, () => sync.syncItem('o/api', 9)))
  expect(requests('Item')).toBe(2)
})
it('does not add old events when an old issue changes', async () => {
  fake.addIssue('o/api', { number: 1, createdAt: later(-48 * HOUR), updatedAt: later(0) })
  await sync.syncItem('o/api', 1)
  expect(repo('o/api').issues).toHaveLength(1)
  expect(feed()).toEqual([])
})
it('does not bring back a repo removed mid-refresh', async () => {
  const held = fake.hold('RepoBoard')
  const running = sync.refreshAll()
  await held.reached
  await sync.setRepos([])
  held.release()
  await running
  expect(board.snapshot().repos).toEqual([])
})
it('keeps an item update that lands during a refresh', async () => {
  fake.addIssue('o/api', { number: 9 })
  await sync.refreshAll()
  const held = fake.hold('RepoBoard')
  const running = sync.refreshAll()
  await held.reached // the refresh now holds the old title
  fake.repos.get('o/api')!.items.get(9)!.title = 'Renamed'
  await sync.syncItem('o/api', 9)
  held.release()
  await running
  expect(repo('o/api').issues[0]!.title).toBe('Renamed')
})
it('refreshes on its own after start, and not after stop', async () => {
  sync.start()
  await vi.advanceTimersByTimeAsync(59_000)
  expect(requests('RepoBoard')).toBe(0)
  await vi.advanceTimersByTimeAsync(1_000)
  await vi.waitFor(() => expect(requests('RepoBoard')).toBe(1))
  sync.stop()
  await vi.advanceTimersByTimeAsync(HOUR)
  expect(requests('RepoBoard')).toBe(1)
})
it('sends nothing for items while rate limited', async () => {
  fake.failNext('rate_limit')
  await sync.refreshAll()
  fake.requests.length = 0
  await sync.syncItem('o/api', 9)
  expect(fake.requests).toEqual([])
})

it('flags a comment found by a refresh', async () => {
  fake.addIssue('o/api', { number: 7 })
  await sync.refreshAll()
  await sync.syncItem('o/api', 7)
  comment(7)
  await sync.refreshAll()
  expect(unread()).toMatchObject([{ number: 7, created: true, comments: 1 }])
})
it('flags a comment announced by a webhook', async () => {
  fake.addIssue('o/api', { number: 7, createdAt: later(-HOUR) })
  await sync.refreshAll()
  comment(7)
  await sync.syncItem('o/api', 7)
  expect(unread()).toMatchObject([{ number: 7, comments: 1 }])
})
it('stays quiet when a webhook arrives during the first load', async () => {
  const web = fake.addRepo('o/web')
  fake.addIssue('o/web', { number: 1, createdAt: later(-HOUR) })
  const held = fake.hold('RepoBoard')
  const adding = sync.setRepos(['o/api', 'o/web'])
  await held.reached
  await sync.syncItem('o/web', 1)
  held.release()
  await adding
  expect(board.snapshot().unread['o/web'] ?? []).toEqual([])
  expect(web.items.size).toBe(1)
})
it('learns that a missing item was merged', async () => {
  const pr = fake.addPr('o/api', { number: 7, createdAt: later(-HOUR) })
  await sync.setRepos([])
  db.exec('DELETE FROM entity')
  await sync.setRepos(['o/api'])
  pr.state = 'MERGED'
  await sync.refreshAll()
  expect(unread()).toMatchObject([{ number: 7, status: { from: 'ready', to: 'merged' } }])
  fake.requests.length = 0
  await sync.refreshAll()
  expect(requests('Item')).toBe(0)
})
it('forgets an item GitHub no longer has', async () => {
  fake.addIssue('o/api', { number: 7 })
  await sync.refreshAll()
  expect(unread()).toHaveLength(1)
  fake.repos.get('o/api')!.items.delete(7)
  await sync.refreshAll()
  expect(unread()).toEqual([])
})
it('flags what changed while the server was off, once', async () => {
  const pr = fake.addPr('o/api', { number: 7, createdAt: later(-HOUR), statusCheckRollup: { state: 'FAILURE' } })
  await sync.refreshAll()
  await sync.syncItem('o/api', 7)
  const before = unread()
  sync.stop()
  pr.statusCheckRollup = null
  comment(7)
  start()
  await sync.setRepos(['o/api'])
  const after = unread()
  expect(after).toMatchObject([{ number: 7, comments: 1, status: { to: 'ready' } }])
  expect(after).not.toEqual(before)
  await sync.refreshAll()
  expect(unread()).toEqual(after)
})
it('still loads the board when the database fails', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  db.close()
  fake.addIssue('o/api', { number: 7 })
  await sync.refreshAll()
  await sync.syncItem('o/api', 7)
  expect(repo('o/api')).toMatchObject({ error: null, issues: [{ number: 7 }] })
  expect(health().state).toBe('live')
  warn.mockRestore()
})

it('keeps repos of the same name under different owners apart', async () => {
  fake.addRepo('me/api')
  fake.addIssue('o/api', { number: 7, title: 'Theirs' })
  fake.addIssue('me/api', { number: 7, title: 'Mine', id: 'ISSUE_me_7' })
  await sync.setRepos(['o/api', 'me/api'])
  await sync.refreshAll()
  expect(repo('o/api').issues).toMatchObject([{ repo: 'o/api', title: 'Theirs' }])
  expect(repo('me/api').issues).toMatchObject([{ repo: 'me/api', title: 'Mine' }])
  expect(feed().map(e => e.repo).sort()).toEqual(['me/api', 'o/api'])
  fake.repos.get('me/api')!.items.get(7)!.comments.nodes.push({ author: { login: 'sam' }, createdAt: later(0), body: 'Hi' })
  await sync.syncItem('me/api', 7)
  expect(board.snapshot().unread['me/api']).toMatchObject([{ number: 7, comments: 1 }])
  expect(unread()).toMatchObject([{ number: 7, comments: 0 }])
  await sync.setRepos(['o/api'])
  expect(board.snapshot().repos.map(r => r.name)).toEqual(['o/api'])
  expect(feed().map(e => e.repo)).toEqual(['o/api'])
})
