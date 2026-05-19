import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLibraryStore } from '../stores/libraryStore'
import { audioA, audioB, usePlayerStore } from '../stores/playerStore'
import { useLocalStore } from '../stores/localStore'
import { useAuthStore } from '../stores/authStore'
import { useLocation, useNavigate } from 'react-router-dom'
import type { DjSoldShareItem, Track } from '../stores/libraryStore'
import { downloadManyTracksOffline, downloadTrackOffline } from '../utils/download'
import { cacheTracksInBackground, fetchTrackObjectUrlForPlayback, isTrackCached } from '../audioCache'
import { getApiUrl } from '../config'
import { getEffectiveTrackBpm, setStoredTrackBpm } from '../utils/bpmStore'
import { formatTrackMeta, getTrackBpmValue } from '../utils/trackMeta'
import BpmEditorSheet from '../components/BpmEditorSheet'
import { DndContext, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core'
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)
const MIX_KEYS = ['1A', '2A', '3A', '4A', '5A', '6A', '7A', '8A', '1B', '2B', '3B', '4B']
const DEFAULT_BPM = 120
const MIN_CLIP_SEC = 5
const MIX_FOLDER_ORDER_STORAGE_KEY = 'xtreme_library_mix_folder_order_v1'
const SAVED_MIXES_CACHE_KEY = 'xtreme_saved_mixes_cache_v1'

function SortableRow({
  id,
  children,
}: {
  id: string
  children: (args: {
    attributes: Record<string, any>
    listeners: Record<string, any> | undefined
  }) => React.ReactNode
}) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  }
  return (
    <div ref={setNodeRef} style={style}>
      {children({ attributes, listeners })}
    </div>
  )
}

type ShareTarget =
  | { type: 'playlist'; id: string; name: string; ownerUserId?: string }
  | { type: 'uploaded'; id: string; name: string; ownerUserId?: string }
  | { type: 'dj_sold'; id: string; name: string; ownerUserId?: string }
  | { type: 'mix'; id: string; name: string; ownerUserId?: string }
  | null

type SavedMixTrack = {
  id: string
  ytId: string
  title: string
  channel: string
  thumbnail?: string
  url: string
  durationRaw?: string
  clipStartSec?: number | null
  clipEndSec?: number | null
  bpm: number
  keyring: string
}

type SavedMix = {
  id: string
  name: string
  isClipMix?: boolean
  clipSourceMixId?: number | null
  clipCrossfadeSec?: number
  updatedAt?: string
  renderStatus?: 'NONE' | 'PROCESSING' | 'READY' | 'FAILED'
  renderedTrackUrl?: string | null
  renderedDurationRaw?: string | null
  isPinned?: boolean
  pinnedAt?: string
  tracks: SavedMixTrack[]
}

function LongPressPinRow({
  isPinned,
  onPin,
  children,
}: {
  isPinned?: boolean
  onPin: (isPinned: boolean) => void | Promise<void>
  children: React.ReactNode
}) {
  const pressTimerRef = useRef<number | null>(null)
  const [showPinAction, setShowPinAction] = useState(false)

  const clearPressTimer = () => {
    if (pressTimerRef.current) {
      window.clearTimeout(pressTimerRef.current)
      pressTimerRef.current = null
    }
  }

  const startPressTimer = () => {
    clearPressTimer()
    pressTimerRef.current = window.setTimeout(() => {
      setShowPinAction(true)
    }, 900)
  }

  useEffect(() => {
    if (!showPinAction) return
    const id = window.setTimeout(() => setShowPinAction(false), 3500)
    return () => window.clearTimeout(id)
  }, [showPinAction])

  useEffect(() => () => clearPressTimer(), [])

  return (
    <div
      className="relative rounded-xl select-none"
      onTouchStart={startPressTimer}
      onTouchEnd={clearPressTimer}
      onTouchMove={clearPressTimer}
      onMouseDown={startPressTimer}
      onMouseUp={clearPressTimer}
      onMouseLeave={clearPressTimer}
      onContextMenu={(e) => e.preventDefault()}
      style={{ WebkitTouchCallout: 'none', WebkitUserSelect: 'none', userSelect: 'none' }}
    >
      <div>
        <div
          className={
            isPinned
              ? 'rounded-xl mt-1 mb-2 border shadow-[0_2px_10px_rgba(164,212,108,0.14)]'
              : ''
          }
          style={
            isPinned
              ? ({
                borderColor: 'rgb(164 212 108 / var(--tw-bg-opacity, 1))',
                '--tw-bg-opacity': '0.45',
              } as React.CSSProperties)
              : undefined
          }
        >
          {children}
        </div>
      </div>
      {showPinAction && (
        <button
          onClick={(e) => {
            e.stopPropagation()
            void onPin(!isPinned)
            setShowPinAction(false)
          }}
          className="absolute top-1/2 -translate-y-1/2 right-2 z-20 px-3 py-1.5 rounded-full bg-[#1b1d22]/70 border border-white/15 text-white text-xs font-bold flex items-center gap-1 shadow-[0_4px_14px_rgba(0,0,0,0.25)] backdrop-blur-[2px]"
        >
          <Icon name="push_pin" className="text-sm text-white" />
          <span>{isPinned ? 'Desfijar' : 'Fijar'}</span>
        </button>
      )}
    </div>
  )
}

function ActionsDropdown({
  open,
  onToggle,
  children,
}: {
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null)

  useEffect(() => {
    if (!open) return
    const updatePos = () => {
      const trigger = triggerRef.current
      if (!trigger) return
      const rect = trigger.getBoundingClientRect()
      const menuWidth = 220
      const left = Math.min(window.innerWidth - menuWidth - 8, Math.max(8, rect.right - menuWidth))
      const top = Math.max(8, rect.top - 10)
      setMenuPos({ top, left })
    }
    updatePos()
    window.addEventListener('resize', updatePos)
    window.addEventListener('scroll', updatePos, true)
    return () => {
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', updatePos, true)
    }
  }, [open])

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        onClick={(e) => {
          e.stopPropagation()
          onToggle()
        }}
        className="w-10 h-10 rounded-full theme-soft theme-pressable text-white flex items-center justify-center border border-white/10 transition-all active:scale-95 shadow-[0_4px_14px_rgba(0,0,0,0.28)]"
        title="Más acciones"
      >
        <Icon name="more_vert" className="text-[20px]" />
      </button>
      {open && menuPos && createPortal(
        <div
          className="fixed theme-dropdown-layer min-w-[196px] max-w-[220px] max-h-[44vh] overflow-y-auto no-scrollbar rounded-2xl theme-modal-panel p-1.5"
          style={{ top: menuPos.top, left: menuPos.left, transform: 'translateY(-100%)' }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex flex-col gap-1 [&>button]:min-h-[42px] [&>button]:px-3.5 [&>button]:rounded-xl [&>button]:text-[13px] [&>button]:font-semibold [&>button]:transition-colors">{children}</div>
        </div>,
        document.body
      )}
    </div>
  )
}

type CollectionView = {
  id: string
  kind: 'liked' | 'playlist' | 'uploaded' | 'mix' | 'shared' | 'draft'
  isClipMix?: boolean
  sourceId?: string
  title: string
  subtitle: string
  groups: Array<{
    id: string
    name: string
    tracks: Track[]
  }>
}

const normalizeCollectionView = (view: CollectionView): CollectionView => ({
  ...view,
  id: String(view.id || ''),
  sourceId: view.sourceId != null ? String(view.sourceId) : undefined,
  title: view.title || 'Coleccion',
  subtitle: view.subtitle || '',
  groups: Array.isArray(view.groups)
    ? view.groups.map((group) => ({
      ...group,
      id: String(group.id || ''),
      name: group.name || 'Canciones',
      tracks: Array.isArray(group.tracks) ? group.tracks : [],
    }))
    : [],
})

