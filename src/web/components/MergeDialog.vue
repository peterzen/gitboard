<script lang="ts">
/** The commits and target branch the user last looked at. */
export interface SeenPr {
  headOid: string
  baseRef: string
  commitCount: number
}
</script>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { mergeGate } from '../../shared/rules.ts'
import type { MergeMethod, PrDetail } from '../../shared/schema.ts'
import { api, type ApiFailure } from '../api.ts'
import { changesUrl } from '../links.ts'
import { age, useNow } from '../time.ts'
import type { Run } from '../useDetail.ts'

const props = defineProps<{
  /** Kept current while the dialog is open. */
  detail: PrDetail
  seen: SeenPr
  method: MergeMethod
  methodName: string
  org: string
  pending: string | null
  error: ApiFailure | null
  run: Run
  reload: () => Promise<void>
}>()
const emit = defineEmits<{ close: []; refreshed: [] }>()
const now = useNow(60_000)

const refused = computed(() => (props.error?.code === 'head_moved' ? props.error : null))
const refreshedAfter = ref<ApiFailure | null>(null)

const moved = computed(
  () =>
    props.detail.headOid !== props.seen.headOid ||
    props.detail.baseRef !== props.seen.baseRef ||
    (refused.value !== null && refused.value !== refreshedAfter.value),
)
const notice = computed(() => {
  if (props.detail.baseRef !== props.seen.baseRef) {
    return `This PR now targets ${props.detail.baseRef} instead of ${props.seen.baseRef}.`
  }
  const n = Math.max(props.detail.commitCount - props.seen.commitCount, refused.value?.newCommits ?? 0)
  return n > 0
    ? `${n} new commit${n === 1 ? '' : 's'} since you opened this.`
    : (refused.value?.message ?? 'The branch changed since you opened this.')
})
const gate = computed(() => mergeGate(props.detail))

async function refresh() {
  await props.reload()
  refreshedAfter.value = refused.value
  emit('refreshed')
}

async function confirm() {
  const { repo, number } = props.detail
  const body = { method: props.method, ...props.seen }
  if (await props.run('merge', () => api.merge(repo, number, body))) emit('close')
}
</script>

<template>
  <v-dialog :model-value="true" max-width="560" :persistent="pending === 'merge'" @update:model-value="emit('close')">
    <v-card :title="`${methodName} #${detail.number} into ${detail.baseRef}?`">
      <v-card-text>
        <v-alert v-if="moved" type="warning" variant="tonal" :text="notice" />
        <template v-else>
          <p>
            Last commit: <code>{{ detail.lastCommit.oid.slice(0, 7) }}</code> “{{ detail.lastCommit.headline }}” ·
            {{ age(detail.lastCommit.at, now) }} ago
          </p>
          <v-alert v-if="gate.warning" type="warning" variant="tonal" class="mt-3" :text="gate.warning" />
          <v-alert v-if="!gate.allowed" type="error" variant="tonal" class="mt-3" :text="gate.reason!" />
          <v-alert v-if="error && !refused" type="error" variant="tonal" class="mt-3" :text="error.message" />
        </template>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn :disabled="pending === 'merge'" @click="emit('close')">Cancel</v-btn>
        <template v-if="moved">
          <v-btn :href="changesUrl(org, detail.repo, detail.number)" target="_blank" rel="noopener">Review changes ↗</v-btn>
          <v-btn color="primary" @click="refresh">Refresh</v-btn>
        </template>
        <v-btn
          v-else
          color="primary"
          variant="flat"
          :disabled="!gate.allowed || !!pending"
          :loading="pending === 'merge'"
          @click="confirm"
        >
          Confirm merge
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
