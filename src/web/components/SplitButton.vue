<script setup lang="ts" generic="T extends string">
import { mdiChevronDown } from '@mdi/js'
import { computed } from 'vue'

/** The menu only picks what the button does, so that nothing starts from the menu itself. */
const props = defineProps<{
  options: { value: T; label: string; choice?: string }[]
  menuLabel: string
  disabled?: boolean
  loading?: boolean
  color?: string
  variant?: 'flat' | 'tonal'
}>()
const picked = defineModel<T>({ required: true })
const emit = defineEmits<{ run: [] }>()
const label = computed(() => props.options.find(o => o.value === picked.value)?.label)
</script>

<template>
  <div class="d-flex align-center">
    <v-btn :color="color" :variant="variant ?? 'tonal'" :disabled="disabled" :loading="loading" @click="emit('run')">
      {{ label }}
    </v-btn>
    <v-menu v-if="options.length > 1">
      <template #activator="{ props: activator }">
        <v-btn
          v-bind="activator"
          :icon="mdiChevronDown"
          :disabled="disabled"
          size="small"
          variant="text"
          :aria-label="menuLabel"
        />
      </template>
      <v-list>
        <v-list-item v-for="o in options" :key="o.value" :data-choice="o.value" @click="picked = o.value">
          {{ o.choice ?? o.label }}
        </v-list-item>
      </v-list>
    </v-menu>
  </div>
</template>
