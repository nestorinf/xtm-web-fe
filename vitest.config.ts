import { defineConfig } from 'vitest/config'

// Config aparte de vite.config.ts a propósito: esa arrastra el plugin de PWA, que en
// un test run genera service worker y manifest sin ninguna utilidad.
//
// El entorno por defecto sigue siendo `node`: los módulos puros (el motor de audio, el
// centinela) no necesitan DOM y arrancan mucho más rápido sin él. Los archivos que SÍ lo
// necesitan lo piden por archivo con `// @vitest-environment jsdom` — hoy solo
// playerStore.test.ts, porque `playerStore.ts` crea elementos <audio> al importarse.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
