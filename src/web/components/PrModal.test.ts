// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { makePrDetail, makeReply } from '../../../test/items.ts'
import { mountWithVuetify, settle } from '../../../test/mount.ts'
import type { Detail, PrDetail } from '../../shared/schema.ts'
import { api, ApiFailure } from '../api.ts'
import PrModal from './PrModal.vue'

beforeEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})
const run = async (_: string, work: () => Promise<Detail>) => {
  await work()
  return true
}
const props = (o: Partial<PrDetail>) => ({ detail: makePrDetail(o), pending: null, error: null, run, reload: async () => {} })
const modal = (o: Partial<PrDetail> = {}, more = {}) =>
  mountWithVuetify(PrModal, { props: { ...props(o), ...more }, attachTo: document.body })
const text = () => document.body.textContent!
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent!.trim() === label)
const click = async (label: string) => {
  button(label)!.click()
  await settle()
}
const failed = { name: 'e2e-safari', state: 'failed' as const, url: 'https://ci/1', required: true }

it('links Review changes to the changes tab, with totals', () => {
  modal()
  const link = [...document.querySelectorAll('a')].find(a => a.textContent!.includes('Review changes'))!
  expect(link.getAttribute('href')).toBe('https://github.com/o/api/pull/412/files')
  expect(link.getAttribute('target')).toBe('_blank')
  expect(text()).toMatch(/6 files\s*\+120\s*−34/)
})
it('shows branches, checks, reviews, conflicts and the linked issue', () => {
  modal({
    checkRuns: [failed, { name: 'lint', state: 'ok', url: null, required: false }],
    reviews: [{ author: 'sam', state: 'APPROVED' }],
    linkedIssues: [88],
    comments: [{ id: 'C_1', author: 'sam', at: '2026-12-28T09:30:00Z', body: '', reviewState: 'APPROVED', own: false }],
  })
  expect(text()).toMatch(/fix-auth → main/)
  expect(text()).toMatch(/1 failed, 1 ok/)
  expect(document.querySelector('a[href="https://ci/1"]')!.textContent).toContain('e2e-safari')
  expect(text()).toMatch(/1 approved/)
  expect(text()).toMatch(/Conflicts\s*none/)
  expect(text()).toMatch(/@sam approved/)
  expect(document.querySelector('a[href="#/o/api/issue/88"]')).not.toBeNull()
})
it('marks unfinished checks with a dot that names its state', () => {
  modal({ checkRuns: [failed, { name: 'build', state: 'running', url: null, required: true }] })
  expect([...document.querySelectorAll('.dot')].map(d => d.getAttribute('aria-label'))).toEqual(['failed', 'running'])
})
it('disables merge and says why', () => {
  modal({ mergeState: 'BLOCKED', checkRuns: [failed] })
  expect(button('Squash and merge')!.disabled).toBe(true)
  expect(text()).toContain('A required check failed')
})
it('updates an outdated branch, by merge unless rebase is picked', async () => {
  const update = vi.spyOn(api, 'updateBranch').mockResolvedValue(makeReply(makePrDetail()))
  modal({ mergeState: 'BEHIND' })
  expect(text()).toContain('Branch is out of date with the base branch')
  await click('Update branch')
  expect(update).toHaveBeenLastCalledWith('o/api', 412, { method: 'MERGE', headOid: makePrDetail().headOid })
  document.querySelector<HTMLElement>('[aria-label="Choose update method"]')!.click()
  await settle()
  document.querySelector<HTMLElement>('[data-choice="REBASE"]')!.click()
  await settle()
  expect(update).toHaveBeenCalledTimes(1)
  await click('Rebase branch')
  expect(update).toHaveBeenLastCalledWith('o/api', 412, { method: 'REBASE', headOid: makePrDetail().headOid })
})
it.each<[Partial<PrDetail>, string | undefined]>([
  [{}, 'success'],
  [{ mergeState: 'BEHIND' }, 'warning'],
  [{ mergeable: 'CONFLICTING' }, 'warning'],
  [{ isDraft: true }, 'warning'],
  [{ mergeState: 'UNKNOWN' }, undefined],
  [{ state: 'MERGED' }, undefined],
  [{ state: 'CLOSED' }, undefined],
])('tints the actions of %j as %s', (o, tone) => {
  modal(o)
  expect(document.querySelector<HTMLElement>('.v-card-actions')!.dataset.tone).toBe(tone)
})
it.each([
  [true, 'Ready for review', 'close', 'Close PR'],
  [false, 'Close PR', 'draft', 'Convert to draft'],
])('with draft %s, offers %s first and %s in the menu', async (isDraft, first, choice, second) => {
  const draft = vi.spyOn(api, 'draft').mockResolvedValue(makeReply(makePrDetail()))
  const close = vi.spyOn(api, 'close').mockResolvedValue(makeReply(makePrDetail()))
  const w = modal({ isDraft })
  document.querySelector<HTMLElement>('[aria-label="Choose status change"]')!.click()
  await settle()
  document.querySelector<HTMLElement>(`[data-choice="${choice}"]`)!.click()
  await settle()
  expect(draft).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
  await click(second)
  if (isDraft) expect(close).toHaveBeenCalledExactlyOnceWith('o/api', 412, { kind: 'pr' })
  else expect(draft).toHaveBeenCalledExactlyOnceWith('o/api', 412, { draft: true })
  // A new draft state starts over from its own default.
  await w.setProps({ detail: makePrDetail({ isDraft: !isDraft }) })
  expect(button(isDraft ? 'Close PR' : 'Ready for review')).toBeDefined()
  expect(button(first === 'Close PR' ? 'Convert to draft' : first)).toBeUndefined()
})
it('marks a draft ready for review', async () => {
  const draft = vi.spyOn(api, 'draft').mockResolvedValue(makeReply(makePrDetail()))
  modal({ isDraft: true })
  await click('Ready for review')
  expect(draft).toHaveBeenCalledExactlyOnceWith('o/api', 412, { draft: false })
})
it('offers no branch update when up to date', () => {
  modal()
  expect(button('Update branch')).toBeUndefined()
})
it('offers only allowed methods', async () => {
  modal({ mergeMethods: ['SQUASH', 'REBASE'] })
  document.querySelector<HTMLElement>('[aria-label="Choose merge method"]')!.click()
  await settle()
  const methods = [...document.querySelectorAll('[data-choice]')].map(m => m.textContent!.trim())
  expect(methods).toEqual(['Squash and merge', 'Rebase and merge'])
  document.querySelectorAll<HTMLElement>('[data-choice]')[1]!.click()
  await settle()
  expect(button('Rebase and merge')).toBeDefined()
})
it('shows no method menu when there is only one', () => {
  modal()
  expect(document.querySelector('[aria-label="Choose merge method"]')).toBeNull()
})
it('confirms, then merges the commit shown', async () => {
  const merge = vi.spyOn(api, 'merge').mockResolvedValue(makeReply(makePrDetail({ state: 'MERGED' })))
  modal({ commitCount: 3 })
  await click('Squash and merge')
  expect(merge).not.toHaveBeenCalled()
  expect(text()).toMatch(/Squash and merge #412 into main\?[\s\S]*abc[\s\S]*Fix auth/)
  expect(text()).not.toMatch(/delete branch/i)
  await click('Confirm merge')
  expect(merge).toHaveBeenCalledExactlyOnceWith('o/api', 412, {
    method: 'SQUASH',
    headOid: 'abc',
    baseRef: 'main',
    commitCount: 3,
  })
})
it('warns about a failing optional check but allows the merge', async () => {
  modal({ mergeState: 'UNSTABLE', checkRuns: [{ ...failed, required: false }] })
  await click('Squash and merge')
  expect(text()).toContain('An optional check failed')
  expect(button('Confirm merge')!.disabled).toBe(false)
})
it('stops when commits arrive, until refreshed', async () => {
  const w = modal()
  await click('Squash and merge')
  await w.setProps({ detail: makePrDetail({ headOid: 'def', commitCount: 3 }) })
  await settle()
  expect(text()).toContain('2 new commits since you opened this.')
  expect(button('Confirm merge')).toBeUndefined()
  await click('Refresh')
  expect(button('Confirm merge')).toBeDefined()
  expect(text()).not.toContain('new commits')
})
it('stops when commits arrived before the dialog was opened', async () => {
  const merge = vi.spyOn(api, 'merge').mockResolvedValue(makeReply(makePrDetail({ state: 'MERGED' })))
  const w = modal()
  await w.setProps({ detail: makePrDetail({ headOid: 'def', commitCount: 3 }) }) // while reviewing on GitHub
  await click('Squash and merge')
  expect(text()).toContain('2 new commits since you opened this.')
  expect(button('Confirm merge')).toBeUndefined()
  await click('Cancel')
  await click('Squash and merge')
  expect(button('Confirm merge')).toBeUndefined() // still not seen
  await click('Refresh')
  await click('Confirm merge')
  expect(merge.mock.calls[0]![2]).toMatchObject({ headOid: 'def', commitCount: 3 })
})
it('stops when the PR now targets another branch', async () => {
  const w = modal()
  await w.setProps({ detail: makePrDetail({ baseRef: 'release' }) })
  await click('Squash and merge')
  expect(text()).toContain('This PR now targets release instead of main.')
  expect(button('Confirm merge')).toBeUndefined()
})
it('stops when the branch was rewritten', async () => {
  const w = modal()
  await click('Squash and merge')
  await w.setProps({ detail: makePrDetail({ headOid: 'def' }) })
  await settle()
  expect(text()).toContain('The branch changed since you opened this.')
})
it('stops when the server reports new commits first', async () => {
  const w = modal()
  await click('Squash and merge')
  await w.setProps({ error: new ApiFailure({ code: 'head_moved', message: 'x', newCommits: 1 }) })
  await settle()
  expect(text()).toContain('1 new commit since you opened this.')
  expect(button('Confirm merge')).toBeUndefined()
})
it('blocks the confirmation if the PR stops being mergeable', async () => {
  const w = modal()
  await click('Squash and merge')
  await w.setProps({ detail: makePrDetail({ mergeable: 'CONFLICTING' }) })
  await settle()
  expect(button('Confirm merge')!.disabled).toBe(true)
  expect(text()).toContain('Conflicts with the base branch')
})
it.each([
  ['OPEN', true, false],
  ['CLOSED', false, true],
  ['MERGED', false, false],
] as const)('for %s: close %s, reopen %s', (state, close, reopen) => {
  modal({ state })
  expect(!!button('Close PR')).toBe(close)
  expect(!!button('Reopen')).toBe(reopen)
  expect(!!button('Squash and merge')).toBe(close)
})

const waiting = { mergeState: 'BLOCKED', canEnableAutoMerge: true } as const
it('offers auto-merge in place of merge while something blocks it', async () => {
  const w = modal(waiting)
  expect(button('Squash and merge')).toBeUndefined()
  expect(button('Enable auto-merge (squash)')!.disabled).toBe(false)
  await w.setProps({ detail: makePrDetail({ canEnableAutoMerge: true }) }) // no longer blocked
  expect(button('Squash and merge')).toBeDefined()
  expect(button('Enable auto-merge (squash)')).toBeUndefined()
})
it('confirms, then turns auto-merge on for the commit shown', async () => {
  const autoMerge = vi.spyOn(api, 'autoMerge').mockResolvedValue(makeReply(makePrDetail()))
  modal({ ...waiting, commitCount: 3 })
  await click('Enable auto-merge (squash)')
  expect(autoMerge).not.toHaveBeenCalled()
  expect(text()).toMatch(/Enable auto-merge \(squash\) for #412 into main\?[\s\S]*commits pushed later/)
  await click('Confirm auto-merge')
  expect(autoMerge).toHaveBeenCalledExactlyOnceWith('o/api', 412, {
    enabled: true,
    method: 'SQUASH',
    headOid: 'abc',
    baseRef: 'main',
    commitCount: 3,
  })
})
it('stops turning on auto-merge when commits arrive, or it stops being available', async () => {
  const w = modal(waiting)
  await click('Enable auto-merge (squash)')
  await w.setProps({ detail: makePrDetail() })
  await settle()
  expect(button('Confirm auto-merge')!.disabled).toBe(true)
  expect(text()).toContain("Auto-merge isn't available for this PR now")
  await w.setProps({ detail: makePrDetail({ ...waiting, headOid: 'def', commitCount: 2 }) })
  await settle()
  expect(text()).toContain('1 new commit since you opened this.')
  expect(button('Confirm auto-merge')).toBeUndefined()
})
it('says when auto-merge is on, and cancels it', async () => {
  const autoMerge = vi.spyOn(api, 'autoMerge').mockResolvedValue(makeReply(makePrDetail()))
  const on = { mergeState: 'BLOCKED', autoMerge: { method: 'SQUASH', enabledBy: 'ana' } } as const
  const w = modal({ ...on, canDisableAutoMerge: true })
  expect(text()).toContain('Auto-merge (squash) turned on by @ana')
  expect(button('Squash and merge')).toBeUndefined()
  await click('Cancel auto-merge')
  expect(autoMerge).toHaveBeenCalledExactlyOnceWith('o/api', 412, { enabled: false })
  await w.setProps({ detail: makePrDetail(on) })
  expect(button('Cancel auto-merge')).toBeUndefined()
})
