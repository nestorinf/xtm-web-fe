import { useState, useEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import { useLibraryStore } from '../stores/libraryStore'
import { audioA, audioB, usePlayerStore } from '../stores/playerStore'
import { useLocalStore } from '../stores/localStore'
import { useAuthStore } from '../stores/authStore'
import { getApiUrl } from '../config'
import type { Track } from '../stores/libraryStore'
import { downloadManyTracksOffline, downloadTrackOffline } from '../utils/download'
import { fetchTrackObjectUrlForPlayback, isTrackCached } from '../audioCache'
import { getEffectiveTrackBpm } from '../utils/bpmStore'
import { formatTrackMeta, getTrackBpmValue, getTrackDurationLabel } from '../utils/trackMeta'
import { DndContext, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core'
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'

const Icon = ({ name, className = '', style }: { name: string; className?: string; style?: React.CSSProperties }) => (
  <span className={`material-icons ${className}`} style={style}>{name}</span>
)

const KEYS = ['1A', '2A', '3A', '4A', '5A', '6A', '7A', '8A', '1B', '2B', '3B', '4B']
const TRANSITIONS = ['Auto', 'Fade', 'Rise', 'Blend']
const TABS = ['Volumen', 'EQ', 'Efectos'] as const
const CROSSFADE_OPTIONS = [5, 10, 15, 20, 25, 30, 40]
const DEFAULT_MIX_CROSSFADE_SEC = 5
const DEFAULT_BPM = 120
const MIN_CLIP_SEC = 5
const SAVED_MIXES_CACHE_KEY = 'xtreme_saved_mixes_cache_v1'

const parseDurationRawToSec = (raw?: string) => {
  if (!raw) return 0
  const clean = raw.trim()
  if (!clean) return 0
  const parts = clean.split(':').map((p) => Number(p))
  if (parts.some((p) => Number.isNaN(p))) return 0
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  if (parts.length === 1) return parts[0]
  return 0
}

const formatSec = (total: number) => {
  const clamped = Math.max(0, Math.floor(total))
  const m = Math.floor(clamped / 60)
  const s = clamped % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

type SavedMixTrack = {
  id: string
  ytId: string
  title: string
  channel: string
  thumbnail?: string
  url: string
  durationRaw?: string
  bpm: number
  keyring: string
  clipStartSec?: number
  clipEndSec?: number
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
  tracks: SavedMixTrack[]
}

type CreateMixItem = {
  key: string
  track: Track
  source: string
}

type PlayingMixState = {
  id: string
  name: string
  isClipMix?: boolean
  tracks: Track[]
}

type ClipTrackDraft = {
  selected: boolean
  startSec: number
  endSec: number
}

type ClipSourceTrack = Track & { __clipUid: string }
type PlaylistDraftTrack = (Track & { bpm: number; key: string }) & { __draftUid: string }
type PlaylistDraft = {
  name: string
  mode: 'append' | 'replace'
  tracks: PlaylistDraftTrack[]
}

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
      const el = triggerRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const width = 220
      const left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width))
      const top = Math.max(8, rect.top - 8)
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
          <div className="flex flex-col gap-1 [&>button]:min-h-[42px] [&>button]:px-3.5 [&>button]:rounded-xl [&>button]:text-[13px] [&>button]:font-semibold [&>button]:transition-colors">
            {children}
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}

