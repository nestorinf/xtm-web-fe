import { useEffect, useMemo, useRef, useState } from 'react'
import Backdrop from '../components/Backdrop'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { useLibraryStore } from '../stores/libraryStore'
import { usePlayerStore } from '../stores/playerStore'
import type { DjSharedPlaylist, DjSoldPlaylist, TrackPromotionItem, PromotionPaymentInfo } from '../stores/libraryStore'
import DjFolderPickerSheet from '../components/DjFolderPickerSheet'
import PromotionEditorSheet, { type PromotionEditorErrors } from '../components/PromotionEditorSheet'
import PurchasePromotionSheet from '../components/PurchasePromotionSheet'
import PromotionDetailSheet from '../components/PromotionDetailSheet'
import type { PromotionEditorState } from '../utils/promotionHelpers'
import { AVATAR_ACCEPT_ATTR, avatarValidationMessage, validateAvatarFile } from '../utils/imageFile'
import { parsePromotionPrice, formatAmount, formatDateDisplay, promotionHasPurchasableCurrency, toLocalDateInputValue } from '../utils/promotionHelpers'
import { SkeletonCardGrid } from '../components/Skeleton'
import { getApiUrl } from '../config'
import Avatar from '../components/Avatar'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

// El feed combinado de "compartidas" (shares + carpetas públicas + compras liberadas)
// puede listar la misma carpeta más de una vez con un id distinto por fila
// (share.id, "public_X", "promotion_purchase_X"). El id real de la carpeta
// siempre viaja en `playlistId` cuando viene de ese feed — se usa para
// deduplicar antes de ofrecerlas como opciones al crear una promoción.
function dedupeFoldersByRealId<T extends { id: string; playlistId?: string }>(folders: T[]): T[] {
  const seen = new Set<string>()
  const result: T[] = []
  for (const folder of folders) {
    const realId = String(folder.playlistId ?? folder.id)
    if (seen.has(realId)) continue
    seen.add(realId)
    result.push({ ...folder, id: realId })
  }
  return result
}

const PAGE_SIZE = 4

type Tab = 'public' | 'private' | 'promotions' | 'purchased' | 'release'

// Mensaje de "sin resultados" por pestaña. Extraído del ternario anidado
// dentro de renderTabContent para acotar su complejidad; los textos son
// idénticos a los originales.
const resolveEmptyMessage = (tab: Tab, isOwnProfile: boolean): string => {
  if (tab === 'public') {
    return isOwnProfile ? 'No hay carpetas públicas de otros DJs aún.' : 'Este DJ no tiene carpetas públicas disponibles para ti.'
  }
  if (tab === 'private') {
    return isOwnProfile ? 'No tienes carpetas privadas aún.' : 'No tienes carpetas privadas compartidas por este DJ.'
  }
  if (tab === 'purchased') return 'Aún no has comprado promociones de este DJ.'
  return isOwnProfile ? 'No tienes promociones aún.' : 'Sin promociones activas de este DJ.'
}

