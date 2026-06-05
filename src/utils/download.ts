import type { Track } from '../stores/libraryStore'
import { cacheTrackInBackground, cacheTracksInBackground, isTrackCached, isTrackTemporarilyBlocked } from '../audioCache'

export type OfflineDownloadReport = {
  downloaded: string[]
  failed: string[]
}

export async function downloadTrackOffline(track: Track) {
  if (isTrackTemporarilyBlocked(track)) {
    throw new Error('Track blocked by YouTube anti-bot')
  }
  const already = await isTrackCached(track)
  if (already) return
  await cacheTrackInBackground(track, { force: true })
  if (isTrackTemporarilyBlocked(track)) {
    throw new Error('Track blocked by YouTube anti-bot')
  }
  const ok = await isTrackCached(track)
  if (!ok) throw new Error('Track was not cached')
}

export async function downloadManyTracksOffline(tracks: Track[]): Promise<OfflineDownloadReport> {
  const pending = tracks.filter(Boolean)
  const downloaded: string[] = []
  const failed: string[] = []
  for (const track of pending) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await downloadTrackOffline(track)
      downloaded.push(track.id)
    } catch {
      failed.push(track.id)
    }
  }
  // keep prewarm behavior for next interactions
  await cacheTracksInBackground(pending)
  return { downloaded, failed }
}
