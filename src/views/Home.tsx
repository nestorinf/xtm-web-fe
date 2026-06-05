import { useEffect, useState } from 'react'
import { useLibraryStore } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'
import { getApiUrl } from '../config'
import { useNavigate } from 'react-router-dom'
import { formatTrackMeta } from '../utils/trackMeta'
import { usePlayerStore } from '../stores/playerStore'
import type { Track } from '../stores/libraryStore'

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
  const play = usePlayerStore(s => s.play)
  const currentTrack = usePlayerStore(s => s.currentTrack)
  const isPlaying = usePlayerStore(s => s.isPlaying)
  const togglePlay = usePlayerStore(s => s.togglePlay)
  const activePromotions = useLibraryStore(s => s.activePromotions)
  const myPromotions = useLibraryStore(s => s.myPromotions)
  const fetchActivePromotions = useLibraryStore(s => s.fetchActivePromotions)
  const fetchMyPromotions = useLibraryStore(s => s.fetchMyPromotions)
  const buyPromotionTrack = useLibraryStore(s => s.buyPromotionTrack)
  const fetchDjSharedPlaylists = useLibraryStore(s => s.fetchDjSharedPlaylists)
  const authUser = useAuthStore(s => s.user)
  const [activePromotionIndex, setActivePromotionIndex] = useState(0)
  const [promotionsSheetOpen, setPromotionsSheetOpen] = useState(false)
  const [buyingPromotionId, setBuyingPromotionId] = useState<string | null>(null)
  const [homeToast, setHomeToast] = useState('')
  const [topTracks, setTopTracks] = useState<Array<{
    trackId: string
    title: string
    channel: string
    thumbnail?: string
    url?: string
    durationRaw?: string
    bpm?: number
    playCount: number
  }>>([])
  const [visibleTopTracksCount, setVisibleTopTracksCount] = useState(4)
  const topTracksDaily = topTracks.filter((track) => Number(track.playCount || 0) >= 4)
  const visibleTopTracks = topTracksDaily.slice(0, visibleTopTracksCount)
  const isAdmin = authUser?.role === 'ADMINISTRADOR' || authUser?.role === 'ROOT'
  const promotionsView = (isAdmin && activePromotions.length === 0) ? myPromotions : activePromotions
  const activePromotion = promotionsView.length
    ? promotionsView[activePromotionIndex % promotionsView.length]
    : null
  const canBuyPromotions = authUser?.role === 'INSTRUCTOR'

  const showHomeToast = (message: string) => {
    setHomeToast(message)
    window.setTimeout(() => setHomeToast(''), 2200)
  }

  const toPlayableTopTrack = (track: {
    trackId: string
    title: string
    channel: string
    thumbnail?: string
    url?: string
    durationRaw?: string
    bpm?: number
  }): Track => ({
    trackId: track.trackId,
    id: track.trackId,
    title: track.title,
    channel: track.channel || '',
    thumbnail: track.thumbnail || '',
    url: track.url || '',
    durationRaw: track.durationRaw || '',
    bpm: track.bpm,
  })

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
        setVisibleTopTracksCount(4)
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

  useEffect(() => {
    void fetchActivePromotions()
  }, [fetchActivePromotions])

  useEffect(() => {
    if (!isAdmin) return
    void fetchMyPromotions()
  }, [isAdmin, fetchMyPromotions])

  useEffect(() => {
    if (promotionsView.length <= 1) return
    const timer = window.setInterval(() => {
      setActivePromotionIndex((prev) => (prev + 1) % promotionsView.length)
    }, 4300)
    return () => window.clearInterval(timer)
  }, [promotionsView.length])

  useEffect(() => {
    if (!promotionsSheetOpen) return
    void fetchActivePromotions()
  }, [promotionsSheetOpen, fetchActivePromotions])

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="px-4 pt-5">
        <div className="rounded-[28px] p-4 theme-hero relative overflow-hidden">
          {activePromotion?.coverUrl && (
            <>
              <img
                key={activePromotion.id}
                src={activePromotion.coverUrl}
                alt={activePromotion.title}
                className="absolute inset-0 w-full h-full object-contain opacity-60 promo-slide-in"
              />
              <div className="absolute inset-0 bg-gradient-to-b from-black/15 via-black/35 to-black/55" />
            </>
          )}
          <div className="relative z-[1]">
            <p className="text-[11px] tracking-[0.2em] uppercase theme-text-muted mb-2">Playing now</p>
            <h1 className="text-[30px] leading-none font-black">Inicio</h1>
            <p className="text-sm theme-text-secondary mt-2">
              {activePromotion
                ? `${activePromotion.djUser.name} ${activePromotion.djUser.lastName}${activePromotion.djUser.username ? ` · @${activePromotion.djUser.username}` : ''}`
                : 'Tu música, en cualquier momento.'}
            </p>
            {activePromotion && (
              <p className="text-xs text-white/85 mt-1 font-semibold truncate">
                {activePromotion.title}
              </p>
            )}
            <div className="mt-4 flex items-center gap-3">
              {activePromotion ? (
                <>
                  <button
                    onClick={() => {
                      void fetchActivePromotions()
                      if (isAdmin) void fetchMyPromotions()
                      setPromotionsSheetOpen(true)
                    }}
                    className="h-10 px-4 rounded-full bg-xtreme-green text-black text-sm font-bold shadow-[0_8px_20px_rgba(0,0,0,0.35)]"
                  >
                    Ver promociones
                  </button>
                  {promotionsView.length > 1 && (
                    <div className="flex items-center gap-1.5">
                      {promotionsView.map((promo, index) => (
                        <button
                          key={promo.id}
                          onClick={() => setActivePromotionIndex(index)}
                          className={`w-2.5 h-2.5 rounded-full transition-all ${index === activePromotionIndex ? 'bg-xtreme-green scale-110' : 'bg-white/50'}`}
                          aria-label={`Promoción ${index + 1}`}
                        />
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <>
                  <button className="w-11 h-11 rounded-full bg-[#0f1728] text-xtreme-green flex items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.06),8px_8px_18px_rgba(0,0,0,0.35),-6px_-6px_14px_rgba(32,46,78,0.22)]">
                    <Icon name="favorite" className="text-[18px]" />
                  </button>
                  <button className="w-11 h-11 rounded-full bg-[#0f1728] text-xtreme-blue flex items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.06),8px_8px_18px_rgba(0,0,0,0.35),-6px_-6px_14px_rgba(32,46,78,0.22)]">
                    <Icon name="library_music" className="text-[18px]" />
                  </button>
                </>
              )}
            </div>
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
        <h2 className="text-lg font-bold mb-3">Las mas escuchadas</h2>
        {topTracksDaily.length === 0 ? (
          <p className="text-sm text-gray-500">Aún no hay canciones con 4+ reproducciones.</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 max-h-[320px] overflow-y-auto no-scrollbar list-end-safe">
              {visibleTopTracks.map((track, index) => {
                const song = toPlayableTopTrack(track)
                const queue = topTracksDaily.map(toPlayableTopTrack)
                const isActive = currentTrack?.id === song.id
                const isLongTitle = (track.title || '').length > 22
                return (
                  <div
                    key={`${track.trackId}:${index}`}
                    className={`marquee-row h-[82px] p-2 rounded-xl border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.05),6px_6px_14px_rgba(0,0,0,0.28),-4px_-4px_10px_rgba(31,46,77,0.15)] ${isActive ? 'bg-[#13223e]' : 'bg-[#0f1728]'}`}
                  >
                    <div className="h-full grid grid-cols-[40px_minmax(0,1fr)_36px] items-center gap-2">
                    {track.thumbnail ? (
                        <img src={track.thumbnail} alt={track.title} className="w-10 h-10 rounded-lg object-cover flex-shrink-0" />
                    ) : (
                        <div className="w-10 h-10 rounded-lg bg-[#1f2937] flex items-center justify-center flex-shrink-0">
                          <Icon name="music_note" className="text-xtreme-green text-sm" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                        <p className="marquee-title text-xs font-bold text-white">
                          <span className={`marquee-title-track ${isLongTitle ? 'marquee-auto' : ''}`}>
                            <span>{track.title}</span>
                            {isLongTitle && <span aria-hidden="true">{track.title}</span>}
                          </span>
                        </p>
                        <p className="text-[10px] text-gray-400 truncate">{track.channel || 'Sin canal'}{formatTrackMeta(track as any) ? ` · ${formatTrackMeta(track as any)}` : ''}</p>
                    </div>
                    <button
                      onClick={() => {
                        if (!song.url) return
                        if (isActive) {
                          togglePlay()
                          return
                        }
                        play(song, queue)
                      }}
                      disabled={!song.url}
                      className="w-9 h-9 rounded-full player-control flex items-center justify-center transition-transform active:scale-95 disabled:opacity-45 disabled:cursor-not-allowed"
                      title={!song.url ? 'Sin fuente de audio' : 'Reproducir'}
                    >
                      <Icon name={isActive && isPlaying ? 'pause' : 'play_arrow'} className="text-[22px]" />
                    </button>
                    </div>
                  </div>
                )
              })}
            </div>
            {(visibleTopTracksCount < topTracksDaily.length || visibleTopTracksCount > 4) && (
              <div className="mt-3 flex justify-center">
                <div className="flex items-center gap-2">
                  {visibleTopTracksCount < topTracksDaily.length && (
                    <button
                      onClick={() => setVisibleTopTracksCount((prev) => Math.min(prev + 4, topTracksDaily.length))}
                      className="text-xs font-bold theme-text-secondary theme-pressable px-3 py-1.5 rounded-lg"
                    >
                      Ver mas
                    </button>
                  )}
                  {visibleTopTracksCount > 4 && (
                    <button
                      onClick={() => setVisibleTopTracksCount(4)}
                      className="text-xs font-bold theme-text-secondary theme-pressable px-3 py-1.5 rounded-lg"
                    >
                      Ver menos
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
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

      {promotionsSheetOpen && (
        <div className="fixed inset-0 z-[220] flex flex-col">
          <div className="absolute inset-0 bg-black/55" onClick={() => setPromotionsSheetOpen(false)} />
          <div className="relative mt-[56px] liquid-glass-strong border-b border-white/10 rounded-b-2xl px-4 py-4 max-h-[72dvh] overflow-y-auto no-scrollbar top-sheet-in">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-black text-lg">Promociones disponibles</h3>
              <button
                className="w-9 h-9 rounded-full theme-soft flex items-center justify-center"
                onClick={() => setPromotionsSheetOpen(false)}
              >
                <Icon name="close" className="text-[18px]" />
              </button>
            </div>
            {promotionsView.length === 0 ? (
              <p className="text-sm text-gray-400">No hay promociones activas ahora.</p>
            ) : (
              <div className="space-y-2 list-end-safe">
                {promotionsView.map((promotion) => (
                  <div key={promotion.id} className="rounded-xl theme-surface border border-white/10 p-3">
                    <div className="flex items-center gap-3">
                      {promotion.coverUrl ? (
                        <img src={promotion.coverUrl} alt={promotion.title} className="w-12 h-12 rounded-lg object-cover shrink-0" />
                      ) : (
                        <div className="w-12 h-12 rounded-lg theme-soft flex items-center justify-center shrink-0">
                          <Icon name="campaign" className="text-xtreme-green" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold truncate">{promotion.title}</p>
                        <p className="text-xs text-gray-400 truncate">
                          {promotion.djUser.name} {promotion.djUser.lastName}
                        </p>
                        <p className="text-[11px] text-gray-500 truncate">
                          Desde {new Date(promotion.releaseDate).toLocaleDateString()} · ${Number(promotion.priceNow || 0).toFixed(2)}
                        </p>
                      </div>
                    </div>
                    <div className="mt-3 flex items-center gap-2">
                      <button
                        onClick={() => {
                          setPromotionsSheetOpen(false)
                          navigate('/', { state: { openPromotionId: promotion.id } })
                        }}
                        className="btn-base btn-primary px-3 py-1.5 rounded-lg text-xs font-bold"
                      >
                        Ver
                      </button>
                      {canBuyPromotions && (
                        <button
                          onClick={async () => {
                            if (promotion.purchase?.status === 'PENDING') return
                            if (promotion.purchase?.status === 'RELEASED') {
                              showHomeToast('Ya tienes esta pista disponible')
                              return
                            }
                            try {
                              setBuyingPromotionId(promotion.id)
                              await buyPromotionTrack(promotion.id)
                              await Promise.all([fetchActivePromotions(), fetchDjSharedPlaylists()])
                              showHomeToast('Solicitud enviada al DJ')
                            } catch (error: any) {
                              showHomeToast(error?.message || 'No se pudo comprar la promoción')
                            } finally {
                              setBuyingPromotionId(null)
                            }
                          }}
                          disabled={buyingPromotionId === promotion.id || promotion.purchase?.status === 'PENDING'}
                          className="px-3 py-1.5 rounded-lg bg-white/10 text-white text-xs font-bold disabled:opacity-60"
                        >
                          {buyingPromotionId === promotion.id
                            ? 'Enviando...'
                            : promotion.purchase?.status === 'PENDING'
                              ? 'Pendiente'
                              : promotion.purchase?.status === 'RELEASED'
                                ? 'Disponible'
                                : 'Comprar'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {homeToast && (
        <div className="fixed bottom-28 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[230] fade-in-up">
          {homeToast}
        </div>
      )}
    </div>
  )
}
