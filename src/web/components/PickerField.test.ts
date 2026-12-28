// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { mountWithVuetify, settle } from '../../../test/mount.ts'
import PickerField from './PickerField.vue'

const bug = { id: 'L1', name: 'bug', color: 'd73a4a' }
const auth = { id: 'L2', name: 'auth', color: '0075ca' }
const ui = { id: 'L3', name: 'ui', color: 'ffffff' }

beforeEach(() => void (document.body.innerHTML = ''))
const box = (name: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!
const checked = () => [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked')].map(i => i.ariaLabel ?? i.getAttribute('aria-label'))
const press = async (text: string) => {
  ;[...document.querySelectorAll('button')].find(b => b.textContent!.trim() === text)!.click()
  await settle()
}
async function open(props = {}) {
  const save = vi.fn(async () => true)
  const w = mountWithVuetify(PickerField, {
    props: { title: 'Tags', current: [bug, auth], load: async () => [auth, bug, ui], save, disabled: false, ...props },
    attachTo: document.body,
  })
  await w.get('[aria-label="Edit tags"]').trigger('click')
  await settle()
  return { w, save }
}
const toggle = async (name: string) => {
  box(name).click()
  await settle()
}

it('starts from the current values', async () => {
  await open()
  expect(checked()).toEqual(['auth', 'bug'])
})
it('sends only what changed', async () => {
  const { save } = await open()
  await toggle('ui')
  await toggle('auth')
  await press('Save')
  expect(save).toHaveBeenCalledExactlyOnceWith(['L3'], ['L2'])
})
it('sends nothing for a change that was undone', async () => {
  const { save } = await open()
  await toggle('ui')
  await toggle('ui')
  await press('Save')
  expect(save).not.toHaveBeenCalled()
})
it('keeps a half-made edit through a live update', async () => {
  const { w, save } = await open()
  await toggle('ui')
  await w.setProps({ current: [bug] }) // someone else removed auth
  await settle()
  expect(checked()).toEqual(['bug', 'ui'])
  await press('Save')
  expect(save).toHaveBeenCalledWith(['L3'], [])
})
it('keeps the edit when saving fails', async () => {
  await open({ save: async () => false })
  await toggle('ui')
  await press('Save')
  expect(checked()).toEqual(['auth', 'bug', 'ui'])
})
// Reopening after a cancel is covered by the browser tests: jsdom doesn't reopen menus.
it('sends nothing on cancel', async () => {
  const { save } = await open()
  await toggle('ui')
  await press('Cancel')
  expect(save).not.toHaveBeenCalled()
})
it('says why the options could not load', async () => {
  await open({ load: () => Promise.reject(new Error("Can't reach GitHub")) })
  expect(document.body.textContent).toContain("Can't reach GitHub")
})
