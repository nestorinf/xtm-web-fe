import type { Track } from '../stores/libraryStore'
import { cacheTrackInBackground, cacheTracksInBackground, isTrackCached, isTrackTemporarilyBlocked } from '../audioCache'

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

export async function downloadManyTracksOffline(tracks: Track[]) {
  const pending = tracks.filter(Boolean)
  for (const track of pending) {
    // eslint-disable-next-line no-await-in-loop
    await downloadTrackOffline(track)
  }
  // keep prewarm behavior for next interactions, but only after strict cache pass
  await cacheTracksInBackground(pending)
}
