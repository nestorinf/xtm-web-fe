import { create } from 'zustand'
import type { Track } from './libraryStore'
import {
  canUseContinuousStreamTrack,
  cacheTrackInBackground,
  CONTINUOUS_BYTES_PER_SECOND,
  estimateContinuousRenderPeakBytes,
  renderContinuousBlob,
  fetchTrackObjectUrlForPlayback,
  getCachedTrackObjectUrl,
  getTrackStreamUrl,
  isTrackTemporarilyBlocked,
  markTrackTemporarilyBlocked,
} from '../audioCache'
import { getApiUrl } from '../config'
import { useAuthStore } from './authStore'
import * as Sentry from '@sentry/react'
import { getEffectiveTrackBpm, setStoredTrackBpm, withStoredTrackBpm } from '../utils/bpmStore'
import { plog } from '../playerDiagnostics'

/** Parse "M:SS" or "H:MM:SS" → seconds */
const parseDuration = (raw?: string): number => {
  if (!raw) return 0
  const parts = raw.split(':').map(Number)
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  return 0
}

const CROSSFADE_TOLERANCE_SEC = 4
const MIN_EFFECTIVE_CROSSFADE_SEC = 0.35
const CROSSFADE_START_HEADROOM_SEC = 0.45
const CROSSFADE_PREWARM_SEC = 15
const CROSSFADER_STORAGE_KEY = 'xtreme_player_crossfade_sec_v1'
const SCOPED_CROSSFADER_STORAGE_KEY = 'xtreme_player_crossfade_by_scope_v1'

const readStoredCrossfadeSec = () => {
  if (typeof window === 'undefined') return 0
  try {
    const raw = window.localStorage.getItem(CROSSFADER_STORAGE_KEY)
    if (!raw) return 0
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return 0
    return Math.max(0, parsed)
  } catch {
    return 0
  }
}

const persistCrossfadeSec = (sec: number) => {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(CROSSFADER_STORAGE_KEY, String(Math.max(0, sec)))
  } catch {}
}

const readStoredCrossfadeScopes = (): Record<string, number> => {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(SCOPED_CROSSFADER_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    return Object.entries(parsed).reduce<Record<string, number>>((acc, [key, value]) => {
      const seconds = Number(value)
      if (key && Number.isFinite(seconds) && seconds >= 0) acc[key] = seconds
      return acc
    }, {})
  } catch {
    return {}
  }
}

const persistCrossfadeScopes = (scopes: Record<string, number>) => {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(SCOPED_CROSSFADER_STORAGE_KEY, JSON.stringify(scopes))
  } catch {}
}

const readStoredCrossfadeSecForScope = (scopeKey?: string | null): number => {
  if (!scopeKey) return readStoredCrossfadeSec()
  const scopes = readStoredCrossfadeScopes()
  if (Object.prototype.hasOwnProperty.call(scopes, scopeKey)) {
    return Math.max(0, Number(scopes[scopeKey] || 0))
  }
  return 0
}

const persistCrossfadeSecForScope = (scopeKey: string, sec: number) => {
  const scopes = readStoredCrossfadeScopes()
  scopes[scopeKey] = Math.max(0, sec)
  persistCrossfadeScopes(scopes)
}
const isIOSStandaloneMode = () => {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  const iOSByUA = /iPad|iPhone|iPod/i.test(ua)
  const iPadOSDesktopUA = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
  const standalone = !!((navigator as Navigator & { standalone?: boolean }).standalone || window.matchMedia?.('(display-mode: standalone)').matches)
  return (iOSByUA || iPadOSDesktopUA) && standalone
}

const isIOSDevice = () => {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  const iOSByUA = /iPad|iPhone|iPod/i.test(ua)
  const iPadOSDesktopUA = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
  return iOSByUA || iPadOSDesktopUA
}

const getClipStartSec = (track?: Track | null): number =>
  Number.isFinite(track?.clipStartSec) ? Math.max(0, Number(track?.clipStartSec)) : 0

const getClipEndSec = (track?: Track | null): number | null =>
  Number.isFinite(track?.clipEndSec) ? Math.max(0, Number(track?.clipEndSec)) : null

const getTrackPlayableDurationSec = (track?: Track | null, fallbackDurationSec = 0): number => {
  if (!track) return 0
  const clipStart = getClipStartSec(track)
  const clipEnd = getClipEndSec(track)
  const parsed = parseDuration(track.durationRaw)
  const end = clipEnd ?? (parsed > 0 ? parsed : fallbackDurationSec)
  return Math.max(0, end - clipStart)
}

const getTrackEffectiveEndSec = (
  track: Track | null | undefined,
  audioDurationSec: number | null,
  stateDurationSec = 0,
): number | null => {
  if (!track) return audioDurationSec
  const clipEnd = getClipEndSec(track)
  if (clipEnd !== null) return clipEnd

  const parsed = parseDuration(track.durationRaw)
  if (parsed > 0) return parsed

  const clipStart = getClipStartSec(track)
  if (Number.isFinite(stateDurationSec) && stateDurationSec > 0) {
    return clipStart + stateDurationSec
  }
  return audioDurationSec
}

const getValidatedDurationSec = (track: Track | null | undefined, measuredDurationSec: number): number => {
  if (!track) return Math.max(0, measuredDurationSec || 0)
  const clipStart = getClipStartSec(track)
  const clipEnd = getClipEndSec(track)
  if (clipEnd !== null) return Math.max(0, clipEnd - clipStart)

  const parsed = parseDuration(track.durationRaw)
  const parsedPlayable = parsed > 0 ? Math.max(0, parsed - clipStart) : 0
  const measuredPlayable = Number.isFinite(measuredDurationSec) && measuredDurationSec > 0
    ? Math.max(0, measuredDurationSec - clipStart)
    : 0

  if (parsedPlayable > 0 && measuredPlayable > 0) {
    const ratio = measuredPlayable / parsedPlayable
    // Some upstream streams (mostly mp3 fallbacks) report unstable metadata duration.
    // When it diverges too much from known catalog duration, trust catalog value.
    if (ratio > 1.35 || ratio < 0.55) return parsedPlayable
  }

  return measuredPlayable || parsedPlayable
}

const normalizeClipEdge = (value?: number | null) =>
  Number.isFinite(value) ? Math.max(0, Number(value)) : -1

const getTrackIdentity = (track?: Track | null) => {
  if (!track) return ''
  const clipStart = normalizeClipEdge(track.clipStartSec)
  const clipEnd = normalizeClipEdge(track.clipEndSec)
  return `${track.id || ''}::${track.url || ''}::${clipStart}::${clipEnd}`
}

const getEffectiveCrossfadeSec = (
  configuredSec: number,
  currentTrack?: Track | null,
  nextTrack?: Track | null,
  currentFallbackDurationSec = 0,
  nextFallbackDurationSec = 0,
): number => {
  let effective = Math.max(0, configuredSec)
  if (effective <= 0) return 0

  const currentDuration = getTrackPlayableDurationSec(currentTrack, currentFallbackDurationSec)
  if (currentDuration > 0) {
    effective = Math.min(effective, Math.max(0, currentDuration - CROSSFADE_TOLERANCE_SEC))
  }

  const nextDuration = getTrackPlayableDurationSec(nextTrack, nextFallbackDurationSec)
  if (nextDuration > 0) {
    effective = Math.min(effective, Math.max(0, nextDuration - CROSSFADE_TOLERANCE_SEC))
  }

  return Math.max(0, effective)
}

type ContinuousPlayback = {
  queueKey: string
  queue: Track[]
  durations: number[]
  starts: number[]
  startIndex: number
  crossfadeSec: number
  startOffsetSec: number
}

let continuousPlayback: ContinuousPlayback | null = null
// Retained WAV blob of the active continuous render, so iOS lock-screen resume can
// mint a fresh object URL (forces a real reload → re-routes audio out of silence).
let continuousBlob: Blob | null = null
// Pre-rendered NEXT window blob, prepared ahead of the boundary so the transition
// only needs a blob swap (no OfflineAudioContext / no network) — which is the only
// thing that works while the screen is locked on iOS.
// The next window OVERLAPS the current one by its last track: it is rendered from
// that track at startOffsetSec = duration - crossfade, so the blob begins with the
// boundary crossfade already baked (tail of the last track fading into the next
// one). tailSec is that overlapped tail length — the swap fires tailSec before the
// current blob ends, landing exactly on the baked crossfade. Without this overlap,
// cada borde de ventana era un corte seco sin crossfade.
let continuousNextBlob: {
  startIndex: number
  blob: Blob
  durations: number[]
  startOffsetSec: number
  tailSec: number
  // Las pistas EXACTAS con las que se horneó este blob.
  //
  // Antes el borde volvía a llamar a `computeContinuousWindow` para reconstruirlas y
  // exigía que diera la misma cantidad que `durations`. Eso ataba el swap a que el
  // cálculo de ventana fuera reproducible bit a bit — y dejó de serlo en cuanto el
  // presupuesto pasó a depender de cosas que cambian entre el horneado y el borde
  // (espacio libre, velocidad medida, cuánto falta de la ventana actual). Si el
  // recálculo daba una pista de diferencia, el handoff se abortaba y caía a `next()`:
  // un salto de pista audible, peor que el borde.
  //
  // Guardar lo que realmente se horneó elimina esa clase entera de desincronización.
  tracks: Track[]
} | null = null
let continuousNextRenderKey: string | null = null

// The next-window blob, already assigned to the IDLE audio element and buffered while
// the current window is still playing, so the boundary hop is a pure play()/pause()
// handoff. Assigning the blob to the LIVE element at the boundary (the previous
// behaviour) runs the media element load algorithm on the audio that is sounding:
// playback is aborted, a ~200 MB WAV is re-parsed and re-seeked before it can resume.
// That is the ~1s dropout heard at every window boundary — typically on the 5th song,
// exactly where the baked boundary crossfade sits.
let continuousPassivePrimed: { key: string; engine: 'A' | 'B'; startIndex: number } | null = null
let continuousPassivePrimeInFlight: string | null = null

// Stall watchdog bookkeeping: compares wall-clock progress against the element's own
// currentTime, so a dropout is measured directly from the audio output instead of being
// inferred from whichever subsystem we currently suspect.
let lastContinuousTickWallMs = 0
let lastContinuousTickTime = 0

// Release a stale primed window. Only ever touches an element that is NOT the one
// currently playing, so it can never interrupt live audio.
const clearPrimedPassiveWindow = () => {
  const primed = continuousPassivePrimed
  continuousPassivePrimed = null
  continuousPassivePrimeInFlight = null
  if (!primed || primed.engine === activeEngine) return
  const audio = primed.engine === 'A' ? audioA : audioB
  try {
    audio.pause()
  } catch {}
}

const resetContinuousNextRender = () => {
  continuousNextBlob = null
  continuousNextRenderKey = null
  clearPrimedPassiveWindow()
}

// Pre-rendered FIRST window for a collection the user is about to play (e.g. a DJ
// carpeta preloaded on entry). Lets playContinuous skip the expensive
// OfflineAudioContext bake, so pressing play starts almost instantly — the "loading"
// users saw on fully-downloaded DJ tracks was this bake, not partial streaming.
let preparedContinuous: { key: string; blob: Blob; durations: number[] } | null = null
let preparedContinuousInFlight: string | null = null
let preparedContinuousPromise: Promise<void> | null = null
const buildPreparedContinuousKey = (windowTracks: Track[], crossfade: number) =>
  `${windowTracks.map(getTrackIdentity).join('|')}:${crossfade}`
let continuousSeekTimer: ReturnType<typeof setTimeout> | null = null
let continuousSeekTargetSec: number | null = null

const clearContinuousSeekTimer = () => {
  if (!continuousSeekTimer) return
  clearTimeout(continuousSeekTimer)
  continuousSeekTimer = null
}

const buildQueueKey = (queue: Track[]) => queue.map(getTrackIdentity).join('||')

const getTrackDurationForTimeline = (track: Track) => {
  const parsed = parseDuration(track.durationRaw)
  const duration = getTrackPlayableDurationSec(track, parsed)
  return duration > 0 ? duration : 1
}

// ¿La duración de esta pista es CONFIABLE para dimensionar la ventana?
//
// getTrackDurationForTimeline cae a 1 segundo cuando no hay metadato. Eso es aceptable
// para pintar la barra de progreso, pero es veneno para el presupuesto de la ventana:
// una pista de 15 min sin durationRaw contaría como 1 s, la ventana metería muchas
// pistas de más y el blob real pesaría muchísimo más de lo presupuestado. Peor aún,
// renderContinuousBlob SÍ la mide bien (decodifica cuando falta el metadato), así que
// ventana y blob quedarían describiendo cosas distintas: el chequeo de longitudes del
// swap falla y el handoff aborta cayendo a next() — que se oye como un salto de pista.
//
// Las duraciones de una playlist son heterogéneas por naturaleza (2:30, 4, 5, 15 min…),
// así que no se puede asumir un valor típico: si no hay dato, se corta la ventana ahí.
const hasReliableDurationForWindow = (track: Track) => {
  const parsed = parseDuration(track.durationRaw)
  return getTrackPlayableDurationSec(track, parsed) > 0
}

// ─── Presupuesto de la ventana continua ──────────────────────────────────────
//
// La ventana debe cubrir TODA la cola que se pueda: cada borde de ventana obliga a
// reasignar `src` al elemento que suena, y eso en iOS bloqueado es un hueco audible
// (~0.8 s) que no se puede tapar con un segundo elemento. Menos bordes = menos cortes.
//
// Acá no hay ningún tope en MB ni en cantidad de pistas escrito a mano. Hay TRES
// límites, y cada uno se calcula a partir de algo que el dispositivo reporta o que ya
// medimos en esta sesión:
//
//   1. BLOB STORAGE — cuánto puede pesar el WAV horneado. De `storage.estimate()`.
//   2. RAM          — qué pista se puede decodificar. De `estimateContinuousRenderPeakBytes`.
//   3. TIEMPO       — que hornear la ventana siguiente termine antes de que la actual
//                     se acabe. De la velocidad de horneado MEDIDA en este equipo.
//
// El punto clave que habilita ventanas grandes: desde que `renderContinuousBlob` suelta
// cada tramo como Blob, **el pico de RAM del horneado ya no depende del tamaño de la
// ventana** (lo manda la pista más larga, que se decodifica de a una). Antes el PCM de
// la ventana entera vivía en el heap y por eso el presupuesto tenía que ser un techo de
// RAM. Ahora el tamaño lo manda el blob storage, que es mucho más holgado y además
// medible.

// Única cifra de POLÍTICA del módulo (no es una capacidad inventada: es qué fracción de
// lo que el dispositivo dice tener libre nos permitimos tomar). El resto del origen
// —pistas cacheadas, imágenes, IndexedDB— comparte esa cuota, y quedarse sin espacio a
// mitad de clase es peor que un borde de más.
const LIVE_BLOB_SAFETY_FRACTION = 0.5

// Margen sobre el tiempo de horneado medido. Cubre que el horneado compite por CPU con
// la reproducción y que la medición varía entre ventanas.
const BAKE_TIME_SAFETY = 0.5

// Espacio libre reportado por el navegador. Se refresca de forma asíncrona y se lee
// sincrónicamente desde el armado de la ventana; `null` = todavía sin dato (o el
// navegador no lo expone), y en ese caso el límite de storage no se aplica.
let liveBlobBudgetBytes: number | null = null
let storageProbeInFlight = false

const refreshLiveBlobBudget = () => {
  if (storageProbeInFlight) return
  if (typeof navigator === 'undefined') return
  const estimate = navigator.storage?.estimate
  if (typeof estimate !== 'function') return
  storageProbeInFlight = true
  void navigator.storage
    .estimate()
    .then((result) => {
      const quota = Number(result.quota) || 0
      const usage = Number(result.usage) || 0
      const free = Math.max(0, quota - usage)
      if (free <= 0) return
      liveBlobBudgetBytes = Math.floor(free * LIVE_BLOB_SAFETY_FRACTION)
      plog('budget:storage', {
        quotaMb: Math.round(quota / 1048576),
        usageMb: Math.round(usage / 1048576),
        liveBudgetMb: Math.round(liveBlobBudgetBytes / 1048576),
      })
    })
    .catch(() => {})
    .then(() => {
      storageProbeInFlight = false
    })
}

// Autocorrección: si un horneado falla por falta de memoria, el presupuesto que veníamos
// usando era demasiado optimista para este equipo — se recorta a la mitad de lo que
// realmente se intentó y de ahí en más las ventanas salen más chicas. Es la única forma
// honesta de acotar sin inventar un número: que lo diga el dispositivo fallando una vez.
const shrinkLiveBlobBudgetAfterFailure = (attemptedBytes: number) => {
  const shrunk = Math.max(1, Math.floor(attemptedBytes / 2))
  if (liveBlobBudgetBytes === null || shrunk < liveBlobBudgetBytes) {
    liveBlobBudgetBytes = shrunk
    plog('budget:shrink', { toMb: Math.round(shrunk / 1048576) })
  }
}

// Techo ABSOLUTO por ventana, independiente del disco.
//
// El presupuesto de storage (`liveBlobBudgetBytes`) sale de `storage.estimate()`, que
// mide DISCO. En un iPhone con 39 GB libres autoriza ~19 GB por ventana: nunca frena
// nada. Pero el límite que mata la app no es el disco, es la memoria que iOS le concede
// al proceso — y esa no se puede consultar desde el navegador.
//
// 240 MB ≈ 23 min de audio por ventana. Se subió desde 80 MB tras medirlo en el
// dispositivo: con 80 MB las ventanas quedaban tan cortas que el motor se pasaba la
// clase horneando (11 horneados en 31 s en el log real), el `bakerate` se desplomaba
// de 860 a 254 y la app moría igual — pero por CPU y por churn de blobs, no por
// acumulación. Ventana más grande = menos horneados = menos presión, aunque cada blob
// pese más. El pico en régimen (dos ventanas conviviendo) queda en ~480 MB, que es
// mucho, pero el horneado sostenido demostró ser peor.
const MAX_WINDOW_BYTES = 240 * 1024 * 1024

// Presupuesto para UNA ventana. En régimen conviven dos blobs (el que suena y el que se
// está horneando), así que cada uno puede tomar la mitad de lo que se considera vivo.
// Se toma SIEMPRE el menor entre lo que permite el storage y el techo de RAM: sin dato
// de storage, el techo igual aplica (antes devolvía null = ventana sin acotar por bytes).
const getWindowBudgetBytes = (): number =>
  liveBlobBudgetBytes === null
    ? MAX_WINDOW_BYTES
    : Math.min(MAX_WINDOW_BYTES, Math.floor(liveBlobBudgetBytes / 2))

// Velocidad de horneado MEDIDA: segundos de audio producidos por segundo de reloj.
// Se actualiza con cada `bake:done`. Media móvil para que una ventana lenta puntual
// (competencia de CPU, arranque en frío) no encoja las ventanas de golpe.
let measuredBakeRate: number | null = null

