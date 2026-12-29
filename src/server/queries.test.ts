import { afterEach, beforeEach, expect, it } from 'vitest'
import { type FakeGitHub, startFakeGitHub } from '../../test/fake-github.ts'
import { createGitHub, type GitHub } from './github.ts'
import { fetchClosed, fetchIssueDetail, fetchItem, fetchPickers, fetchPrDetail, fetchRepo, listRepos } from './queries.ts'

const token = 'ghp_very_secret'
const at = (minute: number, second = 0) => new Date(Date.UTC(2026, 0, 1, 12, minute, second)).toISOString()
const longAgo = new Date(0)

let fake: FakeGitHub
let gh: GitHub
beforeEach(async () => {
  fake = await startFakeGitHub()
  fake.addRepo('o/api')
  gh = createGitHub({ token, apiUrl: fake.url })
})
afterEach(() => fake.close())

it('lists repos sorted, without archived ones', async () => {
  fake.addRepo('o/web')
  fake.addRepo('o/attic', { isArchived: true })
  fake.addRepo('me/admin')
  expect(await listRepos(gh)).toEqual(['me/admin', 'o/api', 'o/web'])
})

it('maps an open PR', async () => {
  fake.addPr('o/api', { number: 412, title: 'Fix auth', statusCheckRollup: { state: 'FAILURE' } })
  const { prs } = await fetchRepo(gh, 'o/api', longAgo)
  expect(prs).toHaveLength(1)
  expect(prs[0]).toMatchObject({ kind: 'pr', repo: 'o/api', number: 412, title: 'Fix auth', checks: 'FAILURE' })
})

it('reports a merge once, as merged', async () => {
  fake.addPr('o/api', { number: 1, state: 'MERGED', createdAt: at(0), updatedAt: at(6) })
  fake.addEvent('o/api', 1, 'MergedEvent', at(5, 0), 'ana')
  fake.addEvent('o/api', 1, 'ClosedEvent', at(5, 1), 'ana')
  const { prs, events } = await fetchRepo(gh, 'o/api', longAgo)
  expect(prs).toEqual([])
  expect(events.map(e => e.action)).toEqual(['opened', 'merged'])
  expect(events[1]).toMatchObject({ id: `o/api#1:merged:${at(5)}`, actor: 'ana' })
})

it('keeps a real close that came before a reopen and merge', async () => {
  fake.addPr('o/api', { number: 1, state: 'MERGED', createdAt: at(0), updatedAt: at(9) })
  fake.addEvent('o/api', 1, 'ClosedEvent', at(2), 'ana')
  fake.addEvent('o/api', 1, 'ReopenedEvent', at(3), 'ana')
  fake.addEvent('o/api', 1, 'MergedEvent', at(5), 'ana')
  const { events } = await fetchRepo(gh, 'o/api', longAgo)
  expect(events.map(e => e.action)).toEqual(['opened', 'closed', 'reopened', 'merged'])
})

it('shows a deleted account as ghost', async () => {
  fake.addPr('o/api', { number: 1, author: null })
  const { prs, events } = await fetchRepo(gh, 'o/api', longAgo)
  expect(prs[0]?.author).toBe('ghost')
  expect(events[0]?.actor).toBe('ghost')
})

it('loads every page of open PRs, issues and recent events', async () => {
  for (let n = 1; n <= 120; n++) fake.addPr('o/api', { number: n })
  for (let n = 201; n <= 260; n++) fake.addIssue('o/api', { number: n })
  const { prs, issues, events } = await fetchRepo(gh, 'o/api', longAgo)
  expect(prs).toHaveLength(120)
  expect(issues).toHaveLength(60)
  expect(events).toHaveLength(180)
})

it('pages through closed and merged PRs, latest first', async () => {
  for (let n = 1; n <= 59; n++) fake.addPr('o/api', { number: n, state: 'CLOSED', createdAt: at(n) })
  fake.addPr('o/api', { number: 60, state: 'MERGED', createdAt: at(0), updatedAt: at(60) })
  fake.addPr('o/api', { number: 61 })
  fake.addIssue('o/api', { number: 62, state: 'CLOSED' })
  const first = await fetchClosed(gh, 'o/api', 'pr', null)
  expect(first.total).toBe(60)
  expect(first.items).toHaveLength(50)
  expect(first.items[0]).toMatchObject({ kind: 'pr', number: 60, state: 'MERGED' })
  const second = await fetchClosed(gh, 'o/api', 'pr', first.next)
  expect(second.items).toHaveLength(10)
  expect(second.next).toBeNull()
  expect((await fetchClosed(gh, 'o/api', 'issue', null)).items.map(i => i.number)).toEqual([62])
})

