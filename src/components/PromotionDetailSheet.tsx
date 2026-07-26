import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLibraryStore, type Track, type TrackPromotionItem, type TrackPromotionTrackRef, type PromotionCurrencyOption } from '../stores/libraryStore'
import { usePlayerStore } from '../stores/playerStore'
import { useAuthStore } from '../stores/authStore'
import { formatAmount, formatDateDisplay } from '../utils/promotionHelpers'
import { downloadTrackOffline } from '../utils/download'
import { isTrackCached } from '../audioCache'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const CROSSFADE_OPTIONS = [0, 3, 5, 8, 10, 15, 20, 30]

// Menú de "..." local a este sheet — misma mecánica que ActionsDropdown de
// Library.tsx (portal + posicionamiento contra el botón), sin depender de él
// porque no está exportado desde esa vista.
function ActionsMenu({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: React.ReactNode }) {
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
      const spaceBelow = window.innerHeight - rect.bottom
      const spaceAbove = rect.top
      const openUp = spaceBelow < 220 && spaceAbove > spaceBelow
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
        className="w-9 h-9 rounded-full theme-soft theme-pressable theme-text-primary flex items-center justify-center border border-white/10 shrink-0"
        title="Más acciones"
      >
        <Icon name="more_vert" className="text-[18px]" />
      </button>
      {open && menuPos && createPortal(
        <div
          className="fixed z-[241] min-w-[196px] max-w-[220px] max-h-[44vh] overflow-y-auto no-scrollbar rounded-2xl theme-modal-panel p-1.5"
          style={{ top: menuPos.top, left: menuPos.left, transform: menuPos.openUp ? 'translateY(-100%)' : 'none' }}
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

// Monto real a pagar en esta moneda: si tiene una tasa activa (ej. VES, que
// fluctúa), el precio configurado para el tipo de promoción se multiplica por
// esa tasa; sin tasa (ej. USD, moneda base) se muestra el precio configurado tal cual.
export const resolveCurrencyAmount = (c: PromotionCurrencyOption) =>
  c.activeBillingRate ? c.amount * c.activeBillingRate.average : c.amount

type Props = {
  promotion: TrackPromotionItem
  hasMiniPlayer?: boolean
  onClose: () => void
  renderPurchaseAction: (promotion: TrackPromotionItem) => React.ReactNode
  // Bloque extra (precio/fecha finalización/propagada) solo para quien administra
  // la promoción (dueño o master DJ) — Home.tsx lo usa, DjProfile.tsx no.
  extraInfo?: React.ReactNode
  // Home.tsx lo oculta cuando el viewer está gestionando sus propias promociones
  // (isMyPromotionsView) en vez de comprando una ajena.
  showPurchaseBlock?: boolean
  onToast?: (message: string) => void
  // Promociones "hermanas" (p.ej. todas las Compradas de este DJ) para que
  // adelantar/retroceder en el reproductor recorra todas las pistas liberadas,
  // no solo la(s) de esta promoción. Si no se pasa, la cola queda limitada a
  // esta promoción (comportamiento de Home.tsx, sin lista de compradas).
  queuePromotions?: TrackPromotionItem[]
}

export default function PromotionDetailSheet({
  promotion,
  hasMiniPlayer = false,
  onClose,
  renderPurchaseAction,
  extraInfo,
  showPurchaseBlock = true,
  onToast,
  queuePromotions,
}: Props) {
  const tracks = promotion.tracks?.length ? promotion.tracks : promotion.track ? [promotion.track] : []
  const [showPayment, setShowPayment] = useState(false)

  // Reproducción solo se habilita para una compra ya liberada — la pista todavía
  // no está disponible mientras la compra está pendiente/rechazada.
  const isPlayable = promotion.purchase?.status === 'RELEASED'

  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const play = usePlayerStore((s) => s.play)
  const playContinuous = usePlayerStore((s) => s.playContinuous)
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const applyCrossfadeScope = usePlayerStore((s) => s.applyCrossfadeScope)
  const getCrossfadeSecForScope = usePlayerStore((s) => s.getCrossfadeSecForScope)
  const setCrossfadeSecForScope = usePlayerStore((s) => s.setCrossfadeSecForScope)
  // Suscripción necesaria para que el sheet se vuelva a renderizar (y relea el
  // scope) cuando cambia el crossfade — setCrossfadeSecForScope actualiza este campo.
  usePlayerStore((s) => s.crossfadeSec)

  const isLiked = useLibraryStore((s) => s.isLiked)
  const toggleLike = useLibraryStore((s) => s.toggleLike)
  const playlists = useLibraryStore((s) => s.playlists)
  const addToPlaylist = useLibraryStore((s) => s.addToPlaylist)

  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canLike = hasPermission('gen_track_like')
  const canAddToPlaylist = hasPermission('gen_playlist_edit')

  const [openActionsMenuId, setOpenActionsMenuId] = useState<string | null>(null)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [failedIds, setFailedIds] = useState<Record<string, boolean>>({})
  const [cachedIds, setCachedIds] = useState<Record<string, boolean>>({})
  const [crossfadeOpen, setCrossfadeOpen] = useState(false)
  const [playlistPickerTrack, setPlaylistPickerTrack] = useState<Track | null>(null)

  const toPlayableTrack = (p: TrackPromotionItem, t: TrackPromotionTrackRef): Track => ({
    id: t.id,
    title: t.title,
    channel: `${p.djUser.name} ${p.djUser.lastName}`.trim(),
    thumbnail: t.thumbnail || p.coverUrl || '',
    url: t.previewUrl || '',
    durationRaw: t.durationRaw,
  })
  const playableTracks = tracks.map((t) => toPlayableTrack(promotion, t))

  // Cola completa para adelantar/retroceder: si hay promociones hermanas
  // (Compradas del mismo DJ), incluye las pistas de todas las liberadas en
  // el orden en que aparecen; si no, la cola queda limitada a esta promoción.
  const siblingPromotions = queuePromotions?.length ? queuePromotions : [promotion]
  const queueTracks: Track[] = siblingPromotions
    .filter((p) => p.purchase?.status === 'RELEASED')
    .flatMap((p) => {
      const pTracks = p.tracks?.length ? p.tracks : p.track ? [p.track] : []
      return pTracks.map((t) => toPlayableTrack(p, t))
    })

  useEffect(() => {
    if (!isPlayable || !playableTracks.length) return
    let cancelled = false
      ; (async () => {
        const updates: Record<string, boolean> = {}
        for (const t of playableTracks) {
          // eslint-disable-next-line no-await-in-loop
          updates[t.id] = await isTrackCached(t)
        }
        if (!cancelled) setCachedIds(updates)
      })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlayable, promotion.id])

  const crossfadeScopeKey = `promo:${promotion.id}`
  const crossfadeSecForPromo = getCrossfadeSecForScope(crossfadeScopeKey)

  const playTrack = (track: Track, queue: Track[]) => {
    applyCrossfadeScope(crossfadeScopeKey)
    const scopedSec = getCrossfadeSecForScope(crossfadeScopeKey)
    if (scopedSec > 0) {
      playContinuous(track, queue, scopedSec)
      return
    }
    play(track, queue)
  }

  const selectCrossfade = (seconds: number) => {
    setCrossfadeSecForScope(crossfadeScopeKey, seconds)
    setCrossfadeOpen(false)
    onToast?.(seconds > 0 ? `Crossfade: ${seconds}s` : 'Crossfade desactivado')
  }

  const ensureTrackCached = async (track: Track) => {
    if (cachedIds[track.id]) {
      onToast?.('Ya esta disponible offline')
      return
    }
    setDownloadingId(track.id)
    try {
      await downloadTrackOffline(track)
      const ok = await isTrackCached(track)
      if (!ok) throw new Error('Cache validation failed')
      setCachedIds((prev) => ({ ...prev, [track.id]: true }))
      setFailedIds((prev) => ({ ...prev, [track.id]: false }))
      onToast?.('Disponible offline')
    } catch {
      setFailedIds((prev) => ({ ...prev, [track.id]: true }))
      onToast?.('No se pudo descargar')
    } finally {
      setDownloadingId(null)
    }
  }

  return createPortal(
    <div
      className="fixed inset-x-0 top-[56px] z-[55] theme-app-bg overflow-y-auto no-scrollbar overscroll-contain"
      style={{
        bottom: hasMiniPlayer
          ? 'calc(max(env(safe-area-inset-bottom),110px) + 34px)'
          : 'calc(max(env(safe-area-inset-bottom),60px) + 14px)',
      }}
    >
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
        <button onClick={onClose} className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0" aria-label="Volver">
          <Icon name="arrow_back" />
        </button>
        <h1 className="text-lg font-bold truncate flex-1">{promotion.title}</h1>
      </div>

      <div className="px-4 pt-4">
        {promotion.coverUrl ? (
          <img
            src={promotion.coverUrl}
            alt={promotion.title}
            className="w-full max-h-[42dvh] object-contain rounded-xl bg-black/20"
          />
        ) : (
          <div className="w-full h-40 rounded-xl theme-soft flex items-center justify-center">
            <Icon name="campaign" className="text-xtreme-green text-3xl" />
          </div>
        )}

        <div className="mt-3 space-y-1">
          <p className="text-sm theme-text-secondary">
            {promotion.djUser.name} {promotion.djUser.lastName}
            {promotion.djUser.username ? ` · @${promotion.djUser.username}` : ''}
          </p>
          <p className="text-xs text-gray-400">
            Desde {formatDateDisplay(promotion.releaseDate)}
          </p>
        </div>

        {extraInfo}

        {showPurchaseBlock && (
          <div className="mt-3 rounded-xl theme-surface border border-white/10 p-3 space-y-1.5">
            {promotion.promotionType && (
              <div className="flex items-center justify-between">
                <span className="text-xs text-gray-400">Tipo de promoción</span>
                <span className="text-sm font-semibold">{promotion.promotionType.name}</span>
              </div>
            )}
            {promotion.currencies.length > 0 && (
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs text-gray-400 shrink-0 pt-0.5">Monedas aceptadas</span>
                <div className="flex flex-col items-end gap-1">
                  <span className="flex flex-wrap justify-end gap-1">
                    {promotion.currencies.map((c) => (
                      <span key={c.currency.id} className="px-1.5 py-0.5 rounded text-[11px] font-bold bg-xtreme-green/15 text-xtreme-green">
                        {c.currency.iso4217} {formatAmount(resolveCurrencyAmount(c))}
                      </span>
                    ))}
                  </span>
                  <span className="flex flex-wrap justify-end gap-x-2 gap-y-0.5">
                    {promotion.currencies.map((c) => (
                      <span key={c.currency.id} className="text-[10px] text-gray-500">
                        Monto Ref: {c.currency.iso4217} - {formatAmount(c.amount)}
                      </span>
                    ))}
                  </span>
                </div>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-xs text-gray-400">Fecha de lanzamiento</span>
              <span className="text-sm font-semibold">
                {formatDateDisplay(promotion.releaseDate)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs text-gray-400">Fecha de finalización</span>
              <span className="text-sm font-semibold">
                {promotion.endDate ? formatDateDisplay(promotion.endDate) : 'Sin fecha'}
              </span>
            </div>
            <div className="pt-1.5">{renderPurchaseAction(promotion)}</div>
          </div>
        )}

        {/* Datos de cómo se pagó — solo si ya compraste esta promoción y quedó
            registrado un pago (PurchasePromotionSheet). Colapsado por defecto,
            igual que en el Centro de Promociones del lado del DJ/master. */}
        {promotion.purchase?.payment && (
          <div className="mt-3">
            <button
              type="button"
              onClick={() => setShowPayment((v) => !v)}
              className="text-xs font-semibold text-xtreme-blue flex items-center gap-1.5"
            >
              <Icon name={showPayment ? 'expand_less' : 'payments'} className="text-[15px]" />
              {showPayment ? 'Ocultar datos de pago' : 'Ver datos de pago'}
            </button>
            {showPayment && (
              <div className="mt-2 rounded-xl theme-surface border border-white/10 p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-400">Monto pagado</span>
                  <span className="text-sm font-semibold text-xtreme-green">
                    {promotion.purchase.payment.bankAccount?.currency?.iso4217 || '$'} {formatAmount(promotion.purchase.payment.amount)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-gray-400">Banco</span>
                  <span className="text-sm font-semibold text-right truncate max-w-[60%]">
                    {promotion.purchase.payment.bankAccount?.bankName || promotion.purchase.payment.payerBank || '—'}
                  </span>
                </div>
                {promotion.purchase.payment.payerBank && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-gray-400">Banco emisor</span>
                    <span className="text-sm font-semibold text-right truncate max-w-[60%]">{promotion.purchase.payment.payerBank}</span>
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-400">Referencia</span>
                  <span className="text-sm font-semibold">{promotion.purchase.payment.referenceNo}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-400">Fecha de pago</span>
                  <span className="text-sm font-semibold">{formatDateDisplay(promotion.purchase.payment.paymentDate)}</span>
                </div>
              </div>
            )}
          </div>
        )}

        {tracks.length > 0 && (
          <div className="mt-4 pb-4">
            {isPlayable && playableTracks.length > 0 && (
              <div className="flex items-center gap-2 mb-2">
                <div className="relative">
                  <button
                    onClick={() => setCrossfadeOpen((v) => !v)}
                    className={`relative w-11 h-11 rounded-full flex items-center justify-center shadow-[0_0_14px_rgba(158,254,60,0.24)] ${crossfadeSecForPromo > 0 ? 'bg-xtreme-blue text-white' : 'bg-xtreme-green text-black'
                      }`}
                    title={crossfadeSecForPromo > 0 ? `Crossfade ${crossfadeSecForPromo}s` : 'Seleccionar crossfade'}
                  >
                    <Icon name="compare_arrows" className="text-[20px]" />
                    {crossfadeSecForPromo > 0 && (
                      <span className="absolute -bottom-1.5 rounded-full bg-black/70 px-1.5 py-0.5 text-[9px] font-black leading-none text-white">
                        {crossfadeSecForPromo}s
                      </span>
                    )}
                  </button>
                  {crossfadeOpen && (
                    <div className="absolute left-0 top-12 z-[60] w-48 rounded-2xl theme-modal-panel p-2 shadow-[0_12px_34px_rgba(0,0,0,0.35)]">
                      <p className="px-2 py-1 text-[10px] font-black uppercase tracking-[0.18em] text-gray-400">Crossfade</p>
                      <div className="grid grid-cols-4 gap-1">
                        {CROSSFADE_OPTIONS.map((seconds) => (
                          <button
                            key={seconds}
                            onClick={() => selectCrossfade(seconds)}
                            className={`h-9 rounded-xl text-xs font-black transition-colors ${crossfadeSecForPromo === seconds ? 'bg-xtreme-green text-black' : 'theme-soft theme-pressable theme-text-primary'
                              }`}
                          >
                            {seconds === 0 ? 'Off' : `${seconds}s`}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                <button
                  onClick={() => {
                    const first = playableTracks[0]
                    currentTrack?.id === first.id ? togglePlay() : playTrack(first, queueTracks)
                  }}
                  className="w-11 h-11 rounded-full bg-xtreme-green text-black flex items-center justify-center shadow-[0_0_14px_rgba(158,254,60,0.24)]"
                  title="Reproducir todo"
                >
                  <Icon name={currentTrack?.id === playableTracks[0]?.id && isPlaying ? 'pause' : 'play_arrow'} className="text-[22px]" />
                </button>
              </div>
            )}

            <div className="space-y-2">
              {tracks.map((t, index) => {
                const playable = playableTracks[index]
                return (
                  <div key={t.id} className="flex items-center gap-3 rounded-xl theme-surface border border-white/10 p-2">
                    {t.thumbnail ? (
                      <img src={t.thumbnail} alt={t.title} className="w-10 h-10 rounded-lg object-cover shrink-0" />
                    ) : (
                      <div className="w-10 h-10 rounded-lg theme-soft flex items-center justify-center shrink-0">
                        <Icon name="music_note" className="text-xtreme-green text-[18px]" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className={`text-sm font-semibold truncate ${currentTrack?.id === t.id ? 'text-xtreme-green' : ''}`}>{t.title}</p>
                      {t.durationRaw && <p className="text-[11px] text-gray-500">{t.durationRaw}</p>}
                    </div>
                    {isPlayable && (
                      <>
                        <button
                          onClick={() => {
                            currentTrack?.id === playable.id ? togglePlay() : playTrack(playable, queueTracks)
                          }}
                          className="w-9 h-9 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center shrink-0"
                          title="Reproducir / Pausar"
                        >
                          <Icon name={currentTrack?.id === playable.id && isPlaying ? 'pause' : 'play_arrow'} className="text-[18px]" />
                        </button>
                        <ActionsMenu
                          open={openActionsMenuId === t.id}
                          onToggle={() => setOpenActionsMenuId((prev) => (prev === t.id ? null : t.id))}
                        >
                          {canLike && (
                            <button
                              onClick={(e) => {
                                e.preventDefault()
                                e.stopPropagation()
                                setOpenActionsMenuId(null)
                                void toggleLike(playable)
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name={isLiked(playable.id) ? 'favorite' : 'favorite_border'} className={isLiked(playable.id) ? 'text-xtreme-green' : 'text-gray-300'} />
                              <span>{isLiked(playable.id) ? 'Quitar de Me Gusta' : 'Guardar en Me Gusta'}</span>
                            </button>
                          )}
                          {canAddToPlaylist && (
                            <button
                              onClick={(e) => {
                                e.preventDefault()
                                e.stopPropagation()
                                setOpenActionsMenuId(null)
                                setPlaylistPickerTrack(playable)
                              }}
                              className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold theme-pressable flex items-center gap-2"
                            >
                              <Icon name="playlist_add" className="text-gray-300" />
                              <span>Agregar a Playlist</span>
                            </button>
                          )}
                        </ActionsMenu>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>

      {playlistPickerTrack && createPortal(
        <div className="fixed inset-0 z-[241] flex flex-col justify-end" onClick={() => setPlaylistPickerTrack(null)}>
          <div className="absolute inset-0 bg-black/40" />
          <div
            className="relative liquid-glass-strong rounded-t-2xl px-5 pt-2 pb-6 max-h-[60dvh] overflow-y-auto no-scrollbar"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-2 h-1.5 w-10 rounded-full bg-white/25" />
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-bold text-lg">Agregar a Playlist</h3>
              <button onClick={() => setPlaylistPickerTrack(null)} className="w-8 h-8 rounded-full theme-soft flex items-center justify-center shrink-0" aria-label="Cerrar">
                <Icon name="close" className="text-[18px]" />
              </button>
            </div>
            <div className="space-y-1">
              {playlists.map((pl) => (
                <button
                  key={pl.id}
                  onClick={() => {
                    if (!playlistPickerTrack) return
                    void addToPlaylist(pl.id, playlistPickerTrack)
                    setPlaylistPickerTrack(null)
                    onToast?.('Agregada a la playlist ✓')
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
                <p className="text-sm text-gray-500 py-4 text-center">No tienes playlists todavía.</p>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>,
    document.body
  )
}
