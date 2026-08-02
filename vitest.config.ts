import { defineConfig } from 'vitest/config'

// Config aparte de vite.config.ts a propósito: esa arrastra el plugin de PWA, que en
// un test run genera service worker y manifest sin ninguna utilidad. Acá solo corren
// módulos puros (el motor de audio), así que no hace falta ni React ni DOM real.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
