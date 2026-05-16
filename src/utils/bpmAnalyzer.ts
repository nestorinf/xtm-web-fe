import type { Track } from '../stores/libraryStore'
import { getTrackStreamUrl } from '../audioCache'
import { useAuthStore } from '../stores/authStore'
import { getStoredTrackBpm, normalizeTrackBpm, setStoredTrackBpm } from './bpmStore'

const ANALYZE_TIMEOUT_MS = 20000
const MAX_AUDIO_BYTES = 30 * 1024 * 1024
const pendingByTrackKey = new Map<string, Promise<number | null>>()
type AnalyzeFullBufferFn = (audioBuffer: AudioBuffer) => Promise<Array<{ tempo: number }>>
let analyzeFullBufferFn: AnalyzeFullBufferFn | null = null
let analyzerLoadAttempted = false

const getAnalyzeKey = (track: Track): string =>
  `${track.trackId || track.id || ''}::${track.url || ''}::${track.title || ''}`

const fetchArrayBufferWithTimeout = async (url: string, headers: HeadersInit): Promise<ArrayBuffer> => {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), ANALYZE_TIMEOUT_MS)
  try {
    const res = await fetch(url, { headers, signal: controller.signal })
    if (!res.ok) throw new Error(`BPM_ANALYZE_HTTP_${res.status}`)
    const size = Number(res.headers.get('content-length') || 0)
    if (Number.isFinite(size) && size > MAX_AUDIO_BYTES) {
      throw new Error('BPM_AUDIO_TOO_LARGE')
    }
    return await res.arrayBuffer()
  } finally {
    window.clearTimeout(timer)
  }
}

const getAnalyzeFullBuffer = async (): Promise<AnalyzeFullBufferFn | null> => {
  if (analyzeFullBufferFn) return analyzeFullBufferFn
  if (analyzerLoadAttempted) return null
  analyzerLoadAttempted = true
  try {
    const pkgName = 'realtime-bpm-analyzer'
    const module = await import(/* @vite-ignore */ pkgName)
    const maybeFn = module?.analyzeFullBuffer
    if (typeof maybeFn !== 'function') return null
    analyzeFullBufferFn = maybeFn as AnalyzeFullBufferFn
    return analyzeFullBufferFn
  } catch (error) {
    console.warn('[bpm] realtime-bpm-analyzer not available, auto detect disabled', error)
    return null
  }
}

export const detectTrackBpm = async (track: Track, force = false): Promise<number | null> => {
  if (!track?.url || typeof window === 'undefined') return null

  if (!force) {
    const direct = normalizeTrackBpm(track.bpm)
    if (direct) {
      setStoredTrackBpm(track, direct)
      return direct
    }
    const stored = getStoredTrackBpm(track)
    if (stored) return stored
  }

  const key = getAnalyzeKey(track)
  if (pendingByTrackKey.has(key)) return pendingByTrackKey.get(key)!

  const run = (async () => {
    let audioContext: AudioContext | null = null
    try {
      const analyzeFullBuffer = await getAnalyzeFullBuffer()
      if (!analyzeFullBuffer) return null
      const streamUrl = getTrackStreamUrl(track)
      const headers = useAuthStore.getState().getHeaders()
      const arrayBuffer = await fetchArrayBufferWithTimeout(streamUrl, headers)
      if (!arrayBuffer.byteLength) return null

      audioContext = new AudioContext()
      const decodedBuffer = await audioContext.decodeAudioData(arrayBuffer.slice(0))
      const tempos = await analyzeFullBuffer(decodedBuffer)
      const topTempo = normalizeTrackBpm(tempos?.[0]?.tempo)
      if (!topTempo) return null
      return setStoredTrackBpm(track, topTempo)
    } catch (error) {
      console.warn('[bpm] auto detection failed', { trackId: track.id, title: track.title, error })
      return null
    } finally {
      pendingByTrackKey.delete(key)
      if (audioContext) {
        void audioContext.close().catch(() => {})
      }
    }
  })()

  pendingByTrackKey.set(key, run)
  return run
}
