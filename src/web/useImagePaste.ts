import { nextTick, type Ref, ref } from 'vue'
import { MAX_UPLOAD_BYTES, UPLOAD_TYPES } from '../shared/schema.ts'
import { api } from './api.ts'

let pastes = 0

/** Uploads images pasted into a text area, and links them in its Markdown. */
export function useImagePaste(repo: () => string, text: Ref<string>) {
  const uploading = ref(0)
  const uploadError = ref<string | null>(null)

  /** Replaces part of the text, keeping the cursor where the user has it. */
  async function replace(field: HTMLTextAreaElement, start: number, end: number, by: string) {
    const move = (at: number) => (at >= end ? at + by.length - (end - start) : Math.min(at, start))
    const [from, to] = [move(field.selectionStart), move(field.selectionEnd)]
    text.value = text.value.slice(0, start) + by + text.value.slice(end)
    await nextTick()
    field.setSelectionRange(from, to)
  }

  async function upload(field: HTMLTextAreaElement, image: File) {
    const alt = image.name.replace(/\.\w+$/, '').replace(/[\\[\]\n\r]/g, ' ')
    const placeholder = `![Uploading ${alt} ${++pastes}…]()`
    uploading.value++
    let link = ''
    try {
      const { selectionStart: start, selectionEnd: end } = field
      // Otherwise the placeholder would end up selected, and the next key would delete it.
      field.setSelectionRange(end, end)
      await replace(field, start, end, placeholder)
      if (image.size > MAX_UPLOAD_BYTES) throw new Error('Images must be at most 10 MB')
      link = `![${alt}](${(await api.upload(repo(), image)).url})`
    } catch (e) {
      uploadError.value = (e as Error).message
    }
    const at = text.value.indexOf(placeholder)
    if (at >= 0) await replace(field, at, at + placeholder.length, link)
    uploading.value--
  }

  async function paste(event: ClipboardEvent) {
    const field = event.target
    const clipboard = event.clipboardData
    if (!(field instanceof HTMLTextAreaElement) || !clipboard) return
    const images = [...clipboard.files].filter(f => UPLOAD_TYPES.includes(f.type))
    // Office apps add a picture of copied text. The text is what's wanted then.
    if (!images.length || clipboard.getData('text/plain')) return
    event.preventDefault()
    uploadError.value = null
    for (const image of images) await upload(field, image)
  }

  return { uploading, uploadError, paste }
}
