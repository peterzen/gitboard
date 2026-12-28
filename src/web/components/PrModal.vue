<script setup lang="ts">
import { mdiChevronDown } from '@mdi/js'
import { computed, ref } from 'vue'
import { mergeGate } from '../../shared/rules.ts'
import type { MergeMethod, PrDetail, UpdateMethod } from '../../shared/schema.ts'
import { api, type ApiFailure } from '../api.ts'
import { changesUrl } from '../links.ts'
import type { Run } from '../useDetail.ts'
import { hashFor } from '../useModalRoute.ts'
import BodyField from './BodyField.vue'
import CommentList from './CommentList.vue'
import ItemLayout from './ItemLayout.vue'
import ItemPickers from './ItemPickers.vue'
import MergeDialog, { type SeenPr } from './MergeDialog.vue'

const props = defineProps<{
  detail: PrDetail
  org: string
  pending: string | null
  error: ApiFailure | null
  run: Run
  reload: () => Promise<void>
}>()
const editing = defineModel<boolean>('editing', { default: false })

const METHODS: Record<MergeMethod, string> = {
  MERGE: 'Merge',
  SQUASH: 'Squash and merge',
  REBASE: 'Rebase and merge',
}
const picked = ref<MergeMethod | null>(null)
const method = computed(() => {
  const allowed = props.detail.mergeMethods
  return picked.value && allowed.includes(picked.value) ? picked.value : (allowed[0] ?? 'MERGE')
})
const UPDATES: Record<UpdateMethod, { name: string; choice: string }> = {
  MERGE: { name: 'Update branch', choice: 'Update with merge commit' },
  REBASE: { name: 'Rebase branch', choice: 'Update with rebase' },
}
const updateMethod = ref<UpdateMethod>('MERGE')
const updateBranch = () => {
  const { repo, number, headOid } = props.detail
  return props.run('branch', () => api.updateBranch(repo, number, { method: updateMethod.value, headOid }))
}
const merging = ref(false)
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
    </template>

    <template #side>
      <div>
        <span class="label">Checks</span> {{ checks }}
        <div v-for="c in unfinished" :key="c.name">
          {{ c.state === 'failed' ? '✗' : '◌' }}
          <a v-if="c.url" :href="c.url" target="_blank" rel="noopener noreferrer">{{ c.name }} ↗</a>
          <template v-else>{{ c.name }}</template>
          <span v-if="!c.required" class="text-medium-emphasis"> (optional)</span>
        </div>
      </div>
      <div><span class="label">Reviews</span> {{ reviews }}</div>
      <div><span class="label">Conflicts</span> {{ conflicts }}</div>
      <ItemPickers :detail="detail" :pending="pending" :run="run" />
      <div v-if="detail.linkedIssues.length">
        <span class="label">Issue</span>
        <a
          v-for="n in detail.linkedIssues"
          :key="n"
          :href="hashFor({ repo: detail.repo, view: 'issue', number: n })"
          class="mr-2"
          >#{{ n }}</a
        >
      </div>
    </template>

    <template #actions>
      <span v-if="detail.state === 'OPEN' && !gate.allowed" class="text-medium-emphasis">{{ gate.reason }}</span>
      <div v-if="detail.state === 'OPEN' && detail.mergeState === 'BEHIND'" class="d-flex align-center">
        <v-btn variant="tonal" :disabled="!!pending" :loading="pending === 'branch'" @click="updateBranch">
          {{ UPDATES[updateMethod].name }}
        </v-btn>
        <v-menu>
          <template #activator="{ props: activator }">
            <v-btn
              v-bind="activator"
              :icon="mdiChevronDown"
              :disabled="!!pending"
              size="small"
              variant="text"
              aria-label="Choose update method"
            />
          </template>
          <v-list>
            <v-list-item v-for="(u, m) in UPDATES" :key="m" :data-update="m" @click="updateMethod = m">
              {{ u.choice }}
            </v-list-item>
          </v-list>
        </v-menu>
      </div>
      <v-spacer />
      <template v-if="detail.state === 'OPEN'">
        <v-btn :disabled="!!pending" :loading="pending === 'close'" @click="act('close')">Close PR</v-btn>
        <div class="d-flex">
          <v-btn color="primary" variant="flat" :disabled="!gate.allowed || !!pending" @click="merging = true">
            {{ METHODS[method] }}
          </v-btn>
          <v-menu v-if="detail.mergeMethods.length > 1">
            <template #activator="{ props: activator }">
              <v-btn
                v-bind="activator"
                :icon="mdiChevronDown"
                :disabled="!gate.allowed || !!pending"
                size="small"
                variant="text"
                aria-label="Choose merge method"
              />
            </template>
            <v-list>
              <v-list-item v-for="m in detail.mergeMethods" :key="m" :data-method="m" @click="picked = m">
                {{ METHODS[m] }}
              </v-list-item>
            </v-list>
          </v-menu>
        </div>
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
    :method-name="METHODS[method]"
    :org="org"
    :pending="pending"
    :error="error"
    :run="run"
    :reload="reload"
    @refreshed="seen = pick(detail)"
    @close="merging = false"
  />
</template>

<style scoped>
.label {
  display: inline-block;
  width: 84px;
  margin-right: 8px;
  opacity: 0.7;
}
</style>
