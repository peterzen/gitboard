<script setup lang="ts">
import type { Label } from '../../shared/schema.ts'

defineProps<{ label: Label }>()
</script>

<template>
  <span class="tag"><span class="dot" :style="{ background: `#${label.color}` }" />{{ label.name }}</span>
</template>

<style scoped>
.tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 0.75rem;
  white-space: nowrap;
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  border: 1px solid rgba(128, 128, 128, 0.5);
}
</style>