export default function Library() {
  const location = useLocation()
  const navigate = useNavigate()
  const play = usePlayerStore((s) => s.play)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const isPlayerExpanded = usePlayerStore((s) => s.isExpanded)
  const updateCurrentClipBounds = usePlayerStore((s) => s.updateCurrentClipBounds)
  const setCrossfadeSec = usePlayerStore((s) => s.setCrossfadeSec)

  const likedSongs = useLibraryStore((s) => s.likedSongs)
  const playlists = useLibraryStore((s) => s.playlists)
  const uploadedPlaylists = useLibraryStore((s) => s.uploadedPlaylists)
  const djSoldPlaylists = useLibraryStore((s) => s.djSoldPlaylists)
  const djSharedPlaylists = useLibraryStore((s) => s.djSharedPlaylists)
  const uploadDrafts = useLibraryStore((s) => s.uploadDrafts)
  const users = useLibraryStore((s) => s.users)
  const sharedPlaylists = useLibraryStore((s) => s.sharedPlaylists)
  const toggleLike = useLibraryStore((s) => s.toggleLike)
  const isLiked = useLibraryStore((s) => s.isLiked)
  const deletePlaylist = useLibraryStore((s) => s.deletePlaylist)
  const removeFromPlaylist = useLibraryStore((s) => s.removeFromPlaylist)
  const reorderLikedSongs = useLibraryStore((s) => s.reorderLikedSongs)
  const reorderPlaylistTracks = useLibraryStore((s) => s.reorderPlaylistTracks)
  const createPlaylist = useLibraryStore((s) => s.createPlaylist)
  const setPlaylistVisibility = useLibraryStore((s) => s.setPlaylistVisibility)
  const setPlaylistPinned = useLibraryStore((s) => s.setPlaylistPinned)
  const createUploadDraft = useLibraryStore((s) => s.createUploadDraft)
  const syncUploadDraft = useLibraryStore((s) => s.syncUploadDraft)
  const deleteUploadDraft = useLibraryStore((s) => s.deleteUploadDraft)
  const sharePlaylist = useLibraryStore((s) => s.sharePlaylist)
  const shareUploadedPlaylist = useLibraryStore((s) => s.shareUploadedPlaylist)
  const deleteUploadedPlaylist = useLibraryStore((s) => s.deleteUploadedPlaylist)
  const deleteUploadedTrack = useLibraryStore((s) => s.deleteUploadedTrack)
  const deleteDjSoldPlaylist = useLibraryStore((s) => s.deleteDjSoldPlaylist)
  const deleteDjSoldTrack = useLibraryStore((s) => s.deleteDjSoldTrack)
  const reorderUploadedTracks = useLibraryStore((s) => s.reorderUploadedTracks)
  const appendTracksToUploadedPlaylist = useLibraryStore((s) => s.appendTracksToUploadedPlaylist)
  const appendTracksToDjSoldPlaylist = useLibraryStore((s) => s.appendTracksToDjSoldPlaylist)
  const appendFilesToUploadDraft = useLibraryStore((s) => s.appendFilesToUploadDraft)
  const removeFileFromUploadDraft = useLibraryStore((s) => s.removeFileFromUploadDraft)
  const removeFileAtFromUploadDraft = useLibraryStore((s) => s.removeFileAtFromUploadDraft)
  const setUploadedPlaylistPinned = useLibraryStore((s) => s.setUploadedPlaylistPinned)
  const setSharedPlaylistPinned = useLibraryStore((s) => s.setSharedPlaylistPinned)
  const fetchUsers = useLibraryStore((s) => s.fetchUsers)
  const fetchSharedPlaylists = useLibraryStore((s) => s.fetchSharedPlaylists)
  const fetchUploadedPlaylists = useLibraryStore((s) => s.fetchUploadedPlaylists)
  const fetchDjSoldPlaylists = useLibraryStore((s) => s.fetchDjSoldPlaylists)
  const fetchDjSharedPlaylists = useLibraryStore((s) => s.fetchDjSharedPlaylists)
  const createEmptyDjSoldPlaylist = useLibraryStore((s) => s.createEmptyDjSoldPlaylist)
  const appendTracksToDjSoldPlaylistFromLibrary = useLibraryStore((s) => s.appendTracksToDjSoldPlaylistFromLibrary)
  const fetchDjSoldPlaylistShares = useLibraryStore((s) => s.fetchDjSoldPlaylistShares)
  const approveDjSoldShare = useLibraryStore((s) => s.approveDjSoldShare)
  const revokeDjSoldShare = useLibraryStore((s) => s.revokeDjSoldShare)
  const shareDjSoldPlaylist = useLibraryStore((s) => s.shareDjSoldPlaylist)

  const [filter, setFilter] = useState<'Todos' | 'Me Gusta' | 'Playlists' | 'Subidas' | 'Mixes' | 'Compartidas' | 'Mis pistas' | 'Pistas de DJ'>('Todos')
  const viewMode = useLocalStore((s) => s.libraryViewMode)
  const setViewMode = useLocalStore((s) => s.setLibraryViewMode)
  const [libraryQuery, setLibraryQuery] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [showUpload, setShowUpload] = useState(false)
  const [uploadTarget, setUploadTarget] = useState<'uploaded' | 'dj_sold'>('uploaded')
  const [showProfileEdit, setShowProfileEdit] = useState(false)
  const [profileUsername, setProfileUsername] = useState((useAuthStore.getState().user?.username || '').toLowerCase())
  const [newName, setNewName] = useState('')
  const [newPlaylistPublic, setNewPlaylistPublic] = useState(false)
  const [uploadName, setUploadName] = useState('')
  const [uploadFiles, setUploadFiles] = useState<File[]>([])
  const [djCreateSource, setDjCreateSource] = useState<'upload' | 'library'>('upload')
  const [djLibrarySource, setDjLibrarySource] = useState<'LIKED' | 'PLAYLIST' | 'UPLOADED'>('LIKED')
  const [selectedSourcePlaylistId, setSelectedSourcePlaylistId] = useState('')
  const [selectedLibraryTrackIds, setSelectedLibraryTrackIds] = useState<string[]>([])
  const [djSharePanel, setDjSharePanel] = useState<{ playlistId: string; playlistName: string } | null>(null)
  const [djSharePanelLoading, setDjSharePanelLoading] = useState(false)
  const [djShareUsers, setDjShareUsers] = useState<DjSoldShareItem[]>([])
  const [toast, setToast] = useState('')
  const [shareTarget, setShareTarget] = useState<ShareTarget>(null)
  const [shareUserQuery, setShareUserQuery] = useState('')
  const appendInputRef = useRef<HTMLInputElement | null>(null)
  const draftAppendInputRef = useRef<HTMLInputElement | null>(null)
  const [appendTarget, setAppendTarget] = useState<{ type: 'uploaded' | 'dj_sold'; id: string } | null>(null)
  const [draftAppendTargetId, setDraftAppendTargetId] = useState<string | null>(null)
  const [appendProgress, setAppendProgress] = useState(0)
  const [uploadingDjSoldPlaylistId, setUploadingDjSoldPlaylistId] = useState<string | null>(null)
  const [syncingDjSoldPlaylistId, setSyncingDjSoldPlaylistId] = useState<string | null>(null)
  const [deletingDjSoldPlaylistId, setDeletingDjSoldPlaylistId] = useState<string | null>(null)
  const hasMiniPlayer = !!currentTrack && !isPlayerExpanded
  const [uploadSubmitting, setUploadSubmitting] = useState(false)
  const [syncProgressByDraftId, setSyncProgressByDraftId] = useState<Record<string, number>>({})
  const [cachedTrackIds, setCachedTrackIds] = useState<Record<string, boolean>>({})
  const [savedMixes, setSavedMixes] = useState<SavedMix[]>(() => {
    try {
      const raw = localStorage.getItem(SAVED_MIXES_CACHE_KEY)
      if (!raw) return []
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  })
  const [activeCollection, setActiveCollection] = useState<CollectionView | null>(null)
  const [collectionQuery, setCollectionQuery] = useState('')
  const [openActionsMenuId, setOpenActionsMenuId] = useState<string | null>(null)
  const [bpmEditor, setBpmEditor] = useState<{ trackId: string; bpm: number } | null>(null)
  const [mixClipOpen, setMixClipOpen] = useState(false)
  const [mixClipCrossfadeSec, setMixClipCrossfadeSec] = useState(10)
  const [mixClipSubmitting, setMixClipSubmitting] = useState(false)
  const [mixClipRendering, setMixClipRendering] = useState(false)
  const [mixClipDrafts, setMixClipDrafts] = useState<Record<string, { selected: boolean; expanded: boolean; startSec: number; endSec: number }>>({})
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } })
  )
  const authUser = useAuthStore((s) => s.user)
  const updateUsername = useAuthStore((s) => s.updateUsername)
  const isAdmin = authUser?.role === 'ADMINISTRADOR'
  const isDj = authUser?.role === 'DJ'
  const canViewDjSold = isDj || isAdmin
  const canViewDjShared = authUser?.role === 'INSTRUCTOR' || isAdmin
  const profileRoleLabel =
    authUser?.role === 'ADMINISTRADOR'
      ? 'Administrador'
      : authUser?.role === 'DJ'
        ? 'DJ'
        : authUser?.role === 'INSTRUCTOR'
          ? 'Instructor'
          : 'Sin rol'

  useEffect(() => {
    if (!openActionsMenuId) return
    const close = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Element | null
      if (target?.closest('.theme-dropdown-layer')) return
      setOpenActionsMenuId(null)
    }
    window.addEventListener('click', close)
    window.addEventListener('touchstart', close, { passive: true })
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('touchstart', close)
    }
  }, [openActionsMenuId])

  useEffect(() => {
    if (!isPlayerExpanded) return
    setOpenActionsMenuId(null)
  }, [isPlayerExpanded])

  useEffect(() => {
    if (shareTarget) return
    setShareUserQuery('')
  }, [shareTarget])

  const parseDurationSec = (raw?: string) => {
    const value = String(raw || '').trim()
    if (!value) return 0
    const parts = value.split(':').map((p) => Number(p))
    if (parts.some((p) => Number.isNaN(p))) return 0
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
    if (parts.length === 2) return parts[0] * 60 + parts[1]
    return parts[0] || 0
  }

  const seekActiveClipPreviewBoundary = (previewTrackId: string, sec: number) => {
    if (currentTrack?.id !== previewTrackId) return
    const state = usePlayerStore.getState()
    const activeAudio = state.activeEngine === 'A' ? audioA : audioB
    if (!activeAudio?.src) return
    activeAudio.currentTime = Math.max(0, Number(sec || 0))
  }

  const formatSec = (total: number) => {
    const clamped = Math.max(0, Math.floor(total))
    const m = Math.floor(clamped / 60)
    const s = clamped % 60
    return `${m}:${String(s).padStart(2, '0')}`
  }

  const sortPinnedMixes = (mixes: SavedMix[]) =>
    [...mixes].sort((a, b) => {
      const pinCmp = Number(!!b.isPinned) - Number(!!a.isPinned)
      if (pinCmp !== 0) return pinCmp
      const aTime = a.pinnedAt ? new Date(a.pinnedAt).getTime() : 0
      const bTime = b.pinnedAt ? new Date(b.pinnedAt).getTime() : 0
      return bTime - aTime
    })

  const applySavedMixOrder = (mixes: SavedMix[]) => {
    const sorted = sortPinnedMixes(mixes)
    try {
      const raw = localStorage.getItem(MIX_FOLDER_ORDER_STORAGE_KEY)
      if (!raw) return sorted
      const preferredIds: string[] = JSON.parse(raw)
      if (!Array.isArray(preferredIds) || preferredIds.length === 0) return sorted
      const rank = new Map<string, number>()
      preferredIds.forEach((id, idx) => rank.set(id, idx))
      return [...sorted].sort((a, b) => {
        const aRank = rank.has(a.id) ? rank.get(a.id)! : Number.MAX_SAFE_INTEGER
        const bRank = rank.has(b.id) ? rank.get(b.id)! : Number.MAX_SAFE_INTEGER
        if (aRank !== bRank) return aRank - bRank
        return 0
      })
    } catch {
      return sorted
    }
  }

  const persistMixOrder = (mixes: SavedMix[]) => {
    try {
      localStorage.setItem(MIX_FOLDER_ORDER_STORAGE_KEY, JSON.stringify(mixes.map((mix) => mix.id)))
    } catch { }
  }

  useEffect(() => {
    fetchUsers()
    fetchSharedPlaylists()
    fetchUploadedPlaylists()
    if (canViewDjSold) fetchDjSoldPlaylists()
    if (canViewDjShared) fetchDjSharedPlaylists()
  }, [fetchUsers, fetchSharedPlaylists, fetchUploadedPlaylists, fetchDjSoldPlaylists, fetchDjSharedPlaylists, canViewDjSold, canViewDjShared])

  useEffect(() => {
    try {
      localStorage.setItem(SAVED_MIXES_CACHE_KEY, JSON.stringify(savedMixes))
    } catch { }
  }, [savedMixes])

  useEffect(() => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return
    let mounted = true
      ; (async () => {
        try {
          const headers = useAuthStore.getState().getHeaders()
          const res = await fetch(getApiUrl('/mixer'), { headers })
          const data = await res.json()
          if (mounted && res.ok) setSavedMixes(applySavedMixOrder(data.data || []))
        } catch (error) {
          console.error('fetch saved mixes error', error)
        }
      })()
    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    const uploadedTracks = uploadedPlaylists.flatMap((p) => p.tracks)
    const playlistTracks = playlists.flatMap((p) => p.tracks)
    const sharedTracks = sharedPlaylists.flatMap((p) => p.tracks)
    const djSoldTracks = djSoldPlaylists.flatMap((p) => p.tracks)
    const djSharedTracks = djSharedPlaylists.flatMap((p) => p.tracks)
    const mixTracks = savedMixes.flatMap((mix) => getTracksForMixPlayback(mix))
    void cacheTracksInBackground(
      [...likedSongs, ...playlistTracks, ...uploadedTracks, ...sharedTracks, ...djSoldTracks, ...djSharedTracks, ...mixTracks],
      60
    )
  }, [likedSongs, playlists, uploadedPlaylists, sharedPlaylists, djSoldPlaylists, djSharedPlaylists, savedMixes])

  useEffect(() => {
    const allTracks = [
      ...likedSongs,
      ...playlists.flatMap((p) => p.tracks),
      ...uploadedPlaylists.flatMap((p) => p.tracks),
      ...sharedPlaylists.flatMap((p) => p.tracks),
      ...djSoldPlaylists.flatMap((p) => p.tracks),
      ...djSharedPlaylists.flatMap((p) => p.tracks),
      ...savedMixes.flatMap((mix) => getTracksForMixPlayback(mix)),
    ]
    const unique = new Map<string, Track>()
    allTracks.forEach((track) => {
      if (!unique.has(track.id)) unique.set(track.id, track)
    })

    let mounted = true
      ; (async () => {
        const next: Record<string, boolean> = {}
        for (const track of unique.values()) {
          // eslint-disable-next-line no-await-in-loop
          next[track.id] = await isTrackCached(track)
        }
        if (mounted) setCachedTrackIds((prev) => ({ ...prev, ...next }))
      })()

    return () => {
      mounted = false
    }
  }, [likedSongs, playlists, uploadedPlaylists, sharedPlaylists, djSoldPlaylists, djSharedPlaylists, savedMixes])

  const ensureTrackCached = async (track: Track) => {
    if (cachedTrackIds[track.id]) {
      showToast('Ya esta disponible offline')
      return
    }
    await downloadTrackOffline(track)
    const ok = await isTrackCached(track)
    if (!ok) throw new Error('Cache validation failed')
    setCachedTrackIds((prev) => ({ ...prev, [track.id]: true }))
    showToast('Disponible offline')
  }

  const ensureCollectionCached = async (label: string, tracks: Track[]) => {
    if (!tracks.length) return
    const pending = tracks.filter((track) => !cachedTrackIds[track.id])
    if (!pending.length) {
      showToast(`${label} ya disponible offline`)
      return
    }
    await downloadManyTracksOffline(pending)
    const updates: Record<string, boolean> = {}
    for (const track of pending) {
      // eslint-disable-next-line no-await-in-loop
      updates[track.id] = await isTrackCached(track)
    }
    setCachedTrackIds((prev) => ({ ...prev, ...updates }))
    const completed = pending.every((track) => updates[track.id])
    showToast(completed ? `${label} disponible offline` : `Algunas canciones de ${label} no se descargaron`)
  }

  const sortedUsers = useMemo(
    () => users.slice().sort((a, b) => `${a.name} ${a.lastName}`.localeCompare(`${b.name} ${b.lastName}`)),
    [users]
  )
  const filteredShareUsers = useMemo(() => {
    const q = shareUserQuery.trim().toLowerCase()
    if (!q) return []
    return sortedUsers.filter((u) => {
      if (shareTarget?.ownerUserId && u.id === shareTarget.ownerUserId) return false
      const fullName = `${u.name} ${u.lastName}`.toLowerCase()
      return (
        fullName.includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.username || '').toLowerCase().includes(q)
      )
    })
  }, [shareUserQuery, sortedUsers, shareTarget])

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  const deleteSavedMix = async (mixId: string) => {
    try {
      const token = useAuthStore.getState().token
      const res = await fetch(getApiUrl(`/mixer/${mixId}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!res.ok) throw new Error('No se pudo eliminar mix')
      setSavedMixes((prev) => prev.filter((m) => m.id !== mixId))
      setOpenActionsMenuId(null)
      showToast('Mix eliminado')
    } catch {
      showToast('No se pudo eliminar mix')
    }
  }

  const resolveTrackById = (trackId: string): Track | null => {
    if (!trackId) return null
    const normalized = String(trackId).trim()
    if (!normalized) return null

    const activeTrack = activeCollection?.groups
      .flatMap((group) => group.tracks)
      .find((track) => String(track.id || '').trim() === normalized || String(track.trackId || '').trim() === normalized)
    if (activeTrack) return activeTrack

    const savedMixTracks = savedMixes.flatMap((mix) => getTracksForMixPlayback(mix))
    const allTracks = [
      ...likedSongs,
      ...playlists.flatMap((playlist) => playlist.tracks),
      ...uploadedPlaylists.flatMap((playlist) => playlist.tracks),
      ...sharedPlaylists.flatMap((playlist) => playlist.tracks),
      ...djSoldPlaylists.flatMap((playlist) => playlist.tracks),
      ...djSharedPlaylists.flatMap((playlist) => playlist.tracks),
      ...savedMixTracks,
    ]

    return (
      allTracks.find(
        (track) => String(track.id || '').trim() === normalized || String(track.trackId || '').trim() === normalized
      ) || null
    )
  }

  const openDjSharePanel = async (playlistId: string, playlistName: string) => {
    setDjSharePanel({ playlistId, playlistName })
    setDjSharePanelLoading(true)
    try {
      const shares = await fetchDjSoldPlaylistShares(playlistId)
      setDjShareUsers(shares)
    } catch (error: any) {
      setDjShareUsers([])
      showToast(error?.message || 'No se pudo cargar usuarios compartidos')
    } finally {
      setDjSharePanelLoading(false)
    }
  }

  const handleDjShareApproval = async (shareId: string, action: 'approve' | 'reject') => {
    try {
      await approveDjSoldShare(shareId, action)
      if (!djSharePanel) return
      const shares = await fetchDjSoldPlaylistShares(djSharePanel.playlistId)
      setDjShareUsers(shares)
      await fetchDjSharedPlaylists()
      showToast(action === 'approve' ? 'Acceso aprobado' : 'Pista rechazada para ese usuario')
    } catch (error: any) {
      showToast(error?.message || 'No se pudo actualizar aprobación')
    }
  }

  const handleDjShareRevoke = async (shareId: string) => {
    try {
      await revokeDjSoldShare(shareId)
      if (!djSharePanel) return
      const shares = await fetchDjSoldPlaylistShares(djSharePanel.playlistId)
      setDjShareUsers(shares)
      await fetchDjSharedPlaylists()
      showToast('Acceso retirado')
    } catch (error: any) {
      showToast(error?.message || 'No se pudo retirar acceso')
    }
  }

  const syncDjSoldLibrary = async (playlistId?: string) => {
    try {
      if (playlistId) setSyncingDjSoldPlaylistId(playlistId)
      await fetchDjSoldPlaylists()
      showToast('Mis pistas sincronizadas')
    } catch {
      showToast('No se pudo sincronizar mis pistas')
    } finally {
      if (playlistId) setSyncingDjSoldPlaylistId(null)
    }
  }

  const addToMixer = (song: Track) => {
    const bpm = getEffectiveTrackBpm(song, DEFAULT_BPM)
    useLocalStore.getState().setMixerQueue((prev) => {
      if (prev.some((p) => p.id === song.id)) return prev
      return [
        ...prev,
        {
          ...song,
          bpm,
          key: MIX_KEYS[Math.floor(Math.random() * MIX_KEYS.length)],
        },
      ]
    })
    showToast('Enviada al DJ Mix')
  }

  const sendToDjMix = (trackId: string) => {
    const track = resolveTrackById(trackId)
    if (!track) {
      showToast('No se pudo enviar al DJ Mix')
      return
    }
    addToMixer(track)
  }

  const addAlbumToMixer = (playlistName: string, tracks: Track[]) => {
    let added = 0
    useLocalStore.getState().setMixerQueue((prev) => {
      const existing = new Set(prev.map((p) => p.id))
      const next = [...prev]
      tracks.forEach((song) => {
        if (existing.has(song.id)) return
        existing.add(song.id)
        added++
        const bpm = getEffectiveTrackBpm(song, DEFAULT_BPM)
        next.push({
          ...song,
          bpm,
          key: MIX_KEYS[Math.floor(Math.random() * MIX_KEYS.length)],
        })
      })
      return next
    })
    showToast(added > 0 ? `DJ Mix: +${added} de ${playlistName}` : 'Esas canciones ya estaban en DJ Mix')
  }

  const isTrackMatchId = (track: Track | null | undefined, trackId: string) =>
    !!track && (track.id === trackId || track.trackId === trackId)

  const showEditBpm = (trackId: string, bpm = DEFAULT_BPM) => {
    if (!trackId) return
    const sourceTrack = resolveTrackById(trackId)
    console.log('hello', sourceTrack)
    const nextBpm = sourceTrack ? getEffectiveTrackBpm(sourceTrack, bpm) : bpm
    setOpenActionsMenuId(null)
    setBpmEditor({ trackId, bpm: nextBpm })
  }

  const updateBpm = (trackId: string, bpm: number) => {
    const sourceTrack = resolveTrackById(trackId)
    if (!sourceTrack) return

    const resolved = setStoredTrackBpm(sourceTrack, bpm)
    setActiveCollection((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        groups: prev.groups.map((group) => ({
          ...group,
          tracks: group.tracks.map((track) =>
            isTrackMatchId(track, trackId) ? { ...track, bpm: resolved } : track
          ),
        })),
      }
    })
    showToast(`BPM actualizado: ${resolved}`)
  }

  const toTrackFromSavedMixTrack = (track: SavedMixTrack): Track => ({
    trackId: track.id,
    id: track.ytId || track.id,
    title: track.title,
    channel: track.channel || '',
    thumbnail: track.thumbnail || '',
    url: track.url,
    durationRaw: track.durationRaw || '',
    clipStartSec: typeof track.clipStartSec === 'number' ? track.clipStartSec : undefined,
    clipEndSec: typeof track.clipEndSec === 'number' ? track.clipEndSec : undefined,
  })

  const toRenderedTrackFromMix = (mix: SavedMix): Track | null => {
    if (!mix.isClipMix || !mix.renderedTrackUrl) return null
    const renderSig = encodeURIComponent(
      [mix.updatedAt || '', mix.renderedDurationRaw || '', String(mix.tracks.length)].join('|')
    )
    return {
      id: `rendered_mix_${mix.id}`,
      trackId: mix.id,
      title: mix.name,
      channel: 'Render bucket',
      thumbnail: mix.tracks[0]?.thumbnail || '',
      url: `${mix.renderedTrackUrl}${mix.renderedTrackUrl.includes('?') ? '&' : '?'}v=${renderSig}`,
      durationRaw: mix.renderedDurationRaw || mix.tracks[0]?.durationRaw || '',
    }
  }

  const getTracksForMixPlayback = (mix: SavedMix): Track[] => {
    const rendered = toRenderedTrackFromMix(mix)
    if (rendered) return [rendered]
    return mix.tracks.map((track) => toTrackFromSavedMixTrack(track))
  }

  const dedupeTracks = (tracks: Track[]) => {
    const map = new Map<string, Track>()
    tracks.forEach((track) => {
      if (!map.has(track.id)) map.set(track.id, track)
    })
    return Array.from(map.values())
  }

  const normalize = (value?: string) => (value || '').toLowerCase().trim()
  const sameId = (a: unknown, b: unknown) => String(a ?? '') === String(b ?? '')
  const collectionMatchesQuery = (name: string, tracks: Track[]) => {
    const q = normalize(libraryQuery)
    if (!q) return true
    if (normalize(name).includes(q)) return true
    return tracks.some((track) => normalize(track.title).includes(q) || normalize(track.channel).includes(q))
  }
  const trackMatchesQuery = (track: Track) => {
    const q = normalize(libraryQuery)
    if (!q) return true
    return normalize(track.title).includes(q) || normalize(track.channel).includes(q)
  }
  const filterTracksByQuery = (tracks: Track[]) => tracks.filter(trackMatchesQuery)
  const selectedSourcePlaylist = useMemo(
    () => playlists.find((playlist) => playlist.id === selectedSourcePlaylistId) || null,
    [playlists, selectedSourcePlaylistId]
  )
  const libraryCandidateTracks = useMemo(() => {
    if (djLibrarySource === 'LIKED') return likedSongs
    if (djLibrarySource === 'UPLOADED') return uploadedPlaylists.flatMap((playlist) => playlist.tracks)
    if (!selectedSourcePlaylist) return []
    return selectedSourcePlaylist.tracks
  }, [djLibrarySource, likedSongs, selectedSourcePlaylist, uploadedPlaylists])
  const allSelectableLibraryTracks = useMemo(
    () =>
      dedupeTracks([
        ...likedSongs,
        ...playlists.flatMap((playlist) => playlist.tracks),
        ...uploadedPlaylists.flatMap((playlist) => playlist.tracks),
      ]),
    [likedSongs, playlists, uploadedPlaylists]
  )
  const toggleLibraryTrackSelection = (trackId: string) => {
    setSelectedLibraryTrackIds((prev) =>
      prev.includes(trackId) ? prev.filter((id) => id !== trackId) : [...prev, trackId]
    )
  }

  const openCollection = (view: CollectionView) => {
    setCollectionQuery('')
    setActiveCollection(normalizeCollectionView(view))
  }

  const goBackFromCollection = () => {
    const state = (location.state || {}) as {
      openLikedCollection?: boolean
      openPlaylistId?: string
      openSharedPlaylistId?: string
      openDjSharedId?: string
      openDjPlaylistId?: string
      openProfileEdit?: boolean
    }
    const cameFromRouteState =
      !!state.openLikedCollection ||
      !!state.openPlaylistId ||
      !!state.openSharedPlaylistId ||
      !!state.openDjSharedId ||
      !!state.openDjPlaylistId

    if (cameFromRouteState && window.history.length > 1) {
      navigate(-1)
      return
    }

    setActiveCollection(null)
    if (filter !== 'Todos') setFilter('Todos')
  }

  const openSavedMixCollection = (mix: SavedMix) => {
    const tracks = getTracksForMixPlayback(mix)
    openCollection({
      id: mix.id,
      kind: 'mix',
      isClipMix: !!mix.isClipMix,
      sourceId: mix.id,
      title: mix.name,
      subtitle: `${tracks.length} canciones`,
      groups: [{ id: mix.id, name: mix.name, tracks }],
    })
  }

  const clearRouteOpenState = () => {
    navigate(location.pathname, { replace: true, state: {} })
  }

  const openProfileEditor = () => {
    // Ensure profile editor behaves as a single global sheet in this view.
    setActiveCollection(null)
    setShareTarget(null)
    setDjSharePanel(null)
    setDjShareUsers([])
    setShowUpload(false)
    setShowCreate(false)
    setMixClipOpen(false)
    setOpenActionsMenuId(null)
    setShowProfileEdit(false)
    requestAnimationFrame(() => setShowProfileEdit(true))
  }

  useEffect(() => {
    const state = (location.state || {}) as {
      openLikedCollection?: boolean
      openPlaylistId?: string
      openSharedPlaylistId?: string
      openDjSharedId?: string
      openDjPlaylistId?: string
      openProfileEdit?: boolean
    }
    if (state.openProfileEdit) {
      setProfileUsername((useAuthStore.getState().user?.username || '').toLowerCase())
      openProfileEditor()
      clearRouteOpenState()
      return
    }
    if (state.openLikedCollection && likedSongs.length) {
      openCollection({
        id: 'liked',
        kind: 'liked',
        title: 'Temas que te gustan',
        subtitle: `${likedSongs.length} canciones`,
        groups: [{ id: 'liked', name: 'Me gusta', tracks: likedSongs }],
      })
      clearRouteOpenState()
      return
    }

    if (state.openPlaylistId) {
      const pl = playlists.find((p) => p.id === state.openPlaylistId)
      if (pl) {
        openCollection({
          id: pl.id,
          kind: 'playlist',
          sourceId: pl.id,
          title: pl.name,
          subtitle: `${pl.tracks.length} canciones`,
          groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
        })
        clearRouteOpenState()
      }
    }

    if (state.openSharedPlaylistId) {
      const shared = sharedPlaylists.find((p) => sameId(p.id, state.openSharedPlaylistId))
      if (shared) {
        openCollection({
          id: shared.id,
          kind: 'shared',
          sourceId: shared.id,
          title: shared.name,
          subtitle: `${shared.tracks.length} canciones · Compartida`,
          groups: [{ id: shared.id, name: shared.name, tracks: shared.tracks || [] }],
        })
        clearRouteOpenState()
        return
      }
    }

    if (state.openDjSharedId || state.openDjPlaylistId) {
      const djShared = djSharedPlaylists.find(
        (p) =>
          sameId(p.id, state.openDjSharedId) ||
          sameId(p.playlistId, state.openDjPlaylistId) ||
          sameId(p.id, state.openDjPlaylistId)
      )
      if (djShared) {
        openCollection({
          id: `dj_shared_${djShared.id}`,
          kind: 'shared',
          sourceId: djShared.id,
          title: djShared.name,
          subtitle: `${djShared.tracks.length} canciones · DJ ${djShared.djUser.username || djShared.djUser.name}`,
          groups: [{ id: djShared.id, name: djShared.name, tracks: djShared.tracks }],
        })
        clearRouteOpenState()
        return
      }
    }
  }, [location.state, likedSongs, playlists, sharedPlaylists, djSharedPlaylists])

  useEffect(() => {
    if (!shareTarget) return
    setShowProfileEdit(false)
  }, [shareTarget])

  useEffect(() => {
    if (!showProfileEdit) return
    // If profile is opened, force-close any other active sheet/modal.
    setShareTarget(null)
    setDjSharePanel(null)
    setDjShareUsers([])
    setShowUpload(false)
    setShowCreate(false)
    setMixClipOpen(false)
    setOpenActionsMenuId(null)
  }, [showProfileEdit])

  const getTrackPersistKey = (collectionKind: CollectionView['kind'], track: Track) => {
    if (collectionKind === 'uploaded' || collectionKind === 'mix') return track.trackId || track.id
    return track.id
  }

  const getTrackDragKey = (collectionKind: CollectionView['kind'], track: Track, index: number) => {
    const persistKey = getTrackPersistKey(collectionKind, track)
    if (collectionKind === 'mix') return `${persistKey}::${index}`
    return persistKey
  }

  const persistCollectionOrder = async (collection: CollectionView, orderedTracks: Track[]) => {
    const ids = orderedTracks.map((track) => getTrackPersistKey(collection.kind, track))
    if (!ids.length) return

    try {
      if (collection.kind === 'liked') {
        await reorderLikedSongs(ids)
      } else if (collection.kind === 'playlist' && collection.sourceId) {
        await reorderPlaylistTracks(collection.sourceId, ids)
      } else if (collection.kind === 'uploaded' && collection.sourceId) {
        await reorderUploadedTracks(collection.sourceId, ids)
      } else if (collection.kind === 'mix' && collection.sourceId) {
        const headers = useAuthStore.getState().getHeaders()
        await fetch(getApiUrl(`/mixer/${collection.sourceId}/reorder`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ trackIds: ids }),
        })
      } else {
        return
      }
      showToast('Orden actualizado')
    } catch {
      showToast('No se pudo guardar el orden')
    }
  }

  const moveTrackInCollection = async (collection: CollectionView, fromKey: string, toKey: string) => {
    if (fromKey === toKey) return
    if (collection.groups.length !== 1) return

    const group = collection.groups[0]
    const fromIndex = group.tracks.findIndex((track, index) => getTrackDragKey(collection.kind, track, index) === fromKey)
    const toIndex = group.tracks.findIndex((track, index) => getTrackDragKey(collection.kind, track, index) === toKey)
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return

    const nextTracks = [...group.tracks]
    const [moved] = nextTracks.splice(fromIndex, 1)
    nextTracks.splice(toIndex, 0, moved)

    const nextCollection: CollectionView = {
      ...collection,
      groups: [{ ...group, tracks: nextTracks }],
    }
    setActiveCollection(nextCollection)
    await persistCollectionOrder(nextCollection, nextTracks)
  }

  const flattenCollectionTracks = (groups: CollectionView['groups']) =>
    dedupeTracks(groups.flatMap((group) => group.tracks))

  const removeTrackFromActiveCollection = async (song: Track) => {
    if (!activeCollection) return
    const sourceId = activeCollection.sourceId
    const removeTrackId = song.trackId || song.id

    try {
      if (activeCollection.kind === 'liked') {
        await toggleLike(song)
      } else if (activeCollection.kind === 'playlist' && sourceId) {
        await removeFromPlaylist(sourceId, song.id)
      } else if (activeCollection.kind === 'uploaded' && sourceId) {
        await handleDeleteUploadedTrack(sourceId, removeTrackId)
      } else if (activeCollection.kind === 'shared' && activeCollection.id.startsWith('dj_sold_') && sourceId) {
        await handleDeleteDjSoldTrack(sourceId, removeTrackId)
      } else if (activeCollection.kind === 'mix' && sourceId) {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/mixer/${sourceId}/track/${removeTrackId}`), {
          method: 'DELETE',
          headers,
        })
        if (!res.ok) throw new Error('No se pudo eliminar la canción del mix')
        setSavedMixes((prev) =>
          prev.map((mix) =>
            mix.id === sourceId
              ? { ...mix, tracks: mix.tracks.filter((track) => (track.trackId || track.id) !== removeTrackId) }
              : mix
          )
        )
      } else if (activeCollection.kind === 'draft' && sourceId) {
        const match = String(song.id || '').match(/^local_[^_]+_(\d+)$/)
        const fileIndex = match ? Number(match[1]) : Number.NaN
        if (Number.isFinite(fileIndex)) {
          removeFileAtFromUploadDraft(sourceId, fileIndex)
        } else {
          const localFileName = song.fileName || song.title
          removeFileFromUploadDraft(sourceId, localFileName)
        }
      } else {
        return
      }

      setActiveCollection((prev) => {
        if (!prev) return prev
        const nextGroups = prev.groups
          .map((group) => ({
            ...group,
            tracks: group.tracks.filter((track) => (track.trackId || track.id) !== removeTrackId),
          }))
          .filter((group) => group.tracks.length > 0)
        return { ...prev, groups: nextGroups }
      })
      showToast('Canción eliminada')
    } catch (error: any) {
      showToast(error?.message || 'No se pudo eliminar la canción')
    }
  }

  const loadSavedMix = (mix: SavedMix, startTrackId?: string) => {
    const renderedTrack = toRenderedTrackFromMix(mix)
    if (renderedTrack) {
      setCrossfadeSec(0)
      play({ ...renderedTrack }, [{ ...renderedTrack }])
      showToast(`Recorte sonando: ${mix.name}`)
      return
    }

    if (!mix.tracks.length) return
    const mixTracks = mix.tracks.map((track) => ({
      ...toTrackFromSavedMixTrack(track),
      bpm: track.bpm || DEFAULT_BPM,
      key: track.keyring || '1A',
    }))
    const targetId = startTrackId || mixTracks[0]?.id
    const trackToPlay = targetId ? mixTracks.find((track) => track.id === targetId) : null
    if (Number.isFinite(mix.clipCrossfadeSec)) {
      setCrossfadeSec(Number(mix.clipCrossfadeSec))
    } else {
      setCrossfadeSec(0)
    }
    if (trackToPlay) {
      play({ ...trackToPlay }, mixTracks)
    }
    showToast(`Mix sonando: ${mix.name}`)
  }

  const createList = () => {
    if (!newName.trim()) return
    createPlaylist(newName.trim(), undefined, newPlaylistPublic)
    setNewName('')
    setNewPlaylistPublic(false)
    setShowCreate(false)
    showToast('Playlist creada')
  }

  const openCreateForCurrentFilter = () => {
    if (filter === 'Me Gusta') {
      showToast('Me Gusta se llena desde Buscar o desde el menu de canciones')
      return
    }
    if (filter === 'Playlists') {
      setShowCreate(true)
      return
    }
    if (filter === 'Mis pistas' && canViewDjSold) {
      setUploadTarget('dj_sold')
      setDjCreateSource('upload')
      setShowUpload(true)
      return
    }
    if (filter === 'Subidas' || filter === 'Mixes' || filter === 'Compartidas' || filter === 'Pistas de DJ') {
      if (filter === 'Pistas de DJ' && authUser?.role === 'INSTRUCTOR') {
        showToast('Como instructor solo puedes ver las pistas que te comparten DJs')
        return
      }
      setUploadTarget('uploaded')
      setShowUpload(true)
      return
    }
    setShowCreate(true)
  }

  const getFilterActionLabel = () => {
    if (filter === 'Playlists') return 'Crear playlist'
    if (filter === 'Mis pistas') return 'Crear pista DJ'
    if (filter === 'Subidas') return 'Subir playlist local'
    if (filter === 'Me Gusta') return 'Subir para Me Gusta'
    if (filter === 'Mixes') return 'Subir para Mix'
    if (filter === 'Compartidas') return 'Subir para compartir'
    if (filter === 'Pistas de DJ') return 'Solo lectura'
    return 'Crear'
  }

  const saveUploadDraft = () => {
    if (uploadSubmitting) return
    if (uploadTarget === 'dj_sold') {
      if (!uploadName.trim()) return showToast('Agrega nombre a la pista')
      void (async () => {
        try {
          setUploadSubmitting(true)
          const selectedTracks = allSelectableLibraryTracks.filter((track) => selectedLibraryTrackIds.includes(track.id))
          const hasLibrarySelection = selectedTracks.length > 0
          const hasUploadedFiles = uploadFiles.length > 0
          if (hasUploadedFiles) {
            const invalid = uploadFiles.find((f) => {
              const n = f.name.toLowerCase()
              return !n.endsWith('.mp3') && !n.endsWith('.mp4')
            })
            if (invalid) return showToast(`Archivo no valido: ${invalid.name}`)
          }

          const playlistId = await createEmptyDjSoldPlaylist(uploadName.trim())

          if (hasUploadedFiles && playlistId) {
            await appendTracksToDjSoldPlaylist(playlistId, uploadFiles)
          }
          if (hasLibrarySelection && playlistId) {
            await appendTracksToDjSoldPlaylistFromLibrary(playlistId, selectedTracks)
          }

          showToast('Pista creada')
          await fetchDjSoldPlaylists()
        } catch (error: any) {
          showToast(error?.message || 'No se pudo crear pista vendida')
        } finally {
          setUploadName('')
          setUploadFiles([])
          setSelectedLibraryTrackIds([])
          setDjCreateSource('upload')
          setDjLibrarySource('LIKED')
          setSelectedSourcePlaylistId('')
          setShowUpload(false)
          setUploadTarget('uploaded')
          setUploadSubmitting(false)
        }
      })()
      return
    }
    if (!uploadName.trim()) return showToast('Agrega nombre a la playlist')
    const invalid = uploadFiles.find((f) => {
      const n = f.name.toLowerCase()
      return !n.endsWith('.mp3') && !n.endsWith('.mp4')
    })
    if (invalid) return showToast(`Archivo no valido: ${invalid.name}`)
    createUploadDraft(uploadName.trim(), uploadFiles)
    setUploadName('')
    setUploadFiles([])
    setShowUpload(false)
    showToast('Playlist guardada localmente (pendiente sincronizar)')
  }

  const openDraftAppendFiles = (draftId: string) => {
    setDraftAppendTargetId(draftId)
    draftAppendInputRef.current?.click()
  }

  const onDraftAppendFilesSelected = (files: FileList | null) => {
    if (!draftAppendTargetId || !files?.length) return
    const selected = Array.from(files)
    const invalid = selected.find((f) => {
      const n = f.name.toLowerCase()
      return !n.endsWith('.mp3') && !n.endsWith('.mp4')
    })
    if (invalid) return showToast(`Archivo no valido: ${invalid.name}`)
    appendFilesToUploadDraft(draftAppendTargetId, selected)
    setDraftAppendTargetId(null)
    if (draftAppendInputRef.current) draftAppendInputRef.current.value = ''
    showToast(`+${selected.length} canción(es) agregadas`)
  }

  const syncActiveDraft = async () => {
    if (!activeDraftSourceId) return
    const draft = uploadDrafts.find((d) => d.id === activeDraftSourceId)
    if (!draft) {
      showToast('No se encontró el borrador local')
      return
    }
    if (!draft.files.length) {
      showToast('Agrega canciones antes de sincronizar')
      return
    }
    await syncDraft(activeDraftSourceId)
    setActiveCollection(null)
    setFilter('Subidas')
  }

  const activeDraftSourceId =
    activeCollection?.kind === 'draft' && activeCollection.sourceId ? activeCollection.sourceId : null

  useEffect(() => {
    if (!activeDraftSourceId) return
    const draft = uploadDrafts.find((d) => d.id === activeDraftSourceId)
    if (!draft) {
      setActiveCollection(null)
      return
    }
    const localTracks: Track[] = draft.files.map((file, idx) => ({
      id: `local_${draft.id}_${idx}`,
      title: file.name.replace(/\.[^/.]+$/, ''),
      channel: 'Archivo local',
      thumbnail: '',
      url: URL.createObjectURL(file),
      durationRaw: '',
      fileName: file.name,
    }))
    setActiveCollection((prev) =>
      prev && prev.kind === 'draft' && prev.sourceId === draft.id
        ? (() => {
          const nextSubtitle = `${localTracks.length} canciones temporales`
          const prevTracks = prev.groups[0]?.tracks || []
          const sameCount = prevTracks.length === localTracks.length
          const sameSubtitle = prev.subtitle === nextSubtitle
          if (sameCount && sameSubtitle) return prev
          return {
            ...prev,
            subtitle: nextSubtitle,
            groups: [{ id: draft.id, name: draft.name, tracks: localTracks }],
          }
        })()
        : prev
    )
  }, [uploadDrafts, activeDraftSourceId])

  useEffect(() => {
    setActiveCollection((prev) => {
      if (!prev?.sourceId) return prev

      if (prev.kind === 'uploaded') {
        const playlist = uploadedPlaylists.find((item) => item.id === prev.sourceId)
        if (!playlist) return prev
        return {
          ...prev,
          subtitle: `${playlist.tracks.length} canciones`,
          groups: [{ id: playlist.id, name: playlist.name, tracks: playlist.tracks }],
        }
      }

      if (prev.kind === 'shared' && prev.id.startsWith('dj_sold_')) {
        const playlist = djSoldPlaylists.find((item) => sameId(item.id, prev.sourceId))
        if (!playlist) return prev
        return {
          ...prev,
          title: playlist.name,
          subtitle: `${playlist.tracks.length} canciones · Mis pistas`,
          groups: [{ id: playlist.id, name: playlist.name, tracks: playlist.tracks }],
        }
      }

      if (prev.kind === 'shared' && prev.id.startsWith('dj_shared_')) {
        const playlist = djSharedPlaylists.find((item) => sameId(item.id, prev.sourceId) || sameId(item.playlistId, prev.sourceId))
        if (!playlist) return prev
        return {
          ...prev,
          title: playlist.name,
          subtitle: `${playlist.tracks.length} canciones · DJ ${playlist.djUser.username || playlist.djUser.name}`,
          groups: [{ id: playlist.id, name: playlist.name, tracks: playlist.tracks || [] }],
        }
      }

      if (prev.kind === 'shared' && !prev.id.startsWith('dj_sold_') && !prev.id.startsWith('dj_shared_')) {
        const playlist = sharedPlaylists.find((item) => sameId(item.id, prev.sourceId) || sameId(item.id, prev.id))
        if (!playlist) return prev
        return {
          ...prev,
          title: playlist.name,
          subtitle: `${playlist.tracks.length} canciones · Compartida`,
          groups: [{ id: playlist.id, name: playlist.name, tracks: playlist.tracks || [] }],
        }
      }

      return prev
    })
  }, [uploadedPlaylists, djSoldPlaylists, sharedPlaylists, djSharedPlaylists])

  const syncDraft = async (draftId: string) => {
    try {
      setSyncProgressByDraftId((prev) => ({ ...prev, [draftId]: 0 }))
      await syncUploadDraft(draftId, (percent) => {
        setSyncProgressByDraftId((prev) => ({ ...prev, [draftId]: percent }))
      })
      showToast('Playlist sincronizada con bucket')
    } catch (error: any) {
      showToast(error.message || 'No se pudo sincronizar')
    } finally {
      setSyncProgressByDraftId((prev) => {
        const next = { ...prev }
        delete next[draftId]
        return next
      })
    }
  }

  const playDraft = (draftId: string) => {
    const draft = uploadDrafts.find((d) => d.id === draftId)
    if (!draft || draft.files.length === 0) return

    const localTracks: Track[] = draft.files.map((file, idx) => ({
      id: `local_${draft.id}_${idx}`,
      title: file.name.replace(/\.[^/.]+$/, ''),
      channel: 'Archivo local',
      thumbnail: '',
      url: URL.createObjectURL(file),
      durationRaw: '',
      fileName: file.name,
    }))

    play(localTracks[0], localTracks)
    showToast('Reproduciendo archivos locales')
  }

  const openDraftCollection = (draftId: string) => {
    const draft = uploadDrafts.find((d) => d.id === draftId)
    if (!draft) return

    const localTracks: Track[] = draft.files.map((file, idx) => ({
      id: `local_${draft.id}_${idx}`,
      title: file.name.replace(/\.[^/.]+$/, ''),
      channel: 'Archivo local',
      thumbnail: '',
      url: URL.createObjectURL(file),
      durationRaw: '',
      fileName: file.name,
    }))

    openCollection({
      id: draft.id,
      kind: 'draft',
      sourceId: draft.id,
      title: draft.name,
      subtitle: `${localTracks.length} canciones temporales`,
      groups: [{ id: draft.id, name: draft.name, tracks: localTracks }],
    })
  }

  const doShare = async (userId: string) => {
    if (!shareTarget) return
    try {
      if (shareTarget.type === 'playlist') {
        const first = await sharePlaylist(shareTarget.id, userId)
        if (first?.requiresAuthorization) {
          const code = window.prompt('Ingresa el codigo de 5 digitos enviado a tu correo')
          if (!code) return
          await sharePlaylist(shareTarget.id, userId, code.trim())
        }
      } else if (shareTarget.type === 'uploaded') {
        await shareUploadedPlaylist(shareTarget.id, userId)
      } else if (shareTarget.type === 'dj_sold') {
        await shareDjSoldPlaylist(shareTarget.id, userId)
      } else {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/mixer/${shareTarget.id}/share`), {
          method: 'POST',
          headers,
          body: JSON.stringify({ toUserId: userId }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo compartir mix')
      }
      setShareTarget(null)
      setShareUserQuery('')
      showToast('Contenido compartido')
    } catch {
      showToast('No se pudo compartir')
    }
  }

  const handleDeleteUploadedPlaylist = async (playlistId: string) => {
    if (!window.confirm('¿Eliminar playlist subida completa?')) return
    try {
      await deleteUploadedPlaylist(playlistId)
      showToast('Playlist subida eliminada')
    } catch (error: any) {
      showToast(error.message || 'No se pudo eliminar la playlist')
    }
  }

  const handleDeleteUploadedTrack = async (playlistId: string, trackId?: string) => {
    if (!trackId) return
    try {
      await deleteUploadedTrack(playlistId, trackId)
      showToast('Cancion eliminada')
    } catch (error: any) {
      showToast(error.message || 'No se pudo eliminar la cancion')
    }
  }

  const handleDeleteDjSoldPlaylist = async (playlistId: string) => {
    if (!window.confirm('¿Eliminar pista vendida completa?')) return
    try {
      setDeletingDjSoldPlaylistId(playlistId)
      await deleteDjSoldPlaylist(playlistId)
      showToast('Pista vendida eliminada')
    } catch (error: any) {
      showToast(error.message || 'No se pudo eliminar la pista')
    } finally {
      setDeletingDjSoldPlaylistId(null)
    }
  }

  const handleDeleteDjSoldTrack = async (playlistId: string, trackId?: string) => {
    if (!trackId) return
    try {
      await deleteDjSoldTrack(playlistId, trackId)
      showToast('Cancion eliminada')
    } catch (error: any) {
      showToast(error.message || 'No se pudo eliminar la cancion')
    }
  }

  const openAppendFiles = (playlistId: string, type: 'uploaded' | 'dj_sold' = 'uploaded') => {
    setAppendTarget({ type, id: playlistId })
    appendInputRef.current?.click()
  }

  const pinMix = async (mixId: string, isPinned: boolean) => {
    try {
      const headers = useAuthStore.getState().getHeaders()
      if (isPinned) {
        const target = savedMixes.find((mix) => mix.id === mixId)
        const targetIsClipMix = !!target?.isClipMix
        const pinned = savedMixes.filter((mix) => mix.isPinned && mix.id !== mixId && !!mix.isClipMix === targetIsClipMix)
        await Promise.all(
          pinned.map((mix) =>
            fetch(getApiUrl(`/mixer/${mix.id}/pin`), {
              method: 'PATCH',
              headers,
              body: JSON.stringify({ isPinned: false }),
            }).catch(() => null)
          )
        )
      }
      const res = await fetch(getApiUrl(`/mixer/${mixId}/pin`), {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ isPinned }),
      })
      if (!res.ok) throw new Error('No se pudo fijar mix')
      const nowIso = new Date().toISOString()
      setSavedMixes((prev) =>
        applySavedMixOrder(
          prev.map((mix) =>
            mix.id === mixId
              ? { ...mix, isPinned, pinnedAt: isPinned ? nowIso : undefined }
              : isPinned
                ? { ...mix, isPinned: false, pinnedAt: undefined }
                : mix
          )
        )
      )
      showToast(isPinned ? 'Mix fijado' : 'Mix desfijado')
    } catch {
      showToast('No se pudo fijar mix')
    }
  }

  const setDjSoldPinned = async (playlistId: string, isPinned: boolean) => {
    try {
      const token = useAuthStore.getState().token
      if (isPinned) {
        const pinned = djSoldPlaylists.filter((pl) => pl.isPinned && pl.id !== playlistId)
        await Promise.all(
          pinned.map((pl) =>
            fetch(getApiUrl(`/library/dj-sold/playlists/${pl.id}/pin`), {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({ isPinned: false }),
            }).catch(() => null)
          )
        )
      }
      const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/pin`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ isPinned }),
      })
      if (!res.ok) throw new Error('pin-failed')
      setDjSoldPlaylists((prev) =>
        prev
          .map((pl) =>
            pl.id === playlistId
              ? { ...pl, isPinned, pinnedAt: isPinned ? new Date().toISOString() : undefined }
              : isPinned
                ? { ...pl, isPinned: false, pinnedAt: undefined }
                : pl
          )
          .sort((a, b) => {
            const pinCmp = Number(!!b.isPinned) - Number(!!a.isPinned)
            if (pinCmp !== 0) return pinCmp
            const aAt = a.pinnedAt ? Date.parse(a.pinnedAt) : 0
            const bAt = b.pinnedAt ? Date.parse(b.pinnedAt) : 0
            if (aAt !== bAt) return bAt - aAt
            return a.name.localeCompare(b.name)
          })
      )
      showToast(isPinned ? 'Pista fijada' : 'Pista desfijada')
    } catch {
      showToast('No se pudo fijar la pista')
    }
  }

  const saveUsername = async () => {
    const normalized = profileUsername.trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24)
    if (!normalized || normalized.length < 3) {
      showToast('Username inválido (mínimo 3 caracteres)')
      return
    }
    try {
      await updateUsername(normalized)
      setShowProfileEdit(false)
      showToast('Username actualizado')
    } catch (error: any) {
      showToast(error?.message || 'No se pudo actualizar username')
    }
  }

  const onAppendFilesSelected = async (files: FileList | null) => {
    if (!appendTarget || !files?.length) return
    const selected = Array.from(files)
    const invalid = selected.find((f) => {
      const n = f.name.toLowerCase()
      return !n.endsWith('.mp3') && !n.endsWith('.mp4')
    })
    if (invalid) return showToast(`Archivo no valido: ${invalid.name}`)

    try {
      setAppendProgress(0)
      if (appendTarget.type === 'uploaded') {
        await appendTracksToUploadedPlaylist(appendTarget.id, selected, (percent) => {
          setAppendProgress(percent)
        })
      } else {
        setUploadingDjSoldPlaylistId(appendTarget.id)
        await appendTracksToDjSoldPlaylist(appendTarget.id, selected, (percent) => {
          setAppendProgress(percent)
        })
      }
      showToast(`Se agregaron ${selected.length} canciones`)
    } catch (error: any) {
      showToast(error.message || 'No se pudieron agregar canciones')
    } finally {
      setAppendProgress(0)
      setUploadingDjSoldPlaylistId(null)
      setAppendTarget(null)
      if (appendInputRef.current) appendInputRef.current.value = ''
    }
  }

  const onReorderMixFolders = (activeId: string, overId: string) => {
    setSavedMixes((prev) => {
      const activeIndex = prev.findIndex((mix) => String(mix.id) === String(activeId))
      const overIndex = prev.findIndex((mix) => String(mix.id) === String(overId))
      if (activeIndex < 0 || overIndex < 0 || activeIndex === overIndex) return prev
      const next = arrayMove(prev, activeIndex, overIndex)
      persistMixOrder(next)
      return next
    })
  }

  if (activeCollection) {
    const q = normalize(collectionQuery)
    const safeGroups = Array.isArray(activeCollection.groups) ? activeCollection.groups : []
    const visibleGroups = safeGroups
      .map((group) => ({
        ...group,
        tracks: (Array.isArray(group.tracks) ? group.tracks : []).filter((track) => {
          if (!q) return true
          return normalize(track.title).includes(q) || normalize(track.channel).includes(q)
        }),
      }))
      .filter((group) => group.tracks.length > 0)
    const allTracks = flattenCollectionTracks(safeGroups)
    const isMixCollection = activeCollection.kind === 'mix' && !!activeCollection.sourceId
    const canClipCurrentMix = isMixCollection && !activeCollection.isClipMix
    const baseMixTrackIds = new Set(
      allTracks.flatMap((track) => {
        const ids: string[] = []
        if (track.trackId) ids.push(String(track.trackId))
        if (track.id) ids.push(String(track.id))
        return ids
      })
    )
    const relatedClipMixes = isMixCollection
      ? (() => {
        const sourceMixId = Number(activeCollection.sourceId)
        const strictBySource = savedMixes
          .filter((mix) => mix.isClipMix && Number(mix.clipSourceMixId) === sourceMixId)
          .sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime())
        if (strictBySource.length) return strictBySource
        const baseTrackIds = new Set(
          allTracks.flatMap((track) => [String(track.trackId || ''), String(track.id || '')].filter(Boolean))
        )
        const getOverlapCount = (mix: SavedMix) => {
          let count = 0
          mix.tracks.forEach((track) => {
            const ids = [String(track.id || ''), String(track.ytId || '')].filter(Boolean)
            if (ids.some((id) => baseTrackIds.has(id))) count += 1
          })
          return count
        }
        const namePrefix = normalize(`recorte de ${activeCollection.title}`)
        return savedMixes
          .filter((mix) => mix.isClipMix)
          .map((mix) => ({
            mix,
            overlap: getOverlapCount(mix),
            prefixMatch: normalize(mix.name || '').startsWith(namePrefix),
            updatedAtTs: new Date(mix.updatedAt || 0).getTime(),
          }))
          .filter(({ overlap, prefixMatch }) => overlap > 0 || prefixMatch)
          .sort((a, b) => {
            if (b.overlap !== a.overlap) return b.overlap - a.overlap
            if (Number(b.prefixMatch) !== Number(a.prefixMatch)) return Number(b.prefixMatch) - Number(a.prefixMatch)
            return b.updatedAtTs - a.updatedAtTs
          })
          .map(({ mix }) => mix)
      })()
      : []
    const primaryRelatedClipMix = relatedClipMixes[0] || null
    const outOfMixEditableTracks = primaryRelatedClipMix
      ? primaryRelatedClipMix.tracks
        .filter((track) => {
          const clipTrackIds = [String(track.id || ''), String(track.ytId || '')].filter(Boolean)
          if (!clipTrackIds.length) return false
          return !clipTrackIds.some((id) => baseMixTrackIds.has(id))
        })
        .map((track) => toTrackFromSavedMixTrack(track))
      : []
    const clipCandidateTracks =
      canClipCurrentMix && mixClipOpen ? [...allTracks, ...outOfMixEditableTracks] : allTracks
    const outOfMixTracksSection = (primaryRelatedClipMix?.tracks || [])
      .filter((track) => {
        const clipTrackIds = [String(track.id || ''), String(track.ytId || '')].filter(Boolean)
        if (!clipTrackIds.length) return false
        return !clipTrackIds.some((id) => baseMixTrackIds.has(id))
      })
      .map((track, index) => ({
        key: `${primaryRelatedClipMix?.id || 'clip'}:${track.id || track.ytId || track.title}:${index}`,
        title: track.title,
        channel: track.channel || 'Sin canal',
        durationRaw: track.durationRaw || '',
        clipStartSec: Number.isFinite(track.clipStartSec) ? Number(track.clipStartSec) : 0,
        clipEndSec: Number.isFinite(track.clipEndSec) ? Number(track.clipEndSec) : null,
        fromMix: primaryRelatedClipMix?.name || '',
        clipMixId: primaryRelatedClipMix?.id || '',
        trackRefId: String(track.ytId || track.id || ''),
        playableTrack: toTrackFromSavedMixTrack(track),
      }))
    const canReorderActiveCollection =
      safeGroups.length === 1 &&
      !collectionQuery.trim() &&
      !activeCollection.isClipMix &&
      ['liked', 'playlist', 'uploaded', 'mix'].includes(activeCollection.kind)

    const initMixClipDrafts = () => {
      const seedClipMix = relatedClipMixes[0] || null
      const seedTracks = seedClipMix ? seedClipMix.tracks.map((track) => toTrackFromSavedMixTrack(track)) : []
      const tracksForDraftInit = [...allTracks, ...outOfMixEditableTracks]
      const seedByTrackId = new Map<string, Track>()
      const seedByTitle = new Map<string, Track>()
      seedTracks.forEach((track) => {
        const key = track.trackId || track.id
        if (key && !seedByTrackId.has(key)) seedByTrackId.set(key, track)
        const titleKey = normalize(track.title || '')
        if (titleKey && !seedByTitle.has(titleKey)) seedByTitle.set(titleKey, track)
      })
      const next: Record<string, { selected: boolean; expanded: boolean; startSec: number; endSec: number }> = {}
      tracksForDraftInit.forEach((track, idx) => {
        const duration = Math.max(MIN_CLIP_SEC + 1, parseDurationSec(track.durationRaw || '0:30'))
        const seed = seedByTrackId.get(track.trackId || track.id) || seedByTitle.get(normalize(track.title || ''))
        const seededStart = typeof (seed as any)?.clipStartSec === 'number' ? Number((seed as any).clipStartSec) : 0
        const seededEndRaw = typeof (seed as any)?.clipEndSec === 'number' ? Number((seed as any).clipEndSec) : duration
        const start = Math.max(0, Math.min(duration, Number(seededStart)))
        const end = Math.max(0, Math.min(duration, Number(seededEndRaw || duration)))
        next[track.id] = { selected: true, expanded: idx === 0, startSec: start, endSec: end }
      })
      setMixClipDrafts(next)
    }

    const buildClipTracks = () => {
      const selected = clipCandidateTracks
        .map((track) => ({ track, draft: mixClipDrafts[track.id] }))
        .filter((entry) => !!entry.draft?.selected)
      if (!selected.length) return null
      return selected.map(({ track, draft }) => {
        const duration = Math.max(MIN_CLIP_SEC + 1, parseDurationSec(track.durationRaw || '0:30'))
        const rawStart = Math.max(0, Math.min(duration, Number(draft!.startSec || 0)))
        const rawEnd = Math.max(0, Math.min(duration, Number(draft!.endSec || duration)))
        let startSec = Math.min(rawStart, rawEnd)
        let endSec = Math.max(rawStart, rawEnd)
        if (endSec <= startSec) {
          endSec = Math.min(duration, startSec + 1)
          if (endSec <= startSec) startSec = Math.max(0, endSec - 1)
        }
        return {
          ...track,
          clipStartSec: startSec,
          clipEndSec: endSec,
          bpm: getEffectiveTrackBpm(track, DEFAULT_BPM),
          key: (track as any).key || MIX_KEYS[Math.floor(Math.random() * MIX_KEYS.length)],
        }
      })
    }

    const renderClipPreview = async () => {
      const clipped = buildClipTracks()
      if (!clipped?.length) return showToast('Selecciona canciones para recortar')
      const token = useAuthStore.getState().token
      if (!token) return showToast('Sesión inválida')
      setMixClipRendering(true)
      try {
        const res = await fetch(getApiUrl('/mixer/preview-render'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            name: `Recorte de ${activeCollection.title}`,
            clipCrossfadeSec: mixClipCrossfadeSec,
            tracks: clipped.map((track) => ({
              id: track.id,
              ytId: track.trackId || track.id,
              title: track.title,
              url: track.url,
              durationRaw: track.durationRaw || null,
              clipStartSec: (track as any).clipStartSec ?? 0,
              clipEndSec: (track as any).clipEndSec ?? null,
            })),
          }),
        })
        const payload = await res.json().catch(() => ({} as any))
        const preview = payload?.data
        if (!res.ok || !preview?.streamUrl) throw new Error(payload?.error || 'No se pudo renderizar')
        let previewTrack: Track = {
          id: `lib-clip-preview-${preview.previewId || Date.now()}`,
          title: `Recorte de ${activeCollection.title} (preview)`,
          channel: 'Render backend',
          thumbnail: clipped[0]?.thumbnail || '',
          url: preview.streamUrl,
          durationRaw: preview.durationRaw || '',
        }
        try {
          const objectUrl = await fetchTrackObjectUrlForPlayback(previewTrack)
          if (objectUrl.startsWith('blob:')) previewTrack = { ...previewTrack, url: objectUrl }
        } catch { }
        play(previewTrack, [previewTrack])
        showToast('Vista previa renderizada')
      } catch (error: any) {
        showToast(error?.message || 'No se pudo renderizar')
      } finally {
        setMixClipRendering(false)
      }
    }

    const saveClipAsNewMix = async () => {
      const clipped = buildClipTracks()
      if (!clipped?.length) return showToast('Selecciona canciones para recortar')
      const token = useAuthStore.getState().token
      if (!token) return showToast('Sesión inválida')
      const existingClipMix = relatedClipMixes[0] || null
      setMixClipSubmitting(true)
      try {
        const res = await fetch(getApiUrl('/mixer'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            id: existingClipMix?.id || undefined,
            name: existingClipMix?.name || `Recorte de ${activeCollection.title}`,
            isClipMix: true,
            clipSourceMixId: Number(activeCollection.sourceId),
            clipCrossfadeSec: mixClipCrossfadeSec,
            tracks: clipped,
          }),
        })
        if (!res.ok) throw new Error('No se pudo guardar recorte')
        const json = await res.json()
        const savedMix = json.data as SavedMix
        setSavedMixes((prev) => applySavedMixOrder([savedMix, ...prev.filter((mix) => mix.id !== savedMix.id)]))
        setMixClipOpen(false)
        showToast(existingClipMix ? 'Recorte actualizado' : 'Recorte guardado')
      } catch (error: any) {
        showToast(error?.message || 'No se pudo guardar recorte')
      } finally {
        setMixClipSubmitting(false)
      }
    }
    return (
      <div className="theme-app-bg h-[calc(100dvh-56px)] flex flex-col overflow-visible">
        <div className="shrink-0 relative min-h-[290px] theme-collection-hero p-5 pb-8">
          <button
            onClick={goBackFromCollection}
            className="theme-floating-back"
          >
            <Icon name="arrow_back" />
          </button>
          <div className="pt-14 pl-10 flex items-center gap-2">
            <div className="flex-1 h-12 rounded-xl theme-hero-search px-3 flex items-center gap-2">
              <Icon name="search" className="theme-hero-search-icon" />
              <input
                value={collectionQuery}
                onChange={(e) => setCollectionQuery(e.target.value)}
                placeholder={`Buscar en ${activeCollection.title}`}
                className="flex-1 bg-transparent outline-none text-sm theme-hero-search-input"
              />
            </div>
          </div>
          <div className="mt-8 pr-2">
            <h1 className="text-3xl sm:text-5xl font-black leading-tight break-words theme-collection-hero-title">{activeCollection.title}</h1>
            <p className="mt-2 theme-collection-hero-subtitle">{activeCollection.subtitle}</p>
          </div>
        </div>

        <div className="shrink-0 px-4 mt-2 mb-3 flex items-center justify-between">
          <button
            onClick={async () => {
              try {
                await ensureCollectionCached(activeCollection.title, allTracks)
              } catch {
                showToast('No se pudo descargar offline')
              }
            }}
            className="w-10 h-10 rounded-full flex items-center justify-center text-xtreme-green bg-black/40"
          >
            <Icon name="download" />
          </button>
          <div className="flex items-center gap-2">
            {activeCollection.kind === 'draft' && (
              <button
                onClick={() => void syncActiveDraft()}
                className="w-12 h-12 rounded-full bg-xtreme-green text-black flex items-center justify-center shadow-[0_0_14px_rgba(164,212,108,0.24)]"
                title="sincronizar"
              >
                <Icon name="sync" className="text-[24px]" />
              </button>
            )}
            {activeCollection.kind === 'shared' && activeCollection.id.startsWith('dj_sold_') && (
              <button
                onClick={() => {
                  if (!activeCollection.sourceId || syncingDjSoldPlaylistId === activeCollection.sourceId) return
                  void syncDjSoldLibrary(activeCollection.sourceId)
                }}
                className="w-12 h-12 rounded-full bg-xtreme-green text-black flex items-center justify-center shadow-[0_0_14px_rgba(164,212,108,0.24)]"
                title="sincronizar"
              >
                <Icon
                  name={activeCollection.sourceId && syncingDjSoldPlaylistId === activeCollection.sourceId ? 'autorenew' : 'sync'}
                  className={`text-[24px] ${activeCollection.sourceId && syncingDjSoldPlaylistId === activeCollection.sourceId ? 'animate-spin' : ''}`}
                />
              </button>
            )}
            {canClipCurrentMix && (
              <button
                onClick={() => {
                  setMixClipOpen((prev) => {
                    const next = !prev
                    if (next) initMixClipDrafts()
                    return next
                  })
                }}
                className={`w-12 h-12 rounded-full flex items-center justify-center shadow-[0_0_14px_rgba(164,212,108,0.24)] ${mixClipOpen ? 'bg-xtreme-blue text-white' : 'bg-xtreme-green text-black'}`}
                title="recortar mix"
              >
                <Icon name="content_cut" className="text-[24px]" />
              </button>
            )}
            <button
              onClick={() => {
                if (!allTracks.length) return
                currentTrack?.id === allTracks[0].id
                  ? togglePlay()
                  : play(allTracks[0], allTracks)
              }}
              className="w-12 h-12 rounded-full bg-xtreme-green text-black flex items-center justify-center shadow-[0_0_14px_rgba(164,212,108,0.24)]"
            >
              <Icon name={currentTrack?.id === allTracks[0]?.id && isPlaying ? 'pause' : 'play_arrow'} className="text-[24px]" />
            </button>
            {activeCollection.kind !== 'mix' && (
              <div className="relative group">
                <button
                  onClick={() => {
                    if (activeCollection.kind === 'draft' && activeCollection.sourceId) {
                      openDraftAppendFiles(activeCollection.sourceId)
                      return
                    }
                    if (activeCollection.kind === 'uploaded' && activeCollection.sourceId) {
                      openAppendFiles(activeCollection.sourceId)
                      return
                    }
                    if (activeCollection.kind === 'shared' && activeCollection.sourceId && activeCollection.id.startsWith('dj_sold_')) {
                      openAppendFiles(activeCollection.sourceId, 'dj_sold')
                      return
                    }
                    if (activeCollection.kind === 'playlist') {
                      navigate('/search')
                      return
                    }
                    if (activeCollection.kind === 'liked') {
                      navigate('/search')
                      return
                    }
                    showToast('Esta sección no permite subir archivos')
                  }}
                  className="w-12 h-12 rounded-full bg-xtreme-green text-black flex items-center justify-center shadow-[0_0_14px_rgba(164,212,108,0.24)]"
                  title="subir cancion"
                >
                  <Icon name="add" className="text-[24px]" />
                </button>
                <span className="pointer-events-none absolute -top-9 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-md bg-black/80 px-2 py-1 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                  subir cancion
                </span>
              </div>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto no-scrollbar pb-40">
          <div className="px-3 mt-2">
            {visibleGroups.length === 0 ? (
              <div className="px-2 py-6">
                <p className="text-sm text-gray-500">No hay canciones para mostrar.</p>
              </div>
            ) : (
              <div className="space-y-4 list-end-safe">
                {visibleGroups.map((group) => (
                  <section key={`${activeCollection.id}_${group.id}`} className="rounded-xl bg-transparent">
                    <div className="px-2 pb-1">
                      <h3 className="text-sm font-bold text-gray-300 truncate">{group.name}</h3>
                      <p className="text-xs text-gray-500">{group.tracks.length} canciones</p>
                    </div>
                    <DndContext
                      sensors={sensors}
                      collisionDetection={closestCenter}
                      onDragEnd={({ active, over }) => {
                        if (!canReorderActiveCollection || !over) return
                        void moveTrackInCollection(activeCollection, String(active.id), String(over.id))
                      }}
                    >
                      <SortableContext
                        items={group.tracks.map((song, index) => getTrackDragKey(activeCollection.kind, song, index))}
                        strategy={verticalListSortingStrategy}
                      >
                        {group.tracks.map((song, songIndex) => {
                          const songKey = getTrackDragKey(activeCollection.kind, song, songIndex)
                          return (
                            <SortableRow key={`${group.id}_${songKey}`} id={songKey}>
                              {({ attributes, listeners }) => (
                                <>
                                  <div
                                    onClick={() => (currentTrack?.id === song.id ? togglePlay() : play(song, group.tracks))}
                                    className="flex items-center gap-3 p-2.5 rounded-xl cursor-pointer theme-pressable transition-colors"
                                  >
                                    {canReorderActiveCollection && (
                                      <button
                                        onClick={(e) => e.stopPropagation()}
                                        className="text-gray-500 touch-manipulation"
                                        title="Mantén presionado para ordenar"
                                        {...attributes}
                                        {...listeners}
                                      >
                                        <Icon name="drag_indicator" className="text-lg" />
                                      </button>
                                    )}
                                    {song.thumbnail ? (
                                      <img src={song.thumbnail} alt={song.title} className="w-11 h-11 rounded object-cover shrink-0 theme-soft" />
                                    ) : (
                                      <div className="w-11 h-11 rounded shrink-0 theme-soft flex items-center justify-center">
                                        <Icon name="music_note" className="text-gray-400" />
                                      </div>
                                    )}
                                    <div className="flex-1 min-w-0">
                                      <p className={`text-[15px] font-semibold truncate ${currentTrack?.id === song.id ? 'text-xtreme-green' : 'text-white'}`}>
                                        {song.title}
                                      </p>
                                      <p className="text-xs text-gray-400 truncate">{song.channel || 'Sin canal'} · {formatTrackMeta(song)}</p>
                                    </div>
                                    <button
                                      onClick={(e) => {
                                        e.preventDefault()
                                        e.stopPropagation()
                                        if (canClipCurrentMix && mixClipOpen) {
                                          const previewDraft = mixClipDrafts[song.id]
                                          const previewDuration = Math.max(MIN_CLIP_SEC + 1, parseDurationSec(song.durationRaw || '0:30'))
                                          const previewRawStart = previewDraft
                                            ? Math.max(0, Math.min(previewDuration, Number(previewDraft.startSec || 0)))
                                            : 0
                                          const previewRawEnd = previewDraft
                                            ? Math.max(0, Math.min(previewDuration, Number(previewDraft.endSec || previewDuration)))
                                            : previewDuration
                                          const previewStart = Math.min(previewRawStart, previewRawEnd)
                                          const previewEnd = Math.max(previewRawStart, previewRawEnd)
                                          const previewTrack: Track = {
                                            ...song,
                                            id: `clip-preview:${song.id}`,
                                            clipStartSec: previewStart,
                                            clipEndSec: previewEnd,
                                          }
                                          const isSamePreviewPlaying =
                                            currentTrack?.id === previewTrack.id &&
                                            Number(currentTrack?.clipStartSec || 0) === Number(previewStart) &&
                                            Number(currentTrack?.clipEndSec || 0) === Number(previewEnd || 0)
                                          if (isSamePreviewPlaying) {
                                            togglePlay()
                                            return
                                          }
                                          play(previewTrack, [previewTrack])
                                          return
                                        }

                                        if (currentTrack?.id === song.id) {
                                          togglePlay()
                                          return
                                        }
                                        play(song, allTracks)
                                      }}
                                      className="w-9 h-9 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center transition-transform active:scale-95"
                                      title="Reproducir / Pausar"
                                    >
                                      <Icon
                                        name={
                                          (currentTrack?.id === song.id || currentTrack?.id === `clip-preview:${song.id}`) && isPlaying
                                            ? 'pause'
                                            : 'play_arrow'
                                        }
                                        className="text-[22px]"
                                      />
                                    </button>
                                    <ActionsDropdown
                                      open={openActionsMenuId === `collection-track:${activeCollection.id}:${group.id}:${songKey}`}
                                      onToggle={() =>
                                        setOpenActionsMenuId((prev) =>
                                          prev === `collection-track:${activeCollection.id}:${group.id}:${songKey}`
                                            ? null
                                            : `collection-track:${activeCollection.id}:${group.id}:${songKey}`
                                        )
                                      }
                                    >
                                      <button
                                        onClick={async (e) => {
                                          e.preventDefault()
                                          e.stopPropagation()
                                          setOpenActionsMenuId(null)
                                          try {
                                            await ensureTrackCached(song)
                                          } catch {
                                            showToast('No se pudo descargar')
                                          }
                                        }}
                                        className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                      >
                                        <Icon name="download" className="text-white" />
                                        <span>Descargar</span>
                                      </button>
                                      {activeCollection.kind !== 'draft' && (
                                        <button
                                          onClick={(e) => {
                                            e.preventDefault()
                                            e.stopPropagation()
                                            setOpenActionsMenuId(null)
                                            void toggleLike(song)
                                          }}
                                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                        >
                                          <Icon name={isLiked(song.id) ? 'favorite' : 'favorite_border'} className={isLiked(song.id) ? 'text-xtreme-green' : 'text-gray-300'} />
                                          <span>{isLiked(song.id) ? 'Quitar de Me Gusta' : 'Guardar en Me Gusta'}</span>
                                        </button>
                                      )}
                                      {activeCollection.kind !== 'draft' && (
                                        <button
                                          onClick={(e) => {
                                            e.preventDefault()
                                            e.stopPropagation()
                                            setOpenActionsMenuId(null)
                                            sendToDjMix(song.trackId || song.id)
                                          }}
                                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                        >
                                          <Icon name="graphic_eq" className="text-xtreme-blue" />
                                          <span>Enviar a DJ Mix</span>
                                        </button>
                                      )}
                                      {activeCollection.kind === 'mix' && activeCollection.sourceId && !activeCollection.isClipMix && (
                                        <button
                                          onClick={(e) => {
                                            e.preventDefault()
                                            e.stopPropagation()
                                            setOpenActionsMenuId(null)
                                            if (!mixClipOpen) {
                                              initMixClipDrafts()
                                              setMixClipOpen(true)
                                            }
                                            setMixClipDrafts((prev) => {
                                              const base = prev[song.id] || {
                                                selected: true,
                                                expanded: false,
                                                startSec: 0,
                                                endSec: Math.max(MIN_CLIP_SEC + 1, parseDurationSec(song.durationRaw || '0:30')),
                                              }
                                              return {
                                                ...prev,
                                                [song.id]: { ...base, expanded: true, selected: true },
                                              }
                                            })
                                          }}
                                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                        >
                                          <Icon name="content_cut" className="text-xtreme-green" />
                                          <span>Recortar</span>
                                        </button>
                                      )}
                                      <button
                                        onClick={(e) => {
                                          e.preventDefault()
                                          e.stopPropagation()
                                          setOpenActionsMenuId(null)
                                          showEditBpm(song.trackId || song.id, getEffectiveTrackBpm(song, DEFAULT_BPM))
                                        }}
                                        className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                      >
                                        <Icon name="speed" className="text-gray-300" />
                                        <span>Editar BPM</span>
                                      </button>
                                      {(['liked', 'playlist', 'uploaded', 'mix', 'draft'].includes(activeCollection.kind) ||
                                        (activeCollection.kind === 'shared' && activeCollection.id.startsWith('dj_sold_'))) &&
                                        !activeCollection.isClipMix && (
                                          <button
                                            onClick={(e) => {
                                              e.preventDefault()
                                              e.stopPropagation()
                                              setOpenActionsMenuId(null)
                                              void removeTrackFromActiveCollection(song)
                                            }}
                                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                                          >
                                            <Icon name="delete" className="text-red-300" />
                                            <span>Eliminar canción</span>
                                          </button>
                                        )}
                                    </ActionsDropdown>
                                  </div>
                                  {canClipCurrentMix && mixClipOpen && (() => {
                                    const draft = mixClipDrafts[song.id] || { selected: true, expanded: false, startSec: 0, endSec: 30 }
                                    const duration = Math.max(MIN_CLIP_SEC + 1, parseDurationSec(song.durationRaw || '0:30'))
                                    const start = Math.max(0, Math.min(duration, draft.startSec))
                                    const end = Math.max(0, Math.min(duration, draft.endSec))
                                    return (
                                      <div className="ml-8 mt-2 mb-1 rounded-xl theme-surface border border-white/10 p-2.5">
                                        <div
                                          role="button"
                                          tabIndex={0}
                                          onClick={(e) => {
                                            e.stopPropagation()
                                            setMixClipDrafts((prev) => ({
                                              ...prev,
                                              [song.id]: { ...draft, expanded: !draft.expanded },
                                            }))
                                          }}
                                          onKeyDown={(e) => {
                                            if (e.key !== 'Enter' && e.key !== ' ') return
                                            e.preventDefault()
                                            e.stopPropagation()
                                            setMixClipDrafts((prev) => ({
                                              ...prev,
                                              [song.id]: { ...draft, expanded: !draft.expanded },
                                            }))
                                          }}
                                          className="w-full text-left flex items-center justify-between theme-pressable rounded-lg px-2 py-2"
                                        >
                                          <span className="text-xs font-semibold">Recortar esta canción</span>
                                          <Icon name={draft.expanded ? 'expand_less' : 'expand_more'} className="text-gray-300" />
                                        </div>
                                        {draft.expanded && (
                                          <div className="pt-2">
                                            <div className="flex items-center gap-2 mb-2">
                                              <input
                                                type="checkbox"
                                                checked={draft.selected}
                                                onChange={(e) =>
                                                  setMixClipDrafts((prev) => ({
                                                    ...prev,
                                                    [song.id]: { ...draft, selected: e.target.checked },
                                                  }))
                                                }
                                                className="accent-xtreme-green"
                                              />
                                              <span className="text-xs text-gray-400">Incluir en recorte</span>
                                            </div>
                                            <label className="block text-[11px] text-gray-400 mb-1">Inicio {formatSec(start)}</label>
                                            <input
                                              type="range"
                                              min={0}
                                              max={duration}
                                              value={start}
                                              step="any"
                                              onChange={(e) => {
                                                const s = Number(e.target.value || 0)
                                                setMixClipDrafts((prev) => ({ ...prev, [song.id]: { ...draft, startSec: s, endSec: draft.endSec } }))
                                                if (currentTrack?.id === `clip-preview:${song.id}`) {
                                                  updateCurrentClipBounds(`clip-preview:${song.id}`, s, Number(draft.endSec || duration))
                                                  seekActiveClipPreviewBoundary(`clip-preview:${song.id}`, s)
                                                }
                                              }
                                              }
                                              className="w-full accent-xtreme-green mb-2"
                                            />
                                            <label className="block text-[11px] text-gray-400 mb-1">Fin {formatSec(end)}</label>
                                            <input
                                              type="range"
                                              min={0}
                                              max={duration}
                                              value={end}
                                              step="any"
                                              onChange={(e) => {
                                                const nextEnd = Number(e.target.value || duration)
                                                setMixClipDrafts((prev) => ({ ...prev, [song.id]: { ...draft, startSec: draft.startSec, endSec: nextEnd } }))
                                                if (currentTrack?.id === `clip-preview:${song.id}`) {
                                                  updateCurrentClipBounds(`clip-preview:${song.id}`, Number(draft.startSec || 0), nextEnd)
                                                  seekActiveClipPreviewBoundary(`clip-preview:${song.id}`, Math.max(0, nextEnd - 0.01))
                                                }
                                              }
                                              }
                                              className="w-full accent-xtreme-blue"
                                            />
                                          </div>
                                        )}
                                      </div>
                                    )
                                  })()}
                                </>
                              )}
                            </SortableRow>
                          )
                        })}
                      </SortableContext>
                    </DndContext>
                  </section>
                ))}
              </div>
            )}
          </div>

          {canClipCurrentMix && mixClipOpen && outOfMixEditableTracks.length > 0 && (
            <div className="px-4 mt-1 mb-3">
              {/* <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Fuera del Mix</h3> */}
              <div className="space-y-2 list-end-safe">
                {outOfMixEditableTracks.map((song) => {
                  const draft = mixClipDrafts[song.id] || { selected: true, expanded: false, startSec: 0, endSec: 30 }
                  const duration = Math.max(MIN_CLIP_SEC + 1, parseDurationSec(song.durationRaw || '0:30'))
                  const start = Math.max(0, Math.min(duration, draft.startSec))
                  const end = Math.max(0, Math.min(duration, draft.endSec))
                  return (
                    <div key={`outmix-edit:${song.id}`} className="rounded-xl ">
                      <div className="flex items-center gap-3 p-2.5 rounded-xl theme-pressable transition-colors">
                        <button className="text-gray-500 touch-manipulation" title="Fuera del mix">
                          <Icon name="drag_indicator" className="text-lg" />
                        </button>
                        {song.thumbnail ? (
                          <img src={song.thumbnail} alt={song.title} className="w-11 h-11 rounded object-cover shrink-0 theme-soft" />
                        ) : (
                          <div className="w-11 h-11 rounded shrink-0 theme-soft flex items-center justify-center">
                            <Icon name="music_note" className="text-gray-400" />
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <p className={`text-[15px] font-semibold truncate ${currentTrack?.id === song.id ? 'text-xtreme-green' : 'text-white'}`}>
                            {song.title}
                          </p>
                          <p className="text-xs text-gray-400 truncate">{song.channel || 'Sin canal'} · {formatTrackMeta(song)}</p>
                        </div>
                        <button
                          onClick={() => {
                            const previewTrack: Track = {
                              ...song,
                              id: `clip-preview:${song.id}`,
                              clipStartSec: start,
                              clipEndSec: end,
                            }
                            const samePreviewTrack =
                              currentTrack?.id === previewTrack.id &&
                              Number(currentTrack?.clipStartSec || 0) === Number(start) &&
                              Number(currentTrack?.clipEndSec || 0) === Number(end)
                            if (samePreviewTrack && isPlaying) {
                              togglePlay()
                              return
                            }
                            play(previewTrack, [previewTrack])
                          }}
                          className="w-9 h-9 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center transition-transform active:scale-95"
                          title="Reproducir / Pausar"
                        >
                          <Icon name={currentTrack?.id === `clip-preview:${song.id}` && isPlaying ? 'pause' : 'play_arrow'} className="text-[22px]" />
                        </button>
                        <button
                          onClick={() =>
                            setMixClipDrafts((prev) => ({
                              ...prev,
                              [song.id]: { ...draft, selected: false },
                            }))
                          }
                          className="w-8 h-8 rounded-full theme-chip-ghost flex items-center justify-center"
                          title="Eliminar del recorte"
                        >
                          <Icon name="delete" className="text-[16px] text-red-400" />
                        </button>
                      </div>
                      <div className="ml-8 mt-2 mb-1 rounded-xl  border border-amber-500/60 bg-amber-500/10' p-2.5">
                        <button
                          onClick={(e) => {
                            e.stopPropagation()
                            setMixClipDrafts((prev) => ({
                              ...prev,
                              [song.id]: { ...draft, expanded: !draft.expanded },
                            }))
                          }}
                          className="w-full text-left flex items-center justify-between theme-pressable rounded-lg px-2 py-2"
                        >
                          <span className="text-xs font-semibold">Recortar esta canción</span>
                          <Icon name={draft.expanded ? 'expand_less' : 'expand_more'} className="text-gray-300" />
                        </button>
                        {draft.expanded && (
                          <div className="pt-2">
                            <div className="flex items-center gap-2 mb-2">
                              <input
                                type="checkbox"
                                checked={draft.selected}
                                onChange={(e) =>
                                  setMixClipDrafts((prev) => ({
                                    ...prev,
                                    [song.id]: { ...draft, selected: e.target.checked },
                                  }))
                                }
                                className="accent-xtreme-green"
                              />
                              <span className="text-xs text-gray-300">Incluir en recorte</span>
                            </div>
                            <label className="block text-[11px] text-gray-300 mb-1">Inicio {formatSec(start)}</label>
                            <input
                              type="range"
                              min={0}
                              max={duration}
                              value={start}
                              step="any"
                              onChange={(e) => {
                                const s = Number(e.target.value || 0)
                                setMixClipDrafts((prev) => ({ ...prev, [song.id]: { ...draft, startSec: s, endSec: draft.endSec } }))
                                if (currentTrack?.id === `clip-preview:${song.id}`) {
                                  updateCurrentClipBounds(`clip-preview:${song.id}`, s, Number(draft.endSec || duration))
                                  seekActiveClipPreviewBoundary(`clip-preview:${song.id}`, s)
                                }
                              }
                              }
                              className="w-full accent-xtreme-green mb-2"
                            />
                            <label className="block text-[11px] text-gray-300 mb-1">Fin {formatSec(end)}</label>
                            <input
                              type="range"
                              min={0}
                              max={duration}
                              value={end}
                              step="any"
                              onChange={(e) => {
                                const nextEnd = Number(e.target.value || duration)
                                setMixClipDrafts((prev) => ({ ...prev, [song.id]: { ...draft, startSec: draft.startSec, endSec: nextEnd } }))
                                if (currentTrack?.id === `clip-preview:${song.id}`) {
                                  updateCurrentClipBounds(`clip-preview:${song.id}`, Number(draft.startSec || 0), nextEnd)
                                  seekActiveClipPreviewBoundary(`clip-preview:${song.id}`, Math.max(0, nextEnd - 0.01))
                                }
                              }
                              }
                              className="w-full accent-xtreme-blue"
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {isMixCollection && relatedClipMixes.length > 0 && (
            <div className="px-4 mt-1 mb-3">
              <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Recortes</h3>
              <div className="space-y-1 list-end-safe">
                {relatedClipMixes.map((clipMix) => {
                  const clipTracks = getTracksForMixPlayback(clipMix)
                  const hasOutOfMixTracks = (clipMix.tracks || []).some((track) => {
                    const clipTrackIds = [String(track.id || ''), String(track.ytId || '')].filter(Boolean)
                    if (!clipTrackIds.length) return false
                    return !clipTrackIds.some((id) => baseMixTrackIds.has(id))
                  })
                  return (
                    <div
                      key={`clipmix:${clipMix.id}`}
                      className={`rounded-xl theme-pressable ${hasOutOfMixTracks ? 'border border-amber-500/60 bg-amber-500/10' : ''}`}
                    >
                      <div className="flex items-center gap-3 p-3">
                        <button
                          onClick={() => openSavedMixCollection(clipMix)}
                          className="w-11 h-11 rounded-lg theme-soft flex items-center justify-center"
                        >
                          <Icon name="content_cut" className="text-xtreme-green" />
                        </button>
                        <button onClick={() => openSavedMixCollection(clipMix)} className="flex-1 min-w-0 text-left">
                          <p className="font-semibold truncate">{clipMix.name}</p>
                          <p className="text-xs text-gray-400">{clipTracks.length} canciones</p>
                          {hasOutOfMixTracks && (
                            <p className="text-[11px] text-amber-300 mt-1">Incluye canciones fuera del mix</p>
                          )}
                        </button>
                        <button
                          onClick={() => loadSavedMix(clipMix)}
                          className="w-11 h-11 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center transition-transform active:scale-95"
                        >
                          <Icon name="play_arrow" className="text-[30px]" />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
          {isMixCollection && outOfMixTracksSection.length > 0 && (
            <div className="px-4 mt-1 mb-3">
              <h3 className="text-sm font-bold uppercase tracking-wider text-amber-300 mb-2">Fuera del Mix</h3>
              <div className="space-y-1 list-end-safe">
                {outOfMixTracksSection.map((track) => (
                  <div
                    key={track.key}
                    className="w-full rounded-xl border border-amber-500/70 bg-amber-500/10 theme-pressable text-left"
                  >
                    <div className="p-3 flex items-center gap-2">
                      <div className="w-7 h-7 rounded-full border border-amber-400/70 bg-amber-500/15 flex items-center justify-center shrink-0">
                        <Icon name="warning_amber" className="text-[16px] text-amber-300" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold truncate">{track.title}</p>
                        <p className="text-xs text-gray-400 truncate">
                          {track.channel}
                          {track.durationRaw ? ` · ${track.durationRaw}` : ''}
                          {Number.isFinite(track.clipEndSec as number)
                            ? ` · Recorte ${formatSec(track.clipStartSec || 0)}-${formatSec(track.clipEndSec as number)}`
                            : ''}
                          {' · '}
                          {track.fromMix}
                        </p>
                      </div>
                      <button
                        onClick={() => play(track.playableTrack, [track.playableTrack])}
                        className="w-9 h-9 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center transition-transform active:scale-95"
                        title="Reproducir completa"
                      >
                        <Icon name="play_arrow" className="text-[22px]" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          {canClipCurrentMix && mixClipOpen && (
            <div className="px-4 mt-2 mb-4">
              <div className="rounded-2xl theme-surface border border-white/10 p-3">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs text-gray-400">Transición (Crossfade)</p>
                  <button
                    onClick={() => setMixClipOpen(false)}
                    className="w-8 h-8 rounded-full theme-chip-ghost flex items-center justify-center"
                    title="Cerrar recorte"
                  >
                    <Icon name="close" className="text-[16px]" />
                  </button>
                </div>
                <div className="flex flex-wrap gap-2 mt-2 mb-3">
                  {[5, 10, 15, 20, 25, 30, 40].map((sec) => (
                    <button
                      key={sec}
                      onClick={() => setMixClipCrossfadeSec(sec)}
                      className={`px-3 py-1.5 rounded-full text-xs font-bold ${mixClipCrossfadeSec === sec ? 'theme-chip-active' : 'theme-chip-ghost'}`}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2 mb-3">
                  <button
                    onClick={() =>
                      setMixClipDrafts((prev) => {
                        const next = { ...prev }
                        allTracks.forEach((song) => {
                          const duration = Math.max(MIN_CLIP_SEC + 1, parseDurationSec(song.durationRaw || '0:30'))
                          const draft = next[song.id] || { selected: true, expanded: false, startSec: 0, endSec: Math.min(30, duration) }
                          next[song.id] = { ...draft, selected: true }
                        })
                        return next
                      })
                    }
                    className="h-10 w-full rounded-xl text-sm font-semibold theme-chip-ghost"
                  >
                    Seleccionar todas
                  </button>
                  <button
                    onClick={() =>
                      setMixClipDrafts((prev) => {
                        const next = { ...prev }
                        allTracks.forEach((song) => {
                          const duration = Math.max(MIN_CLIP_SEC + 1, parseDurationSec(song.durationRaw || '0:30'))
                          const draft = next[song.id] || { selected: true, expanded: false, startSec: 0, endSec: Math.min(30, duration) }
                          next[song.id] = { ...draft, selected: false }
                        })
                        return next
                      })
                    }
                    className="h-10 w-full rounded-xl text-sm font-semibold theme-chip-ghost"
                  >
                    Limpiar selección
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => void renderClipPreview()} disabled={mixClipRendering || mixClipSubmitting} className="h-10 w-full rounded-xl text-sm font-semibold btn-base btn-secondary">
                    {mixClipRendering ? 'Renderizando...' : 'Vista previa'}
                  </button>
                  <button onClick={() => void saveClipAsNewMix()} disabled={mixClipSubmitting || mixClipRendering} className="h-10 w-full rounded-xl text-sm font-semibold btn-base btn-primary">
                    {mixClipSubmitting ? 'Guardando...' : 'Guardar'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {toast && (
          <div className="fixed bottom-28 left-1/2 -translate-x-1/2 theme-soft text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[70] fade-in-up">
            {toast}
          </div>
        )}

        <BpmEditorSheet
          open={!!bpmEditor}
          title="Editar BPM"
          subtitle={
            activeCollection.groups
              .flatMap((group) => group.tracks)
              .find((track) => bpmEditor && isTrackMatchId(track, bpmEditor.trackId))
              ?.title || ''
          }
          initialBpm={bpmEditor?.bpm || DEFAULT_BPM}
          onClose={() => setBpmEditor(null)}
          onSave={(bpm) => {
            if (!bpmEditor) return
            updateBpm(bpmEditor.trackId, bpm)
            setBpmEditor(null)
          }}
        />
        <input
          ref={appendInputRef}
          type="file"
          accept=".mp3,.mp4,audio/mpeg,audio/mp4,video/mp4"
          multiple
          className="hidden"
          onChange={(e) => void onAppendFilesSelected(e.target.files)}
        />
        <input
          ref={draftAppendInputRef}
          type="file"
          accept=".mp3,.mp4,audio/mpeg,audio/mp4,video/mp4"
          multiple
          className="hidden"
          onChange={(e) => onDraftAppendFilesSelected(e.target.files)}
        />
      </div>
    )
  }

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-4 pb-3 flex items-center">
        <h1 className="text-2xl font-bold">Tu Biblioteca</h1>
      </div>

      <div className="flex space-x-2 px-4 py-3 overflow-x-auto no-scrollbar">
        {(
          [
            'Todos',
            'Me Gusta',
            'Playlists',
            'Subidas',
            'Mixes',
            'Compartidas',
            ...(canViewDjSold ? (['Mis pistas'] as const) : []),
            ...(canViewDjShared ? (['Pistas de DJ'] as const) : []),
          ] as const
        ).map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`btn-base px-4 py-1.5 rounded-full text-sm font-semibold shrink-0 transition-colors ${filter === f ? 'btn-primary' : 'btn-secondary'
              }`}
          >
            {f}
          </button>
        ))}
      </div>
      {filter !== 'Todos'
        && !['Me Gusta', 'Mixes', 'Compartidas'].includes(filter)
        && !(filter === 'Pistas de DJ' && authUser?.role === 'INSTRUCTOR') && (
          <div className="px-4 pb-2">
            <button
              onClick={openCreateForCurrentFilter}
              className="w-full h-10 rounded-xl btn-base btn-secondary text-sm font-bold transition-colors"
            >
              {getFilterActionLabel()}
            </button>
          </div>
        )}

      <div className="px-4 pb-3">
        <div className="flex items-center gap-2">
          <div className="flex-1 h-12 rounded-xl theme-hero-search px-3 flex items-center gap-2">
            <Icon name="search" className="theme-hero-search-icon" />
            <input
              value={libraryQuery}
              onChange={(e) => setLibraryQuery(e.target.value)}
              placeholder="Buscar en tu biblioteca"
              className="flex-1 bg-transparent outline-none text-sm theme-hero-search-input"
            />
          </div>
          <div className="h-12 rounded-xl theme-surface p-1 flex items-center gap-1">
            <div className="relative group">
              <button
                onClick={() => setViewMode('list')}
                className={`h-full px-3 rounded-lg text-xs font-semibold flex items-center justify-center transition-colors ${viewMode === 'list' ? 'theme-chip-active' : 'theme-text-secondary theme-pressable'}`}
                title="Vista lista"
                aria-label="Vista lista"
              >
                <Icon name="view_list" className="text-base" />
              </button>
              <span className="pointer-events-none absolute -top-8 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-md bg-black/80 px-2 py-1 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hidden sm:block">
                Vista lista
              </span>
            </div>
            <div className="relative group">
              <button
                onClick={() => setViewMode('grid')}
                className={`h-full px-3 rounded-lg text-xs font-semibold flex items-center justify-center transition-colors ${viewMode === 'grid' ? 'theme-chip-active' : 'theme-text-secondary theme-pressable'}`}
                title="Vista cuadrícula"
                aria-label="Vista cuadrícula"
              >
                <Icon name="grid_view" className="text-base" />
              </button>
              <span className="pointer-events-none absolute -top-8 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-md bg-black/80 px-2 py-1 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hidden sm:block">
                Vista cuadrícula
              </span>
            </div>
          </div>
        </div>
      </div>

      {(filter === 'Todos' || filter === 'Me Gusta') && (
        <div className="px-4 mb-3">
          <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Me gusta</h3>
          {likedSongs.length === 0 ? (
            <p className="text-sm text-gray-500">No tienes canciones guardadas.</p>
          ) : (
            <div className={viewMode === 'grid' ? 'grid grid-cols-2 gap-2' : 'space-y-1'}>
              <button
                onClick={() =>
                  openCollection({
                    id: 'liked',
                    kind: 'liked',
                    title: 'Temas que te gustan',
                    subtitle: `${likedSongs.length} canciones`,
                    groups: [{ id: 'liked', name: 'Me gusta', tracks: likedSongs }],
                  })
                }
                className={`w-full rounded-xl theme-pressable ${viewMode === 'grid' ? 'p-4 text-left min-h-[120px]' : 'p-3 flex items-center gap-3 text-left'}`}
              >
                <div className={`rounded-lg theme-soft flex items-center justify-center ${viewMode === 'grid' ? 'w-12 h-12 mb-3' : 'w-11 h-11'}`}>
                  <Icon name="favorite" className="text-xtreme-green text-xl" />
                </div>
                <div className="min-w-0">
                  <p className="font-bold truncate">Temas que te gustan</p>
                  <p className="text-xs text-gray-400">{likedSongs.length} canciones</p>
                </div>
              </button>
            </div>
          )}
        </div>
      )}

      {(filter === 'Todos' || filter === 'Playlists') && (
        <div className="px-4 mb-4">
          <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Playlists</h3>
          {playlists.length === 0 ? (
            <p className="text-sm text-gray-500">No tienes playlists.</p>
          ) : (
            <div className={viewMode === 'grid' ? 'grid grid-cols-2 gap-2' : 'space-y-1'}>
              {playlists.filter((pl) => collectionMatchesQuery(pl.name, pl.tracks)).map((pl) => {
                const visibleTracks = filterTracksByQuery(pl.tracks)
                return (
                  <LongPressPinRow
                    key={pl.id}
                    isPinned={pl.isPinned}
                    onPin={async (isPinned) => {
                      try {
                        await setPlaylistPinned(pl.id, isPinned)
                        showToast(isPinned ? 'Playlist fijada' : 'Playlist desfijada')
                      } catch {
                        showToast('No se pudo fijar playlist')
                      }
                    }}
                  >
                    {viewMode === 'grid' ? (
                      <div className="w-full rounded-xl p-4 text-left theme-surface theme-pressable min-h-[124px]">
                        <div className="flex items-start justify-between mb-3">
                          <div className="w-12 h-12 rounded-lg theme-soft flex items-center justify-center">
                            <Icon name="folder" className="text-xtreme-blue text-xl" />
                          </div>
                          <ActionsDropdown
                            open={openActionsMenuId === `playlist:${pl.id}`}
                            onToggle={() =>
                              setOpenActionsMenuId((prev) => (prev === `playlist:${pl.id}` ? null : `playlist:${pl.id}`))
                            }
                          >
                            <button
                              onClick={async () => {
                                setOpenActionsMenuId(null)
                                try {
                                  await setPlaylistVisibility(pl.id, !pl.isPublic)
                                  showToast(`Playlist ahora ${!pl.isPublic ? 'pública' : 'privada'}`)
                                } catch {
                                  showToast('No se pudo cambiar visibilidad')
                                }
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name={pl.isPublic ? 'public' : 'lock'} className={pl.isPublic ? 'text-xtreme-green' : 'text-gray-400'} />
                              <span>{pl.isPublic ? 'Hacer privada' : 'Hacer pública'}</span>
                            </button>
                            <button
                              onClick={async () => {
                                setOpenActionsMenuId(null)
                                try {
                                  await ensureCollectionCached('Playlist', pl.tracks)
                                } catch {
                                  showToast('No se pudo descargar offline')
                                }
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name="download" className="text-white" />
                              <span>Descargar</span>
                            </button>
                            <button
                              onClick={() => {
                                setOpenActionsMenuId(null)
                                setShareTarget({ type: 'playlist', id: pl.id, name: pl.name })
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name="send" className="text-xtreme-green" />
                              <span>Compartir</span>
                            </button>
                            <button
                              onClick={async () => {
                                setOpenActionsMenuId(null)
                                try {
                                  await setPlaylistPinned(pl.id, !pl.isPinned)
                                  showToast(!pl.isPinned ? 'Playlist fijada' : 'Playlist desfijada')
                                } catch {
                                  showToast('No se pudo fijar playlist')
                                }
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name={'push_pin'} className={pl.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                              <span>{pl.isPinned ? 'Desfijar' : 'Fijar'}</span>
                            </button>
                            <button
                              onClick={() => {
                                setOpenActionsMenuId(null)
                                deletePlaylist(pl.id)
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                            >
                              <Icon name="delete_outline" className="text-red-300" />
                              <span>Eliminar</span>
                            </button>
                          </ActionsDropdown>
                        </div>
                        <button
                          onClick={() =>
                            openCollection({
                              id: pl.id,
                              kind: 'playlist',
                              sourceId: pl.id,
                              title: pl.name,
                              subtitle: `${pl.tracks.length} canciones`,
                              groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                            })
                          }
                          className="w-full text-left"
                        >
                          <p className="font-bold truncate">{pl.name}</p>
                          <p className="text-xs text-gray-400">{visibleTracks.length} canciones</p>
                        </button>
                      </div>
                    ) : (
                      <div className="rounded-xl theme-pressable mb-1">
                        <div className="flex items-center gap-3 p-3">
                          <button
                            onClick={() =>
                              openCollection({
                                id: pl.id,
                                kind: 'playlist',
                                sourceId: pl.id,
                                title: pl.name,
                                subtitle: `${pl.tracks.length} canciones`,
                                groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                              })
                            }
                            className="w-11 h-11 rounded-lg theme-soft flex items-center justify-center"
                          >
                            <Icon name="queue_music" className="text-xtreme-blue text-xl" />
                          </button>
                          <button
                            onClick={() =>
                              openCollection({
                                id: pl.id,
                                kind: 'playlist',
                                sourceId: pl.id,
                                title: pl.name,
                                subtitle: `${pl.tracks.length} canciones`,
                                groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                              })
                            }
                            className="flex-1 min-w-0 text-left"
                          >
                            <p className="font-bold truncate">{pl.name}</p>
                            <p className="text-xs text-gray-400">{visibleTracks.length} canciones · {pl.isPublic ? 'Pública' : 'Privada'}</p>
                          </button>
                          <button
                            onClick={() => {
                              if (!pl.tracks.length) return
                              currentTrack?.id === pl.tracks[0].id ? togglePlay() : play(pl.tracks[0], pl.tracks)
                            }}
                            className="w-11 h-11 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center transition-transform active:scale-95"
                          >
                            <Icon name={currentTrack?.id === pl.tracks[0]?.id && isPlaying ? 'pause' : 'play_arrow'} className="text-[30px]" />
                          </button>
                          <ActionsDropdown
                            open={openActionsMenuId === `playlist:${pl.id}`}
                            onToggle={() =>
                              setOpenActionsMenuId((prev) => (prev === `playlist:${pl.id}` ? null : `playlist:${pl.id}`))
                            }
                          >
                            <button
                              onClick={async () => {
                                setOpenActionsMenuId(null)
                                try {
                                  await setPlaylistVisibility(pl.id, !pl.isPublic)
                                  showToast(`Playlist ahora ${!pl.isPublic ? 'pública' : 'privada'}`)
                                } catch {
                                  showToast('No se pudo cambiar visibilidad')
                                }
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name={pl.isPublic ? 'public' : 'lock'} className={pl.isPublic ? 'text-xtreme-green' : 'text-gray-400'} />
                              <span>{pl.isPublic ? 'Hacer privada' : 'Hacer pública'}</span>
                            </button>
                            <button
                              onClick={async () => {
                                setOpenActionsMenuId(null)
                                try {
                                  await ensureCollectionCached('Playlist', pl.tracks)
                                } catch {
                                  showToast('No se pudo descargar offline')
                                }
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name="download" className="text-white" />
                              <span>Descargar</span>
                            </button>
                            <button
                              onClick={() => {
                                setOpenActionsMenuId(null)
                                setShareTarget({ type: 'playlist', id: pl.id, name: pl.name })
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name="send" className="text-xtreme-green" />
                              <span>Compartir</span>
                            </button>
                            <button
                              onClick={async () => {
                                setOpenActionsMenuId(null)
                                try {
                                  await setPlaylistPinned(pl.id, !pl.isPinned)
                                  showToast(!pl.isPinned ? 'Playlist fijada' : 'Playlist desfijada')
                                } catch {
                                  showToast('No se pudo fijar playlist')
                                }
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name={'push_pin'} className={pl.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                              <span>{pl.isPinned ? 'Desfijar' : 'Fijar'}</span>
                            </button>
                            <button
                              onClick={() => {
                                setOpenActionsMenuId(null)
                                deletePlaylist(pl.id)
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                            >
                              <Icon name="delete_outline" className="text-red-300" />
                              <span>Eliminar</span>
                            </button>
                          </ActionsDropdown>
                        </div>
                      </div>
                    )}
                  </LongPressPinRow>
                )
              })}
            </div>
          )}
        </div>
      )}

      {(filter === 'Todos' || filter === 'Subidas') && (
        <div className="px-4 mb-4">
          <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Subir playlist</h3>
          {uploadDrafts.map((draft) => (
            <div key={draft.id} className="flex items-center gap-3 p-3 rounded-xl liquid-glass mb-2">
              <div className="w-11 h-11 rounded-lg theme-soft flex items-center justify-center">
                <Icon name="folder" className="text-xtreme-blue" />
              </div>
              <button
                onClick={() => openDraftCollection(draft.id)}
                className="flex-1 min-w-0 text-left"
              >
                <p className="font-semibold truncate">{draft.name}</p>
                <p className="text-xs text-gray-400">{draft.files.length} archivos · Local</p>
                {typeof syncProgressByDraftId[draft.id] === 'number' && (
                  <p className="text-[11px] text-xtreme-green mt-1">
                    Subiendo... {syncProgressByDraftId[draft.id]}%
                  </p>
                )}
              </button>
              <button onClick={() => syncDraft(draft.id)} className="text-xtreme-green">
                <Icon name="sync" className="text-2xl" />
              </button>
              <button onClick={() => playDraft(draft.id)} className="text-white">
                <Icon name="play_arrow" className="text-2xl" />
              </button>
              <button onClick={() => deleteUploadDraft(draft.id)} className="text-gray-500">
                <Icon name="close" />
              </button>
            </div>
          ))}
          <div className={viewMode === 'grid' ? 'grid grid-cols-2 gap-2' : 'space-y-1'}>
            {uploadedPlaylists.filter((pl) => collectionMatchesQuery(pl.name, pl.tracks)).map((pl) => {
              const visibleTracks = filterTracksByQuery(pl.tracks)
              return (
                <LongPressPinRow
                  key={pl.id}
                  isPinned={pl.isPinned}
                  onPin={async (isPinned) => {
                    try {
                      await setUploadedPlaylistPinned(pl.id, isPinned)
                      showToast(isPinned ? 'Subida fijada' : 'Subida desfijada')
                    } catch {
                      showToast('No se pudo fijar subida')
                    }
                  }}
                >
                  {viewMode === 'grid' ? (
                    <div className="w-full rounded-xl p-4 text-left theme-surface theme-pressable min-h-[124px]">
                      <div className="flex items-start justify-between mb-3">
                        <div className="w-12 h-12 rounded-lg bg-[#243a28] flex items-center justify-center">
                          <Icon name="folder" className="text-xtreme-green text-xl" />
                        </div>
                        <ActionsDropdown
                          open={openActionsMenuId === `uploaded:${pl.id}`}
                          onToggle={() =>
                            setOpenActionsMenuId((prev) => (prev === `uploaded:${pl.id}` ? null : `uploaded:${pl.id}`))
                          }
                        >
                          <button
                            onClick={() => {
                              setOpenActionsMenuId(null)
                              addAlbumToMixer(pl.name, pl.tracks)
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="graphic_eq" className="text-xtreme-blue" />
                            <span>Enviar a Mix</span>
                          </button>
                          <button
                            onClick={async () => {
                              setOpenActionsMenuId(null)
                              if (!pl.tracks.length) return
                              try {
                                const pending = pl.tracks.filter((t) => !cachedTrackIds[t.id])
                                if (!pending.length) {
                                  showToast('Playlist ya disponible offline')
                                  return
                                }
                                await downloadManyTracksOffline(pending)
                                const updates: Record<string, boolean> = {}
                                for (const track of pending) {
                                  // eslint-disable-next-line no-await-in-loop
                                  updates[track.id] = await isTrackCached(track)
                                }
                                setCachedTrackIds((prev) => ({ ...prev, ...updates }))
                                const completed = pending.every((track) => updates[track.id])
                                showToast(completed ? 'Playlist disponible offline' : 'Algunas canciones no se descargaron')
                              } catch {
                                showToast('No se pudo iniciar descarga')
                              }
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="download" className="text-white" />
                            <span>Descargar</span>
                          </button>
                          <button
                            onClick={() => {
                              setOpenActionsMenuId(null)
                              openAppendFiles(pl.id)
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="post_add" className="text-white" />
                            <span>Agregar canciones</span>
                          </button>
                          <button
                            onClick={() => {
                              setOpenActionsMenuId(null)
                              setShareTarget({ type: 'uploaded', id: pl.id, name: pl.name })
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="send" className="text-xtreme-green" />
                            <span>Compartir</span>
                          </button>
                          <button
                            onClick={async () => {
                              setOpenActionsMenuId(null)
                              try {
                                await setUploadedPlaylistPinned(pl.id, !pl.isPinned)
                                showToast(!pl.isPinned ? 'Subida fijada' : 'Subida desfijada')
                              } catch {
                                showToast('No se pudo fijar subida')
                              }
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name={'push_pin'} className={pl.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                            <span>{pl.isPinned ? 'Desfijar' : 'Fijar'}</span>
                          </button>
                          <button
                            onClick={() => {
                              setOpenActionsMenuId(null)
                              void handleDeleteUploadedPlaylist(pl.id)
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                          >
                            <Icon name="delete_outline" className="text-red-300" />
                            <span>Eliminar</span>
                          </button>
                        </ActionsDropdown>
                      </div>
                      <button
                        onClick={() =>
                          openCollection({
                            id: pl.id,
                            kind: 'uploaded',
                            sourceId: pl.id,
                            title: pl.name,
                            subtitle: `${pl.tracks.length} canciones`,
                            groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                          })
                        }
                        className="w-full text-left"
                      >
                        <p className="font-semibold truncate">{pl.name}</p>
                        <p className="text-xs text-gray-400">{visibleTracks.length} canciones</p>
                      </button>
                    </div>
                  ) : (
                    <div className="rounded-xl theme-pressable mb-1">
                      <div className="flex items-center gap-3 p-3">
                        <button
                          onClick={() =>
                            openCollection({
                              id: pl.id,
                              kind: 'uploaded',
                              sourceId: pl.id,
                              title: pl.name,
                              subtitle: `${pl.tracks.length} canciones`,
                              groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                            })
                          }
                          className="w-11 h-11 rounded-lg bg-[#243a28] flex items-center justify-center"
                        >
                          <Icon name="cloud_done" className="text-xtreme-green" />
                        </button>
                        <button
                          onClick={() =>
                            openCollection({
                              id: pl.id,
                              kind: 'uploaded',
                              sourceId: pl.id,
                              title: pl.name,
                              subtitle: `${pl.tracks.length} canciones`,
                              groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                            })
                          }
                          className="flex-1 min-w-0 text-left"
                        >
                          <p className="font-semibold truncate">{pl.name}</p>
                          <p className="text-xs text-gray-400">{visibleTracks.length} canciones · Sincronizada</p>
                        </button>
                        <button
                          onClick={() => {
                            if (!pl.tracks.length) return
                            currentTrack?.id === pl.tracks[0].id ? togglePlay() : play(pl.tracks[0], pl.tracks)
                          }}
                          className="w-11 h-11 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center transition-transform active:scale-95"
                        >
                          <Icon name={currentTrack?.id === pl.tracks[0]?.id && isPlaying ? 'pause' : 'play_arrow'} className="text-[30px]" />
                        </button>
                        <ActionsDropdown
                          open={openActionsMenuId === `uploaded:${pl.id}`}
                          onToggle={() =>
                            setOpenActionsMenuId((prev) => (prev === `uploaded:${pl.id}` ? null : `uploaded:${pl.id}`))
                          }
                        >
                          <button
                            onClick={() => {
                              setOpenActionsMenuId(null)
                              addAlbumToMixer(pl.name, pl.tracks)
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="graphic_eq" className="text-xtreme-blue" />
                            <span>Enviar a Mix</span>
                          </button>
                          <button
                            onClick={async () => {
                              setOpenActionsMenuId(null)
                              if (!pl.tracks.length) return
                              try {
                                const pending = pl.tracks.filter((t) => !cachedTrackIds[t.id])
                                if (!pending.length) {
                                  showToast('Playlist ya disponible offline')
                                  return
                                }
                                await downloadManyTracksOffline(pending)
                                const updates: Record<string, boolean> = {}
                                for (const track of pending) {
                                  // eslint-disable-next-line no-await-in-loop
                                  updates[track.id] = await isTrackCached(track)
                                }
                                setCachedTrackIds((prev) => ({ ...prev, ...updates }))
                                const completed = pending.every((track) => updates[track.id])
                                showToast(completed ? 'Playlist disponible offline' : 'Algunas canciones no se descargaron')
                              } catch {
                                showToast('No se pudo iniciar descarga')
                              }
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="download" className="text-white" />
                            <span>Descargar</span>
                          </button>
                          <button
                            onClick={() => {
                              setOpenActionsMenuId(null)
                              openAppendFiles(pl.id)
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="post_add" className="text-white" />
                            <span>Agregar canciones</span>
                          </button>
                          <button
                            onClick={() => {
                              setOpenActionsMenuId(null)
                              setShareTarget({ type: 'uploaded', id: pl.id, name: pl.name })
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="send" className="text-xtreme-green" />
                            <span>Compartir</span>
                          </button>
                          <button
                            onClick={async () => {
                              setOpenActionsMenuId(null)
                              try {
                                await setUploadedPlaylistPinned(pl.id, !pl.isPinned)
                                showToast(!pl.isPinned ? 'Subida fijada' : 'Subida desfijada')
                              } catch {
                                showToast('No se pudo fijar subida')
                              }
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name={'push_pin'} className={pl.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                            <span>{pl.isPinned ? 'Desfijar' : 'Fijar'}</span>
                          </button>
                          <button
                            onClick={() => {
                              setOpenActionsMenuId(null)
                              void handleDeleteUploadedPlaylist(pl.id)
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                          >
                            <Icon name="delete_outline" className="text-red-300" />
                            <span>Eliminar</span>
                          </button>
                        </ActionsDropdown>
                      </div>
                    </div>
                  )}
                </LongPressPinRow>
              )
            })}
          </div>
          {uploadDrafts.length === 0 && uploadedPlaylists.length === 0 && (
            <p className="text-sm text-gray-500">No tienes playlists subidas.</p>
          )}
        </div>
      )}

      {canViewDjSold && (filter === 'Todos' || filter === 'Mis pistas') && (
        <div className="px-4 mb-6">
          <div className="flex items-center justify-between mb-2 gap-2">
            <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400">Mis pistas</h3>
          </div>
          {djSoldPlaylists.length === 0 ? (
            <div className="space-y-2 list-end-safe">
              <p className="text-sm text-gray-500">No tienes pistas creadas.</p>
              {isDj && (
                <button
                  onClick={() => {
                    setUploadTarget('dj_sold')
                    setShowUpload(true)
                  }}
                  className="theme-soft theme-pressable px-3 py-2 rounded-lg text-xs font-bold"
                >
                  Crear mi primera pista
                </button>
              )}
            </div>
          ) : (
            <div className={viewMode === 'grid' ? 'grid grid-cols-2 gap-2' : 'space-y-1'}>
              {djSoldPlaylists.filter((pl) => collectionMatchesQuery(pl.name, pl.tracks)).map((pl) => {
                const visibleTracks = filterTracksByQuery(pl.tracks)
                const isUploading = uploadingDjSoldPlaylistId === pl.id
                const isSyncing = syncingDjSoldPlaylistId === pl.id
                const isDeleting = deletingDjSoldPlaylistId === pl.id
                const isBusy = isUploading || isSyncing || isDeleting
                return (
                  <div key={pl.id} className="rounded-xl theme-pressable mb-1">
                    {viewMode === 'grid' ? (
                      <div className="rounded-xl p-3 theme-surface min-h-[170px] flex flex-col">
                        <button
                          onClick={() =>
                            openCollection({
                              id: `dj_sold_${pl.id}`,
                              kind: 'shared',
                              sourceId: pl.id,
                              title: pl.name,
                              subtitle: `${pl.tracks.length} canciones · Mis pistas`,
                              groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                            })
                          }
                          className="w-full text-left"
                        >
                          <div className="w-12 h-12 rounded-lg theme-soft flex items-center justify-center mb-3">
                            <Icon name="sell" className="text-xtreme-green text-xl" />
                          </div>
                          <p className="font-bold truncate">{pl.name}</p>
                          <p className="text-xs text-gray-400 truncate">{visibleTracks.length} canciones</p>
                        </button>
                        <div className="mt-auto pt-3 flex items-center gap-2">
                          <button
                            onClick={() => {
                              if (isBusy) return
                              if (!pl.tracks.length) return
                              currentTrack?.id === pl.tracks[0].id ? togglePlay() : play(pl.tracks[0], pl.tracks)
                            }}
                            className="flex-1 h-9 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center transition-transform active:scale-95"
                            title="Reproducir"
                          >
                            <Icon name={currentTrack?.id === pl.tracks[0]?.id && isPlaying ? 'pause' : 'play_arrow'} className="text-[24px]" />
                          </button>
                          {isBusy && (
                            <div className="h-9 px-2 rounded-full theme-soft text-xtreme-green flex items-center justify-center" title="Procesando">
                              <Icon name="autorenew" className="text-[18px] animate-spin" />
                            </div>
                          )}
                          <ActionsDropdown
                            open={openActionsMenuId === `dj-sold:${pl.id}`}
                            onToggle={() =>
                              setOpenActionsMenuId((prev) => (prev === `dj-sold:${pl.id}` || isBusy ? null : `dj-sold:${pl.id}`))
                            }
                          >
                            <button
                              onClick={() => {
                                setOpenActionsMenuId(null)
                                if (isBusy) return
                                void setDjSoldPinned(pl.id, !pl.isPinned)
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name={'push_pin'} className={pl.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                              <span>{pl.isPinned ? 'Desfijar' : 'Fijar'}</span>
                            </button>
                            <button
                              onClick={() => {
                                setOpenActionsMenuId(null)
                                if (isBusy) return
                                setShareTarget({ type: 'dj_sold', id: pl.id, name: pl.name, ownerUserId: pl.djUser?.id || authUser?.id })
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name="send" className="text-xtreme-green" />
                              <span>Compartir</span>
                            </button>
                            <button
                              onClick={() => {
                                setOpenActionsMenuId(null)
                                if (isBusy) return
                                if (uploadingDjSoldPlaylistId === pl.id) return
                                openAppendFiles(pl.id, 'dj_sold')
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name={uploadingDjSoldPlaylistId === pl.id ? 'autorenew' : 'add'} className={`text-white ${uploadingDjSoldPlaylistId === pl.id ? 'animate-spin' : ''}`} />
                              <span>Subir canciones</span>
                            </button>
                            <button
                              onClick={() => {
                                setOpenActionsMenuId(null)
                                if (isBusy) return
                                if (syncingDjSoldPlaylistId === pl.id) return
                                void syncDjSoldLibrary(pl.id)
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name={syncingDjSoldPlaylistId === pl.id ? 'autorenew' : 'sync'} className={`text-white ${syncingDjSoldPlaylistId === pl.id ? 'animate-spin' : ''}`} />
                              <span>Sincronizar</span>
                            </button>
                            <button
                              onClick={() => {
                                setOpenActionsMenuId(null)
                                if (isBusy) return
                                void openDjSharePanel(pl.id, pl.name)
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name="group_add" className="text-xtreme-blue" />
                              <span>Usuarios compartidos</span>
                            </button>
                            <button
                              onClick={() => {
                                setOpenActionsMenuId(null)
                                if (isBusy) return
                                void handleDeleteDjSoldPlaylist(pl.id)
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                            >
                              <Icon name="delete_outline" className="text-red-300" />
                              <span>Eliminar</span>
                            </button>
                          </ActionsDropdown>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-3 p-3">
                        <button
                          onClick={() =>
                            openCollection({
                              id: `dj_sold_${pl.id}`,
                              kind: 'shared',
                              sourceId: pl.id,
                              title: pl.name,
                              subtitle: `${pl.tracks.length} canciones · Mis pistas`,
                              groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                            })
                          }
                          className="w-11 h-11 rounded-lg theme-soft flex items-center justify-center"
                        >
                          <Icon name="sell" className="text-xtreme-green" />
                        </button>
                        <button
                          onClick={() =>
                            openCollection({
                              id: `dj_sold_${pl.id}`,
                              kind: 'shared',
                              sourceId: pl.id,
                              title: pl.name,
                              subtitle: `${pl.tracks.length} canciones · Mis pistas`,
                              groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                            })
                          }
                          className="flex-1 min-w-0 text-left"
                        >
                          <p className="font-bold truncate">{pl.name}</p>
                          <p className="text-xs text-gray-400 truncate">{visibleTracks.length} canciones</p>
                        </button>
                        <button
                          onClick={() => {
                            if (isBusy) return
                            if (!pl.tracks.length) return
                            currentTrack?.id === pl.tracks[0].id ? togglePlay() : play(pl.tracks[0], pl.tracks)
                          }}
                          className="w-11 h-11 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center transition-transform active:scale-95"
                        >
                          <Icon name={currentTrack?.id === pl.tracks[0]?.id && isPlaying ? 'pause' : 'play_arrow'} className="text-[30px]" />
                        </button>
                        {isBusy && (
                          <div className="w-10 h-10 rounded-full theme-soft text-xtreme-green flex items-center justify-center" title="Procesando">
                            <Icon name="autorenew" className="text-[19px] animate-spin" />
                          </div>
                        )}
                        <ActionsDropdown
                          open={openActionsMenuId === `dj-sold:${pl.id}`}
                          onToggle={() =>
                            setOpenActionsMenuId((prev) => (prev === `dj-sold:${pl.id}` || isBusy ? null : `dj-sold:${pl.id}`))
                          }
                        >
                          <button
                            onClick={() => {
                              setOpenActionsMenuId(null)
                              if (isBusy) return
                              void setDjSoldPinned(pl.id, !pl.isPinned)
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name={'push_pin'} className={pl.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                            <span>{pl.isPinned ? 'Desfijar' : 'Fijar'}</span>
                          </button>
                          <button
                            onClick={() => {
                              setOpenActionsMenuId(null)
                              if (isBusy) return
                              setShareTarget({ type: 'dj_sold', id: pl.id, name: pl.name, ownerUserId: pl.djUser?.id || authUser?.id })
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="send" className="text-xtreme-green" />
                            <span>Compartir</span>
                          </button>
                          <button
                            onClick={() => {
                              setOpenActionsMenuId(null)
                              if (isBusy) return
                              if (uploadingDjSoldPlaylistId === pl.id) return
                              openAppendFiles(pl.id, 'dj_sold')
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name={uploadingDjSoldPlaylistId === pl.id ? 'autorenew' : 'add'} className={`text-white ${uploadingDjSoldPlaylistId === pl.id ? 'animate-spin' : ''}`} />
                            <span>Subir canciones</span>
                          </button>
                          <button
                            onClick={() => {
                              setOpenActionsMenuId(null)
                              if (isBusy) return
                              if (syncingDjSoldPlaylistId === pl.id) return
                              void syncDjSoldLibrary(pl.id)
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name={syncingDjSoldPlaylistId === pl.id ? 'autorenew' : 'sync'} className={`text-white ${syncingDjSoldPlaylistId === pl.id ? 'animate-spin' : ''}`} />
                            <span>Sincronizar</span>
                          </button>
                          <button
                            onClick={() => {
                              setOpenActionsMenuId(null)
                              if (isBusy) return
                              void openDjSharePanel(pl.id, pl.name)
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="group_add" className="text-xtreme-blue" />
                            <span>Usuarios compartidos</span>
                          </button>
                          <button
                            onClick={() => {
                              setOpenActionsMenuId(null)
                              if (isBusy) return
                              void handleDeleteDjSoldPlaylist(pl.id)
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                          >
                            <Icon name="delete_outline" className="text-red-300" />
                            <span>Eliminar</span>
                          </button>
                        </ActionsDropdown>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {canViewDjShared && (filter === 'Todos' || filter === 'Pistas de DJ') && (
        <div className="px-4 mb-6">
          <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Pistas de DJ</h3>
          {djSharedPlaylists.length === 0 ? (
            <p className="text-sm text-gray-500">No tienes pistas de DJ compartidas.</p>
          ) : (
            <div className={viewMode === 'grid' ? 'grid grid-cols-2 gap-2' : 'space-y-1'}>
              {djSharedPlaylists.filter((pl) => collectionMatchesQuery(pl.name, pl.tracks)).map((pl) => {
                const visibleTracks = filterTracksByQuery(pl.tracks)
                return (
                  <div key={pl.id} className="rounded-xl theme-pressable mb-1">
                    <div className="flex items-center gap-3 p-3">
                      <button
                        onClick={() =>
                          openCollection({
                            id: `dj_shared_${pl.id}`,
                            kind: 'shared',
                            sourceId: pl.id,
                            title: pl.name,
                            subtitle: `${pl.tracks.length} canciones · DJ ${pl.djUser.username || pl.djUser.name}`,
                            groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                          })
                        }
                        className="w-11 h-11 rounded-lg theme-soft flex items-center justify-center"
                      >
                        <Icon name="queue_music" className="text-xtreme-green" />
                      </button>
                      <button
                        onClick={() =>
                          openCollection({
                            id: `dj_shared_${pl.id}`,
                            kind: 'shared',
                            sourceId: pl.id,
                            title: pl.name,
                            subtitle: `${pl.tracks.length} canciones · DJ ${pl.djUser.username || pl.djUser.name}`,
                            groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                          })
                        }
                        className="flex-1 min-w-0 text-left"
                      >
                        <p className="font-bold truncate">{pl.name}</p>
                        <p className="text-xs text-gray-400 truncate">{visibleTracks.length} canciones · DJ {pl.djUser.username || pl.djUser.name}</p>
                        {!pl.canPlay && (
                          <span className="inline-flex mt-1 items-center rounded-full bg-amber-500/15 border border-amber-400/30 text-amber-300 text-[10px] px-2 py-0.5 font-semibold">
                            pendiente por aprobacion del DJ: {pl.djUser.username || pl.djUser.name}
                          </span>
                        )}
                      </button>
                      <button
                        onClick={() => {
                          if (!pl.canPlay) return showToast(`pendiente por aprobacion del DJ: ${pl.djUser.username || pl.djUser.name}`)
                          if (!pl.tracks.length) return
                          currentTrack?.id === pl.tracks[0].id ? togglePlay() : play(pl.tracks[0], pl.tracks)
                        }}
                        className="w-11 h-11 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center transition-transform active:scale-95"
                      >
                        <Icon name={currentTrack?.id === pl.tracks[0]?.id && isPlaying ? 'pause' : 'play_arrow'} className="text-[30px]" />
                      </button>
                      <ActionsDropdown
                        open={openActionsMenuId === `dj-shared:${pl.id}`}
                        onToggle={() =>
                          setOpenActionsMenuId((prev) => (prev === `dj-shared:${pl.id}` ? null : `dj-shared:${pl.id}`))
                        }
                      >
                        <button
                          onClick={async () => {
                            setOpenActionsMenuId(null)
                            if (!pl.canPlay) return showToast(`pendiente por aprobacion del DJ: ${pl.djUser.username || pl.djUser.name}`)
                            if (!pl.tracks.length) return
                            const pending = pl.tracks.filter((track) => !cachedTrackIds[track.id])
                            if (!pending.length) return showToast('Pista ya disponible offline')
                            try {
                              await downloadManyTracksOffline(pending)
                              const updates: Record<string, boolean> = {}
                              for (const track of pending) {
                                // eslint-disable-next-line no-await-in-loop
                                updates[track.id] = await isTrackCached(track)
                              }
                              setCachedTrackIds((prev) => ({ ...prev, ...updates }))
                              const completed = pending.every((track) => updates[track.id])
                              showToast(completed ? 'Pista disponible offline' : 'Algunas canciones no se descargaron')
                            } catch {
                              showToast('No se pudo descargar offline')
                            }
                          }}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                        >
                          <Icon name="download" className="text-white" />
                          <span>Descargar</span>
                        </button>
                        <button
                          onClick={() => {
                            setOpenActionsMenuId(null)
                            if (!pl.canPlay) return showToast(`pendiente por aprobacion del DJ: ${pl.djUser.username || pl.djUser.name}`)
                            setShareTarget({ type: 'dj_sold', id: pl.playlistId || pl.id, name: pl.name, ownerUserId: pl.djUser.id })
                          }}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                        >
                          <Icon name="send" className="text-xtreme-green" />
                          <span>Compartir</span>
                        </button>
                      </ActionsDropdown>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {(filter === 'Todos' || filter === 'Compartidas') && (
        <div className="px-4 mb-6">
          <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Compartidas contigo</h3>
          {sharedPlaylists.length === 0 ? (
            <p className="text-sm text-gray-500">Aún no has aceptado playlists compartidas.</p>
          ) : (
            <div className={viewMode === 'grid' ? 'grid grid-cols-2 gap-2' : 'space-y-1'}>
              {sharedPlaylists.filter((pl) => collectionMatchesQuery(pl.name, pl.tracks)).map((pl) => {
                const visibleTracks = filterTracksByQuery(pl.tracks)
                return (
                  <LongPressPinRow
                    key={pl.id}
                    isPinned={pl.isPinned}
                    onPin={async (isPinned) => {
                      try {
                        await setSharedPlaylistPinned(pl.id, isPinned)
                        showToast(isPinned ? 'Compartida fijada' : 'Compartida desfijada')
                      } catch {
                        showToast('No se pudo fijar compartida')
                      }
                    }}
                  >
                    {viewMode === 'grid' ? (
                      <button
                        onClick={() =>
                          openCollection({
                            id: pl.id,
                            kind: 'shared',
                            sourceId: pl.id,
                            title: pl.name,
                            subtitle: `${pl.tracks.length} canciones · Compartida`,
                            groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                          })
                        }
                        className="w-full rounded-xl p-4 text-left theme-surface theme-pressable min-h-[124px]"
                      >
                        <div className="w-12 h-12 rounded-lg theme-soft flex items-center justify-center mb-3">
                          <Icon name="folder_shared" className="text-xtreme-green text-xl" />
                        </div>
                        <p className="font-bold truncate">{pl.name}</p>
                        <p className="text-xs text-gray-400">{visibleTracks.length} canciones</p>
                      </button>
                    ) : (
                      <div className="rounded-xl theme-pressable mb-1">
                        <div className="flex items-center gap-3 p-3">
                          <button
                            onClick={() =>
                              openCollection({
                                id: pl.id,
                                kind: 'shared',
                                sourceId: pl.id,
                                title: pl.name,
                                subtitle: `${pl.tracks.length} canciones · Compartida`,
                                groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                              })
                            }
                            className="w-11 h-11 rounded-lg theme-soft flex items-center justify-center"
                          >
                            <Icon
                              name={pl.type === 'UPLOAD' ? 'folder_shared' : 'share'}
                              className="text-xtreme-green"
                            />
                          </button>
                          <button
                            onClick={() =>
                              openCollection({
                                id: pl.id,
                                kind: 'shared',
                                sourceId: pl.id,
                                title: pl.name,
                                subtitle: `${pl.tracks.length} canciones · Compartida`,
                                groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                              })
                            }
                            className="flex-1 min-w-0 text-left"
                          >
                            <p className="font-bold truncate">{pl.name}</p>
                            <p className="text-xs text-gray-400 truncate">
                              {visibleTracks.length} canciones · Compartida por {pl.fromUser.name}
                            </p>
                          </button>
                          <button
                            onClick={() => {
                              if (!pl.tracks.length) return
                              currentTrack?.id === pl.tracks[0].id ? togglePlay() : play(pl.tracks[0], pl.tracks)
                            }}
                            className="w-11 h-11 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center transition-transform active:scale-95"
                          >
                            <Icon name={currentTrack?.id === pl.tracks[0]?.id && isPlaying ? 'pause' : 'play_arrow'} className="text-[30px]" />
                          </button>
                          <ActionsDropdown
                            open={openActionsMenuId === `shared:${pl.id}`}
                            onToggle={() =>
                              setOpenActionsMenuId((prev) => (prev === `shared:${pl.id}` ? null : `shared:${pl.id}`))
                            }
                          >
                            <button
                              onClick={async () => {
                                setOpenActionsMenuId(null)
                                try {
                                  await setSharedPlaylistPinned(pl.id, !pl.isPinned)
                                  showToast(!pl.isPinned ? 'Compartida fijada' : 'Compartida desfijada')
                                } catch {
                                  showToast('No se pudo fijar compartida')
                                }
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name={'push_pin'} className={pl.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                              <span>{pl.isPinned ? 'Desfijar' : 'Fijar'}</span>
                            </button>
                            <button
                              onClick={async () => {
                                setOpenActionsMenuId(null)
                                if (!pl.tracks.length) return
                                const pending = pl.tracks.filter((track) => !cachedTrackIds[track.id])
                                if (!pending.length) return showToast('Playlist ya disponible offline')
                                try {
                                  await downloadManyTracksOffline(pending)
                                  const updates: Record<string, boolean> = {}
                                  for (const track of pending) {
                                    // eslint-disable-next-line no-await-in-loop
                                    updates[track.id] = await isTrackCached(track)
                                  }
                                  setCachedTrackIds((prev) => ({ ...prev, ...updates }))
                                  const completed = pending.every((track) => updates[track.id])
                                  showToast(completed ? 'Playlist disponible offline' : 'Algunas canciones no se descargaron')
                                } catch {
                                  showToast('No se pudo descargar offline')
                                }
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name="download" className="text-white" />
                              <span>Descargar</span>
                            </button>
                          </ActionsDropdown>
                        </div>
                      </div>
                    )}
                  </LongPressPinRow>
                )
              })}
            </div>
          )}
        </div>
      )}

      {(filter === 'Todos' || filter === 'Mixes') && (
        <div className="px-4 mb-6">
          <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Mixes guardados</h3>
          {savedMixes.filter((mix) => !mix.isClipMix).length === 0 ? (
            <p className="text-sm text-gray-500">No tienes mixes guardados.</p>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={({ active, over }) => {
                if (!over) return
                onReorderMixFolders(String(active.id), String(over.id))
              }}
            >
              <SortableContext items={savedMixes.filter((mix) => !mix.isClipMix).map((mix) => mix.id)} strategy={verticalListSortingStrategy}>
                <div className={viewMode === 'grid' ? 'grid grid-cols-2 gap-2' : 'space-y-1'}>
                  {savedMixes
                    .filter((mix) => !mix.isClipMix)
                    .filter((mix) => collectionMatchesQuery(mix.name, getTracksForMixPlayback(mix)))
                    .map((mix) => {
                      const mixDisplayTracks = getTracksForMixPlayback(mix)
                      const visibleMixTracks = mixDisplayTracks.filter((track) => trackMatchesQuery(track))
                      return (
                        <SortableRow key={mix.id} id={mix.id}>
                          {({ attributes, listeners }) => (
                            <LongPressPinRow isPinned={mix.isPinned} onPin={(isPinned) => pinMix(mix.id, isPinned)}>
                              {viewMode === 'grid' ? (
                                <div className="w-full rounded-xl p-4 text-left theme-surface theme-pressable min-h-[124px]">
                                  <div className="flex items-start justify-between mb-3">
                                    <div className="w-12 h-12 rounded-lg theme-soft flex items-center justify-center">
                                      <Icon name="folder" className="text-xtreme-green text-xl" />
                                    </div>
                                    <ActionsDropdown
                                      open={openActionsMenuId === `mix:${mix.id}`}
                                      onToggle={() =>
                                        setOpenActionsMenuId((prev) => (prev === `mix:${mix.id}` ? null : `mix:${mix.id}`))
                                      }
                                    >
                                      <button
                                        onClick={() => {
                                          setOpenActionsMenuId(null)
                                          setShareTarget({ type: 'mix', id: mix.id, name: mix.name })
                                        }}
                                        className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                      >
                                        <Icon name="send" className="text-xtreme-green" />
                                        <span>Compartir</span>
                                      </button>
                                      <button
                                        onClick={async () => {
                                          setOpenActionsMenuId(null)
                                          const tracks = getTracksForMixPlayback(mix)
                                          const pending = tracks.filter((track) => !cachedTrackIds[track.id])
                                          if (!pending.length) return showToast('Mix ya disponible offline')
                                          try {
                                            await downloadManyTracksOffline(pending)
                                            const updates: Record<string, boolean> = {}
                                            for (const track of pending) {
                                              // eslint-disable-next-line no-await-in-loop
                                              updates[track.id] = await isTrackCached(track)
                                            }
                                            setCachedTrackIds((prev) => ({ ...prev, ...updates }))
                                            const completed = pending.every((track) => updates[track.id])
                                            showToast(completed ? 'Mix disponible offline' : 'Algunas canciones no se descargaron')
                                          } catch {
                                            showToast('No se pudo descargar offline')
                                          }
                                        }}
                                        className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                      >
                                        <Icon name="download" className="text-white" />
                                        <span>Descargar</span>
                                      </button>
                                      {!mix.isClipMix && (
                                        <button
                                          onClick={() => {
                                            setOpenActionsMenuId(null)
                                            openSavedMixCollection(mix)
                                            window.setTimeout(() => {
                                              initMixClipDrafts()
                                              setMixClipOpen(true)
                                            }, 0)
                                          }}
                                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                        >
                                          <Icon name="content_cut" className="text-xtreme-green" />
                                          <span>Recortar</span>
                                        </button>
                                      )}
                                      <button
                                        onClick={() => {
                                          setOpenActionsMenuId(null)
                                          void pinMix(mix.id, !mix.isPinned)
                                        }}
                                        className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                      >
                                        <Icon name={'push_pin'} className={mix.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                                        <span>{mix.isPinned ? 'Desfijar' : 'Fijar'}</span>
                                      </button>
                                      <button
                                        onClick={async () => {
                                          setOpenActionsMenuId(null)
                                          const token = useAuthStore.getState().token
                                          const res = await fetch(getApiUrl(`/mixer/${mix.id}`), {
                                            method: 'DELETE',
                                            headers: { Authorization: `Bearer ${token}` },
                                          })
                                          if (!res.ok) return showToast('No se pudo eliminar mix')
                                          setSavedMixes((prev) => prev.filter((m) => m.id !== mix.id))
                                          showToast('Mix eliminado')
                                        }}
                                        className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                                      >
                                        <Icon name="delete_outline" className="text-red-300" />
                                        <span>Eliminar</span>
                                      </button>
                                    </ActionsDropdown>
                                  </div>
                                  <button
                                    onClick={(e) => e.stopPropagation()}
                                    className="mb-2 text-gray-400 hover:text-white touch-manipulation"
                                    title="Ordenar carpeta"
                                    {...attributes}
                                    {...listeners}
                                  >
                                    <Icon name="drag_indicator" className="text-lg" />
                                  </button>
                                  <button onClick={() => openSavedMixCollection(mix)} className="w-full text-left">
                                    <p className="font-semibold truncate">{mix.name}</p>
                                    <p className="text-xs text-gray-400">{visibleMixTracks.length} canciones</p>
                                  </button>
                                </div>
                              ) : (
                                <div className="rounded-xl theme-pressable mb-1">
                                  <div className="flex items-center gap-3 p-3">
                                    <button
                                      onClick={() => openSavedMixCollection(mix)}
                                      className="w-11 h-11 rounded-lg theme-soft flex items-center justify-center"
                                    >
                                      <Icon name="library_music" className="text-xtreme-green" />
                                    </button>
                                    <button onClick={() => openSavedMixCollection(mix)} className="flex-1 min-w-0 text-left">
                                      <p className="font-semibold truncate flex items-center gap-1">
                                        {mix.isClipMix && <Icon name="content_cut" className="text-sm text-xtreme-green" />}
                                        <span className="truncate">{mix.name}</span>
                                      </p>
                                      <p className="text-xs text-gray-400">{visibleMixTracks.length} canciones</p>
                                    </button>
                                    <button
                                      onClick={(e) => e.stopPropagation()}
                                      className="text-gray-500 hover:text-white touch-manipulation"
                                      title="Ordenar carpeta"
                                      {...attributes}
                                      {...listeners}
                                    >
                                      <Icon name="drag_indicator" className="text-lg" />
                                    </button>
                                    <button
                                      onClick={() => loadSavedMix(mix)}
                                      className="w-11 h-11 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center transition-transform active:scale-95"
                                    >
                                      <Icon name="play_arrow" className="text-[30px]" />
                                    </button>
                                    <ActionsDropdown
                                      open={openActionsMenuId === `mix:${mix.id}`}
                                      onToggle={() =>
                                        setOpenActionsMenuId((prev) => (prev === `mix:${mix.id}` ? null : `mix:${mix.id}`))
                                      }
                                    >
                                      <button
                                        onClick={() => {
                                          setOpenActionsMenuId(null)
                                          setShareTarget({ type: 'mix', id: mix.id, name: mix.name })
                                        }}
                                        className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                      >
                                        <Icon name="send" className="text-xtreme-green" />
                                        <span>Compartir</span>
                                      </button>
                                      <button
                                        onClick={async () => {
                                          setOpenActionsMenuId(null)
                                          const tracks = getTracksForMixPlayback(mix)
                                          const pending = tracks.filter((track) => !cachedTrackIds[track.id])
                                          if (!pending.length) return showToast('Mix ya disponible offline')
                                          try {
                                            await downloadManyTracksOffline(pending)
                                            const updates: Record<string, boolean> = {}
                                            for (const track of pending) {
                                              // eslint-disable-next-line no-await-in-loop
                                              updates[track.id] = await isTrackCached(track)
                                            }
                                            setCachedTrackIds((prev) => ({ ...prev, ...updates }))
                                            const completed = pending.every((track) => updates[track.id])
                                            showToast(completed ? 'Mix disponible offline' : 'Algunas canciones no se descargaron')
                                          } catch {
                                            showToast('No se pudo descargar offline')
                                          }
                                        }}
                                        className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                      >
                                        <Icon name="download" className="text-white" />
                                        <span>Descargar</span>
                                      </button>
                                      {!mix.isClipMix && (
                                        <button
                                          onClick={() => {
                                            setOpenActionsMenuId(null)
                                            openSavedMixCollection(mix)
                                            window.setTimeout(() => {
                                              initMixClipDrafts()
                                              setMixClipOpen(true)
                                            }, 0)
                                          }}
                                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                        >
                                          <Icon name="content_cut" className="text-xtreme-green" />
                                          <span>Recortar</span>
                                        </button>
                                      )}
                                      <button
                                        onClick={() => {
                                          setOpenActionsMenuId(null)
                                          void pinMix(mix.id, !mix.isPinned)
                                        }}
                                        className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                      >
                                        <Icon name={'push_pin'} className={mix.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                                        <span>{mix.isPinned ? 'Desfijar' : 'Fijar'}</span>
                                      </button>
                                      <button
                                        onClick={() => void deleteSavedMix(mix.id)}
                                        className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                                      >
                                        <Icon name="delete_outline" className="text-red-300" />
                                        <span>Eliminar</span>
                                      </button>
                                    </ActionsDropdown>
                                  </div>
                                </div>
                              )}
                            </LongPressPinRow>
                          )}
                        </SortableRow>
                      )
                    })}
                </div>
              </SortableContext>
            </DndContext>
          )}
        </div>
      )}

      {(filter === 'Todos' || filter === 'Mixes') && savedMixes.some((mix) => mix.isClipMix) && (
        <div className="px-4 mb-6">
          <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Recortes</h3>
          <div className={viewMode === 'grid' ? 'grid grid-cols-2 gap-2' : 'space-y-1'}>
            {savedMixes
              .filter((mix) => mix.isClipMix)
              .map((mix) => {
                const clipTracks = getTracksForMixPlayback(mix).filter((track) => trackMatchesQuery(track))
                return viewMode === 'grid' ? (
                  <div key={`clips-section:${mix.id}`} className="w-full rounded-xl p-4 text-left theme-surface theme-pressable min-h-[124px]">
                    <div className="flex items-start justify-between mb-3">
                      <div className="w-12 h-12 rounded-lg theme-soft flex items-center justify-center">
                        <Icon name="content_cut" className="text-xtreme-green text-xl" />
                      </div>
                      <ActionsDropdown
                        open={openActionsMenuId === `clip:${mix.id}`}
                        onToggle={() =>
                          setOpenActionsMenuId((prev) => (prev === `clip:${mix.id}` ? null : `clip:${mix.id}`))
                        }
                      >
                        <button
                          onClick={() => {
                            setOpenActionsMenuId(null)
                            openSavedMixCollection(mix)
                          }}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                        >
                          <Icon name="library_music" className="text-xtreme-green" />
                          <span>Abrir</span>
                        </button>
                        <button
                          onClick={() => {
                            setOpenActionsMenuId(null)
                            void pinMix(mix.id, !mix.isPinned)
                          }}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                        >
                          <Icon name={'push_pin'} className={mix.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                          <span>{mix.isPinned ? 'Desfijar' : 'Fijar'}</span>
                        </button>
                        <button
                          onClick={() => void deleteSavedMix(mix.id)}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                        >
                          <Icon name="delete_outline" className="text-red-300" />
                          <span>Eliminar</span>
                        </button>
                      </ActionsDropdown>
                    </div>
                    <button onClick={() => openSavedMixCollection(mix)} className="w-full text-left">
                      <p className="font-semibold truncate">{mix.name}</p>
                      <p className="text-xs text-gray-400">{clipTracks.length} canciones</p>
                    </button>
                  </div>
                ) : (
                  <div key={`clips-section:${mix.id}`} className="rounded-xl theme-pressable mb-1">
                    <div className="flex items-center gap-3 p-3">
                      <button
                        onClick={() => openSavedMixCollection(mix)}
                        className="w-11 h-11 rounded-lg theme-soft flex items-center justify-center"
                      >
                        <Icon name="content_cut" className="text-xtreme-green" />
                      </button>
                      <button onClick={() => openSavedMixCollection(mix)} className="flex-1 min-w-0 text-left">
                        <p className="font-semibold truncate">{mix.name}</p>
                        <p className="text-xs text-gray-400">{clipTracks.length} canciones</p>
                      </button>
                      <button
                        onClick={() => loadSavedMix(mix)}
                        className="w-11 h-11 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center transition-transform active:scale-95"
                      >
                        <Icon name="play_arrow" className="text-[30px]" />
                      </button>
                      <ActionsDropdown
                        open={openActionsMenuId === `clip:${mix.id}`}
                        onToggle={() =>
                          setOpenActionsMenuId((prev) => (prev === `clip:${mix.id}` ? null : `clip:${mix.id}`))
                        }
                      >
                        <button
                          onClick={() => {
                            setOpenActionsMenuId(null)
                            openSavedMixCollection(mix)
                          }}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                        >
                          <Icon name="library_music" className="text-xtreme-green" />
                          <span>Abrir</span>
                        </button>
                        <button
                          onClick={() => {
                            setOpenActionsMenuId(null)
                            void pinMix(mix.id, !mix.isPinned)
                          }}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                        >
                          <Icon name={'push_pin'} className={mix.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                          <span>{mix.isPinned ? 'Desfijar' : 'Fijar'}</span>
                        </button>
                        <button
                          onClick={() => void deleteSavedMix(mix.id)}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                        >
                          <Icon name="delete_outline" className="text-red-300" />
                          <span>Eliminar</span>
                        </button>
                      </ActionsDropdown>
                    </div>
                  </div>
                )
              })}
          </div>
        </div>
      )}

      {showCreate && (
        <div className="fixed inset-0 z-[95] flex flex-col justify-end">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowCreate(false)} />
          <div className="relative liquid-glass-strong rounded-t-2xl p-5 pb-[calc(max(env(safe-area-inset-bottom),12px)+130px)]">
            <h3 className="font-bold text-lg mb-4">Nueva Playlist</h3>
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && createList()}
              placeholder="Nombre de la playlist..."
              className="w-full bg-[#222] rounded-lg px-4 py-3 border border-gray-700 focus:border-xtreme-green outline-none mb-4"
            />
            <div className="flex items-center gap-2 mb-4">
              <button
                onClick={() => setNewPlaylistPublic(false)}
                className={`px-3 py-1.5 rounded-full text-xs font-bold ${!newPlaylistPublic ? 'bg-white text-black' : 'bg-[#2a2a2a] text-gray-200'}`}
              >
                Privada
              </button>
              <button
                onClick={() => setNewPlaylistPublic(true)}
                className={`px-3 py-1.5 rounded-full text-xs font-bold ${newPlaylistPublic ? 'bg-xtreme-green text-black' : 'bg-[#2a2a2a] text-gray-200'}`}
              >
                Pública
              </button>
            </div>
            <button onClick={createList} disabled={!newName.trim()} className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-50">
              Crear
            </button>
          </div>
        </div>
      )}

      {showUpload && (
        <div className="fixed inset-0 z-[160] flex flex-col justify-end">
          <div className="absolute inset-0 bg-black/60" onClick={() => {
            setShowUpload(false)
            setUploadTarget('uploaded')
            setDjCreateSource('upload')
            setDjLibrarySource('LIKED')
            setSelectedSourcePlaylistId('')
            setSelectedLibraryTrackIds([])
          }} />
          <div className="relative liquid-glass-strong rounded-t-2xl p-5 pb-[calc(max(env(safe-area-inset-bottom),12px)+180px)] max-h-[88vh] overflow-y-auto no-scrollbar">
            <h3 className="font-bold text-lg mb-4">{uploadTarget === 'dj_sold' ? 'Crear Pista' : 'Subir playlist'}</h3>
            {canViewDjSold && (
              <div className="flex items-center gap-2 mb-3">
                <button
                  onClick={() => {
                    setUploadTarget('uploaded')
                    setDjCreateSource('upload')
                  }}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold ${uploadTarget === 'uploaded' ? 'bg-white text-black' : 'bg-[#2a2a2a] text-gray-200'}`}
                >
                  Playlist local
                </button>
                <button
                  onClick={() => {
                    setUploadTarget('dj_sold')
                    setDjCreateSource('upload')
                  }}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold ${uploadTarget === 'dj_sold' ? 'bg-xtreme-green text-black' : 'bg-[#2a2a2a] text-gray-200'}`}
                >
                  Pista DJ
                </button>
              </div>
            )}
            <input
              value={uploadName}
              onChange={(e) => setUploadName(e.target.value)}
              placeholder={uploadTarget === 'dj_sold' ? 'Nombre de la pista vendida' : 'Nombre de la playlist'}
              className="w-full bg-[#222] rounded-lg px-4 py-3 border border-gray-700 focus:border-xtreme-green outline-none mb-3"
            />
            {uploadTarget === 'dj_sold' && (
              <div className="flex items-center gap-2 mb-3">
                <button
                  onClick={() => setDjCreateSource('upload')}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold ${djCreateSource === 'upload' ? 'bg-xtreme-green text-black' : 'bg-[#2a2a2a] text-gray-200'}`}
                >
                  Subir pista
                </button>
                <button
                  onClick={() => setDjCreateSource('library')}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold ${djCreateSource === 'library' ? 'bg-xtreme-green text-black' : 'bg-[#2a2a2a] text-gray-200'}`}
                >
                  Biblioteca
                </button>
              </div>
            )}
            {(uploadTarget !== 'dj_sold' || djCreateSource === 'upload') && (
              <>
                <input
                  type="file"
                  accept=".mp3,.mp4,audio/mpeg,audio/mp4,video/mp4"
                  multiple
                  onChange={(e) =>
                    setUploadFiles((prev) => {
                      const incoming = Array.from(e.target.files || [])
                      const byName = new Map<string, File>()
                        ;[...prev, ...incoming].forEach((file) => byName.set(`${file.name}:${file.size}:${file.lastModified}`, file))
                      return Array.from(byName.values())
                    })
                  }
                  className="w-full text-sm text-gray-300 mb-4"
                />
                <p className="text-xs text-gray-500 mb-4">
                  {uploadFiles.length} archivos seleccionados.
                  {uploadTarget === 'dj_sold'
                    ? ' Se subiran directamente a Mis pistas.'
                    : ' Se guardaran local y luego podras sincronizar.'}
                </p>
              </>
            )}
            {uploadTarget === 'dj_sold' && djCreateSource === 'library' && (
              <div className="mb-4">
                <div className="flex items-center gap-2 mb-3">
                  <button
                    onClick={() => setDjLibrarySource('LIKED')}
                    className={`px-3 py-1.5 rounded-full text-xs font-bold ${djLibrarySource === 'LIKED' ? 'bg-white text-black' : 'bg-[#2a2a2a] text-gray-200'}`}
                  >
                    Me gusta
                  </button>
                  <button
                    onClick={() => setDjLibrarySource('PLAYLIST')}
                    className={`px-3 py-1.5 rounded-full text-xs font-bold ${djLibrarySource === 'PLAYLIST' ? 'bg-white text-black' : 'bg-[#2a2a2a] text-gray-200'}`}
                  >
                    Playlists
                  </button>
                  <button
                    onClick={() => setDjLibrarySource('UPLOADED')}
                    className={`px-3 py-1.5 rounded-full text-xs font-bold ${djLibrarySource === 'UPLOADED' ? 'bg-white text-black' : 'bg-[#2a2a2a] text-gray-200'}`}
                  >
                    Subidas
                  </button>
                </div>
                {djLibrarySource === 'PLAYLIST' && (
                  <select
                    value={selectedSourcePlaylistId}
                    onChange={(e) => setSelectedSourcePlaylistId(e.target.value)}
                    className="w-full mb-3 bg-[#222] rounded-lg px-3 py-2 border border-gray-700 focus:border-xtreme-green outline-none text-sm"
                  >
                    <option value="">Elige una playlist</option>
                    {playlists.map((playlist) => (
                      <option key={playlist.id} value={playlist.id}>
                        {playlist.name} ({playlist.tracks.length})
                      </option>
                    ))}
                  </select>
                )}
                <div className="max-h-56 overflow-y-auto no-scrollbar space-y-2 rounded-lg border border-gray-800 p-2">
                  {libraryCandidateTracks.length === 0 ? (
                    <p className="text-xs text-gray-500 px-1 py-2">No hay canciones disponibles.</p>
                  ) : (
                    libraryCandidateTracks.map((track) => {
                      const checked = selectedLibraryTrackIds.includes(track.id)
                      return (
                        <button
                          key={track.id}
                          type="button"
                          onClick={() => toggleLibraryTrackSelection(track.id)}
                          className={`w-full text-left rounded-lg px-3 py-2 border ${checked ? 'border-xtreme-green bg-xtreme-green/10' : 'border-gray-800 theme-soft'} flex items-center justify-between gap-3`}
                        >
                          <div className="min-w-0">
                            <p className="text-sm text-white truncate">{track.title}</p>
                            <p className="text-xs text-gray-400 truncate">{track.channel || 'Sin canal'} · {formatTrackMeta(track)}</p>
                          </div>
                          <Icon
                            name={checked ? 'check_circle' : 'radio_button_unchecked'}
                            className={checked ? 'text-xtreme-green text-[20px]' : 'text-gray-500 text-[20px]'}
                          />
                        </button>
                      )
                    })
                  )}
                </div>
                <p className="text-xs text-gray-500 mt-2">
                  {selectedLibraryTrackIds.length} canciones marcadas.
                </p>
              </div>
            )}
            <div className="sticky bottom-0 pt-3 pb-1 bg-[color:var(--bg-elevated)]/88 backdrop-blur-sm rounded-xl">
              <button
                onClick={saveUploadDraft}
                disabled={uploadSubmitting}
                className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-60"
              >
                {uploadSubmitting ? (
                  <span className="inline-flex items-center justify-center gap-2">
                    <Icon name="autorenew" className="animate-spin text-[18px]" />
                    <span>Subiendo...</span>
                  </span>
                ) : uploadTarget === 'dj_sold' ? 'Crear Pista' : 'Guardar localmente'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showProfileEdit && (
        <div className="fixed inset-0 z-[200] flex flex-col justify-end">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowProfileEdit(false)} />
          <div
            className="relative liquid-glass-strong rounded-t-2xl p-5 pb-[calc(max(env(safe-area-inset-bottom),10px)+65px)] max-h-[calc(100dvh-140px)] overflow-y-auto no-scrollbar overscroll-contain"
            style={{ marginBottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),0px) + 65px)' : 'max(env(safe-area-inset-bottom), 0px)' }}
          >
            <h3 className="font-bold text-lg mb-1">Editar perfil</h3>
            <p className="text-xs text-gray-400 mb-4">Usuario: {authUser?.name} {authUser?.lastName}</p>
            <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Rol</label>
            <input
              value={profileRoleLabel}
              readOnly
              className="w-full mt-1 mb-4 theme-soft text-gray-300 rounded-lg px-4 py-3 border border-gray-700 outline-none cursor-not-allowed"
            />
            <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Username</label>
            <input
              value={profileUsername}
              onChange={(e) => setProfileUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24))}
              placeholder="username"
              className="w-full mt-1 mb-4 bg-[#222] rounded-lg px-4 py-3 border border-gray-700 focus:border-xtreme-green outline-none"
            />
            <button onClick={() => void saveUsername()} className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl">
              Actualizar
            </button>
          </div>
        </div>
      )}

      {djSharePanel && (
        <div className="fixed inset-0 z-[95] flex flex-col justify-end">
          <div
            className="absolute inset-0 bg-black/70"
            onClick={() => {
              setDjSharePanel(null)
              setDjShareUsers([])
            }}
          />
          <div
            className="relative liquid-glass-strong rounded-t-2xl p-5 pb-[calc(max(env(safe-area-inset-bottom),10px)+65px)] max-h-[70vh] overflow-y-auto no-scrollbar overscroll-contain"
            style={{ marginBottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),0px) + 65px)' : 'max(env(safe-area-inset-bottom), 0px)' }}
          >
            <h3 className="font-bold text-lg mb-1">Aprobaciones de "{djSharePanel.playlistName}"</h3>
            <p className="text-xs text-gray-400 mb-3">Aprueba con check para permitir reproducción al instructor.</p>
            {djSharePanelLoading ? (
              <p className="text-sm text-gray-400">Cargando usuarios...</p>
            ) : djShareUsers.length === 0 ? (
              <p className="text-sm text-gray-500">Aún no has compartido esta pista.</p>
            ) : (
              <div className="space-y-2 list-end-safe">
                {djShareUsers.map((share) => {
                  const isPending = share.status === 'PENDING'
                  return (
                    <div key={share.id} className="rounded-xl bg-[#151821] border border-white/10 p-3 flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full theme-soft flex items-center justify-center shrink-0">
                        <Icon name="person" className="text-xtreme-blue" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold truncate">{share.toUser.name} {share.toUser.lastName}</p>
                        <p className="text-xs text-gray-400 truncate">{share.toUser.email}</p>
                        <p className="text-[11px] text-gray-500 truncate">
                          Compartido por: {share.fromUser.username || `${share.fromUser.name} ${share.fromUser.lastName}`}
                        </p>
                        <p className={`text-[11px] mt-1 ${share.status === 'APPROVED' ? 'text-xtreme-green' : share.status === 'REJECTED' ? 'text-red-300' : 'text-amber-300'}`}>
                          {share.status === 'APPROVED' ? 'Aprobada' : share.status === 'REJECTED' ? 'Rechazada' : 'Pendiente'}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={!isPending}
                          onClick={() => void handleDjShareApproval(share.id, 'approve')}
                          className="w-9 h-9 rounded-full bg-xtreme-green/20 text-xtreme-green flex items-center justify-center disabled:opacity-40"
                          title="Aprobar"
                        >
                          <Icon name="check" className="text-[18px]" />
                        </button>
                        <button
                          type="button"
                          disabled={!isPending}
                          onClick={() => void handleDjShareApproval(share.id, 'reject')}
                          className="w-9 h-9 rounded-full bg-red-500/20 text-red-300 flex items-center justify-center disabled:opacity-40"
                          title="Rechazar"
                        >
                          <Icon name="close" className="text-[18px]" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDjShareRevoke(share.id)}
                          className="w-9 h-9 rounded-full bg-red-700/20 text-red-400 flex items-center justify-center"
                          title="Quitar acceso"
                        >
                          <Icon name="remove_circle" className="text-[18px]" />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {shareTarget && (
        <div className="fixed inset-0 z-[220] flex flex-col justify-end">
          <div
            className="absolute inset-0 bg-black/70"
            onClick={() => {
              setShareTarget(null)
              setShareUserQuery('')
            }}
          />
          <div
            className="relative liquid-glass-strong rounded-t-2xl p-5 pb-[calc(max(env(safe-area-inset-bottom),10px)+65px)] max-h-[calc(100dvh-140px)] overflow-y-auto no-scrollbar overscroll-contain"
            style={{ marginBottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),0px) + 65px)' : 'max(env(safe-area-inset-bottom), 0px)' }}
          >
            <h3 className="font-bold text-lg mb-1">Compartir "{shareTarget.name}"</h3>
            <p className="text-xs text-gray-400 mb-3">Busca un usuario y selecciónalo para enviar de una vez.</p>
            <div className="mb-4 h-11 rounded-xl bg-[#1d2230]/70 border border-white/10 px-3 flex items-center gap-2">
              <Icon name="search" className="text-gray-300" />
              <input
                value={shareUserQuery}
                onChange={(e) => setShareUserQuery(e.target.value)}
                placeholder="Buscar por nombre o correo"
                className="flex-1 bg-transparent outline-none text-sm placeholder:text-gray-400"
              />
            </div>
            {filteredShareUsers.map((u) => (
              <button
                key={u.id}
                onClick={() => doShare(u.id)}
                className="w-full flex items-center gap-3 p-3 rounded-xl hover:bg-[#1a1f27] text-left"
              >
                <div className="w-10 h-10 rounded-full theme-soft flex items-center justify-center">
                  <Icon name="person" className="text-xtreme-blue" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold truncate">{u.name} {u.lastName}</p>
                  <p className="text-xs text-gray-400 truncate">
                    {u.email}{u.username ? ` · @${u.username}` : ''}
                  </p>
                </div>
                <Icon name="send" className="text-xtreme-green" />
              </button>
            ))}
            <div className="h-10" />
            {!shareUserQuery.trim() && <p className="text-sm text-gray-500">Escribe para buscar usuarios.</p>}
            {shareUserQuery.trim() && filteredShareUsers.length === 0 && <p className="text-sm text-gray-500">No hay coincidencias.</p>}
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-28 left-1/2 -translate-x-1/2 theme-soft text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[70] fade-in-up">
          {appendTarget && appendProgress > 0 && appendProgress < 100
            ? `${toast} (${appendProgress}%)`
            : toast}
        </div>
      )}

      {appendTarget && appendProgress > 0 && appendProgress < 100 && (
        <div className="fixed bottom-40 left-1/2 -translate-x-1/2 bg-[#141414] border border-gray-700 text-white text-xs font-semibold px-4 py-2 rounded-full shadow-xl z-[70]">
          Subiendo canciones... {appendProgress}%
        </div>
      )}

      <BpmEditorSheet
        open={!!bpmEditor}
        title="Editar BPM"
        subtitle={
          activeCollection?.groups
            .flatMap((group) => group.tracks)
            .find((track) => bpmEditor && isTrackMatchId(track, bpmEditor.trackId))
            ?.title || ''
        }
        initialBpm={bpmEditor?.bpm || DEFAULT_BPM}
        onClose={() => setBpmEditor(null)}
        onSave={(bpm) => {
          if (!bpmEditor) return
          updateBpm(bpmEditor.trackId, bpm)
          setBpmEditor(null)
        }}
      />

    </div>
  )
}
