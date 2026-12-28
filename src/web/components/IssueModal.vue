<script setup lang="ts">
import type { CloseBody, IssueDetail } from '../../shared/schema.ts'
import { api } from '../api.ts'
import type { Run } from '../useDetail.ts'
import { hashFor } from '../useModalRoute.ts'
import BodyField from './BodyField.vue'
import CloseMenu from './CloseMenu.vue'
import CommentForm from './CommentForm.vue'
import CommentList from './CommentList.vue'
import DetailField from './DetailField.vue'
import ItemLayout from './ItemLayout.vue'
import ItemPickers from './ItemPickers.vue'

const props = defineProps<{ detail: IssueDetail; pending: string | null; run: Run }>()
const editing = defineModel<boolean>('editing', { default: false })
const commenting = defineModel<boolean>('commenting', { default: false })

const close = (body: CloseBody) => props.run('close', () => api.close(props.detail.repo, props.detail.number, body))
const reopen = () => props.run('reopen', () => api.reopen(props.detail.repo, props.detail.number, { kind: 'issue' }))
</script>

<template>
  <ItemLayout>
    <template #main>
      <BodyField v-model:editing="editing" :detail="detail" :pending="pending" :run="run" />
      <h3 class="text-title-small mt-4">Comments ({{ detail.comments.length }})</h3>
      <CommentList :comments="detail.comments" />
      <CommentForm v-model:commenting="commenting" :detail="detail" :pending="pending" :run="run" />
    </template>
    <template #side>
      <ItemPickers :detail="detail" :pending="pending" :run="run" />
      <DetailField v-if="detail.linkedPrs.length" label="Linked PR">
        <a v-for="n in detail.linkedPrs" :key="n" :href="hashFor({ repo: detail.repo, view: 'pr', number: n })" class="mr-2"
          >#{{ n }}</a
        >
      </DetailField>
    </template>
    <template #actions>
      <v-spacer />
      <CloseMenu v-if="detail.state === 'OPEN'" :disabled="!!pending" :loading="pending === 'close'" @close="close" />
      <v-btn v-else variant="tonal" :disabled="!!pending" :loading="pending === 'reopen'" @click="reopen">Reopen</v-btn>
    </template>
  </ItemLayout>
</template>
