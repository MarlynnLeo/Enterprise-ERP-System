import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  test: {
    environment: 'jsdom',
    // Element Plus style entry points import CSS; let Vite transform them.
    server: { deps: { inline: ['element-plus'] } },
    setupFiles: ['./tests/setup/browserStorage.js'],
    include: ['tests/**/*.test.js'],
    clearMocks: true,
    restoreMocks: true
  }
})
