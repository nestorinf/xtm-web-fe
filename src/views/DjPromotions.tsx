import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { useLibraryStore, type TrackPromotionItem, type PromotionSaleItem, type PromotionPaymentInfo, type Track, type UserSummary } from '../stores/libraryStore'
import { usePlayerStore } from '../stores/playerStore'
import { formatAmount, formatDateDisplay, parsePromotionPrice, resolveCurrencyAmount, type PromotionEditorState } from '../utils/promotionHelpers'
import PromotionEditorSheet, { type PromotionEditorErrors } from '../components/PromotionEditorSheet'
import { getApiUrl } from '../config'
import Avatar from '../components/Avatar'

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

type DetailTab = 'tracks' | 'sold' | 'pending' | 'rejected'

const computeKpi = (promotions: TrackPromotionItem[], sales: PromotionSaleItem[]) => {
  const active = promotions.filter(isPromotionCurrentlyActive).length
  const inactive = Math.max(0, promotions.length - active)
  const soldSales = sales.filter((sale) => sale.status !== 'REJECTED')
  const soldCount = soldSales.length
  const priceByPromotionId = new Map(promotions.map((p) => [p.id, Number(p.priceNow || 0)]))
  const totalRevenue = soldSales.reduce((acc, sale) => {
    const rowPrice = Number(sale.promotion.priceNow || 0)
    const fallbackPrice = Number(priceByPromotionId.get(sale.promotion.id) || 0)
    return acc + (rowPrice > 0 ? rowPrice : fallbackPrice)
  }, 0)
  return { active, inactive, soldCount, totalRevenue }
}

