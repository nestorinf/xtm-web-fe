import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useAuthStore } from './authStore'
import { getApiUrl } from '../config'
import { getEffectiveTrackBpm } from '../utils/bpmStore'

export interface Track {
  trackId?: string
  id: string
  title: string
  channel: string
  thumbnail: string
  url: string
  durationRaw?: string
  bpm?: number
  fileName?: string
  order?: number
  clipStartSec?: number
  clipEndSec?: number
  canPlay?: boolean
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
  type: 'PLAYLIST_SHARED' | 'SYSTEM'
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
  isPinned?: boolean
  pinnedAt?: string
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
  djSharedPlaylists: DjSharedPlaylist[]
  users: UserSummary[]
  notifications: NotificationItem[]
  sharedPlaylists: SharedPlaylist[]
  loading: boolean
  isLiked: (id: string) => boolean
  fetchLibrary: () => Promise<void>
  fetchUsers: () => Promise<void>
  fetchNotifications: () => Promise<void>
  markNotificationRead: (id: string) => Promise<void>
  respondShare: (shareId: string, action: 'accept' | 'reject') => Promise<void>
  fetchSharedPlaylists: () => Promise<void>
  setSharedPlaylistPinned: (shareId: string, isPinned: boolean) => Promise<void>
  fetchUploadedPlaylists: () => Promise<void>
  fetchDjSoldPlaylists: () => Promise<void>
  fetchDjSharedPlaylists: () => Promise<void>
  createDjSoldPlaylist: (name: string, files: File[], onProgress?: (percent: number) => void) => Promise<void>
  createEmptyDjSoldPlaylist: (name: string) => Promise<string>
  createDjSoldPlaylistFromLibrary: (
    name: string,
    tracks: Array<Pick<Track, 'title' | 'url' | 'channel' | 'thumbnail' | 'durationRaw' | 'bpm'>>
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
  shareDjSoldPlaylist: (playlistId: string, toUserId: string) => Promise<void>
  approveDjSoldShare: (shareId: string, action: 'approve' | 'reject') => Promise<void>
  setUploadedPlaylistPinned: (uploadedPlaylistId: string, isPinned: boolean) => Promise<void>
  toggleLike: (track: Track) => Promise<void>
  createPlaylist: (name: string, firstTrack?: Track, isPublic?: boolean) => Promise<void>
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

const getTokenHeader = () => {
  const token = useAuthStore.getState().token
  return token ? { Authorization: `Bearer ${token}` } : {}
}

const hasActiveSession = () => {
  const auth = useAuthStore.getState()
  return Boolean(auth.isAuthenticated && auth.token)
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

export const useLibraryStore = create<LibraryState>()(
  persist(
    (set, get) => ({
  likedSongs: [],
  playlists: [],
  uploadedPlaylists: [],
  uploadDrafts: [],
  djSoldPlaylists: [],
  djSharedPlaylists: [],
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
        likedSongs: likesData.data || [],
        playlists: sortPinnedFirst(plData.data || []),
        uploadedPlaylists: sortPinnedFirst(uploadedData.data || []),
      })
      if (useAuthStore.getState().hasScope('dj_sale:read')) {
        await Promise.all([get().fetchDjSoldPlaylists(), get().fetchDjSharedPlaylists()])
      }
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

  fetchNotifications: async () => {
    if (isOfflineMode()) return
    if (!hasActiveSession()) return
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetchWithTimeout(getApiUrl('/library/notifications'), { headers })
    const data = await res.json()
    if (res.ok) set({ notifications: data.data || [] })
  },

  markNotificationRead: async (id) => {
    if (!hasActiveSession()) return
    const headers = useAuthStore.getState().getHeaders()
    await fetch(getApiUrl(`/library/notifications/${id}/read`), { method: 'POST', headers })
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
    await get().fetchNotifications()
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
    if (isPinned) {
      const currentlyPinned = get().sharedPlaylists.filter((p) => p.isPinned && p.id !== shareId)
      await Promise.all(
        currentlyPinned.map((p) =>
          fetch(getApiUrl(`/library/shared/playlists/${p.id}/pin`), {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ isPinned: false }),
          }).catch(() => null)
        )
      )
    }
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
            : isPinned
              ? { ...p, isPinned: false, pinnedAt: undefined }
              : p
        )
      ),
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
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetchWithTimeout(getApiUrl('/library/dj-sold/playlists'), { headers })
    const data = await res.json().catch(() => ({}))
    if (res.ok) set({ djSoldPlaylists: sortPinnedFirst(data.data || []) })
  },

