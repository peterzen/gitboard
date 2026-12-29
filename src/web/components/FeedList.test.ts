// @vitest-environment jsdom
import { VSelect } from 'vuetify/components/VSelect'
import { expect, it } from 'vitest'
import { makeEvent } from '../../../test/items.ts'
import { mountWithVuetify } from '../../../test/mount.ts'
import FeedList from './FeedList.vue'

const feed = [
  makeEvent({ kind: 'pr', number: 412, action: 'merged', actor: 'ana', title: 'Fix auth', at: '2026-12-28T12:04:00Z' }),
  makeEvent({ repo: 'o/web', number: 71, action: 'closed', actor: 'sam' }),
]
const list = (props = {}) => mountWithVuetify(FeedList, { props: { feed, repos: ['o/api', 'o/web'], loaded: true, ...props } })

it('describes each event and links to its modal', () => {
  const lines = list().findAll('li')
  expect(lines).toHaveLength(2)
  expect(lines[0]!.text()).toMatch(/o\/api.*#412 merged.*@ana.*Fix auth/s)
  expect(lines.map(l => l.get('svg[role=img]').attributes('aria-label'))).toEqual(['Merged PR', 'Closed issue'])
  expect(lines[0]!.get('a').attributes('href')).toBe('#/o/api/pr/412')
  expect(lines[1]!.text()).toMatch(/o\/web.*#71 closed.*@sam/s)
})
it('filters by repo', async () => {
  const w = list()
  await w.getComponent(VSelect).setValue('o/web')
  expect(w.findAll('li')).toHaveLength(1)
  expect(w.text()).toContain('#71')
})
it('shows everything again when the filtered repo leaves the board', async () => {
  const w = list()
  await w.getComponent(VSelect).setValue('o/web')
  await w.setProps({ repos: ['o/api'], feed: [feed[0]!] })
  expect(w.findAll('li')).toHaveLength(1)
  expect(w.text()).toContain('#412')
})
it('says when nothing happened', () => expect(list({ feed: [] }).text()).toContain('No activity in the last 24 hours'))
