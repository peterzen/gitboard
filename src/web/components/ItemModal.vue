<script setup lang="ts">
import { mdiClose } from '@mdi/js'
import { ref } from 'vue'
import { itemUrl } from '../links.ts'
import { age, useNow } from '../time.ts'
import { useDetail } from '../useDetail.ts'
import { useSmallScreen } from '../useSmallScreen.ts'
import IssueModal from './IssueModal.vue'
import PrModal from './PrModal.vue'

// The parent gives each item its own key, so these never change.
const props = defineProps<{ repo: string; number: number; view: 'pr' | 'issue' }>()
const emit = defineEmits<{ close: [] }>()

const { detail, loadError, error, pending, run, reload } = useDetail(props.repo, props.number, props.view)
/** While editing or writing a comment, Esc or a click outside must not close the modal and lose the draft. */
const editing = ref(false)
const commenting = ref(false)
const now = useNow(60_000)
const small = useSmallScreen()
const color = { OPEN: 'success', CLOSED: 'error', MERGED: 'purple' }
</script>

<template>
  <v-dialog :model-value="true" max-width="1000" :fullscreen="small" scrollable :persistent="editing || commenting" @update:model-value="emit('close')">
    <v-card>
      <div class="d-flex flex-wrap align-center ga-3 px-4 pt-3">
        <h2 class="text-title-large flex-grow-1 title">
          {{ repo }} #{{ number }}<template v-if="detail"> · {{ detail.title }}</template>
        </h2>
        <v-chip v-if="detail" :color="color[detail.state]" size="small" class="flex-shrink-0 me-auto">
          {{ detail.state }}<template v-if="detail.kind === 'pr' && detail.isDraft"> · DRAFT</template>
        </v-chip>
        <v-btn :href="itemUrl(repo, view, number)" target="_blank" rel="noopener" variant="text">GitHub ↗</v-btn>
        <v-btn :icon="mdiClose" variant="text" aria-label="Close" @click="emit('close')" />
      </div>
      <p v-if="detail" class="text-medium-emphasis px-4">
        @{{ detail.author }} · opened {{ age(detail.createdAt, now) }} ago
      </p>
      <v-alert v-if="error" type="error" density="compact" variant="tonal" class="mx-4 mt-2 flex-grow-0" :text="error.message" />
      <v-alert
        v-if="loadError"
        type="warning"
        density="compact"
        variant="tonal"
        class="mx-4 my-2 flex-grow-0"
        :text="detail ? `This may be out of date: ${loadError}` : loadError"
      />
      <v-card-text v-if="!detail && !loadError">Loading…</v-card-text>
      <PrModal
        v-if="detail?.kind === 'pr'"
        v-model:editing="editing"
        v-model:commenting="commenting"
        :detail="detail"
        :pending="pending"
        :error="error"
        :run="run"
        :reload="reload"
      />
      <IssueModal
        v-else-if="detail?.kind === 'issue'"
        v-model:editing="editing"
        v-model:commenting="commenting"
        :detail="detail"
        :pending="pending"
        :run="run"
      />
    </v-card>
  </v-dialog>
</template>

<style scoped>
/* Shown in full, even when one long word is wider than the card. On a narrow screen it gets its own line. */
.title {
  flex-basis: 20rem;
  overflow-wrap: anywhere;
}
</style>
