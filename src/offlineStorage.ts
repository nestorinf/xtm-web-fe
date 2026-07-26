import type { Track } from './stores/libraryStore'

const DB_NAME = 'xtreme-offline-audio-db'
const DB_VERSION = 1
const STORE_NAME = 'tracks'
const MANIFEST_KEY = 'xtreme-offline-track-keys'
const MAX_OFFLINE_BYTES = 700 * 1024 * 1024 // ~700MB
const hasIndexedDb = () => typeof indexedDB !== 'undefined'

type OfflineTrackRecord = {
  id: string
  src: string
  mimeType: string
  size: number
  updatedAt: number
  blob: Blob
}

const safeParseUrl = (value: string) => {
  try {
    return new URL(value, typeof window !== 'undefined' ? window.location.origin : 'http://localhost')
  } catch {
    return null
  }
}

const normalizeEmbeddedSource = (value: string) => {
  const parsed = safeParseUrl(value)
  if (!parsed) return value
  const upstream = parsed.searchParams.get('url')
  if (upstream) {
    try {
      return decodeURIComponent(upstream)
    } catch {
      return upstream
    }
  }
  return parsed.toString()
}

const isSourceEquivalent = (a: string, b: string) => {
  if (a === b) return true
  return normalizeEmbeddedSource(a) === normalizeEmbeddedSource(b)
}

const findRecordByEquivalentSrc = async (src: string): Promise<OfflineTrackRecord | null> => {
  const records = await listAllRecords()
  const match = records.find((record) => isSourceEquivalent(record.src, src))
  return match || null
}

const readManifest = (): Record<string, boolean> => {
  try {
    const raw = localStorage.getItem(MANIFEST_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

const writeManifest = (value: Record<string, boolean>) => {
  try {
    localStorage.setItem(MANIFEST_KEY, JSON.stringify(value))
  } catch {}
}

const setManifestFlag = (id: string, exists: boolean) => {
  const current = readManifest()
  if (exists) current[id] = true
  else delete current[id]
  writeManifest(current)
}

const openDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    if (!hasIndexedDb()) {
      reject(new Error('IndexedDB is not available'))
      return
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('Failed to open IndexedDB'))
  })

const withStore = async <T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest) => {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode)
      const store = tx.objectStore(STORE_NAME)
      const req = fn(store)
      req.onsuccess = () => resolve(req.result as T)
      req.onerror = () => reject(req.error || new Error('IndexedDB request failed'))
    })
  } finally {
    db.close()
  }
}

const toTrackKey = (track: Track) => track.id

const listAllRecords = async (): Promise<OfflineTrackRecord[]> => {
  if (!hasIndexedDb()) return []
  return withStore<OfflineTrackRecord[]>('readonly', (store) => store.getAll())
}

const trimOldOfflineRecords = async (incomingSize: number) => {
  const records = await listAllRecords()
  if (!records.length) return
  const total = records.reduce((acc, record) => acc + Math.max(0, record.size || 0), 0)
  if (total + incomingSize <= MAX_OFFLINE_BYTES) return

  const sorted = [...records].sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0))
  let reclaimNeeded = total + incomingSize - MAX_OFFLINE_BYTES
  for (const record of sorted) {
    if (reclaimNeeded <= 0) break
    await withStore<void>('readwrite', (store) => store.delete(record.id))
    setManifestFlag(record.id, false)
    reclaimNeeded -= Math.max(0, record.size || 0)
  }
}

export const hasOfflineTrackKey = (track: Track) => {
  const manifest = readManifest()
  return !!manifest[toTrackKey(track)]
}

export const saveOfflineTrackBlob = async (track: Track, src: string, blob: Blob) => {
  const id = toTrackKey(track)
  if (!hasIndexedDb()) {
    setManifestFlag(id, false)
    return
  }
  await trimOldOfflineRecords(blob.size || 0)
  const record: OfflineTrackRecord = {
    id,
    src,
    mimeType: blob.type || 'audio/mpeg',
    size: blob.size,
    updatedAt: Date.now(),
    blob,
  }
  await withStore<void>('readwrite', (store) => store.put(record))
  setManifestFlag(id, true)
}

export const getOfflineTrackBlob = async (track: Track, src: string): Promise<Blob | null> => {
  const id = toTrackKey(track)
  if (!hasIndexedDb()) return null
  let record = await withStore<OfflineTrackRecord | undefined>('readonly', (store) => store.get(id))
  if (!record) {
    // iOS/PWA can recreate track ids across sessions/views; recover by source equivalence.
    record = (await findRecordByEquivalentSrc(src)) || undefined
    if (!record) {
      setManifestFlag(id, false)
      return null
    }
  }
  if (!record.blob || !record.blob.size) {
    await withStore<void>('readwrite', (store) => store.delete(record.id))
    setManifestFlag(record.id, false)
    if (record.id !== id) setManifestFlag(id, false)
    return null
  }
  if (!isSourceEquivalent(record.src, src)) {
    console.warn('[offline-storage] source mismatch, reusing stored blob', { id, stored: record.src, requested: src })
  }
  setManifestFlag(record.id, true)
  if (record.id !== id) setManifestFlag(id, true)
  return record.blob
}

export const isOfflineTrackStored = async (track: Track, src: string) => {
  const blob = await getOfflineTrackBlob(track, src)
  return !!blob
}

export const deleteOfflineTrackBlob = async (track: Track) => {
  const id = toTrackKey(track)
  if (!hasIndexedDb()) {
    setManifestFlag(id, false)
    return
  }
  await withStore<void>('readwrite', (store) => store.delete(id))
  setManifestFlag(id, false)
}

// Notas/comentarios de canción: texto liviano, alcanza con localStorage (sin
// necesidad del schema de IndexedDB de arriba, pensado para blobs de audio).
// Se guarda el último resultado exitoso por canción para poder mostrarlo
// offline en vez de vaciar la lista cuando el fetch de red falla.
const TRACK_COMMENTS_CACHE_KEY = 'xtreme-track-comments-cache'

type CachedTrackComment = {
  id: number
  trackId: string
  comment: string
  createdAt: string
  updatedAt?: string
}

const readTrackCommentsCache = (): Record<string, CachedTrackComment[]> => {
  try {
    const raw = localStorage.getItem(TRACK_COMMENTS_CACHE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export const cacheTrackComments = (trackId: string, comments: CachedTrackComment[]) => {
  if (!trackId) return
  try {
    const current = readTrackCommentsCache()
    current[trackId] = comments
    localStorage.setItem(TRACK_COMMENTS_CACHE_KEY, JSON.stringify(current))
  } catch {}
}

export const getCachedTrackComments = (trackId: string): CachedTrackComment[] =>
  readTrackCommentsCache()[trackId] || []
