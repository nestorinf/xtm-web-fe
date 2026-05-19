import { create } from 'zustand'
import type { Track } from './libraryStore'
import {
  cacheTrackInBackground,
  fetchTrackObjectUrlForPlayback,
  getCachedTrackObjectUrl,
  getTrackStreamUrl,
  isTrackTemporarilyBlocked,
  markTrackTemporarilyBlocked,
  warmTrack
} from '../audioCache'
import { getApiUrl } from '../config'
import { useAuthStore } from './authStore'
import { detectTrackBpm } from '../utils/bpmAnalyzer'
import { getEffectiveTrackBpm, setStoredTrackBpm, withStoredTrackBpm } from '../utils/bpmStore'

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
const IOS_BACKGROUND_HANDOFF_SEC = 1.15
const CROSSFADER_STORAGE_KEY = 'xtreme_player_crossfade_sec_v1'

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

const isIOSBackgroundPlayback = () =>
  isIOSDevice() && typeof document !== 'undefined' && document.hidden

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

const isApiStreamSource = (src?: string | null) => !!src && src.includes('/api/stream?url=')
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

const reportCompletedPlay = (track?: Track | null) => {
  if (!isTrackEligibleForTopStats(track)) return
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

  // Always fetch as blob for rendered/preview mixer sources and YouTube API streams.
  // This avoids passing backend JSON errors directly to <audio>, which triggers format errors.
  if (preferDirectInIosBackground) {
    // iOS lockscreen/background can stall or become silent when swapping to fresh blob URLs.
    // Keep direct stream source for seamless next-track audio while device is locked.
    cachedObjectUrl = null
  } else if (isProtectedMixerRenderSource(streamUrl) || isYouTubeLikeUrl(track.url)) {
    try {
      // Prefer already cached/local blob to avoid re-requesting stream on every preview iteration.
      cachedObjectUrl = await getCachedTrackObjectUrl(track)
      if (!cachedObjectUrl) {
        cachedObjectUrl = await fetchTrackObjectUrlForPlayback(track)
      }
    } catch (error) {
      console.warn('[player] stream fetch failed, trying offline cache', {
        title: track.title,
        id: track.id,
        error,
      })
      try {
        cachedObjectUrl = await getCachedTrackObjectUrl(track)
      } catch (cacheError) {
        console.warn('[player] offline cache fallback failed', {
          title: track.title,
          id: track.id,
          error: cacheError,
        })
      }
      if (cachedObjectUrl) {
        // offline cache recovered playback
      } else if (isYouTubeLikeUrl(track.url)) {
        markTrackTemporarilyBlocked(track)
        throw new Error('TRACK_BLOCKED_TEMPORARILY')
      }
    }
  } else {
    try {
      cachedObjectUrl = await getCachedTrackObjectUrl(track)
    } catch (error) {
      console.warn('[player] cache read failed, using direct stream', {
        title: track.title,
        id: track.id,
        error,
      })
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
    void cacheTrackInBackground(track).catch((error) => {
      console.warn('[offline-cache] prefetch failed', track.title, error)
    })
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
    safeSetHandler('play', async () => {
      const active = getActive()
      if (!active.paused) return
      try {
        await active.play()
        getStore().setIsPlaying(true)
      } catch {}
    })
    safeSetHandler('pause', () => {
      const active = getActive()
      if (active.paused) return
      active.pause()
      getStore().setIsPlaying(false)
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
  play: (track: Track, newQueue?: Track[]) => void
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
export const audioA = new Audio()
export const audioB = new Audio()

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
let suppressCrossfadeUntil = 0
let mediaSessionRefreshTimer: ReturnType<typeof setTimeout> | null = null
let lastPositionStateSyncAt = 0
let iosBackgroundHandoffInFlight = false

audioA.preload = 'auto'
audioB.preload = 'auto'
audioA.setAttribute('playsinline', 'true')
audioB.setAttribute('playsinline', 'true')
audioA.setAttribute('webkit-playsinline', 'true')
audioB.setAttribute('webkit-playsinline', 'true')
audioA.crossOrigin = 'anonymous'
audioB.crossOrigin = 'anonymous'

const getActive = () => activeEngine === 'A' ? audioA : audioB
const getPassive = () => activeEngine === 'A' ? audioB : audioA
const getGainNode = (engine: 'A' | 'B') => (engine === 'A' ? gainNodeA : gainNodeB)
const canRunCrossfade = () => canElementVolumeFade || webAudioReady
const getTrackKey = (track: Track) => getTrackIdentity(track)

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
  } catch (error) {
    webAudioReady = false
    console.warn('[player] audio graph init failed', error)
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
  const gain = getGainNode(engine)
  if (webAudioReady && gain && audioCtx) {
    try {
      gain.gain.setValueAtTime(clamped, audioCtx.currentTime)
      return
    } catch (error) {
      console.warn('[player] gain set failed, fallback to element volume', error)
      teardownAudioGraph()
    }
  }
  const audio = engine === 'A' ? audioA : audioB
  audio.volume = clamped
}

const ensureEngineAudible = (engine: 'A' | 'B') => {
  const audio = engine === 'A' ? audioA : audioB
  // Safari/iOS can occasionally keep playback advancing but with muted output after multiple transitions.
  audio.muted = false
  setEngineVolume(engine, 1)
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
  getPassive().pause()
  setEngineVolume(activeEngine === 'A' ? 'B' : 'A', 1)
}

const prepareTrackOnPassive = async (engine: 'A' | 'B', track: Track) => {
  if (ENABLE_WEB_AUDIO_CROSSFADE) {
    try {
      await ensureAudioGraphResumed()
    } catch (error) {
      console.warn('[player] passive graph resume failed', error)
    }
  }
  const passive = engine === 'A' ? audioA : audioB
  await assignAudioSource(engine, track)
  passive.load()
  applyClipStartReliably(passive, track)
  setEngineVolume(engine, 0)
  void cacheTrackInBackground(track).catch(() => {})
  await waitUntilAudioReady(passive, 6000)
}

const triggerPrefetch = (state: PlayerState) => {
  if (typeof document !== 'undefined' && document.hidden) return
  if (state.queue.length <= 1) return

  const nextIdx = (state.queueIndex + 1) % state.queue.length
  const nextTrack = state.queue[nextIdx]
  void warmTrack(nextTrack)

  if (!state.crossfadeSec || state.crossfadeSec <= 0) return
  const passiveEngine: 'A' | 'B' = activeEngine === 'A' ? 'B' : 'A'
  const prepareKey = `${passiveEngine}:${getTrackKey(nextTrack)}`
  if (nextPrepareKey === prepareKey && nextPreparePromise) return
  nextPrepareKey = prepareKey
  nextPreparePromise = prepareTrackOnPassive(passiveEngine, nextTrack)
    .catch((error) => {
      console.warn('[player] prefetch prepare failed', error)
      nextPrepareKey = null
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
      try {
        active.currentTime = safeTime
      } catch {}
      await active.play()
      set({ isPlaying: true, isBuffering: false })
      if (import.meta.env.DEV) console.warn('[player] recovered playback', { reason, time: safeTime })
    } catch (error) {
      console.warn('[player] recovery failed', { reason, error })
      set({ isBuffering: false })
    } finally {
      recoveryInFlight = false
    }
  }

  const handleTimeUpdate = (engine: 'A' | 'B') => () => {
    if (activeEngine !== engine) return
    const audio = getActive()
    const state = get()
    const track = state.currentTrack

    // During a crossfade, we don't want the slider to rapidly jump to 0.
    // We let the active audio dictate progress until the fade completes.
    const clipStart = getClipStartSec(track)
    const clipEnd = getClipEndSec(track)
    const clipProgress = Math.max(0, audio.currentTime - clipStart)
    state.setProgress(clipProgress)
    const nowMs = Date.now()
    if (nowMs - lastPositionStateSyncAt >= 900) {
      lastPositionStateSyncAt = nowMs
      setMediaSessionPositionState(clipProgress, state.duration || 0, audio.playbackRate || 1)
    }

    if (clipEnd !== null && audio.currentTime >= clipEnd - 0.05) {
      if (isCrossfadePending || mixStartPromise) return
      if (!isMixing) {
        reportCompletedPlay(track)
        get().next()
      }
      return
    }

    const audioDuration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null
    const effectiveEnd = clipEnd ?? audioDuration
    if (
      isIOSBackgroundPlayback() &&
      effectiveEnd &&
      state.queue.length > 1 &&
      !iosBackgroundHandoffInFlight &&
      !isCrossfadePending &&
      !mixStartPromise &&
      !isMixing
    ) {
      const remaining = effectiveEnd - audio.currentTime
      if (remaining > 0 && remaining <= IOS_BACKGROUND_HANDOFF_SEC) {
        iosBackgroundHandoffInFlight = true
        reportCompletedPlay(track)
        get().next()
        window.setTimeout(() => {
          iosBackgroundHandoffInFlight = false
        }, 1800)
        return
      }
    }

    // Trigger crossfade logic
    const isBackground = typeof document !== 'undefined' && document.hidden
    const canCrossfadeNow = Date.now() >= suppressCrossfadeUntil
    if (!isBackground && canCrossfadeNow && state.crossfadeSec > 0 && canRunCrossfade() && !isMixing && state.queue.length > 1) {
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
      if (remaining <= effectiveCrossfadeSec + CROSSFADE_START_HEADROOM_SEC && remaining > 0.05) {
        startMix(state, effectiveCrossfadeSec)
      }
    }
  }

  const startMix = (state: PlayerState, effectiveCrossfadeSec: number) => {
    if (!canRunCrossfade() || mixStartPromise || isMixing) return
    if (effectiveCrossfadeSec < MIN_EFFECTIVE_CROSSFADE_SEC) return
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
      setEngineVolume(passiveEngine, 1)
      active.pause()
      setEngineVolume(activeEngine, 1)
      activeEngine = passiveEngine
      isCrossfadePending = false
      isMixing = false
      set({
        activeEngine,
        queueIndex: nextIdx,
        currentTrack: nextTrack,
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
      nextPrepareKey === prepareKey && nextPreparePromise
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
        await passive.play()
        if (sessionNonce !== mixSessionNonce) return
        const liveTrack = live.currentTrack
        const liveEnd = getClipEndSec(liveTrack) ?? (Number.isFinite(active.duration) ? active.duration : null)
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
      .catch((error) => {
        if (sessionNonce !== mixSessionNonce) return
        console.error('[player] crossfade preload failed', error)
        const safeEnd = getClipEndSec(state.currentTrack) ?? (active.duration || 0)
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
      get().setDuration(audio.duration)
      setMediaSessionPositionState(Math.max(0, audio.currentTime - getClipStartSec(get().currentTrack)), audio.duration, audio.playbackRate || 1)
    }
  }

  const handleEnded = (engine: 'A' | 'B') => () => {
    if (activeEngine !== engine) return
    if (isCrossfadePending || mixStartPromise) return
    reportCompletedPlay(get().currentTrack)
    if (!isMixing) get().next()
  }

  const handleBufferingStart = (engine: 'A' | 'B') => () => {
    if (activeEngine !== engine) return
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

  const hydrateTrackBpm = (track: Track) => {
    void detectTrackBpm(track)
      .then((detected) => {
        if (!detected) return
        patchTrackBpmInState(track, detected)
      })
      .catch(() => {})
  }

  // Wire events
  const allowAggressiveRecovery = !isIOSDevice()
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
  audioA.addEventListener('canplay', handleBufferingEnd('A'))
  audioB.addEventListener('canplay', handleBufferingEnd('B'))
  audioA.addEventListener('pause', handleBufferingEnd('A'))
  audioB.addEventListener('pause', handleBufferingEnd('B'))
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
  audioA.addEventListener('suspend', () => {
    if (!allowAggressiveRecovery) return
    if (activeEngine !== 'A') return
    if (typeof document !== 'undefined' && document.hidden) return
    void recoverActivePlayback('suspend')
  })
  audioB.addEventListener('suspend', () => {
    if (!allowAggressiveRecovery) return
    if (activeEngine !== 'B') return
    if (typeof document !== 'undefined' && document.hidden) return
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
        if (isMixing || isCrossfadePending || mixStartPromise) {
          stopMix()
        }
        return
      }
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
    setProgress: (p) => set({ progress: p }),
    setDuration: (d) => set({ duration: d }),
    setIsPlaying: (v) => {
      set({ isPlaying: v })
      setMediaSessionPlaybackState(v)
    },
    setBuffering: (v) => set({ isBuffering: v }),
    setExpanded: (v) => set({ isExpanded: v }),

    play: (track, newQueue) => {
      if (track?.canPlay === false) return
      const resolvedTrack = withStoredTrackBpm(track)
      stopMix()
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
      hydrateTrackBpm(resolvedTrack)
      
      const active = getActive()
      ensureEngineAudible(activeEngine)
      // iOS standalone (Add to Home Screen) is stricter: keep play inside user-gesture path.
      if (isIOSStandaloneMode()) {
        const finishSuccess = () => {
          if (requestSeq !== playRequestSeq) return
          set({ isPlaying: true, isBuffering: false })
          setMediaSessionPlaybackState(true)
          refreshMediaSessionTransportControls()
          scheduleMediaSessionTransportRefresh()
          triggerPrefetch(get())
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
            ensureEngineAudible(activeEngine)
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
            } catch (cacheError) {
              console.warn('[player] iOS standalone local cache check failed', cacheError)
            }

            // 2) Fallback to direct stream.
            try {
              assignDirectStreamSource(activeEngine, resolvedTrack)
              await tryPlayWithPreparedSource()
              finishSuccess()
              return
            } catch (directError) {
              console.warn('[player] iOS standalone direct stream stalled, trying blob fetch fallback', directError)
            }

            // 3) Last attempt: fetch blob from network (online only).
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
              console.error('[player] iOS standalone blob fallback failed', fallbackError)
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
        ? ensureAudioGraphResumed().catch((error) => {
            console.warn('[player] graph resume before play failed', error)
          })
        : Promise.resolve()

      void ensureGraphPromise
        .then(() => assignAudioSource(activeEngine, resolvedTrack))
        .then(() => {
          if (requestSeq !== playRequestSeq) return
          applyClipStartReliably(active, resolvedTrack)
          ensureEngineAudible(activeEngine)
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
        })
        .catch((error) => {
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
            if (requestSeq === playRequestSeq) {
              set({ isPlaying: false, isBuffering: false })
              setMediaSessionPlaybackState(false)
            }
            return
          }

          console.warn('[player] blob source failed, retrying with direct stream', { title: resolvedTrack.title, id: resolvedTrack.id })
          assignDirectStreamSource(activeEngine, resolvedTrack)
          applyClipStartReliably(active, resolvedTrack)
          ensureEngineAudible(activeEngine)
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
      
      const active = getActive()
      ensureEngineAudible(activeEngine)

      if (active.paused) {
        set({ isBuffering: true })
        const ensureGraphPromise = ENABLE_WEB_AUDIO_CROSSFADE
          ? ensureAudioGraphResumed().catch((error) => {
              console.warn('[player] graph resume before resume failed', error)
            })
          : Promise.resolve()

        ensureGraphPromise.then(() => active.play())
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
        audioA.pause()
        audioB.pause()
        active.pause()
        set({ isPlaying: false, isBuffering: false })
        setMediaSessionPlaybackState(false)
      }
    },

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
      stopMix()
      const { queue, queueIndex, play } = get()
      if (!queue.length) return
      const next = (queueIndex + 1) % queue.length
      set({ queueIndex: next })
      play(queue[next], queue)
    },

    prev: () => {
      stopMix()
      const { queue, queueIndex, play } = get()
      if (!queue.length) return
      const prev = (queueIndex - 1 + queue.length) % queue.length
      set({ queueIndex: prev })
      play(queue[prev], queue)
    },

    stopAndClose: () => {
      stopMix()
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
