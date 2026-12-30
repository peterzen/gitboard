<script setup lang="ts">
defineProps<{ label: string }>()
</script>

<template>
  <div>
    <div class="label d-flex align-center ga-1 text-body-small text-medium-emphasis">
      {{ label }}
      <slot name="action" />
    </div>
    <slot />
  </div>
</template>
