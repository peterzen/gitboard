<script setup lang="ts">
import { computed } from 'vue'
import { needsAttention } from '../../shared/rules.ts'
import type { RepoState } from '../../shared/schema.ts'
import RepoCard from './RepoCard.vue'

const props = defineProps<{
  repos: RepoState[]
  org: string
  attention: boolean
  loaded: boolean
}>()

const shown = computed(() =>
  props.repos
    .filter(r => !props.attention || r.error || !r.loaded || r.prs.some(needsAttention))
    .sort((a, b) => a.name.localeCompare(b.name)),
)
</script>

<template>
  <section aria-label="Repos" class="repo-grid">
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
