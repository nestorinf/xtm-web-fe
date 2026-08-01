import type { Track } from './stores/libraryStore'
import { getApiUrl } from './config'
import { useAuthStore } from './stores/authStore'
import { getOfflineTrackBlob, isOfflineTrackStored, saveOfflineTrackBlob } from './offlineStorage'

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

// El mismo `source ||  (isYouTube ? ... : isSoundCloud ? ... : null)` estaba
// repetido en getTrackStreamUrl y canUseContinuousStreamTrack. Extraído sin
// cambiar el criterio: solo evita duplicar el ternario anidado y baja la
// complejidad de getTrackStreamUrl (S3776).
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

export const canUseContinuousStreamTrack = (track?: Track | null) => {
  if (!track?.url) return false
  if (track.url.startsWith('blob:') || track.url.startsWith('data:')) return false
  if (resolveStreamSource(track)) return true
  // DJ / uploaded / any backend audio track: the continuous blob can be rendered from
  // its real stream URL (same fetch path offline download uses), so it must NOT be
  // excluded from crossfade — otherwise one such track disables crossfade for the
  // whole window (notably in lockscreen/background, where the baked blob is the only
  // thing that survives). If a specific track can't be rendered, playContinuous
  // catches and falls back to plain playback, so accepting it here is safe.
  const resolved = getTrackStreamUrl(track)
  return !!resolved && !resolved.startsWith('blob:') && !resolved.startsWith('data:')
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

// ─── Client-side continuous crossfade render ─────────────────────────────────
// Replaces the backend `/stream/continuous/session` endpoint. Instead of asking
// the server to render a crossfaded stream (CPU/encode heavy, re-rendered per hop),
// we decode the already-cached track blobs locally, mix them with equal-power
// crossfade curves into a single OfflineAudioContext render, and expose the result
// as ONE WAV object URL. A single <audio> element playing one plain media URL is
// the only thing iOS keeps alive on the lock screen, so the crossfade survives
// background/lockscreen — without any backend involvement.

type ContinuousRenderResult = {
  objectUrl: string
  // The underlying WAV blob is retained so the player can mint a FRESH object URL
  // on an iOS lock-screen resume (re-assigning the same URL is a no-op and leaves
  // the element routed to silence; a new URL forces a real reload).
  blob: Blob
  durations: number[]
  totalDuration: number
}

const DECODE_SAMPLE_RATE = 44100

// Bytes que ocupa 1 segundo del WAV que produce renderContinuousBlob:
// sample rate x 2 canales x 2 bytes (16-bit PCM). Se exporta para que quien arma la
// ventana pueda calcular EXACTAMENTE cuánto va a pesar el blob antes de hornearlo,
// en vez de estimarlo con un tope de minutos fijo.
export const CONTINUOUS_BYTES_PER_SECOND = DECODE_SAMPLE_RATE * 2 * 2

// Bytes que ocupa 1 segundo de audio YA DECODIFICADO (`AudioBuffer` = Float32 por
// canal): sample rate x 2 canales x 4 bytes. Es el DOBLE que el WAV, y es RAM de
// verdad — no blob storage.
//
// Importa porque es el término dominante del pico de memoria del horneado, y depende
// de la pista MÁS LARGA de la ventana, no de cuántas pistas tenga. Quien dimensiona la
// ventana necesita las dos cifras por separado: esta acota qué pista se puede decodificar,
// CONTINUOUS_BYTES_PER_SECOND acota cuánto puede pesar el blob resultante.
export const CONTINUOUS_DECODE_BYTES_PER_SECOND = DECODE_SAMPLE_RATE * 2 * 4

// Tamaño del trozo con el que se suelta el PCM mezclado hacia el Blob (~2 MiB:
// frames x 2 canales x 2 bytes). Se reutiliza el mismo Int16Array en cada vuelta.
const CHUNK_FRAMES = 1 << 19

// Pico de RAM del horneado, calculado — no estimado a ojo. Tres términos:
//
//  1. La pista decodificada de turno (Float32). Domina, y depende de la pista más
//     larga: una de 7 min son ~148 MB.
//  2. El acumulador deslizante de solapes, que solo cubre la zona de crossfade.
//  3. El trozo de salida, que es fijo y se reutiliza.
//
// NINGUNO depende de cuántas pistas tenga la ventana: desde que las partes se sueltan
// como Blob (ver PASE 2), el PCM ya mezclado no vive en el heap de JS. Por eso el
// tamaño de ventana lo acota el blob storage, no la RAM.
export const estimateContinuousRenderPeakBytes = (
  longestTrackSec: number,
  crossfadeSec: number,
): number =>
  Math.max(0, longestTrackSec) * CONTINUOUS_DECODE_BYTES_PER_SECOND +
  Math.max(0, crossfadeSec) * CONTINUOUS_BYTES_PER_SECOND +
  CHUNK_FRAMES * 2 * 2
let decodeAudioContext: BaseAudioContext | null = null

const getDecodeContext = (): BaseAudioContext => {
  if (decodeAudioContext) return decodeAudioContext
  const OfflineCtor =
    (typeof window !== 'undefined' &&
      ((window as any).OfflineAudioContext || (window as any).webkitOfflineAudioContext)) ||
    null
  if (!OfflineCtor) throw new Error('CONTINUOUS_RENDER_UNSUPPORTED')
  // Decoding only needs a context for its sample rate; length is irrelevant.
  decodeAudioContext = new OfflineCtor(2, 1, DECODE_SAMPLE_RATE) as BaseAudioContext
  return decodeAudioContext
}

const decodeArrayBuffer = (ctx: BaseAudioContext, data: ArrayBuffer): Promise<AudioBuffer> =>
  new Promise<AudioBuffer>((resolve, reject) => {
    try {
      // Promise form (modern) with callback fallback (older Safari).
      const maybePromise = ctx.decodeAudioData(data, resolve, reject)
      if (maybePromise != null && typeof (maybePromise as Promise<AudioBuffer>).then === 'function') {
        ;(maybePromise as Promise<AudioBuffer>).then(resolve, reject)
      }
    } catch (error) {
      reject(error)
    }
  })

// Get the full compressed audio for a track as a Blob (required for decoding —
// a partial stream is not decodable). Reuses the cached blob if present;
// otherwise fetches it once (with provider fallback) and persists it for reuse.
const getTrackBlobForRender = async (track: Track): Promise<Blob> => {
  const src = getTrackStreamUrl(track)
  if (!src) throw new Error('INVALID_STREAM_URL')

  try {
    const offline = await getOfflineTrackBlob(track, src)
    if (offline && offline.size) return offline
  } catch {}

  if (canUseBrowserCache()) {
    const cached = await getCachedResponse(src)
    if (cached?.ok) {
      const blob = await cached.blob()
      if (blob.size) return blob
    }
  }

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
  return blob
}

// Cede el hilo principal para que el mezclado no lo bloquee de corrido. Una ventana de
// 20 min son ~53 millones de iteraciones: hacerlas seguidas congela la UI y le roba el
// hilo al elemento <audio> (el horneado arranca 45 s antes del borde de ventana).
//
// Se cede con MessageChannel, NO con setTimeout. iOS estrangula los timers cuando la app
// está en segundo plano (pantalla bloqueada durante la clase, que es el caso real): un
// setTimeout(0) puede tardar más de un segundo. Por eso antes acá NO se cedía en
// background — justo el escenario donde ocurría la pausa audible. Un puerto de
// MessageChannel se entrega como tarea normal y no lo alcanza ese estrangulamiento, así
// que se puede ceder SIEMPRE: el horneado termina a tiempo y sin quitarle el hilo al
// audio en ningún estado de la app.
// ~1.5 s de audio por tramo a 44.1 kHz. Antes era 1<<18 (~6 s ≈ 260k iteraciones de
// golpe): un bloque así ya es perceptible en un móvil. Ceder con MessageChannel es
// barato, así que conviene el tramo corto.
const MIX_YIELD_FRAMES = 1 << 16
const yieldMixLoop = (): Promise<void> => {
  if (typeof MessageChannel === 'undefined') {
    return new Promise((resolve) => setTimeout(resolve, 0))
  }
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      resolve()
    }
    channel.port2.postMessage(null)
  })
}

