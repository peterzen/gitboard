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
  vi.spyOn(api, 'repos').mockResolvedValue({ available: ['api', 'web'], selected: ['api', 'old'] })
  const save = vi.spyOn(api, 'setRepos').mockResolvedValue()
  const picker = await openPicker()
  expect(body()).toContain('old') // selected, though GitHub no longer lists it
  await toggle('web')
  await picker.get('button').trigger('click')
  await settle()
  expect(save).toHaveBeenCalledExactlyOnceWith(['api', 'old', 'web'])
})
it('saves nothing when nothing changed', async () => {
  vi.spyOn(api, 'repos').mockResolvedValue({ available: ['api'], selected: ['api'] })
  const save = vi.spyOn(api, 'setRepos').mockResolvedValue()
  const picker = await openPicker()
  await picker.get('button').trigger('click')
  await settle()
  expect(save).not.toHaveBeenCalled()
})
it('keeps the choices and explains when saving fails, then retries', async () => {
  const load = vi.spyOn(api, 'repos').mockResolvedValue({ available: ['api', 'web'], selected: ['api'] })
  const save = vi
    .spyOn(api, 'setRepos')
    .mockRejectedValueOnce(new ApiFailure({ code: 'unavailable', message: 'Disk full' }))
    .mockResolvedValue()
  const picker = await openPicker()
  await toggle('web')
  await picker.get('button').trigger('click')
  await settle()
  expect(body()).toContain('Disk full')
  expect(document.querySelector<HTMLInputElement>('input[aria-label="web"]')!.checked).toBe(true)
  expect(load).toHaveBeenCalledTimes(1)
  ;(picker.vm as unknown as { open: boolean }).open = false
  await settle()
  expect(save.mock.calls).toEqual([[['api', 'web']], [['api', 'web']]])
})
it('says why the list could not load', async () => {
  vi.spyOn(api, 'repos').mockRejectedValue(new ApiFailure({ code: 'unavailable', message: "Can't reach GitHub" }))
  await openPicker()
  expect(body()).toContain("Can't reach GitHub")
})
