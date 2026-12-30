import { mkdtemp, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { loadSelection, saveSelection } from './selection.ts'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gitboard-'))
})

it('round-trips the selection, creating the folder', async () => {
  const nested = join(dir, 'data')
  await saveSelection(nested, ['o/api', 'o/web'])
  expect(await loadSelection(nested)).toEqual(['o/api', 'o/web'])
  expect(await readdir(nested)).toEqual(['selection.json'])
})
it('starts empty without a file', async () => {
  expect(await loadSelection(dir)).toEqual([])
})
it.each(['{oops', '{"a":1}', '[1]'])('survives a corrupt file: %s', async text => {
  await writeFile(join(dir, 'selection.json'), text)
  expect(await loadSelection(dir)).toEqual([])
})
it('drops names saved without an owner, and says so', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await writeFile(join(dir, 'selection.json'), '["api","o/web"]')
  expect(await loadSelection(dir)).toEqual(['o/web'])
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('api'))
  warn.mockRestore()
})
