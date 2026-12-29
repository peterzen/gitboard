import { mkdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const VERSION = 1
/** How long to wait for another process, such as one still shutting down. */
const BUSY_MS = 2000

const SCHEMA = `
CREATE TABLE entity (          -- anything trackable
  id        INTEGER PRIMARY KEY,
  type      TEXT NOT NULL,     -- repo, pr, issue, comment, review
  key       TEXT NOT NULL,     -- 'owner/api', 'owner/api#412', or GitHub's id
  parent_id INTEGER REFERENCES entity(id) ON DELETE CASCADE,
  state     TEXT NOT NULL,     -- JSON: last known tracked fields
  UNIQUE (type, key)
);
CREATE INDEX entity_parent ON entity (parent_id);
CREATE TABLE activity (        -- what happened, append-only
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_id INTEGER NOT NULL REFERENCES entity(id) ON DELETE CASCADE,
  field     TEXT,              -- status, labels; null = created
  old_value TEXT,              -- JSON
  new_value TEXT,              -- JSON
  actor     TEXT,              -- null if unknown
  own       INTEGER NOT NULL DEFAULT 0,  -- 1 = done by the user
  at        TEXT NOT NULL
);
CREATE INDEX activity_entity ON activity (entity_id, id);
CREATE TABLE view (            -- what the user has seen
  entity_id        INTEGER PRIMARY KEY REFERENCES entity(id) ON DELETE CASCADE,
  first_viewed_at  TEXT NOT NULL,
  last_viewed_at   TEXT NOT NULL,
  seen_activity_id INTEGER NOT NULL
);`

class NewerVersionError extends Error {}
class DamagedError extends Error {}

/**
 * Opens the activity database, creating it if needed. If that's impossible,
 * activity is tracked only until the next restart: the board matters more.
 */
export function openDatabase(dataDir: string): DatabaseSync {
  const path = join(dataDir, 'gitboard.db')
  try {
    return openFile(dataDir, path)
  } catch (e) {
    if (e instanceof NewerVersionError) throw e
    console.warn(`Couldn't open ${path}, so what you viewed is forgotten at the next restart: ${(e as Error).message}`)
    return open(':memory:')
  }
}

function openFile(dataDir: string, path: string): DatabaseSync {
  mkdirSync(dataDir, { recursive: true })
  try {
    return open(path)
  } catch (e) {
    if (!isDamaged(e)) throw e
    console.warn(`${path} is damaged. Keeping it as ${path}.broken and starting over`)
    renameSync(path, `${path}.broken`)
    // Left in place, these would be applied to the new file.
    for (const suffix of ['-wal', '-shm']) rmSync(path + suffix, { force: true })
    return open(path)
  }
}

function open(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { timeout: BUSY_MS })
  try {
    const version = db.prepare('PRAGMA user_version').get()!.user_version as number
    if (version > VERSION) throw new NewerVersionError('gitboard.db was made by a newer gitboard')
    db.exec('PRAGMA journal_mode = WAL')
    if (version === 0) db.exec(`BEGIN; ${SCHEMA} PRAGMA user_version = ${VERSION}; COMMIT`)
    // Opening reads only the first page, so damage further in would go unnoticed.
    const { quick_check: found } = db.prepare('PRAGMA quick_check(1)').get()!
    if (found !== 'ok') throw new DamagedError(String(found))
    // Fails now if the file can't be written.
    db.exec('BEGIN IMMEDIATE; COMMIT')
    return db
  } catch (e) {
    db.close()
    throw e
  }
}

const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26
/** The low byte is the main error code. */
const isDamaged = (e: unknown) =>
  e instanceof DamagedError ||
  [SQLITE_CORRUPT, SQLITE_NOTADB].includes(Number((e as { errcode?: number }).errcode) & 0xff)
