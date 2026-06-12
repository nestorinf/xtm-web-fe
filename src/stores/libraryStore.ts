import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useAuthStore } from './authStore'
import { usePlayerStore } from './playerStore'
import { getApiUrl, getNotificationApiUrl } from '../config'

// One-time cleanup: DJ albums used to be simulated in localStorage before the
// backend albums API existed. The key is no longer read anywhere — remove any
// stale copy left on devices.
try {
  localStorage.removeItem('xtm_dj_albums_v1')
} catch {}
import { getEffectiveTrackBpm } from '../utils/bpmStore'

export interface Track {
  trackId?: string
  id: string
  title: string
  channel: string
  thumbnail: string
  url: string
  source?: 'youtube' | 'soundcloud'
  durationRaw?: string
  bpm?: number
  fileName?: string
  order?: number
  clipStartSec?: number
  clipEndSec?: number
  canPlay?: boolean
  persist_bucket?: boolean
  bucketSaved?: boolean
}

export interface UserSummary {
  id: string
  name: string
  lastName: string
  email: string
  username?: string | null
}

export interface NotificationItem {
  id: string
  type:
    | 'PLAYLIST_SHARED'
    | 'SHARE_ACCEPTED'
    | 'SHARE_REJECTED'
    | 'TRACK_PROMOTION_CREATED'
    | 'TRACK_PROMOTION_UPDATED'
    | 'TRACK_PROMOTION_PURCHASED'
    | 'TRACK_PROMOTION_RELEASED'
    | 'TRACK_PROMOTION_REJECTED'
    | 'SYSTEM'
  title: string
  message: string
  payload?: any
  isRead: boolean
  createdAt: string
}

export interface SharedPlaylist {
  id: string
  type: 'YOUTUBE' | 'UPLOAD'
  name: string
  fromUser: UserSummary
  isPinned?: boolean
  pinnedAt?: string
  tracks: Track[]
}

export interface UploadedPlaylist {
  id: string
  name: string
  status: 'LOCAL_PENDING' | 'SYNCED' | 'FAILED'
  isPinned?: boolean
  pinnedAt?: string
  tracks: Track[]
}

export interface DjSoldPlaylist {
  id: string
  name: string
  isPublic?: boolean
  isPinned?: boolean
  pinnedAt?: string
  coverUrl?: string
  djUser?: UserSummary
  tracks: Track[]
}

export interface DjSharedPlaylist {
  id: string
  playlistId?: string
  name: string
  status: 'PENDING' | 'APPROVED' | 'REJECTED'
  canPlay: boolean
  warning?: string | null
  albumName?: string
  albumCreatedAt?: string | null
  djUser: UserSummary
  toUser: UserSummary
  tracks: Track[]
}

export interface DjSoldShareItem {
  id: string
  status: 'PENDING' | 'APPROVED' | 'REJECTED'
  fromUser: UserSummary
  toUser: UserSummary
  isFromDj?: boolean
  createdAt: string
  respondedAt?: string | null
}

export interface TrackPromotionTrackRef {
  id: string
  title: string
  durationRaw?: string
  thumbnail?: string
  previewUrl?: string
  djSoldPlaylistId?: string
}

export interface TrackPromotionItem {
  id: string
  title: string
  coverUrl?: string
  releaseDate: string
  endDate?: string | null
  propagate: boolean
  active: boolean
  priceNow: number
  createdAt?: string
  updatedAt?: string
  track: TrackPromotionTrackRef
  tracks?: TrackPromotionTrackRef[]
  djUser: UserSummary
  purchase?: {
    id: string
    status: 'PENDING' | 'RELEASED' | 'REJECTED'
    releasedAt?: string | null
  } | null
  purchases?: Array<{
    id: string
    status: 'PENDING' | 'RELEASED' | 'REJECTED'
    createdAt: string
    releasedAt?: string | null
    instructorUser: UserSummary
  }>
}

export interface PromotionSaleItem {
  id: string
  status: 'PENDING' | 'RELEASED' | 'REJECTED'
  createdAt: string
  releasedAt?: string | null
  instructorUser: UserSummary
  promotion: {
    id: string
    title: string
    coverUrl?: string
    propagate: boolean
    active: boolean
    priceNow: number
    track: TrackPromotionTrackRef
    tracks?: TrackPromotionTrackRef[]
  }
}

const resolveBackendAssetUrl = (value: unknown) => {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw) || raw.startsWith('data:') || raw.startsWith('blob:')) return raw
  return getApiUrl(raw)
}

const normalizeDjSoldTrackUrl = (value: unknown) => {
  const raw = String(value || '').trim()
  if (!raw || raw.includes('/dj-sold-tracks/')) return ''
  return raw
}

const mapDjSoldTrackFromApi = (track: any): Track => ({
  ...track,
  id: String(track?.id || ''),
  trackId: track?.trackId ? String(track.trackId) : undefined,
  title: String(track?.title || ''),
  channel: String(track?.channel || 'Pista en venta'),
  thumbnail: String(track?.thumbnail || ''),
  url: normalizeDjSoldTrackUrl(track?.url),
  durationRaw: String(track?.durationRaw || ''),
  fileName: track?.fileName ? String(track.fileName) : undefined,
  order: Number(track?.order || 0),
})

const mapDjSoldPlaylistFromApi = (item: any): DjSoldPlaylist => ({
  ...item,
  id: String(item?.id || ''),
  name: String(item?.name || ''),
  coverUrl: resolveBackendAssetUrl(item?.coverUrl),
  tracks: Array.isArray(item?.tracks) ? item.tracks.map(mapDjSoldTrackFromApi) : [],
})

export interface DjAlbum {
  id: string
  name: string
  cover?: string
  playlistIds: string[]
}

// The instructor groups shared carpetas by album name. The backend may expose it
// under several shapes; read all known ones so grouping works regardless.
const extractAlbumName = (item: any): string => {
  const candidates = [
    item?.albumName,
    item?.album_name,
    item?.album?.name,
    item?.playlist?.albumName,
    item?.playlist?.album_name,
    item?.playlist?.album?.name,
    item?.djSoldPlaylist?.album?.name,
  ]
  for (const c of candidates) {
    const v = String(c || '').trim()
    if (v) return v
  }
  return ''
}

const mapDjSharedFromApi = (item: any): DjSharedPlaylist => ({
  ...item,
  id: String(item?.id || ''),
  albumName: extractAlbumName(item) || undefined,
  albumCreatedAt: item?.albumCreatedAt || item?.album_created_at || item?.album?.createdAt || item?.playlist?.albumCreatedAt || item?.playlist?.createdAt || null,
})

const mapDjAlbumFromApi = (item: any): DjAlbum => {
  const fromPlaylists = Array.isArray(item?.playlists)
    ? item.playlists.map((p: any) => String(p?.id ?? p ?? ''))
    : []
  const fromIds = Array.isArray(item?.playlistIds)
    ? item.playlistIds.map((x: any) => String(x ?? ''))
    : []
  const playlistIds = Array.from(new Set([...fromPlaylists, ...fromIds].filter(Boolean)))
  return {
    id: String(item?.id || ''),
    name: String(item?.name || ''),
    cover: resolveBackendAssetUrl(item?.coverUrl) || undefined,
    playlistIds,
  }
}

export interface Playlist {
  id: string
  name: string
  isPublic?: boolean
  isPinned?: boolean
  pinnedAt?: string
  tracks: Track[]
}

export interface UploadDraft {
  id: string
  name: string
  files: File[]
  createdAt: number
}

