<script setup lang="ts">
import { mdiChevronDown, mdiChevronUp } from '@mdi/js'
import { computed, ref } from 'vue'
import { needsAttention } from '../../shared/rules.ts'
import type { RepoState } from '../../shared/schema.ts'
import { hashFor } from '../useModalRoute.ts'
import ItemRow from './ItemRow.vue'

const LATEST = 3
const EXPANDED = 15
const props = defineProps<{ repo: RepoState; org: string; attention: boolean }>()

const expanded = ref(false)
const limit = computed(() => (expanded.value ? EXPANDED : LATEST))
const hasMore = computed(
  () => !props.attention && (props.repo.prs.length > LATEST || props.repo.issues.length > LATEST),
)
const items = computed(() =>
  props.attention
    ? props.repo.prs.filter(needsAttention)
    : [...props.repo.prs.slice(0, limit.value), ...props.repo.issues.slice(0, limit.value)],
)
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
</script>

<template>
  <v-card :data-repo="repo.name" variant="flat" border>
    <div class="d-flex align-center ga-3 px-4 pt-3">
      <h2 class="text-title-medium font-weight-bold text-truncate flex-grow-1">{{ repo.name }}</h2>
      <template v-if="repo.loaded">
        <span class="text-body-small text-no-wrap">{{ count(repo.prs.length, 'PR') }}</span>
        <span class="text-body-small text-no-wrap">{{ count(repo.issues.length, 'issue') }}</span>
        <v-btn :href="hashFor({ repo: repo.name, view: 'all' })" size="small" variant="text">View all</v-btn>
        <v-btn
          v-if="hasMore"
          :icon="expanded ? mdiChevronUp : mdiChevronDown"
          size="small"
          variant="text"
          :aria-label="expanded ? 'Show fewer' : 'Show more'"
          :aria-expanded="expanded"
          @click="expanded = !expanded"
        />
      </template>
    </div>
    <v-alert v-if="repo.error" type="error" density="compact" variant="tonal" class="mx-3 my-2" :text="repo.error" />
    <div class="px-2 pb-3">
      <ItemRow v-for="item in items" :key="item.number" :item="item" :org="org" />
      <p v-if="!repo.loaded && !repo.error" class="text-medium-emphasis px-2">Loading…</p>
      <p v-else-if="repo.loaded && !items.length" class="text-medium-emphasis px-2">
        {{ attention ? 'Nothing needs attention' : 'No open items' }}
      </p>
    </div>
  </v-card>
</template>
