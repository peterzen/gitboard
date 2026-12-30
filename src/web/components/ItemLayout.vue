<script setup lang="ts">
defineProps<{ tone?: 'success' | 'warning' | undefined }>()
</script>

<template>
  <v-card-text class="layout">
    <div class="main"><slot name="main" /></div>
    <aside><slot name="side" /></aside>
  </v-card-text>
  <v-divider />
  <v-card-actions class="flex-wrap px-4" :class="tone" :data-tone="tone"><slot name="actions" /></v-card-actions>
</template>

<style scoped>
.layout {
  display: grid;
  grid-template-columns: 1fr 300px;
  gap: 24px;
}
.main {
  min-width: 0;
}
.success {
  background: rgba(var(--v-theme-success), 0.16);
}
.warning {
  background: rgba(var(--v-theme-warning), 0.16);
}
/* Stays in view while a long description or discussion scrolls. */
aside {
  position: sticky;
  top: 0;
  align-self: start;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
@media (max-width: 799px) {
  .layout {
    grid-template-columns: minmax(0, 1fr);
  }
  aside {
    position: static;
    order: -1;
    flex-flow: row wrap;
    gap: 12px 32px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  /* As tall as the labels with an edit button, so that fields side by side line up. */
  aside :deep(.label) {
    min-height: 32px;
  }
}
</style>
