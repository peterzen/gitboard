import { beforeEach, expect, it, vi } from 'vitest'
import { makeEvent, makeIssue, makePr, makeUnread } from '../../test/items.ts'
import { type Board, createBoard } from './board.ts'

const pr = makePr()
const issue = makeIssue()
const events = (n: number) =>
  Array.from({ length: n }, (_, i) => makeEvent({ number: i, at: new Date(1e12 + i * 1000).toISOString() }))

let board: Board
const fn = vi.fn()
const repo = (name: string) => board.snapshot().repos.find(r => r.name === name)
beforeEach(() => {
  board = createBoard()
  board.setRepo('o/api', [pr], [issue])
  fn.mockClear()
  board.subscribe(fn)
})

it('adds an event once', () => {
  const e = makeEvent()
  expect(board.addEvents([e])).toEqual([e])
  expect(board.addEvents([e])).toEqual([])
  expect(fn.mock.calls).toEqual([[{ type: 'feed', events: [e] }]])
})
it('keeps the feed newest first and capped at 500', () => {
  board.addEvents(events(600))
  const { feed } = board.snapshot()
  expect(feed).toHaveLength(500)
  expect(feed[0]!.number).toBe(599)
  expect(feed[499]!.number).toBe(100)
})
it('does not re-add a line that fell off a full feed', () => {
  board.addEvents(events(600))
  fn.mockClear()
  expect(board.addEvents([events(1)[0]!])).toEqual([])
  expect(fn).not.toHaveBeenCalled()
})
it('replaces an open item', () => {
  board.upsertItem({ ...issue, title: 'New title' })
  expect(repo('o/api')!.issues.map(i => i.title)).toEqual(['New title'])
})
it('drops an item once it closes', () => {
  board.upsertItem({ ...issue, state: 'CLOSED' })
  expect(repo('o/api')!.issues).toEqual([])
  board.upsertItem({ ...pr, state: 'MERGED' })
  expect(repo('o/api')!.prs).toEqual([])
})
it('lists the most recently updated items first', () => {
  board.upsertItem(makePr({ number: 500, updatedAt: '2026-12-28T11:00:00Z' }))
  expect(repo('o/api')!.prs.map(p => p.number)).toEqual([500, 412])
})
it('ignores items for a repo that is not on the board', () => {
  board.upsertItem(makeIssue({ repo: 'o/web' }))
  expect(repo('o/web')).toBeUndefined()
})
it('keeps items when a repo errors, and clears the error on the next load', () => {
  board.setRepoError('o/api', 'Not found')
  expect(repo('o/api')).toMatchObject({ error: 'Not found', issues: [issue] })
  board.setRepo('o/api', [pr], [issue])
  expect(repo('o/api')!.error).toBeNull()
})
it('shows a repo that has never loaded', () => {
  board.setRepoError('o/old', 'Not found')
  expect(repo('o/old')).toEqual({ name: 'o/old', prs: [], issues: [], error: 'Not found', loaded: false })
})
it('shows an added repo as loading, and leaves a known one alone', () => {
  board.addRepo('o/web')
  expect(repo('o/web')!.loaded).toBe(false)
  board.addRepo('o/api')
  expect(repo('o/api')).toMatchObject({ loaded: true, issues: [issue] })
})
it('publishes nothing when nothing changed', () => {
  board.setRepo('o/api', [pr], [issue])
  board.upsertItem(issue)
  board.setHealth({ state: 'connecting' })
  expect(fn).not.toHaveBeenCalled()
})
it('publishes a snapshot when a repo is removed, without its feed lines', () => {
  board.addEvents([makeEvent(), makeEvent({ repo: 'o/web' })])
  board.removeRepo('o/api')
  expect(fn).toHaveBeenLastCalledWith({ type: 'snapshot', snapshot: board.snapshot() })
  expect(board.snapshot()).toMatchObject({ repos: [], feed: [{ repo: 'o/web' }] })
})
it('finds a PR by its head commit', () => {
  expect(board.findPrByHead('o/api', 'abc')).toBe(412)
  expect(board.findPrByHead('o/api', 'zzz')).toBeNull()
})
it('stops publishing after unsubscribe', () => {
  const other = vi.fn()
  board.subscribe(other)()
  board.removeItem('o/api', 88)
  expect(other).not.toHaveBeenCalled()
  expect(fn).toHaveBeenCalledTimes(1)
})
it('publishes flags once per change, and drops them with the repo', () => {
  const items = [makeUnread({ comments: 1 })]
  board.setUnread('o/api', items)
  board.setUnread('o/api', structuredClone(items))
  board.setUnread('o/web', items) // not on the board
  expect(fn.mock.calls).toEqual([[{ type: 'unread', repo: 'o/api', items }]])
  expect(board.snapshot().unread).toEqual({ 'o/api': items })
  board.removeRepo('o/api')
  expect(board.snapshot().unread).toEqual({})
})
it("doesn't announce that a repo without flags has none", () => {
  board.setUnread('o/api', [])
  expect(fn).not.toHaveBeenCalled()
})