export default function DjPromotions() {
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const { promotionId } = useParams<{ promotionId?: string }>()
  const fromDjProfileId = (location.state as { fromDjProfileId?: string } | null)?.fromDjProfileId
  const authUser = useAuthStore((s) => s.user)
  const fetchMyPromotions = useLibraryStore((s) => s.fetchMyPromotions)
  const voidPromotion = useLibraryStore((s) => s.voidPromotion)
  const fetchPromotionSales = useLibraryStore((s) => s.fetchPromotionSales)
  const fetchActivePromotions = useLibraryStore((s) => s.fetchActivePromotions)
  const myPromotions = useLibraryStore((s) => s.myPromotions)
  const activePromotions = useLibraryStore((s) => s.activePromotions)
  const promotionSales = useLibraryStore((s) => s.promotionSales)
  const releasePromotionPurchase = useLibraryStore((s) => s.releasePromotionPurchase)
  const rejectPromotionPurchase = useLibraryStore((s) => s.rejectPromotionPurchase)
  const updatePromotion = useLibraryStore((s) => s.updatePromotion)
  const currencies = useLibraryStore((s) => s.currencies)
  const fetchCurrencies = useLibraryStore((s) => s.fetchCurrencies)
  const promotionTypes = useLibraryStore((s) => s.promotionTypes)
  const fetchPromotionTypes = useLibraryStore((s) => s.fetchPromotionTypes)
  const promotionPriceConfigs = useLibraryStore((s) => s.promotionPriceConfigs)
  const fetchPromotionPriceConfigs = useLibraryStore((s) => s.fetchPromotionPriceConfigs)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const play = usePlayerStore((s) => s.play)
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const [loading, setLoading] = useState(false)
  const [workingPurchaseId, setWorkingPurchaseId] = useState<string | null>(null)
  const [toast, setToast] = useState('')
  const [promotionEditor, setPromotionEditor] = useState<PromotionEditorState | null>(null)
  const [promotionEditorSaving, setPromotionEditorSaving] = useState(false)
  const [promotionEditorErrors, setPromotionEditorErrors] = useState<PromotionEditorErrors>({})
  const [selectedPendingIds, setSelectedPendingIds] = useState<string[]>([])
  const [bulkWorking, setBulkWorking] = useState(false)
  const [expandedPaymentId, setExpandedPaymentId] = useState<string | null>(null)

  // Detalle por promoción — la fuente de verdad es el param de la URL, igual que
  // las carpetas DJ (/dj/:userId/folder/...). Así el detalle es un deep-link real
  // (funciona con refresh y con el botón atrás del navegador) y no depende de
  // location.state, que se perdía/desincronizaba al navegar desde DjProfile.
  const [detailTab, setDetailTab] = useState<DetailTab>('tracks')
  const selectedPromotionId = promotionId ? String(promotionId) : null

  const permissions = authUser?.permissions ?? []
  const canAccess = permissions.includes('dj_promotion_view')
  // Sin bypass por rol: solo quien tiene dj_master_access ve/gestiona promociones de otros DJs.
  const isMasterDj = permissions.includes('dj_master_access')
  const isAdminOrRootRole = authUser?.role === 'ADMINISTRADOR' || authUser?.role === 'ROOT'
  // Un DJ normal, aunque tenga dj_promotion_approve por rol, nunca puede
  // liberar/rechazar sus propias promociones — solo Admin/Root o un DJ
  // con dj_master_access (mismo criterio que el backend).
  const canApprove = permissions.includes('dj_promotion_approve') && (isAdminOrRootRole || isMasterDj)
  // Un master ve el Centro de Promociones dividido por DJ (como la pantalla DJs):
  // primero elige un DJ (?dj=<id>) y recién ahí ve KPI/lista de ESE DJ — los
  // cálculos de activas/vendidas/inactivas/acumulado nunca se mezclan entre DJs.
  const selectedDjId = isMasterDj ? searchParams.get('dj') : null

  const showToast = (message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 2200)
  }

  const refresh = async () => {
    if (!canAccess) return
    setLoading(true)
    try {
      // Con dj_master_access (incluye a Admin/Root, que lo tienen por rol) se
      // pide scope=all para ver vendidas/pendientes/rechazadas de TODOS los
      // DJs, no solo las propias — es el sentido de este Centro de Promociones
      // como panel de gestión, a diferencia del perfil propio de un DJ.
      const scope = isMasterDj ? 'all' : undefined
      // fetchActivePromotions trae también promociones de otros DJs, necesarias para
      // poder cargar el detalle de una promoción ajena (por id) aunque no sea propia.
      await Promise.all([
        fetchMyPromotions(scope),
        fetchPromotionSales(scope),
        fetchActivePromotions(),
        fetchCurrencies(),
        fetchPromotionTypes(),
        fetchPromotionPriceConfigs(),
      ])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [canAccess])

  // Resetea la pestaña del detalle (y la selección múltiple) cada vez que
  // cambia la promoción abierta por URL.
  useEffect(() => {
    setDetailTab('tracks')
    setSelectedPendingIds([])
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

  // Un DJ sin dj_master_access no puede editar/aprobar/rechazar/liberar una
  // promoción creada por Admin/Root, aunque viva en su propia carpeta
  // (dj_master_access permite crear en carpeta ajena, ver backend). Sí puede,
  // en cambio, reproducir las pistas y ver Vendidas/Rechazadas (solo lectura).
  const isDjRole = authUser?.role === 'DJ'
  const isBlockedFromAdminOrRootPromotion = isDjRole && !isMasterDj && !!selectedPromotion?.createdByAdminOrRoot

  const canSeeFullDetails = (isOwnerOfSelected || isMasterDj) && !isBlockedFromAdminOrRootPromotion
  // Reproducir pistas y ver el resultado de ventas (vendidas/rechazadas) de
  // una promoción creada por Admin/Root en su propia carpeta — sin poder
  // editar, aprobar, rechazar ni liberar (eso sigue exigiendo canApprove).
  const canViewOnlyAdminOrRootPromotion = isOwnerOfSelected && isBlockedFromAdminOrRootPromotion
  const canPlayTracks = canSeeFullDetails || canViewOnlyAdminOrRootPromotion
  const canViewSoldRejectedReadOnly = canSeeFullDetails || canViewOnlyAdminOrRootPromotion

  const selectedSales = useMemo(
    () => promotionSales.filter((s) => s.promotion.id === selectedPromotionId),
    [promotionSales, selectedPromotionId]
  )

  // Con master, myPromotions/promotionSales traen TODOS los DJs (scope=all) —
  // se acota a un solo DJ recién cuando hay uno elegido en la pantalla previa,
  // para que activas/inactivas/vendidas/acumulado nunca mezclen DJs distintos.
  const scopedPromotions = useMemo(() => {
    if (!isMasterDj) return myPromotions
    if (!selectedDjId) return []
    return myPromotions.filter((p) => String(p.djUser?.id || '') === selectedDjId)
  }, [isMasterDj, selectedDjId, myPromotions])

  const scopedSales = useMemo(() => {
    if (!isMasterDj) return promotionSales
    if (!selectedDjId) return []
    return promotionSales.filter((s) => String(s.promotion.djUser?.id || '') === selectedDjId)
  }, [isMasterDj, selectedDjId, promotionSales])

  const kpi = useMemo(() => computeKpi(scopedPromotions, scopedSales), [scopedPromotions, scopedSales])

  // Un DJ por fila con sus propios totales — la lista previa que ve el master,
  // parecida a la pantalla "DJs".
  const djSummaries = useMemo(() => {
    if (!isMasterDj) return []
    const map = new Map<string, { djUser: UserSummary; promotions: TrackPromotionItem[]; sales: PromotionSaleItem[] }>()
    myPromotions.forEach((p) => {
      const id = String(p.djUser?.id || '')
      if (!id) return
      const entry = map.get(id) || { djUser: p.djUser, promotions: [], sales: [] }
      entry.promotions.push(p)
      map.set(id, entry)
    })
    promotionSales.forEach((s) => {
      const id = String(s.promotion.djUser?.id || '')
      if (!id) return
      const entry = map.get(id) || { djUser: s.promotion.djUser!, promotions: [], sales: [] }
      entry.sales.push(s)
      map.set(id, entry)
    })
    return Array.from(map.values())
      .map((entry) => ({ djUser: entry.djUser, kpi: computeKpi(entry.promotions, entry.sales) }))
      .sort((a, b) => `${a.djUser.name} ${a.djUser.lastName}`.localeCompare(`${b.djUser.name} ${b.djUser.lastName}`))
  }, [isMasterDj, myPromotions, promotionSales])

  const selectedDjUser = useMemo(
    () => djSummaries.find((d) => String(d.djUser.id) === selectedDjId)?.djUser || null,
    [djSummaries, selectedDjId]
  )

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

  const togglePendingSelection = (saleId: string) => {
    setSelectedPendingIds((prev) => (prev.includes(saleId) ? prev.filter((id) => id !== saleId) : [...prev, saleId]))
  }

  const handleBulkDecision = async (action: 'release' | 'reject', ids: string[]) => {
    if (!ids.length || bulkWorking) return
    setBulkWorking(true)
    try {
      const results = await Promise.allSettled(
        ids.map((id) => (action === 'release' ? releasePromotionPurchase(id) : rejectPromotionPurchase(id)))
      )
      const failed = results.filter((r) => r.status === 'rejected').length
      const ok = ids.length - failed
      showToast(
        failed === 0
          ? `${ok} compra(s) ${action === 'release' ? 'liberadas' : 'rechazadas'}`
          : `${ok} de ${ids.length} procesadas (${failed} falló)`
      )
      setSelectedPendingIds([])
      await refresh()
    } finally {
      setBulkWorking(false)
    }
  }

  // Edición acotada: admin, root, y el DJ dueño (o con dj_master_access) pueden
  // modificar precio, fecha de lanzamiento y monedas aceptadas — nada más.
  // canSeeFullDetails ya cubre exactamente ese conjunto (isMasterDj incluye a
  // Admin/Root, que tienen dj_master_access asignado por rol).
  const openEditPromotion = (promotion: TrackPromotionItem) => {
    setPromotionEditorErrors({})
    // Recarga sin filtro: la administración de precios (PromotionPriceConfigsAdmin)
    // filtra por tipo y pisa este mismo store global, así que aquí hace falta
    // refrescar con TODOS los tipos, no solo el último que quedó cargado.
    void fetchPromotionPriceConfigs()
    setPromotionEditor({
      mode: 'edit',
      promotionId: promotion.id,
      djSoldPlaylistId: '',
      djSoldTrackId: undefined,
      isPublicFolder: !!promotion.isPublic,
      title: promotion.title,
      releaseDate: promotion.releaseDate ? promotion.releaseDate.slice(0, 10) : '',
      endDate: promotion.endDate ? promotion.endDate.slice(0, 10) : '',
      propagate: !!promotion.propagate,
      active: !!promotion.active,
      priceNow: Number(promotion.priceNow || 0).toFixed(2).replace('.', ','),
      currencyIds: promotion.currencies.map((c) => c.currency.id),
      promotionTypeId: promotion.promotionType?.id || '',
      coverFile: null,
      coverPreview: promotion.coverUrl || '',
      originalTitle: promotion.title,
      originalReleaseDate: promotion.releaseDate || '',
      originalEndDate: promotion.endDate || '',
      originalPriceNow: Number(promotion.priceNow || 0),
    })
  }

  const savePromotionEdit = async () => {
    if (!promotionEditor?.promotionId) return
    const title = promotionEditor.title.trim()
    const nextErrors: PromotionEditorErrors = {
      title: !title ? 'El campo título es obligatorio' : undefined,
      releaseDate: !promotionEditor.releaseDate ? 'La fecha de lanzamiento es obligatoria' : undefined,
      promotionTypeId: !promotionEditor.isPublicFolder && !promotionEditor.promotionTypeId
        ? 'Selecciona un tipo de promoción'
        : undefined,
    }
    setPromotionEditorErrors(nextErrors)
    if (Object.values(nextErrors).some(Boolean)) return

    setPromotionEditorSaving(true)
    try {
      await updatePromotion(promotionEditor.promotionId, {
        // Fin, propagar y activa viajan sin cambios: esta edición solo toca
        // título, tipo de promoción (precio/monedas) y fecha de lanzamiento.
        title,
        releaseDate: promotionEditor.releaseDate,
        endDate: promotionEditor.endDate,
        propagate: promotionEditor.propagate,
        active: promotionEditor.active,
        priceNow: promotionEditor.isPublicFolder ? 0 : parsePromotionPrice(promotionEditor.priceNow),
        promotionTypeId: promotionEditor.isPublicFolder ? undefined : promotionEditor.promotionTypeId,
      })
      showToast('Promoción actualizada')
      setPromotionEditor(null)
      await refresh()
    } catch (e: any) {
      showToast(e?.message || 'No se pudo actualizar la promoción')
    } finally {
      setPromotionEditorSaving(false)
    }
  }

  const handleVoidPromotion = async (reason: string) => {
    if (!promotionEditor?.promotionId) return
    await voidPromotion(promotionEditor.promotionId, reason)
    setPromotionEditor(null)
    showToast('Promoción anulada — la carpeta quedó libre')
    await refresh()
  }

  // Card colapsable con los datos que declaró el comprador al pagar — para
  // que el DJ/master pueda verificarlos antes de aprobar o rechazar.
  const renderPaymentInfo = (sale: { id: string; payment?: PromotionPaymentInfo | null }) => {
    if (!sale.payment) return null
    const expanded = expandedPaymentId === sale.id
    return (
      <div className="mt-1.5">
        <button
          type="button"
          onClick={() => setExpandedPaymentId(expanded ? null : sale.id)}
          className="text-[11px] font-semibold text-xtreme-blue flex items-center gap-1"
        >
          <Icon name={expanded ? 'expand_less' : 'payments'} className="text-[13px]" />
          {expanded ? 'Ocultar datos de pago' : 'Ver datos de pago'}
        </button>
        {expanded && (
          <div className="mt-1.5 rounded-lg theme-soft border border-white/10 p-2.5 space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-gray-400">Monto</span>
              <span className="text-xs font-semibold text-xtreme-green">
                {sale.payment.bankAccount?.currency?.iso4217 || '$'} {formatAmount(sale.payment.amount)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-gray-400">Banco</span>
              <span className="text-xs font-semibold text-right truncate max-w-[60%]">
                {sale.payment.bankAccount?.bankName || sale.payment.payerBank || '—'}
              </span>
            </div>
            {sale.payment.payerBank && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-gray-400">Banco emisor</span>
                <span className="text-xs font-semibold text-right truncate max-w-[60%]">{sale.payment.payerBank}</span>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-gray-400">Referencia</span>
              <span className="text-xs font-semibold">{sale.payment.referenceNo}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-gray-400">Fecha de pago</span>
              <span className="text-xs font-semibold">{formatDateDisplay(sale.payment.paymentDate)}</span>
            </div>
          </div>
        )}
      </div>
    )
  }

  const openPromotion = (promotion: TrackPromotionItem) => {
    navigate(`/dj/promotions/${promotion.id}`)
  }

  // Un const con nombre por pestaña del detalle — mismos closures del
  // componente (canApprove, selectedPendingIds, handleDecision, etc.), solo
  // que Sonar puntúa cada función aparte, así que sacarlas de
  // renderPromotionDetailView reduce la complejidad de esa función sin
  // cambiar nada en runtime.
  const renderTracksTab = (tracks: any[], playableTracks: Track[]) =>
    tracks.length === 0 ? (
      <p className="text-sm text-gray-500">Sin pistas.</p>
    ) : (
      tracks.map((track: any, idx: number) => {
        const playable = playableTracks[idx]
        return (
          <div key={track.id || idx} className="rounded-xl theme-surface border border-white/10 p-3 flex items-center gap-3">
            <div className="w-8 h-8 rounded-full theme-soft flex items-center justify-center shrink-0">
              <Icon name="music_note" className="text-sm text-xtreme-green" />
            </div>
            <div className="flex-1 min-w-0">
              <p className={`text-sm font-semibold truncate ${playable && currentTrack?.id === playable.id ? 'text-xtreme-green' : ''}`}>{track.title}</p>
              {track.durationRaw && <p className="text-[11px] text-gray-400">{track.durationRaw}</p>}
            </div>
            {playable && (
              <button
                onClick={() => {
                  currentTrack?.id === playable.id ? togglePlay() : play(playable, playableTracks)
                }}
                className="w-9 h-9 rounded-full bg-[#202226] hover:bg-[#2a2f38] text-white flex items-center justify-center shrink-0"
                title="Reproducir / Pausar"
              >
                <Icon name={currentTrack?.id === playable.id && isPlaying ? 'pause' : 'play_arrow'} className="text-[18px]" />
              </button>
            )}
          </div>
        )
      })
    )

  const renderSoldTab = (soldSales: PromotionSaleItem[]) =>
    soldSales.length === 0 ? (
      <p className="text-sm text-gray-500">Nadie ha comprado esta promoción aún.</p>
    ) : (
      soldSales.map((sale) => (
        <div key={sale.id} className="rounded-xl theme-surface border border-white/10 p-3">
          <p className="font-semibold truncate">
            {sale.instructorUser.name} {sale.instructorUser.lastName}
            {sale.instructorUser.username ? ` · @${sale.instructorUser.username}` : ''}
          </p>
          <p className="text-[11px] font-semibold text-xtreme-green mt-0.5">Liberada</p>
          {!canViewOnlyAdminOrRootPromotion && renderPaymentInfo(sale)}
        </div>
      ))
    )

  const renderPendingTab = (pendingSales: PromotionSaleItem[]) => {
    const allPendingSelected = pendingSales.length > 0 && pendingSales.every((s) => selectedPendingIds.includes(s.id))
    if (pendingSales.length === 0) return <p className="text-sm text-gray-500">Sin compras pendientes para esta promoción.</p>
    return (
      <>
        {canApprove && pendingSales.length > 1 && (
          <div className="flex items-center justify-between gap-2 rounded-xl theme-soft border border-white/10 p-2.5 mb-1">
            <label className="flex items-center gap-2 text-xs font-semibold">
              <input
                type="checkbox"
                checked={allPendingSelected}
                onChange={(e) => setSelectedPendingIds(e.target.checked ? pendingSales.map((s) => s.id) : [])}
              />
              Seleccionar todas ({pendingSales.length})
            </label>
            {selectedPendingIds.length > 0 && (
              <div className="flex gap-2">
                <button
                  disabled={bulkWorking}
                  onClick={() => void handleBulkDecision('release', selectedPendingIds)}
                  className="btn-base btn-primary px-2.5 py-1 rounded-lg text-[11px] font-bold disabled:opacity-60"
                >
                  {bulkWorking ? 'Procesando...' : `Liberar (${selectedPendingIds.length})`}
                </button>
                <button
                  disabled={bulkWorking}
                  onClick={() => void handleBulkDecision('reject', selectedPendingIds)}
                  className="px-2.5 py-1 rounded-lg bg-red-500/20 text-red-300 text-[11px] font-bold disabled:opacity-60"
                >
                  Rechazar ({selectedPendingIds.length})
                </button>
              </div>
            )}
          </div>
        )}
        {pendingSales.map((sale) => (
          <div key={sale.id} className="rounded-xl theme-surface border border-white/10 p-3">
            <div className="flex items-start gap-2">
              {canApprove && pendingSales.length > 1 && (
                <input
                  type="checkbox"
                  className="mt-1 shrink-0"
                  checked={selectedPendingIds.includes(sale.id)}
                  onChange={() => togglePendingSelection(sale.id)}
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="font-semibold truncate">
                  {sale.instructorUser.name} {sale.instructorUser.lastName}
                  {sale.instructorUser.username ? ` · @${sale.instructorUser.username}` : ''}
                </p>
                {renderPaymentInfo(sale)}
                {canApprove && (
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
                )}
              </div>
            </div>
          </div>
        ))}
      </>
    )
  }

  // Tarjeta de detalles (título/tipo/fechas/monedas + botón Editar) — mismo
  // motivo que las pestañas: aparte, Sonar la puntúa por su cuenta.
  const renderPromotionDetailsCard = (promotion: TrackPromotionItem) => (
    <div className="px-4 mt-5">
      <div className="theme-surface rounded-2xl border border-white/10 p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs text-gray-400">Título</span>
          <span className="text-sm font-semibold text-right truncate max-w-[60%]">{promotion.title}</span>
        </div>
        {promotion.promotionType && (
          <div className="flex items-center justify-between">
            <span className="text-xs text-gray-400">Tipo de promoción</span>
            <span className="text-sm font-semibold">{promotion.promotionType.name}</span>
          </div>
        )}
        <div className="flex items-center justify-between">
          <span className="text-xs text-gray-400">Fecha de lanzamiento</span>
          <span className="text-sm font-semibold">{formatDateDisplay(promotion.releaseDate)}</span>
        </div>
        {canSeeFullDetails && (
          <>
            <div className="flex items-center justify-between">
              <span className="text-xs text-gray-400">Fecha de finalización</span>
              <span className="text-sm font-semibold">
                {promotion.endDate ? formatDateDisplay(promotion.endDate) : 'Sin fecha'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs text-gray-400">Propagada</span>
              <span className={`text-sm font-semibold ${promotion.propagate ? 'text-xtreme-green' : 'text-amber-300'}`}>
                {promotion.propagate ? 'Sí' : 'No'}
              </span>
            </div>
            {!promotion.isPublic && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-gray-400 shrink-0">Monedas</span>
                <span className="flex flex-wrap justify-end gap-1">
                  {promotion.currencies.length === 0 ? (
                    <span className="text-xs text-amber-300">Sin monedas</span>
                  ) : (
                    promotion.currencies.map((c) => (
                      <span key={c.currency.id} className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-xtreme-green/15 border border-xtreme-green/30 text-xtreme-green">
                        {c.currency.iso4217}:{' '}
                        {resolveCurrencyAmount(c) == null ? 'sin tasa vigente' : formatAmount(resolveCurrencyAmount(c))}
                      </span>
                    ))
                  )}
                </span>
              </div>
            )}
          </>
        )}
      </div>
      {canSeeFullDetails && (
        <button
          type="button"
          onClick={() => openEditPromotion(promotion)}
          className="w-full mt-3 rounded-xl border border-white/10 theme-soft text-sm font-bold py-2.5 flex items-center justify-center gap-2"
        >
          <Icon name="edit" className="text-[16px] text-xtreme-green" />
          Editar promoción
        </button>
      )}
    </div>
  )

  const renderRejectedTab = (rejectedSales: PromotionSaleItem[]) =>
    rejectedSales.length === 0 ? (
      <p className="text-sm text-gray-500">Sin compras rechazadas para esta promoción.</p>
    ) : (
      rejectedSales.map((sale) => (
        <div key={sale.id} className="rounded-xl theme-surface border border-white/10 p-3">
          <p className="font-semibold truncate">
            {sale.instructorUser.name} {sale.instructorUser.lastName}
            {sale.instructorUser.username ? ` · @${sale.instructorUser.username}` : ''}
          </p>
          <p className="text-[11px] font-semibold text-red-400 mt-0.5">Rechazada</p>
          {!canViewOnlyAdminOrRootPromotion && renderPaymentInfo(sale)}
        </div>
      ))
    )

  // Rama de detalle de una promoción — igual que las otras ramas de retorno,
  // vive en su propio const para que Sonar la puntúe aparte del componente.
  const renderPromotionDetailView = () => {
    const promotion = selectedPromotion
    if (!promotion) return null
    const soldSales = selectedSales.filter((s) => s.status === 'RELEASED')
    const pendingSales = selectedSales.filter((s) => s.status === 'PENDING')
    const rejectedSales = selectedSales.filter((s) => s.status === 'REJECTED')
    const tracks = promotion.tracks?.length
      ? promotion.tracks
      : [promotion.track]
    // Quien gestiona la promoción (dueño, admin, root o master) puede escuchar
    // la pista para verificarla — solo reproducir, sin descarga/Me Gusta/playlist.
    // El dueño DJ de una promoción creada por Admin/Root también puede reproducir,
    // aunque no pueda editarla/aprobarla (canViewOnlyAdminOrRootPromotion).
    const playableTracks: Track[] = canPlayTracks
      ? tracks.map((t) => ({
          id: t.id,
          title: t.title,
          channel: `${promotion.djUser.name} ${promotion.djUser.lastName}`.trim(),
          thumbnail: t.thumbnail || promotion.coverUrl || '',
          url: t.previewUrl || '',
          durationRaw: t.durationRaw,
        }))
      : []

    // Las carpetas públicas se entregan gratis a todos: no hay venta que gestionar,
    // así que Vendidas/Pendientes/Rechazadas solo aplica a promociones de carpeta privada.
    // Pendientes incluye las acciones de liberar/rechazar, así que exige canApprove.
    // Vendidas/Rechazadas son solo lectura: el dueño DJ de una promoción creada por
    // Admin/Root también puede verlas (canViewSoldRejectedReadOnly), aunque no apruebe.
    const canSeeSalesTabs = !promotion.isPublic && canViewSoldRejectedReadOnly
    const canSeePendingTab = canSeeFullDetails && !promotion.isPublic && canApprove
    const DETAIL_TABS: Array<{ key: DetailTab; label: string; count?: number }> = [
      { key: 'tracks', label: 'Pistas', count: tracks.length },
      ...(canSeeSalesTabs
        ? ([
            { key: 'sold', label: 'Vendidas', count: soldSales.length },
            ...(canSeePendingTab ? [{ key: 'pending', label: 'Pendientes', count: pendingSales.length }] : []),
            { key: 'rejected', label: 'Rechazadas', count: rejectedSales.length },
          ] as Array<{ key: DetailTab; label: string; count?: number }>)
        : []),
    ]
    const activeDetailTab = canSeeSalesTabs && (detailTab !== 'pending' || canSeePendingTab) ? detailTab : 'tracks'

    return (
      <div className="theme-app-bg min-h-screen pb-28">
        <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
          <button
            onClick={() => {
              // fromDjProfileId: se llegó navegando desde el perfil de un DJ, vuelve ahí.
              // Sin eso (ej. llegado por una notificación, que no setea ese state):
              // history.back() real, para no forzar siempre el Centro de Promociones
              // general cuando el usuario en realidad venía de otra pantalla.
              if (fromDjProfileId) {
                navigate(`/dj/${fromDjProfileId}`, { replace: true, state: { tab: 'promotions' } })
              } else {
                window.history.back()
              }
            }}
            className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0"
            aria-label="Volver"
          >
            <Icon name="arrow_back" />
          </button>
          <div className="flex-1 min-w-0">
            <h1 className="text-base font-bold truncate">{promotion.title}</h1>
            {canSeeFullDetails && (
              <p className="text-[11px] text-gray-400">
                {isPromotionCurrentlyActive(promotion) ? 'Activa' : 'Inactiva'} · ${formatAmount(promotion.priceNow)}
              </p>
            )}
          </div>
        </div>

        {/* Cover */}
        {promotion.coverUrl && (
          <div className="px-4 pt-4">
            <div className="w-full max-w-[220px] mx-auto aspect-square rounded-2xl overflow-hidden player-surface-strong">
              <img src={promotion.coverUrl} alt={promotion.title} className="w-full h-full object-cover" />
            </div>
          </div>
        )}

        {/* Detalles — completo si es propia o tengo permiso master; solo título,
            tipo y fecha de lanzamiento (sin editar ni datos de pago) si es una
            promoción creada por Admin/Root en la carpeta propia del DJ. */}
        {(canSeeFullDetails || canViewOnlyAdminOrRootPromotion) && renderPromotionDetailsCard(promotion)}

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
          {activeDetailTab === 'tracks' && renderTracksTab(tracks, playableTracks)}

          {/* Vendidas */}
          {activeDetailTab === 'sold' && renderSoldTab(soldSales)}

          {/* Pendientes */}
          {activeDetailTab === 'pending' && renderPendingTab(pendingSales)}

          {/* Rechazadas */}
          {activeDetailTab === 'rejected' && renderRejectedTab(rejectedSales)}
        </div>

        {promotionEditor && (
          <PromotionEditorSheet
            editor={promotionEditor}
            saving={promotionEditorSaving}
            errors={promotionEditorErrors}
            currencies={currencies}
            promotionTypes={promotionTypes}
            promotionPriceConfigs={promotionPriceConfigs}
            restrictToPricing
            onClose={() => setPromotionEditor(null)}
            onChange={(patch) => setPromotionEditor((prev) => (prev ? { ...prev, ...patch } : prev))}
            onSave={() => void savePromotionEdit()}
            canVoid={isMasterDj}
            onVoidPromotion={handleVoidPromotion}
            onToast={showToast}
          />
        )}

        {toast && (
          <div className="fixed bottom-36 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[120] fade-in-up">
            {toast}
          </div>
        )}
      </div>
    )
  }

  // ─── Selección de DJ (solo master) ───────────────────────────────────────────
  // Paso previo tipo pantalla "DJs": cada fila trae sus propios totales, así
  // que activas/inactivas/vendidas/acumulado nunca se calculan mezclando DJs.
  const renderDjSelector = () => (
      <div className="pb-28">
        <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
          <button
            onClick={() => navigate(-1)}
            className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0"
            aria-label="Volver"
          >
            <Icon name="arrow_back" />
          </button>
          <h1 className="text-lg font-bold truncate flex-1">Centro de Promociones</h1>
          <button
            type="button"
            onClick={() => void refresh()}
            className="w-9 h-9 rounded-full theme-soft flex items-center justify-center shrink-0"
            title="Actualizar"
          >
            <Icon name="refresh" className={loading ? 'animate-spin' : ''} />
          </button>
        </div>

        <div className="px-4 pt-4">
          <p className="text-xs theme-text-secondary mb-3">Selecciona un DJ para ver sus promociones.</p>
          {djSummaries.length === 0 ? (
            <p className="text-sm text-gray-500 py-10 text-center">Aún no hay promociones registradas.</p>
          ) : (
            <div className="space-y-2 list-end-safe">
              {djSummaries.map(({ djUser, kpi: djKpi }) => {
                const label = djUser.username || `${djUser.name} ${djUser.lastName}`.trim() || '?'
                return (
                  <button
                    key={djUser.id}
                    type="button"
                    onClick={() => setSearchParams({ dj: djUser.id })}
                    className="w-full flex items-center gap-3 rounded-2xl theme-surface border border-white/10 p-3 theme-pressable text-left"
                  >
                    <Avatar src={djUser.avatarUrl ? getApiUrl(djUser.avatarUrl) : ''} label={label} size={56} />
                    <div className="flex-1 min-w-0">
                      <p className="font-bold truncate">{djUser.name} {djUser.lastName}</p>
                      {djUser.username && <p className="text-xs text-gray-400 truncate">@{djUser.username}</p>}
                      <p className="text-[11px] text-gray-500 mt-0.5">
                        {djKpi.active} activa{djKpi.active === 1 ? '' : 's'} · {djKpi.soldCount} vendida{djKpi.soldCount === 1 ? '' : 's'} · ${formatAmount(djKpi.totalRevenue)}
                      </p>
                    </div>
                    <Icon name="chevron_right" className="text-gray-500 shrink-0" />
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </div>
  )

  // ─── Lista de promociones ────────────────────────────────────────────────────
  const renderPromotionsListView = () => (
    <div className="pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
        <button
          onClick={() => (isMasterDj ? setSearchParams({}) : navigate(-1))}
          className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0"
          aria-label="Volver"
        >
          <Icon name="arrow_back" />
        </button>
        <h1 className="text-lg font-bold truncate flex-1">
          {isMasterDj && selectedDjUser
            ? `${selectedDjUser.name} ${selectedDjUser.lastName}`.trim()
            : 'Centro de Promociones'}
        </h1>
      </div>

      <div className="px-4 pt-4 space-y-4">
      {/* KPI */}
      <div className="theme-surface rounded-2xl border border-white/10 p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-xs theme-text-secondary">Gestiona tus promociones y compras.</p>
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
          <div className="theme-soft rounded-xl p-2.5">Acumulado: <span className="font-bold text-xtreme-green">${formatAmount(kpi.totalRevenue)}</span></div>
        </div>
      </div>

      {/* Lista de promociones */}
      <div className="theme-surface rounded-2xl border border-white/10 p-4">
        <h2 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">
          {isMasterDj ? 'Promociones de este DJ' : 'Mis promociones'}
        </h2>
        {scopedPromotions.length === 0 ? (
          <p className="text-sm text-gray-500">Aún no {isMasterDj ? 'hay' : 'tienes'} promociones registradas.</p>
        ) : (
          <div className="space-y-2 list-end-safe">
            {scopedPromotions.map((promotion) => {
              const sales = promotionSales.filter((s) => s.promotion.id === promotion.id)
              const released = sales.filter((s) => s.status === 'RELEASED').length
              const pending = sales.filter((s) => s.status === 'PENDING').length
              const isActive = isPromotionCurrentlyActive(promotion)
              return (
                <button
                  key={promotion.id}
                  type="button"
                  onClick={() => openPromotion(promotion)}
                  className="relative w-full rounded-xl border border-white/10 p-3 theme-soft text-left theme-pressable"
                >
                  {/* Badge de origen de la carpeta: pública (verde) o privada (gris). */}
                  <span
                    className={`absolute top-1.5 right-1.5 inline-flex items-center gap-0.5 pl-1 pr-1.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase tracking-wide leading-none shadow-md ring-1 backdrop-blur-sm ${
                      promotion.isPublic
                        ? 'bg-gradient-to-r from-xtreme-green to-emerald-400 text-black ring-white/40'
                        : 'bg-gradient-to-r from-slate-700 to-slate-900 text-white ring-white/20'
                    }`}
                  >
                    <span className="material-icons text-[10px] leading-none">{promotion.isPublic ? 'public' : 'lock'}</span>
                    {promotion.isPublic ? 'Pública' : 'Privada'}
                  </span>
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
                        {promotion.tracks?.length || 0} canciones · ${formatAmount(promotion.priceNow)}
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
    </div>
  )

  if (!canAccess) {
    return (
      <div className="px-4 py-6">
        <p className="text-sm theme-text-secondary">No tienes acceso a esta sección.</p>
      </div>
    )
  }
  if (selectedPromotion) return renderPromotionDetailView()
  if (isMasterDj && !selectedDjId) return renderDjSelector()
  return renderPromotionsListView()
}
