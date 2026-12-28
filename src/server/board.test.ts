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
  board = createBoard('o')
  board.setRepo('api', [pr], [issue])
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
  expect(repo('api')!.issues.map(i => i.title)).toEqual(['New title'])
})
it('drops an item once it closes', () => {
  board.upsertItem({ ...issue, state: 'CLOSED' })
  expect(repo('api')!.issues).toEqual([])
  board.upsertItem({ ...pr, state: 'MERGED' })
  expect(repo('api')!.prs).toEqual([])
})
it('lists the most recently updated items first', () => {
  board.upsertItem(makePr({ number: 500, updatedAt: '2026-12-28T11:00:00Z' }))
  expect(repo('api')!.prs.map(p => p.number)).toEqual([500, 412])
})
it('ignores items for a repo that is not on the board', () => {
  board.upsertItem(makeIssue({ repo: 'web' }))
  expect(repo('web')).toBeUndefined()
})
it('keeps items when a repo errors, and clears the error on the next load', () => {
  board.setRepoError('api', 'Not found')
  expect(repo('api')).toMatchObject({ error: 'Not found', issues: [issue] })
  board.setRepo('api', [pr], [issue])
  expect(repo('api')!.error).toBeNull()
})
it('shows a repo that has never loaded', () => {
  board.setRepoError('old', 'Not found')
  expect(repo('old')).toEqual({ name: 'old', prs: [], issues: [], error: 'Not found', loaded: false })
})
it('shows an added repo as loading, and leaves a known one alone', () => {
  board.addRepo('web')
  expect(repo('web')!.loaded).toBe(false)
  board.addRepo('api')
  expect(repo('api')).toMatchObject({ loaded: true, issues: [issue] })
})
it('publishes nothing when nothing changed', () => {
  board.setRepo('api', [pr], [issue])
  board.upsertItem(issue)
  board.setHealth({ state: 'connecting' })
  expect(fn).not.toHaveBeenCalled()
})
it('publishes a snapshot when a repo is removed, without its feed lines', () => {
  board.addEvents([makeEvent(), makeEvent({ repo: 'web' })])
  board.removeRepo('api')
  expect(fn).toHaveBeenLastCalledWith({ type: 'snapshot', snapshot: board.snapshot() })
  expect(board.snapshot()).toMatchObject({ repos: [], feed: [{ repo: 'web' }] })
})
it('finds a PR by its head commit', () => {
  expect(board.findPrByHead('api', 'abc')).toBe(412)
  expect(board.findPrByHead('api', 'zzz')).toBeNull()
})
it('stops publishing after unsubscribe', () => {
  const other = vi.fn()
  board.subscribe(other)()
  board.removeItem('api', 88)
  expect(other).not.toHaveBeenCalled()
  expect(fn).toHaveBeenCalledTimes(1)
})
it('publishes flags once per change, and drops them with the repo', () => {
  const items = [makeUnread({ comments: 1 })]
  board.setUnread('api', items)
  board.setUnread('api', structuredClone(items))
  board.setUnread('web', items) // not on the board
  expect(fn.mock.calls).toEqual([[{ type: 'unread', repo: 'api', items }]])
  expect(board.snapshot().unread).toEqual({ api: items })
  board.removeRepo('api')
  expect(board.snapshot().unread).toEqual({})
})
it("doesn't announce that a repo without flags has none", () => {
  board.setUnread('api', [])
  expect(fn).not.toHaveBeenCalled()
})
