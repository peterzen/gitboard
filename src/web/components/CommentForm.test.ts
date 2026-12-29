// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { makePrDetail, makeReply } from '../../../test/items.ts'
import { mountWithVuetify, settle } from '../../../test/mount.ts'
import type { Detail } from '../../shared/schema.ts'
import { api, ApiFailure } from '../api.ts'
import CommentForm from './CommentForm.vue'

beforeEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})
const succeed = async (_: string, work: () => Promise<Detail>) => {
  await work()
  return true
}
const form = (run = succeed) =>
  mountWithVuetify(CommentForm, { props: { detail: makePrDetail(), pending: null, run }, attachTo: document.body })
const value = (w: ReturnType<typeof form>) => w.get('textarea').element.value
async function paste(w: ReturnType<typeof form>, file: File) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.assign(event, { clipboardData: { files: [file], getData: () => '' } })
  w.get('textarea').element.dispatchEvent(event)
  await settle()
}
const png = (size = 3) => new File([new Uint8Array(size)], 'image.png', { type: 'image/png' })

it('sends a comment and clears the draft', async () => {
  const comment = vi.spyOn(api, 'comment').mockResolvedValue(makeReply(makePrDetail()))
  const w = form()
  expect(w.get('button').attributes('disabled')).toBeDefined()
  await w.get('textarea').setValue('Looks good')
  expect(w.emitted('update:commenting')!.at(-1)).toEqual([true])
  await w.get('button').trigger('click')
  await settle()
  expect(comment).toHaveBeenCalledExactlyOnceWith('o/api', 412, { kind: 'pr', body: 'Looks good' })
  expect(value(w)).toBe('')
  expect(w.emitted('update:commenting')!.at(-1)).toEqual([false])
})
it('keeps the draft when sending fails', async () => {
  const w = form(async () => false)
  await w.get('textarea').setValue('Looks good')
  await w.get('button').trigger('click')
  await settle()
  expect(value(w)).toBe('Looks good')
})
it('waits for an upload before it can send', async () => {
  let finish!: (u: { url: string }) => void
  vi.spyOn(api, 'upload').mockReturnValue(new Promise(done => (finish = done)))
  const w = form()
  await paste(w, png())
  expect(value(w)).toMatch(/^!\[Uploading image \d+…]\(\)$/)
  expect(w.get('button').attributes('disabled')).toBeDefined()
  finish({ url: 'https://github.com/user-attachments/assets/x' })
  await settle()
  expect(value(w)).toBe('![image](https://github.com/user-attachments/assets/x)')
  expect(w.get('button').attributes('disabled')).toBeUndefined()
})
it('says why an upload failed and removes its placeholder', async () => {
  const upload = vi.spyOn(api, 'upload').mockRejectedValue(new ApiFailure({ code: 'rejected', message: 'No write access' }))
  const w = form()
  await w.get('textarea').setValue('Hi')
  await paste(w, png())
  expect(w.text()).toContain('No write access')
  expect(value(w)).toBe('Hi')
  await paste(w, png(10 * 1024 * 1024 + 1))
  expect(w.text()).toContain('at most 10 MB')
  expect(upload).toHaveBeenCalledTimes(1)
})
