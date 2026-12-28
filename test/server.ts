import { createHmac } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Config } from '../src/server/config.ts'
import { startServer } from '../src/server/index.ts'
import { saveSelection } from '../src/server/selection.ts'
import { ServerMessage } from '../src/shared/schema.ts'
import { startFakeGitHub } from './fake-github.ts'

export const TOKEN = 'ghp_test_token_value'

/** The real server on free ports, talking to a fake GitHub with one repo, `api`. */
export async function startTestServer(overrides: Partial<Config> = {}) {
  const fake = await startFakeGitHub()
  fake.addRepo('api')
  const dataDir = await mkdtemp(join(tmpdir(), 'gitboard-'))
  await saveSelection(dataDir, ['api'])
  const server = await startServer({
    token: TOKEN,
    org: 'o',
    webhookSecret: 'secret',
    host: '127.0.0.1',
    port: 0,
    webhookPort: 0,
    allowedHosts: ['127.0.0.1', 'localhost'],
    apiUrl: fake.url,
    webUrl: fake.url,
    uploadUrl: fake.url,
    dataDir,
    refreshMs: 60_000,
    ...overrides,
  })
  let deliveries = 0

  return {
    ...server,
    fake,
    dataDir,

    post: (path: string, body: unknown, method = 'POST') =>
      fetch(server.url + path, {
        method,
        headers: { 'content-type': 'application/json', origin: server.url },
        body: JSON.stringify(body),
      }),

    webhook(event: string, body: object) {
      const text = JSON.stringify({ repository: { name: 'api', owner: { login: 'o' } }, ...body })
      return fetch(`${server.webhookUrl}/webhook`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-github-event': event,
          'x-github-delivery': `d${++deliveries}`,
          'x-hub-signature-256': `sha256=${createHmac('sha256', 'secret').update(text).digest('hex')}`,
        },
        body: text,
      })
    },

    /** A request with exact headers, including ones fetch won't set. */
    raw: (path: string, method: string, headers: Record<string, string>, body = '') =>
      new Promise<number>((resolve, reject) => {
        const req = request(server.url + path, { method, headers }, res => {
          res.resume()
          res.on('end', () => resolve(res.statusCode!))
        })
        req.on('error', reject)
        req.end(body)
      }),

    /** Reads the event stream, one message at a time. */
    async stream() {
      const abort = new AbortController()
      const res = await fetch(`${server.url}/api/events`, { signal: abort.signal })
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ''
      return {
        async next(): Promise<ServerMessage> {
          while (!buffer.includes('\n\n')) {
            const { value, done } = await reader.read()
            if (done) throw new Error('Stream ended')
            buffer += value
          }
          const end = buffer.indexOf('\n\n')
          const chunk = buffer.slice(0, end)
          buffer = buffer.slice(end + 2)
          return ServerMessage.parse(JSON.parse(chunk.replace(/^data: ?/gm, '')))
        },
        async until(matches: (m: ServerMessage) => boolean): Promise<ServerMessage> {
          for (;;) {
            const m = await this.next()
            if (matches(m)) return m
          }
        },
        close: () => abort.abort(),
      }
    },

    async stop() {
      await server.close()
      await fake.close()
    },
  }
}
export type TestServer = Awaited<ReturnType<typeof startTestServer>>
