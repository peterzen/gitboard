import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { RepoName } from '../shared/schema.ts'

const file = (dataDir: string) => join(dataDir, 'selection.json')

export async function loadSelection(dataDir: string): Promise<string[]> {
  try {
    const saved = z.array(z.string()).parse(JSON.parse(await readFile(file(dataDir), 'utf8')))
    // Older versions saved names without their owner, which can't be loaded.
    const valid = saved.filter(repo => RepoName.safeParse(repo).success)
    const dropped = saved.filter(repo => !valid.includes(repo))
    if (dropped.length) {
      console.warn(`No longer watching ${dropped.join(', ')}: saved without an owner. Select them again in the Repos menu.`)
    }
    return valid
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`Ignoring ${file(dataDir)}: it isn't a readable list of repos`)
    }
    return []
  }
}

export async function saveSelection(dataDir: string, repos: string[]): Promise<void> {
  await mkdir(dataDir, { recursive: true })
  // Rename last, so a crash never leaves a half-written file.
  const temporary = `${file(dataDir)}.tmp`
  await writeFile(temporary, JSON.stringify(repos))
  await rename(temporary, file(dataDir))
}
