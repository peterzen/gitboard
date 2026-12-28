// @vitest-environment jsdom
import { VSelect } from 'vuetify/components/VSelect'
import { beforeEach, expect, it } from 'vitest'
import { makeIssue, makePr } from '../../../test/items.ts'
import { mountWithVuetify, settle } from '../../../test/mount.ts'
import type { RepoState } from '../../shared/schema.ts'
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
beforeEach(() => void (document.body.innerHTML = ''))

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
