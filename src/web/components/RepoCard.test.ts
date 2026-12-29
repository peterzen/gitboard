// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { makeIssue, makePr } from '../../../test/items.ts'
import { mountWithVuetify } from '../../../test/mount.ts'
import type { PrStatus, RepoState } from '../../shared/schema.ts'
import { prStatus } from '../../shared/rules.ts'
import RepoCard from './RepoCard.vue'

const base: RepoState = { name: 'o/api', prs: [], issues: [], error: null, loaded: true }
const card = (repo: Partial<RepoState>, props = {}) =>
  mountWithVuetify(RepoCard, { props: { repo: { ...base, ...repo }, attention: false, ...props } })
const rows = (w: ReturnType<typeof card>) => w.findAll('[data-item]').map(r => Number(r.attributes('data-item')))

it('shows total counts and the 3 latest of each', () => {
  const w = card({
    prs: [1, 2, 3, 4, 5].map(number => makePr({ number })),
    issues: [11, 12, 13, 14].map(number => makeIssue({ number })),
  })
  expect(w.text()).toContain('5 PRs')
  expect(w.text()).toContain('4 issues')
  expect(rows(w)).toEqual([1, 2, 3, 11, 12, 13])
  expect(w.findAll('a').some(a => a.attributes('href') === '#/o/api/all')).toBe(true)
})
it('expands to the 15 latest of each, and back', async () => {
  const numbers = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i)
  const w = card({
    prs: numbers(1, 20).map(number => makePr({ number })),
    issues: numbers(101, 20).map(number => makeIssue({ number })),
  })
  const caret = w.get('button[aria-label="Show more"]')
  expect(caret.attributes('aria-expanded')).toBe('false')
  await caret.trigger('click')
  expect(rows(w)).toEqual([...numbers(1, 15), ...numbers(101, 15)])
  const less = w.get('button[aria-label="Show fewer"]')
  expect(less.attributes('aria-expanded')).toBe('true')
  await less.trigger('click')
  expect(rows(w)).toEqual([1, 2, 3, 101, 102, 103])
})
it('has no caret when there is nothing more to show', () => {
  const prs = [1, 2, 3, 4].map(number => makePr({ number }))
  expect(card({ prs: prs.slice(0, 3) }).find('button').exists()).toBe(false)
  expect(card({ prs }).find('button').exists()).toBe(true)
  expect(card({ prs }, { attention: true }).find('button').exists()).toBe(false)
})
it('uses the singular for one', () => {
  expect(card({ prs: [makePr()], issues: [makeIssue()] }).text()).toMatch(/1 PR(?!s).*1 issue(?!s)/s)
})
it('links a PR to its modal and ↗ to the changes tab', () => {
  const [title, changes] = card({ prs: [makePr()] }).get('[data-item="412"]').findAll('a')
  expect(title!.attributes('href')).toBe('#/o/api/pr/412')
  expect(changes!.attributes()).toMatchObject({
    href: 'https://github.com/o/api/pull/412/files',
    target: '_blank',
    rel: 'noopener',
  })
})
it("marks each kind with GitHub's icon", () => {
  const w = card({ prs: [makePr({ number: 1 }), makePr({ number: 2, isDraft: true })], issues: [makeIssue()] })
  const labels = w.findAll('[data-item] svg[role=img]').map(i => i.attributes('aria-label'))
  expect(labels).toEqual(['Open PR', 'Draft PR', 'Open issue'])
})
it('shows tags on issues', () => {
  const w = card({ issues: [makeIssue({ labels: [{ id: 'L1', name: 'bug', color: 'd73a4a' }] })] })
  expect(w.get('[data-item="88"]').text()).toContain('bug')
})
it.each<[Parameters<typeof makePr>[0], PrStatus, string]>([
  [{ isDraft: true }, 'draft', '○ draft'],
  [{ mergeable: 'CONFLICTING' }, 'conflicts', '✗ conflicts'],
  [{ checks: 'FAILURE' }, 'failing', '✗ checks failing'],
  [{ reviewDecision: 'CHANGES_REQUESTED' }, 'changes_requested', '● changes requested'],
  [{ checks: 'PENDING' }, 'running', '◌ checks running'],
  [{}, 'ready', '✓ ready to merge'],
  [{ mergeState: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED' }, 'review_needed', '○ review needed'],
  [{ mergeState: 'UNKNOWN' }, 'checking', '◌ checking'],
  [{ mergeState: 'BLOCKED' }, 'blocked', '✗ blocked'],
])('describes %j', (o, status, text) => {
  expect(prStatus(makePr(o))).toBe(status)
  expect(card({ prs: [makePr(o)] }).text()).toContain(text)
})
it('shows only PRs needing attention, but all of them', () => {
  const prs = [1, 2, 3, 4].map(number => makePr({ number }))
  const w = card({ prs: [...prs, makePr({ number: 5, isDraft: true })], issues: [makeIssue()] }, { attention: true })
  expect(rows(w)).toEqual([1, 2, 3, 4])
})
it('shows a repo error, keeping its items', () => {
  const w = card({ error: 'Not found', issues: [makeIssue()] })
  expect(w.text()).toContain('Not found')
  expect(rows(w)).toEqual([88])
})
it('has its own text for loading and for no open items', () => {
  expect(card({ loaded: false }).text()).toContain('Loading')
  expect(card({}).text()).toContain('No open items')
})
