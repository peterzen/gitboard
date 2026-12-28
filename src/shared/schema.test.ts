import { expect, it } from 'vitest'
import { ServerMessage } from './schema.ts'

it('parses a snapshot message', () => {
  const m = {
    type: 'snapshot',
    snapshot: {
      org: 'o',
      repos: [],
      feed: [],
      unread: {},
      health: { state: 'live', reason: null, lastContactAt: null, quota: null },
    },
  }
  expect(ServerMessage.parse(m)).toEqual(m)
})

it('rejects an unknown message type', () => {
  expect(ServerMessage.safeParse({ type: 'nope' }).success).toBe(false)
})