// Piso de tiempo entre horneados. Ver el comentario del freno en
// `prerenderNextContinuousWindow`. 20 s es holgado para el uso legítimo (una ventana
// dura minutos) y corta en seco el bucle de ~2,8 s medido en el dispositivo.
const MIN_MS_BETWEEN_BAKES = 20000
let lastBakeStartedAtMs = 0
let lastBakeThrottleLogMs = 0

// Detector de churn de horneado. Si aun con el freno se siguen encadenando horneados,
// algo estructural falla (el motor no consigue asentar una ventana) y la app va camino
// al crash. Se reporta UNA vez por sesión: sirve para enterarse de los equipos donde
// esto pasa sin depender de que el usuario mande el log a mano.
const BAKE_CHURN_WINDOW_MS = 60000
const BAKE_CHURN_THRESHOLD = 8
let recentBakeTimestamps: number[] = []
let bakeChurnReported = false
let bakeFailReported = false

const recordBakeForChurnDetection = () => {
  const now = Date.now()
  recentBakeTimestamps.push(now)
  recentBakeTimestamps = recentBakeTimestamps.filter((t) => now - t <= BAKE_CHURN_WINDOW_MS)
  if (bakeChurnReported || recentBakeTimestamps.length < BAKE_CHURN_THRESHOLD) return
  bakeChurnReported = true
  const detail = {
    bakesInWindow: recentBakeTimestamps.length,
    windowMs: BAKE_CHURN_WINDOW_MS,
    smoothedBakeRate: measuredBakeRate === null ? null : Number(measuredBakeRate.toFixed(2)),
    hidden: typeof document !== 'undefined' ? document.hidden : null,
  }
  plog('bake:churn', detail)
  // A Sentry: este es el precursor medible del crash por memoria/CPU. iOS mata el
  // proceso sin excepción, así que este aviso ANTES del final es lo único que llega.
  Sentry.captureMessage('Player: bake churn detectado (precursor de crash)', {
    level: 'warning',
    tags: { source: 'playerStore', kind: 'bake-churn' },
    extra: detail,
  })
}

const recordBakeRate = (audioSeconds: number, wallMs: number) => {
  if (!(audioSeconds > 0) || !(wallMs > 0)) return
  const rate = audioSeconds / (wallMs / 1000)
  if (!Number.isFinite(rate) || rate <= 0) return
  measuredBakeRate = measuredBakeRate === null ? rate : measuredBakeRate * 0.7 + rate * 0.3
  plog('budget:bakerate', {
    rate: Number(rate.toFixed(2)),
    smoothed: Number(measuredBakeRate.toFixed(2)),
  })
}

// Segundos de audio que alcanzan a hornearse mientras suena `availableSec`. Sin medición
// todavía no se acota por tiempo: la primera ventana se hornea con la app en primer plano
// y sin nada sonando (`prepareContinuousWindow`), y es justo la que produce la medición.
const getWindowBudgetSecondsByTime = (availableSec: number): number | null => {
  if (measuredBakeRate === null || !(availableSec > 0)) return null
  return measuredBakeRate * availableSec * BAKE_TIME_SAFETY
}

// Se sondea al cargar el módulo, no al primer play: `playContinuous` corre dentro del
// gesto del usuario y no puede await-ear nada (iOS pierde el permiso de reproducción si
// se cede el turno). Cuando el usuario llega a apretar play, esto ya resolvió.
refreshLiveBlobBudget()

// Segundos REALES que va a durar el blob de una ventana. No es la suma de las pistas:
// cada transición se solapa por el crossfade, así que el blob dura menos. Debe replicar
// el cursor de buildContinuousTimeline / renderContinuousBlob — si acá se estimara de
// más, la ventana se cortaría antes de tiempo y el borde (startOffset / tailSec) queda
// desalineado con el blob real, que es lo que hace que el swap aterrice en el lugar
// equivocado (se oye como un salto al final de la pista siguiente).
const projectWindowSeconds = (durations: number[], crossfadeSec: number): number => {
  const safeCrossfade = Math.max(0, crossfadeSec)
  let cursor = 0
  durations.forEach((duration, index) => {
    cursor += duration
    if (index < durations.length - 1) {
      cursor -= Math.min(safeCrossfade, Math.max(0, duration - 0.25))
    }
  })
  return Math.max(0, cursor)
}

// Los dos cortes de presupuesto de una ventana, extraídos de
// computeContinuousWindow para acotar su complejidad (S3776). Mismo orden de
// evaluación (bytes primero) y mismos criterios que tenía inline; el llamador
// sigue decidiendo cuándo aplicarlos (nunca a la primera pista de la ventana).
const exceedsWindowBudget = (
  projectedSeconds: number,
  budgetBytes: number | null,
  budgetSeconds: number | null,
): boolean => {
  if (budgetBytes !== null && projectedSeconds * CONTINUOUS_BYTES_PER_SECOND > budgetBytes) return true
  // Límite de tiempo: si hornear esta ventana no termina antes de que se acabe lo que
  // está sonando, el borde llega sin blob listo y degrada a `next()` — un corte MAYOR
  // que el que el motor intenta evitar. Se prefiere una ventana más corta.
  if (budgetSeconds !== null && projectedSeconds > budgetSeconds) return true
  return false
}

// `availableSec` = cuánto va a seguir sonando lo que ya está reproduciéndose mientras
// esta ventana se hornea. 0 / omitido = no hay nada sonando (pre-horneado de la primera
// ventana), así que el límite de tiempo no aplica.
const computeContinuousWindow = (
  queue: Track[],
  startIndex: number,
  crossfadeSec = 0,
  availableSec = 0,
): Track[] => {
  const out: Track[] = []
  const outDurations: number[] = []
  // `budgetBytes` SIEMPRE tiene valor: aunque no haya dato de storage, aplica el techo
  // absoluto de RAM (MAX_WINDOW_BYTES). `budgetSeconds` sí puede ser null hasta que
  // exista la primera medición de velocidad de horneado.
  const budgetBytes = getWindowBudgetBytes()
  const budgetSeconds = getWindowBudgetSecondsByTime(availableSec)
  for (let i = startIndex; i < queue.length; i += 1) {
    // Sin duración confiable no se puede dimensionar: contaría 1 s (el fallback de
    // getTrackDurationForTimeline) mientras el render la mide de verdad decodificando, y
    // ventana y blob describirían cosas distintas. Se corta la ventana acá; la pista
    // entra en la siguiente, donde será la primera y pasará por la excepción de abajo.
    if (out.length > 0 && !hasReliableDurationForWindow(queue[i])) break
    const duration = getTrackDurationForTimeline(queue[i])
    const projectedSeconds = projectWindowSeconds([...outDurations, duration], crossfadeSec)
    // El corte se evalúa ANTES de agregar, así el presupuesto es un techo real. Antes se
    // empujaba primero y se cortaba después, de modo que la ventana siempre se pasaba por
    // una pista entera.
    //
    // out.length === 0 es la excepción obligatoria: una pista no se puede partir, así que
    // la primera entra aunque exceda el presupuesto (si no, la ventana quedaría vacía y no
    // habría reproducción continua).
    if (out.length > 0 && exceedsWindowBudget(projectedSeconds, budgetBytes, budgetSeconds)) break
    out.push(queue[i])
    outDurations.push(duration)
  }
  return out
}

const buildContinuousTimeline = (
  queue: Track[],
  startIndex: number,
  crossfadeSec: number,
  startOffsetSec = 0,
  maxTracks = Number.POSITIVE_INFINITY,
  explicitDurations?: number[],
): ContinuousPlayback => {
  const ordered = queue.slice(startIndex, startIndex + Math.max(1, maxTracks))
  const durations =
    explicitDurations && explicitDurations.length === ordered.length
      ? explicitDurations.map((value, index) =>
          Number.isFinite(value) && value > 0 ? value : getTrackDurationForTimeline(ordered[index]),
        )
      : ordered.map(getTrackDurationForTimeline)
  const safeCrossfade = Math.max(0, crossfadeSec)
  const firstDuration = durations[0] || 0
  const safeStartOffset = Math.max(0, Math.min(startOffsetSec || 0, Math.max(0, firstDuration - 0.05)))
  const starts: number[] = []
  let cursor = 0
  durations.forEach((duration, index) => {
    starts[index] = Math.max(0, cursor)
    const effectiveDuration = index === 0 ? Math.max(0, duration - safeStartOffset) : duration
    cursor += effectiveDuration
    if (index < durations.length - 1) cursor -= Math.min(safeCrossfade, Math.max(0, effectiveDuration - 0.25))
  })
  return {
    queueKey: buildQueueKey(queue),
    queue: ordered,
    durations,
    starts,
    startIndex,
    crossfadeSec: safeCrossfade,
    startOffsetSec: safeStartOffset,
  }
}

const mapContinuousTime = (mode: ContinuousPlayback, totalTime: number) => {
  let index = 0
  for (let i = 0; i < mode.starts.length; i += 1) {
    const start = mode.starts[i]
    const nextStart = mode.starts[i + 1] ?? Number.POSITIVE_INFINITY
    if (totalTime >= start && totalTime < nextStart) {
      index = i
      break
    }
    if (totalTime >= start) index = i
  }
  const localOffset = index === 0 ? mode.startOffsetSec : 0
  const progress = Math.max(0, totalTime - (mode.starts[index] || 0) + localOffset)
  return { index, track: mode.queue[index], progress }
}

// Render the NEXT continuous window ahead of time (while the current blob is still
// playing). Storing the finished blob lets the boundary transition be a pure swap,
// which is the only path that stays audible while the screen is locked on iOS
// (OfflineAudioContext rendering and fresh network fetches do not run reliably in
// the background).
const prerenderNextContinuousWindow = (fullQueue: Track[]) => {
  if (!continuousPlayback) return
  const crossfade = continuousPlayback.crossfadeSec
  if (crossfade <= 0) return
  const windowSize = continuousPlayback.queue.length
  if (windowSize < 1) return
  // The next window starts at the LAST track of the current one (overlap), so its
  // blob opens with that track's tail crossfading into the following track. There
  // must be at least one genuinely new track after the current window.
  const nextStart = continuousPlayback.startIndex + windowSize - 1
  if (nextStart + 1 >= fullQueue.length) return

  // Cuánto le queda por sonar a la ventana actual: es el tiempo real que hay para
  // hornear la siguiente. Se mide sobre el elemento que está sonando, no sobre la
  // duración nominal, porque este pre-horneado también se reintenta a mitad de ventana
  // (ver el retry de handleTimeUpdate) y ahí queda mucho menos margen.
  // Ambas ventanas se miden con la misma proyección que usa el render (los solapes del
  // crossfade acortan el blob): sumar duraciones crudas sobreestima.
  const currentWindowSec = projectWindowSeconds(
    continuousPlayback.durations.map((d) => d || 0),
    crossfade,
  )
  const activeAudio = getActive()
  const playedSec = Number.isFinite(activeAudio.currentTime) ? activeAudio.currentTime : 0
  const availableSec = Math.max(0, currentWindowSec - playedSec)

  const nextWindow = computeContinuousWindow(fullQueue, nextStart, crossfade, availableSec)
  if (nextWindow.length < 2 || !nextWindow.every(canUseContinuousStreamTrack)) return

  // Cada vuelta refresca el espacio libre: la app va cacheando pistas mientras suena, así
  // que la cuota disponible baja durante la clase. Es asíncrono a propósito — lo que se
  // lee acá es la medición anterior, y la nueva entra en la próxima ventana.
  refreshLiveBlobBudget()

  // Guarda de pico: el blob actual sigue vivo mientras se hornea este, así que conviven
  // dos. Si no entran, NO se pre-hornea: el borde cae al swap in-place (una micro pausa)
  // en vez de arriesgar quedarse sin espacio a mitad de clase, que es un fallo peor.
  const nextWindowSec = projectWindowSeconds(
    nextWindow.map((track) => getTrackDurationForTimeline(track)),
    crossfade,
  )
  const projectedLiveBytes = (currentWindowSec + nextWindowSec) * CONTINUOUS_BYTES_PER_SECOND
  if (liveBlobBudgetBytes !== null && projectedLiveBytes > liveBlobBudgetBytes) {
    plog('bake:skip', {
      reason: 'live-budget',
      nextStart,
      projectedLiveMb: Math.round(projectedLiveBytes / 1048576),
      budgetMb: Math.round(liveBlobBudgetBytes / 1048576),
    })
    return
  }

  // Real decoded duration of the overlap track (current timeline is rebuilt from
  // render results), so the tail in the next blob lines up sample-close with where
  // the current blob gets cut at swap time.
  const overlapDuration =
    continuousPlayback.durations[windowSize - 1] || getTrackDurationForTimeline(nextWindow[0])
  const startOffset = Math.max(0, overlapDuration - crossfade)

  const key = `${nextStart}:${nextWindow.map(getTrackIdentity).join('|')}:${crossfade}:${startOffset.toFixed(2)}`
  if (continuousNextRenderKey === key) return // already rendering or ready

  // Freno anti-bucle de horneado.
  //
  // El guard de arriba solo evita re-hornear la MISMA ventana. Si la ventana cambia en
  // cada intento (porque `availableSec` se recalcula y da un corte distinto), la clave
  // cambia también y no frena nada: en el dispositivo se midieron 11 horneados en 31 s,
  // uno cada 2,8 s, con el audio reiniciándose a `currentTime: 0` sin llegar a sonar y
  // el `bakerate` cayendo de 860 a 254 por el churn.
  //
  // Cada horneado produce un WAV nuevo (decenas de MB) y descarta el anterior. Aunque la
  // memoria se libere bien, generarla a ese ritmo ahoga el dispositivo igual. Este
  // cooldown pone un piso de tiempo entre horneados: si el motor pide otro antes, se
  // ignora y se reintenta en el siguiente `timeupdate` (~4 veces por segundo), sin
  // perder la oportunidad real de pre-hornear.
  const sinceLastBake = Date.now() - lastBakeStartedAtMs
  if (lastBakeStartedAtMs > 0 && sinceLastBake < MIN_MS_BETWEEN_BAKES) {
    if (Date.now() - lastBakeThrottleLogMs > 5000) {
      lastBakeThrottleLogMs = Date.now()
      plog('bake:throttled', { sinceLastBakeMs: sinceLastBake, nextStart })
    }
    return
  }
  lastBakeStartedAtMs = Date.now()
  recordBakeForChurnDetection()

  continuousNextRenderKey = key
  continuousNextBlob = null
  // Whatever was buffered on the idle element belongs to a window we are replacing.
  clearPrimedPassiveWindow()

  const bakeStartedAt = Date.now()
  // Pico de RAM proyectado del horneado. Va al diagnóstico y NO se usa como corte: no hay
  // ninguna señal de RAM disponible en Safari/iOS contra la cual compararlo, así que
  // inventar un techo sería volver al problema anterior. Quien pone el límite real es el
  // fallo de horneado (`budget:shrink`). El valor sirve para leerlo junto a un corte real
  // y saber si la RAM tuvo algo que ver.
  //
  // Lo importante: depende de la pista MÁS LARGA, no de cuántas pistas entran. Si en el
  // diagnóstico este número crece con el tamaño de la ventana, algo volvió a acumular el
  // PCM en el heap (ver el comentario de `parts` en audioCache).
  const longestTrackSec = nextWindow.reduce(
    (max, track) => Math.max(max, getTrackDurationForTimeline(track)),
    0,
  )
  plog('bake:start', {
    nextStart,
    tracks: nextWindow.length,
    crossfade,
    startOffset: Number(startOffset.toFixed(2)),
    windowSec: Math.round(nextWindowSec),
    availableSec: Math.round(availableSec),
    ramPeakMb: Math.round(estimateContinuousRenderPeakBytes(longestTrackSec, crossfade) / 1048576),
    hidden: typeof document !== 'undefined' ? document.hidden : null,
  })

  void renderContinuousBlob(nextWindow, crossfade, startOffset)
    .then((res) => {
      // We only keep the blob; a fresh object URL is minted at swap time.
      URL.revokeObjectURL(res.objectUrl)
      const bakeMs = Date.now() - bakeStartedAt
      // La medición que alimenta el límite de tiempo de la próxima ventana. Se toma la
      // duración REAL del render (no la proyectada), que es la que costó ese tiempo.
      recordBakeRate(res.totalDuration, bakeMs)
      plog('bake:done', {
        nextStart,
        ms: bakeMs,
        mb: Math.round(res.blob.size / 1048576),
        audioSec: Math.round(res.totalDuration),
        availableSec: Math.round(availableSec),
        stale: continuousNextRenderKey !== key,
      })
      if (continuousNextRenderKey !== key) return
      continuousNextBlob = {
        startIndex: nextStart,
        blob: res.blob,
        durations: res.durations,
        startOffsetSec: startOffset,
        tailSec: Math.max(0, (res.durations[0] || overlapDuration) - startOffset),
        tracks: nextWindow,
      }
      // Get it buffered on the idle element right away, so the boundary is a handoff.
      void primeContinuousWindowOnPassive(key)
    })
    .catch((error) => {
      const failDetail = {
        nextStart,
        ms: Date.now() - bakeStartedAt,
        error: String(error?.message || error),
        projectedLiveMb: Math.round(projectedLiveBytes / 1048576),
        smoothedBakeRate: measuredBakeRate === null ? null : Number(measuredBakeRate.toFixed(2)),
        hidden: typeof document !== 'undefined' ? document.hidden : null,
      }
      plog('bake:fail', failDetail)
      // A Sentry solo el PRIMERO de la sesión: un horneado que falla es la señal más
      // directa de que al dispositivo no le entra lo que le pedimos, y suele preceder al
      // crash por memoria (que iOS no deja capturar). Reportar cada uno inundaría el
      // panel cuando el fallo se repite en cadena.
      if (!bakeFailReported) {
        bakeFailReported = true
        Sentry.captureMessage('Player: bake:fail (dispositivo sin memoria para la ventana)', {
          level: 'error',
          tags: { source: 'playerStore', kind: 'bake-fail' },
          extra: failDetail,
        })
      }
      // El dispositivo acaba de decir que no le entra lo que le pedimos. En vez de
      // reintentar contra el mismo techo (y volver a fallar), se recorta el presupuesto
      // a la mitad de lo que se intentó: las próximas ventanas salen más chicas solas.
      shrinkLiveBlobBudgetAfterFailure(projectedLiveBytes)
      if (continuousNextRenderKey === key) continuousNextRenderKey = null
    })
}

let activeObjectUrlA: string | null = null
let activeObjectUrlB: string | null = null
let playRequestSeq = 0
const playReportCooldown = new Map<string, number>()
const PLAY_REPORT_COOLDOWN_MS = 8000