interface LibraryState {
  likedSongs: Track[]
  playlists: Playlist[]
  uploadedPlaylists: UploadedPlaylist[]
  uploadDrafts: UploadDraft[]
  djSoldPlaylists: DjSoldPlaylist[]
  djAlbums: DjAlbum[]
  djSharedPlaylists: DjSharedPlaylist[]
  activePromotions: TrackPromotionItem[]
  myPromotions: TrackPromotionItem[]
  promotionSales: PromotionSaleItem[]
  users: UserSummary[]
  notifications: NotificationItem[]
  sharedPlaylists: SharedPlaylist[]
  loading: boolean
  isLiked: (id: string) => boolean
  fetchLibrary: () => Promise<void>
  fetchUsers: () => Promise<void>
  fetchNotifications: () => Promise<void>
  upsertNotification: (notification: NotificationItem) => void
  dismissNotificationLocal: (id: string) => void
  clearNotifications: () => Promise<void>
  markNotificationRead: (id: string) => Promise<void>
  respondShare: (shareId: string, action: 'accept' | 'reject') => Promise<void>
  fetchSharedPlaylists: () => Promise<void>
  setSharedPlaylistPinned: (shareId: string, isPinned: boolean) => Promise<void>
  removeSharedPlaylist: (shareId: string) => Promise<void>
  fetchUploadedPlaylists: () => Promise<void>
  fetchDjSoldPlaylists: () => Promise<void>
  fetchDjAlbums: () => Promise<void>
  createDjAlbum: (name: string) => Promise<string>
  renameDjAlbum: (albumId: string, name: string) => Promise<void>
  deleteDjAlbum: (albumId: string) => Promise<void>
  assignPlaylistToAlbum: (albumId: string, playlistId: string) => Promise<void>
  removePlaylistFromAlbum: (albumId: string, playlistId: string) => Promise<void>
  fetchDjSharedPlaylists: () => Promise<void>
  removeDjSharedPlaylist: (shareId: string) => Promise<void>
  fetchActivePromotions: () => Promise<void>
  fetchMyPromotions: () => Promise<void>
  fetchPromotionSales: () => Promise<void>
  getPromotionById: (promotionId: string) => Promise<TrackPromotionItem | null>
  createPromotion: (payload: {
    title: string
    djSoldTrackId?: string
    djSoldPlaylistId: string
    releaseDate: string
    endDate?: string | null
    propagate: boolean
    priceNow: number
    coverFile?: File | null
  }) => Promise<TrackPromotionItem>
  updatePromotion: (promotionId: string, payload: {
    title: string
    releaseDate: string
    endDate?: string | null
    propagate: boolean
    active: boolean
    priceNow: number
    coverFile?: File | null
  }) => Promise<TrackPromotionItem>
  togglePromotionPropagate: (promotionId: string, payload: { propagate: boolean; active?: boolean }) => Promise<void>
  buyPromotionTrack: (promotionId: string) => Promise<{ id: string; status: 'PENDING' | 'RELEASED' | 'REJECTED' }>
  releasePromotionPurchase: (purchaseId: string) => Promise<void>
  rejectPromotionPurchase: (purchaseId: string) => Promise<void>
  createDjSoldPlaylist: (name: string, files: File[], onProgress?: (percent: number) => void) => Promise<void>
  createEmptyDjSoldPlaylist: (name: string, isPublic?: boolean, coverFile?: File | null) => Promise<string>
  renameDjSoldPlaylist: (playlistId: string, name: string) => Promise<void>
  createDjSoldPlaylistFromLibrary: (
    name: string,
    tracks: Array<Pick<Track, 'title' | 'url' | 'channel' | 'thumbnail' | 'durationRaw' | 'bpm'>>,
    isPublic?: boolean
  ) => Promise<string>
  appendTracksToDjSoldPlaylistFromLibrary: (
    playlistId: string,
    tracks: Array<Pick<Track, 'title' | 'url' | 'channel' | 'thumbnail' | 'durationRaw' | 'bpm'>>
  ) => Promise<void>
  fetchDjSoldPlaylistShares: (playlistId: string) => Promise<DjSoldShareItem[]>
  revokeDjSoldShare: (shareId: string) => Promise<void>
  appendTracksToDjSoldPlaylist: (playlistId: string, files: File[], onProgress?: (percent: number) => void) => Promise<void>
  deleteDjSoldPlaylist: (playlistId: string) => Promise<void>
  deleteDjSoldTrack: (playlistId: string, trackId: string) => Promise<void>
  reorderDjSoldTracks: (playlistId: string, trackIds: string[]) => Promise<void>
  shareDjSoldPlaylist: (playlistId: string, toUserIds: string[], albumName?: string) => Promise<void>
  broadcastDjSoldPlaylistPublic: (playlistId: string) => Promise<number>
  setDjSoldVisibility: (playlistId: string, isPublic: boolean) => Promise<void>
  approveDjSoldShare: (shareId: string, action: 'approve' | 'reject') => Promise<void>
  setUploadedPlaylistPinned: (uploadedPlaylistId: string, isPinned: boolean) => Promise<void>
  toggleLike: (track: Track) => Promise<void>
  createPlaylist: (name: string, firstTrack?: Track, isPublic?: boolean) => Promise<void>
  renamePlaylist: (playlistId: string, name: string) => Promise<void>
  setPlaylistVisibility: (playlistId: string, isPublic: boolean) => Promise<void>
  setPlaylistPinned: (playlistId: string, isPinned: boolean) => Promise<void>
  addToPlaylist: (playlistId: string, track: Track) => Promise<void>
  removeFromPlaylist: (playlistId: string, trackId: string) => Promise<void>
  deletePlaylist: (playlistId: string) => Promise<void>
  reorderLikedSongs: (trackIds: string[]) => Promise<void>
  reorderPlaylistTracks: (playlistId: string, trackIds: string[]) => Promise<void>
  sharePlaylist: (playlistId: string, toUserId: string, authCode?: string) => Promise<any>
  shareUploadedPlaylist: (uploadedPlaylistId: string, toUserId: string) => Promise<void>
  deleteUploadedPlaylist: (uploadedPlaylistId: string) => Promise<void>
  deleteUploadedTrack: (uploadedPlaylistId: string, trackId: string) => Promise<void>
  reorderUploadedTracks: (uploadedPlaylistId: string, trackIds: string[]) => Promise<void>
  appendTracksToUploadedPlaylist: (uploadedPlaylistId: string, files: File[], onProgress?: (percent: number) => void) => Promise<void>
  createUploadDraft: (name: string, files?: File[]) => void
  appendFilesToUploadDraft: (id: string, files: File[]) => void
  removeFileFromUploadDraft: (id: string, fileName: string) => void
  removeFileAtFromUploadDraft: (id: string, fileIndex: number) => void
  deleteUploadDraft: (id: string) => void
  syncUploadDraft: (id: string, onProgress?: (percent: number) => void) => Promise<void>
  clearSessionData: () => void
}

const toAPITrack = (track: Track) => ({
  ytId: track.id,
  ytUrl: track.url,
  title: track.title,
  channel: track.channel || '',
  thumbnail: track.thumbnail || '',
  durationRaw: track.durationRaw || '',
  bpm: getEffectiveTrackBpm(track),
})

const withPersistBucket = (track: Track): Track => ({ ...track, persist_bucket: true })
const withPersistBucketTracks = (tracks: Track[] = []): Track[] => tracks.map(withPersistBucket)
const withPersistBucketPlaylists = <T extends { tracks: Track[] }>(playlists: T[] = []): T[] =>
  playlists.map((playlist) => ({ ...playlist, tracks: withPersistBucketTracks(playlist.tracks) }))
const trackOrderRefs = (track: Track) =>
  Array.from(new Set([track.trackId, track.id].map((id) => String(id || '').trim()).filter(Boolean)))
const trackOrderRank = (rank: Map<string, number>, track: Track) => {
  for (const ref of trackOrderRefs(track)) {
    if (rank.has(ref)) return rank.get(ref)!
  }
  return Number.MAX_SAFE_INTEGER
}
const getResponseError = async (res: Response, fallback: string) => {
  const data = await res.json().catch(() => ({}))
  return typeof data?.error === 'string' && data.error.trim() ? data.error : fallback
}

const getTokenHeader = () => {
  const token = useAuthStore.getState().token
  return token ? { Authorization: `Bearer ${token}` } : {}
}

