import { createVuetify } from 'vuetify'
import { aliases, mdi } from 'vuetify/iconsets/mdi-svg'

export const createAppVuetify = () =>
  createVuetify({
    theme: { defaultTheme: 'system' },
    icons: { defaultSet: 'mdi', aliases, sets: { mdi } },
  })
