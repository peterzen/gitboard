<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { canAutoMerge, mergeGate } from '../../shared/rules.ts'
import type { MergeMethod, PrDetail, UpdateMethod } from '../../shared/schema.ts'
import { api, type ApiFailure } from '../api.ts'
import { changesUrl } from '../links.ts'
import type { Run } from '../useDetail.ts'
import { hashFor } from '../useModalRoute.ts'
import BodyField from './BodyField.vue'
import CommentForm from './CommentForm.vue'
import CommentList from './CommentList.vue'
import DetailField from './DetailField.vue'
import ItemLayout from './ItemLayout.vue'
import ItemPickers from './ItemPickers.vue'
import MergeDialog, { type SeenPr } from './MergeDialog.vue'
import SplitButton from './SplitButton.vue'

const props = defineProps<{
  detail: PrDetail
  org: string
  pending: string | null
  error: ApiFailure | null
  run: Run
  reload: () => Promise<void>
}>()
const editing = defineModel<boolean>('editing', { default: false })
const commenting = defineModel<boolean>('commenting', { default: false })

const METHODS: Record<MergeMethod, string> = {
  MERGE: 'Merge',
  SQUASH: 'Squash and merge',
  REBASE: 'Rebase and merge',
}
const AUTO: Record<MergeMethod, string> = { MERGE: 'merge commit', SQUASH: 'squash', REBASE: 'rebase' }
const autoName = (m: MergeMethod) => `Enable auto-merge (${AUTO[m]})`
/** Auto-merge takes the place of a merge that isn't possible yet. */
const auto = computed(() => canAutoMerge(props.detail))
const picked = ref<MergeMethod | null>(null)
const method = computed({
  get: () => {
    const allowed = props.detail.mergeMethods
    return picked.value && allowed.includes(picked.value) ? picked.value : (allowed[0] ?? 'MERGE')
  },
  set: m => (picked.value = m),
})
const methods = computed(() => {
  const allowed = props.detail.mergeMethods
  return (allowed.length ? allowed : [method.value]).map(m => ({ value: m, label: auto.value ? autoName(m) : METHODS[m] }))
})
const UPDATES: { value: UpdateMethod; label: string; choice: string }[] = [
  { value: 'MERGE', label: 'Update branch', choice: 'Update with merge commit' },
  { value: 'REBASE', label: 'Rebase branch', choice: 'Update with rebase' },
]
const updateMethod = ref<UpdateMethod>('MERGE')
const updateBranch = () => {
  const { repo, number, headOid } = props.detail
  return props.run('branch', () => api.updateBranch(repo, number, { method: updateMethod.value, headOid }))
}
/** Decided when the dialog opens, so that confirming never does something else than the title says. */
const merging = ref<'now' | 'auto' | null>(null)
const cancelAutoMerge = () =>
  props.run('auto-merge', () => api.autoMerge(props.detail.repo, props.detail.number, { enabled: false }))
/** What the user opened. The modal keeps updating, so newer commits must be pointed out before merging. */
const seen = ref(pick(props.detail))
function pick({ headOid, baseRef, commitCount }: PrDetail): SeenPr {
  return { headOid, baseRef, commitCount }
}
const gate = computed(() => mergeGate(props.detail))
/** No color while GitHub is still checking, or once the PR is closed. */
const tone = computed(() => {
  if (props.detail.state !== 'OPEN' || props.detail.mergeState === 'UNKNOWN') return undefined
  return gate.value.allowed ? 'success' : 'warning'
})

const count = (state: string) => props.detail.checkRuns.filter(c => c.state === state).length
const checks = computed(() => {
  const parts = [
    [count('failed'), 'failed'],
    [count('running'), 'running'],
    [count('ok'), 'ok'],
  ] as const
  const text = parts.filter(([n]) => n > 0).map(([n, name]) => `${n} ${name}`)
  return text.join(', ') || 'none'
})
const unfinished = computed(() => props.detail.checkRuns.filter(c => c.state !== 'ok'))
const reviews = computed(() => {
  const of = (state: string) => props.detail.reviews.filter(r => r.state === state).length
  const parts = []
  if (of('CHANGES_REQUESTED')) parts.push(`● ${of('CHANGES_REQUESTED')} requested changes`)
  if (of('APPROVED')) parts.push(`✓ ${of('APPROVED')} approved`)
  return parts.join(', ') || 'none'
})
const conflicts = computed(
  () => ({ MERGEABLE: 'none', CONFLICTING: '✗ must be resolved', UNKNOWN: 'checking' })[props.detail.mergeable],
)

const act = (name: 'close' | 'reopen') =>
  props.run(name, () => api[name](props.detail.repo, props.detail.number, { kind: 'pr' }))

