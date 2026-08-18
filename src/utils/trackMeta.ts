import type { Track } from '../stores/libraryStore'
import { getEffectiveTrackBpm } from './bpmStore'

// 0 = sin definir. Ver `getEffectiveTrackBpm`.
export const DEFAULT_TRACK_BPM = 0

export const getTrackDurationLabel = (track?: Partial<Track> | null): string => {
  const raw = track?.durationRaw?.trim()
  return raw || '--:--'
}

export const getTrackBpmValue = (track?: Partial<Track> | null): number => {
  return getEffectiveTrackBpm(track, DEFAULT_TRACK_BPM)
}

export const formatTrackMeta = (track?: Partial<Track> | null): string =>
  `${getTrackDurationLabel(track)} · ${getTrackBpmValue(track)} BPM`
