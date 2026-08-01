import * as Sentry from '@sentry/react'

// Reporte de errores. El DSN vive en .env (VITE_SENTRY_DSN) y NO en el repo.
// Sin DSN esto no hace nada: útil en desarrollo y para poder apagarlo sin
// tocar código (basta vaciar la variable y reconstruir).
//
// LÍMITE CONOCIDO — no esperar que capture la pantalla en blanco de iOS:
// cuando iOS mata la PWA por presión de memoria, el proceso desaparece sin
// lanzar excepción, sin `unhandledrejection` y sin correr `pagehide`. Sentry
// es JS dentro de ese proceso, así que muere con él y lo que tuviera en cola
// se pierde. Ese modo de fallo se detecta por ausencia (una sesión que no
// cerró limpio), no capturándolo. Ver la bitácora del 2026-07-31.
//
// Lo que SÍ cubre: errores de render (vía AppErrorBoundary), promesas
// rechazadas sin manejar y errores en handlers, de todos los usuarios y no
// solo cuando el fallo se reproduce a mano.

export const initSentry = () => {
  const dsn = import.meta.env.VITE_SENTRY_DSN
  if (!dsn) return

  Sentry.init({
    dsn,
    // Solo produccion: en dev el ruido de Fast Refresh y StrictMode (que monta
    // dos veces a proposito) llenaria el proyecto de falsos positivos.
    enabled: import.meta.env.PROD,
    environment: import.meta.env.PROD ? 'production' : 'development',

    // Sin datos personales: no manda IP ni cabeceras/cookies de la peticion.
    // La app maneja emails y sesiones, y esto sale a un tercero.
    sendDefaultPii: false,

    // Muestreo bajo de performance: el objetivo son los errores, no las
    // trazas, y la cuota gratis se agota rapido con transacciones.
    tracesSampleRate: 0.1,

    // El navegador emite estos dos como error cuando en realidad son ruido:
    // una promesa cancelada al cambiar de pista y el clasico error opaco de
    // scripts de otro origen. Sin filtrarlos tapan los errores reales.
    ignoreErrors: ['AbortError', 'Script error.'],
  })
}
