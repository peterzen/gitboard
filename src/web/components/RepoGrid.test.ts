// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { makeIssue, makePr } from '../../../test/items.ts'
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
  mountWithVuetify(RepoGrid, { props: { repos, org: 'o', attention: false, loaded: true, ...props } })
const names = (w: ReturnType<typeof grid>) => w.findAll('[data-repo]').map(c => c.attributes('data-repo'))

it('orders repos by name, whatever their activity', async () => {
  const w = grid({ repos: [repos[1]!, repos[0]!] })
  expect(names(w)).toEqual(['api', 'web'])
  await w.setProps({ repos: [repo('web', '2026-12-28T13:00:00Z'), repo('new', '2026-12-28T12:00:00Z'), repos[0]!] })
  expect(names(w)).toEqual(['api', 'new', 'web'])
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
  expect(names(grid({ attention: true, repos: [failed, loading] }))).toEqual(['api', 'web'])
})
it('has its own text for loading and for no repos selected', () => {
  expect(grid({ repos: [], loaded: false }).text()).toContain('Loading')
  expect(grid({ repos: [] }).text()).toContain('No repos selected')
})
