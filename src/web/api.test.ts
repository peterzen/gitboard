import { afterEach, expect, it, vi } from 'vitest'
import { api } from './api.ts'

afterEach(() => vi.unstubAllGlobals())

it('encodes owner and name apart, keeping the slash between them', async () => {
  const fetch = vi.fn(async (_: string) => new Response('{}', { status: 404 }))
  vi.stubGlobal('fetch', fetch)
  await Promise.allSettled([
    api.detail('my-org/my.repo', 1, 'pr'),
    api.closed('o?/a#b', 'pr', null),
    api.pickers('o/api'),
    api.upload('o/api', new File(['x'], 'a.png', { type: 'image/png' })),
  ])
  expect(fetch.mock.calls.map(c => c[0])).toEqual([
    '/api/items/my-org/my.repo/1?kind=pr',
    '/api/closed/o%3F/a%23b?kind=pr',
    '/api/pickers/o/api',
    '/api/uploads/o/api?name=a.png',
  ])
})
