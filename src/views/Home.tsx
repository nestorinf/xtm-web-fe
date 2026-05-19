import { useEffect, useState } from 'react'
import { useLibraryStore } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'
import { getApiUrl } from '../config'
import { useNavigate } from 'react-router-dom'
import { formatTrackMeta } from '../utils/trackMeta'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const HOME_TOP_TRACKS_CACHE_KEY = 'xtreme_home_top_tracks_cache_v1'
const HOME_FETCH_TIMEOUT_MS = 6000

export default function Home() {
  const liked = useLibraryStore(s => s.likedSongs)
  const playlists = useLibraryStore(s => s.playlists)
  const getHeaders = useAuthStore(s => s.getHeaders)
  const navigate = useNavigate()
  const [topTracks, setTopTracks] = useState<Array<{
    trackId: string
    title: string
    channel: string
    thumbnail?: string
    durationRaw?: string
    bpm?: number
    playCount: number
  }>>([])
  const topTracksDaily = topTracks
    .filter((track) => Number(track.playCount || 0) >= 4)
    .slice(0, 6)

  useEffect(() => {
    try {
      const raw = localStorage.getItem(HOME_TOP_TRACKS_CACHE_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) setTopTracks(parsed)
    } catch {}
  }, [])

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), HOME_FETCH_TIMEOUT_MS)
    ; (async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return
      try {
        const res = await fetch(getApiUrl('/library/stats/top-tracks'), {
          headers: getHeaders(),
          signal: controller.signal,
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || cancelled) return
        const next = Array.isArray(data.data) ? data.data : []
        setTopTracks(next)
        try {
          localStorage.setItem(HOME_TOP_TRACKS_CACHE_KEY, JSON.stringify(next))
        } catch {}
      } catch {
        // keep cached snapshot when offline/network fails
      }
    })()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [getHeaders])

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="px-4 pt-5">
        <div className="rounded-[28px] p-4 theme-hero">
          <p className="text-[11px] tracking-[0.2em] uppercase theme-text-muted mb-2">Playing now</p>
          <h1 className="text-[30px] leading-none font-black">Inicio</h1>
          <p className="text-sm theme-text-secondary mt-2">Tu música, en cualquier momento.</p>
          <div className="mt-4 flex items-center gap-3">
            <button className="w-11 h-11 rounded-full bg-[#0f1728] text-xtreme-green flex items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.06),8px_8px_18px_rgba(0,0,0,0.35),-6px_-6px_14px_rgba(32,46,78,0.22)]">
              <Icon name="favorite" className="text-[18px]" />
            </button>
            <button className="w-11 h-11 rounded-full bg-[#0f1728] text-xtreme-blue flex items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.06),8px_8px_18px_rgba(0,0,0,0.35),-6px_-6px_14px_rgba(32,46,78,0.22)]">
              <Icon name="library_music" className="text-[18px]" />
            </button>
          </div>
        </div>
      </div>

      {/* Quick shortcuts */}
      <div className="px-4 mt-4 grid grid-cols-2 gap-3">
        <button onClick={() => navigate('/library', { state: { openLikedCollection: true } })}
          className="rounded-2xl flex items-center overflow-hidden h-[58px] bg-[#0f1728] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),8px_8px_20px_rgba(0,0,0,0.35),-6px_-6px_14px_rgba(32,46,78,0.22)]">
          <div className="w-[58px] h-full bg-xtreme-green/90 flex-shrink-0 flex items-center justify-center">
            <Icon name="favorite" className="text-black text-[20px]" />
          </div>
          <span className="text-sm font-bold ml-3 truncate">Me Gusta</span>
        </button>
        <button onClick={() => navigate('/library')}
          className="rounded-2xl flex items-center overflow-hidden h-[58px] bg-[#0f1728] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),8px_8px_20px_rgba(0,0,0,0.35),-6px_-6px_14px_rgba(32,46,78,0.22)]">
          <div className="w-[58px] h-full bg-xtreme-blue/90 flex-shrink-0 flex items-center justify-center">
            <Icon name="library_music" className="text-white text-[20px]" />
          </div>
          <span className="text-sm font-bold ml-3 truncate">Biblioteca</span>
        </button>
      </div>

      <div className="mt-7 px-4">
        <h2 className="text-lg font-bold mb-3">Top canciones escuchadas</h2>
        {topTracksDaily.length === 0 ? (
          <p className="text-sm text-gray-500">Aún no hay canciones con 4+ reproducciones.</p>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {topTracksDaily.map((track, index) => (
              <div key={`${track.trackId}:${index}`} className="p-2 rounded-xl bg-[#0f1728] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.05),6px_6px_14px_rgba(0,0,0,0.28),-4px_-4px_10px_rgba(31,46,77,0.15)]">
                <div className="flex items-center gap-2 mb-1">
                {track.thumbnail ? (
                    <img src={track.thumbnail} alt={track.title} className="w-9 h-9 rounded-lg object-cover flex-shrink-0" />
                ) : (
                    <div className="w-9 h-9 rounded-lg bg-[#1f2937] flex items-center justify-center flex-shrink-0">
                      <Icon name="music_note" className="text-xtreme-green text-sm" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-white truncate">{track.title}</p>
                    <p className="text-[10px] text-gray-400 truncate">{track.channel || 'Sin canal'}</p>
                </div>
                </div>
                <p className="text-[10px] text-xtreme-green font-bold text-right">{track.playCount} reproducciones</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Carpetas de biblioteca */}
      {liked.length === 0 && playlists.length === 0 ? (
        <div className="flex flex-col items-center justify-center px-8 mt-20 text-center">
          <Icon name="library_music" className="text-6xl text-[#24344f] mb-4" />
          <h3 className="text-xl font-bold text-gray-300 mb-2">¡Empieza a Explorar!</h3>
          <p className="text-gray-500 text-sm mb-6">Busca tus canciones y dales "Me Gusta" para verlas aquí.</p>
          <button onClick={() => navigate('/search')}
            className="btn-base btn-primary px-6 py-2.5 rounded-full flex items-center space-x-2">
            <Icon name="search" />
            <span>Buscar Música</span>
          </button>
        </div>
      ) : (
        <div className="mt-8 px-4 pb-4">
          <h2 className="text-lg font-bold mb-3">Mis carpetas</h2>
          <div className="space-y-2 list-end-safe">
            <button
              onClick={() => navigate('/library', { state: { openLikedCollection: true } })}
              className="w-full flex items-center space-x-3 p-2 rounded-xl hover:bg-[#1f1f1f] cursor-pointer"
            >
              <div className="w-12 h-12 bg-[#1f2937] rounded flex-shrink-0 flex items-center justify-center">
                <Icon name="favorite" className="text-xtreme-green text-xl" />
              </div>
              <div className="flex-1 min-w-0 text-left">
                <p className="text-sm font-bold text-white truncate">Temas que te gustan</p>
                <p className="text-xs text-gray-400">{liked.length} canciones</p>
              </div>
              <Icon name="chevron_right" className="text-gray-500" />
            </button>
            {playlists.map(pl => (
              <button
                key={pl.id}
                onClick={() => navigate('/library', { state: { openPlaylistId: pl.id } })}
                className="w-full flex items-center space-x-3 p-2 rounded-xl hover:bg-[#101a2d] cursor-pointer"
              >
                <div className="w-12 h-12 bg-[#282828] rounded flex-shrink-0 flex items-center justify-center">
                  <Icon name="queue_music" className="text-xtreme-blue text-xl" />
                </div>
                <div className="flex-1 min-w-0 text-left">
                  <p className="text-sm font-bold text-white truncate">{pl.name}</p>
                  <p className="text-xs text-gray-400">{pl.tracks.length} canciones</p>
                </div>
                <Icon name="chevron_right" className="text-gray-500" />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
