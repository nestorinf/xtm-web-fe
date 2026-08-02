import { create } from 'zustand'
import type { Track } from './libraryStore'
import {
  cacheTrackInBackground,
  fetchTrackObjectUrlForPlayback,
  getCachedTrackObjectUrl,
  getTrackStreamUrl,
  isTrackTemporarilyBlocked,
  markTrackTemporarilyBlocked,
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
let backgroundFadeInTrackKey: string | null = null
let backgroundFadeInSec = 0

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
  applyGain: setEngineVolume,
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

const stopMix = () => {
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
}

const triggerPrefetch = (state: PlayerState) => {
  if (!canUseDualAudioOnCurrentSurface()) return
  if (typeof document !== 'undefined' && document.hidden) return
  if (state.queue.length <= 1) return
  // Antes esto se saltaba durante la reproducción continua, porque el horneado dueño
  // del elemento ocioso lo usaba para bufferear la ventana siguiente. Con el motor en
  // vivo pasa lo contrario: preparar la próxima pista en el elemento ocioso es
  // EXACTAMENTE lo que hace posible el cruce sin hueco.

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

  const handleTimeUpdate = (engine: 'A' | 'B') => () => {
    if (activeEngine !== engine) return
    const audio = getActive()
    const state = get()
    const track = state.currentTrack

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
          // El cambio de fuente falló (red caída a mitad de clase). Se devuelve el
          // volumen y se deja que el final de pista siga su curso normal.
          ensureEngineAudible(engine)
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
        // Encadena la siguiente: al volver a foreground se cachea la que viene, así la
        // PRÓXIMA transición bloqueada también encuentra un blob en disco. Sin esto solo
        // la primera funciona y de ahí en adelante iOS rechaza el stream.
        triggerPrefetch(get())
        prefetchAdjacentForIOS(get())
      })
      .catch(() => {
        if (sessionNonce !== mixSessionNonce) return
        ensureEngineAudible(engine)
      })
      .finally(() => {
        if (sessionNonce !== mixSessionNonce) return
        isMixing = false
        isCrossfadePending = false
        mixStartPromise = null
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
      // El motor lleva su propio `activeEngine`: si no se le avisa, el siguiente cruce
      // arrancaría desde el elemento equivocado. `adopt` y no `setActiveEngine` porque
      // este último cancela y pondría a 0 el elemento que acaba de quedar sonando.
      crossfadeEngine.adoptActiveEngine(passiveEngine)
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
    const alreadyPrepared = nextPrepareKey === prepareKey && nextPreparePromise != null
    const preparePromise = alreadyPrepared
      ? nextPreparePromise!
      : options?.allowBackground
        // Ya está cargado: no hay nada que preparar y tocar el pasivo acá sería el bug
        // de julio. Se sigue directo al cruce de volúmenes.
        ? Promise.resolve()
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
            await beginFader(Math.max(0.12, remaining))
            return
          }
          finalizeSwitch()
          return
        }
        const runtimeCrossfadeSec = Math.min(effectiveCrossfadeSec, Math.max(0, remaining - 0.05))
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
        // NO se aborta el cruce al ocultarse. Esto se escribió cuando un crossfade en
        // background era imposible, así que cancelarlo era lo prudente. Hoy el cruce
        // oculto SÍ funciona (el pasivo se precarga en foreground y solo se cruzan
        // volúmenes), y abortarlo a mitad es exactamente lo que lo rompe: en el log del
        // device se veía `xfade:cancel {"reason":"stopMix"}` cortando un cruce sano a
        // los 18 s de 20.
        //
        // El motor ya se protege solo: si algo lo interrumpe de verdad (salto de pista,
        // pausa), esos caminos llaman a `stopMix` por su cuenta.
        return
      }
      backgroundFadeInTrackKey = null
      backgroundFadeInSec = 0
      setEngineVolume(activeEngine, 1)
      releaseIdleEngineOnForeground()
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
      // crossfades, y eso obligaba a reiniciar la pista. Con el motor en vivo el orden
      // se lee de la cola en cada transición, así que actualizar `queue` alcanza: la
      // canción actual sigue sonando sin interrupción.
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

      // Ídem syncQueueOrder: sin horneado, basta con actualizar la cola. La pista
      // añadida entra sola en la próxima transición.
      set({ queue: q, queueIndex: newIndex })
    },

    play: (track, newQueue, startOffsetSec = 0, autoPlay = true) => {
      if (track?.canPlay === false) return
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
