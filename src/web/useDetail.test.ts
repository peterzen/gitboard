// @vitest-environment jsdom
import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { type EffectScope, effectScope, ref } from 'vue'
import { makeIssue, makeIssueDetail, makePrDetail } from '../../test/items.ts'
import type { RepoState } from '../shared/schema.ts'
import { api, ApiFailure } from './api.ts'

const repos = ref<RepoState[]>([])
vi.mock('./useBoard.ts', () => ({ useBoard: () => ({ repos }) }))
const { useDetail } = await import('./useDetail.ts')

const board = (issues = [makeIssue()]) => {
  repos.value = [{ name: 'api', prs: [], issues, error: null, loaded: true }]
}
let scope: EffectScope
const use = (kind: 'pr' | 'issue' = 'issue') => scope.run(() => useDetail('api', kind === 'pr' ? 412 : 88, kind))!

beforeEach(() => {
  vi.useFakeTimers()
  scope = effectScope()
  board()
})
afterEach(() => {
  scope.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('loads the detail, and again when the board changes or drops the item', async () => {
  const load = vi.spyOn(api, 'detail').mockResolvedValue(makeIssueDetail())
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
  let slow!: (d: ReturnType<typeof makeIssueDetail>) => void
  vi.spyOn(api, 'detail')
    .mockReturnValueOnce(new Promise(r => (slow = r)))
    .mockResolvedValueOnce(makeIssueDetail({ title: 'New' }))
  const { detail } = use()
  board([makeIssue({ title: 'New' })])
  await flushPromises()
  slow(makeIssueDetail({ title: 'Old' }))
  await flushPromises()
  expect(detail.value?.title).toBe('New')
})
it('keeps asking while GitHub works out if a PR can merge', async () => {
  const load = vi
    .spyOn(api, 'detail')
    .mockResolvedValueOnce(makePrDetail({ mergeState: 'UNKNOWN' }))
    .mockResolvedValue(makePrDetail())
  use('pr')
  await vi.advanceTimersByTimeAsync(3_000)
  expect(load).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(load).toHaveBeenCalledTimes(2)
})
it('stops asking after 10 more tries, and when closed', async () => {
  const load = vi.spyOn(api, 'detail').mockResolvedValue(makePrDetail({ mergeState: 'UNKNOWN' }))
  use('pr')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(load).toHaveBeenCalledTimes(11)
  scope.stop()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(load).toHaveBeenCalledTimes(11)
})
it('runs one action at a time and shows its result', async () => {
  const load = vi.spyOn(api, 'detail').mockResolvedValueOnce(makeIssueDetail())
  const { detail, pending, run } = use()
  await flushPromises()
  let finish!: (d: ReturnType<typeof makeIssueDetail>) => void
  const first = run('close', () => new Promise(r => (finish = r)))
  expect(pending.value).toBe('close')
  const second = vi.fn()
  expect(await run('close', second)).toBe(false)
  expect(second).not.toHaveBeenCalled()
  load.mockReturnValue(new Promise(() => {}))
  finish(makeIssueDetail({ state: 'CLOSED' }))
  expect(await first).toBe(true)
  expect(pending.value).toBeNull()
  expect(detail.value?.state).toBe('CLOSED')
})
it('keeps checking mergeability after an action such as reopening', async () => {
  vi.spyOn(api, 'detail')
    .mockResolvedValueOnce(makePrDetail({ state: 'CLOSED' }))
    .mockResolvedValueOnce(makePrDetail({ mergeState: 'UNKNOWN' }))
    .mockResolvedValue(makePrDetail())
  const { detail, run } = use('pr')
  await flushPromises()
  await run('reopen', async () => makePrDetail({ mergeState: 'UNKNOWN' }))
  await vi.advanceTimersByTimeAsync(3_000)
  expect(detail.value).toMatchObject({ mergeState: 'CLEAN' })
})
it('reports a failed action, reloads, and clears the error on the next try', async () => {
  const load = vi.spyOn(api, 'detail').mockResolvedValue(makeIssueDetail())
  const { detail, error, run } = use()
  await flushPromises()
  const failure = new ApiFailure({ code: 'rejected', message: 'Label does not exist' })
  expect(await run('labels', () => Promise.reject(failure))).toBe(false)
  await flushPromises()
  expect(error.value).toBe(failure)
  expect(detail.value?.state).toBe('OPEN')
  expect(load).toHaveBeenCalledTimes(2)
  await run('labels', async () => makeIssueDetail())
  expect(error.value).toBeNull()
})
it('reports a failed load', async () => {
  vi.spyOn(api, 'detail').mockRejectedValue(new ApiFailure({ code: 'not_found', message: 'Not found' }))
  const { detail, loadError } = use()
  await flushPromises()
  expect(detail.value).toBeNull()
  expect(loadError.value).toBe('Not found')
})
