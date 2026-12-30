<script setup lang="ts">
import type { Label } from '../../shared/schema.ts'

defineProps<{ label: Label }>()
</script>

<template>
  <!-- Flat, so that Vuetify picks black or white text to suit the label's color. -->
  <v-chip :color="`#${label.color}`" variant="flat" size="x-small" class="flex-shrink-0" style="max-width: 100%">{{ label.name }}</v-chip>
</template>
