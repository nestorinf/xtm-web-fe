import type { Track } from './stores/libraryStore'
import { getApiUrl } from './config'
import { useAuthStore } from './stores/authStore'
import { getOfflineTrackBlob, isOfflineTrackStored, saveOfflineTrackBlob } from './offlineStorage'
import { beginSentinelDownload, endSentinelDownload } from './crashSentinel'

const isYouTubeUrl = (url: string) => /youtube\.com|youtu\.be/i.test(url)
const isSoundCloudUrl = (url: string) => /soundcloud\.com|snd\.sc/i.test(url)
const isSafariBrowser = () => {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg/i.test(ua)
  const isIpadOsDesktopUa = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
  return isSafari || isIpadOsDesktopUa
}
const OFFLINE_AUDIO_CACHE = 'xtreme-audio-offline-v1'
const inFlight = new Map<string, Promise<void>>()
const blockedStreamUntil = new Map<string, number>()
let playbackPrefetchRunId = 0
const BLOCK_TTL_MS = 15 * 60 * 1000
const ENABLE_YOUTUBE_BACKGROUND_CACHE = import.meta.env.VITE_ENABLE_YOUTUBE_BACKGROUND_CACHE === 'true'
const ENABLE_YOUTUBE_WARMUP = import.meta.env.VITE_ENABLE_YOUTUBE_WARMUP === 'true'
const ENABLE_STREAM_PREPARE_REALTIME = false
const STREAM_PREPARE_TIMEOUT_MS = Number(import.meta.env.VITE_STREAM_PREPARE_TIMEOUT_MS || 45000)
const STREAM_PREPARE_POLL_MS = Number(import.meta.env.VITE_STREAM_PREPARE_POLL_MS || 1000)

const now = () => Date.now()
const getTrackStreamKey = (track: Track) => getTrackStreamUrl(track)
const shouldSkipTempBlock = (track: Track) => isYouTubeUrl(track.url)

const isBlockedKey = (key: string) => {
  const until = blockedStreamUntil.get(key)
  if (!until) return false
  if (until <= now()) {
    blockedStreamUntil.delete(key)
    return false
  }
  return true
}

const markBlockedKey = (key: string, ttlMs = BLOCK_TTL_MS) => {
  blockedStreamUntil.set(key, now() + ttlMs)
}

export const isTrackTemporarilyBlocked = (track: Track) => {
  if (shouldSkipTempBlock(track)) return false
  return isBlockedKey(getTrackStreamKey(track))
}
export const markTrackTemporarilyBlocked = (track: Track, ttlMs = BLOCK_TTL_MS) => {
  if (shouldSkipTempBlock(track)) return
  markBlockedKey(getTrackStreamKey(track), ttlMs)
}

const getTokenHeader = () => {
  const token = useAuthStore.getState().token
  return token ? { Authorization: `Bearer ${token}` } : {}
}

// Las pistas subidas por un DJ se sirven desde `/stream/dj-sold?key=…`, un endpoint que
// exige sesión: sin identidad no hay forma de comprobar que quien pide la pista tiene
// acceso a ella. Pero un `<audio>` NO puede mandar cabeceras, así que la credencial acaba
// en la query del `src` — visible en el DOM y copiable.
//
// Por eso NO se pone ahí el JWT de sesión: si esa URL se filtra, el receptor obtiene la
// cuenta entera. Se pide a xtm-backend un token acotado a ESA pista, que caduca en
// minutos y no lleva permisos.
//
// Aplica a dj-sold y a las pistas SUBIDAS. El stream de YouTube no: es contenido
// público y no lleva credencial.
const isDjSoldStreamUrl = (url: string) => url.includes('/stream/dj-sold')