// "mm:ss" / "hh:mm:ss" → segundos. Misma lógica que `parseDuration` en playerStore
// (privada allí, y playerStore ya importa de este módulo: importarla al revés sería un
// ciclo). Es la fuente de la duración estimada del pase 1, para no tener que decodificar
// la pista entera solo para medirla.
const parseDurationRawSec = (raw?: string): number => {
  if (!raw) return 0
  const parts = raw.split(':').map(Number)
  if (parts.some((part) => !Number.isFinite(part))) return 0
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  return 0
}

const getRenderClipBounds = (track: Track, bufferDuration: number) => {
  const rawStart = Number.isFinite(track.clipStartSec) ? Math.max(0, Number(track.clipStartSec)) : 0
  const rawEnd = Number.isFinite(track.clipEndSec) ? Math.max(0, Number(track.clipEndSec)) : null
  const clipStart = Math.min(rawStart, Math.max(0, bufferDuration - 0.05))
  const clipEnd = rawEnd !== null ? Math.min(rawEnd, bufferDuration) : bufferDuration
  return { clipStart, clipEnd: Math.max(clipStart, clipEnd) }
}

// Escribe la cabecera WAV EN EL MISMO ArrayBuffer que ya contiene el PCM interleaved
// (little-endian, como exige WAV; todas las plataformas objetivo lo son).
//
// Antes esto recibía un Int16Array aparte, asignaba un segundo ArrayBuffer de igual tamaño
// y copiaba todo con .set(). Para una ventana de 20 min eso era ~211 MB extra más un memcpy
// completo EN EL HILO PRINCIPAL, mientras suena la música: pico de ~422 MB y un freeze
// audible. Ahora el mezclado escribe directo en el buffer final y acá solo van 44 bytes.
const writeWavHeaderFor = (
  buffer: ArrayBuffer,
  dataSize: number,
  sampleRate: number,
  numChannels: number,
): void => {
  const blockAlign = numChannels * 2
  const view = new DataView(buffer)
  const writeString = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i))
  }
  writeString(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, 16, true)
  writeString(36, 'data')
  view.setUint32(40, dataSize, true)
}

