import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, it, vi } from 'vitest'
import { openDatabase } from './database.ts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gitboard-'))
})
const file = () => join(dir, 'gitboard.db')

it('keeps data between opens', () => {
  const first = openDatabase(join(dir, 'new', 'folder'))
  first.exec("INSERT INTO entity (type, key, state) VALUES ('repo', 'api', '{}')")
  first.close()
  const second = openDatabase(join(dir, 'new', 'folder'))
  expect(second.prepare('SELECT key FROM entity').all()).toEqual([{ key: 'api' }])
  second.close()
})
it('sets a damaged file aside', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  writeFileSync(file(), 'not a database '.repeat(100))
  const db = openDatabase(dir)
  expect(db.prepare('SELECT * FROM entity').all()).toEqual([])
  expect(existsSync(`${file()}.broken`)).toBe(true)
  expect(warn).toHaveBeenCalledOnce()
  db.close()
  warn.mockRestore()
})
it('sets a file aside that is damaged further in', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const db = openDatabase(dir)
  for (let i = 0; i < 500; i++) db.prepare("INSERT INTO entity (type, key, state) VALUES ('issue', ?, '{}')").run(`api#${i}`)
  db.close()
  const bytes = readFileSync(file())
  writeFileSync(file(), bytes.fill(0xff, bytes.length - 4096))
  const fresh = openDatabase(dir)
  expect(fresh.prepare('SELECT * FROM entity').all()).toEqual([])
  expect(existsSync(`${file()}.broken`)).toBe(true)
  fresh.close()
  warn.mockRestore()
})
it("works without saving when the file can't be opened", () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  mkdirSync(file())
  const db = openDatabase(dir)
  expect(db.prepare('SELECT * FROM entity').all()).toEqual([])
  expect(warn).toHaveBeenCalledOnce()
  db.close()
  warn.mockRestore()
})
it('refuses a newer database', () => {
  const newer = new DatabaseSync(file())
  newer.exec('PRAGMA user_version = 2')
  newer.close()
  expect(() => openDatabase(dir)).toThrow(/newer gitboard/)
  expect(existsSync(`${file()}.broken`)).toBe(false)
})
