import { type Context, Hono, type MiddlewareHandler } from 'hono'
import { secureHeaders } from 'hono/secure-headers'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'
import {
  type ApiError,
  ChangeBody,
  CloseBody,
  DraftBody,
  EditBody,
  ItemKind,
  MergeBody,
  ReopenBody,
  SelectBody,
  type ServerMessage,
  UpdateBranchBody,
} from '../shared/schema.ts'
import { ActionError, createActions } from './actions.ts'
import { fetchAttachment } from './attachments.ts'
import type { Board } from './board.ts'
import type { Config } from './config.ts'
import { type GitHub, GitHubError } from './github.ts'
import { fetchClosed, fetchPickers, listOrgRepos } from './queries.ts'
import { saveSelection } from './selection.ts'
import type { Sync } from './sync.ts'

const HEARTBEAT_MS = 15_000
const STATUS = { head_moved: 409, body_changed: 409, blocked: 409, rejected: 422, not_found: 404, unavailable: 502 } as const

const notFound = (message = 'Not found') => new ActionError({ code: 'not_found', message })

export function createApi(deps: { config: Config; gh: GitHub; board: Board; sync: Sync }): Hono {
  const { config, gh, board, sync } = deps
  const actions = createActions({ gh, org: config.org, sync })
  const app = new Hono()

  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        // Vuetify adds its theme as inline styles.
        styleSrc: ["'self'", "'unsafe-inline'"],
        // Descriptions and comments may contain images hosted anywhere.
        imgSrc: ["'self'", 'data:', 'https:'],
        frameAncestors: ["'none'"],
      },
      xFrameOptions: 'DENY',
      // The dashboard is served over plain HTTP on an internal network.
      strictTransportSecurity: false,
    }),
  )
  app.use('/api/*', guard(config.allowedHosts))

  app.onError((e, c) => {
    if (e instanceof z.ZodError) {
      return c.json({ code: 'rejected', message: 'The request is not valid' } satisfies ApiError, 400)
    }
    const body = toApiError(e)
    return c.json(body, STATUS[body.code])
  })

  app.get('/api/events', c =>
    streamSSE(c, async stream => {
      const send = (m: ServerMessage) => void stream.writeSSE({ data: JSON.stringify(m) })
      send({ type: 'snapshot', snapshot: board.snapshot() })
      const unsubscribe = board.subscribe(send)
      const heartbeat = setInterval(() => send({ type: 'health', health: board.snapshot().health }), HEARTBEAT_MS)
      await new Promise<void>(resolve => stream.onAbort(resolve))
      clearInterval(heartbeat)
      unsubscribe()
    }),
  )

  app.get('/api/repos', async c =>
    c.json({ available: await listOrgRepos(gh, config.org), selected: sync.repos() }),
  )

  app.put('/api/repos', async c => {
    const selected = [...new Set(SelectBody.parse(await json(c)).selected)]
    await saveSelection(config.dataDir, selected)
    // The page hears about each repo as it loads.
    void sync.setRepos(selected)
    return c.body(null, 204)
  })

  /** Only selected repos can be read or changed. */
  const repoOf = (c: Context) => {
    const repo = c.req.param('repo')!
    if (!sync.repos().includes(repo)) throw notFound(`${repo} isn't on the board`)
    return repo
  }
  const itemOf = (c: Context) =>
    [repoOf(c), z.coerce.number().int().positive().parse(c.req.param('number'))] as const

  app.get('/api/pickers/:repo', async c => c.json(await fetchPickers(gh, config.org, repoOf(c))))

  app.get('/api/attachments/:id', c =>
    fetchAttachment(config.webUrl, config.token, z.uuid().parse(c.req.param('id'))),
  )

  app.get('/api/closed/:repo', async c =>
    c.json(
      await fetchClosed(gh, config.org, repoOf(c), ItemKind.parse(c.req.query('kind')), c.req.query('after') ?? null),
    ),
  )

  app.get('/api/items/:repo/:number', async c =>
    c.json(await actions.detail(...itemOf(c), ItemKind.parse(c.req.query('kind')))),
  )
  app.post('/api/items/:repo/:number/labels', async c =>
    c.json(await actions.labels(...itemOf(c), ChangeBody.parse(await json(c)))),
  )
  app.post('/api/items/:repo/:number/assignees', async c =>
    c.json(await actions.assignees(...itemOf(c), ChangeBody.parse(await json(c)))),
  )
  app.post('/api/items/:repo/:number/body', async c =>
    c.json(await actions.body(...itemOf(c), EditBody.parse(await json(c)))),
  )
  app.post('/api/items/:repo/:number/close', async c =>
    c.json(await actions.close(...itemOf(c), CloseBody.parse(await json(c)))),
  )
  app.post('/api/items/:repo/:number/reopen', async c =>
    c.json(await actions.reopen(...itemOf(c), ReopenBody.parse(await json(c)).kind)),
  )
  app.post('/api/items/:repo/:number/draft', async c =>
    c.json(await actions.draft(...itemOf(c), DraftBody.parse(await json(c)))),
  )
  app.post('/api/items/:repo/:number/branch', async c =>
    c.json(await actions.updateBranch(...itemOf(c), UpdateBranchBody.parse(await json(c)))),
  )
  app.post('/api/items/:repo/:number/merge', async c =>
    c.json(await actions.merge(...itemOf(c), MergeBody.parse(await json(c)))),
  )
  app.all('/api/*', () => {
    throw notFound()
  })

  return app
}

/**
 * There is no login, so other websites open in the same browser must not be
 * able to read the board or trigger actions.
 */
function guard(allowedHosts: string[]): MiddlewareHandler {
  return async (c, next) => {
    const host = c.req.header('host') ?? ''
    if (!allowedHosts.includes(hostname(host))) {
      return c.text('This host name is not allowed. Add it to ALLOWED_HOSTS.', 403)
    }
    if (c.req.method !== 'GET') {
      const origin = c.req.header('origin') ?? ''
      const sameOrigin = origin === `http://${host}` || origin === `https://${host}`
      const isJson = /^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')
      if (!sameOrigin || !isJson) return c.text('Request refused', 403)
    }
    await next()
  }
}

function hostname(host: string): string {
  try {
    return new URL(`http://${host}`).hostname
  } catch {
    return ''
  }
}

/** Unreadable bodies become null, which every schema rejects. */
const json = (c: Context): Promise<unknown> => c.req.json().catch(() => null)

function toApiError(e: unknown): ApiError {
  if (e instanceof ActionError) return e.body
  if (e instanceof GitHubError) {
    const code = e.kind === 'not_found' ? 'not_found' : e.kind === 'rejected' ? 'rejected' : 'unavailable'
    return { code, message: e.message }
  }
  console.error(e)
  return { code: 'unavailable', message: 'Something went wrong on the server' }
}