const hasActiveSession = () => {
  const auth = useAuthStore.getState()
  return Boolean(auth.isAuthenticated && auth.token)
}

const canFetchOwnedDjSoldPlaylists = () => {
  const role = String(useAuthStore.getState().user?.role || '').toUpperCase()
  return role === 'DJ' || role === 'ADMINISTRADOR' || role === 'ROOT'
}

const isOfflineMode = () => typeof navigator !== 'undefined' && !navigator.onLine

const sortPinnedFirst = <T extends { isPinned?: boolean; pinnedAt?: string }>(items: T[]) =>
  [...items].sort((a, b) => {
    const pinCmp = Number(!!b.isPinned) - Number(!!a.isPinned)
    if (pinCmp !== 0) return pinCmp
    const aTime = a.pinnedAt ? new Date(a.pinnedAt).getTime() : 0
    const bTime = b.pinnedAt ? new Date(b.pinnedAt).getTime() : 0
    return bTime - aTime
  })

const uploadWithProgress = (
  url: string,
  formData: FormData,
  token: string | null,
  onProgress?: (percent: number) => void
): Promise<any> =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url, true)
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)

    xhr.upload.onprogress = (event) => {
      if (!onProgress || !event.lengthComputable) return
      const percent = Math.min(100, Math.max(0, Math.round((event.loaded / event.total) * 100)))
      onProgress(percent)
    }

    xhr.onload = () => {
      let data: any = {}
      try {
        data = JSON.parse(xhr.responseText || '{}')
      } catch {
        data = {}
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100)
        resolve(data)
      } else {
        reject(new Error(data.error || 'No se pudo subir archivos'))
      }
    }

    xhr.onerror = () => reject(new Error('Error de red al subir archivos'))
    xhr.send(formData)
  })

const formatDurationRawFromSeconds = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

const LIBRARY_CACHE_KEY = 'xtreme_library_cache_v1'
const LIBRARY_FETCH_TIMEOUT_MS = 7000
const NOTIFICATIONS_FETCH_TIMEOUT_MS = 12000

const isAbortLikeError = (error: unknown) => {
  const name = String((error as any)?.name || '').toLowerCase()
  const message = String((error as any)?.message || '').toLowerCase()
  return name === 'aborterror' || message.includes('aborted') || message.includes('abort')
}

const fetchWithTimeout = async (input: RequestInfo | URL, init?: RequestInit, timeoutMs = LIBRARY_FETCH_TIMEOUT_MS) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(input, { ...(init || {}), signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

const readAudioDurationRaw = (file: File): Promise<string> =>
  new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const audio = document.createElement('audio')
    audio.preload = 'metadata'
    audio.src = url
    const done = (value = '') => {
      URL.revokeObjectURL(url)
      resolve(value)
    }
    audio.onloadedmetadata = () => {
      const duration = Number(audio.duration)
      if (!Number.isFinite(duration) || duration <= 0) return done('')
      return done(formatDurationRawFromSeconds(duration))
    }
    audio.onerror = () => done('')
  })

const buildDurationMapByFileName = async (files: File[]) => {
  const pairs = await Promise.all(
    files.map(async (file) => [file.name, await readAudioDurationRaw(file)] as const)
  )
  return Object.fromEntries(pairs.filter(([, durationRaw]) => !!durationRaw))
}

const mapPromotionFromApi = (item: any): TrackPromotionItem => ({
  // Covers can come as relative backend path; always resolve against API base
  // so they never depend on current frontend host.
  coverUrl: (() => {
    const raw = String(item?.coverUrl || '').trim()
    if (!raw) return ''
    if (/^https?:\/\//i.test(raw) || raw.startsWith('data:')) return raw
    return getApiUrl(raw)
  })(),
  id: String(item?.id || ''),
  title: String(item?.title || ''),
  releaseDate: String(item?.releaseDate || ''),
  endDate: item?.endDate || null,
  propagate: !!item?.propagate,
  active: item?.active !== false,
  priceNow: Number(item?.priceNow || 0),
  createdAt: item?.createdAt,
  updatedAt: item?.updatedAt,
  djUser: {
    id: String(item?.djUser?.id || ''),
    name: String(item?.djUser?.name || ''),
    lastName: String(item?.djUser?.lastName || ''),
    email: String(item?.djUser?.email || ''),
    username: item?.djUser?.username || null,
  },
  track: {
    id: String(item?.track?.id || ''),
    title: String(item?.track?.title || ''),
    durationRaw: String(item?.track?.durationRaw || ''),
    thumbnail: item?.track?.thumbnail || '',
    previewUrl: item?.track?.previewUrl || '',
    djSoldPlaylistId: item?.track?.djSoldPlaylistId ? String(item.track.djSoldPlaylistId) : undefined,
  },
  tracks: Array.isArray(item?.tracks)
    ? item.tracks.map((track: any) => ({
        id: String(track?.id || ''),
        title: String(track?.title || ''),
        durationRaw: String(track?.durationRaw || ''),
        thumbnail: track?.thumbnail || '',
        previewUrl: track?.previewUrl || '',
        djSoldPlaylistId: track?.djSoldPlaylistId ? String(track.djSoldPlaylistId) : undefined,
      }))
    : [],
  purchase: item?.purchase
    ? {
        id: String(item.purchase.id),
        status: item.purchase.status,
        releasedAt: item.purchase.releasedAt || null,
      }
    : null,
  purchases: Array.isArray(item?.purchases)
    ? item.purchases.map((purchase: any) => ({
        id: String(purchase?.id || ''),
        status: purchase?.status,
        createdAt: String(purchase?.createdAt || ''),
        releasedAt: purchase?.releasedAt || null,
        instructorUser: {
          id: String(purchase?.instructorUser?.id || ''),
          name: String(purchase?.instructorUser?.name || ''),
          lastName: String(purchase?.instructorUser?.lastName || ''),
          email: String(purchase?.instructorUser?.email || ''),
          username: purchase?.instructorUser?.username || null,
        },
      }))
    : [],
})

const resolveNotificationId = (item: any): string => {
  const id = String(item?.id ?? '').trim()
  if (id) return id
  const eventId = String(item?.eventId ?? '').trim()
  const userId = String(item?.userId ?? '').trim()
  const createdAt = String(item?.createdAt ?? '').trim()
  if (eventId) return [eventId, userId || 'u', createdAt || 't'].join(':')
  return `local:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`
}

const normalizeNotificationItem = (item: any): NotificationItem => ({
  id: resolveNotificationId(item),
  type: String(item?.type || 'SYSTEM') as NotificationItem['type'],
  title: String(item?.title || ''),
  message: String(item?.message || ''),
  payload: item?.payload || undefined,
  isRead: !!item?.isRead,
  createdAt: String(item?.createdAt || new Date().toISOString()),
})

const mapNotificationListFromAnyResponse = (payload: any, unreadOnly = false): NotificationItem[] => {
  const maybeItems = Array.isArray(payload?.data?.items)
    ? payload.data.items
    : Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.items)
        ? payload.items
        : []
  const normalized = maybeItems.map(normalizeNotificationItem)
  return unreadOnly ? normalized.filter((item) => !item.isRead) : normalized
}

