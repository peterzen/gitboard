// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { mountWithVuetify, settle } from '../../../test/mount.ts'
import { api, ApiFailure } from '../api.ts'
import RepoPicker from './RepoPicker.vue'

beforeEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})
const body = () => document.body.textContent ?? ''

async function openPicker() {
  const picker = mountWithVuetify(RepoPicker, { attachTo: document.body })
  await picker.get('button').trigger('click')
  await settle()
  return picker
}
const toggle = async (repo: string) => {
  document.querySelector<HTMLInputElement>(`input[aria-label="${repo}"]`)!.click()
  await settle()
}

it('saves the new selection when it closes', async () => {
  vi.spyOn(api, 'repos').mockResolvedValue({ available: ['o/api', 'o/web'], selected: ['o/api', 'o/old'] })
  const save = vi.spyOn(api, 'setRepos').mockResolvedValue()
  const picker = await openPicker()
  expect(body()).toContain('o/old') // selected, though GitHub no longer lists it
  await toggle('o/web')
  await picker.get('button').trigger('click')
  await settle()
  expect(save).toHaveBeenCalledExactlyOnceWith(['o/api', 'o/old', 'o/web'])
})
it('saves nothing when nothing changed', async () => {
  vi.spyOn(api, 'repos').mockResolvedValue({ available: ['o/api'], selected: ['o/api'] })
  const save = vi.spyOn(api, 'setRepos').mockResolvedValue()
  const picker = await openPicker()
  await picker.get('button').trigger('click')
  await settle()
  expect(save).not.toHaveBeenCalled()
})
it('keeps the choices and explains when saving fails, then retries', async () => {
  const load = vi.spyOn(api, 'repos').mockResolvedValue({ available: ['o/api', 'o/web'], selected: ['o/api'] })
  const save = vi
    .spyOn(api, 'setRepos')
    .mockRejectedValueOnce(new ApiFailure({ code: 'unavailable', message: 'Disk full' }))
    .mockResolvedValue()
  const picker = await openPicker()
  await toggle('o/web')
  await picker.get('button').trigger('click')
  await settle()
  expect(body()).toContain('Disk full')
  expect(document.querySelector<HTMLInputElement>('input[aria-label="o/web"]')!.checked).toBe(true)
  expect(load).toHaveBeenCalledTimes(1)
  ;(picker.vm as unknown as { open: boolean }).open = false
  await settle()
  expect(save.mock.calls).toEqual([[['o/api', 'o/web']], [['o/api', 'o/web']]])
})
it('says why the list could not load', async () => {
  vi.spyOn(api, 'repos').mockRejectedValue(new ApiFailure({ code: 'unavailable', message: "Can't reach GitHub" }))
  await openPicker()
  expect(body()).toContain("Can't reach GitHub")
})
