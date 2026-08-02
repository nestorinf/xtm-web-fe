import * as Sentry from '@sentry/react'
import { plog } from './playerDiagnostics'

// Detector de la pantalla blanca de iOS.
//
// El problema: cuando iOS mata la PWA por presión de memoria, el proceso desaparece sin
// excepción, sin `unhandledrejection` y sin correr `pagehide`. Sentry es JS dentro de ese
// proceso, así que muere con él: **el crash no se puede capturar**.
//
// La salida es detectarlo por AUSENCIA. Mientras la app vive escribe un latido en
// localStorage con lo que estaba pasando. Al arrancar se lee el latido anterior: si
// quedó uno "abierto" (la app nunca cerró limpio), la sesión anterior murió de golpe, y
// el latido dice qué estaba haciendo en ese momento.
//
// Es la única forma de convertir "se me puso la pantalla en blanco" en un dato con
// contexto — sobre todo con 400 instructores, donde el reporte llega tarde y sin detalle.

const HEARTBEAT_KEY = 'xtm_crash_sentinel_v1'

// Cada cuánto se refresca el latido. 5 s es suficiente resolución para saber qué estaba
// pasando (la pista, si descargaba, cuánto llevaba) sin castigar la batería ni escribir
// en disco todo el tiempo.
const HEARTBEAT_INTERVAL_MS = 5000

type Heartbeat = {
  /** Marca de que la sesión estaba viva. Si al arrancar sigue en true, murió de golpe. */
  open: boolean
  startedAt: number
  lastBeatAt: number
  /** Qué estaba haciendo la app. Es lo que convierte el reporte en algo accionable. */
  playing: boolean
  hidden: boolean
  trackTitle: string | null
  /** Cuántas pistas se reprodujeron en la sesión: distingue "murió al arrancar" de
   *  "murió a los 40 min de clase". */
  tracksPlayed: number
  downloading: boolean
  /** Heap de JS cuando el navegador lo expone (Chrome sí, Safari no). */
  heapMb: number | null
  standalone: boolean
}

let timer: ReturnType<typeof setInterval> | null = null
let state: Heartbeat | null = null

const canUseStorage = () => {
  try {
    return typeof window !== 'undefined' && !!window.localStorage
  } catch {
    // Safari lanza SecurityError con el almacenamiento bloqueado — ni siquiera al leer.
    return false
  }
}

const readHeap = (): number | null => {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize?: number } })?.memory
  const used = memory?.usedJSHeapSize
  return typeof used === 'number' ? Math.round(used / 1048576) : null
}

const isStandalone = () => {
  if (typeof window === 'undefined') return false
  const iosStandalone = !!(navigator as Navigator & { standalone?: boolean }).standalone
  return iosStandalone || !!window.matchMedia?.('(display-mode: standalone)').matches
}

const persist = () => {
  if (!state || !canUseStorage()) return
  try {
    window.localStorage.setItem(HEARTBEAT_KEY, JSON.stringify(state))
  } catch {
    // Cuota llena o modo privado. No es motivo para romper la reproducción.
  }
}

/**
 * Lee el latido de la sesión ANTERIOR y, si quedó abierto, lo reporta.
 *
 * Se llama una vez al arrancar, antes de montar. Un latido abierto significa que la
 * sesión previa nunca ejecutó su cierre: o iOS mató el proceso, o hubo un reinicio
 * forzado. En ambos casos es exactamente el síntoma que se está persiguiendo.
 */
