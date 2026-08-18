import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  build: {
    // El chunk de arranque restante (~580 kB) es código propio de la app (Library.tsx es
    // grande), no librerías: ya se separaron los vendors y se difirieron las vistas admin.
    // Se sube el umbral del aviso para no ensuciar el CI; reducirlo más requiere partir
    // componentes, que es refactor de código, no de build.
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        // Vendor chunks separados: las librerías de terceros casi nunca cambian entre
        // despliegues, así que al aislarlas el navegador las conserva en caché y solo
        // re-descarga el código propio cuando publicas. Antes todo iba en un único bundle
        // de ~1 MB que se re-bajaba entero en cada deploy.
        manualChunks(id) {
          if (!id.includes('node_modules')) return
          if (id.includes('@sentry')) return 'vendor-sentry'
          if (id.includes('@dnd-kit')) return 'vendor-dnd'
          // `@remix-run/router` va OBLIGATORIAMENTE aquí: es dependencia de
          // react-router, así que si cae en vendor-misc se forma un ciclo entre
          // chunks — vendor-react importa vendor-misc (por el router) y
          // vendor-misc importa vendor-react (zustand y demás usan React). Con un
          // ciclo, uno de los dos se evalúa antes de que el otro esté
          // inicializado y React llega `undefined`, con el error en tiempo de
          // ejecución "Cannot read properties of undefined (reading 'useState')".
          // Este grupo debe quedar AUTOCONTENIDO: nada de lo que hay aquí puede
          // depender de vendor-misc.
          if (
            id.includes('react-router') ||
            id.includes('@remix-run/router') ||
            id.includes('/react/') ||
            id.includes('/react-dom/') ||
            id.includes('/scheduler/')
          ) {
            return 'vendor-react'
          }
          if (id.includes('react-datepicker') || id.includes('date-fns')) return 'vendor-datepicker'
          // socket.io arrastra dependencias que se referencian entre sí; agruparlo con el
          // resto de vendor evita chunks circulares.
          return 'vendor-misc'
        },
      },
    },
  },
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
        theme_color: '#0a0f1a',
        background_color: '#0a0f1a',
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
