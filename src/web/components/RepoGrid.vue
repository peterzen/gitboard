<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { needsAttention } from '../../shared/rules.ts'
import type { FeedEvent, RepoState } from '../../shared/schema.ts'
import RepoCard from './RepoCard.vue'

const props = defineProps<{
  repos: RepoState[]
  feed: FeedEvent[]
  org: string
  attention: boolean
  loaded: boolean
}>()

const byActivity = computed(() => {
  const latest = new Map<string, number>()
  const note = (repo: string, at: string) => latest.set(repo, Math.max(latest.get(repo) ?? 0, Date.parse(at)))
  for (const r of props.repos) for (const i of [...r.prs, ...r.issues]) note(r.name, i.updatedAt)
  for (const e of props.feed) note(e.repo, e.at)
  return props.repos
    .map(r => r.name)
    .sort((a, b) => (latest.get(b) ?? 0) - (latest.get(a) ?? 0) || a.localeCompare(b))
})

// Cards must not move under the pointer, so the order waits until it leaves.
const pointerInside = ref(false)
const order = ref<string[]>(byActivity.value)
watch([byActivity, pointerInside], ([sorted, inside]) => {
  order.value = inside
    ? [...order.value.filter(n => sorted.includes(n)), ...sorted.filter(n => !order.value.includes(n))]
    : sorted
})

const shown = computed(() =>
  order.value
    .map(name => props.repos.find(r => r.name === name))
    .filter(r => r !== undefined)
    .filter(r => !props.attention || r.error || !r.loaded || r.prs.some(needsAttention)),
)
</script>

<template>
  <section
    aria-label="Repos"
    class="repo-grid"
    @pointerenter="pointerInside = true"
    @pointerleave="pointerInside = false"
  >
    <RepoCard v-for="repo in shown" :key="repo.name" :repo="repo" :org="org" :attention="attention" />
    <p v-if="!loaded" class="text-medium-emphasis">Loading…</p>
    <p v-else-if="!repos.length">No repos selected. Choose some from the Repos menu.</p>
    <p v-else-if="!shown.length">Nothing needs attention.</p>
  </section>
</template>

<style scoped>
.repo-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr));
  gap: 16px;
  align-content: start;
  overflow-y: auto;
}
</style>