const reportPreviousSessionIfCrashed = () => {
  if (!canUseStorage()) return
  let previous: Heartbeat | null = null
  try {
    const raw = window.localStorage.getItem(HEARTBEAT_KEY)
    if (!raw) return
    previous = JSON.parse(raw) as Heartbeat
  } catch {
    return
  }
  if (!previous?.open) return

  // Duración de la sesión muerta y hace cuánto fue. `sinceLastBeatMs` grande significa
  // que el latido se congeló mucho antes del reinicio (p. ej. el usuario tardó en
  // reabrir), así que no confundir "cuándo murió" con "cuándo se enteró la app".
  const detail = {
    sessionMs: Math.max(0, previous.lastBeatAt - previous.startedAt),
    sessionMin: Math.round(Math.max(0, previous.lastBeatAt - previous.startedAt) / 60000),
    sinceLastBeatMs: Math.max(0, Date.now() - previous.lastBeatAt),
    playing: previous.playing,
    hidden: previous.hidden,
    trackTitle: previous.trackTitle,
    tracksPlayed: previous.tracksPlayed,
    downloading: previous.downloading,
    heapMb: previous.heapMb,
    standalone: previous.standalone,
  }

  plog('crash:detected', detail)
  Sentry.captureMessage('Player: sesión anterior terminó de golpe (posible pantalla blanca)', {
    level: 'error',
    tags: {
      source: 'crashSentinel',
      // Etiquetas para poder AGRUPAR en Sentry: si todos los reportes traen
      // `playing:true` y `hidden:false`, el patrón salta a la vista sin abrir uno a uno.
      playing: String(previous.playing),
      hidden: String(previous.hidden),
      downloading: String(previous.downloading),
      standalone: String(previous.standalone),
    },
    extra: detail,
  })

  // Se limpia para no volver a reportar el mismo crash en cada arranque.
  try {
    window.localStorage.removeItem(HEARTBEAT_KEY)
  } catch {}
}

/** Arranca el centinela. Idempotente: llamarlo dos veces no duplica el intervalo. */
export const startCrashSentinel = () => {
  if (typeof window === 'undefined' || timer !== null) return

  reportPreviousSessionIfCrashed()

  state = {
    open: true,
    startedAt: Date.now(),
    lastBeatAt: Date.now(),
    playing: false,
    hidden: typeof document !== 'undefined' && document.hidden,
    trackTitle: null,
    tracksPlayed: 0,
    downloading: false,
    heapMb: readHeap(),
    standalone: isStandalone(),
  }
  persist()

  timer = setInterval(() => {
    if (!state) return
    state.lastBeatAt = Date.now()
    state.hidden = typeof document !== 'undefined' && document.hidden
    state.heapMb = readHeap()
    persist()
  }, HEARTBEAT_INTERVAL_MS)

  // Cierre limpio: si esto corre, la sesión NO murió de golpe y no debe reportarse.
  // `pagehide` es el evento fiable en Safari/iOS (`beforeunload` no dispara en PWA
  // instalada). No cubre el caso del OOM kill — justamente por eso existe el centinela.
  window.addEventListener('pagehide', () => {
    if (!state) return
    state.open = false
    persist()
  })
}

/** Marca qué se está reproduciendo. Lo llama el player en cada cambio de pista. */
export const markSentinelTrack = (title: string | null, playing: boolean) => {
  if (!state) return
  // Solo cuenta cuando cambia de pista de verdad, no en cada re-render.
  if (title && title !== state.trackTitle) state.tracksPlayed += 1
  state.trackTitle = title
  state.playing = playing
  persist()
}

// Las descargas corren en paralelo (el instructor baja una carpeta entera), así que un
// booleano suelto se apagaría al terminar la PRIMERA aunque quedaran cinco corriendo.
// Con un contador el flag refleja "hay al menos una descarga viva".
let activeDownloads = 0

/** Marca que empezó una descarga: es un pico de memoria concentrado y uno de los
 *  sospechosos del crash (el primer reporte fue justo descargando). */
export const beginSentinelDownload = () => {
  activeDownloads += 1
  if (!state || state.downloading) return
  state.downloading = true
  persist()
}

/** Marca que terminó una descarga. Debe llamarse siempre, incluso si falló. */
export const endSentinelDownload = () => {
  activeDownloads = Math.max(0, activeDownloads - 1)
  if (!state || activeDownloads > 0 || !state.downloading) return
  state.downloading = false
  persist()
}
