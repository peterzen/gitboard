<script setup lang="ts">
import { mdiClose, mdiContentSave, mdiPencil } from '@mdi/js'
import { VInlineTextarea } from '@wdns/vuetify-inline-fields'
import { computed, ref } from 'vue'
import type { Detail } from '../../shared/schema.ts'
import { api } from '../api.ts'
import type { Run } from '../useDetail.ts'
import { useImagePaste } from '../useImagePaste.ts'
import MarkdownText from './MarkdownText.vue'

const props = defineProps<{ detail: Detail; pending: string | null; run: Run }>()
const editing = defineModel<boolean>('editing', { default: false })

/** Text areas turn GitHub's CRLF line ends into LF, which must not count as a change. */
const normalize = (text: string) => text.replace(/\r\n?/g, '\n')

const draft = ref('')
const { uploading, uploadError, paste } = useImagePaste(() => props.detail.repo, draft)
/** The description the draft replaces, exactly as GitHub sent it. */
const base = ref('')
const changed = computed(() => draft.value !== normalize(base.value))
/** The modal keeps updating, so someone else's edit must be pointed out before it is replaced. */
const stale = computed(() => props.detail.body !== base.value && normalize(props.detail.body) !== draft.value)

function edit() {
  base.value = props.detail.body
  draft.value = normalize(base.value)
  editing.value = true
}
async function save() {
  if (!changed.value) {
    editing.value = false
    return
  }
  const { repo, number, kind } = props.detail
  const change = { kind, body: draft.value, was: base.value }
  if (await props.run('body', () => api.body(repo, number, change))) editing.value = false
}
/** Only the buttons may throw away a changed draft. */
function escape(event: KeyboardEvent) {
  if (changed.value) return
  // Once editing ends, the same key press would close the modal too.
  event.stopPropagation()
  editing.value = false
}
</script>

<template>
  <div class="d-flex align-center">
    <h3 class="text-title-small">Description</h3>
    <v-btn
      v-if="!editing"
      :icon="mdiPencil"
      :disabled="!!pending"
      aria-label="Edit description"
      size="x-small"
      variant="text"
      @click="edit"
    />
  </div>
  <!-- The library's own Esc handling would discard the draft. -->
  <div v-if="editing" @keydown.esc="escape" @keyup.esc.capture.stop @paste="paste">
    <v-alert v-if="stale" type="warning" density="compact" variant="tonal" class="mb-2">
      The description changed on GitHub since you started editing. It now reads:
      <MarkdownText :text="detail.body" class="my-2" />
      <v-btn size="small" variant="tonal" @click="base = detail.body">Replace it with mine</v-btn>
    </v-alert>
    <v-alert v-if="uploadError" type="error" density="compact" variant="tonal" class="mb-2" :text="uploadError" />
    <!-- Always shown as a field: its display mode is plain text, and this one is Markdown. -->
    <VInlineTextarea
      v-model="draft"
      field-only
      autofocus
      auto-grow
      hide-details
      :rows="8"
      variant="outlined"
      aria-label="Description"
      :loading="pending === 'body'"
    >
      <template #append>
        <div class="d-flex flex-column">
          <v-btn
            :icon="mdiContentSave"
            :disabled="!!pending || stale || uploading > 0"
            color="primary"
            aria-label="Save description"
            title="Save"
            size="small"
            variant="text"
            @click="save"
          />
          <v-btn
            :icon="mdiClose"
            :disabled="pending === 'body'"
            aria-label="Cancel editing"
            title="Cancel"
            size="small"
            variant="text"
            @click="editing = false"
          />
        </div>
      </template>
    </VInlineTextarea>
  </div>
  <MarkdownText v-else :text="detail.body" />
</template>
