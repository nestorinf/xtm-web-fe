import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { useLibraryStore, type TrackPromotionItem } from '../stores/libraryStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const isPromotionCurrentlyActive = (promotion: TrackPromotionItem) => {
  if (!promotion.active || !promotion.propagate) return false
  const now = new Date()
  const release = new Date(promotion.releaseDate)
  if (release.getTime() > now.getTime()) return false
  if (promotion.endDate) {
    const end = new Date(promotion.endDate)
    if (end.getTime() < now.getTime()) return false
  }
  return true
}

type DetailTab = 'tracks' | 'sold' | 'pending'

export default function DjPromotions() {
  const navigate = useNavigate()
  const location = useLocation()
  const { promotionId } = useParams<{ promotionId?: string }>()
  const fromDjProfileId = (location.state as { fromDjProfileId?: string } | null)?.fromDjProfileId
  const authUser = useAuthStore((s) => s.user)
  const fetchMyPromotions = useLibraryStore((s) => s.fetchMyPromotions)
  const fetchPromotionSales = useLibraryStore((s) => s.fetchPromotionSales)
  const fetchActivePromotions = useLibraryStore((s) => s.fetchActivePromotions)
  const myPromotions = useLibraryStore((s) => s.myPromotions)
  const activePromotions = useLibraryStore((s) => s.activePromotions)
  const promotionSales = useLibraryStore((s) => s.promotionSales)
  const releasePromotionPurchase = useLibraryStore((s) => s.releasePromotionPurchase)
  const rejectPromotionPurchase = useLibraryStore((s) => s.rejectPromotionPurchase)
  const [loading, setLoading] = useState(false)
  const [workingPurchaseId, setWorkingPurchaseId] = useState<string | null>(null)
  const [toast, setToast] = useState('')

  // Detalle por promoción — la fuente de verdad es el param de la URL, igual que
  // las carpetas DJ (/dj/:userId/folder/...). Así el detalle es un deep-link real
  // (funciona con refresh y con el botón atrás del navegador) y no depende de
  // location.state, que se perdía/desincronizaba al navegar desde DjProfile.
  const [detailTab, setDetailTab] = useState<DetailTab>('tracks')
  const selectedPromotionId = promotionId ? String(promotionId) : null

  const isAdminOrRoot = authUser?.role === 'ADMINISTRADOR' || authUser?.role === 'ROOT'
  const canAccess = authUser?.role === 'DJ' || isAdminOrRoot
  // Admin/Root actúan como DJ master sin importar permisos asignados.
  const isMasterDj =
    isAdminOrRoot ||
    (authUser?.permissions ?? []).includes('dj_master_access') ||
    (authUser?.permissions ?? []).includes('sold_track_promotion_master')

  const showToast = (message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 2200)
  }

  const refresh = async () => {
    if (!canAccess) return
    setLoading(true)
    try {
      // fetchActivePromotions trae también promociones de otros DJs, necesarias para
      // poder cargar el detalle de una promoción ajena (por id) aunque no sea propia.
      await Promise.all([fetchMyPromotions(), fetchPromotionSales(), fetchActivePromotions()])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [canAccess])

  // Resetea la pestaña del detalle cada vez que cambia la promoción abierta por URL.
  useEffect(() => {
    setDetailTab('tracks')
  }, [selectedPromotionId])

  const selectedPromotion = useMemo(
    () =>
      myPromotions.find((p) => p.id === selectedPromotionId) ||
      activePromotions.find((p) => p.id === selectedPromotionId) ||
      null,
    [myPromotions, activePromotions, selectedPromotionId]
  )

  // Una promoción presente en myPromotions es propia (el backend puede omitir djUser
  // en /mine, por eso no basta comparar por id).
  const isOwnerOfSelected =
    !!selectedPromotion &&
    (myPromotions.some((p) => p.id === selectedPromotion.id) ||
      String(selectedPromotion.djUser?.id || '') === String(authUser?.id || ''))

  const canSeeFullDetails = isOwnerOfSelected || isMasterDj

  const selectedSales = useMemo(
    () => promotionSales.filter((s) => s.promotion.id === selectedPromotionId),
    [promotionSales, selectedPromotionId]
  )

  const kpi = useMemo(() => {
    const active = myPromotions.filter(isPromotionCurrentlyActive).length
    const inactive = Math.max(0, myPromotions.length - active)
    const soldSales = promotionSales.filter((sale) => sale.status !== 'REJECTED')
    const soldCount = soldSales.length
    const priceByPromotionId = new Map(myPromotions.map((p) => [p.id, Number(p.priceNow || 0)]))
    const totalRevenue = soldSales.reduce((acc, sale) => {
      const rowPrice = Number(sale.promotion.priceNow || 0)
      const fallbackPrice = Number(priceByPromotionId.get(sale.promotion.id) || 0)
      return acc + (rowPrice > 0 ? rowPrice : fallbackPrice)
    }, 0)
    return { active, inactive, soldCount, totalRevenue }
  }, [myPromotions, promotionSales])

  const handleDecision = async (saleId: string, action: 'release' | 'reject') => {
    try {
      setWorkingPurchaseId(saleId)
      if (action === 'release') {
        await releasePromotionPurchase(saleId)
        showToast('Pista liberada')
      } else {
        await rejectPromotionPurchase(saleId)
        showToast('Compra rechazada')
      }
      await refresh()
    } catch (error: any) {
      showToast(error?.message || 'No se pudo procesar la compra')
    } finally {
      setWorkingPurchaseId(null)
    }
  }

  const openPromotion = (promotion: TrackPromotionItem) => {
    navigate(`/dj/promotions/${promotion.id}`)
  }

  if (!canAccess) {
    return (
      <div className="px-4 py-6">
        <p className="text-sm theme-text-secondary">No tienes acceso a esta sección.</p>
      </div>
    )
  }

  // ─── Detalle de una promoción ────────────────────────────────────────────────
  if (selectedPromotion) {
    const soldSales = selectedSales.filter((s) => s.status === 'RELEASED')
    const pendingSales = selectedSales.filter((s) => s.status === 'PENDING')
    const tracks = selectedPromotion.tracks?.length
      ? selectedPromotion.tracks
      : [selectedPromotion.track]

    // Las carpetas públicas se entregan gratis a todos: no hay venta que gestionar,
    // así que Vendidas/Pendientes solo aplica a promociones de carpeta privada.
    const canSeeSalesTabs = canSeeFullDetails && !selectedPromotion.isPublic
    const DETAIL_TABS: Array<{ key: DetailTab; label: string; count?: number }> = [
      { key: 'tracks', label: 'Pistas', count: tracks.length },
      ...(canSeeSalesTabs
        ? ([
            { key: 'sold', label: 'Vendidas', count: soldSales.length },
            { key: 'pending', label: 'Pendientes', count: pendingSales.length },
          ] as Array<{ key: DetailTab; label: string; count?: number }>)
        : []),
    ]
    const activeDetailTab = canSeeSalesTabs ? detailTab : 'tracks'

    return (
      <div className="theme-app-bg min-h-screen pb-28">
        <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
          <button
            onClick={() =>
              fromDjProfileId
                ? navigate(`/dj/${fromDjProfileId}`, { replace: true, state: { tab: 'promotions' } })
                : navigate('/dj/promotions', { replace: true })
            }
            className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0"
            aria-label="Volver"
          >
            <Icon name="arrow_back" />
          </button>
          <div className="flex-1 min-w-0">
            <h1 className="text-base font-bold truncate">{selectedPromotion.title}</h1>
            {canSeeFullDetails && (
              <p className="text-[11px] text-gray-400">
                {isPromotionCurrentlyActive(selectedPromotion) ? 'Activa' : 'Inactiva'} · ${Number(selectedPromotion.priceNow || 0).toFixed(2)}
              </p>
            )}
          </div>
        </div>

        {/* Cover */}
        {selectedPromotion.coverUrl && (
          <div className="px-4 pt-4">
            <div className="w-full max-w-[220px] mx-auto aspect-square rounded-2xl overflow-hidden player-surface-strong">
              <img src={selectedPromotion.coverUrl} alt={selectedPromotion.title} className="w-full h-full object-cover" />
            </div>
          </div>
        )}

        {/* Detalles — solo si es propia o tengo permiso master */}
        {canSeeFullDetails && (
          <div className="px-4 mt-5">
            <div className="theme-surface rounded-2xl border border-white/10 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs text-gray-400">Título</span>
                <span className="text-sm font-semibold text-right truncate max-w-[60%]">{selectedPromotion.title}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-xs text-gray-400">Precio</span>
                <span className="text-sm font-semibold text-xtreme-green">${Number(selectedPromotion.priceNow || 0).toFixed(2)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-xs text-gray-400">Fecha de lanzamiento</span>
                <span className="text-sm font-semibold">{new Date(selectedPromotion.releaseDate).toLocaleDateString()}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-xs text-gray-400">Fecha de finalización</span>
                <span className="text-sm font-semibold">
                  {selectedPromotion.endDate ? new Date(selectedPromotion.endDate).toLocaleDateString() : 'Sin fecha'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-xs text-gray-400">Propagada</span>
                <span className={`text-sm font-semibold ${selectedPromotion.propagate ? 'text-xtreme-green' : 'text-amber-300'}`}>
                  {selectedPromotion.propagate ? 'Sí' : 'No'}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Tabs */}
        <div className="px-4 mt-5 flex items-center gap-2">
          {DETAIL_TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => setDetailTab(t.key)}
              className={`flex-1 py-2 rounded-full text-xs font-bold transition-colors ${
                activeDetailTab === t.key ? 'bg-xtreme-green text-black' : 'theme-soft text-gray-300'
              }`}
            >
              {t.label} {(t.count ?? 0) > 0 && `(${t.count})`}
            </button>
          ))}
        </div>

        <div className="px-4 mt-4 space-y-2 list-end-safe">
          {/* Pistas */}
          {activeDetailTab === 'tracks' && (
            tracks.length === 0
              ? <p className="text-sm text-gray-500">Sin pistas.</p>
              : tracks.map((track: any, idx: number) => (
                <div key={track.id || idx} className="rounded-xl theme-surface border border-white/10 p-3 flex items-center gap-3">
                  <div className="w-8 h-8 rounded-full theme-soft flex items-center justify-center shrink-0">
                    <Icon name="music_note" className="text-sm text-xtreme-green" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold truncate">{track.title}</p>
                    {track.durationRaw && <p className="text-[11px] text-gray-400">{track.durationRaw}</p>}
                  </div>
                </div>
              ))
          )}

          {/* Vendidas */}
          {activeDetailTab === 'sold' && (
            soldSales.length === 0
              ? <p className="text-sm text-gray-500">Nadie ha comprado esta promoción aún.</p>
              : soldSales.map((sale) => (
                <div key={sale.id} className="rounded-xl theme-surface border border-white/10 p-3">
                  <p className="font-semibold truncate">
                    {sale.instructorUser.name} {sale.instructorUser.lastName}
                    {sale.instructorUser.username ? ` · @${sale.instructorUser.username}` : ''}
                  </p>
                  <p className="text-[11px] text-gray-400 mt-0.5">{new Date(sale.createdAt).toLocaleDateString()}</p>
                  <p className="text-[11px] font-semibold text-xtreme-green mt-0.5">Liberada</p>
                </div>
              ))
          )}

          {/* Pendientes */}
          {activeDetailTab === 'pending' && (
            pendingSales.length === 0
              ? <p className="text-sm text-gray-500">Sin compras pendientes para esta promoción.</p>
              : pendingSales.map((sale) => (
                <div key={sale.id} className="rounded-xl theme-surface border border-white/10 p-3">
                  <p className="font-semibold truncate">
                    {sale.instructorUser.name} {sale.instructorUser.lastName}
                    {sale.instructorUser.username ? ` · @${sale.instructorUser.username}` : ''}
                  </p>
                  <p className="text-[11px] text-gray-400 mt-0.5">{new Date(sale.createdAt).toLocaleDateString()}</p>
                  <div className="mt-2 flex gap-2">
                    <button
                      disabled={workingPurchaseId === sale.id}
                      onClick={() => void handleDecision(sale.id, 'release')}
                      className="btn-base btn-primary px-3 py-1.5 rounded-lg text-xs font-bold disabled:opacity-60"
                    >
                      {workingPurchaseId === sale.id ? 'Procesando...' : 'Liberar'}
                    </button>
                    <button
                      disabled={workingPurchaseId === sale.id}
                      onClick={() => void handleDecision(sale.id, 'reject')}
                      className="px-3 py-1.5 rounded-lg bg-red-500/20 text-red-300 text-xs font-bold disabled:opacity-60"
                    >
                      Rechazar
                    </button>
                  </div>
                </div>
              ))
          )}
        </div>

        {toast && (
          <div className="fixed bottom-36 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[120] fade-in-up">
            {toast}
          </div>
        )}
      </div>
    )
  }

  // ─── Lista de promociones ────────────────────────────────────────────────────
  return (
    <div className="px-4 py-4 pb-28 space-y-4">
      {/* KPI */}
      <div className="theme-surface rounded-2xl border border-white/10 p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-xl font-black">Centro de Promociones</h1>
            <p className="text-xs theme-text-secondary mt-1">Gestiona tus promociones y compras.</p>
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            className="w-10 h-10 rounded-full theme-soft flex items-center justify-center"
            title="Actualizar"
          >
            <Icon name="refresh" className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
          <div className="theme-soft rounded-xl p-2.5">Activas: <span className="font-bold text-xtreme-green">{kpi.active}</span></div>
          <div className="theme-soft rounded-xl p-2.5">Inactivas: <span className="font-bold text-amber-300">{kpi.inactive}</span></div>
          <div className="theme-soft rounded-xl p-2.5">Vendidas: <span className="font-bold text-xtreme-blue">{kpi.soldCount}</span></div>
          <div className="theme-soft rounded-xl p-2.5">Acumulado: <span className="font-bold text-xtreme-green">${kpi.totalRevenue.toFixed(2)}</span></div>
        </div>
      </div>

      {/* Lista de promociones */}
      <div className="theme-surface rounded-2xl border border-white/10 p-4">
        <h2 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Mis promociones</h2>
        {myPromotions.length === 0 ? (
          <p className="text-sm text-gray-500">Aún no tienes promociones registradas.</p>
        ) : (
          <div className="space-y-2 list-end-safe">
            {myPromotions.map((promotion) => {
              const sales = promotionSales.filter((s) => s.promotion.id === promotion.id)
              const released = sales.filter((s) => s.status === 'RELEASED').length
              const pending = sales.filter((s) => s.status === 'PENDING').length
              const isActive = isPromotionCurrentlyActive(promotion)
              return (
                <button
                  key={promotion.id}
                  type="button"
                  onClick={() => openPromotion(promotion)}
                  className="w-full rounded-xl border border-white/10 p-3 theme-soft text-left theme-pressable"
                >
                  <div className="flex items-center gap-3">
                    {promotion.coverUrl ? (
                      <img src={promotion.coverUrl} alt={promotion.title} className="w-12 h-12 rounded-lg object-cover shrink-0" />
                    ) : (
                      <div className="w-12 h-12 rounded-lg theme-surface border border-white/10 flex items-center justify-center shrink-0">
                        <Icon name="campaign" className="text-xtreme-green" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold truncate">{promotion.title}</p>
                      <p className="text-xs text-gray-400 truncate">
                        {promotion.tracks?.length || 0} canciones · ${Number(promotion.priceNow || 0).toFixed(2)}
                      </p>
                      <p className={`text-[11px] mt-0.5 font-semibold ${isActive ? 'text-xtreme-green' : 'text-amber-300'}`}>
                        {isActive ? 'Activa' : 'Inactiva'}
                      </p>
                    </div>
                    <Icon name="chevron_right" className="text-gray-500 shrink-0" />
                  </div>
                  {(released > 0 || pending > 0) && (
                    <p className="mt-2 text-[11px] text-gray-300">
                      <span className="text-xtreme-green">{released} liberadas</span>
                      {pending > 0 && <span className="text-amber-300"> · {pending} pendientes</span>}
                    </p>
                  )}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {toast && (
        <div className="fixed bottom-36 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[120] fade-in-up">
          {toast}
        </div>
      )}
    </div>
  )
}
