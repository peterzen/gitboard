// @vitest-environment jsdom
import { VSelect } from 'vuetify/components/VSelect'
import { beforeEach, expect, it, vi } from 'vitest'
import { makeIssue, makePr } from '../../../test/items.ts'
import { mountWithVuetify, settle } from '../../../test/mount.ts'
import type { RepoState } from '../../shared/schema.ts'
import { api, ApiFailure } from '../api.ts'
import ViewAllModal from './ViewAllModal.vue'

const bug = { id: 'L1', name: 'bug', color: 'd73a4a' }
const sam = { id: 'U2', login: 'sam' }
const repo: RepoState = {
  name: 'api',
  prs: [
    makePr({ number: 412, title: 'Fix auth', author: 'ana', labels: [bug] }),
    makePr({ number: 409, title: 'Bump deps', author: 'bot', assignees: [sam] }),
  ],
  issues: [makeIssue()],
  error: null,
  loaded: true,
}
beforeEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

const rows = () => [...document.querySelectorAll('[data-item]')].map(r => Number(r.getAttribute('data-item')))
async function open(props = {}) {
  const w = mountWithVuetify(ViewAllModal, { props: { repo, name: 'api', org: 'o', ...props }, attachTo: document.body })
  await settle()
  return w
}
async function search(text: string) {
  const input = document.querySelector<HTMLInputElement>('input[type="search"]')!
  input.value = text
  input.dispatchEvent(new Event('input'))
  await settle()
}

it('lists every PR with author and age', async () => {
  await open()
  expect(rows()).toEqual([412, 409])
  expect(document.querySelector('[data-item="412"]')!.textContent).toMatch(/@ana/)
})
it.each([
  ['fix', [412]],
  ['409', [409]],
  ['#409', [409]],
  ['ANA', [412]],
  ['zzz', []],
])('search "%s"', async (text, want) => {
  await open()
  await search(text)
  expect(rows()).toEqual(want)
})
it('says when nothing matches', async () => {
  await open()
  await search('zzz')
  expect(document.body.textContent).toContain('Nothing matches')
})
it('filters by tag and by assignee', async () => {
  const w = await open()
  const [tag, assignee] = w.findAllComponents(VSelect)
  await tag!.setValue('bug')
  expect(rows()).toEqual([412])
  await tag!.setValue(null)
  await assignee!.setValue('sam')
  expect(rows()).toEqual([409])
})
it('switches to issues', async () => {
  await open()
  const tab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(t => t.textContent!.includes('Issues 1'))!
  tab.click()
  await settle()
  expect(rows()).toEqual([88])
})
const press = async (label: string) => {
  ;[...document.querySelectorAll<HTMLElement>('button')].find(b => b.textContent!.trim() === label)!.click()
  await settle()
}
it('fetches closed items only when asked, and loads more', async () => {
  const closed = vi.spyOn(api, 'closed').mockImplementation(async (_, kind, after) => {
    if (kind === 'issue') return { items: [makeIssue({ number: 70, state: 'CLOSED' })], total: 1, next: null }
    return after === null
      ? { items: [makePr({ number: 300, state: 'MERGED' })], total: 2, next: 'c1' }
      : { items: [makePr({ number: 300, state: 'MERGED' }), makePr({ number: 200, state: 'CLOSED' })], total: 2, next: null }
  })
  await open()
  expect(closed).not.toHaveBeenCalled()
  await press('Closed')
  expect(rows()).toEqual([300])
  expect(document.body.textContent).toMatch(/PRs 2[\s\S]*Issues 1[\s\S]*✓ merged/)
  await press('Load more')
  expect(closed).toHaveBeenLastCalledWith('api', 'pr', 'c1')
  expect(rows()).toEqual([300, 200])
  expect(document.body.textContent).toContain('✗ closed')
  await press('Issues 1')
  expect(rows()).toEqual([70])
  await press('Open')
  expect(rows()).toEqual([88])
})
it('says why closed items could not load, and tries again', async () => {
  vi.spyOn(api, 'closed').mockRejectedValue(new ApiFailure({ code: 'unavailable', message: 'GitHub is down' }))
  await open()
  await press('Closed')
  expect(document.body.textContent).toContain('GitHub is down')
  vi.spyOn(api, 'closed').mockResolvedValue({ items: [makePr({ number: 300, state: 'MERGED' })], total: 1, next: null })
  await press('Try again')
  expect(rows()).toEqual([300])
})
it('explains a repo that is not on the board', async () => {
  await open({ repo: undefined })
  expect(document.body.textContent).toContain("api isn't on the board")
})
it('closes from its button', async () => {
  const w = await open()
  document.querySelector<HTMLElement>('[aria-label="Close"]')!.click()
  await settle()
  expect(w.emitted('close')).toHaveLength(1)
})