export default function DjProfile() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const authUser = useAuthStore((s) => s.user)
  const refreshSession = useAuthStore((s) => s.refreshSession)
  const isDj = authUser?.role === 'DJ'
  const isOwnProfile = isDj && String(authUser?.id) === String(id)

  // Instructor/admin: datos compartidos por el DJ
  const djSharedPlaylists = useLibraryStore((s) => s.djSharedPlaylists)
  const activePromotions = useLibraryStore((s) => s.activePromotions)
  const djsDirectory = useLibraryStore((s) => s.djsDirectory)
  const fetchDjSharedPlaylists = useLibraryStore((s) => s.fetchDjSharedPlaylists)
  const fetchActivePromotions = useLibraryStore((s) => s.fetchActivePromotions)
  const fetchDjsDirectory = useLibraryStore((s) => s.fetchDjsDirectory)
  const buyPromotionTrack = useLibraryStore((s) => s.buyPromotionTrack)
  const getPromotionById = useLibraryStore((s) => s.getPromotionById)
  const purchasedPromotionsStore = useLibraryStore((s) => s.purchasedPromotions)
  const fetchPurchasedPromotions = useLibraryStore((s) => s.fetchPurchasedPromotions)

  // DJ: sus propias carpetas y promociones
  const djSoldPlaylists = useLibraryStore((s) => s.djSoldPlaylists)
  const myPromotions = useLibraryStore((s) => s.myPromotions)
  const fetchDjSoldPlaylists = useLibraryStore((s) => s.fetchDjSoldPlaylists)
  const fetchMyPromotions = useLibraryStore((s) => s.fetchMyPromotions)
  const promotionSales = useLibraryStore((s) => s.promotionSales)
  const fetchPromotionSales = useLibraryStore((s) => s.fetchPromotionSales)
  const releasePromotionPurchase = useLibraryStore((s) => s.releasePromotionPurchase)
  const rejectPromotionPurchase = useLibraryStore((s) => s.rejectPromotionPurchase)

  const createEmptyDjSoldPlaylist = useLibraryStore((s) => s.createEmptyDjSoldPlaylist)
  const createPromotion = useLibraryStore((s) => s.createPromotion)
  const updatePromotion = useLibraryStore((s) => s.updatePromotion)
  const currencies = useLibraryStore((s) => s.currencies)
  const fetchCurrencies = useLibraryStore((s) => s.fetchCurrencies)
  const promotionTypes = useLibraryStore((s) => s.promotionTypes)
  const fetchPromotionTypes = useLibraryStore((s) => s.fetchPromotionTypes)
  const promotionPriceConfigs = useLibraryStore((s) => s.promotionPriceConfigs)
  const fetchPromotionPriceConfigs = useLibraryStore((s) => s.fetchPromotionPriceConfigs)
  const togglePromotionPropagate = useLibraryStore((s) => s.togglePromotionPropagate)
  const voidPromotion = useLibraryStore((s) => s.voidPromotion)

  const permissions = authUser?.permissions ?? []
  const fetchActivePermissionNames = useAuthStore((s) => s.fetchActivePermissionNames)
  const isAdminOrRoot = authUser?.role === 'ADMINISTRADOR' || authUser?.role === 'ROOT'
  // Sin bypass por rol: Admin/Root necesitan el permiso explícito igual que un DJ.
  const isMasterDj = permissions.includes('dj_master_access')
  // Gestión de carpetas dividida por visibilidad — mismo permiso que enforce el backend.
  const canCreateCarpetaPublic = isMasterDj || permissions.includes('dj_folder_public_manage')
  const canCreateCarpetaPrivate = isMasterDj || permissions.includes('dj_folder_private_manage')
  const canCreateCarpeta = canCreateCarpetaPublic || canCreateCarpetaPrivate
  // Creando en el perfil de OTRO DJ, el backend solo respeta el ownerUserId
  // enviado (para atribuir la carpeta a ESE DJ) cuando el creador tiene
  // dj_master_access — dj_folder_public_manage/private_manage a secas alcanza
  // solo para gestionar el propio perfil. Sin este distingo, el botón se
  // mostraba igual y la carpeta terminaba creándose silenciosamente a nombre
  // del admin/master en vez del DJ visitado.
  const canCreateCarpetaPublicForTarget = isOwnProfile ? canCreateCarpetaPublic : isMasterDj
  const canCreateCarpetaPrivateForTarget = isOwnProfile ? canCreateCarpetaPrivate : isMasterDj
  // dj_promotion_manage es el único permiso que el backend exige para crear/editar
  // promociones (dj_promotion_create es legacy y nunca se aplicó server-side).
  const canCreatePromotion = permissions.includes('dj_promotion_manage')
  // DJ viendo su propio perfil, o quien tenga dj_master_access gestionando el
  // de cualquier DJ: pueden ver y resolver compras pendientes de liberación.
  const canSeeReleaseTab = isOwnProfile || isMasterDj

  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isExpanded = usePlayerStore((s) => s.isExpanded)
  const hasMiniPlayer = !!currentTrack && !isExpanded

  const [buyingPromotionId, setBuyingPromotionId] = useState<string | null>(null)
  const [purchaseSheetPromotion, setPurchaseSheetPromotionState] = useState<TrackPromotionItem | null>(null)
  const [detailPromotion, setDetailPromotionState] = useState<TrackPromotionItem | null>(null)
  // Acción en curso por fila: guarda el id de la compra Y la acción (liberar/rechazar)
  // para que el spinner salga SOLO en el botón que se pulsó, no en ambos.
  const [workingPurchase, setWorkingPurchase] = useState<{ id: string; action: 'release' | 'reject' } | null>(null)
  const [expandedPaymentId, setExpandedPaymentId] = useState<string | null>(null)
  const [bulkWorking, setBulkWorking] = useState(false)
  const [toast, setToast] = useState('')
  // Solo se usa justo después de subir un avatar nuevo, para verlo al instante sin
  // esperar a que se refresquen carpetas/promociones. El resto del tiempo se usa
  // djUser.avatarUrl (ya viene versionado por el backend), así el navegador
  // reutiliza el mismo cache HTTP que usan DjsList/FollowUsers para ese avatar.
  const [avatarOverrideQuery, setAvatarOverrideQuery] = useState<string | null>(null)
  const [avatarUploading, setAvatarUploading] = useState(false)
  const avatarInputRef = useRef<HTMLInputElement | null>(null)
  const authToken = useAuthStore((s) => s.token)
  const [tab, setTab] = useState<Tab>(
    () => ((location.state as { tab?: Tab } | null)?.tab) || 'public'
  )
  const [expanded, setExpanded] = useState<Record<Tab, boolean>>({ public: false, private: false, promotions: false, purchased: false, release: false })
  const [createMenuOpen, setCreateMenuOpen] = useState(false)

  type CreateKind = 'public' | 'private'
  const [createSheet, setCreateSheet] = useState<CreateKind | null>(null)
  const [createName, setCreateName] = useState('')
  const [createCoverFile, setCreateCoverFile] = useState<File | null>(null)
  const [createCoverPreview, setCreateCoverPreview] = useState('')
  const [createTargetDjId, setCreateTargetDjId] = useState<string>('')
  const [creating, setCreating] = useState(false)
  const [sheetSwipeY, setSheetSwipeY] = useState(0)
  const [sheetDragging, setSheetDragging] = useState(false)
  const sheetStartYRef = useRef<number | null>(null)

  // Flujo de creación de promoción (2 pasos)
  const [promotionPickerOpen, setPromotionPickerOpen] = useState(false)
  const [promotionEditor, setPromotionEditor] = useState<PromotionEditorState | null>(null)
  const [promotionEditorSaving, setPromotionEditorSaving] = useState(false)
  const [promotionEditorErrors, setPromotionEditorErrors] = useState<PromotionEditorErrors>({})

  const [contentLoading, setContentLoading] = useState(true)

  useEffect(() => {
    setContentLoading(true)
    const tasks: Promise<any>[] = [fetchActivePermissionNames()]
    if (isOwnProfile) {
      // En el propio perfil siempre se ven solo los registros propios — incluso
      // para un master, que gestiona el contenido de otros DJs entrando al
      // perfil de ESE DJ (rama de abajo), no mezclándolo en el suyo.
      tasks.push(fetchDjSoldPlaylists(), fetchMyPromotions())
      // Garantiza que los permisos del JWT estén actualizados al abrir el perfil
      void refreshSession().catch(() => null)
    } else {
      tasks.push(fetchDjSharedPlaylists(), fetchActivePromotions(), fetchDjsDirectory())
      // Trae mis promociones también aquí para reconocer cuáles son mías cuando
      // veo el perfil de otro DJ (p. ej. una promoción que yo creé sobre su carpeta).
      tasks.push(fetchMyPromotions())
    }
    // Quién puede liberar compras necesita el detalle de compradores (instructorUser),
    // que getActivePromotions no trae (solo expone la compra del propio instructor).
    // scope=all para un master: sin esto, promotionSales solo trae ventas cuyo
    // djUserId sea el propio (admin/root nunca son dueños literales de una
    // promoción), y "Liberar" queda vacío aunque releaseScopePromotionIds sí
    // apunte correctamente al DJ que se está viendo.
    if (canSeeReleaseTab) {
      tasks.push(fetchPromotionSales(isMasterDj ? 'all' : undefined))
    }
    if (isOwnProfile) {
      tasks.push(fetchCurrencies(), fetchPromotionPriceConfigs())
    }
    // Los tipos de promoción se necesitan siempre que se pueda abrir "Crear promoción"
    // desde esta pantalla, no solo en el perfil propio: un master/admin también crea
    // promociones entrando al perfil de OTRO DJ (rama isOwnProfile=false de arriba).
    tasks.push(fetchPromotionTypes())
    // Tab "Compradas": fuente dedicada que no depende de que la promoción siga
    // activa/propagada/en fecha (a diferencia de activePromotions, que las filtra).
    if (authUser?.role === 'INSTRUCTOR') {
      tasks.push(fetchPurchasedPromotions())
    }
    void Promise.allSettled(tasks).then(() => setContentLoading(false))
  }, [isOwnProfile, isMasterDj, canSeeReleaseTab, authUser?.role, fetchDjSharedPlaylists, fetchActivePromotions, fetchDjSoldPlaylists, fetchMyPromotions, fetchPromotionSales, fetchPurchasedPromotions, fetchActivePermissionNames, refreshSession, fetchDjsDirectory, fetchCurrencies, fetchPromotionTypes])

  // Datos para perfil propio del DJ
  const ownPrivateFolders = useMemo(
    () => djSoldPlaylists.filter((pl) => !pl.isPublic),
    [djSoldPlaylists]
  )
  const ownPublicFolders = useMemo(
    () => djSoldPlaylists.filter((pl) => pl.isPublic) as unknown as DjSharedPlaylist[],
    [djSoldPlaylists]
  )
  // En el propio perfil siempre se ven solo los registros propios, sean de un
  // DJ normal o de un master (que gestiona otros DJs entrando a SU perfil).
  const othersPublicFolders = ownPublicFolders
  const masterPrivateFolders = ownPrivateFolders
  const masterPromotions = myPromotions

  // Datos para instructor/admin viendo perfil de un DJ. Dedupeado por id real
  // (playlistId) — el feed combinado puede listar la misma carpeta más de una
  // vez con un id distinto por fila (share.id, "public_X", "promotion_purchase_X"),
  // y esta última aparece justo al liberar una compra: sin dedup, la carpeta
  // se veía duplicada en el perfil del DJ apenas se liberaba su promoción.
  const publicFolders = useMemo(
    () => dedupeFoldersByRealId(djSharedPlaylists.filter((pl) => pl.isPublic && String(pl.djUser.id) === String(id))),
    [djSharedPlaylists, id]
  )
  const privateFolders = useMemo(
    () => dedupeFoldersByRealId(djSharedPlaylists.filter((pl) => !pl.isPublic && String(pl.djUser.id) === String(id))),
    [djSharedPlaylists, id]
  )
  const promotions = useMemo(
    () => activePromotions.filter((p) => String(p.djUser.id) === String(id)),
    [activePromotions, id]
  )
  // Las que el instructor ya compró (pendiente de revisión o liberada) tienen su
  // propia tab "Compradas" — viene de un endpoint dedicado que no depende de que la
  // promoción siga activa/propagada/en fecha (a diferencia de activePromotions).
  // Si el DJ rechazó la compra, vuelve a "Promociones" para poder recomprarla.
  const purchasedPromotions = useMemo(
    () => purchasedPromotionsStore.filter(
      (p) => String(p.djUser.id) === String(id) && p.purchase?.status !== 'REJECTED'
    ),
    [purchasedPromotionsStore, id]
  )
  const browsablePromotions = promotions

  // Compras pendientes de liberar: en el propio perfil, TODAS las que administro
  // (el backend ya limita `promotionSales` a lo gestionable — por djUserId, o todo si
  // soy master con scope=all); en el perfil de OTRO DJ, solo las de ese DJ.
  //
  // Se filtra por `s.promotion.djUser.id` (dato propio de cada venta), NO por presencia
  // en myPromotions/activePromotions: esas listas se recargan tras liberar y, si la
  // promoción dejaba de aparecer en ellas por cualquier motivo, TODAS las filas
  // pendientes desaparecían de golpe aunque quedaran compras PENDING sin liberar.
  // La venta PENDING es autoritativa por sí sola; su liberación es 1 a 1.
  const pendingReleaseSales = useMemo(
    () =>
      promotionSales.filter(
        (s) =>
          s.status === 'PENDING' &&
          (isOwnProfile || String(s.promotion.djUser?.id || '') === String(id))
      ),
    [promotionSales, isOwnProfile, id]
  )

  const isInstructorViewer = authUser?.role === 'INSTRUCTOR'
  const displayPublic = isOwnProfile ? othersPublicFolders : publicFolders
  const displayPrivate = isOwnProfile ? masterPrivateFolders : privateFolders
  const displayPromotions = isOwnProfile ? masterPromotions : browsablePromotions

  const djUser = isOwnProfile
    ? authUser
      ? { id: Number(authUser.id), name: authUser.name, lastName: authUser.lastName, username: authUser.username, avatarUrl: (authUser as any).avatarUrl }
      : null
    : publicFolders[0]?.djUser
    || privateFolders[0]?.djUser
    || promotions[0]?.djUser
    || djsDirectory.find((u) => String(u.id) === String(id))
  const label = djUser ? (djUser as any).username || `${djUser.name} ${(djUser as any).lastName || ''}`.trim() || '?' : '?'

  const TABS: Array<{ key: Tab; label: string; count: number }> = [
    { key: 'public', label: 'Públicas', count: displayPublic.length },
    { key: 'private', label: 'Privadas', count: displayPrivate.length },
    { key: 'promotions', label: 'Promociones', count: displayPromotions.length },
    ...(isInstructorViewer ? [{ key: 'purchased' as Tab, label: 'Compradas', count: purchasedPromotions.length }] : []),
    ...(canSeeReleaseTab ? [{ key: 'release' as Tab, label: 'Por liberar', count: pendingReleaseSales.length }] : []),
  ]

  const showToast = (message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 2200)
  }

  useEffect(() => {
    setAvatarOverrideQuery(null)
  }, [id])

  // Los sheets de promoción (detalle, compra) son overlays locales, no rutas —
  // sin esto, el botón atrás del navegador saltaba directo fuera de /dj/:id
  // en vez de cerrar el sheet primero. Mismo patrón pushState/popstate que
  // Library.tsx usa para sus capas (openCollection/closeCollectionLayer).
  const promotionSheetOpenRef = useRef(false)
  const pushPromotionSheetHistory = () => {
    if (promotionSheetOpenRef.current) return
    promotionSheetOpenRef.current = true
    try {
      window.history.pushState({ ...(window.history.state || {}), xtmPromotionSheet: true }, '')
    } catch {}
  }
  const setDetailPromotion = (promotion: TrackPromotionItem | null) => {
    if (promotion) pushPromotionSheetHistory()
    setDetailPromotionState(promotion)
  }
  const setPurchaseSheetPromotion = (promotion: TrackPromotionItem | null) => {
    if (promotion) pushPromotionSheetHistory()
    setPurchaseSheetPromotionState(promotion)
  }
  const closePromotionSheets = () => {
    setDetailPromotionState(null)
    setPurchaseSheetPromotionState(null)
  }
  // Consume la entrada de historial que abrió el sheet; el popstate handler
  // de arriba es quien realmente limpia el estado (igual patrón que
  // closeCollectionLayer en Library.tsx).
  const closePromotionSheetLayer = () => {
    if (!promotionSheetOpenRef.current) return
    window.history.back()
  }

  useEffect(() => {
    const onPop = () => {
      if (!promotionSheetOpenRef.current) return
      promotionSheetOpenRef.current = false
      closePromotionSheets()
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  // Disparado por App.tsx justo antes de navegar a otra sección (ej. abrir el
  // panel de "Perfil") — a diferencia de closePromotionSheetLayer, esto NO usa
  // window.history.back() (es asíncrono: no alcanza a cerrarse antes de que
  // App.tsx siga con su propio navigate). En su lugar colapsa la entrada del
  // sheet in-place con replaceState, sin disparar popstate ni navegación real,
  // para que esa entrada quede "limpia" y un futuro atrás no aterrice en una
  // capa ya cerrada — evita que el sheet + el panel apilen dos entradas sobre
  // la pantalla anterior real.
  useEffect(() => {
    const onCloseLocalLayers = () => {
      if (!promotionSheetOpenRef.current) return
      promotionSheetOpenRef.current = false
      try {
        const { xtmPromotionSheet, ...rest } = (window.history.state || {}) as Record<string, unknown>
        window.history.replaceState(rest, '')
      } catch {}
      closePromotionSheets()
    }
    window.addEventListener('xtm:close-local-layers', onCloseLocalLayers)
    return () => window.removeEventListener('xtm:close-local-layers', onCloseLocalLayers)
  }, [])

  // Deep-link desde una notificación de promoción ("Ver"): abre directo la
  // pantalla de detalle de esa promoción en el perfil del DJ, para todos los
  // roles (openPromotionFromNotification en App.tsx navega aquí con esto).
  // No se reemplaza/limpia el state con un navigate extra: eso generaba una
  // entrada de historial "fantasma" que rompía el botón atrás (el sheet
  // quedaba abierto tapando el perfil y una navegación posterior al mismo
  // /dj/:id, sin state nuevo, no lo cerraba). Una key por navegación evita
  // reabrir el sheet en cada re-render sin necesidad de tocar el historial.
  const handledOpenPromotionKeyRef = useRef<string | null>(null)
  useEffect(() => {
    const state = (location.state || {}) as { openPromotionId?: string }
    const promotionId = String(state.openPromotionId || '').trim()
    if (!promotionId) return
    if (handledOpenPromotionKeyRef.current === location.key) return
    handledOpenPromotionKeyRef.current = location.key
    void (async () => {
      const promotion = await getPromotionById(promotionId).catch(() => null)
      if (promotion) setDetailPromotion(promotion)
    })()
  }, [location.key, location.state])

  // El panel de "Perfil" (?panel=account) se abre como overlay por encima de
  // esta pantalla, sin desmontarla (sigue siendo /dj/:id de fondo) — así que
  // los sheets locales abiertos (detalle de promoción, compra, editor) no se
  // cierran solos y quedan visibles/atascados detrás al volver. Se cierran
  // explícitamente al detectar que el panel se abrió.
  useEffect(() => {
    if (searchParams.get('panel') !== 'account') return
    // No se usa window.history.back() acá: el usuario avanzó hacia adelante a
    // ?panel=account, así que retroceder el historial deshacería esa
    // navegación. Solo se limpia el estado local — la entrada de historial
    // del sheet queda inerte (un futuro "atrás" del panel cae en ella sin
    // reabrir nada, porque el estado ya está en null).
    promotionSheetOpenRef.current = false
    closePromotionSheets()
    setPromotionEditor(null)
  }, [searchParams])

  const canEditAvatar = !isOwnProfile && !!djUser?.id && (permissions.includes('gen_users_edit') || isMasterDj)

  const handleAvatarPick = async (file: File | null) => {
    if (!file || !djUser?.id) return
    const validationError = validateAvatarFile(file)
    if (validationError) {
      showToast(avatarValidationMessage(validationError))
      return
    }
    setAvatarUploading(true)
    try {
      const form = new FormData()
      form.append('avatar', file)
      const res = await fetch(getApiUrl(`/auth/users/${djUser.id}/avatar`), {
        method: 'POST',
        headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
        body: form,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'No se pudo subir el avatar')
      setAvatarOverrideQuery(`?v=${Date.now()}`)
      showToast('Avatar actualizado')
    } catch (e: any) {
      showToast(e?.message || 'No se pudo subir el avatar')
    } finally {
      setAvatarUploading(false)
    }
  }

  const closeCreateSheet = () => {
    setCreateSheet(null)
    setCreateName('')
    setCreateCoverFile(null)
    setCreateCoverPreview('')
    setCreateTargetDjId('')
    setSheetSwipeY(0)
    setSheetDragging(false)
    sheetStartYRef.current = null
  }

  const openCreateSheet = (kind: CreateKind) => {
    setCreateMenuOpen(false)
    setCreateName('')
    setCreateCoverFile(null)
    setCreateCoverPreview('')
    // Si es mi propio perfil (DJ), por defecto creo para mí mismo. Si no (Admin/Root
    // o master viendo este perfil), por defecto creo para el DJ que estoy viendo.
    setCreateTargetDjId(isOwnProfile ? (authUser?.id ? String(authUser.id) : '') : (id || ''))
    setCreateSheet(kind)
  }

  const onSheetTouchStart = (e: React.TouchEvent) => {
    sheetStartYRef.current = e.touches[0]?.clientY ?? null
    setSheetDragging(true)
  }

  const onSheetTouchMove = (e: React.TouchEvent) => {
    const start = sheetStartYRef.current
    if (start == null) return
    const el = e.currentTarget as HTMLDivElement
    const dy = (e.touches[0]?.clientY ?? start) - start
    if (dy <= 0 || el.scrollTop > 0) {
      if (sheetSwipeY !== 0) setSheetSwipeY(0)
      return
    }
    setSheetSwipeY(Math.min(dy, 260))
  }

  const onSheetTouchEnd = () => {
    const offset = sheetSwipeY
    setSheetDragging(false)
    setSheetSwipeY(0)
    sheetStartYRef.current = null
    if (offset > 110) closeCreateSheet()
  }

  const handleCreate = async () => {
    const name = createName.trim()
    if (!name || creating) return
    // createTargetDjId ya viene fijado por openCreateSheet: el propio DJ en
    // su perfil, o el DJ visitado si es master/admin gestionando el de otro.
    const targetOwnerId = createTargetDjId || (authUser?.id ? String(authUser.id) : undefined)
    setCreating(true)
    try {
      const newPlaylistId = await createEmptyDjSoldPlaylist(name, createSheet === 'public', createCoverFile, targetOwnerId)
      showToast('Carpeta creada')
      closeCreateSheet()
      if (newPlaylistId && targetOwnerId) {
        const visibility = createSheet === 'public' ? 'public' : 'private'
        navigate(`/dj/${targetOwnerId}/folder/${visibility}/${newPlaylistId}`)
      }
    } catch (e: any) {
      showToast(e?.message || 'No se pudo crear')
    } finally {
      setCreating(false)
    }
  }

  // "Crear promoción" siempre abre un formulario en blanco, aunque la carpeta ya
  // tenga una promoción previa (activa o detenida) — decisión explícita: si se
  // guarda, se crea una promoción nueva en vez de reutilizar/editar la anterior.
  const openPromotionForFolder = (folder: DjSoldPlaylist) => {
    setPromotionPickerOpen(false)
    setPromotionEditorErrors({})
    // Recarga sin filtro: si antes se visitó la administración de precios
    // (que sí filtra por tipo, pisando este mismo store global), aquí se
    // necesitan los precios de TODOS los tipos, no solo el último filtrado.
    void fetchPromotionPriceConfigs()
    // Carpetas propias (DjSoldPlaylist) usan `id` como el id real de la carpeta.
    // Carpetas de otros DJs (DjSharedPlaylist, vistas por master/admin) traen `id`
    // del share/promotion-purchase (ej. "public_45") y el id real de la carpeta
    // va en `playlistId` — hay que preferir ese campo cuando esté presente.
    const playlistId = String((folder as any).playlistId ?? folder.id).trim()
    const djTrackId = String(folder.tracks[0]?.trackId || '').trim()
    // Día LOCAL: con toISOString() una promoción creada de noche (UTC ya en el día
    // siguiente) nacía con releaseDate en el futuro y no la veía nadie.
    const today = toLocalDateInputValue(new Date())
    const isPublicFolder = !!folder.isPublic
    setPromotionEditor({
      mode: 'create',
      promotionId: undefined,
      djSoldPlaylistId: playlistId,
      djSoldTrackId: djTrackId || undefined,
      isPublicFolder,
      title: '',
      releaseDate: today,
      endDate: '',
      // Carpeta pública: se propaga a todos por defecto (la promoción es gratuita).
      propagate: isPublicFolder,
      active: true,
      priceNow: '0,00',
      currencyIds: [],
      promotionTypeId: '',
      coverFile: null,
      coverPreview: folder.coverUrl || '',
      originalTitle: '',
      originalReleaseDate: today,
      originalEndDate: '',
      originalPriceNow: 0,
    })
  }

  const savePromotionEditor = async () => {
    if (!promotionEditor) return
    const title = promotionEditor.title.trim()
    const coverPreview = String(promotionEditor.coverPreview || '').trim()
    const missingCover =
      (promotionEditor.mode === 'create' && !promotionEditor.coverFile) ||
      (promotionEditor.mode === 'edit' && !promotionEditor.coverFile && !coverPreview)

    const nextErrors: PromotionEditorErrors = {
      title: !title ? 'El campo título es obligatorio' : undefined,
      cover: missingCover ? 'El cover es obligatorio' : undefined,
      releaseDate: !promotionEditor.releaseDate ? 'La fecha de lanzamiento es obligatoria' : undefined,
      // Carpeta pública: gratis, sin tipo ni precio. Privada: el precio y las
      // monedas se resuelven por Tipo de promoción, no a mano.
      promotionTypeId: !promotionEditor.isPublicFolder && !promotionEditor.promotionTypeId
        ? 'Selecciona un tipo de promoción'
        : undefined,
    }
    setPromotionEditorErrors(nextErrors)
    if (Object.values(nextErrors).some(Boolean)) return

    setPromotionEditorSaving(true)
    try {
      const payload = {
        title,
        releaseDate: promotionEditor.releaseDate,
        endDate: promotionEditor.endDate,
        propagate: !!promotionEditor.propagate,
        active: !!promotionEditor.active,
        priceNow: promotionEditor.isPublicFolder ? 0 : parsePromotionPrice(promotionEditor.priceNow),
        promotionTypeId: promotionEditor.isPublicFolder ? undefined : promotionEditor.promotionTypeId,
        coverFile: promotionEditor.coverFile,
      }
      if (promotionEditor.mode === 'edit' && promotionEditor.promotionId) {
        await updatePromotion(promotionEditor.promotionId, payload)
        showToast('Promoción actualizada')
      } else {
        await createPromotion({
          ...payload,
          djSoldPlaylistId: promotionEditor.djSoldPlaylistId,
          djSoldTrackId: promotionEditor.djSoldTrackId,
        })
        showToast('Promoción creada')
      }
      await fetchMyPromotions()
      setPromotionEditor(null)
    } catch (e: any) {
      showToast(e?.message || 'No se pudo guardar la promoción')
    } finally {
      setPromotionEditorSaving(false)
    }
  }

  const stopPromotion = async () => {
    if (!promotionEditor?.promotionId) return
    try {
      await togglePromotionPropagate(promotionEditor.promotionId, { propagate: false, active: false })
      await fetchMyPromotions()
      setPromotionEditor((prev) => prev ? { ...prev, propagate: false, active: false } : prev)
      showToast('Promoción detenida')
    } catch (e: any) {
      showToast(e?.message || 'No se pudo detener la promoción')
    }
  }

  const handleVoidPromotion = async (reason: string) => {
    if (!promotionEditor?.promotionId) return
    await voidPromotion(promotionEditor.promotionId, reason)
    setPromotionEditor(null)
    showToast('Promoción anulada — la carpeta quedó libre')
  }

  // Carpetas disponibles para promover (con o sin pistas).
  const foldersForPromotion = useMemo(() => {
    // Viendo el perfil de un DJ específico (incluye a Admin/Root y a un master
    // gestionando a otro DJ): solo las carpetas públicas y privadas de ESE DJ,
    // deduplicadas (el feed combinado puede repetir la misma carpeta con ids distintos).
    const all = !isOwnProfile
      ? (dedupeFoldersByRealId([...publicFolders, ...privateFolders]) as unknown as DjSoldPlaylist[])
      // En el propio perfil siempre son solo las carpetas propias — un master
      // crea promociones para otro DJ entrando al perfil de ESE DJ (rama de arriba).
      : djSoldPlaylists
    // Una carpeta que ya tiene una promoción (activa o no) no se ofrece de
    // nuevo: crear otra sobre la misma carpeta duplicaría/confundiría al DJ.
    return all.filter((folder) => !folder.hasPromotion)
  }, [isOwnProfile, publicFolders, privateFolders, djSoldPlaylists])

  const openFolder = (folder: DjSharedPlaylist | DjSoldPlaylist) => {
    const isOwnFolder = djSoldPlaylists.some((pl) => String(pl.id) === String(folder.id))
    if (isOwnFolder && authUser?.id) {
      const visibility = folder.isPublic ? 'public' : 'private'
      navigate(`/dj/${authUser.id}/folder/${visibility}/${folder.id}`)
      return
    }
    const playlistId = (folder as DjSharedPlaylist).playlistId || folder.id
    // Admin/Root y un master gestionando el perfil de este DJ pueden subir/editar
    // ahí mismo; cualquier otro viewer (instructor, DJ sin master) solo escucha.
    const canManageOthersFolder = isAdminOrRoot || isMasterDj
    navigate('/library', {
      state: {
        openDjPlaylistId: playlistId,
        readOnly: !canManageOthersFolder,
        // hidePlayback = vista previa sin acceso real (oculta descargar y el menu
        // de "..." de cada pista). Se decide por `canPlay`, que es lo que el backend
        // resuelve segun la comparticion; usar `!isPublic` ocultaba las acciones en
        // TODA carpeta privada, incluso cuando el viewer si tenia acceso a ella.
        hidePlayback: isOwnProfile ? false : (folder as DjSharedPlaylist).canPlay === false,
        fromSection: 'djs',
        backToDjProfileId: id,
        backToDjProfileTab: folder.isPublic ? 'public' : 'private',
      },
    })
  }

  const openPromotion = (promotion: TrackPromotionItem) => {
    // Admin/Root, y un DJ viendo su propio perfil o con permiso master: pantalla
    // de gestión (`DjPromotions`, deep-link real vía URL, nunca biblioteca).
    // Un DJ sin master navegando el perfil de OTRO DJ (gen_djs_directory_view)
    // no gestiona esa promoción, solo la puede comprar si tiene el permiso —
    // mismo flujo de vista previa/compra que un instructor.
    const isManagementViewer =
      authUser?.role === 'ADMINISTRADOR' ||
      authUser?.role === 'ROOT' ||
      (isDj && (isOwnProfile || isMasterDj))
    if (isManagementViewer) {
      navigate(`/dj/promotions/${promotion.id}`, { state: { fromDjProfileId: id } })
      return
    }
    // Instructor, o DJ comprando la promoción de otro DJ: vista previa (cover,
    // precio, tasa y botón de compra), sin exponer el buscador/listado libre
    // de la carpeta subyacente. Si la compra ya está liberada, el propio sheet
    // habilita play/crossfade/acciones sobre las pistas.
    setDetailPromotion(promotion)
  }

  const handleBuyPromotion = async (promotion: TrackPromotionItem) => {
    if (buyingPromotionId) return
    setBuyingPromotionId(promotion.id)
    try {
      await buyPromotionTrack(promotion.id)
      showToast('Compra enviada, espera la aprobación del DJ')
      await Promise.all([fetchActivePromotions(), fetchPurchasedPromotions()])
      setTab('purchased')
    } catch (e: any) {
      showToast(e?.message || 'No se pudo comprar la pista')
    } finally {
      setBuyingPromotionId(null)
    }
  }

  const handleReleaseDecision = async (saleId: string, action: 'release' | 'reject') => {
    if (workingPurchase) return
    // El spinner queda anclado al botón exacto que se pulsó (id + acción).
    setWorkingPurchase({ id: saleId, action })
    try {
      if (action === 'release') {
        await releasePromotionPurchase(saleId)
        showToast('Pista liberada')
      } else {
        await rejectPromotionPurchase(saleId)
        showToast('Compra rechazada')
      }
      // La fila NO se oculta de golpe: se mantiene con su spinner hasta que el refetch
      // la retira de forma natural (ya no vuelve como PENDING). Como estaba atenuada
      // durante la carga, esa salida se percibe suave, no como un salto. Mismo scope que
      // la carga inicial — como master hay que re-pedir 'all', si no el refetch traería
      // solo las ventas propias.
      await Promise.all([fetchPromotionSales(isMasterDj ? 'all' : undefined), fetchActivePromotions()])
    } catch (e: any) {
      showToast(e?.message || 'No se pudo procesar la compra')
    } finally {
      setWorkingPurchase(null)
    }
  }

  const handleBulkRelease = async (ids: string[]) => {
    if (!ids.length || bulkWorking) return
    setBulkWorking(true)
    try {
      const results = await Promise.allSettled(ids.map((id) => releasePromotionPurchase(id)))
      const failed = results.filter((r) => r.status === 'rejected').length
      const ok = ids.length - failed
      showToast(failed === 0 ? `${ok} compra(s) liberadas` : `${ok} de ${ids.length} procesadas (${failed} falló)`)
      await Promise.all([fetchPromotionSales(isMasterDj ? 'all' : undefined), fetchActivePromotions()])
    } finally {
      setBulkWorking(false)
    }
  }

  // Reutilizado del Centro de Promociones (DjPromotions.tsx): mismo bloque
  // expandible de "Ver datos de pago" para revisar la compra antes de liberar.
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

  const renderPurchaseAction = (promotion: TrackPromotionItem) => {
    if (isOwnProfile) return null
    // Carpeta pública: la promoción se entrega gratis y automática a todos —
    // no hay nada que comprar (el usuario ya la ve/reproduce como carpeta).
    if (promotion.isPublic) return null
    const status = promotion.purchase?.status
    if (status === 'RELEASED') {
      return (
        <span className="text-[10px] font-bold text-xtreme-green flex items-center gap-1">
          <Icon name="check_circle" className="text-[12px]" /> Disponible
        </span>
      )
    }
    if (status === 'PENDING') {
      return (
        <span className="text-[10px] font-bold text-yellow-400 flex items-center gap-1">
          <Icon name="hourglass_top" className="text-[12px]" /> Compra en revisión
        </span>
      )
    }
    if (
      (authUser?.role === 'INSTRUCTOR' || authUser?.role === 'DJ' || isAdminOrRoot) &&
      permissions.includes('gen_promotion_purchase')
    ) {
      // Sin tasa vigente no hay monto que cobrar: botón deshabilitado + aviso, en vez de
      // dejar comprar y fallar con 409.
      const canPurchase = promotionHasPurchasableCurrency(promotion)
      return (
        <div className="flex flex-col items-stretch gap-0.5">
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
            disabled={buyingPromotionId === promotion.id || !canPurchase}
            className="btn-base btn-primary px-2 py-1 rounded-lg text-[10px] font-bold disabled:opacity-60 w-full"
          >
            {buyingPromotionId === promotion.id ? 'Enviando...' : `Comprar`}
          </button>
          {!canPurchase && <span className="text-[9px] text-amber-300 text-center">Sin tasa vigente</span>}
        </div>
      )
    }
    return null
  }

  const FolderCard = ({ folder, showDj }: { folder: DjSharedPlaylist | DjSoldPlaylist; showDj?: boolean }) => {
    const dj = (folder as DjSharedPlaylist).djUser
    const djLabel = dj ? (dj.username ? `@${dj.username}` : `${dj.name} ${(dj as any).lastName || ''}`.trim()) : ''
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => openFolder(folder)}
        onKeyDown={(e) => e.key === 'Enter' && openFolder(folder)}
        className="card-folder rounded-lg theme-surface theme-pressable p-1.5 cursor-pointer flex flex-col"
      >
        <div className="w-3/4 mx-auto aspect-square rounded-md overflow-hidden theme-soft mb-1.5 flex items-center justify-center shrink-0">
          {folder.coverUrl ? (
            <img src={folder.coverUrl} alt={folder.name} className="w-full h-full object-cover" />
          ) : (
            <Icon name="folder" className="text-xtreme-green text-xl" />
          )}
        </div>
        <div className="flex flex-col gap-0.5 min-h-[28px]">
          <p className="text-[11px] font-bold truncate leading-tight">{folder.name}</p>
          {showDj && djLabel ? (
            <p className="text-[9px] text-xtreme-green truncate leading-tight">Dj: {djLabel}</p>
          ) : (
            <p className="text-[9px] text-gray-400 leading-tight">{folder.tracks.length} canciones</p>
          )}
        </div>
      </div>
    )
  }

  const PromotionCard = ({ promotion }: { promotion: TrackPromotionItem }) => (
    <div
      role="button"
      tabIndex={0}
      onClick={() => openPromotion(promotion)}
      onKeyDown={(e) => e.key === 'Enter' && openPromotion(promotion)}
      className="card-folder rounded-lg theme-surface theme-pressable border border-white/10 p-1.5 cursor-pointer flex flex-col"
    >
      <div className="relative w-3/4 mx-auto aspect-square rounded-md overflow-hidden theme-soft mb-1.5 flex items-center justify-center shrink-0">
        {promotion.coverUrl ? (
          <img src={promotion.coverUrl} alt={promotion.title} className="w-full h-full object-cover" />
        ) : (
          <Icon name="campaign" className="text-xtreme-green text-xl" />
        )}
        {/* Badge de origen de la carpeta: pública (verde) o privada (gris). */}
        <span
          className={`absolute top-0.5 right-0.5 inline-flex items-center gap-0.5 pl-0.5 pr-1 py-0.5 rounded-full text-[8px] font-extrabold uppercase tracking-wide leading-none shadow-md ring-1 backdrop-blur-sm ${
            promotion.isPublic
              ? 'bg-gradient-to-r from-xtreme-green to-emerald-400 text-black ring-white/40'
              : 'bg-gradient-to-r from-slate-700 to-slate-900 text-white ring-white/20'
          }`}
        >
          <span className="material-icons text-[9px] leading-none">{promotion.isPublic ? 'public' : 'lock'}</span>
          {promotion.isPublic ? 'Pública' : 'Privada'}
        </span>
      </div>
      <div className="flex flex-col gap-0.5 min-h-[28px]">
        <p className="text-[11px] font-bold truncate leading-tight">{promotion.title}</p>
        {isOwnProfile && (
          <p className="text-[9px] text-gray-400 leading-tight">{(promotion.tracks?.length || 0)} canciones</p>
        )}
      </div>
    </div>
  )

  // Botones Liberar/Rechazar de una fila de compra pendiente de liberar.
  // Extraído del IIFE anidado dentro del .map de renderTabContent para acotar
  // su complejidad; el criterio de "busy" por fila es idéntico al original.
  const renderReleaseActionButtons = (saleId: string) => {
    const busyRelease = workingPurchase?.id === saleId && workingPurchase.action === 'release'
    const busyReject = workingPurchase?.id === saleId && workingPurchase.action === 'reject'
    // Cualquier acción en curso sobre ESTA fila deshabilita ambos botones,
    // pero el spinner sale solo en el que se pulsó.
    const rowBusy = workingPurchase?.id === saleId
    return (
      <>
        <button
          disabled={rowBusy}
          onClick={() => void handleReleaseDecision(saleId, 'release')}
          className="btn-base btn-primary px-3 py-1.5 rounded-lg text-xs font-bold disabled:opacity-60 flex items-center justify-center gap-1 min-w-[84px]"
        >
          {busyRelease ? (
            <Icon name="autorenew" className="text-[15px] animate-spin" />
          ) : (
            'Liberar'
          )}
        </button>
        <button
          disabled={rowBusy}
          onClick={() => void handleReleaseDecision(saleId, 'reject')}
          className="px-3 py-1.5 rounded-lg bg-red-500/20 text-red-300 text-xs font-bold disabled:opacity-60 flex items-center justify-center gap-1 min-w-[84px]"
        >
          {busyReject ? (
            <Icon name="autorenew" className="text-[15px] animate-spin" />
          ) : (
            'Rechazar'
          )}
        </button>
      </>
    )
  }

  // Contenido de la pestaña "Por liberar" (compras pendientes de liberación).
  // Extraída de renderTabContent para acotar su complejidad; el JSX es
  // idéntico al original.
  const renderReleaseTab = () => {
    if (contentLoading && pendingReleaseSales.length === 0) {
      return <SkeletonCardGrid count={4} columns={1} />
    }
    if (pendingReleaseSales.length === 0) {
      return <p className="text-sm text-gray-500">No tienes compras pendientes de liberar.</p>
    }
    const isExpanded = expanded.release
    const visibleSales = isExpanded ? pendingReleaseSales : pendingReleaseSales.slice(0, PAGE_SIZE)
    return (
      <>
        {(permissions.includes('dj_promotion_approve') || isMasterDj) && pendingReleaseSales.length > 1 && (
          <button
            type="button"
            disabled={bulkWorking}
            onClick={() => void handleBulkRelease(pendingReleaseSales.map((s) => s.id))}
            className="btn-base btn-primary w-full mb-2 py-2 rounded-xl text-sm font-bold flex items-center justify-center gap-1.5 disabled:opacity-60"
          >
            <Icon name={bulkWorking ? 'autorenew' : 'done_all'} className={`text-[18px] ${bulkWorking ? 'animate-spin' : ''}`} />
            {bulkWorking ? 'Procesando...' : 'Liberar todos'}
          </button>
        )}
        <div className="space-y-2 list-end-safe">
          {visibleSales.map((sale) => (
            <div
              key={sale.id}
              className={`rounded-xl theme-surface border border-white/10 p-3 transition-opacity duration-200 ${
                workingPurchase?.id === sale.id ? 'opacity-70' : 'opacity-100'
              }`}
            >
              <p className="text-sm font-bold truncate">{sale.promotion.title}</p>
              <p className="font-semibold text-xs text-gray-300 truncate mt-0.5">
                {sale.instructorUser.name} {sale.instructorUser.lastName}
                {sale.instructorUser.username ? ` · @${sale.instructorUser.username}` : ''}
              </p>
              {renderPaymentInfo(sale)}
              {(permissions.includes('dj_promotion_approve') || isMasterDj) && (
                <div className="mt-2 flex gap-2">
                  {renderReleaseActionButtons(sale.id)}
                </div>
              )}
            </div>
          ))}
        </div>
        {!isExpanded && pendingReleaseSales.length > PAGE_SIZE && (
          <button
            onClick={() => setExpanded((prev) => ({ ...prev, release: true }))}
            className="btn-base btn-secondary mt-3 w-full py-2 rounded-xl text-sm font-bold"
          >
            Ver más ({pendingReleaseSales.length - PAGE_SIZE})
          </button>
        )}
      </>
    )
  }

  const renderTabContent = () => {
    if (tab === 'release') return renderReleaseTab()

    let items: (DjSharedPlaylist | DjSoldPlaylist | TrackPromotionItem)[] = displayPromotions
    if (tab === 'public') items = displayPublic
    else if (tab === 'private') items = displayPrivate
    else if (tab === 'purchased') items = purchasedPromotions
    const emptyMessage = resolveEmptyMessage(tab, isOwnProfile)

    if (contentLoading && items.length === 0) {
      return <SkeletonCardGrid count={6} columns={isOwnProfile ? 3 : 2} />
    }

    if (items.length === 0) return <p className="text-sm text-gray-500">{emptyMessage}</p>

    const isExpanded = expanded[tab]
    const visible = isExpanded ? items : items.slice(0, PAGE_SIZE)

    return (
      <>
        <div className={`grid gap-2 list-end-safe ${isOwnProfile ? 'grid-cols-3' : 'grid-cols-2'}`}>
          {visible.map((item) =>
            tab === 'promotions' || tab === 'purchased' ? (
              <PromotionCard key={(item as TrackPromotionItem).id} promotion={item as TrackPromotionItem} />
            ) : (
              <FolderCard
                key={(item as DjSharedPlaylist).id}
                folder={item as DjSharedPlaylist | DjSoldPlaylist}
                showDj={isOwnProfile && tab === 'public'}
              />
            )
          )}
        </div>
        {!isExpanded && items.length > PAGE_SIZE && (
          <button
            onClick={() => setExpanded((prev) => ({ ...prev, [tab]: true }))}
            className="btn-base btn-secondary mt-3 w-full py-2 rounded-xl text-sm font-bold"
          >
            Ver más ({items.length - PAGE_SIZE})
          </button>
        )}
      </>
    )
  }

  // Header (avatar + nombre + botón crear), menú "Crear" y hoja de creación de
  // carpeta viven en su propio const — mismos closures del componente, pero
  // Sonar puntúa la complejidad de cada función por separado (mismo criterio
  // usado en el resto de la limpieza de Sonar).
  const renderAvatarHeader = () => (
      <div className="px-4 pt-4 flex items-center gap-4">
        <div className="relative w-20 h-20 shrink-0">
          <Avatar
            src={
              djUser?.id
                ? avatarOverrideQuery
                  ? getApiUrl(`/auth/users/${djUser.id}/avatar${avatarOverrideQuery}`)
                  : (djUser as any)?.avatarUrl
                    ? getApiUrl((djUser as any).avatarUrl)
                    : ''
                : ''
            }
            label={label}
            size={80}
            uploading={avatarUploading}
          />
          {canEditAvatar && !avatarUploading && (
            <button
              type="button"
              onClick={() => avatarInputRef.current?.click()}
              aria-label="Cambiar avatar del DJ"
              className="absolute bottom-0 right-0 w-7 h-7 rounded-full bg-xtreme-green text-black flex items-center justify-center border-2 border-black/40"
            >
              <Icon name="photo_camera" className="text-[14px]" />
            </button>
          )}
          {canEditAvatar && (
            <input
              ref={avatarInputRef}
              type="file"
              accept={AVATAR_ACCEPT_ATTR}
              className="hidden"
              onChange={(e) => void handleAvatarPick(e.target.files?.[0] || null)}
            />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-xl font-black truncate">
            {djUser ? `${djUser.name} ${(djUser as any).lastName || ''}`.trim() : 'DJ'}
          </p>
          {(djUser as any)?.username && <p className="text-sm text-gray-400 truncate">@{(djUser as any).username}</p>}
        </div>
        {(isOwnProfile || isAdminOrRoot || isMasterDj) && (canCreateCarpeta || canCreatePromotion || isMasterDj) && (
          <button
            onClick={() => setCreateMenuOpen(true)}
            className="w-10 h-10 rounded-full bg-xtreme-green text-black flex items-center justify-center shrink-0 theme-pressable"
            aria-label="Crear"
          >
            <Icon name="add" className="text-xl" />
          </button>
        )}
      </div>
  )

  const renderCreateMenu = () => (
    <>
          <Backdrop className="fixed inset-0 z-[240] bg-black/50" onClose={() => setCreateMenuOpen(false)} />
          <div
            className="fixed bottom-0 left-0 right-0 z-[250] liquid-glass rounded-t-2xl px-4 pt-4 flex flex-col gap-2 fade-in-up"
            style={{ paddingBottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),12px) + 140px)' : 'calc(max(env(safe-area-inset-bottom),12px) + 76px)' }}
          >
            <div className="w-10 h-1 rounded-full bg-white/20 mx-auto mb-3" />
            <p className="text-xs text-gray-400 font-semibold uppercase tracking-wider px-1 mb-1">Crear</p>
            {canCreateCarpetaPublicForTarget && (
              <button
                onClick={() => openCreateSheet('public')}
                className="flex items-center gap-3 px-3 py-3.5 rounded-xl theme-soft theme-pressable text-left"
              >
                <span className="w-9 h-9 rounded-full bg-xtreme-green/15 flex items-center justify-center shrink-0">
                  <Icon name="public" className="text-xtreme-green text-lg" />
                </span>
                <div>
                  <p className="text-sm font-semibold">Crear carpeta de pistas pública</p>
                  <p className="text-[11px] text-gray-400">Visible para todos los DJs e instructores</p>
                </div>
              </button>
            )}
            {canCreateCarpetaPrivateForTarget && (
              <button
                onClick={() => openCreateSheet('private')}
                className="flex items-center gap-3 px-3 py-3.5 rounded-xl theme-soft theme-pressable text-left"
              >
                <span className="w-9 h-9 rounded-full bg-white/10 flex items-center justify-center shrink-0">
                  <Icon name="lock" className="text-gray-300 text-lg" />
                </span>
                <div>
                  <p className="text-sm font-semibold">Crear carpeta de pistas privada</p>
                  <p className="text-[11px] text-gray-400">Solo visible para instructores que autorices</p>
                </div>
              </button>
            )}
            {(canCreatePromotion || isMasterDj) && (
              <button
                onClick={() => { setCreateMenuOpen(false); setPromotionPickerOpen(true) }}
                className="flex items-center gap-3 px-3 py-3.5 rounded-xl theme-soft theme-pressable text-left"
              >
                <span className="w-9 h-9 rounded-full bg-yellow-500/15 flex items-center justify-center shrink-0">
                  <Icon name="campaign" className="text-yellow-400 text-lg" />
                </span>
                <div>
                  <p className="text-sm font-semibold">
                    Crear Promoción{isMasterDj && !canCreatePromotion ? ' (master)' : ''}
                  </p>
                  <p className="text-[11px] text-gray-400">
                    {isMasterDj ? 'Promociona carpetas de DJs' : 'Ofrece tu carpeta a instructores'}
                  </p>
                </div>
              </button>
            )}
          </div>
        </>
  )

  const renderCreateSheet = () => (
        <div className="fixed inset-x-0 bottom-0 top-[56px] z-[260] flex flex-col justify-end">
          <Backdrop className="absolute inset-0 bg-black/50" onClose={() => !creating && closeCreateSheet()} />
          <div
            className="relative liquid-glass-strong rounded-t-2xl px-5 pt-2 pb-[calc(max(env(safe-area-inset-bottom),12px)+76px)] max-h-[80vh] overflow-y-auto no-scrollbar overscroll-contain"
            style={{
              transform: `translateY(${sheetSwipeY}px)`,
              transition: sheetDragging ? 'none' : 'transform 200ms ease-out',
            }}
          >
            {/* Touch handlers scoped to the drag handle only — attaching them to the
                whole panel meant every tap on the input (bubbling touchstart) fired
                setSheetDragging(true), a React re-render mid-gesture that silently
                broke iOS's native tap-to-focus-opens-keyboard behavior. Outer div is
                just a bigger invisible touch target so the thin bar stays easy to
                grab without visually growing (padding on the bar itself would have
                thickened it, since it has a background fill). */}
            <div
              className="mx-auto mb-2 w-16 py-3 flex items-center justify-center"
              onTouchStart={onSheetTouchStart}
              onTouchMove={onSheetTouchMove}
              onTouchEnd={onSheetTouchEnd}
              onTouchCancel={onSheetTouchEnd}
            >
              <div className="h-1.5 w-10 rounded-full bg-white/25" />
            </div>
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-lg">
                {createSheet === 'public' ? 'Crear carpeta pública' : 'Crear carpeta privada'}
              </h3>
            </div>
            <div className="flex items-center gap-2 mb-3">
              <span className="px-3 py-1.5 rounded-full text-xs font-bold bg-xtreme-green text-black">
                {createSheet === 'public' ? 'Carpeta pública' : 'Carpeta privada'}
              </span>
            </div>
            <input
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleCreate() }}
              placeholder="Nombre de la carpeta"
              className="w-full bg-[#222] rounded-lg px-4 py-3 border border-gray-700 focus:border-xtreme-green outline-none mb-3"
              disabled={creating}
            />
            <div className="mb-4">
              <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Imagen de la carpeta (opcional)</label>
              <div className="mt-2 flex items-center gap-3">
                <div className="w-16 h-16 rounded-lg overflow-hidden theme-soft border border-gray-800 flex items-center justify-center shrink-0">
                  {createCoverPreview ? (
                    <img src={createCoverPreview} alt="Portada" className="w-full h-full object-cover" />
                  ) : (
                    <Icon name="folder" className="text-xtreme-green text-2xl" />
                  )}
                </div>
                <label className="px-3 py-2 rounded-lg theme-soft border border-gray-800 text-sm cursor-pointer">
                  {createCoverPreview ? 'Cambiar imagen' : 'Elegir imagen'}
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0] || null
                      setCreateCoverFile(file)
                      setCreateCoverPreview(file ? URL.createObjectURL(file) : '')
                    }}
                  />
                </label>
                {createCoverPreview && (
                  <button type="button" onClick={() => { setCreateCoverFile(null); setCreateCoverPreview('') }} className="text-gray-500 text-sm">
                    Quitar
                  </button>
                )}
              </div>
              <p className="text-[11px] text-gray-500 mt-2">Si no eliges una, se usará una por defecto.</p>
            </div>
            <button
              onClick={() => void handleCreate()}
              disabled={creating || !createName.trim()}
              className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-50"
            >
              {creating ? 'Creando...' : 'Crear carpeta'}
            </button>
          </div>
        </div>
  )

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
        {/* Siempre a la lista de DJs, sin importar cuántas capas locales (sheet de
            promoción, panel de ajustes) se hayan abierto encima — un solo tap,
            sin navegar el historial capa por capa. */}
        <button onClick={() => navigate('/djs')} className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0" aria-label="Volver">
          <Icon name="arrow_back" />
        </button>
        <h1 className="text-lg font-bold truncate flex-1">
          {isOwnProfile ? 'Mi perfil DJ' : 'Perfil de DJ'}
        </h1>
      </div>

      {renderAvatarHeader()}

      <div className="px-4 mt-6 flex items-center gap-1.5">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`flex-1 min-w-0 px-2 py-3 rounded-2xl text-[11px] font-bold tracking-tight truncate transition-colors ${tab === t.key ? 'bg-xtreme-green text-black shadow-sm' : 'theme-soft text-gray-300'
              }`}
          >
            {t.label}
            {t.count > 0 && (
              <span className={tab === t.key ? 'text-black/60' : 'text-gray-500'}> ({t.count})</span>
            )}
          </button>
        ))}
      </div>

      <div className="px-4 mt-5">{renderTabContent()}</div>

      {toast && (
        <div className="fixed bottom-36 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[230] fade-in-up">
          {toast}
        </div>
      )}

      {createMenuOpen && renderCreateMenu()}

      {createSheet && renderCreateSheet()}
      {/* Step 1: Selector de carpeta para promoción */}
      {promotionPickerOpen && (
        <DjFolderPickerSheet
          folders={foldersForPromotion}
          isMaster={isMasterDj}
          onNext={openPromotionForFolder}
          onClose={() => setPromotionPickerOpen(false)}
          hasMiniPlayer={hasMiniPlayer}
        />
      )}

      {/* Step 2: Editor de promoción */}
      {promotionEditor && (
        <PromotionEditorSheet
          editor={promotionEditor}
          saving={promotionEditorSaving}
          errors={promotionEditorErrors}
          hasMiniPlayer={hasMiniPlayer}
          currencies={currencies}
          promotionTypes={promotionTypes}
          promotionPriceConfigs={promotionPriceConfigs}
          onClose={() => { setPromotionEditor(null); setPromotionEditorErrors({}) }}
          onChange={(patch) => {
            setPromotionEditor((prev) => prev ? { ...prev, ...patch } : prev)
            setPromotionEditorErrors((prev) => ({
              ...prev,
              title: 'title' in patch ? undefined : prev.title,
              cover: 'coverFile' in patch || 'coverPreview' in patch ? undefined : prev.cover,
              releaseDate: 'releaseDate' in patch ? undefined : prev.releaseDate,
              promotionTypeId: 'promotionTypeId' in patch ? undefined : prev.promotionTypeId,
            }))
          }}
          onSave={() => void savePromotionEditor()}
          onStopPromotion={() => void stopPromotion()}
          canVoid={isMasterDj}
          onVoidPromotion={handleVoidPromotion}
          onToast={showToast}
        />
      )}

      {purchaseSheetPromotion && (
        <PurchasePromotionSheet
          promotion={purchaseSheetPromotion}
          hasMiniPlayer={hasMiniPlayer}
          onClose={() => closePromotionSheetLayer()}
          onPurchased={() => {
            showToast('Compra enviada, espera la aprobación del DJ')
            void Promise.all([fetchActivePromotions(), fetchPurchasedPromotions()])
            setTab('purchased')
          }}
          onToast={showToast}
        />
      )}

      {detailPromotion && (
        <PromotionDetailSheet
          promotion={detailPromotion}
          hasMiniPlayer={hasMiniPlayer}
          onClose={() => closePromotionSheetLayer()}
          renderPurchaseAction={renderPurchaseAction}
          onToast={showToast}
          queuePromotions={purchasedPromotions}
        />
      )}
    </div>
  )
}
