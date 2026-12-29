// @vitest-environment jsdom
import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, type MockInstance, vi } from 'vitest'
import { type EffectScope, effectScope, ref } from 'vue'
import { makeIssue, makeIssueDetail, makePrDetail, makeReply, makeUnread } from '../../test/items.ts'
import type { IssueDetail, PrDetail, RepoState } from '../shared/schema.ts'
import { api, ApiFailure } from './api.ts'
import type { UnreadByRepo } from './unread.ts'

const repos = ref<RepoState[]>([])
const unread = ref<UnreadByRepo>({})
vi.mock('./useBoard.ts', () => ({ useBoard: () => ({ repos, unread }) }))
const { useDetail } = await import('./useDetail.ts')

const issueReply = (o: Partial<IssueDetail> = {}, activityId = 0) => makeReply(makeIssueDetail(o), activityId)
const prReply = (o: Partial<PrDetail> = {}, activityId = 0) => makeReply(makePrDetail(o), activityId)
let viewed: MockInstance<typeof api.viewed>
const board = (issues = [makeIssue()]) => {
  repos.value = [{ name: 'o/api', prs: [], issues, error: null, loaded: true }]
}
let scope: EffectScope
const use = (kind: 'pr' | 'issue' = 'issue') => scope.run(() => useDetail('o/api', kind === 'pr' ? 412 : 88, kind))!

