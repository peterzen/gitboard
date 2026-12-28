<script setup lang="ts">
import type { Comment } from '../../shared/schema.ts'
import { age, useNow } from '../time.ts'
import MarkdownText from './MarkdownText.vue'

defineProps<{ comments: Comment[] }>()
const now = useNow(60_000)

const REVIEWS: Record<string, string> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'requested changes',
  DISMISSED: 'had a review dismissed',
  COMMENTED: 'reviewed',
}
const did = (c: Comment) => (c.reviewState ? (REVIEWS[c.reviewState] ?? 'reviewed') : 'commented')
</script>

<template>
  <ul>
    <li v-for="(c, i) in comments" :key="i">
      <div class="text-medium-emphasis">
        <strong>@{{ c.author }}</strong> {{ did(c) }} ·
        <time :datetime="c.at" :title="new Date(c.at).toLocaleString()">{{ age(c.at, now) }} ago</time>
      </div>
      <MarkdownText v-if="c.body.trim()" :text="c.body" />
    </li>
  </ul>
  <p v-if="!comments.length" class="text-medium-emphasis">Nothing yet</p>
  <p v-else-if="comments.length >= 50" class="text-medium-emphasis">Showing the latest 50. See GitHub for the rest.</p>
</template>

<style scoped>
ul {
  list-style: none;
  padding: 0;
}
li {
  padding: 8px 0;
  border-top: 1px solid rgba(128, 128, 128, 0.25);
}
</style>
