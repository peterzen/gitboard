<script setup lang="ts">
import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { computed } from 'vue'

const props = withDefaults(defineProps<{ text: string; empty?: string }>(), { empty: 'No description' })

// Anyone who can comment can write this HTML, and the page can merge code.
// Styles, classes and IDs go too, so it can't cover or imitate the real buttons.
const purify = DOMPurify(window)
purify.addHook('afterSanitizeAttributes', node => {
  if (node.tagName !== 'A' || !node.hasAttribute('href')) return
  const url = URL.parse(node.getAttribute('href')!, 'https://github.com')
  if (url) node.setAttribute('href', url.href)
  node.setAttribute('target', '_blank')
  node.setAttribute('rel', 'noopener noreferrer')
})

const html = computed(() =>
  purify.sanitize(marked.parse(props.text, { async: false, gfm: true, breaks: true }), {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'dialog'],
    FORBID_ATTR: ['style', 'class', 'id', 'name'],
  }),
)
</script>

<template>
  <p v-if="!text.trim()" class="text-medium-emphasis">{{ empty }}</p>
  <!-- eslint-disable-next-line vue/no-v-html -->
  <div v-else class="markdown" v-html="html" />
</template>

<style scoped>
.markdown {
  overflow-wrap: anywhere;
}
.markdown :deep(img) {
  max-width: 100%;
}
.markdown :deep(pre) {
  overflow-x: auto;
  padding: 8px;
  border-radius: 4px;
  background: rgba(128, 128, 128, 0.12);
}
.markdown :deep(:is(p, ul, ol, pre, blockquote, table)) {
  margin-bottom: 12px;
}
.markdown :deep(:is(ul, ol)) {
  padding-left: 24px;
}
.markdown :deep(a) {
  color: rgb(var(--v-theme-primary));
}
</style>
