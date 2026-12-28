import { z } from 'zod'
import type { Health } from '../shared/schema.ts'

export type GitHubErrorKind = 'auth' | 'not_found' | 'rate_limit' | 'rejected' | 'network'

export class GitHubError extends Error {
  constructor(
    readonly kind: GitHubErrorKind,
    message: string,
    readonly retryAt: Date | null = null,
  ) {
    super(message)
    this.name = 'GitHubError'
  }
}

export interface GitHub {
  query<T>(schema: z.ZodType<T>, query: string, variables: Record<string, unknown>): Promise<T>
  /** From the latest response. */
  readonly quota: Health['quota']
  /** Points used so far by queries that ask for `rateLimit { cost }`. */
  readonly spent: number
}

const Cost = z.object({ rateLimit: z.object({ cost: z.number() }) })

const Body = z.object({
  data: z.unknown().optional(),
  message: z.string().optional(),
  errors: z.array(z.object({ type: z.string().optional(), message: z.string() })).optional(),
})

export function createGitHub(opts: { token: string; apiUrl: string }): GitHub {
  let quota: Health['quota'] = null
  let spent = 0

  return {
    get quota() {
      return quota
    },
    get spent() {
      return spent
    },

    async query(schema, query, variables) {
      let res: Response
      let text: string
      try {
        res = await fetch(`${opts.apiUrl}/graphql`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${opts.token}`,
            'content-type': 'application/json',
            'user-agent': 'gitboard',
          },
          body: JSON.stringify({ query, variables }),
          signal: AbortSignal.timeout(30_000),
        })
        text = await res.text()
      } catch {
        // The original error can carry request details, so it is not passed on.
        throw new GitHubError('network', "Can't reach GitHub")
      }

      quota = readQuota(res.headers) ?? quota
      const body = Body.safeParse(parseJson(text)).data
      const error = classify(res, body, quota)
      if (error) throw error
      spent += Cost.safeParse(body!.data).data?.rateLimit.cost ?? 0
      return schema.parse(body!.data)
    },
  }
}

function classify(
  res: Response,
  body: z.infer<typeof Body> | undefined,
  quota: Health['quota'],
): GitHubError | null {
  const message = body?.errors?.map(e => e.message).join('; ') || body?.message || `GitHub replied ${res.status}`
  if (res.status === 401) return new GitHubError('auth', `GitHub rejected the token: ${message}`)

  const retryAfter = res.headers.get('retry-after')
  const limited =
    res.status === 429 ||
    retryAfter !== null ||
    (res.status === 403 && /rate limit/i.test(message)) ||
    body?.errors?.some(e => e.type === 'RATE_LIMITED' || e.type === 'RATE_LIMIT')
  if (limited) {
    // Short-term limits also apply while quota is left. Those pass well before the quota resets.
    const usedUp = quota?.remaining === 0
    const retryAt = retryAfter
      ? new Date(Date.now() + Number(retryAfter) * 1000)
      : usedUp
        ? new Date(quota!.resetAt)
        : null
    return new GitHubError('rate_limit', `GitHub rate limit reached: ${message}`, retryAt)
  }
  if (res.status === 403) return new GitHubError('auth', `GitHub refused access: ${message}`)
  if (!res.ok || !body) return new GitHubError('network', `GitHub is unavailable (${res.status})`)
  if (body.errors?.length) {
    const missing = body.errors.every(e => e.type === 'NOT_FOUND')
    return new GitHubError(missing ? 'not_found' : 'rejected', message)
  }
  return null
}

function readQuota(headers: Headers): Health['quota'] {
  const remaining = headers.get('x-ratelimit-remaining')
  const limit = headers.get('x-ratelimit-limit')
  const reset = headers.get('x-ratelimit-reset')
  if (remaining === null || limit === null || reset === null) return null
  return {
    remaining: Number(remaining),
    limit: Number(limit),
    resetAt: new Date(Number(reset) * 1000).toISOString(),
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