export const useLibraryStore = create<LibraryState>()(
  persist(
    (set, get) => ({
  likedSongs: [],
  playlists: [],
  uploadedPlaylists: [],
  uploadDrafts: [],
  djSoldPlaylists: [],
  djAlbums: [],
  djSharedPlaylists: [],
  activePromotions: [],
  myPromotions: [],
  promotionSales: [],
  users: [],
  notifications: [],
  sharedPlaylists: [],
  loading: false,

  isLiked: (id) => get().likedSongs.some((t) => t.id === id),

  fetchLibrary: async () => {
    if (isOfflineMode()) return
    if (!hasActiveSession()) return
    const headers = useAuthStore.getState().getHeaders()
    set({ loading: true })
    try {
      const [likesRes, plRes, uploadedRes] = await Promise.all([
        fetchWithTimeout(getApiUrl('/library/likes'), { headers }),
        fetchWithTimeout(getApiUrl('/library/playlists'), { headers }),
        fetchWithTimeout(getApiUrl('/library/uploaded-playlists'), { headers }),
      ])
      const [likesData, plData, uploadedData] = await Promise.all([
        likesRes.json(),
        plRes.json(),
        uploadedRes.json(),
      ])
      set({
        likedSongs: withPersistBucketTracks(likesData.data || []),
        playlists: sortPinnedFirst(withPersistBucketPlaylists(plData.data || [])),
        uploadedPlaylists: sortPinnedFirst(uploadedData.data || []),
      })
      if (canFetchOwnedDjSoldPlaylists()) {
        await get().fetchDjSoldPlaylists()
        await get().fetchDjAlbums()
      }
      if (useAuthStore.getState().hasScope('dj_sale:read')) await get().fetchDjSharedPlaylists()
    } catch (e) {
      console.error('fetchLibrary error', e)
    } finally {
      set({ loading: false })
    }
  },

  fetchUsers: async () => {
    if (isOfflineMode()) return
    if (!hasActiveSession()) return
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetchWithTimeout(getApiUrl('/library/users'), { headers })
    const data = await res.json()
    if (res.ok) set({ users: data.data || [] })
  },

  upsertNotification: (notification) => {
    const normalized = normalizeNotificationItem(notification)
    if (!normalized.id) return
    set((s) => {
      const withoutCurrent = s.notifications.filter((n) => n.id !== normalized.id)
      const next = [normalized, ...withoutCurrent]
      next.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      return { notifications: next.slice(0, 100) }
    })
  },

  dismissNotificationLocal: (id) => {
    if (!id) return
    set((s) => ({ notifications: s.notifications.filter((n) => n.id !== id) }))
  },

  clearNotifications: async () => {
    if (!hasActiveSession()) return
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getNotificationApiUrl('/clear'), {
      method: 'POST',
      headers,
    })
    if (!res.ok) throw new Error('No se pudieron limpiar las notificaciones')

    set({ notifications: [] })
  },

  fetchNotifications: async () => {
    if (isOfflineMode()) return
    if (!hasActiveSession()) return
    try {
      const headers = useAuthStore.getState().getHeaders()
      const res = await fetchWithTimeout(
        getNotificationApiUrl('?unreadOnly=true&limit=40'),
        { headers },
        NOTIFICATIONS_FETCH_TIMEOUT_MS
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return
      set({ notifications: mapNotificationListFromAnyResponse(data, true) })
    } catch (error) {
      if (isAbortLikeError(error)) return
      console.error('fetchNotifications error', error)
    }
  },

  markNotificationRead: async (id) => {
    if (!hasActiveSession()) return
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getNotificationApiUrl(`/${id}/read`), { method: 'POST', headers })
    if (!res.ok) throw new Error('No se pudo marcar la notificación')
    set((s) => ({ notifications: s.notifications.filter((n) => n.id !== id) }))
  },

  respondShare: async (shareId, action) => {
    if (!hasActiveSession()) return
    const headers = useAuthStore.getState().getHeaders()
    await fetch(getApiUrl(`/library/shares/${shareId}/respond`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ action }),
    })
    if (action === 'accept') await get().fetchSharedPlaylists()
  },

  fetchSharedPlaylists: async () => {
    if (isOfflineMode()) return
    if (!hasActiveSession()) return
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetchWithTimeout(getApiUrl('/library/shared/playlists'), { headers })
    const data = await res.json()
    if (res.ok) set({ sharedPlaylists: sortPinnedFirst(data.data || []) })
  },

  setSharedPlaylistPinned: async (shareId, isPinned) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/shared/playlists/${shareId}/pin`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ isPinned }),
    })
    if (!res.ok) throw new Error('No se pudo fijar compartida')
    const nowIso = new Date().toISOString()
    set((s) => ({
      sharedPlaylists: sortPinnedFirst(
        s.sharedPlaylists.map((p) =>
          p.id === shareId
            ? { ...p, isPinned, pinnedAt: isPinned ? nowIso : undefined }
            : p
        )
      ),
    }))
  },

  removeSharedPlaylist: async (shareId) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/shared/playlists/${shareId}`), {
      method: 'DELETE',
      headers,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data?.error || 'No se pudo eliminar compartida')
    set((s) => ({
      sharedPlaylists: s.sharedPlaylists.filter((playlist) => String(playlist.id) !== String(shareId)),
    }))
  },

  fetchUploadedPlaylists: async () => {
    if (isOfflineMode()) return
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetchWithTimeout(getApiUrl('/library/uploaded-playlists'), { headers })
    const data = await res.json()
    if (res.ok) set({ uploadedPlaylists: sortPinnedFirst(data.data || []) })
  },

  fetchDjSoldPlaylists: async () => {
    if (isOfflineMode()) return
    if (!hasActiveSession()) return
    if (!canFetchOwnedDjSoldPlaylists()) {
      set({ djSoldPlaylists: [] })
      return
    }
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetchWithTimeout(getApiUrl('/library/dj-sold/playlists'), { headers })
    const data = await res.json().catch(() => ({}))
    if (res.ok) set({ djSoldPlaylists: sortPinnedFirst((data.data || []).map(mapDjSoldPlaylistFromApi)) })
  },

  fetchDjAlbums: async () => {
    if (isOfflineMode()) return
    if (!hasActiveSession()) return
    if (!canFetchOwnedDjSoldPlaylists()) {
      set({ djAlbums: [] })
      return
    }
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetchWithTimeout(getApiUrl('/library/dj-sold/albums'), { headers })
    const data = await res.json().catch(() => ({}))
    if (res.ok) set({ djAlbums: (data.data || []).map(mapDjAlbumFromApi) })
  },

  createDjAlbum: async (name) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl('/library/dj-sold/albums'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ name }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data?.error || 'No se pudo crear el álbum')
    const id = String(data?.id ?? data?.data?.id ?? '')
    await get().fetchDjAlbums()
    return id
  },

  renameDjAlbum: async (albumId, name) => {
    const next = name.trim()
    if (!next) return
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/dj-sold/albums/${albumId}`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: next }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data?.error || 'No se pudo renombrar el álbum')
    set((s) => ({
      djAlbums: s.djAlbums.map((a) => (String(a.id) === String(albumId) ? { ...a, name: next } : a)),
    }))
  },

  deleteDjAlbum: async (albumId) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/dj-sold/albums/${albumId}`), {
      method: 'DELETE',
      headers,
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data?.error || 'No se pudo eliminar el álbum')
    }
    set((s) => ({ djAlbums: s.djAlbums.filter((a) => String(a.id) !== String(albumId)) }))
  },

  assignPlaylistToAlbum: async (albumId, playlistId) => {
    const headers = useAuthStore.getState().getHeaders()
    const pid = /^\d+$/.test(String(playlistId)) ? Number(playlistId) : playlistId
    const res = await fetch(getApiUrl(`/library/dj-sold/albums/${albumId}/playlists`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ playlistId: pid }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data?.error || 'No se pudo asignar la carpeta al álbum')
    set((s) => ({
      djAlbums: s.djAlbums.map((a) =>
        String(a.id) === String(albumId)
          ? {
              ...a,
              playlistIds: a.playlistIds.map(String).includes(String(playlistId))
                ? a.playlistIds
                : [...a.playlistIds, String(playlistId)],
            }
          : a
      ),
    }))
  },

  removePlaylistFromAlbum: async (albumId, playlistId) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/dj-sold/albums/${albumId}/playlists/${playlistId}`), {
      method: 'DELETE',
      headers,
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data?.error || 'No se pudo quitar la carpeta del álbum')
    }
    set((s) => ({
      djAlbums: s.djAlbums.map((a) =>
        String(a.id) === String(albumId)
          ? { ...a, playlistIds: a.playlistIds.filter((id) => String(id) !== String(playlistId)) }
          : a
      ),
    }))
  },

  fetchDjSharedPlaylists: async () => {
    if (isOfflineMode()) return
    const headers = useAuthStore.getState().getHeaders()
    // Single source: the flat list returns full carpetas (tracks for playback) and the
    // album name per carpeta. mapDjSharedFromApi reads albumName in any shape the
    // backend uses, so the instructor groups correctly without a second request.
    const res = await fetchWithTimeout(getApiUrl('/library/dj-sold/shared'), { headers })
    const data = await res.json().catch(() => ({}))
    if (res.ok) {
      // The backend is the single source of truth for subscription visibility
      // (date-only gate). No extra client-side filtering — that double-gated and
      // dropped valid carpetas.
      set({ djSharedPlaylists: (data.data || []).map(mapDjSharedFromApi) })
    }
  },

  removeDjSharedPlaylist: async (shareId) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/dj-sold/shared/${shareId}`), {
      method: 'DELETE',
      headers,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data?.error || 'No se pudo eliminar pista compartida')
    set((s) => ({
      djSharedPlaylists: s.djSharedPlaylists.filter((playlist) => String(playlist.id) !== String(shareId)),
    }))
  },

  fetchActivePromotions: async () => {
    if (isOfflineMode()) return
    if (!hasActiveSession()) return
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetchWithTimeout(getApiUrl('/library/promotions/active'), { headers })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return
    const role = String(useAuthStore.getState().user?.role || '')
    const promotionsRaw = Array.isArray(data?.data) ? data.data.map(mapPromotionFromApi) : []
    const promotions = role === 'INSTRUCTOR'
      ? promotionsRaw.filter((promotion) => promotion.purchase?.status !== 'RELEASED' && promotion.purchase?.status !== 'PENDING')
      : promotionsRaw
    set({ activePromotions: promotions })
  },

  fetchMyPromotions: async () => {
    if (isOfflineMode()) return
    if (!hasActiveSession()) return
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetchWithTimeout(getApiUrl('/library/promotions/mine'), { headers })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return
    const promotions = Array.isArray(data?.data) ? data.data.map(mapPromotionFromApi) : []
    set({ myPromotions: promotions })
  },

  fetchPromotionSales: async () => {
    if (isOfflineMode()) return
    if (!hasActiveSession()) return
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetchWithTimeout(getApiUrl('/library/promotions/sales'), { headers })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return
    const sales: PromotionSaleItem[] = Array.isArray(data?.data)
      ? data.data.map((row: any) => ({
          id: String(row?.id || ''),
          status: row?.status || 'PENDING',
          createdAt: String(row?.createdAt || ''),
          releasedAt: row?.releasedAt || null,
          instructorUser: {
            id: String(row?.instructorUser?.id || ''),
            name: String(row?.instructorUser?.name || ''),
            lastName: String(row?.instructorUser?.lastName || ''),
            email: String(row?.instructorUser?.email || ''),
            username: row?.instructorUser?.username || null,
          },
          promotion: {
            id: String(row?.promotion?.id || ''),
            title: String(row?.promotion?.title || ''),
            coverUrl: (() => {
              const raw = String(row?.promotion?.coverUrl || '').trim()
              if (!raw) return ''
              if (/^https?:\/\//i.test(raw) || raw.startsWith('data:')) return raw
              return getApiUrl(raw)
            })(),
            propagate: !!row?.promotion?.propagate,
            active: row?.promotion?.active !== false,
            priceNow: Number(row?.promotion?.priceNow || 0),
            track: {
              id: String(row?.promotion?.track?.id || ''),
              title: String(row?.promotion?.track?.title || ''),
              durationRaw: String(row?.promotion?.track?.durationRaw || ''),
              thumbnail: row?.promotion?.track?.thumbnail || '',
            },
            tracks: Array.isArray(row?.promotion?.tracks)
              ? row.promotion.tracks.map((track: any) => ({
                  id: String(track?.id || ''),
                  title: String(track?.title || ''),
                  durationRaw: String(track?.durationRaw || ''),
                  thumbnail: track?.thumbnail || '',
                  previewUrl: track?.previewUrl || '',
                  djSoldPlaylistId: track?.djSoldPlaylistId ? String(track.djSoldPlaylistId) : undefined,
                }))
              : [],
          },
        }))
      : []
    set({ promotionSales: sales })
  },

  getPromotionById: async (promotionId) => {
    if (!hasActiveSession()) return null
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetchWithTimeout(getApiUrl(`/library/promotions/${promotionId}`), { headers }, 12_000)
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data?.data) return null
    return mapPromotionFromApi(data.data)
  },

  createPromotion: async (payload) => {
    const token = useAuthStore.getState().token
    const form = new FormData()
    form.append('title', payload.title)
    form.append('djSoldPlaylistId', payload.djSoldPlaylistId)
    if (payload.djSoldTrackId) form.append('djSoldTrackId', payload.djSoldTrackId)
    form.append('releaseDate', payload.releaseDate)
    form.append('endDate', payload.endDate ?? '')
    form.append('propagate', String(!!payload.propagate))
    form.append('priceNow', String(Number(payload.priceNow || 0)))
    if (payload.coverFile) form.append('cover', payload.coverFile)
    const res = await fetch(getApiUrl('/library/promotions'), {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      body: form,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo crear la promoción')
    const promotion = mapPromotionFromApi(data.data)
    set((s) => ({ myPromotions: [promotion, ...s.myPromotions.filter((item) => item.id !== promotion.id)] }))
    await get().fetchActivePromotions()
    await get().fetchPromotionSales()
    return promotion
  },

  updatePromotion: async (promotionId, payload) => {
    const token = useAuthStore.getState().token
    const form = new FormData()
    form.append('title', payload.title)
    form.append('releaseDate', payload.releaseDate)
    form.append('endDate', payload.endDate ?? '')
    form.append('propagate', String(!!payload.propagate))
    form.append('active', String(!!payload.active))
    form.append('priceNow', String(Number(payload.priceNow || 0)))
    if (payload.coverFile) form.append('cover', payload.coverFile)
    const res = await fetch(getApiUrl(`/library/promotions/${promotionId}`), {
      method: 'PATCH',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      body: form,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo actualizar la promoción')
    const promotion = mapPromotionFromApi(data.data)
    set((s) => ({
      myPromotions: s.myPromotions.map((item) => (item.id === promotion.id ? promotion : item)),
      activePromotions: s.activePromotions.map((item) => (item.id === promotion.id ? promotion : item)),
    }))
    await get().fetchActivePromotions()
    await get().fetchPromotionSales()
    return promotion
  },

  togglePromotionPropagate: async (promotionId, payload) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/promotions/${promotionId}/propagate`), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data?.error || 'No se pudo cambiar estado de promoción')
    await Promise.all([get().fetchMyPromotions(), get().fetchActivePromotions()])
  },

  buyPromotionTrack: async (promotionId) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetchWithTimeout(getApiUrl(`/library/promotions/${promotionId}/buy`), {
      method: 'POST',
      headers,
    }, 12_000)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data?.error || 'No se pudo comprar la pista')
    await get().fetchActivePromotions()
    return {
      id: String(data?.data?.id || ''),
      status: data?.data?.status || 'PENDING',
    }
  },

  releasePromotionPurchase: async (purchaseId) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetchWithTimeout(getApiUrl(`/library/promotions/purchases/${purchaseId}/release`), {
      method: 'POST',
      headers,
    }, 12_000)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data?.error || 'No se pudo liberar la pista')
    await Promise.all([get().fetchPromotionSales(), get().fetchDjSharedPlaylists()])
  },

  rejectPromotionPurchase: async (purchaseId) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetchWithTimeout(getApiUrl(`/library/promotions/purchases/${purchaseId}/reject`), {
      method: 'POST',
      headers,
    }, 12_000)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data?.error || 'No se pudo rechazar la compra')
    await get().fetchPromotionSales()
  },

  createDjSoldPlaylist: async (name, files, onProgress) => {
    if (!files.length) return
    const formData = new FormData()
    formData.append('name', name)
    const durationMap = await buildDurationMapByFileName(files)
    if (Object.keys(durationMap).length) formData.append('durationsJson', JSON.stringify(durationMap))
    files.forEach((file) => formData.append('files', file))
    const token = useAuthStore.getState().token
    const data = await uploadWithProgress(getApiUrl('/library/dj-sold/playlists/sync'), formData, token, onProgress)
    set((s) => ({
      djSoldPlaylists: sortPinnedFirst([{ id: data.id, name: data.name, tracks: data.tracks || [] }, ...s.djSoldPlaylists]),
    }))
    return data.id as string
  },

  createEmptyDjSoldPlaylist: async (name, isPublic = false, coverFile = null) => {
    const headers = useAuthStore.getState().getHeaders()
    let res = await fetch(getApiUrl('/library/dj-sold/playlists'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ name, isPublic }),
    })
    if (res.status === 404) {
      // Fallback for environments still running old backend without POST /dj-sold/playlists
      res = await fetch(getApiUrl('/library/dj-sold/playlists/from-library'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ name, isPublic, tracks: [] }),
      })
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'No se pudo crear pista vendida')
    const playlistId = data.id as string

    // Best-effort album cover upload. The backend endpoint is pending; if it isn't
    // available yet we silently keep the default cover (frontend-only stage).
    let coverUrl: string | undefined = resolveBackendAssetUrl(data.coverUrl) || undefined
    if (coverFile && playlistId) {
      try {
        const token = useAuthStore.getState().token
        const form = new FormData()
        form.append('cover', coverFile)
        const coverRes = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/cover`), {
          method: 'POST',
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          body: form,
        })
        if (coverRes.ok) {
          const coverData = await coverRes.json().catch(() => ({}))
          if (coverData?.coverUrl) coverUrl = resolveBackendAssetUrl(coverData.coverUrl) || undefined
        }
      } catch {
        // ignore — cover persistence not available yet
      }
    }

    set((s) => ({
      djSoldPlaylists: sortPinnedFirst([{ id: playlistId, name: data.name, tracks: data.tracks || [], coverUrl }, ...s.djSoldPlaylists]),
    }))
    return playlistId
  },

  renameDjSoldPlaylist: async (playlistId, name) => {
    const nextName = String(name || '').trim()
    if (!nextName) throw new Error('Nombre requerido')
    const headers = useAuthStore.getState().getHeaders()
    let triedFallback = false
    let res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: nextName }),
    })
    if (res.status === 404) {
      triedFallback = true
      res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/rename`), {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: nextName }),
      })
    }
    if (res.status === 404 && triedFallback) {
      throw new Error('Backend sin ruta de renombrar pista DJ. Debes desplegar la última versión.')
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data?.error || 'No se pudo actualizar nombre de pista')
    set((s) => ({
      djSoldPlaylists: s.djSoldPlaylists.map((playlist) =>
        String(playlist.id) === String(playlistId) ? { ...playlist, name: nextName.slice(0, 120) } : playlist
      ),
    }))
  },

  setDjSoldVisibility: async (playlistId, isPublic) => {
    const headers = useAuthStore.getState().getHeaders()
    // The PATCH endpoint expects the name too, so send the current one alongside.
    const current = get().djSoldPlaylists.find((p) => String(p.id) === String(playlistId))
    const name = String(current?.name || '').trim()
    // Optimistic update
    set((s) => ({
      djSoldPlaylists: s.djSoldPlaylists.map((playlist) =>
        String(playlist.id) === String(playlistId) ? { ...playlist, isPublic } : playlist
      ),
    }))
    const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name, isPublic }),
    })
    if (!res.ok && res.status !== 404) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data?.error || 'No se pudo actualizar la visibilidad de la carpeta')
    }
  },

  createDjSoldPlaylistFromLibrary: async (name, tracks, isPublic = false) => {
    if (!tracks.length) return
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl('/library/dj-sold/playlists/from-library'), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name,
        isPublic,
        tracks: tracks.map((track) => ({
          title: track.title,
          url: track.url,
          channel: track.channel || '',
          thumbnail: track.thumbnail || '',
          durationRaw: track.durationRaw || '',
          bpm: getEffectiveTrackBpm(track),
        })),
      }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'No se pudo crear pista vendida desde biblioteca')
    set((s) => ({
      djSoldPlaylists: sortPinnedFirst([{ id: data.id, name: data.name, tracks: data.tracks || [] }, ...s.djSoldPlaylists]),
    }))
    return data.id as string
  },

  appendTracksToDjSoldPlaylistFromLibrary: async (playlistId, tracks) => {
    if (!tracks.length) return
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/tracks/from-library`), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        tracks: tracks.map((track) => ({
          title: track.title,
          url: track.url,
          channel: track.channel || '',
          thumbnail: track.thumbnail || '',
          durationRaw: track.durationRaw || '',
          bpm: getEffectiveTrackBpm(track),
        })),
      }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'No se pudo agregar canciones de biblioteca')
    const nextTracks = data.tracks || []
    set((s) => ({
      djSoldPlaylists: s.djSoldPlaylists.map((playlist) =>
        playlist.id === playlistId ? { ...playlist, tracks: nextTracks } : playlist
      ),
    }))
  },

  fetchDjSoldPlaylistShares: async (playlistId) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/shares`), { headers })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'No se pudo obtener usuarios compartidos')
    return data.data || []
  },

  revokeDjSoldShare: async (shareId) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/dj-sold/shares/${shareId}/revoke`), {
      method: 'POST',
      headers,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'No se pudo retirar acceso')
  },

  appendTracksToDjSoldPlaylist: async (playlistId, files, onProgress) => {
    if (!files.length) return
    const formData = new FormData()
    const durationMap = await buildDurationMapByFileName(files)
    if (Object.keys(durationMap).length) formData.append('durationsJson', JSON.stringify(durationMap))
    files.forEach((file) => formData.append('files', file))
    const token = useAuthStore.getState().token
    const data = await uploadWithProgress(getApiUrl(`/library/dj-sold/playlists/${playlistId}/tracks`), formData, token, onProgress)
    const tracks = data.tracks || []
    set((s) => ({
      djSoldPlaylists: s.djSoldPlaylists.map((p) => (String(p.id) === String(playlistId) ? { ...p, tracks: [...p.tracks, ...tracks] } : p)),
    }))
  },

  deleteDjSoldPlaylist: async (playlistId) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}`), {
      method: 'DELETE',
      headers,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'No se pudo eliminar la pista vendida')
    set((s) => ({
      djSoldPlaylists: s.djSoldPlaylists.filter((playlist) => playlist.id !== playlistId),
    }))
  },

  deleteDjSoldTrack: async (playlistId, trackId) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/tracks/${trackId}`), {
      method: 'DELETE',
      headers,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'No se pudo eliminar la canción de la pista')
    set((s) => ({
      djSoldPlaylists: s.djSoldPlaylists.map((playlist) =>
        String(playlist.id) === String(playlistId)
          ? { ...playlist, tracks: playlist.tracks.filter((track) => String(track.trackId || track.id) !== String(trackId)) }
          : playlist
      ),
    }))
  },

  reorderDjSoldTracks: async (playlistId, trackIds) => {
    const headers = useAuthStore.getState().getHeaders()
    set((s) => ({
      djSoldPlaylists: s.djSoldPlaylists.map((playlist) => {
        if (String(playlist.id) !== String(playlistId)) return playlist
        const rank = new Map(trackIds.map((id, index) => [String(id), index]))
        const sorted = [...playlist.tracks].sort((a, b) => {
          const ra = trackOrderRank(rank, a)
          const rb = trackOrderRank(rank, b)
          return ra - rb
        })
        return { ...playlist, tracks: sorted }
      }),
    }))
    const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/reorder`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ trackIds }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'No se pudo guardar el orden de la pista')
  },

  shareDjSoldPlaylist: async (playlistId, toUserIds, albumName) => {
    if (!Array.isArray(toUserIds) || toUserIds.length === 0) {
      throw new Error('Selecciona al menos un usuario')
    }
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/share`), {
      method: 'POST',
      headers,
      // albumName lets the receiving instructor group carpetas under the DJ's real
      // album name (the DJ knows it from their local album).
      body: JSON.stringify({ toUserIds, ...(albumName ? { albumName } : {}) }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'No se pudo compartir pista de DJ')
  },

  broadcastDjSoldPlaylistPublic: async (playlistId) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/broadcast-public`), {
      method: 'POST',
      headers,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'No se pudo propagar la pista pública')
    return Number(data.sharedCount || 0)
  },

  approveDjSoldShare: async (shareId, action) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/dj-sold/shares/${shareId}/approval`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ action }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'No se pudo actualizar aprobación')
    await get().fetchDjSharedPlaylists()
  },

  setUploadedPlaylistPinned: async (uploadedPlaylistId, isPinned) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/uploaded-playlists/${uploadedPlaylistId}/pin`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ isPinned }),
    })
    if (!res.ok) throw new Error('No se pudo fijar playlist subida')
    const nowIso = new Date().toISOString()
    set((s) => ({
      uploadedPlaylists: sortPinnedFirst(
        s.uploadedPlaylists.map((p) =>
          p.id === uploadedPlaylistId
            ? { ...p, isPinned, pinnedAt: isPinned ? nowIso : undefined }
            : p
        )
      ),
    }))
  },

  toggleLike: async (track) => {
    if (!hasActiveSession()) return
    const headers = useAuthStore.getState().getHeaders()
    const targetId = String(track.id || '')
    const liked = get().likedSongs.some((t) => String(t.id) === targetId || String(t.trackId || '') === targetId)
    if (liked) {
      set((s) => ({ likedSongs: s.likedSongs.filter((t) => String(t.id) !== targetId && String(t.trackId || '') !== targetId) }))
      await fetch(getApiUrl(`/library/likes/${encodeURIComponent(targetId)}`), { method: 'DELETE', headers }).catch((e) => {
        const persistedTrack = withPersistBucket(track)
        set((s) => ({ likedSongs: [persistedTrack, ...s.likedSongs.filter((t) => String(t.id) !== targetId && String(t.trackId || '') !== targetId)] }))
        console.error(e)
      })
    } else {
      const persistedTrack = withPersistBucket(track)
      set((s) => ({ likedSongs: [persistedTrack, ...s.likedSongs.filter((t) => String(t.id) !== targetId && String(t.trackId || '') !== targetId)] }))
      const res = await fetch(getApiUrl('/library/likes'), {
        method: 'POST',
        headers,
        body: JSON.stringify(toAPITrack(track)),
      }).catch((e) => {
        console.error(e)
        return null
      })
      if (!res?.ok) {
        set((s) => ({ likedSongs: s.likedSongs.filter((t) => String(t.id) !== targetId && String(t.trackId || '') !== targetId) }))
      }
    }
    // If "Me gusta" is the collection currently playing, keep the queue in sync so a
    // newly liked song folds into the crossfade (and unliked ones drop out).
    usePlayerStore.getState().syncQueueTracks(get().likedSongs)
  },

  createPlaylist: async (name, firstTrack, isPublic = false) => {
    if (!hasActiveSession()) return
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl('/library/playlists'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ name, isPublic, firstTrack: firstTrack ? toAPITrack(firstTrack) : undefined }),
    })
    const data = await res.json()
    if (res.ok) {
      const persistedFirstTrack = firstTrack ? withPersistBucket(firstTrack) : undefined
      set((s) => ({
        playlists: sortPinnedFirst([
          { id: data.id, name: data.name, isPublic: !!data.isPublic, isPinned: !!data.isPinned, tracks: persistedFirstTrack ? [persistedFirstTrack] : [] },
          ...s.playlists,
        ]),
      }))
    }
  },

  renamePlaylist: async (playlistId, name) => {
    const nextName = String(name || '').trim()
    if (!nextName) throw new Error('Nombre requerido')
    const headers = useAuthStore.getState().getHeaders()
    let triedFallback = false
    let res = await fetch(getApiUrl(`/library/playlists/${playlistId}`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: nextName }),
    })
    if (res.status === 404) {
      triedFallback = true
      res = await fetch(getApiUrl(`/library/playlists/${playlistId}/rename`), {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: nextName }),
      })
    }
    if (res.status === 404 && triedFallback) {
      throw new Error('Backend sin ruta de renombrar playlist. Debes desplegar la última versión.')
    }
    if (!res.ok) throw new Error('No se pudo actualizar el nombre')
    set((s) => ({
      playlists: s.playlists.map((p) =>
        String(p.id) === String(playlistId)
          ? { ...p, name: nextName.slice(0, 120) }
          : p
      ),
    }))
  },

  setPlaylistVisibility: async (playlistId, isPublic) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/playlists/${playlistId}/visibility`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ isPublic }),
    })
    if (!res.ok) throw new Error('No se pudo cambiar visibilidad')
    set((s) => ({
      playlists: s.playlists.map((p) => (p.id === playlistId ? { ...p, isPublic } : p)),
    }))
  },

  setPlaylistPinned: async (playlistId, isPinned) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/playlists/${playlistId}/pin`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ isPinned }),
    })
    if (!res.ok) throw new Error('No se pudo fijar playlist')
    const nowIso = new Date().toISOString()
    set((s) => ({
      playlists: sortPinnedFirst(
        s.playlists.map((p) =>
          p.id === playlistId
            ? { ...p, isPinned, pinnedAt: isPinned ? nowIso : undefined }
            : p
        )
      ),
    }))
  },

  addToPlaylist: async (playlistId, track) => {
    const headers = useAuthStore.getState().getHeaders()
    const persistedTrack = withPersistBucket(track)
    set((s) => ({
      playlists: s.playlists.map((p) =>
        p.id === playlistId && !p.tracks.some((t) => t.id === track.id)
          ? { ...p, tracks: [...p.tracks, persistedTrack] }
          : p
      ),
    }))
    // If this playlist is the one currently playing, fold the new track into the queue
    // (and re-bake the crossfade) so it plays next without a refresh.
    const updatedPlaylist = get().playlists.find((p) => String(p.id) === String(playlistId))
    if (updatedPlaylist) usePlayerStore.getState().syncQueueTracks(updatedPlaylist.tracks)
    await fetch(getApiUrl(`/library/playlists/${playlistId}/tracks`), {
      method: 'POST',
      headers,
      body: JSON.stringify(toAPITrack(track)),
    }).catch(console.error)
  },

  removeFromPlaylist: async (playlistId, trackId) => {
    const headers = useAuthStore.getState().getHeaders()
    const resolvedYtId = String(trackId || '')
    set((s) => ({
      playlists: s.playlists.map((p) =>
        String(p.id) === String(playlistId)
          ? { ...p, tracks: p.tracks.filter((t) => String(t.id) !== resolvedYtId && String(t.trackId || '') !== resolvedYtId) }
          : p
      ),
    }))
    const res = await fetch(getApiUrl(`/library/playlists/${playlistId}/tracks/${encodeURIComponent(resolvedYtId)}`), {
      method: 'DELETE',
      headers,
    })
    if (!res.ok) throw new Error('No se pudo eliminar la canción de la playlist')
  },

  deletePlaylist: async (playlistId) => {
    const headers = useAuthStore.getState().getHeaders()
    set((s) => ({ playlists: s.playlists.filter((p) => p.id !== playlistId) }))
    await fetch(getApiUrl(`/library/playlists/${playlistId}`), { method: 'DELETE', headers }).catch(console.error)
  },

  reorderLikedSongs: async (trackIds) => {
    const headers = useAuthStore.getState().getHeaders()
    set((s) => {
      const rank = new Map(trackIds.map((id, index) => [String(id), index]))
      const sorted = [...s.likedSongs].sort((a, b) => {
        const ra = trackOrderRank(rank, a)
        const rb = trackOrderRank(rank, b)
        return ra - rb
      })
      return { likedSongs: sorted }
    })
    const res = await fetch(getApiUrl('/library/likes/reorder'), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ trackIds }),
    })
    if (!res.ok) throw new Error(await getResponseError(res, 'No se pudo guardar el orden de favoritos'))
  },

  reorderPlaylistTracks: async (playlistId, trackIds) => {
    const headers = useAuthStore.getState().getHeaders()
    set((s) => ({
      playlists: s.playlists.map((playlist) => {
        if (String(playlist.id) !== String(playlistId)) return playlist
        const rank = new Map(trackIds.map((id, index) => [String(id), index]))
        const sorted = [...playlist.tracks].sort((a, b) => {
          const ra = trackOrderRank(rank, a)
          const rb = trackOrderRank(rank, b)
          return ra - rb
        })
        return { ...playlist, tracks: sorted }
      }),
    }))
    const res = await fetch(getApiUrl(`/library/playlists/${playlistId}/reorder`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ trackIds }),
    })
    if (!res.ok) throw new Error(await getResponseError(res, 'No se pudo guardar el orden de la playlist'))
  },

  sharePlaylist: async (playlistId, toUserId, authCode) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/playlists/${playlistId}/share`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ toUserId, authCode }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'No se pudo compartir')
    return data
  },

  shareUploadedPlaylist: async (uploadedPlaylistId, toUserId) => {
    const headers = useAuthStore.getState().getHeaders()
    await fetch(getApiUrl(`/library/uploaded-playlists/${uploadedPlaylistId}/share`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ toUserId }),
    })
  },

  deleteUploadedPlaylist: async (uploadedPlaylistId) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/uploaded-playlists/${uploadedPlaylistId}`), {
      method: 'DELETE',
      headers,
    })
    if (!res.ok) throw new Error('No se pudo eliminar la playlist subida')
    set((s) => ({
      uploadedPlaylists: s.uploadedPlaylists.filter((p) => p.id !== uploadedPlaylistId),
    }))
  },

  deleteUploadedTrack: async (uploadedPlaylistId, trackId) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/uploaded-playlists/${uploadedPlaylistId}/tracks/${trackId}`), {
      method: 'DELETE',
      headers,
    })
    if (!res.ok) throw new Error('No se pudo eliminar la cancion')
    set((s) => ({
      uploadedPlaylists: s.uploadedPlaylists.map((p) =>
        String(p.id) === String(uploadedPlaylistId)
          ? { ...p, tracks: p.tracks.filter((t) => String(t.trackId || t.id) !== String(trackId) && String(t.id) !== String(trackId)) }
          : p
      ),
    }))
  },

  reorderUploadedTracks: async (uploadedPlaylistId, trackIds) => {
    const headers = useAuthStore.getState().getHeaders()
    set((s) => ({
      uploadedPlaylists: s.uploadedPlaylists.map((playlist) => {
        if (String(playlist.id) !== String(uploadedPlaylistId)) return playlist
        const rank = new Map(trackIds.map((id, index) => [String(id), index]))
        const sorted = [...playlist.tracks].sort((a, b) => {
          const ra = trackOrderRank(rank, a)
          const rb = trackOrderRank(rank, b)
          return ra - rb
        })
        return { ...playlist, tracks: sorted }
      }),
    }))
    const res = await fetch(getApiUrl(`/library/uploaded-playlists/${uploadedPlaylistId}/reorder`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ trackIds }),
    })
    if (!res.ok) throw new Error(await getResponseError(res, 'No se pudo guardar el orden de la playlist subida'))
  },

  appendTracksToUploadedPlaylist: async (uploadedPlaylistId, files, onProgress) => {
    if (!files.length) return
    const formData = new FormData()
    const durationMap = await buildDurationMapByFileName(files)
    if (Object.keys(durationMap).length) formData.append('durationsJson', JSON.stringify(durationMap))
    files.forEach((file) => formData.append('files', file))
    const token = useAuthStore.getState().token
    const data = await uploadWithProgress(
      getApiUrl(`/library/uploaded-playlists/${uploadedPlaylistId}/tracks`),
      formData,
      token,
      onProgress
    )

    const newTracks = data.tracks || []
    set((s) => ({
      uploadedPlaylists: s.uploadedPlaylists.map((p) =>
        String(p.id) === String(uploadedPlaylistId) ? { ...p, tracks: [...p.tracks, ...newTracks] } : p
      ),
    }))
  },

  createUploadDraft: (name, files = []) => {
    set((s) => ({
      uploadDrafts: [
        { id: `draft_${Date.now()}_${Math.random().toString(36).slice(2)}`, name, files, createdAt: Date.now() },
        ...s.uploadDrafts,
      ],
    }))
  },

  appendFilesToUploadDraft: (id, files) => {
    if (!files.length) return
    set((s) => ({
      uploadDrafts: s.uploadDrafts.map((draft) => {
        if (draft.id !== id) return draft
        const keyed = new Map<string, File>()
        ;[...draft.files, ...files].forEach((file) => {
          keyed.set(`${file.name}:${file.size}:${file.lastModified}`, file)
        })
        return { ...draft, files: Array.from(keyed.values()) }
      }),
    }))
  },

  removeFileFromUploadDraft: (id, fileName) => {
    set((s) => ({
      uploadDrafts: s.uploadDrafts.map((draft) => {
        if (draft.id !== id) return draft
        return { ...draft, files: draft.files.filter((file) => file.name !== fileName) }
      }),
    }))
  },

  removeFileAtFromUploadDraft: (id, fileIndex) => {
    set((s) => ({
      uploadDrafts: s.uploadDrafts.map((draft) => {
        if (draft.id !== id) return draft
        if (fileIndex < 0 || fileIndex >= draft.files.length) return draft
        return { ...draft, files: draft.files.filter((_, idx) => idx !== fileIndex) }
      }),
    }))
  },

  deleteUploadDraft: (id) => {
    set((s) => ({ uploadDrafts: s.uploadDrafts.filter((d) => d.id !== id) }))
  },

  syncUploadDraft: async (id, onProgress) => {
    const draft = get().uploadDrafts.find((d) => d.id === id)
    if (!draft) return

    const formData = new FormData()
    formData.append('name', draft.name)
    const durationMap = await buildDurationMapByFileName(draft.files)
    if (Object.keys(durationMap).length) formData.append('durationsJson', JSON.stringify(durationMap))
    draft.files.forEach((file) => formData.append('files', file))

    const token = useAuthStore.getState().token
    const data = await uploadWithProgress(getApiUrl('/library/uploaded-playlists/sync'), formData, token, onProgress)

    set((s) => ({
      uploadDrafts: s.uploadDrafts.filter((d) => d.id !== id),
      uploadedPlaylists: sortPinnedFirst([
        { id: data.id, name: data.name, status: 'SYNCED', isPinned: !!data.isPinned, tracks: data.tracks || [] },
        ...s.uploadedPlaylists,
      ]),
    }))
  },

  clearSessionData: () =>
    set({
      likedSongs: [],
      playlists: [],
      uploadedPlaylists: [],
      uploadDrafts: [],
      djSoldPlaylists: [],
      djAlbums: [],
      djSharedPlaylists: [],
      activePromotions: [],
      myPromotions: [],
      promotionSales: [],
      users: [],
      notifications: [],
      sharedPlaylists: [],
      loading: false,
    }),
    }),
    {
      name: LIBRARY_CACHE_KEY,
      partialize: (state) => ({
        likedSongs: state.likedSongs,
        playlists: state.playlists,
        uploadedPlaylists: state.uploadedPlaylists,
        djSoldPlaylists: state.djSoldPlaylists,
        djAlbums: state.djAlbums,
        djSharedPlaylists: state.djSharedPlaylists,
        activePromotions: state.activePromotions,
        myPromotions: state.myPromotions,
        promotionSales: state.promotionSales,
        sharedPlaylists: state.sharedPlaylists,
      }),
    }
  )
)
