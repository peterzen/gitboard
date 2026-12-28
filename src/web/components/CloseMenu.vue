<script setup lang="ts">
import { mdiChevronDown } from '@mdi/js'
import { computed, ref } from 'vue'
import type { CloseBody } from '../../shared/schema.ts'

defineProps<{ disabled: boolean; loading: boolean }>()
const emit = defineEmits<{ close: [body: CloseBody] }>()

const open = ref(false)
const text = ref('')
const duplicateOf = computed(() => (/^#?[1-9]\d*$/.test(text.value.trim()) ? Number(text.value.trim().replace('#', '')) : null))

function choose(body: CloseBody) {
  open.value = false
  emit('close', body)
}
</script>

<template>
  <v-menu v-model="open" :close-on-content-click="false">
    <template #activator="{ props: activator }">
      <v-btn v-bind="activator" :append-icon="mdiChevronDown" :disabled="disabled" :loading="loading" variant="tonal">
        Close issue
      </v-btn>
    </template>
    <v-card class="d-flex flex-column pa-2" min-width="260">
      <v-btn variant="text" class="justify-start" @click="choose({ kind: 'issue', reason: 'COMPLETED' })">Completed</v-btn>
      <v-btn variant="text" class="justify-start" @click="choose({ kind: 'issue', reason: 'NOT_PLANNED' })">
        Not planned
      </v-btn>
      <v-divider class="my-2" />
      <v-text-field
        v-model="text"
        label="Duplicate of #"
        aria-label="Duplicate of #"
        inputmode="numeric"
        density="compact"
        hide-details
        class="px-2 pb-2"
      />
      <v-btn
        variant="text"
        :disabled="duplicateOf === null"
        @click="choose({ kind: 'issue', reason: 'DUPLICATE', duplicateOf: duplicateOf! })"
      >
        Close as duplicate
      </v-btn>
    </v-card>
  </v-menu>
</template>
