// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { makeEvent, makeIssue, makePr } from '../../../test/items.ts'
import { mountWithVuetify } from '../../../test/mount.ts'
import type { RepoState } from '../../shared/schema.ts'
import RepoGrid from './RepoGrid.vue'

const repo = (name: string, updatedAt: string): RepoState => ({
  name,
  prs: [],
  issues: [makeIssue({ repo: name, updatedAt })],
  error: null,
  loaded: true,
})
const repos = [repo('api', '2026-12-28T10:00:00Z'), repo('web', '2026-12-28T11:00:00Z')]
const grid = (props = {}) =>
  mountWithVuetify(RepoGrid, { props: { repos, feed: [], org: 'o', attention: false, loaded: true, ...props } })
const names = (w: ReturnType<typeof grid>) => w.findAll('[data-repo]').map(c => c.attributes('data-repo'))

it('puts the most recently active repo first', () => expect(names(grid())).toEqual(['web', 'api']))
it('counts closed items as activity', () => {
  expect(names(grid({ feed: [makeEvent({ repo: 'api', at: '2026-12-28T12:00:00Z' })] }))).toEqual(['api', 'web'])
})
it('holds the order while the pointer is over the grid', async () => {
  const w = grid()
  await w.get('.repo-grid').trigger('pointerenter')
  await w.setProps({ repos: [repo('api', '2026-12-28T12:00:00Z'), repos[1]!, repo('new', '2026-12-28T13:00:00Z')] })
  expect(names(w)).toEqual(['web', 'api', 'new'])
  await w.get('.repo-grid').trigger('pointerleave')
  expect(names(w)).toEqual(['new', 'api', 'web'])
})
it('drops a removed repo even while the pointer is over the grid', async () => {
  const w = grid()
  await w.get('.repo-grid').trigger('pointerenter')
  await w.setProps({ repos: [repos[0]!] })
  expect(names(w)).toEqual(['api'])
})
it('narrows to repos with PRs needing attention', () => {
  expect(names(grid({ attention: true, repos: [repos[0]!, { ...repos[1]!, prs: [makePr({ repo: 'web' })] }] }))).toEqual([
    'web',
  ])
  expect(grid({ attention: true }).text()).toContain('Nothing needs attention')
})
it('keeps repos that failed or are loading visible while narrowed', () => {
  const failed = { ...repos[0]!, error: 'Not found' }
  const loading = { ...repos[1]!, loaded: false }
  expect(names(grid({ attention: true, repos: [failed, loading] }))).toEqual(['web', 'api'])
})
it('has its own text for loading and for no repos selected', () => {
  expect(grid({ repos: [], loaded: false }).text()).toContain('Loading')
  expect(grid({ repos: [] }).text()).toContain('No repos selected')
})