beforeEach(() => {
  vi.useFakeTimers()
  scope = effectScope()
  unread.value = {}
  viewed = vi.spyOn(api, 'viewed').mockResolvedValue()
  board()
})
afterEach(() => {
  scope.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('loads the detail, and again when the board changes or drops the item', async () => {
  const load = vi.spyOn(api, 'detail').mockResolvedValue(issueReply())
  const { detail } = use()
  await flushPromises()
  expect(detail.value?.number).toBe(88)
  board([makeIssue()]) // same content
  await flushPromises()
  expect(load).toHaveBeenCalledTimes(1)
  board([makeIssue({ title: 'New' })])
  await flushPromises()
  expect(load).toHaveBeenCalledTimes(2)
  board([])
  await flushPromises()
  expect(load).toHaveBeenCalledTimes(3)
})
it('ignores a slow, older answer', async () => {
  let slow!: (d: ReturnType<typeof issueReply>) => void
  vi.spyOn(api, 'detail')
    .mockReturnValueOnce(new Promise(r => (slow = r)))
    .mockResolvedValueOnce(issueReply({ title: 'New' }))
  const { detail } = use()
  board([makeIssue({ title: 'New' })])
  await flushPromises()
  slow(issueReply({ title: 'Old' }))
  await flushPromises()
  expect(detail.value?.title).toBe('New')
})
it('keeps asking while GitHub works out if a PR can merge', async () => {
  const load = vi
    .spyOn(api, 'detail')
    .mockResolvedValueOnce(prReply({ mergeState: 'UNKNOWN' }))
    .mockResolvedValue(prReply())
  use('pr')
  await vi.advanceTimersByTimeAsync(3_000)
  expect(load).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(load).toHaveBeenCalledTimes(2)
})
it('stops asking after 10 more tries, and when closed', async () => {
  const load = vi.spyOn(api, 'detail').mockResolvedValue(prReply({ mergeState: 'UNKNOWN' }))
  use('pr')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(load).toHaveBeenCalledTimes(11)
  scope.stop()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(load).toHaveBeenCalledTimes(11)
})
it('runs one action at a time and shows its result', async () => {
  const load = vi.spyOn(api, 'detail').mockResolvedValueOnce(issueReply())
  const { detail, pending, run } = use()
  await flushPromises()
  let finish!: (d: ReturnType<typeof issueReply>) => void
  const first = run('close', () => new Promise(r => (finish = r)))
  expect(pending.value).toBe('close')
  const second = vi.fn()
  expect(await run('close', second)).toBe(false)
  expect(second).not.toHaveBeenCalled()
  load.mockReturnValue(new Promise(() => {}))
  finish(issueReply({ state: 'CLOSED' }))
  expect(await first).toBe(true)
  expect(pending.value).toBeNull()
  expect(detail.value?.state).toBe('CLOSED')
})
it('keeps checking mergeability after an action such as reopening', async () => {
  vi.spyOn(api, 'detail')
    .mockResolvedValueOnce(prReply({ state: 'CLOSED' }))
    .mockResolvedValueOnce(prReply({ mergeState: 'UNKNOWN' }))
    .mockResolvedValue(prReply())
  const { detail, run } = use('pr')
  await flushPromises()
  await run('reopen', async () => prReply({ mergeState: 'UNKNOWN' }))
  await vi.advanceTimersByTimeAsync(3_000)
  expect(detail.value).toMatchObject({ mergeState: 'CLEAN' })
})
it('reports a failed action, reloads, and clears the error on the next try', async () => {
  const load = vi.spyOn(api, 'detail').mockResolvedValue(issueReply())
  const { detail, error, run } = use()
  await flushPromises()
  const failure = new ApiFailure({ code: 'rejected', message: 'Label does not exist' })
  expect(await run('labels', () => Promise.reject(failure))).toBe(false)
  await flushPromises()
  expect(error.value).toBe(failure)
  expect(detail.value?.state).toBe('OPEN')
  expect(load).toHaveBeenCalledTimes(2)
  await run('labels', async () => issueReply())
  expect(error.value).toBeNull()
})
it('reports a failed load', async () => {
  vi.spyOn(api, 'detail').mockRejectedValue(new ApiFailure({ code: 'not_found', message: 'Not found' }))
  const { detail, loadError } = use()
  await flushPromises()
  expect(detail.value).toBeNull()
  expect(loadError.value).toBe('Not found')
})

const visibility = (state: DocumentVisibilityState) => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
  document.dispatchEvent(new Event('visibilitychange'))
}
it('reports the first view, then only new activity', async () => {
  vi.spyOn(api, 'detail')
    .mockResolvedValueOnce(issueReply({}, 5))
    .mockResolvedValueOnce(issueReply({}, 5))
    .mockResolvedValueOnce(issueReply({}, 6))
  const { reload } = use()
  await flushPromises()
  await reload()
  await reload()
  expect(viewed.mock.calls).toEqual([
    ['o/api', 88, 5],
    ['o/api', 88, 6],
  ])
})
it('waits until the tab is visible, unless closed by then', async () => {
  vi.spyOn(api, 'detail').mockResolvedValue(issueReply({}, 5))
  visibility('hidden')
  use()
  await flushPromises()
  expect(viewed).not.toHaveBeenCalled()
  visibility('visible')
  visibility('visible')
  expect(viewed).toHaveBeenCalledTimes(1)
  visibility('hidden')
  use()
  await flushPromises()
  scope.stop()
  visibility('visible')
  expect(viewed).toHaveBeenCalledTimes(1)
})
it('reloads an open item when newer activity arrives', async () => {
  const load = vi.spyOn(api, 'detail').mockResolvedValue(issueReply({}, 5))
  use()
  await flushPromises()
  unread.value = { 'o/api': [makeUnread({ activityId: 5 })] } // already shown
  await flushPromises()
  expect(load).toHaveBeenCalledTimes(1)
  unread.value = { 'o/api': [makeUnread({ activityId: 6 })] }
  await flushPromises()
  expect(load).toHaveBeenCalledTimes(2)
})
it('tries again after a failed report', async () => {
  vi.spyOn(api, 'detail').mockImplementation(async () => issueReply({}, 5))
  viewed.mockRejectedValueOnce(new ApiFailure({ code: 'unavailable', message: 'Gone' }))
  const { reload, loadError } = use()
  await flushPromises()
  expect(loadError.value).toBeNull()
  await reload()
  expect(viewed).toHaveBeenCalledTimes(2)
})
it('loads again when newer activity arrived during a load, but only once for each', async () => {
  let finish!: (d: ReturnType<typeof issueReply>) => void
  const load = vi
    .spyOn(api, 'detail')
    .mockReturnValueOnce(new Promise(r => (finish = r)))
    .mockImplementation(async () => issueReply({}, 5))
  use()
  unread.value = { 'o/api': [makeUnread({ activityId: 6 })] }
  await flushPromises()
  expect(load).toHaveBeenCalledTimes(1)
  finish(issueReply({}, 5))
  await flushPromises()
  // The server still answers 5, such as when its database fails.
  expect(load).toHaveBeenCalledTimes(2)
})
