<script setup lang="ts">
import type { Detail } from '../../shared/schema.ts'
import { api } from '../api.ts'
import type { Run } from '../useDetail.ts'
import PickerField from './PickerField.vue'
import TagChip from './TagChip.vue'

const props = defineProps<{ detail: Detail; pending: string | null; run: Run }>()

const loadTags = async () => (await api.pickers(props.detail.repo)).labels
const loadPeople = async () =>
  (await api.pickers(props.detail.repo)).assignable.map(u => ({ id: u.id, name: u.login }))

const saver = (action: 'labels' | 'assignees') => (add: string[], remove: string[]) => {
  const { repo, number, kind } = props.detail
  return props.run(action, () => api[action](repo, number, { kind, add, remove }))
}
const saveTags = saver('labels')
const savePeople = saver('assignees')
</script>

<template>
  <PickerField title="Tags" :current="detail.labels" :load="loadTags" :save="saveTags" :disabled="!!pending">
    <template v-if="detail.labels.length" #default>
      <TagChip v-for="label in detail.labels" :key="label.id" :label="label" />
    </template>
  </PickerField>
  <PickerField
    title="Assignees"
    :current="detail.assignees.map(u => ({ id: u.id, name: u.login }))"
    :load="loadPeople"
    :save="savePeople"
    :disabled="!!pending"
  >
    <template v-if="detail.assignees.length" #default>
      <span v-for="user in detail.assignees" :key="user.id">@{{ user.login }}</span>
    </template>
  </PickerField>
</template>
