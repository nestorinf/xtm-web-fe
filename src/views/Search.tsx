import { useState, useRef, useEffect } from 'react'
import Backdrop from '../components/Backdrop'
import { usePlayerStore } from '../stores/playerStore'
import { useLibraryStore } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'
import { getApiUrl } from '../config'
import type { Track } from '../stores/libraryStore'
import { setStoredTrackBpm } from '../utils/bpmStore'
import { formatTrackMeta } from '../utils/trackMeta'
import BpmEditorSheet from '../components/BpmEditorSheet'
import { SkeletonTrackList } from '../components/Skeleton'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)
const SEARCH_PAGE_SIZE = 10
const LOAD_MORE_TARGET = 10
// 0 = sin definir: una canción sin BPM medido muestra 0, no un 120 inventado.
const DEFAULT_BPM = 0
const SEARCH_VARIANTS = ['', 'remix', 'live', 'lyrics', 'mix', 'cover', 'official audio', 'extended']

const getTrackKey = (track: Track) => track.trackId || track.id || track.url

const mergeUniqueTracks = (current: Track[], incoming: Track[]) => {
  const seen = new Set(current.map(getTrackKey))
  const unique = [...current]

  incoming.forEach((track) => {
    const key = getTrackKey(track)
    if (!key || seen.has(key)) return
    seen.add(key)
    unique.push(track)
  })

  return unique
}

const buildSearchTermForPage = (term: string, page: number) => {
  const variant = SEARCH_VARIANTS[page % SEARCH_VARIANTS.length]
  return variant ? `${term} ${variant}` : term
}

const resolveTrackSource = (track: Track): 'youtube' | 'soundcloud' => {
  if (track.source === 'soundcloud') return 'soundcloud'
  if (/soundcloud\.com|snd\.sc/i.test(track.url || '')) return 'soundcloud'
  return 'youtube'
}

type SearchSource = 'youtube' | 'xtm'

