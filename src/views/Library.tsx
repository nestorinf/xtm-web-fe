import { useEffect, useMemo, useRef, useState } from 'react'
import Backdrop from '../components/Backdrop'
import { createPortal } from 'react-dom'
import { useLibraryStore } from '../stores/libraryStore'
import { audioA, audioB, usePlayerStore } from '../stores/playerStore'
import { useLocalStore } from '../stores/localStore'
import { useAuthStore } from '../stores/authStore'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import type { DjSoldShareItem, Track, TrackPromotionItem, UploadDraft, UserSummary } from '../stores/libraryStore'
import { downloadManyTracksOffline } from '../utils/download'
import { fetchTrackObjectUrlForPlayback, isTrackCached } from '../audioCache'
import { getApiUrl } from '../config'
import { getEffectiveTrackBpm, setStoredTrackBpm } from '../utils/bpmStore'
import { formatTrackMeta } from '../utils/trackMeta'
import { randomInt } from '../utils/secureRandom'
import { onActivateKey } from '../utils/a11y'
import BpmEditorSheet from '../components/BpmEditorSheet'
import { SkeletonCircle, SkeletonTrackList, SkeletonCardGrid } from '../components/Skeleton'
import { DndContext, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core'
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import ShareFolderToUsersSheet from '../components/ShareFolderToUsersSheet'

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
              ? 'rounded-xl mt-1 mb-2 border shadow-[0_2px_10px_rgba(158,254,60,0.14)]'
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
        className="w-10 h-10 rounded-full theme-soft theme-pressable theme-text-primary flex items-center justify-center border border-white/10 transition-all active:scale-95 shadow-[0_4px_14px_rgba(0,0,0,0.28)]"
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
  // Browsing a DJ's carpeta/promotion from the public "DJs" directory: playback
  // only — no 3-dot menu (download/add to playlist) or crossfade. Those actions
  // belong to the instructor's own library, once the carpeta is actually shared.
  readOnly?: boolean
  // Private carpetas/promotions previewed from the DJ directory: not even
  // playback for the instructor (only admins can still preview-play). They
  // must get real access (share/purchase) to actually listen.
  hidePlayback?: boolean
  // Carpeta/promoción abierta desde el perfil de un DJ (propio o ajeno, para
  // cualquier rol): al volver, en vez de un simple history.back(), navegamos
  // directo a ese perfil con la pestaña correspondiente ya tildada.
  backToDjProfileId?: string
  backToDjProfileTab?: 'public' | 'private' | 'promotions'
  coverUrl?: string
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

// Funciones de módulo (no closures de Library()) para que su nesting de
// funciones no se sume al de resolveRelatedClipMixes/removeMixTrack (S2004
// marcaba >4 niveles en ambas).
const countOverlappingTracks = (mix: SavedMix, baseTrackIds: Set<string>) =>
  mix.tracks.filter((track) => {
    const ids = [String(track.id || ''), String(track.ytId || '')].filter(Boolean)
    return ids.some((id) => baseTrackIds.has(id))
  }).length

// Misma razón que countOverlappingTracks: función de módulo para no sumar su
// nesting al de la función que la llama (S2004 marcaba >4 niveles inline).
const hasTracksOutsideMix = (mix: SavedMix, baseTrackIds: Set<string>) =>
  (mix.tracks || []).some((track) => {
    const clipTrackIds = [String(track.id || ''), String(track.ytId || '')].filter(Boolean)
    if (!clipTrackIds.length) return false
    return !clipTrackIds.some((id) => baseTrackIds.has(id))
  })

const withoutTrack = (mix: SavedMix, trackId: string): SavedMix => ({
  ...mix,
  tracks: mix.tracks.filter((track) => (track.ytId || track.id) !== trackId),
})

const sameId = (a: unknown, b: unknown) => String(a ?? '') === String(b ?? '')

// Refresca activeCollection con los datos más recientes de su store de origen
// tras un fetch. Función de módulo (no closure de Library()) para que su
// complejidad no se sume a la del componente (S3776 marcaba 19 cuando vivía
// inline en el useEffect); el criterio de cada rama es idéntico al original.
type ActiveCollectionStores = {
  playlists: any[]
  uploadedPlaylists: any[]
  djSoldPlaylists: any[]
  djSharedPlaylists: any[]
  sharedPlaylists: any[]
}

// Cada rama de resolveActiveCollectionRefresh en su propia función: mismo
// criterio que las demás funciones de módulo de esta ronda — Sonar puntúa
// cada una aparte, así que el dispatcher que las llama queda con solo un
// `if (cond) return branch(...)` por rama en vez de la búsqueda + early
// return + rebuild inline (S3776 marcaba 19).
const refreshPlaylistCollection = (prev: CollectionView, stores: ActiveCollectionStores): CollectionView | null => {
  const playlist = stores.playlists.find((item) => sameId(item.id, prev.sourceId))
  if (!playlist) return null
  return {
    ...prev,
    title: playlist.name,
    subtitle: `${playlist.tracks.length} canciones`,
    groups: [{ id: playlist.id, name: playlist.name, tracks: playlist.tracks }],
  }
}

const refreshUploadedCollection = (prev: CollectionView, stores: ActiveCollectionStores): CollectionView | null => {
  const playlist = stores.uploadedPlaylists.find((item) => sameId(item.id, prev.sourceId))
  if (!playlist) return null
  return {
    ...prev,
    subtitle: `${playlist.tracks.length} canciones`,
    groups: [{ id: playlist.id, name: playlist.name, tracks: playlist.tracks }],
  }
}

const refreshDjSoldCollection = (prev: CollectionView, stores: ActiveCollectionStores): CollectionView | null => {
  const playlist = stores.djSoldPlaylists.find((item) => sameId(item.id, prev.sourceId))
  if (!playlist) return null
  return {
    ...prev,
    title: playlist.name,
    subtitle: `${playlist.tracks.length} canciones · Mis pistas`,
    groups: [{ id: playlist.id, name: playlist.name, tracks: playlist.tracks }],
  }
}

const refreshDjSharedCollection = (prev: CollectionView, stores: ActiveCollectionStores): CollectionView | null => {
  const playlist = stores.djSharedPlaylists.find((item) => sameId(item.id, prev.sourceId) || sameId(item.playlistId, prev.sourceId))
  if (!playlist) return null
  return {
    ...prev,
    title: playlist.name,
    subtitle: `${playlist.tracks.length} canciones · DJ ${playlist.djUser.username || playlist.djUser.name}`,
    groups: [{ id: playlist.id, name: playlist.name, tracks: playlist.tracks || [] }],
  }
}

const refreshSharedCollection = (prev: CollectionView, stores: ActiveCollectionStores): CollectionView | null => {
  const playlist = stores.sharedPlaylists.find((item) => sameId(item.id, prev.sourceId) || sameId(item.id, prev.id))
  if (!playlist) return null
  return {
    ...prev,
    title: playlist.name,
    subtitle: `${playlist.tracks.length} canciones · Compartida`,
    groups: [{ id: playlist.id, name: playlist.name, tracks: playlist.tracks || [] }],
  }
}

const resolveActiveCollectionRefresh = (
  prev: CollectionView | null,
  stores: ActiveCollectionStores
): CollectionView | null => {
  if (!prev?.sourceId) return prev

  if (prev.kind === 'playlist') return refreshPlaylistCollection(prev, stores) || prev
  if (prev.kind === 'uploaded') return refreshUploadedCollection(prev, stores) || prev
  if (prev.kind === 'shared' && prev.id.startsWith('dj_sold_')) return refreshDjSoldCollection(prev, stores) || prev
  if (prev.kind === 'shared' && prev.id.startsWith('dj_shared_')) return refreshDjSharedCollection(prev, stores) || prev
  if (prev.kind === 'shared' && !prev.id.startsWith('dj_sold_') && !prev.id.startsWith('dj_shared_')) {
    return refreshSharedCollection(prev, stores) || prev
  }

  return prev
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

const parseDurationSec = (raw?: string) => {
  const value = String(raw || '').trim()
  if (!value) return 0
  const parts = value.split(':').map((p) => Number(p))
  if (parts.some((p) => Number.isNaN(p))) return 0
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  return parts[0] || 0
}

const formatSec = (total: number) => {
  const clamped = Math.max(0, Math.floor(total))
  const m = Math.floor(clamped / 60)
  const s = clamped % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

type MixClipDraft = { selected: boolean; expanded: boolean; startSec: number; endSec: number }

// Fila de una canción dentro de una colección (playlist/mix/carpeta). Extraída
// del .map anidado (grupo → canción) del render principal de Library para
// acotar su complejidad de anidamiento; el JSX y el comportamiento de cada
// handler son idénticos a los que tenía inline.
function CollectionTrackRow({
  song,
  group,
  songKey,
  activeCollection,
  allTracks,
  currentTrack,
  isPlaying,
  canReorderActiveCollection,
  canPlayInActiveCollection,
  canManagePromotions,
  myPromotionByPlaylistId,
  canClipCurrentMix,
  mixClipOpen,
  mixClipDrafts,
  setMixClipDrafts,
  initMixClipDrafts,
  setMixClipOpen,
  openActionsMenuId,
  setOpenActionsMenuId,
  canLike,
  canEditBpm,
  canEditPlaylist,
  isLiked,
  toggleLike,
  showEditBpm,
  setPlaylistPickerTrack,
  removeTrackFromActiveCollection,
  togglePlay,
  play,
  playWithCollectionCrossfade,
  updateCurrentClipBounds,
  seekActiveClipPreviewBoundary,
}: {
  song: Track
  group: CollectionView['groups'][number]
  songKey: string
  activeCollection: CollectionView
  allTracks: Track[]
  currentTrack: Track | null
  isPlaying: boolean
  canReorderActiveCollection: boolean
  canPlayInActiveCollection: (collection: CollectionView) => boolean
  canManagePromotions: boolean
  myPromotionByPlaylistId: Map<string, unknown>
  canClipCurrentMix: boolean
  mixClipOpen: boolean
  mixClipDrafts: Record<string, MixClipDraft>
  setMixClipDrafts: React.Dispatch<React.SetStateAction<Record<string, MixClipDraft>>>
  initMixClipDrafts: () => void
  setMixClipOpen: (open: boolean) => void
  openActionsMenuId: string | null
  setOpenActionsMenuId: React.Dispatch<React.SetStateAction<string | null>>
  canLike: boolean
  canEditBpm: boolean
  canEditPlaylist: boolean
  isLiked: (id: string) => boolean
  toggleLike: (song: Track) => Promise<void>
  showEditBpm: (trackId: string, bpm?: number) => void
  setPlaylistPickerTrack: (track: Track | null) => void
  removeTrackFromActiveCollection: (song: Track) => Promise<void>
  togglePlay: () => void
  play: (track: Track, queue: Track[]) => void
  playWithCollectionCrossfade: (collection: CollectionView, song: Track, queue: Track[]) => void
  updateCurrentClipBounds: (trackId: string, start: number, end: number) => void
  seekActiveClipPreviewBoundary: (trackId: string, seekTo: number) => void
}) {
  const playOrToggleSong = () => {
    if (!canPlayInActiveCollection(activeCollection)) return
    currentTrack?.id === song.id ? togglePlay() : playWithCollectionCrossfade(activeCollection, song, group.tracks)
  }
  // Botón play/pausa de la fila: si hay un recorte de mix en edición para
  // esta canción, reproduce/pausa el preview del recorte; si no, el
  // comportamiento normal de reproducir/alternar.
  const playOrPreviewSong = () => {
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
  }
  // Cierra el menú de acciones y ejecuta la acción elegida.
  const runTrackAction = (e: React.MouseEvent, action: () => void) => {
    e.preventDefault()
    e.stopPropagation()
    setOpenActionsMenuId(null)
    action()
  }
  // Abre el editor de recorte de mix para esta canción (creando su borrador si
  // no existe). Extraída del onClick del botón "Recortar" para acotar el
  // anidamiento; el comportamiento es idéntico al original.
  const openMixClipEditorForSong = () => {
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
  }
  // Editor de recorte inline para esta canción del mix.
  const renderMixClipEditor = () => {
    const draft = mixClipDrafts[song.id] || { selected: true, expanded: false, startSec: 0, endSec: 30 }
    const duration = Math.max(MIN_CLIP_SEC + 1, parseDurationSec(song.durationRaw || '0:30'))
    const start = Math.max(0, Math.min(duration, draft.startSec))
    const end = Math.max(0, Math.min(duration, draft.endSec))
    const toggleExpanded = () => {
      setMixClipDrafts((prev) => ({
        ...prev,
        [song.id]: { ...draft, expanded: !draft.expanded },
      }))
    }
    return (
      <div className="ml-8 mt-2 mb-1 rounded-xl theme-surface border border-white/10 p-2.5">
        <div
          onClick={(e) => {
            e.stopPropagation()
            toggleExpanded()
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return
            e.preventDefault()
            e.stopPropagation()
            toggleExpanded()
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
              }}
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
              }}
              className="w-full accent-xtreme-blue"
            />
          </div>
        )}
      </div>
    )
  }
  return (
    <SortableRow key={`${group.id}_${songKey}`} id={songKey}>
      {({ attributes, listeners }) => (
        <>
          <div
            onClick={playOrToggleSong}
            onKeyDown={onActivateKey(playOrToggleSong)}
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
                <p className={`text-[15px] font-semibold truncate ${currentTrack?.id === song.id ? 'text-xtreme-green' : 'theme-text-primary'}`}>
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
            {canPlayInActiveCollection(activeCollection) && (
            <button
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                playOrPreviewSong()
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
            )}
            {(!activeCollection.readOnly || activeCollection.id.startsWith('dj_shared_')) && !activeCollection.hidePlayback && (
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
            {song.isLocalOnly ? (
              <button
                onClick={(e) => runTrackAction(e, () => void removeTrackFromActiveCollection(song))}
                className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
              >
                <Icon name="delete" className="text-red-300" />
                <span>Eliminar canción</span>
              </button>
            ) : (
            <>
              {canLike && activeCollection.kind !== 'draft' && (!activeCollection.id.startsWith('dj_shared_') || song.canPlay) && (
                <button
                  onClick={(e) => runTrackAction(e, () => void toggleLike(song))}
                  className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                >
                  <Icon name={isLiked(song.id) ? 'favorite' : 'favorite_border'} className={isLiked(song.id) ? 'text-xtreme-green' : 'text-gray-300'} />
                  <span>{isLiked(song.id) ? 'Quitar de Me Gusta' : 'Guardar en Me Gusta'}</span>
                </button>
              )}
              {activeCollection.kind === 'mix' && activeCollection.sourceId && !activeCollection.isClipMix && (
                <button
                  onClick={(e) => runTrackAction(e, openMixClipEditorForSong)}
                  className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                >
                  <Icon name="content_cut" className="text-xtreme-green" />
                  <span>Recortar</span>
                </button>
              )}
              {canEditBpm && !activeCollection.id.startsWith('dj_shared_') && (
                <button
                  onClick={(e) => runTrackAction(e, () => showEditBpm(song.trackId || song.id, getEffectiveTrackBpm(song, DEFAULT_BPM)))}
                  className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                >
                  <Icon name="speed" className="text-gray-300" />
                  <span>Editar BPM</span>
                </button>
              )}
              {canEditPlaylist && (
              <button
                onClick={(e) => runTrackAction(e, () => setPlaylistPickerTrack({ ...song }))}
                className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
              >
                <Icon name="playlist_add" className="text-gray-300" />
                <span>Agregar a Playlist</span>
              </button>
              )}
              {(['liked', 'playlist', 'uploaded', 'mix', 'draft'].includes(activeCollection.kind) ||
                (activeCollection.kind === 'shared' && activeCollection.id.startsWith('dj_sold_'))) &&
                !activeCollection.isClipMix && (
                  <button
                    onClick={(e) => runTrackAction(e, () => void removeTrackFromActiveCollection(song))}
                    className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                  >
                    <Icon name="delete" className="text-red-300" />
                    <span>Eliminar canción</span>
                  </button>
                )}
            </>
            )}
            </ActionsDropdown>
            )}
          </div>
          {canClipCurrentMix && mixClipOpen && renderMixClipEditor()}
        </>
      )}
    </SortableRow>
  )
}

