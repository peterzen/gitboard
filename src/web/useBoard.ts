import { type Ref, ref, shallowRef } from 'vue'
import { type FeedEvent, type Health, type RepoState, ServerMessage } from '../shared/schema.ts'
import type { UnreadByRepo } from './unread.ts'

const FEED_LIMIT = 500
/** The server sends something at least every 15 s. */
const SILENCE_MS = 40_000
const FIRST_RETRY_MS = 1_000
const LAST_RETRY_MS = 30_000

export interface BoardConnection {
  org: Ref<string>
  repos: Ref<RepoState[]>
  feed: Ref<FeedEvent[]>
  unread: Ref<UnreadByRepo>
  health: Ref<Health>
  /** False until the first snapshot arrives. */
  loaded: Ref<boolean>
  disconnect(): void
}

export function connectBoard(openSource: (url: string) => EventSource): BoardConnection {
  const org = ref('')
  const repos = shallowRef<RepoState[]>([])
  const feed = shallowRef<FeedEvent[]>([])
  const unread = shallowRef<UnreadByRepo>({})
  const health = shallowRef<Health>({ state: 'connecting', reason: null, lastContactAt: null, quota: null })
  const loaded = ref(false)

  let source: EventSource
  let silence: ReturnType<typeof setTimeout>
  let retry: ReturnType<typeof setTimeout>
  let retryMs = FIRST_RETRY_MS

  function connect() {
    source = openSource('/api/events')
    source.onmessage = e => receive(e.data)
    // The browser gives up for good after an error reply, so reconnecting is done here.
    source.onerror = lost
    expectMessage()
  }

  function expectMessage() {
    clearTimeout(silence)
    silence = setTimeout(lost, SILENCE_MS)
  }

  function lost() {
    source.close()
    clearTimeout(silence)
    clearTimeout(retry)
    health.value = { ...health.value, state: 'disconnected', reason: "Can't reach the gitboard server" }
    retry = setTimeout(connect, retryMs)
    retryMs = Math.min(retryMs * 2, LAST_RETRY_MS)
  }

  function receive(data: string) {
    const m = parse(data)
    if (!m) return
    retryMs = FIRST_RETRY_MS
    expectMessage()
    if (m.type === 'snapshot') {
      org.value = m.snapshot.org
      repos.value = m.snapshot.repos
      feed.value = m.snapshot.feed
      unread.value = m.snapshot.unread
      health.value = m.snapshot.health
      loaded.value = true
    } else if (m.type === 'repo') {
      const known = repos.value.some(r => r.name === m.repo.name)
      repos.value = known
        ? repos.value.map(r => (r.name === m.repo.name ? m.repo : r))
        : [...repos.value, m.repo]
    } else if (m.type === 'feed') {
      feed.value = [...m.events, ...feed.value]
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
        .slice(0, FEED_LIMIT)
    } else if (m.type === 'unread') {
      unread.value = { ...unread.value, [m.repo]: m.items }
    } else {
      health.value = m.health
    }
  }

  connect()
  return {
    org,
    repos,
    feed,
    unread,
    health,
    loaded,
    disconnect() {
      source.close()
      clearTimeout(silence)
      clearTimeout(retry)
    },
  }
}

function parse(data: string): ServerMessage | undefined {
  try {
    return ServerMessage.safeParse(JSON.parse(data)).data
  } catch {
    return undefined
  }
}

let shared: BoardConnection | undefined
export const useBoard = () => (shared ??= connectBoard(url => new EventSource(url)))
