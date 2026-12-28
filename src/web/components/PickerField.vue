<script setup lang="ts">
import { mdiPencil } from '@mdi/js'
import { computed, ref, watch } from 'vue'
import DetailField from './DetailField.vue'

interface Option {
  id: string
  name: string
  color?: string
}
const props = defineProps<{
  title: string
  current: Option[]
  load: () => Promise<Option[]>
  /** Resolves to whether it succeeded. */
  save: (add: string[], remove: string[]) => Promise<boolean>
  disabled: boolean
}>()

const open = ref(false)
const options = ref<Option[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
const search = ref('')
/** What the user changed, by ID. Kept apart from the current values, which may change underneath. */
const draft = ref(new Map<string, boolean>())

const isCurrent = (id: string) => props.current.some(o => o.id === id)
const isChecked = (id: string) => draft.value.get(id) ?? isCurrent(id)
const shown = computed(() => options.value.filter(o => o.name.toLowerCase().includes((search.value ?? '').toLowerCase())))

watch(open, async isOpen => {
  if (!isOpen) return
  draft.value = new Map()
  search.value = ''
  error.value = null
  loading.value = true
  try {
    options.value = await props.load()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    loading.value = false
  }
})

async function submit() {
  const changed = [...draft.value]
  const add = changed.filter(([id, on]) => on && !isCurrent(id)).map(([id]) => id)
  const remove = changed.filter(([id, on]) => !on && isCurrent(id)).map(([id]) => id)
  if ((!add.length && !remove.length) || (await props.save(add, remove))) open.value = false
}
</script>

<template>
  <DetailField :label="title">
    <template #action>
      <v-menu v-model="open" :close-on-content-click="false" persistent location="bottom end">
        <template #activator="{ props: activator }">
          <v-btn
            v-bind="activator"
            :icon="mdiPencil"
            :disabled="disabled && !open"
            :aria-label="`Edit ${title.toLowerCase()}`"
            size="x-small"
            variant="text"
          />
        </template>
        <v-card width="280" max-height="420" class="d-flex flex-column">
          <v-alert v-if="error" type="error" density="compact" :text="error" />
          <v-progress-linear v-if="loading" indeterminate />
          <v-text-field v-model="search" label="Search" density="compact" hide-details class="ma-3 flex-grow-0" />
          <div class="overflow-y-auto px-3">
            <v-checkbox
              v-for="o in shown"
              :key="o.id"
              :model-value="isChecked(o.id)"
              :label="o.name"
              :aria-label="o.name"
              density="compact"
              hide-details
              @update:model-value="draft.set(o.id, !!$event)"
            />
            <p v-if="!loading && !error && !shown.length" class="text-medium-emphasis">Nothing found</p>
          </div>
          <v-card-actions>
            <v-spacer />
            <v-btn @click="open = false">Cancel</v-btn>
            <v-btn color="primary" :disabled="disabled" @click="submit">Save</v-btn>
          </v-card-actions>
        </v-card>
      </v-menu>
    </template>
    <div class="values">
      <slot><span class="text-medium-emphasis">none</span></slot>
    </div>
  </DetailField>
</template>

<style scoped>
.values {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
}
</style>