export default function Mixer() {
  const likedSongs = useLibraryStore(s => s.likedSongs)
  const playlists = useLibraryStore(s => s.playlists)

  // ─── Global player ─────────────────────────────────────
  const play = usePlayerStore(s => s.play)
  const currentTrack = usePlayerStore(s => s.currentTrack)
  const isPlaying = usePlayerStore(s => s.isPlaying)
  const togglePlay = usePlayerStore(s => s.togglePlay)
  const isPlayerExpanded = usePlayerStore(s => s.isExpanded)

  // ─── Local mixer state ─────────────────────────────────
  const queue = useLocalStore(s => s.mixerQueue)
  const setQueue = useLocalStore(s => s.setMixerQueue)
  const currentMixId = useLocalStore(s => s.currentMixId)
  const currentMixName = useLocalStore(s => s.currentMixName)
  const setCurrentMix = useLocalStore(s => s.setCurrentMix)
  const [mixMode, setMixMode] = useState(true)
  const [showAdd, setShowAdd] = useState(false)
  const [showSaveMix, setShowSaveMix] = useState(false)
  const [saveMixName, setSaveMixName] = useState('')
  const [saveMixPublic, setSaveMixPublic] = useState(false)
  const [activeTransition, setActiveTransition] = useState(-1)
  const [transitionModes, setTransitionModes] = useState<Record<number, number>>({})
  const [activeTab, setActiveTab] = useState<typeof TABS[number]>('Volumen')
  const [toast, setToast] = useState('')
  const [bpmToolOpen, setBpmToolOpen] = useState(false)
  const [bpmTargetIdx, setBpmTargetIdx] = useState<number | null>(null)
  const [bpmWindowSec, setBpmWindowSec] = useState<15 | 30>(15)
  const [bpmCounting, setBpmCounting] = useState(false)
  const [bpmRemaining, setBpmRemaining] = useState(15)
  const [bpmBeats, setBpmBeats] = useState(0)
  const [bpmStartAt, setBpmStartAt] = useState<number | null>(null)
  const [bpmMeasuredSec, setBpmMeasuredSec] = useState(0)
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
  const [expandedSavedMixId, setExpandedSavedMixId] = useState<string | null>(null)
  const [showAllSavedMixes, setShowAllSavedMixes] = useState(false)
  const [showUpdateMix, setShowUpdateMix] = useState(false)
  const [updateMixId, setUpdateMixId] = useState<string>('')
  const [updateTrackIds, setUpdateTrackIds] = useState<Record<string, boolean>>({})
  const [clearQueueAfterUpdate, setClearQueueAfterUpdate] = useState(false)
  const [showCreateMix, setShowCreateMix] = useState(false)
  const [createMixName, setCreateMixName] = useState('')
  const [createMixSelection, setCreateMixSelection] = useState<Record<string, boolean>>({})
  const [createMixItems, setCreateMixItems] = useState<CreateMixItem[]>([])
  const [playingMix, setPlayingMix] = useState<PlayingMixState | null>(null)
  const [showClipBuilder, setShowClipBuilder] = useState(false)
  const [clipMixName, setClipMixName] = useState('')
  const [clipDrafts, setClipDrafts] = useState<Record<string, ClipTrackDraft>>({})
  const [clipSourceTracks, setClipSourceTracks] = useState<ClipSourceTrack[]>([])
  const [editingClipMixId, setEditingClipMixId] = useState<string | null>(null)
  const [clipSourceMixIdDraft, setClipSourceMixIdDraft] = useState<number | null>(null)
  const [clipCrossfadeSecDraft, setClipCrossfadeSecDraft] = useState(10)
  const [clipNewTrackIds, setClipNewTrackIds] = useState<Record<string, boolean>>({})
  const [liveClipPreview, setLiveClipPreview] = useState(false)
  const [activeItemPreviewUid, setActiveItemPreviewUid] = useState<string | null>(null)
  const [isRenderingClipPreview, setIsRenderingClipPreview] = useState(false)
  const [isSubmittingClipMix, setIsSubmittingClipMix] = useState(false)
  const [playlistDraft, setPlaylistDraft] = useState<PlaylistDraft | null>(null)
  const [openActionsMenuId, setOpenActionsMenuId] = useState<string | null>(null)
  const [expandedAddPlaylistIds, setExpandedAddPlaylistIds] = useState<Record<string, boolean>>({})
  const itemPreviewTimeRef = useRef<Record<string, number>>({})
  const itemPreviewBoundsRef = useRef<Record<string, { startSec: number; endSec: number }>>({})
  const previewRenderRequestRef = useRef(0)
  const previewBlobUrlRef = useRef<string | null>(null)
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } })
  )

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

  // ─── Crossfade settings from global store ──────────────
  const crossfadeSec = usePlayerStore(s => s.crossfadeSec)
  const setCrossfadeSec = usePlayerStore(s => s.setCrossfadeSec)

  const makeClipSourceTracks = (tracks: Track[]) =>
    tracks.map((track, index) => ({
      ...track,
      __clipUid: `${track.trackId || track.id}::${track.url || ''}::${index}::${Date.now()}`,
    }))

  const getTrackDurationSec = (track: Track) => {
    const parsed = parseDurationRawToSec(track.durationRaw)
    const clipEnd = Number.isFinite(track.clipEndSec) ? Number(track.clipEndSec) : 0
    return Math.max(parsed, clipEnd, 90)
  }

  const revokePreviewBlobUrl = () => {
    if (previewBlobUrlRef.current) {
      URL.revokeObjectURL(previewBlobUrlRef.current)
      previewBlobUrlRef.current = null
    }
  }

  const cancelClipPreviewRender = () => {
    previewRenderRequestRef.current += 1
    setIsRenderingClipPreview(false)
    revokePreviewBlobUrl()
  }

  // ─── Playlist drag/add for current playing song ─────────
  const [addCurrentOpen, setAddCurrentOpen] = useState(false)
  const [newPlaylistName, setNewPlaylistName] = useState('')
  const createPlaylist = useLibraryStore(s => s.createPlaylist)
  const addToPlaylist = useLibraryStore(s => s.addToPlaylist)

  const toMixTrack = (song: Track) => ({
    ...song,
    bpm: getEffectiveTrackBpm(song, DEFAULT_BPM),
    key: KEYS[Math.floor(Math.random() * KEYS.length)],
  })

  const toDraftTrack = (song: Track, index: number): PlaylistDraftTrack => ({
    ...toMixTrack(song),
    __draftUid: `${song.trackId || song.id}::${song.url || ''}::${index}::${Date.now()}`,
  })

  const openPlaylistDraft = (name: string, tracks: Track[], mode: 'append' | 'replace') => {
    const mapped = tracks.map((track, idx) => toDraftTrack(track, idx))
    setPlaylistDraft({
      name: name || 'Playlist',
      mode,
      tracks: mapped,
    })
  }

  const removeDraftTrack = (draftUid: string) => {
    setPlaylistDraft((prev) => {
      if (!prev) return prev
      return { ...prev, tracks: prev.tracks.filter((track) => track.__draftUid !== draftUid) }
    })
  }

  const reorderDraftTracks = (fromId: string, toId: string) => {
    if (fromId === toId) return
    setPlaylistDraft((prev) => {
      if (!prev) return prev
      const fromIndex = prev.tracks.findIndex((track) => track.__draftUid === fromId)
      const toIndex = prev.tracks.findIndex((track) => track.__draftUid === toId)
      if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return prev
      return { ...prev, tracks: arrayMove(prev.tracks, fromIndex, toIndex) }
    })
  }

  const applyPlaylistDraft = () => {
    if (!playlistDraft) return
    if (!playlistDraft.tracks.length) {
      showToast('La playlist no tiene canciones')
      return
    }
    const nextTracks = playlistDraft.tracks.map(({ __draftUid: _uid, ...track }) => ({ ...track }))
    if (playlistDraft.mode === 'replace') {
      setQueue(nextTracks)
      setCurrentMix(null, null)
      showToast('Playlist cargada en DJ Mix')
    } else {
      setQueue((prev) => [...prev, ...nextTracks])
      showToast('Playlist agregada al DJ Mix')
    }
    setPlaylistDraft(null)
    setShowAdd(false)
  }

  const getQueueTrackKey = (track: Track) => `${track.id}::${track.url || ''}`
  const getSavedMixTrackKey = (track: SavedMixTrack) => `${track.ytId || track.id}::${track.url || ''}`

  // ─── Incoming Tracks from Playlist View ──────────────────
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    if (location.state?.addTracks && Array.isArray(location.state.addTracks)) {
      const newTracks = location.state.addTracks as Track[]
      openPlaylistDraft(location.state.loadMixName || 'Playlist enviada', newTracks, 'replace')

      // Clear state so refresh doesn't trigger again
      window.history.replaceState({}, document.title)
    }
  }, [location])

  useEffect(() => {
    const state = (location.state || {}) as { openClipFromMixId?: string; openClipTrackId?: string }
    const mixId = state.openClipFromMixId
    if (!mixId || !savedMixes.length) return
    const mix = savedMixes.find((m) => m.id === mixId)
    if (!mix) return
    openClipBuilderFromSavedMix(mix, state.openClipTrackId)
    navigate('/mixer', { replace: true, state: {} })
  }, [location.state, savedMixes, navigate])

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  const addToMix = (song: Track) => {
    setQueue(prev => [...prev, toMixTrack(song)])
  }

  useEffect(() => {
    try {
      localStorage.setItem(SAVED_MIXES_CACHE_KEY, JSON.stringify(savedMixes))
    } catch { }
  }, [savedMixes])

  const refreshSavedMixes = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return
    try {
      const headers = useAuthStore.getState().getHeaders()
      const res = await fetch(getApiUrl('/mixer'), { headers })
      const data = await res.json()
      if (res.ok) setSavedMixes(data.data || [])
    } catch (error) {
      console.error('fetch saved mixes error', error)
    }
  }, [])

  useEffect(() => {
    void refreshSavedMixes()
  }, [refreshSavedMixes])

  useEffect(() => {
    const onMixRefresh = () => {
      void refreshSavedMixes()
    }
    window.addEventListener('xtm:mixes:refresh', onMixRefresh)
    return () => {
      window.removeEventListener('xtm:mixes:refresh', onMixRefresh)
    }
  }, [refreshSavedMixes])

  // Si el reproductor global se cierra, limpiamos "Mix sonando"
  // para evitar que queden canciones visibles como si siguieran activas.
  useEffect(() => {
    if (currentTrack) return
    setPlayingMix(null)
  }, [currentTrack])

  useEffect(() => {
    if (!queue.length) {
      setCachedTrackIds({})
      return
    }

    let mounted = true
      ; (async () => {
        const next: Record<string, boolean> = {}
        for (const track of queue) {
          // eslint-disable-next-line no-await-in-loop
          next[track.id] = await isTrackCached(track)
        }
        if (mounted) setCachedTrackIds(next)
      })()

    return () => {
      mounted = false
    }
  }, [queue])

  const downloadOne = async (song: Track) => {
    if (cachedTrackIds[song.id]) {
      showToast('Ya esta disponible offline')
      return
    }
    await downloadTrackOffline(song)
    const ok = await isTrackCached(song)
    if (!ok) throw new Error('Cache validation failed')
    setCachedTrackIds((prev) => ({ ...prev, [song.id]: true }))
    showToast('Disponible offline')
  }

  const downloadAll = async () => {
    if (!queue.length) return
    const pending = queue.filter((song) => !cachedTrackIds[song.id])
    if (!pending.length) {
      showToast('Mix ya disponible offline')
      return
    }
    await downloadManyTracksOffline(pending)
    const next: Record<string, boolean> = {}
    for (const song of pending) {
      // eslint-disable-next-line no-await-in-loop
      next[song.id] = await isTrackCached(song)
    }
    setCachedTrackIds((prev) => ({ ...prev, ...next }))
    const completed = pending.every((song) => next[song.id])
    showToast(completed ? 'Mix disponible offline' : 'Algunas canciones no se descargaron')
  }

  const toTrackFromSaved = (track: SavedMixTrack, preserveClip = false): Track => ({
    trackId: track.id,
    id: track.ytId || track.id,
    title: track.title,
    channel: track.channel || '',
    thumbnail: track.thumbnail || '',
    url: track.url,
    durationRaw: track.durationRaw || '',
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

  const loadSavedMix = (mix: SavedMix, startTrackId?: string) => {
    const renderedTrack = toRenderedTrackFromMix(mix)
    if (renderedTrack) {
      setPlayingMix({
        id: mix.id,
        name: mix.name,
        isClipMix: mix.isClipMix,
        tracks: [renderedTrack],
      })
      setCurrentMix(mix.id, mix.name)
      setCrossfadeSec(0)
      play({ ...renderedTrack }, [{ ...renderedTrack }])
      showToast(`Recorte sonando desde bucket: ${mix.name}`)
      return
    }

    if (!mix.tracks.length) return
    const mixTracks = mix.tracks.map((track) => ({
      ...toTrackFromSaved(track, !!mix.isClipMix),
      bpm: getEffectiveTrackBpm(track, DEFAULT_BPM),
      key: track.keyring || '1A',
    }))
    const startIdx = startTrackId
      ? Math.max(0, mixTracks.findIndex((track) => track.id === startTrackId))
      : 0
    setPlayingMix({
      id: mix.id,
      name: mix.name,
      isClipMix: mix.isClipMix,
      tracks: mixTracks,
    })
    setCurrentMix(mix.id, mix.name)
    if (Number.isFinite(mix.clipCrossfadeSec)) {
      setCrossfadeSec(Number(mix.clipCrossfadeSec))
    }
    play({ ...mixTracks[startIdx] }, mixTracks.map((track) => ({ ...track })))
    showToast(`Mix sonando: ${mix.name}`)
  }

  const getAssociatedClipMix = (baseMix: SavedMix): SavedMix | null => {
    const expectedName = `Recorte de ${baseMix.name}`.trim().toLowerCase()
    const clipCandidates = savedMixes.filter((mix) => mix.isClipMix)
    const strictBySource = clipCandidates
      .filter((mix) => Number(mix.clipSourceMixId) === Number(baseMix.id))
      .sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime())
    if (strictBySource.length) return strictBySource[0]
    const baseIds = new Set(
      baseMix.tracks.flatMap((track) => [String(track.id || ''), String(track.ytId || '')].filter(Boolean))
    )
    const scored = clipCandidates
      .map((mix) => {
        const overlap = mix.tracks.reduce((acc, track) => {
          const ids = [String(track.id || ''), String(track.ytId || '')].filter(Boolean)
          return ids.some((id) => baseIds.has(id)) ? acc + 1 : acc
        }, 0)
        const lowerName = (mix.name || '').trim().toLowerCase()
        const exact = lowerName === expectedName
        const prefixed = lowerName.startsWith(expectedName)
        return {
          mix,
          overlap,
          exact,
          prefixed,
          ts: new Date(mix.updatedAt || 0).getTime(),
        }
      })
      .filter(({ overlap, prefixed }) => overlap > 0 || prefixed)
      .sort((a, b) => {
        if (b.overlap !== a.overlap) return b.overlap - a.overlap
        if (Number(b.exact) !== Number(a.exact)) return Number(b.exact) - Number(a.exact)
        if (Number(b.prefixed) !== Number(a.prefixed)) return Number(b.prefixed) - Number(a.prefixed)
        return b.ts - a.ts
      })
    return scored[0]?.mix || null
  }

  const openCreateMixModal = () => {
    const items: CreateMixItem[] = []
    queue.forEach((track, index) => {
      items.push({ key: `queue:${track.id}:${index}`, track, source: 'DJ Mix actual' })
    })
    playlists.forEach((playlist) => {
      playlist.tracks.forEach((track, index) => {
        items.push({ key: `playlist:${playlist.id}:${track.id}:${index}`, track, source: `Playlist: ${playlist.name}` })
      })
    })
    savedMixes.forEach((mix) => {
      mix.tracks.forEach((savedTrack, index) => {
        items.push({
          key: `mix:${mix.id}:${savedTrack.id}:${index}`,
          track: toTrackFromSaved(savedTrack),
          source: `Mix guardado: ${mix.name}`,
        })
      })
    })

    const selected: Record<string, boolean> = {}
    items.forEach((item) => {
      if (item.source === 'DJ Mix actual') selected[item.key] = true
    })
    setCreateMixItems(items)
    setCreateMixSelection(selected)
    setCreateMixName('')
    setShowCreateMix(true)
  }

  const openClipBuilder = () => {
    const queueNow = useLocalStore.getState().mixerQueue
    if (!queueNow.length) {
      showToast('No hay canciones en el mix para recortar')
      return
    }
    const sourceTracks = makeClipSourceTracks(queueNow)
    const base: Record<string, ClipTrackDraft> = {}
    sourceTracks.forEach((track, index) => {
      const durationSec = getTrackDurationSec(track)
      const start = Math.max(0, Math.floor(track.clipStartSec || 0))
      const endDefault = Number.isFinite(track.clipEndSec) ? Number(track.clipEndSec) : Math.min(durationSec, start + 60)
      base[track.__clipUid] = {
        selected: index < 2,
        startSec: Math.min(start, Math.max(0, durationSec - MIN_CLIP_SEC)),
        endSec: Math.max(start + MIN_CLIP_SEC, Math.min(durationSec, endDefault)),
      }
    })
    setEditingClipMixId(null)
    setClipSourceMixIdDraft(null)
    setClipSourceTracks(sourceTracks)
    setClipNewTrackIds({})
    setLiveClipPreview(false)
    setClipCrossfadeSecDraft(crossfadeSec || 10)
    setClipDrafts(base)
    setClipMixName(`Recorte ${new Date().toLocaleDateString()}`)
    setShowClipBuilder(true)
  }

  const openClipBuilderFromSavedMix = (mix: SavedMix, focusTrackId?: string, seedClipMix?: SavedMix | null) => {
    if (!mix.tracks.length) return showToast('Este mix no tiene canciones')
    const baseMixTracks = mix.tracks.map((track) => toTrackFromSaved(track, !!mix.isClipMix))
    const savedKeySet = new Set(baseMixTracks.map((track) => `${track.id}::${track.url || ''}`))
    const queueNow = useLocalStore.getState().mixerQueue
    const queuedExtras = queueNow.filter((track) => {
      const key = `${track.id}::${track.url || ''}`
      return !savedKeySet.has(key) && !baseMixTracks.some((saved) => saved.id === track.id)
    })
    const baseSourceTracks = makeClipSourceTracks([...baseMixTracks, ...queuedExtras])
    const sourceTracks = focusTrackId
      ? [
        ...baseSourceTracks.filter((track) => track.trackId === focusTrackId || track.id === focusTrackId),
        ...baseSourceTracks.filter((track) => !(track.trackId === focusTrackId || track.id === focusTrackId)),
      ]
      : baseSourceTracks
    const seedTracks = (seedClipMix?.tracks || []).map((track) => toTrackFromSaved(track, true))
    const seedByTrackId = new Map<string, Track>()
    const seedByTitle = new Map<string, Track>()
    seedTracks.forEach((track) => {
      const key = track.trackId || track.id
      if (key && !seedByTrackId.has(key)) seedByTrackId.set(key, track)
      const titleKey = (track.title || '').trim().toLowerCase()
      if (titleKey && !seedByTitle.has(titleKey)) seedByTitle.set(titleKey, track)
    })

    const newRecord: Record<string, boolean> = {}
    const extraSet = new Set(queuedExtras.map((track) => `${track.id}::${track.url || ''}`))
    const base: Record<string, ClipTrackDraft> = {}
    sourceTracks.forEach((track) => {
      const durationSec = getTrackDurationSec(track)
      const seed =
        seedByTrackId.get(track.trackId || track.id) ||
        seedByTitle.get((track.title || '').trim().toLowerCase())
      const seededStart = typeof (seed as any)?.clipStartSec === 'number' ? Number((seed as any).clipStartSec) : track.clipStartSec || 0
      const seededEndRaw =
        typeof (seed as any)?.clipEndSec === 'number'
          ? Number((seed as any).clipEndSec)
          : (Number.isFinite(track.clipEndSec as number) ? Number(track.clipEndSec) : Math.min(durationSec, Number(seededStart || 0) + 60))
      const start = Math.max(0, Math.floor(seededStart || 0))
      const endDefault = Number.isFinite(seededEndRaw) ? Number(seededEndRaw) : Math.min(durationSec, start + 60)
      base[track.__clipUid] = {
        selected: true,
        startSec: Math.min(start, Math.max(0, durationSec - MIN_CLIP_SEC)),
        endSec: Math.max(start + MIN_CLIP_SEC, Math.min(durationSec, endDefault)),
      }
      if (extraSet.has(`${track.id}::${track.url || ''}`)) newRecord[track.__clipUid] = true
    })
    // Only edit-in-place when the source is already a clip mix.
    // For a normal mix, clipping must create a different mix (the original stays untouched).
    setEditingClipMixId(seedClipMix?.id || (mix.isClipMix ? mix.id : null))
    setClipSourceMixIdDraft(
      seedClipMix?.clipSourceMixId
        ? Number(seedClipMix.clipSourceMixId)
        : mix.isClipMix
          ? (Number.isFinite(mix.clipSourceMixId as number) ? Number(mix.clipSourceMixId) : null)
          : Number(mix.id)
    )
    setClipSourceTracks(sourceTracks)
    setClipNewTrackIds(newRecord)
    setLiveClipPreview(false)
    setClipCrossfadeSecDraft(
      Number.isFinite(seedClipMix?.clipCrossfadeSec as number)
        ? Number(seedClipMix?.clipCrossfadeSec)
        : (Number.isFinite(mix.clipCrossfadeSec) ? Number(mix.clipCrossfadeSec) : (crossfadeSec || 10))
    )
    setClipDrafts(base)
    setClipMixName(seedClipMix?.name || (mix.isClipMix ? mix.name : `Recorte de ${mix.name}`))
    setShowClipBuilder(true)
  }

  const submitClipMix = async () => {
    const clippedTracks = buildClippedTracks()
    if (!clippedTracks?.length) return

    setIsSubmittingClipMix(true)
    try {
      const token = useAuthStore.getState().token
      const res = await fetch(getApiUrl('/mixer'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          id: editingClipMixId || undefined,
          name: clipMixName.trim() || `Recorte ${new Date().toLocaleDateString()}`,
          isClipMix: true,
          clipSourceMixId: clipSourceMixIdDraft ?? undefined,
          clipCrossfadeSec: clipCrossfadeSecDraft,
          tracks: clippedTracks,
        }),
      })
      if (!res.ok) throw new Error('No se pudo guardar recorte')
      const json = await res.json()
      const savedMix = json.data as SavedMix
      setSavedMixes((prev) => [savedMix, ...prev.filter((mix) => mix.id !== savedMix.id)])
      const clippedTrackKeys = new Set(clippedTracks.map((track) => getQueueTrackKey(track)))
      setQueue((prev) => prev.filter((track) => !clippedTrackKeys.has(getQueueTrackKey(track))))
      setShowClipBuilder(false)
      setEditingClipMixId(null)
      setClipSourceMixIdDraft(null)
      setClipSourceTracks([])
      setClipNewTrackIds({})
      setLiveClipPreview(false)
      const renderedTrack = toRenderedTrackFromMix(savedMix)
      if (renderedTrack) {
        setCrossfadeSec(0)
        setPlayingMix({
          id: savedMix.id,
          name: savedMix.name,
          isClipMix: true,
          tracks: [renderedTrack],
        })
        play({ ...renderedTrack }, [{ ...renderedTrack }])
      } else {
        setCrossfadeSec(clipCrossfadeSecDraft)
        setPlayingMix({
          id: savedMix.id,
          name: savedMix.name,
          isClipMix: true,
          tracks: clippedTracks,
        })
        play({ ...clippedTracks[0] }, clippedTracks.map((track) => ({ ...track })))
      }
      showToast(editingClipMixId ? 'Recorte actualizado y reproduciendo' : 'Recorte guardado y reproduciendo')
    } catch {
      showToast('No se pudo crear el recorte')
    } finally {
      setIsSubmittingClipMix(false)
    }
  }

  const submitCreateMix = async () => {
    const selectedItems = createMixItems.filter((item) => createMixSelection[item.key])
    if (!selectedItems.length) return showToast('Selecciona al menos una canción')

    const dedup = new Map<string, Track>()
    selectedItems.forEach((item) => {
      if (!dedup.has(item.track.id)) dedup.set(item.track.id, item.track)
    })
    const tracks = Array.from(dedup.values()).map((track) => ({
      ...track,
      bpm: getEffectiveTrackBpm(track, DEFAULT_BPM),
      key: (track as any).key || KEYS[Math.floor(Math.random() * KEYS.length)],
    }))

    try {
      const token = useAuthStore.getState().token
      const res = await fetch(getApiUrl('/mixer'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          name: createMixName.trim() || `Nuevo Mix ${new Date().toLocaleDateString()}`,
          tracks,
        }),
      })
      if (!res.ok) throw new Error('No se pudo crear el mix')
      const json = await res.json()
      setSavedMixes((prev) => [json.data, ...prev.filter((mix) => mix.id !== json.data.id)])
      const selectedTrackIds = new Set(selectedItems.map((item) => item.track.id))
      setQueue((prev) => prev.filter((track) => !selectedTrackIds.has(track.id)))
      setShowCreateMix(false)
      showToast('Nuevo mix creado')
    } catch {
      showToast('Error al crear mix')
    }
  }

  const addPlaylistToMix = (playlistName: string, plTracks: Track[]) => {
    openPlaylistDraft(playlistName, plTracks, 'append')
  }

  const toggleAddPlaylistCollapse = (playlistId: string) => {
    setExpandedAddPlaylistIds((prev) => ({ ...prev, [playlistId]: !prev[playlistId] }))
  }

  const openBpmTool = (idx: number) => {
    setBpmTargetIdx(idx)
    setBpmWindowSec(15)
    setBpmRemaining(15)
    setBpmBeats(0)
    setBpmStartAt(null)
    setBpmMeasuredSec(0)
    setBpmCounting(false)
    setBpmToolOpen(true)
  }

  const startBpmCount = () => {
    const now = Date.now()
    setBpmBeats(0)
    setBpmRemaining(bpmWindowSec)
    setBpmStartAt(now)
    setBpmMeasuredSec(0)
    setBpmCounting(true)
  }

  const stopBpmCount = () => {
    if (bpmStartAt) {
      const elapsed = Math.max(0.1, (Date.now() - bpmStartAt) / 1000)
      setBpmMeasuredSec(Math.min(elapsed, bpmWindowSec))
      setBpmRemaining(Math.max(0, bpmWindowSec - elapsed))
    }
    setBpmCounting(false)
  }

  const applyBpmCount = () => {
    if (bpmTargetIdx === null || !queue[bpmTargetIdx]) return
    if (bpmBeats <= 0) return showToast('Debes contar al menos 1 beat')

    // If window is completed, use strict formula: 15s x4 or 30s x2.
    // If user stopped early, fallback to time-normalized formula for better accuracy.
    const effectiveSec = bpmMeasuredSec || (bpmWindowSec - bpmRemaining)
    if (effectiveSec < bpmWindowSec - 0.35) {
      return showToast(`Completa los ${bpmWindowSec}s para calcular BPM correctamente`)
    }
    const bpmRaw = bpmWindowSec === 15 ? bpmBeats * 4 : bpmBeats * 2
    const bpm = Math.max(40, Math.min(260, Math.round(bpmRaw)))

    setQueue(prev => prev.map((t, i) => i === bpmTargetIdx ? { ...t, bpm } : t))
    setBpmToolOpen(false)
    showToast(`BPM actualizado: ${bpm}`)
  }

  useEffect(() => {
    if (!bpmCounting || !bpmStartAt) return
    const timer = window.setInterval(() => {
      const elapsed = (Date.now() - bpmStartAt) / 1000
      const left = Math.max(0, bpmWindowSec - elapsed)
      setBpmRemaining(left)
      setBpmMeasuredSec(Math.min(elapsed, bpmWindowSec))

      if (left <= 0) {
        setBpmCounting(false)
      }
    }, 120)
    return () => clearInterval(timer)
  }, [bpmCounting, bpmStartAt, bpmWindowSec])

  const playFromIdx = (idx: number) => {
    if (!queue[idx]) return
    if (currentIdx === idx) {
      togglePlay()
      return
    }
    setPlayingMix(null)
    // Play whole queue via global player
    play({ ...queue[idx] }, queue.map(q => ({ ...q })))
  }

  const playFromStart = () => {
    if (queue.length === 0) { setShowAdd(true); return }
    playFromIdx(0)
  }

  const currentIdx = queue.findIndex(q => q.id === currentTrack?.id)

  const removeTrackAt = (idx: number) => {
    const removed = queue[idx]
    if (!removed) return

    const nextQueue = queue.filter((_, i) => i !== idx)
    const activeIdx = queue.findIndex(q => q.id === currentTrack?.id)
    const wasCurrent = activeIdx === idx
    const hadCurrent = activeIdx >= 0

    setQueue(nextQueue)

    if (!hadCurrent) return

    if (wasCurrent) {
      if (nextQueue.length === 0) {
        audioA.pause()
        audioB.pause()
        audioA.currentTime = 0
        audioB.currentTime = 0
        usePlayerStore.setState({
          currentTrack: null,
          queue: [],
          queueIndex: -1,
          isPlaying: false,
          isBuffering: false,
          progress: 0,
          duration: 0,
        })
        return
      }

      const fallbackIdx = idx >= nextQueue.length ? nextQueue.length - 1 : idx
      play({ ...nextQueue[fallbackIdx] }, nextQueue.map(t => ({ ...t })))
      return
    }

    const adjustedIdx = activeIdx > idx ? activeIdx - 1 : activeIdx
    usePlayerStore.setState({
      queue: nextQueue.map(t => ({ ...t })),
      queueIndex: Math.max(0, adjustedIdx),
    })
  }

  const reorderQueue = (fromId: string, toId: string) => {
    if (fromId === toId) return
    const fromIndex = queue.findIndex((track) => track.id === fromId)
    const toIndex = queue.findIndex((track) => track.id === toId)
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return
    const next = [...queue]
    const [moved] = next.splice(fromIndex, 1)
    next.splice(toIndex, 0, moved)
    setQueue(next)

    if (currentMixId) {
      const token = useAuthStore.getState().token
      void fetch(getApiUrl('/mixer'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          id: currentMixId,
          name: currentMixName || 'Mix',
          tracks: next,
        }),
      }).catch(() => { })
    }
  }

  const toggleTransition = (idx: number) =>
    setActiveTransition(v => v === idx ? -1 : idx)

  const drawWave = (canvas: HTMLCanvasElement | null) => {
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    const W = canvas.width = canvas.offsetWidth
    const H = canvas.height = canvas.offsetHeight
    ctx.clearRect(0, 0, W, H)
    const barW = 3, gap = 2
    const total = Math.floor(W / (barW + gap))
    for (let i = 0; i < total; i++) {
      const x = i * (barW + gap)
      const amp = Math.abs(Math.sin(i * 0.35) * (H * 0.38) + Math.sin(i * 0.12) * (H * 0.18) + 3)
      ctx.fillStyle = i < total * 0.55 ? 'rgba(164,212,108,0.65)' : 'rgba(22,52,140,0.65)'
      ctx.beginPath()
      if (ctx.roundRect) ctx.roundRect(x, (H - amp) / 2, barW, amp, 1)
      else ctx.rect(x, (H - amp) / 2, barW, amp)
      ctx.fill()
    }
  }

  const handleSaveMix = async () => {
    if (!queue.length) return showToast('El mix está vacío')
    const finalName = saveMixName.trim() || currentMixName || `Mix ${new Date().toLocaleDateString()}`
    const currentSavedMix = currentMixId ? savedMixes.find((mix) => mix.id === currentMixId) : null
    // Guardar Mix debe crear/actualizar solo mixes normales (nunca recortes).
    // Si el mix actual es un recorte, creamos uno nuevo normal.
    const targetMixId = currentSavedMix?.isClipMix ? undefined : currentMixId

    try {
      const safeCrossfadeSec = crossfadeSec > 0 ? crossfadeSec : DEFAULT_MIX_CROSSFADE_SEC
      const token = useAuthStore.getState().token
      const visibilityPayload = targetMixId ? {} : { isPublic: saveMixPublic }
      let res = await fetch(getApiUrl('/mixer'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({
          id: targetMixId,
          name: finalName,
          tracks: queue,
          isClipMix: false,
          clipCrossfadeSec: safeCrossfadeSec,
          ...visibilityPayload,
        })
      })
      // If current/stored mix was deleted, fallback to create a brand-new mix.
      if (!res.ok && res.status === 404) {
        res = await fetch(getApiUrl('/mixer'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
          body: JSON.stringify({
            name: finalName,
            tracks: queue,
            isClipMix: false,
            isPublic: saveMixPublic,
            clipCrossfadeSec: safeCrossfadeSec,
          }),
        })
      }
      if (!res.ok) throw new Error('Error al guardar')
      const json = await res.json()
      setCurrentMix(json.data.id, json.data.name)
      setQueue([])
      setShowSaveMix(false)
      showToast('Mix guardado correctamente ✓')
    } catch (e) {
      console.error(e)
      showToast('Error al guardar el mix')
    }
  }

  const openUpdateMixModal = () => {
    if (!queue.length) return showToast('No hay canciones para actualizar')
    if (!savedMixes.length) return showToast('No tienes mixes guardados para actualizar')
    const baseMixId = currentMixId || savedMixes[0]?.id || ''
    setClearQueueAfterUpdate(false)
    setUpdateMixId(baseMixId)
    const selected: Record<string, boolean> = {}
    queue.forEach((track) => {
      selected[track.id] = true
    })
    setUpdateTrackIds(selected)
    setShowUpdateMix(true)
  }

  const selectedUpdateMix = savedMixes.find((mix) => mix.id === updateMixId)
  const selectedUpdateMixTrackKeys = new Set(
    (selectedUpdateMix?.tracks || []).map((track) => getSavedMixTrackKey(track))
  )
  const isQueueTrackNewForSelectedMix = (track: Track) => {
    const key = getQueueTrackKey(track)
    if (selectedUpdateMixTrackKeys.has(key)) return false
    return !(selectedUpdateMix?.tracks || []).some((saved) => (saved.ytId || saved.id) === track.id)
  }
  const newQueueTracksForSelectedMix = queue.filter((track) => isQueueTrackNewForSelectedMix(track))
  const clipOrphanTracks = clipSourceTracks.filter((track) => clipNewTrackIds[track.__clipUid])
  const clipSelectedOrphanTracks = clipOrphanTracks.filter((track) => clipDrafts[track.__clipUid]?.selected)
  const clipTotalSec = clipSourceTracks.reduce((acc, track) => {
    const draft = clipDrafts[track.__clipUid]
    if (!draft?.selected) return acc
    const durationSec = getTrackDurationSec(track)
    const maxStart = Math.max(0, durationSec - MIN_CLIP_SEC)
    const safeStart = Math.max(0, Math.min(maxStart, Math.floor(draft.startSec || 0)))
    const safeEnd = Math.max(safeStart + MIN_CLIP_SEC, Math.min(durationSec, Math.floor(draft.endSec || safeStart + 60)))
    return acc + Math.max(0, safeEnd - safeStart)
  }, 0)

  const submitUpdateMix = async () => {
    if (!updateMixId) return showToast('Selecciona un mix')
    const targetMix = savedMixes.find((mix) => mix.id === updateMixId)
    if (!targetMix) return showToast('Mix seleccionado inválido')

    const selectedTracks = queue.filter((track) => updateTrackIds[track.id])
    if (!selectedTracks.length) return showToast('Selecciona al menos una canción')

    const existingMixTracks = (targetMix.tracks || []).map((track) => toTrackFromSaved(track, !!targetMix.isClipMix))
    const tracksForUpdate = clearQueueAfterUpdate
      ? [...existingMixTracks, ...selectedTracks]
      : selectedTracks

    try {
      const token = useAuthStore.getState().token
      const res = await fetch(getApiUrl('/mixer'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          id: targetMix.id,
          name: targetMix.name,
          tracks: tracksForUpdate,
          isClipMix: !!targetMix.isClipMix,
          clipCrossfadeSec: Number.isFinite(targetMix.clipCrossfadeSec as number) && Number(targetMix.clipCrossfadeSec) > 0
            ? Number(targetMix.clipCrossfadeSec)
            : (crossfadeSec > 0 ? crossfadeSec : DEFAULT_MIX_CROSSFADE_SEC),
        }),
      })
      if (!res.ok) throw new Error('No se pudo actualizar')
      const json = await res.json().catch(() => null)
      const serverMix = json?.data as SavedMix | undefined
      const updatedMix: SavedMix = serverMix || {
        ...targetMix,
        tracks: tracksForUpdate.map((track) => ({
          id: track.trackId || track.id,
          ytId: track.id,
          title: track.title,
          channel: track.channel || '',
          thumbnail: track.thumbnail || '',
          url: track.url,
          durationRaw: track.durationRaw || '',
          bpm: getEffectiveTrackBpm(track, DEFAULT_BPM),
          keyring: (track as any).key || '1A',
          clipStartSec: track.clipStartSec,
          clipEndSec: track.clipEndSec,
        })),
      }

      setSavedMixes((prev) => [updatedMix, ...prev.filter((mix) => mix.id !== updatedMix.id)])
      setPlayingMix((prev) => {
        if (!prev || prev.id !== updatedMix.id || updatedMix.isClipMix) return prev
        const updatedTracks = updatedMix.tracks.map((track) => ({
          ...toTrackFromSaved(track, false),
          bpm: getEffectiveTrackBpm(track, DEFAULT_BPM),
          key: track.keyring || '1A',
        }))
        return {
          ...prev,
          name: updatedMix.name,
          isClipMix: updatedMix.isClipMix,
          tracks: updatedTracks,
        }
      })

      const selectedTrackIds = new Set(selectedTracks.map((track) => track.id))
      if (clearQueueAfterUpdate) {
        setQueue([])
      } else {
        setQueue((prev) => prev.filter((track) => !selectedTrackIds.has(track.id)))
      }
      setCurrentMix(updatedMix.id, updatedMix.name)
      setShowUpdateMix(false)
      setClearQueueAfterUpdate(false)
      showToast(`Mix actualizado: ${updatedMix.name}`)
    } catch {
      showToast('Error al actualizar el mix')
    }
  }

  const buildClippedTracks = () => {
    const sourceTracks = clipSourceTracks
    const selected = sourceTracks.filter((track) => clipDrafts[track.__clipUid]?.selected)
    if (!selected.length) {
      showToast('Selecciona al menos una canción para recortar')
      return null
    }

    return selected.map((track) => {
      const draft = clipDrafts[track.__clipUid]
      const startSec = Math.max(0, Number(draft?.startSec || 0))
      const trackDuration = getTrackDurationSec(track)
      const endSec = Math.max(
        startSec + MIN_CLIP_SEC,
        Math.min(trackDuration, Number(draft?.endSec || startSec + 60)),
      )
      return {
        ...track,
        clipStartSec: startSec,
        clipEndSec: endSec,
        bpm: getEffectiveTrackBpm(track, DEFAULT_BPM),
        key: (track as any).key || KEYS[Math.floor(Math.random() * KEYS.length)],
      }
    })
  }

  const previewClipMix = async (options?: { silent?: boolean }) => {
    const clippedTracks = buildClippedTracks()
    if (!clippedTracks?.length) return

    const token = useAuthStore.getState().token
    if (!token) {
      showToast('Sesión inválida para renderizar vista previa')
      return
    }

    const requestId = previewRenderRequestRef.current + 1
    previewRenderRequestRef.current = requestId
    setIsRenderingClipPreview(true)

    try {
      const renderRes = await fetch(getApiUrl('/mixer/preview-render'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          name: clipMixName.trim() || `Recorte ${new Date().toLocaleDateString()}`,
          clipCrossfadeSec: clipCrossfadeSecDraft,
          tracks: clippedTracks.map((track) => ({
            id: track.id,
            ytId: track.trackId || track.id,
            title: track.title,
            url: track.url,
            durationRaw: track.durationRaw || null,
            clipStartSec: track.clipStartSec ?? 0,
            clipEndSec: track.clipEndSec ?? null,
          })),
        }),
      })
      const payload = await renderRes.json().catch(() => ({} as any))
      const preview = payload?.data
      if (!renderRes.ok || !preview?.streamUrl || !preview?.previewId) {
        throw new Error(payload?.error || 'No se pudo renderizar el preview')
      }
      if (requestId !== previewRenderRequestRef.current) return

      const previewTrackBase: Track = {
        id: `clip-preview-${preview.previewId}`,
        title: `${clipMixName || 'Recorte'} (preview)`,
        channel: 'Render backend',
        thumbnail: clippedTracks[0]?.thumbnail || '',
        url: preview.streamUrl,
        durationRaw: preview.durationRaw || '',
      }
      let previewTrack: Track = previewTrackBase

      try {
        const objectUrl = await fetchTrackObjectUrlForPlayback(previewTrackBase)
        if (requestId !== previewRenderRequestRef.current) {
          if (objectUrl.startsWith('blob:')) URL.revokeObjectURL(objectUrl)
          return
        }
        if (objectUrl.startsWith('blob:')) {
          revokePreviewBlobUrl()
          previewBlobUrlRef.current = objectUrl
          previewTrack = { ...previewTrackBase, url: objectUrl }
        }
      } catch (blobError) {
        console.warn('clip preview blob preload failed', blobError)
      }

      setCrossfadeSec(0)
      setPlayingMix({
        id: editingClipMixId || 'clip-preview',
        name: `${clipMixName || 'Recorte'} (preview)`,
        isClipMix: true,
        tracks: [previewTrack],
      })
      play({ ...previewTrack }, [{ ...previewTrack }])
      if (!options?.silent) showToast('Vista previa renderizada por backend')
    } catch {
      if (!options?.silent) showToast('No se pudo renderizar la vista previa')
    } finally {
      if (requestId === previewRenderRequestRef.current) {
        setIsRenderingClipPreview(false)
      }
    }
  }

  const stopAllPlayback = () => {
    audioA.pause()
    audioB.pause()
    audioA.currentTime = 0
    audioB.currentTime = 0
    usePlayerStore.setState({
      currentTrack: null,
      queue: [],
      queueIndex: -1,
      isPlaying: false,
      isBuffering: false,
      progress: 0,
      duration: 0,
    })
  }

  const closeClipBuilderAndStop = () => {
    cancelClipPreviewRender()
    setShowClipBuilder(false)
    setEditingClipMixId(null)
    setClipSourceMixIdDraft(null)
    setClipSourceTracks([])
    setClipNewTrackIds({})
    setLiveClipPreview(false)
    setActiveItemPreviewUid(null)
    itemPreviewTimeRef.current = {}
    itemPreviewBoundsRef.current = {}
    stopAllPlayback()
  }

  const previewSingleClip = (track: ClipSourceTrack) => {
    cancelClipPreviewRender()
    const draft = clipDrafts[track.__clipUid]
    if (!draft?.selected) return
    const durationSec = getTrackDurationSec(track)
    const maxStart = Math.max(0, durationSec - MIN_CLIP_SEC)
    const startSec = Math.max(0, Math.min(maxStart, Number(draft.startSec || 0)))
    const endSec = Math.max(startSec + MIN_CLIP_SEC, Math.min(durationSec, Number(draft.endSec || startSec + 60)))
    const previewTrackId = `clip-preview:${track.__clipUid}`
    const clipTrack: Track = {
      ...track,
      id: previewTrackId,
      clipStartSec: startSec,
      clipEndSec: endSec,
    }
    const currentBounds = { startSec, endSec }

    const state = usePlayerStore.getState()
    const isSameItemPreview =
      activeItemPreviewUid === track.__clipUid &&
      state.currentTrack?.id === previewTrackId

    if (isSameItemPreview && state.isPlaying) {
      stopAllPlayback()
      setPlayingMix(null)
      setActiveItemPreviewUid(null)
      itemPreviewTimeRef.current[track.__clipUid] = startSec
      itemPreviewBoundsRef.current[track.__clipUid] = currentBounds
      return
    }

    setLiveClipPreview(false)
    setActiveItemPreviewUid(track.__clipUid)
    itemPreviewTimeRef.current[track.__clipUid] = Number(clipTrack.clipStartSec || 0)
    itemPreviewBoundsRef.current[track.__clipUid] = currentBounds
    setPlayingMix({
      id: 'clip-item-preview',
      name: `${track.title} (preview)`,
      isClipMix: true,
      tracks: [clipTrack],
    })
    play({ ...clipTrack }, [{ ...clipTrack }])
  }

  const normalizeDraftBounds = (track: ClipSourceTrack, draft?: ClipTrackDraft) => {
    const durationSec = getTrackDurationSec(track)
    const rawStart = Math.max(0, Math.min(durationSec, Number(draft?.startSec || 0)))
    const rawEnd = Math.max(0, Math.min(durationSec, Number(draft?.endSec || durationSec)))
    const startSec = Math.min(rawStart, Math.max(0, durationSec - MIN_CLIP_SEC))
    const endSec = Math.max(startSec + MIN_CLIP_SEC, rawEnd)
    return {
      durationSec,
      rawStart,
      rawEnd,
      startSec,
      endSec: Math.min(durationSec, endSec),
    }
  }

  const syncActiveItemPreviewBounds = (track: ClipSourceTrack, nextDraft: ClipTrackDraft) => {
    const state = usePlayerStore.getState()
    const previewTrackId = `clip-preview:${track.__clipUid}`
    if (activeItemPreviewUid !== track.__clipUid) return
    if (state.currentTrack?.id !== previewTrackId) return
    const { startSec, endSec } = normalizeDraftBounds(track, nextDraft)
    itemPreviewBoundsRef.current[track.__clipUid] = { startSec, endSec }
    usePlayerStore.setState((prev) => ({
      currentTrack: prev.currentTrack
        ? { ...prev.currentTrack, clipStartSec: startSec, clipEndSec: endSec }
        : prev.currentTrack,
    }))
    const activeAudio = state.activeEngine === 'A' ? audioA : audioB
    if (state.isPlaying && activeAudio.src) {
      if (activeAudio.currentTime < startSec) activeAudio.currentTime = startSec
      if (activeAudio.currentTime > endSec) activeAudio.currentTime = startSec
    }
  }

  const seekPreviewToBoundary = (track: ClipSourceTrack, boundarySec: number) => {
    const state = usePlayerStore.getState()
    if (activeItemPreviewUid !== track.__clipUid) return
    if (state.currentTrack?.id !== track.id) return
    const activeAudio = state.activeEngine === 'A' ? audioA : audioB
    if (!activeAudio.src) return
    activeAudio.currentTime = Math.max(0, boundarySec)
  }

  useEffect(() => {
    return () => {
      previewRenderRequestRef.current += 1
      revokePreviewBlobUrl()
    }
  }, [])

  return (
    <div className="theme-app-bg min-h-screen pb-28 select-none">
      {/* Header */}
      <div className="px-4 pt-5 pb-2">
        <div className="flex justify-between items-start mb-1">
          <div>
            <h1 className="text-2xl font-extrabold text-white">Mix Xtreme</h1>
            <div className="flex items-center space-x-2 mt-1">
              <div className="w-5 h-5 rounded-full bg-xtreme-green flex items-center justify-center">
                <Icon name="person" className="text-black" style={{ fontSize: 12 }} />
              </div>
              <span className="text-xs text-gray-300">Mezclado por Xtreme</span>
            </div>
            <p className="text-xs text-gray-500 mt-0.5">Público · {queue.length} canciones</p>
          </div>
          <div className="pt-1" />
        </div>
      </div>

      {playingMix && playingMix.tracks.length > 0 && (
        <div className="px-3 pb-2">
          <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400 px-2 mb-2">
            Mix Sonando {playingMix.name}
          </h3>
          <div className="space-y-1 list-end-safe">
            {playingMix.tracks.map((song, idx) => {
              const isActive = currentTrack?.id === song.id
              return (
                <button
                  key={`${playingMix.id}:${song.id}:${idx}`}
                  onClick={() =>
                    isActive
                      ? togglePlay()
                      : play({ ...song }, playingMix.tracks.map((track) => ({ ...track })))
                  }
                  className={`w-full text-left flex items-center px-2 py-2.5 rounded-xl transition-colors ${isActive ? 'theme-surface shadow-[var(--press-shadow-soft)]' : 'theme-pressable'
                    }`}
                >
                  <div className="w-6 text-center shrink-0">
                    {isActive && isPlaying
                      ? <Icon name="equalizer" className="text-xtreme-green text-sm" />
                      : <span className="text-xs text-gray-600">{idx + 1}</span>
                    }
                  </div>
                  <img src={song.thumbnail} alt={song.title} className="w-11 h-11 rounded mx-2 object-cover shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className={`text-[14px] font-semibold truncate ${isActive ? 'text-xtreme-green' : 'text-white'} flex items-center gap-1`}>
                      {playingMix.isClipMix && <Icon name="content_cut" className="text-xs text-xtreme-green" />}
                      <span className="truncate">{song.title}</span>
                    </p>
                    <p className="text-xs text-gray-500 truncate">{song.channel || 'Sin canal'} · {formatTrackMeta(song)}</p>
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Action bar */}

      <div className="flex flex-nowrap items-center gap-2 px-4 py-3 overflow-x-auto no-scrollbar rounded-2xl mx-3 theme-nav-panel">
        <button onClick={playFromStart}
          className="shrink-0 ml-1 w-10 h-10 rounded-full flex items-center justify-center shadow-[0_0_20px_rgba(100,132,255,0.35),inset_0_1px_0_rgba(255,255,255,0.25)] bg-gradient-to-br from-xtreme-blue to-[#6f8fff]">
          <Icon name={isPlaying && currentIdx >= 0 ? 'pause' : 'play_arrow'} className="text-white text-2xl" />
        </button>
        <button
          onClick={() => setShowAdd(true)}
          className="shrink-0 w-10 h-10 rounded-full flex items-center justify-center theme-chip-active"
          title="Agregar canciones"
          aria-label="Agregar canciones"
        >
          <Icon name="add" className="text-[20px]" />
        </button>
        {[
          { icon: 'tune', label: 'Mix', action: () => setMixMode(v => !v), active: mixMode },
          { icon: 'library_add', label: 'Nuevo mix', action: openCreateMixModal },
          { icon: 'content_cut', label: 'Recortar', action: openClipBuilder },
        ].map(btn => (
          <button key={btn.label} onClick={btn.action}
            className={`shrink-0 h-10 min-w-[104px] px-3 rounded-full text-sm font-bold transition-colors inline-flex items-center justify-center gap-1
              ${btn.active ? 'theme-chip-active' : 'theme-chip-ghost'}`}>
            <Icon name={btn.icon} className="text-base" />
            <span>{btn.label}</span>
          </button>
        ))}

        {/* Crossfade selector */}
        <div className="shrink-0 h-10 min-w-[96px] inline-flex items-center gap-1.5 border border-white/10 rounded-full px-3 theme-surface">
          <Icon name="swap_horiz" className="text-gray-300 text-base" />
          <select
            value={crossfadeSec}
            onChange={e => setCrossfadeSec(Number(e.target.value))}
            className="bg-transparent text-sm font-bold outline-none cursor-pointer min-w-[44px]"
          >
            {CROSSFADE_OPTIONS.map(s => <option key={s} value={s} className="bg-black text-white">{s}s</option>)}
          </select>
        </div>

        {/* Save Mix Button */}

        <button
          onClick={() => void downloadAll()}
          className={`shrink-0 transition-colors ${queue.length > 0 && queue.every((song) => cachedTrackIds[song.id]) ? 'text-xtreme-green' : 'text-gray-300 hover:text-white'}`}
          title="Descargar mix offline"
        >
          <Icon name="download" className="text-[22px]" />
        </button>
        <Icon name="shuffle" className="shrink-0 text-gray-400 cursor-pointer hover:text-white" />

      </div>


      {savedMixes.length > 0 && (
        <div className="px-4 mb-3">
          <h3 className="text-sm font-bold uppercase mt-2 tracking-wider text-gray-400 mb-2">Mixes guardados</h3>
          <div className={`transition-all duration-300 ease-out ${showAllSavedMixes ? 'opacity-100' : 'opacity-100'}`}>
          {savedMixes.filter((mix) => !mix.isClipMix).slice(0, showAllSavedMixes ? undefined : 3).map((mix) => (
            <div key={mix.id} className="rounded-2xl mb-2 border border-white/10 bg-[#0f1728] shadow-[inset_0_1px_0_rgba(255,255,255,0.05),8px_10px_24px_rgba(0,0,0,0.35),-8px_-8px_18px_rgba(28,45,76,0.2)] transition-all duration-200">
              <div className="flex items-center gap-3 p-3">
                  <button
                    onClick={() => setExpandedSavedMixId((prev) => (prev === mix.id ? null : mix.id))}
                    className="w-11 h-11 rounded-lg bg-[#1f2937] flex items-center justify-center"
                  >
                    <Icon name={expandedSavedMixId === mix.id ? 'folder_open' : 'library_music'} className="text-xtreme-green" />
                  </button>
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold truncate flex items-center gap-1">
                      {mix.isClipMix && <Icon name="content_cut" className="text-sm text-xtreme-green" />}
                      <span className="truncate">{mix.name}</span>
                    </p>
                    <p className="text-xs text-gray-400">{mix.tracks.length} canciones</p>
                  </div>
                  <button
                    onClick={() => {
                      const isCurrentSavedMix = playingMix?.id === mix.id
                      if (isCurrentSavedMix && currentTrack) {
                        togglePlay()
                        return
                      }
                      loadSavedMix(mix)
                    }}
                    className="w-11 h-11 rounded-full bg-[#0f1728] border border-white/10 text-white flex items-center justify-center transition-transform active:scale-95 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),6px_8px_16px_rgba(0,0,0,0.34),-6px_-6px_12px_rgba(30,47,79,0.22)]"
                  >
                    <Icon name="play_arrow" className="text-[30px]" />
                  </button>
                <ActionsDropdown
                  open={openActionsMenuId === `saved-mix:${mix.id}`}
                  onToggle={() => setOpenActionsMenuId((prev) => (prev === `saved-mix:${mix.id}` ? null : `saved-mix:${mix.id}`))}
                >
                  <button
                    onClick={() => {
                      setOpenActionsMenuId(null)
                      if (!queue.length) return showToast('No hay canciones en DJ Mix para agregar')
                      setClearQueueAfterUpdate(true)
                      setUpdateMixId(mix.id)
                      const selected: Record<string, boolean> = {}
                      queue.forEach((track) => {
                        selected[track.id] = true
                      })
                      setUpdateTrackIds(selected)
                      setShowUpdateMix(true)
                    }}
                    className="w-full text-left theme-pressable text-xtreme-blue flex items-center gap-2"
                  >
                    <Icon name="library_add" className="text-xtreme-blue" />
                    <span>Agregar canción</span>
                  </button>
                  {(() => {
                    const associatedClip = getAssociatedClipMix(mix)
                    if (!associatedClip) return null
                    return (
                      <button
                        onClick={() => {
                          setOpenActionsMenuId(null)
                          window.setTimeout(() => openClipBuilderFromSavedMix(mix, undefined, associatedClip), 0)
                        }}
                        className="w-full text-left theme-pressable text-xtreme-green flex items-center gap-2"
                      >
                        <Icon name="edit" className="text-xtreme-green" />
                        <span>Editar recorte</span>
                      </button>
                    )
                  })()}
                  {!mix.isClipMix && (
                    <button
                      onClick={() => {
                        setOpenActionsMenuId(null)
                        window.setTimeout(() => openClipBuilderFromSavedMix(mix), 0)
                        }}
                        className="w-full text-left theme-pressable text-xtreme-green flex items-center gap-2"
                      >
                        <Icon name="content_cut" className="text-xtreme-green" />
                        <span>Recortar</span>
                      </button>
                    )}
                    {mix.isClipMix && (
                      <button
                        onClick={() => {
                          setOpenActionsMenuId(null)
                          window.setTimeout(() => openClipBuilderFromSavedMix(mix), 0)
                        }}
                        className="w-full text-left theme-pressable text-xtreme-green flex items-center gap-2"
                      >
                        <Icon name="edit" className="text-xtreme-green" />
                        <span>Editar recorte</span>
                      </button>
                    )}
                    <button
                      onClick={async () => {
                        setOpenActionsMenuId(null)
                        const tracks = mix.tracks.map(toTrackFromSaved)
                        const pending = tracks.filter((track) => !cachedTrackIds[track.id])
                        if (!pending.length) return showToast('Mix ya disponible offline')
                        await downloadManyTracksOffline(pending)
                        const updates: Record<string, boolean> = {}
                        for (const track of pending) {
                          // eslint-disable-next-line no-await-in-loop
                          updates[track.id] = await isTrackCached(track)
                        }
                        setCachedTrackIds((prev) => ({ ...prev, ...updates }))
                        const completed = pending.every((track) => updates[track.id])
                        showToast(completed ? 'Mix disponible offline' : 'Algunas canciones no se descargaron')
                      }}
                      className="w-full text-left theme-pressable flex items-center gap-2"
                    >
                      <Icon
                        name="download"
                        className={mix.tracks.length > 0 && mix.tracks.every((track) => cachedTrackIds[track.ytId || track.id]) ? 'text-xtreme-green' : 'text-white'}
                      />
                      <span>Descargar</span>
                    </button>
                    <button
                      onClick={async () => {
                        setOpenActionsMenuId(null)
                        try {
                          const headers = useAuthStore.getState().getHeaders()
                          const res = await fetch(getApiUrl(`/mixer/${mix.id}`), {
                            method: 'DELETE',
                            headers,
                          })
                          if (!res.ok) throw new Error('No se pudo eliminar mix')

                          setSavedMixes((prev) => prev.filter((m) => m.id !== mix.id))
                          setExpandedSavedMixId((prev) => (prev === mix.id ? null : prev))
                          setPlayingMix((prev) => (prev?.id === mix.id ? null : prev))

                          if (currentMixId === mix.id) {
                            setCurrentMix(null, null)
                          }
                          if (playingMix?.id === mix.id) {
                            stopAllPlayback()
                          }
                          showToast('Mix eliminado')
                        } catch {
                          showToast('No se pudo eliminar el mix')
                        }
                      }}
                      className="w-full text-left theme-pressable text-red-300 flex items-center gap-2"
                    >
                      <Icon name="delete" className="text-red-300" />
                      <span>Eliminar mix</span>
                    </button>
                  </ActionsDropdown>
                </div>
                {expandedSavedMixId === mix.id && (
                  <div className="px-3 pb-3 space-y-1">
                    {mix.tracks.map((track) => {
                      const normalized = toTrackFromSaved(track)
                      return (
                        <div
                          key={track.id}
                          onClick={() => {
                            const normalizedTrack = toTrackFromSaved(track)
                            if (currentTrack?.id === normalizedTrack.id) {
                              togglePlay()
                              return
                            }
                            loadSavedMix(mix, normalizedTrack.id)
                          }}
                          className="flex items-center gap-2 p-2 rounded-lg bg-[#0f1116] cursor-pointer"
                        >
                          <div className="w-8 h-8 rounded bg-[#1f2937] flex items-center justify-center shrink-0">
                            <Icon name="audiotrack" className="text-xtreme-blue text-sm" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-semibold truncate">{track.title}</p>
                            <p className="text-[11px] text-gray-500 truncate">{track.channel || 'Sin canal'} · {formatTrackMeta(track)}</p>
                          </div>
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              addToMix(normalized)
                            }}
                            className="text-xtreme-blue text-[21px] transition-transform active:scale-95"
                            title="Agregar a DJ Mix actual"
                          >
                            <Icon name="tune" />
                          </button>
                          <button
                            onClick={async (e) => {
                              e.stopPropagation()
                              if (cachedTrackIds[normalized.id]) {
                                showToast('Ya esta disponible offline')
                                return
                              }
                              await downloadTrackOffline(normalized)
                              const ok = await isTrackCached(normalized)
                              if (!ok) throw new Error('Cache validation failed')
                              setCachedTrackIds((prev) => ({ ...prev, [normalized.id]: true }))
                              showToast('Disponible offline')
                            }}
                            className={`text-[20px] transition-transform active:scale-95 ${cachedTrackIds[normalized.id] ? 'text-xtreme-green' : 'text-white'}`}
                            title="Descargar offline"
                          >
                            <Icon name="download" />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>
          {savedMixes.filter((mix) => !mix.isClipMix).length > 3 && (
            <div className="mt-2 w-full flex items-center justify-center gap-1 text-xs font-bold text-gray-300 py-2 select-none">
              <button
                type="button"
                onClick={() => setShowAllSavedMixes((prev) => !prev)}
                className="hover:text-white transition-colors"
              >
                {showAllSavedMixes ? 'Ver menos' : 'Ver más mixes'}
              </button>
              <Icon
                name={showAllSavedMixes ? 'expand_less' : 'expand_more'}
                className={`text-[18px] transition-transform duration-300 pointer-events-none ${showAllSavedMixes ? 'rotate-180' : 'rotate-0'}`}
              />
            </div>
          )}
        </div>
      )}

      {/* Empty state */}
      {queue.length === 0 && (
        <div className="flex flex-col items-center text-center px-8 pt-10 pb-[calc(max(env(safe-area-inset-bottom),12px)+170px)]">
          <Icon name="queue_music" className="text-[68px] text-[#24344f] mb-3" />
          <p className="text-gray-400 font-bold text-lg mb-1">Tu mix está vacío</p>
          <p className="text-gray-600 text-sm">Agrega canciones desde tu biblioteca</p>
        </div>
      )}

      {/* Track list */}
      {queue.length > 0 && (
        <div className="px-3 pb-[calc(max(env(safe-area-inset-bottom),12px)+190px)]">
          <h3 className="text-sm font-bold uppercase tracking-wider text-gray-400 px-2 mb-2">
            Canciones a mixear
          </h3>
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={({ active, over }) => {
              if (!over) return
              reorderQueue(String(active.id), String(over.id))
            }}
          >
            <SortableContext items={queue.map((song) => song.id)} strategy={verticalListSortingStrategy}>
              {queue.map((song, idx) => {
                const isActive = currentIdx === idx
                return (
                  <div key={song.id}>
                    <SortableRow id={song.id}>
                      {({ attributes, listeners }) => (
                        <div
                          onClick={() => (isActive ? togglePlay() : playFromIdx(idx))}
                          className={`flex items-center px-2 py-2.5 rounded-2xl cursor-pointer transition-colors border border-white/10 theme-surface ${isActive ? 'ring-1 ring-xtreme-green/60 shadow-[var(--press-shadow-soft)]' : 'theme-pressable'
                            }`}>
                          <button
                            onClick={(e) => e.stopPropagation()}
                            className="text-gray-500 shrink-0 touch-manipulation"
                            title="Mantén presionado para ordenar"
                            {...attributes}
                            {...listeners}
                          >
                            <Icon name="drag_indicator" className="text-lg" />
                          </button>
                          <div className="w-6 text-center shrink-0">
                            {isActive && isPlaying
                              ? <Icon name="equalizer" className="text-xtreme-green text-sm" />
                              : <span className="text-xs text-gray-600">{idx + 1}</span>
                            }
                          </div>
                          <img src={song.thumbnail} alt={song.title} className="w-11 h-11 rounded mx-2 object-cover shrink-0" />
                          <div className="flex-1 min-w-0">
                            <p className={`text-[14px] font-semibold truncate ${isActive ? 'text-xtreme-green' : 'text-white'}`}>
                              {song.title}
                            </p>
                            <p className="text-xs text-gray-500 truncate">{song.channel || 'Sin canal'} · {formatTrackMeta(song)}</p>
                          </div>
                          {mixMode ? (
                            <div className="flex flex-col items-end space-y-1 mx-2 shrink-0">
                              <button
                                onClick={e => { e.stopPropagation(); openBpmTool(idx) }}
                                className="text-xs text-gray-300 font-mono font-bold px-1.5 py-0.5 rounded hover:bg-white/10"
                              >
                                {getTrackBpmValue(song)} bpm
                              </button>
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#282828] text-xtreme-blue">{song.key}</span>
                            </div>
                          ) : (
                            <span className="text-xs text-gray-500 mx-2 shrink-0">{formatTrackMeta(song)}</span>
                          )}
                          <ActionsDropdown
                            open={openActionsMenuId === `queue-track:${song.id}:${idx}`}
                            onToggle={() => setOpenActionsMenuId((prev) => (prev === `queue-track:${song.id}:${idx}` ? null : `queue-track:${song.id}:${idx}`))}
                          >
                            <button
                              onClick={(e) => {
                                e.stopPropagation()
                                setOpenActionsMenuId(null)
                                void downloadOne(song)
                              }}
                              className="w-full text-left theme-pressable flex items-center gap-2"
                            >
                              <Icon name="download" className={cachedTrackIds[song.id] ? 'text-xtreme-green' : 'text-white'} />
                              <span>Descargar</span>
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation()
                                setOpenActionsMenuId(null)
                                removeTrackAt(idx)
                              }}
                              className="w-full text-left theme-pressable text-red-300 flex items-center gap-2"
                            >
                              <Icon name="delete" className="text-red-300" />
                              <span>Eliminar canción</span>
                            </button>
                          </ActionsDropdown>
                        </div>
                      )}
                    </SortableRow>

                    {/* Transition row */}
                    {mixMode && idx < queue.length - 1 && (
                      <div onClick={() => toggleTransition(idx)}
                        className={`mx-4 my-1 rounded-xl overflow-hidden cursor-pointer border transition-colors
                          ${activeTransition === idx ? 'bg-[#1e1e1e] border-gray-700' : 'border-transparent hover:border-gray-800'}`}>
                        {activeTransition !== idx ? (
                          <div className="flex items-center px-3 py-2 space-x-3">
                            <Icon name="sync_alt" className="text-gray-600 text-sm" />
                            <div className="flex-1 h-4 overflow-hidden rounded flex items-center space-x-[2px]">
                              {Array.from({ length: 36 }).map((_, i) => {
                                const amp = Math.abs(Math.sin(i * 0.7) * 12 + 3)
                                return (
                                  <div key={i} className="w-[3px] rounded-sm shrink-0"
                                    style={{ height: `${amp}px`, backgroundColor: i < 18 ? 'rgba(164,212,108,0.5)' : 'rgba(22,52,140,0.5)' }} />
                                )
                              })}
                            </div>
                            <span className="text-[10px] text-gray-500 shrink-0">
                              {crossfadeSec}s · {TRANSITIONS[transitionModes[idx] ?? 0]}
                            </span>
                            <Icon name="keyboard_arrow_down" className="text-gray-600 text-sm" />
                          </div>
                        ) : (
                          <div className="p-3">
                            {/* Waveform canvas */}
                            <div className="relative h-28 bg-[#111] rounded-xl overflow-hidden mb-3">
                              <canvas ref={c => { if (c) drawWave(c) }} className="absolute inset-0 w-full h-full" />
                              <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 100 30" preserveAspectRatio="none">
                                <defs>
                                  <linearGradient id="gA" x1="0" x2="1"><stop offset="0%" stopColor="#a4d46c" stopOpacity="0.9" /><stop offset="100%" stopColor="#a4d46c" stopOpacity="0" /></linearGradient>
                                  <linearGradient id="gB" x1="0" x2="1"><stop offset="0%" stopColor="#16348c" stopOpacity="0" /><stop offset="100%" stopColor="#16348c" stopOpacity="0.9" /></linearGradient>
                                </defs>
                                <path d="M0,5 C25,5 40,15 55,28" stroke="url(#gA)" strokeWidth="1" fill="none" />
                                <path d="M45,28 C60,15 75,5 100,5" stroke="url(#gB)" strokeWidth="1" fill="none" />
                              </svg>
                            </div>

                            {/* A/B info */}
                            <div className="flex items-center justify-between mb-3 text-xs">
                              <div className="flex items-center space-x-2">
                                <img src={queue[idx].thumbnail} className="w-7 h-7 rounded object-cover" />
                                <div>
                                  <p className="font-semibold text-white max-w-[100px] truncate">{queue[idx].title}</p>
                                  <p className="text-gray-500">{getTrackDurationLabel(queue[idx])} · {getTrackBpmValue(queue[idx])} bpm · <span className="text-xtreme-green font-bold">{queue[idx].key}</span></p>
                                </div>
                              </div>
                              <div className="flex flex-col items-center text-gray-600 text-[10px]">
                                <Icon name="arrow_forward" className="text-sm" />
                                <span className="text-xtreme-green font-bold">{crossfadeSec}s</span>
                              </div>
                              <div className="flex items-center space-x-2">
                                <div className="text-right">
                                  <p className="font-semibold text-white max-w-[100px] truncate">{queue[idx + 1].title}</p>
                                  <p className="text-gray-500">{getTrackDurationLabel(queue[idx + 1])} · {getTrackBpmValue(queue[idx + 1])} bpm · <span className="text-xtreme-blue font-bold">{queue[idx + 1].key}</span></p>
                                </div>
                                <img src={queue[idx + 1].thumbnail} className="w-7 h-7 rounded object-cover" />
                              </div>
                            </div>

                            {/* Tabs */}
                            <div className="flex space-x-4 text-xs mb-3 border-b border-gray-800 pb-2">
                              {TABS.map(tab => (
                                <button key={tab} onClick={e => { e.stopPropagation(); setActiveTab(tab) }}
                                  className={`pb-1 font-semibold transition-colors
                                ${activeTab === tab ? 'text-xtreme-green border-b-2 border-xtreme-green -mb-[9px]' : 'text-gray-500'}`}>
                                  {tab}
                                </button>
                              ))}
                            </div>

                            <div className="text-xs text-gray-400 mb-3 flex items-center justify-between" onClick={e => e.stopPropagation()}>
                              {activeTab === 'Volumen' && <>
                                <span>Solape</span>
                                <select className="bg-transparent text-xtreme-green font-bold outline-none cursor-pointer text-xs">
                                  <option>Solape</option><option>Duckeo</option><option>Corte seco</option>
                                </select>
                              </>}
                              {activeTab === 'EQ' && <>
                                <span>Cambio de bajos final</span>
                                <select className="bg-transparent text-yellow-400 font-bold outline-none cursor-pointer text-xs">
                                  <option>Cambio de bajos final</option><option>Pasa altos</option><option>Ninguno</option>
                                </select>
                              </>}
                              {activeTab === 'Efectos' && <>
                                <span>Filtro pasa bajos</span>
                                <select className="bg-transparent text-purple-400 font-bold outline-none cursor-pointer text-xs">
                                  <option>Pasa bajos</option><option>Eco de salida</option><option>Ninguno</option>
                                </select>
                              </>}
                            </div>

                            <div className="flex space-x-2 overflow-x-auto no-scrollbar pb-1" onClick={e => e.stopPropagation()}>
                              {TRANSITIONS.map((t, ti) => (
                                <button key={t}
                                  onClick={() => setTransitionModes(prev => ({ ...prev, [idx]: ti }))}
                                  className={`px-4 py-1.5 rounded-full text-sm font-bold shrink-0 transition-colors
                                ${(transitionModes[idx] ?? 0) === ti ? 'theme-chip-active' : 'theme-chip-ghost'}`}>
                                  {t}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </SortableContext>
          </DndContext>
        </div>
      )}

      {/* Add from library dialog */}
      {showAdd && (
        <div className="fixed inset-0 z-[95] flex flex-col justify-end">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowAdd(false)} />
          <div className="relative theme-modal-panel rounded-t-2xl text-white pb-[calc(max(env(safe-area-inset-bottom),12px)+120px)]" style={{ maxHeight: '74vh', overflowY: 'auto' }}>
            <div className="sticky top-0 theme-nav-panel z-10 px-5 pt-5 pb-3 border-b border-white/10">
              <h3 className="font-bold text-base">Agregar a Mix</h3>
              <p className="text-xs text-gray-500">Mis Músicas y Playlists</p>
            </div>
            <div className="p-3 space-y-6">

              {playlists.length > 0 && (
                <div>
                  <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider px-2 mb-2">Playlists ({playlists.length})</h4>
                  <div className="space-y-1 list-end-safe">
                    {playlists.map((pl) => {
                      const expanded = !!expandedAddPlaylistIds[pl.id]
                      return (
                        <div key={pl.id} className="rounded-xl border border-white/10 overflow-hidden theme-surface">
                          <div className="flex items-center gap-2 p-2">
                            <button
                              onClick={() => toggleAddPlaylistCollapse(pl.id)}
                              className="w-10 h-10 rounded bg-[#282828] flex items-center justify-center shrink-0"
                              title={expanded ? 'Colapsar' : 'Expandir'}
                            >
                              <Icon name={expanded ? 'expand_less' : 'expand_more'} className="text-xtreme-blue" />
                            </button>
                            <button
                              onClick={() => toggleAddPlaylistCollapse(pl.id)}
                              className="flex-1 text-left min-w-0 p-1 rounded-lg theme-pressable"
                            >
                              <p className="text-sm font-semibold truncate text-white">{pl.name}</p>
                              <p className="text-xs text-gray-500 truncate">{pl.tracks.length} canciones</p>
                            </button>
                            <button
                              onClick={() => addPlaylistToMix(pl.name, pl.tracks)}
                              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold theme-chip-ghost"
                              title="Agregar playlist completa"
                            >
                              + Todo
                            </button>
                          </div>

                          {expanded && (
                            <div className="px-2 pb-2 space-y-1">
                              {pl.tracks.map((track, idx) => (
                                <button
                                  key={`${pl.id}:${track.id}:${idx}`}
                                  onClick={() => addToMix(track)}
                                  className="w-full flex items-center gap-2 p-2 rounded-lg theme-pressable transition-colors text-left"
                                >
                                  <img src={track.thumbnail} className="w-9 h-9 rounded object-cover shrink-0" />
                                  <div className="flex-1 min-w-0">
                                    <p className="text-sm font-semibold truncate text-white">{track.title}</p>
                                    <p className="text-xs text-gray-500 truncate">{track.channel || 'Sin canal'} · {formatTrackMeta(track)}</p>
                                  </div>
                                  <Icon name="add_circle_outline" className="text-xtreme-green" />
                                </button>
                              ))}
                              {pl.tracks.length === 0 && (
                                <p className="text-xs text-gray-500 text-center py-2">Esta playlist no tiene canciones.</p>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              <div>
                <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider px-2 mb-2">Mis Músicas ({likedSongs.length})</h4>
                <div className="space-y-1 list-end-safe">
                  {likedSongs.map(song => (
                    <button key={song.id} onClick={() => { addToMix(song) }}
                      className="w-full flex items-center space-x-3 p-2 rounded-xl theme-pressable transition-colors">
                      <img src={song.thumbnail} className="w-10 h-10 rounded object-cover shrink-0" />
                      <div className="flex-1 text-left min-w-0">
                        <p className="text-sm font-semibold truncate text-white">{song.title}</p>
                        <p className="text-xs text-gray-500 truncate">{song.channel || 'Sin canal'} · {formatTrackMeta(song)}</p>
                      </div>
                      <Icon name="add_circle_outline" className="text-xtreme-green" />
                    </button>
                  ))}
                  {likedSongs.length === 0 && (
                    <p className="text-center text-gray-600 text-sm py-4">
                      Aún no tienes canciones favoritas guardadas.
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {playlistDraft && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/70" onClick={() => setPlaylistDraft(null)} />
          <div className="relative theme-modal-panel rounded-2xl w-full max-w-lg p-5 text-white max-h-[84vh] overflow-y-auto no-scrollbar">
            <h3 className="font-black text-xl mb-1 text-xtreme-green">Editar playlist enviada</h3>
            <p className="text-sm text-gray-400 mb-4">
              Reordena y elimina canciones antes de {playlistDraft.mode === 'replace' ? 'reemplazar' : 'agregar al'} DJ Mix.
            </p>
            <div className="rounded-xl border border-white/10 theme-soft p-3 mb-4">
              <p className="text-sm font-semibold truncate">{playlistDraft.name}</p>
              <p className="text-xs text-gray-500">{playlistDraft.tracks.length} canciones</p>
            </div>

            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={({ active, over }) => {
                if (!over) return
                reorderDraftTracks(String(active.id), String(over.id))
              }}
            >
              <SortableContext items={playlistDraft.tracks.map((track) => track.__draftUid)} strategy={verticalListSortingStrategy}>
                <div className="space-y-1 mb-4">
                  {playlistDraft.tracks.map((track, idx) => (
                    <SortableRow key={track.__draftUid} id={track.__draftUid}>
                      {({ attributes, listeners }) => (
                        <div className="flex items-center gap-2 p-2.5 rounded-xl theme-soft">
                          <button
                            onClick={(e) => e.stopPropagation()}
                            className="text-gray-500 shrink-0 touch-manipulation"
                            title="Mantén presionado para ordenar"
                            {...attributes}
                            {...listeners}
                          >
                            <Icon name="drag_indicator" className="text-lg" />
                          </button>
                          <span className="text-xs text-gray-500 w-5 text-center">{idx + 1}</span>
                          <img src={track.thumbnail} alt={track.title} className="w-10 h-10 rounded object-cover bg-[#222]" />
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-semibold truncate">{track.title}</p>
                            <p className="text-[11px] text-gray-500 truncate">{track.channel || 'Sin canal'} · {formatTrackMeta(track)}</p>
                          </div>
                          <button
                            onClick={() => removeDraftTrack(track.__draftUid)}
                            className="text-gray-500 hover:text-red-400 transition-colors"
                            title="Quitar canción"
                          >
                            <Icon name="remove_circle_outline" className="text-lg" />
                          </button>
                        </div>
                      )}
                    </SortableRow>
                  ))}
                </div>
              </SortableContext>
            </DndContext>

            <div className="flex gap-2">
              <button
                onClick={() => setPlaylistDraft(null)}
                className="flex-1 py-2.5 rounded-xl theme-chip-ghost font-bold"
              >
                Cancelar
              </button>
              <button
                onClick={applyPlaylistDraft}
                className="flex-1 py-2.5 rounded-xl btn-base btn-primary font-bold"
              >
                Aplicar cambios
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add current track to playlist dialog */}
      {addCurrentOpen && currentTrack && (
        <div className="fixed inset-0 z-[95] flex flex-col justify-end">
          <div className="absolute inset-0 bg-black/60" onClick={() => setAddCurrentOpen(false)} />
          <div className="relative theme-modal-panel rounded-t-2xl text-white p-5 pb-[calc(max(env(safe-area-inset-bottom),12px)+76px)] max-h-[70vh] overflow-y-auto no-scrollbar overscroll-contain">
            <div className="flex items-center space-x-3 mb-4">
              <img src={currentTrack.thumbnail} className="w-10 h-10 rounded object-cover" />
              <div>
                <h3 className="font-bold text-sm">{currentTrack.title}</h3>
                <p className="text-xs text-gray-500">Agregar a playlist</p>
              </div>
            </div>
            <div className="flex items-center space-x-2 mb-4">
              <input value={newPlaylistName} onChange={e => setNewPlaylistName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && newPlaylistName.trim()) { createPlaylist(newPlaylistName.trim(), currentTrack); setNewPlaylistName(''); setAddCurrentOpen(false); showToast('Playlist creada ✓') } }}
                placeholder="Nueva playlist..."
                className="flex-1 bg-[#222] rounded-lg px-4 py-2.5 text-sm text-white outline-none border border-gray-700 focus:border-xtreme-green" />
              <button
                onClick={() => { if (newPlaylistName.trim()) { createPlaylist(newPlaylistName.trim(), currentTrack); setNewPlaylistName(''); setAddCurrentOpen(false); showToast('Playlist creada ✓') } }}
                className="btn-base btn-primary p-2.5 rounded-lg font-bold">
                <Icon name="add" />
              </button>
            </div>
            <div className="space-y-1 list-end-safe">
              {playlists.map(pl => (
                <button key={pl.id} onClick={() => { addToPlaylist(pl.id, currentTrack); setAddCurrentOpen(false); showToast('Agregada ✓') }}
                  className="w-full flex items-center space-x-3 p-2.5 rounded-xl hover:bg-[#1f1f1f] transition-colors">
                  <div className="w-10 h-10 bg-[#282828] rounded flex items-center justify-center flex-shrink-0">
                    <Icon name="queue_music" className="text-xtreme-blue text-lg" />
                  </div>
                  <div className="text-left">
                    <p className="font-semibold text-sm text-white">{pl.name}</p>
                    <p className="text-xs text-gray-500">{pl.tracks.length} canciones</p>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Save Mix dialog */}
      {showCreateMix && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowCreateMix(false)} />
          <div className="relative theme-modal-panel rounded-2xl w-full max-w-lg p-5 pb-[calc(max(env(safe-area-inset-bottom),12px)+24px)] text-white max-h-[calc(100dvh-140px)] overflow-y-auto no-scrollbar">
            <h3 className="font-black text-xl mb-2 text-center text-xtreme-green">Crear Nuevo Mix</h3>
            <p className="text-sm text-gray-400 text-center mb-4">
              Selecciona canciones desde el DJ Mix actual, playlists o mixes guardados.
            </p>

            <input
              value={createMixName}
              onChange={(e) => setCreateMixName(e.target.value)}
              placeholder="Nombre del nuevo mix"
              className="w-full bg-[#111] px-4 py-3 rounded-xl border border-gray-800 focus:border-xtreme-green outline-none text-white mb-4"
            />

            <div className="mt-1 mb-4 flex gap-3">
              <button
                onClick={() => setShowCreateMix(false)}
                className="flex-1 py-3 rounded-xl font-bold theme-chip-ghost transition-colors"
              >
                Cancelar
              </button>
              <button
                onClick={submitCreateMix}
                className="flex-1 py-3 rounded-xl btn-base btn-primary font-bold transition-colors"
              >
                Crear Mix
              </button>
            </div>

            <div className="space-y-4 list-end-safe pb-[calc(max(env(safe-area-inset-bottom),12px)+120px)]">
              {Array.from(new Set(createMixItems.map((item) => item.source))).map((source) => {
                const items = createMixItems.filter((item) => item.source === source)
                return (
                  <div key={source} className="rounded-xl border border-white/10 theme-soft">
                    <div className="px-3 py-2 border-b border-white/10">
                      <p className="text-xs font-bold uppercase tracking-wider text-gray-400">{source}</p>
                    </div>
                    <div className="p-2 space-y-1">
                      {items.map((item) => (
                        <label
                          key={item.key}
                          className="flex items-center gap-3 p-2 rounded-lg theme-pressable cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={!!createMixSelection[item.key]}
                            onChange={(e) =>
                              setCreateMixSelection((prev) => ({ ...prev, [item.key]: e.target.checked }))
                            }
                            className="accent-xtreme-green"
                          />
                          <div className="w-8 h-8 rounded bg-[#1f2937] overflow-hidden shrink-0 flex items-center justify-center">
                            {item.track.thumbnail
                              ? <img src={item.track.thumbnail} alt={item.track.title} className="w-full h-full object-cover" />
                              : <Icon name="audiotrack" className="text-gray-500 text-sm" />}
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-semibold truncate">{item.track.title}</p>
                            <p className="text-[11px] text-gray-500 truncate">{item.track.channel || 'Sin canal'} · {formatTrackMeta(item.track)}</p>
                          </div>
                        </label>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>

          </div>
        </div>
      )}

      {/* Save Mix dialog */}
      {showSaveMix && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowSaveMix(false)} />
          <div className="relative theme-modal-panel rounded-2xl w-full max-w-sm p-6 text-white">
            <h3 className="font-black text-xl mb-2 text-center text-xtreme-green">Guardar Mix</h3>
            <p className="text-sm text-gray-400 text-center mb-6">Asigna un nombre a esta sesión para guardarla y escucharla después.</p>

            <input
              value={saveMixName}
              onChange={e => setSaveMixName(e.target.value)}
              placeholder={`Ej. Mix ${new Date().toLocaleDateString()}`}
              className="w-full bg-[#111] px-4 py-3 rounded-xl border border-gray-800 focus:border-xtreme-green outline-none text-white mb-6"
              autoFocus
            />

            <div className="mb-6">
              <p className="text-xs text-gray-400 mb-2">Visibilidad</p>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setSaveMixPublic(false)}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold ${!saveMixPublic ? 'theme-chip-active' : 'theme-chip-ghost'}`}
                >
                  Privado
                </button>
                <button
                  onClick={() => setSaveMixPublic(true)}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold ${saveMixPublic ? 'theme-chip-active' : 'theme-chip-ghost'}`}
                >
                  Público
                </button>
              </div>
            </div>

            <div className="flex space-x-3">
              <button
                onClick={() => setShowSaveMix(false)}
                className="flex-1 py-3 rounded-xl font-bold theme-chip-ghost transition-colors"
              >
                Cancelar
              </button>
              <button
                onClick={handleSaveMix}
                className="flex-1 py-3 rounded-xl btn-base btn-primary font-bold transition-colors"
                disabled={queue.length === 0}
              >
                Guardar
              </button>
            </div>
          </div>
        </div>
      )}

      {showUpdateMix && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowUpdateMix(false)} />
          <div className="relative theme-modal-panel rounded-2xl w-full max-w-md p-5 text-white max-h-[80vh] overflow-y-auto no-scrollbar">
            <h3 className="font-black text-xl mb-2 text-center text-xtreme-green">Actualizar Mix</h3>
            <p className="text-sm text-gray-400 text-center mb-4">
              {clearQueueAfterUpdate
                ? `Agregar canciones al mix: ${selectedUpdateMix?.name || ''}`
                : 'Selecciona a qué mix guardado enviar las canciones.'}
            </p>

            {!clearQueueAfterUpdate && (
              <>
                <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Mix destino</label>
                <select
                  value={updateMixId}
                  onChange={(e) => setUpdateMixId(e.target.value)}
                  className="mt-1 mb-4 w-full bg-[#111] px-3 py-2.5 rounded-xl border border-gray-800 focus:border-xtreme-green outline-none"
                >
                  {savedMixes.map((mix) => (
                    <option key={mix.id} value={mix.id} className="bg-black text-white">
                      {mix.name}
                    </option>
                  ))}
                </select>
              </>
            )}

            {!!selectedUpdateMix?.isClipMix && newQueueTracksForSelectedMix.length > 0 && (
              <div className="mb-4 rounded-xl border border-amber-500/60 bg-amber-500/10 px-3 py-2">
                <p className="text-xs font-bold text-amber-300">
                  Hay nueva canciones disponibles para agregar a este recorte
                </p>
                <p className="text-[11px] text-amber-200/80 mt-0.5">
                  Marcadas con borde warning para que las identifiques rápido.
                </p>
              </div>
            )}

            <p className="text-xs text-gray-400 font-semibold uppercase tracking-wider mb-2">Canciones a actualizar</p>
            <div className="space-y-2 mb-4 max-h-[42vh] overflow-y-auto no-scrollbar">
              {queue.map((track) => (
                <button
                  type="button"
                  key={track.id}
                  onClick={() =>
                    setUpdateTrackIds((prev) => ({ ...prev, [track.id]: !prev[track.id] }))
                  }
                  className={`w-full flex items-center gap-2 px-2 py-2.5 rounded-2xl cursor-pointer transition-colors border border-white/10 theme-surface text-left ${
                    selectedUpdateMix?.isClipMix && isQueueTrackNewForSelectedMix(track)
                      ? 'ring-1 ring-amber-500/60'
                      : 'theme-pressable'
                  }`}
                >
                  <div className="w-6 text-center shrink-0">
                    {updateTrackIds[track.id]
                      ? <Icon name="check_box" className="text-xtreme-green text-[18px]" />
                      : <Icon name="check_box_outline_blank" className="text-gray-500 text-[18px]" />
                    }
                  </div>
                  {track.thumbnail ? (
                    <img src={track.thumbnail} alt={track.title} className="w-10 h-10 rounded object-cover shrink-0" />
                  ) : (
                    <div className="w-10 h-10 rounded bg-[#1f2937] flex items-center justify-center shrink-0">
                      <Icon name="music_note" className="text-gray-400 text-sm" />
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="text-[14px] font-semibold truncate">{track.title}</p>
                    <p className="text-xs text-gray-500 truncate">{track.channel || 'Sin canal'} · {formatTrackMeta(track)}</p>
                  </div>
                  {selectedUpdateMix?.isClipMix && isQueueTrackNewForSelectedMix(track) && (
                    <span className="ml-1 text-[10px] font-bold text-amber-300 shrink-0">Nueva</span>
                  )}
                </button>
              ))}
            </div>

            <div className="flex gap-2">
              <button
                onClick={() => {
                  setShowUpdateMix(false)
                  setClearQueueAfterUpdate(false)
                }}
                className="flex-1 py-2.5 rounded-xl theme-chip-ghost font-bold"
              >
                Cancelar
              </button>
              <button
                onClick={submitUpdateMix}
                className="flex-1 py-2.5 rounded-xl btn-base btn-primary font-bold"
              >
                Actualizar
              </button>
            </div>
          </div>
        </div>
      )}

      {showClipBuilder && (
        <div className="fixed inset-0 z-[95] flex items-start justify-center px-4 pt-[calc(max(env(safe-area-inset-top),0px)+76px)] pb-[calc(max(env(safe-area-inset-bottom),12px)+12px)]">
          <div
            className="absolute inset-0 bg-black/60"
            onClick={closeClipBuilderAndStop}
          />
          <div className="relative theme-modal-panel rounded-2xl w-full max-w-lg p-5 pb-[calc(max(env(safe-area-inset-bottom),12px)+120px)] text-white max-h-[calc(100dvh-120px)] overflow-y-auto no-scrollbar">
            <button
              onClick={closeClipBuilderAndStop}
              className="absolute top-3 right-3 w-9 h-9 rounded-full theme-chip-ghost flex items-center justify-center"
              title="Cerrar"
            >
              <Icon name="close" className="text-[18px]" />
            </button>
            <h3 className="font-black text-xl mb-2 text-center text-xtreme-green">
              {editingClipMixId ? 'Editar Recorte' : 'Recortar y Crear Mix'}
            </h3>
            <p className="text-sm text-gray-400 text-center mb-4">
              Selecciona canciones y ajusta visualmente inicio/fin. Luego guardamos el recorte como un mix.
            </p>
            <p className="text-xs text-center text-xtreme-green font-semibold mb-3">
              Total minutos: {(clipTotalSec / 60).toFixed(2)}
            </p>
            {clipOrphanTracks.length > 0 && (
              <div className="mb-3 rounded-xl border border-amber-500/60 bg-amber-500/10 px-3 py-2">
                <p className="text-xs font-bold text-amber-300">
                  Hay {clipOrphanTracks.length} canción(es) fuera del mix original dentro de este recorte
                </p>
                <p className="text-[11px] text-amber-200/90 mt-1">
                  {clipOrphanTracks.map((track) => track.title).join(', ')}
                </p>
                <p className="text-[11px] text-amber-200/80 mt-1">
                  Puedes quitarlas desmarcando "Incluir en recorte" o eliminándolas en edición.
                </p>
              </div>
            )}
            {clipSelectedOrphanTracks.length > 0 && (
              <p className="text-[11px] text-center text-amber-300 font-semibold mb-3">
                Se guardarán fuera del mix original: {clipSelectedOrphanTracks.map((track) => track.title).join(', ')}
              </p>
            )}

            <input
              value={clipMixName}
              onChange={(e) => setClipMixName(e.target.value)}
              placeholder="Nombre del recorte"
              className="w-full theme-surface px-4 py-3 rounded-xl border border-gray-800 focus:border-xtreme-green outline-none text-white mb-4"
            />

            <div className="rounded-xl border border-white/10 theme-surface p-3 mb-4">
              <p className="text-xs text-gray-400 mb-2">Transición del recorte (Crossfade)</p>
              <div className="flex flex-wrap gap-2">
                {CROSSFADE_OPTIONS.map((sec) => (
                  <button
                    key={sec}
                    onClick={() => setClipCrossfadeSecDraft(sec)}
                    className={`px-3 py-1.5 rounded-full text-xs font-bold transition-colors ${clipCrossfadeSecDraft === sec
                      ? 'theme-chip-active'
                      : 'theme-chip-ghost'
                      }`}
                  >
                    {sec}s
                  </button>
                ))}
              </div>
            </div>

            <div className="mb-3 rounded-xl bg-[color:var(--bg-elevated)]/96 border border-white/10 p-2">
              <div className="grid grid-cols-2 gap-2 mb-2">
                <button
                  onClick={() =>
                    setClipDrafts((prev) => {
                      const next = { ...prev }
                      clipSourceTracks.forEach((track) => {
                        const draft = next[track.__clipUid] || { selected: false, startSec: 0, endSec: 60 }
                        next[track.__clipUid] = { ...draft, selected: true }
                      })
                      return next
                    })
                  }
                  className="h-10 w-full rounded-xl border border-white/15 text-sm font-semibold theme-chip-ghost"
                >
                  Seleccionar todas
                </button>
                <button
                  onClick={() =>
                    setClipDrafts((prev) => {
                      const next = { ...prev }
                      clipSourceTracks.forEach((track) => {
                        const draft = next[track.__clipUid] || { selected: false, startSec: 0, endSec: 60 }
                        next[track.__clipUid] = { ...draft, selected: false }
                      })
                      return next
                    })
                  }
                  className="h-10 w-full rounded-xl border border-white/15 text-sm font-semibold theme-chip-ghost"
                >
                  Limpiar selección
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => {
                    setLiveClipPreview(true)
                    void previewClipMix()
                  }}
                  disabled={isRenderingClipPreview || isSubmittingClipMix}
                  className={`h-10 w-full rounded-xl border border-white/15 text-sm font-semibold transition-colors ${liveClipPreview ? 'bg-xtreme-blue text-white' : 'theme-chip-ghost'
                    } disabled:opacity-60`}
                >
                  {isRenderingClipPreview ? (
                    <span className="inline-flex items-center justify-center gap-2">
                      <Icon name="autorenew" className="text-[16px] animate-spin" />
                      <span>Renderizando...</span>
                    </span>
                  ) : 'Vista previa'}
                </button>
                <button
                  onClick={submitClipMix}
                  disabled={isSubmittingClipMix || isRenderingClipPreview}
                  className="h-10 w-full rounded-xl border border-white/15 btn-base btn-primary text-sm font-semibold disabled:opacity-60"
                >
                  {isSubmittingClipMix ? (
                    <span className="inline-flex items-center justify-center gap-2">
                      <Icon name="autorenew" className="text-[16px] animate-spin" />
                      <span>Guardando...</span>
                    </span>
                  ) : 'Guardar'}
                </button>
              </div>
            </div>

            <div className="space-y-2 mb-4">
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={({ active, over }) => {
                  if (!over) return
                  const fromId = String(active.id)
                  const toId = String(over.id)
                  if (fromId === toId) return
                  setClipSourceTracks((prev) => {
                    const fromIndex = prev.findIndex((track) => track.__clipUid === fromId)
                    const toIndex = prev.findIndex((track) => track.__clipUid === toId)
                    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return prev
                    const next = [...prev]
                    const [moved] = next.splice(fromIndex, 1)
                    next.splice(toIndex, 0, moved)
                    return next
                  })
                }}
              >
                <SortableContext items={clipSourceTracks.map((track) => track.__clipUid)} strategy={verticalListSortingStrategy}>
                  {clipSourceTracks.map((track) => {
                    const baseDurationSec = getTrackDurationSec(track)
                    const draft = clipDrafts[track.__clipUid] || { selected: false, startSec: 0, endSec: Math.min(baseDurationSec, 60) }
                    const { durationSec, rawStart, rawEnd, startSec: safeStart, endSec: safeEnd } = normalizeDraftBounds(track, draft)
                    const leftPct = (safeStart / Math.max(1, durationSec)) * 100
                    const widthPct = ((safeEnd - safeStart) / Math.max(1, durationSec)) * 100
                    return (
                      <SortableRow key={track.__clipUid} id={track.__clipUid}>
                        {({ attributes, listeners }) => (
                          <div
                            className={`rounded-xl theme-surface p-3 ${clipNewTrackIds[track.__clipUid]
                              ? 'border border-amber-500/60 bg-amber-500/10'
                              : 'border border-white/10'
                              }`}
                          >
                            <div className="flex items-center gap-2 mb-2">
                              <button
                                onClick={(e) => e.stopPropagation()}
                                className="text-gray-500 shrink-0 touch-manipulation"
                                title="Mantén presionado para ordenar"
                                {...attributes}
                                {...listeners}
                              >
                                <Icon name="drag_indicator" className="text-lg" />
                              </button>
                              <input
                                type="checkbox"
                                checked={draft.selected}
                                onChange={(e) =>
                                  setClipDrafts((prev) => ({
                                    ...prev,
                                    [track.__clipUid]: { ...draft, selected: e.target.checked },
                                  }))
                                }
                                className="accent-xtreme-green"
                              />
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-semibold truncate">{track.title}</p>
                                <p className="text-[11px] text-gray-500 truncate">
                                  {track.channel || 'Sin canal'} · {track.durationRaw || formatSec(durationSec)} · {getTrackBpmValue(track)} BPM
                                </p>
                              </div>
                              <button
                                onClick={() => previewSingleClip(track)}
                                disabled={!draft.selected}
                                className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors ${activeItemPreviewUid === track.__clipUid && currentTrack?.id === `clip-preview:${track.__clipUid}` && isPlaying
                                  ? 'theme-chip-active'
                                  : 'theme-chip-ghost'
                                  } disabled:opacity-35`}
                                title="Escuchar este recorte"
                              >
                                <Icon
                                  name={
                                    activeItemPreviewUid === track.__clipUid && currentTrack?.id === `clip-preview:${track.__clipUid}` && isPlaying
                                      ? 'stop'
                                      : 'play_arrow'
                                  }
                                  className="text-base"
                                />
                              </button>
                              {clipNewTrackIds[track.__clipUid] && (
                                <>
                                  <span className="text-[10px] font-bold text-amber-300 border border-amber-400/50 bg-amber-500/10 rounded-full px-2 py-0.5">
                                    Fuera del mix
                                  </span>
                                  <button
                                    onClick={() => {
                                      const uid = track.__clipUid
                                      setClipSourceTracks((prev) => prev.filter((item) => item.__clipUid !== uid))
                                      setClipDrafts((prev) => {
                                        const next = { ...prev }
                                        delete next[uid]
                                        return next
                                      })
                                      setClipNewTrackIds((prev) => {
                                        const next = { ...prev }
                                        delete next[uid]
                                        return next
                                      })
                                    }}
                                    className="w-7 h-7 rounded-full theme-chip-ghost flex items-center justify-center"
                                    title="Eliminar del recorte"
                                  >
                                    <Icon name="delete" className="text-[16px] text-amber-300" />
                                  </button>
                                </>
                              )}
                            </div>
                            <div className={`transition-opacity ${draft.selected ? 'opacity-100' : 'opacity-45'}`}>
                              <div className="relative h-3 rounded-full theme-soft overflow-hidden mb-2">
                                <div className="absolute inset-y-0 bg-gradient-to-r from-xtreme-green/70 to-xtreme-blue/70 rounded-full" style={{ left: `${leftPct}%`, width: `${widthPct}%` }} />
                              </div>
                              <div className="flex items-center justify-between text-[11px] text-gray-400 mb-2">
                                <span>Inicio {formatSec(safeStart)}</span>
                                <span>Fin {formatSec(safeEnd)}</span>
                                <span className="text-xtreme-green font-bold">Duración {formatSec(safeEnd - safeStart)}</span>
                              </div>
                              <label className="block text-[11px] text-gray-500 mb-1">Mover inicio</label>
                              <input
                                type="range"
                                min={0}
                                max={durationSec}
                                value={rawStart}
                                step="any"
                                disabled={!draft.selected}
                                onChange={(e) => {
                                  const nextStart = Math.max(0, Math.min(durationSec, Number(e.target.value || 0)))
                                  const nextDraft: ClipTrackDraft = { ...draft, startSec: nextStart, endSec: rawEnd }
                                  setClipDrafts((prev) => ({ ...prev, [track.__clipUid]: nextDraft }))
                                  syncActiveItemPreviewBounds(track, nextDraft)
                                  seekPreviewToBoundary(track, nextStart)
                                }}
                                className="w-full accent-xtreme-green mb-2"
                              />
                              <label className="block text-[11px] text-gray-500 mb-1">Mover fin</label>
                              <input
                                type="range"
                                min={0}
                                max={durationSec}
                                value={rawEnd}
                                step="any"
                                disabled={!draft.selected}
                                onChange={(e) => {
                                  const nextEnd = Math.max(0, Math.min(durationSec, Number(e.target.value || durationSec)))
                                  const nextDraft: ClipTrackDraft = { ...draft, startSec: rawStart, endSec: nextEnd }
                                  setClipDrafts((prev) => ({ ...prev, [track.__clipUid]: nextDraft }))
                                  syncActiveItemPreviewBounds(track, nextDraft)
                                  seekPreviewToBoundary(track, Math.max(0, nextEnd - 0.01))
                                }}
                                className="w-full accent-xtreme-blue"
                              />
                              <div className="flex gap-1 mt-2 flex-wrap">
                                {[30, 45, 60, 90].map((preset) => (
                                  <button
                                    key={preset}
                                    disabled={!draft.selected}
                                    onClick={() => {
                                      const nextEnd = Math.min(durationSec, safeStart + preset)
                                      const nextDraft: ClipTrackDraft = { ...draft, startSec: rawStart, endSec: Math.max(safeStart + MIN_CLIP_SEC, nextEnd) }
                                      setClipDrafts((prev) => ({ ...prev, [track.__clipUid]: nextDraft }))
                                      syncActiveItemPreviewBounds(track, nextDraft)
                                    }}
                                    className="px-2 py-1 rounded-full text-[10px] font-bold theme-chip-ghost disabled:opacity-40"
                                  >
                                    {preset}s
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>
                        )}
                      </SortableRow>
                    )
                  })}
                </SortableContext>
              </DndContext>
            </div>

            {liveClipPreview && (
              <p className="text-[11px] text-gray-400 mt-2 text-center">
                Vista previa en vivo activa: al mover los cortes se actualiza la reproducción.
              </p>
            )}
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-36 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-50">
          {toast}
        </div>
      )}

      {bpmToolOpen && bpmTargetIdx !== null && queue[bpmTargetIdx] && (
        <div className="fixed inset-0 z-[95] flex items-end justify-center p-4">
          <div className="absolute inset-0 bg-black/60" onClick={() => setBpmToolOpen(false)} />
          <div className="relative theme-modal-panel rounded-2xl w-full max-w-sm p-5 pb-[calc(max(env(safe-area-inset-bottom),12px)+28px)] text-white">
            <p className="text-sm text-gray-300 mb-1">Calcular BPM</p>
            <p className="font-bold text-base truncate mb-3">{queue[bpmTargetIdx].title}</p>
            <p className="text-xs text-gray-400 mb-4">Cuenta los beats y aplica: 15s x4 o 30s x2.</p>

            <div className="flex items-center gap-2 mb-4">
              <button
                onClick={() => { setBpmWindowSec(15); setBpmRemaining(15) }}
                className={`px-3 py-1.5 rounded-full text-xs font-bold ${bpmWindowSec === 15 ? 'theme-chip-active' : 'theme-chip-ghost'}`}
              >
                15s x4
              </button>
              <button
                onClick={() => { setBpmWindowSec(30); setBpmRemaining(30) }}
                className={`px-3 py-1.5 rounded-full text-xs font-bold ${bpmWindowSec === 30 ? 'theme-chip-active' : 'theme-chip-ghost'}`}
              >
                30s x2
              </button>
              <div className="ml-auto text-xs font-mono text-xtreme-green">{Math.ceil(bpmRemaining)}s</div>
            </div>

            <div className="rounded-xl bg-black/35 border border-white/10 p-4 mb-4 text-center">
              <p className="text-xs text-gray-400">Beats contados</p>
              <p className="text-3xl font-black">{bpmBeats}</p>
              <p className="text-[11px] text-gray-400 mt-1">
                Tiempo: {Math.max(0, bpmMeasuredSec || (bpmWindowSec - bpmRemaining)).toFixed(1)}s
              </p>
              <p className="text-[11px] text-xtreme-green mt-0.5">
                BPM estimado: {bpmBeats > 0 ? (bpmWindowSec === 15 ? bpmBeats * 4 : bpmBeats * 2) : 0}
              </p>
            </div>

            <button
              onClick={() => bpmCounting && setBpmBeats(v => v + 1)}
              disabled={!bpmCounting}
              className="w-full py-3 rounded-xl btn-base btn-primary font-black text-lg disabled:opacity-40 active:scale-[0.99] transition-transform mb-3"
            >
              TAP BEAT
            </button>

            <div className="flex gap-2">
              {!bpmCounting ? (
                <button
                  onClick={startBpmCount}
                  className="flex-1 py-2.5 rounded-xl theme-chip-ghost font-bold"
                >
                  Iniciar conteo
                </button>
              ) : (
                <button
                  onClick={stopBpmCount}
                  className="flex-1 py-2.5 rounded-xl theme-chip-ghost font-bold"
                >
                  Detener
                </button>
              )}
              <button
                onClick={applyBpmCount}
                className="flex-1 py-2.5 rounded-xl bg-xtreme-blue text-white font-bold hover:opacity-90"
              >
                Aplicar BPM
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
