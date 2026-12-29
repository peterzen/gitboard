import { afterEach, beforeEach, expect, it } from 'vitest'
import { startTestServer, type TestServer } from '../../test/server.ts'

let s: TestServer
const names = () => s.fake.mutations.map(m => m.name)
const input = () => s.fake.mutations[0]!.input
const issue = (action: string, body: object = {}) => s.post(`/api/items/o/api/88/${action}`, { kind: 'issue', ...body })
const pr = (action: string, body: object = {}) => s.post(`/api/items/o/api/412/${action}`, { kind: 'pr', ...body })
const merge = (body: object = {}) =>
  s.post('/api/items/o/api/412/merge', { method: 'SQUASH', headOid: 'abc', baseRef: 'main', commitCount: 1, ...body })
const rawPr = () => s.fake.repos.get('o/api')!.items.get(412)!

beforeEach(async () => {
  s = await startTestServer()
  const repo = s.fake.repos.get('o/api')!
  repo.labels = [
    { id: 'L1', name: 'bug', color: 'd73a4a' },
    { id: 'L2', name: 'auth', color: '0075ca' },
  ]
  repo.users = [{ id: 'U1', login: 'ana' }]
  s.fake.addIssue('o/api', { number: 71 })
  s.fake.addIssue('o/api', { number: 88, labels: { nodes: [repo.labels[1]] } })
  s.fake.addPr('o/api', { number: 412 })
})
afterEach(() => s.stop())

