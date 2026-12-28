import { flushPromises, mount } from '@vue/test-utils'
import { createAppVuetify } from '../src/web/vuetify.ts'

// jsdom lacks these browser features that Vuetify uses.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver
globalThis.IntersectionObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver
window.matchMedia ??= (query: string) =>
  ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }) as unknown as MediaQueryList
if (!window.visualViewport) {
  Object.defineProperty(window, 'visualViewport', { value: new EventTarget() })
}

export const mountWithVuetify = ((component: Parameters<typeof mount>[0], options: object = {}) =>
  mount(component, { ...options, global: { plugins: [createAppVuetify()] } })) as unknown as typeof mount

/** Waits for promises and for menus and dialogs to open. */
export async function settle() {
  await flushPromises()
  await new Promise(r => setTimeout(r, 0))
  await flushPromises()
}