const isApiStreamSource = (src?: string | null) =>
  !!src && (src.includes('/api/stream?') || src.includes('/api/stream.m4a?'))
const isBlobSource = (src?: string | null) => !!src && src.startsWith('blob:')
const isYouTubeLikeUrl = (src?: string | null) => !!src && /youtube\.com|youtu\.be/i.test(src)
const isProtectedMixerRenderSource = (src?: string | null) =>
  !!src && (
    src.includes('/api/mixer/') && (src.includes('/rendered-stream') || src.includes('/preview/'))
  )
const canElementVolumeFade = true

const isTrackEligibleForTopStats = (track?: Track | null) => {
  if (!track) return false
  const id = String(track.id || '')
  const src = String(track.url || '')
  if (!id || !track.title) return false
  if (id.startsWith('rendered_mix_') || id.startsWith('clip-preview-') || id === 'clip-item-preview') return false
  if (src.includes('/api/mixer/') || src.includes('/mixer/preview/')) return false
  return true
}

const isAbortPlaybackError = (error: any) => {
  const name = String(error?.name || '')
  const message = String(error?.message || '').toLowerCase()
  return name === 'AbortError' || message.includes('operation was aborted') || message.includes('aborted')
}

const reportCompletedPlay = (track?: Track | null) => {
  if (!isTrackEligibleForTopStats(track)) return
  // En offline NO se intenta la petición: aunque es fire-and-forget, en offline
  // el fetch no falla al instante (el navegador espera el timeout de conexión),
  // y como esto corre al cambiar de pista se siente como una pausa de ~1s. La
  // estadística de reproducción no es crítica; se omite sin más.
  if (typeof navigator !== 'undefined' && !navigator.onLine) return
  const key = `${track!.id}::${track!.url || ''}`
  const now = Date.now()
  const lastReportedAt = playReportCooldown.get(key) || 0
  if (now - lastReportedAt < PLAY_REPORT_COOLDOWN_MS) return
  playReportCooldown.set(key, now)

  const headers = useAuthStore.getState().getHeaders()
  void fetch(getApiUrl('/library/stats/play-event'), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      trackId: track!.trackId || track!.id,
      title: track!.title,
      channel: track!.channel || '',
      thumbnail: track!.thumbnail || '',
      url: track!.url || '',
      durationRaw: track!.durationRaw || '',
    }),
  }).catch(() => {})
}

const assignAudioSource = async (engine: 'A' | 'B', track: Track) => {
  const audio = engine === 'A' ? audioA : audioB
  const existingObjectUrl = engine === 'A' ? activeObjectUrlA : activeObjectUrlB
  if (existingObjectUrl) {
    URL.revokeObjectURL(existingObjectUrl)
  }

  if (engine === 'A') srcAssignedAtMsA = Date.now()
  else srcAssignedAtMsB = Date.now()

  const streamUrl = getTrackStreamUrl(track)
  let cachedObjectUrl: string | null = null
  const isBackground = typeof document !== 'undefined' && document.hidden
  const isOffline = typeof navigator !== 'undefined' && !navigator.onLine
  const preferDirectInIosBackground =
    isIOSDevice() &&
    isBackground &&
    !isOffline &&
    isYouTubeLikeUrl(track.url) &&
    !isProtectedMixerRenderSource(streamUrl)

  // For iOS background we prefer direct stream to avoid silent lockscreen handoff issues.
  if (preferDirectInIosBackground) {
    // iOS lockscreen/background can stall or become silent when swapping to fresh blob URLs.
    // Keep direct stream source for seamless next-track audio while device is locked.
    cachedObjectUrl = null
  } else if (isProtectedMixerRenderSource(streamUrl)) {
    try {
      // Keep protected mixer renders on blob flow (auth headers + stable preview/render playback).
      cachedObjectUrl = await getCachedTrackObjectUrl(track)
      if (!cachedObjectUrl) {
        cachedObjectUrl = await fetchTrackObjectUrlForPlayback(track)
      }
    } catch (error) {
      try {
        cachedObjectUrl = await getCachedTrackObjectUrl(track)
      } catch {}
      if (!cachedObjectUrl) throw error
    }
  } else if (isYouTubeLikeUrl(track.url)) {
    try {
      // Critical for next-track continuity:
      // do not block playback waiting to download a fresh blob.
      // If not cached, fallback to direct stream immediately.
      cachedObjectUrl = await getCachedTrackObjectUrl(track)
    } catch {
      cachedObjectUrl = null
    }
  } else {
    try {
      cachedObjectUrl = await getCachedTrackObjectUrl(track)
    } catch {
      cachedObjectUrl = null
    }
  }

  if (!cachedObjectUrl && isTrackTemporarilyBlocked(track)) {
    throw new Error('TRACK_BLOCKED_TEMPORARILY')
  }
  const finalSrc = cachedObjectUrl || streamUrl
  audio.src = finalSrc

  if (engine === 'A') activeObjectUrlA = cachedObjectUrl
  else activeObjectUrlB = cachedObjectUrl

  if (!cachedObjectUrl && !/youtube\.com|youtu\.be/i.test(track.url)) {
    void cacheTrackInBackground(track).catch(() => {})
  }
}

const assignDirectStreamSource = (engine: 'A' | 'B', track: Track) => {
  const audio = engine === 'A' ? audioA : audioB
  const existingObjectUrl = engine === 'A' ? activeObjectUrlA : activeObjectUrlB
  if (existingObjectUrl) {
    URL.revokeObjectURL(existingObjectUrl)
    if (engine === 'A') activeObjectUrlA = null
    else activeObjectUrlB = null
  }
  if (engine === 'A') srcAssignedAtMsA = Date.now()
  else srcAssignedAtMsB = Date.now()
  audio.src = getTrackStreamUrl(track)
}

const assignObjectUrlSource = (engine: 'A' | 'B', objectUrl: string) => {
  const audio = engine === 'A' ? audioA : audioB
  const existingObjectUrl = engine === 'A' ? activeObjectUrlA : activeObjectUrlB
  if (existingObjectUrl) {
    URL.revokeObjectURL(existingObjectUrl)
  }
  audio.src = objectUrl
  if (engine === 'A') activeObjectUrlA = objectUrl
  else activeObjectUrlB = objectUrl
}

// Suelta el recurso que tiene puesto un elemento para que su Blob se pueda liberar.
// Revocar la object URL sola NO alcanza: mientras el elemento la conserve como `src`,
// el navegador mantiene vivo el Blob. Con ventanas de cientos de MB eso es la diferencia
// entre el pico presupuestado y el real.
// `force`: llama a `load()` aunque la pestaña esté oculta. Solo para el elemento que
// va a recibir OTRA fuente en el mismo tick (swap in-place): ahí no hay sesión ajena
// que robar, es el mismo elemento reemplazando su propia fuente. Sin esto, en iOS con
// pantalla bloqueada el blob no se liberaba nunca y se acumulaban ventanas enteras.
const releaseEngineSource = (
  audio: HTMLAudioElement,
  engine: 'A' | 'B',
  options?: { force?: boolean },
) => {
  const objectUrl = engine === 'A' ? activeObjectUrlA : activeObjectUrlB
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl)
    if (engine === 'A') activeObjectUrlA = null
    else activeObjectUrlB = null
  }
  if (!audio.src) return
  audio.removeAttribute('src')
  // `load()` es lo que hace que el elemento suelte de verdad el recurso anterior. En iOS
  // con la pantalla bloqueada le roba la sesión al que está sonando (ver
  // clearPassiveIOSAudio), así que ahí se omite: el blob se libera igual en el próximo
  // priming, solo que más tarde.
  if (options?.force || typeof document === 'undefined' || !document.hidden) {
    try {
      audio.load()
    } catch {}
  }
}

// Barrido al volver a primer plano: suelta el WAV que quedó colgado en el elemento
// que NO está sonando.
//
// Mientras la pantalla está bloqueada, `releaseEngineSource` omite `load()` a
// propósito (en iOS oculto le roba la sesión al elemento activo), así que el blob del
// elemento ocioso puede quedar retenido. Al volver a foreground esa restricción ya no
// aplica y es el momento seguro para liberarlo de verdad.
//
// Solo toca el elemento ocioso y solo si está pausado: el que suena no se toca nunca.
const releaseIdleEngineOnForeground = () => {
  const idleEngine: 'A' | 'B' = activeEngine === 'A' ? 'B' : 'A'
  const idleAudio = idleEngine === 'A' ? audioA : audioB
  const idleObjectUrl = idleEngine === 'A' ? activeObjectUrlA : activeObjectUrlB
  if (!idleObjectUrl && !idleAudio.src) return
  // Si el ocioso está sonando, algo está en pleno crossfade: no es momento de soltar nada.
  if (!idleAudio.paused) return
  releaseEngineSource(idleAudio, idleEngine)
  plog('blob:release-idle', { engine: idleEngine })
}

const applyClipStartReliably = (audio: HTMLAudioElement, track: Track) => {
  const clipStart = getClipStartSec(track)
  if (clipStart <= 0) return
  const seekToClipStart = () => {
    try {
      audio.currentTime = clipStart
    } catch {
      // Ignore set currentTime race conditions on some browsers
    }
  }
  // Try immediately in case metadata is already ready.
  seekToClipStart()
  // Re-apply across readiness events to avoid race conditions on cached/blob/mobile paths.
  audio.addEventListener('loadedmetadata', seekToClipStart, { once: true })
  audio.addEventListener('loadeddata', seekToClipStart, { once: true })
  audio.addEventListener('canplay', seekToClipStart, { once: true })
  audio.addEventListener('playing', seekToClipStart, { once: true })
}

const waitUntilAudioReady = (audio: HTMLAudioElement, timeoutMs = 2200) =>
  new Promise<void>((resolve, reject) => {
    if (audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) {
      resolve()
      return
    }

    let done = false
    const events: Array<keyof HTMLMediaElementEventMap> = ['canplay', 'canplaythrough', 'loadeddata', 'playing']
    const cleanup = () => {
      events.forEach((evt) => audio.removeEventListener(evt, onReady))
      audio.removeEventListener('error', onError)
      clearTimeout(timer)
    }
    const finish = (fn: () => void) => {
      if (done) return
      done = true
      cleanup()
      fn()
    }
    const onReady = () => finish(resolve)
    const onError = () => finish(() => reject(new Error('AUDIO_NOT_READY')))
    const timer = window.setTimeout(() => finish(() => reject(new Error('AUDIO_READY_TIMEOUT'))), timeoutMs)

    events.forEach((evt) => audio.addEventListener(evt, onReady, { once: true }))
    audio.addEventListener('error', onError, { once: true })
  })

const waitForAudibleStart = (audio: HTMLAudioElement, timeoutMs = 4500) =>
  new Promise<void>((resolve, reject) => {
    if (!audio.paused && (audio.currentTime > 0 || audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)) {
      resolve()
      return
    }

    let done = false
    const events: Array<keyof HTMLMediaElementEventMap> = ['timeupdate', 'playing', 'canplay', 'canplaythrough']
    const cleanup = () => {
      events.forEach((evt) => audio.removeEventListener(evt, onProgress))
      audio.removeEventListener('error', onError)
      clearTimeout(timer)
    }
    const finish = (fn: () => void) => {
      if (done) return
      done = true
      cleanup()
      fn()
    }
    const onProgress = () => {
      if (!audio.paused && (audio.currentTime > 0 || audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)) {
        finish(resolve)
      }
    }
    const onError = () => finish(() => reject(new Error('AUDIO_AUDIBLE_ERROR')))
    const timer = window.setTimeout(() => finish(() => reject(new Error('AUDIO_AUDIBLE_TIMEOUT'))), timeoutMs)

    events.forEach((evt) => audio.addEventListener(evt, onProgress, { once: false }))
    audio.addEventListener('error', onError, { once: true })
  })

const setMediaSessionPlaybackState = (isPlaying: boolean) => {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
  try {
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused'
  } catch {}
}

// Declare an exclusive "playback" audio session (Audio Session API, Safari 16.4+).
// Without this, iOS defaults the session to "auto" (treated as interruptible/ambient):
// other apps steal the Now Playing slot and the session is released a few seconds
// after pausing, so playback cannot be resumed from the locked screen. Setting
// "playback" mirrors a native music app and keeps the session alive across pause.
const ensurePlaybackAudioSession = () => {
  if (typeof navigator === 'undefined') return
  const audioSession = (navigator as Navigator & { audioSession?: { type?: string } }).audioSession
  if (!audioSession) return
  try {
    if (audioSession.type !== 'playback') audioSession.type = 'playback'
  } catch {}
}

const setMediaSessionPositionState = (position: number, duration: number, playbackRate = 1) => {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0
  if (safeDuration <= 0) return
  const safePosition = Math.max(0, Math.min(position, safeDuration))
  try {
    navigator.mediaSession.setPositionState({
      duration: safeDuration,
      position: safePosition,
      playbackRate: Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1,
    })
  } catch {}
}

const setNowPlayingMetadata = (track: Track | null) => {
  if (!track || typeof navigator === 'undefined' || !('mediaSession' in navigator) || typeof window === 'undefined') return
  try {
    const artwork = track.thumbnail
      ? [
          { src: track.thumbnail, sizes: '96x96', type: 'image/jpeg' },
          { src: track.thumbnail, sizes: '192x192', type: 'image/jpeg' },
          { src: track.thumbnail, sizes: '512x512', type: 'image/jpeg' },
        ]
      : undefined

    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.channel || 'Xtreme Bike Music',
      album: 'Xtreme Bike Music',
      artwork,
    })

    const safeSetHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler)
      } catch {}
    }

    safeSetHandler('previoustrack', () => getStore().prev())
    safeSetHandler('nexttrack', () => getStore().next())
    // iOS tends to show ±10s controls if seek handlers are present/implicit.
    // Null them so lock screen prefers previous/next track controls.
    safeSetHandler('seekbackward', null)
    safeSetHandler('seekforward', null)
    safeSetHandler('seekto', null)
    const resumeViaMediaSession = async () => {
      const active = getActive()
      const now = Date.now()
      if (isIOSDevice() && now < iosMediaSessionActionLockUntilMs) {
        return
      }
      // Non-iOS: nothing to do if already playing.
      // On iOS we MUST continue even when the element reports "playing": after a
      // locked-screen resume iOS auto-resumes the element first (so paused===false
      // by the time this handler runs) but routes the output to silence. Returning
      // early here is exactly why play never brought the audio back — instead we
      // fall through to playIOSActiveAudio() which re-routes the output.
      if (!isIOSDevice() && !active.paused) return
      if (isIOSDevice()) iosMediaSessionActionLockUntilMs = now + 450
      ensurePlaybackAudioSession()
      try {
        stopMix()
        ensureEngineAudible(activeEngine)
        if (isIOSDevice()) {
          iosResumeGuardUntilMs = Date.now() + 4500
          await playIOSActiveAudio()
        } else {
          await active.play()
        }
        getStore().setIsPlaying(true)
        getStore().setBuffering(false)
        setMediaSessionPlaybackState(true)
        refreshMediaSessionTransportControls()
        scheduleMediaSessionTransportRefresh()
      } catch {
        getStore().setIsPlaying(false)
        getStore().setBuffering(false)
        setMediaSessionPlaybackState(false)
      }
    }
    safeSetHandler('play', resumeViaMediaSession)
    safeSetHandler('pause', () => {
      const active = getActive()
      const now = Date.now()
      if (isIOSDevice() && now < iosMediaSessionActionLockUntilMs) return
      // iOS lockscreen can show a stale "pause" button while the music is actually
      // paused (the keep-alive element makes iOS believe the app is playing). A
      // "pause" action on already-paused music can only come from that stale button,
      // and the user's intent is to RESUME — honor it so one tap always works.
      if (isIOSDevice() && active.paused && !getStore().isPlaying) {
        void resumeViaMediaSession()
        return
      }
      if (isIOSDevice()) iosMediaSessionActionLockUntilMs = now + 450
      stopMix()
      if (isIOSDevice()) {
        markIOSPauseRequested(active)
      }
      if (!active.paused) {
        active.pause()
      }
      getStore().setIsPlaying(false)
      getStore().setBuffering(false)
      setMediaSessionPlaybackState(false)
    })
  } catch (error) {
    console.error('mediaSession metadata error', error)
  }
}

const refreshMediaSessionTransportControls = () => {
  const track = getStore?.().currentTrack || null
  if (!track || typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
  // Re-apply handlers after playback starts/resumes.
  // iOS lockscreen occasionally ignores first registration until there is active audio.
  setNowPlayingMetadata(track)
}

const scheduleMediaSessionTransportRefresh = () => {
  if (typeof window === 'undefined') return
  if (mediaSessionRefreshTimer) {
    clearTimeout(mediaSessionRefreshTimer)
    mediaSessionRefreshTimer = null
  }
  const delays = [0, 180, 450, 900, 1500]
  let idx = 0
  const tick = () => {
    refreshMediaSessionTransportControls()
    idx += 1
    if (idx >= delays.length) return
    mediaSessionRefreshTimer = setTimeout(tick, delays[idx]) as unknown as ReturnType<typeof setTimeout>
  }
  tick()
}

let getStore: () => PlayerState

interface PlayerState {
  activeEngine: 'A' | 'B'
  currentTrack: Track | null
  queue: Track[]
  queueIndex: number
  isPlaying: boolean
  isBuffering: boolean
  progress: number
  duration: number
  isExpanded: boolean
  crossfadeSec: number

  setCrossfadeSec: (sec: number) => void
  getCrossfadeSecForScope: (scopeKey?: string | null) => number
  setCrossfadeSecForScope: (scopeKey: string, sec: number) => void
  applyCrossfadeScope: (scopeKey?: string | null) => void
  play: (track: Track, newQueue?: Track[]) => void
  playContinuous: (track: Track, newQueue: Track[], crossfadeSec?: number, startOffsetSec?: number, autoPlay?: boolean) => void
  prepareContinuousWindow: (tracks: Track[], crossfadeSec: number) => void
  syncQueueOrder: (orderedTracks: Track[]) => void
  syncQueueTracks: (tracks: Track[]) => void
  togglePlay: () => void
  seek: (time: number) => void
  next: () => void
  prev: () => void
  stopAndClose: () => void
  setTrackBpm: (track: Track, bpm: number) => void
  updateCurrentClipBounds: (trackId: string, clipStartSec: number, clipEndSec: number | null) => void

  // internal
  setProgress: (p: number) => void
  setDuration: (d: number) => void
  setIsPlaying: (v: boolean) => void
  setBuffering: (v: boolean) => void
  setExpanded: (v: boolean) => void
}

// ─── Dual-Audio DJ Engine ────────────────────────────────
const resolvePlayerAudioElement = (id: string) => {
  if (typeof document === 'undefined') return new Audio()
  const existing = document.getElementById(id)
  if (existing instanceof HTMLAudioElement) return existing
  const audio = new Audio()
  audio.id = id
  document.body.appendChild(audio)
  return audio
}

export const audioA = resolvePlayerAudioElement('xtm-player-audio-a')
export const audioB = resolvePlayerAudioElement('xtm-player-audio-b')

// ─── iOS PWA pause keep-alive ────────────────────────────
// When a standalone PWA pauses audio while the screen is locked, iOS suspends the
// app and RELEASES its audio session within seconds. A later lockscreen play (or
// next/prev) then runs, currentTime advances, but the output is routed to silence —
// nothing done to the element (fresh src, load(), seeks) can bring it back because
// the dead thing is the app's audio session, not the element.
//
// Only a real, audibly-playing <audio> ELEMENT keeps a locked iOS PWA alive — a
// WebAudio-only keeper gets suspended with the app and iOS then jettisons the page
// (the lockscreen entry disappears and the player dies). The cost of the element
// keeper is that iOS derives the lockscreen button from element activity; we
// counter that with (a) re-binding metadata + paused state the moment the keeper
// starts playing (event-driven — timers don't run reliably while locked), and
// (b) treating a "pause" action that arrives while already paused as "play".
let silentKeeperAudio: HTMLAudioElement | null = null
let silentKeeperUrl: string | null = null
let silentKeeperStopTimer: ReturnType<typeof setTimeout> | null = null
const SILENT_KEEPER_MAX_MS = 15 * 60 * 1000 // battery safety: give up after 15 min paused

const buildSilenceWavUrl = () => {
  if (silentKeeperUrl) return silentKeeperUrl
  // 1s of 16-bit mono silence @ 8kHz (~16KB) — enough for a seamless loop.
  const sampleRate = 8000
  const samples = sampleRate
  const buffer = new ArrayBuffer(44 + samples * 2)
  const view = new DataView(buffer)
  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + samples * 2, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, samples * 2, true)
  silentKeeperUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }))
  return silentKeeperUrl
}