export default function Search() {
  const [query, setQuery] = useState('')
  const [searchSource, setSearchSource] = useState<SearchSource>('youtube')
  const [results, setResults] = useState<Track[]>([])
  const [loading, setLoading] = useState(false)
  const [hasSearched, setHasSearched] = useState(false)
  const [browseAll, setBrowseAll] = useState(false) // XTM "explore everything" mode
  const lastSearched = useRef('')
  const [recentSearches, setRecentSearches] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('xtreme-recent') || '[]') } catch { return [] }
  })
  const [sheetSong, setSheetSong] = useState<Track | null>(null)
  const [sheetSongEntered, setSheetSongEntered] = useState(false)
  const [sheetSongSwipeOffsetY, setSheetSongSwipeOffsetY] = useState(0)
  const [sheetSongSwipeDragging, setSheetSongSwipeDragging] = useState(false)
  const [sheetSongSwipeClosing, setSheetSongSwipeClosing] = useState(false)
  const [playlistOpen, setPlaylistOpen] = useState(false)
  const [pendingTrack, setPendingTrack] = useState<Track | null>(null) // stable ref for playlist dialog
  const [bpmEditor, setBpmEditor] = useState<{ trackId: string; bpm: number } | null>(null)
  const [newPlaylist, setNewPlaylist] = useState('')
  const [searchPage, setSearchPage] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const [pendingLikeIds, setPendingLikeIds] = useState<Record<string, boolean>>({})
  const [toast, setToast] = useState('')
  const [shareSong, setShareSong] = useState<Track | null>(null)
  const [shareUserQuery, setShareUserQuery] = useState('')
  const [shareSwipeOffsetY, setShareSwipeOffsetY] = useState(0)
  const [shareSwipeDragging, setShareSwipeDragging] = useState(false)
  const [shareSwipeClosing, setShareSwipeClosing] = useState(false)
  const sheetSwipeStartYRef = useRef(0)
  const shareSwipeStartYRef = useRef(0)
  const SWIPE_CLOSE_THRESHOLD = 140
  const SWIPE_DRAG_RESISTANCE = 0.62

  const play = usePlayerStore(s => s.play)
  const setHideTrackNav = usePlayerStore(s => s.setHideTrackNav)
  const currentTrack = usePlayerStore(s => s.currentTrack)
  const isPlaying = usePlayerStore(s => s.isPlaying)
  const isExpanded = usePlayerStore(s => s.isExpanded)
  const toggleLike = useLibraryStore(s => s.toggleLike)
  const isLiked = useLibraryStore(s => s.isLiked)
  const hasPermission = useAuthStore(s => s.hasPermission)
  const canLike = hasPermission('gen_track_like')
  const canManagePlaylists = hasPermission('gen_playlist_edit')
  const playlists = useLibraryStore(s => s.playlists)
  const users = useLibraryStore(s => s.users)
  const fetchUsers = useLibraryStore(s => s.fetchUsers)
  const createPlaylist = useLibraryStore(s => s.createPlaylist)
  const addToPlaylist = useLibraryStore(s => s.addToPlaylist)

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  const saveRecent = (q: string) => {
    const updated = [q, ...recentSearches.filter(r => r !== q)].slice(0, 8)
    setRecentSearches(updated)
    localStorage.setItem('xtreme-recent', JSON.stringify(updated))
  }

  useEffect(() => {
    void fetchUsers()
  }, [fetchUsers])

  useEffect(() => {
    if (!sheetSong) return
    setSheetSongEntered(false)
    setSheetSongSwipeOffsetY(0)
    setSheetSongSwipeDragging(false)
    setSheetSongSwipeClosing(false)
    const id = window.requestAnimationFrame(() => setSheetSongEntered(true))
    return () => window.cancelAnimationFrame(id)
  }, [sheetSong])

  useEffect(() => {
    if (!isExpanded) return
    setSheetSong(null)
    setShareSong(null)
    setShareUserQuery('')
    setBpmEditor(null)
  }, [isExpanded])

  const fetchSearchResults = async (term: string, source: SearchSource = searchSource, page = 0) => {
    const headers = useAuthStore.getState().getHeaders()
    const params = new URLSearchParams({
      q: term,
      limit: String(SEARCH_PAGE_SIZE),
      _: String(Date.now()),
    })
    if (source === 'xtm') {
      params.set('source', 'xtm')
      params.set('page', String(Math.max(0, page)))
    }
    const url = getApiUrl(`/search?${params.toString()}`)
    const res = await fetch(url, { headers, cache: 'no-store' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const json = await res.json()
    return (json.data || []).map((s: any) => ({
      ...s,
      source: s?.source === 'soundcloud' ? 'soundcloud' : 'youtube',
      bucketSaved: !!s?.bucketSaved,
    })) as Track[]
  }

  // "Load more" en YouTube: recorre variantes de término hasta juntar
  // LOAD_MORE_TARGET pistas nuevas (no repetidas). Devuelve las nuevas pistas y
  // la última página consultada. Extraído de handleSearch para acotar su
  // complejidad; la lógica es idéntica a la original.
  const collectMoreYoutubeTracks = async (
    term: string,
    source: SearchSource,
    existingKeys: Set<string>,
  ): Promise<{ newItems: Track[]; nextPage: number }> => {
    const newItems: Track[] = []
    let nextPage = searchPage
    for (let attempt = 1; attempt <= SEARCH_VARIANTS.length && newItems.length < LOAD_MORE_TARGET; attempt += 1) {
      const pageToFetch = searchPage + attempt
      const pageItems = await fetchSearchResults(buildSearchTermForPage(term, pageToFetch), source)
      pageItems.forEach((track) => {
        if (newItems.length >= LOAD_MORE_TARGET) return
        const key = getTrackKey(track)
        if (!key || existingKeys.has(key)) return
        existingKeys.add(key)
        newItems.push(track)
      })
      nextPage = pageToFetch
    }
    return { newItems, nextPage }
  }

  const handleSearch = async (q = query, isLoadMore = false, source: SearchSource = searchSource) => {
    const term = q.trim()
    if (!term) return

    setQuery(term)
    if (isLoadMore) setLoadingMore(true)
    else setLoading(true)

    if (!isLoadMore) {
      setHasSearched(true)
      setBrowseAll(false) // a real search exits "explore everything" mode
      setResults([])
      setSearchPage(0)
    }
    lastSearched.current = term
    saveRecent(term)

    try {
      if (!isLoadMore) {
        const newItems = await fetchSearchResults(term, source, 0)
        setResults(newItems)
        return
      }

      const existingKeys = new Set(results.map(getTrackKey))
      if (source === 'xtm') {
        const nextPage = searchPage + 1
        const pageItems = await fetchSearchResults(term, source, nextPage)
        const newItems = pageItems.filter((track) => !existingKeys.has(getTrackKey(track)))
        if (newItems.length === 0) {
          showToast('No encontramos más canciones en XB Music')
          return
        }
        setResults((prev) => mergeUniqueTracks(prev, newItems))
        setSearchPage(nextPage)
        return
      }

      const { newItems, nextPage } = await collectMoreYoutubeTracks(term, source, existingKeys)

      if (newItems.length === 0) {
        showToast('No encontramos más canciones nuevas')
        return
      }

      setResults((prev) => mergeUniqueTracks(prev, newItems))
      setSearchPage(nextPage)
    } catch (err) {
      console.error(err)
      showToast('Error al buscar. Revisa tu conexión.')
    } finally {
      setLoading(false)
      setLoadingMore(false)
    }
  }

  // Browse the whole XTM catalog (no search term). Reuses the results list/rows.
  const loadXtmAll = async (reset: boolean) => {
    if (loading || loadingMore) return
    const nextPage = reset ? 0 : searchPage + 1
    if (reset) {
      setSearchSource('xtm')
      setQuery('')
      lastSearched.current = ''
      setBrowseAll(true)
      setHasSearched(true)
      setResults([])
      setSearchPage(0)
      setLoading(true)
    } else {
      setLoadingMore(true)
    }
    try {
      const items = await fetchSearchResults('all', 'xtm', nextPage)
      if (reset) {
        setResults(items)
      } else {
        const existingKeys = new Set(results.map(getTrackKey))
        const newItems = items.filter((track) => !existingKeys.has(getTrackKey(track)))
        if (newItems.length === 0) {
          showToast('No hay más canciones en XB Music')
          return
        }
        setResults((prev) => mergeUniqueTracks(prev, newItems))
        setSearchPage(nextPage)
      }
    } catch (err) {
      console.error(err)
      showToast('No se pudo cargar el catálogo de XB Music')
    } finally {
      setLoading(false)
      setLoadingMore(false)
    }
  }

  // Live search debounce
  useEffect(() => {
    const timer = setTimeout(() => {
      if (query.trim().length > 2 && query.trim() !== lastSearched.current) {
        handleSearch(query)
      }
    }, 600)
    return () => clearTimeout(timer)
  }, [query])

  const clearSearch = () => {
    setQuery('')
    setResults([])
    setHasSearched(false)
    setBrowseAll(false)
    setSearchPage(0)
    lastSearched.current = ''
  }

  const selectSource = (source: SearchSource) => {
    if (source === searchSource) return
    setSearchSource(source)
    setBrowseAll(false)
    // Always clear stale results from the previous tab first — otherwise "Explorar
    // todo XTM" (empty query) left its results/hasSearched showing after switching
    // back to Explorar, since there was no term to trigger a re-search below.
    setResults([])
    setSearchPage(0)
    const term = query.trim()
    if (!term) {
      setHasSearched(false)
      lastSearched.current = ''
      return
    }
    // Re-run the current query against the chosen source immediately.
    lastSearched.current = ''
    void handleSearch(term, false, source)
  }

  const playSong = (song: Track) => {
    // Search plays a single track on purpose: avoid auto-advancing through
    // arbitrary results and triggering extra stream/bucket activity.
    play({ ...song }, [{ ...song }])
    // Explorar / XB Music no tienen cola navegable (cola de 1): se ocultan los botones de
    // anterior/siguiente del reproductor maximizado. `play()` ya reseteó el flag a false, así
    // que basta con activarlo aquí para esta reproducción.
    setHideTrackNav(true)
  }

  const handleToggleLike = async (song: Track) => {
    const key = song.id
    if (!key || pendingLikeIds[key] || !canLike) return
    setPendingLikeIds((prev) => ({ ...prev, [key]: true }))
    try {
      await toggleLike(song)
    } finally {
      setPendingLikeIds((prev) => {
        const next = { ...prev }
        delete next[key]
        return next
      })
    }
  }

  const addToQueue = (song: Track) => {
    usePlayerStore.setState(s => ({ queue: [...s.queue, { ...song }] }))
    showToast('Añadida a la cola')
    setSheetSong(null)
  }

  const openPlaylistDialog = (song: Track) => {
    setPendingTrack({ ...song })
    setSheetSong(null)
    setPlaylistOpen(true)
  }

  const filteredShareUsers = users.filter((u) => {
    const q = shareUserQuery.trim().toLowerCase()
    if (!q) return false
    const fullName = `${u.name} ${u.lastName}`.toLowerCase()
    return fullName.includes(q) || u.email.toLowerCase().includes(q) || (u.username || '').toLowerCase().includes(q)
  })

  const shareTrackToUser = async (song: Track, userId: string) => {
    try {
      const headers = useAuthStore.getState().getHeaders()
      const createRes = await fetch(getApiUrl('/library/playlists'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: `Compartida - ${song.title}`.slice(0, 80),
          isPublic: true,
          firstTrack: {
            ytId: song.id,
            ytUrl: song.url,
            title: song.title,
            channel: song.channel || '',
            thumbnail: song.thumbnail || '',
            durationRaw: song.durationRaw || '',
          },
        }),
      })
      const createData = await createRes.json().catch(() => ({} as any))
      if (!createRes.ok || !createData?.id) throw new Error(createData?.error || 'No se pudo crear playlist para compartir')

      const shareRes = await fetch(getApiUrl(`/library/playlists/${createData.id}/share`), {
        method: 'POST',
        headers,
        body: JSON.stringify({ toUserId: userId }),
      })
      const shareData = await shareRes.json().catch(() => ({} as any))
      if (!shareRes.ok) throw new Error(shareData?.error || 'No se pudo compartir')

      setShareSong(null)
      setShareUserQuery('')
      showToast('Canción compartida ✓')
    } catch (error: any) {
      showToast(error?.message || 'No se pudo compartir')
    }
  }

  const isTrackMatchId = (track: Track | null | undefined, trackId: string) =>
    !!track && (track.id === trackId || track.trackId === trackId)

  const updateBpm = (trackId: string, bpm: number) => {
    const current = results.find((item) => isTrackMatchId(item, trackId))
    if (!current) return
    const resolved = setStoredTrackBpm(current, bpm)
    setResults((prev) => prev.map((item) => (isTrackMatchId(item, trackId) ? { ...item, bpm: resolved } : item)))
    if (sheetSong && isTrackMatchId(sheetSong, trackId)) {
      setSheetSong((prev) => (prev ? { ...prev, bpm: resolved } : prev))
    }
    showToast(`BPM actualizado: ${resolved}`)
  }

  const createAndAdd = async () => {
    if (!newPlaylist.trim() || !pendingTrack) return
    createPlaylist(newPlaylist.trim(), pendingTrack) // fire-and-forget (optimistic)
    setNewPlaylist('')
    setPlaylistOpen(false)
    showToast('Playlist creada ✓')
  }

  const addToExisting = async (id: string) => {
    if (!pendingTrack) return
    addToPlaylist(id, pendingTrack) // fire-and-forget (optimistic)
    setPlaylistOpen(false)
    showToast('Agregada a la playlist ✓')
  }

  const removeRecent = (r: string) => {
    const updated = recentSearches.filter(x => x !== r)
    setRecentSearches(updated)
    localStorage.setItem('xtreme-recent', JSON.stringify(updated))
  }

  const showBrowse = !hasSearched && !loading && results.length === 0
  const hasMiniPlayer = !!currentTrack && !isExpanded

  // Cada sección grande del JSX vive en su propio const — mismos closures del
  // componente, pero Sonar puntúa la complejidad de cada función por separado
  // (mismo criterio usado en el resto de la limpieza de Sonar).
  const renderResultsSection = () => (
    <div
      className="px-3 flex flex-col"
      style={{ height: hasMiniPlayer ? 'calc(100dvh - 300px)' : 'calc(100dvh - 230px)' }}
    >
      <div className="grid grid-cols-[2.25rem_minmax(0,1fr)_3.5rem_4.5rem] items-center border-b border-white/10 px-1 pb-2 text-xs font-semibold uppercase tracking-widest text-gray-500 flex-shrink-0">
        <span className="text-center">#</span>
        <span>Título</span>
        <Icon name="schedule" className="justify-self-end text-lg" />
        <span className="sr-only">Acciones</span>
      </div>
      <div className="flex-1 overflow-y-auto no-scrollbar list-end-safe">
        {results.map((song, i) => {
          const active = currentTrack?.id === song.id
          return (
            <div
              key={`${song.id}-${i}`}
              className={`marquee-row grid grid-cols-[2.25rem_minmax(0,1fr)_3.5rem_4.5rem] items-center gap-2 rounded-lg px-1 py-2 transition-colors border border-transparent ${active ? 'theme-surface shadow-[var(--press-shadow-soft)]' : 'theme-pressable'
                }`}
            >
              <button
                onClick={() => playSong(song)}
                className={`text-center text-base font-semibold ${active ? 'text-xtreme-green' : 'text-gray-400'}`}
                aria-label={`Reproducir ${song.title}`}
              >
                {i + 1}
              </button>
              <div className="flex min-w-0 items-center gap-3">
                <div className="relative h-12 w-12 flex-shrink-0 cursor-pointer overflow-hidden rounded group"
                  onClick={() => playSong(song)}>
                  <img src={song.thumbnail} alt={song.title} className="h-full w-full object-cover" />
                  <div className={`absolute inset-0 bg-black/45 flex items-center justify-center transition-opacity
                    ${active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                    <Icon name={active && isPlaying ? 'pause' : 'play_arrow'} className="text-white text-2xl" />
                  </div>
                </div>
                <div className="min-w-0 cursor-pointer" onClick={() => playSong(song)}>
                  <p className={`marquee-title text-[15px] font-semibold ${active ? 'text-xtreme-green' : 'theme-text-primary'}`}>
                    <span className="marquee-title-track">
                      <span>{song.title}</span>
                      <span aria-hidden="true">{song.title}</span>
                    </span>
                  </p>
                  <div className="flex items-center gap-2 min-w-0">
                    <p className="truncate text-[13px] text-gray-400">{song.channel || 'Sin artista'}</p>
                    {resolveTrackSource(song) === 'youtube' ? (
                      <span
                        className="inline-flex items-center justify-center w-5 h-5 rounded bg-red-500/20 text-red-300 shrink-0 border-0"
                        title="YouTube"
                        aria-label="YouTube"
                      >
                        <Icon name="smart_display" className="text-[14px]" />
                      </span>
                    ) : (
                      <span
                        className="inline-flex items-center justify-center w-5 h-5 rounded bg-orange-500/20 text-orange-300 shrink-0 border-0"
                        title="SoundCloud"
                        aria-label="SoundCloud"
                      >
                        <Icon name="cloud" className="text-[14px]" />
                      </span>
                    )}
                    {resolveTrackSource(song) === 'youtube' && song.bucketSaved && (
                      <span
                        className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-emerald-500/20 text-emerald-300 shrink-0 border-0 shadow-none"
                        title="Sincronizada en bucket"
                        aria-label="Sincronizada en bucket"
                      >
                        <Icon name="library_music" className="text-[14px]" />
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <span className="justify-self-end text-sm font-medium text-gray-400">{song.durationRaw || '--:--'}</span>
              <div className="flex items-center justify-end">
                {canLike && (
                <button onClick={() => handleToggleLike(song)}
                  disabled={!!pendingLikeIds[song.id]}
                  className={`p-1 text-xl transition-colors disabled:opacity-50 ${isLiked(song.id) ? 'text-xtreme-green' : 'text-gray-600'}`}
                  aria-label={isLiked(song.id) ? 'Quitar de Me Gusta' : 'Guardar en Me Gusta'}>
                  <Icon name={isLiked(song.id) ? 'favorite' : 'favorite_border'} />
                </button>
                )}
                <button onClick={() => setSheetSong({ ...song })} className="p-1 text-xl text-gray-500" aria-label="Más acciones">
                  <Icon name="more_vert" />
                </button>
              </div>
            </div>
          )
        })}

        <div className="px-2 py-4">
          <button
            onClick={() => (browseAll ? loadXtmAll(false) : handleSearch(query, true))}
            disabled={loading || loadingMore || (!browseAll && !query.trim())}
            className="w-full py-2.5 rounded-lg bg-[#1c2535] text-xtreme-blue font-semibold text-sm hover:bg-[#243149] disabled:opacity-40"
          >
            {loadingMore
              ? (browseAll ? 'Cargando más de XB Music...' : 'Buscando más canciones...')
              : (browseAll ? 'Ver más de XB Music' : 'Ver más resultados')}
          </button>
        </div>

        {/* No results */}
        {results.length === 0 && hasSearched && !loading && (
          <div className="text-center py-16">
            <Icon name="search_off" className="text-6xl text-gray-700 mb-3" />
            <p className="text-gray-400 font-semibold">Sin resultados para "{query}"</p>
          </div>
        )}
      </div>
    </div>
  )

  const renderBrowseSection = () => (
    <div
      className="px-4 mt-2 overflow-y-auto no-scrollbar"
      style={{ maxHeight: hasMiniPlayer ? 'calc(100dvh - 300px)' : 'calc(100dvh - 230px)' }}
    >
      {searchSource === 'xtm' && (
        <button
          onClick={() => void loadXtmAll(true)}
          className="w-full mb-4 flex items-center gap-3 p-3.5 rounded-2xl theme-surface border shadow-[var(--press-shadow-soft)] text-left theme-pressable"
        >
          <div className="w-11 h-11 rounded-xl bg-xtreme-green/15 text-xtreme-green flex items-center justify-center shrink-0">
            <Icon name="library_music" className="text-2xl" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="font-bold text-[15px]">Explorar todo XB Music</p>
            <p className="text-xs theme-text-muted">Ver todo el catálogo disponible de canciones ya escuchadas en XB Music</p>
          </div>
          <Icon name="chevron_right" className="theme-text-muted text-xl" />
        </button>
      )}
      {recentSearches.length > 0 ? (
        <>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-lg font-bold">Búsquedas recientes</h2>
            <button onClick={() => { setRecentSearches([]); localStorage.removeItem('xtreme-recent') }}
              className="text-xs theme-text-muted hover:text-xtreme-green">Borrar todo</button>
          </div>
          <div className="space-y-1 list-end-safe">
            {recentSearches.map(r => (
              <div key={r} className="flex items-center space-x-3 py-2.5 px-2 rounded-xl hover:bg-white/5 cursor-pointer"
                onClick={() => handleSearch(r)}>
                <Icon name="history" className="theme-text-muted text-xl" />
                <span className="flex-1 text-sm theme-text-primary">{r}</span>
                <button onClick={e => { e.stopPropagation(); removeRecent(r) }} className="theme-text-muted hover:text-xtreme-green">
                  <Icon name="close" className="text-base" />
                </button>
              </div>
            ))}
          </div>
        </>
      ) : (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <Icon name="search" className="text-6xl theme-text-muted opacity-40 mb-4" />
          <p className="theme-text-muted text-sm">Busca tus artistas, canciones o podcasts favoritos</p>
        </div>
      )}
    </div>
  )

  const renderSongActionsSheet = () => {
    const song = sheetSong
    if (!song) return null
    return (
      <div
        className="fixed inset-0 z-[260] flex flex-col justify-end"
        onTouchStart={(event) => {
          const touch = event.touches[0]
          if (!touch) return
          sheetSwipeStartYRef.current = touch.clientY
          setSheetSongSwipeDragging(false)
          setSheetSongSwipeClosing(false)
        }}
        onTouchMove={(event) => {
          const touch = event.touches[0]
          if (!touch || !sheetSwipeStartYRef.current) return
          const delta = touch.clientY - sheetSwipeStartYRef.current
          if (delta <= 0) {
            setSheetSongSwipeOffsetY(0)
            setSheetSongSwipeDragging(false)
            return
          }
          const softened = Math.pow(delta, 0.96) * SWIPE_DRAG_RESISTANCE
          setSheetSongSwipeDragging(true)
          setSheetSongSwipeOffsetY(softened)
        }}
        onTouchEnd={() => {
          const startY = sheetSwipeStartYRef.current
          sheetSwipeStartYRef.current = 0
          if (!startY) return
          if (sheetSongSwipeOffsetY > SWIPE_CLOSE_THRESHOLD) {
            setSheetSongSwipeClosing(true)
            setSheetSongSwipeOffsetY(0)
            setTimeout(() => setSheetSong(null), 240)
            return
          }
          setSheetSongSwipeOffsetY(0)
          setSheetSongSwipeDragging(false)
          setSheetSongSwipeClosing(false)
        }}
      >
        <Backdrop className="absolute inset-0 bg-black/60" onClose={() => setSheetSong(null)} />
        <div className={`transform transition-transform duration-300 ease-out ${sheetSongEntered ? 'translate-y-0' : 'translate-y-full'}`}>
          <div
            className="relative liquid-glass-strong rounded-t-2xl theme-text-primary overflow-y-auto no-scrollbar overscroll-contain max-h-[calc(100dvh-96px)]"
            style={{
              paddingBottom: hasMiniPlayer
                ? 'calc(max(env(safe-area-inset-bottom),12px) + 168px)'
                : 'calc(max(env(safe-area-inset-bottom),12px) + 104px)',
              transform: `translateY(${sheetSongSwipeOffsetY}px)`,
              transition: sheetSongSwipeDragging
                ? 'none'
                : (sheetSongSwipeClosing
                  ? 'transform 240ms cubic-bezier(0.16, 1, 0.3, 1)'
                  : 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)'),
              willChange: 'transform',
            }}
          >
            <div className="w-12 h-1 rounded-full bg-white/20 mx-auto mt-3 mb-1" />
            <div className="flex items-center px-5 py-4 border-b border-white/10">
              <img src={song.thumbnail} alt={song.title} className="w-12 h-12 rounded object-cover mr-4" />
              <div className="min-w-0">
                <p className="font-bold truncate">{song.title}</p>
                <p className="text-sm theme-text-muted truncate">{song.channel || 'Sin canal'} · {formatTrackMeta(song)}</p>
              </div>
            </div>
            <div className="py-2">
              {[
                ...(canLike ? [{ icon: isLiked(song.id) ? 'favorite' : 'favorite_border', label: isLiked(song.id) ? 'Quitar de Me Gusta' : 'Guardar en Me Gusta', color: isLiked(song.id) ? 'text-xtreme-green' : 'theme-text-secondary', action: () => { toggleLike(song); setSheetSong(null) } }] : []),
                ...(canManagePlaylists ? [{ icon: 'playlist_add', label: 'Agregar a Playlist', color: 'theme-text-secondary', action: () => openPlaylistDialog(song) }] : []),
                { icon: 'queue_music', label: 'Agregar a cola', color: 'theme-text-secondary', action: () => addToQueue(song) },
              ].map(item => (
                <button key={item.label} onClick={item.action}
                  className="w-full flex items-center space-x-4 px-5 py-3.5 hover:bg-white/5 transition-colors">
                  <Icon name={item.icon} className={`${item.color} text-xl`} />
                  <span className="font-semibold theme-text-primary">{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    )
  }

  const renderShareSheet = () => {
    const song = shareSong
    if (!song) return null
    return (
      <div
        className="fixed inset-0 z-[260] flex flex-col justify-end"
        onTouchStart={(event) => {
          const touch = event.touches[0]
          if (!touch) return
          shareSwipeStartYRef.current = touch.clientY
          setShareSwipeDragging(false)
          setShareSwipeClosing(false)
        }}
        onTouchMove={(event) => {
          const touch = event.touches[0]
          if (!touch || !shareSwipeStartYRef.current) return
          const delta = touch.clientY - shareSwipeStartYRef.current
          if (delta <= 0) {
            setShareSwipeOffsetY(0)
            setShareSwipeDragging(false)
            return
          }
          const softened = Math.pow(delta, 0.96) * SWIPE_DRAG_RESISTANCE
          setShareSwipeDragging(true)
          setShareSwipeOffsetY(softened)
        }}
        onTouchEnd={() => {
          const startY = shareSwipeStartYRef.current
          shareSwipeStartYRef.current = 0
          if (!startY) return
          if (shareSwipeOffsetY > SWIPE_CLOSE_THRESHOLD) {
            setShareSwipeClosing(true)
            setShareSwipeOffsetY(0)
            setTimeout(() => {
              setShareSong(null)
              setShareUserQuery('')
            }, 240)
          } else {
            setShareSwipeOffsetY(0)
            setShareSwipeDragging(false)
            setShareSwipeClosing(false)
          }
        }}
      >
        <Backdrop className="absolute inset-0 bg-black/60" onClose={() => { setShareSong(null); setShareUserQuery('') }} />
        <div
          className="relative liquid-glass-strong rounded-t-2xl theme-text-primary p-5 max-h-[calc(100dvh-96px)] overflow-y-auto no-scrollbar overscroll-contain"
          style={{
            paddingBottom: 'calc(max(env(safe-area-inset-bottom),12px) + 104px)',
            transform: `translateY(${shareSwipeOffsetY}px)`,
            transition: shareSwipeDragging
              ? 'none'
              : (shareSwipeClosing
                ? 'transform 240ms cubic-bezier(0.16, 1, 0.3, 1)'
                : 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)'),
            willChange: 'transform',
          }}
        >
          <div className="w-12 h-1 rounded-full bg-white/20 mx-auto mb-3" />
          <h3 className="font-bold text-lg mb-1">Compartir "{song.title}"</h3>
          <p className="text-xs theme-text-muted mb-3">Busca un usuario y selecciónalo para compartir.</p>
          <div className="mb-4 h-11 rounded-xl theme-soft border border-white/10 px-3 flex items-center gap-2">
            <Icon name="search" className="theme-text-secondary" />
            <input
              value={shareUserQuery}
              onChange={(e) => setShareUserQuery(e.target.value)}
              placeholder="Buscar por nombre o correo"
              className="flex-1 bg-transparent outline-none text-sm theme-text-primary"
            />
          </div>
          {filteredShareUsers.map((u) => (
            <button
              key={u.id}
              onClick={() => void shareTrackToUser(song, u.id)}
              className="w-full flex items-center gap-3 p-3 rounded-xl hover:bg-white/5 text-left"
            >
              <div className="w-10 h-10 rounded-full theme-soft flex items-center justify-center">
                <Icon name="person" className="text-xtreme-blue" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-semibold truncate">{u.name} {u.lastName}</p>
                <p className="text-xs theme-text-muted truncate">{u.email}{u.username ? ` · @${u.username}` : ''}</p>
              </div>
              <Icon name="send" className="text-xtreme-green" />
            </button>
          ))}
          {!shareUserQuery.trim() && <p className="text-sm theme-text-muted">Escribe para buscar usuarios.</p>}
          {shareUserQuery.trim() && filteredShareUsers.length === 0 && <p className="text-sm theme-text-muted">No hay coincidencias.</p>}
        </div>
      </div>
    )
  }

  const renderPlaylistDialog = () => (
    <div className="fixed inset-0 z-[130] flex flex-col justify-end">
      <Backdrop className="absolute inset-0 bg-black/60" onClose={() => setPlaylistOpen(false)} />
      <div
        className="relative liquid-glass-strong rounded-t-2xl theme-text-primary p-5 max-h-[calc(100dvh-140px)] overflow-y-auto no-scrollbar overscroll-contain"
        style={{ marginBottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),8px) + 66px)' : 'max(env(safe-area-inset-bottom),8px)' }}
      >
        <h3 className="font-bold text-lg mb-4">Agregar a Playlist</h3>
        <div className="flex items-center space-x-2 mb-4">
          <input value={newPlaylist} onChange={e => setNewPlaylist(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && createAndAdd()}
            placeholder="Crear nueva playlist..."
            className="flex-1 theme-surface rounded-lg px-4 py-2.5 text-sm outline-none border focus:border-xtreme-green" />
          <button onClick={createAndAdd} className="bg-xtreme-green text-black p-2.5 rounded-lg font-bold">
            <Icon name="add" />
          </button>
        </div>
        <div className="space-y-1 list-end-safe pb-[calc(max(env(safe-area-inset-bottom),12px)+12px)]">
          {playlists.map(pl => (
            <button key={pl.id} onClick={() => addToExisting(pl.id)}
              className="w-full flex items-center space-x-3 p-2.5 rounded-xl hover:bg-white/5 transition-colors">
              <div className="w-10 h-10 theme-soft rounded flex items-center justify-center flex-shrink-0">
                <Icon name="queue_music" className="text-xtreme-blue text-lg" />
              </div>
              <div className="text-left">
                <p className="font-semibold text-sm theme-text-primary">{pl.name}</p>
                <p className="text-xs theme-text-muted">{pl.tracks.length} canciones</p>
              </div>
            </button>
          ))}
          {playlists.length === 0 && (
            <p className="text-center theme-text-muted text-sm py-4">Escribe arriba para crear tu primera playlist</p>
          )}
        </div>
      </div>
    </div>
  )

  return (
    <div className="theme-app-bg min-h-screen pb-32">
      {/* Sticky top: source toggle (recents/results stay below it) */}
      <div className="sticky top-0 theme-app-bg z-20 px-4 pt-4 pb-3">
        <div className="flex p-1 rounded-full theme-soft border">
          {([
            { id: 'youtube' as const, label: 'Explorar' },
            { id: 'xtm' as const, label: 'XB Music' },
          ]).map((opt) => {
            const isActive = searchSource === opt.id
            return (
              <button
                key={opt.id}
                onClick={() => selectSource(opt.id)}
                className={`flex-1 py-2.5 rounded-full text-sm font-bold transition-all ${isActive
                    ? 'theme-surface shadow-[var(--press-shadow-soft)]'
                    : 'theme-text-secondary'
                  }`}
                aria-pressed={isActive}
              >
                {opt.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Loading state */}
      {loading && (
        <div className="px-3">
          <SkeletonTrackList count={8} />
        </div>
      )}

      {/* Results */}
      {!loading && results.length > 0 && renderResultsSection()}

      {/* Browse + Recent Searches (stay at the top, below the toggle) */}
      {showBrowse && renderBrowseSection()}

      {/* Bottom Sheet */}
      {sheetSong && renderSongActionsSheet()}

      {shareSong && renderShareSheet()}

      {/* Playlist Dialog */}
      {playlistOpen && renderPlaylistDialog()}

      <BpmEditorSheet
        open={!!bpmEditor}
        title="Editar BPM"
        subtitle={results.find((item) => bpmEditor && isTrackMatchId(item, bpmEditor.trackId))?.title || ''}
        initialBpm={bpmEditor?.bpm || DEFAULT_BPM}
        offsetBottomPx={140}
        onClose={() => setBpmEditor(null)}
        onSave={(bpm) => {
          if (!bpmEditor) return
          updateBpm(bpmEditor.trackId, bpm)
          setBpmEditor(null)
        }}
      />

      {/* Fixed bottom search bar (sits above the mini-player / nav) */}
      <div
        className="fixed left-0 right-0 z-[55] px-4"
        style={{
          bottom: hasMiniPlayer
            ? 'calc(max(env(safe-area-inset-bottom), 8px) + 138px)'
            : 'calc(max(env(safe-area-inset-bottom), 8px) + 78px)',
        }}
      >
        <div className="flex items-center theme-surface border rounded-xl overflow-hidden shadow-md">
          <Icon name="search" className="theme-text-muted ml-3 text-xl" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && handleSearch(e.currentTarget.value)}
            placeholder="Artistas, canciones, letras y más"
            className="flex-1 py-3 px-3 text-[15px] font-medium bg-transparent outline-none placeholder:text-[color:var(--text-muted)]"
            style={{ color: 'var(--text-primary)' }}
          />
          {query && !loading && (
            <button onClick={clearSearch} className="theme-text-muted mr-1">
              <Icon name="close" className="text-xl" />
            </button>
          )}
          {loading
            ? <div className="mr-3 w-5 h-5 border-2 border-gray-400 border-t-transparent rounded-full animate-spin" />
            : <button onClick={() => handleSearch(query)} className="theme-text-muted mr-2"><Icon name="keyboard_return" className="text-xl" /></button>
          }
        </div>
      </div>

      {toast && (
        <div className="fixed bottom-36 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-50 fade-in-up">
          {toast}
        </div>
      )}
    </div>
  )
}
