import { existsSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import type { Hono } from 'hono'
import { createApi } from './api.ts'
import { createBoard } from './board.ts'
import { type Config, loadConfig } from './config.ts'
import { openDatabase } from './database.ts'
import { createGitHub } from './github.ts'
import { loadSelection } from './selection.ts'
import { createSync } from './sync.ts'
import { createTracker } from './tracker.ts'
import { createWebhookApp } from './webhook.ts'

const WEB_ROOT = join(import.meta.dirname, '../../dist/web')

export interface RunningServer {
  url: string
  webhookUrl: string
  close(): Promise<void>
}

export async function startServer(config: Config): Promise<RunningServer> {
  const gh = createGitHub(config)
  const board = createBoard(config.org)
  const db = openDatabase(config.dataDir)
  const tracker = createTracker({ db, onChange: board.setUnread })
  const sync = createSync({ gh, board, tracker, org: config.org, minIntervalMs: config.refreshMs })

  const api = createApi({ config, gh, board, sync, tracker })
  if (existsSync(WEB_ROOT)) api.use('/*', serveStatic({ root: WEB_ROOT }))
  const webhooks = createWebhookApp({ secret: config.webhookSecret, org: config.org, sync, board })

  const selected = await loadSelection(config.dataDir)
  const dashboard = await listen(api, config.host, config.port).catch(e => {
    db.close()
    throw e
  })
  // The webhook port is meant to be reached from outside, so it listens on every interface.
  const receiver = await listen(webhooks, '0.0.0.0', config.webhookPort).catch(async e => {
    await close(dashboard)
    db.close()
    throw e
  })

  // Repos appear on the page as they load.
  void sync.setRepos(selected)
  sync.start()

  return {
    url: `http://${config.host === '0.0.0.0' ? '127.0.0.1' : config.host}:${portOf(dashboard)}`,
    webhookUrl: `http://127.0.0.1:${portOf(receiver)}`,
    async close() {
      sync.stop()
      await Promise.all([close(dashboard), close(receiver)])
      // A load still under way can no longer record anything, and only logs that.
      db.close()
    },
  }
}

const listen = (app: Hono, hostname: string, port: number) =>
  new Promise<Server>((resolve, reject) => {
    const server = serve({ fetch: app.fetch, hostname, port }, () => resolve(server)) as Server
    server.on('error', reject)
  })

const close = (server: Server) =>
  new Promise<void>(resolve => {
    server.close(() => resolve())
    // Pages keep their event stream open, which would hold the server up.
    server.closeAllConnections()
  })

const portOf = (server: Server) => (server.address() as AddressInfo).port

async function main() {
  const server = await startServer(loadConfig(process.env))
  console.log(`Dashboard: ${server.url}`)
  console.log(`Webhooks:  ${server.webhookUrl}/webhook`)
  if (!existsSync(WEB_ROOT)) console.log('The page is not built yet. Run "npm run build", or use "npm run dev".')
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void server.close().then(() => process.exit(0)))
  }
}

if (process.argv[1] === import.meta.filename) {
  main().catch(e => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
