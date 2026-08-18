import { create } from 'zustand'
import type { Track } from './libraryStore'
import {
  cacheTrackInBackground,
  fetchTrackObjectUrlForPlayback,
  getCachedTrackObjectUrl,
  getTrackStreamUrl,
  isTrackTemporarilyBlocked,
  markTrackTemporarilyBlocked,
  withStreamAuth,
} from '../audioCache'
import { getApiUrl } from '../config'
import { useAuthStore } from './authStore'
import { getEffectiveTrackBpm, setStoredTrackBpm, withStoredTrackBpm } from '../utils/bpmStore'
import { plog } from '../playerDiagnostics'
import { markSentinelTrack } from '../crashSentinel'
import { CrossfadeEngine } from '../audio/crossfadeEngine'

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
// Cuánto puede discrepar `durationRaw` de la duración real del elemento antes de dejar de
// creerle. `durationRaw` tiene resolución de segundo, así que 2 s absorbe el redondeo normal
// y solo corrige los desajustes que de verdad rompen el borde del crossfade.
const DURATION_TRUST_TOLERANCE_SEC = 2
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

/** ¿Este elemento reproduce desde un blob local (IndexedDB/caché) y no desde la red?
 *
 *  Importa para decidir si su `duration` es de fiar: un blob está entero en disco, así que
 *  la medida es definitiva; un stream la reporta parcial mientras descarga. */
const isLocalBlobSource = (audio: HTMLAudioElement | null | undefined): boolean => {
  const src = audio?.currentSrc || audio?.src || ''
  return src.startsWith('blob:')
}

const getTrackPlayableDurationSec = (track?: Track | null, fallbackDurationSec = 0): number => {
  if (!track) return 0
  const clipStart = getClipStartSec(track)
  const clipEnd = getClipEndSec(track)
  const parsed = parseDuration(track.durationRaw)
  const end = clipEnd ?? (parsed > 0 ? parsed : fallbackDurationSec)
  return Math.max(0, end - clipStart)
}

