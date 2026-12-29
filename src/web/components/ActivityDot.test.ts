// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { ref } from 'vue'
import { makeUnread } from '../../../test/items.ts'
import { unreadKey } from '../unread.ts'
import ActivityDot from './ActivityDot.vue'

const flags = ref({ 'o/api': [makeUnread({ comments: 2 })] })
const dot = (number: number) =>
  mount(ActivityDot, { props: { repo: 'o/api', number }, global: { provide: { [unreadKey as symbol]: flags } } })

it('says what changed', () => {
  const w = dot(88)
  expect(w.text()).toBe('2 new comments')
  expect(w.get('[title]').attributes('title')).toBe('2 new comments')
})
it('shows nothing without a flag, or outside the board', () => {
  expect(dot(1).find('[title]').exists()).toBe(false)
  expect(mount(ActivityDot, { props: { repo: 'o/api', number: 88 } }).find('[title]').exists()).toBe(false)
})
