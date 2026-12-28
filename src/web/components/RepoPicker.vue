<script setup lang="ts">
import { mdiChevronDown } from '@mdi/js'
import { computed, ref, watch } from 'vue'
import { api } from '../api.ts'

const open = ref(false)
const loading = ref(false)
const error = ref<string | null>(null)
const search = ref('')
const available = ref<string[]>([])
const saved = ref<string[]>([])
const chosen = ref<string[]>([])

const shown = computed(() => {
  // Keep selected repos listed even if GitHub no longer does, so they can be removed.
  const all = [...new Set([...available.value, ...saved.value])].sort((a, b) => a.localeCompare(b))
  return all.filter(r => r.toLowerCase().includes(search.value.trim().toLowerCase()))
})

/** Set once the list has loaded. Closing before that must not clear the selection. */
const ready = ref(false)
let reopening = false

watch(open, isOpen => {
  if (!isOpen) return void save()
  if (!reopening) return void load()
  reopening = false
})

async function load() {
  ready.value = false
  error.value = null
  search.value = ''
  loading.value = true
  try {
    const lists = await api.repos()
    available.value = lists.available
    saved.value = lists.selected
    chosen.value = [...lists.selected]
    ready.value = true
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    loading.value = false
  }
}

async function save() {
  const same = chosen.value.length === saved.value.length && chosen.value.every(r => saved.value.includes(r))
  if (same || !ready.value) return
  error.value = null
  const wanted = [...chosen.value]
  try {
    await api.setRepos(wanted)
    saved.value = wanted
  } catch (e) {
    error.value = `Not saved: ${(e as Error).message}`
    // Come back with the choices as they were, so closing again retries.
    if (!open.value) {
      reopening = true
      open.value = true
    }
  }
}
</script>

<template>
  <v-menu v-model="open" :close-on-content-click="false">
    <template #activator="{ props: activator }">
      <v-btn v-bind="activator" :append-icon="mdiChevronDown" variant="text">Repos</v-btn>
    </template>
    <v-card min-width="300" max-height="480" class="d-flex flex-column">
      <v-alert v-if="error" type="error" density="compact" :text="error" />
      <v-progress-linear v-if="loading" indeterminate />
      <v-text-field v-model="search" label="Search repos" density="compact" hide-details class="ma-3 flex-grow-0" />
      <div class="overflow-y-auto px-3 pb-3">
        <v-checkbox
          v-for="repo in shown"
          :key="repo"
          v-model="chosen"
          :value="repo"
          :label="repo"
          :aria-label="repo"
          density="compact"
          hide-details
        />
        <p v-if="!loading && !shown.length" class="text-medium-emphasis">No repos found</p>
      </div>
    </v-card>
  </v-menu>
</template>
