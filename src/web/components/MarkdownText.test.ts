// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import MarkdownText from './MarkdownText.vue'

const html = (text: string) => mount(MarkdownText, { props: { text } }).html()

it('renders Markdown', () => expect(html('**bold**\n\n- a')).toMatch(/<strong>bold<\/strong>[\s\S]*<li>a/))
it.each([
  '<img src=x onerror=alert(1)>',
  '<script>alert(1)</script>',
  '[x](javascript:alert(1))',
  '<a href="javascript:alert(1)">x</a>',
  '<form action="https://evil.test"><button>Merge</button></form>',
  '<div style="position:fixed;inset:0" class="v-overlay" id="app">x</div>',
  '<style>body{display:none}</style>',
  '<iframe src="https://evil.test"></iframe>',
])('makes %s safe', text => {
  expect(html(text)).not.toMatch(/onerror|<script|javascript:|<form|<button|style|v-overlay|id="app"|<iframe/)
})
it('opens links in a new tab, resolving GitHub paths', () => {
  const out = html('[a](https://example.com) [b](/o/api/issues/1)')
  expect(out).toContain('href="https://example.com/"')
  expect(out).toContain('href="https://github.com/o/api/issues/1"')
  expect(out.match(/target="_blank"/g)).toHaveLength(2)
  expect(out.match(/rel="noopener noreferrer"/g)).toHaveLength(2)
})
it('loads uploaded images through the server, and others directly', () => {
  const id = '5814ad3c-0000-4000-8000-0123456789ab'
  const upload = `https://github.com/user-attachments/assets/${id}`
  expect(html(`![a](${upload})`)).toContain(`src="/api/attachments/${id}"`)
  expect(html(`<img width="100" src="${upload}">`)).toContain(`src="/api/attachments/${id}"`)
  expect(html('![a](https://example.com/a.png)')).toContain('src="https://example.com/a.png"')
})
it('says when there is no text', () => expect(html('  ')).toContain('No description'))