type Status = 'ready' | 'draft' | 'close'
const CLOSE = { value: 'close', label: 'Close PR' } as const
const statuses = computed((): { value: Status; label: string }[] =>
  props.detail.isDraft
    ? [{ value: 'ready', label: 'Ready for review' }, CLOSE]
    : [CLOSE, { value: 'draft', label: 'Convert to draft' }],
)
const status = ref<Status>(statuses.value[0]!.value)
// What was picked may no longer apply, so start over from the default.
watch(
  () => props.detail.isDraft,
  () => (status.value = statuses.value[0]!.value),
)
function changeStatus() {
  if (status.value === 'close') return act('close')
  const { repo, number } = props.detail
  const draft = status.value === 'draft'
  return props.run('draft', () => api.draft(repo, number, { draft }))
}
</script>

<template>
  <ItemLayout :tone="tone">
    <template #main>
      <p class="mb-2">{{ detail.headRef }} → {{ detail.baseRef }}</p>
      <p class="mb-4">
        <v-btn
          :href="changesUrl(org, detail.repo, detail.number)"
          target="_blank"
          rel="noopener"
          color="primary"
          variant="tonal"
          class="mr-3"
          >Review changes ↗</v-btn
        >
        {{ detail.changedFiles }} file{{ detail.changedFiles === 1 ? '' : 's' }} +{{ detail.additions }} −{{
          detail.deletions
        }}
      </p>
      <BodyField v-model:editing="editing" :detail="detail" :pending="pending" :run="run" />
      <h3 class="text-title-small mt-4">Activity</h3>
      <CommentList :comments="detail.comments" />
      <CommentForm v-model:commenting="commenting" :detail="detail" :pending="pending" :run="run" />
    </template>

    <template #side>
      <DetailField label="Checks">
        {{ checks }}
        <div v-for="c in unfinished" :key="c.name">
          <span class="dot" :class="c.state" role="img" :aria-label="c.state" :title="c.state" />
          <a v-if="c.url" :href="c.url" target="_blank" rel="noopener noreferrer">{{ c.name }} ↗</a>
          <template v-else>{{ c.name }}</template>
          <span v-if="!c.required" class="text-medium-emphasis"> (optional)</span>
        </div>
      </DetailField>
      <DetailField label="Reviews">{{ reviews }}</DetailField>
      <DetailField label="Conflicts">{{ conflicts }}</DetailField>
      <ItemPickers :detail="detail" :pending="pending" :run="run" />
      <DetailField v-if="detail.linkedIssues.length" label="Issue">
        <a
          v-for="n in detail.linkedIssues"
          :key="n"
          :href="hashFor({ repo: detail.repo, view: 'issue', number: n })"
          class="mr-2"
          >#{{ n }}</a
        >
      </DetailField>
    </template>

    <template #actions>
      <span v-if="detail.state === 'OPEN' && !gate.allowed" class="text-medium-emphasis">{{ gate.reason }}</span>
      <span v-if="detail.state === 'OPEN' && detail.autoMerge">
        Auto-merge ({{ AUTO[detail.autoMerge.method] }}) turned on by @{{ detail.autoMerge.enabledBy }}
      </span>
      <SplitButton
        v-if="detail.state === 'OPEN' && detail.mergeState === 'BEHIND'"
        v-model="updateMethod"
        :options="UPDATES"
        menu-label="Choose update method"
        :disabled="!!pending"
        :loading="pending === 'branch'"
        @run="updateBranch"
      />
      <v-spacer />
      <template v-if="detail.state === 'OPEN'">
        <SplitButton
          v-model="status"
          :options="statuses"
          menu-label="Choose status change"
          :disabled="!!pending"
          :loading="pending === 'close' || pending === 'draft'"
          @run="changeStatus"
        />
        <v-btn
          v-if="detail.autoMerge && detail.canDisableAutoMerge"
          variant="tonal"
          :disabled="!!pending"
          :loading="pending === 'auto-merge'"
          @click="cancelAutoMerge"
          >Cancel auto-merge</v-btn
        >
        <SplitButton
          v-if="gate.allowed || !detail.autoMerge"
          v-model="method"
          :options="methods"
          menu-label="Choose merge method"
          color="primary"
          variant="flat"
          :disabled="!(gate.allowed || auto) || !!pending"
          @run="merging = auto ? 'auto' : 'now'"
        />
      </template>
      <v-btn
        v-else-if="detail.state === 'CLOSED'"
        variant="tonal"
        :disabled="!!pending"
        :loading="pending === 'reopen'"
        @click="act('reopen')"
        >Reopen</v-btn
      >
    </template>
  </ItemLayout>
  <MergeDialog
    v-if="merging"
    :seen="seen"
    :detail="detail"
    :method="method"
    :method-name="merging === 'auto' ? `${autoName(method)} for` : METHODS[method]"
    :auto="merging === 'auto'"
    :org="org"
    :pending="pending"
    :error="error"
    :run="run"
    :reload="reload"
    @refreshed="seen = pick(detail)"
    @close="merging = null"
  />
</template>

<style scoped>
.dot {
  display: inline-block;
  width: 10px;
  height: 10px;
  margin-right: 8px;
  border-radius: 50%;
}
.failed {
  background: rgb(var(--v-theme-error));
}
.running {
  background: rgb(var(--v-theme-warning));
}
</style>
