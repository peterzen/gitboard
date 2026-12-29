import { createHmac, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { Board } from './board.ts'
import type { Sync } from './sync.ts'

const REMEMBERED_DELIVERIES = 1000

const Repository = z.object({
  repository: z.object({ name: z.string(), owner: z.object({ login: z.string() }) }),
})
const Numbered = z.object({ number: z.number() })
const CheckPayload = z.object({ head_sha: z.string(), pull_requests: z.array(Numbered) })

/** Which items an event is about, by number or by commit. */
type Target = { numbers: number[] } | { sha: string }
const byNumber = (n: { number: number }): Target => ({ numbers: [n.number] })
// Checks on a fork's branch don't name their PR, so fall back to the commit.
const byCheck = (c: z.infer<typeof CheckPayload>): Target =>
  c.pull_requests.length ? { numbers: c.pull_requests.map(p => p.number) } : { sha: c.head_sha }

const EVENTS: Record<string, z.ZodType<Target>> = {
  pull_request: z.object({ pull_request: Numbered }).transform(b => byNumber(b.pull_request)),
  pull_request_review: z.object({ pull_request: Numbered }).transform(b => byNumber(b.pull_request)),
  issues: z.object({ issue: Numbered }).transform(b => byNumber(b.issue)),
  issue_comment: z.object({ issue: Numbered }).transform(b => byNumber(b.issue)),
  check_run: z.object({ check_run: CheckPayload }).transform(b => byCheck(b.check_run)),
  check_suite: z.object({ check_suite: CheckPayload }).transform(b => byCheck(b.check_suite)),
  status: z.object({ sha: z.string() }).transform((b): Target => ({ sha: b.sha })),
}

/** The only app exposed to the internet. A delivery says what to look at; its contents are never shown. */
export function createWebhookApp(deps: { secret: string; sync: Sync; board: Board }): Hono {
  const { secret, sync, board } = deps
  const seen = new Set<string>()
  const app = new Hono()

  app.post('/webhook', bodyLimit({ maxSize: 25 * 1024 * 1024 }), async c => {
    const raw = Buffer.from(await c.req.arrayBuffer())
    if (!isSigned(raw, c.req.header('x-hub-signature-256'), secret)) return c.text('Bad signature', 401)

    const delivery = c.req.header('x-github-delivery') ?? ''
    if (seen.has(delivery)) return c.body(null, 202)
    seen.add(delivery)
    if (seen.size > REMEMBERED_DELIVERIES) seen.delete(seen.values().next().value!)

    handle(c.req.header('x-github-event') ?? '', delivery, raw)
    return c.body(null, 202)
  })

  function handle(event: string, delivery: string, raw: Buffer) {
    const schema = Object.hasOwn(EVENTS, event) ? EVENTS[event] : undefined
    if (!schema) return

    const body = parseJson(raw)
    const source = Repository.safeParse(body).data?.repository
    // GitHub ignores case in names. From here on, the selected spelling is used.
    const full = source && `${source.owner.login}/${source.name}`.toLowerCase()
    const repo = sync.repos().find(r => r.toLowerCase() === full)
    if (source && !repo) return
    const target = schema.safeParse(body).data
    if (!repo || !target) {
      console.warn(`Couldn't read webhook ${event} (delivery ${delivery})`)
      if (repo) void sync.refreshRepo(repo)
      return
    }

    sync.noteWebhook(repo)
    if ('numbers' in target) {
      for (const n of target.numbers) void sync.syncItem(repo, n)
    } else {
      const number = board.findPrByHead(repo, target.sha)
      if (number !== null) void sync.syncItem(repo, number)
    }
  }

  return app
}

function isSigned(body: Buffer, header: string | undefined, secret: string): boolean {
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(body).digest('hex')}`)
  const actual = Buffer.from(header ?? '')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

function parseJson(raw: Buffer): unknown {
  try {
    return JSON.parse(raw.toString('utf8'))
  } catch {
    return null
  }
}
