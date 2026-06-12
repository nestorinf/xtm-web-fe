import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLibraryStore } from '../stores/libraryStore'
import { audioA, audioB, usePlayerStore } from '../stores/playerStore'
import { useLocalStore } from '../stores/localStore'
import { useAuthStore } from '../stores/authStore'
import { useLocation, useNavigate } from 'react-router-dom'
import type { DjSoldShareItem, Track, TrackPromotionItem } from '../stores/libraryStore'
import { downloadManyTracksOffline, downloadTrackOffline } from '../utils/download'
import { fetchTrackObjectUrlForPlayback, isTrackCached } from '../audioCache'
import { getApiUrl } from '../config'
import { getEffectiveTrackBpm, setStoredTrackBpm } from '../utils/bpmStore'
import { formatTrackMeta, getTrackBpmValue } from '../utils/trackMeta'
import BpmEditorSheet from '../components/BpmEditorSheet'
import { DndContext, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core'
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import DatePicker from 'react-datepicker'
import 'react-datepicker/dist/react-datepicker.css'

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

// DJ albums are a frontend-only (simulated) grouping layer ON TOP of djSold
// playlists (the "carpetas"). Persisted locally until backend support exists:
// Álbum → Carpeta(djSold) → Pistas.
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
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; openUp: boolean } | null>(null)

  useEffect(() => {
    if (!open) return
    const updatePos = () => {
      const trigger = triggerRef.current
      if (!trigger) return
      const rect = trigger.getBoundingClientRect()
      const menuWidth = 220
      const left = Math.min(window.innerWidth - menuWidth - 8, Math.max(8, rect.right - menuWidth))
      // Open downward by default; flip up only when there isn't enough room below
      // (and there is more room above). Prevents the menu from getting cut off at the top.
      const spaceBelow = window.innerHeight - rect.bottom
      const spaceAbove = rect.top
      const openUp = spaceBelow < 240 && spaceAbove > spaceBelow
      const top = openUp ? Math.max(8, rect.top - 6) : rect.bottom + 6
      setMenuPos({ top, left, openUp })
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
          style={{ top: menuPos.top, left: menuPos.left, transform: menuPos.openUp ? 'translateY(-100%)' : 'none' }}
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

const COLLECTION_CROSSFADE_OPTIONS = [0, 3, 5, 8, 10, 15, 20, 30]

const getCollectionCrossfadeScope = (collection?: CollectionView | null) => {
  if (!collection) return null
  if (collection.kind === 'liked') return 'liked'
  if (collection.kind === 'playlist') return `playlist:${collection.sourceId || collection.id}`
  if (collection.kind === 'uploaded') return `uploaded:${collection.sourceId || collection.id}`
  if (collection.kind === 'shared' && collection.id.startsWith('dj_sold_')) {
    return `dj-sold:${collection.sourceId || collection.id}`
  }
  if (collection.kind === 'shared') return `shared:${collection.sourceId || collection.id}`
  return null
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
  const playContinuous = usePlayerStore((s) => s.playContinuous)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const isPlayerExpanded = usePlayerStore((s) => s.isExpanded)
  const updateCurrentClipBounds = usePlayerStore((s) => s.updateCurrentClipBounds)
  const crossfadeSec = usePlayerStore((s) => s.crossfadeSec)
  const setCrossfadeSec = usePlayerStore((s) => s.setCrossfadeSec)
  const getCrossfadeSecForScope = usePlayerStore((s) => s.getCrossfadeSecForScope)
  const setCrossfadeSecForScope = usePlayerStore((s) => s.setCrossfadeSecForScope)
  const applyCrossfadeScope = usePlayerStore((s) => s.applyCrossfadeScope)

  const likedSongs = useLibraryStore((s) => s.likedSongs)
  const playlists = useLibraryStore((s) => s.playlists)
  const uploadedPlaylists = useLibraryStore((s) => s.uploadedPlaylists)
  const djSoldPlaylists = useLibraryStore((s) => s.djSoldPlaylists)
  const djSharedPlaylists = useLibraryStore((s) => s.djSharedPlaylists)
  const myPromotions = useLibraryStore((s) => s.myPromotions)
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
  const addToPlaylist = useLibraryStore((s) => s.addToPlaylist)
  const renamePlaylist = useLibraryStore((s) => s.renamePlaylist)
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
  const reorderDjSoldTracks = useLibraryStore((s) => s.reorderDjSoldTracks)
  const reorderUploadedTracks = useLibraryStore((s) => s.reorderUploadedTracks)
  const appendTracksToUploadedPlaylist = useLibraryStore((s) => s.appendTracksToUploadedPlaylist)
  const appendTracksToDjSoldPlaylist = useLibraryStore((s) => s.appendTracksToDjSoldPlaylist)
  const appendFilesToUploadDraft = useLibraryStore((s) => s.appendFilesToUploadDraft)
  const removeFileFromUploadDraft = useLibraryStore((s) => s.removeFileFromUploadDraft)
  const removeFileAtFromUploadDraft = useLibraryStore((s) => s.removeFileAtFromUploadDraft)
  const setUploadedPlaylistPinned = useLibraryStore((s) => s.setUploadedPlaylistPinned)
  const setSharedPlaylistPinned = useLibraryStore((s) => s.setSharedPlaylistPinned)
  const removeSharedPlaylist = useLibraryStore((s) => s.removeSharedPlaylist)
  const removeDjSharedPlaylist = useLibraryStore((s) => s.removeDjSharedPlaylist)
  const fetchUsers = useLibraryStore((s) => s.fetchUsers)
  const fetchSharedPlaylists = useLibraryStore((s) => s.fetchSharedPlaylists)
  const fetchUploadedPlaylists = useLibraryStore((s) => s.fetchUploadedPlaylists)
  const fetchDjSoldPlaylists = useLibraryStore((s) => s.fetchDjSoldPlaylists)
  const djAlbums = useLibraryStore((s) => s.djAlbums)
  const fetchDjAlbums = useLibraryStore((s) => s.fetchDjAlbums)
  const createDjAlbum = useLibraryStore((s) => s.createDjAlbum)
  const renameDjAlbum = useLibraryStore((s) => s.renameDjAlbum)
  const deleteDjAlbum = useLibraryStore((s) => s.deleteDjAlbum)
  const assignPlaylistToAlbum = useLibraryStore((s) => s.assignPlaylistToAlbum)
  const fetchDjSharedPlaylists = useLibraryStore((s) => s.fetchDjSharedPlaylists)
  const fetchMyPromotions = useLibraryStore((s) => s.fetchMyPromotions)
  const fetchPromotionSales = useLibraryStore((s) => s.fetchPromotionSales)
  const createPromotion = useLibraryStore((s) => s.createPromotion)
  const updatePromotion = useLibraryStore((s) => s.updatePromotion)
  const togglePromotionPropagate = useLibraryStore((s) => s.togglePromotionPropagate)
  const createEmptyDjSoldPlaylist = useLibraryStore((s) => s.createEmptyDjSoldPlaylist)
  const renameDjSoldPlaylist = useLibraryStore((s) => s.renameDjSoldPlaylist)
  const appendTracksToDjSoldPlaylistFromLibrary = useLibraryStore((s) => s.appendTracksToDjSoldPlaylistFromLibrary)
  const fetchDjSoldPlaylistShares = useLibraryStore((s) => s.fetchDjSoldPlaylistShares)
  const revokeDjSoldShare = useLibraryStore((s) => s.revokeDjSoldShare)
  const shareDjSoldPlaylist = useLibraryStore((s) => s.shareDjSoldPlaylist)
  const broadcastDjSoldPlaylistPublic = useLibraryStore((s) => s.broadcastDjSoldPlaylistPublic)
  const setDjSoldVisibility = useLibraryStore((s) => s.setDjSoldVisibility)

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
  const [albumCoverFile, setAlbumCoverFile] = useState<File | null>(null)
  const [albumCoverPreview, setAlbumCoverPreview] = useState<string>('')
  const [djSoldLoading, setDjSoldLoading] = useState(false)
  const [uploadSheetSwipeY, setUploadSheetSwipeY] = useState(0)
  const [uploadSheetDragging, setUploadSheetDragging] = useState(false)
  const uploadSheetStartYRef = useRef<number | null>(null)
  const [albumTitleEditing, setAlbumTitleEditing] = useState(false)
  const [albumTitleDraft, setAlbumTitleDraft] = useState('')
  const [playlistPickerTrack, setPlaylistPickerTrack] = useState<Track | null>(null)
  const [propagatePrompt, setPropagatePrompt] = useState<{ id: string; name: string } | null>(null)
  const [propagating, setPropagating] = useState(false)
  const [pickerSwipeY, setPickerSwipeY] = useState(0)
  const [pickerDragging, setPickerDragging] = useState(false)
  const pickerStartYRef = useRef<number | null>(null)
  // Álbum (backend) → Carpeta(djSold) → Pistas
  const [activeAlbumId, setActiveAlbumId] = useState<string | null>(null)
  const [djCreateKind, setDjCreateKind] = useState<'album' | 'carpeta'>('album')
  // Instructor: which shared-DJ album (group label) is currently open
  const [activeSharedAlbum, setActiveSharedAlbum] = useState<string | null>(null)
  const [djPlaylistVisibility, setDjPlaylistVisibility] = useState<'PRIVATE' | 'PUBLIC'>('PRIVATE')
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
  const [selectedShareUserIds, setSelectedShareUserIds] = useState<string[]>([])
  const [shareSubmitting, setShareSubmitting] = useState(false)
  const appendInputRef = useRef<HTMLInputElement | null>(null)
  const draftAppendInputRef = useRef<HTMLInputElement | null>(null)
  const [appendTarget, setAppendTarget] = useState<{ type: 'uploaded' | 'dj_sold'; id: string } | null>(null)
  const [draftAppendTargetId, setDraftAppendTargetId] = useState<string | null>(null)
  const [appendProgress, setAppendProgress] = useState(0)
  const [isAppending, setIsAppending] = useState(false)
  const [appendCount, setAppendCount] = useState(0)
  const [uploadingDjSoldPlaylistId, setUploadingDjSoldPlaylistId] = useState<string | null>(null)
  const [syncingDjSoldPlaylistId, setSyncingDjSoldPlaylistId] = useState<string | null>(null)
  const [deletingDjSoldPlaylistId, setDeletingDjSoldPlaylistId] = useState<string | null>(null)
  const [offlineDownloadKey, setOfflineDownloadKey] = useState<string | null>(null)
  const [offlineFailedTrackIds, setOfflineFailedTrackIds] = useState<Record<string, boolean>>({})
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
  const [collectionTitleEditor, setCollectionTitleEditor] = useState<{ value: string } | null>(null)
  const [collectionTitleSaving, setCollectionTitleSaving] = useState(false)
  // DJ: rename a carpeta from its 3-dots menu (bottom sheet with swipe-down).
  const [renameCarpeta, setRenameCarpeta] = useState<{ id: string; value: string } | null>(null)
  const [renameCarpetaSaving, setRenameCarpetaSaving] = useState(false)
  const [renameCarpetaError, setRenameCarpetaError] = useState('')
  const [renameSwipeY, setRenameSwipeY] = useState(0)
  const [renameDragging, setRenameDragging] = useState(false)
  const renameStartYRef = useRef<number | null>(null)
  const [collectionQuery, setCollectionQuery] = useState('')
  const [openActionsMenuId, setOpenActionsMenuId] = useState<string | null>(null)
  const [collectionCrossfadeOpen, setCollectionCrossfadeOpen] = useState(false)
  const [bpmEditor, setBpmEditor] = useState<{ trackId: string; bpm: number } | null>(null)
  const [mixClipOpen, setMixClipOpen] = useState(false)
  const [mixClipCrossfadeSec, setMixClipCrossfadeSec] = useState(10)
  const [mixClipSubmitting, setMixClipSubmitting] = useState(false)
  const [mixClipRendering, setMixClipRendering] = useState(false)
  const [mixClipDrafts, setMixClipDrafts] = useState<Record<string, { selected: boolean; expanded: boolean; startSec: number; endSec: number }>>({})
  const [promotionEditor, setPromotionEditor] = useState<{
    mode: 'create' | 'edit'
    promotionId?: string
    djSoldTrackId?: string
    djSoldPlaylistId: string
    title: string
    releaseDate: string
    endDate: string
    propagate: boolean
    active: boolean
    priceNow: string
    coverFile: File | null
    coverPreview: string
    originalTitle: string
    originalReleaseDate: string
    originalEndDate: string
    originalPriceNow: number
  } | null>(null)
  const [promotionEditorSaving, setPromotionEditorSaving] = useState(false)
  const [promotionRebroadcastPrompt, setPromotionRebroadcastPrompt] = useState<{ promotionId: string } | null>(null)
  const [promotionRebroadcastSubmitting, setPromotionRebroadcastSubmitting] = useState(false)
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } })
  )
  const authUser = useAuthStore((s) => s.user)
  const updateUsername = useAuthStore((s) => s.updateUsername)
  const isAdmin = authUser?.role === 'ADMINISTRADOR' || authUser?.role === 'ROOT'
  const isDj = authUser?.role === 'DJ'
  const canViewDjSold = isDj || isAdmin
  const canManageDjSold = isDj || isAdmin
  const canViewDjShared = authUser?.role === 'INSTRUCTOR' || isAdmin
  const canManagePromotions = isDj || isAdmin
  const hideUploadsAndMixes = ['ADMINISTRADOR', 'INSTRUCTOR', 'DJ'].includes(String(authUser?.role || ''))
  const canViewUploadsAndMixes = !hideUploadsAndMixes
  const profileRoleLabel =
    authUser?.role === 'ROOT'
      ? 'Root'
      : authUser?.role === 'ADMINISTRADOR'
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
    setCollectionTitleEditor(null)
  }, [filter, libraryQuery, activeCollection, location.pathname])

  useEffect(() => {
    if (!shareTarget) {
      setShareUserQuery('')
      setSelectedShareUserIds([])
      setShareSubmitting(false)
      return
    }
    if (shareTarget.type === 'dj_sold') {
      setSelectedShareUserIds(
        users
          .filter((u) => !shareTarget.ownerUserId || u.id !== shareTarget.ownerUserId)
          .map((u) => u.id)
      )
    } else {
      setSelectedShareUserIds([])
    }
  }, [shareTarget, users])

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
    if (canViewDjSold) {
      setDjSoldLoading(true)
      Promise.resolve(fetchDjSoldPlaylists()).finally(() => setDjSoldLoading(false))
      fetchMyPromotions()
      fetchPromotionSales()
    }
    if (canViewDjShared) fetchDjSharedPlaylists()
  }, [
    fetchUsers,
    fetchSharedPlaylists,
    fetchUploadedPlaylists,
    fetchDjSoldPlaylists,
    fetchDjSharedPlaylists,
    fetchMyPromotions,
    fetchPromotionSales,
    canViewDjSold,
    canViewDjShared,
  ])

  // Load DJ albums from backend when the user can manage dj-sold content.
  useEffect(() => {
    if (canViewDjSold) void fetchDjAlbums().catch(() => null)
  }, [canViewDjSold, fetchDjAlbums])

  // Remove deleted album from local navigation (the store does the API call).
  const handleDeleteDjAlbum = async (albumId: string) => {
    // If the deleted album's window is open it owns a history entry — consume it
    // (the popstate handler performs the close) so back stays in sync.
    if (activeAlbumId === albumId) window.history.back()
    try {
      await deleteDjAlbum(albumId)
    } catch (error: any) {
      showToast(error?.message || 'No se pudo eliminar el álbum')
      void fetchDjAlbums().catch(() => null)
    }
  }

  // Carpetas (djSold) not assigned to any album are shown under a "Sin álbum" bucket
  // so existing pistas remain reachable.
  const ungroupedDjSold = djSoldPlaylists.filter(
    (pl) => !djAlbums.some((a) => a.playlistIds.map(String).includes(String(pl.id)))
  )
  const currentAlbum = activeAlbumId && activeAlbumId !== '__none__' ? djAlbums.find((a) => a.id === activeAlbumId) || null : null
  const visibleDjSoldPlaylists = activeAlbumId === '__none__'
    ? ungroupedDjSold
    : currentAlbum
      ? djSoldPlaylists.filter((pl) => currentAlbum.playlistIds.map(String).includes(String(pl.id)))
      : []
  const currentAlbumLabel = activeAlbumId === '__none__' ? 'Sin álbum' : currentAlbum?.name || ''

  // For instructors: group shared DJ playlists into Album → Carpetas. The album name
  // comes from the backend (`albumName`) when available; otherwise we group by DJ.
  const sharedAlbumLabel = (pl: { albumName?: string }) => {
    const a = String(pl.albumName || '').trim()
    return a || 'Sin álbum'
  }
  // Album name a carpeta belongs to (sent on share so the instructor sees the DJ's
  // real album name). Prefer the album that contains the carpeta; if we're sharing
  // from inside an open album window, fall back to that album's name.
  const albumNameForCarpeta = (playlistId: string) => {
    const byMembership = djAlbums.find((a) => a.playlistIds.map(String).includes(String(playlistId)))?.name
    if (byMembership) return byMembership
    if (currentAlbum && currentAlbum.id !== '__none__') return currentAlbum.name
    return ''
  }
  // Albums (groups) for the instructor's shared DJ playlists.
  const sharedAlbumGroups = (() => {
    const map = new Map<string, typeof djSharedPlaylists>()
    djSharedPlaylists.forEach((pl) => {
      const label = sharedAlbumLabel(pl)
      if (!map.has(label)) map.set(label, [] as unknown as typeof djSharedPlaylists)
      ;(map.get(label) as any).push(pl)
    })
    return Array.from(map.entries())
      .map(([label, items]) => ({ label, items }))
      .sort((a, b) => a.label.localeCompare(b.label))
  })()
  const activeSharedCarpetas = activeSharedAlbum
    ? djSharedPlaylists.filter((pl) => sharedAlbumLabel(pl) === activeSharedAlbum)
    : []

  useEffect(() => {
    try {
      localStorage.setItem(SAVED_MIXES_CACHE_KEY, JSON.stringify(savedMixes))
    } catch { }
  }, [savedMixes])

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

  const withOfflineDownload = async <T,>(key: string, fn: () => Promise<T>) => {
    setOfflineDownloadKey(key)
    try {
      return await fn()
    } finally {
      setOfflineDownloadKey((current) => (current === key ? null : current))
    }
  }

  const isOfflineLoading = (key: string) => offlineDownloadKey === key

  const renderDownloadIcon = ({
    loading = false,
    failed = false,
    className = 'text-white',
  }: {
    loading?: boolean
    failed?: boolean
    className?: string
  }) => (
    <span className="relative inline-flex items-center justify-center w-5 h-5">
      {loading && (
        <span className="absolute -inset-1 rounded-full border-2 border-white/35 border-t-xtreme-green animate-spin" />
      )}
      <Icon name="download" className={`${failed ? 'text-red-300' : className}`} />
    </span>
  )

  const ensureTrackCached = async (track: Track) => {
    if (cachedTrackIds[track.id]) {
      showToast('Ya esta disponible offline')
      return
    }
    try {
      await withOfflineDownload(`track:${track.id}`, async () => {
        await downloadTrackOffline(track)
      })
      setOfflineFailedTrackIds((prev) => ({ ...prev, [track.id]: false }))
    } catch {
      setOfflineFailedTrackIds((prev) => ({ ...prev, [track.id]: true }))
      throw new Error('No se pudo descargar')
    }
    const ok = await isTrackCached(track)
    if (!ok) throw new Error('Cache validation failed')
    setCachedTrackIds((prev) => ({ ...prev, [track.id]: true }))
    showToast('Disponible offline')
  }

  const ensureCollectionCached = async (label: string, tracks: Track[], key: string, opts?: { silent?: boolean }) => {
    const silent = !!opts?.silent
    if (!tracks.length) return
    const pending = tracks.filter((track) => !cachedTrackIds[track.id])
    if (!pending.length) {
      if (!silent) showToast(`${label} ya disponible offline`)
      return
    }
    const report = await withOfflineDownload(key, async () => downloadManyTracksOffline(pending))
    if (report.failed.length) {
      const failedMap: Record<string, boolean> = {}
      report.failed.forEach((id) => { failedMap[id] = true })
      setOfflineFailedTrackIds((prev) => ({ ...prev, ...failedMap }))
      if (!silent) showToast(`${report.failed.length} no se pudieron descargar, continuamos con las demás`)
    }
    if (report.downloaded.length) {
      setOfflineFailedTrackIds((prev) => {
        const next = { ...prev }
        report.downloaded.forEach((id) => { delete next[id] })
        return next
      })
    }
    const updates: Record<string, boolean> = {}
    for (const track of pending) {
      // eslint-disable-next-line no-await-in-loop
      updates[track.id] = await isTrackCached(track)
    }
    setCachedTrackIds((prev) => ({ ...prev, ...updates }))
    const completed = pending.every((track) => updates[track.id])
    if (!silent) showToast(completed ? `${label} disponible offline` : `Algunas canciones de ${label} no se descargaron`)
  }

  const sortedUsers = useMemo(
    () => users.slice().sort((a, b) => `${a.name} ${a.lastName}`.localeCompare(`${b.name} ${b.lastName}`)),
    [users]
  )
  const availableShareUsers = useMemo(
    () =>
      sortedUsers.filter((u) => {
        if (shareTarget?.ownerUserId && u.id === shareTarget.ownerUserId) return false
        return true
      }),
    [sortedUsers, shareTarget]
  )
  const filteredShareUsers = useMemo(() => {
    const q = shareUserQuery.trim().toLowerCase()
    if (!q) return availableShareUsers
    return availableShareUsers.filter((u) => {
      const fullName = `${u.name} ${u.lastName}`.toLowerCase()
      return (
        fullName.includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.username || '').toLowerCase().includes(q)
      )
    })
  }, [shareUserQuery, availableShareUsers])

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  const canEditCollectionTitle = !!activeCollection && (
    activeCollection.kind === 'playlist' ||
    (activeCollection.kind === 'shared' && activeCollection.id.startsWith('dj_sold_'))
  )

  const startCollectionTitleEdit = () => {
    if (!activeCollection || !canEditCollectionTitle) return
    setCollectionTitleEditor({ value: activeCollection.title })
  }

  const cancelCollectionTitleEdit = () => {
    setCollectionTitleEditor(null)
  }

  const submitCollectionTitleEdit = async () => {
    if (!activeCollection || !activeCollection.sourceId || !collectionTitleEditor || collectionTitleSaving) return
    const nextName = collectionTitleEditor.value.trim()
    if (!nextName) {
      showToast('Nombre requerido')
      return
    }
    if (nextName === activeCollection.title.trim()) {
      setCollectionTitleEditor(null)
      return
    }
    try {
      setCollectionTitleSaving(true)
      if (activeCollection.kind === 'playlist') {
        await renamePlaylist(activeCollection.sourceId, nextName)
      } else if (activeCollection.kind === 'shared' && activeCollection.id.startsWith('dj_sold_')) {
        await renameDjSoldPlaylist(activeCollection.sourceId, nextName)
      }
      setActiveCollection((prev) => {
        if (!prev) return prev
        return {
          ...prev,
          title: nextName,
          groups: prev.groups.map((group, index) => (index === 0 ? { ...group, name: nextName } : group)),
        }
      })
      setCollectionTitleEditor(null)
      showToast('Nombre actualizado')
    } catch (error: any) {
      showToast(error?.message || 'No se pudo actualizar el nombre')
    } finally {
      setCollectionTitleSaving(false)
    }
  }

  const myPromotionByPlaylistId = useMemo(() => {
    const map = new Map<string, TrackPromotionItem>()
    myPromotions.forEach((promotion) => {
      const key = String(promotion.track.djSoldPlaylistId || '').trim()
      if (!key) return
      const current = map.get(key)
      if (!current) {
        map.set(key, promotion)
        return
      }
      const currentTime = new Date(current.updatedAt || current.createdAt || 0).getTime()
      const nextTime = new Date(promotion.updatedAt || promotion.createdAt || 0).getTime()
      if (nextTime >= currentTime) map.set(key, promotion)
    })
    return map
  }, [myPromotions])

  const toDateInputValue = (iso?: string | null) => {
    if (!iso) return ''
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return ''
    return date.toISOString().slice(0, 10)
  }

  const toStartOfDay = (date: Date) => {
    const d = new Date(date)
    d.setHours(0, 0, 0, 0)
    return d
  }

  const parseDateInputValue = (value?: string | null) => {
    const raw = String(value || '').trim()
    if (!raw) return null
    const [yearRaw, monthRaw, dayRaw] = raw.split('-')
    const year = Number(yearRaw)
    const month = Number(monthRaw)
    const day = Number(dayRaw)
    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null
    if (month < 1 || month > 12 || day < 1 || day > 31) return null
    const date = new Date(year, month - 1, day)
    if (Number.isNaN(date.getTime())) return null
    return date
  }

  const formatDateInputValue = (date: Date | null) => {
    if (!date || Number.isNaN(date.getTime())) return ''
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }

  const todayDate = toStartOfDay(new Date())
  const tomorrowDate = new Date(todayDate)
  tomorrowDate.setDate(tomorrowDate.getDate() + 1)

  const normalizePromotionPriceInput = (raw: string) => {
    const cleaned = String(raw || '')
      .replace(',', '.')
      .replace(/[^0-9.]/g, '')
    if (!cleaned) return ''

    const parts = cleaned.split('.')
    const integerPart = String(parts[0] || '0').replace(/^0+(?=\d)/, '')
    const decimalPart = parts.slice(1).join('').slice(0, 2)
    const hasDecimalPoint = cleaned.includes('.')

    if (!hasDecimalPoint) return integerPart || '0'
    return `${integerPart || '0'}.${decimalPart}`
  }

  const parsePromotionPrice = (value: string) => {
    const normalized = normalizePromotionPriceInput(value)
    if (!normalized) return 0
    const parsed = Number(normalized)
    if (!Number.isFinite(parsed)) return 0
    return Math.max(0, parsed)
  }

  const formatPromotionPrice = (value: string) => parsePromotionPrice(value).toFixed(2)

  const hasPromotionKeyChanges = (
    original: {
      title: string
      releaseDate: string
      endDate: string
      priceNow: number
    },
    next: {
      title: string
      releaseDate: string
      endDate: string
      priceNow: number
      coverFile: File | null
    }
  ) => {
    const currentTitle = String(original.title || '').trim()
    const currentReleaseDate = String(original.releaseDate || '').trim()
    const currentEndDate = String(original.endDate || '').trim()
    const currentPriceNow = Number(original.priceNow || 0)
    const nextTitle = String(next.title || '').trim()
    const nextReleaseDate = String(next.releaseDate || '').trim()
    const nextEndDate = String(next.endDate || '').trim()
    const nextPriceNow = Number(next.priceNow || 0)
    const coverChanged = !!next.coverFile

    return (
      coverChanged ||
      currentTitle !== nextTitle ||
      currentReleaseDate !== nextReleaseDate ||
      currentEndDate !== nextEndDate ||
      Math.abs(currentPriceNow - nextPriceNow) > 0.0001
    )
  }

  const compressPromotionCover = async (file: File): Promise<File> => {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(new Error('No se pudo leer imagen'))
      reader.readAsDataURL(file)
    })
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('No se pudo procesar imagen'))
      img.src = dataUrl
    })
    const maxSize = 1200
    const ratio = Math.min(1, maxSize / Math.max(image.width, image.height))
    const width = Math.max(1, Math.round(image.width * ratio))
    const height = Math.max(1, Math.round(image.height * ratio))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('No se pudo comprimir imagen')
    ctx.drawImage(image, 0, 0, width, height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.82))
    if (!blob) throw new Error('No se pudo comprimir imagen')
    const baseName = (file.name || 'cover').replace(/\.[^/.]+$/, '')
    return new File([blob], `${baseName}.webp`, { type: 'image/webp' })
  }

  const openPromotionEditorForPlaylist = (playlistId?: string, tracks: Track[] = []) => {
    if (!canManagePromotions) return
    const normalizedPlaylistId = String(playlistId || '').trim()
    if (!normalizedPlaylistId) {
      showToast('No se detectó la pista para promocionar')
      return
    }
    const djTrackId = String(tracks[0]?.trackId || '').trim()
    if (!djTrackId) {
      showToast('La pista debe estar sincronizada para promocionar')
      return
    }
    const existing = myPromotionByPlaylistId.get(normalizedPlaylistId)
    setPromotionEditor({
      mode: existing ? 'edit' : 'create',
      promotionId: existing?.id,
      djSoldTrackId: djTrackId,
      djSoldPlaylistId: normalizedPlaylistId,
      title: existing?.title || '',
      releaseDate: toDateInputValue(existing?.releaseDate) || new Date().toISOString().slice(0, 10),
      endDate: existing?.endDate ? toDateInputValue(existing.endDate) : '',
      propagate: !!existing?.propagate,
      active: existing?.active !== false,
      priceNow: Number(existing?.priceNow || 0).toFixed(2),
      coverFile: null,
      coverPreview: existing?.coverUrl || tracks[0]?.thumbnail || '',
      originalTitle: existing?.title || '',
      originalReleaseDate: toDateInputValue(existing?.releaseDate) || new Date().toISOString().slice(0, 10),
      originalEndDate: existing?.endDate ? toDateInputValue(existing.endDate) : '',
      originalPriceNow: Number(existing?.priceNow || 0),
    })
    setOpenActionsMenuId(null)
  }

  const savePromotionEditor = async () => {
    if (!promotionEditor) return
    const title = promotionEditor.title.trim()
    if (!title) return showToast('Título requerido')
    if (!promotionEditor.releaseDate) return showToast('Fecha de lanzamiento requerida')
    const releaseDateParsed = parseDateInputValue(promotionEditor.releaseDate)
    if (!releaseDateParsed) return showToast('Fecha de lanzamiento inválida')
    if (releaseDateParsed.getTime() < todayDate.getTime()) {
      return showToast('La fecha de lanzamiento debe ser desde hoy')
    }
    const endDateRaw = promotionEditor.endDate.trim()
    const endDateParsed = endDateRaw ? parseDateInputValue(endDateRaw) : null
    if (endDateRaw && !endDateParsed) return showToast('Fecha de finalización inválida')
    if (endDateParsed && endDateParsed.getTime() < tomorrowDate.getTime()) {
      return showToast('La fecha de finalización debe ser desde mañana')
    }
    if (endDateParsed && endDateParsed.getTime() < releaseDateParsed.getTime()) {
      return showToast('La fecha de finalización no puede ser menor que lanzamiento')
    }

    const coverPreview = String(promotionEditor.coverPreview || '').trim()
    if (promotionEditor.mode === 'create' && !promotionEditor.coverFile) {
      return showToast('El cover es obligatorio')
    }
    if (promotionEditor.mode === 'edit' && !promotionEditor.coverFile && !coverPreview) {
      return showToast('El cover es obligatorio')
    }

    setPromotionEditorSaving(true)
    try {
      const payload = {
        title,
        releaseDate: promotionEditor.releaseDate,
        endDate: endDateRaw,
        propagate: !!promotionEditor.propagate,
        active: !!promotionEditor.active,
        priceNow: parsePromotionPrice(promotionEditor.priceNow),
        coverFile: promotionEditor.coverFile,
      }
      let editedPromotionId: string | null = null
      let shouldAskRebroadcast = false
      if (promotionEditor.mode === 'edit' && promotionEditor.promotionId) {
        shouldAskRebroadcast = hasPromotionKeyChanges(
          {
            title: promotionEditor.originalTitle,
            releaseDate: promotionEditor.originalReleaseDate,
            endDate: promotionEditor.originalEndDate,
            priceNow: promotionEditor.originalPriceNow,
          },
          payload
        )
        await updatePromotion(promotionEditor.promotionId, payload)
        editedPromotionId = promotionEditor.promotionId
        showToast('Promoción actualizada')
      } else {
        await createPromotion({
          ...payload,
          djSoldPlaylistId: promotionEditor.djSoldPlaylistId,
          djSoldTrackId: promotionEditor.djSoldTrackId,
        })
        showToast('Promoción creada')
      }
      setPromotionEditor(null)
      if (editedPromotionId && shouldAskRebroadcast) {
        setPromotionRebroadcastPrompt({ promotionId: editedPromotionId })
      }
      await Promise.allSettled([fetchMyPromotions(), fetchPromotionSales()])
    } catch (error: any) {
      showToast(error?.message || 'No se pudo guardar la promoción')
    } finally {
      setPromotionEditorSaving(false)
    }
  }

  const handlePromotionRebroadcastDecision = async (confirm: boolean) => {
    const prompt = promotionRebroadcastPrompt
    setPromotionRebroadcastPrompt(null)
    if (!confirm || !prompt?.promotionId) return

    try {
      setPromotionRebroadcastSubmitting(true)
      await togglePromotionPropagate(prompt.promotionId, { propagate: true, active: true })
      await Promise.all([fetchMyPromotions(), fetchPromotionSales()])
      showToast('Promoción reenviada a los usuarios')
    } catch (error: any) {
      showToast(error?.message || 'No se pudo reenviar la promoción')
    } finally {
      setPromotionRebroadcastSubmitting(false)
    }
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
          persist_bucket: true,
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

  const toTrackFromSavedMixTrack = (track: SavedMixTrack, preserveClip = false): Track => ({
    trackId: track.id,
    id: track.ytId || track.id,
    title: track.title,
    channel: track.channel || '',
    thumbnail: track.thumbnail || '',
    url: track.url,
    durationRaw: track.durationRaw || '',
    persist_bucket: true,
    clipStartSec: preserveClip && typeof track.clipStartSec === 'number' ? track.clipStartSec : undefined,
    clipEndSec: preserveClip && typeof track.clipEndSec === 'number' ? track.clipEndSec : undefined,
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
    return mix.tracks.map((track) => toTrackFromSavedMixTrack(track, !!mix.isClipMix))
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

  // ── Browser-back integration for inner Library layers ──
  // Opening a collection / DJ album / shared album pushes a history entry tagged
  // with the resulting layer depth, so the phone's back gesture closes the topmost
  // layer while KEEPING the active tab/section (Compartidas, Me Gusta…) instead of
  // leaving the Library. UI back buttons call history.back() so both paths agree.
  const activeCollectionRef = useRef(activeCollection)
  activeCollectionRef.current = activeCollection
  const activeAlbumIdRef = useRef(activeAlbumId)
  activeAlbumIdRef.current = activeAlbumId
  const activeSharedAlbumRef = useRef(activeSharedAlbum)
  activeSharedAlbumRef.current = activeSharedAlbum

  const countOpenLayers = () =>
    (activeCollectionRef.current ? 1 : 0) +
    (activeAlbumIdRef.current ? 1 : 0) +
    (activeSharedAlbumRef.current ? 1 : 0)

  const pushLayerHistory = (depth: number) => {
    try {
      window.history.pushState({ ...(window.history.state || {}), xtmLibDepth: depth }, '')
    } catch {}
  }

  useEffect(() => {
    const onPop = () => {
      const target = Number((window.history.state as { xtmLibDepth?: number } | null)?.xtmLibDepth || 0)
      let open = countOpenLayers()
      while (open > target) {
        if (activeCollectionRef.current) {
          activeCollectionRef.current = null
          setActiveCollection(null)
          setCollectionTitleEditor(null)
        } else if (activeSharedAlbumRef.current) {
          activeSharedAlbumRef.current = null
          setActiveSharedAlbum(null)
        } else if (activeAlbumIdRef.current) {
          activeAlbumIdRef.current = null
          setActiveAlbumId(null)
        }
        open -= 1
      }
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const openCollection = (view: CollectionView) => {
    setCollectionQuery('')
    const wasOpen = !!activeCollectionRef.current
    activeCollectionRef.current = view
    // New layer (not replacing an already-open collection): own history entry.
    if (!wasOpen) pushLayerHistory(countOpenLayers())
    setActiveCollection(normalizeCollectionView(view))
    setCollectionTitleEditor(null)
  }

  // Consume the collection's history entry; the popstate handler does the close.
  const closeCollectionLayer = () => {
    if (!activeCollectionRef.current) return
    window.history.back()
  }

  const openAlbumWindow = (albumId: string) => {
    const wasOpen = !!activeAlbumIdRef.current
    activeAlbumIdRef.current = albumId
    if (!wasOpen) pushLayerHistory(countOpenLayers())
    setActiveAlbumId(albumId)
  }

  const openSharedAlbumWindow = (label: string) => {
    const wasOpen = !!activeSharedAlbumRef.current
    activeSharedAlbumRef.current = label
    if (!wasOpen) pushLayerHistory(countOpenLayers())
    setActiveSharedAlbum(label)
  }

  const goBackFromCollection = () => {
    setCollectionTitleEditor(null)
    // The collection got its own history entry on open; going back pops it and the
    // popstate handler closes the layer, keeping the active tab/section as-is
    // (it must NOT force the filter back to 'Todos').
    closeCollectionLayer()
  }

  const closeRenameCarpeta = () => {
    if (renameCarpetaSaving) return
    setRenameCarpeta(null)
  }
  const onRenameTouchStart = (e: React.TouchEvent) => {
    renameStartYRef.current = e.touches[0]?.clientY ?? null
    setRenameDragging(true)
  }
  const onRenameTouchMove = (e: React.TouchEvent) => {
    const start = renameStartYRef.current
    if (start == null) return
    const dy = (e.touches[0]?.clientY ?? start) - start
    if (dy <= 0) {
      if (renameSwipeY !== 0) setRenameSwipeY(0)
      return
    }
    setRenameSwipeY(Math.min(dy, 260))
  }
  const onRenameTouchEnd = () => {
    const offset = renameSwipeY
    setRenameDragging(false)
    setRenameSwipeY(0)
    renameStartYRef.current = null
    if (offset > 110) closeRenameCarpeta()
  }

  const submitRenameCarpeta = async () => {
    if (!renameCarpeta || renameCarpetaSaving) return
    const nextName = renameCarpeta.value.trim()
    if (!nextName) {
      setRenameCarpetaError('Este campo es obligatorio')
      return
    }
    try {
      setRenameCarpetaSaving(true)
      await renameDjSoldPlaylist(renameCarpeta.id, nextName)
      // Keep an open collection of this carpeta in sync, if any.
      setActiveCollection((prev) =>
        prev && prev.sourceId === renameCarpeta.id
          ? {
              ...prev,
              title: nextName,
              groups: prev.groups.map((g, i) => (i === 0 ? { ...g, name: nextName } : g)),
            }
          : prev
      )
      setRenameCarpeta(null)
      showToast('Nombre actualizado')
    } catch (error: any) {
      showToast(error?.message || 'No se pudo actualizar el nombre')
    } finally {
      setRenameCarpetaSaving(false)
    }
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
    closeCollectionLayer()
    setShareTarget(null)
    setDjSharePanel(null)
    setDjShareUsers([])
    setShowUpload(false)
    setDjPlaylistVisibility('PRIVATE')
    setShowCreate(false)
    setMixClipOpen(false)
    setOpenActionsMenuId(null)
    setSelectedShareUserIds([])
    setShareSubmitting(false)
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
    // NOTE: clearRouteOpenState (history REPLACE) must run BEFORE openCollection
    // (history PUSH): otherwise the replace lands on the pushed layer entry and the
    // previous entry keeps the open* state — pressing back would re-open the
    // collection forever.
    if (state.openLikedCollection && likedSongs.length) {
      clearRouteOpenState()
      openCollection({
        id: 'liked',
        kind: 'liked',
        title: 'Temas que te gustan',
        subtitle: `${likedSongs.length} canciones`,
        groups: [{ id: 'liked', name: 'Me gusta', tracks: likedSongs }],
      })
      return
    }

    if (state.openPlaylistId) {
      const pl = playlists.find((p) => sameId(p.id, state.openPlaylistId))
      if (pl) {
        clearRouteOpenState()
        openCollection({
          id: pl.id,
          kind: 'playlist',
          sourceId: pl.id,
          title: pl.name,
          subtitle: `${pl.tracks.length} canciones`,
          groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
        })
      }
    }

    if (state.openSharedPlaylistId) {
      const shared = sharedPlaylists.find((p) => sameId(p.id, state.openSharedPlaylistId))
      if (shared) {
        clearRouteOpenState()
        openCollection({
          id: shared.id,
          kind: 'shared',
          sourceId: shared.id,
          title: shared.name,
          subtitle: `${shared.tracks.length} canciones · Compartida`,
          groups: [{ id: shared.id, name: shared.name, tracks: shared.tracks || [] }],
        })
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
        clearRouteOpenState()
        openCollection({
          id: `dj_shared_${djShared.id}`,
          kind: 'shared',
          sourceId: djShared.id,
          title: djShared.name,
          subtitle: `${djShared.tracks.length} canciones · DJ ${djShared.djUser.username || djShared.djUser.name}`,
          groups: [{ id: djShared.id, name: djShared.name, tracks: djShared.tracks }],
        })
        return
      }
    }
  }, [location.state, likedSongs, playlists, sharedPlaylists, djSharedPlaylists])

  useEffect(() => {
    applyCrossfadeScope(getCollectionCrossfadeScope(activeCollection))
  }, [activeCollection?.id, activeCollection?.kind, activeCollection?.sourceId, applyCrossfadeScope])

  // Pre-bake crossfade only when every track is already available locally. Opening
  // or playing a DJ carpeta must never wait for the whole collection to download.
  useEffect(() => {
    const c = activeCollection
    if (!c || !canUseCollectionCrossfade(c)) return
    const tracks = c.groups.flatMap((g) => g.tracks)
    if (!tracks.length) return
    const prepareBake = () => {
      const scopeKey = getCollectionCrossfadeScope(c)
      const scopedSec = scopeKey ? getCrossfadeSecForScope(scopeKey) : crossfadeSec
      if (scopedSec > 0) usePlayerStore.getState().prepareContinuousWindow(tracks, scopedSec)
    }
    if (tracks.every((t) => cachedTrackIds[t.id])) {
      prepareBake()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCollection?.id, cachedTrackIds])

  useEffect(() => {
    if (!shareTarget) return
    setShowProfileEdit(false)
  }, [shareTarget])

  useEffect(() => {
    setCollectionCrossfadeOpen(false)
  }, [activeCollection?.id])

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

  const getTrackPersistKey = (_collectionKind: CollectionView['kind'], track: Track) => String(track.trackId || track.id || '')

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
        const res = await fetch(getApiUrl(`/mixer/${collection.sourceId}/reorder`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ trackIds: ids }),
        })
        if (!res.ok) throw new Error('No se pudo guardar el orden del mix')
      } else if (collection.kind === 'shared' && collection.id.startsWith('dj_sold_') && collection.sourceId) {
        await reorderDjSoldTracks(collection.sourceId, ids)
      } else {
        return
      }
      showToast('Orden actualizado')
    } catch (error) {
      showToast(error instanceof Error && error.message ? error.message : 'No se pudo guardar el orden')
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
    // Keep the player in sync: if this collection is the one currently playing,
    // apply the new order (and re-bake the crossfade) so the next track respects it.
    usePlayerStore.getState().syncQueueOrder(nextTracks)
    await persistCollectionOrder(nextCollection, nextTracks)
  }

  const flattenCollectionTracks = (groups: CollectionView['groups']) =>
    dedupeTracks(groups.flatMap((group) => group.tracks))

  // Total playtime as "M:SS" (NOT rounded). Shown on the right of each listed song
  // section for liked / playlist / shared / DJ collections.
  const formatTotalDuration = (totalSec: number) => {
    const safe = Math.max(0, Math.floor(totalSec))
    const minutes = Math.floor(safe / 60)
    const seconds = safe % 60
    return `${minutes}:${String(seconds).padStart(2, '0')}`
  }
  const sumTracksDurationSec = (tracks: Track[]) =>
    tracks.reduce((acc, track) => acc + parseDurationSec(track.durationRaw), 0)
  const showCollectionTotals = !!activeCollection && ['liked', 'playlist', 'shared'].includes(activeCollection.kind)

  const activeCollectionCrossfadeScope = getCollectionCrossfadeScope(activeCollection)
  const activeCollectionCrossfadeSec = activeCollectionCrossfadeScope
    ? getCrossfadeSecForScope(activeCollectionCrossfadeScope)
    : crossfadeSec

  const canUseCollectionCrossfade = (collection?: CollectionView | null) =>
    !!collection && ['liked', 'playlist', 'uploaded', 'shared'].includes(collection.kind)

  const selectCollectionCrossfade = (seconds: number) => {
    if (activeCollectionCrossfadeScope) {
      setCrossfadeSecForScope(activeCollectionCrossfadeScope, seconds)
    } else {
      setCrossfadeSec(seconds)
    }
    setCollectionCrossfadeOpen(false)
    showToast(seconds > 0 ? `Crossfade: ${seconds}s` : 'Crossfade desactivado')
  }

  const startCollectionPlayback = (collection: CollectionView | null | undefined, track: Track, queue: Track[]) => {
    const scopeKey = getCollectionCrossfadeScope(collection)
    applyCrossfadeScope(scopeKey)
    const scopedSec = scopeKey ? getCrossfadeSecForScope(scopeKey) : crossfadeSec
    if (canUseCollectionCrossfade(collection) && scopedSec > 0) {
      playContinuous(track, queue, scopedSec)
      return
    }
    play(track, queue)
  }

  const playWithCollectionCrossfade = (collection: CollectionView | null | undefined, track: Track, queue: Track[]) => {
    startCollectionPlayback(collection, track, queue)
  }

  const playWithCrossfadeScope = (scopeKey: string | null | undefined, track: Track, queue: Track[]) => {
    applyCrossfadeScope(scopeKey)
    const scopedSec = scopeKey ? getCrossfadeSecForScope(scopeKey) : crossfadeSec
    if (scopedSec > 0) {
      playContinuous(track, queue, scopedSec)
      return
    }
    play(track, queue)
  }

  const removeTrackFromActiveCollection = async (song: Track) => {
    if (!activeCollection) return
    const sourceId = activeCollection.sourceId
    const removeTrackId = getTrackPersistKey(activeCollection.kind, song)

    try {
      if (activeCollection.kind === 'liked') {
        await toggleLike(song)
      } else if (activeCollection.kind === 'playlist' && sourceId) {
        await removeFromPlaylist(sourceId, removeTrackId)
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
              ? { ...mix, tracks: mix.tracks.filter((track) => (track.ytId || track.id) !== removeTrackId) }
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
      ...toTrackFromSavedMixTrack(track, !!mix.isClipMix),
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
    if (filter === 'Mis pistas' && canManageDjSold) {
      setUploadTarget('dj_sold')
      setDjCreateKind('album')
      setDjCreateSource('upload')
      setDjPlaylistVisibility('PRIVATE')
      setShowUpload(true)
      return
    }
    if (filter === 'Subidas' || filter === 'Mixes' || filter === 'Compartidas' || filter === 'Pistas de DJ') {
      if (filter === 'Pistas de DJ' && authUser?.role === 'INSTRUCTOR') {
        showToast('Como instructor solo puedes ver las pistas que te comparten DJs')
        return
      }
      setUploadTarget('uploaded')
      setDjPlaylistVisibility('PRIVATE')
      setShowUpload(true)
      return
    }
    setShowCreate(true)
  }

  const getFilterActionLabel = () => {
    if (filter === 'Playlists') return 'Crear playlist'
    if (filter === 'Mis pistas') return 'Crear Álbum'
    if (filter === 'Subidas') return 'Subir playlist local'
    if (filter === 'Me Gusta') return 'Subir para Me Gusta'
    if (filter === 'Mixes') return 'Subir para Mix'
    if (filter === 'Compartidas') return 'Subir para compartir'
    if (filter === 'Pistas de DJ') return 'Solo lectura'
    return 'Crear'
  }

  const closeUploadModal = () => {
    setShowUpload(false)
    setUploadTarget('uploaded')
    setDjCreateSource('upload')
    setDjPlaylistVisibility('PRIVATE')
    setDjLibrarySource('LIKED')
    setSelectedSourcePlaylistId('')
    setSelectedLibraryTrackIds([])
    setUploadName('')
    setUploadFiles([])
    setAlbumCoverFile(null)
    setAlbumCoverPreview('')
    setUploadSheetSwipeY(0)
    setUploadSheetDragging(false)
  }
  const onUploadSheetTouchStart = (e: React.TouchEvent) => {
    uploadSheetStartYRef.current = e.touches[0]?.clientY ?? null
    setUploadSheetDragging(true)
  }
  const onUploadSheetTouchMove = (e: React.TouchEvent) => {
    const start = uploadSheetStartYRef.current
    if (start == null) return
    const el = e.currentTarget as HTMLDivElement
    const dy = (e.touches[0]?.clientY ?? start) - start
    if (dy <= 0 || el.scrollTop > 0) {
      if (uploadSheetSwipeY !== 0) setUploadSheetSwipeY(0)
      return
    }
    setUploadSheetSwipeY(Math.min(dy, 260))
  }
  const onUploadSheetTouchEnd = () => {
    const offset = uploadSheetSwipeY
    setUploadSheetDragging(false)
    setUploadSheetSwipeY(0)
    uploadSheetStartYRef.current = null
    if (offset > 110) closeUploadModal()
  }
  const openCreateCarpeta = () => {
    setUploadTarget('dj_sold')
    setDjCreateKind('carpeta')
    setDjCreateSource('upload')
    setDjPlaylistVisibility('PUBLIC')
    setShowUpload(true)
  }

  const closePlaylistPicker = () => {
    setPlaylistPickerTrack(null)
    setPickerSwipeY(0)
    setPickerDragging(false)
  }
  const onPickerTouchStart = (e: React.TouchEvent) => {
    pickerStartYRef.current = e.touches[0]?.clientY ?? null
    setPickerDragging(true)
  }
  const onPickerTouchMove = (e: React.TouchEvent) => {
    const start = pickerStartYRef.current
    if (start == null) return
    const el = e.currentTarget as HTMLDivElement
    const dy = (e.touches[0]?.clientY ?? start) - start
    if (dy <= 0 || el.scrollTop > 0) {
      if (pickerSwipeY !== 0) setPickerSwipeY(0)
      return
    }
    setPickerSwipeY(Math.min(dy, 260))
  }
  const onPickerTouchEnd = () => {
    const offset = pickerSwipeY
    setPickerDragging(false)
    setPickerSwipeY(0)
    pickerStartYRef.current = null
    if (offset > 110) closePlaylistPicker()
  }

  // "Editar perfil" style sheet: sits below the nav (z-[41]) so the menu stays
  // visible, slides up, closes on outside tap and swipe-down. Rendered inside each
  // window (collection view + main) so it appears where it was invoked.
  const playlistPickerSheet = playlistPickerTrack ? (
    <div className="fixed inset-0 z-[41] flex flex-col justify-end">
      <div className="absolute inset-0 bg-black/40" onClick={closePlaylistPicker} />
      <div
        className={`relative liquid-glass-strong rounded-t-2xl px-5 pt-2 overflow-y-auto no-scrollbar overscroll-contain max-h-[calc(100dvh-140px)] ${hasMiniPlayer ? 'pb-[calc(max(env(safe-area-inset-bottom),110px)+34px)]' : 'pb-[calc(max(env(safe-area-inset-bottom),60px)+14px)]'}`}
        style={{
          marginBottom: 'max(env(safe-area-inset-bottom), 0px)',
          transform: `translateY(${pickerSwipeY}px)`,
          transition: pickerDragging ? 'none' : 'transform 200ms ease-out',
        }}
        onTouchStart={onPickerTouchStart}
        onTouchMove={onPickerTouchMove}
        onTouchEnd={onPickerTouchEnd}
        onTouchCancel={onPickerTouchEnd}
      >
        <div className="mx-auto mb-2 h-1.5 w-10 rounded-full bg-white/25" />
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-bold text-lg">Agregar a Playlist</h3>
          <button onClick={closePlaylistPicker} className="w-8 h-8 rounded-full theme-soft flex items-center justify-center shrink-0" aria-label="Cerrar">
            <Icon name="close" className="text-[18px]" />
          </button>
        </div>
        <p className="text-xs text-gray-400 mb-3">Elige una playlist para agregar la canción.</p>
        <div className="space-y-1 list-end-safe">
          {playlists.map((pl) => (
            <button
              key={pl.id}
              onClick={() => {
                if (!playlistPickerTrack) return
                addToPlaylist(pl.id, playlistPickerTrack)
                closePlaylistPicker()
                showToast('Agregada a la playlist ✓')
              }}
              className="w-full flex items-center gap-3 p-2.5 rounded-xl theme-pressable text-left"
            >
              <div className="w-10 h-10 theme-soft rounded flex items-center justify-center shrink-0">
                <Icon name="queue_music" className="text-xtreme-blue text-lg" />
              </div>
              <div className="min-w-0">
                <p className="font-semibold text-sm truncate">{pl.name}</p>
                <p className="text-xs text-gray-500">{pl.tracks.length} canciones</p>
              </div>
            </button>
          ))}
          {playlists.length === 0 && (
            <p className="text-center text-gray-600 text-sm py-4">No tienes playlists todavía</p>
          )}
        </div>
      </div>
    </div>
  ) : null

  // Full-screen loading shown for the whole upload request (bytes + server
  // processing). Rendered in every window so it appears wherever the upload starts.
  const appendingOverlay = isAppending ? (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60">
      <div className="theme-modal-panel rounded-2xl px-6 py-5 flex flex-col items-center gap-3 min-w-[220px] max-w-[80vw]">
        <div className="w-10 h-10 border-3 border-xtreme-green border-t-transparent rounded-full animate-spin" style={{ borderWidth: 3 }} />
        <p className="text-sm font-bold text-center">
          {appendProgress >= 100 || appendProgress <= 0 ? 'Procesando canciones...' : `Subiendo... ${appendProgress}%`}
        </p>
        <p className="text-xs theme-text-muted text-center">
          {appendCount > 0 ? `${appendCount} ${appendCount === 1 ? 'canción' : 'canciones'}` : 'Espera un momento'}
        </p>
        {appendProgress > 0 && appendProgress < 100 && (
          <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
            <div className="h-full bg-xtreme-green transition-[width] duration-200" style={{ width: `${appendProgress}%` }} />
          </div>
        )}
      </div>
    </div>
  ) : null

  const renameCarpetaModal = renameCarpeta ? (
    <div className="fixed inset-0 z-[200] flex flex-col justify-end">
      <div className="absolute inset-0 bg-black/40" onClick={closeRenameCarpeta} />
      <div
        className={`relative liquid-glass-strong rounded-t-2xl px-5 pt-2 overscroll-contain ${hasMiniPlayer ? 'pb-[calc(max(env(safe-area-inset-bottom),110px)+34px)]' : 'pb-[calc(max(env(safe-area-inset-bottom),60px)+14px)]'}`}
        style={{
          marginBottom: 'max(env(safe-area-inset-bottom), 0px)',
          transform: `translateY(${renameSwipeY}px)`,
          transition: renameDragging ? 'none' : 'transform 200ms ease-out',
        }}
        onTouchStart={onRenameTouchStart}
        onTouchMove={onRenameTouchMove}
        onTouchEnd={onRenameTouchEnd}
        onTouchCancel={onRenameTouchEnd}
      >
        <div className="mx-auto mb-2 h-1.5 w-10 rounded-full bg-white/25" />
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-bold text-lg">Editar nombre</h3>
          <button onClick={closeRenameCarpeta} className="w-8 h-8 rounded-full theme-soft flex items-center justify-center shrink-0" aria-label="Cerrar">
            <Icon name="close" className="text-[18px]" />
          </button>
        </div>
        <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Nombre</label>
        <input
          autoFocus
          value={renameCarpeta.value}
          onChange={(e) => { setRenameCarpeta((prev) => (prev ? { ...prev, value: e.target.value } : prev)); if (renameCarpetaError) setRenameCarpetaError('') }}
          onKeyDown={(e) => { if (e.key === 'Enter') void submitRenameCarpeta() }}
          placeholder="Nombre de la carpeta"
          className={`w-full mt-1 bg-[#222] rounded-lg px-4 py-3 border outline-none ${renameCarpetaError ? 'border-red-500 focus:border-red-500' : 'border-gray-700 focus:border-xtreme-green'}`}
        />
        {renameCarpetaError && <p className="mt-1.5 text-xs font-semibold text-red-400">{renameCarpetaError}</p>}
        <button
          onClick={() => void submitRenameCarpeta()}
          disabled={renameCarpetaSaving}
          className="w-full mt-4 bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-50 flex items-center justify-center gap-2"
        >
          {renameCarpetaSaving && <Icon name="autorenew" className="animate-spin text-[16px]" />}
          <span>Actualizar</span>
        </button>
      </div>
    </div>
  ) : null

  const saveUploadDraft = () => {
    if (uploadSubmitting) return
    if (uploadTarget === 'dj_sold') {
      const isAlbum = djCreateKind === 'album'
      if (!uploadName.trim()) return showToast(isAlbum ? 'Agrega nombre al álbum' : 'Agrega nombre a la carpeta')
      void (async () => {
        try {
          setUploadSubmitting(true)
          if (isAlbum) {
            // Album = backend container (name only). Carpetas (with cover) go inside.
            await createDjAlbum(uploadName.trim())
            showToast('Álbum creado')
          } else {
            // Carpeta = djSold playlist (with optional cover); assign to active album.
            const isPublic = djPlaylistVisibility === 'PUBLIC'
            const newId = await createEmptyDjSoldPlaylist(uploadName.trim(), isPublic, albumCoverFile)
            if (currentAlbum && newId) await assignPlaylistToAlbum(currentAlbum.id, newId)
            showToast(isPublic ? 'Carpeta pública creada' : 'Carpeta creada')
            await fetchDjSoldPlaylists()
          }
        } catch (error: any) {
          showToast(error?.message || (isAlbum ? 'No se pudo crear el álbum' : 'No se pudo crear la carpeta'))
        } finally {
          setUploadName('')
          setUploadFiles([])
          setAlbumCoverFile(null)
          setAlbumCoverPreview('')
          setSelectedLibraryTrackIds([])
          setDjCreateSource('upload')
          setDjPlaylistVisibility('PRIVATE')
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
    closeCollectionLayer()
    setFilter(canViewUploadsAndMixes ? 'Subidas' : 'Todos')
  }

  const activeDraftSourceId =
    activeCollection?.kind === 'draft' && activeCollection.sourceId ? activeCollection.sourceId : null

  useEffect(() => {
    if (!activeDraftSourceId) return
    const draft = uploadDrafts.find((d) => d.id === activeDraftSourceId)
    if (!draft) {
      closeCollectionLayer()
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
    if (!canViewUploadsAndMixes && (filter === 'Subidas' || filter === 'Mixes')) {
      setFilter('Todos')
    }
  }, [canViewUploadsAndMixes, filter])

  useEffect(() => {
    setActiveCollection((prev) => {
      if (!prev?.sourceId) return prev

      if (prev.kind === 'playlist') {
        const playlist = playlists.find((item) => sameId(item.id, prev.sourceId))
        if (!playlist) return prev
        return {
          ...prev,
          title: playlist.name,
          subtitle: `${playlist.tracks.length} canciones`,
          groups: [{ id: playlist.id, name: playlist.name, tracks: playlist.tracks }],
        }
      }

      if (prev.kind === 'uploaded') {
        const playlist = uploadedPlaylists.find((item) => sameId(item.id, prev.sourceId))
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
  }, [playlists, uploadedPlaylists, djSoldPlaylists, sharedPlaylists, djSharedPlaylists])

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
    if (!userId) return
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
        await shareDjSoldPlaylist(shareTarget.id, [userId], albumNameForCarpeta(shareTarget.id))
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
      setSelectedShareUserIds([])
      showToast('Contenido compartido')
    } catch {
      showToast('No se pudo compartir')
    }
  }

  const submitDjSoldShareSelection = async () => {
    if (!shareTarget || shareTarget.type !== 'dj_sold') return
    if (!selectedShareUserIds.length) {
      showToast('Selecciona al menos un usuario')
      return
    }
    try {
      setShareSubmitting(true)
      await shareDjSoldPlaylist(shareTarget.id, selectedShareUserIds, albumNameForCarpeta(shareTarget.id))
      setShareTarget(null)
      setShareUserQuery('')
      setSelectedShareUserIds([])
      showToast('Pista compartida')
    } catch (error: any) {
      showToast(error?.message || 'No se pudo compartir')
    } finally {
      setShareSubmitting(false)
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

  const handleRemoveSharedPlaylist = async (shareId: string) => {
    try {
      await removeSharedPlaylist(shareId)
      showToast('Playlist compartida eliminada')
    } catch (error: any) {
      showToast(error?.message || 'No se pudo eliminar compartida')
    }
  }

  const handleRemoveDjSharedPlaylist = async (shareId: string) => {
    try {
      await removeDjSharedPlaylist(shareId)
      showToast('Pista compartida eliminada')
    } catch (error: any) {
      showToast(error?.message || 'No se pudo eliminar pista compartida')
    }
  }

  const handleBroadcastPublicDjSold = async (playlistId: string, playlistName: string) => {
    try {
      const total = await broadcastDjSoldPlaylistPublic(playlistId)
      showToast(`Promoción enviada: ${playlistName} (${total} usuarios)`)
    } catch (error: any) {
      showToast(error?.message || 'No se pudo propagar la pista pública')
    }
  }

  // Toggle a carpeta (djSold) public/private. When it becomes public, ask whether
  // to propagate (send to all users).
  const handleToggleDjSoldVisibility = async (playlistId: string, playlistName: string, nextPublic: boolean) => {
    try {
      await setDjSoldVisibility(playlistId, nextPublic)
      showToast(nextPublic ? 'Carpeta ahora pública' : 'Carpeta ahora privada')
      if (nextPublic) setPropagatePrompt({ id: playlistId, name: playlistName })
    } catch (error: any) {
      showToast(error?.message || 'No se pudo cambiar la visibilidad')
    }
  }
  const confirmPropagate = async () => {
    if (!propagatePrompt || propagating) return
    try {
      setPropagating(true)
      const total = await broadcastDjSoldPlaylistPublic(propagatePrompt.id)
      showToast(`Enviada a todos (${total} usuarios)`)
    } catch (error: any) {
      showToast(error?.message || 'No se pudo propagar')
    } finally {
      setPropagating(false)
      setPropagatePrompt(null)
    }
  }

  const openAppendFiles = (playlistId: string, type: 'uploaded' | 'dj_sold' = 'uploaded') => {
    setAppendTarget({ type, id: playlistId })
    appendInputRef.current?.click()
  }

  const pinMix = async (mixId: string, isPinned: boolean) => {
    try {
      const headers = useAuthStore.getState().getHeaders()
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
              : mix
          )
        )
      )
      showToast(isPinned ? 'Mix fijado' : 'Mix desfijado')
    } catch {
      showToast('No se pudo fijar mix')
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
    const isDjAlbum = appendTarget.type === 'dj_sold'
    const invalid = selected.find((f) => {
      const n = f.name.toLowerCase()
      // DJ album tracks are mp3 only; uploaded playlists allow mp3/mp4.
      return isDjAlbum ? !n.endsWith('.mp3') : (!n.endsWith('.mp3') && !n.endsWith('.mp4'))
    })
    if (invalid) return showToast(`Archivo no válido: ${invalid.name}`)

    try {
      setAppendProgress(0)
      setAppendCount(selected.length)
      setIsAppending(true)
      if (appendTarget.type === 'uploaded') {
        await appendTracksToUploadedPlaylist(appendTarget.id, selected, (percent) => {
          setAppendProgress(percent)
        })
        // Auto-sync with the server so the new tracks show up immediately.
        await fetchUploadedPlaylists()
      } else {
        setUploadingDjSoldPlaylistId(appendTarget.id)
        await appendTracksToDjSoldPlaylist(appendTarget.id, selected, (percent) => {
          setAppendProgress(percent)
        })
        await fetchDjSoldPlaylists()
      }
      showToast(`Se agregaron ${selected.length} canciones`)
    } catch (error: any) {
      showToast(error.message || 'No se pudieron agregar canciones')
    } finally {
      setAppendProgress(0)
      setIsAppending(false)
      setAppendCount(0)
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
        .map((track) => toTrackFromSavedMixTrack(track, true))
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
        playableTrack: toTrackFromSavedMixTrack(track, true),
      }))
    const canReorderActiveCollection =
      safeGroups.length === 1 &&
      !collectionQuery.trim() &&
      !activeCollection.isClipMix &&
      (['liked', 'playlist', 'uploaded', 'mix'].includes(activeCollection.kind) ||
        (activeCollection.kind === 'shared' && activeCollection.id.startsWith('dj_sold_') && canViewDjSold))

    const initMixClipDrafts = () => {
      const seedClipMix = relatedClipMixes[0] || null
      const seedTracks = seedClipMix ? seedClipMix.tracks.map((track) => toTrackFromSavedMixTrack(track, true)) : []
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
            {collectionTitleEditor && canEditCollectionTitle ? (
              <div className="flex items-center gap-2">
                <input
                  value={collectionTitleEditor.value}
                  onChange={(e) => setCollectionTitleEditor({ value: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void submitCollectionTitleEdit()
                    }
                    if (e.key === 'Escape') cancelCollectionTitleEdit()
                  }}
                  maxLength={120}
                  autoFocus
                  className="flex-1 min-w-0 h-11 bg-transparent border-0 shadow-none outline-none px-0 text-3xl sm:text-5xl font-black leading-tight theme-collection-hero-title placeholder:text-white/35"
                  placeholder="Nombre"
                />
                <button
                  onClick={() => void submitCollectionTitleEdit()}
                  disabled={collectionTitleSaving}
                  className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center disabled:opacity-60"
                  title="Guardar"
                >
                  <Icon name="check" className="text-[18px] text-xtreme-green" />
                </button>
                <button
                  onClick={cancelCollectionTitleEdit}
                  className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center"
                  title="Cancelar"
                >
                  <Icon name="close" className="text-[18px]" />
                </button>
              </div>
            ) : (
              <div className="flex items-start gap-2">
                <h1 className="flex-1 min-w-0 text-3xl sm:text-5xl font-black leading-tight break-words theme-collection-hero-title">{activeCollection.title}</h1>
                {canEditCollectionTitle && (
                  <button
                    onClick={startCollectionTitleEdit}
                    className="shrink-0 mt-1 p-0 bg-transparent border-0 shadow-none outline-none"
                    title="Editar nombre"
                  >
                    <Icon name="edit" className="text-[16px] theme-text-secondary" />
                  </button>
                )}
              </div>
            )}
            <p className="mt-2 theme-collection-hero-subtitle">{activeCollection.subtitle}</p>
          </div>
        </div>

        <div className="shrink-0 px-4 mt-2 mb-3 flex items-center justify-between">
          <button
            onClick={async () => {
              try {
                await ensureCollectionCached(activeCollection.title, allTracks, `collection:${activeCollection.id}`)
              } catch {
                showToast('No se pudo descargar offline')
              }
            }}
            className="w-10 h-10 rounded-full flex items-center justify-center text-xtreme-green bg-black/40"
          >
            {renderDownloadIcon({
              loading: isOfflineLoading(`collection:${activeCollection.id}`),
              failed: allTracks.some((track) => !!offlineFailedTrackIds[track.id]),
              className: 'text-xtreme-green',
            })}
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
            {canManagePromotions && activeCollection.kind === 'shared' && activeCollection.id.startsWith('dj_sold_') && (
              <button
                onClick={() => openPromotionEditorForPlaylist(activeCollection.sourceId, allTracks)}
                className="w-12 h-12 rounded-full bg-xtreme-green text-black flex items-center justify-center shadow-[0_0_14px_rgba(164,212,108,0.24)]"
                title="Promocionar"
              >
                <Icon name="campaign" className="text-[22px]" />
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
            {canUseCollectionCrossfade(activeCollection) && (
              <div className="relative">
                <button
                  onClick={() => setCollectionCrossfadeOpen((prev) => !prev)}
                  className={`relative w-12 h-12 rounded-full flex items-center justify-center shadow-[0_0_14px_rgba(164,212,108,0.24)] ${
                    activeCollectionCrossfadeSec > 0 ? 'bg-xtreme-blue text-white' : 'bg-xtreme-green text-black'
                  }`}
                  title={activeCollectionCrossfadeSec > 0 ? `Crossfade ${activeCollectionCrossfadeSec}s` : 'Seleccionar crossfade'}
                >
                  <Icon name="compare_arrows" className="text-[24px]" />
                  {activeCollectionCrossfadeSec > 0 && (
                    <span className="absolute -bottom-1.5 rounded-full bg-black/70 px-1.5 py-0.5 text-[9px] font-black leading-none text-white">
                      {activeCollectionCrossfadeSec}s
                    </span>
                  )}
                </button>
                {collectionCrossfadeOpen && (
                  <div className="absolute right-0 top-14 z-[1200] w-48 rounded-2xl theme-modal-panel p-2 shadow-[0_12px_34px_rgba(0,0,0,0.35)]">
                    <p className="px-2 py-1 text-[10px] font-black uppercase tracking-[0.18em] text-gray-400">
                      Crossfade
                    </p>
                    <div className="grid grid-cols-4 gap-1">
                      {COLLECTION_CROSSFADE_OPTIONS.map((seconds) => (
                        <button
                          key={seconds}
                          onClick={() => selectCollectionCrossfade(seconds)}
                          className={`h-9 rounded-xl text-xs font-black transition-colors ${
                            activeCollectionCrossfadeSec === seconds
                              ? 'bg-xtreme-green text-black'
                              : 'theme-soft theme-pressable text-white'
                          }`}
                        >
                          {seconds === 0 ? 'Off' : `${seconds}s`}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            <button
              onClick={() => {
                if (!allTracks.length) return
                currentTrack?.id === allTracks[0].id
                  ? togglePlay()
                  : playWithCollectionCrossfade(activeCollection, allTracks[0], allTracks)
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
                    <div className="px-2 pb-1 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="text-sm font-bold text-gray-300 truncate">{group.name}</h3>
                        <p className="text-xs text-gray-500">{group.tracks.length} canciones</p>
                      </div>
                      {showCollectionTotals && group.tracks.length > 0 && (
                        <div className="shrink-0 mt-0.5 flex items-center gap-1 text-xs font-semibold theme-text-secondary whitespace-nowrap">
                          <Icon name="schedule" className="text-[14px]" />
                          <span>{formatTotalDuration(sumTracksDurationSec(group.tracks))} min</span>
                        </div>
                      )}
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
                                    onClick={() => (currentTrack?.id === song.id ? togglePlay() : playWithCollectionCrossfade(activeCollection, song, group.tracks))}
                                    className="flex items-center gap-3 p-2.5 rounded-xl cursor-pointer theme-pressable transition-colors"
                                  >
                                    {canReorderActiveCollection && (
                                      <button
                                        onClick={(e) => e.stopPropagation()}
                                        className="text-gray-500 shrink-0 touch-none select-none cursor-grab active:cursor-grabbing"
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
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <p className={`text-[15px] font-semibold truncate ${currentTrack?.id === song.id ? 'text-xtreme-green' : 'text-white'}`}>
                                          {song.title}
                                        </p>
                                        {canManagePromotions && activeCollection.kind === 'shared' && activeCollection.id.startsWith('dj_sold_') && !!activeCollection.sourceId && myPromotionByPlaylistId.has(String(activeCollection.sourceId)) && (
                                          <span className="inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-bold bg-xtreme-green/15 text-xtreme-green border border-xtreme-green/30 shrink-0">
                                            Promo
                                          </span>
                                        )}
                                      </div>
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
                                        playWithCollectionCrossfade(activeCollection, song, allTracks)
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
                                        {renderDownloadIcon({
                                          loading: isOfflineLoading(`track:${song.id}`),
                                          failed: !!offlineFailedTrackIds[song.id],
                                        })}
                                        <span>Descargar</span>
                                      </button>
                                      {activeCollection.kind !== 'draft' && !activeCollection.id.startsWith('dj_shared_') && (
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
                                      {!activeCollection.id.startsWith('dj_shared_') && (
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
                                      )}
                                      <button
                                        onClick={(e) => {
                                          e.preventDefault()
                                          e.stopPropagation()
                                          setOpenActionsMenuId(null)
                                          setPlaylistPickerTrack({ ...song })
                                        }}
                                        className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                      >
                                        <Icon name="playlist_add" className="text-gray-300" />
                                        <span>Agregar a Playlist</span>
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

        {promotionEditor && (
          <div className="fixed inset-0 z-[185] flex flex-col justify-end">
            <div className="absolute inset-0 bg-black/70" onClick={() => setPromotionEditor(null)} />
            <div
              className="relative liquid-glass-strong rounded-t-2xl p-5 pb-[calc(max(env(safe-area-inset-bottom),12px)+95px)] max-h-[84vh] overflow-y-auto no-scrollbar overscroll-contain"
              style={{ marginBottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),0px) + 65px)' : 'max(env(safe-area-inset-bottom), 0px)' }}
            >
              <h3 className="font-bold text-lg mb-1">{promotionEditor.mode === 'edit' ? 'Editar promoción' : 'Promocionar pista'}</h3>
              <p className="text-xs text-gray-400 mb-4">Configura la promoción de tu pista.</p>
              <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Título</label>
              <input
                value={promotionEditor.title}
                onChange={(e) => setPromotionEditor((prev) => (prev ? { ...prev, title: e.target.value } : prev))}
                placeholder="Título de la promoción"
                className="w-full mt-1 mb-3 bg-[#222] rounded-lg px-4 py-3 border border-gray-700 focus:border-xtreme-green outline-none"
              />
              <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Cover (obligatorio)</label>
              <input
                type="file"
                accept="image/*"
                required
                className="w-full mt-1 mb-2 text-sm text-gray-300"
                onChange={async (e) => {
                  const file = e.target.files?.[0]
                  if (!file) return
                  try {
                    const compressed = await compressPromotionCover(file)
                    const preview = URL.createObjectURL(compressed)
                    setPromotionEditor((prev) => (prev ? { ...prev, coverFile: compressed, coverPreview: preview } : prev))
                  } catch {
                    showToast('No se pudo procesar imagen de cover')
                  }
                }}
              />
              {promotionEditor.coverPreview && (
                <img src={promotionEditor.coverPreview} alt="Cover promoción" className="w-full h-32 rounded-xl object-cover mb-3 border border-white/10" />
              )}
              <div className="space-y-3">
                <div>
                  <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Fecha de lanzamiento</label>
                  <DatePicker
                    selected={parseDateInputValue(promotionEditor.releaseDate)}
                    onChange={(date) => setPromotionEditor((prev) => (prev ? { ...prev, releaseDate: formatDateInputValue(date as Date | null) } : prev))}
                    dateFormat="yyyy-MM-dd"
                    minDate={todayDate}
                    showMonthDropdown
                    showYearDropdown
                    dropdownMode="select"
                    className="w-full mt-1 bg-[#222] rounded-lg px-3 py-2.5 border border-gray-700 focus:border-xtreme-green outline-none text-white"
                    calendarClassName="xtm-datepicker theme-surface border border-white/10"
                    popperClassName="z-[240]"
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Fecha de finalización (opcional)</label>
                  <p className="text-[11px] text-gray-500 mt-1">Déjalo vacío si no aplica.</p>
                  <DatePicker
                    selected={parseDateInputValue(promotionEditor.endDate)}
                    onChange={(date) => setPromotionEditor((prev) => (prev ? { ...prev, endDate: formatDateInputValue(date as Date | null) } : prev))}
                    dateFormat="yyyy-MM-dd"
                    minDate={tomorrowDate}
                    showMonthDropdown
                    showYearDropdown
                    dropdownMode="select"
                    isClearable
                    placeholderText="Sin fecha de finalización"
                    className="w-full mt-1 bg-[#222] rounded-lg px-3 py-2.5 border border-gray-700 focus:border-xtreme-green outline-none text-white"
                    calendarClassName="xtm-datepicker theme-surface border border-white/10"
                    popperClassName="z-[240]"
                    autoComplete="off"
                  />
                  {!!promotionEditor.endDate && (
                    <button
                      type="button"
                      onClick={() => setPromotionEditor((prev) => (prev ? { ...prev, endDate: '' } : prev))}
                      className="mt-1 inline-flex items-center gap-1 text-[11px] text-gray-400 hover:text-white"
                    >
                      <Icon name="event_busy" className="text-[14px]" />
                      Limpiar fecha
                    </button>
                  )}
                </div>
              </div>
              <div className="mt-4 space-y-2">
                <label className="flex items-center justify-between rounded-xl border border-white/10 px-3 py-2.5 theme-soft">
                  <span className="text-sm font-semibold">Propagar</span>
                  <input
                    type="checkbox"
                    checked={promotionEditor.propagate}
                    onChange={(e) => setPromotionEditor((prev) => (prev ? { ...prev, propagate: e.target.checked } : prev))}
                    className="accent-xtreme-green w-4 h-4"
                  />
                </label>
                {promotionEditor.mode === 'edit' && (
                  <label className="flex items-center justify-between rounded-xl border border-white/10 px-3 py-2.5 theme-soft">
                    <span className="text-sm font-semibold">Activa</span>
                    <input
                      type="checkbox"
                      checked={promotionEditor.active}
                      onChange={(e) => setPromotionEditor((prev) => (prev ? { ...prev, active: e.target.checked } : prev))}
                      className="accent-xtreme-green w-4 h-4"
                    />
                  </label>
                )}
                {promotionEditor.mode === 'edit' && (promotionEditor.propagate || promotionEditor.active) && promotionEditor.promotionId && (
                  <button
                    onClick={async () => {
                      try {
                        await togglePromotionPropagate(promotionEditor.promotionId!, { propagate: false, active: false })
                        await Promise.all([fetchMyPromotions(), fetchPromotionSales()])
                        setPromotionEditor((prev) => (prev ? { ...prev, propagate: false, active: false } : prev))
                        showToast('Promoción detenida')
                      } catch (error: any) {
                        showToast(error?.message || 'No se pudo detener la promoción')
                      }
                    }}
                    className="w-full rounded-xl border border-red-400/40 bg-red-500/10 text-red-200 text-sm font-bold py-2.5"
                  >
                    Dejar de promocionar pista
                  </button>
                )}
              </div>
              <div className="mt-4 grid grid-cols-2 gap-2">
                <button
                  onClick={() => setPromotionEditor(null)}
                  className="w-full theme-soft text-white font-bold py-3 rounded-xl"
                >
                  Cerrar
                </button>
                <button
                  onClick={() => void savePromotionEditor()}
                  disabled={promotionEditorSaving}
                  className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-60"
                >
                  {promotionEditorSaving ? 'Guardando...' : 'Guardar'}
                </button>
              </div>
            </div>
          </div>
        )}

        {promotionRebroadcastPrompt && (
          <div className="fixed inset-0 z-[230] flex items-center justify-center px-4">
            <div
              className="absolute inset-0 bg-black/70"
              onClick={() => {
                if (promotionRebroadcastSubmitting) return
                setPromotionRebroadcastPrompt(null)
              }}
            />
            <div className="relative w-full max-w-md rounded-2xl border border-white/10 theme-modal-panel p-5">
              <h3 className="font-bold text-lg">¿Volver a promocionar?</h3>
              <p className="text-sm text-gray-300 mt-2">
                La promoción fue actualizada. ¿Deseas reenviar esta promoción a los demás usuarios?
              </p>
              <div className="mt-4 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void handlePromotionRebroadcastDecision(false)}
                  disabled={promotionRebroadcastSubmitting}
                  className="w-full rounded-xl theme-soft text-white font-bold py-2.5 disabled:opacity-60"
                >
                  No
                </button>
                <button
                  type="button"
                  onClick={() => void handlePromotionRebroadcastDecision(true)}
                  disabled={promotionRebroadcastSubmitting}
                  className="w-full rounded-xl bg-xtreme-green text-black font-bold py-2.5 disabled:opacity-60"
                >
                  {promotionRebroadcastSubmitting ? 'Enviando...' : 'Sí, reenviar'}
                </button>
              </div>
            </div>
          </div>
        )}

        {toast && (
          <div className="fixed bottom-36 left-1/2 -translate-x-1/2 theme-soft text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[70] fade-in-up">
            {toast}
          </div>
        )}

        {playlistPickerSheet}
        {renameCarpetaModal}
        {appendingOverlay}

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
          offsetBottomPx={hasMiniPlayer ? 140 : 70}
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

  // ── Dedicated album window (overlay): all the carpetas of the selected album.
  // Rendered as an overlay (not an early return) so the create/share modals at the
  // bottom of the main return stay mounted and work from here. ──
  const albumWindow = activeAlbumId ? (
      <div className="fixed inset-x-0 bottom-0 top-[56px] z-30 theme-app-bg overflow-y-auto pb-28">
        <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
          <button
            onClick={() => window.history.back()}
            className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0"
            aria-label="Volver"
          >
            <Icon name="arrow_back" />
          </button>
          {albumTitleEditing && activeAlbumId !== '__none__' ? (
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <input
                value={albumTitleDraft}
                onChange={(e) => setAlbumTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { renameDjAlbum(activeAlbumId, albumTitleDraft); setAlbumTitleEditing(false) }
                  if (e.key === 'Escape') setAlbumTitleEditing(false)
                }}
                autoFocus
                maxLength={80}
                className="flex-1 min-w-0 bg-transparent border-b border-white/25 text-xl font-bold outline-none"
              />
              <button onClick={() => { renameDjAlbum(activeAlbumId, albumTitleDraft); setAlbumTitleEditing(false) }} className="w-8 h-8 rounded-full theme-soft flex items-center justify-center shrink-0" aria-label="Guardar">
                <Icon name="check" className="text-xtreme-green text-[18px]" />
              </button>
              <button onClick={() => setAlbumTitleEditing(false)} className="w-8 h-8 rounded-full theme-soft flex items-center justify-center shrink-0" aria-label="Cancelar">
                <Icon name="close" className="text-[18px]" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <h1 className="text-xl font-bold truncate">{currentAlbumLabel || 'Álbum'}</h1>
              {canViewDjSold && activeAlbumId !== '__none__' && (
                <button onClick={() => { setAlbumTitleDraft(currentAlbumLabel); setAlbumTitleEditing(true) }} className="shrink-0 p-1" aria-label="Editar nombre">
                  <Icon name="edit" className="text-[16px] theme-text-secondary" />
                </button>
              )}
            </div>
          )}
        </div>
        <div className="px-4 mt-3">
          {canViewDjSold && (
            <button
              onClick={openCreateCarpeta}
              className="w-full mb-3 bg-xtreme-green text-black px-4 py-3 rounded-xl text-sm font-bold flex items-center justify-center gap-2"
            >
              <Icon name="create_new_folder" className="text-[18px]" />
              Crear Carpeta
            </button>
          )}
          {djSoldLoading && visibleDjSoldPlaylists.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-gray-400">
              <Icon name="autorenew" className="animate-spin text-[20px]" />
              Cargando pistas...
            </div>
          ) : visibleDjSoldPlaylists.length === 0 ? (
            <div className="py-6 flex flex-col items-center gap-3 text-center">
              <p className="text-sm text-gray-500">Este álbum no tiene carpetas todavía.</p>
            </div>
          ) : (
            <div className="space-y-1 list-end-safe">
              {visibleDjSoldPlaylists.filter((pl) => collectionMatchesQuery(pl.name, pl.tracks)).map((pl) => {
                const isBusy =
                  uploadingDjSoldPlaylistId === pl.id ||
                  syncingDjSoldPlaylistId === pl.id ||
                  deletingDjSoldPlaylistId === pl.id
                const openCarpeta = () =>
                  openCollection({
                    id: `dj_sold_${pl.id}`,
                    kind: 'shared',
                    sourceId: pl.id,
                    title: pl.name,
                    subtitle: `${pl.tracks.length} canciones · Mis pistas`,
                    groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                  })
                return (
                  <div key={pl.id} className="rounded-xl theme-pressable mb-1">
                    <div className="flex items-center gap-3 p-3">
                      <button onClick={openCarpeta} className="w-11 h-11 rounded-lg theme-soft overflow-hidden flex items-center justify-center shrink-0">
                        {pl.coverUrl ? (
                          <img src={pl.coverUrl} alt={pl.name} className="w-full h-full object-cover" />
                        ) : (
                          <Icon name="folder" className="text-xtreme-green text-xl" />
                        )}
                      </button>
                      <button onClick={openCarpeta} className="flex-1 min-w-0 text-left">
                        <p className="font-bold truncate">{pl.name}</p>
                        <p className="text-xs text-gray-400">{pl.tracks.length} canciones · {pl.isPublic ? 'Pública' : 'Privada'}</p>
                      </button>
                      <button
                        onClick={() => {
                          if (isBusy || !pl.tracks.length) return
                          currentTrack?.id === pl.tracks[0].id ? togglePlay() : playWithCrossfadeScope(`dj-sold:${pl.id}`, pl.tracks[0], pl.tracks)
                        }}
                        className="w-11 h-11 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center transition-transform active:scale-95 shrink-0"
                      >
                        <Icon name={currentTrack?.id === pl.tracks[0]?.id && isPlaying ? 'pause' : 'play_arrow'} className="text-[22px]" />
                      </button>
                      {isBusy && <Icon name="autorenew" className="animate-spin text-xtreme-green text-[18px]" />}
                      <ActionsDropdown
                        open={openActionsMenuId === `dj-sold:${pl.id}`}
                        onToggle={() => setOpenActionsMenuId((prev) => (prev === `dj-sold:${pl.id}` || isBusy ? null : `dj-sold:${pl.id}`))}
                      >
                        <button onClick={() => { setOpenActionsMenuId(null); if (isBusy) return; openAppendFiles(pl.id, 'dj_sold') }} className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2">
                          <Icon name="add" className="text-white" /><span>Subir canciones</span>
                        </button>
                        <button onClick={() => { setOpenActionsMenuId(null); if (isBusy) return; setRenameCarpetaError(''); setRenameCarpeta({ id: pl.id, value: pl.name }) }} className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2">
                          <Icon name="edit" className="text-white" /><span>Editar nombre</span>
                        </button>
                        <button onClick={() => { setOpenActionsMenuId(null); if (isBusy) return; void syncDjSoldLibrary(pl.id) }} className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2">
                          <Icon name="sync" className="text-xtreme-blue" /><span>Sincronizar</span>
                        </button>
                        <button onClick={() => { setOpenActionsMenuId(null); if (isBusy) return; setShareTarget({ type: 'dj_sold', id: pl.id, name: pl.name, ownerUserId: pl.djUser?.id || authUser?.id }) }} className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2">
                          <Icon name="send" className="text-xtreme-green" /><span>Compartir</span>
                        </button>
                        <button onClick={() => { setOpenActionsMenuId(null); if (isBusy) return; void handleToggleDjSoldVisibility(pl.id, pl.name, !pl.isPublic) }} className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2">
                          <Icon name={pl.isPublic ? 'lock' : 'public'} className={pl.isPublic ? 'text-gray-300' : 'text-xtreme-green'} /><span>{pl.isPublic ? 'Hacer privada' : 'Hacer pública'}</span>
                        </button>
                        {pl.isPublic && pl.tracks.length > 0 && (
                          <button onClick={() => { setOpenActionsMenuId(null); if (isBusy) return; void handleBroadcastPublicDjSold(pl.id, pl.name) }} className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2">
                            <Icon name="notification_important" className="text-amber-300" /><span>Notificar a todos</span>
                          </button>
                        )}
                        <button onClick={() => { setOpenActionsMenuId(null); if (isBusy) return; void handleDeleteDjSoldPlaylist(pl.id) }} className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2">
                          <Icon name="delete" className="text-red-400" /><span>Eliminar</span>
                        </button>
                      </ActionsDropdown>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
  ) : null

  // Instructor: dedicated window for a shared-DJ album → its carpetas (read-only:
  // play + download; per-song "Agregar a Playlist" lives inside each carpeta).
  const sharedAlbumWindow = activeSharedAlbum ? (
      <div className="fixed inset-x-0 bottom-0 top-[56px] z-30 theme-app-bg overflow-y-auto pb-28">
        <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
          <button onClick={() => window.history.back()} className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0" aria-label="Volver">
            <Icon name="arrow_back" />
          </button>
          <h1 className="text-xl font-bold truncate flex-1">{activeSharedAlbum}</h1>
        </div>
        <div className="px-4 mt-3">
          {activeSharedCarpetas.length === 0 ? (
            <p className="text-sm text-gray-500 py-6">No hay carpetas en este álbum.</p>
          ) : (
            <div className="space-y-1 list-end-safe">
              {activeSharedCarpetas.filter((pl) => collectionMatchesQuery(pl.name, pl.tracks)).map((pl) => {
                const openCarpeta = () =>
                  openCollection({
                    id: `dj_shared_${pl.id}`,
                    kind: 'shared',
                    sourceId: pl.id,
                    title: pl.name,
                    subtitle: `${pl.tracks.length} canciones · DJ ${pl.djUser.username || pl.djUser.name}`,
                    groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                  })
                return (
                  <div key={pl.id} className="rounded-xl theme-pressable mb-1">
                    <div className="flex items-center gap-3 p-3">
                      <button onClick={openCarpeta} className="w-11 h-11 rounded-lg theme-soft flex items-center justify-center shrink-0">
                        <Icon name="folder" className="text-xtreme-green text-xl" />
                      </button>
                      <button onClick={openCarpeta} className="flex-1 min-w-0 text-left">
                        <p className="font-bold truncate">{pl.name}</p>
                        <p className="text-xs text-gray-400 truncate">{pl.tracks.length} canciones · DJ {pl.djUser.username || pl.djUser.name}</p>
                      </button>
                      <button
                        onClick={() => {
                          if (!pl.canPlay) return showToast('Esta pista no está disponible en este momento')
                          if (!pl.tracks.length) return
                          // Start immediately. Offline download remains an explicit
                          // action and must not block the first track.
                          currentTrack?.id === pl.tracks[0].id
                            ? togglePlay()
                            : playWithCollectionCrossfade(
                                {
                                  id: `dj_shared_${pl.id}`,
                                  kind: 'shared',
                                  sourceId: pl.id,
                                  title: pl.name,
                                  subtitle: `${pl.tracks.length} canciones · DJ ${pl.djUser.username || pl.djUser.name}`,
                                  groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                                },
                                pl.tracks[0],
                                pl.tracks
                              )
                        }}
                        className="w-11 h-11 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center transition-transform active:scale-95 shrink-0"
                      >
                        <Icon name={currentTrack?.id === pl.tracks[0]?.id && isPlaying ? 'pause' : 'play_arrow'} className="text-[22px]" />
                      </button>
                      <ActionsDropdown
                        open={openActionsMenuId === `dj-shared:${pl.id}`}
                        onToggle={() => setOpenActionsMenuId((prev) => (prev === `dj-shared:${pl.id}` ? null : `dj-shared:${pl.id}`))}
                      >
                        <button
                          onClick={async () => {
                            setOpenActionsMenuId(null)
                            if (!pl.canPlay) return showToast('Esta pista no está disponible en este momento')
                            try { await ensureCollectionCached('Pista', pl.tracks, `dj-shared:${pl.id}`) } catch { showToast('No se pudo descargar offline') }
                          }}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                        >
                          {renderDownloadIcon({ loading: isOfflineLoading(`dj-shared:${pl.id}`), failed: pl.tracks.some((track) => !!offlineFailedTrackIds[track.id]) })}
                          <span>Descargar</span>
                        </button>
                      </ActionsDropdown>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
  ) : null

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      {albumWindow}
      {sharedAlbumWindow}
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-4 pb-3 flex items-center">
        <h1 className="text-2xl font-bold">Tu Biblioteca</h1>
      </div>

      <div className="flex space-x-2 px-4 py-3 overflow-x-auto no-scrollbar">
        {(
          [
            'Todos',
            'Me Gusta',
            'Playlists',
            ...(canViewUploadsAndMixes ? (['Subidas', 'Mixes'] as const) : []),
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
        !(filter === 'Mis pistas' && !canManageDjSold) && (
          <div className="px-4 pb-2">
            <button
              onClick={openCreateForCurrentFilter}
              className="w-full h-10 rounded-xl btn-base btn-secondary text-sm font-bold transition-colors"
            >
              {getFilterActionLabel()}
            </button>
          </div>
        ))}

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
                                  await ensureCollectionCached('Playlist', pl.tracks, `playlist:${pl.id}`)
                                } catch {
                                  showToast('No se pudo descargar offline')
                                }
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              {renderDownloadIcon({
                                loading: isOfflineLoading(`playlist:${pl.id}`),
                                failed: pl.tracks.some((track) => !!offlineFailedTrackIds[track.id]),
                              })}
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
                              currentTrack?.id === pl.tracks[0].id ? togglePlay() : playWithCrossfadeScope(`playlist:${pl.id}`, pl.tracks[0], pl.tracks)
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
                                  await ensureCollectionCached('Playlist', pl.tracks, `playlist:${pl.id}`)
                                } catch {
                                  showToast('No se pudo descargar offline')
                                }
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              {renderDownloadIcon({
                                loading: isOfflineLoading(`playlist:${pl.id}`),
                                failed: pl.tracks.some((track) => !!offlineFailedTrackIds[track.id]),
                              })}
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

      {canViewUploadsAndMixes && (filter === 'Todos' || filter === 'Subidas') && (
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
                              try {
                                await ensureCollectionCached('Playlist', pl.tracks, `uploaded:${pl.id}`)
                              } catch {
                                showToast('No se pudo iniciar descarga')
                              }
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            {renderDownloadIcon({
                              loading: isOfflineLoading(`uploaded:${pl.id}`),
                              failed: pl.tracks.some((track) => !!offlineFailedTrackIds[track.id]),
                            })}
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
                            currentTrack?.id === pl.tracks[0].id ? togglePlay() : playWithCrossfadeScope(`uploaded:${pl.id}`, pl.tracks[0], pl.tracks)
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
                              try {
                                await ensureCollectionCached('Playlist', pl.tracks, `uploaded:${pl.id}`)
                              } catch {
                                showToast('No se pudo iniciar descarga')
                              }
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            {renderDownloadIcon({
                              loading: isOfflineLoading(`uploaded:${pl.id}`),
                              failed: pl.tracks.some((track) => !!offlineFailedTrackIds[track.id]),
                            })}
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

      {canViewDjSold && !activeAlbumId && (filter === 'Todos' || filter === 'Mis pistas') && (
        <div className="px-4 mb-6">
          <div className="flex items-center justify-between mb-2 gap-2">
            <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400">Mis pistas</h3>
            {djSoldLoading && (
              <Icon name="autorenew" className="animate-spin text-gray-400 text-[18px]" />
            )}
          </div>
          {!activeAlbumId ? (
            djSoldLoading && djAlbums.length === 0 ? (
              <div className="flex items-center gap-2 py-6 text-sm text-gray-400">
                <Icon name="autorenew" className="animate-spin text-[18px]" />
                Cargando álbumes...
              </div>
            ) : (
              <div className="space-y-1 list-end-safe">
                {djAlbums.map((album) => (
                  <div key={album.id} className="rounded-xl theme-pressable mb-1">
                    <div className="flex items-center gap-3 p-3">
                      <button onClick={() => openAlbumWindow(album.id)} className="w-11 h-11 rounded-lg theme-soft overflow-hidden flex items-center justify-center shrink-0">
                        {album.cover ? (
                          <img src={album.cover} alt={album.name} className="w-full h-full object-cover" />
                        ) : (
                          <Icon name="album" className="text-xtreme-green text-xl" />
                        )}
                      </button>
                      <button onClick={() => openAlbumWindow(album.id)} className="flex-1 min-w-0 text-left">
                        <p className="font-bold truncate">{album.name}</p>
                        <p className="text-xs text-gray-400">{album.playlistIds.length} carpetas</p>
                      </button>
                      <ActionsDropdown
                        open={openActionsMenuId === `album:${album.id}`}
                        onToggle={() => setOpenActionsMenuId((prev) => (prev === `album:${album.id}` ? null : `album:${album.id}`))}
                      >
                        <button onClick={() => { setOpenActionsMenuId(null); openAlbumWindow(album.id) }} className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2">
                          <Icon name="folder_open" className="text-xtreme-blue" /><span>Abrir</span>
                        </button>
                        <button onClick={() => { setOpenActionsMenuId(null); void handleDeleteDjAlbum(album.id); showToast('Álbum eliminado') }} className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2">
                          <Icon name="delete" className="text-red-400" /><span>Eliminar álbum</span>
                        </button>
                      </ActionsDropdown>
                      <button onClick={() => openAlbumWindow(album.id)} className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0">
                        <Icon name="chevron_right" className="text-gray-300" />
                      </button>
                    </div>
                  </div>
                ))}
                {ungroupedDjSold.length > 0 && (
                  <div className="rounded-xl theme-pressable mb-1">
                    <button onClick={() => openAlbumWindow('__none__')} className="w-full flex items-center gap-3 p-3 text-left">
                      <div className="w-11 h-11 rounded-lg theme-soft flex items-center justify-center shrink-0">
                        <Icon name="folder_open" className="text-gray-300 text-xl" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-bold truncate">Sin álbum</p>
                        <p className="text-xs text-gray-400">{ungroupedDjSold.length} carpetas</p>
                      </div>
                      <Icon name="chevron_right" className="text-gray-300" />
                    </button>
                  </div>
                )}
                {djAlbums.length === 0 && ungroupedDjSold.length === 0 && (
                  <p className="text-sm text-gray-500">No tienes álbumes creados.</p>
                )}
                {canManageDjSold && (
                  <button
                    onClick={() => {
                      setUploadTarget('dj_sold')
                      setDjCreateKind('album')
                      setDjCreateSource('upload')
                      setDjPlaylistVisibility('PRIVATE')
                      setShowUpload(true)
                    }}
                    className="w-full mt-2 theme-soft theme-pressable px-3 py-2.5 rounded-xl text-sm font-bold flex items-center justify-center gap-2"
                  >
                    <Icon name="add" className="text-xtreme-green" />
                    Crear Álbum
                  </button>
                )}
              </div>
            )
          ) : (
            <>
              <div className="flex items-center justify-between mb-3 gap-2">
                <button onClick={() => window.history.back()} className="flex items-center gap-1 text-sm theme-text-secondary">
                  <Icon name="arrow_back" className="text-[18px]" />
                  <span className="truncate max-w-[60vw]">{currentAlbumLabel}</span>
                </button>
                {isDj && activeAlbumId !== '__none__' && (
                  <button
                    onClick={() => {
                      setUploadTarget('dj_sold')
                      setDjCreateKind('carpeta')
                      setDjCreateSource('upload')
                      setDjPlaylistVisibility('PUBLIC')
                      setShowUpload(true)
                    }}
                    className="theme-soft theme-pressable px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 shrink-0"
                  >
                    <Icon name="create_new_folder" className="text-[16px]" />
                    Crear Carpeta
                  </button>
                )}
              </div>
              {visibleDjSoldPlaylists.length === 0 ? (
                <p className="text-sm text-gray-500 py-4">Este álbum no tiene carpetas todavía. Crea una.</p>
              ) : (
                <div className={viewMode === 'grid' ? 'grid grid-cols-2 gap-2' : 'space-y-1'}>
                  {visibleDjSoldPlaylists.filter((pl) => collectionMatchesQuery(pl.name, pl.tracks)).map((pl) => {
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
                          <div className="w-12 h-12 rounded-lg theme-soft overflow-hidden flex items-center justify-center mb-3">
                            {pl.coverUrl ? (
                              <img src={pl.coverUrl} alt={pl.name} className="w-full h-full object-cover" />
                            ) : (
                              <Icon name="album" className="text-xtreme-green text-xl" />
                            )}
                          </div>
                          <p className="font-bold truncate">{pl.name}</p>
                          <p className="text-xs text-gray-400 truncate">{visibleTracks.length} canciones</p>
                        </button>
                        <div className="mt-auto pt-3 flex items-center gap-2">
                          <button
                            onClick={() => {
                              if (isBusy) return
                              if (!pl.tracks.length) return
                              currentTrack?.id === pl.tracks[0].id ? togglePlay() : playWithCrossfadeScope(`dj-sold:${pl.id}`, pl.tracks[0], pl.tracks)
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
                                setShareTarget({ type: 'dj_sold', id: pl.id, name: pl.name, ownerUserId: pl.djUser?.id || authUser?.id })
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name="send" className="text-xtreme-green" />
                              <span>Compartir</span>
                            </button>
                            {pl.isPublic && pl.tracks.length > 0 && (
                              <button
                                onClick={() => {
                                  setOpenActionsMenuId(null)
                                  if (isBusy) return
                                  void handleBroadcastPublicDjSold(pl.id, pl.name)
                                }}
                                className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                              >
                                <Icon name="notification_important" className="text-amber-300" />
                                <span>Notificar a todos</span>
                              </button>
                            )}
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
                            currentTrack?.id === pl.tracks[0].id ? togglePlay() : playWithCrossfadeScope(`dj-sold:${pl.id}`, pl.tracks[0], pl.tracks)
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
                              setShareTarget({ type: 'dj_sold', id: pl.id, name: pl.name, ownerUserId: pl.djUser?.id || authUser?.id })
                            }}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="send" className="text-xtreme-green" />
                            <span>Compartir</span>
                          </button>
                          {pl.isPublic && pl.tracks.length > 0 && (
                            <button
                              onClick={() => {
                                setOpenActionsMenuId(null)
                                if (isBusy) return
                                void handleBroadcastPublicDjSold(pl.id, pl.name)
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name="notification_important" className="text-amber-300" />
                              <span>Notificar a todos</span>
                            </button>
                          )}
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
            </>
          )}
        </div>
      )}

      {canViewDjShared && !activeSharedAlbum && (filter === 'Todos' || filter === 'Pistas de DJ') && (
        <div className="px-4 mb-6">
          <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Pistas de DJ</h3>
          {djSharedPlaylists.length === 0 ? (
            <p className="text-sm text-gray-500">No tienes pistas de DJ compartidas.</p>
          ) : (
            <div className={viewMode === 'grid' ? 'grid grid-cols-2 gap-2 list-end-safe' : 'space-y-1 list-end-safe'}>
              {sharedAlbumGroups.map((group) =>
                viewMode === 'grid' ? (
                  <button
                    key={group.label}
                    onClick={() => openSharedAlbumWindow(group.label)}
                    className="w-full rounded-xl p-4 text-left theme-surface theme-pressable min-h-[124px]"
                  >
                    <div className="w-12 h-12 rounded-lg theme-soft flex items-center justify-center mb-3">
                      <Icon name="album" className="text-xtreme-green text-xl" />
                    </div>
                    <p className="font-bold truncate">{group.label}</p>
                    <p className="text-xs text-gray-400">{group.items.length} {group.items.length === 1 ? 'carpeta' : 'carpetas'}</p>
                  </button>
                ) : (
                  <div key={group.label} className="rounded-xl theme-pressable mb-1">
                    <button onClick={() => openSharedAlbumWindow(group.label)} className="w-full flex items-center gap-3 p-3 text-left">
                      <div className="w-11 h-11 rounded-lg theme-soft flex items-center justify-center shrink-0">
                        <Icon name="album" className="text-xtreme-green text-xl" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-bold truncate">{group.label}</p>
                        <p className="text-xs text-gray-400">{group.items.length} {group.items.length === 1 ? 'carpeta' : 'carpetas'}</p>
                      </div>
                      <Icon name="chevron_right" className="text-gray-300" />
                    </button>
                  </div>
                )
              )}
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
                              currentTrack?.id === pl.tracks[0].id ? togglePlay() : playWithCrossfadeScope(`shared:${pl.id}`, pl.tracks[0], pl.tracks)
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
                                try {
                                  await ensureCollectionCached('Playlist', pl.tracks, `shared:${pl.id}`)
                                } catch {
                                  showToast('No se pudo descargar offline')
                                }
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              {renderDownloadIcon({
                                loading: isOfflineLoading(`shared:${pl.id}`),
                                failed: pl.tracks.some((track) => !!offlineFailedTrackIds[track.id]),
                              })}
                              <span>Descargar</span>
                            </button>
                            <button
                              onClick={() => {
                                setOpenActionsMenuId(null)
                                void handleRemoveSharedPlaylist(pl.id)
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

      {canViewUploadsAndMixes && (filter === 'Todos' || filter === 'Mixes') && (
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
                                          try {
                                            await ensureCollectionCached('Mix', tracks, `mix:${mix.id}`)
                                          } catch {
                                            showToast('No se pudo descargar offline')
                                          }
                                        }}
                                        className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                      >
                                        {renderDownloadIcon({
                                          loading: isOfflineLoading(`mix:${mix.id}`),
                                          failed: getTracksForMixPlayback(mix).some((track) => !!offlineFailedTrackIds[track.id]),
                                        })}
                                        <span>Descargar</span>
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
                                          try {
                                            await ensureCollectionCached('Mix', tracks, `mix:${mix.id}`)
                                          } catch {
                                            showToast('No se pudo descargar offline')
                                          }
                                        }}
                                        className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                                      >
                                        {renderDownloadIcon({
                                          loading: isOfflineLoading(`mix:${mix.id}`),
                                          failed: getTracksForMixPlayback(mix).some((track) => !!offlineFailedTrackIds[track.id]),
                                        })}
                                        <span>Descargar</span>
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

      {canViewUploadsAndMixes && (filter === 'Todos' || filter === 'Mixes') && savedMixes.some((mix) => mix.isClipMix) && (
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
        <div className="fixed inset-x-0 bottom-0 top-[56px] z-[45] flex flex-col justify-end">
          <div className="absolute inset-0 bg-black/50" onClick={closeUploadModal} />
          <div
            className="relative liquid-glass-strong rounded-t-2xl px-5 pt-2 pb-[calc(max(env(safe-area-inset-bottom),12px)+140px)] max-h-[80vh] overflow-y-auto no-scrollbar overscroll-contain"
            style={{
              transform: `translateY(${uploadSheetSwipeY}px)`,
              transition: uploadSheetDragging ? 'none' : 'transform 200ms ease-out',
            }}
            onTouchStart={onUploadSheetTouchStart}
            onTouchMove={onUploadSheetTouchMove}
            onTouchEnd={onUploadSheetTouchEnd}
            onTouchCancel={onUploadSheetTouchEnd}
          >
            <div className="mx-auto mb-2 h-1.5 w-10 rounded-full bg-white/25" />
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-lg">
                {uploadTarget === 'dj_sold' ? (djCreateKind === 'album' ? 'Crear Álbum' : 'Crear Carpeta') : 'Subir playlist'}
              </h3>
              <button onClick={closeUploadModal} className="w-8 h-8 rounded-full theme-soft flex items-center justify-center shrink-0" aria-label="Cerrar">
                <Icon name="close" className="text-[18px]" />
              </button>
            </div>
            {canViewDjSold && uploadTarget === 'dj_sold' && (
              <div className="flex items-center gap-2 mb-3">
                <span className="px-3 py-1.5 rounded-full text-xs font-bold bg-xtreme-green text-black">
                  {djCreateKind === 'album' ? 'Álbum DJ' : 'Carpeta DJ'}
                </span>
              </div>
            )}
            <input
              value={uploadName}
              onChange={(e) => setUploadName(e.target.value)}
              placeholder={uploadTarget === 'dj_sold' ? (djCreateKind === 'album' ? 'Nombre del álbum' : 'Nombre de la carpeta') : 'Nombre de la playlist'}
              className="w-full bg-[#222] rounded-lg px-4 py-3 border border-gray-700 focus:border-xtreme-green outline-none mb-3"
            />
            {uploadTarget === 'dj_sold' && djCreateKind === 'carpeta' && (
              <div className="flex items-center justify-between gap-3 mb-3 theme-soft rounded-xl px-3 py-2 border border-gray-800">
                <span className="text-sm font-semibold text-gray-200">{djPlaylistVisibility === 'PUBLIC' ? 'Pública' : 'Privada'}</span>
                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    className="sr-only peer"
                    checked={djPlaylistVisibility === 'PUBLIC'}
                    onChange={(e) => setDjPlaylistVisibility(e.target.checked ? 'PUBLIC' : 'PRIVATE')}
                  />
                  <div className="w-11 h-6 bg-gray-700 rounded-full peer peer-checked:bg-xtreme-green/70 transition-colors" />
                  <div className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white transition-transform peer-checked:translate-x-5" />
                </label>
              </div>
            )}
            {uploadTarget === 'dj_sold' && djCreateKind === 'carpeta' && (
              <div className="mb-4">
                <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Imagen de la carpeta (opcional)</label>
                <div className="mt-2 flex items-center gap-3">
                  <div className="w-16 h-16 rounded-lg overflow-hidden theme-soft border border-gray-800 flex items-center justify-center shrink-0">
                    {albumCoverPreview ? (
                      <img src={albumCoverPreview} alt="Portada de la carpeta" className="w-full h-full object-cover" />
                    ) : (
                      <Icon name="album" className="text-xtreme-green text-2xl" />
                    )}
                  </div>
                  <label className="px-3 py-2 rounded-lg theme-soft border border-gray-800 text-sm cursor-pointer">
                    {albumCoverPreview ? 'Cambiar imagen' : 'Elegir imagen'}
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0] || null
                        setAlbumCoverFile(file)
                        setAlbumCoverPreview(file ? URL.createObjectURL(file) : '')
                      }}
                    />
                  </label>
                  {albumCoverPreview && (
                    <button
                      type="button"
                      onClick={() => { setAlbumCoverFile(null); setAlbumCoverPreview('') }}
                      className="text-gray-500 text-sm"
                    >
                      Quitar
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-gray-500 mt-2">Si no eliges una, se usará una por defecto. Las pistas se agregan dentro de la carpeta.</p>
              </div>
            )}
            {uploadTarget !== 'dj_sold' && (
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
                  {uploadFiles.length} archivos seleccionados. Se guardarán local y luego podrás sincronizar.
                </p>
              </>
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
                    <span>{uploadTarget === 'dj_sold' ? (djCreateKind === 'album' ? 'Creando álbum...' : 'Creando carpeta...') : 'Subiendo...'}</span>
                  </span>
                ) : uploadTarget === 'dj_sold' ? (djCreateKind === 'album' ? 'Crear Álbum' : 'Crear Carpeta') : 'Guardar localmente'}
              </button>
            </div>
          </div>
        </div>
      )}

      {promotionEditor && (
        <div className="fixed inset-0 z-[210] flex flex-col justify-end">
          <div className="absolute inset-0 bg-black/70" onClick={() => setPromotionEditor(null)} />
          <div
            className="relative liquid-glass-strong rounded-t-2xl p-5 pb-[calc(max(env(safe-area-inset-bottom),12px)+95px)] max-h-[84vh] overflow-y-auto no-scrollbar overscroll-contain"
            style={{ marginBottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),0px) + 65px)' : 'max(env(safe-area-inset-bottom), 0px)' }}
          >
            <h3 className="font-bold text-lg mb-1">{promotionEditor.mode === 'edit' ? 'Editar promoción' : 'Promocionar pista'}</h3>
            <p className="text-xs text-gray-400 mb-4">Configura la promoción de tu pista.</p>
            <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Título</label>
            <input
              value={promotionEditor.title}
              onChange={(e) => setPromotionEditor((prev) => (prev ? { ...prev, title: e.target.value } : prev))}
              placeholder="Título de la promoción"
              className="w-full mt-1 mb-3 bg-[#222] rounded-lg px-4 py-3 border border-gray-700 focus:border-xtreme-green outline-none"
            />
            <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Cover (obligatorio)</label>
            <input
              type="file"
              accept="image/*"
              required
              className="w-full mt-1 mb-2 text-sm text-gray-300"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                if (!file) return
                try {
                  const compressed = await compressPromotionCover(file)
                  const preview = URL.createObjectURL(compressed)
                  setPromotionEditor((prev) => (prev ? { ...prev, coverFile: compressed, coverPreview: preview } : prev))
                } catch {
                  showToast('No se pudo procesar imagen de cover')
                }
              }}
            />
            {promotionEditor.coverPreview && (
              <img src={promotionEditor.coverPreview} alt="Cover promoción" className="w-full h-32 rounded-xl object-cover mb-3 border border-white/10" />
            )}
            <div className="space-y-3">
              <div>
                <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Fecha de lanzamiento</label>
                <DatePicker
                  selected={parseDateInputValue(promotionEditor.releaseDate)}
                  onChange={(date) => setPromotionEditor((prev) => (prev ? { ...prev, releaseDate: formatDateInputValue(date as Date | null) } : prev))}
                  dateFormat="yyyy-MM-dd"
                  minDate={todayDate}
                  showMonthDropdown
                  showYearDropdown
                  dropdownMode="select"
                  className="w-full mt-1 bg-[#222] rounded-lg px-3 py-2.5 border border-gray-700 focus:border-xtreme-green outline-none text-white"
                  calendarClassName="xtm-datepicker theme-surface border border-white/10"
                  popperClassName="z-[240]"
                  autoComplete="off"
                />
              </div>
              <div>
                <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Fecha de finalización (opcional)</label>
                <p className="text-[11px] text-gray-500 mt-1">Déjalo vacío si no aplica.</p>
                <DatePicker
                  selected={parseDateInputValue(promotionEditor.endDate)}
                  onChange={(date) => setPromotionEditor((prev) => (prev ? { ...prev, endDate: formatDateInputValue(date as Date | null) } : prev))}
                  dateFormat="yyyy-MM-dd"
                  minDate={tomorrowDate}
                  showMonthDropdown
                  showYearDropdown
                  dropdownMode="select"
                  isClearable
                  placeholderText="Sin fecha de finalización"
                  className="w-full mt-1 bg-[#222] rounded-lg px-3 py-2.5 border border-gray-700 focus:border-xtreme-green outline-none text-white"
                  calendarClassName="xtm-datepicker theme-surface border border-white/10"
                  popperClassName="z-[240]"
                  autoComplete="off"
                />
                {!!promotionEditor.endDate && (
                  <button
                    type="button"
                    onClick={() => setPromotionEditor((prev) => (prev ? { ...prev, endDate: '' } : prev))}
                    className="mt-1 inline-flex items-center gap-1 text-[11px] text-gray-400 hover:text-white"
                  >
                    <Icon name="event_busy" className="text-[14px]" />
                    Limpiar fecha
                  </button>
                )}
              </div>
            </div>
            <div className="mt-4 space-y-2">
              <label className="flex items-center justify-between rounded-xl border border-white/10 px-3 py-2.5 theme-soft">
                <span className="text-sm font-semibold">Propagar</span>
                <input
                  type="checkbox"
                  checked={promotionEditor.propagate}
                  onChange={(e) => setPromotionEditor((prev) => (prev ? { ...prev, propagate: e.target.checked } : prev))}
                  className="accent-xtreme-green w-4 h-4"
                />
              </label>
              {promotionEditor.mode === 'edit' && (
                <label className="flex items-center justify-between rounded-xl border border-white/10 px-3 py-2.5 theme-soft">
                  <span className="text-sm font-semibold">Activa</span>
                  <input
                    type="checkbox"
                    checked={promotionEditor.active}
                    onChange={(e) => setPromotionEditor((prev) => (prev ? { ...prev, active: e.target.checked } : prev))}
                    className="accent-xtreme-green w-4 h-4"
                  />
                </label>
              )}
              {promotionEditor.mode === 'edit' && (promotionEditor.propagate || promotionEditor.active) && promotionEditor.promotionId && (
                <button
                  onClick={async () => {
                    try {
                      await togglePromotionPropagate(promotionEditor.promotionId!, { propagate: false, active: false })
                      await Promise.all([fetchMyPromotions(), fetchPromotionSales()])
                      setPromotionEditor((prev) => (prev ? { ...prev, propagate: false, active: false } : prev))
                      showToast('Promoción detenida')
                    } catch (error: any) {
                      showToast(error?.message || 'No se pudo detener la promoción')
                    }
                  }}
                  className="w-full rounded-xl border border-red-400/40 bg-red-500/10 text-red-200 text-sm font-bold py-2.5"
                >
                  Dejar de promocionar pista
                </button>
              )}
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                onClick={() => setPromotionEditor(null)}
                className="w-full theme-soft text-white font-bold py-3 rounded-xl"
              >
                Cerrar
              </button>
              <button
                onClick={() => void savePromotionEditor()}
                disabled={promotionEditorSaving}
                className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-60"
              >
                {promotionEditorSaving ? 'Guardando...' : 'Guardar'}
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
            <h3 className="font-bold text-lg mb-1">Accesos de "{djSharePanel.playlistName}"</h3>
            <p className="text-xs text-gray-400 mb-3">Las pistas compartidas se aprueban automáticamente. Puedes retirar acceso cuando quieras.</p>
            {djSharePanelLoading ? (
              <p className="text-sm text-gray-400">Cargando usuarios...</p>
            ) : djShareUsers.length === 0 ? (
              <p className="text-sm text-gray-500">Aún no has compartido esta pista.</p>
            ) : (
              <div className="space-y-2 list-end-safe">
                {djShareUsers.map((share) => {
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
        <div
          className="fixed inset-0 z-[41] flex flex-col justify-end"
          onTouchStart={(event) => {
            const touch = event.touches[0]
            if (!touch) return
            ;(window as any).__xtmShareSwipeStartY = touch.clientY
          }}
          onTouchEnd={(event) => {
            const touch = event.changedTouches[0]
            const startY = Number((window as any).__xtmShareSwipeStartY || 0)
            ;(window as any).__xtmShareSwipeStartY = 0
            if (!touch || !startY) return
            if (touch.clientY - startY > 90) {
              setShareTarget(null)
              setShareUserQuery('')
            }
          }}
        >
          <div
            className="absolute inset-0 bg-black/40"
            onClick={() => {
              setShareTarget(null)
              setShareUserQuery('')
            }}
          />
          <div
            className="relative liquid-glass-strong rounded-t-2xl p-5 pb-[calc(max(env(safe-area-inset-bottom),10px)+65px)] max-h-[calc(100dvh-110px)] overflow-y-auto no-scrollbar overscroll-contain"
            style={{ marginBottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),0px) + 65px)' : 'max(env(safe-area-inset-bottom), 0px)' }}
          >
            <div className="w-12 h-1 rounded-full bg-white/20 mx-auto mb-3" />
            <h3 className="font-bold text-lg mb-1">Compartir "{shareTarget.name}"</h3>
            {shareTarget.type === 'dj_sold' ? (
              <>
                <p className="text-xs text-gray-400 mb-3">Selecciona 1 o varios usuarios para compartir esta pista de DJ.</p>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedShareUserIds((prev) =>
                        prev.length === availableShareUsers.length ? [] : availableShareUsers.map((u) => u.id)
                      )
                    }
                    className="px-3 py-1.5 rounded-full text-xs font-bold theme-soft theme-pressable"
                  >
                    {selectedShareUserIds.length === availableShareUsers.length ? 'Deseleccionar todos' : 'Seleccionar todos'}
                  </button>
                  <span className="text-xs text-gray-400">{selectedShareUserIds.length} seleccionado(s)</span>
                </div>
                <div className="mb-3 h-11 rounded-xl bg-[#1d2230]/70 border border-white/10 px-3 flex items-center gap-2">
                  <Icon name="search" className="text-gray-300" />
                  <input
                    value={shareUserQuery}
                    onChange={(e) => setShareUserQuery(e.target.value)}
                    placeholder="Buscar por nombre o correo"
                    className="flex-1 bg-transparent outline-none text-sm placeholder:text-gray-400"
                  />
                </div>
                <div className="space-y-1.5 max-h-[42vh] overflow-y-auto no-scrollbar list-end-safe">
                  {filteredShareUsers.map((u) => {
                    const checked = selectedShareUserIds.includes(u.id)
                    return (
                      <button
                        key={u.id}
                        type="button"
                        onClick={() =>
                          setSelectedShareUserIds((prev) =>
                            prev.includes(u.id) ? prev.filter((id) => id !== u.id) : [...prev, u.id]
                          )
                        }
                        className={`w-full flex items-center gap-3 p-3 rounded-xl border text-left ${checked ? 'border-xtreme-green bg-xtreme-green/10' : 'border-white/10 theme-soft theme-pressable'}`}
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
                        <Icon name={checked ? 'check_circle' : 'radio_button_unchecked'} className={checked ? 'text-xtreme-green text-[20px]' : 'text-gray-500 text-[20px]'} />
                      </button>
                    )
                  })}
                  {filteredShareUsers.length === 0 && <p className="text-sm text-gray-500 py-4 text-center">No hay coincidencias.</p>}
                </div>
                <div className="sticky bottom-0 mt-3 pt-3 bg-[color:var(--bg-elevated)]/88 backdrop-blur-sm rounded-xl">
                  <button
                    type="button"
                    onClick={() => void submitDjSoldShareSelection()}
                    disabled={shareSubmitting}
                    className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-60"
                  >
                    {shareSubmitting ? 'Compartiendo...' : 'Compartir selección'}
                  </button>
                </div>
              </>
            ) : (
              <>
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
              </>
            )}
          </div>
        </div>
      )}

      {promotionRebroadcastPrompt && (
        <div className="fixed inset-0 z-[230] flex items-center justify-center px-4">
          <div
            className="absolute inset-0 bg-black/70"
            onClick={() => {
              if (promotionRebroadcastSubmitting) return
              setPromotionRebroadcastPrompt(null)
            }}
          />
          <div className="relative w-full max-w-md rounded-2xl border border-white/10 theme-modal-panel p-5">
            <h3 className="font-bold text-lg">¿Volver a promocionar?</h3>
            <p className="text-sm text-gray-300 mt-2">
              La promoción fue actualizada. ¿Deseas reenviar esta promoción a los demás usuarios?
            </p>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handlePromotionRebroadcastDecision(false)}
                disabled={promotionRebroadcastSubmitting}
                className="w-full rounded-xl theme-soft text-white font-bold py-2.5 disabled:opacity-60"
              >
                No
              </button>
              <button
                type="button"
                onClick={() => void handlePromotionRebroadcastDecision(true)}
                disabled={promotionRebroadcastSubmitting}
                className="w-full rounded-xl bg-xtreme-green text-black font-bold py-2.5 disabled:opacity-60"
              >
                {promotionRebroadcastSubmitting ? 'Enviando...' : 'Sí, reenviar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {renameCarpetaModal}
      {playlistPickerSheet}

      {toast && (
        <div className="fixed bottom-36 left-1/2 -translate-x-1/2 theme-soft text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[70] fade-in-up">
          {appendTarget && appendProgress > 0 && appendProgress < 100
            ? `${toast} (${appendProgress}%)`
            : toast}
        </div>
      )}

      {appendingOverlay}

      {propagatePrompt && (
        <div className="fixed inset-0 z-[180] flex items-center justify-center p-6">
          <div className="absolute inset-0 bg-black/60" onClick={() => !propagating && setPropagatePrompt(null)} />
          <div className="relative theme-modal-panel rounded-2xl p-5 w-full max-w-sm">
            <h3 className="font-bold text-lg mb-1">Propagar carpeta</h3>
            <p className="text-sm theme-text-secondary mb-4">
              "{propagatePrompt.name}" ahora es pública. ¿Deseas enviarla a todos los usuarios?
            </p>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPropagatePrompt(null)}
                disabled={propagating}
                className="flex-1 py-2.5 rounded-xl text-sm font-bold theme-soft theme-pressable disabled:opacity-60"
              >
                No, solo pública
              </button>
              <button
                onClick={() => void confirmPropagate()}
                disabled={propagating}
                className="flex-1 py-2.5 rounded-xl text-sm font-bold bg-xtreme-green text-black disabled:opacity-60"
              >
                {propagating ? 'Enviando...' : 'Sí, enviar a todos'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Hidden file input also in the main return so "Subir canciones" works from
          the album window overlay (not only from the collection view). */}
      <input
        ref={appendInputRef}
        type="file"
        accept=".mp3,.mp4,audio/mpeg,audio/mp4,video/mp4"
        multiple
        className="hidden"
        onChange={(e) => void onAppendFilesSelected(e.target.files)}
      />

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
        offsetBottomPx={hasMiniPlayer ? 140 : 70}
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
