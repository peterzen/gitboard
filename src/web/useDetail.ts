import { computed, onScopeDispose, type Ref, ref, shallowRef, watch } from 'vue'
import type { Detail, ItemKind } from '../shared/schema.ts'
import { api, ApiFailure } from './api.ts'
import { useBoard } from './useBoard.ts'

const RECHECK_MS = 3_000
const MAX_RECHECKS = 10

/** Runs one action at a time. Resolves to whether it succeeded. */
export type Run = (name: string, work: () => Promise<Detail>) => Promise<boolean>

export interface UseDetail {
  detail: Ref<Detail | null>
  loadError: Ref<string | null>
  /** The last action's failure. */
  error: Ref<ApiFailure | null>
  pending: Ref<string | null>
  run: Run
  reload(): Promise<void>
}

/** One item's full details, kept current while its modal is open. */
export function useDetail(repo: string, number: number, kind: ItemKind): UseDetail {
  const { repos } = useBoard()
  const detail = shallowRef<Detail | null>(null)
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
  onScopeDispose(() => {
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