export default function Library() {
  const location = useLocation()
  const navigate = useNavigate()
  const { userId: routeUserId, visibility: routeVisibility, folderId: routeFolderId } = useParams<{ userId?: string; visibility?: string; folderId?: string }>()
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
  const libraryCategories = useLibraryStore((s) => s.libraryCategories)
  const uploadedPlaylists = useLibraryStore((s) => s.uploadedPlaylists)
  const djSoldPlaylists = useLibraryStore((s) => s.djSoldPlaylists)
  const djSharedPlaylists = useLibraryStore((s) => s.djSharedPlaylists)
  const myPromotions = useLibraryStore((s) => s.myPromotions)
  const uploadDrafts = useLibraryStore((s) => s.uploadDrafts)
  const users = useLibraryStore((s) => s.users)
  const sharedPlaylists = useLibraryStore((s) => s.sharedPlaylists)
  const toggleLike = useLibraryStore((s) => s.toggleLike)
  const isLiked = useLibraryStore((s) => s.isLiked)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canLike = hasPermission('gen_track_like')
  const canCreatePlaylist = hasPermission('gen_playlist_create')
  const canEditPlaylist = hasPermission('gen_playlist_edit')
  const canDeletePlaylist = hasPermission('gen_playlist_delete')
  const canPinPlaylist = hasPermission('gen_playlist_pin')
  const canEditBpm = hasPermission('gen_bpm_edit')
  const canShare = hasPermission('gen_playlist_share')
  const canUpload = hasPermission('gen_track_upload')
  const deletePlaylist = useLibraryStore((s) => s.deletePlaylist)
  const addLocalTrackToPlaylist = useLibraryStore((s) => s.addLocalTrackToPlaylist)
  const removeLocalTrackFromPlaylist = useLibraryStore((s) => s.removeLocalTrackFromPlaylist)
  const removeFromPlaylist = useLibraryStore((s) => s.removeFromPlaylist)
  const reorderLikedSongs = useLibraryStore((s) => s.reorderLikedSongs)
  const reorderPlaylistTracks = useLibraryStore((s) => s.reorderPlaylistTracks)
  const createPlaylist = useLibraryStore((s) => s.createPlaylist)
  const addToPlaylist = useLibraryStore((s) => s.addToPlaylist)
  const renamePlaylist = useLibraryStore((s) => s.renamePlaylist)
  const setPlaylistPinned = useLibraryStore((s) => s.setPlaylistPinned)
  const createUploadDraft = useLibraryStore((s) => s.createUploadDraft)
  const syncUploadDraft = useLibraryStore((s) => s.syncUploadDraft)
  const deleteUploadDraft = useLibraryStore((s) => s.deleteUploadDraft)
  const sharePlaylist = useLibraryStore((s) => s.sharePlaylist)
  const shareUploadedPlaylist = useLibraryStore((s) => s.shareUploadedPlaylist)
  const deleteUploadedPlaylist = useLibraryStore((s) => s.deleteUploadedPlaylist)
  const deleteUploadedTrack = useLibraryStore((s) => s.deleteUploadedTrack)
  const deleteDjSoldTrack = useLibraryStore((s) => s.deleteDjSoldTrack)
  const reorderDjSoldTracks = useLibraryStore((s) => s.reorderDjSoldTracks)
  const reorderUploadedTracks = useLibraryStore((s) => s.reorderUploadedTracks)
  const appendTracksToUploadedPlaylist = useLibraryStore((s) => s.appendTracksToUploadedPlaylist)
  const appendTracksToDjSoldPlaylist = useLibraryStore((s) => s.appendTracksToDjSoldPlaylist)
  const deleteDjSoldPlaylist = useLibraryStore((s) => s.deleteDjSoldPlaylist)
  const appendFilesToUploadDraft = useLibraryStore((s) => s.appendFilesToUploadDraft)
  const removeFileFromUploadDraft = useLibraryStore((s) => s.removeFileFromUploadDraft)
  const removeFileAtFromUploadDraft = useLibraryStore((s) => s.removeFileAtFromUploadDraft)
  const setUploadedPlaylistPinned = useLibraryStore((s) => s.setUploadedPlaylistPinned)
  const setSharedPlaylistPinned = useLibraryStore((s) => s.setSharedPlaylistPinned)
  const removeSharedPlaylist = useLibraryStore((s) => s.removeSharedPlaylist)
  const fetchLikes = useLibraryStore((s) => s.fetchLikes)
  const fetchUsers = useLibraryStore((s) => s.fetchUsers)
  const searchPlaylistShareUsers = useLibraryStore((s) => s.searchPlaylistShareUsers)
  const fetchSharedPlaylists = useLibraryStore((s) => s.fetchSharedPlaylists)
  const fetchUploadedPlaylists = useLibraryStore((s) => s.fetchUploadedPlaylists)
  const fetchDjSoldPlaylists = useLibraryStore((s) => s.fetchDjSoldPlaylists)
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

  const [filter, setFilter] = useState<'Todos' | 'Me Gusta' | 'Playlists' | 'Subidas' | 'Mixes' | 'Compartidas'>('Todos')
  const [activeCategoryId, setActiveCategoryId] = useState<string | null>(null)
  // Si la categoría activa se borra (p.ej. desde el modal global de categorías
  // abierto en otra pantalla), no debe quedar un filtro apuntando a un id que
  // ya no existe.
  useEffect(() => {
    if (activeCategoryId && !libraryCategories.some((c) => sameId(c.id, activeCategoryId))) {
      setActiveCategoryId(null)
    }
  }, [libraryCategories, activeCategoryId])
  const viewMode = useLocalStore((s) => s.libraryViewMode)
  const setViewMode = useLocalStore((s) => s.setLibraryViewMode)
  const [libraryQuery, setLibraryQuery] = useState('')
  const [showLibrarySearch, setShowLibrarySearch] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [newPlaylistPublic, setNewPlaylistPublic] = useState(false)
  const [addSongMenuOpen, setAddSongMenuOpen] = useState(false)
  const localAudioInputRef = useRef<HTMLInputElement>(null)
  const [showUpload, setShowUpload] = useState(false)
  const [uploadTarget, setUploadTarget] = useState<'uploaded' | 'dj_sold'>('uploaded')
  const [newName, setNewName] = useState('')
  const [uploadName, setUploadName] = useState('')
  const [uploadFiles, setUploadFiles] = useState<File[]>([])
  const [albumCoverFile, setAlbumCoverFile] = useState<File | null>(null)
  const [albumCoverPreview, setAlbumCoverPreview] = useState<string>('')
  const [djSoldLoading, setDjSoldLoading] = useState(false)
  const [libraryLoading, setLibraryLoading] = useState(true)
  const [uploadSheetSwipeY, setUploadSheetSwipeY] = useState(0)
  const [uploadSheetDragging, setUploadSheetDragging] = useState(false)
  const uploadSheetStartYRef = useRef<number | null>(null)
  const [playlistPickerTrack, setPlaylistPickerTrack] = useState<Track | null>(null)
  const [propagatePrompt, setPropagatePrompt] = useState<{ id: string; name: string } | null>(null)
  const [propagating, setPropagating] = useState(false)
  const [pickerSwipeY, setPickerSwipeY] = useState(0)
  const [pickerDragging, setPickerDragging] = useState(false)
  const pickerStartYRef = useRef<number | null>(null)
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
  const [sharesPopover, setSharesPopover] = useState<{ playlistId: string; users: DjSoldShareItem[]; loading: boolean } | null>(null)
  const [toast, setToast] = useState('')
  const [shareTarget, setShareTarget] = useState<ShareTarget>(null)
  const [shareUserQuery, setShareUserQuery] = useState('')
  const [playlistShareUsers, setPlaylistShareUsers] = useState<UserSummary[]>([])
  const [playlistShareLoading, setPlaylistShareLoading] = useState(false)
  const [selectedShareUserIds, setSelectedShareUserIds] = useState<string[]>([])
  // Nombrado para bajar un nivel de anidamiento donde estaba inline dentro de
  // un .map (S2004 marcaba >4 niveles) y para que Sonar puntúe su complejidad
  // aparte.
  const toggleShareUserId = (id: string) =>
    setSelectedShareUserIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  // Sheet de compartir la carpeta pública abierta con N instructores.
  const [shareFolderOpen, setShareFolderOpen] = useState(false)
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
  const [offlineDownloadKey, setOfflineDownloadKey] = useState<string | null>(null)
  const [offlineFailedTrackIds, setOfflineFailedTrackIds] = useState<Record<string, boolean>>({})
  // Live download progress for the visible "Descargar" overlay (per-song, one by one).
  const [downloadProgress, setDownloadProgress] = useState<{
    label: string
    index: number   // 0-based current track
    total: number
    title: string
    trackPercent: number // -1 = indeterminate (no Content-Length)
  } | null>(null)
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
  const [showCollectionSearch, setShowCollectionSearch] = useState(false)
  const [openActionsMenuId, setOpenActionsMenuId] = useState<string | null>(null)
  // Repetido en cada fila con menú de acciones (playlists, subidas,
  // compartidas, mixes, recortes) — nombrado para que Sonar puntúe su
  // complejidad aparte y para bajar un nivel de anidamiento donde estaba
  // inline dentro de un .map (S2004 marcaba >4 niveles).
  const toggleActionsMenu = (key: string) => setOpenActionsMenuId((prev) => (prev === key ? null : key))
  const [collectionCrossfadeOpen, setCollectionCrossfadeOpen] = useState(false)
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
  const isAdmin = authUser?.role === 'ADMINISTRADOR' || authUser?.role === 'ROOT'
  const isDj = authUser?.role === 'DJ'
  const isInstructor = authUser?.role === 'INSTRUCTOR'
  const permissions = authUser?.permissions ?? []
  // Sin bypass por rol: el acceso a estas acciones depende del permiso explícito,
  // que ya viene asignado por defecto a DJ (y a Admin/Root solo si se les otorga).
  // La gestión de carpetas (crear/editar/borrar) se divide por visibilidad: un DJ
  // puede tener permiso para privadas, públicas, ambas o ninguna, independiente
  // de dj_promotion_manage (que ahora solo cubre promociones).
  const canManageFolderPrivate = permissions.includes('dj_folder_private_manage')
  const canManageFolderPublic = permissions.includes('dj_folder_public_manage')
  const canManageAnyFolder = canManageFolderPrivate || canManageFolderPublic
  const canManageFolder = (isPublicFolder: boolean) => (isPublicFolder ? canManageFolderPublic : canManageFolderPrivate)
  const isMasterDj = permissions.includes('dj_master_access')
  // Un DJ sin dj_master_access no puede modificar (solo reproducir) una
  // carpeta propia (pública o privada) que en realidad creó un Admin/Root en
  // su nombre — dj_master_access permite crear una carpeta en el perfil de
  // OTRO DJ (ver createDjSoldPlaylist en el backend).
  const isFolderBlockedForDj = (playlist?: { createdByAdminOrRoot?: boolean } | null) =>
    isDj && !isMasterDj && !!playlist?.createdByAdminOrRoot
  const canViewDjSold = canManageAnyFolder || permissions.includes('dj_promotion_manage')
  const canManageDjSold = canManageAnyFolder
  const canViewDjShared = authUser?.role === 'INSTRUCTOR' || isAdmin || isDj
  const canManagePromotions = permissions.includes('dj_promotion_manage')
  const hideUploadsAndMixes = ['ADMINISTRADOR', 'INSTRUCTOR', 'DJ'].includes(String(authUser?.role || ''))
  const canViewUploadsAndMixes = !hideUploadsAndMixes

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
      setPlaylistShareUsers([])
      setPlaylistShareLoading(false)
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

  useEffect(() => {
    if (!shareTarget || shareTarget.type !== 'playlist' || !isInstructor) {
      setPlaylistShareUsers([])
      setPlaylistShareLoading(false)
      return
    }

    const query = shareUserQuery.trim()
    if (query.length < 3) {
      setPlaylistShareUsers([])
      setPlaylistShareLoading(false)
      return
    }

    let active = true
    setPlaylistShareLoading(true)
    const timer = window.setTimeout(() => {
      searchPlaylistShareUsers(query, 30)
        .then((items) => {
          if (!active) return
          setPlaylistShareUsers(items)
        })
        .catch(() => {
          if (!active) return
          setPlaylistShareUsers([])
        })
        .finally(() => {
          if (!active) return
          setPlaylistShareLoading(false)
        })
    }, 250)

    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [shareTarget, shareUserQuery, isInstructor, searchPlaylistShareUsers])

  const seekActiveClipPreviewBoundary = (previewTrackId: string, sec: number) => {
    if (currentTrack?.id !== previewTrackId) return
    const state = usePlayerStore.getState()
    const activeAudio = state.activeEngine === 'A' ? audioA : audioB
    if (!activeAudio?.src) return
    activeAudio.currentTime = Math.max(0, Number(sec || 0))
  }

  // Extraídos de los .map de recorte (mix-clip) en renderActiveCollectionView:
  // envolver esa sección en su propio const sumó un nivel de anidamiento y
  // estos handlers, ya al límite, pasaron a 5 niveles (S2004). Sacarlos como
  // funciones nombradas resta ese nivel sin cambiar el comportamiento.
  type MixClipDraft = { selected: boolean; expanded: boolean; startSec: number; endSec: number }
  const deselectMixClipDraft = (songId: string, draft: MixClipDraft) =>
    setMixClipDrafts((prev) => ({ ...prev, [songId]: { ...draft, selected: false } }))
  const toggleMixClipDraftExpanded = (songId: string, draft: MixClipDraft) =>
    setMixClipDrafts((prev) => ({ ...prev, [songId]: { ...draft, expanded: !draft.expanded } }))
  const setMixClipDraftSelected = (songId: string, draft: MixClipDraft, selected: boolean) =>
    setMixClipDrafts((prev) => ({ ...prev, [songId]: { ...draft, selected } }))
  const setMixClipDraftStart = (songId: string, draft: MixClipDraft, previewId: string, s: number, trackDuration: number) => {
    setMixClipDrafts((prev) => ({ ...prev, [songId]: { ...draft, startSec: s, endSec: draft.endSec } }))
    if (currentTrack?.id === previewId) {
      updateCurrentClipBounds(previewId, s, Number(draft.endSec || trackDuration))
      seekActiveClipPreviewBoundary(previewId, s)
    }
  }
  const setMixClipDraftEnd = (songId: string, draft: MixClipDraft, previewId: string, nextEnd: number) => {
    setMixClipDrafts((prev) => ({ ...prev, [songId]: { ...draft, startSec: draft.startSec, endSec: nextEnd } }))
    if (currentTrack?.id === previewId) {
      updateCurrentClipBounds(previewId, Number(draft.startSec || 0), nextEnd)
      seekActiveClipPreviewBoundary(previewId, Math.max(0, nextEnd - 0.01))
    }
  }
  const setAllMixClipDraftsSelected = (allTracks: Track[], selected: boolean) =>
    setMixClipDrafts((prev) => {
      const next = { ...prev }
      allTracks.forEach((song) => {
        const draftDuration = Math.max(MIN_CLIP_SEC + 1, parseDurationSec(song.durationRaw || '0:30'))
        const draft = next[song.id] || { selected: true, expanded: false, startSec: 0, endSec: Math.min(30, draftDuration) }
        next[song.id] = { ...draft, selected }
      })
      return next
    })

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

  // Extraído del updater de setSavedMixes en saveClipAsNewMix: envolver esa
  // sección en renderActiveCollectionView sumó un nivel de anidamiento y el
  // .filter() dentro del updater, ya al límite, pasó a 5 niveles (S2004).
  // Mismo resultado, solo nombrado y sacado del arrow.
  const withSavedMixPrepended = (prev: SavedMix[], mix: SavedMix) =>
    applySavedMixOrder([mix, ...prev.filter((m) => m.id !== mix.id)])

  const persistMixOrder = (mixes: SavedMix[]) => {
    try {
      localStorage.setItem(MIX_FOLDER_ORDER_STORAGE_KEY, JSON.stringify(mixes.map((mix) => mix.id)))
    } catch { }
  }

  useEffect(() => {
    setLibraryLoading(true)
    Promise.allSettled([fetchLikes(), fetchUsers(), fetchSharedPlaylists(), fetchUploadedPlaylists()]).finally(() =>
      setLibraryLoading(false)
    )
    if (canViewDjSold) {
      setDjSoldLoading(true)
      Promise.resolve(fetchDjSoldPlaylists()).finally(() => setDjSoldLoading(false))
      fetchMyPromotions()
      fetchPromotionSales()
    }
    if (canViewDjShared) fetchDjSharedPlaylists()
  }, [
    fetchLikes,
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

  // For instructors: group shared DJ playlists into Album → Carpetas. The album name
  // comes from the backend (`albumName`) when available; otherwise we group by DJ.
  const sharedAlbumLabel = (pl: { albumName?: string }) => {
    const a = String(pl.albumName || '').trim()
    return a || 'Sin álbum'
  }
  // Albums (groups) for the instructor's shared DJ playlists.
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

  // Lock the bottom nav while a download is in progress so the user can't switch
  // sections mid-download. App.tsx listens and disables the nav; cleared the moment
  // the whole download finishes or fails (downloadProgress → null).
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('xtm:download-busy', { detail: { busy: !!downloadProgress } }))
  }, [downloadProgress])
  useEffect(() => () => {
    window.dispatchEvent(new CustomEvent('xtm:download-busy', { detail: { busy: false } }))
  }, [])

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


  const ensureCollectionCached = async (label: string, tracks: Track[], key: string, opts?: { silent?: boolean }) => {
    const silent = !!opts?.silent
    if (!tracks.length) return
    const pending = tracks.filter((track) => !cachedTrackIds[track.id])
    if (!pending.length) {
      if (!silent) showToast(`${label} ya disponible offline`)
      return
    }
    const report = await withOfflineDownload(key, async () =>
      downloadManyTracksOffline(pending, silent ? undefined : (p) => {
        setDownloadProgress({ label, index: p.index, total: p.total, title: p.title, trackPercent: p.trackPercent })
      })
    ).finally(() => { if (!silent) setDownloadProgress(null) })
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
  const usesPlaylistShareSearch = shareTarget?.type === 'playlist' && isInstructor
  const shareUsersSource = useMemo(
    () => (usesPlaylistShareSearch ? playlistShareUsers : sortedUsers),
    [usesPlaylistShareSearch, playlistShareUsers, sortedUsers]
  )
  const availableShareUsers = useMemo(
    () =>
      shareUsersSource.filter((u) => {
        if (shareTarget?.ownerUserId && u.id === shareTarget.ownerUserId) return false
        return true
      }),
    [shareUsersSource, shareTarget]
  )
  const filteredShareUsers = useMemo(() => {
    if (usesPlaylistShareSearch) return availableShareUsers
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
  }, [usesPlaylistShareSearch, shareUserQuery, availableShareUsers])

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  const activeDjSoldPlaylist =
    activeCollection?.kind === 'shared' && activeCollection.id.startsWith('dj_sold_') && activeCollection.sourceId
      ? djSoldPlaylists.find((p) => String(p.id) === String(activeCollection.sourceId))
      : null

  // OJO: se declara despues de activeDjFolder (mas abajo) via función, no constante, porque
  // canEditCollectionTitle se usa antes en el archivo. Ver canManageActiveDjFolder.

  // Carpeta de DJ abierta, resuelta desde CUALQUIERA de las dos formas en que puede
  // llegar: `dj_sold_<id>` (carpeta propia, sale de djSoldPlaylists) o
  // `dj_shared_<shareId>` (carpeta de otro DJ gestionada por un master, o compartida;
  // sale de djSharedPlaylists). Mirar solo dj_sold_ dejaba el botón invisible justo en
  // el caso principal: un admin/master dentro de la carpeta de otro DJ.
  const activeDjFolder = (() => {
    if (!activeCollection || activeCollection.kind !== 'shared' || !activeCollection.sourceId) return null
    const sourceId = String(activeCollection.sourceId)
    if (activeCollection.id.startsWith('dj_sold_')) {
      const own = djSoldPlaylists.find((p) => String(p.id) === sourceId)
      if (!own) return null
      return {
        playlistId: String(own.id),
        name: own.name,
        isPublic: !!own.isPublic,
        ownerUserId: own.djUser?.id ? String(own.djUser.id) : undefined,
        createdAt: (own as any).createdAt ? String((own as any).createdAt) : null,
      }
    }
    if (activeCollection.id.startsWith('dj_shared_')) {
      // sourceId guarda el id REAL de la carpeta (`playlistId`), pero en filas sintéticas
      // ("public_73") ese campo NO coincide con `p.id`, que es el de la fila. Se busca por
      // los dos para no depender de cuál de los dos quedó guardado.
      const shared = djSharedPlaylists.find(
        (p) => String(p.playlistId ?? p.id) === sourceId || String(p.id) === sourceId
      )
      if (!shared) return null
      return {
        // En una DjSharedPlaylist el id de la fila es del SHARE, no de la carpeta.
        playlistId: String(shared.playlistId || shared.id),
        name: shared.name,
        isPublic: !!shared.isPublic,
        ownerUserId: shared.djUser?.id ? String(shared.djUser.id) : undefined,
        // folderCreatedAt es la fecha de la CARPETA; albumCreatedAt puede ser la del álbum.
        createdAt: (shared as any).folderCreatedAt ? String((shared as any).folderCreatedAt) : null,
      }
    }
    return null
  })()

  // Compartir con N instructores: solo carpetas PÚBLICAS y solo con dj_master_access.
  const canShareActiveDjFolder = !!activeDjFolder?.isPublic && isMasterDj

  /**
   * ¿El viewer puede editar/eliminar la carpeta abierta?
   *
   * Se apoya en activeDjFolder, que resuelve las DOS formas en que puede llegar una carpeta
   * (`dj_sold_` propia y `dj_shared_` de otro DJ). Antes esto miraba solo `dj_sold_`, así que
   * un admin/root/master dentro de la carpeta de otro DJ no veía renombrar ni eliminar,
   * aunque el backend se lo permitía (hasFolderManagePermission + master bypass).
   *
   * El permiso depende de la visibilidad, igual que en el backend:
   * dj_folder_public_manage / dj_folder_private_manage, con dj_master_access como bypass.
   */
  const canManageActiveDjFolder =
    !!activeDjFolder &&
    !activeCollection?.readOnly &&
    (isMasterDj || canManageFolder(activeDjFolder.isPublic))

  const canEditCollectionTitle = !!activeCollection && (
    (activeCollection.kind === 'playlist' && canEditPlaylist) ||
    (activeCollection.kind === 'shared' && canManageActiveDjFolder)
  )

  const [deletingDjFolder, setDeletingDjFolder] = useState(false)
  const [deleteFolderOpen, setDeleteFolderOpen] = useState(false)

  // Motivo por el que el backend rechazó el borrado (409 PROMOTION_ACTIVE): se muestra
  // dentro del mismo diálogo en vez de cerrarlo y tirar un toast que se pierde.
  const [deleteFolderError, setDeleteFolderError] = useState('')

  const confirmDeleteActiveDjFolder = async () => {
    if (!activeDjFolder || deletingDjFolder) return
    try {
      setDeletingDjFolder(true)
      setDeleteFolderError('')
      await deleteDjSoldPlaylist(activeDjFolder.playlistId)
      setDeleteFolderOpen(false)
      goBackFromCollection()
      showToast('Carpeta eliminada')
    } catch (e: any) {
      setDeleteFolderError(e?.message || 'No se pudo eliminar la carpeta')
    } finally {
      setDeletingDjFolder(false)
    }
  }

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
      } else if (activeCollection.kind === 'shared' && activeDjFolder) {
        // activeDjFolder cubre las DOS formas de llegar (`dj_sold_` propia y `dj_shared_`
        // de otro DJ) y expone el id REAL de la carpeta. Antes esto exigía el prefijo
        // `dj_sold_`: en una carpeta ajena el botón de editar ya se mostraba, pero el
        // submit no entraba en ninguna rama — el título se actualizaba en pantalla, salía
        // "Nombre actualizado" y nunca se llamaba al backend.
        await renameDjSoldPlaylist(activeDjFolder.playlistId, nextName)
      } else {
        throw new Error('No se pudo identificar la carpeta a renombrar')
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
          key: MIX_KEYS[randomInt(MIX_KEYS.length)],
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
    const applyBpmToMatchingTrack = (track: Track) =>
      isTrackMatchId(track, trackId) ? { ...track, bpm: resolved } : track
    setActiveCollection((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        groups: prev.groups.map((group) => ({
          ...group,
          tracks: group.tracks.map(applyBpmToMatchingTrack),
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

  // Mixes de recorte (clip) relacionados con la colección activa: primero los
  // que declaran esta colección como fuente (clipSourceMixId), y si no hay
  // ninguno, por solapamiento de pistas o coincidencia de nombre. Extraída del
  // IIFE anidado para acotar su complejidad; el criterio de scoring/orden es
  // idéntico al original.
  const resolveRelatedClipMixes = (collection: CollectionView, tracks: Track[]): SavedMix[] => {
    const sourceMixId = Number(collection.sourceId)
    const strictBySource = savedMixes
      .filter((mix) => mix.isClipMix && Number(mix.clipSourceMixId) === sourceMixId)
      .sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime())
    if (strictBySource.length) return strictBySource
    const baseTrackIds = new Set(
      tracks.flatMap((track) => [String(track.trackId || ''), String(track.id || '')].filter(Boolean))
    )
    const namePrefix = normalize(`recorte de ${collection.title}`)
    return savedMixes
      .filter((mix) => mix.isClipMix)
      .map((mix) => ({
        mix,
        overlap: countOverlappingTracks(mix, baseTrackIds),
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
  }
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
  // ── Browser-back integration for inner Library layers ──
  // Opening a collection / DJ album / shared album pushes a history entry tagged
  // with the resulting layer depth, so the phone's back gesture closes the topmost
  // layer while KEEPING the active tab/section (Compartidas, Me Gusta…) instead of
  // leaving the Library. UI back buttons call history.back() so both paths agree.
  const activeCollectionRef = useRef(activeCollection)
  activeCollectionRef.current = activeCollection
  const activeSharedAlbumRef = useRef(activeSharedAlbum)
  activeSharedAlbumRef.current = activeSharedAlbum

  const countOpenLayers = () =>
    (activeCollectionRef.current ? 1 : 0) +
    (activeSharedAlbumRef.current ? 1 : 0)

  const pushLayerHistory = (depth: number, replace = false) => {
    try {
      const nextState = { ...(window.history.state || {}), xtmLibDepth: depth }
      if (replace) window.history.replaceState(nextState, '')
      else window.history.pushState(nextState, '')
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
        }
        open -= 1
      }
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const openCollection = (view: CollectionView, options?: { replaceHistory?: boolean }) => {
    setCollectionQuery('')
    const wasOpen = !!activeCollectionRef.current
    activeCollectionRef.current = view
    // New layer (not replacing an already-open collection): own history entry.
    // When arriving via a deep link (e.g. from the DJ profile), replace the just-
    // pushed bare /library entry instead of stacking another one, so a single
    // back-tap returns straight to where the user came from.
    if (!wasOpen) pushLayerHistory(countOpenLayers(), options?.replaceHistory)
    setActiveCollection(normalizeCollectionView(view))
    setCollectionTitleEditor(null)
  }

  // Consume the collection's history entry; the popstate handler does the close.
  const closeCollectionLayer = () => {
    if (!activeCollectionRef.current) return
    window.history.back()
  }

  const goBackFromCollection = () => {
    setCollectionTitleEditor(null)
    // Abierta desde el perfil de un DJ (propio o ajeno, cualquier rol): volver
    // directo a ese perfil con su pestaña tildada, en vez de un history.back()
    // que aterriza en la entrada previa sin ese estado.
    const backToDjProfileId = activeCollection?.backToDjProfileId
    if (backToDjProfileId) {
      navigate(`/dj/${backToDjProfileId}`, { replace: true, state: { tab: activeCollection?.backToDjProfileTab || 'public' } })
      return
    }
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
    const fromSection = (location.state as any)?.fromSection
    navigate(location.pathname, { replace: true, state: fromSection ? { fromSection } : {} })
  }

  useEffect(() => {
    const state = (location.state || {}) as {
      openLikedCollection?: boolean
      openPlaylistId?: string
      openSharedPlaylistId?: string
      openDjSharedId?: string
      openDjPlaylistId?: string
      openCreateDjCarpeta?: 'PUBLIC' | 'PRIVATE'
      openMisPistas?: boolean
      autoAppend?: boolean
      readOnly?: boolean
      hidePlayback?: boolean
      fromSection?: string
      openFilter?: 'Todos' | 'Me Gusta' | 'Playlists' | 'Subidas' | 'Mixes' | 'Compartidas'
      backToDjProfileId?: string
      backToDjProfileTab?: 'public' | 'private' | 'promotions'
    }

    if (state.openFilter) {
      clearRouteOpenState()
      setFilter(state.openFilter)
      return
    }

    if (state.openCreateDjCarpeta && canManageDjSold) {
      clearRouteOpenState()
      setUploadTarget('dj_sold')
      setDjPlaylistVisibility(state.openCreateDjCarpeta)
      setShowUpload(true)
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
          // El id REAL de la carpeta, no el de la fila. Para una carpeta de otro DJ el
          // backend manda `id` del share o un sintetico ("public_73",
          // "promotion_purchase_9") y la carpeta real va en `playlistId`. sourceId es lo
          // que se manda a /dj-sold/playlists/:id/tracks: sin esto la subida pegaba
          // contra "public_73" y Prisma fallaba con "Argument `id` is missing".
          sourceId: (djShared as any).playlistId ?? djShared.id,
          title: djShared.name,
          subtitle: `${djShared.tracks.length} canciones · DJ ${djShared.djUser.username || djShared.djUser.name}`,
          readOnly: !!state.readOnly,
          hidePlayback: !!state.hidePlayback,
          coverUrl: djShared.coverUrl,
          backToDjProfileId: state.backToDjProfileId,
          backToDjProfileTab: state.backToDjProfileTab,
          groups: [{ id: djShared.id, name: djShared.name, tracks: djShared.tracks }],
        }, { replaceHistory: !!state.readOnly })
        return
      }
    }
  }, [location.state, likedSongs, playlists, sharedPlaylists, djSharedPlaylists, djSoldPlaylists, canManageDjSold, canManagePromotions])

  // Deep-link route: /dj/:userId/folder/:visibility/:folderId — own dj-sold carpeta,
  // reuses the same collection view (with upload) as any other dj_sold playlist.
  useEffect(() => {
    if (!routeFolderId) return
    const sold = djSoldPlaylists.find((p) => sameId(p.id, routeFolderId))
    if (!sold) return
    if (activeCollection?.id === `dj_sold_${sold.id}`) return
    openCollection({
      id: `dj_sold_${sold.id}`,
      kind: 'shared',
      sourceId: sold.id,
      title: sold.name,
      subtitle: `${sold.tracks.length} canciones · Mis pistas`,
      coverUrl: sold.coverUrl,
      readOnly: isFolderBlockedForDj(sold),
      backToDjProfileId: routeUserId,
      backToDjProfileTab: routeVisibility === 'private' ? 'private' : 'public',
      groups: [{ id: sold.id, name: sold.name, tracks: sold.tracks }],
    }, { replaceHistory: true })
    if ((location.state as any)?.autoAppend) {
      clearRouteOpenState()
      window.setTimeout(() => openAppendFiles(sold.id, 'dj_sold'), 100)
    }
  }, [routeFolderId, routeUserId, routeVisibility, djSoldPlaylists, activeCollection?.id])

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
    setCollectionCrossfadeOpen(false)
  }, [activeCollection?.id])

  const getTrackPersistKey = (_collectionKind: CollectionView['kind'], track: Track) => String(track.trackId || track.id || '')

  const getTrackDragKey = (collectionKind: CollectionView['kind'], track: Track, index: number) => {
    const persistKey = getTrackPersistKey(collectionKind, track)
    if (collectionKind === 'mix') return `${persistKey}::${index}`
    return persistKey
  }

  const patchMixTrackOrder = async (mixId: string, ids: string[]) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/mixer/${mixId}/reorder`), {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ trackIds: ids }),
    })
    if (!res.ok) throw new Error('No se pudo guardar el orden del mix')
  }

  // Persiste el nuevo orden en el backend correspondiente al tipo de colección.
  // Extraída la cadena if/else a una tabla de despacho para acotar su
  // complejidad; el criterio de cada rama (y el requisito de sourceId) es
  // idéntico al original.
  const persistCollectionOrder = async (collection: CollectionView, orderedTracks: Track[]) => {
    const ids = orderedTracks.map((track) => getTrackPersistKey(collection.kind, track))
    if (!ids.length) return

    try {
      if (collection.kind === 'liked') {
        await reorderLikedSongs(ids)
      } else if (collection.kind === 'playlist' && collection.sourceId) {
        // ids incluye locales + remotas en el orden visual completo; el store
        // filtra las remotas para el backend y persiste el orden completo aparte
        // para que una canción local mantenga su posición real entre las demás.
        await reorderPlaylistTracks(collection.sourceId, ids)
      } else if (collection.kind === 'uploaded' && collection.sourceId) {
        await reorderUploadedTracks(collection.sourceId, ids)
      } else if (collection.kind === 'mix' && collection.sourceId) {
        await patchMixTrackOrder(collection.sourceId, ids)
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
    !!collection && !collection.readOnly && ['liked', 'playlist', 'uploaded', 'shared'].includes(collection.kind)

  // Private carpetas/promotions previewed from the DJ directory: instructors get
  // no playback at all there (admins can still preview-play for QA).
  const canPlayInActiveCollection = (collection?: CollectionView | null) => {
    if (!collection) return false
    // Carpetas DJ compartidas/promocionadas: el backend marca canPlay por pista
    // según el rol (dueño/master/pública/comprador de promoción = true; vista
    // previa de carpeta privada para el resto = false). Esa bandera es la
    // autoridad, sin importar desde dónde se abrió la carpeta.
    if (collection.id.startsWith('dj_shared_')) {
      const firstTrack = collection.groups[0]?.tracks[0]
      if (firstTrack) return firstTrack.canPlay === true || isAdmin
    }
    return !collection.hidePlayback || isAdmin
  }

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

  const removeMixTrack = async (mixId: string, trackId: string) => {
    const headers = useAuthStore.getState().getHeaders()
    const res = await fetch(getApiUrl(`/mixer/${mixId}/track/${trackId}`), {
      method: 'DELETE',
      headers,
    })
    if (!res.ok) throw new Error('No se pudo eliminar la canción del mix')
    setSavedMixes((prev) => prev.map((mix) => (mix.id === mixId ? withoutTrack(mix, trackId) : mix)))
  }

  // Quita una pista local de un borrador de subida, por índice si el id sigue
  // el patrón local_*_N o por nombre de archivo si no. Extraída de
  // removeTrackFromActiveCollection para acotar su complejidad; el criterio
  // es idéntico al original.
  const removeDraftTrack = (sourceId: string, song: Track) => {
    const match = String(song.id || '').match(/^local_[^_]+_(\d+)$/)
    const fileIndex = match ? Number(match[1]) : Number.NaN
    if (Number.isFinite(fileIndex)) {
      removeFileAtFromUploadDraft(sourceId, fileIndex)
    } else {
      const localFileName = song.fileName || song.title
      removeFileFromUploadDraft(sourceId, localFileName)
    }
  }

  // Cada rama de eliminación devuelve si de verdad se quitó, para que
  // removeTrackFromActiveCollection sepa si debe actualizar la UI — igual
  // comportamiento que las guardas `if (!canX) return` que tenía inline, solo
  // que movidas a funciones propias para acotar la complejidad de esa función
  // (el switch de 7 ramas por sí solo ya no necesita cada guarda anidada).
  const removeLikedTrackGuarded = async (song: Track) => {
    if (!canLike) return false
    await toggleLike(song)
    return true
  }
  const removeLocalPlaylistTrackGuarded = async (sourceId: string, removeTrackId: string) => {
    if (!canEditPlaylist) return false
    await removeLocalTrackFromPlaylist(sourceId, removeTrackId)
    return true
  }
  const removePlaylistTrackGuarded = async (sourceId: string, removeTrackId: string) => {
    if (!canEditPlaylist) return false
    await removeFromPlaylist(sourceId, removeTrackId)
    return true
  }
  const removeUploadedTrackGuarded = async (sourceId: string, removeTrackId: string) => {
    if (!canUpload) return false
    await handleDeleteUploadedTrack(sourceId, removeTrackId)
    return true
  }
  const removeDjSoldTrackGuarded = async (sourceId: string, removeTrackId: string, readOnly: boolean | undefined) => {
    if (readOnly) return false
    await handleDeleteDjSoldTrack(sourceId, removeTrackId)
    return true
  }

  // Dispatcher de las 7 ramas por `kind`, en su propia función para que Sonar
  // la puntúe aparte de removeTrackFromActiveCollection (que además de este
  // switch tenía el try/catch y la actualización de grupos, sumando 17).
  // Mismo criterio de cada rama, devuelve si de verdad se quitó la pista.
  const performTrackRemoval = async (
    collection: CollectionView,
    song: Track,
    sourceId: string | undefined,
    removeTrackId: string
  ): Promise<boolean> => {
    if (collection.kind === 'liked') return removeLikedTrackGuarded(song)
    if (collection.kind === 'playlist' && sourceId && song.isLocalOnly) return removeLocalPlaylistTrackGuarded(sourceId, removeTrackId)
    if (collection.kind === 'playlist' && sourceId) return removePlaylistTrackGuarded(sourceId, removeTrackId)
    if (collection.kind === 'uploaded' && sourceId) return removeUploadedTrackGuarded(sourceId, removeTrackId)
    if (collection.kind === 'shared' && collection.id.startsWith('dj_sold_') && sourceId) {
      return removeDjSoldTrackGuarded(sourceId, removeTrackId, collection.readOnly)
    }
    if (collection.kind === 'mix' && sourceId) {
      await removeMixTrack(sourceId, removeTrackId)
      return true
    }
    if (collection.kind === 'draft' && sourceId) {
      removeDraftTrack(sourceId, song)
      return true
    }
    return false
  }

  const removeTrackFromActiveCollection = async (song: Track) => {
    if (!activeCollection) return
    const sourceId = activeCollection.sourceId
    const removeTrackId = getTrackPersistKey(activeCollection.kind, song)

    try {
      const removed = await performTrackRemoval(activeCollection, song, sourceId, removeTrackId)
      if (!removed) return

      const removeTrackFromGroup = (group: CollectionView['groups'][number]) => ({
        ...group,
        tracks: group.tracks.filter((track) => (track.trackId || track.id) !== removeTrackId),
      })
      setActiveCollection((prev) => {
        if (!prev) return prev
        const nextGroups = prev.groups.map(removeTrackFromGroup).filter((group) => group.tracks.length > 0)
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
    // Las playlists son siempre privadas: se comparten por invitacion (aceptar/rechazar),
    // no por visibilidad publica.
    createPlaylist(newName.trim(), undefined, false, activeCategoryId)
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
      setNewPlaylistPublic(false)
      setShowCreate(true)
      return
    }
    if (filter === 'Subidas' || filter === 'Mixes' || filter === 'Compartidas') {
      setUploadTarget('uploaded')
      setDjPlaylistVisibility('PRIVATE')
      setShowUpload(true)
      return
    }
    setShowCreate(true)
  }

  const getFilterActionLabel = () => {
    if (filter === 'Playlists') return activeCategoryName ? `Crear ${activeCategoryName.toLowerCase()}` : 'Crear playlist'
    if (filter === 'Subidas') return 'Subir playlist local'
    if (filter === 'Me Gusta') return 'Subir para Me Gusta'
    if (filter === 'Mixes') return 'Subir para Mix'
    if (filter === 'Compartidas') return 'Subir para compartir'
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
      <Backdrop className="absolute inset-0 bg-black/40" onClose={closePlaylistPicker} />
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

  // Per-song download progress overlay (one by one, in order). Rendered wherever a
  // "Descargar" can start.
  const downloadingOverlay = downloadProgress ? (() => {
    const dp = downloadProgress
    const indeterminate = dp.trackPercent < 0
    const songNum = Math.min(dp.index + 1, dp.total)
    // Overall progress across the collection = finished songs + current song fraction.
    const overall = dp.total > 0
      ? Math.round(((dp.index + (indeterminate ? 0 : dp.trackPercent / 100)) / dp.total) * 100)
      : 0
    return (
      <div className="fixed inset-0 z-[210] flex items-center justify-center bg-black/60 px-6">
        <div className="theme-modal-panel rounded-2xl px-6 py-5 flex flex-col items-center gap-3 w-full max-w-[320px]">
          <div className="w-10 h-10 border-3 border-xtreme-green border-t-transparent rounded-full animate-spin" style={{ borderWidth: 3 }} />
          <p className="text-sm font-bold text-center">
            Descargando {songNum} de {dp.total}
          </p>
          <p className="text-xs theme-text-muted text-center truncate w-full" title={dp.title}>{dp.title}</p>
          {/* Current song progress */}
          <div className="w-full">
            <div className="flex items-center justify-between text-[11px] theme-text-muted mb-1">
              <span>Esta canción</span>
              <span>{indeterminate ? 'descargando…' : `${dp.trackPercent}%`}</span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
              {indeterminate ? (
                <div className="h-full w-1/3 bg-xtreme-green/70 animate-pulse" />
              ) : (
                <div className="h-full bg-xtreme-green transition-[width] duration-150" style={{ width: `${dp.trackPercent}%` }} />
              )}
            </div>
          </div>
          {/* Overall progress across the collection */}
          {dp.total > 1 && (
            <div className="w-full">
              <div className="flex items-center justify-between text-[11px] theme-text-muted mb-1">
                <span>Total</span>
                <span>{overall}%</span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                <div className="h-full bg-xtreme-blue transition-[width] duration-150" style={{ width: `${overall}%` }} />
              </div>
            </div>
          )}
        </div>
      </div>
    )
  })() : null

  const renameCarpetaModal = renameCarpeta ? (
    <div className="fixed inset-0 z-[200] flex flex-col justify-end">
      <Backdrop className="absolute inset-0 bg-black/40" onClose={closeRenameCarpeta} />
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
      if (!uploadName.trim()) return showToast('Agrega nombre a la carpeta')
      void (async () => {
        try {
          setUploadSubmitting(true)
          const isPublic = djPlaylistVisibility === 'PUBLIC'
          if (!canManageFolder(isPublic)) {
            showToast(isPublic ? 'No tienes permiso para crear carpetas públicas' : 'No tienes permiso para crear carpetas privadas')
            setUploadSubmitting(false)
            return
          }
          await createEmptyDjSoldPlaylist(uploadName.trim(), isPublic, albumCoverFile)
          showToast(isPublic ? 'Carpeta pública creada' : 'Carpeta creada')
          await fetchDjSoldPlaylists()
        } catch (error: any) {
          showToast(error?.message || 'No se pudo crear la carpeta')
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

  // Si prev sigue apuntando a este borrador, refresca su subtítulo/tracks; si
  // el conteo y el subtítulo no cambiaron, devuelve prev sin tocar (evita un
  // re-render innecesario). Extraída del IIFE anidado dentro del useEffect
  // para acotar su complejidad; el criterio es idéntico al original.
  const resolveDraftCollectionUpdate = (
    prev: CollectionView,
    draft: UploadDraft,
    localTracks: Track[],
  ): CollectionView => {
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
  }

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
        ? resolveDraftCollectionUpdate(prev, draft, localTracks)
        : prev
    )
  }, [uploadDrafts, activeDraftSourceId])

  useEffect(() => {
    if (!canViewUploadsAndMixes && (filter === 'Subidas' || filter === 'Mixes')) {
      setFilter('Todos')
    }
  }, [canViewUploadsAndMixes, filter])

  useEffect(() => {
    setActiveCollection((prev) =>
      resolveActiveCollectionRefresh(prev, { playlists, uploadedPlaylists, djSoldPlaylists, djSharedPlaylists, sharedPlaylists })
    )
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
        await sharePlaylist(shareTarget.id, userId)
      } else if (shareTarget.type === 'uploaded') {
        await shareUploadedPlaylist(shareTarget.id, userId)
      } else if (shareTarget.type === 'dj_sold') {
        await shareDjSoldPlaylist(shareTarget.id, [userId])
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
    } catch (e: any) {
      // El backend explica el motivo (p.ej. ya compartida con ese usuario): mostrarlo
      // en vez de un generico que no dice nada.
      showToast(e?.message || 'No se pudo compartir')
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
      await shareDjSoldPlaylist(shareTarget.id, selectedShareUserIds)
      setShareTarget(null)
      setShareUserQuery('')
      setSelectedShareUserIds([])
      showToast('Carpeta compartida')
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


  // Toggle a carpeta (djSold) public/private. When it becomes public, ask whether
  // to propagate (send to all users).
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

  // Extraído del onClick del menú de acciones del mix: envolver esa sección
  // en renderActiveCollectionView sumó un nivel de anidamiento y este handler,
  // ya al límite, pasó a 5 niveles (S2004). Mismo comportamiento, solo
  // nombrado y sacado del .map.
  const handleDeleteMix = async (mixId: string) => {
    setOpenActionsMenuId(null)
    const token = useAuthStore.getState().token
    const res = await fetch(getApiUrl(`/mixer/${mixId}`), {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) return showToast('No se pudo eliminar mix')
    setSavedMixes((prev) => prev.filter((m) => m.id !== mixId))
    showToast('Mix eliminado')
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
        const newTracks = await appendTracksToDjSoldPlaylist(appendTarget.id, selected, (percent) => {
          setAppendProgress(percent)
        })
        // Merge the tracks returned by the upload itself right into the open
        // view — don't rely solely on the refetches below, which read from
        // djSoldPlaylists ("mis carpetas") and can miss the folder entirely
        // when it's actually someone else's (a master managing another DJ's
        // carpeta opens a dj_shared_ collection backed by djSharedPlaylists),
        // or lose the update to an in-flight, out-of-order refetch.
        if (newTracks.length) {
          setActiveCollection((prev) =>
            prev && prev.sourceId != null && String(prev.sourceId) === String(appendTarget.id)
              ? { ...prev, groups: [{ ...prev.groups[0], tracks: [...(prev.groups[0]?.tracks || []), ...newTracks] }] }
              : prev
          )
        }
        await Promise.all([fetchDjSoldPlaylists(), fetchDjSharedPlaylists()])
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

  // libraryCategories solo contiene categorías custom: las 4 estándar
  // (Todos/Me Gusta/Playlists/Compartidas) son tabs fijos en la barra y no
  // pasan por el backend.
  const customCategories = libraryCategories

  // El bloque de detalle de una colección activa vive en su propio const
  // (era un `if (activeCollection) { ... }` inline de ~950 líneas en el
  // cuerpo del componente) para que Sonar puntúe su complejidad aparte —
  // esa complejidad estructural (todo un nivel extra de anidamiento sobre
  // ~950 líneas) era el principal responsable del 177 en Library(). Mismo
  // criterio que renderPromotionDetailView en DjPromotions/DjPromotions.tsx.
    // Hero (cover + título editable) y fila de botones de acción, cada uno en
    // su propio const: mismos closures de renderActiveCollectionView (incluida
    // la narrowing de activeCollection ya hecha arriba), pero Sonar puntúa la
    // complejidad de cada función por separado — mismo criterio del resto de
    // la limpieza de Sonar.
  const renderCollectionHero = () => {
    if (!activeCollection) return null
    const isDjFolderHero =
      activeCollection.kind === 'shared' &&
      (activeCollection.id.startsWith('dj_sold_') || activeCollection.id.startsWith('dj_shared_'))
    return (
      <div className={`shrink-0 relative theme-collection-hero ${isDjFolderHero ? 'p-4 pb-4' : 'p-5 pb-8'}`}>
        <button
          onClick={goBackFromCollection}
          className="theme-floating-back"
        >
          <Icon name="arrow_back" />
        </button>
        {activeCollection.coverUrl && (
          <div className={`${isDjFolderHero ? 'pt-2' : 'pt-4'} flex justify-center`}>
            <div
              className={`w-full ${isDjFolderHero ? 'max-w-[92px]' : 'max-w-[260px]'} aspect-square rounded-2xl overflow-hidden player-surface-strong`}
            >
              <img src={activeCollection.coverUrl} alt="" className="w-full h-full object-cover" />
            </div>
          </div>
        )}
        <div className={`${activeCollection.coverUrl ? (isDjFolderHero ? 'mt-3' : 'mt-8') : 'pt-14 pl-10'} pr-2`}>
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
                className={`flex-1 min-w-0 h-11 bg-transparent border-0 shadow-none outline-none px-0 font-black leading-tight theme-collection-hero-title placeholder:text-white/35 ${isDjFolderHero ? 'text-xl sm:text-2xl' : 'text-3xl sm:text-5xl'}`}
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
              <h1 className={`flex-1 min-w-0 font-black leading-tight break-words theme-collection-hero-title ${isDjFolderHero ? 'text-xl sm:text-2xl' : 'text-3xl sm:text-5xl'}`}>{activeCollection.title}</h1>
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
          <p className={`${isDjFolderHero ? 'mt-1 text-xs' : 'mt-2'} theme-collection-hero-subtitle`}>{activeCollection.subtitle}</p>
        </div>
      </div>
    )
  }

  const renderCollectionActionButtons = (allTracks: Track[], canClipCurrentMix: boolean, initMixClipDrafts: () => void) => {
    if (!activeCollection) return null
    const isDjFolderHero =
      activeCollection.kind === 'shared' &&
      (activeCollection.id.startsWith('dj_sold_') || activeCollection.id.startsWith('dj_shared_'))
    return (
      <div className={`shrink-0 px-4 ${isDjFolderHero ? 'mt-1 mb-1' : 'mt-2 mb-3'} flex items-center justify-between`}>
        {(!activeCollection.readOnly || activeCollection.id.startsWith('dj_shared_')) && !activeCollection.hidePlayback && (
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
        )}
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowCollectionSearch((v) => !v)}
            className={`w-12 h-12 rounded-full flex items-center justify-center transition-colors ${showCollectionSearch ? 'theme-chip-active' : 'theme-soft theme-pressable'}`}
            title="Buscar"
            aria-label={`Buscar en ${activeCollection.title}`}
          >
            <Icon name="search" className="text-[22px]" />
          </button>
          {/* Compartir esta carpeta pública con N instructores (dj_master_access) */}
          {canShareActiveDjFolder && (
            <button
              onClick={() => setShareFolderOpen(true)}
              className="w-12 h-12 rounded-full theme-soft theme-pressable flex items-center justify-center"
              title="Compartir carpeta"
              aria-label={`Compartir ${activeCollection.title}`}
            >
              <Icon name="group_add" className="text-[22px]" />
            </button>
          )}
          {canManageActiveDjFolder && (
            <button
              onClick={() => { setDeleteFolderError(''); setDeleteFolderOpen(true) }}
              disabled={deletingDjFolder}
              className="w-12 h-12 rounded-full theme-soft theme-pressable flex items-center justify-center text-red-300 disabled:opacity-50"
              title="Eliminar carpeta"
              aria-label={`Eliminar ${activeCollection.title}`}
            >
              <Icon name={deletingDjFolder ? 'autorenew' : 'delete'} className={`text-[22px] ${deletingDjFolder ? 'animate-spin' : ''}`} />
            </button>
          )}
          {activeCollection.kind === 'draft' && (
            <button
              onClick={() => void syncActiveDraft()}
              className="w-12 h-12 rounded-full bg-xtreme-green text-black flex items-center justify-center shadow-[0_0_14px_rgba(158,254,60,0.24)]"
              title="sincronizar"
            >
              <Icon name="sync" className="text-[24px]" />
            </button>
          )}
          {activeCollection.kind === 'shared' && activeCollection.id.startsWith('dj_sold_') && !activeCollection.readOnly && (
            <button
              onClick={() => {
                if (!activeCollection.sourceId || syncingDjSoldPlaylistId === activeCollection.sourceId) return
                void syncDjSoldLibrary(activeCollection.sourceId)
              }}
              className="w-12 h-12 rounded-full bg-xtreme-green text-black flex items-center justify-center shadow-[0_0_14px_rgba(158,254,60,0.24)]"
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
              className={`w-12 h-12 rounded-full flex items-center justify-center shadow-[0_0_14px_rgba(158,254,60,0.24)] ${mixClipOpen ? 'bg-xtreme-blue text-white' : 'bg-xtreme-green text-black'}`}
              title="recortar mix"
            >
              <Icon name="content_cut" className="text-[24px]" />
            </button>
          )}
          {canUseCollectionCrossfade(activeCollection) && (
            <div className="relative">
              <button
                onClick={() => setCollectionCrossfadeOpen((prev) => !prev)}
                className={`relative w-12 h-12 rounded-full flex items-center justify-center shadow-[0_0_14px_rgba(158,254,60,0.24)] ${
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
                            : 'theme-soft theme-pressable theme-text-primary'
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
          {canPlayInActiveCollection(activeCollection) && (
            <button
              onClick={() => {
                if (!allTracks.length) return
                currentTrack?.id === allTracks[0].id
                  ? togglePlay()
                  : playWithCollectionCrossfade(activeCollection, allTracks[0], allTracks)
              }}
              className="w-12 h-12 rounded-full bg-xtreme-green text-black flex items-center justify-center shadow-[0_0_14px_rgba(158,254,60,0.24)]"
            >
              <Icon name={currentTrack?.id === allTracks[0]?.id && isPlaying ? 'pause' : 'play_arrow'} className="text-[24px]" />
            </button>
          )}
          {activeCollection.kind !== 'mix' && !activeCollection.readOnly && (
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
                  if (
                    activeCollection.kind === 'shared' &&
                    activeCollection.sourceId &&
                    (activeCollection.id.startsWith('dj_sold_') || activeCollection.id.startsWith('dj_shared_'))
                  ) {
                    openAppendFiles(activeCollection.sourceId, 'dj_sold')
                    return
                  }
                  if (activeCollection.kind === 'playlist') {
                    setAddSongMenuOpen(true)
                    return
                  }
                  if (activeCollection.kind === 'liked') {
                    navigate('/search')
                    return
                  }
                  showToast('Esta sección no permite subir archivos')
                }}
                className="w-12 h-12 rounded-full bg-xtreme-green text-black flex items-center justify-center shadow-[0_0_14px_rgba(158,254,60,0.24)]"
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
    )
  }

  const renderActiveCollectionView = () => {
    if (!activeCollection) return null
    const q = normalize(collectionQuery)
    const trackMatchesCollectionQuery = (track: Track) => {
      if (!q) return true
      return normalize(track.title).includes(q) || normalize(track.channel).includes(q)
    }
    const filterGroupTracksByQuery = (group: CollectionView['groups'][number]) => ({
      ...group,
      tracks: (Array.isArray(group.tracks) ? group.tracks : []).filter(trackMatchesCollectionQuery),
    })
    const safeGroups = Array.isArray(activeCollection.groups) ? activeCollection.groups : []
    const visibleGroups = safeGroups
      .map(filterGroupTracksByQuery)
      .filter((group) => group.tracks.length > 0)
    const allTracks = flattenCollectionTracks(safeGroups)
    const isMixCollection = activeCollection.kind === 'mix' && !!activeCollection.sourceId
    const canClipCurrentMix = isMixCollection && !activeCollection.isClipMix
    const collectTrackIds = (track: Track): string[] => {
      const ids: string[] = []
      if (track.trackId) ids.push(String(track.trackId))
      if (track.id) ids.push(String(track.id))
      return ids
    }
    const baseMixTrackIds = new Set(allTracks.flatMap(collectTrackIds))
    const relatedClipMixes = isMixCollection ? resolveRelatedClipMixes(activeCollection, allTracks) : []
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
        (activeCollection.kind === 'shared' && activeCollection.id.startsWith('dj_sold_') && canViewDjSold && !activeCollection.readOnly))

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
          key: (track as any).key || MIX_KEYS[randomInt(MIX_KEYS.length)],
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
        setSavedMixes((prev) => withSavedMixPrepended(prev, savedMix))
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
        {renderCollectionHero()}
        {renderCollectionActionButtons(allTracks, canClipCurrentMix, initMixClipDrafts)}

        {showCollectionSearch && (
          <div className="shrink-0 px-4 pb-3 flex items-center gap-2">
            <Icon name="search" className="theme-text-muted text-lg" />
            <input
              value={collectionQuery}
              onChange={(e) => setCollectionQuery(e.target.value)}
              placeholder={`Buscar en ${activeCollection.title}`}
              autoFocus
              className="flex-1 h-9 bg-transparent border-0 outline-none text-sm placeholder:text-[color:var(--text-muted)]"
              style={{ color: 'var(--text-primary)' }}
            />
            {collectionQuery && (
              <button onClick={() => setCollectionQuery('')} className="theme-text-muted" aria-label="Limpiar búsqueda">
                <Icon name="close" className="text-lg" />
              </button>
            )}
          </div>
        )}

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
                        {group.tracks.map((song, songIndex) => (
                          <CollectionTrackRow
                            key={`${group.id}_${getTrackDragKey(activeCollection.kind, song, songIndex)}`}
                            song={song}
                            group={group}
                            songKey={getTrackDragKey(activeCollection.kind, song, songIndex)}
                            activeCollection={activeCollection}
                            allTracks={allTracks}
                            currentTrack={currentTrack}
                            isPlaying={isPlaying}
                            canReorderActiveCollection={canReorderActiveCollection}
                            canPlayInActiveCollection={canPlayInActiveCollection}
                            canManagePromotions={canManagePromotions}
                            myPromotionByPlaylistId={myPromotionByPlaylistId}
                            canClipCurrentMix={canClipCurrentMix}
                            mixClipOpen={mixClipOpen}
                            mixClipDrafts={mixClipDrafts}
                            setMixClipDrafts={setMixClipDrafts}
                            initMixClipDrafts={initMixClipDrafts}
                            setMixClipOpen={setMixClipOpen}
                            openActionsMenuId={openActionsMenuId}
                            setOpenActionsMenuId={setOpenActionsMenuId}
                            canLike={canLike}
                            canEditBpm={canEditBpm}
                            canEditPlaylist={canEditPlaylist}
                            isLiked={isLiked}
                            toggleLike={toggleLike}
                            showEditBpm={showEditBpm}
                            setPlaylistPickerTrack={setPlaylistPickerTrack}
                            removeTrackFromActiveCollection={removeTrackFromActiveCollection}
                            togglePlay={togglePlay}
                            play={play}
                            playWithCollectionCrossfade={playWithCollectionCrossfade}
                            updateCurrentClipBounds={updateCurrentClipBounds}
                            seekActiveClipPreviewBoundary={seekActiveClipPreviewBoundary}
                          />
                        ))}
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
                          onClick={() => deselectMixClipDraft(song.id, draft)}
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
                            toggleMixClipDraftExpanded(song.id, draft)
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
                                onChange={(e) => setMixClipDraftSelected(song.id, draft, e.target.checked)}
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
                              onChange={(e) =>
                                setMixClipDraftStart(song.id, draft, `clip-preview:${song.id}`, Number(e.target.value || 0), duration)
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
                              onChange={(e) =>
                                setMixClipDraftEnd(song.id, draft, `clip-preview:${song.id}`, Number(e.target.value || duration))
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
                  const hasOutOfMixTracks = hasTracksOutsideMix(clipMix, baseMixTrackIds)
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
                    onClick={() => setAllMixClipDraftsSelected(allTracks, true)}
                    className="h-10 w-full rounded-xl text-sm font-semibold theme-chip-ghost"
                  >
                    Seleccionar todas
                  </button>
                  <button
                    onClick={() => setAllMixClipDraftsSelected(allTracks, false)}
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
          <div className="fixed bottom-36 left-1/2 -translate-x-1/2 theme-soft theme-text-primary text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[70] fade-in-up">
            {toast}
          </div>
        )}

        {playlistPickerSheet}
        {renameCarpetaModal}
        {appendingOverlay}
        {downloadingOverlay}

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
        <input
          ref={localAudioInputRef}
          type="file"
          accept=".mp3,audio/mpeg"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (!file || !activeCollection.sourceId) return
            const isMp3 = file.type === 'audio/mpeg' || /\.mp3$/i.test(file.name)
            if (!isMp3) {
              showToast('Solo se permiten archivos MP3')
              return
            }
            try {
              await addLocalTrackToPlaylist(activeCollection.sourceId, file)
              showToast('Canción local agregada')
            } catch {
              showToast('No se pudo agregar la canción local')
            }
          }}
        />
        {addSongMenuOpen && (
          <div className="fixed inset-0 z-[95] flex flex-col justify-end">
            <Backdrop className="absolute inset-0 bg-black/60" onClose={() => setAddSongMenuOpen(false)} />
            <div
              className="relative liquid-glass-strong rounded-t-2xl p-5 pb-[calc(max(env(safe-area-inset-bottom),12px)+76px)]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-12 h-1 rounded-full bg-white/20 mx-auto mb-4" />
              <p className="text-xs text-gray-400 font-semibold uppercase tracking-wider px-1 mb-2">Agregar canción</p>
              <button
                onClick={() => {
                  setAddSongMenuOpen(false)
                  navigate('/search')
                }}
                className="w-full flex items-center gap-3 px-3 py-3.5 rounded-xl theme-soft theme-pressable text-left mb-2"
              >
                <span className="w-9 h-9 rounded-full bg-xtreme-green/15 flex items-center justify-center shrink-0">
                  <Icon name="search" className="text-xtreme-green text-lg" />
                </span>
                <div>
                  <p className="text-sm font-semibold">Agregar canción desde buscador</p>
                  <p className="text-[11px] text-gray-400">Busca y agrega canciones desde el buscador</p>
                </div>
              </button>
              <button
                onClick={() => {
                  setAddSongMenuOpen(false)
                  localAudioInputRef.current?.click()
                }}
                className="w-full flex items-center gap-3 px-3 py-3.5 rounded-xl theme-soft theme-pressable text-left"
              >
                <span className="w-9 h-9 rounded-full bg-white/10 flex items-center justify-center shrink-0">
                  <Icon name="folder" className="text-gray-300 text-lg" />
                </span>
                <div>
                  <p className="text-sm font-semibold">Agregar canción local</p>
                  <p className="text-[11px] text-gray-400">Se guarda solo en este dispositivo, no se sincroniza</p>
                </div>
              </button>
            </div>
          </div>
        )}
      {shareFolderOpen && activeDjFolder && (
        <ShareFolderToUsersSheet
          folderId={activeDjFolder.playlistId}
          folderName={activeDjFolder.name}
          folderCreatedAt={activeDjFolder.createdAt}
          ownerUserId={activeDjFolder.ownerUserId}
          hasMiniPlayer={hasMiniPlayer}
          onClose={() => setShareFolderOpen(false)}
          onShared={(count) => {
            setShareFolderOpen(false)
            showToast(`Carpeta compartida con ${count} usuario(s)`)
          }}
        />
      )}

      {deleteFolderOpen && activeDjFolder && (
        <div className="fixed inset-0 z-[240] flex items-center justify-center px-4">
          <button
            type="button"
            className="absolute inset-0 bg-black/70"
            onClick={() => !deletingDjFolder && setDeleteFolderOpen(false)}
            aria-label="Cerrar"
          />
          <div className="relative w-full max-w-sm rounded-2xl theme-modal-panel border border-white/10 p-5 space-y-4">
            <h4 className="text-base font-bold">
              Eliminar carpeta {activeDjFolder.isPublic ? 'pública' : 'privada'}
            </h4>
            <p className="text-sm theme-text-secondary">
              Se dará de baja <span className="font-semibold theme-text-primary">"{activeDjFolder.name}"</span> y
              dejará de estar disponible para los usuarios que la tengan.
            </p>
            <p className="text-[11px] theme-text-muted">
              La carpeta y sus pistas no se borran: quedan registradas para las promociones y
              compras que la referencian.
            </p>
            {deleteFolderError && (
              <p className="text-xs font-semibold text-red-300 theme-soft rounded-lg px-3 py-2">
                {deleteFolderError}
              </p>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setDeleteFolderOpen(false)}
                disabled={deletingDjFolder}
                className="flex-1 theme-soft border border-white/10 rounded-xl py-2.5 text-sm font-bold disabled:opacity-60"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void confirmDeleteActiveDjFolder()}
                disabled={deletingDjFolder}
                className="flex-1 bg-red-500/90 text-white rounded-xl py-2.5 text-sm font-bold disabled:opacity-60"
              >
                {deletingDjFolder ? 'Eliminando...' : 'Eliminar'}
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
    )
  }

  if (activeCollection) return renderActiveCollectionView()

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
                    // Ver nota en el deep-link de openDjPlaylistId: `id` puede ser
                    // sintetico ("public_73"); el id real de la carpeta es `playlistId`.
                    sourceId: (pl as any).playlistId ?? pl.id,
                    title: pl.name,
                    subtitle: `${pl.tracks.length} canciones · DJ ${pl.djUser.username || pl.djUser.name}`,
                    coverUrl: pl.coverUrl,
                    // Carpeta privada sin acceso real (vista previa): oculta descargar/
                    // acciones. La reproducción ya la gatea canPlayInActiveCollection
                    // por la bandera canPlay de la pista.
                    hidePlayback: pl.canPlay === false,
                    groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                  })
                const playSharedCarpetaTrack = () => {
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
                          coverUrl: pl.coverUrl,
                          groups: [{ id: pl.id, name: pl.name, tracks: pl.tracks }],
                        },
                        pl.tracks[0],
                        pl.tracks
                      )
                }
                const downloadSharedCarpetaOffline = async () => {
                  setOpenActionsMenuId(null)
                  if (!pl.canPlay) return showToast('Esta pista no está disponible en este momento')
                  try { await ensureCollectionCached('Pista', pl.tracks, `dj-shared:${pl.id}`) } catch { showToast('No se pudo descargar offline') }
                }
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
                        onClick={playSharedCarpetaTrack}
                        className="w-11 h-11 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center transition-transform active:scale-95 shrink-0"
                      >
                        <Icon name={currentTrack?.id === pl.tracks[0]?.id && isPlaying ? 'pause' : 'play_arrow'} className="text-[22px]" />
                      </button>
                      <ActionsDropdown
                        open={openActionsMenuId === `dj-shared:${pl.id}`}
                        onToggle={() => toggleActionsMenu(`dj-shared:${pl.id}`)}
                      >
                        <button
                          onClick={downloadSharedCarpetaOffline}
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

  // Sin categoría activa (tab "Playlists" sin chip, o tab "Todos"), solo se
  // listan las playlists sin categoría: las que tienen libraryCategoryId
  // aparecen únicamente bajo su propia sección de categoría, no aquí también.
  const visiblePlaylists = activeCategoryId
    ? playlists.filter((pl) => sameId(pl.libraryCategoryId, activeCategoryId))
    : playlists.filter((pl) => !pl.libraryCategoryId)
  const activeCategoryName = activeCategoryId
    ? libraryCategories.find((c) => sameId(c.id, activeCategoryId))?.name
    : null
  const renderPlaylistsSection = (title: string, list: typeof playlists, emptyMessage: string) => (
    <div key={title} className="px-4 mb-4">
      <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">{title}</h3>
      {libraryLoading && list.length === 0 ? (
        viewMode === 'grid' ? <SkeletonCardGrid count={4} columns={2} /> : <SkeletonTrackList count={4} />
      ) : list.length === 0 ? (
        <p className="text-sm text-gray-500">{emptyMessage}</p>
      ) : (
        <div className={viewMode === 'grid' ? 'grid grid-cols-2 gap-2' : 'space-y-1'}>
          {list.filter((pl) => collectionMatchesQuery(pl.name, pl.tracks)).map((pl) => {
            const visibleTracks = filterTracksByQuery(pl.tracks)
            const pinPlaylist = async (isPinned: boolean) => {
              try {
                await setPlaylistPinned(pl.id, isPinned)
                showToast(isPinned ? 'Playlist fijada' : 'Playlist desfijada')
              } catch {
                showToast('No se pudo fijar playlist')
              }
            }
            const downloadPlaylistOffline = async () => {
              setOpenActionsMenuId(null)
              try {
                await ensureCollectionCached('Playlist', pl.tracks, `playlist:${pl.id}`)
              } catch {
                showToast('No se pudo descargar offline')
              }
            }
            const sharePlaylistMenuAction = () => {
              setOpenActionsMenuId(null)
              setShareTarget({ type: 'playlist', id: pl.id, name: pl.name })
            }
            const togglePinPlaylistMenuAction = async () => {
              setOpenActionsMenuId(null)
              try {
                await setPlaylistPinned(pl.id, !pl.isPinned)
                showToast(!pl.isPinned ? 'Playlist fijada' : 'Playlist desfijada')
              } catch {
                showToast('No se pudo fijar playlist')
              }
            }
            const deletePlaylistMenuAction = () => {
              setOpenActionsMenuId(null)
              deletePlaylist(pl.id)
            }
            return (
              <LongPressPinRow
                key={pl.id}
                isPinned={pl.isPinned}
                onPin={pinPlaylist}
              >
                {viewMode === 'grid' ? (
                  <div className="w-full rounded-xl p-4 text-left theme-surface theme-pressable min-h-[124px]">
                    <div className="flex items-start justify-between mb-3">
                      <div className="w-12 h-12 rounded-lg theme-soft flex items-center justify-center">
                        <Icon name="folder" className="text-xtreme-blue text-xl" />
                      </div>
                      <ActionsDropdown
                        open={openActionsMenuId === `playlist:${pl.id}`}
                        onToggle={() => toggleActionsMenu(`playlist:${pl.id}`)}
                      >
                        <button
                          onClick={downloadPlaylistOffline}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                        >
                          {renderDownloadIcon({
                            loading: isOfflineLoading(`playlist:${pl.id}`),
                            failed: pl.tracks.some((track) => !!offlineFailedTrackIds[track.id]),
                          })}
                          <span>Descargar</span>
                        </button>
                        {canShare && (
                        <button
                          onClick={sharePlaylistMenuAction}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                        >
                          <Icon name="send" className="text-xtreme-green" />
                          <span>Compartir</span>
                        </button>
                        )}
                        {canPinPlaylist && (
                        <button
                          onClick={togglePinPlaylistMenuAction}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                        >
                          <Icon name={'push_pin'} className={pl.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                          <span>{pl.isPinned ? 'Desfijar' : 'Fijar'}</span>
                        </button>
                        )}
                        {canDeletePlaylist && (
                        <button
                          onClick={deletePlaylistMenuAction}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                        >
                          <Icon name="delete_outline" className="text-red-300" />
                          <span>Eliminar</span>
                        </button>
                        )}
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
                        onToggle={() => toggleActionsMenu(`playlist:${pl.id}`)}
                      >
                        <button
                          onClick={downloadPlaylistOffline}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                        >
                          {renderDownloadIcon({
                            loading: isOfflineLoading(`playlist:${pl.id}`),
                            failed: pl.tracks.some((track) => !!offlineFailedTrackIds[track.id]),
                          })}
                          <span>Descargar</span>
                        </button>
                        {canShare && (
                        <button
                          onClick={sharePlaylistMenuAction}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                        >
                          <Icon name="send" className="text-xtreme-green" />
                          <span>Compartir</span>
                        </button>
                        )}
                        {canPinPlaylist && (
                        <button
                          onClick={togglePinPlaylistMenuAction}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                        >
                          <Icon name={'push_pin'} className={pl.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                          <span>{pl.isPinned ? 'Desfijar' : 'Fijar'}</span>
                        </button>
                        )}
                        {canDeletePlaylist && (
                        <button
                          onClick={deletePlaylistMenuAction}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                        >
                          <Icon name="delete_outline" className="text-red-300" />
                          <span>Eliminar</span>
                        </button>
                        )}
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
  )

  // Cada sección grande de la lista (Todos/Me Gusta/Playlists/Subidas/
  // Compartidas/Mixes/Recortes) vive en su propio const con nombre — mismos
  // closures del componente, pero Sonar puntúa la complejidad de cada función
  // por separado, así que sacar el JSX de acá reduce la del componente sin
  // cambiar nada en runtime (mismo criterio del resto de la limpieza de Sonar).
  const renderLikedSection = () => (
        <div className="px-4 mb-3">
          <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Me gusta</h3>
          {libraryLoading && likedSongs.length === 0 ? (
            <SkeletonTrackList count={1} />
          ) : likedSongs.length === 0 ? (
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
  )

  const renderUploadsSection = () => (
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
              const pinUploadedPlaylist = async (isPinned: boolean) => {
                try {
                  await setUploadedPlaylistPinned(pl.id, isPinned)
                  showToast(isPinned ? 'Subida fijada' : 'Subida desfijada')
                } catch {
                  showToast('No se pudo fijar subida')
                }
              }
              const sendUploadedToMixerMenuAction = () => {
                setOpenActionsMenuId(null)
                addAlbumToMixer(pl.name, pl.tracks)
              }
              const downloadUploadedPlaylistOffline = async () => {
                setOpenActionsMenuId(null)
                try {
                  await ensureCollectionCached('Playlist', pl.tracks, `uploaded:${pl.id}`)
                } catch {
                  showToast('No se pudo iniciar descarga')
                }
              }
              const openAppendFilesMenuAction = () => {
                setOpenActionsMenuId(null)
                openAppendFiles(pl.id)
              }
              const shareUploadedPlaylistMenuAction = () => {
                setOpenActionsMenuId(null)
                setShareTarget({ type: 'uploaded', id: pl.id, name: pl.name })
              }
              const togglePinUploadedPlaylistMenuAction = async () => {
                setOpenActionsMenuId(null)
                try {
                  await setUploadedPlaylistPinned(pl.id, !pl.isPinned)
                  showToast(!pl.isPinned ? 'Subida fijada' : 'Subida desfijada')
                } catch {
                  showToast('No se pudo fijar subida')
                }
              }
              const deleteUploadedPlaylistMenuAction = () => {
                setOpenActionsMenuId(null)
                void handleDeleteUploadedPlaylist(pl.id)
              }
              return (
                <LongPressPinRow
                  key={pl.id}
                  isPinned={pl.isPinned}
                  onPin={pinUploadedPlaylist}
                >
                  {viewMode === 'grid' ? (
                    <div className="w-full rounded-xl p-4 text-left theme-surface theme-pressable min-h-[124px]">
                      <div className="flex items-start justify-between mb-3">
                        <div className="w-12 h-12 rounded-lg bg-[#243a28] flex items-center justify-center">
                          <Icon name="folder" className="text-xtreme-green text-xl" />
                        </div>
                        <ActionsDropdown
                          open={openActionsMenuId === `uploaded:${pl.id}`}
                          onToggle={() => toggleActionsMenu(`uploaded:${pl.id}`)}
                        >
                          <button
                            onClick={sendUploadedToMixerMenuAction}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="graphic_eq" className="text-xtreme-blue" />
                            <span>Enviar a Mix</span>
                          </button>
                          <button
                            onClick={downloadUploadedPlaylistOffline}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            {renderDownloadIcon({
                              loading: isOfflineLoading(`uploaded:${pl.id}`),
                              failed: pl.tracks.some((track) => !!offlineFailedTrackIds[track.id]),
                            })}
                            <span>Descargar</span>
                          </button>
                          {canUpload && (
                          <button
                            onClick={openAppendFilesMenuAction}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="post_add" className="text-white" />
                            <span>Agregar canciones</span>
                          </button>
                          )}
                          {canShare && (
                          <button
                            onClick={shareUploadedPlaylistMenuAction}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="send" className="text-xtreme-green" />
                            <span>Compartir</span>
                          </button>
                          )}
                          {canUpload && (
                          <button
                            onClick={togglePinUploadedPlaylistMenuAction}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name={'push_pin'} className={pl.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                            <span>{pl.isPinned ? 'Desfijar' : 'Fijar'}</span>
                          </button>
                          )}
                          {canUpload && (
                          <button
                            onClick={deleteUploadedPlaylistMenuAction}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                          >
                            <Icon name="delete_outline" className="text-red-300" />
                            <span>Eliminar</span>
                          </button>
                          )}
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
                          onToggle={() => toggleActionsMenu(`uploaded:${pl.id}`)}
                        >
                          <button
                            onClick={sendUploadedToMixerMenuAction}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="graphic_eq" className="text-xtreme-blue" />
                            <span>Enviar a Mix</span>
                          </button>
                          <button
                            onClick={downloadUploadedPlaylistOffline}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            {renderDownloadIcon({
                              loading: isOfflineLoading(`uploaded:${pl.id}`),
                              failed: pl.tracks.some((track) => !!offlineFailedTrackIds[track.id]),
                            })}
                            <span>Descargar</span>
                          </button>
                          {canUpload && (
                          <button
                            onClick={openAppendFilesMenuAction}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="post_add" className="text-white" />
                            <span>Agregar canciones</span>
                          </button>
                          )}
                          {canShare && (
                          <button
                            onClick={shareUploadedPlaylistMenuAction}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name="send" className="text-xtreme-green" />
                            <span>Compartir</span>
                          </button>
                          )}
                          {canUpload && (
                          <button
                            onClick={togglePinUploadedPlaylistMenuAction}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                          >
                            <Icon name={'push_pin'} className={pl.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                            <span>{pl.isPinned ? 'Desfijar' : 'Fijar'}</span>
                          </button>
                          )}
                          {canUpload && (
                          <button
                            onClick={deleteUploadedPlaylistMenuAction}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                          >
                            <Icon name="delete_outline" className="text-red-300" />
                            <span>Eliminar</span>
                          </button>
                          )}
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
  )

  const renderSharedSection = () => (
        <div className="px-4 mb-6">
          <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Compartidas contigo</h3>
          {libraryLoading && sharedPlaylists.length === 0 ? (
            viewMode === 'grid' ? <SkeletonCardGrid count={4} columns={2} /> : <SkeletonTrackList count={4} />
          ) : sharedPlaylists.length === 0 ? (
            <p className="text-sm text-gray-500">Aún no has aceptado playlists compartidas.</p>
          ) : (
            <div className={viewMode === 'grid' ? 'grid grid-cols-2 gap-2' : 'space-y-1'}>
              {sharedPlaylists.filter((pl) => collectionMatchesQuery(pl.name, pl.tracks)).map((pl) => {
                const visibleTracks = filterTracksByQuery(pl.tracks)
                const pinSharedPlaylist = async (isPinned: boolean) => {
                  try {
                    await setSharedPlaylistPinned(pl.id, isPinned)
                    showToast(isPinned ? 'Compartida fijada' : 'Compartida desfijada')
                  } catch {
                    showToast('No se pudo fijar compartida')
                  }
                }
                const togglePinSharedPlaylistMenuAction = async () => {
                  setOpenActionsMenuId(null)
                  try {
                    await setSharedPlaylistPinned(pl.id, !pl.isPinned)
                    showToast(!pl.isPinned ? 'Compartida fijada' : 'Compartida desfijada')
                  } catch {
                    showToast('No se pudo fijar compartida')
                  }
                }
                const downloadSharedPlaylistOffline = async () => {
                  setOpenActionsMenuId(null)
                  try {
                    await ensureCollectionCached('Playlist', pl.tracks, `shared:${pl.id}`)
                  } catch {
                    showToast('No se pudo descargar offline')
                  }
                }
                const removeSharedPlaylistMenuAction = () => {
                  setOpenActionsMenuId(null)
                  void handleRemoveSharedPlaylist(pl.id)
                }
                return (
                  <LongPressPinRow
                    key={pl.id}
                    isPinned={pl.isPinned}
                    onPin={pinSharedPlaylist}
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
                            onToggle={() => toggleActionsMenu(`shared:${pl.id}`)}
                          >
                            <button
                              onClick={togglePinSharedPlaylistMenuAction}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name={'push_pin'} className={pl.isPinned ? 'text-xtreme-green' : 'text-gray-400'} />
                              <span>{pl.isPinned ? 'Desfijar' : 'Fijar'}</span>
                            </button>
                            <button
                              onClick={downloadSharedPlaylistOffline}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              {renderDownloadIcon({
                                loading: isOfflineLoading(`shared:${pl.id}`),
                                failed: pl.tracks.some((track) => !!offlineFailedTrackIds[track.id]),
                              })}
                              <span>Descargar</span>
                            </button>
                            <button
                              onClick={removeSharedPlaylistMenuAction}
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
  )

  // Contenido de una fila de "Mixes guardados" (grid y lista), extraído del
  // render-prop de SortableRow: envolver la sección en renderMixesSection sumó
  // un nivel de anidamiento y estos handlers, varios ya al límite, pasaron a
  // más de 4 niveles (S2004 x19). Función aparte con mix/attributes/listeners
  // como parámetros — mismo JSX y mismo comportamiento (incluye la diferencia
  // preexistente entre handleDeleteMix en grid y deleteSavedMix en lista).
  const renderMixRow = (mix: SavedMix, visibleMixTracks: Track[], attributes: any, listeners: any) => (
                            <LongPressPinRow isPinned={mix.isPinned} onPin={(isPinned) => pinMix(mix.id, isPinned)}>
                              {viewMode === 'grid' ? (
                                <div className="w-full rounded-xl p-4 text-left theme-surface theme-pressable min-h-[124px]">
                                  <div className="flex items-start justify-between mb-3">
                                    <div className="w-12 h-12 rounded-lg theme-soft flex items-center justify-center">
                                      <Icon name="folder" className="text-xtreme-green text-xl" />
                                    </div>
                                    <ActionsDropdown
                                      open={openActionsMenuId === `mix:${mix.id}`}
                                      onToggle={() => toggleActionsMenu(`mix:${mix.id}`)}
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
                                        onClick={() => void handleDeleteMix(mix.id)}
                                        className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable text-red-300 flex items-center gap-2"
                                      >
                                        <Icon name="delete_outline" className="text-red-300" />
                                        <span>Eliminar</span>
                                      </button>
                                    </ActionsDropdown>
                                  </div>
                                  <button
                                    onClick={(e) => e.stopPropagation()}
                                    className="mb-2 theme-text-muted hover:text-xtreme-green touch-manipulation"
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
                                      className="theme-text-muted hover:text-xtreme-green touch-manipulation"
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
                                      onToggle={() => toggleActionsMenu(`mix:${mix.id}`)}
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
  )

  const renderMixesSection = () => (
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
                          {({ attributes, listeners }) => renderMixRow(mix, visibleMixTracks, attributes, listeners)}
                        </SortableRow>
                      )
                    })}
                </div>
              </SortableContext>
            </DndContext>
          )}
        </div>
  )

  const renderClipsSection = () => (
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
                        onToggle={() => toggleActionsMenu(`clip:${mix.id}`)}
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
                        onToggle={() => toggleActionsMenu(`clip:${mix.id}`)}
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
  )

  return (
    <div className="theme-app-bg min-h-screen pb-28">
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
          ] as const
        ).map((f) => (
          <button
            key={f}
            onClick={() => {
              setFilter(f)
              setActiveCategoryId(null)
            }}
            className={`btn-base px-4 py-1.5 rounded-full text-sm font-semibold shrink-0 transition-colors ${filter === f && !activeCategoryId ? 'btn-primary' : 'btn-secondary'
              }`}
          >
            {f}
          </button>
        ))}
        {[...customCategories].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((c) => (
          <button
            key={c.id}
            onClick={() => {
              setFilter('Playlists')
              setActiveCategoryId(c.id)
            }}
            className={`btn-base px-4 py-1.5 rounded-full text-sm font-semibold shrink-0 transition-colors ${filter === 'Playlists' && activeCategoryId === c.id ? 'btn-primary' : 'btn-secondary'
              }`}
          >
            {c.name}
          </button>
        ))}
      </div>
      {filter !== 'Todos'
        && !['Me Gusta', 'Mixes', 'Compartidas'].includes(filter)
        && (filter === 'Subidas' ? canUpload : canCreatePlaylist) && (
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
        <div className="flex items-center justify-end gap-2">
          <div className="h-12 rounded-xl theme-surface p-1 flex items-center gap-1">
            <div className="relative group">
              <button
                onClick={() => setShowLibrarySearch((v) => !v)}
                className={`h-full px-3 rounded-lg text-xs font-semibold flex items-center justify-center transition-colors ${showLibrarySearch ? 'theme-chip-active' : 'theme-text-secondary theme-pressable'}`}
                title="Buscar"
                aria-label="Buscar en tu biblioteca"
              >
                <Icon name="search" className="text-base" />
              </button>
              <span className="pointer-events-none absolute -top-8 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-md bg-black/80 px-2 py-1 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hidden sm:block">
                Buscar
              </span>
            </div>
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
        {showLibrarySearch && (
          <div className="mt-2 flex items-center gap-2 px-1">
            <Icon name="search" className="theme-text-muted text-lg" />
            <input
              value={libraryQuery}
              onChange={(e) => setLibraryQuery(e.target.value)}
              placeholder="Buscar en tu biblioteca"
              autoFocus
              className="flex-1 h-9 bg-transparent border-0 outline-none text-sm placeholder:text-[color:var(--text-muted)]"
              style={{ color: 'var(--text-primary)' }}
            />
            {libraryQuery && (
              <button onClick={() => setLibraryQuery('')} className="theme-text-muted" aria-label="Limpiar búsqueda">
                <Icon name="close" className="text-lg" />
              </button>
            )}
          </div>
        )}
      </div>

      {(filter === 'Todos' || filter === 'Me Gusta') && renderLikedSection()}

      {(filter === 'Todos' || filter === 'Playlists') &&
        renderPlaylistsSection(
          filter === 'Playlists' && activeCategoryName ? activeCategoryName : 'Playlists',
          visiblePlaylists,
          activeCategoryName ? `No tienes playlists en "${activeCategoryName}".` : 'No tienes playlists.'
        )}

      {filter === 'Todos' &&
        customCategories.map((c) =>
          renderPlaylistsSection(
            c.name,
            playlists.filter((pl) => sameId(pl.libraryCategoryId, c.id)),
            `No tienes playlists en "${c.name}".`
          )
        )}

      {canViewUploadsAndMixes && (filter === 'Todos' || filter === 'Subidas') && renderUploadsSection()}


      {(filter === 'Todos' || filter === 'Compartidas') && renderSharedSection()}

      {canViewUploadsAndMixes && (filter === 'Todos' || filter === 'Mixes') && renderMixesSection()}

      {canViewUploadsAndMixes && (filter === 'Todos' || filter === 'Mixes') && savedMixes.some((mix) => mix.isClipMix) && renderClipsSection()}

      {showCreate && (
        <div className="fixed inset-0 z-[95] flex flex-col justify-end">
          <Backdrop className="absolute inset-0 bg-black/60" onClose={() => setShowCreate(false)} />
          <div className="relative liquid-glass-strong rounded-t-2xl p-5 pb-[calc(max(env(safe-area-inset-bottom),12px)+130px)]">
            <h3 className="font-bold text-lg mb-4">
              {filter === 'Playlists' && activeCategoryName ? `Crear ${activeCategoryName.toLowerCase()}` : 'Nueva Playlist'}
            </h3>
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && createList()}
              placeholder="Nombre de la playlist..."
              className="w-full bg-[#222] rounded-lg px-4 py-3 border border-gray-700 focus:border-xtreme-green outline-none mb-4"
            />
            <button onClick={createList} disabled={!newName.trim()} className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-50">
              Crear
            </button>
          </div>
        </div>
      )}

      {showUpload && (
        <div className="fixed inset-x-0 bottom-0 top-[56px] z-[45] flex flex-col justify-end">
          <Backdrop className="absolute inset-0 bg-black/50" onClose={closeUploadModal} />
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
                {uploadTarget === 'dj_sold' ? 'Crear Carpeta' : 'Subir playlist'}
              </h3>
              <button onClick={closeUploadModal} className="w-8 h-8 rounded-full theme-soft flex items-center justify-center shrink-0" aria-label="Cerrar">
                <Icon name="close" className="text-[18px]" />
              </button>
            </div>
            {canViewDjSold && uploadTarget === 'dj_sold' && (
              <div className="flex items-center gap-2 mb-3">
                <span className="px-3 py-1.5 rounded-full text-xs font-bold bg-xtreme-green text-black">
                  Carpeta DJ
                </span>
              </div>
            )}
            <input
              value={uploadName}
              onChange={(e) => setUploadName(e.target.value)}
              placeholder={uploadTarget === 'dj_sold' ? 'Nombre de la carpeta' : 'Nombre de la playlist'}
              className="w-full bg-[#222] rounded-lg px-4 py-3 border border-gray-700 focus:border-xtreme-green outline-none mb-3"
            />
            {uploadTarget === 'dj_sold' && (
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
            {uploadTarget === 'dj_sold' && (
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
                    <span>{uploadTarget === 'dj_sold' ? 'Creando carpeta...' : 'Subiendo...'}</span>
                  </span>
                ) : uploadTarget === 'dj_sold' ? 'Crear Carpeta' : 'Guardar localmente'}
              </button>
            </div>
          </div>
        </div>
      )}

      {sharesPopover && (
        <div className="fixed inset-0 z-[95] flex flex-col justify-end">
          <Backdrop className="absolute inset-0 bg-black/60" onClose={() => setSharesPopover(null)} />
          <div
            className="relative liquid-glass-strong rounded-t-2xl p-5 pb-[calc(max(env(safe-area-inset-bottom),10px)+65px)] max-h-[70vh] overflow-y-auto no-scrollbar overscroll-contain"
            style={{ marginBottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),0px) + 65px)' : 'max(env(safe-area-inset-bottom), 0px)' }}
          >
            <h3 className="font-bold text-lg mb-1">Accesos de "{djSharePanel.playlistName}"</h3>
            <p className="text-xs text-gray-400 mb-3">Las pistas compartidas se aprueban automáticamente. Puedes retirar acceso cuando quieras.</p>
            {djSharePanelLoading ? (
              <SkeletonTrackList count={3} />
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
          <Backdrop className="absolute inset-0 bg-black/40" onClose={() => {
              setShareTarget(null)
              setShareUserQuery('')
            }} />
          <div
            className="relative liquid-glass-strong rounded-t-2xl p-5 pb-[calc(max(env(safe-area-inset-bottom),10px)+65px)] max-h-[calc(100dvh-110px)] overflow-y-auto no-scrollbar overscroll-contain"
            style={{ marginBottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),0px) + 65px)' : 'max(env(safe-area-inset-bottom), 0px)' }}
          >
            <div className="w-12 h-1 rounded-full bg-white/20 mx-auto mb-3" />
            <h3 className="font-bold text-lg mb-1">Compartir "{shareTarget.name}"</h3>
            {shareTarget.type === 'dj_sold' ? (
              <>
                <p className="text-xs text-gray-400 mb-3">Selecciona 1 o varios usuarios para compartir esta carpeta.</p>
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
                        onClick={() => toggleShareUserId(u.id)}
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
                <p className="text-xs text-gray-400 mb-3">
                  {usesPlaylistShareSearch
                    ? 'Busca un usuario para compartir esta playlist.'
                    : 'Busca un usuario y selecciónalo para enviar de una vez.'}
                </p>
                <div className="mb-4 h-11 rounded-xl bg-[#1d2230]/70 border border-white/10 px-3 flex items-center gap-2">
                  <Icon name="search" className="text-gray-300" />
                  <input
                    value={shareUserQuery}
                    onChange={(e) => setShareUserQuery(e.target.value)}
                    placeholder="Buscar por nombre o correo"
                    className="flex-1 bg-transparent outline-none text-sm placeholder:text-gray-400"
                  />
                </div>
                {usesPlaylistShareSearch && playlistShareLoading && (
                  <p className="text-sm text-gray-400 py-3">Buscando usuarios...</p>
                )}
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
                {!playlistShareLoading && !shareUserQuery.trim() && <p className="text-sm text-gray-500">Escribe para buscar usuarios.</p>}
                {!playlistShareLoading && usesPlaylistShareSearch && shareUserQuery.trim().length > 0 && shareUserQuery.trim().length < 3 && (
                  <p className="text-sm text-gray-500">Escribe al menos 3 caracteres.</p>
                )}
                {!playlistShareLoading && shareUserQuery.trim().length >= 3 && filteredShareUsers.length === 0 && (
                  <p className="text-sm text-gray-500">No hay coincidencias.</p>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {renameCarpetaModal}
      {playlistPickerSheet}

      {toast && (
        <div className="fixed bottom-36 left-1/2 -translate-x-1/2 theme-soft theme-text-primary text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[70] fade-in-up">
          {appendTarget && appendProgress > 0 && appendProgress < 100
            ? `${toast} (${appendProgress}%)`
            : toast}
        </div>
      )}

      {appendingOverlay}
        {downloadingOverlay}

      {propagatePrompt && (
        <div className="fixed inset-0 z-[180] flex items-center justify-center p-6">
          <Backdrop className="absolute inset-0 bg-black/60" onClose={() => !propagating && setPropagatePrompt(null)} />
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
