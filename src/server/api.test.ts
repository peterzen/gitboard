import { afterEach, beforeEach, expect, it } from 'vitest'
import { startTestServer, type TestServer } from '../../test/server.ts'
import { loadSelection } from './selection.ts'

let s: TestServer
beforeEach(async () => {
  s = await startTestServer()
  s.fake.addIssue('api', { number: 88 })
})
afterEach(() => s.stop())

it('sends a snapshot first', async () => {
  const stream = await s.stream()
  expect(await stream.next()).toMatchObject({ type: 'snapshot', snapshot: { org: 'o' } })
  stream.close()
})
it('pushes a new issue after a signed webhook', async () => {
  const stream = await s.stream()
  await stream.until(m => (m.type === 'repo' && m.repo.loaded) || (m.type === 'snapshot' && !!m.snapshot.repos[0]?.loaded))
  s.fake.addIssue('api', { number: 9 })
  expect((await s.webhook('issues', { issue: { number: 9 } })).status).toBe(202)
  const m = await stream.until(m => m.type === 'feed' && m.events.some(e => e.number === 9))
  expect(m).toMatchObject({ events: [{ number: 9, action: 'opened' }] })
  stream.close()
})
it('lists repos and saves a new selection', async () => {
  s.fake.addRepo('web')
  expect(await (await fetch(`${s.url}/api/repos`)).json()).toEqual({ available: ['api', 'web'], selected: ['api'] })
  expect((await s.post('/api/repos', { selected: ['web'] }, 'PUT')).status).toBe(204)
  expect(await loadSelection(s.dataDir)).toEqual(['web'])
  expect((await (await fetch(`${s.url}/api/repos`)).json()).selected).toEqual(['web'])
})
it('returns item details and picker options', async () => {
  s.fake.repos.get('api')!.users = [{ id: 'U1', login: 'ana' }]
  expect(await (await fetch(`${s.url}/api/items/api/88?kind=issue`)).json()).toMatchObject({ number: 88, comments: [] })
  expect(await (await fetch(`${s.url}/api/pickers/api`)).json()).toEqual({
    labels: [],
    assignable: [{ id: 'U1', login: 'ana' }],
  })
})
it.each(['/api/items/web/1?kind=pr', '/api/closed/web?kind=pr', '/api/pickers/web', '/api/items/api/999?kind=issue'])(
  'answers 404 for %s',
  async path => {
    const res = await fetch(s.url + path)
    expect(res.status).toBe(404)
    expect((await res.json()).code).toBe('not_found')
  },
)
it('passes on uploaded images, and nothing else', async () => {
  const [image, page, missing] = [1, 2, 3].map(n => `5814ad3c-0000-4000-8000-00000000000${n}`) as [string, string, string]
  s.fake.attachments.set(image, { type: 'image/png', data: Buffer.from('png') })
  s.fake.attachments.set(page, { type: 'text/html', data: Buffer.from('<script>') })
  const res = await fetch(`${s.url}/api/attachments/${image}`)
  expect(res.headers.get('content-type')).toBe('image/png')
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  expect(await res.text()).toBe('png')
  expect((await fetch(`${s.url}/api/attachments/${page}`)).status).toBe(404)
  expect((await fetch(`${s.url}/api/attachments/${missing}`)).status).toBe(404)
  expect((await fetch(`${s.url}/api/attachments/..%2F..%2Fsettings`)).status).toBe(400)
})
const upload = (path: string, type: string, body: string | Uint8Array<ArrayBuffer>, origin = s.url) =>
  fetch(`${s.url}/api/uploads/${path}`, { method: 'POST', headers: { 'content-type': type, origin }, body })
it('uploads an image and returns its link', async () => {
  const res = await upload('api?name=image.png', 'image/png', 'png')
  const { url } = await res.json()
  const id = url.replace('https://github.com/user-attachments/assets/', '')
  expect(s.fake.attachments.get(id)).toEqual({ type: 'image/png', data: Buffer.from('png') })
})
it('refuses uploads that are not images, are too large, or come from elsewhere', async () => {
  expect((await upload('api?name=a.html', 'text/html', '<p>')).status).toBe(403)
  expect((await upload('api?name=a.png', 'image/png', 'png', 'https://evil.test')).status).toBe(403)
  expect((await upload('web?name=a.png', 'image/png', 'png')).status).toBe(404)
  const large = await upload('api?name=a.png', 'image/png', new Uint8Array(10 * 1024 * 1024 + 1))
  expect(large.status).toBe(413)
  expect((await large.json()).message).toContain('10 MB')
  expect(s.fake.attachments.size).toBe(0)
})
it('refuses actions on repos that are not selected', async () => {
  expect((await s.post('/api/items/web/1/reopen', { kind: 'issue' })).status).toBe(404)
})
it.each([
  ['/api/items/api/88?kind=x', 'GET'],
  ['/api/items/api/zero?kind=pr', 'GET'],
])('answers 400 for %s', async path => {
  expect((await fetch(s.url + path)).status).toBe(400)
})
it('answers 400 for a malformed action', async () => {
  expect((await s.post('/api/items/api/88/close', { kind: 'issue', reason: 'DUPLICATE' })).status).toBe(400)
  expect((await s.post('/api/items/api/88/close', 'nope')).status).toBe(400)
})

const close = JSON.stringify({ kind: 'issue', reason: 'COMPLETED' })
it.each([
  ['foreign Host', { host: 'evil.test' }],
  ['foreign Host and Origin', { host: 'evil.test', origin: 'http://evil.test' }],
  ['foreign Origin', { origin: 'http://evil.test' }],
  ['another port as Origin', { origin: 'http://127.0.0.1:1' }],
  ['null Origin', { origin: 'null' }],
  ['missing Origin', { origin: undefined }],
  ['form body', { 'content-type': 'text/plain' }],
])('blocks a POST with %s', async (_, change) => {
  const headers = Object.fromEntries(
    Object.entries({ 'content-type': 'application/json', origin: s.url, host: new URL(s.url).host, ...change }).filter(
      ([, v]) => v !== undefined,
    ),
  ) as Record<string, string>
  expect(await s.raw('/api/items/api/88/close', 'POST', headers, close)).toBe(403)
  expect(s.fake.mutations).toEqual([])
})
it('blocks reads through a foreign Host', async () => {
  expect(await s.raw('/api/repos', 'GET', { host: 'evil.test' })).toBe(403)
})
it('refuses to be framed by other sites', async () => {
  const res = await fetch(`${s.url}/api/repos`)
  expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
})
it('keeps the dashboard off the webhook port', async () => {
  expect((await fetch(`${s.webhookUrl}/api/repos`)).status).toBe(404)
  expect((await fetch(`${s.webhookUrl}/`)).status).toBe(404)
})
it('closes while a page is still connected', async () => {
  const extra = await startTestServer()
  const stream = await extra.stream()
  await stream.next()
  await extra.stop()
})