it('needs one request for a small repo', async () => {
  fake.addPr('o/api', { number: 1 })
  fake.requests.length = 0
  await fetchRepo(gh, 'o/api', longAgo)
  expect(fake.requests).toHaveLength(1)
})

it('omits events before since', async () => {
  fake.addIssue('o/api', { number: 1, createdAt: at(0), updatedAt: at(30) })
  const { events, issues } = await fetchRepo(gh, 'o/api', new Date(at(10)))
  expect(issues).toHaveLength(1)
  expect(events).toEqual([])
})

it('fetches one item with its whole history', async () => {
  fake.addIssue('o/api', { number: 7, state: 'CLOSED', createdAt: at(0) })
  fake.addEvent('o/api', 7, 'ClosedEvent', at(5), 'sam')
  const found = await fetchItem(gh, 'o/api', 7)
  expect(found?.item).toMatchObject({ kind: 'issue', state: 'CLOSED' })
  expect(found?.events.map(e => e.action)).toEqual(['opened', 'closed'])
})

const talk = () => ({
  comments: { nodes: [{ author: { login: 'ana' }, createdAt: at(9), body: 'Done' }] },
  reviews: {
    nodes: [
      { author: { login: 'sam' }, submittedAt: at(5), body: '', state: 'APPROVED' },
      { author: { login: 'sam' }, submittedAt: at(4), body: '', state: 'COMMENTED' },
      { author: { login: 'me' }, submittedAt: null, body: 'draft', state: 'PENDING' },
    ],
  },
})
it('loads recent comments and reviews with open items, without pending and empty reviews', async () => {
  fake.addPr('o/api', { number: 412, ...talk() })
  fake.addIssue('o/api', { number: 88, comments: talk().comments })
  const { comments } = await fetchRepo(gh, 'o/api', longAgo)
  const expected = [
    { author: 'sam', at: at(5), reviewState: 'APPROVED', own: false },
    { author: 'ana', at: at(9), reviewState: null, own: false },
  ]
  expect(comments.get(412)).toMatchObject(expected)
  expect(comments.get(88)).toMatchObject(expected.slice(1))
  expect((await fetchItem(gh, 'o/api', 412))?.comments).toEqual(comments.get(412))
})

it('gives a comment the same ID in the board and the detail', async () => {
  fake.addPr('o/api', { number: 412, ...talk() })
  const { comments } = await fetchRepo(gh, 'o/api', longAgo)
  const detail = await fetchPrDetail(gh, 'o/api', 412)
  expect(detail.comments.map(c => c.id)).toEqual(comments.get(412)!.map(c => c.id))
  expect(new Set(detail.comments.map(c => c.id)).size).toBe(2)
})

it("knows which items and comments are the user's own", async () => {
  const comments = { nodes: [{ author: { login: 'me' }, createdAt: at(9), body: 'Done' }] }
  fake.addIssue('o/api', { number: 1, author: { login: 'me' }, comments })
  fake.addIssue('o/api', { number: 2 })
  const { issues, ...board } = await fetchRepo(gh, 'o/api', longAgo)
  expect(issues.map(i => [i.number, i.own])).toEqual([[1, true], [2, false]])
  expect(board.comments.get(1)).toMatchObject([{ own: true }])
  expect((await fetchIssueDetail(gh, 'o/api', 1)).comments).toMatchObject([{ own: true }])
})

it('returns null for a deleted item', async () => {
  expect(await fetchItem(gh, 'o/api', 999)).toBeNull()
})

