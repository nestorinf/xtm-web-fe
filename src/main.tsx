import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import AppErrorBoundary from './components/AppErrorBoundary'
import './index.css'
import { installAuthFetchInterceptor } from './authFetchInterceptor'
import { setupPwa } from './pwa'
import { initSentry } from './sentry'

// Primero de todo: si algo revienta durante el arranque, que quede reportado.
initSentry()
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
