import type { Track } from '../stores/libraryStore'

const BPM_STORAGE_KEY = 'xtm-track-bpm-map-v1'
const MIN_BPM = 40
const MAX_BPM = 260

type BpmMap = Record<string, number>

const isBrowser = () => typeof window !== 'undefined' && typeof localStorage !== 'undefined'

const clampBpm = (value: number): number => Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(value)))

const isValidBpm = (value: unknown): value is number =>
  Number.isFinite(value) && Number(value) > 0

const readBpmMap = (): BpmMap => {
  if (!isBrowser()) return {}
  try {
    const raw = localStorage.getItem(BPM_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    return parsed as BpmMap
  } catch {
    return {}
  }
}

const writeBpmMap = (next: BpmMap) => {
  if (!isBrowser()) return
  try {
    localStorage.setItem(BPM_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Ignore quota and private mode failures
  }
}

export const getTrackBpmStorageKey = (track?: Partial<Track> | null): string | null => {
  if (!track) return null
  const key =
    String(track.trackId || '').trim() ||
    String(track.id || '').trim() ||
    String(track.url || '').trim() ||
    `${String(track.title || '').trim()}::${String(track.channel || '').trim()}`
  return key || null
}

export const normalizeTrackBpm = (value: unknown): number | null => {
  const numeric = Number(value)
  if (!isValidBpm(numeric)) return null
  return clampBpm(numeric)
}

export const getStoredTrackBpm = (track?: Partial<Track> | null): number | null => {
  const key = getTrackBpmStorageKey(track)
  if (!key) return null
  const map = readBpmMap()
  return normalizeTrackBpm(map[key])
}

export const setStoredTrackBpm = (track: Partial<Track> | null | undefined, bpm: number): number => {
  const normalized = normalizeTrackBpm(bpm)
  if (!normalized) return bpm
  const key = getTrackBpmStorageKey(track)
  if (!key) return normalized
  const next = { ...readBpmMap(), [key]: normalized }
  writeBpmMap(next)
  return normalized
}

export const getEffectiveTrackBpm = (track?: Partial<Track> | null, fallback = 0): number => {
  // El fallback es 0 = "sin definir". Antes era 120, que se mostraba como si fuera un BPM
  // real y no había forma de distinguir una canción medida a 120 de una sin medir.
  //
  // 0 nunca se guarda: `isValidBpm` exige > 0, así que `normalizeTrackBpm(0)` da null y ni
  // `setStoredTrackBpm` ni el editor lo aceptan. Solo existe como valor mostrado.
  //
  // localStorage wins: covers user edits and auto-detected values.
  // track.bpm from the API is checked last because backends often send 120 as a
  // placeholder for "unknown" — it would hide a correctly detected BPM otherwise.
  const stored = getStoredTrackBpm(track)
  if (stored) return stored
  const direct = normalizeTrackBpm(track?.bpm)
  if (direct) return direct
  return fallback
}

export const withStoredTrackBpm = <T extends Partial<Track>>(track: T): T => {
  const stored = getStoredTrackBpm(track)
  if (!stored) return track
  return { ...track, bpm: stored }
}
