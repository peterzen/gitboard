import { createHmac } from 'node:crypto'
import { beforeEach, expect, it, vi } from 'vitest'
import { makePr } from '../../test/items.ts'
import { type Board, createBoard } from './board.ts'
import type { Sync } from './sync.ts'
import { createWebhookApp } from './webhook.ts'

const secret = 's3cret'
const repository = { name: 'api', owner: { login: 'O' } }
const prBody = { action: 'opened', repository, pull_request: { number: 412 } }

let selected: string[]
const sync = {
  repos: () => selected,
  syncItem: vi.fn(async () => {}),
  refreshRepo: vi.fn(async () => {}),
  noteWebhook: vi.fn(),
}
let board: Board
let app: ReturnType<typeof createWebhookApp>
let deliveries = 0

function send(event: string, body: unknown, opts: { signature?: string | null; id?: string } = {}) {
  const text = JSON.stringify(body)
  const signature = `sha256=${createHmac('sha256', secret).update(text).digest('hex')}`
  const sent = opts.signature === undefined ? signature : opts.signature
  return app.request('/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': opts.id ?? `d${++deliveries}`,
      ...(sent !== null && { 'x-hub-signature-256': sent }),
    },
    body: text,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  selected = ['o/api']
  board = createBoard()
  board.setRepo('o/api', [makePr({ number: 412, headOid: 'abc' })], [])
  app = createWebhookApp({ secret, sync: sync as unknown as Sync, board })
})

it.each([
  ['pull_request', prBody, 412],
  ['pull_request_review', { ...prBody, action: 'submitted' }, 412],
  ['issues', { action: 'opened', repository, issue: { number: 88 } }, 88],
  ['issue_comment', { action: 'created', repository, issue: { number: 88 } }, 88],
  ['check_run', { repository, check_run: { head_sha: 'x', pull_requests: [{ number: 5 }] } }, 5],
  ['check_suite', { repository, check_suite: { head_sha: 'abc', pull_requests: [] } }, 412],
  ['status', { repository, sha: 'abc', state: 'success' }, 412],
])('%s syncs the right item', async (event, body, number) => {
  expect((await send(event, body)).status).toBe(202)
  expect(sync.syncItem.mock.calls).toEqual([['o/api', number]])
  expect(sync.noteWebhook).toHaveBeenCalledWith('o/api')
})
it('matches a fork check by commit', async () => {
  await send('check_run', { repository, check_run: { head_sha: 'abc', pull_requests: [] } })
  expect(sync.syncItem.mock.calls).toEqual([['o/api', 412]])
})
it('does nothing for a commit that is not on the board', async () => {
  expect((await send('status', { repository, sha: 'zzz' })).status).toBe(202)
  expect(sync.syncItem).not.toHaveBeenCalled()
})
it.each([null, 'sha256=00', `sha256=${'0'.repeat(64)}`, 'nonsense'])('rejects signature %s', async signature => {
  expect((await send('pull_request', prBody, { signature })).status).toBe(401)
  expect(sync.syncItem).not.toHaveBeenCalled()
  expect(sync.noteWebhook).not.toHaveBeenCalled()
})
it('ignores a repeated delivery', async () => {
  await send('pull_request', prBody, { id: 'same' })
  expect((await send('pull_request', prBody, { id: 'same' })).status).toBe(202)
  expect(sync.syncItem).toHaveBeenCalledTimes(1)
})
it('accepts a real delivery whose ID was first used with a bad signature', async () => {
  await send('pull_request', prBody, { id: 'x', signature: 'sha256=00' })
  await send('pull_request', prBody, { id: 'x' })
  expect(sync.syncItem).toHaveBeenCalledTimes(1)
})
it.each([
  { ...prBody, repository: { name: 'web', owner: { login: 'o' } } },
  { ...prBody, repository: { name: 'api', owner: { login: 'else' } } },
])('ignores unselected repos, also under another owner', async body => {
  expect((await send('pull_request', body)).status).toBe(202)
  expect(sync.syncItem).not.toHaveBeenCalled()
})
it.each([
  ['ping', { zen: 'x' }],
  ['push', { repository }],
  ['installation', { action: 'created' }],
])('accepts %s quietly', async (event, body) => {
  expect((await send(event, body)).status).toBe(202)
  expect(sync.syncItem).not.toHaveBeenCalled()
  expect(sync.refreshRepo).not.toHaveBeenCalled()
})
it('refreshes the repo when a payload is unreadable', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect((await send('issues', { repository })).status).toBe(202)
  expect(sync.refreshRepo).toHaveBeenCalledWith('o/api')
  expect(warn).toHaveBeenCalledWith(expect.stringMatching(/issues.*d\d+/))
  warn.mockRestore()
})
it('refuses a body over 25 MB', async () => {
  const res = await app.request('/webhook', {
    method: 'POST',
    headers: { 'content-length': String(26 * 1024 * 1024) },
    body: 'x',
  })
  expect(res.status).toBe(413)
})
it('serves nothing else', async () => {
  expect((await app.request('/api/repos')).status).toBe(404)
  expect((await app.request('/webhook')).status).toBe(404)
})
it('tells repos of the same name under different owners apart', async () => {
  selected = ['o/api', 'me/api']
  board.setRepo('me/api', [makePr({ repo: 'me/api', number: 7, headOid: 'abc' })], [])
  await send('status', { repository: { name: 'api', owner: { login: 'me' } }, sha: 'abc' })
  expect(sync.syncItem.mock.calls).toEqual([['me/api', 7]])
  expect(sync.noteWebhook.mock.calls).toEqual([['me/api']])
})
it('matches a repo whatever its case, and uses the selected spelling', async () => {
  selected = ['Octo/API']
  board.setRepo('Octo/API', [makePr({ repo: 'Octo/API', number: 9, headOid: 'def' })], [])
  const repository = { name: 'api', owner: { login: 'octo' } }
  await send('status', { repository, sha: 'def' })
  expect(sync.noteWebhook.mock.calls).toEqual([['Octo/API']])
  expect(sync.syncItem.mock.calls).toEqual([['Octo/API', 9]])
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await send('issues', { repository })
  expect(sync.refreshRepo.mock.calls).toEqual([['Octo/API']])
  warn.mockRestore()
})
