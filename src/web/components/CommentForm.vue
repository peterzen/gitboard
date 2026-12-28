<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Detail } from '../../shared/schema.ts'
import { api } from '../api.ts'
import type { Run } from '../useDetail.ts'
import { useImagePaste } from '../useImagePaste.ts'

const props = defineProps<{ detail: Detail; pending: string | null; run: Run }>()
/** Whether there is a draft to lose. */
const commenting = defineModel<boolean>('commenting', { default: false })

const draft = ref('')
const { uploading, uploadError, paste } = useImagePaste(() => props.detail.repo, draft)
const empty = computed(() => !draft.value.trim())
watch(empty, isEmpty => (commenting.value = !isEmpty))

async function submit() {
  if (empty.value || uploading.value || props.pending) return
  const { repo, number, kind } = props.detail
  if (await props.run('comment', () => api.comment(repo, number, { kind, body: draft.value }))) draft.value = ''
}
</script>

<template>
  <div class="mt-4" @paste="paste">
    <v-alert v-if="uploadError" type="error" density="compact" variant="tonal" class="mb-2" :text="uploadError" />
    <v-textarea
      v-model="draft"
      label="Add a comment"
      placeholder="Markdown. Paste images to attach them."
      variant="outlined"
      density="compact"
      auto-grow
      :rows="3"
      hide-details
      :readonly="pending === 'comment'"
      @keydown.ctrl.enter.prevent="submit"
      @keydown.meta.enter.prevent="submit"
    />
    <div class="d-flex justify-end mt-2">
      <v-btn
        color="primary"
        variant="flat"
        :disabled="empty || uploading > 0 || !!pending"
        :loading="pending === 'comment'"
        @click="submit"
        >{{ uploading ? 'Uploading…' : 'Comment' }}</v-btn
      >
    </div>
  </div>
</template>
