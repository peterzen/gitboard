<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { FeedEvent } from '../../shared/schema.ts'
import { hashFor } from '../useModalRoute.ts'
import ActivityDot from './ActivityDot.vue'
import ItemIcon from './ItemIcon.vue'

const props = defineProps<{ feed: FeedEvent[]; repos: string[]; loaded: boolean }>()

const STATE = { opened: 'OPEN', reopened: 'OPEN', closed: 'CLOSED', merged: 'MERGED' } as const

const only = ref<string | null>(null)
watch(
  () => props.repos,
  repos => {
    if (only.value && !repos.includes(only.value)) only.value = null
  },
)
const shown = computed(() => (only.value ? props.feed.filter(e => e.repo === only.value) : props.feed))

function time(iso: string) {
  const at = new Date(iso)
  const clock = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const today = at.toDateString() === new Date().toDateString()
  return today ? clock : `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${clock}`
}
</script>

<template>
  <section aria-label="Feed" class="feed">
    <v-select
      v-model="only"
      :items="repos"
      label="Feed"
      placeholder="All repos"
      persistent-placeholder
      clearable
      density="compact"
      hide-details
      class="flex-grow-0 mb-2"
    />
    <ul>
      <li v-for="e in shown" :key="e.id">
        <div class="text-body-small text-medium-emphasis">
          <time :datetime="e.at" :title="new Date(e.at).toLocaleString()">{{ time(e.at) }}</time> {{ e.repo }}
        </div>
        <a :href="hashFor({ repo: e.repo, view: e.kind, number: e.number })">
          <ActivityDot :repo="e.repo" :number="e.number" /><ItemIcon :kind="e.kind" :state="STATE[e.action]" /> #{{ e.number }} {{ e.action }}
          <span class="text-medium-emphasis">@{{ e.actor }}</span>
          <div class="title text-medium-emphasis">{{ e.title }}</div>
        </a>
      </li>
    </ul>
    <p v-if="loaded && !shown.length" class="text-medium-emphasis pa-2">No activity in the last 24 hours</p>
  </section>
</template>

<style scoped>
.feed {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
ul {
  overflow-y: auto;
  list-style: none;
  padding: 0;
}
li {
  position: relative;
  padding: 6px 8px;
  border-radius: 4px;
  font-size: 0.875rem;
}
li:hover,
li:focus-within {
  background: rgba(128, 128, 128, 0.12);
}
li a {
  color: inherit;
  text-decoration: none;
}
li a::after {
  content: '';
  position: absolute;
  inset: 0;
}
.title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
