import { computed, onScopeDispose, type Ref, ref, shallowRef, watch } from 'vue'
import type { ItemKind, ItemReply } from '../shared/schema.ts'
import { api, ApiFailure } from './api.ts'
import { findUnread } from './unread.ts'
import { useBoard } from './useBoard.ts'

const RECHECK_MS = 3_000
const MAX_RECHECKS = 10

/** Runs one action at a time. Resolves to whether it succeeded. */
export type Run = (name: string, work: () => Promise<ItemReply>) => Promise<boolean>

export interface UseDetail {
  detail: Ref<ItemReply | null>
  loadError: Ref<string | null>
  /** The last action's failure. */
  error: Ref<ApiFailure | null>
  pending: Ref<string | null>
  run: Run
  reload(): Promise<void>
}

/** One item's full details, kept current while its modal is open. */
export function useDetail(repo: string, number: number, kind: ItemKind): UseDetail {
  const { repos, unread } = useBoard()
  const detail = shallowRef<ItemReply | null>(null)
  const loadError = ref<string | null>(null)
  const error = shallowRef<ApiFailure | null>(null)
  const pending = ref<string | null>(null)

  let latest = 0
  let rechecks = 0
  let recheck: ReturnType<typeof setTimeout> | undefined

  async function load() {
    clearTimeout(recheck)
    const request = ++latest
    try {
      const loaded = await api.detail(repo, number, kind)
      if (request !== latest) return
      detail.value = loaded
      loadError.value = null
      catchUp()
      // GitHub works out whether a PR can merge only after being asked.
      if (loaded.kind === 'pr' && loaded.state === 'OPEN' && loaded.mergeState === 'UNKNOWN' && rechecks < MAX_RECHECKS) {
        rechecks++
        recheck = setTimeout(load, RECHECK_MS)
      }
    } catch (e) {
      if (request === latest) loadError.value = (e as Error).message
    }
  }

  const onBoard = computed(() => {
    const r = repos.value.find(r => r.name === repo)
    const item = (kind === 'pr' ? r?.prs : r?.issues)?.find(i => i.number === number)
    return JSON.stringify(item ?? null)
  })
  watch(onBoard, () => {
    rechecks = 0
    void load()
  })
  const flagged = computed(() => findUnread(unread.value, repo, number)?.activityId ?? 0)
  let caughtUpTo = 0
  /** Loads again, once, for activity the detail doesn't include. The board can't tell for closed items. */
  function catchUp() {
    if (!detail.value || flagged.value <= Math.max(detail.value.activityId, caughtUpTo)) return
    caughtUpTo = flagged.value
    void load()
  }
  watch(flagged, catchUp)

  let reported: number | null = null
  /** Tells the server what the user has seen. */
  async function report() {
    const shown = detail.value?.activityId
    if (shown === undefined || shown === reported || document.visibilityState !== 'visible') return
    reported = shown
    // If this fails, the next load tries again.
    await api.viewed(repo, number, shown).catch(() => {
      reported = null
    })
  }
  watch(detail, report, { flush: 'sync' })
  document.addEventListener('visibilitychange', report)

  onScopeDispose(() => {
    document.removeEventListener('visibilitychange', report)
    latest++
    clearTimeout(recheck)
  })
  void load()

  return {
    detail,
    loadError,
    error,
    pending,
    reload: load,
    async run(name, work) {
      if (pending.value) return false
      pending.value = name
      error.value = null
      try {
        const result = await work()
        detail.value = result
        // Replaces anything still loading, and follows up on whether a PR can merge.
        rechecks = 0
        void load()
        return true
      } catch (e) {
        error.value = e instanceof ApiFailure ? e : new ApiFailure({ code: 'unavailable', message: (e as Error).message })
        void load()
        return false
      } finally {
        pending.value = null
      }
    },
  }
}