const extractDjSoldKey = (url: string): string | null => {
  const match = /[?&]key=([^&]+)/.exec(url)
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

// Las pistas subidas tienen el mismo problema que las de dj-sold: el endpoint debe
// comprobar que quien pide la pista es su dueño o alguien a quien se la compartieron,
// y el `<audio>` no puede mandar cabeceras. Antes esta ruta se servía SIN ninguna
// credencial, así que cualquiera podía descargar cualquier pista privada iterando el
// trackId; ahora pide un token acotado a esa pista, igual que dj-sold.
const UPLOADED_TRACK_PATH_REGEX = /\/library\/uploaded-tracks\/([^/?#]+)\/stream/

const isUploadedTrackStreamUrl = (url: string) => UPLOADED_TRACK_PATH_REGEX.test(url)

const extractUploadedTrackId = (url: string): string | null => {
  const match = UPLOADED_TRACK_PATH_REGEX.exec(url)
  return match?.[1] ? decodeURIComponent(match[1]) : null
}

// Los tokens se reutilizan mientras sigan vigentes: una sola pista genera muchas
// peticiones (metadata, rangos, seeks, reconexiones de iOS) y el `src` se reasigna en
// cada una. Pedir un token por asignación sería una llamada de red antes de cada byte.
//
// El margen de 60s evita entregar un token que caduque mientras el elemento pasivo del
// crossfade lo tiene asignado a la espera de sonar.
const djStreamTokenCache = new Map<string, { url: string; expiresAt: number }>()
const inFlightTokenRequest = new Map<string, Promise<string | null>>()
const TOKEN_EXPIRY_MARGIN_MS = 60 * 1000

/**
 * Pide (o reutiliza) el token acotado de una pista.
 *
 * `cacheKey` lleva prefijo de ámbito (`dj:` / `up:`) porque los dos tipos de pista
 * comparten este mapa y sus identificadores podrían colisionar: un objectKey de
 * dj-sold y un trackId numérico son espacios de nombres distintos.
 */
const requestScopedStreamUrl = async (cacheKey: string, endpoint: string): Promise<string | null> => {
  const cached = djStreamTokenCache.get(cacheKey)
  if (cached && cached.expiresAt > now() + TOKEN_EXPIRY_MARGIN_MS) return cached.url

  const pending = inFlightTokenRequest.get(cacheKey)
  if (pending) return pending

  const task = (async () => {
    try {
      const response = await fetch(getApiUrl(endpoint), {
        headers: getTokenHeader(),
        signal: AbortSignal.timeout(10000),
      })
      if (!response.ok) return null
      const data = (await response.json()) as { url?: string; expiresIn?: number }
      if (!data.url) return null
      const url = getApiUrl(data.url)
      djStreamTokenCache.set(cacheKey, {
        url,
        expiresAt: now() + Math.max(0, Number(data.expiresIn) || 0) * 1000,
      })
      return url
    } catch {
      return null
    } finally {
      inFlightTokenRequest.delete(cacheKey)
    }
  })()

  inFlightTokenRequest.set(cacheKey, task)
  return task
}

const requestDjStreamUrl = (key: string) =>
  requestScopedStreamUrl(`dj:${key}`, `/library/dj-sold/stream-token?key=${encodeURIComponent(key)}`)

const requestUploadedTrackUrl = (trackId: string) =>
  requestScopedStreamUrl(
    `up:${trackId}`,
    `/library/uploaded-tracks/${encodeURIComponent(trackId)}/stream-token`
  )

/** Invalida el token de una pista para forzar uno nuevo (p. ej. tras un 403 por caducidad). */
export const invalidateDjStreamToken = (url: string) => {
  const djKey = extractDjSoldKey(url)
  if (djKey) djStreamTokenCache.delete(`dj:${djKey}`)
  const uploadedId = extractUploadedTrackId(url)
  if (uploadedId) djStreamTokenCache.delete(`up:${uploadedId}`)
}

// OJO: esto NO va dentro de getTrackStreamUrl. Esa URL se usa como CLAVE de caché
// (getTrackStreamKey → bloqueos temporales, mapa inFlight) y el token cambia entre
// sesiones: si formara parte de la clave, la misma pista generaría claves distintas y se
// perdería la deduplicación. El token se añade solo al asignar el `src` real.
export const withStreamAuth = async (url: string): Promise<string> => {
  if (!url) return url

  // Si el token no llega, se devuelve la URL sin credencial: el backend responderá 401 y
  // el reproductor lo tratará como cualquier otro fallo de pista, en vez de romperse aquí.
  if (isDjSoldStreamUrl(url)) {
    const key = extractDjSoldKey(url)
    return key ? (await requestDjStreamUrl(key)) || url : url
  }

  if (isUploadedTrackStreamUrl(url)) {
    // Se respeta un `?token=` que ya venga en la URL en vez de pedir otro: así una
    // URL ya firmada (p. ej. reasignada por el reproductor) no gasta una llamada de
    // red por cada asignación del `src`.
    if (/[?&]token=/.test(url)) return url
    const trackId = extractUploadedTrackId(url)
    return trackId ? (await requestUploadedTrackUrl(trackId)) || url : url
  }

  return url
}

const buildAlternateStreamSrc = (src: string): string | null => {
  try {
    const parsed = new URL(src, typeof window !== 'undefined' ? window.location.origin : 'http://localhost')
    const isM4a = parsed.pathname.endsWith('/stream.m4a')
    const isStream = parsed.pathname.endsWith('/stream')
    if (!isM4a && !isStream) return null
    parsed.pathname = isM4a ? parsed.pathname.replace(/\/stream\.m4a$/, '/stream') : parsed.pathname.replace(/\/stream$/, '/stream.m4a')
    return parsed.toString()
  } catch {
    return null
  }
}

type StreamPrepareState = 'pending' | 'ready' | 'failed'
export type StreamPreparePhase = 'queued' | 'connecting' | 'streaming' | 'ready' | 'failed'
export type StreamPrepareProvider =
  | 'yt-dlp'
  | 'pytubefix'
  | 'cobalt'
  | 'cnvmp3'
  | 'invidious'
  | 'piped'
  | string
export type StreamPrepareProgress = {
  phase?: StreamPreparePhase
  provider?: StreamPrepareProvider | null
  bytes?: number
  elapsedMs?: number
}
type StreamPreparePayload = {
  ok?: boolean
  jobId: string
  status: StreamPrepareState
  playUrl?: string
  error?: string
  phase?: StreamPreparePhase
  provider?: StreamPrepareProvider | null
  bytes?: number
  elapsedMs?: number
}
const inFlightPrepare = new Map<string, Promise<void>>()

// Global progress dispatcher — components subscribe by track key, the SSE loop
// pushes updates. Decouples the audioCache plumbing from React UI code.
type ProgressListener = (info: StreamPrepareProgress) => void
const progressListeners = new Map<string, Set<ProgressListener>>()

const emitPrepareProgress = (key: string, info: StreamPrepareProgress) => {
  const listeners = progressListeners.get(key)
  if (!listeners) return
  for (const listener of listeners) {
    try {
      listener(info)
    } catch {
      // listener errors must not break the SSE loop
    }
  }
}

export const subscribePrepareProgress = (
  trackUrl: string,
  persistBucket: boolean,
  listener: ProgressListener
): (() => void) => {
  const key = `${trackUrl}::${persistBucket ? '1' : '0'}`
  let set = progressListeners.get(key)
  if (!set) {
    set = new Set()
    progressListeners.set(key, set)
  }
  set.add(listener)
  return () => {
    const current = progressListeners.get(key)
    if (!current) return
    current.delete(listener)
    if (current.size === 0) progressListeners.delete(key)
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const parseSseEventBlocks = (rawChunk: string) => {
  const blocks = rawChunk.split('\n\n')
  const parsed: Array<{ event: string; data: any }> = []
  for (const blockRaw of blocks) {
    const block = blockRaw.trim()
    if (!block) continue
    const lines = block.split('\n')
    let event = 'message'
    const dataLines: string[] = []
    for (const line of lines) {
      if (line.startsWith('event:')) {
        event = line.slice(6).trim() || 'message'
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim())
      }
    }
    if (!dataLines.length) continue
    const rawData = dataLines.join('\n')
    try {
      parsed.push({ event, data: JSON.parse(rawData) })
    } catch {
      // ignore malformed event payload
    }
  }
  return parsed
}

// Procesa los eventos SSE de un chunk decodificado: reporta progreso y decide
// si el stream ya está listo. Lanza si el backend reportó 'failed'. Extraído
// del bucle de waitPrepareWithSse para acotar su complejidad; el criterio de
// cada evento (progress/status/ready/failed) es idéntico al original.
const processSseChunk = (
  chunk: string,
  onProgress?: (payload: StreamPreparePayload) => void
): boolean => {
  for (const evt of parseSseEventBlocks(chunk)) {
    const payload = evt?.data as StreamPreparePayload | undefined
    if (!payload) continue
    if (onProgress && (evt.event === 'progress' || evt.event === 'status')) {
      onProgress(payload)
    }
    const status = String(payload.status || '').toLowerCase()
    if (status === 'ready') return true
    if (status === 'failed') throw new Error(String(payload.error || 'STREAM_PREPARE_FAILED'))
  }
  return false
}

const waitPrepareWithSse = async (
  jobId: string,
  timeoutMs: number,
  onProgress?: (payload: StreamPreparePayload) => void
): Promise<void> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('STREAM_PREPARE_TIMEOUT')), timeoutMs)
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  try {
    const res = await fetch(getApiUrl(`/stream/prepare/events/${encodeURIComponent(jobId)}`), {
      method: 'GET',
      headers: {
        ...getTokenHeader(),
        Accept: 'text/event-stream',
      },
      cache: 'no-store',
      signal: controller.signal,
    })
    if (!res.ok || !res.body) throw new Error(`STREAM_PREPARE_SSE_${res.status}`)

    reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const cut = buffer.lastIndexOf('\n\n')
      if (cut < 0) continue
      const chunk = buffer.slice(0, cut)
      buffer = buffer.slice(cut + 2)
      if (processSseChunk(chunk, onProgress)) return
    }
    throw new Error('STREAM_PREPARE_STREAM_CLOSED')
  } finally {
    clearTimeout(timer)
    try {
      await reader?.cancel()
    } catch {}
  }
}

