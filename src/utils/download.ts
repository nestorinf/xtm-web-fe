import type { Track } from '../stores/libraryStore'
import { downloadTrackWithProgress, isTrackCached, isTrackTemporarilyBlocked } from '../audioCache'

export type OfflineDownloadReport = {
  downloaded: string[]
  failed: string[]
}

// Progress for a multi-track download. `index` is the 0-based position of the track
// currently downloading, `total` the count, `trackPercent` the current track's byte
// progress (0..100, or -1 when the server gives no Content-Length).
export type OfflineDownloadProgress = {
  index: number
  total: number
  trackId: string
  title: string
  trackPercent: number
}

export async function downloadTrackOffline(
  track: Track,
  onProgress?: (percent: number) => void,
) {
  if (isTrackTemporarilyBlocked(track)) {
    throw new Error('Track blocked by YouTube anti-bot')
  }
  const already = await isTrackCached(track)
  if (already) {
    onProgress?.(100)
    return
  }
  const ok = await downloadTrackWithProgress(track, onProgress)
  if (isTrackTemporarilyBlocked(track)) {
    throw new Error('Track blocked by YouTube anti-bot')
  }
  if (!ok || !(await isTrackCached(track))) throw new Error('Track was not cached')
}

// Downloads tracks STRICTLY ONE BY ONE, in order. Reports per-song progress so the UI
// can show which song is downloading and its percentage.
export async function downloadManyTracksOffline(
  tracks: Track[],
  onProgress?: (progress: OfflineDownloadProgress) => void,
): Promise<OfflineDownloadReport> {
  const pending = tracks.filter(Boolean)
  const downloaded: string[] = []
  const failed: string[] = []
  const total = pending.length
  for (let i = 0; i < total; i += 1) {
    const track = pending[i]
    const emit = (trackPercent: number) =>
      onProgress?.({ index: i, total, trackId: track.id, title: track.title || 'Canción', trackPercent })
    emit(0)
    try {
      // eslint-disable-next-line no-await-in-loop
      await downloadTrackOffline(track, emit)
      downloaded.push(track.id)
      emit(100)
    } catch {
      failed.push(track.id)
    }
  }
  return { downloaded, failed }
}
