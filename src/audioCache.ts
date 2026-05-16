import type { Track } from './stores/libraryStore'
import { getApiUrl } from './config'
import { useAuthStore } from './stores/authStore'
import { getOfflineTrackBlob, isOfflineTrackStored, saveOfflineTrackBlob } from './offlineStorage'

const isYouTubeUrl = (url: string) => /youtube\.com|youtu\.be/i.test(url)
const OFFLINE_AUDIO_CACHE = 'xtreme-audio-offline-v1'
const inFlight = new Map<string, Promise<void>>()
const blockedStreamUntil = new Map<string, number>()
const BLOCK_TTL_MS = 15 * 60 * 1000
const ENABLE_YOUTUBE_BACKGROUND_CACHE = import.meta.env.VITE_ENABLE_YOUTUBE_BACKGROUND_CACHE === 'true'
const ENABLE_YOUTUBE_WARMUP = import.meta.env.VITE_ENABLE_YOUTUBE_WARMUP === 'true'

const now = () => Date.now()
const isIOSStandaloneMode = () => {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  const iOSByUA = /iPad|iPhone|iPod/i.test(ua)
  const iPadOSDesktopUA = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
  const standalone = !!(
    (navigator as Navigator & { standalone?: boolean }).standalone ||
    window.matchMedia?.('(display-mode: standalone)').matches
  )
  return (iOSByUA || iPadOSDesktopUA) && standalone
}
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

export const getTrackStreamUrl = (track: Track) => {
  if (track.url.startsWith('blob:') || track.url.startsWith('data:')) return track.url
  if (isYouTubeUrl(track.url)) {
    const streamPath = isIOSStandaloneMode() ? '/stream.m4a' : '/stream'
    return getApiUrl(`${streamPath}?url=${encodeURIComponent(track.url)}`)
  }
  if (track.url.startsWith('/')) return getApiUrl(track.url)
  return track.url
}

export const warmServerTrack = async (track: Track) => {
  if (!isYouTubeUrl(track.url)) return
  if (!ENABLE_YOUTUBE_WARMUP) return
  if (isTrackTemporarilyBlocked(track)) return
  try {
    await fetch(getApiUrl(`/stream/cache?url=${encodeURIComponent(track.url)}`), {
      method: 'POST',
    })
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

  const request = new Request(src, {
    method: 'GET',
    headers: getTokenHeader(),
  })

  const job = (async () => {
    const response = await fetch(request)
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
  } catch (error) {
    console.error('[offline-cache] track cache failed', track.title, error)
  }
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
  } catch (error) {
    console.warn('[offline-cache] indexeddb read failed, skip blob cache', {
      trackId: track.id,
      title: track.title,
      error,
    })
  }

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

  const response = await fetch(new Request(src, { method: 'GET', headers: getTokenHeader() }))
  if (!response.ok) {
    if (!shouldSkipTempBlock(track) && response.status === 503) markBlockedKey(src)
    throw new Error(`STREAM_FETCH_FAILED_${response.status}`)
  }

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