const waitPrepareWithPolling = async (jobId: string, timeoutMs: number): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const res = await fetch(getApiUrl(`/stream/prepare/${encodeURIComponent(jobId)}/status`), {
      method: 'GET',
      headers: getTokenHeader(),
      cache: 'no-store',
    })
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as StreamPreparePayload | null
      const status = String(data?.status || '').toLowerCase()
      if (status === 'ready') return
      if (status === 'failed') throw new Error(String(data?.error || 'STREAM_PREPARE_FAILED'))
    }
    await sleep(STREAM_PREPARE_POLL_MS)
  }
  throw new Error('STREAM_PREPARE_TIMEOUT')
}

// Cuerpo del "prepare" en tiempo real: pide al backend que empiece a bajar/cachear
// el stream, y si no llega 'ready' de una espera por SSE (con fallback a polling).
// Extraída del IIFE de prepareTrackStreamRealtime para acotar su complejidad;
// la secuencia de estados (ready/failed/esperar) es idéntica a la original.
const runPrepareStreamTask = async (
  track: Track,
  persistBucket: boolean,
  timeoutMs: number,
  dispatchProgress: (payload: StreamPreparePayload) => void,
): Promise<void> => {
  const res = await fetch(getApiUrl('/stream/prepare'), {
    method: 'POST',
    headers: {
      ...getTokenHeader(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      url: track.url,
      persist_bucket: persistBucket,
      title: track.title || '',
      channel: track.channel || '',
      durationRaw: track.durationRaw || '',
    }),
  })
  const data = (await res.json().catch(() => null)) as StreamPreparePayload | null
  if (!res.ok || !data?.jobId) throw new Error(String(data?.error || `STREAM_PREPARE_${res.status}`))
  dispatchProgress(data)
  const status = String(data.status || '').toLowerCase()
  if (status === 'ready') return
  if (status === 'failed') throw new Error(String(data.error || 'STREAM_PREPARE_FAILED'))

  try {
    await waitPrepareWithSse(data.jobId, timeoutMs, dispatchProgress)
  } catch {
    await waitPrepareWithPolling(data.jobId, timeoutMs)
  }
}

