import { computed } from 'vue'
import { useDisplay } from 'vuetify'

/** A phone, held either way: too small to spare room around a dialog. */
export function useSmallScreen() {
  const { xs, height } = useDisplay()
  return computed(() => xs.value || height.value < 500)
}
