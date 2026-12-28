<script setup lang="ts">
import { mdiClose } from '@mdi/js'
import { computed, ref } from 'vue'
import type { RepoState } from '../../shared/schema.ts'
import { repoUrl } from '../links.ts'
import ItemRow from './ItemRow.vue'

const props = defineProps<{ repo: RepoState | undefined; name: string; org: string }>()
const emit = defineEmits<{ close: [] }>()

const tab = ref<'prs' | 'issues'>('prs')
const search = ref('')
const tag = ref<string | null>(null)
const assignee = ref<string | null>(null)

const items = computed(() => (tab.value === 'prs' ? props.repo?.prs : props.repo?.issues) ?? [])
const everything = computed(() => [...(props.repo?.prs ?? []), ...(props.repo?.issues ?? [])])
const unique = (list: string[]) => [...new Set(list)].sort((a, b) => a.localeCompare(b))
const tags = computed(() => unique(everything.value.flatMap(i => i.labels.map(l => l.name))))
const assignees = computed(() => unique(everything.value.flatMap(i => i.assignees.map(u => u.login))))

const shown = computed(() => {
  const text = (search.value ?? '').trim().toLowerCase()
  return items.value.filter(
    i =>
      [i.title, i.author, `#${i.number}`].some(field => field.toLowerCase().includes(text)) &&
      (!tag.value || i.labels.some(l => l.name === tag.value)) &&
      (!assignee.value || i.assignees.some(u => u.login === assignee.value)),
  )
})
</script>

<template>
  <v-dialog :model-value="true" max-width="1000" scrollable @update:model-value="emit('close')">
    <v-card>
      <div class="d-flex align-center ga-2 px-4 pt-3">
        <h2 class="text-title-large flex-grow-1">{{ name }}</h2>
        <v-btn :href="repoUrl(org, name)" target="_blank" rel="noopener" variant="text">GitHub ↗</v-btn>
        <v-btn :icon="mdiClose" variant="text" aria-label="Close" @click="emit('close')" />
      </div>
      <v-card-text v-if="!repo">{{ name }} isn't on the board. Add it from the Repos menu.</v-card-text>
      <template v-else>
        <v-tabs v-model="tab" class="px-4 flex-grow-0">
          <v-tab value="prs">PRs {{ repo.prs.length }}</v-tab>
          <v-tab value="issues">Issues {{ repo.issues.length }}</v-tab>
        </v-tabs>
        <div class="filters px-4 pt-3">
          <v-text-field v-model="search" type="search" label="Search" density="compact" hide-details />
          <v-select v-model="tag" :items="tags" label="Tag" clearable density="compact" hide-details />
          <v-select v-model="assignee" :items="assignees" label="Assignee" clearable density="compact" hide-details />
        </div>
        <v-card-text class="list">
          <ItemRow v-for="item in shown" :key="item.number" :item="item" :org="org" detailed />
          <p v-if="!shown.length" class="text-medium-emphasis px-2">
            {{ items.length ? 'Nothing matches' : 'No open items' }}
          </p>
        </v-card-text>
      </template>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.filters {
  display: grid;
  grid-template-columns: 2fr 1fr 1fr;
  gap: 12px;
}
.list {
  min-height: 300px;
}
</style>
