import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { useLibraryStore, type PromotionSaleItem, type TrackPromotionItem } from '../stores/libraryStore'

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

export default function DjPromotions() {
  const navigate = useNavigate()
  const authUser = useAuthStore((s) => s.user)
  const fetchMyPromotions = useLibraryStore((s) => s.fetchMyPromotions)
  const fetchPromotionSales = useLibraryStore((s) => s.fetchPromotionSales)
  const myPromotions = useLibraryStore((s) => s.myPromotions)
  const promotionSales = useLibraryStore((s) => s.promotionSales)
  const releasePromotionPurchase = useLibraryStore((s) => s.releasePromotionPurchase)
  const rejectPromotionPurchase = useLibraryStore((s) => s.rejectPromotionPurchase)
  const [loading, setLoading] = useState(false)
  const [workingPurchaseId, setWorkingPurchaseId] = useState<string | null>(null)
  const [openPendingId, setOpenPendingId] = useState<string | null>(null)
  const [toast, setToast] = useState('')

  const canAccess = authUser?.role === 'DJ' || authUser?.role === 'ADMINISTRADOR' || authUser?.role === 'ROOT'

  const showToast = (message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 2200)
  }

  const refresh = async () => {
    if (!canAccess) return
    setLoading(true)
    try {
      await Promise.all([fetchMyPromotions(), fetchPromotionSales()])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [canAccess])

  const promotionRows = useMemo(() => {
    return myPromotions.map((promotion) => {
      const sales = promotionSales.filter((sale) => sale.promotion.id === promotion.id)
      const released = sales.filter((sale) => sale.status === 'RELEASED').length
      const pending = sales.filter((sale) => sale.status === 'PENDING').length
      const rejected = sales.filter((sale) => sale.status === 'REJECTED').length
      return {
        promotion,
        sales,
        released,
        pending,
        rejected,
      }
    })
  }, [myPromotions, promotionSales])

  const kpi = useMemo(() => {
    const active = myPromotions.filter(isPromotionCurrentlyActive).length
    const inactive = Math.max(0, myPromotions.length - active)
    const priceByPromotionId = new Map(myPromotions.map((promotion) => [promotion.id, Number(promotion.priceNow || 0)]))
    const soldSales = promotionSales.filter((sale) => sale.status !== 'REJECTED')
    const soldCount = soldSales.length
    const totalRevenue = soldSales.reduce((acc, sale) => {
      const rowPrice = Number(sale.promotion.priceNow || 0)
      const fallbackPrice = Number(priceByPromotionId.get(sale.promotion.id) || 0)
      return acc + (rowPrice > 0 ? rowPrice : fallbackPrice)
    }, 0)
    return { active, inactive, soldCount, totalRevenue }
  }, [myPromotions, promotionSales])

  const pendingSales = useMemo(
    () => promotionSales.filter((sale) => sale.status === 'PENDING'),
    [promotionSales]
  )

  const buyerRows = useMemo(
    () =>
      promotionSales
        .filter((sale) => sale.status !== 'REJECTED')
        .map((sale) => ({
          id: sale.id,
          buyerLabel: `${sale.instructorUser.name || ''} ${sale.instructorUser.lastName || ''}`.trim() || sale.instructorUser.username || 'Usuario',
          username: sale.instructorUser.username ? `@${sale.instructorUser.username}` : '',
          promotionTitle: sale.promotion.title || 'Promoción',
          status: sale.status,
          price: Number(sale.promotion.priceNow || 0),
          createdAt: sale.createdAt,
        })),
    [promotionSales]
  )

  const handleDecision = async (sale: PromotionSaleItem, action: 'release' | 'reject') => {
    try {
      setWorkingPurchaseId(sale.id)
      if (action === 'release') {
        await releasePromotionPurchase(sale.id)
        showToast(`Pista liberada a ${sale.instructorUser.username || sale.instructorUser.name}`)
      } else {
        await rejectPromotionPurchase(sale.id)
        showToast('Compra rechazada')
      }
      await refresh()
    } catch (error: any) {
      showToast(error?.message || 'No se pudo procesar la compra')
    } finally {
      setWorkingPurchaseId(null)
    }
  }

  if (!canAccess) {
    return (
      <div className="px-4 py-6">
        <p className="text-sm theme-text-secondary">No tienes acceso a esta sección.</p>
      </div>
    )
  }

  return (
    <div className="px-4 py-4 pb-28 space-y-4">
      <div className="theme-surface rounded-2xl border border-white/10 p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-xl font-black">Centro de Promociones</h1>
            <p className="text-xs theme-text-secondary mt-1">Promociones activas/inactivas, compras y liberaciones.</p>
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

      <div className="theme-surface rounded-2xl border border-white/10 p-4">
        <h2 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Solicitudes pendientes</h2>
        {pendingSales.length === 0 ? (
          <p className="text-sm text-gray-500">No hay compras pendientes.</p>
        ) : (
          <div className="space-y-2">
            {pendingSales.map((sale) => (
              <div key={sale.id} className="rounded-xl border border-white/10 p-3 theme-soft">
                <button
                  type="button"
                  onClick={() => setOpenPendingId((prev) => (prev === sale.id ? null : sale.id))}
                  className="w-full text-left flex items-start gap-2"
                >
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold leading-snug">
                      El usuario {sale.instructorUser.name || 'Usuario'}{sale.instructorUser.username ? ` - @${sale.instructorUser.username}` : ''} quiere comprar la promocion {sale.promotion.title}
                    </p>
                  </div>
                  <Icon
                    name={openPendingId === sale.id ? 'expand_less' : 'expand_more'}
                    className="text-gray-300 shrink-0"
                  />
                </button>
                {openPendingId === sale.id && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => navigate('/dj/promotions', { state: { openPromotionId: sale.promotion.id } })}
                      className="px-3 py-1.5 rounded-lg bg-white/10 text-white text-xs font-bold"
                    >
                      Ver promoción
                    </button>
                    <button
                      type="button"
                      disabled={workingPurchaseId === sale.id}
                      onClick={() => void handleDecision(sale, 'release')}
                      className="btn-base btn-primary px-3 py-1.5 rounded-lg text-xs font-bold disabled:opacity-60"
                    >
                      {workingPurchaseId === sale.id ? 'Procesando...' : 'Liberar'}
                    </button>
                    <button
                      type="button"
                      disabled={workingPurchaseId === sale.id}
                      onClick={() => void handleDecision(sale, 'reject')}
                      className="px-3 py-1.5 rounded-lg bg-red-500/20 text-red-300 text-xs font-bold disabled:opacity-60"
                    >
                      Rechazar
                    </button>
                  </div>
                )}
                <div className="mt-2 text-[11px] text-gray-400 truncate">
                  Estado: pendiente
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="theme-surface rounded-2xl border border-white/10 p-4">
        <h2 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Promociones activas e inactivas</h2>
        {promotionRows.length === 0 ? (
          <p className="text-sm text-gray-500">Aún no tienes promociones registradas.</p>
        ) : (
          <div className="space-y-2 list-end-safe">
            {promotionRows.map(({ promotion, sales, released, pending, rejected }) => {
              const isActive = isPromotionCurrentlyActive(promotion)
              return (
                <div key={promotion.id} className="rounded-xl border border-white/10 p-3 theme-soft">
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
                      <p className={`text-[11px] mt-1 font-semibold ${isActive ? 'text-xtreme-green' : 'text-amber-300'}`}>
                        {isActive ? 'Activa' : 'Inactiva'}
                      </p>
                    </div>
                  </div>
                  <div className="mt-2 text-[11px] text-gray-300">
                    Compras: <span className="text-xtreme-green">{released} liberadas</span>, <span className="text-amber-300">{pending} pendientes</span>, <span className="text-red-300">{rejected} rechazadas</span>
                  </div>
                  {sales.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {sales.map((sale) => (
                        <span key={sale.id} className="px-2 py-1 rounded-full text-[10px] theme-surface border border-white/10">
                          {sale.instructorUser.username || sale.instructorUser.name} · {sale.status.toLowerCase()}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      <div className="theme-surface rounded-2xl border border-white/10 p-4">
        <h2 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Usuarios que han comprado</h2>
        {buyerRows.length === 0 ? (
          <p className="text-sm text-gray-500">Aún no hay compras registradas.</p>
        ) : (
          <div className="space-y-2 list-end-safe">
            {buyerRows.map((row) => (
              <div key={row.id} className="rounded-xl border border-white/10 p-3 theme-soft">
                <p className="font-semibold truncate">{row.buyerLabel} {row.username ? `- ${row.username}` : ''}</p>
                <p className="text-xs text-gray-300 truncate">Promoción: {row.promotionTitle}</p>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <p className="text-[11px] text-gray-400 truncate">{new Date(row.createdAt).toLocaleString()}</p>
                  <p className="text-[11px] font-semibold text-xtreme-green">${row.price.toFixed(2)}</p>
                </div>
                <p className={`text-[11px] mt-1 font-semibold ${row.status === 'RELEASED' ? 'text-xtreme-green' : 'text-amber-300'}`}>
                  {row.status === 'RELEASED' ? 'Liberada' : 'Pendiente'}
                </p>
              </div>
            ))}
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
