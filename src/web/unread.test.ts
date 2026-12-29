import { expect, it } from 'vitest'
import { makeUnread } from '../../test/items.ts'
import type { Unread } from '../shared/schema.ts'
import { findUnread, unreadText } from './unread.ts'

it.each<[Partial<Unread>, string]>([
  [{ created: true }, 'New'],
  [{ created: true, comments: 1 }, 'New, 1 new comment'],
  [{ comments: 2, status: { from: 'failing', to: 'ready' } }, '2 new comments, failing → ready'],
  [{ reviews: 1, labels: true }, '1 new review, labels changed'],
  [{ status: { from: 'review_needed', to: 'changes_requested' } }, 'review needed → changes requested'],
])('describes %j', (o, text) => expect(unreadText(makeUnread(o))).toBe(text))
it('finds an item by repo and number', () => {
  const flag = makeUnread({ number: 88 })
  expect(findUnread({ 'o/api': [flag] }, 'o/api', 88)).toBe(flag)
  expect(findUnread({ 'o/api': [flag] }, 'o/api', 8)).toBeUndefined()
  expect(findUnread({ 'o/api': [flag] }, 'o/web', 88)).toBeUndefined()
})
