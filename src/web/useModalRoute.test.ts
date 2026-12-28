// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { hashFor, routeFor, useModalRoute } from './useModalRoute.ts'

it.each([
  ['#/api/pr/412', { repo: 'api', view: 'pr', number: 412 }],
  ['#/my.repo/issue/88', { repo: 'my.repo', view: 'issue', number: 88 }],
  ['#/api/all', { repo: 'api', view: 'all' }],
])('parses %s and back', (hash, want) => {
  expect(routeFor(hash)).toEqual(want)
  expect(hashFor(routeFor(hash)!)).toBe(hash)
})
it.each(['#/api/pr/x', '#/api/pr/0', '#/api/nope/1', '#/api', '#', ''])('has no modal for "%s"', hash =>
  expect(routeFor(hash)).toBeNull(),
)
it('opens, follows the address bar, and closes', async () => {
  const { route, open, close } = useModalRoute()
  open({ repo: 'api', view: 'pr', number: 412 })
  expect(location.hash).toBe('#/api/pr/412')
  expect(route.value).toMatchObject({ number: 412 })
  location.hash = '#/api/all'
  window.dispatchEvent(new Event('hashchange'))
  expect(route.value).toEqual({ repo: 'api', view: 'all' })
  close()
  expect(route.value).toBeNull()
  expect(location.hash).toBe('')
})