  fetchDjSharedPlaylists: async () => {
    if (isOfflineMode()) return
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetchWithTimeout(getApiUrl('/library/dj-sold/shared'), { headers })
    const data = await res.json().catch(() => ({}))
    if (res.ok) set({ djSharedPlaylists: data.data || [] })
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

  createEmptyDjSoldPlaylist: async (name) => {
    const headers = useAuthStore.getState().getHeaders()
    let res = await fetch(getApiUrl('/library/dj-sold/playlists'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ name }),
    })
    if (res.status === 404) {
      // Fallback for environments still running old backend without POST /dj-sold/playlists
      res = await fetch(getApiUrl('/library/dj-sold/playlists/from-library'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ name, tracks: [] }),
      })
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'No se pudo crear pista vendida')
    set((s) => ({
      djSoldPlaylists: sortPinnedFirst([{ id: data.id, name: data.name, tracks: data.tracks || [] }, ...s.djSoldPlaylists]),
    }))
    return data.id as string
  },

  createDjSoldPlaylistFromLibrary: async (name, tracks) => {
    if (!tracks.length) return
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl('/library/dj-sold/playlists/from-library'), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name,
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
      djSoldPlaylists: s.djSoldPlaylists.map((p) => (p.id === playlistId ? { ...p, tracks: [...p.tracks, ...tracks] } : p)),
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
        playlist.id === playlistId
          ? { ...playlist, tracks: playlist.tracks.filter((track) => (track.trackId || track.id) !== trackId) }
          : playlist
      ),
    }))
  },

  shareDjSoldPlaylist: async (playlistId, toUserId) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/share`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ toUserId }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'No se pudo compartir pista de DJ')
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
    if (isPinned) {
      const currentlyPinned = get().uploadedPlaylists.filter((p) => p.isPinned && p.id !== uploadedPlaylistId)
      await Promise.all(
        currentlyPinned.map((p) =>
          fetch(getApiUrl(`/library/uploaded-playlists/${p.id}/pin`), {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ isPinned: false }),
          }).catch(() => null)
        )
      )
    }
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
            : isPinned
              ? { ...p, isPinned: false, pinnedAt: undefined }
              : p
        )
      ),
    }))
  },

  toggleLike: async (track) => {
    if (!hasActiveSession()) return
    const headers = useAuthStore.getState().getHeaders()
    const liked = get().isLiked(track.id)
    if (liked) {
      set((s) => ({ likedSongs: s.likedSongs.filter((t) => t.id !== track.id) }))
      await fetch(getApiUrl(`/library/likes/${track.id}`), { method: 'DELETE', headers }).catch((e) => {
        set((s) => ({ likedSongs: [track, ...s.likedSongs.filter((t) => t.id !== track.id)] }))
        console.error(e)
      })
    } else {
      set((s) => ({ likedSongs: [track, ...s.likedSongs.filter((t) => t.id !== track.id)] }))
      const res = await fetch(getApiUrl('/library/likes'), {
        method: 'POST',
        headers,
        body: JSON.stringify(toAPITrack(track)),
      }).catch((e) => {
        console.error(e)
        return null
      })
      if (!res?.ok) {
        set((s) => ({ likedSongs: s.likedSongs.filter((t) => t.id !== track.id) }))
      }
    }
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
      set((s) => ({
        playlists: sortPinnedFirst([
          { id: data.id, name: data.name, isPublic: !!data.isPublic, isPinned: !!data.isPinned, tracks: firstTrack ? [firstTrack] : [] },
          ...s.playlists,
        ]),
      }))
    }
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
    if (isPinned) {
      const currentlyPinned = get().playlists.filter((p) => p.isPinned && p.id !== playlistId)
      await Promise.all(
        currentlyPinned.map((p) =>
          fetch(getApiUrl(`/library/playlists/${p.id}/pin`), {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ isPinned: false }),
          }).catch(() => null)
        )
      )
    }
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
            : isPinned
              ? { ...p, isPinned: false, pinnedAt: undefined }
              : p
        )
      ),
    }))
  },

  addToPlaylist: async (playlistId, track) => {
    const headers = useAuthStore.getState().getHeaders()
    set((s) => ({
      playlists: s.playlists.map((p) =>
        p.id === playlistId && !p.tracks.some((t) => t.id === track.id)
          ? { ...p, tracks: [...p.tracks, track] }
          : p
      ),
    }))
    await fetch(getApiUrl(`/library/playlists/${playlistId}/tracks`), {
      method: 'POST',
      headers,
      body: JSON.stringify(toAPITrack(track)),
    }).catch(console.error)
  },

  removeFromPlaylist: async (playlistId, trackId) => {
    const headers = useAuthStore.getState().getHeaders()
    set((s) => ({
      playlists: s.playlists.map((p) =>
        p.id === playlistId
          ? { ...p, tracks: p.tracks.filter((t) => t.id !== trackId) }
          : p
      ),
    }))
    await fetch(getApiUrl(`/library/playlists/${playlistId}/tracks/${trackId}`), {
      method: 'DELETE',
      headers,
    }).catch(console.error)
  },

  deletePlaylist: async (playlistId) => {
    const headers = useAuthStore.getState().getHeaders()
    set((s) => ({ playlists: s.playlists.filter((p) => p.id !== playlistId) }))
    await fetch(getApiUrl(`/library/playlists/${playlistId}`), { method: 'DELETE', headers }).catch(console.error)
  },

  reorderLikedSongs: async (trackIds) => {
    const headers = useAuthStore.getState().getHeaders()
    set((s) => {
      const rank = new Map(trackIds.map((id, index) => [id, index]))
      const sorted = [...s.likedSongs].sort((a, b) => {
        const ra = rank.has(a.id) ? rank.get(a.id)! : Number.MAX_SAFE_INTEGER
        const rb = rank.has(b.id) ? rank.get(b.id)! : Number.MAX_SAFE_INTEGER
        return ra - rb
      })
      return { likedSongs: sorted }
    })
    await fetch(getApiUrl('/library/likes/reorder'), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ trackIds }),
    }).catch(console.error)
  },

  reorderPlaylistTracks: async (playlistId, trackIds) => {
    const headers = useAuthStore.getState().getHeaders()
    set((s) => ({
      playlists: s.playlists.map((playlist) => {
        if (playlist.id !== playlistId) return playlist
        const rank = new Map(trackIds.map((id, index) => [id, index]))
        const sorted = [...playlist.tracks].sort((a, b) => {
          const ra = rank.has(a.id) ? rank.get(a.id)! : Number.MAX_SAFE_INTEGER
          const rb = rank.has(b.id) ? rank.get(b.id)! : Number.MAX_SAFE_INTEGER
          return ra - rb
        })
        return { ...playlist, tracks: sorted }
      }),
    }))
    await fetch(getApiUrl(`/library/playlists/${playlistId}/reorder`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ trackIds }),
    }).catch(console.error)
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
        p.id === uploadedPlaylistId
          ? { ...p, tracks: p.tracks.filter((t) => t.trackId !== trackId) }
          : p
      ),
    }))
  },

  reorderUploadedTracks: async (uploadedPlaylistId, trackIds) => {
    const headers = useAuthStore.getState().getHeaders()
    set((s) => ({
      uploadedPlaylists: s.uploadedPlaylists.map((playlist) => {
        if (playlist.id !== uploadedPlaylistId) return playlist
        const rank = new Map(trackIds.map((id, index) => [id, index]))
        const sorted = [...playlist.tracks].sort((a, b) => {
          const aKey = a.trackId || a.id
          const bKey = b.trackId || b.id
          const ra = rank.has(aKey) ? rank.get(aKey)! : Number.MAX_SAFE_INTEGER
          const rb = rank.has(bKey) ? rank.get(bKey)! : Number.MAX_SAFE_INTEGER
          return ra - rb
        })
        return { ...playlist, tracks: sorted }
      }),
    }))
    await fetch(getApiUrl(`/library/uploaded-playlists/${uploadedPlaylistId}/reorder`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ trackIds }),
    }).catch(console.error)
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
        p.id === uploadedPlaylistId ? { ...p, tracks: [...p.tracks, ...newTracks] } : p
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
      djSharedPlaylists: [],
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
        djSharedPlaylists: state.djSharedPlaylists,
        sharedPlaylists: state.sharedPlaylists,
      }),
    }
  )
)
