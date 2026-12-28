import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeEvent, makeIssue, makeUnread } from '../../test/items.ts'
import type { Health, RepoState, ServerMessage, Snapshot } from '../shared/schema.ts'
import { type BoardConnection, connectBoard } from './useBoard.ts'

class FakeSource {
  onmessage: ((e: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  closed = false
  constructor(readonly url: string) {
    sources.push(this)
  }
  close() {
    this.closed = true
  }
  send(m: ServerMessage | string) {
    this.onmessage?.({ data: typeof m === 'string' ? m : JSON.stringify(m) })
  }
}
let sources: FakeSource[]
let board: BoardConnection

const live: Health = { state: 'live', reason: null, lastContactAt: null, quota: null }
const api: RepoState = { name: 'api', prs: [], issues: [], error: null, loaded: true }
const snapshot = (o: Partial<Snapshot> = {}): ServerMessage => ({
  type: 'snapshot',
  snapshot: { org: 'o', repos: [api], feed: [], unread: {}, health: live, ...o },
})

beforeEach(() => {
  vi.useFakeTimers()
  sources = []
  board = connectBoard(url => new FakeSource(url) as unknown as EventSource)
})
afterEach(() => {
  board.disconnect()
  vi.useRealTimers()
})

it('applies snapshot, repo and feed messages', () => {
  expect(board.loaded.value).toBe(false)
  sources[0]!.send(snapshot({ feed: [makeEvent({ number: 1 })] }))
  sources[0]!.send({ type: 'repo', repo: { ...api, issues: [makeIssue()] } })
  sources[0]!.send({ type: 'repo', repo: { ...api, name: 'web' } })
  sources[0]!.send({ type: 'feed', events: [makeEvent({ number: 9, at: '2026-12-28T12:00:00Z' })] })
  expect(board.loaded.value).toBe(true)
  expect(board.org.value).toBe('o')
  expect(board.repos.value.map(r => [r.name, r.issues.length])).toEqual([
    ['api', 1],
    ['web', 0],
  ])
  expect(board.feed.value.map(e => e.number)).toEqual([9, 1])
})
it("replaces one repo's flags", () => {
  const flags = [makeUnread({ comments: 1 })]
  sources[0]!.send(snapshot({ unread: { api: flags, web: flags } }))
  expect(board.unread.value).toEqual({ api: flags, web: flags })
  sources[0]!.send({ type: 'unread', repo: 'api', items: [] })
  expect(board.unread.value).toEqual({ api: [], web: flags })
})
it('orders late events by time and caps the feed at 500', () => {
  const old = Array.from({ length: 500 }, (_, i) => makeEvent({ number: i, at: new Date(1e12 + i * 1000).toISOString() }))
  sources[0]!.send(snapshot({ feed: old.toReversed() }))
  sources[0]!.send({ type: 'feed', events: [makeEvent({ number: 900, at: new Date(1e12 + 250_500).toISOString() })] })
  expect(board.feed.value).toHaveLength(500)
  expect(board.feed.value[0]!.number).toBe(499)
  expect(board.feed.value.findIndex(e => e.number === 900)).toBe(249)
})
it('replaces everything on reconnect', () => {
  sources[0]!.send(snapshot({ feed: [makeEvent()] }))
  sources[0]!.send(snapshot({ repos: [] }))
  expect(board.feed.value).toEqual([])
  expect(board.repos.value).toEqual([])
})
it('ignores a malformed message', () => {
  sources[0]!.send(snapshot())
  sources[0]!.send('{oops')
  sources[0]!.send('{"type":"nope"}')
  expect(board.repos.value).toEqual([api])
})
it('says disconnected after 40 s of silence, and live again on contact', () => {
  sources[0]!.send(snapshot())
  vi.advanceTimersByTime(39_000)
  expect(board.health.value.state).toBe('live')
  vi.advanceTimersByTime(1_000)
  expect(board.health.value).toMatchObject({ state: 'disconnected', reason: "Can't reach the gitboard server" })
  vi.advanceTimersByTime(1_000)
  sources[1]!.send(snapshot())
  expect(board.health.value.state).toBe('live')
})
it('opens a new stream after an error, waiting longer each time', () => {
  sources[0]!.onerror!()
  expect(board.health.value.state).toBe('disconnected')
  expect(sources[0]!.closed).toBe(true)
  vi.advanceTimersByTime(1_000)
  expect(sources).toHaveLength(2)
  sources[1]!.onerror!()
  vi.advanceTimersByTime(1_000)
  expect(sources).toHaveLength(2)
  vi.advanceTimersByTime(1_000)
  expect(sources).toHaveLength(3)
  for (let i = 2; i < 10; i++) {
    sources[i]!.onerror!()
    vi.advanceTimersByTime(30_000)
    expect(sources).toHaveLength(i + 2)
  }
})
it('keeps the age of the data when the server is lost', () => {
  sources[0]!.send(snapshot({ health: { ...live, lastContactAt: '2026-12-28T10:00:00Z' } }))
  sources[0]!.onerror!()
  expect(board.health.value.lastContactAt).toBe('2026-12-28T10:00:00Z')
})
