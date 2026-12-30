<script setup lang="ts">
import { computed } from 'vue'
import type { Health } from '../../shared/schema.ts'
import { age, useNow } from '../time.ts'

const props = defineProps<{ health: Health }>()
const now = useNow(1000)

const text = computed(() => {
  const { state, reason, lastContactAt } = props.health
  const label = state === 'quiet' && reason ? reason.charAt(0).toLowerCase() + reason.slice(1) : state
  return `${label} · ${lastContactAt ? `${age(lastContactAt, now.value)} ago` : 'no data yet'}`
})
const color = computed(() => ({ connecting: 'info', live: 'success', quiet: 'warning', disconnected: 'error' })[props.health.state])
const quota = computed(() => {
  const q = props.health.quota
  return q ? `GitHub quota: ${q.remaining} of ${q.limit} left` : 'GitHub quota: unknown'
})
</script>

<template>
  <v-chip :color="color" size="small" role="status">
    <span class="text-truncate">{{ text }}</span>
    <!-- A click too, as touch screens can't hover. -->
    <v-tooltip activator="parent" location="bottom" open-on-click>
      <div v-if="health.reason">{{ health.reason }}</div>
      <div>{{ quota }}</div>
    </v-tooltip>
  </v-chip>
</template>