export const renderContinuousBlob = async (
  tracks: Track[],
  crossfadeSec: number,
  startOffsetSec = 0,
): Promise<ContinuousRenderResult> => {
  if (!Array.isArray(tracks) || tracks.length < 2) {
    throw new Error('CONTINUOUS_RENDER_NEEDS_TWO_TRACKS')
  }
  const SR = DECODE_SAMPLE_RATE
  const decodeCtx = getDecodeContext()
  const safeCrossfade = Math.max(0, crossfadeSec)

  // PASE 1 — solo TRAER los blobs comprimidos y medir la duración SIN decodificar.
  //
  // Antes acá se decodificaba cada pista entera nada más que para leer
  // `decoded.duration`, y el pase 2 volvía a decodificarla para mezclar: 2 decodes por
  // pista, 16 en una ventana de 8. `decodeAudioData` es una tarea nativa que NO se puede
  // interrumpir ni ceder, y compite con el hilo que alimenta al elemento <audio>. En
  // offline no hay espera de red que las separe, así que caían todas seguidas y alguna
  // aterrizaba justo en el crossfade => la pausa de ~1 s. Con la mitad de decodes y el
  // yield de abajo, el horneado deja de competir con la reproducción.
  //
  // La duración sale de `durationRaw`, la MISMA fuente que usa playerStore para su
  // timeline (`getTrackDurationForTimeline`), así que ambos quedan consistentes por
  // construcción. Si una pista no trae ese metadato se decodifica SOLO esa para medirla:
  // preferimos el decode extra puntual antes que desalinear la ventana entera.
  //
  // Una sobreestimación del metadato es inocua: el pase 2 acota `playFrames` por el
  // largo real del buffer. Contra la subestimación (cortaría el final de la pista) se
  // agrega un margen y se corrige con la duración real al decodificar en el pase 2.
  const blobs: Blob[] = []
  const clipStarts: number[] = []
  const fullDurations: number[] = []
  for (let i = 0; i < tracks.length; i += 1) {
    const blob = await getTrackBlobForRender(tracks[i])
    blobs.push(blob)
    let sourceDuration = parseDurationRawSec(tracks[i].durationRaw)
    if (!(sourceDuration > 0)) {
      const decoded = await decodeArrayBuffer(decodeCtx, await blob.arrayBuffer())
      sourceDuration = decoded.duration
    }
    const { clipStart, clipEnd } = getRenderClipBounds(tracks[i], sourceDuration)
    clipStarts.push(clipStart)
    fullDurations.push(Math.max(0, clipEnd - clipStart))
  }

  const firstDuration = fullDurations[0] || 0
  const safeStartOffset = Math.max(0, Math.min(startOffsetSec || 0, Math.max(0, firstDuration - 0.05)))

  // Timeline cursor math — identical to playerStore's buildContinuousTimeline.
  const starts: number[] = []
  const effectiveDurations: number[] = []
  let cursor = 0
  fullDurations.forEach((duration, index) => {
    starts[index] = Math.max(0, cursor)
    const eff = index === 0 ? Math.max(0, duration - safeStartOffset) : duration
    effectiveDurations[index] = eff
    cursor += eff
    if (index < fullDurations.length - 1) {
      cursor -= Math.min(safeCrossfade, Math.max(0, eff - 0.25))
    }
  })
  const totalDuration = Math.max(0, cursor)
  const totalFrames = Math.max(1, Math.ceil(totalDuration * SR))

  // PASS 2 — mezcla en STREAMING. El buffer monolítico anterior (16-bit estéreo de toda la
  // ventana: ~202 MB por 20 min, y con la ventana siguiente horneándose el pico eran ~404)
  // existía solo para poder SUMAR los solapes decodificando una pista a la vez. Pero lo
  // único que necesita acumularse son las zonas de crossfade: ~3.4 MB con 20 s. El resto
  // se escribe una sola vez y se suelta como trozo del Blob.
  //
  // Memoria nuestra ahora: acumulador de solape + un trozo + la pista decodificada de turno.
  //
  // Cada tramo se suelta como **Blob**, no como ArrayBuffer. La diferencia es el pico de
  // memoria de todo el motor:
  //
  //   Un ArrayBuffer vive en el heap de JS. Acumular la ventana entera en `ArrayBuffer[]`
  //   y recién armar el Blob al final significaba tener TODO el PCM en el heap hasta la
  //   última línea — cientos de MB para una ventana grande. Que fueran muchas partes
  //   chicas evitaba pedir un bloque contiguo (menos fragmentación), pero no bajaba el
  //   total ni un byte.
  //
  //   Al construir el Blob en el acto, los bytes pasan al blob storage del navegador
  //   —que puede respaldarse en disco— y el ArrayBuffer queda para el GC. El heap solo
  //   guarda los handles.
  //
  // Consecuencia de diseño (la que importa): **el pico de RAM del horneado deja de
  // depender del tamaño de la ventana.** Pasa a mandarlo la pista más larga (lo que se
  // decodifica de a una). Por eso la ventana puede crecer mucho más sin arriesgar la RAM,
  // que es lo que reduce la cantidad de bordes. Ver `estimateContinuousRenderPeakBytes`.
  const parts: Blob[] = []
  let chunk = new Int16Array(CHUNK_FRAMES * 2)
  let chunkFill = 0 // frames escritos en el trozo actual
  let flushedFrames = 0 // frames ya soltados a `parts`

  const flushChunk = () => {
    if (!chunkFill) return
    const bytes = chunkFill * 2 * 2
    // slice() copia solo lo usado; el trozo se reutiliza para el siguiente tramo.
    parts.push(new Blob([chunk.buffer.slice(0, bytes)]))
    flushedFrames += chunkFill
    chunkFill = 0
  }
  // Escribe un frame ya FINAL (nadie más va a sumar ahí) en el trozo en curso.
  const pushFrame = (l: number, r: number) => {
    const o = chunkFill * 2
    chunk[o] = l
    chunk[o + 1] = r
    chunkFill += 1
    if (chunkFill >= CHUNK_FRAMES) flushChunk()
  }
  // Rellena silencio hasta un frame absoluto (hueco por redondeo entre pistas).
  const padUntil = (absFrame: number) => {
    while (flushedFrames + chunkFill < absFrame) pushFrame(0, 0)
  }

  // Acumulador DESLIZANTE: cubre solo los frames que todavía pueden recibir la suma de una
  // pista futura. Al terminar la pista i, todo lo anterior a startFrames[i+1] es final y se
  // suelta como trozo. Tamaño típico = el crossfade (~3.4 MB con 20 s); en el peor caso
  // (crossfade tan grande que el fade-in y el fade-out de una pista se pisan, y el solape
  // involucra tres) crece a una pista, nunca a la ventana completa.
  let acc = new Int16Array(0)
  let accBase = 0
  const ensureAcc = (fromAbs: number, toAbs: number) => {
    if (!acc.length) {
      accBase = fromAbs
      acc = new Int16Array(Math.max(0, toAbs - fromAbs) * 2)
      return
    }
    const accEnd = accBase + acc.length / 2
    if (toAbs > accEnd) {
      const grown = new Int16Array((toAbs - accBase) * 2)
      grown.set(acc, 0)
      acc = grown
    }
  }
  const flushAccUpTo = (absLimit: number) => {
    if (!acc.length) return
    const upto = Math.min(absLimit, accBase + acc.length / 2)
    if (upto <= accBase) return
    padUntil(accBase)
    for (let a = accBase; a < upto; a += 1) {
      const o = (a - accBase) * 2
      pushFrame(acc[o], acc[o + 1])
    }
    const restFrames = accBase + acc.length / 2 - upto
    acc = restFrames > 0 ? new Int16Array(acc.subarray((upto - accBase) * 2)) : new Int16Array(0)
    accBase = upto
  }

  const startFrames = starts.map((value) => Math.round(value * SR))

  for (let i = 0; i < tracks.length; i += 1) {
    const eff = effectiveDurations[i]
    if (eff <= 0) continue
    // Ceder ANTES de decodificar: `decodeAudioData` es una tarea nativa que no se puede
    // interrumpir, así que hay que llegar a ella con la cola de eventos vacía y no
    // encadenada al bucle de mezcla de la pista anterior.
    // eslint-disable-next-line no-await-in-loop
    await yieldMixLoop()
    let decoded: AudioBuffer | null = await decodeArrayBuffer(decodeCtx, await blobs[i].arrayBuffer())
    // eslint-disable-next-line no-await-in-loop
    await yieldMixLoop()
    const ch0 = decoded.getChannelData(0)
    const ch1 = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : ch0 // mono source → centered

    const offsetFrame = Math.round((clipStarts[i] + (i === 0 ? safeStartOffset : 0)) * SR)
    const startFrame = startFrames[i]
    const playFrames = Math.min(Math.round(eff * SR), ch0.length - offsetFrame)

    const overlapInFrames =
      i > 0 ? Math.round(Math.min(safeCrossfade, Math.max(0, effectiveDurations[i - 1] - 0.25)) * SR) : 0
    const overlapOutFrames =
      i < tracks.length - 1 ? Math.round(Math.min(safeCrossfade, Math.max(0, eff - 0.25)) * SR) : 0
    const fadeOutStartFrame = Math.max(overlapInFrames, playFrames - overlapOutFrames)

    ensureAcc(startFrame, Math.min(totalFrames, startFrame + playFrames))

    for (let chunkStart = 0; chunkStart < playFrames; chunkStart += MIX_YIELD_FRAMES) {
      const chunkEnd = Math.min(playFrames, chunkStart + MIX_YIELD_FRAMES)
      for (let k = chunkStart; k < chunkEnd; k += 1) {
        const abs = startFrame + k
        if (abs >= totalFrames) break
        const srcIdx = offsetFrame + k
        if (srcIdx < 0 || srcIdx >= ch0.length) continue
        let gain = 1
        if (overlapInFrames > 0 && k < overlapInFrames) {
          gain = Math.cos((1 - k / overlapInFrames) * 0.5 * Math.PI) // equal-power fade-in
        } else if (overlapOutFrames > 0 && k >= fadeOutStartFrame) {
          const t = Math.min(1, (k - fadeOutStartFrame) / overlapOutFrames)
          gain = Math.cos(t * 0.5 * Math.PI) // equal-power fade-out
        }
        const o = (abs - accBase) * 2
        let l = acc[o] + ch0[srcIdx] * gain * 32767
        if (l > 32767) l = 32767
        else if (l < -32768) l = -32768
        acc[o] = l
        let r = acc[o + 1] + ch1[srcIdx] * gain * 32767
        if (r > 32767) r = 32767
        else if (r < -32768) r = -32768
        acc[o + 1] = r
      }
      // eslint-disable-next-line no-await-in-loop
      await yieldMixLoop()
    }

    // Todo lo anterior al arranque de la próxima pista ya no puede cambiar: se suelta.
    flushAccUpTo(i < tracks.length - 1 ? startFrames[i + 1] : totalFrames)
    decoded = null // release before decoding the next track
  }

  flushAccUpTo(totalFrames)
  padUntil(totalFrames)
  flushChunk()

  const header = new ArrayBuffer(44)
  const dataBytes = parts.reduce((sum, part) => sum + part.size, 0)
  writeWavHeaderFor(header, dataBytes, SR, 2)
  const wavBlob = new Blob([header, ...parts], { type: 'audio/wav' })
  return {
    objectUrl: URL.createObjectURL(wavBlob),
    blob: wavBlob,
    durations: fullDurations,
    totalDuration,
  }
}