it('marks required checks and orders PR activity', async () => {
  fake.addPr('o/api', {
    number: 412,
    statusCheckRollup: {
      state: 'FAILURE',
      contexts: {
        nodes: [
          { __typename: 'CheckRun', name: 'e2e', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: null, isRequired: true },
          { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SKIPPED', detailsUrl: null, isRequired: false },
          { __typename: 'CheckRun', name: 'unit', status: 'IN_PROGRESS', conclusion: null, detailsUrl: null, isRequired: false },
          { __typename: 'StatusContext', context: 'ci/x', state: 'ERROR', targetUrl: 'https://ci', isRequired: false },
        ],
      },
    },
    comments: { nodes: [{ author: { login: 'ana' }, createdAt: at(9), body: 'Done' }] },
    reviews: {
      nodes: [
        { author: { login: 'sam' }, submittedAt: at(5), body: '', state: 'APPROVED' },
        { author: { login: 'sam' }, submittedAt: at(4), body: '', state: 'COMMENTED' },
        { author: { login: 'me' }, submittedAt: null, body: 'draft', state: 'PENDING' },
      ],
    },
  })
  const detail = await fetchPrDetail(gh, 'o/api', 412)
  expect(detail.checkRuns).toEqual([
    { name: 'e2e', state: 'failed', url: null, required: true },
    { name: 'lint', state: 'ok', url: null, required: false },
    { name: 'unit', state: 'running', url: null, required: false },
    { name: 'ci/x', state: 'failed', url: 'https://ci', required: false },
  ])
  expect(detail.comments.map(c => [c.author, c.reviewState])).toEqual([
    ['sam', 'APPROVED'],
    ['ana', null],
  ])
  expect(detail.mergeMethods).toEqual(['SQUASH', 'MERGE', 'REBASE']) // the user's default first
  expect(detail.mergeQueue).toBe(false)
})

it('fetches an issue with its linked PRs from the same repo', async () => {
  const nodes = [
    { number: 412, repository: { nameWithOwner: 'O/Api' } },
    { number: 7, repository: { nameWithOwner: 'o/web' } },
  ]
  fake.addIssue('o/api', { number: 88, body: 'Loops', closedByPullRequestsReferences: { nodes } })
  expect(await fetchIssueDetail(gh, 'o/api', 88)).toMatchObject({ body: 'Loops', linkedPrs: [412] })
})

it('loads every label for the picker', async () => {
  const repo = fake.repos.get('o/api')!
  repo.labels = Array.from({ length: 150 }, (_, i) => ({ id: `L${i}`, name: `l${i}`, color: 'fff' }))
  repo.users = [{ id: 'U1', login: 'ana' }]
  const pickers = await fetchPickers(gh, 'o/api')
  expect(pickers.labels).toHaveLength(150)
  expect(pickers.assignable).toEqual([{ id: 'U1', login: 'ana' }])
})

it.each(['auth', 'not_found', 'rate_limit', 'rejected', 'network'] as const)('classifies %s errors', async kind => {
  fake.failNext(kind)
  await expect(listRepos(gh)).rejects.toMatchObject({ kind })
})

it('reports an unreachable server as a network error, without the token', async () => {
  const lost = createGitHub({ token, apiUrl: 'http://127.0.0.1:1' })
  const err = await listRepos(lost).catch(e => e)
  expect(err).toMatchObject({ kind: 'network' })
  expect(String(err) + JSON.stringify(err)).not.toContain(token)
})

it('waits for the quota reset only when the quota is used up', async () => {
  fake.failNext('rate_limit') // a short-term limit, with quota left
  await expect(listRepos(gh)).rejects.toMatchObject({ kind: 'rate_limit', retryAt: null })
  fake.useQuota(5000)
  fake.failNext('rate_limit')
  await expect(listRepos(gh)).rejects.toMatchObject({ kind: 'rate_limit', retryAt: expect.any(Date) })
})

it('tracks quota from responses', async () => {
  await listRepos(gh)
  expect(gh.quota).toMatchObject({ limit: 5000 })
  expect(gh.quota!.remaining).toBeLessThan(5000)
})

it('adds up the cost GitHub reports for refresh queries', async () => {
  await fetchRepo(gh, 'o/api', longAgo)
  await fetchRepo(gh, 'o/api', longAgo)
  expect(gh.spent).toBe(4)
})

it('lists repos of every owner, from every page', async () => {
  for (let n = 100; n < 220; n++) fake.addRepo(`me/r${n}`)
  const found = await listRepos(gh)
  expect(found).toHaveLength(121)
  expect(found).toContain('o/api')
  expect(fake.requests).toEqual(['Repos', 'Repos'])
})