export const prepareTrackStreamRealtime = async (
  track: Track,
  options?: { timeoutMs?: number }
): Promise<void> => {
  if (!ENABLE_STREAM_PREPARE_REALTIME) return
  if (!isYouTubeUrl(track.url)) return
  if (typeof navigator !== 'undefined' && !navigator.onLine) return
  const src = getTrackStreamUrl(track)
  if (!src || src.startsWith('blob:') || src.startsWith('data:')) return
  try {
    if (await isOfflineTrackStored(track, src)) return
    if (canUseBrowserCache()) {
      const cached = await getCachedResponse(src)
      if (cached?.ok) return
    }
  } catch {}
  const key = `${track.url}::${track.persist_bucket || (track as any).persistBucket ? '1' : '0'}`
  const current = inFlightPrepare.get(key)
  if (current != null) return current

  const persist_bucket = !!(track.persist_bucket || (track as any).persistBucket)
  const dispatchProgress = (payload: StreamPreparePayload) => {
    emitPrepareProgress(key, {
      phase: payload.phase,
      provider: payload.provider ?? null,
      bytes: payload.bytes ?? 0,
      elapsedMs: payload.elapsedMs ?? 0,
    })
  }

  const timeoutMs = Math.max(5000, options?.timeoutMs || STREAM_PREPARE_TIMEOUT_MS)
  const task = runPrepareStreamTask(track, persist_bucket, timeoutMs, dispatchProgress).finally(() => {
    inFlightPrepare.delete(key)
    emitPrepareProgress(key, { phase: 'ready', elapsedMs: 0 })
  })

  inFlightPrepare.set(key, task)
  return task
}

