import { useEffect, useRef, useState } from 'react'
import { useLibraryStore } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'
import { getApiUrl } from '../config'
import { useNavigate } from 'react-router-dom'
import { formatTrackMeta } from '../utils/trackMeta'
import { usePlayerStore } from '../stores/playerStore'
import type { Track, TrackPromotionItem } from '../stores/libraryStore'
import { Skeleton } from '../components/Skeleton'
import PurchasePromotionSheet from '../components/PurchasePromotionSheet'
import PromotionDetailSheet from '../components/PromotionDetailSheet'
import { formatAmount, formatDateDisplay } from '../utils/promotionHelpers'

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
  const fetchDjSharedPlaylists = useLibraryStore(s => s.fetchDjSharedPlaylists)
  const buyPromotionTrack = useLibraryStore(s => s.buyPromotionTrack)
  const authUser = useAuthStore(s => s.user)
  const [promotionsSheetOpen, setPromotionsSheetOpen] = useState(false)
  const [detailPromotion, setDetailPromotion] = useState<TrackPromotionItem | null>(null)
  const [homeToast, setHomeToast] = useState('')
  const [buyingPromotionId, setBuyingPromotionId] = useState<string | null>(null)
  const [purchaseSheetPromotion, setPurchaseSheetPromotion] = useState<TrackPromotionItem | null>(null)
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
  const [topTracksLoading, setTopTracksLoading] = useState(topTracks.length === 0)
  const [promotionsLoading, setPromotionsLoading] = useState(true)
  const topTracksDaily = topTracks.filter((track) => Number(track.playCount || 0) >= 4)
  const visibleTopTracks = topTracksDaily.slice(0, visibleTopTracksCount)
  const isAdmin = authUser?.role === 'ADMINISTRADOR' || authUser?.role === 'ROOT'
  const isInstructor = authUser?.role === 'INSTRUCTOR'
  const isDj = authUser?.role === 'DJ'
  const permissions = authUser?.permissions ?? []
  // Solo quien tiene dj_master_access explícito ve el detalle completo de
  // cualquier promoción — ya no hay bypass automático por rol.
  const isMasterDj = permissions.includes('dj_master_access')
  const isMyPromotionsView = isAdmin && activePromotions.length === 0
  const promotionsView = isMyPromotionsView ? myPromotions : activePromotions

  // id usuario === djUserId de la promoción, comparado contra el objeto ya cargado
  // (su djUser.id siempre viene poblado desde el backend, sea /mine o /active).
  const isOwnPromotion = (promotion: TrackPromotionItem) =>
    String(promotion.djUser?.id || '') === String(authUser?.id || '')
  const canSeeFullDetails = (promotion: TrackPromotionItem) => isOwnPromotion(promotion) || isMasterDj

  const showHomeToast = (message: string) => {
    setHomeToast(message)
    window.setTimeout(() => setHomeToast(''), 2200)
  }

  const handleBuyPromotion = async (promotion: TrackPromotionItem) => {
    if (buyingPromotionId) return
    setBuyingPromotionId(promotion.id)
    try {
      await buyPromotionTrack(promotion.id)
      showHomeToast('Compra enviada, espera la aprobación del DJ')
      await fetchActivePromotions()
    } catch (e: any) {
      showHomeToast(e?.message || 'No se pudo comprar la pista')
    } finally {
      setBuyingPromotionId(null)
    }
  }

  const openPromotionDetail = (promotion: TrackPromotionItem | null) => {
    if (!promotion) return
    setPromotionsSheetOpen(false)
    setDetailPromotion(promotion)
  }

  // Buy/status action for a promotion row. Only el instructor y, si tiene el
  // permiso gen_promotion_purchase, el DJ pueden comprar (a otro DJ, nunca a
  // sí mismos) — admin/root solo ven/gestionan, no compran.
  const renderPurchaseAction = (promotion: TrackPromotionItem) => {
    if (!isInstructor && !isDj) return null
    if (!permissions.includes('gen_promotion_purchase')) return null
    if (isMyPromotionsView) return null
    if (isDj && isOwnPromotion(promotion)) return null
    const status = promotion.purchase?.status
    if (status === 'RELEASED') {
      return (
        <span className="text-xs font-bold text-xtreme-green flex items-center gap-1">
          <Icon name="check_circle" className="text-[14px]" />
          Disponible en Pistas de DJ
        </span>
      )
    }
    if (status === 'PENDING') {
      return (
        <span className="text-xs font-bold text-yellow-400 flex items-center gap-1">
          <Icon name="hourglass_top" className="text-[14px]" />
          Pendiente de aprobación
        </span>
      )
    }
    return (
      <button
        onClick={(e) => {
          e.stopPropagation()
          if (Number(promotion.priceNow || 0) > 0) {
            setDetailPromotion(null)
            setPurchaseSheetPromotion(promotion)
          } else {
            void handleBuyPromotion(promotion)
          }
        }}
        disabled={buyingPromotionId === promotion.id}
        className="btn-base btn-primary px-3 py-1.5 rounded-lg text-xs font-bold disabled:opacity-60"
      >
        {buyingPromotionId === promotion.id ? 'Enviando...' : `Comprar · $${formatAmount(promotion.priceNow)}`}
      </button>
    )
  }

  // ─── Bottom-sheet swipe-down to close (shared by both promo modals) ──
  const [sheetSwipeY, setSheetSwipeY] = useState(0)
  const [sheetDragging, setSheetDragging] = useState(false)
  const sheetSwipeStart = useRef<{ y: number; at: number } | null>(null)
  const onSheetTouchStart = (e: React.TouchEvent) => {
    const touch = e.touches[0]
    if (!touch) return
    sheetSwipeStart.current = { y: touch.clientY, at: Date.now() }
    setSheetDragging(true)
  }
  const onSheetTouchMove = (e: React.TouchEvent) => {
    const start = sheetSwipeStart.current
    if (!start) return
    const el = e.currentTarget as HTMLDivElement
    const deltaY = (e.touches[0]?.clientY ?? start.y) - start.y
    // Only drag the sheet when its content is scrolled to the top and the user
    // pulls downward; otherwise let the inner list scroll normally.
    if (deltaY <= 0 || el.scrollTop > 0) {
      if (sheetSwipeY !== 0) setSheetSwipeY(0)
      return
    }
    setSheetSwipeY(Math.min(deltaY, 260))
  }
  const endSheetSwipe = (close: () => void) => {
    const start = sheetSwipeStart.current
    const offset = sheetSwipeY
    setSheetDragging(false)
    setSheetSwipeY(0)
    sheetSwipeStart.current = null
    if (!start) return
    const elapsed = Math.max(1, Date.now() - start.at)
    if (offset > 96 || offset / elapsed > 0.75) close()
  }
  const sheetSwipeStyle = {
    transform: `translateY(${sheetSwipeY}px)`,
    transition: sheetDragging ? 'none' : 'transform 180ms ease-out',
    willChange: 'transform',
  } as const
  const hasMiniPlayer = !!currentTrack
  const listSheetRef = useRef<HTMLDivElement | null>(null)

  // Close the promotions list on any tap/click outside its panel — including the
  // bottom nav / drawer (which sits above the sheet and isn't covered by it).
  useEffect(() => {
    if (!promotionsSheetOpen) return
    const onOutside = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null
      if (target && listSheetRef.current?.contains(target)) return
      setPromotionsSheetOpen(false)
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('touchstart', onOutside, { passive: true })
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('touchstart', onOutside)
    }
  }, [promotionsSheetOpen])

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
      if (Array.isArray(parsed)) {
        setTopTracks(parsed)
        setTopTracksLoading(false)
      }
    } catch { }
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
          } catch { }
        } catch {
          // keep cached snapshot when offline/network fails
        } finally {
          if (!cancelled) setTopTracksLoading(false)
        }
      })()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [getHeaders])

  useEffect(() => {
    void fetchActivePromotions().finally(() => setPromotionsLoading(false))
  }, [fetchActivePromotions])

  useEffect(() => {
    if (!isAdmin) return
    void fetchMyPromotions()
  }, [isAdmin, fetchMyPromotions])

  useEffect(() => {
    if (!promotionsSheetOpen) return
    void fetchActivePromotions()
  }, [promotionsSheetOpen, fetchActivePromotions])

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="px-4 pt-5">
        <h1 className="text-[26px] leading-none font-black">Inicio</h1>
      </div>

      <div className="px-4 mt-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-lg font-bold">{isMyPromotionsView ? 'Mis promociones' : 'Promociones activas'}</h2>
          {promotionsView.length > 0 && (
            <button
              onClick={() => {
                void fetchActivePromotions()
                if (isAdmin) void fetchMyPromotions()
                setPromotionsSheetOpen(true)
              }}
              className="text-xs font-bold theme-soft rounded-full px-3 py-1.5 shrink-0"
            >
              Ver todas
            </button>
          )}
        </div>
        {promotionsLoading && promotionsView.length === 0 ? (
          <div className="flex gap-3 overflow-x-hidden">
            {[0, 1].map((i) => (
              <div key={i} className="w-[150px] shrink-0">
                <Skeleton className="w-full aspect-square rounded-2xl" />
                <Skeleton className="h-3 w-[90%] mt-2" />
                <Skeleton className="h-3 w-[60%] mt-1.5" />
              </div>
            ))}
          </div>
        ) : promotionsView.length === 0 ? (
          <p className="text-sm text-gray-500">No hay promociones activas por ahora.</p>
        ) : (
          <div className="flex gap-3 overflow-x-auto no-scrollbar pb-1">
            {promotionsView.map((promotion) => {
              const trackCount = promotion.tracks?.length || 1
              return (
                <button
                  key={promotion.id}
                  onClick={() => openPromotionDetail(promotion)}
                  className="w-[150px] shrink-0 text-left"
                >
                  <div className="w-full aspect-square rounded-2xl overflow-hidden bg-[#1f2937] flex items-center justify-center">
                    {promotion.coverUrl ? (
                      <img src={promotion.coverUrl} alt={promotion.title} className="w-full h-full object-cover" />
                    ) : (
                      <Icon name="album" className="text-3xl text-gray-600" />
                    )}
                  </div>
                  <p className="text-sm font-bold mt-2 truncate">{promotion.title}</p>
                  <p className="text-xs theme-text-secondary truncate">
                    {promotion.djUser.name} {promotion.djUser.lastName} · {trackCount} {trackCount === 1 ? 'pista' : 'pistas'}
                  </p>
                  <p className="text-sm font-bold text-xtreme-green mt-0.5">
                    ${formatAmount(promotion.priceNow)}
                    {promotion.currencies.length > 0 && (
                      <span className="text-xs theme-text-secondary font-normal">
                        {' '}· {promotion.currencies.map((c) => c.currency.iso4217).join(', ')}
                      </span>
                    )}
                  </p>
                </button>
              )
            })}
          </div>
        )}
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
        {topTracksLoading && topTracksDaily.length === 0 ? (
          <div className="grid grid-cols-2 gap-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-[82px]" />
            ))}
          </div>
        ) : topTracksDaily.length === 0 ? (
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
          <h2 className="text-lg font-bold mb-3">Mi Biblioteca</h2>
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
        <div className="fixed inset-0 z-[41] flex flex-col justify-end pointer-events-none">
          <div
            ref={listSheetRef}
            className={`relative pointer-events-auto liquid-glass-strong rounded-t-2xl px-4 pt-2 max-h-[calc(100dvh-140px)] overflow-y-auto no-scrollbar overscroll-contain promotion-sheet-in ${hasMiniPlayer ? 'pb-[calc(max(env(safe-area-inset-bottom),110px)+34px)]' : 'pb-[calc(max(env(safe-area-inset-bottom),60px)+14px)]'}`}
            style={{ ...sheetSwipeStyle, marginBottom: 'max(env(safe-area-inset-bottom), 0px)' }}
            onTouchStart={onSheetTouchStart}
            onTouchMove={onSheetTouchMove}
            onTouchEnd={() => endSheetSwipe(() => setPromotionsSheetOpen(false))}
            onTouchCancel={() => endSheetSwipe(() => setPromotionsSheetOpen(false))}
          >
            <div className="mx-auto mb-2 h-1.5 w-10 rounded-full bg-white/25" />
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
                          Desde {formatDateDisplay(promotion.releaseDate)}
                        </p>
                      </div>
                    </div>
                    <div className="mt-3 flex items-center gap-2">
                      <button
                        onClick={() => openPromotionDetail(promotion)}
                        className="btn-base btn-secondary px-3 py-1.5 rounded-lg text-xs font-bold"
                      >
                        Ver
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Detalle de promoción — pantalla completa, independiente de la lista */}
      {detailPromotion && (
        <PromotionDetailSheet
          promotion={detailPromotion}
          hasMiniPlayer={hasMiniPlayer}
          onClose={() => setDetailPromotion(null)}
          renderPurchaseAction={renderPurchaseAction}
          showPurchaseBlock={!isMyPromotionsView}
          onToast={showHomeToast}
          extraInfo={
            // Datos completos: solo si es mi promoción o tengo permiso master.
            // Promoción de otro DJ sin master → únicamente lo básico y las pistas.
            canSeeFullDetails(detailPromotion) ? (
              <div className="mt-3 rounded-xl theme-surface border border-white/10 p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-400">Precio</span>
                  <span className="text-sm font-semibold text-xtreme-green">
                    ${formatAmount(detailPromotion.priceNow)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-400">Fecha de finalización</span>
                  <span className="text-sm font-semibold">
                    {detailPromotion.endDate ? formatDateDisplay(detailPromotion.endDate) : 'Sin fecha'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-400">Propagada</span>
                  <span className={`text-sm font-semibold ${detailPromotion.propagate ? 'text-xtreme-green' : 'text-amber-300'}`}>
                    {detailPromotion.propagate ? 'Sí' : 'No'}
                  </span>
                </div>
              </div>
            ) : null
          }
        />
      )}

      {homeToast && (
        <div className="fixed bottom-36 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[230] fade-in-up">
          {homeToast}
        </div>
      )}

      {purchaseSheetPromotion && (
        <PurchasePromotionSheet
          promotion={purchaseSheetPromotion}
          hasMiniPlayer={hasMiniPlayer}
          onClose={() => setPurchaseSheetPromotion(null)}
          onPurchased={() => {
            showHomeToast('Compra enviada, espera la aprobación del DJ')
            void fetchActivePromotions()
          }}
          onToast={showHomeToast}
        />
      )}
    </div>
  )
}
