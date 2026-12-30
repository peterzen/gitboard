<script setup lang="ts">
import { mdiClose } from '@mdi/js'
import { computed, reactive, ref, watch } from 'vue'
import type { Issue, Pr, RepoState } from '../../shared/schema.ts'
import { api } from '../api.ts'
import { repoUrl } from '../links.ts'
import { useSmallScreen } from '../useSmallScreen.ts'
import ItemRow from './ItemRow.vue'

const props = defineProps<{ repo: RepoState | undefined; name: string }>()
const emit = defineEmits<{ close: [] }>()

const small = useSmallScreen()
const tab = ref<'prs' | 'issues'>('prs')
const search = ref('')
const tag = ref<string | null>(null)
const assignee = ref<string | null>(null)

const state = ref<'open' | 'closed'>('open')

interface Closed {
  items: (Pr | Issue)[]
  total: number | null
  next: string | null
  loading: boolean
  error: string | null
}
const none = (): Closed => ({ items: [], total: null, next: null, loading: false, error: null })
/** Fetched when first asked for: the board itself holds only open items. */
const closed = reactive({ prs: none(), issues: none() })

async function loadMore(which: 'prs' | 'issues') {
  const list = closed[which]
  if (list.loading) return
  list.loading = true
  list.error = null
  try {
    const page = await api.closed(props.name, which === 'prs' ? 'pr' : 'issue', list.next)
    // An item updated in between can appear on two pages.
    const known = new Set(list.items.map(i => i.number))
    list.items.push(...page.items.filter(i => !known.has(i.number)))
    list.total = page.total
    list.next = page.next
  } catch (e) {
    list.error = (e as Error).message
  } finally {
    list.loading = false
  }
}
watch(state, s => {
  if (s !== 'closed') return
  for (const which of ['prs', 'issues'] as const) if (closed[which].total === null) void loadMore(which)
})

const current = computed(() => closed[tab.value])
const count = (which: 'prs' | 'issues') => (state.value === 'open' ? props.repo?.[which].length : closed[which].total) ?? ''
const items = computed(() => (state.value === 'open' ? props.repo?.[tab.value] : current.value.items) ?? [])
const everything = computed(() =>
  state.value === 'open'
    ? [...(props.repo?.prs ?? []), ...(props.repo?.issues ?? [])]
    : [...closed.prs.items, ...closed.issues.items],
)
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
  <v-dialog :model-value="true" max-width="1000" :fullscreen="small" scrollable @update:model-value="emit('close')">
    <v-card>
      <div class="d-flex align-center ga-2 px-4 pt-3">
        <h2 class="text-title-large flex-grow-1 name">{{ name }}</h2>
        <v-btn :href="repoUrl(name)" target="_blank" rel="noopener" variant="text">GitHub ↗</v-btn>
        <v-btn :icon="mdiClose" variant="text" aria-label="Close" @click="emit('close')" />
      </div>
      <v-card-text v-if="!repo">{{ name }} isn't on the board. Add it from the Repos menu.</v-card-text>
      <template v-else>
        <div class="d-flex flex-wrap align-center px-4">
          <v-tabs v-model="tab" class="flex-grow-1">
            <v-tab value="prs">PRs {{ count('prs') }}</v-tab>
            <v-tab value="issues">Issues {{ count('issues') }}</v-tab>
          </v-tabs>
          <v-btn-toggle v-model="state" mandatory density="compact" variant="outlined" divided aria-label="State">
            <v-btn value="open" size="small">Open</v-btn>
            <v-btn value="closed" size="small">Closed</v-btn>
          </v-btn-toggle>
        </div>
        <div class="filters px-4 pt-3">
          <v-text-field v-model="search" type="search" label="Search" density="compact" hide-details />
          <v-select v-model="tag" :items="tags" label="Tag" clearable density="compact" hide-details />
          <v-select v-model="assignee" :items="assignees" label="Assignee" clearable density="compact" hide-details />
        </div>
        <v-card-text class="list">
          <ItemRow v-for="item in shown" :key="item.number" :item="item" detailed />
          <v-alert v-if="state === 'closed' && current.error" type="error" density="compact" variant="tonal" :text="current.error" />
          <p v-if="!shown.length && (state === 'open' || current.total !== null)" class="text-medium-emphasis px-2">
            {{ items.length ? 'Nothing matches' : `No ${state} items` }}
          </p>
          <p v-if="state === 'closed' && current.loading && !items.length" class="text-medium-emphasis px-2">Loading…</p>
          <div v-else-if="state === 'closed' && (current.next || current.error)" class="d-flex flex-wrap align-center ga-3 px-2 pt-2">
            <span v-if="current.next" class="text-medium-emphasis">
              Showing and searching the {{ items.length }} most recently updated of {{ current.total }}
            </span>
            <v-btn size="small" variant="tonal" :loading="current.loading" @click="loadMore(tab)">
              {{ current.error ? 'Try again' : 'Load more' }}
            </v-btn>
          </div>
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
.name {
  min-width: 0;
  overflow-wrap: anywhere;
}
.list {
  min-height: 300px;
}
@media (max-width: 599px) {
  .filters {
    grid-template-columns: 1fr 1fr;
  }
  .filters > :first-child {
    grid-column: 1 / -1;
  }
}
</style>
