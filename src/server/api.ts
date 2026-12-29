import { type Context, Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { secureHeaders } from 'hono/secure-headers'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'
import {
  type ApiError,
  AutoMergeBody,
  ChangeBody,
  CloseBody,
  CommentBody,
  DraftBody,
  EditBody,
  ItemKind,
  MAX_UPLOAD_BYTES,
  MergeBody,
  ReopenBody,
  SelectBody,
  type ServerMessage,
  UpdateBranchBody,
  UPLOAD_TYPES,
  ViewedBody,
} from '../shared/schema.ts'
import { ActionError, createActions } from './actions.ts'
import { fetchAttachment, uploadImage } from './attachments.ts'
import type { Board } from './board.ts'
import type { Config } from './config.ts'
import { type GitHub, GitHubError } from './github.ts'
import { fetchClosed, fetchPickers, fetchRepoId, listRepos } from './queries.ts'
import { saveSelection } from './selection.ts'
import type { Sync } from './sync.ts'
import type { Tracker } from './tracker.ts'

const HEARTBEAT_MS = 15_000
const STATUS = { head_moved: 409, body_changed: 409, blocked: 409, rejected: 422, not_found: 404, unavailable: 502 } as const

const notFound = (message = 'Not found') => new ActionError({ code: 'not_found', message })

export function createApi(deps: { config: Config; gh: GitHub; board: Board; sync: Sync; tracker: Tracker }): Hono {
  const { config, gh, board, sync, tracker } = deps
  const actions = createActions({ gh, sync, tracker })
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

  app.get('/api/repos', async c => {
    const selected = sync.repos()
    // A selected repo keeps its spelling, so that it isn't listed twice.
    const spelled = new Map(selected.map(r => [r.toLowerCase(), r]))
    const available = (await listRepos(gh)).map(r => spelled.get(r.toLowerCase()) ?? r)
    return c.json({ available, selected })
  })

  app.put('/api/repos', async c => {
    const selected = [...new Set(SelectBody.parse(await json(c)).selected)]
    await saveSelection(config.dataDir, selected)
    // The page hears about each repo as it loads.
    void sync.setRepos(selected)
    return c.body(null, 204)
  })

  /** Only selected repos can be read or changed. */
  const repoOf = (c: Context) => {
    const repo = `${c.req.param('owner')}/${c.req.param('repo')}`
    if (!sync.repos().includes(repo)) throw notFound(`${repo} isn't on the board`)
    return repo
  }
  const itemOf = (c: Context) =>
    [repoOf(c), z.coerce.number().int().positive().parse(c.req.param('number'))] as const

  app.get('/api/pickers/:owner/:repo', async c => c.json(await fetchPickers(gh, repoOf(c))))

  app.get('/api/attachments/:id', c =>
    fetchAttachment(config.webUrl, config.token, z.uuid().parse(c.req.param('id'))),
  )

  const tooLarge = (c: Context) =>
    c.json({ code: 'rejected', message: 'Images must be at most 10 MB' } satisfies ApiError, 413)
  app.post('/api/uploads/:owner/:repo', bodyLimit({ maxSize: MAX_UPLOAD_BYTES, onError: tooLarge }), async c => {
    const repo = repoOf(c)
    const type = z.enum(UPLOAD_TYPES).parse(c.req.header('content-type'))
    const name = z.string().min(1).max(200).parse(c.req.query('name'))
    const data = await c.req.arrayBuffer()
    const id = await fetchRepoId(gh, repo)
    return c.json(await uploadImage(config.uploadUrl, config.token, id, { name, type, data }))
  })

  app.get('/api/closed/:owner/:repo', async c =>
    c.json(await fetchClosed(gh, repoOf(c), ItemKind.parse(c.req.query('kind')), c.req.query('after') ?? null)),
  )

  app.post('/api/items/:owner/:repo/:number/viewed', async c => {
    tracker.markViewed(...itemOf(c), ViewedBody.parse(await json(c)).activityId)
    return c.body(null, 204)
  })
  app.get('/api/items/:owner/:repo/:number', async c =>
    c.json(await actions.detail(...itemOf(c), ItemKind.parse(c.req.query('kind')))),
  )
  app.post('/api/items/:owner/:repo/:number/labels', async c =>
    c.json(await actions.labels(...itemOf(c), ChangeBody.parse(await json(c)))),
  )
  app.post('/api/items/:owner/:repo/:number/assignees', async c =>
    c.json(await actions.assignees(...itemOf(c), ChangeBody.parse(await json(c)))),
  )
  app.post('/api/items/:owner/:repo/:number/body', async c =>
    c.json(await actions.body(...itemOf(c), EditBody.parse(await json(c)))),
  )
  app.post('/api/items/:owner/:repo/:number/comment', async c =>
    c.json(await actions.comment(...itemOf(c), CommentBody.parse(await json(c)))),
  )
  app.post('/api/items/:owner/:repo/:number/close', async c =>
    c.json(await actions.close(...itemOf(c), CloseBody.parse(await json(c)))),
  )
  app.post('/api/items/:owner/:repo/:number/reopen', async c =>
    c.json(await actions.reopen(...itemOf(c), ReopenBody.parse(await json(c)).kind)),
  )
  app.post('/api/items/:owner/:repo/:number/draft', async c =>
    c.json(await actions.draft(...itemOf(c), DraftBody.parse(await json(c)))),
  )
  app.post('/api/items/:owner/:repo/:number/branch', async c =>
    c.json(await actions.updateBranch(...itemOf(c), UpdateBranchBody.parse(await json(c)))),
  )
  app.post('/api/items/:owner/:repo/:number/merge', async c =>
    c.json(await actions.merge(...itemOf(c), MergeBody.parse(await json(c)))),
  )
  app.post('/api/items/:owner/:repo/:number/auto-merge', async c =>
    c.json(await actions.autoMerge(...itemOf(c), AutoMergeBody.parse(await json(c)))),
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
      const type = c.req.header('content-type') ?? ''
      // Neither can be sent by another site's plain form.
      const expected = c.req.path.startsWith('/api/uploads/')
        ? UPLOAD_TYPES.includes(type)
        : /^application\/json\s*(;|$)/i.test(type)
      if (!sameOrigin || !expected) return c.text('Request refused', 403)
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
