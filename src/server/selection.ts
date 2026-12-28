import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

const file = (dataDir: string) => join(dataDir, 'selection.json')

export async function loadSelection(dataDir: string): Promise<string[]> {
  try {
    return z.array(z.string()).parse(JSON.parse(await readFile(file(dataDir), 'utf8')))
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
