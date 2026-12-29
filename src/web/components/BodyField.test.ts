// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { makeIssueDetail, makePrDetail, makeReply } from '../../../test/items.ts'
import { mountWithVuetify, settle } from '../../../test/mount.ts'
import type { Detail } from '../../shared/schema.ts'
import { api } from '../api.ts'
import BodyField from './BodyField.vue'

beforeEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})
const succeed = async (_: string, work: () => Promise<Detail>) => {
  await work()
  return true
}
async function open(detail: Detail, run = succeed) {
  const w = mountWithVuetify(BodyField, { props: { detail, pending: null, run }, attachTo: document.body })
  await w.get('[aria-label="Edit description"]').trigger('click')
  await settle()
  return w
}
const field = 'textarea[aria-label="Description"]'
const save = '[aria-label="Save description"]'

it.each([makeIssueDetail({ body: 'Old\r\ntext' }), makePrDetail({ body: 'Old\r\ntext' })])(
  'saves a changed $kind description, with what it replaces',
  async detail => {
    const body = vi.spyOn(api, 'body').mockResolvedValue(makeReply(detail))
    const w = await open(detail)
    await w.get(field).setValue('New')
    await w.get(save).trigger('click')
    await settle()
    expect(body).toHaveBeenCalledExactlyOnceWith('o/api', detail.number, { kind: detail.kind, body: 'New', was: 'Old\r\ntext' })
    expect(w.find(field).exists()).toBe(false)
  },
)
it('sends nothing when unchanged or cancelled', async () => {
  const body = vi.spyOn(api, 'body')
  const w = await open(makeIssueDetail({ body: 'Old\r\ntext' }))
  await w.get(save).trigger('click')
  expect(w.find(field).exists()).toBe(false)
  await w.get('[aria-label="Edit description"]').trigger('click')
  await w.get(field).setValue('New')
  await w.get('[aria-label="Cancel editing"]').trigger('click')
  expect(w.text()).toContain('Old')
  expect(body).not.toHaveBeenCalled()
})
it('keeps the draft when saving fails', async () => {
  const w = await open(makeIssueDetail(), async () => false)
  await w.get(field).setValue('New')
  await w.get(save).trigger('click')
  await settle()
  expect(w.get<HTMLTextAreaElement>(field).element.value).toBe('New')
})
it("shows someone else's edit before replacing it", async () => {
  const body = vi.spyOn(api, 'body').mockResolvedValue(makeReply(makeIssueDetail()))
  const w = await open(makeIssueDetail({ body: 'Old' }))
  await w.get(field).setValue('Mine')
  await w.setProps({ detail: makeIssueDetail({ body: 'Theirs' }) })
  expect(w.text()).toContain('Theirs')
  expect(w.get<HTMLTextAreaElement>(field).element.value).toBe('Mine')
  expect(w.get(save).attributes('disabled')).toBeDefined()
  await w.findAll('button').find(b => b.text() === 'Replace it with mine')!.trigger('click')
  await w.get(save).trigger('click')
  await settle()
  expect(body).toHaveBeenCalledWith('o/api', 88, { kind: 'issue', body: 'Mine', was: 'Theirs' })
})
