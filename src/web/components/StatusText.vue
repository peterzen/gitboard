<script setup lang="ts">
import { computed } from 'vue'
import { prStatus } from '../../shared/rules.ts'
import type { Pr, PrStatus } from '../../shared/schema.ts'

const props = defineProps<{ pr: Pr }>()

const STATUS: Record<PrStatus, { text: string; color: string }> = {
  draft: { text: '○ draft', color: 'text-medium-emphasis' },
  conflicts: { text: '✗ conflicts', color: 'text-error' },
  failing: { text: '✗ checks failing', color: 'text-error' },
  changes_requested: { text: '● changes requested', color: 'text-warning' },
  running: { text: '◌ checks running', color: 'text-info' },
  ready: { text: '✓ ready to merge', color: 'text-success' },
  review_needed: { text: '○ review needed', color: 'text-medium-emphasis' },
  checking: { text: '◌ checking', color: 'text-medium-emphasis' },
  blocked: { text: '✗ blocked', color: 'text-error' },
}
const DONE = {
  MERGED: { text: '✓ merged', color: 'text-purple' },
  CLOSED: { text: '✗ closed', color: 'text-medium-emphasis' },
}
const status = computed(() => (props.pr.state === 'OPEN' ? STATUS[prStatus(props.pr)] : DONE[props.pr.state]))
</script>

<template>
  <span :class="status.color" class="text-no-wrap">{{ status.text }}</span>
</template>
