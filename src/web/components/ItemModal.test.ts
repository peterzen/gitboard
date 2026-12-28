// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { makePrDetail, makeReply } from '../../../test/items.ts'
import { mountWithVuetify, settle } from '../../../test/mount.ts'
import { api, ApiFailure } from '../api.ts'

vi.mock('../useBoard.ts', () => ({ useBoard: () => ({ repos: ref([]), unread: ref({}) }) }))
const { default: ItemModal } = await import('./ItemModal.vue')

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(api, 'viewed').mockResolvedValue()
  document.body.innerHTML = ''
})
const text = () => document.body.textContent!
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent!.trim() === label)
async function open() {
  const w = mountWithVuetify(ItemModal, {
    props: { repo: 'api', number: 412, view: 'pr', org: 'o' },
    attachTo: document.body,
  })
  await settle()
  return w
}

it('shows the title, state and a GitHub link', async () => {
  vi.spyOn(api, 'detail').mockResolvedValue(makeReply(makePrDetail()))
  await open()
  expect(text()).toMatch(/api #412 · Fix auth[\s\S]*OPEN/)
  expect(document.querySelector('a[href="https://github.com/o/api/pull/412"]')).not.toBeNull()
})
it('sends one merge for a double click', async () => {
  vi.spyOn(api, 'detail').mockResolvedValue(makeReply(makePrDetail()))
  const merge = vi.spyOn(api, 'merge').mockReturnValue(new Promise(() => {}))
  await open()
  button('Squash and merge')!.click()
  await settle()
  const confirm = button('Confirm merge')!
  confirm.click()
  confirm.click()
  await settle()
  expect(merge).toHaveBeenCalledTimes(1)
})
it("shows GitHub's error and leaves the item open", async () => {
  vi.spyOn(api, 'detail').mockResolvedValue(makeReply(makePrDetail()))
  vi.spyOn(api, 'close').mockRejectedValue(new ApiFailure({ code: 'rejected', message: 'Not permitted' }))
  await open()
  button('Close PR')!.click()
  await settle()
  expect(text()).toContain('Not permitted')
  expect(text()).toContain('OPEN')
})
it('says why an item could not load', async () => {
  vi.spyOn(api, 'detail').mockRejectedValue(new ApiFailure({ code: 'not_found', message: 'Could not find it' }))
  await open()
  expect(text()).toContain('Could not find it')
})
