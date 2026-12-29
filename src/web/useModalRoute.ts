import { type Ref, ref } from 'vue'

export type OpenModal =
  | { repo: string; view: 'pr' | 'issue'; number: number }
  | { repo: string; view: 'all' }
export type ModalRoute = OpenModal | null

/** The open modal lives in the address bar, so it can be linked to and reloaded. */
export function routeFor(hash: string): ModalRoute {
  const [, repo, view, number] = /^#\/([\w.-]+\/[\w.-]+)\/(pr|issue|all)(?:\/([1-9]\d*))?$/.exec(hash) ?? []
  if (!repo) return null
  if (view === 'all') return number ? null : { repo, view }
  return number ? { repo, view: view as 'pr' | 'issue', number: Number(number) } : null
}

export const hashFor = (r: OpenModal) => (r.view === 'all' ? `#/${r.repo}/all` : `#/${r.repo}/${r.view}/${r.number}`)

let shared: { route: Ref<ModalRoute>; open(r: OpenModal): void; close(): void } | undefined

export function useModalRoute() {
  if (shared) return shared
  const route = ref<ModalRoute>(routeFor(location.hash))
  window.addEventListener('hashchange', () => {
    route.value = routeFor(location.hash)
  })
  shared = {
    route,
    open(r) {
      location.hash = hashFor(r)
      route.value = r
    },
    close() {
      // Unlike an empty hash, this leaves no stray "#" and doesn't scroll.
      history.pushState(null, '', location.pathname + location.search)
      route.value = null
    },
  }
  return shared
}
