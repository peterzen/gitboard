import vue from '@vitejs/plugin-vue'
import vuetify from 'vite-plugin-vuetify'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [vue(), vuetify({ autoImport: true })],
  build: { outDir: 'dist/web', chunkSizeWarningLimit: 1000 },
  server: {
    // Keep the browser's Host header: the server compares it with Origin.
    proxy: { '/api': { target: 'http://127.0.0.1:4000', changeOrigin: false } },
  },
  test: {
    environment: 'node',
    pool: 'threads',
    include: ['src/**/*.test.ts'],
    server: { deps: { inline: ['vuetify', '@wdns/vuetify-inline-fields'] } },
    // Vitest would pick the CommonJS build, which can't load Vuetify's CSS.
    alias: { '@wdns/vuetify-inline-fields': '@wdns/vuetify-inline-fields/dist/vuetify-inline-fields.es.js' },
  },
})
