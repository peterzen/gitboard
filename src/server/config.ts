import { z } from 'zod'

export interface Config {
  token: string
  org: string
  webhookSecret: string
  host: string
  port: number
  webhookPort: number
  /** Names the dashboard may be opened by. Guards against DNS rebinding. */
  allowedHosts: string[]
  apiUrl: string
  /** Where uploaded images are fetched from. */
  webUrl: string
  /** Where images are uploaded to. GitHub Enterprise Server has no such service. */
  uploadUrl: string | null
  dataDir: string
  refreshMs: number
}

const required = z.string({ error: 'is required' }).min(1, 'is required')
const port = (fallback: number) => z.coerce.number().int().min(0).max(65535).default(fallback)

const Env = z.object({
  GITHUB_TOKEN: required,
  GITHUB_ORG: required,
  GITHUB_WEBHOOK_SECRET: required,
  HOST: z.string().default('127.0.0.1'),
  PORT: port(4000),
  WEBHOOK_PORT: port(4001),
  ALLOWED_HOSTS: z.string().default(''),
  GITHUB_API_URL: z.url().default('https://api.github.com'),
  DATA_DIR: z.string().default('data'),
  REFRESH_SECONDS: z.coerce
    .number({ error: 'must be a whole number' })
    .int('must be a whole number')
    .min(10, 'must be at least 10')
    .default(60),
})

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const set = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ''))
  const parsed = Env.safeParse(set)
  if (!parsed.success) {
    // Names and messages only. Never echo values: one of them is the token.
    const lines = parsed.error.issues.map(i => `  ${i.path.join('.')} ${i.message}`)
    throw new Error(`Invalid settings:\n${lines.join('\n')}`)
  }
  const e = parsed.data
  const isGitHubCom = new URL(e.GITHUB_API_URL).hostname === 'api.github.com'
  const extra = e.ALLOWED_HOSTS.split(',').map(h => h.trim().toLowerCase()).filter(Boolean)
  return {
    token: e.GITHUB_TOKEN,
    org: e.GITHUB_ORG,
    webhookSecret: e.GITHUB_WEBHOOK_SECRET,
    host: e.HOST,
    port: e.PORT,
    webhookPort: e.WEBHOOK_PORT,
    allowedHosts: [...new Set(['localhost', '127.0.0.1', e.HOST.toLowerCase(), ...extra])],
    apiUrl: e.GITHUB_API_URL,
    // The token must only ever go to the GitHub it belongs to.
    webUrl: isGitHubCom ? 'https://github.com' : new URL(e.GITHUB_API_URL).origin,
    uploadUrl: isGitHubCom ? 'https://uploads.github.com' : null,
    dataDir: e.DATA_DIR,
    refreshMs: e.REFRESH_SECONDS * 1000,
  }
}
