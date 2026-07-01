import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { useLibraryStore } from '../stores/libraryStore'
import { usePlayerStore } from '../stores/playerStore'
import type { DjSharedPlaylist, DjSoldPlaylist, TrackPromotionItem } from '../stores/libraryStore'
import DjFolderPickerSheet from '../components/DjFolderPickerSheet'
import PromotionEditorSheet, { type PromotionEditorErrors } from '../components/PromotionEditorSheet'
import PurchasePromotionSheet from '../components/PurchasePromotionSheet'
import type { PromotionEditorState } from '../utils/promotionHelpers'
import { toDateInputValue, parsePromotionPrice } from '../utils/promotionHelpers'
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

export default function DjProfile() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const location = useLocation()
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
  const createDjAlbum = useLibraryStore((s) => s.createDjAlbum)
  const createPromotion = useLibraryStore((s) => s.createPromotion)
  const updatePromotion = useLibraryStore((s) => s.updatePromotion)
  const currencies = useLibraryStore((s) => s.currencies)
  const fetchCurrencies = useLibraryStore((s) => s.fetchCurrencies)
  const togglePromotionPropagate = useLibraryStore((s) => s.togglePromotionPropagate)

  const permissions = authUser?.permissions ?? []
  const activePermissionNames = useAuthStore((s) => s.activePermissionNames)
  const fetchActivePermissionNames = useAuthStore((s) => s.fetchActivePermissionNames)
  // Catálogo global: si el permiso fue desactivado por completo, su botón se
  // oculta para todos, incluso para Admin/Root (que de otro modo bypasean el
  // check por rol más abajo).
  const isPermActive = (name: string) => activePermissionNames.includes(name)
  const isAdminOrRoot = authUser?.role === 'ADMINISTRADOR' || authUser?.role === 'ROOT'
  // Sin bypass por rol: Admin/Root necesitan el permiso explícito igual que un DJ.
  const canCreateCarpeta = isPermActive('dj_folder_create') && permissions.includes('dj_folder_create')
  const canCreatePromotion = isPermActive('dj_promotion_create') && permissions.includes('dj_promotion_create')
  const canSharePrivate = isPermActive('dj_folder_share_private') && permissions.includes('dj_folder_share_private')
  const canCreateAlbum = isPermActive('dj_album_create') && permissions.includes('dj_album_create')
  const isMasterDj = permissions.includes('dj_master_access')
  // DJ viendo su propio perfil, o quien tenga dj_master_access gestionando el
  // de cualquier DJ: pueden ver y resolver compras pendientes de liberación.
  const canSeeReleaseTab = isOwnProfile || isMasterDj

  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isExpanded = usePlayerStore((s) => s.isExpanded)
  const hasMiniPlayer = !!currentTrack && !isExpanded

  const [buyingPromotionId, setBuyingPromotionId] = useState<string | null>(null)
  const [purchaseSheetPromotion, setPurchaseSheetPromotion] = useState<TrackPromotionItem | null>(null)
  const [workingPurchaseId, setWorkingPurchaseId] = useState<string | null>(null)
  const [toast, setToast] = useState('')
  const [avatarVersion, setAvatarVersion] = useState(0)
  const [avatarUploading, setAvatarUploading] = useState(false)
  const avatarInputRef = useRef<HTMLInputElement | null>(null)
  const authToken = useAuthStore((s) => s.token)
  const [tab, setTab] = useState<Tab>(
    () => ((location.state as { tab?: Tab } | null)?.tab) || 'public'
  )
  const [expanded, setExpanded] = useState<Record<Tab, boolean>>({ public: false, private: false, promotions: false, purchased: false, release: false })
  const [createMenuOpen, setCreateMenuOpen] = useState(false)

  type CreateKind = 'public' | 'private' | 'album'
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
      tasks.push(fetchDjSoldPlaylists(), fetchMyPromotions())
      // Un DJ normal no necesita el contenido de otros DJs (solo ve lo propio). El
      // master sí, para poder ver/gestionar carpetas y promociones de los demás
      // dentro de su propio perfil.
      if (isMasterDj) {
        tasks.push(fetchDjSharedPlaylists(), fetchActivePromotions())
      }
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
    if (canSeeReleaseTab) {
      tasks.push(fetchPromotionSales())
    }
    if (isOwnProfile) {
      tasks.push(fetchCurrencies())
    }
    // Tab "Compradas": fuente dedicada que no depende de que la promoción siga
    // activa/propagada/en fecha (a diferencia de activePromotions, que las filtra).
    if (authUser?.role === 'INSTRUCTOR') {
      tasks.push(fetchPurchasedPromotions())
    }
    void Promise.allSettled(tasks).then(() => setContentLoading(false))
  }, [isOwnProfile, isMasterDj, canSeeReleaseTab, authUser?.role, fetchDjSharedPlaylists, fetchActivePromotions, fetchDjSoldPlaylists, fetchMyPromotions, fetchPromotionSales, fetchPurchasedPromotions, fetchActivePermissionNames, refreshSession, fetchDjsDirectory, fetchCurrencies])

  // Datos para perfil propio del DJ
  const ownPrivateFolders = useMemo(
    () => djSoldPlaylists.filter((pl) => !pl.isPublic),
    [djSoldPlaylists]
  )
  const ownPublicFolders = useMemo(
    () => djSoldPlaylists.filter((pl) => pl.isPublic) as unknown as DjSharedPlaylist[],
    [djSoldPlaylists]
  )
  // Un DJ normal solo ve sus propias carpetas públicas. El master ve además las
  // de todos los demás DJs.
  const othersPublicFolders = useMemo(() => {
    if (!isMasterDj) return ownPublicFolders
    const others = djSharedPlaylists.filter(
      (pl) => pl.isPublic && String(pl.djUser.id) !== String(authUser?.id)
    )
    return [...ownPublicFolders, ...others]
  }, [djSharedPlaylists, ownPublicFolders, isMasterDj, authUser?.id])
  // Master DJ ve también las privadas de todos los demás DJs (no solo lo compartido).
  const masterPrivateFolders = useMemo(() => {
    if (!isMasterDj) return ownPrivateFolders
    const othersPrivate = djSharedPlaylists.filter(
      (pl) => !pl.isPublic && String(pl.djUser.id) !== String(authUser?.id)
    ) as unknown as DjSoldPlaylist[]
    return [...ownPrivateFolders, ...othersPrivate]
  }, [ownPrivateFolders, djSharedPlaylists, isMasterDj, authUser?.id])
  // Master DJ ve también las promociones de todos los demás DJs en su propio perfil.
  const masterPromotions = useMemo(() => {
    if (!isMasterDj) return myPromotions
    const othersPromotions = activePromotions.filter(
      (p) => String(p.djUser?.id || '') !== String(authUser?.id || '')
    )
    return [...myPromotions, ...othersPromotions]
  }, [myPromotions, activePromotions, isMasterDj, authUser?.id])

  // Datos para instructor/admin viendo perfil de un DJ
  const publicFolders = useMemo(
    () => djSharedPlaylists.filter((pl) => pl.isPublic && String(pl.djUser.id) === String(id)),
    [djSharedPlaylists, id]
  )
  const privateFolders = useMemo(
    () => djSharedPlaylists.filter((pl) => !pl.isPublic && String(pl.djUser.id) === String(id)),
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

  // Compras pendientes de liberar: en el propio perfil, de todas las promociones que
  // administro (propias + ajenas si soy master); en el perfil de otro DJ, solo las de
  // ese DJ (lo que ve un Admin/Root/master gestionando su contenido).
  const releaseScopePromotionIds = useMemo(() => {
    const list = isOwnProfile ? masterPromotions : promotions
    return new Set(list.map((p) => p.id))
  }, [isOwnProfile, masterPromotions, promotions])
  const pendingReleaseSales = useMemo(
    () => promotionSales.filter((s) => s.status === 'PENDING' && releaseScopePromotionIds.has(s.promotion.id)),
    [promotionSales, releaseScopePromotionIds]
  )

  const isInstructorViewer = authUser?.role === 'INSTRUCTOR'
  const displayPublic = isOwnProfile ? othersPublicFolders : publicFolders
  const displayPrivate = isOwnProfile ? masterPrivateFolders : privateFolders
  const displayPromotions = isOwnProfile ? masterPromotions : browsablePromotions

  const djUser = isOwnProfile
    ? authUser
      ? { id: Number(authUser.id), name: authUser.name, lastName: authUser.lastName, username: authUser.username }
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
    setAvatarVersion(0)
  }, [id])

  const canEditAvatar = !isOwnProfile && !!djUser?.id && (permissions.includes('gen_users_edit') || isMasterDj)

  const handleAvatarPick = async (file: File | null) => {
    if (!file || !djUser?.id) return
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
      setAvatarVersion((v) => v + 1)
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

  // DJs disponibles para crear contenido en su nombre (master DJ o Admin/Root).
  // Incluye el directorio completo de DJs (para que Admin/Root puedan elegir
  // cualquiera, incluso uno sin carpetas todavía) más los DJ vistos vía shares.
  const availableDjs = useMemo(() => {
    const map = new Map<string, { id: string; label: string }>()
    djsDirectory.forEach((u) => {
      const uid = String(u.id || '').trim()
      if (!uid) return
      const label = u.username ? `@${u.username}` : `${u.name} ${u.lastName || ''}`.trim() || uid
      if (!map.has(uid)) map.set(uid, { id: uid, label })
    })
    djSharedPlaylists.forEach((pl) => {
      const uid = String(pl.djUser?.id || '').trim()
      if (!uid) return
      const label = pl.djUser.username
        ? `@${pl.djUser.username}`
        : `${pl.djUser.name} ${(pl.djUser as any).lastName || ''}`.trim() || uid
      if (!map.has(uid)) map.set(uid, { id: uid, label })
    })
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label))
  }, [djSharedPlaylists, djsDirectory])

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
    const targetOwnerId = isMasterDj && createTargetDjId
      ? createTargetDjId
      : authUser?.id ? String(authUser.id) : undefined
    const wasAlbum = createSheet === 'album'
    setCreating(true)
    try {
      let newPlaylistId: string | null = null
      if (wasAlbum) {
        await createDjAlbum(name, targetOwnerId)
      } else {
        newPlaylistId = await createEmptyDjSoldPlaylist(name, createSheet === 'public', createCoverFile, targetOwnerId)
      }
      showToast(wasAlbum ? 'Álbum creado' : 'Carpeta creada')
      closeCreateSheet()
      if (!wasAlbum && newPlaylistId && targetOwnerId) {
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
    // Carpetas propias (DjSoldPlaylist) usan `id` como el id real de la carpeta.
    // Carpetas de otros DJs (DjSharedPlaylist, vistas por master/admin) traen `id`
    // del share/promotion-purchase (ej. "public_45") y el id real de la carpeta
    // va en `playlistId` — hay que preferir ese campo cuando esté presente.
    const playlistId = String((folder as any).playlistId ?? folder.id).trim()
    const djTrackId = String(folder.tracks[0]?.trackId || '').trim()
    const today = new Date().toISOString().slice(0, 10)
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
      priceNow: '0.00',
      currencyId: '',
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
      // Carpeta pública: el precio queda fijo en 0 (no es obligatorio ni editable).
      price: !promotionEditor.isPublicFolder && parsePromotionPrice(promotionEditor.priceNow) <= 0
        ? 'El campo precio es obligatorio'
        : undefined,
      releaseDate: !promotionEditor.releaseDate ? 'La fecha de lanzamiento es obligatoria' : undefined,
      currencyId: !promotionEditor.isPublicFolder && !promotionEditor.currencyId
        ? 'Selecciona una moneda'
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
        currencyId: promotionEditor.isPublicFolder ? undefined : (promotionEditor.currencyId || undefined),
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

  // Carpetas disponibles para promover (con o sin pistas).
  const foldersForPromotion = useMemo(() => {
    // Viendo el perfil de un DJ específico (incluye a Admin/Root, que nunca
    // tienen isOwnProfile=true): solo las carpetas públicas y privadas de ESE DJ,
    // deduplicadas (el feed combinado puede repetir la misma carpeta con ids distintos).
    if (!isOwnProfile) {
      return dedupeFoldersByRealId([...publicFolders, ...privateFolders]) as unknown as DjSoldPlaylist[]
    }
    const own = djSoldPlaylists
    if (!isMasterDj) return own
    // Master DJ en su propio perfil: también ve carpetas de otros DJs (públicas y privadas).
    const ownIds = new Set(own.map((f) => String(f.id)))
    const others = dedupeFoldersByRealId(
      djSharedPlaylists.filter((pl) => String(pl.djUser.id) !== String(authUser?.id))
    ).filter((f) => !ownIds.has(String(f.id))) as unknown as DjSoldPlaylist[]
    return [...own, ...others]
  }, [isOwnProfile, publicFolders, privateFolders, djSoldPlaylists, djSharedPlaylists, isMasterDj, authUser?.id])

  const openFolder = (folder: DjSharedPlaylist | DjSoldPlaylist) => {
    const isOwnFolder = djSoldPlaylists.some((pl) => String(pl.id) === String(folder.id))
    if (isOwnFolder && authUser?.id) {
      const visibility = folder.isPublic ? 'public' : 'private'
      navigate(`/dj/${authUser.id}/folder/${visibility}/${folder.id}`)
      return
    }
    const playlistId = (folder as DjSharedPlaylist).playlistId || folder.id
    navigate('/library', {
      state: {
        openDjPlaylistId: playlistId,
        readOnly: true,
        hidePlayback: isOwnProfile ? false : !(folder as DjSharedPlaylist).isPublic,
        fromSection: 'djs',
        backToDjProfileId: id,
        backToDjProfileTab: folder.isPublic ? 'public' : 'private',
      },
    })
  }

  const openPromotion = (promotion: TrackPromotionItem) => {
    // DJ/Admin/Root: siempre carga la pantalla de detalle de la promoción con su id,
    // vía URL real (deep-link), nunca biblioteca. DjPromotions recalcula ahí mismo
    // si el usuario puede ver los detalles completos (propia o permiso master) una
    // vez carga la promoción — ya no depende de location.state, que se perdía al
    // navegar entre rutas.
    const isDjLikeViewer = isDj || authUser?.role === 'ADMINISTRADOR' || authUser?.role === 'ROOT'
    if (isDjLikeViewer) {
      navigate(`/dj/promotions/${promotion.id}`, { state: { fromDjProfileId: id } })
      return
    }
    // Instructor: flujo de vista previa/compra sobre la carpeta en biblioteca.
    const carpetaId =
      promotion.track?.djSoldPlaylistId ||
      promotion.tracks?.find((t: any) => t.djSoldPlaylistId)?.djSoldPlaylistId
    if (carpetaId) {
      const released = promotion.purchase?.status === 'RELEASED'
      navigate('/library', {
        state: {
          openDjPlaylistId: carpetaId,
          readOnly: true,
          hidePlayback: !released,
          fromSection: 'djs',
          backToDjProfileId: id,
          backToDjProfileTab: tab,
        },
      })
    }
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
    if (workingPurchaseId) return
    setWorkingPurchaseId(saleId)
    try {
      if (action === 'release') {
        await releasePromotionPurchase(saleId)
        showToast('Pista liberada')
      } else {
        await rejectPromotionPurchase(saleId)
        showToast('Compra rechazada')
      }
      await Promise.all([fetchPromotionSales(), fetchActivePromotions()])
    } catch (e: any) {
      showToast(e?.message || 'No se pudo procesar la compra')
    } finally {
      setWorkingPurchaseId(null)
    }
  }

  const renderPurchaseAction = (promotion: TrackPromotionItem) => {
    if (isOwnProfile) return null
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
    if (authUser?.role === 'INSTRUCTOR' && permissions.includes('gen_promotion_purchase')) {
      return (
        <button
          onClick={(e) => {
            e.stopPropagation()
            if (Number(promotion.priceNow || 0) > 0) {
              setPurchaseSheetPromotion(promotion)
            } else {
              void handleBuyPromotion(promotion)
            }
          }}
          disabled={buyingPromotionId === promotion.id}
          className="btn-base btn-primary px-2 py-1 rounded-lg text-[10px] font-bold disabled:opacity-60 w-full"
        >
          {buyingPromotionId === promotion.id ? 'Enviando...' : `Comprar · $${Number(promotion.priceNow || 0).toFixed(2)}`}
        </button>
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
      <div className="w-3/4 mx-auto aspect-square rounded-md overflow-hidden theme-soft mb-1.5 flex items-center justify-center shrink-0">
        {promotion.coverUrl ? (
          <img src={promotion.coverUrl} alt={promotion.title} className="w-full h-full object-cover" />
        ) : (
          <Icon name="campaign" className="text-xtreme-green text-xl" />
        )}
      </div>
      <div className="flex flex-col gap-0.5 min-h-[28px]">
        <p className="text-[11px] font-bold truncate leading-tight">{promotion.title}</p>
        {!isOwnProfile ? (
          <div>{renderPurchaseAction(promotion)}</div>
        ) : (
          <p className="text-[9px] text-gray-400 leading-tight">{(promotion.tracks?.length || 0)} canciones</p>
        )}
      </div>
    </div>
  )

  const renderTabContent = () => {
    if (tab === 'release') {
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
          <div className="space-y-2 list-end-safe">
            {visibleSales.map((sale) => (
              <div key={sale.id} className="rounded-xl theme-surface border border-white/10 p-3">
                <p className="text-sm font-bold truncate">{sale.promotion.title}</p>
                <p className="font-semibold text-xs text-gray-300 truncate mt-0.5">
                  {sale.instructorUser.name} {sale.instructorUser.lastName}
                  {sale.instructorUser.username ? ` · @${sale.instructorUser.username}` : ''}
                </p>
                <p className="text-[11px] text-gray-400 mt-0.5">{new Date(sale.createdAt).toLocaleDateString()}</p>
                {permissions.includes('dj_promotion_approve') && (
                <div className="mt-2 flex gap-2">
                  <button
                    disabled={workingPurchaseId === sale.id}
                    onClick={() => void handleReleaseDecision(sale.id, 'release')}
                    className="btn-base btn-primary px-3 py-1.5 rounded-lg text-xs font-bold disabled:opacity-60"
                  >
                    {workingPurchaseId === sale.id ? 'Procesando...' : 'Liberar'}
                  </button>
                  <button
                    disabled={workingPurchaseId === sale.id}
                    onClick={() => void handleReleaseDecision(sale.id, 'reject')}
                    className="px-3 py-1.5 rounded-lg bg-red-500/20 text-red-300 text-xs font-bold disabled:opacity-60"
                  >
                    Rechazar
                  </button>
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

    const items =
      tab === 'public' ? displayPublic
        : tab === 'private' ? displayPrivate
        : tab === 'purchased' ? purchasedPromotions
        : displayPromotions
    const emptyMessage =
      tab === 'public'
        ? isOwnProfile ? 'No hay carpetas públicas de otros DJs aún.' : 'Este DJ no tiene carpetas públicas disponibles para ti.'
        : tab === 'private'
        ? isOwnProfile ? 'No tienes carpetas privadas aún.' : 'No tienes carpetas privadas compartidas por este DJ.'
        : tab === 'purchased'
        ? 'Aún no has comprado promociones de este DJ.'
        : isOwnProfile ? 'No tienes promociones aún.' : 'Sin promociones activas de este DJ.'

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

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
        <button onClick={() => window.history.back()} className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0" aria-label="Volver">
          <Icon name="arrow_back" />
        </button>
        <h1 className="text-lg font-bold truncate flex-1">
          {isOwnProfile ? 'Mi perfil DJ' : 'Perfil de DJ'}
        </h1>
      </div>

      <div className="px-4 pt-4 flex items-center gap-4">
        <div className="relative w-20 h-20 shrink-0">
          <Avatar
            src={djUser?.id ? getApiUrl(`/auth/users/${djUser.id}/avatar?v=${avatarVersion}`) : ''}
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
              accept="image/*"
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
        {(isOwnProfile || isAdminOrRoot) && (canCreateCarpeta || canCreatePromotion || canCreateAlbum || isMasterDj) && (
          <button
            onClick={() => setCreateMenuOpen(true)}
            className="w-10 h-10 rounded-full bg-xtreme-green text-black flex items-center justify-center shrink-0 theme-pressable"
            aria-label="Crear"
          >
            <Icon name="add" className="text-xl" />
          </button>
        )}
      </div>

      <div className="px-4 mt-6 flex items-center gap-1.5">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`flex-1 min-w-0 px-2 py-3 rounded-2xl text-[11px] font-bold tracking-tight truncate transition-colors ${
              tab === t.key ? 'bg-xtreme-green text-black shadow-sm' : 'theme-soft text-gray-300'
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

      {createMenuOpen && (
        <>
          <div className="fixed inset-0 z-[240] bg-black/50" onClick={() => setCreateMenuOpen(false)} />
          <div
            className="fixed bottom-0 left-0 right-0 z-[250] liquid-glass rounded-t-2xl px-4 pt-4 flex flex-col gap-2 fade-in-up"
            style={{ paddingBottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),12px) + 140px)' : 'calc(max(env(safe-area-inset-bottom),12px) + 76px)' }}
          >
            <div className="w-10 h-1 rounded-full bg-white/20 mx-auto mb-3" />
            <p className="text-xs text-gray-400 font-semibold uppercase tracking-wider px-1 mb-1">Crear</p>
            {canCreateCarpeta && (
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
            {(canCreateCarpeta && canSharePrivate) && (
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
            {canCreateAlbum && (
              <button
                onClick={() => openCreateSheet('album')}
                className="flex items-center gap-3 px-3 py-3.5 rounded-xl theme-soft theme-pressable text-left"
              >
                <span className="w-9 h-9 rounded-full bg-purple-500/15 flex items-center justify-center shrink-0">
                  <Icon name="album" className="text-purple-400 text-lg" />
                </span>
                <div>
                  <p className="text-sm font-semibold">Crear álbum</p>
                  <p className="text-[11px] text-gray-400">Agrupa carpetas en un álbum</p>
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
      )}

      {createSheet && (
        <div className="fixed inset-x-0 bottom-0 top-[56px] z-[260] flex flex-col justify-end">
          <div className="absolute inset-0 bg-black/50" onClick={() => !creating && closeCreateSheet()} />
          <div
            className="relative liquid-glass-strong rounded-t-2xl px-5 pt-2 pb-[calc(max(env(safe-area-inset-bottom),12px)+76px)] max-h-[80vh] overflow-y-auto no-scrollbar overscroll-contain"
            style={{
              transform: `translateY(${sheetSwipeY}px)`,
              transition: sheetDragging ? 'none' : 'transform 200ms ease-out',
            }}
            onTouchStart={onSheetTouchStart}
            onTouchMove={onSheetTouchMove}
            onTouchEnd={onSheetTouchEnd}
            onTouchCancel={onSheetTouchEnd}
          >
            <div className="mx-auto mb-2 h-1.5 w-10 rounded-full bg-white/25" />
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-lg">
                {createSheet === 'public' ? 'Crear carpeta pública' : createSheet === 'private' ? 'Crear carpeta privada' : 'Crear álbum'}
              </h3>
              <button onClick={closeCreateSheet} className="w-8 h-8 rounded-full theme-soft flex items-center justify-center shrink-0" aria-label="Cerrar">
                <Icon name="close" className="text-[18px]" />
              </button>
            </div>
            <div className="flex items-center gap-2 mb-3">
              <span className="px-3 py-1.5 rounded-full text-xs font-bold bg-xtreme-green text-black">
                {createSheet === 'album' ? 'Álbum DJ' : createSheet === 'public' ? 'Carpeta pública' : 'Carpeta privada'}
              </span>
            </div>
            {isMasterDj && availableDjs.length > 0 && (
              <div className="mb-3">
                <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">DJ propietario</label>
                <select
                  value={createTargetDjId}
                  onChange={(e) => setCreateTargetDjId(e.target.value)}
                  disabled={creating}
                  className="mt-1 w-full bg-[#222] rounded-lg px-3 py-2.5 border border-gray-700 focus:border-xtreme-green outline-none text-white"
                >
                  <option value={authUser?.id ? String(authUser.id) : ''}>Yo (por defecto)</option>
                  {availableDjs
                    .filter((d) => d.id !== String(authUser?.id))
                    .map((d) => (
                      <option key={d.id} value={d.id}>{d.label}</option>
                    ))}
                </select>
              </div>
            )}
            <input
              autoFocus
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleCreate() }}
              placeholder={createSheet === 'album' ? 'Nombre del álbum' : 'Nombre de la carpeta'}
              className="w-full bg-[#222] rounded-lg px-4 py-3 border border-gray-700 focus:border-xtreme-green outline-none mb-3"
              disabled={creating}
            />
            {createSheet !== 'album' && (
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
            )}
            <button
              onClick={() => void handleCreate()}
              disabled={creating || !createName.trim()}
              className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-50"
            >
              {creating ? 'Creando...' : createSheet === 'album' ? 'Crear álbum' : 'Crear carpeta'}
            </button>
          </div>
        </div>
      )}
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
          onClose={() => { setPromotionEditor(null); setPromotionEditorErrors({}) }}
          onChange={(patch) => {
            setPromotionEditor((prev) => prev ? { ...prev, ...patch } : prev)
            setPromotionEditorErrors((prev) => ({
              ...prev,
              title: 'title' in patch ? undefined : prev.title,
              cover: 'coverFile' in patch || 'coverPreview' in patch ? undefined : prev.cover,
              price: 'priceNow' in patch ? undefined : prev.price,
              releaseDate: 'releaseDate' in patch ? undefined : prev.releaseDate,
              currencyId: 'currencyId' in patch ? undefined : prev.currencyId,
            }))
          }}
          onSave={() => void savePromotionEditor()}
          onStopPromotion={() => void stopPromotion()}
          onToast={showToast}
        />
      )}

      {purchaseSheetPromotion && (
        <PurchasePromotionSheet
          promotion={purchaseSheetPromotion}
          hasMiniPlayer={hasMiniPlayer}
          onClose={() => setPurchaseSheetPromotion(null)}
          onPurchased={() => {
            showToast('Compra enviada, espera la aprobación del DJ')
            void Promise.all([fetchActivePromotions(), fetchPurchasedPromotions()])
            setTab('purchased')
          }}
          onToast={showToast}
        />
      )}
    </div>
  )
}