const fetchStreamWithFallback = async (track: Track, primarySrc: string): Promise<{ response: Response; usedSrc: string }> => {
  const headers = getTokenHeader()
  const attempts = [primarySrc]
  const alternate = isYouTubeUrl(track.url) ? buildAlternateStreamSrc(primarySrc) : null
  if (alternate && alternate !== primarySrc) attempts.push(alternate)

  let lastError: unknown = null
  for (const src of attempts) {
    try {
      // credentials:'include' so the auth COOKIE travels too. The <audio> element
      // plays protected DJ streams (/stream/dj-sold) via the cookie automatically;
      // without this, the render/download fetch only sent the Bearer header and a
      // cookie-gated DJ track failed to fetch → its window lost crossfade.
      const response = await fetch(new Request(src, { method: 'GET', headers, credentials: 'include' }))
      if (response.ok) return { response, usedSrc: src }
      lastError = new Error(`STREAM_FETCH_FAILED_${response.status}`)
    } catch (error) {
      lastError = error
    }
  }

  throw lastError || new Error('STREAM_FETCH_FAILED')
}

// Extraído para no duplicar el ternario anidado y bajar la complejidad de
// getTrackStreamUrl (S3776).
const resolveStreamSource = (track: Track): 'youtube' | 'soundcloud' | null => {
  if (track.source) return track.source
  if (isYouTubeUrl(track.url)) return 'youtube'
  if (isSoundCloudUrl(track.url)) return 'soundcloud'
  return null
}

// Params extra que solo aplican cuando la pista se persiste en el bucket.
const appendPersistBucketParams = (params: URLSearchParams, track: Track) => {
  if (!(track.persist_bucket || (track as any).persistBucket)) return
  params.set('persist_bucket', 'true')
  if (track.title) params.set('title', track.title)
  if (track.channel) params.set('channel', track.channel)
  if (track.durationRaw) params.set('durationRaw', track.durationRaw)
}

export const getTrackStreamUrl = (track: Track) => {
  if (track.url.startsWith('blob:') || track.url.startsWith('data:')) return track.url
  const source = resolveStreamSource(track)
  if (source) {
    // Safari is more reliable with a stable file/range endpoint than live chunked audio.
    const base = getApiUrl(isSafariBrowser() ? '/stream.m4a' : '/stream')
    const params = new URLSearchParams({ source, url: track.url })
    appendPersistBucketParams(params, track)
    return `${base}?${params.toString()}`
  }
  if (track.url.startsWith('/')) return getApiUrl(track.url)
  return track.url
}

export const warmServerTrack = async (track: Track) => {
  if (!isYouTubeUrl(track.url)) return
  if (!ENABLE_YOUTUBE_WARMUP) return
  if (isTrackTemporarilyBlocked(track)) return
  try {
    await fetch(
      getApiUrl(`/stream/cache?source=youtube&url=${encodeURIComponent(track.url)}${track.persist_bucket || (track as any).persistBucket ? '&persist_bucket=true' : ''}`),
      {
      method: 'POST',
      }
    )
  } catch {}
}

export const warmTrack = async (track?: Track | null) => {
  if (!track) return
  void warmServerTrack(track)
}

const canUseBrowserCache = () => typeof window !== 'undefined' && 'caches' in window

const getCachedResponse = async (src: string) => {
  if (!canUseBrowserCache()) return null
  try {
    const cache = await caches.open(OFFLINE_AUDIO_CACHE)
    const matched = await cache.match(src, { ignoreVary: true })
    return matched ?? null
  } catch {
    return null
  }
}

