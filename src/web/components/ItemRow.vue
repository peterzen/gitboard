<script setup lang="ts">
import type { Issue, Pr } from '../../shared/schema.ts'
import { changesUrl } from '../links.ts'
import { age, useNow } from '../time.ts'
import { hashFor } from '../useModalRoute.ts'
import ActivityDot from './ActivityDot.vue'
import ItemIcon from './ItemIcon.vue'
import StatusText from './StatusText.vue'
import TagChip from './TagChip.vue'

defineProps<{ item: Pr | Issue; detailed?: boolean }>()
const now = useNow(60_000)
</script>

<template>
  <div class="row" :data-item="item.number">
    <ItemIcon v-if="!detailed" :kind="item.kind" :state="item.state" :draft="item.kind === 'pr' && item.isDraft" />
    <span class="text-medium-emphasis text-no-wrap">#{{ item.number }}</span>
    <a
      class="title"
      :class="{ done: item.state !== 'OPEN' }"
      :href="hashFor({ repo: item.repo, view: item.kind, number: item.number })"
      :title="item.title"
      ><ActivityDot :repo="item.repo" :number="item.number" />{{ item.title }}</a
    >
    <div class="meta">
      <template v-if="detailed">
        <span class="text-medium-emphasis text-no-wrap">@{{ item.author }}</span>
        <span class="text-medium-emphasis text-no-wrap">{{ age(item.updatedAt, now) }}</span>
      </template>
      <template v-if="item.kind === 'issue' || detailed">
        <TagChip v-for="label in item.labels.slice(0, 3)" :key="label.id" :label="label" />
      </template>
      <span v-if="item.kind === 'pr'" class="text-no-wrap">
        <StatusText :pr="item" />
        <a
          class="changes"
          :href="changesUrl(item.repo, item.number)"
          target="_blank"
          rel="noopener"
          :aria-label="`Review changes of #${item.number} on GitHub`"
          title="Review changes on GitHub"
          >↗</a
        >
      </span>
    </div>
  </div>
</template>

<style scoped>
.row {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
  padding: 4px 8px;
  border-radius: 4px;
  font-size: 0.875rem;
}
.row:hover,
.row:focus-within {
  background: rgba(128, 128, 128, 0.12);
}
/* Once less than this is left for the title, the rest moves to a second line. */
.title {
  flex: 1 1 10rem;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: inherit;
  text-decoration: none;
}
.done {
  text-decoration: line-through;
}
/* The title's link covers the whole row. */
.title::after {
  content: '';
  position: absolute;
  inset: 0;
}
.meta {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 2px 8px;
  max-width: 100%;
  margin-left: auto;
}
.changes {
  position: relative; /* Sits above the row's link. */
  margin-left: 8px;
  padding: 0 4px;
  color: inherit;
  text-decoration: none;
}
/* Shown in full, as touch screens have no tooltip for the rest. */
@media (max-width: 599px) {
  .row {
    padding-block: 8px;
  }
  .title {
    white-space: normal;
    overflow-wrap: anywhere;
  }
}
</style>
