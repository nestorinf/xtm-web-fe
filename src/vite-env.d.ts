/// <reference types="vite/client" />

// Sin esto, `import.meta.env` no existe para TypeScript y `tsc --noEmit` marca
// error en cada uso (config.ts, audioCache.ts, App.tsx, sentry.ts). El build de
// Vite igual funcionaba, y por eso el error pasó desapercibido: `npm run build`
// no typechequea. Tipar las variables además da autocompletado y detecta typos
// en los nombres.

interface ImportMetaEnv {
  readonly VITE_API_URL?: string
  readonly VITE_NOTIFICATIONS_SOCKET_URL?: string
  readonly VITE_NOTIFICATIONS_SOCKET_PATH?: string
  readonly VITE_AUTH_REFRESH_INTERVAL_SECONDS?: string
  readonly VITE_SENTRY_DSN?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
