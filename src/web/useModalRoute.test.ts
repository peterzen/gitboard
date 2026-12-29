// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { hashFor, routeFor, useModalRoute } from './useModalRoute.ts'

it.each([
  ['#/o/api/pr/412', { repo: 'o/api', view: 'pr', number: 412 }],
  ['#/my-org/my.repo/issue/88', { repo: 'my-org/my.repo', view: 'issue', number: 88 }],
  ['#/o/api/all', { repo: 'o/api', view: 'all' }],
])('parses %s and back', (hash, want) => {
  expect(routeFor(hash)).toEqual(want)
  expect(hashFor(routeFor(hash)!)).toBe(hash)
})
it.each(['#/o/api/pr/x', '#/o/api/pr/0', '#/o/api/nope/1', '#/o/api', '#/api/pr/12', '#/api/issue/12', '#/api/all', '#/api', '#', ''])('has no modal for "%s"', hash =>
  expect(routeFor(hash)).toBeNull(),
)
it('opens, follows the address bar, and closes', async () => {
  const { route, open, close } = useModalRoute()
  open({ repo: 'o/api', view: 'pr', number: 412 })
  expect(location.hash).toBe('#/o/api/pr/412')
  expect(route.value).toMatchObject({ number: 412 })
  location.hash = '#/o/api/all'
  window.dispatchEvent(new Event('hashchange'))
  expect(route.value).toEqual({ repo: 'o/api', view: 'all' })
  close()
  expect(route.value).toBeNull()
  expect(location.hash).toBe('')
})
