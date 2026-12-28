// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mountWithVuetify } from '../../../test/mount.ts'
import type { Health } from '../../shared/schema.ts'
import ConnectionChip from './ConnectionChip.vue'

beforeEach(() => void vi.useFakeTimers({ now: new Date('2026-12-28T10:00:40Z') }))
afterEach(() => void vi.useRealTimers())

const chip = (health: Partial<Health>) =>
  mountWithVuetify(ConnectionChip, {
    props: {
      health: { state: 'live', reason: null, quota: null, lastContactAt: '2026-12-28T10:00:00Z', ...health },
    },
  })

it.each<[Partial<Health>, string]>([
  [{ state: 'live' }, 'live · 40s ago'],
  [{ state: 'connecting', lastContactAt: null }, 'connecting · no data yet'],
  [{ state: 'quiet', reason: 'Webhooks quiet, refreshing every 60s' }, 'webhooks quiet, refreshing every 60s · 40s ago'],
  [{ state: 'disconnected', lastContactAt: '2026-12-28T09:55:00Z' }, 'disconnected · 5m ago'],
  [{ state: 'disconnected', lastContactAt: null }, 'disconnected · no data yet'],
])('%j reads "%s"', (health, text) => expect(chip(health).text()).toBe(text))

it('keeps counting', async () => {
  const c = chip({})
  await vi.advanceTimersByTimeAsync(5_000)
  expect(c.text()).toBe('live · 45s ago')
})
