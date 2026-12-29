// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { makeIssueDetail, makeReply } from '../../../test/items.ts'
import { mountWithVuetify, settle } from '../../../test/mount.ts'
import type { Detail } from '../../shared/schema.ts'
import { api } from '../api.ts'
import IssueModal from './IssueModal.vue'

beforeEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})
const run = async (_: string, work: () => Promise<Detail>) => {
  await work()
  return true
}
const modal = (o = {}, props = {}) =>
  mountWithVuetify(IssueModal, {
    props: { detail: makeIssueDetail(o), pending: null, run, ...props },
    attachTo: document.body,
  })
const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent!.trim() === text)
async function openCloseMenu() {
  button('Close issue')!.click()
  await settle()
}

it('shows the description, comments and linked PRs', () => {
  const text = modal({
    body: 'Redirects **forever**',
    comments: [{ id: 'C_1', author: 'sam', at: '2026-12-27T10:00:00Z', body: 'Same on iOS', reviewState: null, own: false }],
    linkedPrs: [412],
  }).text()
  expect(text).toMatch(/Redirects forever[\s\S]*Comments \(1\)[\s\S]*@sam[\s\S]*Same on iOS/)
  expect(document.querySelector('a[href="#/o/api/pr/412"]')).not.toBeNull()
})
it('offers three close reasons, and requires a number for duplicate', async () => {
  modal()
  await openCloseMenu()
  expect(document.body.textContent).toMatch(/Completed[\s\S]*Not planned[\s\S]*Duplicate of #/)
  expect(button('Close as duplicate')!.disabled).toBe(true)
})
it.each([
  ['Completed', { kind: 'issue', reason: 'COMPLETED' }],
  ['Not planned', { kind: 'issue', reason: 'NOT_PLANNED' }],
])('closes as %s', async (text, body) => {
  const close = vi.spyOn(api, 'close').mockResolvedValue(makeReply(makeIssueDetail()))
  modal()
  await openCloseMenu()
  button(text)!.click()
  await settle()
  expect(close).toHaveBeenCalledExactlyOnceWith('o/api', 88, body)
})
it('closes as a duplicate of a number', async () => {
  const close = vi.spyOn(api, 'close').mockResolvedValue(makeReply(makeIssueDetail()))
  modal()
  await openCloseMenu()
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Duplicate of #"]')!
  input.value = '71'
  input.dispatchEvent(new Event('input'))
  await settle()
  button('Close as duplicate')!.click()
  await settle()
  expect(close).toHaveBeenCalledWith('o/api', 88, { kind: 'issue', reason: 'DUPLICATE', duplicateOf: 71 })
})
it('reopens a closed issue', async () => {
  const reopen = vi.spyOn(api, 'reopen').mockResolvedValue(makeReply(makeIssueDetail()))
  modal({ state: 'CLOSED' })
  expect(button('Close issue')).toBeUndefined()
  button('Reopen')!.click()
  await settle()
  expect(reopen).toHaveBeenCalledWith('o/api', 88, { kind: 'issue' })
})
it('disables actions while one is pending', () => {
  modal({}, { pending: 'labels' })
  expect(button('Close issue')!.disabled).toBe(true)
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Edit tags"]')!.disabled).toBe(true)
})