const stopSilentKeeper = () => {
  if (silentKeeperStopTimer) {
    clearTimeout(silentKeeperStopTimer)
    silentKeeperStopTimer = null
  }
  if (silentKeeperAudio && !silentKeeperAudio.paused) {
    try {
      silentKeeperAudio.pause()
    } catch {}
  }
}

const startSilentKeeper = () => {
  if (!isIOSDevice() || typeof document === 'undefined') return
  try {
    if (!silentKeeperAudio) {
      silentKeeperAudio = resolvePlayerAudioElement('xtm-player-audio-keepalive')
      silentKeeperAudio.loop = true
      silentKeeperAudio.preload = 'auto'
      ;(silentKeeperAudio as HTMLAudioElement & { playsInline?: boolean }).playsInline = true
      silentKeeperAudio.src = buildSilenceWavUrl()
      // The keeper hijacks iOS's Now Playing the moment it starts (element activity
      // wins over mediaSession.playbackState). Rebind the real track + paused state
      // right then. Event-driven on purpose: timers are frozen while locked, but
      // this event fires because audio IS playing.
      silentKeeperAudio.addEventListener('playing', () => {
        const store = getStore?.()
        if (store?.currentTrack) setNowPlayingMetadata(store.currentTrack)
        setMediaSessionPlaybackState(!!store?.isPlaying)
      })
    }
    silentKeeperAudio.volume = 0.001
    // Must start INSIDE the pause gesture, while the audio session is still alive.
    void silentKeeperAudio.play().catch(() => {})
    if (silentKeeperStopTimer) clearTimeout(silentKeeperStopTimer)
    silentKeeperStopTimer = setTimeout(stopSilentKeeper, SILENT_KEEPER_MAX_MS)
  } catch {}
}

// Whenever a real engine is audibly playing again the keeper has done its job —
// stop it so only the music holds the audio session.
if (typeof document !== 'undefined') {
  audioA.addEventListener('playing', stopSilentKeeper)
  audioB.addEventListener('playing', stopSilentKeeper)
}

let activeEngine: 'A' | 'B' = 'A'
let isMixing = false
let fader: number | null = null
let mixStartPromise: Promise<void> | null = null
let isCrossfadePending = false
let mixSessionNonce = 0
let nextPrepareKey: string | null = null
let nextPreparePromise: Promise<void> | null = null
const ENABLE_WEB_AUDIO_CROSSFADE = false
let webAudioReady = false
let audioCtx: AudioContext | null = null
let gainNodeA: GainNode | null = null
let gainNodeB: GainNode | null = null
let mediaSourceA: MediaElementAudioSourceNode | null = null
let mediaSourceB: MediaElementAudioSourceNode | null = null
let gainConnectedA = false
let gainConnectedB = false
let recoveryInFlight = false
let playbackWatchdogTimer: ReturnType<typeof setInterval> | null = null
let watchdogLastTime = -1
let watchdogStalledTicks = 0
// Timestamp of the last audio.src (re)assignment per engine — used by the watchdog to
// give a live YouTube stream time to buffer on startup before treating it as stalled.
// Without this, a slow ffmpeg/yt-dlp warmup gets misread as a stall, the watchdog calls
// active.load() to "recover", and that reload itself cuts off the stream that was still
// buffering (visible as a repeated GET /api/stream right before playback drops).
let srcAssignedAtMsA = 0
let srcAssignedAtMsB = 0
const STARTUP_GRACE_MS = 8000
let suppressCrossfadeUntil = 0
let mediaSessionRefreshTimer: ReturnType<typeof setTimeout> | null = null
let lastPositionStateSyncAt = 0
let endAdvanceInFlight = false
let iosPausedAtSec: number | null = null
let iosBackgroundResumeKickPending = false
let iosPauseRequestedAtMs = 0
let iosResumeGuardUntilMs = 0
let iosMediaSessionActionLockUntilMs = 0
let backgroundFadeInTrackKey: string | null = null
let backgroundFadeInSec = 0
let backgroundFadeOutTrackKey: string | null = null

audioA.preload = 'auto'
audioB.preload = 'auto'
if (ENABLE_WEB_AUDIO_CROSSFADE) {
  audioA.crossOrigin = 'anonymous'
  audioB.crossOrigin = 'anonymous'
}
audioA.setAttribute('playsinline', 'true')
audioB.setAttribute('playsinline', 'true')
audioA.setAttribute('webkit-playsinline', 'true')
audioB.setAttribute('webkit-playsinline', 'true')
ensurePlaybackAudioSession()

const getActive = () => activeEngine === 'A' ? audioA : audioB
const getPassive = () => activeEngine === 'A' ? audioB : audioA
const getGainNode = (engine: 'A' | 'B') => (engine === 'A' ? gainNodeA : gainNodeB)
const canUseDualAudioOnCurrentSurface = () =>
  !isIOSDevice() || (typeof document === 'undefined' || !document.hidden)
const canRunCrossfade = () => canElementVolumeFade || webAudioReady
const getTrackKey = (track: Track) => getTrackIdentity(track)
const isBackgroundPlaybackSurface = () =>
  typeof document !== 'undefined' && document.hidden

const mountAudioElementForIOS = (audio: HTMLAudioElement, offset: number) => {
  if (!isIOSDevice() || typeof document === 'undefined') return
  if (audio.parentElement) return
  audio.controls = false
  audio.style.position = 'fixed'
  audio.style.left = `${offset}px`
  audio.style.bottom = '0'
  audio.style.width = '1px'
  audio.style.height = '1px'
  audio.style.opacity = '0.01'
  audio.style.pointerEvents = 'none'
  audio.style.zIndex = '-1'
  audio.tabIndex = -1
  document.body.appendChild(audio)
}

const ensureIOSAudioElementsMounted = () => {
  if (!isIOSDevice()) return
  mountAudioElementForIOS(audioA, 0)
  mountAudioElementForIOS(audioB, 2)
}

const migrateIOSActiveEngineToA = () => {
  if (!isIOSDevice() || activeEngine !== 'B' || !audioB.src) return
  const wasPaused = audioB.paused
  const currentTime = Number.isFinite(audioB.currentTime) ? audioB.currentTime : 0
  const src = audioB.currentSrc || audioB.src
  audioA.pause()
  audioA.src = src
  try {
    audioA.currentTime = currentTime
  } catch {}
  if (activeObjectUrlA) URL.revokeObjectURL(activeObjectUrlA)
  activeObjectUrlA = activeObjectUrlB
  activeObjectUrlB = null
  activeEngine = 'A'
  ensureEngineAudible('A')
  if (!wasPaused) {
    void audioA.play().catch(() => {})
  }
}

const clearPassiveIOSAudio = () => {
  if (!isIOSDevice()) return
  audioB.pause()
  if (activeObjectUrlB) {
    URL.revokeObjectURL(activeObjectUrlB)
    activeObjectUrlB = null
  }
  if (audioB.src) {
    audioB.removeAttribute('src')
    // In iOS background, load() on passive element can steal media session.
    if (typeof document === 'undefined' || !document.hidden) {
      try {
        audioB.load()
      } catch {}
    }
  }
  setEngineVolume('B', 1)
}

const forceIOSSingleAudioElement = () => {
  if (!isIOSDevice()) return
  ensureIOSAudioElementsMounted()
  migrateIOSActiveEngineToA()
  activeEngine = 'A'
  clearPassiveIOSAudio()
  ensureEngineAudible('A')
}

const nudgeIOSAudioPipeline = (audio: HTMLAudioElement, track?: Track | null) => {
  if (!isIOSDevice()) return
  const current = Number.isFinite(audio.currentTime) ? audio.currentTime : 0
  const clipStart = getClipStartSec(track)
  const audioDuration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null
  const effectiveEnd = getTrackEffectiveEndSec(track, audioDuration)
  const upper = effectiveEnd !== null ? Math.max(clipStart, effectiveEnd - 0.08) : Number.POSITIVE_INFINITY
  const nextTime = Math.max(clipStart, Math.min(current + 0.015, upper))
  try {
    audio.currentTime = nextTime
  } catch {}
}

const playIOSActiveAudio = async () => {
  const isBg = typeof document !== 'undefined' && document.hidden
  // Consolidate engines to a single element ONLY in the foreground. Consolidation
  // touches the passive element (audioB: pause/removeAttribute), and doing that
  // right before resuming the active element in the background disrupts iOS's
  // renderer (it only keeps ONE element alive while locked), which is why resume
  // sometimes started and sometimes stayed silent. In background, leave it alone.
  if (!isBg) forceIOSSingleAudioElement()
  const active = getActive()
  const track = getStore?.().currentTrack || null
  ensureEngineAudible(activeEngine)
  const clipStart = getClipStartSec(track)

  // BACKGROUND RESUME FIX (the definitive one for play/pause):
  // A live STREAM source cannot resume audibly while the screen is locked — iOS
  // suspends the stream renderer and blocks the network, so play() fires 'playing'
  // and currentTime even advances, but the output stays silent. A blob, however,
  // plays from memory and resumes fine in the background (proven by next/prev).
  // So on a locked-screen resume: if the current track is cached as a blob and the
  // element is still on the stream, switch to the blob and restore the position.
  if (isBg && track) {
    const currentSrc = active.currentSrc || active.src || ''
    if (!currentSrc.startsWith('blob:')) {
      try {
        const blobUrl = await getCachedTrackObjectUrl(track)
        if (blobUrl) {
          const savedPos =
            iosPausedAtSec !== null && Number.isFinite(iosPausedAtSec)
              ? iosPausedAtSec
              : active.currentTime
          assignObjectUrlSource(activeEngine, blobUrl)
          const targetPos = Math.max(clipStart, savedPos || clipStart)
          const applyPos = () => {
            try {
              active.currentTime = targetPos
            } catch {}
          }
          // Re-apply across readiness events so the blob resumes at the saved
          // position instead of restarting from 0.
          applyPos()
          active.addEventListener('loadedmetadata', applyPos, { once: true })
          active.addEventListener('canplay', applyPos, { once: true })
          ensureEngineAudible(activeEngine)
        }
      } catch {}
    } else if (continuousPlayback && continuousBlob) {
      // Continuous crossfade plays a single large WAV blob. While the screen is
      // locked iOS can release the element's decoded buffer, so a plain play()
      // resumes silently. The non-blob recovery branch above is skipped because the
      // source is already a blob — and re-assigning the SAME object URL is a no-op
      // (no reload), which is why audio stayed silent. Mint a FRESH object URL from
      // the retained blob to force a real reload and re-route the audio, restoring
      // the saved timeline position. Mirrors the proven next/prev blob path.
      const savedPos =
        iosPausedAtSec !== null && Number.isFinite(iosPausedAtSec) ? iosPausedAtSec : active.currentTime
      const freshUrl = URL.createObjectURL(continuousBlob)
      assignObjectUrlSource(activeEngine, freshUrl)
      const applyPos = () => {
        try {
          active.currentTime = savedPos
        } catch {}
      }
      applyPos()
      active.addEventListener('loadedmetadata', applyPos, { once: true })
      active.addEventListener('canplay', applyPos, { once: true })
      ensureEngineAudible(activeEngine)
    }
  } else if (
    // Foreground: only re-seek if the element actually lost its position.
    iosPausedAtSec !== null &&
    Number.isFinite(iosPausedAtSec) &&
    active.currentTime < Math.max(clipStart, iosPausedAtSec - 1)
  ) {
    try {
      active.currentTime = Math.max(clipStart, iosPausedAtSec)
    } catch {}
  }

  await active.play()
  iosPausedAtSec = null
  iosBackgroundResumeKickPending = false
  if (typeof window === 'undefined') return
  if (isBg) {
    ensureEngineAudible(activeEngine)
    return
  }
  // The nudge keeps the foreground pipeline alive after transitions.
  window.setTimeout(() => {
    if (active.paused) return
    ensureEngineAudible(activeEngine)
    nudgeIOSAudioPipeline(active, getStore?.().currentTrack || null)
  }, 180)
}

const kickIOSBackgroundResumeIfNeeded = (audio: HTMLAudioElement) => {
  // Disabled for iOS: this "kick" can cause silent resumes or unintended jumps
  // on lockscreen transport flows. Keep transport behavior as native/simple.
  if (isIOSDevice()) return
  if (typeof document === 'undefined' || !document.hidden) return
  if (!iosBackgroundResumeKickPending) return
  iosBackgroundResumeKickPending = false
  const track = getStore?.().currentTrack || null
  const clipStart = getClipStartSec(track)
  const clipEnd = getTrackEffectiveEndSec(
    track,
    Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null,
  )
  const upper = clipEnd !== null ? Math.max(clipStart, clipEnd - 0.04) : Number.POSITIVE_INFINITY
  const now = Number.isFinite(audio.currentTime) ? audio.currentTime : clipStart
  if (typeof window === 'undefined') return

  window.setTimeout(async () => {
    if (audio.paused) return
    ensureEngineAudible(activeEngine)
    try {
      // iOS lockscreen can remain "playing" but routed as silent audio.
      // A tiny pause/play + micro seek restores the route without restarting.
      audio.pause()
      const target = Math.max(clipStart, Math.min(now + 0.01, upper))
      try {
        audio.currentTime = target
      } catch {}
      await audio.play()
      ensureEngineAudible(activeEngine)
      nudgeIOSAudioPipeline(audio, track)
    } catch {}
  }, 70)
}

const markIOSPauseRequested = (audio: HTMLAudioElement) => {
  if (!isIOSDevice()) return
  iosPauseRequestedAtMs = Date.now()
  iosResumeGuardUntilMs = 0
  iosBackgroundResumeKickPending = false
  iosPausedAtSec = Number.isFinite(audio.currentTime) ? audio.currentTime : null
  // Keep the app's audio session alive across the pause (see startSilentKeeper):
  // without this, iOS releases the session while locked and every later resume
  // (play/next/prev) runs silently.
  startSilentKeeper()
}

const initAudioGraph = async () => {
  if (!ENABLE_WEB_AUDIO_CROSSFADE || typeof window === 'undefined') return
  const AudioContextCtor = window.AudioContext || (window as any).webkitAudioContext
  if (!AudioContextCtor) return
  try {
    if (!audioCtx) audioCtx = new AudioContextCtor()
    if (audioCtx.state !== 'running') {
      await audioCtx.resume()
    }
    if (audioCtx.state !== 'running') return
    if (!gainNodeA) gainNodeA = audioCtx.createGain()
    if (!gainNodeB) gainNodeB = audioCtx.createGain()

    if (!gainConnectedA && gainNodeA) {
      gainNodeA.connect(audioCtx.destination)
      gainConnectedA = true
    }
    if (!gainConnectedB && gainNodeB) {
      gainNodeB.connect(audioCtx.destination)
      gainConnectedB = true
    }

    if (!mediaSourceA && gainNodeA) {
      mediaSourceA = audioCtx.createMediaElementSource(audioA)
      mediaSourceA.connect(gainNodeA)
    }
    if (!mediaSourceB && gainNodeB) {
      mediaSourceB = audioCtx.createMediaElementSource(audioB)
      mediaSourceB.connect(gainNodeB)
    }

    gainNodeA.gain.value = 1
    gainNodeB.gain.value = 1
    webAudioReady = true
  } catch {
    webAudioReady = false
  }
}

const ensureAudioGraphResumed = async () => {
  if (!ENABLE_WEB_AUDIO_CROSSFADE) return
  await initAudioGraph()
}

const teardownAudioGraph = () => {
  webAudioReady = false
  mediaSourceA = null
  mediaSourceB = null
  gainNodeA = null
  gainNodeB = null
  gainConnectedA = false
  gainConnectedB = false
  if (audioCtx) {
    void audioCtx.close().catch(() => {})
    audioCtx = null
  }
}

const setEngineVolume = (engine: 'A' | 'B', value: number) => {
  const clamped = Math.max(0, Math.min(1, value))
  // iOS background can drop audio pipeline when hard-muted to 0.
  // Keep a tiny non-zero floor while hidden.
  const effectiveValue =
    isIOSDevice() &&
    typeof document !== 'undefined' &&
    document.hidden &&
    clamped <= 0
      ? 0.0001
      : clamped
  const gain = getGainNode(engine)
  if (webAudioReady && gain && audioCtx) {
    try {
      gain.gain.setValueAtTime(effectiveValue, audioCtx.currentTime)
      return
    } catch {
      teardownAudioGraph()
    }
  }
  const audio = engine === 'A' ? audioA : audioB
  audio.volume = effectiveValue
}

const ensureEngineAudible = (engine: 'A' | 'B') => {
  const audio = engine === 'A' ? audioA : audioB
  // Safari/iOS can occasionally keep playback advancing but with muted output after multiple transitions.
  audio.muted = false
  setEngineVolume(engine, 1)
}

const getBackgroundFadeSec = (
  state: PlayerState,
  currentTrack?: Track | null,
  nextTrack?: Track | null,
  currentDurationSec = 0,
  nextDurationSec = 0,
) => {
  if (!isBackgroundPlaybackSurface()) return 0
  if (!state.crossfadeSec || state.crossfadeSec <= 0) return 0
  if (state.queue.length <= 1) return 0
  return getEffectiveCrossfadeSec(
    state.crossfadeSec,
    currentTrack,
    nextTrack,
    currentDurationSec,
    nextDurationSec,
  )
}

