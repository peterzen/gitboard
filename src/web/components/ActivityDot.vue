<script setup lang="ts">
import { computed, inject, ref } from 'vue'
import { findUnread, unreadKey, unreadText } from '../unread.ts'

const props = defineProps<{ repo: string; number: number }>()
const all = inject(unreadKey, () => ref({}), true)
const text = computed(() => {
  const unread = findUnread(all.value, props.repo, props.number)
  return unread && unreadText(unread)
})
</script>

<template>
  <span v-if="text" class="dot" :title="text"><span class="d-sr-only">{{ text }}</span></span>
</template>

<style scoped>
.dot {
  /* Sits above the area that makes the whole row a link, so that its tooltip shows. */
  position: relative;
  z-index: 1;
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: 6px;
  border-radius: 50%;
  vertical-align: middle;
  background: rgb(var(--v-theme-primary));
}
</style>
