import type { Track } from '../stores/libraryStore'
import { getTrackStreamUrl } from '../audioCache'
import { useAuthStore } from '../stores/authStore'
import { getStoredTrackBpm, normalizeTrackBpm, setStoredTrackBpm } from './bpmStore'

const ANALYZE_TIMEOUT_MS = 20000
// 1 MB ≈ 60 s of 128 kbps audio — more than enough for BPM detection and
// orders of magnitude faster than downloading the whole track (up to 30 MB).
const MAX_BPM_ANALYZE_BYTES = 1 * 1024 * 1024
const pendingByTrackKey = new Map<string, Promise<number | null>>()
type AnalyzeFullBufferFn = (audioBuffer: AudioBuffer) => Promise<Array<{ tempo: number }>>
let analyzeFullBufferFn: AnalyzeFullBufferFn | null = null
let analyzerLoadAttempted = false

const getAnalyzeKey = (track: Track): string =>
  `${track.trackId || track.id || ''}::${track.url || ''}::${track.title || ''}`

// Fetch only the first MAX_BPM_ANALYZE_BYTES of the audio:
//   1. Try HTTP Range (most efficient — one round-trip, server stops sending early).
//   2. Fall back to reading the response stream and aborting after enough bytes
//      (handles servers that don't support Range but do stream).
// Both paths include credentials so DJ-track cookie auth works.
const fetchPartialBuffer = async (
  url: string,
  headers: HeadersInit,
  signal: AbortSignal,
): Promise<ArrayBuffer> => {
  const rangeHeaders = {
    ...headers,
    Range: `bytes=0-${MAX_BPM_ANALYZE_BYTES - 1}`,
  }
  const rangeRes = await fetch(url, {
    headers: rangeHeaders,
    signal,
    credentials: 'include',
  })
  // 206 = Partial Content (range accepted), 200 = full response (range ignored)
  if (rangeRes.status === 206 || rangeRes.ok) {
    // If the server honored the range the body is already small; if it returned
    // 200 we still want only the first chunk, so use the streaming reader path.
    if (rangeRes.status === 206) return rangeRes.arrayBuffer()
  } else {
    throw new Error(`BPM_ANALYZE_HTTP_${rangeRes.status}`)
  }

  // Server returned 200 (full stream) — read until we have enough bytes.
  const reader = rangeRes.body?.getReader()
  if (!reader) return rangeRes.arrayBuffer()

  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (total < MAX_BPM_ANALYZE_BYTES) {
      const { done, value } = await reader.read()
      if (done || !value) break
      chunks.push(value)
      total += value.byteLength
    }
  } finally {
    reader.cancel().catch(() => {})
  }

  const result = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result.buffer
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

  // Stored BPM wins — BUT only if it's not 120, which is both the backend
  // placeholder for "unknown" and what old code cached without actually analyzing.
  // Treating stored=120 as unanalyzed forces a real audio scan, which then
  // overwrites the stale value. Tracks that are genuinely 120 BPM get re-analyzed
  // once per device and re-confirm the value; that's the acceptable tradeoff.
  if (!force) {
    const stored = getStoredTrackBpm(track)
    if (stored && stored !== 120) return stored
  }

  const key = getAnalyzeKey(track)
  if (pendingByTrackKey.has(key)) return pendingByTrackKey.get(key)!

  const run = (async () => {
    let audioContext: AudioContext | null = null
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), ANALYZE_TIMEOUT_MS)
    try {
      const analyzeFullBuffer = await getAnalyzeFullBuffer()
      if (!analyzeFullBuffer) {
        // Library unavailable — fall back to whatever the track reports.
        return normalizeTrackBpm(track.bpm)
      }

      const streamUrl = getTrackStreamUrl(track)
      const headers = useAuthStore.getState().getHeaders()
      const arrayBuffer = await fetchPartialBuffer(streamUrl, headers, controller.signal)
      if (!arrayBuffer.byteLength) return null

      audioContext = new AudioContext()
      // decodeAudioData can throw on truncated files — expected and caught below.
      const decodedBuffer = await audioContext.decodeAudioData(arrayBuffer.slice(0))
      const tempos = await analyzeFullBuffer(decodedBuffer)
      const topTempo = normalizeTrackBpm(tempos?.[0]?.tempo)
      if (!topTempo) return null
      return setStoredTrackBpm(track, topTempo)
    } catch (error) {
      console.warn('[bpm] auto detection failed', { trackId: track.id, title: track.title, error })
      return null
    } finally {
      window.clearTimeout(timer)
      pendingByTrackKey.delete(key)
      if (audioContext) void audioContext.close().catch(() => {})
    }
  })()

  pendingByTrackKey.set(key, run)
  return run
}