const scheduleBackgroundFadeInForNext = (state: PlayerState) => {
  if (!state.currentTrack || state.queue.length <= 1) return
  if (!isBackgroundPlaybackSurface() || !state.crossfadeSec || state.crossfadeSec <= 0) return
  const nextIdx = (state.queueIndex + 1) % state.queue.length
  const nextTrack = state.queue[nextIdx]
  if (!nextTrack) return
  const fadeSec = getBackgroundFadeSec(state, state.currentTrack, nextTrack, state.duration || 0, parseDuration(nextTrack.durationRaw))
  if (fadeSec <= 0) return
  backgroundFadeInTrackKey = getTrackKey(nextTrack)
  backgroundFadeInSec = fadeSec
}

const applyBackgroundFadeInIfNeeded = (state: PlayerState, audio: HTMLAudioElement, clipProgress: number) => {
  if (!isBackgroundPlaybackSurface()) return false
  const track = state.currentTrack
  if (!track || !backgroundFadeInTrackKey || getTrackKey(track) !== backgroundFadeInTrackKey || backgroundFadeInSec <= 0) {
    return false
  }
  const t = Math.min(1, Math.max(0, clipProgress / Math.max(0.1, backgroundFadeInSec)))
  const gain = Math.max(0.0001, 1 - Math.pow(1 - t, 1.25))
  audio.muted = false
  setEngineVolume(activeEngine, gain)
  if (t >= 1) {
    backgroundFadeInTrackKey = null
    backgroundFadeInSec = 0
    setEngineVolume(activeEngine, 1)
  }
  return true
}

const applyBackgroundFadeOutIfNeeded = (
  state: PlayerState,
  audio: HTMLAudioElement,
  remainingSec: number,
  fadeSec: number,
) => {
  if (!isBackgroundPlaybackSurface()) return false
  const track = state.currentTrack
  if (!track || fadeSec <= 0 || remainingSec <= 0 || remainingSec > fadeSec + CROSSFADE_START_HEADROOM_SEC) {
    if (backgroundFadeOutTrackKey && (!track || getTrackKey(track) !== backgroundFadeOutTrackKey)) {
      backgroundFadeOutTrackKey = null
      setEngineVolume(activeEngine, 1)
    }
    return false
  }
  backgroundFadeOutTrackKey = getTrackKey(track)
  const elapsed = Math.max(0, fadeSec - Math.max(0, remainingSec))
  const t = Math.min(1, elapsed / Math.max(0.1, fadeSec))
  const gain = Math.max(0.0001, Math.pow(1 - t, 1.35))
  audio.muted = false
  setEngineVolume(activeEngine, gain)
  return true
}

const shouldStartBackgroundFadeInForTrack = (track?: Track | null) =>
  !!track &&
  isBackgroundPlaybackSurface() &&
  !!backgroundFadeInTrackKey &&
  backgroundFadeInSec > 0 &&
  getTrackKey(track) === backgroundFadeInTrackKey

const primeBackgroundFadeInForTrack = (track?: Track | null) => {
  if (!shouldStartBackgroundFadeInForTrack(track)) return false
  const audio = getActive()
  audio.muted = false
  setEngineVolume(activeEngine, 0)
  return true
}

const stopMix = () => {
  mixSessionNonce++
  if (fader !== null) {
    clearInterval(fader)
    fader = null
  }
  mixStartPromise = null
  isCrossfadePending = false
  isMixing = false
  setEngineVolume(activeEngine, 1)
  const passive = getPassive()
  passive.pause()
  passive.muted = false
  setEngineVolume(activeEngine === 'A' ? 'B' : 'A', 1)
}

const prepareTrackOnPassive = async (engine: 'A' | 'B', track: Track) => {
  if (ENABLE_WEB_AUDIO_CROSSFADE) {
    try {
      await ensureAudioGraphResumed()
    } catch {}
  }
  const passive = engine === 'A' ? audioA : audioB
  await assignAudioSource(engine, track)
  passive.load()
  applyClipStartReliably(passive, track)
  setEngineVolume(engine, 0)
  void cacheTrackInBackground(track).catch(() => {})
  await waitUntilAudioReady(passive, 6000)
}

// Buffer the pre-rendered next window on the idle element so the boundary hop needs no
// load()/decode work on the element that is actually sounding. Best-effort: if this
// does not complete in time the boundary falls back to the in-place swap.
const primeContinuousWindowOnPassive = async (key: string) => {
  const pending = continuousNextBlob
  if (!pending || continuousNextRenderKey !== key) return
  // iOS keeps a single media element alive while locked, so priming the idle element
  // there would fight the lockscreen renderer — that surface keeps the in-place swap.
  //
  // INTENTO FALLIDO (2026-07-29): se quitó este guard para que los bordes de ventana
  // usaran el handoff también con la pantalla bloqueada y así evitar la pausa de ~1s.
  // Resultado en device: la canción **se detiene por completo** en segundo plano, no
  // se acorta la pausa. El motivo ya estaba escrito en `clearPassiveIOSAudio`: en
  // background, `load()` sobre el elemento pasivo **le roba la media session** al que
  // está sonando. Y el priming arranca ~45 s antes del borde, así que el corte llega
  // en medio de la canción, no en la transición. No volver a quitarlo sin resolver
  // primero cómo bufferear la ventana siguiente SIN tocar el segundo elemento.
  if (!canUseDualAudioOnCurrentSurface()) {
    plog('prime:skip', {
      reason: 'no-dual-audio',
      hidden: typeof document !== 'undefined' ? document.hidden : null,
    })
    return
  }
  if (continuousPassivePrimed?.key === key || continuousPassivePrimeInFlight === key) return
  continuousPassivePrimeInFlight = key

  const engine: 'A' | 'B' = activeEngine === 'A' ? 'B' : 'A'
  const passive = engine === 'A' ? audioA : audioB
  const primeStartedAt = Date.now()
  plog('prime:start', { engine, startIndex: pending.startIndex })
  try {
    passive.pause()
    assignObjectUrlSource(engine, URL.createObjectURL(pending.blob))
    passive.load()
    // Stays silent until the handoff; the blob already carries the baked crossfade, so
    // it is brought to full volume at swap time rather than here.
    setEngineVolume(engine, 0)
    await waitUntilAudioReady(passive, 8000)
    // A newer render (or a stop/queue change) landed while we were buffering.
    if (continuousNextRenderKey !== key || continuousNextBlob !== pending) {
      plog('prime:stale', { engine, ms: Date.now() - primeStartedAt })
      return
    }
    continuousPassivePrimed = { key, engine, startIndex: pending.startIndex }
    plog('prime:ready', { engine, ms: Date.now() - primeStartedAt, readyState: passive.readyState })
  } catch (error) {
    // Ignored on purpose — the in-place swap remains as the fallback.
    plog('prime:fail', {
      engine,
      ms: Date.now() - primeStartedAt,
      error: String((error as Error)?.message || error),
    })
  } finally {
    if (continuousPassivePrimeInFlight === key) continuousPassivePrimeInFlight = null
  }
}

const triggerPrefetch = (state: PlayerState) => {
  if (!canUseDualAudioOnCurrentSurface()) return
  if (typeof document !== 'undefined' && document.hidden) return
  if (state.queue.length <= 1) return
  // Continuous playback bakes every transition into the window blob and owns the idle
  // element to buffer the next window. Preparing a single track on it here would evict
  // that buffered window and turn the boundary back into an in-place reload.
  if (continuousPlayback) return

  // Only prefetch for folders where the user explicitly enabled crossfade.
  // A scoped value of 0 must stay as normal sequential playback.
  if (!state.crossfadeSec || state.crossfadeSec <= 0) return

  const nextIdx = (state.queueIndex + 1) % state.queue.length
  const nextTrack = state.queue[nextIdx]

  const passiveEngine: 'A' | 'B' = activeEngine === 'A' ? 'B' : 'A'
  const prepareKey = `${passiveEngine}:${getTrackKey(nextTrack)}`
  if (nextPrepareKey === prepareKey && nextPreparePromise != null) return
  nextPrepareKey = prepareKey
  nextPreparePromise = prepareTrackOnPassive(passiveEngine, nextTrack)
    .catch(() => {
      nextPrepareKey = null
    })
}

const prewarmNextForCrossfade = (state: PlayerState, remainingSec: number) => {
  if (!state.crossfadeSec || state.crossfadeSec <= 0) return
  if (remainingSec > CROSSFADE_PREWARM_SEC) return
  if (!canUseDualAudioOnCurrentSurface()) return
  if (typeof document !== 'undefined' && document.hidden) return
  if (state.queue.length <= 1) return
  if (isCrossfadePending || isMixing) return

  const nextIdx = (state.queueIndex + 1) % state.queue.length
  const nextTrack = state.queue[nextIdx]
  if (!nextTrack) return

  const passiveEngine: 'A' | 'B' = activeEngine === 'A' ? 'B' : 'A'
  const prepareKey = `${passiveEngine}:${getTrackKey(nextTrack)}`
  if (nextPrepareKey === prepareKey && nextPreparePromise != null) return

  nextPrepareKey = prepareKey
  nextPreparePromise = prepareTrackOnPassive(passiveEngine, nextTrack)
    .catch(() => {
      nextPrepareKey = null
    })
}

// iOS background next/prev: iOS blocks network fetches while the screen is locked,
// so the only way a track change can produce audio is from an already-downloaded
// blob (in IndexedDB / cache). While in the foreground we pre-download the adjacent
// tracks (next + previous) so that pressing next/prev on the lock screen resolves to
// a cached blob (assignObjectUrlSource) instead of a fresh stream that iOS refuses
// to load. Runs only on iOS, only online, and never while hidden (the fetch would
// fail). Note: this caches one hop each way — chained next/next while locked needs
// the whole-queue option.
const prefetchAdjacentForIOS = (state: PlayerState) => {
  if (!isIOSDevice()) return
  if (typeof document !== 'undefined' && document.hidden) return
  if (typeof navigator !== 'undefined' && !navigator.onLine) return
  if (!state.queue.length) return

  // Include the CURRENT track too: it starts from a live stream, which iOS cannot
  // resume audibly while locked. Caching it as a blob lets the lock-screen resume
  // switch to the in-memory blob (see playIOSActiveAudio). Adjacent tracks enable
  // background next/prev.
  const indices = new Set<number>([state.queueIndex])
  if (state.queue.length > 1) {
    indices.add((state.queueIndex + 1) % state.queue.length)
    indices.add((state.queueIndex - 1 + state.queue.length) % state.queue.length)
  }

  indices.forEach((idx) => {
    const track = state.queue[idx]
    if (!track) return
    const cacheBlob = () => cacheTrackInBackground(track, { force: true }).catch(() => {})
    void cacheBlob()
  })
}

