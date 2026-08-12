import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // 'prompt' (not 'autoUpdate'): autoUpdate makes vite-plugin-pwa's runtime call
      // window.location.reload() the instant a new SW activates — which the browser
      // re-checks for right when the PWA resumes from background, causing an
      // unannounced blank-screen reload exactly on that resume. The app already has
      // its own user-facing update banner (App.tsx forceRefreshApp), so the SW just
      // needs to register and update in the background without forcing a reload.
      registerType: 'prompt',
      includeAssets: ['favicon.ico', 'pwa-192x192.png', 'pwa-512x512.png'],
      manifest: {
        name: 'XB Music',
        short_name: 'XB Music',
        description: 'Tu música, en cualquier momento',
        theme_color: '#000000',
        background_color: '#000000',
        display: 'standalone',
        orientation: 'portrait',
        scope: '/',
        start_url: '/',
        icons: [
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        // Serve the precached app shell (index.html) for ANY navigation request when
        // the network is unavailable, so the PWA boots offline (close & reopen while
        // offline still loads). API and stream requests are excluded so they never
        // receive the HTML shell instead of their real (failing) response.
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/api/search'),
            handler: 'NetworkFirst',
            options: { cacheName: 'search-cache', expiration: { maxEntries: 20, maxAgeSeconds: 3600 } }
          },
          {
            // EL AUDIO NUNCA PASA POR EL SERVICE WORKER.
            //
            // Los patrones anteriores exigían `/api/stream`, pero la API real vive bajo un
            // GATEWAY CON NAMESPACE (`config.ts`: `API_URL = <base>/bk`), así que la ruta
            // efectiva es `/api/bk/stream` — y `'/api/bk/stream'.startsWith('/api/stream')`
            // es FALSO. La regla `NetworkOnly` no se aplicaba nunca y el audio caía en el
            // manejo por defecto de Workbox.
            //
            // Eso importa porque el audio se sirve con peticiones `Range` (206 Partial
            // Content): si el SW se interpone y no devuelve un 206 válido, el elemento se
            // queda sin datos. Síntomas reportados en device: la canción entrante corta
            // justo al terminar el crossfade, y reproducciones que quedan en silencio.
            //
            // Ahora se busca el segmento `/stream` en CUALQUIER punto de la ruta, así el
            // patrón sobrevive a que cambie el namespace del gateway (`bk`, `auth`, …) o a
            // que se despliegue bajo otro prefijo. `stream.m4a` es la variante de Safari
            // (ver `audioCache.ts`), y `/stream/…` cubre `dj-sold`, `prepare` y `cache`.
            urlPattern: ({ url }) =>
              /\/stream(\.m4a)?(\/|$|\?)/.test(url.pathname + url.search) ||
              /\/uploaded-tracks\/[^/]+\/stream/.test(url.pathname),
            handler: 'NetworkOnly',
            options: {
              cacheName: 'audio-stream-network-only',
            },
          }
        ]
      }
    })
  ],
  server: {
    watch: {
      usePolling: true,
    },
    proxy: {
      '/api': {
        target: 'http://xtreme-bike-backend:3000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, '')
      }
    }
  }
})