it('sends only label changes and returns the result', async () => {
  const res = await issue('labels', { add: ['L1'], remove: ['L2'] })
  expect(names()).toEqual(['addLabelsToLabelable', 'removeLabelsFromLabelable'])
  expect(input()).toEqual({ labelableId: 'ISSUE_88', labelIds: ['L1'] })
  expect((await res.json()).labels.map((l: { name: string }) => l.name)).toEqual(['bug'])
})
it('sends nothing when nothing changed', async () => {
  expect((await issue('labels', { add: [], remove: [] })).status).toBe(200)
  expect(names()).toEqual([])
})
it('sets assignees on a PR', async () => {
  const res = await pr('assignees', { add: ['U1'], remove: [] })
  expect(input()).toEqual({ assignableId: 'PR_412', assigneeIds: ['U1'] })
  expect((await res.json()).assignees).toEqual([{ id: 'U1', login: 'ana' }])
})
it.each(['COMPLETED', 'NOT_PLANNED'])('closes as %s', async reason => {
  expect((await (await issue('close', { reason })).json()).state).toBe('CLOSED')
  expect(input()).toEqual({ issueId: 'ISSUE_88', stateReason: reason })
})
it('closes as duplicate using the other issue ID', async () => {
  await issue('close', { reason: 'DUPLICATE', duplicateOf: 71 })
  expect(input()).toEqual({ issueId: 'ISSUE_88', stateReason: 'DUPLICATE', duplicateIssueId: 'ISSUE_71' })
})
it.each([
  [999, /#999/],
  [88, /itself/],
])('refuses to close as a duplicate of #%i', async (duplicateOf, message) => {
  const res = await issue('close', { reason: 'DUPLICATE', duplicateOf })
  expect(res.status).toBe(422)
  expect(await res.json()).toMatchObject({ code: 'rejected', message: expect.stringMatching(message) })
  expect(names()).toEqual([])
})
it('comments on an issue and on a PR', async () => {
  expect((await (await issue('comment', { body: 'Hi' })).json()).comments).toMatchObject([{ author: 'me', body: 'Hi' }])
  expect((await (await pr('comment', { body: 'Yo' })).json()).comments).toMatchObject([{ author: 'me', body: 'Yo' }])
  expect(s.fake.mutations.map(m => m.input)).toEqual([
    { subjectId: 'ISSUE_88', body: 'Hi' },
    { subjectId: 'PR_412', body: 'Yo' },
  ])
})
it('refuses an empty comment', async () => {
  expect((await issue('comment', { body: ' \n' })).status).toBe(400)
  expect(names()).toEqual([])
})
it('edits the description of an issue and of a PR', async () => {
  expect((await (await issue('body', { body: 'New', was: '' })).json()).body).toBe('New')
  expect((await (await pr('body', { body: 'Newer', was: '' })).json()).body).toBe('Newer')
  expect(s.fake.mutations).toEqual([
    { name: 'updateIssue', input: { id: 'ISSUE_88', body: 'New' } },
    { name: 'updatePullRequest', input: { pullRequestId: 'PR_412', body: 'Newer' } },
  ])
})
it("refuses to overwrite someone else's description", async () => {
  rawPr().body = 'Theirs'
  const res = await pr('body', { body: 'Mine', was: '' })
  expect(res.status).toBe(409)
  expect(await res.json()).toMatchObject({ code: 'body_changed' })
  expect(names()).toEqual([])
})
it('closes and reopens a PR, and reopens an issue', async () => {
  await pr('close')
  await pr('reopen')
  await issue('reopen')
  expect(names()).toEqual(['closePullRequest', 'reopenPullRequest', 'reopenIssue'])
})
it.each(['MERGE', 'REBASE'])('updates a branch by %s', async method => {
  rawPr().mergeStateStatus = 'BEHIND'
  const res = await s.post('/api/items/o/api/412/branch', { method, headOid: 'abc' })
  expect(s.fake.mutations).toEqual([
    { name: 'updatePullRequestBranch', input: { pullRequestId: 'PR_412', expectedHeadOid: 'abc', updateMethod: method } },
  ])
  expect(await res.json()).toMatchObject({ headOid: 'updated', mergeState: 'CLEAN' })
})
it('converts a PR to a draft and marks it ready again', async () => {
  expect((await (await s.post('/api/items/o/api/412/draft', { draft: true })).json()).isDraft).toBe(true)
  expect((await (await s.post('/api/items/o/api/412/draft', { draft: false })).json()).isDraft).toBe(false)
  expect(s.fake.mutations).toEqual([
    { name: 'convertPullRequestToDraft', input: { pullRequestId: 'PR_412' } },
    { name: 'markPullRequestReadyForReview', input: { pullRequestId: 'PR_412' } },
  ])
})
it('refuses to update a branch that moved', async () => {
  const res = await s.post('/api/items/o/api/412/branch', { method: 'REBASE', headOid: 'o/old' })
  expect(res.status).toBe(409)
  expect(await res.json()).toMatchObject({ code: 'head_moved' })
  expect(names()).toEqual([])
})
it('merges the commit the user saw', async () => {
  const res = await merge()
  expect(input()).toEqual({ pullRequestId: 'PR_412', expectedHeadOid: 'abc', mergeMethod: 'SQUASH' })
  expect((await res.json()).state).toBe('MERGED')
})
it('refuses when commits arrived', async () => {
  Object.assign(rawPr(), { headRefOid: 'def' })
  rawPr().commits.totalCount = 3
  const res = await merge()
  expect(res.status).toBe(409)
  expect(await res.json()).toMatchObject({ code: 'head_moved', newCommits: 2 })
  expect(names()).toEqual([])
})
it('refuses when the PR now targets another branch', async () => {
  rawPr().baseRefName = 'release'
  const res = await merge()
  expect(res.status).toBe(409)
  expect(await res.json()).toMatchObject({ code: 'head_moved', message: 'This PR now targets release instead of main.' })
  expect(names()).toEqual([])
})
it('says a change was made when only reading it back failed', async () => {
  s.fake.afterMutation = () => s.fake.failNext('network', undefined, 'PrDetail')
  const res = await merge()
  expect(names()).toEqual(['mergePullRequest'])
  expect(await res.json()).toMatchObject({ message: expect.stringMatching(/^Done on GitHub/) })
})
it('reports commits that arrived at the last moment', async () => {
  s.fake.failNext('rejected', 'Head branch was modified. Review and try the merge again.', 'mergePullRequest')
  const res = await merge()
  expect(res.status).toBe(409)
  expect((await res.json()).code).toBe('head_moved')
})
it('refuses a blocked PR without asking GitHub', async () => {
  rawPr().mergeStateStatus = 'BLOCKED'
  rawPr().statusCheckRollup = {
    state: 'FAILURE',
    contexts: {
      nodes: [
        { __typename: 'CheckRun', name: 'e2e', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: null, isRequired: true },
      ],
    },
  }
  const res = await merge()
  expect(res.status).toBe(409)
  expect(await res.json()).toMatchObject({ code: 'blocked', message: 'A required check failed' })
  expect(names()).toEqual([])
})
it('refuses a merge method the repo does not allow', async () => {
  s.fake.repos.get('o/api')!.settings.squashMergeAllowed = false
  expect((await (await merge()).json()).code).toBe('blocked')
  expect(names()).toEqual([])
})
it("passes on GitHub's own message", async () => {
  s.fake.failNext('rejected', 'Label does not exist', 'addLabelsToLabelable')
  const res = await issue('labels', { add: ['nope'], remove: [] })
  expect(res.status).toBe(422)
  expect(await res.json()).toEqual({ code: 'rejected', message: 'Label does not exist' })
})
it('says when GitHub is unavailable', async () => {
  s.fake.failNext('network', undefined, 'IssueDetail')
  const res = await issue('reopen')
  expect(res.status).toBe(502)
  expect((await res.json()).code).toBe('unavailable')
})
it('updates the board after an action', async () => {
  const stream = await s.stream()
  await issue('close', { reason: 'COMPLETED' })
  const m = await stream.until(m => m.type === 'feed' && m.events.some(e => e.action === 'closed'))
  expect(m).toMatchObject({ events: expect.arrayContaining([expect.objectContaining({ number: 88 })]) })
  stream.close()
})

const autoMerge = (body: object = {}) =>
  s.post('/api/items/o/api/412/auto-merge', { enabled: true, method: 'SQUASH', headOid: 'abc', baseRef: 'main', commitCount: 1, ...body })
const waiting = () => Object.assign(rawPr(), { mergeStateStatus: 'BLOCKED', viewerCanEnableAutoMerge: true })
it('turns auto-merge on for the commit the user saw, and off again', async () => {
  waiting()
  expect(await (await autoMerge()).json()).toMatchObject({
    state: 'OPEN',
    autoMerge: { method: 'SQUASH', enabledBy: 'me' },
    canDisableAutoMerge: true,
  })
  const off = await s.post('/api/items/o/api/412/auto-merge', { enabled: false })
  expect(await off.json()).toMatchObject({ autoMerge: null, canEnableAutoMerge: true })
  expect(s.fake.mutations).toEqual([
    { name: 'enablePullRequestAutoMerge', input: { pullRequestId: 'PR_412', expectedHeadOid: 'abc', mergeMethod: 'SQUASH' } },
    { name: 'disablePullRequestAutoMerge', input: { pullRequestId: 'PR_412' } },
  ])
})
it.each([
  [{ headOid: 'o/old' }, 'head_moved'],
  [{ baseRef: 'release' }, 'head_moved'],
  [{ method: 'REBASE' }, 'blocked'],
])('refuses auto-merge for %j', async (body, code) => {
  waiting()
  s.fake.repos.get('o/api')!.settings.rebaseMergeAllowed = false
  const res = await autoMerge(body)
  expect(res.status).toBe(409)
  expect((await res.json()).code).toBe(code)
  expect(names()).toEqual([])
})
it('refuses auto-merge when it is not available', async () => {
  const res = await autoMerge() // can be merged right away
  expect(await res.json()).toMatchObject({ code: 'blocked', message: "Auto-merge isn't available for this PR now" })
  expect(names()).toEqual([])
})
