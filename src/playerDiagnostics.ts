// Diagnóstico del player para cortes de audio que solo se reproducen en el
// dispositivo (iPhone con pantalla bloqueada, modo avión), donde no hay consola
// disponible. Los eventos se guardan en un ring buffer y se persisten en
// localStorage, así se pueden leer luego en /debug/player.
//
// Costo: unos pocos eventos por ventana (no por frame), así que el impacto en
// tiempo de ejecución es irrelevante frente a lo que se está midiendo.

const STORAGE_KEY = 'xtm_player_diag_v1'
const ENABLED_KEY = 'xtm_player_diag_enabled_v1'
const MAX_ENTRIES = 500

export type DiagEntry = {
  t: number
  tag: string
  data?: Record<string, unknown>
}

let buffer: DiagEntry[] = []
let loaded = false
let flushTimer: ReturnType<typeof setTimeout> | null = null

// En Safari, ACCEDER a window.localStorage lanza SecurityError si el almacenamiento
// está bloqueado — no hace falta ni leer una clave. Esto se llama desde el render de
// App.tsx (para mostrar el botón del diagnóstico), así que una excepción acá sería
// pantalla blanca, no un fallo silencioso del player.
const canUseStorage = () => {
  try {
    return typeof window !== 'undefined' && !!window.localStorage
  } catch {
    return false
  }
}

// Opt-in explícito: esto se publica a producción, y encenderlo por defecto haría que
// la app escribiera en el localStorage de todos los usuarios sin motivo. Se activa
// desde Perfil → Diagnóstico, o con localStorage.setItem(ENABLED_KEY,'1').
export const isPlayerDiagEnabled = (): boolean => {
  if (!canUseStorage()) return false
  try {
    return window.localStorage.getItem(ENABLED_KEY) === '1'
  } catch {
    return false
  }
}

export const setPlayerDiagEnabled = (enabled: boolean) => {
  if (!canUseStorage()) return
  window.localStorage.setItem(ENABLED_KEY, enabled ? '1' : '0')
}

const load = () => {
  if (loaded) return
  loaded = true
  if (!canUseStorage()) return
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw) buffer = JSON.parse(raw) as DiagEntry[]
  } catch {
    buffer = []
  }
}

const flush = () => {
  flushTimer = null
  if (!canUseStorage()) return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(buffer))
  } catch {
    // Cuota llena: recortar a la mitad y reintentar una vez.
    buffer = buffer.slice(-Math.floor(MAX_ENTRIES / 2))
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(buffer))
    } catch {}
  }
}

// Se agrupan varias escrituras seguidas, pero con un plazo corto: si iOS mata la
// pestaña mientras la pantalla está bloqueada, no queremos perder los eventos que
// justamente describen el corte.
//
// Con la pantalla BLOQUEADA se escribe de inmediato, sin agrupar: iOS congela los
// timers en background, así que un setTimeout pendiente no corre nunca y el volcado
// quedaría esperando el próximo visibilitychange — que no llega si el sistema mata la
// PWA antes. Justamente el escenario que se está midiendo. Son unos pocos eventos por
// salto de ventana, así que escribir directo no es un costo relevante.
const scheduleFlush = () => {
  if (typeof document !== 'undefined' && document.hidden) {
    if (flushTimer) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    flush()
    return
  }
  if (flushTimer) return
  flushTimer = setTimeout(flush, 400)
}

export const plog = (tag: string, data?: Record<string, unknown>) => {
  if (!isPlayerDiagEnabled()) return
  load()
  buffer.push({ t: Date.now(), tag, ...(data ? { data } : {}) })
  if (buffer.length > MAX_ENTRIES) buffer = buffer.slice(-MAX_ENTRIES)
  scheduleFlush()
}

export const readPlayerDiag = (): DiagEntry[] => {
  load()
  return buffer.slice()
}

export const clearPlayerDiag = () => {
  buffer = []
  loaded = true
  if (!canUseStorage()) return
  try {
    window.localStorage.removeItem(STORAGE_KEY)
  } catch {}
}

// El bloqueo/desbloqueo de pantalla es el dato que decide qué ruta del player se
// ejecuta (iOS mantiene un solo elemento vivo en background), así que se registra
// junto con todo lo demás, y se fuerza el volcado antes de que la pestaña muera.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    plog('visibility', { hidden: document.hidden })
    flush()
  })
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => flush())
}