// Download ONE track to the offline store while reporting byte-level progress
// (0–100). Reads the response body as a stream and compares received bytes against
// Content-Length, so the UI can show a real per-song percentage. Returns true if the
// track ended up stored. onProgress(percent) — percent is -1 when the server sends no
// Content-Length (indeterminate); otherwise 0..100.
// Lee el cuerpo de la respuesta reportando progreso 0–100 (o -1 si no hay
// Content-Length). Usa streaming si el navegador lo soporta; si no, cae a un
// blob() simple sin progreso. Extraída de downloadTrackWithProgress para
// acotar su complejidad; el criterio de progreso es idéntico al original.
const readResponseBodyWithProgress = async (
  response: Response,
  total: number,
  contentType: string,
  onProgress?: (percent: number) => void,
): Promise<Blob> => {
  if (!(response.body && typeof response.body.getReader === 'function')) {
    // Streaming not available — fall back to a plain (no-progress) download.
    if (!total) onProgress?.(-1)
    return response.blob()
  }
  const reader = response.body.getReader()
  const chunks: BlobPart[] = []
  let received = 0
  if (!total) onProgress?.(-1)
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(value)
      received += value.length
      if (total > 0) onProgress?.(Math.min(99, Math.round((received / total) * 100)))
    }
  }
  return new Blob(chunks, { type: contentType })
}

export const downloadTrackWithProgress = async (
  track: Track,
  onProgress?: (percent: number) => void,
): Promise<boolean> => {
  const src = getTrackStreamUrl(track)
  if (!src || src.startsWith('blob:') || src.startsWith('data:')) {
    onProgress?.(100)
    return true
  }
  if (await isOfflineTrackStored(track, src)) {
    onProgress?.(100)
    return true
  }
  if (canUseBrowserCache()) {
    const existing = await getCachedResponse(src)
    if (existing) {
      onProgress?.(100)
      return true
    }
  }

  onProgress?.(0)
  // Marca la descarga como en curso para el detector de crashes: bajar y reproducir a la
  // vez es un pico de memoria concentrado, y el primer reporte de pantalla blanca fue
  // justo descargando. El `finally` es obligatorio — si el flag quedara pegado en true
  // por un fallo, todos los reportes posteriores mentirían.
  beginSentinelDownload()
  try {
    const { response } = await fetchStreamWithFallback(track, src)
    if (!response.ok) return false

    const total = Number(response.headers.get('Content-Length') || 0)
    const contentType = response.headers.get('Content-Type') || 'audio/mpeg'
    const blob = await readResponseBodyWithProgress(response, total, contentType, onProgress)

    if (!blob.size) return false
    await saveOfflineTrackBlob(track, src, blob)
    if (canUseBrowserCache()) {
      try {
        const cache = await caches.open(OFFLINE_AUDIO_CACHE)
        await cache.put(
          src,
          new Response(blob, { headers: { 'Content-Type': blob.type, 'Content-Length': String(blob.size) } }),
        )
      } catch {}
    }
    if (isYouTubeUrl(track.url)) void warmServerTrack(track)
    onProgress?.(100)
    return true
  } finally {
    endSentinelDownload()
  }
}

export const cacheTrackInBackground = async (track: Track, options?: { force?: boolean }) => {
  const force = !!options?.force
  if (!force && isYouTubeUrl(track.url) && !ENABLE_YOUTUBE_BACKGROUND_CACHE) return
  const src = getTrackStreamUrl(track)
  if (!src || src.startsWith('blob:') || src.startsWith('data:')) return
  if (!shouldSkipTempBlock(track) && isBlockedKey(src)) return

  const stored = await isOfflineTrackStored(track, src)
  if (stored) return

  if (canUseBrowserCache()) {
    const existing = await getCachedResponse(src)
    if (existing) return
  }

  const current = inFlight.get(src)
  if (current != null) {
    await current
    return
  }

  const job = (async () => {
    const { response } = await fetchStreamWithFallback(track, src)
    if (!response.ok) {
      if (!shouldSkipTempBlock(track) && response.status === 503) {
        markBlockedKey(src)
      }
      return
    }

    const responseClone = response.clone()
    const blob = await response.blob()
    if (!blob.size) return
    await saveOfflineTrackBlob(track, src, blob)

    if (canUseBrowserCache()) {
      const cache = await caches.open(OFFLINE_AUDIO_CACHE)
      await cache.put(src, responseClone)
    }
    if (isYouTubeUrl(track.url)) {
      void warmServerTrack(track)
    }
  })().finally(() => {
      inFlight.delete(src)
    })

  inFlight.set(src, job)
  try {
    await job
  } catch {}
}

