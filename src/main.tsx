import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import AppErrorBoundary from './components/AppErrorBoundary'
// Fuentes e iconos AUTO-HOSPEDADOS (no CDN de Google): Vite los empaqueta como .woff2 locales
// y el service worker los precachea (globPatterns incluye woff2). Así funcionan OFFLINE — antes
// venían de fonts.googleapis.com y sin red los iconos se rompían (se veía "play_arrow" en vez
// del símbolo). Los pesos de Inter son los mismos que pedía el <link> del index.html.
// Solo el subconjunto `latin`: cubre el español (ñ y tildes viven en Latin-1 básico). Evita
// empaquetar cyrillic/greek/vietnamese, que inflaban el precache offline sin usarse.
import '@fontsource/inter/latin-400.css'
import '@fontsource/inter/latin-500.css'
import '@fontsource/inter/latin-600.css'
import '@fontsource/inter/latin-700.css'
import '@fontsource/inter/latin-800.css'
import '@fontsource/inter/latin-900.css'
import '@fontsource/material-icons/latin-400.css'
import './index.css'
import { installAuthFetchInterceptor } from './authFetchInterceptor'
import { setupPwa } from './pwa'
import { initSentry } from './sentry'
import { startCrashSentinel } from './crashSentinel'

// Primero de todo: si algo revienta durante el arranque, que quede reportado.
initSentry()
// Justo después: lee el latido de la sesión anterior. Si quedó abierto, la app murió de
// golpe (pantalla blanca) y se reporta ahora — es la única forma de enterarse, porque
// cuando iOS mata el proceso no queda ningún JS vivo para avisar.
startCrashSentinel()
// Antes de montar la app: cualquier llamada a nuestra API que devuelva 401 refresca la
// sesion y se reintenta sola.
installAuthFetchInterceptor()
setupPwa()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {/* Por FUERA del Router: un error dentro de una ruta también rompe al Router, así que
        una barrera por dentro se caería con él. Acá arriba siempre queda algo dibujado. */}
    <AppErrorBoundary>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </AppErrorBoundary>
  </React.StrictMode>
)