// Exportada para test: es lógica pura y gobierna cuándo entra el crossfade. Una regresión
// aquí no rompe nada visible en `tsc` pero deja el cruce sin disparar.
export const getTrackEffectiveEndSec = (
  track: Track | null | undefined,
  audioDurationSec: number | null,
  stateDurationSec = 0,
  // Si la fuente es un blob local ya descargado. Solo entonces `audio.duration` es
  // definitiva y puede corregir al catálogo; un stream de red la reporta parcial mientras
  // descarga. Por defecto `false`: no confiar es lo seguro, y quien sabe que la fuente es
  // local lo dice explícitamente.
  isLocalSource = false,
): number | null => {
  if (!track) return audioDurationSec
  const clipEnd = getClipEndSec(track)
  if (clipEnd !== null) return clipEnd

  const parsed = parseDuration(track.durationRaw)
  if (parsed > 0) {
    // La duración REAL del elemento gana cuando contradice al catálogo por un margen amplio.
    //
    // `durationRaw` viene del catálogo (fiable) o, en las pistas subidas por el usuario, de
    // `readAudioDurationRaw` — que lee `audio.duration` con `preload="metadata"`. En un MP3
    // de bitrate variable o sin cabecera Xing ese valor es una ESTIMACIÓN del navegador, no
    // el dato real.
    //
    // Visto en device (orden YouTube → local → YouTube): la pista local decía durar más de
    // lo que duraba y el elemento se acababa a los 94.16 s — el mismo valor exacto en dos
    // reproducciones distintas, así que no era una interrupción sino el final real:
    //   el:pause {"B", currentTime:94.16}
    //   el:ended {"B", currentTime:94.16}   ← 2 ms después
    // El crossfade se programaba hacia un final que nunca llegaba y la pista moría en seco.
    //
    // PERO solo cuando la medida es MÁS CORTA y sigue siendo creíble.
    //
    // La primera versión usaba `Math.abs(...) > 2` y ROMPIÓ el crossfade: los streams de
    // `/api/stream` reportan duración inestable —está documentado en
    // `getValidatedDurationSec`, que descarta la medida si se desvía más de ±35%— y con una
    // medida inflada `effectiveEnd` se iba lejísimos. `remaining` nunca bajaba del umbral del
    // cruce y **el crossfade dejaba de entrar** (reportado en device: "ni siquiera entra el
    // crossfade cuando la próxima es una local").
    //
    // El caso a corregir es asimétrico: una pista que se ACABA ANTES de lo que dice el
    // catálogo. Si la medida es más LARGA, el catálogo manda — una medida inflada solo puede
    // venir de metadata basura. Y se exige que no sea absurdamente corta.
    //
    // El piso es 0.45 y no el 0.55 de `getValidatedDurationSec` porque el caso real del device
    // queda justo debajo de ese umbral: `durationRaw` 3:00 (180 s) contra 94.16 s medidos =
    // ratio 0.52. Con 0.55 el arreglo no habría corregido nada.
    // SOLO PARA FUENTES LOCALES. Un stream de red no tiene una duración fiable hasta que
    // termina de descargar: `/api/stream` la reporta parcial e inestable mientras llega el
    // audio (ya documentado en `getValidatedDurationSec`, que descarta desvíos de ±35%).
    //
    // Aplicarlo a streams rompía las playlists de solo YouTube: la pista ENTRANTE arranca a
    // mitad del cruce, y en ese instante su `audio.duration` es una medida parcial —más
    // corta que el catálogo pero por encima del 45%, así que pasaba los dos guards. Se
    // tomaba como final real y la canción se daba por terminada a los pocos segundos: se
    // oían justo los segundos del crossfade y cortaba en seco.
    //
    // El caso que esta corrección existe para arreglar es el de un MP3 subido por el usuario
    // (bitrate variable, sin cabecera Xing) donde `readAudioDurationRaw` estima mal. Ahí la
    // fuente es un blob local, ya está entera en disco y su `duration` sí es definitiva.
    if (
      isLocalSource &&
      audioDurationSec !== null &&
      Number.isFinite(audioDurationSec) &&
      audioDurationSec > 0
    ) {
      const shorterThanCatalog = parsed - audioDurationSec > DURATION_TRUST_TOLERANCE_SEC
      const plausible = audioDurationSec / parsed >= 0.45
      if (shorterThanCatalog && plausible) {
        return audioDurationSec
      }
    }
    return parsed
  }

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
// En iOS `element.volume` es de SOLO LECTURA: se asigna sin error pero no tiene efecto (el
// volumen lo manda el botón físico). Fuera de iOS sí funciona, y es la vía de respaldo
// cuando no hay grafo de WebAudio.
//
// Función y no constante: evaluarlo al cargar el módulo lo dejaría fijado antes de que
// `navigator.userAgent` esté disponible en algunos arranques de la PWA.
const canElementVolumeFade = () => !isIOSDevice()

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

// Libera un object URL SOLO si ningún elemento lo sigue usando.
//
// Regla única para las tres funciones de asignación. Comparar contra el URL entrante no
// basta: `URL.createObjectURL` devuelve un valor NUEVO en cada llamada aunque el blob sea el
// mismo, así que "el entrante es distinto del anterior" es siempre cierto y no dice nada
// sobre si el anterior está libre.
//
// Lo único que decide es el `src` REAL de los dos elementos. Se mira también `currentSrc`
// porque el navegador lo resuelve por separado: un elemento puede tener `src` reasignado y
// seguir leyendo del `currentSrc` anterior mientras termina de cambiar de fuente.
//
// Revocar un URL en uso no falla al instante: el elemento sigue con lo que tiene bufferizado
// y se corta al necesitar leer más — el corte en seco reportado en device.
//
// NOTA sobre cobertura: lo que de verdad arregla el bug es el ORDEN (asignar el `src` nuevo
// antes de revocar el viejo), y eso sí está cubierto — al invertirlo, dos tests fallan. La
// comprobación de "sigue en uso" de aquí abajo es defensa en profundidad para casos que los
// tests no alcanzan a montar (los dos motores compartiendo object URL); quitarla no hace
// fallar la suite. Se conserva porque el coste es una comparación de strings y el fallo que
// previene es silencioso y tardío.
const revokeObjectUrlIfUnused = (objectUrl: string | null, incomingSrc?: string) => {
  if (!objectUrl) return
  if (incomingSrc && objectUrl === incomingSrc) return
  if (
    objectUrl === audioA.src ||
    objectUrl === audioB.src ||
    objectUrl === audioA.currentSrc ||
    objectUrl === audioB.currentSrc
  ) {
    plog('blob:revoke-skipped-in-use', { objectUrl: objectUrl.slice(0, 40) })
    return
  }
  URL.revokeObjectURL(objectUrl)
}

const assignAudioSource = async (engine: 'A' | 'B', track: Track) => {
  const audio = engine === 'A' ? audioA : audioB
  // El object URL anterior NO se revoca todavía: se anota y se libera AL FINAL, después de
  // que el elemento ya tenga el `src` nuevo asignado.
  //
  // Antes se revocaba aquí arriba, y eso cortaba la música a los 15-30 s con esta secuencia
  // (reportada en device: YouTube → local → YouTube):
  //
  //   1. A = YouTube  → stream directo, `activeObjectUrlA = null`, nada que revocar
  //   2. B = local    → blob de IndexedDB, `activeObjectUrlB` poblado
  //   3. A = YouTube  → se revocaba el URL de A MIENTRAS el elemento seguía usándolo
  //
  // Entre la revocación y el `audio.src = …` de abajo hay un `await` (la lectura de
  // IndexedDB/Cache API), así que el elemento se quedaba con una referencia muerta durante
  // toda esa ventana. `URL.revokeObjectURL` no invalida lo ya bufferizado: la pista seguía
  // sonando con lo que tenía en memoria y se cortaba EN SECO al necesitar leer más del blob
  // — de ahí que entrara bien al crossfade y muriera 15-20 s después.
  //
  // Una pista LOCAL es lo que lo desencadena: fuerza la ruta de blob. Dos pistas de YouTube
  // seguidas van por stream y no dejan object URL que revocar, por eso el fallo solo
  // aparecía con un archivo subido en medio.
  const previousObjectUrl = engine === 'A' ? activeObjectUrlA : activeObjectUrlB

  if (engine === 'A') srcAssignedAtMsA = Date.now()
  else srcAssignedAtMsB = Date.now()
  // Se anota QUÉ pista queda cargada en este motor, para poder descartar eventos tardíos
  // (`ended`) que pertenezcan a una pista que ya salió.
  if (engine === 'A') loadedTrackIdentityA = getTrackIdentity(track)
  else loadedTrackIdentityB = getTrackIdentity(track)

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
    // ...PERO solo si no hay nada descargado. Si la pista YA está en caché/offline, el
    // blob gana siempre: es local, no depende de la red y iOS no lo suspende.
    //
    // Descartarlo aquí era un autogol en el caso más importante: con la pantalla
    // bloqueada, un `src` de red se queda en `readyState: 1` (iOS emite `suspend` sobre
    // elementos pausados) y el cruce llega sin datos — con la canción entera en disco.
    //
    // La preocupación original ("swapping to FRESH blob URLs") era sobre DESCARGAR un
    // blob nuevo en el borde, cosa que no pasa acá: esto es una lectura local de
    // IndexedDB/Cache API, sin red. Si no hay nada cacheado se sigue al stream directo,
    // que es el comportamiento que este guard quería preservar.
    try {
      cachedObjectUrl = await getCachedTrackObjectUrl(track)
    } catch {
      cachedObjectUrl = null
    }
    if (cachedObjectUrl) {
      plog('src:cached-in-background', { engine })
    }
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

  // Una pista LOCAL (`local://<id>`, subida por el usuario) solo es reproducible a través de
  // su blob en IndexedDB. `getTrackStreamUrl` devuelve el `local://…` tal cual cuando no
  // reconoce el esquema, y ningún navegador sabe qué hacer con él: asignarlo produciría
  // `MEDIA_ERR_SRC_NOT_SUPPORTED` y un corte en seco.
  //
  // Hoy no suele pasar porque `getOfflineTrackBlob` busca por clave de pista, no por URL, y
  // encuentra el blob. Pero el propio código admite que iOS puede recrear los ids entre
  // sesiones, y en ese caso caeríamos aquí. Mejor fallar con un error explícito —que los
  // llamadores ya manejan— que asignar una fuente imposible y descubrirlo al reproducir.
  if (!cachedObjectUrl && streamUrl.startsWith('local://')) {
    plog('src:local-blob-missing', { engine, url: track.url })
    throw new Error('LOCAL_TRACK_BLOB_MISSING')
  }

  // `withStreamAuth` solo actúa sobre las URLs que exigen credencial —dj-sold y pistas
  // subidas—, donde pide un token acotado a esa pista. Un object URL de IndexedDB no lleva
  // token: ya está resuelto y no vuelve a la red, así que el `||` evita la llamada cuando
  // la pista sale de la caché local.
  const finalSrc = cachedObjectUrl || (await withStreamAuth(streamUrl))
  // ANTES del `src`: la política CORS se evalúa al cargar el recurso, así que cambiarla
  // después no tendría efecto sobre esta pista.
  applyCrossOriginForSource(audio, finalSrc)
  audio.src = finalSrc

  if (engine === 'A') activeObjectUrlA = cachedObjectUrl
  else activeObjectUrlB = cachedObjectUrl

  // AHORA sí se libera el anterior, pero SOLO si ningún elemento lo sigue usando.
  //
  // La comprobación se hace contra el `src` REAL de los dos elementos, no contra `finalSrc`.
  // Comparar con `finalSrc` no bastaba: `URL.createObjectURL` devuelve un URL NUEVO en cada
  // llamada aunque el blob sea el mismo, así que `previousObjectUrl !== finalSrc` era
  // siempre cierto y la revocación se ejecutaba igual.
  //
  // El caso real (reportado en device, orden YouTube → local → YouTube):
  //   1. La local suena en A con `blob:local-1`
  //   2. Termina el crossfade → `finalizeSwitch` llama a `triggerPrefetch`
  //   3. El prefetch prepara el pasivo, que es el elemento de la local
  //   4. `assignAudioSource` revocaba `blob:local-1` MIENTRAS A seguía apuntando a él
  //
  // Por eso el corte llegaba justo al terminar los segundos del crossfade, y solo con la
  // pista local: es la única que resuelve por blob y deja `activeObjectUrl` poblado.
  revokeObjectUrlIfUnused(previousObjectUrl, finalSrc)

  if (!cachedObjectUrl && !/youtube\.com|youtu\.be/i.test(track.url)) {
    void cacheTrackInBackground(track).catch(() => {})
  }
}

const assignDirectStreamSource = async (engine: 'A' | 'B', track: Track) => {
  const audio = engine === 'A' ? audioA : audioB
  const rawSrc = getTrackStreamUrl(track)

  // Una pista local NO tiene stream directo: su única fuente es el blob de IndexedDB, y
  // `getTrackStreamUrl` devuelve el `local://<id>` tal cual. Asignarlo daría
  // MEDIA_ERR_SRC_NOT_SUPPORTED y un corte en seco.
  //
  // Este camino es un FALLBACK (se usa cuando la ruta de blob falla), así que es justo donde
  // una pista local podía acabar con un src imposible. Lo detectó el test: la guarda que se
  // había puesto en `assignAudioSource` no cubría esta función.
  //
  // Se comprueba ANTES de resolver el token: una pista local no necesita credencial y
  // pedirla sería una llamada de red inútil.
  if (rawSrc.startsWith('local://')) {
    plog('src:local-direct-skipped', { engine, url: track.url })
    return
  }

  // Resuelto ANTES de tocar el estado del motor: `withStreamAuth` puede pedir un token a
  // la red, y dejar ese await entre la marca de tiempo y la asignación del `src` abriría
  // una ventana en la que el watchdog ve un motor marcado como recién asignado pero sin
  // fuente todavía.
  const nextSrc = await withStreamAuth(rawSrc)

  // El object URL anterior se revoca DESPUÉS de asignar el nuevo src, por el mismo motivo
  // que en `assignAudioSource`: revocarlo antes deja al elemento con una referencia muerta
  // y la pista se corta al agotar el búfer, no al instante.
  const previousObjectUrl = engine === 'A' ? activeObjectUrlA : activeObjectUrlB

  if (engine === 'A') srcAssignedAtMsA = Date.now()
  else srcAssignedAtMsB = Date.now()
  if (engine === 'A') loadedTrackIdentityA = getTrackIdentity(track)
  else loadedTrackIdentityB = getTrackIdentity(track)
  applyCrossOriginForSource(audio, nextSrc)
  audio.src = nextSrc

  if (engine === 'A') activeObjectUrlA = null
  else activeObjectUrlB = null

  revokeObjectUrlIfUnused(previousObjectUrl, nextSrc)
}

const assignObjectUrlSource = (engine: 'A' | 'B', objectUrl: string) => {
  const audio = engine === 'A' ? audioA : audioB
  const existingObjectUrl = engine === 'A' ? activeObjectUrlA : activeObjectUrlB
  // Asignar ANTES de revocar, y nunca revocar el que se acaba de poner. Es la misma regla
  // que en `assignAudioSource` / `assignDirectStreamSource`: si el URL entrante resulta ser
  // el mismo que ya estaba (misma pista, mismo blob de IndexedDB), revocarlo dejaría al
  // elemento con una referencia muerta y la pista se cortaría al agotar el búfer.
  applyCrossOriginForSource(audio, objectUrl)
  audio.src = objectUrl
  if (engine === 'A') activeObjectUrlA = objectUrl
  else activeObjectUrlB = objectUrl
  revokeObjectUrlIfUnused(existingObjectUrl, objectUrl)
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
  const hadSrc = !!audio.src
  if (engine === 'A') activeObjectUrlA = null
  else activeObjectUrlB = null

  // El `src` se quita ANTES de revocar: mientras el atributo siga puesto, este elemento
  // contaría como usuario de su propio object URL y `revokeObjectUrlIfUnused` no lo
  // liberaría nunca — una fuga en la función cuyo único propósito es liberar.
  if (hadSrc) audio.removeAttribute('src')

  // Con el `src` ya limpio, el helper solo protege el caso real: que el OTRO elemento
  // comparta el mismo object URL, cosa que pasa cuando ambos motores se prepararon con la
  // misma pista.
  revokeObjectUrlIfUnused(objectUrl)

  if (!hadSrc) return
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

  // El ocioso puede quedar SONANDO sin que haya ningún cruce en marcha: al desbloquear,
  // iOS reanuda por su cuenta cualquier elemento que tuviera sesión de audio, y el
  // pasivo precargado cumple esa condición. En el log del device se veía como
  // `el:playing {"engine":"B","active":false}` justo en el `visibility:false`, y B seguía
  // corriendo 2 minutos después.
  //
  // Eso rompe todos los cruces posteriores: `startMix` prepara sobre el ocioso, y con el
  // ocioso ocupado el ciclo se detiene — a partir de ahí solo hay cambios secos de pista.
  // Si suena sin cruce en curso, se para: es audio fantasma, no reproducción legítima.
  if (!idleAudio.paused) {
    if (isMixing || isCrossfadePending || crossfadeEngine.isTransitioning()) return
    plog('idle:stop-phantom', { engine: idleEngine, currentTime: idleAudio.currentTime })
    try {
      idleAudio.pause()
    } catch {}
    setEngineVolume(idleEngine, 0)
  }

  if (!idleObjectUrl && !idleAudio.src) return

  // NO se libera si el pasivo está PREPARADO para el próximo cruce.
  //
  // Esta función nació para soltar los WAV horneados, que pesaban cientos de MB y había
  // que liberar sí o sí. Ese motor ya no existe: hoy el pasivo lleva la SIGUIENTE canción
  // lista, y borrarla obliga a recargarla en el borde — cosa que iOS bloqueado no permite.
  //
  // En el log del device se veía exactamente eso: `blob:release-idle` en cada vuelta a
  // foreground y, al llegar el borde, `xfade:bg-path {"passiveReadyState":0,"hasSrc":false}`
  // → sin cruce posible. La función que debía ahorrar memoria estaba rompiendo el
  // crossfade.
  //
  // Un elemento con una canción cargada cuesta unos pocos MB (streaming, no PCM), así que
  // conservarlo es intrascendente frente a perder la transición.
  //
  // El umbral es TENER FUENTE, no tener buffer. La primera versión exigía
  // HAVE_FUTURE_DATA (3) y por eso no protegía nada: un pasivo pausado se queda en
  // `readyState: 1` (HAVE_METADATA) y ahí SE QUEDA — iOS emite `suspend` y deja de
  // descargar en cuanto tiene la cabecera, porque el elemento no está sonando. Solo el
  // `play()` del cruce lo empuja a 4. Visto en device:
  //   el:emptied {A} → el:suspend {A, readyState:1} → blob:release-idle {A}
  // La guardia estaba escrita contra un estado que nunca ocurre.
  if ((getStore?.().crossfadeSec ?? 0) > 0 && (idleAudio.src || idleObjectUrl)) {
    plog('idle:keep-prepared', { engine: idleEngine, readyState: idleAudio.readyState })
    // Primer plano es la ÚNICA ventana en que iOS deja bufferear un elemento pausado.
    // Si el pasivo se quedó en metadata, se rellena acá: cuando llegue el borde con la
    // pantalla bloqueada ya no habrá oportunidad de pedir datos.
    if (idleAudio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
      plog('idle:rebuffer', { engine: idleEngine, readyState: idleAudio.readyState })
      try {
        idleAudio.load()
      } catch {}
    }
    return
  }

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
const ensurePlaybackAudioSession = (context?: string) => {
  if (typeof navigator === 'undefined') return
  const audioSession = (navigator as Navigator & { audioSession?: { type?: string } }).audioSession
  if (!audioSession) {
    // DIAGNÓSTICO: si esta API no existe en el iOS del device, TODO el mecanismo de categoría
    // es un no-op y el silencio tras Instagram/WhatsApp tiene otra causa. Se loguea una vez
    // por contexto de foreground para saberlo del próximo log, sin ensuciar cada tick.
    if (context && context !== 'watchdog') {
      plog('audiosession:unavailable', { context })
    }
    return
  }
  try {
    // LA CATEGORÍA DE SESIÓN DE iOS — la causa sospechada del silencio tras una NOTA DE VOZ
    // de WhatsApp. `audioSession.type` es la categoría del sistema. Nosotros la ponemos en
    // `playback` (= "soy música"). Instagram y YouTube también usan `playback`, así que al
    // salir la sesión vuelve limpia y el audio regresa. Pero grabar/reproducir una nota de
    // voz activa `play-and-record`/`ambient`, una categoría que NO enruta por el altavoz de
    // música: aunque el AudioContext quede `running` y el grafo bien conectado, no se oye
    // nada. Reafirmar `playback` al volver debería devolver el enrutado.
    //
    // Se registra el valor PREVIO para confirmarlo en el próximo log del device: si tras una
    // nota de voz aparece aquí `record`/`ambient`, la hipótesis queda probada.
    const previous = audioSession.type
    // DIAGNÓSTICO: en la vuelta a foreground se registra la categoría SIEMPRE (aunque ya sea
    // `playback`), para saber con qué la dejó la otra app. Solo en `visibility-return` para no
    // saturar con los ticks del watchdog.
    if (context === 'visibility-return') {
      plog('audiosession:observed', { context, type: String(previous ?? 'unknown') })
    }
    if (previous !== 'playback') {
      if (context) plog('audiosession:reassert-playback', { context, previous: String(previous ?? 'unknown') })
      audioSession.type = 'playback'
    }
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
  // Antes del early return de mediaSession: el centinela tiene que enterarse del cambio
  // de pista aunque el navegador no exponga mediaSession.
  markSentinelTrack(track?.title ?? null, true)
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
        // Reanudar no es un salto de pista: si hay un cruce sonando, se respeta.
        stopMix({ keepRunningTransition: true })
        ensureEngineAudible(activeEngine)
        if (isIOSDevice()) {
          iosResumeGuardUntilMs = Date.now() + 4500
          await playIOSActiveAudio()
        } else {
          // `playIOSActiveAudio` ya lo reanuda por su cuenta; acá hace falta explícito.
          await resumeAudioContextIfSuspended()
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
      // DIAGNÓSTICO: ¿este `pause` llegó justo tras un cruce? Si sí, el sospechoso es el
      // dispositivo Bluetooth mandando un AVRCP pause al ver la transición de pista. `msSince`
      // pequeño (<1500) con `isPlaying:true` es la firma del corte reportado.
      const msSinceCrossfade = lastCrossfadeFinalizedAtMs ? now - lastCrossfadeFinalizedAtMs : -1
      plog('mediasession:pause', {
        msSinceCrossfade,
        justAfterCrossfade: msSinceCrossfade >= 0 && msSinceCrossfade < 1500,
        wasPlaying: getStore().isPlaying,
        activePaused: active.paused,
        transitioning: isMixing || isCrossfadePending || crossfadeEngine.isTransitioning(),
      })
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
  // Oculta los botones de anterior/siguiente en el reproductor maximizado. Lo activan las
  // reproducciones que NO tienen una cola navegable —hoy, Explorar y XB Music (vista Search),
  // que reproducen una pista suelta con cola de 1—. Cualquier `play()` normal lo resetea a
  // false, así que solo dura mientras suena esa pista.
  hideTrackNav: boolean
  crossfadeSec: number

  setCrossfadeSec: (sec: number) => void
  getCrossfadeSecForScope: (scopeKey?: string | null) => number
  setCrossfadeSecForScope: (scopeKey: string, sec: number) => void
  applyCrossfadeScope: (scopeKey?: string | null) => void
  play: (track: Track, newQueue?: Track[], startOffsetSec?: number, autoPlay?: boolean) => void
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
  setHideTrackNav: (v: boolean) => void
}

// ─── Dual-Audio DJ Engine ────────────────────────────────
const resolvePlayerAudioElement = (id: string) => {
  if (typeof document === 'undefined') return new Audio()
  const existing = document.getElementById(id)
  if (existing instanceof HTMLAudioElement) return existing
  const audio = new Audio()
  audio.id = id
  // Quita la opción "Descargar" del menú nativo del reproductor. Es solo eso: una
  // sugerencia al navegador sobre qué botones dibujar. No protege el audio (el `src`
  // sigue visible en el DOM y la pista se puede pedir igual) y Safari lo ignora. Se pone
  // porque cierra el camino más obvio para un usuario casual, no como control de acceso.
  audio.setAttribute('controlsList', 'nodownload')
  document.body.appendChild(audio)
  return audio
}

// `let` y no `const`: estos elementos se REEMPLAZAN cuando otra app se lleva la sesión de
// audio y el contexto queda mudo (ver `rebuildAudioPipeline`). Los import de otros módulos
// son enlaces vivos de ES modules, así que ven el elemento nuevo sin hacer nada — siempre
// que lo lean en el momento de usarlo y no lo guarden en una variable de módulo.
export let audioA = resolvePlayerAudioElement('xtm-player-audio-a')
export let audioB = resolvePlayerAudioElement('xtm-player-audio-b')

/** Crea un elemento NUEVO para reemplazar a uno capturado por un contexto muerto.
 *
 *  Se le da un id distinto a propósito: `resolvePlayerAudioElement` reutiliza por id, y aquí
 *  lo que hace falta es justo lo contrario — un elemento que NUNCA haya pasado por
 *  `createMediaElementSource`. */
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
let mixStartPromise: Promise<void> | null = null
let isCrossfadePending = false
let mixSessionNonce = 0
/** Cuándo se marcó por última vez el estado del mix como ocupado. Da margen a la preparación
 *  asíncrona de un cruce antes de que el auto-desatasco la confunda con basura. */
let mixStateTouchedAtMs = 0
/** Margen para que una preparación en curso llegue a `isTransitioning()`. Cubre cargar el
 *  pasivo y su `play()`; por encima de esto, el estado ocupado sí es basura de una vuelta
 *  anterior y debe limpiarse. */
const STALE_MIX_STATE_GRACE_MS = 8000
let nextPrepareKey: string | null = null
let nextPreparePromise: Promise<void> | null = null
// Reintentos de buffering del pasivo (ver el watchdog). iOS deja el elemento ocioso en
// `readyState: 1` tras emitir `suspend`, así que se le insiste con espaciado creciente
// (1 s, 2 s, 4 s… tope 30 s) mientras dure la canción. El contador solo fija el espaciado:
// NO es un techo de intentos, porque la duración de la pista es desconocida y el reintento
// tiene que seguir vivo cuando llegue el borde.
let passiveRebufferAttempts = 0
let lastPassiveRebufferAtMs = 0
// Grafo de WebAudio para controlar el volumen.
//
// POR QUÉ SE ACTIVA: en iOS `element.volume` es de SOLO LECTURA (el volumen lo manda el
// botón físico). Se escribe la rampa y no pasa nada, así que en el device se oían las dos
// canciones a la vez a volumen pleno en vez de un cruce. Un `GainNode` sí controla el
// volumen en iOS — es la única vía de tener crossfade real sin volver a hornear el audio.
//
// POR QUÉ ES SEGURO EN RAM: el grafo usa `createMediaElementSource`, que procesa el
// `<audio>` que ya está reproduciendo en streaming. NO decodifica a `AudioBuffer`
// (`decodeAudioData` deja el audio descomprimido: ~10 MB por minuto, que es justo lo que
// causó la pantalla blanca). El consumo no cambia respecto de reproducir normal.
//
// EL RIESGO CONOCIDO: la nota de junio dice que un AudioContext se suspende en background
// y tumba la PWA. Pero ahí quien sostiene la reproducción sigue siendo el elemento
// `<audio>`, no el contexto — el grafo solo le ajusta la ganancia. Si aun así la música
// muere bloqueada, `disableWebAudioGraph()` lo desmonta y se vuelve al comportamiento
// anterior sin recargar.
//
// NO se activa `crossOrigin`: pondría en riesgo el streaming autenticado por cookie
// (pistas de DJ). Si una fuente resulta no ser válida para el grafo, `initAudioGraph`
// falla en su try/catch y `webAudioReady` queda en false: el audio sigue sonando por la
// vía normal.
// Interruptor de emergencia SIN redeploy: si el grafo causa problemas en un dispositivo
// concreto, se apaga desde el propio teléfono con
//   localStorage.setItem('xtm_disable_webaudio','1')
// y al reabrir la app el audio vuelve a la ruta directa (sin fundido, pero sonando).
// Existe porque el grafo introdujo un fallo real en clase —tras una llamada entrante el
// audio quedaba mudo— y no se puede depender de un despliegue para recuperarse.
const isWebAudioDisabledByUser = () => {
  try {
    return typeof window !== 'undefined' && window.localStorage?.getItem('xtm_disable_webaudio') === '1'
  } catch {
    return false
  }
}

/**
 * GRAFO PEREZOSO: crossfade Y Bluetooth, sin sacrificar ninguno.
 *
 * ── El conflicto ──
 * `createMediaElementSource` captura la salida del elemento hacia el `AudioContext` de forma
 * PERMANENTE (un elemento admite una sola llamada en toda su vida, y desconectar el nodo no
 * devuelve el audio a la ruta nativa: lo silencia). En iOS el contexto se queda con el
 * dispositivo que tenía AL CREARSE y no sigue los cambios de salida — por eso conectar
 * Bluetooth/AirPlay después dejaba el audio mal enrutado o mudo.
 *
 * Montar el grafo al arrancar el módulo era lo peor de ambos mundos: se capturaba la salida
 * SIEMPRE, incluso en sesiones sin un solo crossfade, y se fijaba la ruta al altavoz interno
 * antes de que el usuario conectara nada.
 *
 * ── La solución ──
 * El grafo NO se monta al arrancar. Se monta la primera vez que hace falta una rampa real
 * (`ensureAudioGraphForFade`, llamada desde el arranque de un cruce), y solo entonces se
 * captura la salida. Momento clave: un crossfade solo ocurre con reproducción activa y —en
 * iOS— con la app en primer plano, así que para entonces el usuario YA conectó su Bluetooth
 * y el contexto se crea sobre el dispositivo correcto.
 *
 * Consecuencias medidas:
 *   - Sin crossfade configurado (crossfadeSec = 0): nunca se crea el grafo. Ruta nativa pura,
 *     Bluetooth perfecto, y además NO se pone `crossOrigin` → vuelve a funcionar el streaming
 *     autenticado por COOKIE (pistas DJ).
 *   - Con crossfade: el grafo aparece en el primer cruce, sobre la salida ya establecida.
 *   - Un cambio de dispositivo POSTERIOR se detecta y la ruta se recupera con `resume()`
 *     sobre el contexto VIVO (`recoverGraphRouting`) — jamás cerrándolo: un elemento
 *     capturado por `createMediaElementSource` queda mudo de por vida si su contexto muere.
 *
 * Esta constante ya no significa "hay grafo", sino "está PERMITIDO montarlo".
 */
const ENABLE_WEB_AUDIO_CROSSFADE = !isWebAudioDisabledByUser()
let webAudioReady = false
let audioCtx: AudioContext | null = null
let gainNodeA: GainNode | null = null
let gainNodeB: GainNode | null = null
let mediaSourceA: MediaElementAudioSourceNode | null = null
let mediaSourceB: MediaElementAudioSourceNode | null = null
let gainConnectedA = false
let gainConnectedB = false
// Los sources se reconectaron DIRECTO al destino para salvar el audio tras una
// interrupción. Es un viaje de ida: `createMediaElementSource` solo puede crearse una vez
// por elemento, así que los gains ya no están en la ruta y no hay forma de volver a
// meterlos. Sirve para que `initAudioGraph` no se reconstruya sobre nodos re-enrutados y
// declare `webAudioReady = true` con las rampas fuera de la señal — eso sería un crossfade
// silencioso e indetectable.
let graphReroutedDirect = false
// Analizador para MEDIR si de verdad sale señal por el grafo.
//
// Hace falta porque `audioCtx.state === 'running'` NO garantiza que se oiga: cuando otra app
// (Instagram, una nota de voz, un vídeo) se apropia de la sesión de audio, iOS puede devolver
// el contexto en `running` con los `MediaElementSourceNode` desconectados del hardware. El
// contador avanza, el elemento dice que reproduce, y no sale nada — hasta hoy la única cura
// era cerrar la app y reabrirla.
//
// Se cuelga del destino (no reemplaza nada): el análisis es pasivo y no altera la señal.
/** Qué elementos ya pasaron por `createMediaElementSource`. Es irreversible y solo se permite
 *  UNA vez por elemento: intentarlo de nuevo tras reconstruir el grafo lanza
 *  `InvalidStateError` y deja el elemento atado a un contexto muerto, o sea mudo para
 *  siempre. Este registro sobrevive a los rebuilds justamente para impedirlo. */
const mediaElementCaptured: Record<'A' | 'B', boolean> = { A: false, B: false }
let analyserNode: AnalyserNode | null = null
let analyserBuffer: Uint8Array | null = null
let recoveryInFlight = false
let playbackWatchdogTimer: ReturnType<typeof setInterval> | null = null
let watchdogLastTime = -1
let watchdogStalledTicks = 0
// Contador aparte para el stall del ACTIVO VACÍO en background (readyState:0 clavado). Va
// separado de `watchdogStalledTicks` porque ese solo cuenta en foreground (debajo del early
// return de `document.hidden`), y este caso justo ocurre oculto.
let watchdogBgEmptyTicks = 0
let lastBgEmptyRecoverAtMs = 0
// Timestamp of the last audio.src (re)assignment per engine — used by the watchdog to
// give a live YouTube stream time to buffer on startup before treating it as stalled.
// Without this, a slow ffmpeg/yt-dlp warmup gets misread as a stall, the watchdog calls
// active.load() to "recover", and that reload itself cuts off the stream that was still
// buffering (visible as a repeated GET /api/stream right before playback drops).
let srcAssignedAtMsA = 0
let srcAssignedAtMsB = 0
// Qué pista tiene cargada cada elemento. Comparar `src` no sirve para esto: un blob de
// IndexedDB recibe un object URL distinto en cada asignación aunque sea la misma canción, y
// dos pistas de streaming pueden compartir base de URL. La identidad de pista es lo único
// estable, y es lo que permite saber si un evento tardío (`ended`) pertenece a la pista que
// suena o a una que ya salió.
let loadedTrackIdentityA = ''
let loadedTrackIdentityB = ''
const STARTUP_GRACE_MS = 8000
let suppressCrossfadeUntil = 0
// Estado al ocultarse la app: sirve para detectar al volver si la reproducción se congeló
// en background (sospechoso nº1: el grafo de WebAudio suspendido por iOS).
let hiddenAtMs = 0
let wasPlayingWhenHidden = false
let timeWhenHidden = 0
// Marca cuándo el sistema interrumpió el audio (llamada, Siri, alarma). iOS pausa el
// elemento sin que la app lo pida, y tras eso el grafo de WebAudio puede quedar
// conectado pero mudo. Sirve para distinguir "el usuario pausó" de "nos interrumpieron".
let iosAudioInterruptedAtMs = 0
// Freno del log de `xfade:bg-path`: el tick corre cada 250 ms y sin esto un borde
// atascado escribe cientos de líneas idénticas que tapan el resto del diagnóstico.
let lastBgPathLogMs = 0
let mediaSessionRefreshTimer: ReturnType<typeof setTimeout> | null = null
let lastPositionStateSyncAt = 0
let endAdvanceInFlight = false
let iosPausedAtSec: number | null = null
let iosBackgroundResumeKickPending = false
let iosPauseRequestedAtMs = 0
let iosResumeGuardUntilMs = 0
let iosMediaSessionActionLockUntilMs = 0
// DIAGNÓSTICO del corte tras crossfade con ciertos dispositivos Bluetooth: marca cuándo
// terminó el último cruce (`finalizeSwitch`). Si un `pause` llega en los ~1500 ms siguientes,
// el log lo delata como "pausa justo tras el cruce" — la firma de un dispositivo BT que manda
// un comando AVRCP pause al ver la transición de pista.
let lastCrossfadeFinalizedAtMs = 0
let backgroundFadeInTrackKey: string | null = null
let backgroundFadeInSec = 0

audioA.preload = 'auto'
audioB.preload = 'auto'

/**
 * `crossOrigin` se decide POR PISTA, no una vez al arrancar.
 *
 * Tensión real entre dos requisitos:
 *   - El grafo de WebAudio EXIGE `crossOrigin` en fuentes cross-origin. Sin él, el navegador
 *     entrega silencio al `MediaElementSourceNode` por seguridad (el audio se oye por la ruta
 *     nativa, pero cualquier rampa cae en el vacío).
 *   - `anonymous` NO envía cookies. Una fuente que DEPENDA de cookie de sesión dejaría de
 *     cargar si se le pone.
 *
 * EL SILENCIO DE LA PISTA DJ (5ª pista del log): las pistas DJ (`/stream/dj-sold`) se
 * excluían de `crossOrigin` "porque van por cookie". Eso ya NO es cierto y era la causa del
 * silencio. Cuando la URL DJ llega a este punto SIEMPRE ha pasado por `withStreamAuth`, que la
 * convierte en una URL FIRMADA con un token acotado en la query — se autoriza sola, sin cookie
 * (confirmado con backend). Con el grafo montado (cualquier sesión con crossfade) el elemento
 * queda capturado por `createMediaElementSource`, y una fuente cross-origin SIN `crossOrigin`
 * la silencia el navegador por seguridad: contador avanzando, cero sonido. La URL DJ firmada
 * debe llevar `crossOrigin` igual que cualquier otro stream de la API.
 *
 * (Si `withStreamAuth` fallara y devolviera la URL DJ cruda sin firmar, esa pista daría 401 y
 * no sonaría CON o SIN CORS — así que forzar `crossOrigin` no cambia ese caso ya roto. Por eso
 * la antigua exclusión de dj-sold desaparece por completo.)
 *
 * QUÉ SIGUE SIN CORS: solo el render protegido del mixer, que es un caso real distinto.
 *
 * Debe fijarse ANTES de asignar `src`: cambiarlo después no reevalúa la política CORS de un
 * recurso ya cargado.
 */
export const applyCrossOriginForSource = (audio: HTMLAudioElement, src: string) => {
  if (!ENABLE_WEB_AUDIO_CROSSFADE) {
    if (audio.crossOrigin !== null) audio.removeAttribute('crossorigin')
    return
  }
  // Un blob local es same-origin por definición: no necesita CORS y pedirlo no aporta nada.
  const needsCors =
    !src.startsWith('blob:') &&
    !isProtectedMixerRenderSource(src)
  const desired = needsCors ? 'anonymous' : null
  if (audio.crossOrigin === desired) return
  // Reasignar `crossOrigin` invalida el recurso cargado, así que solo se toca cuando cambia.
  if (desired) audio.crossOrigin = desired
  else audio.removeAttribute('crossorigin')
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
// Hay fade audible si el volumen se puede controlar por ALGUNA vía: el grafo de WebAudio, o
// `element.volume` fuera de iOS. Si ninguna sirve, el motor haría rampas que nadie oye — y
// es mejor saberlo que ejecutar un fundido fantasma.
// Con grafo perezoso, `webAudioReady` es false hasta el PRIMER cruce — y exigirlo aquí
// impediría que ese primer cruce llegara a arrancar (y con él, que el grafo se creara).
// Basta con que montarlo esté permitido: `startMix` lo crea y, si fallara, el motor degrada
// solo a corte limpio.
const canRunCrossfade = () =>
  canElementVolumeFade() || webAudioReady || (ENABLE_WEB_AUDIO_CROSSFADE && !graphReroutedDirect)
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

  // NO SE MIGRA UN ELEMENTO QUE ESTÁ SONANDO.
  //
  // Esta función copia el `src` de B a A para dejar un solo elemento vivo en iOS. El
  // problema es que `audioA.src = …` VACÍA el elemento (media load algorithm) y el
  // `currentTime` que se intenta restaurar abajo se pierde, porque la asignación de `src` es
  // asíncrona. Si B estaba reproduciendo, el resultado es un corte en seco y un reinicio
  // desde 0.
  //
  // Visto en device (orden YouTube → local → YouTube), al cerrarse el cruce hacia la
  // siguiente pista:
  //   el:pause  {"B", currentTime:94.16}   ← la local se acaba antes de lo previsto
  //   el:ended  {"B"}                       → next() → play() → esta función
  //   el:emptied {"A", currentTime:94.16}  ← el src se reasigna y A se vacía
  //   el:emptied {"A", currentTime:0}
  //   el:playing {"A", currentTime:0}      ← arranca desde CERO: el corte reportado
  //
  // Con B sonando, la consolidación no aporta nada —ya hay un único elemento con audio— y
  // solo puede romperla. El caso legítimo es B pausado: ahí sí se traslada la fuente a A sin
  // interrumpir a nadie.
  if (!audioB.paused) {
    plog('ios:migrate-skipped-playing', { currentTime: audioB.currentTime })
    return
  }

  // Llegados aquí B está pausado por la guarda de arriba, así que no hay reproducción que
  // reanudar: se traslada la fuente y se deja el elemento listo en su posición.
  const currentTime = Number.isFinite(audioB.currentTime) ? audioB.currentTime : 0
  const src = audioB.currentSrc || audioB.src
  audioA.pause()
  audioA.src = src
  try {
    audioA.currentTime = currentTime
  } catch {}
  // El URL viejo de A solo se revoca si NO es el que A acaba de heredar de B. Ambos motores
  // pueden apuntar al mismo blob (misma pista preparada en los dos, o `getCachedTrackObjectUrl`
  // devolviendo el mismo object URL de IndexedDB), y en ese caso revocarlo mataría la fuente
  // que se acaba de asignar en la línea de arriba — el mismo fallo que en `assignAudioSource`.
  if (activeObjectUrlA && activeObjectUrlA !== activeObjectUrlB && activeObjectUrlA !== src) {
    URL.revokeObjectURL(activeObjectUrlA)
  }
  activeObjectUrlA = activeObjectUrlB
  activeObjectUrlB = null
  activeEngine = 'A'
  ensureEngineAudible('A')
  // Sin `play()`: B estaba pausado, así que A queda igualmente pausado y en posición. Quien
  // pidió la reproducción (el camino de `play`) es el que la arranca.
}

const clearPassiveIOSAudio = () => {
  if (!isIOSDevice()) return
  audioB.pause()
  // NO se borra el pasivo si lleva la SIGUIENTE canción ya preparada.
  //
  // Esta consolidación existe para dejar un solo elemento vivo (iOS solo mantiene uno con
  // la pantalla bloqueada), y por eso vaciaba B sin más. Con el crossfade activo eso es
  // destructivo: B es justo lo que hace posible el próximo cruce, y recargarlo en el borde
  // con la pantalla bloqueada es imposible.
  //
  // Visto en device, tras volver a foreground después de una interrupción:
  //   14:18:47.931 el:emptied {"engine":"B"}                          ← borrado acá
  //   14:20:43.929 xfade:bg-path {"path":"fade-swap","passiveReadyState":0,"hasSrc":false}
  // El cruce degradó a `fade-swap` porque el pasivo llegó vacío al borde.
  //
  // Pausado y a ganancia 0 ya no interfiere con la sesión de audio; conservar su fuente
  // cuesta unos pocos MB de streaming y salva la transición.
  //
  // Se exige que B NO sea la pista en curso: `migrateIOSActiveEngineToA` corre justo antes
  // y, si B era el activo, copia su fuente a A. Conservar B entonces dejaría al "pasivo"
  // apuntando a la canción que SUENA en vez de a la siguiente, y el cruce se haría contra
  // sí mismo. En ese caso sí hay que limpiarlo: el prefetch lo repondrá con la siguiente.
  const passiveHoldsCurrentTrack =
    !!audioB.src && !!audioA.src && (audioB.currentSrc || audioB.src) === (audioA.currentSrc || audioA.src)
  if (
    (getStore?.().crossfadeSec ?? 0) > 0 &&
    audioB.src &&
    !passiveHoldsCurrentTrack &&
    audioB.readyState >= HTMLMediaElement.HAVE_METADATA
  ) {
    plog('idle:keep-prepared', { engine: 'B', readyState: audioB.readyState, source: 'consolidate' })
    setEngineVolume('B', 0)
    return
  }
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
  const effectiveEnd = getTrackEffectiveEndSec(track, audioDuration, 0, isLocalBlobSource(audio))
  const upper = effectiveEnd !== null ? Math.max(clipStart, effectiveEnd - 0.08) : Number.POSITIVE_INFINITY
  const nextTime = Math.max(clipStart, Math.min(current + 0.015, upper))
  try {
    audio.currentTime = nextTime
  } catch {}
}

// Reanuda el AudioContext si quedó suspendido.
//
// Una interrupción del sistema (llamada entrante, Siri, alarma) le quita a la app la
// sesión de audio y de paso SUSPENDE el AudioContext. Al volver, iOS devuelve la sesión
// al elemento pero el contexto sigue suspendido — y como el audio pasa por el grafo, el
// resultado es silencio con el contador avanzando: play/pause parecen no hacer nada.
//
// Es un fallo NUEVO introducido al activar el grafo; sin él el audio iba directo del
// elemento a los altavoces y una llamada no dejaba nada que reanudar.
// Se comparte la promesa en vuelo: iOS dispara `visibilitychange` y `focus` en el mismo
// milisegundo al volver a foreground, y sin esto se lanzaban DOS `resume()` concurrentes
// sobre el mismo contexto (visto en device: `webaudio:resumed` duplicado a la misma hora).
// No es destructivo, pero enturbia el diagnóstico y duplica el trabajo.
let audioCtxResumePromise: Promise<void> | null = null

const resumeAudioContextIfSuspended = async (): Promise<void> => {
  if (audioCtxResumePromise) return audioCtxResumePromise
  audioCtxResumePromise = resumeAudioContextInner().finally(() => {
    audioCtxResumePromise = null
  })
  return audioCtxResumePromise
}

const resumeAudioContextInner = async () => {
  if (!audioCtx) return
  // Se registra SIEMPRE el estado, no solo cuando está suspendido: si tras una llamada
  // el contexto aparece 'running' y aun así no hay audio, entonces el problema no es la
  // suspensión sino el `MediaElementSourceNode`, que iOS deja conectado pero sin señal.
  // Son dos fallos distintos con el mismo síntoma y hay que poder distinguirlos.
  if (audioCtx.state === 'running') {
    plog('webaudio:state', { state: 'running', action: 'none' })
    return
  }
  try {
    await audioCtx.resume()
    plog('webaudio:resumed', { state: audioCtx.state })
  } catch (error) {
    const hidden = typeof document !== 'undefined' && document.hidden
    plog('webaudio:resume-failed', {
      error: String((error as Error)?.message || error),
      hidden,
    })
    // UN FALLO EN BACKGROUND NO ES UNA AVERÍA — NO SE DESTRUYE EL GRAFO.
    //
    // Durante una llamada, y con la app oculta, iOS simplemente NO entrega el dispositivo
    // de audio: `resume()` lanza "Failed to start the audio device". Es transitorio; en
    // cuanto la app vuelve a primer plano el mismo `resume()` funciona.
    //
    // Abandonar el grafo aquí era una sentencia de muerte, porque `disableWebAudioGraph`
    // reconecta los sources DIRECTO al destino y eso es IRREVERSIBLE
    // (`createMediaElementSource` se crea una sola vez por elemento). Visto en device:
    //   13:51:06 resume-failed → disabled → rerouted-direct   (oculto)
    //   13:51:13 webaudio:resumed {"running"}                 (7 s después, en foreground)
    // El contexto sí podía reanudarse: se destruyó el grafo por un fallo pasajero, y con
    // él el crossfade hasta recargar la app.
    //
    // Oculto se deja el grafo intacto y se reintenta al volver a foreground. Solo se
    // abandona si el fallo persiste con la app VISIBLE, que es cuando sí es definitivo.
    if (hidden) {
      plog('webaudio:resume-deferred', { reason: 'hidden-transient' })
      return
    }
    // VISIBLE Y FALLANDO TAMPOCO ES DEFINITIVO — SE REINTENTA, NO SE DESTRUYE.
    //
    // Este era el último camino que quedaba hacia el estado irreversible, y justo el que la
    // recuperación por interrupción hace más probable: al volver de un vídeo o una nota de
    // voz la app YA está visible, pero iOS puede tardar cientos de milisegundos en soltar la
    // sesión de audio. Ese `resume()` falla una o dos veces y luego funciona solo.
    //
    // Con la lógica anterior ese fallo pasajero costaba el grafo para siempre: en iOS,
    // silencio hasta cerrar y reabrir la PWA; en Android, crossfade degradado el resto de la
    // sesión. Se cambia por reintento — el invariante del watchdog (`resolveAudibilityAction`)
    // vuelve a llamar aquí cada segundo mientras el contexto no esté `running`, así que la
    // insistencia ya está garantizada sin temporizadores nuevos.
    plog('webaudio:resume-retry-pending', { state: String(audioCtx?.state ?? 'null') })
  }
}

// Tras una interrupción del sistema (llamada, Siri, alarma, u otra app reproduciendo) iOS
// devuelve el `AudioContext` en `suspended`/`interrupted`. Eso NO es una avería del grafo:
// es el estado normal de ceder la sesión de audio, y `resume()` lo devuelve a `running`.
//
// CORREGIDO: durante un tiempo esto abandonaba el grafo (`disableWebAudioGraph`) partiendo de
// que el `MediaElementSourceNode` quedaba irreparable. La premisa era falsa y el "remedio" sí
// era irreversible — `createMediaElementSource` se crea UNA vez por elemento y de por vida:
//   · iOS     → sin `element.volume` escribible, silencio hasta cerrar y reabrir la PWA.
//   · Android → crossfade degradado a rampa de elemento el resto de la sesión.
// Ese abandono era la causa del silencio reportado al volver de Instagram o de una nota de
// voz. Hoy TODAS las rutas automáticas usan `recoverGraphRouting` (resume + reasentar
// ganancias) y el watchdog insiste cada segundo hasta que el contexto vuelva a `running`.
//
// Se llama desde TODOS los caminos que devuelven audio tras una interrupción: el resume de
// iOS y el cambio de pista. Antes vivía dentro de `playIOSActiveAudio` con la condición
// `!active.paused`, y por eso no disparaba nunca: al pulsar play el elemento todavía está
// PAUSADO (el `play()` viene después), así que la condición era imposible de cumplir.
// Una interrupción del sistema JUSTO A MITAD DE UN CRUCE deja los dos elementos con
// ganancias intermedias (p. ej. saliente 0.40, entrante 0.91) y la rampa a medias. Eso hay
// que resolverlo en el momento, porque:
//
//  1. iOS pausa el elemento que tenía la sesión, pero el otro queda en su ganancia parcial.
//  2. `activeEngine` durante un cruce sigue apuntando al SALIENTE. Al reanudar,
//     `ensureEngineAudible(activeEngine)` sube el volumen del saliente —que iOS dejó
//     pausado— mientras el entrante, que es el que lleva la música, se queda como estaba.
//     Resultado: el contador avanza y no se oye nada.
//  3. El listener de `pause` no lo detectaba porque descarta el evento si el elemento no es
//     el activo (`activeEngine !== 'A') return`), y en un cruce hay DOS elementos sonando.
//
// `cancel()` del motor ya deja el estado consistente: activo a 1, ocioso a 0. Lo que
// faltaba era llamarlo. Se cierra el cruce sin fundido —no hay forma de fundir algo que el
// sistema acaba de silenciar— pero la música vuelve, que es lo que importa.
/**
 * ¿La pista ENTRANTE debe quedarse cuando una interrupción rompe un cruce?
 *
 * Es la decisión central de `settleCrossfadeOnInterruption` y por eso está aislada y
 * exportada: se puede testear sin un cruce vivo ni WebAudio real (ver playerStore.test.ts).
 * El resto de `settle` es efecto de módulo que jsdom no reproduce.
 *
 * Criterio: el entrante se queda solo si (1) tiene una fuente ya cargada y con datos —si no,
 * no hay nada que continuar— y (2) su ganancia ya alcanzó o superó a la del saliente, es
 * decir el cruce pasó el punto medio y lo que el usuario oye es la pista nueva. Se mide con
 * las ganancias REALES, no con el reloj, porque es lo que de verdad estaba sonando.
 *
 * Empate (`>=`, no `>`): si ambas están iguales el entrante ya se impuso tanto como el
 * saliente y es la que va a continuar; quedarse con el saliente lo pausaría a mitad.
 */
export const incomingDominatesOnInterruption = (input: {
  incomingHasLoadedSource: boolean
  incomingGain: number
  outgoingGain: number
}): boolean =>
  input.incomingHasLoadedSource && input.incomingGain >= input.outgoingGain

/**
 * El estado del store tras promover la pista entrante cuando una interrupción rompe un cruce.
 *
 * Pura y exportada para poder testear el contrato sin un cruce vivo (ver playerStore.test.ts).
 *
 * `isPlaying: true` ES EL PUNTO. Los listeners de `pause` corren ANTES que
 * `handleInterruptionDuringMix` y, como el elemento pausado era el activo, dejan
 * `isPlaying: false`. Si esta promoción no lo revierte, el store cree que está en pausa
 * mientras la pista promovida suena de verdad: `handleTimeUpdate` deja de arrancar el cruce
 * siguiente, el watchdog no recupera, y la música se detiene al acabar la pista actual. En
 * el device se vio como 3 minutos de silencio tras `xfade:promoted-on-interruption`.
 */
export const buildPromotedStateOnInterruption = (input: {
  promoted: 'A' | 'B'
  nextIdx: number
  nextTrack: Track
}) => ({
  activeEngine: input.promoted,
  queueIndex: input.nextIdx,
  currentTrack: input.nextTrack,
  isPlaying: true,
  isBuffering: false,
})

const settleCrossfadeOnInterruption = (engine: 'A' | 'B') => {
  if (!isMixing && !isCrossfadePending && !crossfadeEngine.isTransitioning()) return

  // ¿QUÉ PISTA DEBE QUEDARSE? La que el usuario espera oír al volver.
  //
  // `stopMix` pausa el pasivo y sube el activo, y durante un cruce `activeEngine` todavía
  // apunta al SALIENTE. Aplicarlo tal cual a mitad de transición pausaría la canción NUEVA
  // (que es la que va a seguir) y dejaría la vieja, que estaba a punto de acabarse.
  //
  // El criterio es el avance del cruce: si el entrante ya domina, se adopta como activo
  // antes de asentar. Se mide con las ganancias reales del grafo, no con el reloj, porque
  // es lo que de verdad se estaba oyendo.
  const outgoing = activeEngine
  const incoming: 'A' | 'B' = outgoing === 'A' ? 'B' : 'A'
  const incomingEl = incoming === 'A' ? audioA : audioB
  const gainOf = (e: 'A' | 'B') => getGainNode(e)?.gain.value ?? 0
  const incomingDominates = incomingDominatesOnInterruption({
    incomingHasLoadedSource:
      !!incomingEl.src && incomingEl.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
    incomingGain: gainOf(incoming),
    outgoingGain: gainOf(outgoing),
  })

  plog('xfade:settle-on-interruption', {
    engine,
    isMixing,
    isCrossfadePending,
    transitioning: crossfadeEngine.isTransitioning(),
    activeEngine,
    incomingDominates,
    gainOut: Number(gainOf(outgoing).toFixed(3)),
    gainIn: Number(gainOf(incoming).toFixed(3)),
  })

  // Si el entrante domina, ADOPTARLO como activo ANTES de `stopMix`. Es imprescindible:
  // `stopMix` pausa el pasivo (`getPassive().pause()`) leyendo `activeEngine`, que durante
  // el cruce todavía apunta al SALIENTE. Sin esta adopción previa, el "pasivo" es el
  // entrante —la pista que debe seguir sonando— y `stopMix` la PAUSA. En el log del device
  // se veía como `el:pause {"engine":"A","currentTime":20.16}` justo después de promover A:
  // la pista de YouTube arrancaba en el cruce, ganaba, y `stopMix` la mataba al asentar.
  //
  // Con la adopción hecha aquí, `stopMix` sube y mantiene el entrante (ya activo) y pausa
  // el saliente (que acaba de terminar) — el reparto correcto.
  if (incomingDominates) {
    activeEngine = incoming
    crossfadeEngine.adoptActiveEngine(incoming)
  }

  // `keepRunningTransition: false` a propósito: el cruce ya está roto, no hay nada que
  // preservar. Esto cancela la rampa y reasienta las ganancias (activo a 1, ocioso a 0).
  stopMix()
  return incomingDominates ? incoming : null
}

/**
 * ¿El grafo de WebAudio está MUDO aunque diga estar sano?
 *
 * Pura y exportada para poder testear la regla (ver playerStore.test.ts).
 *
 * EL BUG: abres Instagram / una nota de voz / un vídeo, la app pausa bien; al volver y darle
 * play, silencio total — solo se cura cerrando la app y reabriéndola. La causa es que iOS
 * devuelve el `AudioContext` en `running` pero con los `MediaElementSourceNode` desconectados
 * del hardware.
 *
 * QUÉ HACE HOY ESTE DIAGNÓSTICO: alimenta el log y dispara `recoverGraphRouting` (resume del
 * contexto vivo + ganancias reasentadas). Ya NO abandona el grafo: esa reparación era
 * irreversible y el propio analizador no puede sostener la conclusión que la justificaba —
 * mide ANTES del `destination`, así que un pico de 0 significa "no entra señal al grafo",
 * nunca "la salida al hardware está rota".
 *
 * El diagnóstico necesita las tres cosas a la vez, y por eso no se puede deducir del estado
 * del contexto:
 *   - el elemento dice que está reproduciendo (no pausado) y su tiempo AVANZA,
 *   - la ganancia del motor activo es audible (si es 0 el silencio es legítimo: un fade),
 *   - y el analizador no ve NADA de señal.
 *
 * Si el tiempo no avanza, el problema es otro (buffering, stall) y lo atiende el watchdog.
 */
export const isGraphSilentDespitePlaying = (input: {
  /** El elemento activo NO está pausado. */
  isPlaying: boolean
  /** `currentTime` avanzó desde la última medición. */
  timeAdvanced: boolean
  /** Ganancia del motor activo (0..1). */
  activeGain: number
  /** Pico de señal medido por el analizador (0..255). */
  signalPeak: number
  /** Cuánto lleva sonando esta pista. Una pista recién arrancada todavía no entrega
   *  muestras al analizador, así que medirla da un falso `peak: 0`. */
  playbackElapsedSec: number
  /** Mediciones consecutivas sin señal. Una sola no basta para destruir el grafo. */
  consecutiveSilentReads: number
}): boolean => {
  if (!input.isPlaying || !input.timeAdvanced) return false
  // Con la ganancia a 0 el silencio es CORRECTO (fade, elemento ocioso): no hay avería.
  if (input.activeGain < SILENT_GRAPH_MIN_AUDIBLE_GAIN) return false

  // ARRANQUE: no medir una pista que acaba de empezar.
  //
  // Este guard falta era el bug: en device el detector midió 1.7 s después de un
  // `el:playing {currentTime: 0}`, leyó `peak: 0` porque el audio aún no había empezado a
  // salir, y DESTRUYÓ el grafo (`rerouted-direct`, irreversible). A partir de ahí la app
  // quedaba muda para toda la sesión, en cualquier playlist, hasta cerrarla y reabrirla.
  if (input.playbackElapsedSec < SILENT_GRAPH_MIN_PLAYBACK_SEC) return false

  // CONFIRMACIÓN REPETIDA. La reparación es irreversible y cuesta el crossfade, así que no
  // se ejecuta por una sola lectura: un silencio real de la canción, un rebuffer o un
  // arranque lento darían `peak: 0` puntual sin que haya avería alguna.
  if (input.consecutiveSilentReads < SILENT_GRAPH_MIN_CONSECUTIVE_READS) return false

  return input.signalPeak <= SILENT_GRAPH_SIGNAL_FLOOR
}

/** Margen desde que la pista arranca hasta que su señal es medible. Por debajo de esto un
 *  `peak: 0` significa "todavía no empezó", no "el grafo está roto". */
const SILENT_GRAPH_MIN_PLAYBACK_SEC = 6
/** Lecturas consecutivas sin señal antes de dar el grafo por muerto. */
const SILENT_GRAPH_MIN_CONSECUTIVE_READS = 3

/**
 * ¿El audio se CONGELÓ en background por culpa del grafo?
 *
 * Pura y exportada para poder testear la regla (ver playerStore.test.ts).
 *
 * Gobernó en su día una reparación DESTRUCTIVA E IRREVERSIBLE; hoy dispara la recuperación no
 * destructiva (`recoverGraphRouting`). El criterio se mantiene estrecho de todos modos: un
 * falso positivo ya no rompe nada, pero reasentar ganancias a destiempo puede pisar un fundido
 * de background en curso.
 *
 * EL BUG que corrige: la versión anterior solo miraba "estuvo oculta mucho + el tiempo no
 * avanzó". Pero que `currentTime` no avance tiene dos causas distintas, y confundirlas es
 * justo lo que rompía la app:
 *   - el grafo congeló el audio → avería real, hay que reparar;
 *   - iOS pausó el elemento porque el usuario abrió otra app → normal, no hay nada que
 *     reparar, y obviamente el tiempo no avanzó porque nadie reproducía.
 *
 * Un elemento PAUSADO nunca es evidencia de grafo congelado. Una interrupción reconocida
 * tampoco: esa la atiende `recoverFromInterruptionIfNeeded`, que mide la señal real.
 */
export const isAudioFrozenInBackground = (input: {
  hiddenMs: number
  advancedSec: number
  /** El elemento activo está pausado al volver. */
  isPaused: boolean
  /** Se registró una interrupción del sistema (llamada, Siri, otra app). */
  hadKnownInterruption: boolean
}): boolean => {
  // Pausado = iOS o el usuario lo pararon. No es el grafo.
  if (input.isPaused) return false
  // La interrupción ya explica el parón, y tiene su propia recuperación medida.
  if (input.hadKnownInterruption) return false
  return input.hiddenMs > FROZEN_BACKGROUND_MIN_HIDDEN_MS && input.advancedSec < FROZEN_BACKGROUND_MAX_ADVANCE_SEC
}

const FROZEN_BACKGROUND_MIN_HIDDEN_MS = 20000
const FROZEN_BACKGROUND_MAX_ADVANCE_SEC = 1

/**
 * ¿Hay que RECARGAR la fuente para recuperar la reproducción, o basta con `play()`?
 *
 * Pura y exportada para poder testear la regla (ver playerStore.test.ts).
 *
 * `load()` descarta el buffer entero y vuelve a pedir el archivo a la red desde cero. Es
 * necesario cuando el elemento está roto o vacío, y es DAÑINO cuando solo está pausado con
 * sus datos intactos: tras el `load()` el `play()` corre sobre un elemento sin datos y el
 * audio "se queda pegado" —un fragmento repitiéndose mientras la red rellena— hasta que
 * vuelve a haber buffer suficiente.
 *
 * Es el caso reportado: ves un vídeo, vuelves a la app, y el audio se traba unos segundos y
 * luego se recupera solo. iOS pausó el elemento, pero sus datos seguían ahí.
 *
 * Se recarga solo con evidencia de que la fuente no sirve:
 *   - el elemento reporta un error de medio, o
 *   - no tiene datos con los que continuar (`readyState` por debajo de HAVE_CURRENT_DATA), o
 *   - se quedó sin fuente (`NETWORK_EMPTY`/`NETWORK_NO_SOURCE`).
 */
export const needsSourceReloadToRecover = (input: {
  readyState: number
  hasError: boolean
  networkState: number
}): boolean => {
  if (input.hasError) return true
  // NETWORK_EMPTY (0) = aún no se eligió recurso; NETWORK_NO_SOURCE (3) = no hay fuente
  // usable. En ambos no hay nada que reanudar.
  if (input.networkState === 0 || input.networkState === 3) return true
  // HAVE_CURRENT_DATA (2) es el mínimo para seguir sonando desde donde estaba.
  return input.readyState < 2
}

/**
 * ¿Hay que reanudar la reproducción al volver a primer plano?
 *
 * Pura y exportada para poder testear la regla (ver playerStore.test.ts).
 *
 * EL BUG: `maybeRecoverOnForeground` exigía `state.isPlaying` para reanudar, y esa condición
 * es IMPOSIBLE de cumplir justo cuando más falta hace:
 *
 *   1. escuchas una nota de voz → iOS pausa nuestro elemento
 *   2. el listener de `pause` ejecuta `set({ isPlaying: false })`
 *   3. vuelves a la app → `if (!state.isPlaying) return` → NO se reanuda nada
 *
 * Resultado reportado: silencio, y el botón mostrando "reproducir" —el store se quedó
 * convencido de que está en pausa mientras el usuario espera que siga la música.
 *
 * La guarda tenía un propósito legítimo: no revivir lo que el USUARIO pausó a propósito. Por
 * eso no basta con quitarla; hay que distinguir quién pausó:
 *   - el usuario (pausa manual reciente) → respetar, no reanudar;
 *   - el sistema (nota de voz, vídeo, llamada) mientras sonaba → reanudar.
 */
export const shouldResumeOnForeground = (input: {
  /** El store cree que está reproduciendo. */
  isPlaying: boolean
  /** Hay pista cargada. */
  hasTrack: boolean
  /** El elemento activo está pausado de verdad. */
  isElementPaused: boolean
  /** El usuario pidió pausa hace poco (ms desde entonces; `Infinity` si nunca). */
  msSinceUserPause: number
  /** Estaba sonando cuando la app se ocultó. */
  wasPlayingWhenHidden: boolean
}): boolean => {
  if (!input.hasTrack) return false
  // Ya está sonando: no tocar nada (evita micro-pausas en el resume de iOS).
  if (!input.isElementPaused) return false
  // Pausa manual reciente = decisión del usuario. Se respeta.
  if (input.msSinceUserPause < USER_PAUSE_RESPECT_MS) return false
  // El store se cree reproduciendo pero el elemento está parado: reanudar.
  if (input.isPlaying) return true
  // Y el caso del bug: `isPlaying` es false porque el SISTEMA pausó, no el usuario. Sonaba
  // al ocultarse, así que la intención sigue siendo reproducir.
  return input.wasPlayingWhenHidden
}

/** Margen tras una pausa manual en el que NO se reanuda solo. Coincide con el usado por los
 *  listeners de `pause` para distinguir pausa del usuario de interrupción del sistema. */
const USER_PAUSE_RESPECT_MS = 1600

/**
 * ¿El watchdog debe recuperar una reproducción clavada?
 *
 * Pura y exportada para poder testear la regla (ver playerStore.test.ts).
 *
 * EL BUG: el watchdog salía con `if (!allowAggressiveRecovery) return`, y como
 * `allowAggressiveRecovery = !isIOSDevice()`, en iPhone NUNCA recuperaba. Detectaba el stall
 * cada segundo y no hacía nada, así que la reproducción se quedaba parada indefinidamente y
 * solo se arreglaba reiniciando la app.
 *
 * Reportado tras escuchar una nota de voz: el elemento dice `playing`, el grafo entrega señal
 * (`peak: 209` medido), pero `currentTime` no avanza y el contador queda clavado en pantalla.
 *
 * La desactivación en iOS era correcta para los `load()` ESPECULATIVOS de `emptied`/`suspend`
 * —ahí sí se le puede robar la media session al elemento que suena—, pero no para un stall
 * CONFIRMADO en foreground: si el audio ya está parado, no hay sesión que arruinar.
 */
export const shouldWatchdogRecoverStall = (input: {
  /** Ticks consecutivos sin que `currentTime` avance. */
  stalledTicks: number
  /** La app está oculta. */
  isHidden: boolean
  /** El elemento está pausado (entonces no es un stall: está parado a propósito). */
  isPaused: boolean
  /** Dentro de la ventana de gracia del arranque y aún sin buffer reproducible. */
  withinStartupGrace: boolean
  /** `readyState` del elemento activo. 0 = vacío, sin datos que perder. */
  readyState?: number
}): boolean => {
  // Pausado no es un stall.
  if (input.isPaused) return false
  // Arranque lento de un stream (ffmpeg/yt-dlp transcodificando) no es un stall: forzar una
  // recarga cancelaría el GET en vuelo y reiniciaría la espera.
  if (input.withinStartupGrace) return false

  if (input.isHidden) {
    // OCULTO: normalmente no se toca —recargar un elemento que SUENA rompe la sesión de audio
    // de iOS—. PERO hay un caso seguro y necesario: el elemento está COMPLETAMENTE VACÍO
    // (`readyState:0`, sin buffer que perder) y clavado desde hace MUCHO. Ahí no hay stream en
    // curso que cortar, y si no se reintenta la pista se queda muda hasta que iOS mate la app.
    // Visto en device: A clavado en `currentTime:0`/`readyState:0` ~20 min en background →
    // `crash:detected`. Se exige una racha larga para no interferir con un rebuffer normal.
    return input.readyState === 0 && input.stalledTicks >= WATCHDOG_STALL_TICKS_BG_EMPTY
  }

  return input.stalledTicks >= WATCHDOG_STALL_TICKS
}

/** Ticks de 1 s sin avance antes de tratarlo como stall. */
const WATCHDOG_STALL_TICKS = 3
/** En BACKGROUND, con el elemento vacío (readyState:0), se espera MUCHO más antes de tocarlo:
 *  30 ticks (~30 s). Es la salvaguarda contra el atasco prolongado que iOS castiga matando la
 *  app, sin interferir con los reintentos normales de rebuffer de los primeros segundos. */
const WATCHDOG_STALL_TICKS_BG_EMPTY = 30

/**
 * INVARIANTE DE AUDIBILIDAD: fuera de un cruce, el motor activo que reproduce DEBE ser
 * audible. Pura y exportada para poder testear la regla (ver playerStore.test.ts).
 *
 * EL CAMBIO DE CRITERIO que la motiva: esta sesión acumuló una familia entera de bugs con el
 * mismo final —contador avanzando, cero sonido— por caminos distintos: una ganancia dejada
 * en 0 por un guard (`stop-phantom`), un cruce cancelado a medias, una promoción incompleta,
 * un `AudioContext` que iOS dejó `suspended`/`interrupted` al robarle la sesión otra app.
 * Parchear cada camino garantiza que siempre habrá otro; y DETECTAR el silencio es imposible
 * desde JS (el analizador mide antes del `destination`, ya está probado en device).
 *
 * En vez de eso, el estado audible se convierte en el único estado ESTABLE: el watchdog de
 * 1 s comprueba este invariante y corrige cualquier desvío, venga de donde venga. Un bug
 * nuevo que deje la ganancia a 0 ya no es un silencio permanente: es un silencio de ≤1 s.
 *
 * El llamador garantiza el contexto: primer plano, reproducción en marcha (`isPlaying`,
 * elemento sin pausar). Aquí solo se decide la corrección.
 */
export const resolveAudibilityAction = (input: {
  /** Hay un cruce vivo: las rampas son dueñas de las ganancias, no se toca nada. */
  isTransitionActive: boolean
  /** El grafo de WebAudio está montado y operativo. Sin grafo la ruta es nativa y el
   *  elemento se gobierna solo — nada que corregir aquí. */
  hasGraph: boolean
  /** Ganancia real del motor activo (null si no es legible). */
  activeGain: number | null
  /** Estado del `AudioContext` (incluye el `interrupted` no estándar de WebKit). */
  contextState: string | null
}): 'none' | 'fix-gains' | 'resume-context' => {
  if (!input.hasGraph) return 'none'
  if (input.isTransitionActive) return 'none'
  // Un contexto que no corre es silencio TOTAL aunque todas las ganancias estén bien: el
  // audio de los elementos capturados pasa por él sí o sí. Va primero.
  if (input.contextState !== null && input.contextState !== 'running') return 'resume-context'
  // Ganancia efectivamente muda en el motor que debería sonar. El umbral es deliberadamente
  // bajo (0.05): no pelea con el volumen del usuario ni con un fade-in de background en
  // curso — solo captura el estado "alguien me dejó en cero".
  if (input.activeGain !== null && input.activeGain <= AUDIBLE_GAIN_EPSILON) return 'fix-gains'
  return 'none'
}

/** Por debajo de esto, la ganancia del motor activo se considera muda por error, no por
 *  decisión del usuario. */
const AUDIBLE_GAIN_EPSILON = 0.05
/** Rondas seguidas pidiendo `resume()` sin que el contexto arranque — solo para diagnóstico
 *  (el reintento continúa igual: con elementos capturados no existe un plan B). */
let contextResumeStrikes = 0

/**
 * ¿Qué motor debe dictar la BARRA DE PROGRESO durante un cruce?
 *
 * Pura y exportada para poder testear la regla (ver playerStore.test.ts).
 *
 * EL PROBLEMA: `handleTimeUpdate` sale con `if (activeEngine !== engine) return`, y durante
 * el cruce `activeEngine` todavía apunta al SALIENTE. Así que la barra avanza con la canción
 * vieja durante todos los segundos del crossfade y, al cerrarse, `finalizeSwitch` la corrige
 * de golpe: un salto visible.
 *
 * Con un cruce de 10 s sobre una pista de 180 s: la barra recorre 170→180 mientras la nueva
 * canción ya lleva 10 s sonando, y luego salta a 10. Es lo reportado — la barra no va acorde
 * con los segundos de lo que se está oyendo, con la app abierta y con el móvil bloqueado.
 *
 * LA REGLA: manda quien se está OYENDO. Antes del punto medio, el saliente; a partir de ahí,
 * el entrante — el mismo criterio (por ganancia real) que usa `settleCrossfadeOnInterruption`
 * para decidir qué pista continúa. Así la barra acompaña lo que suena y llega al cierre ya
 * sincronizada, sin salto.
 */
export const shouldProgressFollowIncoming = (input: {
  /** Hay un cruce vivo. */
  isCrossfading: boolean
  /** Ganancia del motor entrante (0..1). */
  incomingGain: number
  /** Ganancia del motor saliente (0..1). */
  outgoingGain: number
  /** El entrante tiene fuente cargada y está sonando. */
  incomingIsPlaying: boolean
}): boolean => {
  if (!input.isCrossfading) return false
  if (!input.incomingIsPlaying) return false
  return input.incomingGain >= input.outgoingGain
}

/**
 * ¿El estado ocupado del mix es BASURA de una vuelta anterior, o un cruce preparándose?
 *
 * Pura y exportada para poder testear la regla (ver playerStore.test.ts).
 *
 * El auto-desatasco de `startMix` limpia `isMixing`/`isCrossfadePending`/`mixStartPromise`
 * cuando el motor no está transicionando, asumiendo que son restos de un cruce que no cerró
 * bien. Pero hay una ventana legítima en la que eso NO es cierto: entre arrancar un cruce y
 * que la rampa viva de verdad hay una preparación asíncrona (cargar el pasivo, `play()`), y
 * durante ella `isTransitioning()` es false con el cruce perfectamente en marcha.
 *
 * Sin distinguirlo, el tick de 250 ms reentra, confunde la preparación con basura, la limpia
 * y aborta el cruce — y repite. En device se vieron 12 ciclos seguidos de
 * `xfade:stale-state-cleared` sin un solo `xfade:start`, hasta que la pista se acabó y cayó
 * en `xfade:bg-fallback-next` (orden YouTube → local → YouTube → DJ → local → YouTube).
 */
export const isMixStateStale = (input: {
  /** El motor tiene una transición viva. */
  isTransitioning: boolean
  /** Cuánto hace que se marcó el estado como ocupado. */
  msSinceTouched: number
}): boolean => {
  // Con el motor transicionando el estado es legítimo por definición.
  if (input.isTransitioning) return false
  // Reciente = preparación en curso, hay que dejarla terminar.
  return input.msSinceTouched >= STALE_MIX_STATE_GRACE_MS
}

/**
 * Al pedir `play()` sobre la pista que YA está cargada, ¿hay que reiniciarla desde el
 * principio o reanudar donde estaba?
 *
 * Pura y exportada para poder testear la regla (ver playerStore.test.ts).
 *
 * EL BUG: este camino mandaba `currentTime = 0` SIEMPRE, asumiendo que repetir `play()`
 * sobre la pista actual significa "vuelve a empezar". Es cierto cuando el usuario pulsa a
 * propósito una pista terminada, y falso cuando la reproducción está pausada a mitad.
 *
 * Reportado: escuchas una nota de voz, iOS pausa el elemento, vuelves y le das al play — y
 * la canción saltaba al principio en vez de continuar. En el log (11:51:34) se veía como
 * `el:emptied {currentTime: 0}` → `el:playing {currentTime: 0}` justo después de una
 * reproducción sana en el segundo 30.
 *
 * Solo se reinicia si no hay dónde continuar: la pista llegó a su final (`ended`), o está
 * prácticamente en el arranque del clip.
 */
export const shouldRestartSameTrack = (input: {
  /** El elemento llegó al final de forma natural. */
  hasEnded: boolean
  /** Posición actual del elemento, en segundos. */
  positionSec: number
  /** Inicio del clip (0 salvo pistas recortadas). */
  clipStartSec: number
}): boolean => {
  if (input.hasEnded) return true
  return input.positionSec <= input.clipStartSec + RESTART_POSITION_TOLERANCE_SEC
}

/** Margen para considerar que la pista "está al principio". Cubre el ruido de `currentTime`
 *  tras una asignación de `src`, que no siempre aterriza en 0 exacto. */
const RESTART_POSITION_TOLERANCE_SEC = 0.25

/**
 * Tras un fundido de background que NO cargó la fuente entrante, ¿hay que avanzar la cola?
 *
 * Pura y exportada para poder testear la regla (ver playerStore.test.ts).
 *
 * EL BUG QUE RESUELVE — el corte del crossfade con Bluetooth en background: el pasivo llega
 * vacío al borde (`readyState:0`), el fundido de respaldo intenta cargar la fuente dentro de
 * la transición y —con BT + red apretada + pantalla bloqueada— tampoco carga. La transición
 * termina con `completed:false`. Antes solo se devolvía el volumen al saliente y se hacía
 * `return`, pero el saliente YA se acabó: sin avanzar, la reproducción quedaba MUERTA hasta
 * que el usuario desbloqueaba el teléfono ("se detiene del todo, no avanza").
 *
 * Se avanza solo si seguimos en modo reproducción: si el usuario pausó mientras tanto, forzar
 * un `next()` sería pelearle el control.
 */
export const shouldFallbackAdvanceAfterFailedBgFade = (input: {
  /** La transición terminó sin cargar/entregar la fuente entrante. */
  transitionFailed: boolean
  /** El reproductor sigue en estado de reproducción (no lo pausó el usuario). */
  isPlaying: boolean
}): boolean => input.transitionFailed && input.isPlaying

/** Por debajo de esta ganancia el silencio es esperable y no se diagnostica avería. */
const SILENT_GRAPH_MIN_AUDIBLE_GAIN = 0.05
/** Pico del analizador considerado "sin señal". No es 0 exacto: un stream real siempre deja
 *  algo de ruido de cuantización, y exigir 0 haría la detección inútil en la práctica. */
const SILENT_GRAPH_SIGNAL_FLOOR = 1

/** Lee el pico de señal del analizador. `null` si no hay analizador (grafo no montado). */
const readSignalPeak = (): number | null => {
  if (!analyserNode || !analyserBuffer) return null
  try {
    // `frequencyBinCount` bins en escala 0..255. El pico basta: no interesa el espectro,
    // solo si hay algo o no.
    analyserNode.getByteFrequencyData(analyserBuffer as Uint8Array<ArrayBuffer>)
    let peak = 0
    for (let i = 0; i < analyserBuffer.length; i++) {
      if (analyserBuffer[i] > peak) peak = analyserBuffer[i]
    }
    return peak
  } catch {
    return null
  }
}

/** Cuánto se espera antes de medir. El audio tiene que haber arrancado de verdad: medir al
 *  instante leería silencio legítimo (el elemento aún no entregó muestras) y provocaría una
 *  reparación destructiva sin motivo. */
const SILENT_GRAPH_CHECK_DELAY_MS = 1200
/** Separación entre las dos lecturas, para confirmar que `currentTime` avanza. */
const SILENT_GRAPH_CONFIRM_MS = 500
let silentGraphCheckTimer: ReturnType<typeof setTimeout> | null = null
/** Lecturas consecutivas sin señal. Se exige una racha antes de dar el grafo por muerto:
 *  la reparación es irreversible, y un `peak: 0` puntual (arranque, rebuffer, silencio real
 *  de la canción) no es evidencia de avería. */
let consecutiveSilentReads = 0

/**
 * Comprueba —ya con el audio en marcha— si el grafo quedó mudo tras una interrupción, y lo
 * repara si es así.
 *
 * La reparación es `recoverGraphRouting`: `resume()` del contexto vivo y ganancias
 * reasentadas. Es idempotente y reversible, al contrario que el antiguo abandono del grafo
 * —que costaba el control de volumen para siempre y, en iOS, dejaba la app muda hasta
 * reabrirla—. Aun así se exige evidencia medida antes de actuar, para no pisar un fundido en
 * curso.
 */
const scheduleSilentGraphCheck = (context: string) => {
  if (!webAudioReady || graphReroutedDirect) return
  if (silentGraphCheckTimer) clearTimeout(silentGraphCheckTimer)

  silentGraphCheckTimer = setTimeout(() => {
    silentGraphCheckTimer = null
    if (!webAudioReady || graphReroutedDirect) return
    const audio = getActive()
    if (audio.paused) return

    const timeBefore = audio.currentTime
    const peakBefore = readSignalPeak()
    if (peakBefore === null) return

    // La segunda lectura también se guarda en la misma referencia: sin esto queda un
    // callback vivo que nadie puede cancelar, y una nueva comprobación programada mientras
    // esta espera dejaría dos rondas corriendo a la vez.
    silentGraphCheckTimer = setTimeout(() => {
      silentGraphCheckTimer = null
      if (!webAudioReady || graphReroutedDirect) return
      if (audio.paused) return
      const peakAfter = readSignalPeak()
      if (peakAfter === null) return
      // El pico más alto de las dos lecturas: una sola puede caer en un silencio real de la
      // canción (un breve corte, el arranque de una pista) y eso no es una avería.
      const peak = Math.max(peakBefore, peakAfter)
      const gain = getGainNode(activeEngine)?.gain.value ?? 1

      // Racha de lecturas mudas. Se reinicia en cuanto hay señal, así que solo sobrevive un
      // silencio sostenido — no un bache puntual.
      if (peak <= SILENT_GRAPH_SIGNAL_FLOOR) consecutiveSilentReads += 1
      else consecutiveSilentReads = 0

      const silent = isGraphSilentDespitePlaying({
        isPlaying: !audio.paused,
        timeAdvanced: audio.currentTime > timeBefore,
        activeGain: gain,
        signalPeak: peak,
        // Cuánto lleva sonando ESTA reproducción. `currentTime` sirve directamente: una
        // pista que arrancó en 0 hace 1,7 s vale 1,7, y ahí el analizador todavía no tiene
        // muestras que entregar.
        playbackElapsedSec: audio.currentTime,
        consecutiveSilentReads,
      })

      plog('webaudio:silence-check', {
        context,
        silent,
        peak,
        gain: Number(gain.toFixed(3)),
        advanced: Number((audio.currentTime - timeBefore).toFixed(3)),
        elapsed: Number(audio.currentTime.toFixed(2)),
        silentReads: consecutiveSilentReads,
      })
      if (!silent) {
        // Mientras no haya señal hay que volver a mirar: si el grafo está roto de verdad, las
        // rondas siguientes acumulan evidencia y reparan. La primera lectura CON señal corta
        // la cadena, que es el caso normal (arranque lento del elemento).
        if (peak <= SILENT_GRAPH_SIGNAL_FLOOR) scheduleSilentGraphCheck(context)
        return
      }
      consecutiveSilentReads = 0

      // Evidencia: reproduce, el tiempo avanza, la ganancia es audible y no sale señal.
      //
      // LO QUE ESTA MEDIDA *NO* PUEDE PROBAR. El `AnalyserNode` cuelga de los GainNode, o
      // sea ANTES del `destination`: mide lo que ENTRA al grafo, nunca lo que sale al
      // hardware. Un pico de 0 dice "no llega señal al grafo" (elemento sin decodificar,
      // buffer vacío) — jamás "el grafo está roto". Y esos casos se curan solos en cuanto
      // el elemento entrega datos.
      //
      // Antes esto llamaba a `disableWebAudioGraph`, una reparación IRREVERSIBLE, apoyada en
      // una inferencia que la medición no sostiene. Se conserva el diagnóstico —vale oro en
      // los logs del device— y se sustituye la acción por la recuperación no destructiva.
      plog('webaudio:silent-graph-detected', { context, peak })
      recoverGraphRouting(`silent-graph:${context}`)
    }, SILENT_GRAPH_CONFIRM_MS)
  }, SILENT_GRAPH_CHECK_DELAY_MS)
}

/** Última vez que la app volvió a primer plano. Sirve para acotar la comprobación de mudez a
 *  los arranques que siguen a un regreso, que es cuando el grafo puede haber quedado roto. */
let returnedToForegroundAtMs = 0
/** Ventana tras volver al foreground en la que un `playing` merece comprobación. */
const SILENT_GRAPH_FOREGROUND_WINDOW_MS = 60000
let lastSilentGraphCheckAtMs = 0

/**
 * Comprueba la mudez al arrancar audio, si venimos de estar en otra app.
 *
 * `recoverFromInterruptionIfNeeded` solo actúa si `iosAudioInterruptedAtMs` sigue vivo, y esa
 * marca se limpia en el primer resume. El caso reportado es justo el que se escapa: el
 * usuario abre Instagram, vuelve, y le da play RATO DESPUÉS — para entonces no hay ninguna
 * interrupción registrada, pero el grafo puede llevar mudo desde entonces.
 *
 * Se limita a iOS y a los 60 s siguientes a volver al foreground: fuera de eso el arranque es
 * una reproducción normal y medir sería gasto sin motivo. El freno de 10 s evita repetir la
 * comprobación en cada cambio de pista dentro de la misma vuelta.
 */
const maybeCheckSilentGraphOnPlay = (context: string) => {
  if (!isIOSDevice() || !webAudioReady || graphReroutedDirect) return
  if (returnedToForegroundAtMs <= 0) return
  if (Date.now() - returnedToForegroundAtMs > SILENT_GRAPH_FOREGROUND_WINDOW_MS) return
  if (Date.now() - lastSilentGraphCheckAtMs < 10000) return
  lastSilentGraphCheckAtMs = Date.now()
  // Racha limpia: las lecturas mudas de una reproducción anterior no deben contar para
  // esta. Sin el reinicio, dos arranques seguidos podrían sumar hasta el umbral y disparar
  // la reparación sin que haya avería.
  consecutiveSilentReads = 0
  scheduleSilentGraphCheck(context)
}

const recoverFromInterruptionIfNeeded = (context: string) => {
  if (!webAudioReady || iosAudioInterruptedAtMs <= 0) return

  // PRIMERO SE COMPRUEBA, DESPUÉS SE DESTRUYE.
  //
  // Que haya habido una interrupción NO implica que el grafo se haya roto: la mayoría de
  // las veces (nota de voz, ver un vídeo, una llamada corta) iOS devuelve la sesión y el
  // contexto sigue perfectamente sano. Abandonar el grafo entonces es tirar el crossfade
  // a la basura sin motivo, y encima de forma IRREVERSIBLE: `disableWebAudioGraph`
  // reconecta los sources directo al destino y `createMediaElementSource` no se puede
  // volver a crear.
  //
  // Visto en device, con esta función disparando a ciegas:
  //   14:18:47.914 webaudio:state {"state":"running","action":"none"}  ← contexto SANO
  //   14:18:47.914 webaudio:abandon-after-interruption {"running"}
  //   14:18:47.915 webaudio:rerouted-direct {}                         ← destruido igual
  //   14:18:47.931 el:playing {"A", currentTime:229.32}                ← y SÍ sonaba
  // Dos minutos después el cruce ya solo podía hacer `fade-swap`.
  //
  // El síntoma real que hay que atacar es "el contador avanza pero no se oye nada", y eso
  // solo puede pasar si el contexto NO está corriendo. Con el contexto en `running` el
  // audio sale por el grafo con normalidad, así que no hay nada que reparar.
  // RED DE SEGURIDAD DE GANANCIAS.
  //
  // Aunque el grafo esté sano, una interrupción a mitad de cruce puede dejar el motor activo
  // con una ganancia intermedia (0.40, 0.12…). Reanudar entonces reproduce audio REAL pero
  // a un volumen casi inaudible, y se percibe como "no se escucha nada" — el mismo síntoma
  // que un grafo roto, con causa distinta.
  //
  // Se reasienta sin condiciones: el activo a 1, el ocioso a 0. Es idempotente y barato, así
  // que no hace falta detectar si de verdad hacía falta.
  const gainNow = getGainNode(activeEngine)?.gain.value ?? 1
  if (gainNow < 0.99) {
    plog('webaudio:regain-after-interruption', {
      context,
      engine: activeEngine,
      gain: Number(gainNow.toFixed(3)),
    })
  }
  setEngineVolume(activeEngine, 1)
  setEngineVolume(activeEngine === 'A' ? 'B' : 'A', 0)

  const ctxState = audioCtx?.state ?? null
  if (ctxState === 'running') {
    plog('webaudio:interruption-ok', {
      context,
      sinceInterruptionMs: Date.now() - iosAudioInterruptedAtMs,
      ctxState,
    })
    iosAudioInterruptedAtMs = 0
    // `running` NO significa que se oiga. Tras robarnos la sesión (Instagram, nota de voz,
    // un vídeo), iOS devuelve el contexto corriendo pero con los sources desconectados del
    // hardware: contador avanzando y cero sonido, hasta hoy solo curable reabriendo la app.
    //
    // No se puede medir aquí mismo: el audio todavía no arrancó y el analizador leería
    // silencio legítimo. La comprobación se programa para cuando ya debería oírse.
    scheduleSilentGraphCheck(context)
    return
  }

  // CONTEXTO NO-`running`: SE REANIMA, NO SE ABANDONA.
  //
  // `suspended` e `interrupted` (este último, no estándar, es de WebKit) NO son averías: son
  // el estado NORMAL después de que otra app se lleve la sesión de audio — abrir Instagram,
  // escuchar una nota de voz, ver un vídeo. `resume()` los devuelve a `running`.
  //
  // Abandonar el grafo aquí trataba ese estado recuperable como terminal, y la "cura" era
  // peor que la enfermedad EN LAS DOS PLATAFORMAS:
  //   · iOS    → `element.volume` es de solo lectura; tras `rerouted-direct` no queda NINGÚN
  //              control de volumen. Si el gain estaba bajo, silencio permanente: la única
  //              salida era cerrar la PWA en segundo plano y reabrirla (exactamente el
  //              síntoma reportado, y la firma inconfundible de un source ya capturado).
  //   · Android→ `element.volume` sí responde, así que no hay mudez, pero el crossfade de
  //              potencia constante degrada a rampa de elemento PARA SIEMPRE. Una pérdida
  //              silenciosa que nadie asocia con haber abierto otra app.
  //
  // `graphReroutedDirect` no se limpia nunca, así que el daño duraba toda la sesión y además
  // desactivaba el invariante de audibilidad del watchdog (que exige `hasGraph`) — es decir,
  // desarmaba justo la red que debía recuperar el sonido.
  //
  // El reintento es barato e idempotente: si iOS aún no devolvió la sesión, `resume()` se
  // rechaza y se vuelve a intentar al siguiente tick del watchdog, que aplica el invariante
  // hasta que el contexto vuelva a `running`.
  plog('webaudio:resume-after-interruption', {
    context,
    sinceInterruptionMs: Date.now() - iosAudioInterruptedAtMs,
    ctxState,
  })
  recoverGraphRouting(`interruption:${context}`)
  iosAudioInterruptedAtMs = 0
}

const playIOSActiveAudio = async () => {
  const isBg = typeof document !== 'undefined' && document.hidden
  // Antes que nada: si el contexto quedó suspendido por una llamada, reanudarlo. Sin
  // esto el `play()` de más abajo corre y no se oye nada.
  await resumeAudioContextIfSuspended()

  recoverFromInterruptionIfNeeded('ios-resume')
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
    0,
    isLocalBlobSource(audio),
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
  // Si los sources ya se re-enrutaron directo al destino, NO se reconstruye. Las llamadas
  // de abajo reusan `mediaSourceA/B` (no se pueden recrear: un elemento admite un solo
  // `createMediaElementSource` en toda su vida), y esos nodos ya no pasan por los gains.
  // Seguir adelante pondría `webAudioReady = true` con las rampas fuera de la ruta de
  // señal: el motor ejecutaría fundidos perfectos que nadie oye, y el audio saldría
  // siempre a volumen pleno. Mejor quedarse en corte seco, que es audible y honesto.
  if (graphReroutedDirect) return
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

    // El analizador se cuelga de los gains EN PARALELO a la ruta al destino: un nodo puede
    // tener varias salidas, así que `gain → destination` y `gain → analyser` conviven sin
    // que el análisis toque la señal que se oye. El analizador NO se conecta al destino
    // (no debe reproducir nada), solo observa.
    if (!analyserNode) {
      analyserNode = audioCtx.createAnalyser()
      // Ventana corta: solo interesa saber si hay señal o silencio, no el espectro.
      analyserNode.fftSize = 256
      analyserBuffer = new Uint8Array(analyserNode.frequencyBinCount)
    }

    if (!gainConnectedA && gainNodeA) {
      gainNodeA.connect(audioCtx.destination)
      if (analyserNode) gainNodeA.connect(analyserNode)
      gainConnectedA = true
    }
    if (!gainConnectedB && gainNodeB) {
      gainNodeB.connect(audioCtx.destination)
      if (analyserNode) gainNodeB.connect(analyserNode)
      gainConnectedB = true
    }

    // `createMediaElementSource` SOLO PUEDE LLAMARSE UNA VEZ POR ELEMENTO EN TODA SU VIDA.
    //
    // Si el grafo se reconstruyó (cambio de salida, interrupción de otra app), el contexto
    // anterior se cerró pero los elementos SIGUEN capturados por él. Volver a crear el source
    // lanza `InvalidStateError`, cae al catch de abajo y deja `webAudioReady = false` con los
    // elementos atados a un contexto muerto: mudez permanente, el peor resultado posible.
    //
    // Por eso se marca qué elementos ya fueron capturados y, si lo están, se renuncia al
    // grafo en vez de arriesgarse: sin grafo el audio sale por la ruta nativa del <audio>,
    // que es justamente lo que hay que preservar. Se pierde el fundido, no el sonido.
    if (mediaElementCaptured.A && !mediaSourceA) {
      plog('webaudio:skip-recapture', { engine: 'A' })
      webAudioReady = false
      return
    }
    if (mediaElementCaptured.B && !mediaSourceB) {
      plog('webaudio:skip-recapture', { engine: 'B' })
      webAudioReady = false
      return
    }

    if (!mediaSourceA && gainNodeA) {
      mediaSourceA = audioCtx.createMediaElementSource(audioA)
      mediaElementCaptured.A = true
      mediaSourceA.connect(gainNodeA)
    }
    if (!mediaSourceB && gainNodeB) {
      mediaSourceB = audioCtx.createMediaElementSource(audioB)
      mediaElementCaptured.B = true
      mediaSourceB.connect(gainNodeB)
    }

    gainNodeA.gain.value = 1
    gainNodeB.gain.value = 1
    const wasReady = webAudioReady
    webAudioReady = true
    // Solo al pasar a listo: es EL dato que dice si las rampas van a oírse. Con
    // `webAudioReady: false` el volumen cae en `element.volume`, que iOS ignora, y el
    // crossfade es inaudible por más que el motor lo ejecute perfecto.
    if (!wasReady) plog('webaudio:ready', { state: audioCtx.state })
  } catch (error) {
    webAudioReady = false
    plog('webaudio:fail', { error: String((error as Error)?.message || error) })
  }
}

/**
 * Reanuda el grafo SI YA EXISTE. Nunca lo crea.
 *
 * Es la mitad del arreglo del Bluetooth. Antes esto llamaba a `initAudioGraph()` sin más, y
 * como se invoca desde `play()`, el resume de iOS y varios caminos de recuperación, el grafo
 * acababa montándose en sesiones SIN un solo crossfade — capturando la salida del elemento
 * (irreversible) y fijándola al dispositivo del momento, normalmente el altavoz interno.
 * Conectar Bluetooth después ya no cambiaba nada: el audio seguía saliendo por el contexto.
 *
 * Ahora crear los nodos es una operación aparte y explícita: `ensureAudioGraphForFade`, que
 * solo llama el arranque de un cruce.
 */
const ensureAudioGraphResumed = async () => {
  if (!ENABLE_WEB_AUDIO_CROSSFADE) return
  // Sin nodos todavía no hay nada que reanudar: crear aquí sería exactamente el bug.
  if (!audioCtx) return
  await initAudioGraph()
}

/**
 * Monta el grafo porque AHORA se necesita una rampa de volumen.
 *
 * Se llama al arrancar un crossfade y en ningún otro sitio. En ese instante la reproducción
 * ya está activa y —en iOS— la app en primer plano, así que el usuario ya conectó su
 * Bluetooth y el `AudioContext` se crea sobre el dispositivo correcto.
 *
 * Devuelve si el grafo quedó utilizable. Si no, el motor degrada solo a corte limpio
 * (`canRunCrossfade`), que es audible y honesto.
 */
const ensureAudioGraphForFade = async (): Promise<boolean> => {
  if (!ENABLE_WEB_AUDIO_CROSSFADE) return false
  if (graphReroutedDirect) return false
  if (!webAudioReady) {
    plog('webaudio:lazy-init', { reason: 'crossfade-start', hadContext: !!audioCtx })
  }
  await initAudioGraph()
  return webAudioReady
}

/**
 * CAMBIO DE DISPOSITIVO DE SALIDA (Bluetooth conectado/desconectado, AirPlay, auriculares).
 *
 * Es el caso que el grafo perezoso no cubre por sí solo: si el usuario conecta unos
 * auriculares DESPUÉS de que el grafo se montara, el `AudioContext` se queda con la ruta
 * anterior y el audio sigue saliendo por donde estaba (o se queda mudo).
 *
 * iOS no expone un evento de cambio de ruta a la web, pero sí uno equivalente y fiable: al
 * cambiar de dispositivo el sistema PAUSA los elementos multimedia (la misma señal que usa
 * para "se desconectaron los auriculares, no sigas sonando en el altavoz"). Y en Safari el
 * `AudioContext` suele cambiar su `sampleRate` al reengancharse a otra salida — dos pistas
 * que juntas permiten detectarlo sin API específica.
 *
 * LA REPARACIÓN NUNCA CIERRA EL CONTEXTO. Una versión anterior lo cerraba para "recrearlo
 * sobre el dispositivo nuevo", partiendo de una premisa FALSA: que al perder el contexto los
 * elementos vuelven a su ruta nativa. No es así — el OJO de `teardownAudioGraph` lo advierte
 * desde siempre: un elemento capturado por `createMediaElementSource` queda atado a ese
 * contexto DE POR VIDA; cerrarlo lo deja mudo hasta recargar la app.
 *
 * Consecuencia real en device: al desbloquear, iOS renegocia la ruta, el `sampleRate` cambia,
 * el cierre se disparaba y la SIGUIENTE pista arrancaba con el contador corriendo y cero
 * sonido — y sin crossfade, porque el grafo tampoco podía remontarse (`skip-recapture`).
 *
 * Lo único seguro y suficiente: `resume()` sobre el contexto VIVO (iOS re-enruta un contexto
 * corriendo al dispositivo actual) y reasentar las ganancias. Nada de tirar el grafo.
 */
const recoverGraphRouting = (reason: string) => {
  if (!audioCtx || graphReroutedDirect) return
  plog('webaudio:route-recover', {
    reason,
    state: String(audioCtx.state),
    sampleRate: audioCtx.sampleRate,
  })
  void audioCtx.resume().catch(() => {})
  ensureEngineAudible(activeEngine)
  setEngineVolume(activeEngine === 'A' ? 'B' : 'A', 0)
}

/** `sampleRate` del contexto en la última comprobación. Un cambio delata que Safari
 *  reenganchó el audio a otra salida (típico al conectar Bluetooth). */
let lastKnownSampleRate: number | null = null

// Lee el estado de red del navegador para correlacionar los fallos de streaming con la
// conexión. `connection` es la Network Information API (Android/Chrome; en iOS/Safari no
// existe, y entonces solo tenemos `onLine`). No detecta Bluetooth —ninguna API web lo hace—
// pero sirve para saber si un `passive:rebuffer readyState:0` coincide con red caída/lenta.
const readNetworkInfo = () => {
  const nav = typeof navigator !== 'undefined' ? (navigator as any) : null
  const conn = nav?.connection || nav?.mozConnection || nav?.webkitConnection || null
  return {
    onLine: nav?.onLine ?? null,
    effectiveType: conn?.effectiveType ?? null,
    downlink: conn?.downlink ?? null,
  }
}

/** Comprueba si la salida cambió y, en tal caso, recupera la ruta SIN tirar el grafo. */
const checkAudioOutputChanged = (reason: string) => {
  if (!audioCtx || !webAudioReady) return
  const rate = audioCtx.sampleRate
  if (lastKnownSampleRate === null) {
    lastKnownSampleRate = rate
    // Primera observación: deja constancia de la salida inicial y su interpretación.
    plog('audio:output-route', {
      reason: `${reason}:initial`,
      sampleRate: rate,
      // Lo MÁXIMO que la web permite inferir sobre la salida: 48000 = altavoz interno del
      // iPhone; distinto (típ. 44100) = salida externa, casi siempre Bluetooth o auriculares.
      // NO es el modelo del dispositivo ni confirma que el audio salga por ahí (iOS no lo
      // expone a la web), pero sí es un proxy fiable de "hay salida externa conectada".
      likelyExternalOutput: rate !== 48000,
      network: readNetworkInfo(),
    })
    return
  }
  if (rate !== lastKnownSampleRate) {
    // CAMBIO DE SALIDA — lo más cercano a "se conectó/desconectó un Bluetooth" que la PWA
    // puede detectar. Un salto 48000→44100 = probablemente conectaste BT/auriculares;
    // 44100→48000 = los quitaste. Se loguea con el estado de red para ver si un cambio de
    // salida coincide con los fallos de streaming.
    plog('audio:output-route', {
      reason: `${reason}:changed`,
      from: lastKnownSampleRate,
      to: rate,
      likelyExternalOutput: rate !== 48000,
      network: readNetworkInfo(),
    })
    lastKnownSampleRate = rate
    recoverGraphRouting(reason)
  }
}

/**
 * Recupera la ruta de audio tras la interrupción de OTRA APP, sin intentar medir si hace
 * falta.
 *
 * POR QUÉ NO SE MIDE: el `AnalyserNode` está colgado de los GainNode, o sea ANTES del
 * `destination`. Mide lo que entra al grafo, no lo que sale al hardware. Cuando otra app
 * (un vídeo, una nota de voz) se apropia de la sesión y iOS desconecta el destino, el
 * analizador sigue viendo señal plena mientras el usuario no oye nada. La web no expone
 * ninguna API que distinga eso — no es cuestión de calibrar mejor.
 *
 * QUÉ SE HACE: `recoverGraphRouting` — `resume()` del contexto vivo + reasentar ganancias.
 * NUNCA se cierra el contexto: los elementos capturados por `createMediaElementSource`
 * quedarían mudos de por vida (ver el OJO de `teardownAudioGraph`; una versión anterior
 * cerraba aquí y ese era el silencio reportado tras volver de otra app).
 *
 * Solo actúa si hubo interrupción registrada Y el audio sigue reproduciéndose: si el usuario
 * pausó, no hay nada que reparar.
 */
const rebuildGraphAfterForeignAudio = (reason: string) => {
  if (!audioCtx || !webAudioReady || graphReroutedDirect) return
  if (iosAudioInterruptedAtMs <= 0) return
  const active = getActive()
  if (active.paused) return
  plog('webaudio:rebuild-after-foreign-audio', {
    reason,
    sinceInterruptionMs: Date.now() - iosAudioInterruptedAtMs,
  })
  recoverGraphRouting(reason)
}


/**
 * RECONSTRUYE LA CADENA DE AUDIO ENTERA: elementos NUEVOS + AudioContext NUEVO.
 *
 * ── El problema que resuelve ──
 * Cuando otra app se lleva la sesión, iOS deja el AudioContext en un estado del que
 * `resume()` NO lo recupera de verdad: el estado pasa a `running`, el elemento avanza y el
 * `AnalyserNode` mide señal plena — pero al altavoz no llega nada. En el log del device:
 *
 *   12:34:39 webaudio:route-recover {"state":"suspended"} → webaudio:resumed {"running"}
 *   12:34:43 watchdog:stall-recover {"A", at:96.22}
 *   12:35:24 el:pause {"A", currentTime:137.47}      ← avanzó 41 s en 41 s, SIN sonido
 *   12:35:27 webaudio:silence-check {"silent":false,"peak":218}
 *
 * El analizador cuelga de los GainNode, o sea ANTES del `destination`: mide lo que entra al
 * grafo, no lo que sale al hardware. Por eso ve señal mientras el usuario no oye nada, y por
 * eso NINGUNA medición desde dentro puede detectarlo.
 *
 * ── Por qué no vale nada más ──
 * `resume()` no basta (probado en device, arriba). Cerrar el contexto tampoco: los elementos
 * capturados por `createMediaElementSource` quedan atados a él DE POR VIDA y se quedarían
 * mudos hasta recargar la app (ver el OJO de `teardownAudioGraph`). Y no se puede mover un
 * nodo a otro contexto ni recapturar un elemento ya capturado.
 *
 * Queda un solo camino: elementos que NUNCA hayan sido capturados, colgados de un contexto
 * NUEVO. Los viejos se abandonan —seguirán atados al contexto muerto— y se quitan del DOM.
 *
 * ── Cuándo se dispara ──
 * Solo al volver a primer plano habiendo visto `interrupted`. En operación normal no corre
 * nunca, así que el riesgo queda acotado al caso en que hoy ya no se oye nada.
 */
/**
 * DESACTIVADA — recuperación NO destructiva en su lugar (`recoverGraphRouting`).
 *
 * Esta función CERRABA el `AudioContext` (`audioCtx.close()` + `audioCtx = null`) y recreaba los
 * elementos. Causaba DOS fallos graves, ambos vistos en device con el coche/Bluetooth
 * (sampleRate 44100) al volver de una nota de voz de WhatsApp:
 *
 *   1. CRASH: tras `audioCtx = null`, el watchdog / `recoverGraphRouting` leían `audioCtx.state`
 *      en paralelo → `null is not an object (evaluating 'state')`. La recuperación crasheaba y
 *      quedaba en silencio.
 *   2. MUDEZ PERMANENTE: `createMediaElementSource` captura el elemento de por vida; cerrar su
 *      contexto lo deja mudo hasta recargar la app. Es exactamente el bug central que esta
 *      sesión eliminó de todas las demás rutas.
 *
 * Los logs prueban que NO hace falta recrear nada: `route-recover {state:"interrupted"}` seguido
 * de `webaudio:resumed` y `silence-check peak:255` — `resume()` recupera el `interrupted`, y el
 * invariante del watchdog insiste hasta que arranca.
 *
 * Se conserva la firma como no-op (registra el motivo y delega en la recuperación no destructiva)
 * para no romper llamadores externos; no vuelve a cerrar el contexto ni a recrear elementos.
 */
export const rebuildAudioPipeline = async (reason: string) => {
  if (typeof document === 'undefined') return
  plog('webaudio:pipeline-rebuild-skipped', { reason, note: 'non-destructive-recovery' })
  recoverGraphRouting(`pipeline-rebuild:${reason}`)
  await ensureAudioGraphResumed().catch(() => {})
}

// OJO: cerrar el AudioContext acá sería un error grave. `createMediaElementSource`
// re-enruta el elemento hacia el grafo de forma PERMANENTE e irreversible: una vez
// conectado, su salida ya no va a los altavoces sino al nodo. Si se cierra el contexto,
// el elemento se queda mudo para siempre y no hay forma de recuperarlo sin recargar.
//
// Por eso el teardown solo marca el grafo como no usable (las rampas vuelven a
// `element.volume`) y deja los nodos vivos y conectados. Es la diferencia entre degradar
// y romper.
const teardownAudioGraph = () => {
  webAudioReady = false
  // Los nodos se dejan a ganancia plena: si se abandonan a mitad de un fade, el audio
  // quedaría atenuado o mudo sin que nada lo vuelva a subir.
  try {
    if (gainNodeA) gainNodeA.gain.value = 1
    if (gainNodeB) gainNodeB.gain.value = 1
  } catch {}
}

// PALANCA MANUAL DE DIAGNÓSTICO — NO CABLEAR A NINGUNA RUTA AUTOMÁTICA.
//
// Desactiva el grafo en caliente y devuelve el volumen al elemento. Existe para poder
// abandonarlo desde la consola si en device resultara que el AudioContext tumba la
// reproducción con la pantalla bloqueada, sin recargar la app ni desplegar otra versión.
//
// POR QUÉ NO TIENE LLAMADORES AUTOMÁTICOS. Es IRREVERSIBLE: `graphReroutedDirect` no se
// limpia nunca y `createMediaElementSource` no se puede rehacer. Tuvo cuatro
// (`interrupted-silent-output`, `silent-graph-after-interruption`,
// `audio-frozen-in-background`, `resume-failed`) y las cuatro se disparaban ante estados
// RECUPERABLES —un contexto `suspended` tras abrir otra app—, con este resultado:
//   · iOS     → sin `element.volume` escribible, silencio permanente. Solo se curaba
//               cerrando la PWA en segundo plano y reabriéndola.
//   · Android → sin mudez, pero el crossfade de potencia constante degradaba a rampa de
//               elemento durante el resto de la sesión, sin aviso.
// Y de propina desarmaba el invariante de audibilidad del watchdog, que exige `hasGraph`.
//
// Hoy todas esas rutas usan `recoverGraphRouting`. Si aparece un caso nuevo que parezca
// pedir esto, casi siempre la respuesta correcta es insistir con `resume()`.
const disableWebAudioGraph = (reason: string) => {
  if (!webAudioReady) return
  plog('webaudio:disabled', { reason })

  // Punto crítico: `createMediaElementSource` desvía la salida del elemento hacia el
  // grafo de forma PERMANENTE. Marcar `webAudioReady = false` deja de escribir en el
  // gain, pero el audio SIGUE saliendo por el nodo — así que si el nodo está mudo, el
  // elemento se queda mudo por más que se abandone el grafo.
  //
  // La única forma de recuperar el sonido es reconstruir la ruta: desconectar el source
  // de la cadena rota y conectarlo DIRECTO al destino, saltándose el gain. El elemento
  // vuelve a oírse; lo que se pierde es el control de volumen por software.
  try {
    for (const [source, gain] of [
      [mediaSourceA, gainNodeA],
      [mediaSourceB, gainNodeB],
    ] as const) {
      if (!source) continue
      try { source.disconnect() } catch {}
      try { gain?.disconnect() } catch {}
      if (audioCtx) source.connect(audioCtx.destination)
    }
    graphReroutedDirect = true
    plog('webaudio:rerouted-direct', {})
  } catch (error) {
    plog('webaudio:reroute-failed', { error: String((error as Error)?.message || error) })
  }

  teardownAudioGraph()
  ensureEngineAudible(activeEngine)
}

const setEngineVolume = (engine: 'A' | 'B', value: number, options?: { rampMs?: number }) => {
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
      const rampMs = options?.rampMs ?? 0
      if (rampMs > 0) {
        // INTERPOLACIÓN EN HARDWARE — esto es lo que hace que el fundido "se sienta".
        //
        // `setValueAtTime` aplica un salto INSTANTÁNEO de ganancia en cada tick: con la
        // rampa a 40 Hz son 40 escalones por segundo, y en la parte baja de la curva
        // (donde el oído distingue mejor las diferencias) esos escalones se perciben como
        // una bajada a tirones.
        //
        // `linearRampToValueAtTime` interpola muestra a muestra dentro del propio motor de
        // audio: entre un tick y el siguiente el volumen recorre TODOS los valores
        // intermedios a 44.100 Hz, no 1. El resultado es una caída continua de verdad.
        //
        // `cancelScheduledValues` + anclar el valor actual evita que dos rampas encimadas
        // (un cruce cancelado a mitad) dejen la ganancia interpolando hacia un destino
        // viejo.
        const now = audioCtx.currentTime
        gain.gain.cancelScheduledValues(now)
        gain.gain.setValueAtTime(gain.gain.value, now)
        gain.gain.linearRampToValueAtTime(effectiveValue, now + rampMs / 1000)
      } else {
        // Sin rampa: corte seco inmediato. Es lo que quieren los llamantes que ponen el
        // volumen a 1 o a 0 de golpe (finalizar cruce, silenciar el saliente, recuperar
        // audibilidad), donde interpolar añadiría un fundido que nadie pidió.
        gain.gain.cancelScheduledValues(audioCtx.currentTime)
        gain.gain.setValueAtTime(effectiveValue, audioCtx.currentTime)
      }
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

// El motor de crossfade. Vive acá (y no dentro del store) porque los elementos de
// audio también son de módulo: el crossfade tiene que sobrevivir a cualquier re-render.
// La ganancia se delega a `setEngineVolume` para no perder el grafo de WebAudio ni el
// piso de 0.0001 que iOS necesita en background.
const crossfadeEngine = new CrossfadeEngine({
  elements: { A: audioA, B: audioB },
  isHidden: () => typeof document !== 'undefined' && document.hidden,
  isIOS: () => isIOSDevice(),
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  log: plog,
  // El motor pasa `rampMs` solo en los pasos de una rampa viva; se traduce a la
  // interpolación por hardware de `setEngineVolume`. Sin `rampMs` (ajustes secos: fijar 1
  // o 0 al cerrar) el volumen salta, que es justo lo que esos llamantes quieren.
  applyGain: (engine, gain, rampMs) => setEngineVolume(engine, gain, { rampMs }),
})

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

const stopMix = (options?: { keepRunningTransition?: boolean }) => {
  // `keepRunningTransition` lo pasan los caminos que NO son un salto de pista: reanudar
  // tras desbloquear, recuperarse de una interrupción, etc. Ahí abortar el cruce es
  // justamente lo que lo rompe — en el log del device se veía `xfade:cancel` matando una
  // transición sana justo en el `visibility:false`, dejando la música cortada.
  if (options?.keepRunningTransition && (isMixing || crossfadeEngine.isTransitioning())) {
    plog('mix:keep-running', { isMixing })
    return
  }
  mixSessionNonce++
  // Corta cualquier rampa viva del motor. Sin esto, una transición huérfana seguiría
  // escribiendo volumen sobre una pista que ya no le corresponde (salto manual del
  // usuario a mitad de un cruce).
  crossfadeEngine.cancel('stopMix')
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
  // La espera puede expirar sin excepción: iOS emite `suspend` en cuanto tiene la
  // cabecera de un elemento pausado y deja de descargar, así que el pasivo se queda en
  // `readyState: 1` (HAVE_METADATA) indefinidamente.
  //
  // Eso hay que PROPAGARLO. Si se traga en silencio, `nextPrepareKey` queda marcado como
  // preparado y ningún reintento vuelve a mirar este elemento: al llegar el borde —ya con
  // la pantalla bloqueada, cuando iOS no deja pedir datos— no hay nada que cruzar. En
  // device se vio como 17 minutos de pasivo vacío y un cambio seco de pista.
  if (passive.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    plog('prefetch:not-buffered', { engine, readyState: passive.readyState })
    throw new Error(`passive ${engine} stalled at readyState ${passive.readyState}`)
  }
}

/**
 * ¿La pista cargada en el elemento pasivo sigue siendo la que toca reproducir?
 *
 * Pura y exportada para poder testear la regla sin un cruce vivo (ver playerStore.test.ts).
 *
 * EL BUG QUE RESUELVE: al reordenar una playlist, `syncQueueOrder` actualizaba `queue` y
 * `queueIndex`, y el comentario daba por hecho que "el orden se lee de la cola en cada
 * transición". Eso es falso en cuanto hubo PREFETCH: la siguiente pista ya se cargó en el
 * elemento pasivo con el orden VIEJO, y el cruce reproduce lo que está en el ELEMENTO, no
 * lo que dice la cola. Resultado: tras reordenar, la pista que sonaba a continuación era la
 * del orden anterior — "toma su posición anterior" en vez de respetar el orden nuevo.
 *
 * Se compara por IDENTIDAD de pista, que es lo que de verdad determina qué se va a oír.
 */
export const isPreparedTrackStillNext = (input: {
  /** Identidad de la pista cargada en el pasivo (`loadedTrackIdentityA/B`). */
  loadedIdentity: string
  /** Identidad de la pista que sigue según la cola VIVA. */
  expectedIdentity: string
}): boolean => {
  // Sin información de lo cargado no se puede afirmar que esté mal: el guard no opina y
  // deja seguir. Invalidar aquí abortaría cruces legítimos (mismo criterio que el guard de
  // `handleEnded`, donde una identidad vacía tampoco descarta el evento).
  if (!input.loadedIdentity) return true
  return input.loadedIdentity === input.expectedIdentity
}

/**
 * El pasivo lleva una pista distinta a la esperada. ¿Qué se hace con el cruce?
 *
 * Pura y exportada para poder testear la regla (ver playerStore.test.ts).
 *
 * EL DEADLOCK QUE RESUELVE: el guard `abort-stale-order` abortaba y confiaba en que
 * `triggerPrefetch` recargaría el pasivo con la pista correcta. Pero en BACKGROUND eso es
 * imposible —`prepareTrackOnPassive` hace `load()`, que le roba la media session al que
 * suena— así que el pasivo se quedaba igual y el tick de 250 ms repetía el aborto
 * indefinidamente. En device: 44 abortos seguidos, ningún crossfade, y la pista acabó
 * cayendo en `xfade:bg-fallback-next`.
 *
 * LA SALIDA: lo cargado ya está listo y sonando bien. Si esa pista SIGUE EN LA COLA, se cruza
 * a ella y se corrige `queueIndex` a su posición real — la música no se detiene y el orden se
 * respeta a partir de la siguiente. Solo se aborta si la pista cargada ya no pertenece a la
 * cola: ahí sí sería reproducir algo que el usuario quitó.
 */
export const resolveStalePassiveCrossfade = (input: {
  /** Índice del pasivo en la cola viva, o -1 si ya no está. */
  loadedIndexInQueue: number
  /** Se puede recargar el pasivo (foreground). En background está prohibido. */
  canReloadPassive: boolean
}): 'use-loaded' | 'reload' | 'abort' => {
  // En foreground se puede corregir de verdad: recargar la pista correcta es lo ideal.
  if (input.canReloadPassive) return 'reload'
  // En background, cruzar a lo que ya está cargado es mejor que no cruzar nada...
  if (input.loadedIndexInQueue >= 0) return 'use-loaded'
  // ...salvo que esa pista ya no esté en la cola.
  return 'abort'
}

/**
 * Suelta el prefetch del elemento pasivo si ya no corresponde al orden vigente.
 *
 * Lo llaman `syncQueueOrder` y `syncQueueTracks`: sin esto, la contabilidad
 * (`nextPrepareKey`/`nextPreparePromise`) sigue apuntando a la preparación del orden viejo
 * y `startMix` la reutiliza tal cual (`alreadyPrepared`), cruzando a la pista equivocada.
 *
 * Soltar la clave basta: `triggerPrefetch` vuelve a preparar la pista correcta en cuanto se
 * le llame, y el elemento pasivo se reasigna ahí. No se toca el elemento ACTIVO en ningún
 * caso — la canción que suena no se interrumpe al reordenar, que es el requisito.
 */
const invalidatePreparedNextIfStale = (state: PlayerState) => {
  if (state.queue.length <= 1) return
  const passiveEngine: 'A' | 'B' = activeEngine === 'A' ? 'B' : 'A'
  const loadedIdentity = passiveEngine === 'A' ? loadedTrackIdentityA : loadedTrackIdentityB
  const nextTrack = state.queue[(state.queueIndex + 1) % state.queue.length]
  if (!nextTrack) return

  if (isPreparedTrackStillNext({
    loadedIdentity,
    expectedIdentity: getTrackIdentity(nextTrack),
  })) return

  plog('prefetch:invalidated-by-reorder', {
    engine: passiveEngine,
    loaded: loadedIdentity,
    expected: nextTrack.title,
  })
  nextPrepareKey = null
  nextPreparePromise = null
}

const triggerPrefetch = (state: PlayerState, options?: { allowBackground?: boolean }) => {
  // `allowBackground` solo lo pasa `finalizeSwitch`, justo después de completar un cruce.
  // En ese instante el elemento a preparar es el que ACABA DE SALIR: está pausado y sin
  // sesión de audio, mientras el entrante ya suena con su fuente cargada. Prepararlo no
  // le roba nada a nadie.
  //
  // Es la diferencia con el intento fallido de julio, que hacía `load()` sobre el pasivo
  // MIENTRAS el activo sonaba y con la pantalla ya bloqueada — eso sí detenía la música.
  //
  // Sin esta cadena, el crossfade en background solo funciona 2 canciones: al tercer
  // borde el pasivo nunca se preparó (visto en device: `xfade:bg-path` repitiéndose sin
  // avanzar hasta que el usuario desbloqueaba el teléfono).
  if (!options?.allowBackground) {
    if (!canUseDualAudioOnCurrentSurface()) return
    if (typeof document !== 'undefined' && document.hidden) return
  }
  if (state.queue.length <= 1) return
  // Antes esto se saltaba durante la reproducción continua, porque el horneado dueño
  // del elemento ocioso lo usaba para bufferear la ventana siguiente. Con el motor en
  // vivo pasa lo contrario: preparar la próxima pista en el elemento ocioso es
  // EXACTAMENTE lo que hace posible el cruce sin hueco.

  // Only prefetch for folders where the user explicitly enabled crossfade.
  // A scoped value of 0 must stay as normal sequential playback.
  if (!state.crossfadeSec || state.crossfadeSec <= 0) return

  // Segundo punto de montaje del grafo, para el caso que `prewarmNextForCrossfade` no cubre:
  // ahí se sale si `document.hidden`, y esta función SÍ corre en background (la llama
  // `finalizeSwitch` tras cada cruce). Sin esto, una sesión que empieza a cruzar ya oculta
  // se quedaría sin grafo y sin rampas.
  //
  // Es idempotente y barato: si el grafo ya existe, `initAudioGraph` no hace nada.
  void ensureAudioGraphForFade()

  const nextIdx = (state.queueIndex + 1) % state.queue.length
  const nextTrack = state.queue[nextIdx]

  const passiveEngine: 'A' | 'B' = activeEngine === 'A' ? 'B' : 'A'
  const prepareKey = `${passiveEngine}:${getTrackKey(nextTrack)}`
  if (nextPrepareKey === prepareKey && nextPreparePromise != null) return

  // Salvaguarda: `prepareTrackOnPassive` hace `load()` y baja el volumen a 0. Si por
  // cualquier desajuste el "pasivo" resultara ser el elemento que está sonando, esto
  // cortaría el audio en seco. Nunca debería pasar —el pasivo se deriva de
  // `activeEngine`— pero el coste de comprobarlo es nulo y el de equivocarse es una
  // clase en silencio.
  const passiveElement = passiveEngine === 'A' ? audioA : audioB
  if (!passiveElement.paused) {
    plog('prefetch:skip', { reason: 'passive-is-playing', engine: passiveEngine })
    return
  }

  nextPrepareKey = prepareKey
  // Pista nueva en el pasivo: el espaciado de reintentos vuelve a empezar desde 1 s.
  passiveRebufferAttempts = 0
  lastPassiveRebufferAtMs = 0
  nextPreparePromise = prepareTrackOnPassive(passiveEngine, nextTrack)
    .catch(() => {
      // Se sueltan CLAVE y PROMESA: dejar la promesa de una preparación fallida viva
      // mantiene una referencia muerta y confunde a cualquier lector del estado. Con
      // ambas en null el siguiente intento arranca limpio.
      nextPrepareKey = null
      nextPreparePromise = null
    })
}

// Red de seguridad del prewarm.
//
// La preparación de la siguiente pista la hace `triggerPrefetch` **al arrancar cada
// canción** (y al cerrar cada transición), que es lo que garantiza que el pasivo esté
// listo mucho antes de que el usuario bloquee la pantalla. Esto de acá solo cubre el
// caso en que aquello no llegó a correr o falló: si al acercarse el borde el pasivo
// sigue sin fuente, se intenta una vez más mientras la app esté visible.
//
// Importa que sea así porque `handleTimeUpdate` NO corre con la pantalla bloqueada: si
// la preparación dependiera solo de este tick, un bloqueo temprano la dejaría sin hacer
// y el borde acabaría reasignando `src` — los 1,6-3,7 s de silencio medidos en device.
const prewarmNextForCrossfade = (state: PlayerState, remainingSec: number) => {
  if (!state.crossfadeSec || state.crossfadeSec <= 0) return
  // Margen sobre el crossfade configurado: hay que llegar ANTES de que empiece el cruce,
  // no justo encima. Con 30 s de crossfade, esto entra a los 45 s del final.
  if (remainingSec > state.crossfadeSec + CROSSFADE_PREWARM_SEC) return
  // El guard de superficie sigue: preparar el pasivo YA bloqueado le roba la sesión de
  // audio al que suena (probado en device). La apuesta es llegar antes del bloqueo.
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

  // EL GRAFO SE MONTA AQUÍ, no en `startMix`.
  //
  // Este es el sitio correcto por dos razones: corre ANTES del borde (hay tiempo de sobra
  // para una operación asíncrona) y no toca el estado del mix, así que no puede interferir
  // con el auto-desatasco.
  //
  // Ponerlo en `startMix` fue un error y causó un DEADLOCK: `startMix` es síncrona, así que
  // lanzaba el montaje con `void` y seguía dejando `mixStartPromise`/`isCrossfadePending`
  // puestos; el tick siguiente (250 ms) reentraba, veía el motor sin transicionar, lo tomaba
  // por basura (`xfade:stale-state-cleared`) y abortaba el cruce a medias — en bucle, cada
  // 250 ms, sin un solo `xfade:start`. Visto en device con el orden
  // YouTube → local → YouTube → DJ → local → YouTube.
  //
  // Sigue cumpliendo el propósito del grafo perezoso: solo se crea cuando de verdad va a
  // haber un cruce (este prewarm solo corre con `crossfadeSec > 0` y cerca del borde), y con
  // la reproducción ya activa en primer plano, o sea con la salida de audio ya establecida.
  void ensureAudioGraphForFade()

  nextPrepareKey = prepareKey
  // Pista nueva en el pasivo: el espaciado de reintentos vuelve a empezar desde 1 s.
  passiveRebufferAttempts = 0
  lastPassiveRebufferAtMs = 0
  nextPreparePromise = prepareTrackOnPassive(passiveEngine, nextTrack)
    .catch(() => {
      // Se sueltan CLAVE y PROMESA: dejar la promesa de una preparación fallida viva
      // mantiene una referencia muerta y confunde a cualquier lector del estado. Con
      // ambas en null el siguiente intento arranca limpio.
      nextPrepareKey = null
      nextPreparePromise = null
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

  const recoverActivePlayback = async (reason: string, options?: { allowBackground?: boolean }) => {
    // En background NO se toca el elemento... salvo el caso seguro explícito: está vacío
    // (readyState:0) y clavado hace mucho, así que un `load()` no corta ningún stream en curso
    // (no hay ninguno) y es la única forma de evitar que iOS mate la app. Ese caso llega con
    // `allowBackground: true` desde el watchdog.
    if (typeof document !== 'undefined' && document.hidden && !options?.allowBackground) return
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

      // ¿HACE FALTA RECARGAR, O BASTA CON DARLE PLAY?
      //
      // `load()` DESCARTA EL BUFFER y vuelve a pedir el archivo a la red desde cero. Eso es
      // lo correcto cuando el elemento está roto o vacío, y es exactamente lo que NO hay que
      // hacer cuando solo está pausado con sus datos intactos: se tira todo lo bufferizado,
      // se salta a `safeTime` y se llama a `play()` sobre un elemento sin datos suficientes.
      //
      // El síntoma reportado sale de ahí: ves un vídeo, vuelves a la app y el audio "se
      // queda pegado" —un trocito repitiéndose en bucle mientras la red rellena— y se
      // arregla solo a los pocos segundos, en cuanto vuelve a haber buffer.
      //
      // Con datos suficientes se reanuda sin tocar la fuente, que es lo que iOS hace con
      // cualquier reproductor: el elemento estaba pausado, no averiado.
      if (!needsSourceReloadToRecover({
        readyState: active.readyState,
        hasError: !!active.error,
        networkState: active.networkState,
      })) {
        plog('recover:resume-without-reload', {
          reason,
          engine: activeEngine,
          readyState: active.readyState,
        })
        // UN STALL NO SE CURA CON `play()` A SECAS.
        //
        // Si el elemento se quedó CLAVADO —dice `playing` pero `currentTime` no avanza—
        // llamar a `play()` sobre algo que ya se cree reproduciendo no hace nada: la promesa
        // resuelve al instante y el elemento sigue igual. Es el caso del watchdog, donde
        // llegamos precisamente porque el tiempo no avanza.
        //
        // El micro-seek reengancha el pipeline de decodificación sin recargar la fuente: se
        // conserva el buffer (nada de `load()`) y basta un salto imperceptible para que el
        // elemento vuelva a pedir muestras. Es lo mismo que hace `nudgeIOSAudioPipeline`.
        if (reason === 'watchdog-stalled' && !active.paused) {
          try {
            active.currentTime = Math.max(clipStart, active.currentTime + 0.01)
          } catch {}
        }
        await active.play()
        set({ isPlaying: true, isBuffering: false })
        return
      }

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

  const handleTimeUpdate = (engine: 'A' | 'B') => () => {
    // LA BARRA LA DICTA QUIEN SE ESTÁ OYENDO, no siempre el motor "activo".
    //
    // Durante un cruce `activeEngine` sigue apuntando al SALIENTE, así que este handler
    // descartaba los `timeupdate` del entrante y la barra avanzaba con la canción vieja
    // durante todo el crossfade. Al cerrarse, `finalizeSwitch` la corregía de golpe: con 10 s
    // de cruce sobre una pista de 180 s, la barra recorría 170→180 mientras la nueva ya
    // llevaba 10 s sonando, y entonces saltaba a 10. Es el desfase reportado.
    //
    // A partir del punto medio del cruce manda el entrante (mismo criterio por ganancia real
    // que `settleCrossfadeOnInterruption`), así la barra acompaña lo que suena y llega al
    // cierre ya sincronizada, sin salto.
    //
    // Solo se desvía la ESCRITURA DEL PROGRESO. Todo lo demás de esta función —crossfade,
    // buffering, watchdog— sigue operando sobre el motor activo, sin cambios.
    const incomingEngine: 'A' | 'B' = activeEngine === 'A' ? 'B' : 'A'
    const incomingEl = incomingEngine === 'A' ? audioA : audioB
    const gainOf = (e: 'A' | 'B') => getGainNode(e)?.gain.value ?? (e === activeEngine ? 1 : 0)
    const progressFollowsIncoming = shouldProgressFollowIncoming({
      isCrossfading: isMixing || crossfadeEngine.isTransitioning(),
      incomingGain: gainOf(incomingEngine),
      outgoingGain: gainOf(activeEngine),
      incomingIsPlaying: !incomingEl.paused && !!incomingEl.src,
    })

    // El entrante solo escribe la barra mientras domina; el resto de su tick se descarta.
    if (activeEngine !== engine) {
      if (!progressFollowsIncoming || engine !== incomingEngine) return
      const liveState = get()
      const incomingTrack = liveState.queue[(liveState.queueIndex + 1) % Math.max(1, liveState.queue.length)]
      if (!incomingTrack) return
      const incomingStart = getClipStartSec(incomingTrack)
      const incomingProgress = Math.max(0, incomingEl.currentTime - incomingStart)
      // La DURACIÓN también tiene que ser la de la pista entrante, o la barra mostraría una
      // posición nueva sobre una escala vieja y el porcentaje seguiría mal.
      const incomingDuration = Math.max(
        0,
        (getClipEndSec(incomingTrack) ??
          (parseDuration(incomingTrack.durationRaw) ||
            (Number.isFinite(incomingEl.duration) ? incomingEl.duration : 0))) - incomingStart,
      )
      set({ progress: incomingProgress, duration: incomingDuration || liveState.duration })
      // Y el lockscreen, con el mismo par posición/duración: si no, la Dynamic Island queda
      // desfasada igual que la barra con el teléfono bloqueado.
      const tickMs = Date.now()
      if (tickMs - lastPositionStateSyncAt >= 900) {
        lastPositionStateSyncAt = tickMs
        setMediaSessionPositionState(
          incomingProgress,
          incomingDuration || liveState.duration || 0,
          incomingEl.playbackRate || 1,
        )
      }
      return
    }
    const audio = getActive()
    const state = get()
    const track = state.currentTrack

    // During a crossfade, we don't want the slider to rapidly jump to 0.
    // We let the active audio dictate progress until the fade completes.
    const clipStart = getClipStartSec(track)
    const audioDuration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null
    const effectiveEnd = getTrackEffectiveEndSec(track, audioDuration, state.duration || 0, isLocalBlobSource(audio))
    const maxProgress = effectiveEnd !== null ? Math.max(0, effectiveEnd - clipStart) : Number.POSITIVE_INFINITY
    const clipProgress = Math.max(0, audio.currentTime - clipStart)
    const boundedProgress = Math.min(clipProgress, maxProgress)
    // Cuando el entrante ya domina, es ÉL quien escribe la barra (arriba). El saliente deja
    // de hacerlo para no pisarla con su propio tiempo, que va hacia el final de otra pista.
    if (!progressFollowsIncoming) state.setProgress(boundedProgress)
    // Range-based DJ streams may emit a late `stalled` event after playback has
    // already resumed. A progressing media element is authoritative: clear the
    // spinner instead of leaving "Cargando audio" stuck on the first track.
    if (state.isBuffering && !audio.paused && audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      set({ isBuffering: false })
    }
    applyBackgroundFadeInIfNeeded(state, audio, boundedProgress)
    const nowMs = Date.now()
    // Ídem con la pantalla bloqueada: empujar la posición del saliente dejaría la Dynamic
    // Island y el lockscreen desfasados exactamente igual que la barra. Mientras el entrante
    // domina, quien publica la posición es él (arriba), no este tick.
    if (nowMs - lastPositionStateSyncAt >= 900 && !progressFollowsIncoming) {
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

      // El pasivo puede quedar sonando por su cuenta (iOS lo reanuda al desbloquear).
      // Si eso pasa fuera de un cruce, hay que pararlo ANTES de intentar el siguiente:
      // con el pasivo ocupado, `startMix` no puede usarlo y el ciclo se corta.
      if (!passiveAudio.paused && !isMixing && !isCrossfadePending && !crossfadeEngine.isTransitioning()) {
        plog('idle:stop-phantom', { engine: activeEngine === 'A' ? 'B' : 'A', at: passiveAudio.currentTime })
        try {
          passiveAudio.pause()
        } catch {}
        setEngineVolume(activeEngine === 'A' ? 'B' : 'A', 0)
      }

      prewarmNextForCrossfade(state, remaining)
      if (isBackground) {
        if (remaining <= effectiveCrossfadeSec + CROSSFADE_START_HEADROOM_SEC && remaining > 0.05) {
          // Si el pasivo YA quedó preparado desde foreground, el cruce es solo volumen:
          // no se toca `src`, no hay red y no hay nada que abrir. Eso sí sobrevive al
          // lockscreen — lo que iOS castiga es CARGAR una fuente en background, no
          // reproducir una que ya estaba lista.
          //
          // La ruta prohibida es la contraria: `prepareTrackOnPassive` bloqueado (hace
          // `load()`, que le roba la sesión al que suena). Por eso solo se toma este
          // camino cuando el elemento ya está listo, nunca preparándolo aquí.
          const passiveReady =
            passiveAudio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA && !!passiveAudio.src
          // La línea que dice si el prewarm llegó a tiempo. `overlap-bg` = cruce real
          // bloqueado; `fade-swap` = el pasivo no estaba listo y habrá hueco.
          //
          // Con freno: el tick corre cada 250 ms, así que sin esto un borde que no
          // avanza escribe cientos de líneas idénticas y ahoga el resto del log (pasó
          // en device: ~130 repeticiones tapando la causa real).
          if (Date.now() - lastBgPathLogMs > 3000) {
            lastBgPathLogMs = Date.now()
            plog('xfade:bg-path', {
              path: passiveReady ? 'overlap-bg' : 'fade-swap',
              passiveReadyState: passiveAudio.readyState,
              hasSrc: !!passiveAudio.src,
              crossfadeSec: effectiveCrossfadeSec,
            })
          }
          if (passiveReady) {
            startMix(state, effectiveCrossfadeSec, { allowBackground: true })
            return
          }
          // Sin pasivo listo no hay cruce posible: reasignar `src` acá cuesta 1,6-3,7 s
          // de silencio (medido). Se degrada a fundido + cambio, que es lo que había.
          startBackgroundTransition(state, effectiveCrossfadeSec, remaining)
          return
        }
        // RED DE SEGURIDAD: la pista se acabó y ningún cruce llegó a arrancar. Antes acá
        // había un `return` seco, así que la reproducción se quedaba parada hasta que el
        // usuario desbloqueaba el teléfono — el síntoma reportado. Pase lo que pase con
        // el crossfade, la música tiene que seguir.
        if (effectiveEnd !== null && audio.currentTime >= effectiveEnd - 0.05 && state.isPlaying) {
          plog('xfade:bg-fallback-next', { reason: 'no-crossfade-started' })
          advanceFromTrackEnd('timeupdate')
        }
        return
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

  /**
   * Transición con la pantalla bloqueada. Un SOLO elemento, siempre el que ya tiene la
   * sesión de audio: el motor hace fade-out, cambia la fuente con el volumen en 0 y hace
   * fade-in. El elemento pasivo no se toca — es la regla de oro de iOS en background.
   *
   * No es un solape (dos pistas sonando a la vez es justo lo que iOS no permite acá),
   * pero el empalme cae en silencio y se oye como un cruce en vez de como un corte.
   */
  const startBackgroundTransition = (
    state: PlayerState,
    effectiveCrossfadeSec: number,
    remainingSec: number,
  ) => {
    if (isMixing || isCrossfadePending || mixStartPromise != null) return
    if (!canRunCrossfade()) return
    if (effectiveCrossfadeSec < MIN_EFFECTIVE_CROSSFADE_SEC) return
    if (endAdvanceInFlight) return

    const nextIdx = (state.queueIndex + 1) % state.queue.length
    const nextTrack = state.queue[nextIdx]
    if (!nextTrack) return

    const engine = activeEngine
    const sessionNonce = mixSessionNonce
    // Bloquea el `advanceFromTrackEnd` del final de pista: sin esto, el `ended` del
    // elemento dispararía un next() en mitad del fundido y se oiría el corte igual.
    isMixing = true
    isCrossfadePending = true
    mixStateTouchedAtMs = Date.now()

    // Si el fundido de background termina SIN cargar la fuente entrante (el pasivo llegó
    // vacío y `assignAudioSource` tampoco pudo bufferear), la reproducción se quedaba muerta:
    // el saliente ya terminó, el entrante nunca sonó y NADA avanzaba la cola. Se anota para
    // avanzar en el `.finally`, cuando las banderas de mezcla ya están limpias (avanzar dentro
    // del `.then` se bloquea a sí mismo: `advanceFromTrackEnd` sale si `isMixing`).
    let needsFallbackAdvance = false

    mixStartPromise = crossfadeEngine
      .transitionTo({
        from: engine,
        durationSec: effectiveCrossfadeSec,
        // El fade-out tiene que consumir lo que le queda REALMENTE a la pista: cambiar
        // la fuente la corta en seco, así que ese corte debe caer cuando la canción ya
        // terminó. Sin esto el motor repartía la duración a la mitad y el salto llegaba
        // segundos antes de tiempo — el "se pasó a la siguiente de golpe" reportado.
        fadeOutSec: Math.max(0.15, remainingSec),
        // Corre con el volumen ya en 0: reasignar `src` aborta la reproducción en el
        // acto (media load algorithm), así que el hueco queda tapado por el silencio.
        prepareIncoming: async (_incoming, element) => {
          await assignAudioSource(engine, nextTrack)
          applyClipStartReliably(element, nextTrack)
          try {
            element.currentTime = getClipStartSec(nextTrack)
          } catch {}
          await element.play()
        },
      })
      .then((result) => {
        if (sessionNonce !== mixSessionNonce) return
        if (!result.completed) {
          // El cambio de fuente falló (red caída a mitad de clase; o el pasivo llegó vacío al
          // borde y `assignAudioSource` tampoco pudo bufferear — el caso Bluetooth en
          // background). Se devuelve el volumen al saliente. Pero "seguir su curso normal" NO
          // basta: el saliente ya se terminó, así que sin avanzar la cola la reproducción
          // queda MUERTA (síntoma reportado: "se detiene del todo, no avanza"). Se marca para
          // avanzar a la siguiente en el `.finally`, ya con las banderas de mezcla limpias.
          ensureEngineAudible(engine)
          needsFallbackAdvance = true
          return
        }
        reportCompletedPlay(state.currentTrack)
        set({
          queueIndex: nextIdx,
          currentTrack: nextTrack,
          isPlaying: true,
          isBuffering: false,
          duration: Math.max(
            0,
            (getClipEndSec(nextTrack) ?? parseDuration(nextTrack.durationRaw)) - getClipStartSec(nextTrack),
          ),
          progress: 0,
        })
        setNowPlayingMetadata(nextTrack)
        setMediaSessionPlaybackState(true)
        // Ídem que en el solape: tras reasignar `src` iOS pierde el hilo de qué se está
        // reproduciendo, así que la tarjeta del lockscreen se queda vacía o desfasada.
        // Los reintentos escalonados la recuperan.
        scheduleMediaSessionTransportRefresh()
        // Encadena la siguiente. `allowBackground` porque acá también acaba de terminar
        // una transición: el pasivo está libre y prepararlo no interrumpe al que suena.
        triggerPrefetch(get(), { allowBackground: true })
        prefetchAdjacentForIOS(get())
      })
      .catch(() => {
        if (sessionNonce !== mixSessionNonce) return
        // Excepción a mitad de la transición (p. ej. `assignAudioSource` con fuente imposible):
        // mismo escenario que `!result.completed` — saliente terminado, entrante muerto. Se
        // marca el avance de respaldo igual, para no dejar la reproducción parada.
        ensureEngineAudible(engine)
        needsFallbackAdvance = true
      })
      .finally(() => {
        if (sessionNonce !== mixSessionNonce) return
        isMixing = false
        isCrossfadePending = false
        mixStartPromise = null
        // Con las banderas ya limpias, avanzar a la siguiente si el fundido no cargó la
        // fuente entrante. Sin esto la música se detiene del todo hasta que el usuario
        // desbloquea el teléfono — el corte del crossfade con Bluetooth en background.
        // `advanceFromTrackEnd` trae sus propias guardas (nonce iOS, en-vuelo), así que es
        // seguro llamarlo aquí aunque un cambio de pista del usuario se haya cruzado.
        if (shouldFallbackAdvanceAfterFailedBgFade({
          transitionFailed: needsFallbackAdvance,
          isPlaying: get().isPlaying,
        })) {
          plog('xfade:bg-fallback-next', { reason: 'incoming-source-failed' })
          advanceFromTrackEnd('timeupdate')
        }
      })
  }

  const startMix = (
    state: PlayerState,
    effectiveCrossfadeSec: number,
    options?: { allowBackground?: boolean },
  ) => {
    // El guard existe porque PREPARAR el pasivo en background rompe la sesión de audio.
    // Cuando el llamador ya comprobó que está preparado y sonando, ese riesgo no aplica:
    // acá solo se cruzan volúmenes sobre dos elementos ya cargados.
    if (!options?.allowBackground && !canUseDualAudioOnCurrentSurface()) {
      return
    }
    if (!canRunCrossfade() || mixStartPromise != null || isMixing) {
      // Este `return` era mudo y es donde se atascaba el cruce en background: si
      // `mixStartPromise` o `isMixing` quedan colgados de una transición anterior que no
      // limpió bien, TODOS los bordes siguientes se rechazan en silencio para siempre.
      // En el log del device se veía como `xfade:bg-path` repitiéndose sin un solo
      // `xfade:start`, y la música se paraba hasta desbloquear el teléfono.
      //
      // Auto-desatasco: si el estado dice "mezclando" pero el motor NO tiene ninguna
      // transición viva, es basura de una vuelta anterior. Se limpia y se sigue, en vez
      // de dejar la reproducción muerta.
      if (!crossfadeEngine.isTransitioning()) {
        // FRENO DE REENTRADA. El motor tarda en pasar a "transicionando": entre que se
        // arranca un cruce y que la rampa vive de verdad hay una preparación asíncrona
        // (cargar el pasivo, `play()`), y durante esa ventana `isTransitioning()` es false
        // aunque el cruce esté perfectamente en marcha.
        //
        // Sin freno, el tick de 250 ms reentra, confunde esa preparación con basura, la
        // limpia y aborta el cruce — y vuelve a intentarlo, en bucle. En el log del device
        // se vieron 12 ciclos seguidos de `stale-state-cleared` sin un solo `xfade:start`,
        // hasta que la pista terminó y cayó en `xfade:bg-fallback-next`.
        //
        // Se le da margen a la preparación antes de declararla muerta: si el estado ocupado
        // es RECIENTE, se respeta y se sale (el cruce en curso sigue su camino).
        if (!isMixStateStale({
          isTransitioning: false,
          msSinceTouched: Date.now() - mixStateTouchedAtMs,
        })) {
          plog('xfade:skip', { reason: 'preparing', isMixing, hasPromise: mixStartPromise != null })
          return
        }
        plog('xfade:stale-state-cleared', {
          hadMixStartPromise: mixStartPromise != null,
          isMixing,
          isCrossfadePending,
        })
        mixStartPromise = null
        isMixing = false
        isCrossfadePending = false
      } else {
        plog('xfade:skip', { reason: 'busy', isMixing, hasPromise: mixStartPromise != null })
        return
      }
    }
    if (effectiveCrossfadeSec < MIN_EFFECTIVE_CROSSFADE_SEC) {
      return
    }
    // `let` y no `const`: si el pasivo ya tiene cargada OTRA pista de la cola y estamos en
    // background (donde no se puede recargar), el cruce se redirige a ella en vez de
    // abortar. Ver la red de seguridad del orden, más abajo.
    let nextIdx = (state.queueIndex + 1) % state.queue.length
    let nextTrack = state.queue[nextIdx]
    const active = getActive()
    const passive = getPassive()
    const passiveEngine: 'A' | 'B' = activeEngine === 'A' ? 'B' : 'A'
    const prepareKey = `${passiveEngine}:${getTrackKey(nextTrack)}`

    const sessionNonce = mixSessionNonce
    const finalizeSwitch = () => {
      if (sessionNonce !== mixSessionNonce) return

      // EL ÍNDICE SE RESUELVE AHORA, NO AL ARRANCAR EL CRUCE.
      //
      // `nextIdx` se calculó al entrar en `startMix`, hasta 30 s antes de llegar aquí, sobre
      // el `state` que se recibió por parámetro. Escribirlo tal cual pisa cualquier cambio
      // de cola ocurrido durante el cruce.
      //
      // Así se producía el bucle reportado (orden YouTube → local → YouTube): la pista local
      // terminaba antes de tiempo → `ended` → `next()` avanzaba la cola y arrancaba otro
      // cruce → y el `finalizeSwitch` del cruce viejo, ya en vuelo, escribía su `queueIndex`
      // obsoleto. La cola retrocedía y la local volvía a sonar.
      //
      // Se busca la pista entrante por IDENTIDAD en la cola viva. Si ya no está donde se
      // esperaba, el índice correcto es el suyo real; si desapareció de la cola, este cruce
      // quedó huérfano y no debe escribir nada.
      const liveState = get()
      const liveIdx = liveState.queue.findIndex(
        (item) => getTrackIdentity(item) === getTrackIdentity(nextTrack),
      )
      if (liveIdx < 0) {
        plog('xfade:finalize-stale', { track: nextTrack?.title ?? null, queueLen: liveState.queue.length })
        isCrossfadePending = false
        isMixing = false
        return
      }
      const resolvedIdx = liveIdx

      reportCompletedPlay(get().currentTrack)
      const outgoingEngine = activeEngine
      const outgoingAudio = active
      setEngineVolume(passiveEngine, 1)
      activeEngine = passiveEngine
      // El motor lleva su propio `activeEngine`: si no se le avisa, el siguiente cruce
      // arrancaría desde el elemento equivocado. `adopt` y no `setActiveEngine` porque
      // este último cancela y pondría a 0 el elemento que acaba de quedar sonando.
      crossfadeEngine.adoptActiveEngine(passiveEngine)
      outgoingAudio.pause()
      setEngineVolume(outgoingEngine, 1)
      ensureEngineAudible(activeEngine)
      isCrossfadePending = false
      isMixing = false
      // Sello de diagnóstico: fin del cruce. Un `pause` en los ms siguientes es sospechoso de
      // venir del dispositivo Bluetooth (ver `lastCrossfadeFinalizedAtMs`).
      lastCrossfadeFinalizedAtMs = Date.now()
      set({
        activeEngine,
        queueIndex: resolvedIdx,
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
      // Reafirma la sesión tras el cruce. Durante el solape hubo DOS elementos sonando,
      // y iOS deriva de ahí qué mostrar en la Dynamic Island / pantalla bloqueada: si no
      // se le vuelve a decir cuál manda al terminar, se queda con la ambigüedad y la
      // tarjeta aparece vacía o con la canción anterior.
      setMediaSessionPlaybackState(true)
      setMediaSessionPositionState(
        Math.max(0, passive.currentTime - getClipStartSec(nextTrack)),
        get().duration || 0,
        passive.playbackRate || 1,
      )
      // Reintentos escalonados (0/180/450/900/1500 ms) en vez de una sola llamada: iOS
      // suele ignorar el primer registro de metadata hasta que hay audio activo estable,
      // y justo después de un cruce ese instante no ha llegado todavía.
      scheduleMediaSessionTransportRefresh()
      // Encadena la SIGUIENTE ya: el elemento que acaba de salir está pausado, así que
      // prepararlo es seguro incluso con la pantalla bloqueada. Sin esto el crossfade en
      // background moría en la 3ª canción.
      triggerPrefetch(get(), { allowBackground: true })
    }

    // La rampa la hace `crossfadeEngine`: curva de igual potencia (la de antes era
    // exponencial y dejaba un bache audible en el medio), medida con reloj en vez de
    // contando ticks —un teléfono ocupado atrasa el intervalo y alargaba el fade—, y
    // con cancelación por nonce para que dos cruces encimados no se pisen las rampas.
    // El elemento entrante ya viene preparado y sonando a volumen 0 desde arriba, así
    // que acá solo se cruzan los volúmenes.
    // Devuelve la promesa del cruce (no dispara y olvida) para que la cadena de
    // `mixStartPromise` termine cuando la rampa TERMINA, no cuando arranca. Si se
    // resolviera antes, `isCrossfadePending`/`mixStartPromise` quedarían en falso a
    // mitad del fade y el `ended` del elemento saliente colaría un `next()`: la UI
    // saltaba a la canción siguiente mientras el cruce todavía se oía.
    const beginFader = (runtimeCrossfadeSec: number) => {
      if (sessionNonce !== mixSessionNonce) return Promise.resolve()
      setEngineVolume(activeEngine, 1)
      setEngineVolume(passiveEngine, 0)

      return crossfadeEngine
        .transitionTo({
          from: activeEngine,
          durationSec: Math.max(0.1, runtimeCrossfadeSec),
          // Oculto en iOS el motor elegiría `sequential` por su cuenta, y eso reasigna
          // `src` al elemento que suena — matando al entrante que YA está sonando. Acá
          // el pasivo está cargado y reproduciendo, así que el solape es lo correcto.
          forceOverlap: !!options?.allowBackground,
          // No hay nada que preparar: `startMix` ya hizo `prepareTrackOnPassive` y
          // `passive.play()` antes de llegar acá.
          prepareIncoming: () => Promise.resolve(),
        })
        .then((result) => {
          if (sessionNonce !== mixSessionNonce || !result.completed) return
          finalizeSwitch()
        })
    }

    // En background NUNCA se prepara acá: `prepareTrackOnPassive` hace `load()`, y eso
    // le roba la media session al elemento que está sonando (la música se detiene por
    // completo — probado en device).
    //
    // Lo que decide si se puede seguir es el ESTADO REAL del elemento, no la clave de
    // contabilidad `nextPrepareKey`: tras un par de transiciones esa clave apunta a una
    // pista vieja y deja de coincidir, aunque el pasivo esté perfectamente cargado. Ese
    // desajuste abortaba el cruce en silencio ~130 veces seguidas en el log del device
    // (`xfade:bg-path` repetido cada 250 ms sin un solo `xfade:start`), y la
    // reproducción se quedaba esperando a que el usuario desbloqueara el teléfono.
    const passiveLoaded =
      passive.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA && !!passive.src
    if (options?.allowBackground && !passiveLoaded) {
      plog('xfade:bg-abort', {
        reason: 'passive-not-loaded',
        passiveReadyState: passive.readyState,
        hasSrc: !!passive.src,
      })
      isCrossfadePending = false
      isMixing = false
      return
    }
    // RED DE SEGURIDAD DEL ORDEN. El pasivo puede estar perfectamente cargado y aun así
    // llevar la pista EQUIVOCADA: si el usuario reordenó la playlist después del prefetch,
    // lo que se cargó corresponde al orden viejo. Cruzar a ciegas reproduce esa pista y el
    // orden nuevo no se respeta — el fallo reportado.
    //
    // `syncQueueOrder` ya suelta el prefetch y vuelve a preparar, así que en foreground
    // esto casi nunca salta. Importa en BACKGROUND, donde `prepareTrackOnPassive` está
    // prohibido (hace `load()` y roba la media session): ahí el cruce no puede corregirse,
    // y reproducir la pista incorrecta es peor que dejar que la canción termine y avance
    // por la vía normal, que sí lee la cola viva.
    const passiveLoadedIdentity = passiveEngine === 'A' ? loadedTrackIdentityA : loadedTrackIdentityB
    if (!isPreparedTrackStillNext({
      loadedIdentity: passiveLoadedIdentity,
      expectedIdentity: getTrackKey(nextTrack),
    })) {
      // El pasivo lleva otra pista. ABORTAR NO ES LA SALIDA en background.
      //
      // La versión anterior abortaba siempre y confiaba en que `triggerPrefetch` recargaría
      // el pasivo. Pero con la pantalla bloqueada eso es imposible (`prepareTrackOnPassive`
      // hace `load()` y roba la media session), así que el pasivo se quedaba igual y el tick
      // de 250 ms repetía el aborto sin fin: 44 veces en device, sin un solo crossfade,
      // hasta que la pista se acabó y cayó en `xfade:bg-fallback-next`.
      //
      // Lo cargado ya está listo y suena bien. Si esa pista sigue en la cola, se cruza a
      // ella y `finalizeSwitch` corrige el `queueIndex` solo (resuelve el índice por
      // IDENTIDAD en la cola viva, no por el `nextIdx` calculado aquí).
      const loadedIndexInQueue = state.queue.findIndex(
        (item) => getTrackIdentity(item) === passiveLoadedIdentity,
      )
      const decision = resolveStalePassiveCrossfade({
        loadedIndexInQueue,
        canReloadPassive: !options?.allowBackground,
      })
      plog('xfade:stale-order', {
        engine: passiveEngine,
        decision,
        loaded: passiveLoadedIdentity,
        expected: nextTrack.title,
        background: !!options?.allowBackground,
      })

      if (decision === 'abort') {
        // La pista cargada ya no está en la cola: reproducirla sería resucitar algo que el
        // usuario quitó. Se deja que la canción termine y avance por la vía normal.
        isCrossfadePending = false
        isMixing = false
        nextPrepareKey = null
        nextPreparePromise = null
        return
      }
      if (decision === 'reload') {
        // Foreground: se puede corregir de verdad. Se suelta la contabilidad y se sale; el
        // `triggerPrefetch` siguiente carga la pista correcta y el próximo tick cruza bien.
        isCrossfadePending = false
        isMixing = false
        nextPrepareKey = null
        nextPreparePromise = null
        triggerPrefetch(get())
        return
      }
      // 'use-loaded': se cruza a lo que el pasivo ya tiene. Redirigir `nextTrack` basta —
      // todo lo que sigue (incluido `finalizeSwitch`) trabaja sobre esta variable.
      nextTrack = state.queue[loadedIndexInQueue]
      nextIdx = loadedIndexInQueue
    }

    const alreadyPrepared = nextPrepareKey === prepareKey && nextPreparePromise != null
    const preparePromise = alreadyPrepared
      ? nextPreparePromise!
      : options?.allowBackground
        // Ya está cargado: no hay nada que preparar y tocar el pasivo acá sería el bug
        // de julio. Se sigue directo al cruce de volúmenes.
        ? Promise.resolve()
        : prepareTrackOnPassive(passiveEngine, nextTrack)

    isCrossfadePending = true
    mixStateTouchedAtMs = Date.now()
    mixStartPromise = preparePromise
      .then(async () => {
        if (sessionNonce !== mixSessionNonce) return
        const live = get()
        if (!live.queue.length || live.queue.length < 2) return
        // Se revalida que la pista del cruce SIGA EN LA COLA, no que sea la siguiente.
        //
        // Antes se comparaba contra `live.queue[queueIndex + 1]`, y eso rompía la
        // redirección de arriba: cuando el cruce se reorienta a la pista que el pasivo ya
        // tiene cargada (background, donde no se puede recargar), esa pista NO es la
        // siguiente por índice, así que este guard abortaba en silencio y el deadlock volvía
        // sin dejar rastro en el log.
        //
        // Lo que hay que proteger es que la pista no haya desaparecido de la cola mientras
        // se preparaba el cruce; `finalizeSwitch` ya resuelve el índice por identidad.
        const stillQueued = live.queue.some((item) => getTrackKey(item) === getTrackKey(nextTrack))
        if (!stillQueued) return
        isMixing = true
        passive.muted = false
        setEngineVolume(passiveEngine, 0)
        await passive.play()
        if (sessionNonce !== mixSessionNonce) return
        const liveTrack = live.currentTrack
        const liveAudioDuration = Number.isFinite(active.duration) ? active.duration : null
        const liveEnd = getTrackEffectiveEndSec(liveTrack, liveAudioDuration, live.duration || 0, isLocalBlobSource(active))
        const remaining = liveEnd !== null ? liveEnd - active.currentTime : get().crossfadeSec
        if (remaining <= 0.2) {
          if (remaining > 0.05) {
            await beginFader(Math.max(0.12, remaining))
            return
          }
          finalizeSwitch()
          return
        }
        // EXACTITUD DE LA DURACIÓN.
        //
        // Antes esto era `Math.min(effectiveCrossfadeSec, remaining - 0.05)`, y ese `min`
        // recortaba el fundido en silencio: el disparo depende del evento `timeupdate`,
        // que en iOS llega cada ~250 ms y de forma irregular, así que para cuando se llega
        // hasta acá `remaining` ya es MENOR que lo configurado. Pedías 10 s y sonaban ~9,3.
        //
        // El cruce arranca a `crossfade + HEADROOM` de restante, así que normalmente sobra
        // margen: se respeta la duración pedida tal cual. El `min` solo entra si de verdad
        // no cabe (pista muy corta o recorte de clip), y en ese caso el recorte se registra
        // en vez de pasar desapercibido.
        const availableSec = Math.max(0, remaining - 0.05)
        let runtimeCrossfadeSec = effectiveCrossfadeSec
        if (availableSec < effectiveCrossfadeSec) {
          runtimeCrossfadeSec = availableSec
          plog('xfade:duration-clamped', {
            requested: effectiveCrossfadeSec,
            actual: Number(availableSec.toFixed(2)),
            remaining: Number(remaining.toFixed(2)),
          })
        }
        if (runtimeCrossfadeSec < MIN_EFFECTIVE_CROSSFADE_SEC) {
          await beginFader(Math.max(0.12, Math.min(0.35, remaining)))
          return
        }
        await beginFader(runtimeCrossfadeSec)
      })
      .catch(() => {
        if (sessionNonce !== mixSessionNonce) return
        passive.muted = false
        const safeEnd = getTrackEffectiveEndSec(
          state.currentTrack,
          Number.isFinite(active.duration) ? active.duration : null,
          state.duration || 0,
          isLocalBlobSource(active),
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

    // DIAGNÓSTICO del corte tras crossfade: un `ended` del elemento ENTRANTE justo tras el
    // cruce significaría que su stream se cortó (algunos dispositivos BT lo provocan). El
    // `at`/`duration` dicen si terminó de verdad o se cortó a mitad.
    {
      const el = engine === 'A' ? audioA : audioB
      const msSinceCrossfade = lastCrossfadeFinalizedAtMs ? Date.now() - lastCrossfadeFinalizedAtMs : -1
      plog('el:ended', {
        engine,
        at: Number((el.currentTime || 0).toFixed(2)),
        duration: Number.isFinite(el.duration) ? Number(el.duration.toFixed(2)) : null,
        msSinceCrossfade,
        justAfterCrossfade: msSinceCrossfade >= 0 && msSinceCrossfade < 1500,
      })
    }

    // El `ended` solo avanza la cola si este elemento sigue llevando la pista ACTUAL.
    //
    // Cuando un cruce acaba de cerrarse, `finalizeSwitch` ya movió `queueIndex` y
    // `currentTrack` a la pista entrante. Si el elemento saliente emite `ended` justo
    // después —lo hace si su medio se agotó, y en una pista local con `durationRaw` mal
    // calculado se agota antes de lo previsto— `advanceFromTrackEnd` avanzaba OTRA VEZ sobre
    // un índice ya avanzado.
    //
    // Con 3 pistas eso produce el bucle reportado: la local está en índice 1, el cruce deja
    // `queueIndex: 2`, y el `ended` tardío avanza a 3 % 3 = 0 → vuelve al principio y la
    // local suena de nuevo en vez de continuar a la siguiente.
    //
    // Se compara la pista CARGADA en este motor con la pista actual del store. Si no
    // coinciden, este `ended` pertenece a una pista que ya salió y no debe mover nada.
    const loadedIdentity = engine === 'A' ? loadedTrackIdentityA : loadedTrackIdentityB
    if (loadedIdentity && loadedIdentity !== getTrackIdentity(state.currentTrack)) {
      plog('ended:ignored-stale', { engine, current: state.currentTrack.title })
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

  // TODOS los listeners de los elementos viven aquí dentro para poder RE-REGISTRARLOS.
  //
  // Cuando otra app se lleva la sesión de audio, iOS deja el AudioContext inservible y los
  // elementos capturados por `createMediaElementSource` no se pueden despegar de él. La única
  // salida es crear elementos NUEVOS (ver `rebuildAudioPipeline`), y esos nacen sin ningún
  // listener: sin esta función habría que duplicar los 30+ registros de abajo.
  const bindEngineElements = () => {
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
    // Corta el audio fantasma en el acto. iOS reanuda por su cuenta cualquier elemento con
    // sesión de audio al desbloquear, y el pasivo precargado la tiene: se pone a sonar solo,
    // encima de la pista real. Dos elementos sonando también confunden a iOS sobre cuál
    // controla el lockscreen, y por eso los botones de play/pause dejan de responder.
    const stopPhantomPlayback = (engine: 'A' | 'B') => {
      if (activeEngine === engine) return false
      // Durante un cruce el pasivo DEBE sonar: es la mitad entrante del solape.
      if (isMixing || isCrossfadePending || crossfadeEngine.isTransitioning()) return false
      const el = engine === 'A' ? audioA : audioB
      plog('idle:stop-phantom', { engine, at: el.currentTime, source: 'playing-event' })
      try {
        el.pause()
      } catch {}
      setEngineVolume(engine, 0)
      return true
    }

    audioA.addEventListener('playing', () => {
      if (stopPhantomPlayback('A')) return
      if (activeEngine !== 'A') return
      if (!shouldStartBackgroundFadeInForTrack(get().currentTrack)) ensureEngineAudible('A')
      set({ isPlaying: true, isBuffering: false })
      setMediaSessionPlaybackState(true)
      kickIOSBackgroundResumeIfNeeded(audioA)
      maybeCheckSilentGraphOnPlay('playing-A')
    })
    audioB.addEventListener('playing', () => {
      if (stopPhantomPlayback('B')) return
      if (activeEngine !== 'B') return
      if (!shouldStartBackgroundFadeInForTrack(get().currentTrack)) ensureEngineAudible('B')
      set({ isPlaying: true, isBuffering: false })
      setMediaSessionPlaybackState(true)
      kickIOSBackgroundResumeIfNeeded(audioB)
      maybeCheckSilentGraphOnPlay('playing-B')
    })
    audioA.addEventListener('canplay', handleBufferingEnd('A'))
    audioB.addEventListener('canplay', handleBufferingEnd('B'))
    audioA.addEventListener('pause', handleBufferingEnd('A'))
    audioB.addEventListener('pause', handleBufferingEnd('B'))
    // Un elemento que llega a su final emite `pause` justo antes de `ended`, y ese `pause`
    // cumple todas las condiciones de "pausa que la app no pidió". Sin este filtro, el final
    // NATURAL de cada pista se registraba como interrupción del sistema.
    //
    // Visto en device: `el:pause {currentTime:94.16}` → `ios:audio-interrupted` →
    // `el:ended {currentTime:94.16}` 2 ms después. El mismo `currentTime` exacto en dos
    // reproducciones distintas — una llamada real no se repite al milisegundo.
    //
    // El daño no era el log: `iosAudioInterruptedAtMs` dispara la maquinaria de recuperación
    // (abandonar el grafo de WebAudio, asentar cruces) en cada cambio de pista.
    const isPauseFromNaturalEnd = (audio: HTMLAudioElement) => {
      if (audio.ended) return true
      const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null
      if (duration === null) return false
      return audio.currentTime >= duration - 0.5
    }

    audioA.addEventListener('pause', () => {
      if (activeEngine !== 'A') return
      // DIAGNÓSTICO del corte tras crossfade (dispositivo Bluetooth): el elemento ACTIVO se
      // pausó. Si es justo tras un cruce y con `isPlaying:true`, algo externo lo pausó — el
      // dispositivo BT es el principal sospechoso.
      {
        const msSinceCrossfade = lastCrossfadeFinalizedAtMs ? Date.now() - lastCrossfadeFinalizedAtMs : -1
        plog('el:pause', {
          engine: 'A',
          at: Number((audioA.currentTime || 0).toFixed(2)),
          msSinceCrossfade,
          justAfterCrossfade: msSinceCrossfade >= 0 && msSinceCrossfade < 1500,
          wasPlaying: get().isPlaying,
          naturalEnd: isPauseFromNaturalEnd(audioA),
          hidden: typeof document !== 'undefined' && document.hidden,
        })
      }
      if (isIOSDevice()) {
        iosPausedAtSec = Number.isFinite(audioA.currentTime) ? audioA.currentTime : null
        const manualPauseRecently = Date.now() - iosPauseRequestedAtMs < 1600
        if (!manualPauseRecently && typeof document !== 'undefined' && document.hidden) {
          iosBackgroundResumeKickPending = true
        }
        // Pausa que la app NO pidió = interrupción del sistema (llamada, Siri, alarma).
        // Se anota porque tras eso el grafo de WebAudio puede quedar mudo, y el resume
        // necesita saber que hubo interrupción para poder abandonarlo.
        if (!manualPauseRecently && get().isPlaying && !isPauseFromNaturalEnd(audioA)) {
          iosAudioInterruptedAtMs = Date.now()
          plog('ios:audio-interrupted', { engine: 'A', at: audioA.currentTime })
          // Un `pause` que la app no pidió es también la señal de CAMBIO DE RUTA de audio:
          // iOS pausa los elementos al conectar/desconectar Bluetooth o auriculares. Si la
          // salida cambió, el contexto quedó atado al dispositivo viejo y hay que rehacerlo.
          checkAudioOutputChanged('ios-audio-interrupted')
        }
      }
      set({ isPlaying: false, isBuffering: false })
      setMediaSessionPlaybackState(false)
    })
    audioB.addEventListener('pause', () => {
      if (activeEngine !== 'B') return
      // DIAGNÓSTICO del corte tras crossfade (dispositivo Bluetooth) — ver gemelo en audioA.
      {
        const msSinceCrossfade = lastCrossfadeFinalizedAtMs ? Date.now() - lastCrossfadeFinalizedAtMs : -1
        plog('el:pause', {
          engine: 'B',
          at: Number((audioB.currentTime || 0).toFixed(2)),
          msSinceCrossfade,
          justAfterCrossfade: msSinceCrossfade >= 0 && msSinceCrossfade < 1500,
          wasPlaying: get().isPlaying,
          naturalEnd: isPauseFromNaturalEnd(audioB),
          hidden: typeof document !== 'undefined' && document.hidden,
        })
      }
      if (isIOSDevice()) {
        iosPausedAtSec = Number.isFinite(audioB.currentTime) ? audioB.currentTime : null
        const manualPauseRecently = Date.now() - iosPauseRequestedAtMs < 1600
        if (!manualPauseRecently && typeof document !== 'undefined' && document.hidden) {
          iosBackgroundResumeKickPending = true
        }
        // Pausa que la app NO pidió = interrupción del sistema (llamada, Siri, alarma).
        // Se anota porque tras eso el grafo de WebAudio puede quedar mudo, y el resume
        // necesita saber que hubo interrupción para poder abandonarlo.
        if (!manualPauseRecently && get().isPlaying && !isPauseFromNaturalEnd(audioB)) {
          iosAudioInterruptedAtMs = Date.now()
          plog('ios:audio-interrupted', { engine: 'B', at: audioB.currentTime })
          checkAudioOutputChanged('ios-audio-interrupted')
        }
      }
      set({ isPlaying: false, isBuffering: false })
      setMediaSessionPlaybackState(false)
    })
    // INTERRUPCIÓN A MITAD DE UN CRUCE.
    //
    // Los listeners de `pause` de arriba descartan el evento si el elemento no es el activo
    // (`activeEngine !== 'A') return`), y durante un crossfade hay DOS elementos sonando: si
    // iOS interrumpe justo entonces, el caso no se detecta y las ganancias quedan a medias.
    //
    // Estos listeners no filtran por motor a propósito: cubren exactamente ese hueco. Solo
    // hacen algo si hay un cruce vivo Y la pausa no la pidió la app, así que en la operación
    // normal no se activan nunca.
    const handleInterruptionDuringMix = (engine: 'A' | 'B') => () => {
      if (!isIOSDevice()) return
      if (Date.now() - iosPauseRequestedAtMs < 1600) return
      const promoted = settleCrossfadeOnInterruption(engine)
      if (!promoted) {
        // EL CRUCE SE ROMPIÓ ANTES DEL PUNTO MEDIO: la pista SALIENTE (la que sonaba) es
        // la que debe continuar. `settleCrossfadeOnInterruption` ya llamó a `stopMix`, que
        // dejó el saliente como activo con ganancia 1 —PERO iOS lo pausó (el `el:pause`
        // del device) y el listener de `pause` de arriba, que corre ANTES que este, puso
        // `isPlaying: false`. Sin reanimarlo, el saliente queda restaurado pero MUERTO:
        // pausado, el store se cree en pausa, `handleTimeUpdate` no arranca el siguiente
        // cruce y el watchdog no recupera. En el device se veía justo esto: crossfade
        // interrumpido con `gainIn:0.142` → todo pausado → 32 minutos de silencio y "la
        // misma canción no continúa, el crossfade nunca vuelve a entrar".
        //
        // Es el caso SIMÉTRICO al de `promoted`: allí revive al entrante, aquí al saliente.
        if (!get().isPlaying) return
        const survivor = activeEngine
        const survivorEl = survivor === 'A' ? audioA : audioB
        setEngineVolume(survivor, 1)
        setEngineVolume(survivor === 'A' ? 'B' : 'A', 0)
        if (survivorEl.paused) {
          survivorEl.play().catch(() => {})
        }
        // Revertir el `isPlaying: false` que dejó el listener de `pause`, por lo mismo que
        // en la rama de `promoted`: es lo que mantiene vivo el ciclo de reproducción.
        set({ isPlaying: true, isBuffering: false })
        setMediaSessionPlaybackState(true)
        scheduleMediaSessionTransportRefresh()
        plog('xfade:survivor-on-interruption', { engine: survivor })
        // Re-enrutar por si la salida cambió durante la interrupción (Bluetooth del coche):
        // idempotente y no destructivo.
        recoverGraphRouting('survivor-on-interruption')
        scheduleSilentGraphCheck('survivor-on-interruption')
        // Encadenar la siguiente: sin esto el pasivo nunca se prepara y no hay nada que
        // cruzar en el próximo borde — la música se detendría al acabar la pista actual.
        triggerPrefetch(get(), { allowBackground: true })
        return
      }
      // El cruce ya había pasado el punto medio: la pista NUEVA es la que continúa. El motor
      // activo YA lo adoptó `settleCrossfadeOnInterruption` (tiene que hacerlo antes de
      // `stopMix` para que este no pause al entrante); aquí solo falta sincronizar el estado
      // VISIBLE — si no, la UI y la Dynamic Island seguirían mostrando la canción anterior.
      activeEngine = promoted
      crossfadeEngine.adoptActiveEngine(promoted)
      const state = get()
      const nextIdx = (state.queueIndex + 1) % Math.max(1, state.queue.length)
      const nextTrack = state.queue[nextIdx]
      if (!nextTrack) return
      // `isPlaying: true` NO es cosmético, es lo que mantiene viva la reproducción.
      //
      // Los listeners de `pause` de arriba corren ANTES que este (se registraron primero) y,
      // como el elemento que se pausó ERA el activo, ejecutan `set({ isPlaying: false })`. Si
      // no se revierte aquí, el store queda convencido de que está en pausa mientras la pista
      // promovida sigue sonando de verdad. Todo lo que depende de `isPlaying` deja de actuar
      // —`handleTimeUpdate` no arranca el cruce siguiente, el watchdog no recupera— y la
      // reproducción muere al terminar la pista actual.
      //
      // En el log del device: tras `xfade:promoted-on-interruption` no volvía a aparecer NADA
      // hasta que el usuario desbloqueaba el teléfono 3 minutos después.
      set(buildPromotedStateOnInterruption({ promoted, nextIdx, nextTrack }))
      setNowPlayingMetadata(nextTrack)
      setEngineVolume(promoted, 1)
      setEngineVolume(promoted === 'A' ? 'B' : 'A', 0)
      // Ídem que en `finalizeSwitch`: el listener de `pause` ya le dijo a iOS que estamos
      // pausados, así que hay que desdecirlo o la Dynamic Island se queda en pausa con la
      // música sonando, y los controles del lockscreen dejan de responder.
      setMediaSessionPlaybackState(true)
      scheduleMediaSessionTransportRefresh()
      plog('xfade:promoted-on-interruption', { engine: promoted, track: nextTrack.title })
      // RE-ENRUTAR TRAS PROMOVER — el silencio de la pista promovida con Bluetooth.
      //
      // Cuando el cruce se rompe por interrupción y se promueve B, ESE elemento empieza a
      // sonar "por primera vez" como activo. Si mientras tanto la salida cambió (conectaste el
      // Bluetooth del coche), su ruta puede haber quedado mal enrutada → contador avanzando,
      // cero sonido, justo lo reportado: "al volver, la canción continuaba pero no se oía".
      // `recoverGraphRouting` es idempotente (resume + reasentar ganancias) y no destructivo.
      recoverGraphRouting('promoted-on-interruption')
      // Y se programa una comprobación de señal real: si aun así B queda mudo, el log lo dirá
      // con un `silence-check peak:0`, en vez de que solo lo sepamos por el reporte del usuario.
      scheduleSilentGraphCheck('promoted-on-interruption')
      // ENCADENAR LA SIGUIENTE. Esta ruta reemplaza a `finalizeSwitch` cuando el cruce se
      // rompe por interrupción, y `finalizeSwitch` termina justamente con esto. Sin ello el
      // elemento que acaba de salir nunca se prepara y no hay nada que cruzar en el próximo
      // borde: la música se detiene al acabar la pista promovida.
      //
      // `allowBackground` es seguro por lo mismo que allí: el elemento a preparar es el que
      // acaba de salir —pausado y sin sesión de audio—, así que cargarlo no le roba nada al
      // que suena.
      triggerPrefetch(get(), { allowBackground: true })
    }
    audioA.addEventListener('pause', handleInterruptionDuringMix('A'))
    audioB.addEventListener('pause', handleInterruptionDuringMix('B'))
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
  }

  bindEngineElements()

  if (typeof window !== 'undefined' && typeof document !== 'undefined' && !playbackWatchdogTimer) {
    const maybeRecoverOnForeground = (reason: string) => {
      const state = get()
      const active = getActive()
      // La condición anterior era `if (!state.isPlaying) return`, y eso hacía IMPOSIBLE
      // reanudar tras una interrupción del sistema: iOS pausa el elemento (nota de voz,
      // vídeo, llamada), el listener de `pause` pone `isPlaying: false`, y al volver esta
      // guarda salía sin hacer nada. Silencio, con el botón en "reproducir".
      if (!shouldResumeOnForeground({
        isPlaying: state.isPlaying,
        hasTrack: !!state.currentTrack,
        isElementPaused: active.paused,
        msSinceUserPause: iosPauseRequestedAtMs > 0 ? Date.now() - iosPauseRequestedAtMs : Number.POSITIVE_INFINITY,
        wasPlayingWhenHidden,
      })) return

      // `isPlaying` se restaura ANTES de recuperar: `recoverActivePlayback` lo exige para
      // actuar, así que sin esto la reanudación se rechazaría a sí misma. Además devuelve el
      // botón a "pausa" en el acto, sin esperar al `playing` del elemento.
      if (!state.isPlaying) {
        plog('resume:foreground-after-interruption', { reason, wasPlayingWhenHidden })
        set({ isPlaying: true })
        setMediaSessionPlaybackState(true)
      }
      void recoverActivePlayback(reason)
    }

    const onVisibilityReturn = () => {
      if (document.hidden) {
        // NO se aborta el cruce al ocultarse. Esto se escribió cuando un crossfade en
        // background era imposible, así que cancelarlo era lo prudente. Hoy el cruce
        // oculto SÍ funciona (el pasivo se precarga en foreground y solo se cruzan
        // volúmenes), y abortarlo a mitad es exactamente lo que lo rompe: en el log del
        // device se veía `xfade:cancel {"reason":"stopMix"}` cortando un cruce sano a
        // los 18 s de 20.
        //
        // El motor ya se protege solo: si algo lo interrumpe de verdad (salto de pista,
        // pausa), esos caminos llaman a `stopMix` por su cuenta.
        //
        // Se anota el estado al ocultarse para poder detectar, al volver, si el grafo de
        // WebAudio tumbó la reproducción en background (ver abajo).
        hiddenAtMs = Date.now()
        wasPlayingWhenHidden = get().isPlaying
        timeWhenHidden = Number.isFinite(getActive().currentTime) ? getActive().currentTime : 0
        return
      }
      // RED DE SEGURIDAD DEL GRAFO DE WEBAUDIO.
      //
      // La nota de junio dice que un AudioContext puede tumbar la PWA con la pantalla
      // bloqueada. El razonamiento para activarlo es que acá quien sostiene la sesión es
      // el `<audio>`, no el contexto — pero eso no está probado en device.
      //
      // Si al volver resulta que la música estaba sonando, la app estuvo oculta un rato
      // largo y el audio NO avanzó, el grafo es el sospechoso: se desactiva solo y el
      // volumen vuelve al elemento. Peor un crossfade que no se oye que una clase muda.
      if (webAudioReady && wasPlayingWhenHidden && hiddenAtMs > 0) {
        const hiddenMs = Date.now() - hiddenAtMs
        const advancedSec = Math.abs((getActive().currentTime || 0) - timeWhenHidden)
        if (isAudioFrozenInBackground({
          hiddenMs,
          advancedSec,
          // EL GUARD QUE FALTABA. Que `currentTime` no avanzara tiene DOS causas posibles y
          // esta heurística las confundía:
          //   1. el grafo congeló el audio (la avería que quiere atacar), o
          //   2. iOS PAUSÓ el elemento porque el usuario se fue a otra app — normal y
          //      esperado, y entonces es obvio que el tiempo no avanzó: nadie reproducía.
          //
          // Sin distinguirlas, abrir Instagram o escuchar una nota de voz disparaba la
          // reparación DESTRUCTIVA e IRREVERSIBLE (`rerouted-direct` saca los gains de la
          // ruta de señal). Tras eso `setEngineVolume` no controla nada y en iOS
          // `element.volume` se ignora: la app quedaba muda hasta cerrarla y reabrirla.
          //
          // Log del device:
          //   23:53:30 el:pause + ios:audio-interrupted   ← iOS pausa al irse a otra app
          //   23:54:31 visibility hidden:false            ← vuelve 61 s después
          //   23:54:31 webaudio:disabled audio-frozen-in-background  ← grafo destruido
          isPaused: getActive().paused,
          // Una interrupción reconocida (llamada, Siri, otra app) explica el parón por sí
          // sola. La atiende `recoverFromInterruptionIfNeeded`, que mide la señal real antes
          // de tocar nada; no hay que adivinar aquí.
          hadKnownInterruption: iosAudioInterruptedAtMs > 0,
        })) {
          // Recuperación NO destructiva, igual que en las otras dos rutas: `resume()` sobre el
          // contexto vivo y ganancias reasentadas. Un `currentTime` congelado es, como mucho,
          // indicio de un contexto suspendido — y eso se reanima. Abandonar el grafo aquí
          // dejaba iOS mudo de por vida y Android sin crossfade real de forma permanente.
          recoverGraphRouting('audio-frozen-in-background')
        }
      }
      hiddenAtMs = 0
      // Se anota la vuelta: si el usuario le da play en el minuto siguiente, ese arranque
      // merece una comprobación de mudez del grafo (ver `maybeCheckSilentGraphOnPlay`).
      // Volver de Instagram / una nota de voz / un vídeo es exactamente cuando iOS deja el
      // contexto en `running` pero con los sources desconectados del hardware.
      returnedToForegroundAtMs = Date.now()
      // Volver a la app es el momento típico de haber cambiado de salida (conectaste los
      // auriculares mientras estabas en otra pantalla). Si cambió, se rehace el grafo.
      checkAudioOutputChanged('visibility-return')
      // Y si lo que hubo fue AUDIO DE OTRA APP (un vídeo, una nota de voz), se reconstruye
      // sin más: el analizador no puede ver si la ruta al hardware quedó rota —mide antes del
      // destino— así que medir aquí daría un falso "todo bien" mientras el usuario no oye
      // nada. Ver `rebuildGraphAfterForeignAudio`.
      rebuildGraphAfterForeignAudio('visibility-return')
      // REAFIRMAR LA CATEGORÍA `playback` — el silencio tras una NOTA DE VOZ de WhatsApp.
      //
      // Instagram/YouTube usan la misma categoría `playback` que nosotros, así que al salir la
      // sesión de audio del sistema vuelve limpia. Pero una nota de voz de WhatsApp activa
      // `play-and-record`, que NO enruta por el altavoz de música: el AudioContext puede quedar
      // `running` y el grafo bien conectado, y aun así no se oye nada porque la CATEGORÍA del
      // sistema sigue en modo grabación. Reafirmarla aquí, antes de reanudar el contexto,
      // devuelve el enrutado por altavoz. Es idempotente: si ya era `playback`, no hace nada.
      ensurePlaybackAudioSession('visibility-return')
      // Tras una interrupción del sistema (llamada, Siri) el AudioContext vuelve
      // suspendido. Se reanuda acá para que la música siga sin que el usuario tenga que
      // tocar nada — y sobre todo para que play/pause no queden mudos.
      void resumeAudioContextIfSuspended()
      backgroundFadeInTrackKey = null
      backgroundFadeInSec = 0
      setEngineVolume(activeEngine, 1)
      releaseIdleEngineOnForeground()
      // RECUPERACIÓN DE RUTA INCONDICIONAL AL VOLVER — la 4ª pista en silencio.
      //
      // `rebuildGraphAfterForeignAudio` (arriba) solo actúa si hubo una interrupción
      // REGISTRADA (`iosAudioInterruptedAtMs > 0`). Pero el silencio reportado no siempre
      // viene de una interrupción marcada: si durante el rato en background se ejecutó un
      // crossfade normal (los `xfade:start`/`xfade:done` del log, SIN `ios:audio-interrupted`
      // de por medio), iOS puede dejar los sources del grafo desconectados del hardware sin
      // que nada lo señale. Ahí `rebuildGraphAfterForeignAudio` se salta y el motor activo
      // quedaba con el contador avanzando y cero sonido — exactamente "la 4ª comenzó pero en
      // silencio, en reproducción".
      //
      // `recoverGraphRouting` es idempotente y no destructivo (resume + reasentar ganancias),
      // así que reejecutarlo aquí sin condición no tiene coste. Solo se llama con la app
      // reproduciendo de verdad: un usuario en pausa no necesita re-enrutar nada.
      if (webAudioReady && audioCtx && !graphReroutedDirect && get().isPlaying && !getActive().paused) {
        recoverGraphRouting('foreground-unconditional')
      }
      // NOTA: aquí antes había un "último recurso" (`rebuildAudioPipeline`) que, al ver el
      // estado `interrupted`, CERRABA el AudioContext y creaba elementos nuevos. Se eliminó:
      //   1. Reintroducía justo el bug central de la sesión —cerrar el contexto deja los
      //      elementos capturados mudos de por vida (`createMediaElementSource` es permanente)—
      //      y contradecía `recoverGraphRouting`, que NUNCA cierra.
      //   2. Provocaba un crash: tras `audioCtx = null`, el watchdog / `route-recover` leían
      //      `audioCtx.state` en paralelo → `null is not an object (evaluating 'state')` →
      //      la recuperación crasheaba y quedaba en silencio. Justo el caso reportado con el
      //      coche/Bluetooth (sampleRate 44100) al volver de una nota de voz de WhatsApp.
      //   3. Los logs del device muestran que NO hace falta: `resume()` sí recupera el
      //      `interrupted` (`route-recover {state:"interrupted"}` → `webaudio:resumed` →
      //      `silence-check peak:255`). El watchdog insiste con `resume()` hasta que arranca.
      maybeRecoverOnForeground('visibility-return')
    }
    window.addEventListener('focus', () => {
      maybeRecoverOnForeground('window-focus')
    })
    document.addEventListener('visibilitychange', onVisibilityReturn)

    playbackWatchdogTimer = setInterval(() => {
      // REINTENTO DEL PASIVO — corre TAMBIÉN con la pantalla bloqueada, a propósito.
      //
      // iOS suspende la descarga de un elemento pausado en cuanto tiene la cabecera, así
      // que el pasivo se queda en `readyState: 1` y el cruce del borde no tiene datos que
      // reproducir. `handleTimeUpdate` y `prewarmNextForCrossfade` no cubren esto: ambos
      // se rinden con `document.hidden`, y este intervalo es el único reloj que sobrevive
      // al bloqueo.
      //
      // Solo toca el elemento OCIOSO y solo si ya tiene fuente: es un `load()` sobre algo
      // pausado y sin sesión de audio, la misma operación segura que hace `finalizeSwitch`.
      // No le roba la sesión al que suena.
      const idleForRebuffer: 'A' | 'B' = activeEngine === 'A' ? 'B' : 'A'
      const idleEl = idleForRebuffer === 'A' ? audioA : audioB
      // Sin red, un `src` remoto NO se puede bufferear por mucho que se insista: el
      // `load()` ni siquiera llega a salir. Los blobs (`blob:`) sí, porque son locales —
      // ahí el reintento sigue teniendo sentido y es justo el caso del modo offline.
      const idleIsLocalBlob = idleEl.src.startsWith('blob:')
      const canReachIdleSource =
        idleIsLocalBlob || typeof navigator === 'undefined' || navigator.onLine !== false
      if (
        (get().crossfadeSec ?? 0) > 0 &&
        idleEl.paused &&
        idleEl.src &&
        canReachIdleSource &&
        idleEl.readyState < HTMLMediaElement.HAVE_CURRENT_DATA &&
        !isMixing &&
        !isCrossfadePending &&
        !crossfadeEngine.isTransitioning()
      ) {
        // Espaciado creciente, SIN techo total: 1 s, 2 s, 4 s… hasta un tope de 30 s entre
        // intentos, y a partir de ahí cada 30 s durante todo lo que dure la canción.
        //
        // Un techo fijo de N intentos NO sirve acá: se gastaría en los primeros segundos y
        // una canción de 20 minutos se quedaría sin reintentos justo cuando llega el borde
        // — el mismo fallo que esto viene a arreglar. La duración de la pista es
        // desconocida, así que el reintento tiene que vivir tanto como ella.
        //
        // El coste de insistir es nulo: si iOS ignora el `load()`, no se descarga nada.
        const nowMs = Date.now()
        const backoffMs = Math.min(1000 * 2 ** passiveRebufferAttempts, 30000)
        if (nowMs - lastPassiveRebufferAtMs >= backoffMs) {
          lastPassiveRebufferAtMs = nowMs
          passiveRebufferAttempts += 1
          plog('passive:rebuffer', {
            engine: idleForRebuffer,
            readyState: idleEl.readyState,
            attempt: passiveRebufferAttempts,
            hidden: document.hidden,
            // Distingue los dos escenarios en el próximo diagnóstico: un blob atascado
            // es un problema local (raro); un stream atascado es iOS negándose a
            // descargar en background (lo esperable).
            blob: idleEl.src.startsWith('blob:'),
            // Estado de red + salida: para saber si el stream que no carga coincide con red
            // caída/lenta o con un cambio de salida (Bluetooth). Es el dato que faltaba para
            // separar "el backend no responde" de "la conexión del coche va mal".
            network: readNetworkInfo(),
            sampleRate: audioCtx?.sampleRate ?? null,
          })
          try {
            idleEl.load()
          } catch {}
        }
      } else if (idleEl.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        passiveRebufferAttempts = 0
        lastPassiveRebufferAtMs = 0
      }

      // STALL DEL ACTIVO VACÍO EN BACKGROUND — la salvaguarda contra el crash por atasco.
      //
      // Va ANTES del early return de `document.hidden` porque justo ocurre oculto: el activo
      // arrancó una pista nueva (crossfade), el stream no entregó nada y quedó en `readyState:0`
      // clavado. El watchdog de foreground (abajo) no llega, y `passive:rebuffer` solo toca el
      // OCIOSO. Resultado en device: A ~20 min en `currentTime:0` → iOS mata la app
      // (`crash:detected`). Recargar un elemento VACÍO es seguro incluso en background: no hay
      // stream en curso que cortar. Se exige racha larga (~30 s) y espaciado de 30 s entre
      // intentos para no interferir con un rebuffer normal ni insistir en balde sin red.
      {
        const bgActive = getActive()
        const bgEmptyStalled =
          document.hidden &&
          get().isPlaying &&
          !bgActive.paused &&
          !!bgActive.src &&
          !bgActive.src.startsWith('blob:') &&
          bgActive.readyState === 0 &&
          (typeof navigator === 'undefined' || navigator.onLine !== false) &&
          !isMixing && !isCrossfadePending && !crossfadeEngine.isTransitioning()
        if (bgEmptyStalled) {
          watchdogBgEmptyTicks += 1
          const nowMs = Date.now()
          if (
            watchdogBgEmptyTicks >= WATCHDOG_STALL_TICKS_BG_EMPTY &&
            nowMs - lastBgEmptyRecoverAtMs >= 30000
          ) {
            lastBgEmptyRecoverAtMs = nowMs
            plog('watchdog:bg-empty-recover', {
              engine: activeEngine,
              ticks: watchdogBgEmptyTicks,
              network: readNetworkInfo(),
            })
            void recoverActivePlayback('watchdog-bg-empty', { allowBackground: true })
          }
        } else {
          watchdogBgEmptyTicks = 0
        }
      }

      if (document.hidden) return
      const state = get()
      if (!state.isPlaying || !state.currentTrack) {
        watchdogLastTime = -1
        watchdogStalledTicks = 0
        return
      }
      const active = getActive()

      // EL CONTEXTO SE REANIMA AUNQUE EL ELEMENTO ESTÉ PAUSADO — va ANTES del early return.
      //
      // Al volver de otra app (Instagram, una nota de voz, un vídeo) iOS deja DOS cosas
      // rotas a la vez: el elemento pausado Y el `AudioContext` en `suspended`/`interrupted`.
      // Con esta corrección por debajo del `if (active.paused) return`, nadie reanimaba el
      // contexto hasta que el usuario pulsara play — y ese play se encontraba el contexto
      // parado, que es exactamente el "le doy play y no se escucha nada" reportado.
      //
      // Reanudar un contexto suspendido es seguro e independiente de que algo esté sonando:
      // sin señal de entrada, un contexto `running` es silencio igual. Así, cuando llegue el
      // play, la ruta ya está viva.
      if (webAudioReady && audioCtx && audioCtx.state !== 'running') {
        contextResumeStrikes += 1
        if (contextResumeStrikes === 1 || contextResumeStrikes % 5 === 0) {
          plog('audibility:resume-context', {
            strikes: contextResumeStrikes,
            state: String(audioCtx.state),
            paused: active.paused,
          })
        }
        void audioCtx.resume().catch(() => {})
      } else if (audioCtx?.state === 'running') {
        contextResumeStrikes = 0
      }

      // RED DE SEGURIDAD DE CATEGORÍA — el silencio al volver de Instagram / nota de voz de
      // WhatsApp. Va FUERA del if/else de arriba a propósito: antes vivía en el `else`
      // (contexto ya `running`), así que en el tick que REANUDABA el contexto (rama `if`) no se
      // reafirmaba la categoría. Y ese es justo el tick crítico: al volver de un vídeo de
      // Instagram el contexto está `suspended` Y la categoría quedó en `play-and-record`
      // (grabación) — se hacía `resume()` pero el enrutado seguía en grabación → contexto
      // `running`, todo sano, y AUN ASÍ silencio. `resolveAudibilityAction` no lo ve (mide
      // ganancia/estado del contexto, no la categoría del sistema). Reafirmar `playback` es
      // idempotente y solo loguea cuando de verdad corrige, así que correr cada tick no cuesta.
      if (webAudioReady && !active.paused) {
        ensurePlaybackAudioSession('watchdog')
      }

      if (active.paused) return

      // INVARIANTE DE AUDIBILIDAD (ver `resolveAudibilityAction`): en primer plano y
      // reproduciendo, cualquier estado mudo —ganancia dejada en 0 por el camino que sea,
      // contexto suspendido/interrumpido por otra app— se corrige aquí, cada segundo. Es la
      // defensa de CLASE contra toda la familia "el contador avanza pero no se oye nada":
      // no detecta el silencio (inmedible desde JS), hace que no pueda persistir.
      const audibility = resolveAudibilityAction({
        isTransitionActive: isMixing || isCrossfadePending || crossfadeEngine.isTransitioning(),
        hasGraph: webAudioReady && !!audioCtx,
        activeGain: getGainNode(activeEngine)?.gain.value ?? null,
        contextState: audioCtx ? String(audioCtx.state) : null,
      })
      if (audibility === 'fix-gains') {
        plog('audibility:fix-gains', {
          engine: activeEngine,
          gain: Number((getGainNode(activeEngine)?.gain.value ?? -1).toFixed(3)),
        })
        ensureEngineAudible(activeEngine)
        setEngineVolume(activeEngine === 'A' ? 'B' : 'A', 0)
      }
      // `resume-context` ya se atendió arriba, antes del early return de `paused` — y con
      // más alcance, porque allí también cubre el elemento pausado. No se repite aquí.

      const now = Number.isFinite(active.currentTime) ? active.currentTime : 0
      if (Math.abs(now - watchdogLastTime) < 0.01) {
        watchdogStalledTicks += 1
      } else {
        watchdogStalledTicks = 0
      }
      watchdogLastTime = now
      const srcAssignedAtMs = activeEngine === 'A' ? srcAssignedAtMsA : srcAssignedAtMsB
      if (shouldWatchdogRecoverStall({
        stalledTicks: watchdogStalledTicks,
        isHidden: document.hidden,
        isPaused: active.paused,
        // Arranque lento de stream: dentro de la gracia y todavía sin buffer reproducible.
        withinStartupGrace:
          Date.now() - srcAssignedAtMs < STARTUP_GRACE_MS && active.readyState < 3,
      })) {
        // EN iOS TAMBIÉN SE RECUPERA. Antes había aquí un `if (!allowAggressiveRecovery)
        // return`, y como `allowAggressiveRecovery = !isIOSDevice()`, en iPhone el watchdog
        // detectaba el stall cada segundo y NO HACÍA NADA: la reproducción se quedaba
        // clavada para siempre y solo se recuperaba reiniciando la app.
        //
        // Es el fallo reportado tras una nota de voz: el elemento dice `playing`, el grafo
        // entrega señal (`peak: 209`), pero `currentTime` no avanza —tres eventos seguidos
        // sobre el mismo 15.4 en el log— y el contador queda parado en pantalla.
        //
        // La desactivación era correcta para los listeners de `emptied`/`suspend`, que
        // disparan `load()` de forma especulativa y ahí sí pueden robarle la media session
        // al elemento que suena. Este caso es el contrario: llegamos aquí solo tras 3 ticks
        // CONFIRMADOS sin avance, en foreground (`document.hidden` ya salió arriba) y con el
        // elemento sin pausar. El audio ya está parado — no hay sesión que arruinar, y no
        // intervenir es garantizar el silencio.
        watchdogStalledTicks = 0
        plog('watchdog:stall-recover', {
          engine: activeEngine,
          at: Number(now.toFixed(2)),
          readyState: active.readyState,
        })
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
    hideTrackNav: false,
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
    setHideTrackNav: (v) => set({ hideTrackNav: v }),

    // Antes horneaba especulativamente la primera ventana a WAV para que el play
    // arrancara instantáneo. Con el motor en vivo ya no hay nada que hornear: el play
    // arranca directo desde la fuente de la pista.
    //
    // Se conserva el método (lo llama Library al abrir una colección) y ahora hace lo
    // único que sigue teniendo sentido: dejar la PRIMERA pista en caché. Eso es lo que
    // de verdad quita el "Cargando audio" al pulsar play, y cuesta un archivo en disco
    // en vez de cientos de MB de PCM.
    prepareContinuousWindow: (tracks) => {
      const first = (tracks || [])[0]
      if (!first) return
      void cacheTrackInBackground(first).catch(() => {})
    },

    // Reproducción con crossfade. Desde 2026-08-01 NO hornea nada: la pista suena
    // directo desde su propia fuente y el cruce lo hace `crossfadeEngine` con rampas
    // de volumen sobre los dos elementos. Ver [[Crossfade continuo]].
    //
    // Se mantiene como método aparte de `play()` porque las vistas lo llaman así
    // (Library, PlaylistDetail, PromotionDetailSheet) y porque marca la intención
    // "esta colección se reproduce encadenada". La diferencia con `play()` ya no es
    // el motor de audio sino solo esa intención: el cruce lo dispara el tick.
    playContinuous: (track, newQueue, requestedCrossfadeSec, requestedStartOffsetSec = 0, autoPlay = true) => {
      if (track?.canPlay === false) return
      const q = (newQueue && newQueue.length ? newQueue : [track]).map((item) => withStoredTrackBpm(item))
      const crossfade = Math.max(0, Number(requestedCrossfadeSec ?? get().crossfadeSec ?? 0))

      // Sin cola encadenable o sin crossfade configurado, es una reproducción normal.
      // `play()` ya cubre todo el resto (iOS, blobs protegidos, media session).
      if (q.length < 2 || crossfade <= 0) {
        get().play(track, q, requestedStartOffsetSec, autoPlay)
        return
      }

      get().play(track, q, requestedStartOffsetSec, autoPlay)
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

      // Antes había que re-hornear el blob para que el nuevo orden entrara en los
      // crossfades, y eso obligaba a reiniciar la pista. Con el motor en vivo la canción
      // actual sigue sonando sin interrupción: solo hay que actualizar la cola...
      //
      // ...Y SOLTAR EL PREFETCH. Actualizar `queue` NO alcanza si la siguiente pista ya se
      // cargó en el elemento pasivo con el orden viejo: el cruce reproduce lo que está en
      // el ELEMENTO, no lo que dice la cola, así que sonaba la pista de la posición
      // anterior. `triggerPrefetch` vuelve a preparar la correcta.
      const live = get()
      invalidatePreparedNextIfStale(live)
      triggerPrefetch(live)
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

      // Ídem syncQueueOrder: sin horneado, la canción actual no se interrumpe. Y también
      // ídem en lo otro — si la pista preparada en el pasivo dejó de ser la siguiente
      // (se insertó una antes, o se quitó la que venía), hay que soltar ese prefetch o el
      // cruce iría a la pista equivocada.
      set({ queue: q, queueIndex: newIndex })
      const live = get()
      invalidatePreparedNextIfStale(live)
      triggerPrefetch(live)
    },

    play: (track, newQueue, startOffsetSec = 0, autoPlay = true) => {
      if (track?.canPlay === false) return
      ensurePlaybackAudioSession()
      // Cambiar de canción tras una llamada tampoco sonaba: el grafo mudo se arrastraba
      // intacto a la pista nueva, porque la comprobación solo vivía en el resume de iOS.
      // El nodo roto no se cura cambiando el `src` — hay que abandonar el grafo.
      recoverFromInterruptionIfNeeded('play')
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
      // Toda reproducción normal tiene cola navegable → se muestran anterior/siguiente. Las
      // que no la tienen (Explorar / XB Music) reactivan el flag justo después de este `play()`
      // vía `setHideTrackNav(true)`. Resetear aquí garantiza que no se arrastre de una
      // reproducción anterior.
      set({ hideTrackNav: false })
      stopMix()
      forceIOSSingleAudioElement()
      nextPrepareKey = null
      nextPreparePromise = null
      const state = get()
      const requestSeq = ++playRequestSeq
      if (getTrackIdentity(state.currentTrack) === getTrackIdentity(resolvedTrack) && !newQueue) {
        const active = getActive()
        ensureEngineAudible(activeEngine)
        // REANUDAR, NO REINICIAR, si la pista solo está pausada a mitad.
        //
        // Este camino asumía que repetir `play()` sobre la pista actual siempre significa
        // "vuelve a empezar", y mandaba `currentTime = 0`. Eso es correcto cuando el usuario
        // pulsa a propósito una pista que ya terminó o que quiere reiniciar, pero NO cuando
        // la reproducción está pausada en medio: ahí lo que se espera es continuar.
        //
        // El caso reportado: escuchas una nota de voz, iOS pausa el elemento, vuelves y le
        // das al play — y la canción saltaba al principio en vez de seguir. En el log se
        // veía como `el:emptied {currentTime: 0}` seguido de `el:playing {currentTime: 0}`
        // justo después de una reproducción sana en el segundo 30.
        //
        // Se reinicia solo si de verdad no hay dónde continuar: la pista terminó, o está al
        // principio. `ended` cubre el final natural; el resto es una pausa a mitad.
        const clipStartSec = getClipStartSec(resolvedTrack)
        const positionSec = Number.isFinite(active.currentTime) ? active.currentTime : 0
        if (shouldRestartSameTrack({ hasEnded: active.ended, positionSec, clipStartSec })) {
          active.currentTime = clipStartSec
          set({ progress: 0, isBuffering: true })
        } else {
          plog('play:resume-in-place', { engine: activeEngine, at: Number(positionSec.toFixed(2)) })
          set({ isBuffering: true })
        }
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
      // Offset relativo al inicio del clip, acotado para no caer fuera de la pista.
      // Lo usa el resume de una colección que ya venía sonando (syncQueueOrder, etc).
      const startOffset = Math.max(0, Math.min(Number(startOffsetSec || 0), Math.max(0, effectiveDuration - 0.05)))
      const seekTarget = clipStart + startOffset

      set({ queue: q, queueIndex: idx < 0 ? 0 : idx, currentTrack: resolvedTrack, progress: startOffset, duration: effectiveDuration, isBuffering: true })
      set({ activeEngine })
      setNowPlayingMetadata(resolvedTrack)

      const active = getActive()
      if (!primeBackgroundFadeInForTrack(resolvedTrack)) ensureEngineAudible(activeEngine)
      // iOS standalone (Add to Home Screen) is stricter: keep play inside user-gesture path.
      if (isIOSStandaloneMode()) {
        // El grafo tiene que crearse DENTRO del gesto del usuario: un AudioContext creado
        // fuera de él nace 'suspended' y en iOS no se puede reanudar después. Sin esto,
        // `webAudioReady` nunca sería true en el camino de iOS standalone —justo el de la
        // PWA instalada— y las rampas seguirían cayendo en `element.volume`, que iOS
        // ignora: el crossfade no se oiría.
        //
        // Sin `await` a propósito: ceder el turno acá haría perder el permiso de
        // reproducción. Si el grafo tarda, el audio arranca igual y el volumen se aplica
        // por el elemento hasta que esté listo.
        void ensureAudioGraphResumed().catch(() => {})
        const finishSuccess = () => {
          if (requestSeq !== playRequestSeq) return
          if (!autoPlay) {
            set({ isPlaying: false, isBuffering: false })
            setMediaSessionPlaybackState(false)
            return
          }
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
              active.currentTime = seekTarget
            } catch {}
            if (!autoPlay) {
              // Recolocado mientras estaba pausado (p. ej. reordenar la cola en pausa):
              // queda listo en la posición actual y arranca cuando el usuario le dé play.
              try { active.pause() } catch {}
              return
            }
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
              await assignDirectStreamSource(activeEngine, resolvedTrack)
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
            active.currentTime = seekTarget
          } catch {}
          if (!autoPlay) {
            try { active.pause() } catch {}
            return undefined
          }
          return active.play()
        })
        .then(() => {
          if (requestSeq !== playRequestSeq) return
          if (!autoPlay) {
            set({ isPlaying: false, isBuffering: false })
            setMediaSessionPlaybackState(false)
            return
          }
          set({ isPlaying: true })
          setMediaSessionPlaybackState(true)
          refreshMediaSessionTransportControls()
          scheduleMediaSessionTransportRefresh()
          triggerPrefetch(get()) // Prefetch next track right away
          prefetchAdjacentForIOS(get())
        })
        .catch(async (error) => {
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

          await assignDirectStreamSource(activeEngine, resolvedTrack)
          applyClipStartReliably(active, resolvedTrack)
          if (!primeBackgroundFadeInForTrack(resolvedTrack)) ensureEngineAudible(activeEngine)
          try {
            active.currentTime = seekTarget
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

    // Con el motor en vivo el seek es un seek y nada más. Antes, con crossfade activo,
    // había que re-hornear la ventana entera desde la posición pedida: por eso existía
    // un debounce de 220 ms, una pausa y un `isBuffering`. Todo eso desaparece — cada
    // pista es su propio archivo y el elemento salta directo.
    seek: (time) => {
      stopMix()
      const active = getActive()
      const baseStart = getClipStartSec(get().currentTrack)
      active.currentTime = baseStart + Math.max(0, time)
      set({ progress: Math.max(0, time) })
      // Prevent immediate near-end crossfade after manual seek to avoid silent handoff.
      suppressCrossfadeUntil = Date.now() + 3000
    },

    next: () => {
      endAdvanceInFlight = false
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
      if (crossfadeSec > 0) {
        playContinuous(queue[next], queue, crossfadeSec)
        return
      }
      play(queue[next], queue)
    },

    prev: () => {
      endAdvanceInFlight = false
      stopMix()
      const { queue, queueIndex, play, playContinuous, crossfadeSec } = get()
      if (!queue.length) return
      const currentProgress = get().progress || 0
      const target = currentProgress > 3 ? queueIndex : (queueIndex - 1 + queue.length) % queue.length
      set({ queueIndex: target })
      if (crossfadeSec > 0) {
        playContinuous(queue[target], queue, crossfadeSec)
        return
      }
      play(queue[target], queue)
    },

    stopAndClose: () => {
      endAdvanceInFlight = false
      stopMix()
      stopSilentKeeper()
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
        hideTrackNav: false,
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
