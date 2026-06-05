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
      for (const evt of parseSseEventBlocks(chunk)) {
        const payload = evt?.data as StreamPreparePayload | undefined
        if (!payload) continue
        if (onProgress && (evt.event === 'progress' || evt.event === 'status')) {
          onProgress(payload)
        }
        const status = String(payload.status || '').toLowerCase()
        if (status === 'ready') return
        if (status === 'failed') throw new Error(String(payload.error || 'STREAM_PREPARE_FAILED'))
      }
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
  if (current) return current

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
  const task = (async () => {
    const res = await fetch(getApiUrl('/stream/prepare'), {
      method: 'POST',
      headers: {
        ...getTokenHeader(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ url: track.url, persist_bucket }),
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
  })().finally(() => {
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
      const response = await fetch(new Request(src, { method: 'GET', headers }))
      if (response.ok) return { response, usedSrc: src }
      lastError = new Error(`STREAM_FETCH_FAILED_${response.status}`)
    } catch (error) {
      lastError = error
    }
  }

  throw lastError || new Error('STREAM_FETCH_FAILED')
}

export const getTrackStreamUrl = (track: Track) => {
  if (track.url.startsWith('blob:') || track.url.startsWith('data:')) return track.url
  const source =
    track.source ||
    (isYouTubeUrl(track.url) ? 'youtube' : isSoundCloudUrl(track.url) ? 'soundcloud' : null)
  if (source === 'youtube' || source === 'soundcloud') {
    // Safari is more reliable with a stable file/range endpoint than live chunked audio.
    const base = getApiUrl(isSafariBrowser() ? '/stream.m4a' : '/stream')
    const params = new URLSearchParams({ source, url: track.url })
    if (track.persist_bucket || (track as any).persistBucket) params.set('persist_bucket', 'true')
    return `${base}?${params.toString()}`
  }
  if (track.url.startsWith('/')) return getApiUrl(track.url)
  return track.url
}

export const canUseContinuousStreamTrack = (track?: Track | null) => {
  if (!track?.url) return false
  if (track.url.startsWith('blob:') || track.url.startsWith('data:')) return false
  const source =
    track.source ||
    (isYouTubeUrl(track.url) ? 'youtube' : isSoundCloudUrl(track.url) ? 'soundcloud' : null)
  return source === 'youtube' || source === 'soundcloud'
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
  if (current) {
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

  const unique = new Map<string, Track>()
  for (const track of tracks) {
    if (!track?.url) continue
    const key = getTrackStreamUrl(track)
    if (!key || key.startsWith('blob:') || key.startsWith('data:') || unique.has(key)) continue
    unique.set(key, track)
    if (unique.size >= maxTracks) break
  }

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
  durations: number[]
  totalDuration: number
}

const EQ_POWER_STEPS = 96
let eqPowerFadeInCurve: Float32Array | null = null
let eqPowerFadeOutCurve: Float32Array | null = null

const getEqualPowerCurves = () => {
  if (!eqPowerFadeInCurve || !eqPowerFadeOutCurve) {
    const fadeIn = new Float32Array(EQ_POWER_STEPS)
    const fadeOut = new Float32Array(EQ_POWER_STEPS)
    for (let i = 0; i < EQ_POWER_STEPS; i += 1) {
      const t = i / (EQ_POWER_STEPS - 1)
      // Equal-power: in/out gains keep constant perceived loudness through the overlap.
      fadeIn[i] = Math.cos((1 - t) * 0.5 * Math.PI)
      fadeOut[i] = Math.cos(t * 0.5 * Math.PI)
    }
    eqPowerFadeInCurve = fadeIn
    eqPowerFadeOutCurve = fadeOut
  }
  return { fadeIn: eqPowerFadeInCurve, fadeOut: eqPowerFadeOutCurve }
}

const DECODE_SAMPLE_RATE = 44100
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
      if (maybePromise && typeof (maybePromise as Promise<AudioBuffer>).then === 'function') {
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

const getRenderClipBounds = (track: Track, bufferDuration: number) => {
  const rawStart = Number.isFinite(track.clipStartSec) ? Math.max(0, Number(track.clipStartSec)) : 0
  const rawEnd = Number.isFinite(track.clipEndSec) ? Math.max(0, Number(track.clipEndSec)) : null
  const clipStart = Math.min(rawStart, Math.max(0, bufferDuration - 0.05))
  const clipEnd = rawEnd !== null ? Math.min(rawEnd, bufferDuration) : bufferDuration
  return { clipStart, clipEnd: Math.max(clipStart, clipEnd) }
}

const audioBufferToWavBlob = (buffer: AudioBuffer): Blob => {
  const numChannels = buffer.numberOfChannels
  const sampleRate = buffer.sampleRate
  const numFrames = buffer.length
  const bytesPerSample = 2
  const blockAlign = numChannels * bytesPerSample
  const dataSize = numFrames * blockAlign
  const arrayBuffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(arrayBuffer)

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

  const channels: Float32Array[] = []
  for (let c = 0; c < numChannels; c += 1) channels.push(buffer.getChannelData(c))

  let offset = 44
  for (let frame = 0; frame < numFrames; frame += 1) {
    for (let c = 0; c < numChannels; c += 1) {
      let sample = channels[c][frame]
      sample = Math.max(-1, Math.min(1, sample))
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
      offset += 2
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' })
}

export const renderContinuousBlob = async (
  tracks: Track[],
  crossfadeSec: number,
  startOffsetSec = 0,
): Promise<ContinuousRenderResult> => {
  if (!Array.isArray(tracks) || tracks.length < 2) {
    throw new Error('CONTINUOUS_RENDER_NEEDS_TWO_TRACKS')
  }
  const OfflineCtor =
    (typeof window !== 'undefined' &&
      ((window as any).OfflineAudioContext || (window as any).webkitOfflineAudioContext)) ||
    null
  if (!OfflineCtor) throw new Error('CONTINUOUS_RENDER_UNSUPPORTED')

  const decodeCtx = getDecodeContext()
  const buffers = await Promise.all(
    tracks.map(async (track) => {
      const blob = await getTrackBlobForRender(track)
      const arrayBuffer = await blob.arrayBuffer()
      return decodeArrayBuffer(decodeCtx, arrayBuffer)
    }),
  )

  const sampleRate = buffers[0]?.sampleRate || DECODE_SAMPLE_RATE
  const numChannels = Math.min(2, Math.max(1, ...buffers.map((b) => b.numberOfChannels)))
  const safeCrossfade = Math.max(0, crossfadeSec)

  // Per-track FULL playable durations (clipEnd - clipStart). We deliberately do NOT
  // subtract the start offset here: the timeline math (mirrored in playerStore's
  // buildContinuousTimeline) applies the offset itself, so returning full durations
  // keeps the rendered audio and the on-screen progress mapping perfectly in sync.
  const fullDurations = tracks.map((track, i) => {
    const { clipStart, clipEnd } = getRenderClipBounds(track, buffers[i].duration)
    return Math.max(0, clipEnd - clipStart)
  })

  const firstDuration = fullDurations[0] || 0
  const safeStartOffset = Math.max(0, Math.min(startOffsetSec || 0, Math.max(0, firstDuration - 0.05)))

  // Replicate buildContinuousTimeline's cursor math exactly.
  const starts: number[] = []
  const effectiveDurations: number[] = []
  let cursor = 0
  fullDurations.forEach((duration, index) => {
    starts[index] = Math.max(0, cursor)
    const effectiveDuration = index === 0 ? Math.max(0, duration - safeStartOffset) : duration
    effectiveDurations[index] = effectiveDuration
    cursor += effectiveDuration
    if (index < fullDurations.length - 1) {
      cursor -= Math.min(safeCrossfade, Math.max(0, effectiveDuration - 0.25))
    }
  })
  const totalDuration = Math.max(0, cursor)
  const totalFrames = Math.max(1, Math.ceil(totalDuration * sampleRate))

  const offline = new OfflineCtor(numChannels, totalFrames, sampleRate) as OfflineAudioContext
  const { fadeIn, fadeOut } = getEqualPowerCurves()

  tracks.forEach((track, i) => {
    const buffer = buffers[i]
    const effectiveDuration = effectiveDurations[i]
    if (effectiveDuration <= 0) return

    const { clipStart } = getRenderClipBounds(track, buffer.duration)
    const offsetIntoBuffer = clipStart + (i === 0 ? safeStartOffset : 0)
    const startAt = starts[i]

    // Overlap shared with the previous/next track (matches the cursor subtraction).
    const overlapIn = i > 0 ? Math.min(safeCrossfade, Math.max(0, effectiveDurations[i - 1] - 0.25)) : 0
    const overlapOut =
      i < tracks.length - 1 ? Math.min(safeCrossfade, Math.max(0, effectiveDuration - 0.25)) : 0

    const source = offline.createBufferSource()
    source.buffer = buffer
    const gain = offline.createGain()
    source.connect(gain).connect(offline.destination)

    const fadeInDur = Math.min(overlapIn, effectiveDuration)
    if (fadeInDur > 0) {
      gain.gain.setValueCurveAtTime(fadeIn, startAt, fadeInDur)
    } else {
      gain.gain.setValueAtTime(1, startAt)
    }

    if (overlapOut > 0) {
      // Keep the fade-out strictly after any fade-in window to avoid curve overlap.
      const fadeOutStart = Math.max(startAt + fadeInDur, startAt + effectiveDuration - overlapOut)
      const fadeOutDur = Math.max(0, startAt + effectiveDuration - fadeOutStart)
      if (fadeOutDur > 0) gain.gain.setValueCurveAtTime(fadeOut, fadeOutStart, fadeOutDur)
    }

    source.start(startAt, offsetIntoBuffer, effectiveDuration)
  })

  const rendered = await offline.startRendering()
  const wavBlob = audioBufferToWavBlob(rendered)
  return {
    objectUrl: URL.createObjectURL(wavBlob),
    durations: fullDurations,
    totalDuration,
  }
}