export const cacheTracksInBackground = async (tracks: Track[], maxToQueue = 30) => {
  if (typeof window === 'undefined') return
  const unique = new Map<string, Track>()
  tracks.forEach((track) => {
    if (isYouTubeUrl(track.url) && !ENABLE_YOUTUBE_BACKGROUND_CACHE) return
    const key = getTrackStreamUrl(track)
    if (!key || unique.has(key)) return
    unique.set(key, track)
  })
  const items = Array.from(unique.values()).slice(0, maxToQueue)
  items.forEach((track, idx) => {
    window.setTimeout(() => {
      void cacheTrackInBackground(track).catch(() => {})
    }, idx * 180)
  })
}

export const cancelPlaybackPrefetch = () => {
  playbackPrefetchRunId += 1
}

// Dedup por URL de stream, saltando blob:/data: y respetando el tope.
// Extraído de prefetchTracksForPlayback para acotar su complejidad (S3776);
// mismo criterio y mismo orden de inserción que tenía inline.
const collectUniquePrefetchTracks = (tracks: Track[], maxTracks: number) => {
  const unique = new Map<string, Track>()
  for (const track of tracks) {
    if (!track?.url) continue
    const key = getTrackStreamUrl(track)
    if (!key || key.startsWith('blob:') || key.startsWith('data:') || unique.has(key)) continue
    unique.set(key, track)
    if (unique.size >= maxTracks) break
  }
  return unique
}

export const prefetchTracksForPlayback = (
  tracks: Track[],
  options?: {
    maxTracks?: number
    delayMs?: number
    initialDelayMs?: number
  }
) => {
  if (typeof window === 'undefined') return () => {}

  const runId = ++playbackPrefetchRunId
  const maxTracks = Math.max(1, options?.maxTracks ?? 80)
  const delayMs = Math.max(0, options?.delayMs ?? 650)
  const initialDelayMs = Math.max(0, options?.initialDelayMs ?? 350)

  const unique = collectUniquePrefetchTracks(tracks, maxTracks)

  let stopped = false
  const shouldStop = () => stopped || runId !== playbackPrefetchRunId

  const timer = window.setTimeout(() => {
    void (async () => {
      for (const track of unique.values()) {
        if (shouldStop()) return
        if (typeof navigator !== 'undefined' && !navigator.onLine) return
        if (typeof document !== 'undefined' && document.hidden) return

        try {
          if (await isTrackCached(track)) continue
          if (shouldStop()) return
          await cacheTrackInBackground(track, { force: true })
        } catch {}

        if (delayMs > 0) await sleep(delayMs)
      }
    })()
  }, initialDelayMs)

  return () => {
    stopped = true
    window.clearTimeout(timer)
    if (playbackPrefetchRunId === runId) playbackPrefetchRunId += 1
  }
}

export const isTrackCached = async (track: Track): Promise<boolean> => {
  const src = getTrackStreamUrl(track)
  if (!src || src.startsWith('blob:') || src.startsWith('data:')) return true
  const stored = await isOfflineTrackStored(track, src)
  if (stored) return true
  const cached = await getCachedResponse(src)
  return !!cached
}

export const getCachedTrackObjectUrl = async (track: Track): Promise<string | null> => {
  const src = getTrackStreamUrl(track)
  if (!src || src.startsWith('blob:') || src.startsWith('data:')) return null

  try {
    const offlineBlob = await getOfflineTrackBlob(track, src)
    if (offlineBlob && offlineBlob.size) {
      return URL.createObjectURL(offlineBlob)
    }
  } catch {}

  const cached = await getCachedResponse(src)
  if (!cached || !cached.ok) return null
  const blob = await cached.blob()
  if (!blob.size) return null
  return URL.createObjectURL(blob)
}

export const fetchTrackObjectUrlForPlayback = async (track: Track): Promise<string> => {
  const src = getTrackStreamUrl(track)
  if (!src) throw new Error('INVALID_STREAM_URL')
  if (src.startsWith('blob:') || src.startsWith('data:')) return src
  if (!shouldSkipTempBlock(track) && isBlockedKey(src)) throw new Error('TRACK_BLOCKED_TEMPORARILY')

  const { response } = await fetchStreamWithFallback(track, src)

  const clone = response.clone()
  const blob = await response.blob()
  if (!blob.size) throw new Error('STREAM_BLOB_EMPTY')

  try {
    await saveOfflineTrackBlob(track, src, blob)
  } catch {}

  if (canUseBrowserCache()) {
    try {
      const cache = await caches.open(OFFLINE_AUDIO_CACHE)
      await cache.put(src, clone)
    } catch {}
  }

  return URL.createObjectURL(blob)
}
