import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startTestServer, type TestServer } from '../../test/server.ts'
import { loadSelection } from './selection.ts'

let s: TestServer
beforeEach(async () => {
  s = await startTestServer()
  s.fake.addIssue('o/api', { number: 88 })
})
afterEach(() => s.stop())

it('sends a snapshot first', async () => {
  const stream = await s.stream()
  expect(await stream.next()).toMatchObject({ type: 'snapshot', snapshot: { repos: [{ name: 'o/api' }] } })
  stream.close()
})
it('pushes a new issue after a signed webhook', async () => {
  const stream = await s.stream()
  await stream.until(m => (m.type === 'repo' && m.repo.loaded) || (m.type === 'snapshot' && !!m.snapshot.repos[0]?.loaded))
  s.fake.addIssue('o/api', { number: 9 })
  expect((await s.webhook('issues', { issue: { number: 9 } })).status).toBe(202)
  const m = await stream.until(m => m.type === 'feed' && m.events.some(e => e.number === 9))
  expect(m).toMatchObject({ events: [{ number: 9, action: 'opened' }] })
  stream.close()
})
it('lists repos and saves a new selection', async () => {
  s.fake.addRepo('o/web')
  expect(await (await fetch(`${s.url}/api/repos`)).json()).toEqual({ available: ['o/api', 'o/web'], selected: ['o/api'] })
  expect((await s.post('/api/repos', { selected: ['o/web'] }, 'PUT')).status).toBe(204)
  expect(await loadSelection(s.dataDir)).toEqual(['o/web'])
  expect((await (await fetch(`${s.url}/api/repos`)).json()).selected).toEqual(['o/web'])
})
it('returns item details and picker options', async () => {
  s.fake.repos.get('o/api')!.users = [{ id: 'U1', login: 'ana' }]
  expect(await (await fetch(`${s.url}/api/items/o/api/88?kind=issue`)).json()).toMatchObject({ number: 88, comments: [] })
  expect(await (await fetch(`${s.url}/api/pickers/o/api`)).json()).toEqual({
    labels: [],
    assignable: [{ id: 'U1', login: 'ana' }],
  })
})
it.each(['/api/items/o/web/1?kind=pr', '/api/closed/o/web?kind=pr', '/api/pickers/o/web', '/api/items/o/api/999?kind=issue'])(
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
  const res = await upload('o/api?name=image.png', 'image/png', 'png')
  const { url } = await res.json()
  const id = url.replace('https://github.com/user-attachments/assets/', '')
  expect(s.fake.attachments.get(id)).toEqual({ type: 'image/png', data: Buffer.from('png') })
})
it('refuses uploads that are not images, are too large, or come from elsewhere', async () => {
  expect((await upload('o/api?name=a.html', 'text/html', '<p>')).status).toBe(403)
  expect((await upload('o/api?name=a.png', 'image/png', 'png', 'https://evil.test')).status).toBe(403)
  expect((await upload('o/web?name=a.png', 'image/png', 'png')).status).toBe(404)
  const large = await upload('o/api?name=a.png', 'image/png', new Uint8Array(10 * 1024 * 1024 + 1))
  expect(large.status).toBe(413)
  expect((await large.json()).message).toContain('10 MB')
  expect(s.fake.attachments.size).toBe(0)
})
it('refuses actions on repos that are not selected', async () => {
  expect((await s.post('/api/items/o/web/1/reopen', { kind: 'issue' })).status).toBe(404)
})
it.each([
  ['/api/items/o/api/88?kind=x', 'GET'],
  ['/api/items/o/api/zero?kind=pr', 'GET'],
])('answers 400 for %s', async path => {
  expect((await fetch(s.url + path)).status).toBe(400)
})
it('answers 400 for a malformed action', async () => {
  expect((await s.post('/api/items/o/api/88/close', { kind: 'issue', reason: 'DUPLICATE' })).status).toBe(400)
  expect((await s.post('/api/items/o/api/88/close', 'nope')).status).toBe(400)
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
  expect(await s.raw('/api/items/o/api/88/close', 'POST', headers, close)).toBe(403)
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

const loaded = async () => {
  const stream = await s.stream()
  await stream.until(m => (m.type === 'repo' && m.repo.loaded) || (m.type === 'snapshot' && !!m.snapshot.repos[0]?.loaded))
  return stream
}
const detail = async () => (await fetch(`${s.url}/api/items/o/api/88?kind=issue`)).json()
it('clears a flag when the item is viewed', async () => {
  const stream = await loaded()
  const comment = { author: { login: 'sam' }, createdAt: new Date().toISOString(), body: 'Hi' }
  s.fake.repos.get('o/api')!.items.get(88)!.comments.nodes.push(comment)
  await s.webhook('issue_comment', { issue: { number: 88 } })
  await stream.until(m => m.type === 'unread' && m.items[0]?.comments === 1)
  const { activityId } = await detail()
  expect((await s.post('/api/items/o/api/88/viewed', { activityId })).status).toBe(204)
  expect(await stream.until(m => m.type === 'unread')).toEqual({ type: 'unread', repo: 'o/api', items: [] })
  stream.close()
})
it('refuses a bad position, or a repo that is not on the board', async () => {
  expect((await s.post('/api/items/o/api/88/viewed', { activityId: -1 })).status).toBe(400)
  expect((await s.post('/api/items/o/api/88/viewed', { activityId: 'x' })).status).toBe(400)
  expect((await s.post('/api/items/o/web/1/viewed', { activityId: 1 })).status).toBe(404)
})
it("returns the position after an action, and doesn't flag the user's own comment", async () => {
  const stream = await loaded()
  await s.post('/api/items/o/api/88/viewed', { activityId: (await detail()).activityId })
  const { activityId } = await (await s.post('/api/items/o/api/88/comment', { kind: 'issue', body: 'Mine' })).json()
  expect(activityId).toBeGreaterThan(0)
  stream.close()
  const again = await s.stream()
  const first = await again.next()
  expect(first.type === 'snapshot' && (first.snapshot.unread['o/api'] ?? [])).toEqual([])
  again.close()
})
const flags = async () => {
  const stream = await s.stream()
  const m = await stream.next()
  stream.close()
  return m.type === 'snapshot' ? (m.snapshot.unread['o/api'] ?? []) : null
}
it('keeps the flag of a comment that arrives while the item loads', async () => {
  const stream = await loaded()
  await s.post('/api/items/o/api/88/viewed', { activityId: (await detail()).activityId })
  const held = s.fake.hold('IssueDetail')
  const loading = detail()
  await held.reached
  const comment = { author: { login: 'sam' }, createdAt: new Date().toISOString(), body: 'Hi' }
  s.fake.repos.get('o/api')!.items.get(88)!.comments.nodes.push(comment)
  await s.webhook('issue_comment', { issue: { number: 88 } })
  await stream.until(m => m.type === 'unread' && m.items[0]?.comments === 1)
  held.release()
  const { activityId, comments } = await loading
  expect(comments).toEqual([])
  await s.post('/api/items/o/api/88/viewed', { activityId })
  expect(await flags()).toMatchObject([{ comments: 1 }])
  stream.close()
})
it("doesn't flag the user's own action, even if nobody waits for its result", async () => {
  const stream = await loaded()
  s.fake.repos.get('o/api')!.labels = [{ id: 'L1', name: 'bug', color: 'f00' }]
  await s.post('/api/items/o/api/88/viewed', { activityId: (await detail()).activityId })
  await s.post('/api/items/o/api/88/labels', { kind: 'issue', add: ['L1'], remove: [] })
  await s.post('/api/items/o/api/88/close', { kind: 'issue', reason: 'COMPLETED' })
  expect(await flags()).toEqual([])
  stream.close()
})
it('starts even when the database cannot be opened', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const dataDir = mkdtempSync(join(tmpdir(), 'gitboard-'))
  mkdirSync(join(dataDir, 'gitboard.db'))
  const other = await startTestServer({ dataDir })
  expect((await fetch(`${other.url}/api/repos`)).status).toBe(200)
  await other.stop()
  warn.mockRestore()
})
it.each(['api', 'o/api/x', '/api', 'o/'])('refuses to select "%s"', async name => {
  expect((await s.post('/api/repos', { selected: [name] }, 'PUT')).status).toBe(400)
})
it('lists a selected repo once, spelled as it was selected', async () => {
  await s.post('/api/repos', { selected: ['O/Api'] }, 'PUT')
  expect(await (await fetch(`${s.url}/api/repos`)).json()).toEqual({ available: ['O/Api'], selected: ['O/Api'] })
})