export const usePlayerStore = create<PlayerState>()((set, get) => {
  getStore = get

  const recoverActivePlayback = async (reason: string) => {
    if (typeof document !== 'undefined' && document.hidden) return
    const state = get()
    const track = state.currentTrack
    if (!track || !state.isPlaying || recoveryInFlight) return
    const active = getActive()
    if (!active.src) return
    recoveryInFlight = true
    try {
      if (ENABLE_WEB_AUDIO_CROSSFADE) {
        await ensureAudioGraphResumed().catch(() => {})
      }
      const lastTime = Number.isFinite(active.currentTime) ? active.currentTime : 0
      const clipStart = getClipStartSec(track)
      const safeTime = Math.max(clipStart, lastTime)
      set({ isBuffering: true })
      active.pause()
      active.load()
      if (activeEngine === 'A') srcAssignedAtMsA = Date.now()
      else srcAssignedAtMsB = Date.now()
      try {
        active.currentTime = safeTime
      } catch {}
      await active.play()
      set({ isPlaying: true, isBuffering: false })
    } catch {
      set({ isBuffering: false })
    } finally {
      recoveryInFlight = false
    }
  }

  const advanceFromTrackEnd = (_source: 'timeupdate' | 'ended') => {
    const state = get()
    if (!state.currentTrack || !state.queue.length) return
    if (isCrossfadePending || mixStartPromise != null || isMixing) return
    if (endAdvanceInFlight) return
    if (isIOSDevice() && Date.now() - iosPauseRequestedAtMs < 4000) return
    if (isIOSDevice() && Date.now() < iosResumeGuardUntilMs) return

    endAdvanceInFlight = true
    scheduleBackgroundFadeInForNext(state)
    reportCompletedPlay(state.currentTrack)
    get().next()
  }

  // Boundary transition using the pre-rendered next-window blob: a pure swap (no
  // re-render, no load()) so it stays audible while locked on iOS. Returns false
  // if no matching pre-rendered blob is ready (caller falls back to next()).
  // The next blob overlaps the current one by the boundary track's tail, so the
  // normal path fires this EARLY (tailSec before the current blob ends, from
  // handleTimeUpdate) and lands right on the baked boundary crossfade —
  // resumeAtSec keeps the tail audio aligned with how far the old blob got.
  // Called at `ended` (fallback when the early trigger was missed) it replays the
  // tail from 0: the fade-out under the next intro still reads as a crossfade.
  const swapToPrerenderedWindow = (resumeAtSec = 0): boolean => {
    if (!continuousPlayback || !continuousNextBlob) return false
    const expectedStart = continuousPlayback.startIndex + continuousPlayback.queue.length - 1
    if (continuousNextBlob.startIndex !== expectedStart) return false

    const fullQueue = get().queue
    const startIndex = continuousNextBlob.startIndex
    // Las pistas que REALMENTE se hornearon, no un recálculo. Recalcular la ventana acá
    // exigía que `computeContinuousWindow` diera idéntico resultado en dos momentos
    // distintos; ahora el presupuesto depende de medidas que cambian entre el horneado y
    // el borde (espacio libre, velocidad de horneado, cuánto falta de la ventana actual),
    // así que una diferencia de una sola pista abortaba el handoff y caía a next().
    const windowTracks = continuousNextBlob.tracks
    if (windowTracks.length < 2) return false
    if (windowTracks.length !== continuousNextBlob.durations.length) return false
    // Lo único que sí hay que revalidar: que la cola no haya cambiado bajo los pies
    // (reordenar, quitar una pista) desde que se horneó. Si cambió, el blob describe otra
    // cosa y hay que dejar que el camino normal rehornee.
    const queueStillMatches = windowTracks.every(
      (track, offset) =>
        fullQueue[startIndex + offset] &&
        getTrackIdentity(fullQueue[startIndex + offset]) === getTrackIdentity(track),
    )
    if (!queueStillMatches) return false

    const firstTrack = windowTracks[0]
    const blob = continuousNextBlob.blob
    const durations = continuousNextBlob.durations
    const startOffset = continuousNextBlob.startOffsetSec
    const crossfade = continuousPlayback.crossfadeSec
    // Captured before the reset below clears it: usable only when this blob is already
    // buffered on the genuinely idle element and both elements are available (iOS keeps
    // just one alive while locked, so that surface stays on the in-place swap).
    //
    // Este guard tampoco se puede quitar (mismo intento fallido del 2026-07-29): el
    // handoff pausa el elemento saliente ANTES de que `play()` del entrante resuelva.
    // Bloqueado, iOS libera la sesión de audio en cuanto no hay nada sonando, así que
    // ese hueco basta para que el `play()` salga mudo o ni arranque y la reproducción
    // muera del todo. Ver [[iOS PWA - Audio en lockscreen]].
    const primedCandidate =
      continuousPassivePrimed &&
      continuousPassivePrimed.startIndex === startIndex &&
      continuousPassivePrimed.engine !== activeEngine &&
      canUseDualAudioOnCurrentSurface()
        ? continuousPassivePrimed
        : null
    // Re-check readiness at the boundary itself: a buffer evicted under memory pressure
    // would otherwise turn the handoff into a stall. Not ready → in-place swap.
    const primedAudio = primedCandidate
      ? primedCandidate.engine === 'A'
        ? audioA
        : audioB
      : null
    const primed =
      primedCandidate && primedAudio && primedAudio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
        ? primedCandidate
        : null
    resetContinuousNextRender()

    const requestSeq = ++playRequestSeq
    continuousPlayback = buildContinuousTimeline(
      fullQueue,
      startIndex,
      crossfade,
      startOffset,
      windowTracks.length,
      durations,
    )
    continuousBlob = blob
    continuousSeekTargetSec = null
    // The new blob restarts the timeline, so the watchdog's previous sample is not
    // comparable — the boundary itself is measured by swap:playing instead.
    lastContinuousTickWallMs = 0

    const resumeAt = Math.max(0, resumeAtSec)
    const previousAudio = getActive()
    const nextEngine: 'A' | 'B' = primed ? primed.engine : activeEngine
    const nextAudio = nextEngine === 'A' ? audioA : audioB

    const swapStartedAt = Date.now()
    plog('swap:start', {
      path: primed ? 'primed-handoff' : 'in-place-reload',
      // Distinguishes "priming never ran" (iOS locked) from "primed but not usable".
      hadCandidate: !!primedCandidate,
      candidateReadyState: primedAudio ? primedAudio.readyState : null,
      startIndex,
      resumeAt: Number(resumeAt.toFixed(3)),
      hidden: typeof document !== 'undefined' ? document.hidden : null,
    })

    if (primed) {
      // Element already holds this blob decoded and buffered, so this seek stays inside
      // local data and play() starts on the next audio callback instead of running a
      // full load. The incoming blob opens with the SAME tail the outgoing element is
      // still playing, so the old one is stopped in this same tick — letting them
      // overlap would play that tail twice.
      try { nextAudio.currentTime = resumeAt } catch {}
      ensureEngineAudible(nextEngine)
      try { previousAudio.pause() } catch {}
      activeEngine = nextEngine
    } else {
      // Soltar el WAV de la ventana anterior ANTES de poner el nuevo.
      //
      // `assignObjectUrlSource` revoca la object URL vieja, pero revocar NO libera el
      // Blob: mientras el elemento la conserve como `src`, el navegador lo mantiene
      // vivo (ver `releaseEngineSource`). En el camino primed eso se resuelve con
      // `releaseEngineSource` sobre el elemento saliente; acá, in-place, no había
      // nada equivalente y el blob quedaba retenido.
      //
      // Por qué importa tanto: este camino es JUSTAMENTE el que corre en iOS con la
      // pantalla bloqueada (`canUseDualAudioOnCurrentSurface()` es false ahí, así que
      // nunca se toma el primed). Con la pantalla bloqueada un rato largo, cada
      // ventana horneada se acumulaba sin liberarse nunca —cientos de MB en una
      // clase— hasta que iOS mataba el proceso: pantalla en blanco y relanzamiento.
      //
      // `load()` acá es seguro incluso oculto, y por eso se pasa `force`: no le estamos
      // robando la sesión a otro elemento (el peligro que evita `releaseEngineSource`),
      // es el MISMO elemento que en la línea siguiente recibe una fuente nueva.
      releaseEngineSource(nextAudio, activeEngine, { force: true })
      // Fresh object URL + no load(): mirrors the proven background next/prev path.
      assignObjectUrlSource(activeEngine, URL.createObjectURL(blob))
      try { nextAudio.currentTime = resumeAt } catch {}
      ensureEngineAudible(activeEngine)
    }
    set({
      // firstTrack is the same track that was already playing (the overlap), so the
      // UI/lockscreen don't flicker and its progress continues from the tail start.
      currentTrack: firstTrack,
      queueIndex: startIndex,
      duration: getTrackDurationForTimeline(firstTrack),
      progress: startOffset + resumeAt,
      isBuffering: false,
    })
    setNowPlayingMetadata(firstTrack)
    void nextAudio.play()
      .then(() => {
        // playMs is the headline number: how long the incoming element took to actually
        // start. That is the audible hole at the boundary.
        plog('swap:playing', {
          path: primed ? 'primed-handoff' : 'in-place-reload',
          playMs: Date.now() - swapStartedAt,
          currentTime: Number((nextAudio.currentTime || 0).toFixed(3)),
          readyState: nextAudio.readyState,
        })
        if (requestSeq !== playRequestSeq) return
        set({ isPlaying: true, isBuffering: false })
        setMediaSessionPlaybackState(true)
        ensureEngineAudible(activeEngine)
        // Soltar el blob de la ventana que acaba de salir, ANTES de hornear la siguiente.
        //
        // En el handoff el elemento saliente se queda con su `src` puesto, así que el WAV
        // viejo seguía vivo hasta que ese mismo elemento recibía otro blob — una ventana
        // entera después. Con la ventana que suena, la que se hornea y esa que ya no sirve,
        // el pico real eran TRES ventanas, no dos, y el presupuesto está dimensionado para
        // dos. Soltarlo acá hace que el gasto medido coincida con el presupuestado.
        //
        // Solo en el camino primed: ese camino ya exige `canUseDualAudioOnCurrentSurface()`,
        // así que nunca corre con iOS en background, que es donde tocar el otro elemento
        // rompe el renderer. En el in-place no hace falta: `assignObjectUrlSource` ya revocó
        // la URL anterior del mismo elemento.
        if (primed) releaseEngineSource(previousAudio, activeEngine === 'A' ? 'B' : 'A')
        // Prepare the window after this one.
        prerenderNextContinuousWindow(get().queue)
      })
      .catch((error) => {
        plog('swap:playfail', {
          ms: Date.now() - swapStartedAt,
          error: String((error as Error)?.message || error),
        })
      })
    return true
  }

  // Rama de timeupdate cuando se reproduce una ventana continua (blob horneado
  // con varias pistas + crossfades ya mezclados). Extraída de handleTimeUpdate
  // para acotar su complejidad; toda la lógica (watchdog de stalls, prerender
  // de la próxima ventana, priming, swap al blob pre-horneado, mapeo de
  // posición) es idéntica a la original — mismas variables de módulo,
  // mismo orden de checks.
  const handleContinuousTimeUpdate = (state: PlayerState, audio: HTMLAudioElement) => {
    // The continuous WAV blob is large; the element can emit spurious
    // loadstart/waiting/stalled events while it keeps reading the local data.
    // Those flip isBuffering on, but no further canplay/playing fires to clear it
    // (playback never actually stopped). Clear it here whenever audio is truly
    // advancing, so the "Cargando audio" spinner doesn't stay stuck.
    if (state.isBuffering && !audio.paused && audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      set({ isBuffering: false })
    }
    if (continuousSeekTargetSec !== null) {
      state.setProgress(continuousSeekTargetSec)
      return
    }
    const totalTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0
    // Stall watchdog. timeupdate fires ~4x/s while audio advances. If wall-clock moved
    // well past what the element played, output genuinely stopped — that is the dropout
    // being chased, captured with its real length whatever the cause. Robust to iOS
    // throttling JS while locked: throttling delays the tick but audio still advances,
    // so only a real stop makes audioMs fall behind wallMs.
    const nowWall = Date.now()
    if (lastContinuousTickWallMs > 0 && !audio.paused) {
      const wallDelta = nowWall - lastContinuousTickWallMs
      const audioDelta = (totalTime - lastContinuousTickTime) * 1000
      if (wallDelta > 500 && audioDelta >= 0 && audioDelta < wallDelta * 0.6) {
        plog('stall', {
          wallMs: wallDelta,
          audioMs: Math.round(audioDelta),
          gapMs: Math.round(wallDelta - audioDelta),
          at: Number(totalTime.toFixed(2)),
          readyState: audio.readyState,
          hidden: typeof document !== 'undefined' ? document.hidden : null,
        })
      }
    }
    lastContinuousTickWallMs = nowWall
    lastContinuousTickTime = totalTime
    const lastIdx = continuousPlayback!.durations.length - 1
    const blobTotal =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : (continuousPlayback!.starts[lastIdx] || 0) + (continuousPlayback!.durations[lastIdx] || 0)
    const remaining = blobTotal - totalTime
    // Retry the next-window pre-render if a previous attempt failed (e.g. a
    // network hiccup mid-bake) — otherwise one failure would silently turn the
    // upcoming boundary into a hard cut despite plenty of time to bake again.
    if (!continuousNextBlob && !continuousNextRenderKey && !audio.paused && remaining > 0 && remaining < 45) {
      prerenderNextContinuousWindow(state.queue)
    }
    // Blob is baked but not buffered on the idle element yet — priming was skipped
    // (app was backgrounded when the bake landed) or it failed. Retry while there is
    // still room, so the boundary stays a handoff instead of an in-place reload.
    if (
      continuousNextBlob &&
      continuousNextRenderKey &&
      !continuousPassivePrimed &&
      !continuousPassivePrimeInFlight &&
      !audio.paused &&
      remaining > 0 &&
      remaining < 45
    ) {
      void primeContinuousWindowOnPassive(continuousNextRenderKey)
    }
    // Boundary crossfade: the pre-rendered next blob STARTS with this blob's
    // final track tail fading into the next track, so swap tailSec before this
    // blob ends — the listener hears that baked crossfade instead of the old
    // hard cut between windows. resumeAt compensates timeupdate granularity so
    // the tail picks up exactly where this blob was cut.
    if (
      continuousNextBlob &&
      continuousNextBlob.tailSec > 0 &&
      !audio.paused &&
      remaining > 0.05 &&
      remaining <= continuousNextBlob.tailSec
    ) {
      const resumeAt = Math.max(0, continuousNextBlob.tailSec - remaining)
      if (swapToPrerenderedWindow(resumeAt)) return
    }
    const mapped = mapContinuousTime(continuousPlayback!, totalTime)
    if (mapped.track) {
      const absoluteIndex = continuousPlayback!.startIndex + mapped.index
      if (getTrackIdentity(state.currentTrack) !== getTrackIdentity(mapped.track)) {
        reportCompletedPlay(state.currentTrack)
        set({
          currentTrack: mapped.track,
          queueIndex: absoluteIndex,
          duration: getTrackDurationForTimeline(mapped.track),
          progress: Math.min(mapped.progress, getTrackDurationForTimeline(mapped.track)),
        })
        setNowPlayingMetadata(mapped.track)
      } else {
        state.setProgress(Math.min(mapped.progress, state.duration || getTrackDurationForTimeline(mapped.track)))
      }
    }
    const nowMs = Date.now()
    if (nowMs - lastPositionStateSyncAt >= 900) {
      lastPositionStateSyncAt = nowMs
      setMediaSessionPositionState(get().progress || 0, get().duration || 0, audio.playbackRate || 1)
    }
  }

  const handleTimeUpdate = (engine: 'A' | 'B') => () => {
    if (activeEngine !== engine) return
    const audio = getActive()
    const state = get()
    const track = state.currentTrack

    if (continuousPlayback) {
      handleContinuousTimeUpdate(state, audio)
      return
    }

    // During a crossfade, we don't want the slider to rapidly jump to 0.
    // We let the active audio dictate progress until the fade completes.
    const clipStart = getClipStartSec(track)
    const audioDuration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null
    const effectiveEnd = getTrackEffectiveEndSec(track, audioDuration, state.duration || 0)
    const maxProgress = effectiveEnd !== null ? Math.max(0, effectiveEnd - clipStart) : Number.POSITIVE_INFINITY
    const clipProgress = Math.max(0, audio.currentTime - clipStart)
    const boundedProgress = Math.min(clipProgress, maxProgress)
    state.setProgress(boundedProgress)
    // Range-based DJ streams may emit a late `stalled` event after playback has
    // already resumed. A progressing media element is authoritative: clear the
    // spinner instead of leaving "Cargando audio" stuck on the first track.
    if (state.isBuffering && !audio.paused && audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      set({ isBuffering: false })
    }
    applyBackgroundFadeInIfNeeded(state, audio, boundedProgress)
    const nowMs = Date.now()
    if (nowMs - lastPositionStateSyncAt >= 900) {
      lastPositionStateSyncAt = nowMs
      setMediaSessionPositionState(boundedProgress, state.duration || 0, audio.playbackRate || 1)
    }

    // iOS lockscreen: after manual pause request, avoid any edge auto-next while state settles.
    if (isIOSDevice() && nowMs - iosPauseRequestedAtMs < 4000) return
    if (isIOSDevice() && nowMs < iosResumeGuardUntilMs) return

    // Trigger crossfade logic
    const isBackground = typeof document !== 'undefined' && document.hidden
    const canCrossfadeNow = Date.now() >= suppressCrossfadeUntil
    if (!audio.paused && state.isPlaying && canCrossfadeNow && state.crossfadeSec > 0 && !isMixing && state.queue.length > 1) {
      if (!effectiveEnd) return
      const nextTrack = state.queue[(state.queueIndex + 1) % state.queue.length]
      const passiveAudio = getPassive()
      const passiveDuration = Number.isFinite(passiveAudio.duration) && passiveAudio.duration > 0 ? passiveAudio.duration : 0
      const effectiveCrossfadeSec = getEffectiveCrossfadeSec(
        state.crossfadeSec,
        track,
        nextTrack,
        audioDuration || 0,
        passiveDuration,
      )
      if (effectiveCrossfadeSec < MIN_EFFECTIVE_CROSSFADE_SEC) return
      const remaining = effectiveEnd - audio.currentTime
      prewarmNextForCrossfade(state, remaining)
      if (isBackground) {
        applyBackgroundFadeOutIfNeeded(state, audio, remaining, effectiveCrossfadeSec)
        if (remaining <= effectiveCrossfadeSec + CROSSFADE_START_HEADROOM_SEC && remaining > 0.05) {
          scheduleBackgroundFadeInForNext(state)
        }
        if (remaining > 0.05) return
      }
      if (!canRunCrossfade()) return
      if (remaining <= effectiveCrossfadeSec + CROSSFADE_START_HEADROOM_SEC && remaining > 0.05) {
        startMix(state, effectiveCrossfadeSec)
        return
      }
    }

    if (effectiveEnd !== null && audio.currentTime >= effectiveEnd - 0.05) {
      if (state.isPlaying) advanceFromTrackEnd('timeupdate')
      return
    }

    // Never auto-crossfade while explicitly paused.
    if (audio.paused || !state.isPlaying) return
  }

  const startMix = (state: PlayerState, effectiveCrossfadeSec: number) => {
    if (!canUseDualAudioOnCurrentSurface()) {
      return
    }
    if (!canRunCrossfade() || mixStartPromise != null || isMixing) {
      return
    }
    if (effectiveCrossfadeSec < MIN_EFFECTIVE_CROSSFADE_SEC) {
      return
    }
    if (ENABLE_WEB_AUDIO_CROSSFADE) ensureAudioGraphResumed()
    const nextIdx = (state.queueIndex + 1) % state.queue.length
    const nextTrack = state.queue[nextIdx]
    const active = getActive()
    const passive = getPassive()
    const passiveEngine: 'A' | 'B' = activeEngine === 'A' ? 'B' : 'A'
    const prepareKey = `${passiveEngine}:${getTrackKey(nextTrack)}`

    const sessionNonce = mixSessionNonce
    const finalizeSwitch = () => {
      if (sessionNonce !== mixSessionNonce) return
      reportCompletedPlay(get().currentTrack)
      const outgoingEngine = activeEngine
      const outgoingAudio = active
      setEngineVolume(passiveEngine, 1)
      activeEngine = passiveEngine
      outgoingAudio.pause()
      setEngineVolume(outgoingEngine, 1)
      ensureEngineAudible(activeEngine)
      isCrossfadePending = false
      isMixing = false
      set({
        activeEngine,
        queueIndex: nextIdx,
        currentTrack: nextTrack,
        isPlaying: true,
        isBuffering: false,
        duration: Math.max(
          0,
          (getClipEndSec(nextTrack) ?? (parseDuration(nextTrack.durationRaw) || passive.duration || 0)) - getClipStartSec(nextTrack)
        ),
        progress: Math.max(0, passive.currentTime - getClipStartSec(nextTrack))
      })
      setNowPlayingMetadata(nextTrack)
      triggerPrefetch(get())
    }

    const beginFader = (runtimeCrossfadeSec: number) => {
      if (sessionNonce !== mixSessionNonce) return
      const mixDuration = Math.max(0.1, runtimeCrossfadeSec) * 1000
      const steps = Math.max(56, Math.round(mixDuration / 22))
      const intervalTime = mixDuration / steps
      let step = 0
      // Re-assert fade endpoints to avoid abrupt jumps due any previous volume drift.
      setEngineVolume(activeEngine, 1)
      setEngineVolume(passiveEngine, 0)

      fader = setInterval(() => {
        if (sessionNonce !== mixSessionNonce) {
          clearInterval(fader!)
          fader = null
          return
        }
        step++
        const t = Math.min(1, step / steps)
        // Perceptually smoother tail: outgoing drops stronger near last seconds, incoming ramps clean.
        const outGain = Math.pow(Math.max(0, 1 - t), 1.9)
        const inGain = 1 - Math.pow(Math.max(0, 1 - t), 1.2)
        setEngineVolume(activeEngine, outGain)
        setEngineVolume(passiveEngine, inGain)

        if (step >= steps) {
          // Crossfade complete
          setEngineVolume(activeEngine, 0)
          setEngineVolume(passiveEngine, 1)
          clearInterval(fader!)
          fader = null
          finalizeSwitch()
        }
      }, intervalTime) as unknown as number
    }

    const preparePromise =
      nextPrepareKey === prepareKey && nextPreparePromise != null
        ? nextPreparePromise
        : prepareTrackOnPassive(passiveEngine, nextTrack)

    isCrossfadePending = true
    mixStartPromise = preparePromise
      .then(async () => {
        if (sessionNonce !== mixSessionNonce) return
        const live = get()
        if (!live.queue.length || live.queue.length < 2) return
        const liveNext = live.queue[(live.queueIndex + 1) % live.queue.length]
        if (!liveNext || getTrackKey(liveNext) !== getTrackKey(nextTrack)) return
        isMixing = true
        passive.muted = false
        setEngineVolume(passiveEngine, 0)
        await passive.play()
        if (sessionNonce !== mixSessionNonce) return
        const liveTrack = live.currentTrack
        const liveAudioDuration = Number.isFinite(active.duration) ? active.duration : null
        const liveEnd = getTrackEffectiveEndSec(liveTrack, liveAudioDuration, live.duration || 0)
        const remaining = liveEnd !== null ? liveEnd - active.currentTime : get().crossfadeSec
        if (remaining <= 0.2) {
          if (remaining > 0.05) {
            beginFader(Math.max(0.12, remaining))
            return
          }
          finalizeSwitch()
          return
        }
        const runtimeCrossfadeSec = Math.min(effectiveCrossfadeSec, Math.max(0, remaining - 0.05))
        if (runtimeCrossfadeSec < MIN_EFFECTIVE_CROSSFADE_SEC) {
          beginFader(Math.max(0.12, Math.min(0.35, remaining)))
          return
        }
        beginFader(runtimeCrossfadeSec)
      })
      .catch(() => {
        if (sessionNonce !== mixSessionNonce) return
        passive.muted = false
        const safeEnd = getTrackEffectiveEndSec(
          state.currentTrack,
          Number.isFinite(active.duration) ? active.duration : null,
          state.duration || 0,
        ) || 0
        if (active.ended || active.currentTime >= (safeEnd - 0.05)) {
          get().next()
        }
        isMixing = false
      })
      .finally(() => {
        if (sessionNonce !== mixSessionNonce) return
        isCrossfadePending = false
        mixStartPromise = null
      })
  }

  const handleLoadedMetadata = (engine: 'A' | 'B') => () => {
    if (activeEngine !== engine) return
    const audio = getActive()
    if (continuousPlayback) {
      const currentTrack = get().currentTrack
      if (!currentTrack) return
      const effectiveDuration = getTrackDurationForTimeline(currentTrack)
      get().setDuration(effectiveDuration)
      setMediaSessionPositionState(get().progress || 0, effectiveDuration, audio.playbackRate || 1)
      return
    }
    if (isFinite(audio.duration) && audio.duration > 0) {
      const currentTrack = get().currentTrack
      const effectiveDuration = getValidatedDurationSec(currentTrack, audio.duration)
      get().setDuration(effectiveDuration)
      setMediaSessionPositionState(
        Math.max(0, audio.currentTime - getClipStartSec(currentTrack)),
        effectiveDuration,
        audio.playbackRate || 1,
      )
    }
  }

  const handleEnded = (engine: 'A' | 'B') => () => {
    if (activeEngine !== engine) return
    const state = get()
    if (!state.currentTrack) return
    if (continuousPlayback) {
      // Prefer the pre-rendered next window — a pure swap that stays audible while
      // the screen is locked (no re-render / no network in the background). It is
      // attempted BEFORE reporting the completed play: the next blob starts with
      // this same track's tail, so its completion is reported by the track
      // transition inside the new blob (avoids double counting).
      if (state.crossfadeSec > 0 && swapToPrerenderedWindow()) return
      reportCompletedPlay(state.currentTrack)
      const hasMoreInQueue = state.queue.length > 1 && state.queueIndex < state.queue.length - 1
      if (hasMoreInQueue && state.crossfadeSec > 0) {
        get().next()
        return
      }
      continuousSeekTargetSec = null
      continuousPlayback = null
      continuousBlob = null
      resetContinuousNextRender()
      set({ isPlaying: false, isBuffering: false, progress: 0 })
      setMediaSessionPlaybackState(false)
      return
    }
    advanceFromTrackEnd('ended')
  }

  const handleBufferingStart = (engine: 'A' | 'B') => (event: Event) => {
    if (activeEngine !== engine) return
    const audio = getActive()
    if (
      event.type === 'stalled' &&
      !audio.paused &&
      !audio.seeking &&
      audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
    ) {
      return
    }
    set({ isBuffering: true })
  }

  const handleBufferingEnd = (engine: 'A' | 'B') => () => {
    if (activeEngine !== engine) return
    set({ isBuffering: false })
  }

  const handleAudioError = (engine: 'A' | 'B') => () => {
    if (activeEngine !== engine) return
    const audio = getActive()
    const activeTrack = get().currentTrack
    const errorMessage = String(audio.error?.message || audio.error?.code || '')
    const srcAttr = audio.getAttribute('src') || ''

    // Ignore synthetic errors produced when src is intentionally cleared/reset.
    if (!activeTrack && (!srcAttr || errorMessage.includes('Empty src attribute'))) {
      set({ isPlaying: false, isBuffering: false })
      return
    }

    console.error('[player] audio error', {
      engine,
      src: audio.src,
      networkState: audio.networkState,
      readyState: audio.readyState,
      error: errorMessage,
    })

    if (activeTrack && isApiStreamSource(audio.src)) {
      markTrackTemporarilyBlocked(activeTrack)
    }
    set({ isPlaying: false, isBuffering: false })
  }

  const patchTrackBpmInState = (targetTrack: Track, bpm: number) => {
    const targetIdentity = getTrackIdentity(targetTrack)
    set((state) => ({
      queue: state.queue.map((track) =>
        getTrackIdentity(track) === targetIdentity ? { ...track, bpm } : track
      ),
      currentTrack:
        state.currentTrack && getTrackIdentity(state.currentTrack) === targetIdentity
          ? { ...state.currentTrack, bpm }
          : state.currentTrack,
    }))
  }

  // El BPM es SOLO un dato editable a mano (menú de 3 puntitos → Editar BPM).
  // Antes cada reproducción disparaba un análisis automático que abría un
  // AudioContext y decodificaba ~1 MB de audio a PCM (~10 MB en RAM), en
  // paralelo con el horneado del crossfade — que ya decodifica por su cuenta.
  // En iOS (PWA instalada) esa presión de memoria mataba el proceso: pantalla
  // en blanco y relanzamiento, sin excepción de JS que quedara registrada.
  // Ver `setTrackBpm` para la edición manual, que es el único camino que
  // escribe BPM ahora.

  // Wire events
  const allowAggressiveRecovery = !isIOSDevice()

  // Diagnostics only: what the browser itself reports around the dropout. Attached to
  // both elements and tagged with which one is active, so a stall on the idle element
  // (harmless) is never confused with one on the audible path.
  ;(['A', 'B'] as const).forEach((eng) => {
    const el = eng === 'A' ? audioA : audioB
    ;(['waiting', 'stalled', 'suspend', 'emptied', 'ended', 'playing', 'pause'] as const).forEach((evt) => {
      el.addEventListener(evt, () => {
        plog(`el:${evt}`, {
          engine: eng,
          active: eng === activeEngine,
          currentTime: Number((el.currentTime || 0).toFixed(2)),
          readyState: el.readyState,
        })
      })
    })
  })

  audioA.addEventListener('timeupdate', handleTimeUpdate('A'))
  audioB.addEventListener('timeupdate', handleTimeUpdate('B'))
  
  audioA.addEventListener('loadedmetadata', handleLoadedMetadata('A'))
  audioB.addEventListener('loadedmetadata', handleLoadedMetadata('B'))

  audioA.addEventListener('ended', handleEnded('A'))
  audioB.addEventListener('ended', handleEnded('B'))
  audioA.addEventListener('waiting', handleBufferingStart('A'))
  audioB.addEventListener('waiting', handleBufferingStart('B'))
  audioA.addEventListener('stalled', handleBufferingStart('A'))
  audioB.addEventListener('stalled', handleBufferingStart('B'))
  audioA.addEventListener('loadstart', handleBufferingStart('A'))
  audioB.addEventListener('loadstart', handleBufferingStart('B'))
  audioA.addEventListener('playing', handleBufferingEnd('A'))
  audioB.addEventListener('playing', handleBufferingEnd('B'))
  audioA.addEventListener('playing', () => {
    if (activeEngine !== 'A') return
    if (!shouldStartBackgroundFadeInForTrack(get().currentTrack)) ensureEngineAudible('A')
    set({ isPlaying: true, isBuffering: false })
    setMediaSessionPlaybackState(true)
    kickIOSBackgroundResumeIfNeeded(audioA)
  })
  audioB.addEventListener('playing', () => {
    if (activeEngine !== 'B') return
    if (!shouldStartBackgroundFadeInForTrack(get().currentTrack)) ensureEngineAudible('B')
    set({ isPlaying: true, isBuffering: false })
    setMediaSessionPlaybackState(true)
    kickIOSBackgroundResumeIfNeeded(audioB)
  })
  audioA.addEventListener('canplay', handleBufferingEnd('A'))
  audioB.addEventListener('canplay', handleBufferingEnd('B'))
  audioA.addEventListener('pause', handleBufferingEnd('A'))
  audioB.addEventListener('pause', handleBufferingEnd('B'))
  audioA.addEventListener('pause', () => {
    if (activeEngine !== 'A') return
    if (isIOSDevice()) {
      iosPausedAtSec = Number.isFinite(audioA.currentTime) ? audioA.currentTime : null
      const manualPauseRecently = Date.now() - iosPauseRequestedAtMs < 1600
      if (!manualPauseRecently && typeof document !== 'undefined' && document.hidden) {
        iosBackgroundResumeKickPending = true
      }
    }
    set({ isPlaying: false, isBuffering: false })
    setMediaSessionPlaybackState(false)
  })
  audioB.addEventListener('pause', () => {
    if (activeEngine !== 'B') return
    if (isIOSDevice()) {
      iosPausedAtSec = Number.isFinite(audioB.currentTime) ? audioB.currentTime : null
      const manualPauseRecently = Date.now() - iosPauseRequestedAtMs < 1600
      if (!manualPauseRecently && typeof document !== 'undefined' && document.hidden) {
        iosBackgroundResumeKickPending = true
      }
    }
    set({ isPlaying: false, isBuffering: false })
    setMediaSessionPlaybackState(false)
  })
  audioA.addEventListener('error', handleAudioError('A'))
  audioB.addEventListener('error', handleAudioError('B'))
  audioA.addEventListener('emptied', () => {
    if (!allowAggressiveRecovery) return
    if (activeEngine !== 'A') return
    if (typeof document !== 'undefined' && document.hidden) return
    void recoverActivePlayback('emptied')
  })
  audioB.addEventListener('emptied', () => {
    if (!allowAggressiveRecovery) return
    if (activeEngine !== 'B') return
    if (typeof document !== 'undefined' && document.hidden) return
    void recoverActivePlayback('emptied')
  })
  // 'suspend' also fires when the browser simply stops fetching because the media
  // is fully buffered (a live stream delivers the whole file quickly, then closes).
  // Recovering there would pause+load() a perfectly playing track — an audible cut
  // plus a duplicate GET /api/stream. Only recover when playback actually halted.
  audioA.addEventListener('suspend', () => {
    if (!allowAggressiveRecovery) return
    if (activeEngine !== 'A') return
    if (typeof document !== 'undefined' && document.hidden) return
    if (!audioA.paused) return
    void recoverActivePlayback('suspend')
  })
  audioB.addEventListener('suspend', () => {
    if (!allowAggressiveRecovery) return
    if (activeEngine !== 'B') return
    if (typeof document !== 'undefined' && document.hidden) return
    if (!audioB.paused) return
    void recoverActivePlayback('suspend')
  })

  if (typeof window !== 'undefined' && typeof document !== 'undefined' && !playbackWatchdogTimer) {
    const maybeRecoverOnForeground = (reason: string) => {
      const state = get()
      if (!state.isPlaying || !state.currentTrack) return
      const active = getActive()
      // If audio is already flowing, avoid touching playback to prevent micro-pauses on iOS resume.
      if (!active.paused) return
      void recoverActivePlayback(reason)
    }

    const onVisibilityReturn = () => {
      if (document.hidden) {
        // Only abort if a crossfade is actually running; avoid unnecessary touch on active playback.
        if (isMixing || isCrossfadePending || mixStartPromise != null) {
          stopMix()
        }
        return
      }
      backgroundFadeInTrackKey = null
      backgroundFadeInSec = 0
      backgroundFadeOutTrackKey = null
      setEngineVolume(activeEngine, 1)
      releaseIdleEngineOnForeground()
      // Sondeo de storage al volver: es la métrica que dice si los blobs se están
      // liberando de verdad. Si `usageMb` se mantiene estable entre vueltas a
      // foreground, la fuga está cerrada; si sigue subiendo, queda algo reteniendo.
      refreshLiveBlobBudget()
      maybeRecoverOnForeground('visibility-return')
    }
    window.addEventListener('focus', () => {
      maybeRecoverOnForeground('window-focus')
    })
    document.addEventListener('visibilitychange', onVisibilityReturn)

    playbackWatchdogTimer = setInterval(() => {
      if (document.hidden) return
      const state = get()
      if (!state.isPlaying || !state.currentTrack) {
        watchdogLastTime = -1
        watchdogStalledTicks = 0
        return
      }
      const active = getActive()
      if (active.paused) return
      const now = Number.isFinite(active.currentTime) ? active.currentTime : 0
      if (Math.abs(now - watchdogLastTime) < 0.01) {
        watchdogStalledTicks += 1
      } else {
        watchdogStalledTicks = 0
      }
      watchdogLastTime = now
      if (watchdogStalledTicks >= 3) {
        // Still within the startup grace window and never reached a playable buffer yet:
        // this is a slow stream warmup (e.g. ffmpeg/yt-dlp still transcoding), not a stall.
        // Forcing a reload here would cancel the in-flight GET and restart the wait.
        const srcAssignedAtMs = activeEngine === 'A' ? srcAssignedAtMsA : srcAssignedAtMsB
        const withinStartupGrace = Date.now() - srcAssignedAtMs < STARTUP_GRACE_MS
        if (withinStartupGrace && active.readyState < 3) {
          watchdogStalledTicks = 0
          return
        }
        if (!allowAggressiveRecovery) return
        watchdogStalledTicks = 0
        void recoverActivePlayback('watchdog-stalled')
      }
    }, 1000)
  }

  return {
    activeEngine: 'A',
    currentTrack: null,
    queue: [],
    queueIndex: -1,
    isPlaying: false,
    isBuffering: false,
    progress: 0,
    duration: 0,
    isExpanded: false,
    crossfadeSec: readStoredCrossfadeSec(), // 0 means normal playback, >0 means DJ mix

    setCrossfadeSec: (sec) => {
      const safe = Math.max(0, sec)
      persistCrossfadeSec(safe)
      set({ crossfadeSec: safe })
    },
    getCrossfadeSecForScope: (scopeKey) => readStoredCrossfadeSecForScope(scopeKey),
    setCrossfadeSecForScope: (scopeKey, sec) => {
      const safe = Math.max(0, sec)
      persistCrossfadeSecForScope(scopeKey, safe)
      set({ crossfadeSec: safe })
    },
    applyCrossfadeScope: (scopeKey) => {
      set({ crossfadeSec: readStoredCrossfadeSecForScope(scopeKey) })
    },
    setProgress: (p) => set({ progress: p }),
    setDuration: (d) => set({ duration: d }),
    setIsPlaying: (v) => {
      set({ isPlaying: v })
      setMediaSessionPlaybackState(v)
    },
    setBuffering: (v) => set({ isBuffering: v }),
    setExpanded: (v) => set({ isExpanded: v }),

    // Speculatively bake the first continuous window of a collection (same render
    // playContinuous would do) so a later play is an instant blob assignment.
    // Keeps only the latest prepared window; freed on use / replacement / stop.
    prepareContinuousWindow: (tracks, crossfadeSec) => {
      const crossfade = Math.max(0, Number(crossfadeSec || 0))
      if (crossfade <= 0) return
      const q = (tracks || []).map((item) => withStoredTrackBpm(item))
      if (q.length < 2 || !q.every(canUseContinuousStreamTrack)) return
      const windowTracks = computeContinuousWindow(q, 0, crossfade)
      if (windowTracks.length < 2) return
      const key = buildPreparedContinuousKey(windowTracks, crossfade)
      if (preparedContinuous?.key === key || preparedContinuousInFlight === key) return
      preparedContinuousInFlight = key
      const prepareStartedAt = Date.now()
      preparedContinuousPromise = renderContinuousBlob(windowTracks, crossfade, 0)
        .then((res) => {
          URL.revokeObjectURL(res.objectUrl)
          // Este es el horneado que ESTRENA la medición de velocidad: corre al abrir la
          // colección, antes de que suene nada. Sin esto, la primera ventana de la clase
          // se dimensionaría sin límite de tiempo y recién la segunda tendría el dato.
          recordBakeRate(res.totalDuration, Date.now() - prepareStartedAt)
          if (preparedContinuousInFlight !== key) return
          preparedContinuous = { key, blob: res.blob, durations: res.durations }
        })
        .catch(() => undefined)
        .finally(() => {
          if (preparedContinuousInFlight === key) {
            preparedContinuousInFlight = null
            preparedContinuousPromise = null
          }
        })
    },

    playContinuous: (track, newQueue, requestedCrossfadeSec, requestedStartOffsetSec = 0, autoPlay = true) => {
      if (track?.canPlay === false) return
      clearContinuousSeekTimer()
      const q = (newQueue && newQueue.length ? newQueue : [track]).map((item) => withStoredTrackBpm(item))
      if (q.length < 2 || !q.every(canUseContinuousStreamTrack)) {
        get().play(track, q)
        return
      }

      const crossfade = Math.max(0, Number(requestedCrossfadeSec ?? get().crossfadeSec ?? 0))
      if (crossfade <= 0) {
        get().play(track, q)
        return
      }

      ensurePlaybackAudioSession()
      endAdvanceInFlight = false
      stopMix()
      forceIOSSingleAudioElement()
      nextPrepareKey = null
      nextPreparePromise = null

      const resolvedTrack = withStoredTrackBpm(track)
      const targetIdentity = getTrackIdentity(resolvedTrack)
      const foundIndex = q.findIndex((item) => getTrackIdentity(item) === targetIdentity)
      const idx = foundIndex < 0 ? 0 : foundIndex
      const streamQueue = computeContinuousWindow(q, idx, crossfade)
      if (streamQueue.length < 2) {
        get().play(resolvedTrack, q)
        return
      }
      const duration = getTrackDurationForTimeline(resolvedTrack)
      const startOffset = Math.max(0, Math.min(Number(requestedStartOffsetSec || 0), Math.max(0, duration - 0.05)))
      const timeline = buildContinuousTimeline(q, idx, crossfade, startOffset, streamQueue.length)
      continuousPlayback = timeline
      continuousBlob = null
      resetContinuousNextRender()
      const requestSeq = ++playRequestSeq
      const active = getActive()

      set({
        queue: q,
        queueIndex: idx,
        currentTrack: resolvedTrack,
        progress: startOffset,
        duration,
        isBuffering: true,
      })
      set({ activeEngine })
      setNowPlayingMetadata(resolvedTrack)
      ensureEngineAudible(activeEngine)

      ;(async () => {
        try {
          // Render the crossfaded window entirely on the client (OfflineAudioContext
          // → single WAV blob). One plain media element playing one URL is what
          // survives iOS background/lockscreen, so the crossfade keeps working when
          // the PWA is hidden — with zero backend involvement.
          // If this exact window was pre-baked (prepareContinuousWindow on entering
          // the collection), reuse it: play starts almost instantly.
          let objectUrl: string
          let blob: Blob
          let durations: number[]
          const preparedKey = startOffset === 0 ? buildPreparedContinuousKey(streamQueue, crossfade) : null
          // If this exact window is being baked right now (user pressed play before
          // the speculative bake finished), WAIT for it instead of rendering the
          // same thing twice in parallel.
          if (preparedKey && preparedContinuousInFlight === preparedKey && preparedContinuousPromise != null) {
            await preparedContinuousPromise.catch(() => undefined)
            if (requestSeq !== playRequestSeq) return
          }
          if (preparedKey && preparedContinuous?.key === preparedKey) {
            blob = preparedContinuous.blob
            durations = preparedContinuous.durations
            preparedContinuous = null
            objectUrl = URL.createObjectURL(blob)
          } else {
            // Camino sin pre-horneado (play directo, o la ventana preparada no sirve).
            // También mide: es la única muestra disponible cuando el usuario entra por acá.
            const renderStartedAt = Date.now()
            const rendered = await renderContinuousBlob(streamQueue, crossfade, startOffset)
            recordBakeRate(rendered.totalDuration, Date.now() - renderStartedAt)
            objectUrl = rendered.objectUrl
            blob = rendered.blob
            durations = rendered.durations
          }
          if (requestSeq !== playRequestSeq) {
            URL.revokeObjectURL(objectUrl)
            return
          }
          continuousBlob = blob
          // Rebuild the mapping timeline from the REAL rendered durations so the
          // on-screen track/progress stays in sync with the baked audio.
          continuousPlayback = buildContinuousTimeline(q, idx, crossfade, startOffset, streamQueue.length, durations)
          continuousSeekTargetSec = null
          const passiveEngine: 'A' | 'B' = activeEngine === 'A' ? 'B' : 'A'
          const passive = passiveEngine === 'A' ? audioA : audioB
          passive.pause()
          if (passiveEngine === 'A' && activeObjectUrlA) {
            URL.revokeObjectURL(activeObjectUrlA)
            activeObjectUrlA = null
          }
          if (passiveEngine === 'B' && activeObjectUrlB) {
            URL.revokeObjectURL(activeObjectUrlB)
            activeObjectUrlB = null
          }
          passive.removeAttribute('src')
          // assignObjectUrlSource revokes the previous active blob and tracks the new
          // one so it is freed on the next assignment (prevents WAV blob leaks).
          assignObjectUrlSource(activeEngine, objectUrl)
          active.load()
          active.currentTime = 0
          if (autoPlay) {
            await active.play()
            if (requestSeq !== playRequestSeq) return
            set({ isPlaying: true, isBuffering: false })
            setMediaSessionPlaybackState(true)
            refreshMediaSessionTransportControls()
            scheduleMediaSessionTransportRefresh()
          } else {
            // Re-baked while paused (e.g. reorder during pause): keep it paused at the
            // current position; it resumes in the new order when the user plays.
            try { active.pause() } catch {}
            iosPausedAtSec = Number.isFinite(active.currentTime) ? active.currentTime : 0
            if (requestSeq !== playRequestSeq) return
            set({ isPlaying: false, isBuffering: false })
            setMediaSessionPlaybackState(false)
          }
          // Pre-render the NEXT window now (while still in foreground if possible)
          // so the boundary transition is a pure swap that survives lockscreen.
          prerenderNextContinuousWindow(q)
        } catch {
          if (requestSeq !== playRequestSeq) return
          continuousSeekTargetSec = null
          continuousPlayback = null
          continuousBlob = null
          resetContinuousNextRender()
          get().play(resolvedTrack, q)
        }
      })()
    },

    // Apply a new order to the queue currently playing (e.g. after drag&drop reorder
    // of the same collection). Updates queue/index, and — since the crossfade order is
    // baked into the continuous blob — re-bakes it from the current position so the
    // upcoming crossfades follow the new order.
    syncQueueOrder: (orderedTracks) => {
      const state = get()
      const current = state.currentTrack
      if (!current || !Array.isArray(orderedTracks) || !orderedTracks.length) return

      // Only act when the reordered list is the SAME set of tracks that's playing,
      // so reordering a different collection never disturbs playback.
      const currentKeys = new Set(state.queue.map(getTrackIdentity))
      if (currentKeys.size !== orderedTracks.length) return
      for (const track of orderedTracks) {
        if (!currentKeys.has(getTrackIdentity(track))) return
      }

      const q = orderedTracks.map((item) => withStoredTrackBpm(item))
      const newIndex = q.findIndex((item) => getTrackIdentity(item) === getTrackIdentity(current))
      if (newIndex < 0) return

      set({ queue: q, queueIndex: newIndex })

      // Re-bake the continuous blob from the current track at its current position so
      // the next crossfade respects the new order — whether playing or paused (paused
      // re-bakes without resuming). Plain playback just uses the queue on next().
      if (continuousPlayback && state.crossfadeSec > 0) {
        get().playContinuous(current, q, state.crossfadeSec, state.progress || 0, state.isPlaying)
      }
    },

    // Like syncQueueOrder, but tolerates a DIFFERENT-sized list: a track added to
    // (or removed from) the collection that's currently playing. Re-bakes the
    // continuous timeline from the current track at its current position so a newly
    // added song flows into the crossfade and plays next — no page refresh needed.
    syncQueueTracks: (tracks) => {
      const state = get()
      const current = state.currentTrack
      if (!current || !Array.isArray(tracks) || !tracks.length) return

      const newKeys = new Set(tracks.map(getTrackIdentity))
      // The current track must still be present, otherwise it's not this collection.
      if (!newKeys.has(getTrackIdentity(current))) return

      // Only act when `tracks` is the SAME collection that's playing — a superset
      // (append), subset (removal) or reordering of the current queue. This prevents
      // a change to a different collection from disturbing playback.
      const queueKeys = new Set(state.queue.map(getTrackIdentity))
      const currentSubsetOfNew = state.queue.every((t) => newKeys.has(getTrackIdentity(t)))
      const newSubsetOfCurrent = tracks.every((t) => queueKeys.has(getTrackIdentity(t)))
      if (!currentSubsetOfNew && !newSubsetOfCurrent) return

      // No-op if nothing actually changed (same length + same order).
      if (
        tracks.length === state.queue.length &&
        tracks.every((t, i) => getTrackIdentity(t) === getTrackIdentity(state.queue[i]))
      ) return

      const q = tracks.map((item) => withStoredTrackBpm(item))
      const newIndex = q.findIndex((item) => getTrackIdentity(item) === getTrackIdentity(current))
      if (newIndex < 0) return

      set({ queue: q, queueIndex: newIndex })

      if (continuousPlayback && state.crossfadeSec > 0) {
        get().playContinuous(current, q, state.crossfadeSec, state.progress || 0, state.isPlaying)
      }
    },

    play: (track, newQueue) => {
      if (track?.canPlay === false) return
      clearContinuousSeekTimer()
      continuousSeekTargetSec = null
      continuousPlayback = null
      continuousBlob = null
      resetContinuousNextRender()
      ensurePlaybackAudioSession()
      const resolvedTrack = withStoredTrackBpm(track)

      // DEFINITIVE iOS background guard.
      // Diagnosed on-device: while the screen is locked, any code path that calls
      // play() again for the track that is ALREADY loaded reassigns the element's
      // src, which empties it (emptied→waiting→stalled) and silences a resume that
      // otherwise works perfectly. iOS will not refetch the stream until foreground,
      // so the element never recovers. While hidden, never tear down the loaded
      // track — just update queue bookkeeping and resume the existing element.
      const isHidden = typeof document !== 'undefined' && document.hidden
      const sameAsActive = getTrackIdentity(get().currentTrack) === getTrackIdentity(resolvedTrack)
      if (isHidden && sameAsActive) {
        if (newQueue) {
          const q = newQueue.map((item) => withStoredTrackBpm(item))
          const idx = q.findIndex((t) => getTrackIdentity(t) === getTrackIdentity(resolvedTrack))
          set({ queue: q, queueIndex: idx < 0 ? get().queueIndex : idx })
        }
        const active = getActive()
        ensureEngineAudible(activeEngine)
        if (active.paused) {
          active.play()
            .then(() => {
              set({ isPlaying: true, isBuffering: false })
              setMediaSessionPlaybackState(true)
            })
            .catch(() => {})
        }
        return
      }

      endAdvanceInFlight = false
      stopMix()
      forceIOSSingleAudioElement()
      nextPrepareKey = null
      nextPreparePromise = null
      const state = get()
      const requestSeq = ++playRequestSeq
      if (getTrackIdentity(state.currentTrack) === getTrackIdentity(resolvedTrack) && !newQueue) {
        const active = getActive()
        ensureEngineAudible(activeEngine)
        active.currentTime = 0
        set({ progress: 0, isBuffering: true })
        active.play()
          .then(() => {
            set({ isPlaying: true })
            setMediaSessionPlaybackState(true)
          })
          .catch((error) => {
            console.error('[player] replay failed', error)
            set({ isPlaying: false, isBuffering: false })
            setMediaSessionPlaybackState(false)
          })
        return
      }
      const q = (newQueue ?? (state.queue.length ? state.queue : [resolvedTrack])).map((item) => withStoredTrackBpm(item))
      const targetIdentity = getTrackIdentity(resolvedTrack)
      const idx = q.findIndex(t => getTrackIdentity(t) === targetIdentity)
      const parsedDuration = parseDuration(resolvedTrack.durationRaw)
      const clipStart = getClipStartSec(resolvedTrack)
      const clipEnd = getClipEndSec(resolvedTrack)
      const effectiveDuration = Math.max(0, (clipEnd ?? parsedDuration) - clipStart) || parsedDuration
      
      set({ queue: q, queueIndex: idx < 0 ? 0 : idx, currentTrack: resolvedTrack, progress: 0, duration: effectiveDuration, isBuffering: true })
      set({ activeEngine })
      setNowPlayingMetadata(resolvedTrack)

      const active = getActive()
      if (!primeBackgroundFadeInForTrack(resolvedTrack)) ensureEngineAudible(activeEngine)
      // iOS standalone (Add to Home Screen) is stricter: keep play inside user-gesture path.
      if (isIOSStandaloneMode()) {
        const finishSuccess = () => {
          if (requestSeq !== playRequestSeq) return
          set({ isPlaying: true, isBuffering: false })
          setMediaSessionPlaybackState(true)
          refreshMediaSessionTransportControls()
          scheduleMediaSessionTransportRefresh()
          triggerPrefetch(get())
          prefetchAdjacentForIOS(get())
          void cacheTrackInBackground(resolvedTrack).catch(() => {})
        }
        const finishError = () => {
          if (requestSeq === playRequestSeq) {
            set({ isPlaying: false, isBuffering: false })
            setMediaSessionPlaybackState(false)
          }
        }

        try {
          const tryPlayWithPreparedSource = async () => {
            applyClipStartReliably(active, resolvedTrack)
            if (!primeBackgroundFadeInForTrack(resolvedTrack)) ensureEngineAudible(activeEngine)
            active.load()
            try {
              active.currentTime = clipStart
            } catch {}
            await active.play()
            await waitForAudibleStart(active, 4200)
          }

          ;(async () => {
            // 1) Prefer already-downloaded local blob first (offline-safe).
            try {
              const cachedObjectUrl = await getCachedTrackObjectUrl(resolvedTrack)
              if (cachedObjectUrl) {
                if (requestSeq !== playRequestSeq) {
                  if (cachedObjectUrl.startsWith('blob:')) URL.revokeObjectURL(cachedObjectUrl)
                  return
                }
                assignObjectUrlSource(activeEngine, cachedObjectUrl)
                await tryPlayWithPreparedSource()
                finishSuccess()
                return
              }
            } catch {}

            // 2) Fallback to direct stream.
            try {
              assignDirectStreamSource(activeEngine, resolvedTrack)
              await tryPlayWithPreparedSource()
              finishSuccess()
              return
            } catch {}

            // 3) Only protected mixer render streams use auth/blob network fallback.
            // For normal stream playback we avoid waiting for full blob download.
            if (!isProtectedMixerRenderSource(getTrackStreamUrl(resolvedTrack))) {
              finishError()
              return
            }

            try {
              const objectUrl = await fetchTrackObjectUrlForPlayback(resolvedTrack)
              if (requestSeq !== playRequestSeq) {
                if (objectUrl.startsWith('blob:')) URL.revokeObjectURL(objectUrl)
                return
              }
              assignObjectUrlSource(activeEngine, objectUrl)
              await tryPlayWithPreparedSource()
              finishSuccess()
            } catch (fallbackError) {
              console.error('[player] iOS standalone protected blob fallback failed', fallbackError)
              finishError()
            }
          })().catch((error) => {
            console.error('[player] iOS standalone playback flow failed', error)
            finishError()
          })
        } catch (error) {
          console.error('[player] iOS standalone setup failed', error)
          finishError()
        }
        return
      }

      const ensureGraphPromise = ENABLE_WEB_AUDIO_CROSSFADE
        ? ensureAudioGraphResumed().catch(() => {})
        : Promise.resolve()

      void ensureGraphPromise
        .then(() => assignAudioSource(activeEngine, resolvedTrack))
        .then(() => {
          if (requestSeq !== playRequestSeq) return
          applyClipStartReliably(active, resolvedTrack)
          if (!primeBackgroundFadeInForTrack(resolvedTrack)) ensureEngineAudible(activeEngine)
          try {
            active.currentTime = clipStart
          } catch {}
          return active.play()
        })
        .then(() => {
          if (requestSeq !== playRequestSeq) return
          set({ isPlaying: true })
          setMediaSessionPlaybackState(true)
          refreshMediaSessionTransportControls()
          scheduleMediaSessionTransportRefresh()
          triggerPrefetch(get()) // Prefetch next track right away
          prefetchAdjacentForIOS(get())
        })
        .catch((error) => {
          if (requestSeq !== playRequestSeq) return
          if (isAbortPlaybackError(error)) {
            set({ isBuffering: false })
            return
          }
          console.error('[player] play failed', error)
          const msg = String(error?.message || '')
          if (isApiStreamSource(active.src) && (msg.includes('TRACK_BLOCKED_TEMPORARILY') || msg.includes('supported source'))) {
            markTrackTemporarilyBlocked(resolvedTrack)
          }
          const canFallbackToDirectStream =
            requestSeq === playRequestSeq &&
            isBlobSource(active.src) &&
            !resolvedTrack.url.startsWith('blob:') &&
            !resolvedTrack.url.startsWith('data:')

          if (!canFallbackToDirectStream) {
            set({ isPlaying: false, isBuffering: false })
            setMediaSessionPlaybackState(false)
            return
          }

          assignDirectStreamSource(activeEngine, resolvedTrack)
          applyClipStartReliably(active, resolvedTrack)
          if (!primeBackgroundFadeInForTrack(resolvedTrack)) ensureEngineAudible(activeEngine)
          try {
            active.currentTime = clipStart
          } catch {}
          active.play()
            .then(() => {
              if (requestSeq !== playRequestSeq) return
              set({ isPlaying: true, isBuffering: false })
              setMediaSessionPlaybackState(true)
              refreshMediaSessionTransportControls()
              scheduleMediaSessionTransportRefresh()
              triggerPrefetch(get())
              prefetchAdjacentForIOS(get())
            })
            .catch((fallbackError) => {
              console.error('[player] direct stream fallback failed', fallbackError)
              if (requestSeq === playRequestSeq) {
                set({ isPlaying: false, isBuffering: false })
                setMediaSessionPlaybackState(false)
              }
            })
        })
    },

    togglePlay: () => {
      const { currentTrack } = get()
      if (!currentTrack) return

      ensurePlaybackAudioSession()
      forceIOSSingleAudioElement()
      const active = getActive()
      ensureEngineAudible(activeEngine)

      if (active.paused) {
        stopMix()
        set({ isBuffering: true })
        const ensureGraphPromise = ENABLE_WEB_AUDIO_CROSSFADE
          ? ensureAudioGraphResumed().catch(() => {})
          : Promise.resolve()

        ensureGraphPromise.then(async () => {
          if (isIOSDevice()) return playIOSActiveAudio()
          ensureEngineAudible(activeEngine)
          return active.play()
        })
          .then(() => {
            set({ isPlaying: true })
            setMediaSessionPlaybackState(true)
            refreshMediaSessionTransportControls()
            scheduleMediaSessionTransportRefresh()
          })
          .catch((error) => {
            console.error('[player] resume failed', error)
            set({ isPlaying: false, isBuffering: false })
            setMediaSessionPlaybackState(false)
          })
      } else {
        stopMix()
        if (isIOSDevice()) {
          markIOSPauseRequested(active)
          active.pause()
        } else {
          audioA.pause()
          audioB.pause()
          active.pause()
        }
        set({ isPlaying: false, isBuffering: false })
        setMediaSessionPlaybackState(false)
      }
    },

    seek: (time) => {
      stopMix()
      const active = getActive()
      const state = get()
      if (continuousPlayback && state.currentTrack && state.queue.length > 1 && state.crossfadeSec > 0) {
        const duration = state.duration || getTrackDurationForTimeline(state.currentTrack)
        const target = Math.max(0, Math.min(Number(time || 0), Math.max(0, duration - 0.05)))
        continuousSeekTargetSec = target
        try {
          active.pause()
        } catch {}
        set({ progress: target, isBuffering: true })
        suppressCrossfadeUntil = Date.now() + 3000
        if (continuousSeekTimer) {
          clearTimeout(continuousSeekTimer)
          continuousSeekTimer = null
        }
        const track = state.currentTrack
        const queue = state.queue
        const crossfade = state.crossfadeSec
        continuousSeekTimer = setTimeout(() => {
          continuousSeekTimer = null
          get().playContinuous(track, queue, crossfade, target)
        }, 220)
        return
      }
      const baseStart = getClipStartSec(get().currentTrack)
      active.currentTime = baseStart + Math.max(0, time)
      set({ progress: Math.max(0, time) })
      // Prevent immediate near-end crossfade after manual seek to avoid silent handoff.
      suppressCrossfadeUntil = Date.now() + 3000
    },

    next: () => {
      endAdvanceInFlight = false
      clearContinuousSeekTimer()
      continuousSeekTargetSec = null
      stopMix()
      const { queue, queueIndex, play, playContinuous, crossfadeSec } = get()
      if (!queue.length) return
      if (queue.length === 1) {
        const active = getActive()
        active.pause()
        try {
          active.currentTime = getClipStartSec(get().currentTrack)
        } catch {}
        set({ isPlaying: false, isBuffering: false, progress: 0 })
        setMediaSessionPlaybackState(false)
        setMediaSessionPositionState(0, get().duration || 0, active.playbackRate || 1)
        return
      }
      const next = (queueIndex + 1) % queue.length
      set({ queueIndex: next })
      // Always retry continuous/crossfade mode when the user has it enabled — not
      // only when `continuousPlayback` is already truthy. A transient render
      // failure (network hiccup, decode error) falls back to plain play() and
      // nulls continuousPlayback; gating on it here would leave crossfade
      // permanently disabled for the rest of the queue instead of self-healing
      // on the next track boundary.
      if (crossfadeSec > 0) {
        playContinuous(queue[next], queue, crossfadeSec)
        return
      }
      play(queue[next], queue)
    },

    prev: () => {
      endAdvanceInFlight = false
      clearContinuousSeekTimer()
      continuousSeekTargetSec = null
      stopMix()
      const { queue, queueIndex, play, playContinuous, crossfadeSec } = get()
      if (!queue.length) return
      const currentProgress = get().progress || 0
      const target = currentProgress > 3 ? queueIndex : (queueIndex - 1 + queue.length) % queue.length
      set({ queueIndex: target })
      if (continuousPlayback && crossfadeSec > 0) {
        playContinuous(queue[target], queue, crossfadeSec)
        return
      }
      play(queue[target], queue)
    },

    stopAndClose: () => {
      endAdvanceInFlight = false
      clearContinuousSeekTimer()
      continuousSeekTargetSec = null
      stopMix()
      stopSilentKeeper()
      continuousPlayback = null
      continuousBlob = null
      preparedContinuous = null
      resetContinuousNextRender()
      nextPrepareKey = null
      nextPreparePromise = null
      playRequestSeq += 1
      audioA.pause()
      audioB.pause()
      audioA.currentTime = 0
      audioB.currentTime = 0
      audioA.src = ''
      audioB.src = ''
      if (activeObjectUrlA) {
        URL.revokeObjectURL(activeObjectUrlA)
        activeObjectUrlA = null
      }
      if (activeObjectUrlB) {
        URL.revokeObjectURL(activeObjectUrlB)
        activeObjectUrlB = null
      }
      set({
        currentTrack: null,
        queue: [],
        queueIndex: 0,
        isPlaying: false,
        isBuffering: false,
        progress: 0,
        duration: 0,
        isExpanded: false,
      })
      setMediaSessionPlaybackState(false)
    },

    setTrackBpm: (track, bpm) => {
      const normalized = getEffectiveTrackBpm({ bpm })
      setStoredTrackBpm(track, normalized)
      patchTrackBpmInState(track, normalized)
    },

    updateCurrentClipBounds: (trackId, clipStartSec, clipEndSec) => {
      const state = get()
      const active = getActive()
      if (!state.currentTrack || state.currentTrack.id !== trackId) return
      const nextStart = Math.max(0, Number(clipStartSec || 0))
      const nextEnd = Number.isFinite(clipEndSec as number) ? Math.max(nextStart, Number(clipEndSec)) : null
      set((prev) => ({
        currentTrack: prev.currentTrack
          ? { ...prev.currentTrack, clipStartSec: nextStart, clipEndSec: nextEnd }
          : prev.currentTrack,
        duration: Math.max(0, (nextEnd ?? parseDuration(prev.currentTrack?.durationRaw)) - nextStart),
      }))
      if (active.currentTime < nextStart) {
        active.currentTime = nextStart
      } else if (nextEnd !== null && active.currentTime > nextEnd) {
        active.currentTime = nextEnd
      }
      set({ progress: Math.max(0, active.currentTime - nextStart) })
    },
  }
})
