import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useAuthStore } from './authStore'
import { usePlayerStore } from './playerStore'
import { getApiUrl, getNotificationApiUrl } from '../config'

// One-time cleanup: DJ albums used to be simulated in localStorage before the
// backend albums API existed. The key is no longer read anywhere — remove any
// stale copy left on devices.
try {
  localStorage.removeItem('xtm_dj_albums_v1')
} catch { }
import { getEffectiveTrackBpm } from '../utils/bpmStore'
import { randomIdSuffix } from '../utils/secureRandom'
import { deleteOfflineTrackBlob, saveOfflineTrackBlob } from '../offlineStorage'

export interface Track {
  trackId?: string
  id: string
  title: string
  channel: string
  thumbnail: string
  url: string
  source?: 'youtube' | 'soundcloud'
  durationRaw?: string
  bpm?: number
  fileName?: string
  order?: number
  clipStartSec?: number
  clipEndSec?: number
  canPlay?: boolean
  persist_bucket?: boolean
  bucketSaved?: boolean
  isTrackDjPrivate?: boolean
  // Canción agregada desde el dispositivo: su audio vive solo en IndexedDB de
  // este navegador (offlineStorage.ts), nunca se sube ni sincroniza al backend.
  isLocalOnly?: boolean
}

export interface UserSummary {
  id: string
  name: string
  lastName: string
  email: string
  username?: string | null
  avatarUrl?: string | null
  // Rol aplanado ('INSTRUCTOR' | 'DJ' | 'ADMINISTRADOR' | 'ROOT'). Solo lo devuelven
  // algunos endpoints; se usa para listar solo instructores al compartir una carpeta.
  role?: string | null
  // Solo los devuelve /library/users. Compartir una carpeta exige suscripción activa,
  // así que se usan para no ofrecer destinatarios que el backend va a rechazar.
  subscriptionActive?: boolean | null
  subscriptionStartedAt?: string | null
}

// Feature "Seguir usuarios": descubrir DJ/Instructores, seguirlos, ver su
// perfil y compartirles playlists. Independiente del social graph de shares.
export interface SocialUser extends UserSummary {
  subscriptionActive: boolean
  isFollowing: boolean
  followersCount?: number
}

export interface SharedWithUserItem {
  id: string
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED'
  createdAt: string
  name: string
  isPublic: boolean
  kind: 'playlist' | 'uploaded'
}

export interface NotificationItem {
  id: string
  type:
  | 'PLAYLIST_SHARED'
  | 'SHARE_ACCEPTED'
  | 'SHARE_REJECTED'
  | 'TRACK_PROMOTION_CREATED'
  | 'TRACK_PROMOTION_UPDATED'
  | 'TRACK_PROMOTION_PURCHASED'
  | 'TRACK_PROMOTION_RELEASED'
  | 'TRACK_PROMOTION_REJECTED'
  | 'SYSTEM'
  title: string
  message: string
  payload?: any
  isRead: boolean
  createdAt: string
}

export interface SharedPlaylist {
  id: string
  type: 'YOUTUBE' | 'UPLOAD'
  name: string
  fromUser: UserSummary
  isPinned?: boolean
  pinnedAt?: string
  tracks: Track[]
}

export interface UploadedPlaylist {
  id: string
  name: string
  status: 'LOCAL_PENDING' | 'SYNCED' | 'FAILED'
  isPinned?: boolean
  pinnedAt?: string
  tracks: Track[]
}

export interface DjSoldPlaylist {
  id: string
  name: string
  isPublic?: boolean
  isPinned?: boolean
  pinnedAt?: string
  coverUrl?: string
  // Un DJ sin dj_master_access no puede modificar (solo reproducir) una
  // carpeta propia que en realidad creó un Admin/Root en su nombre.
  createdByAdminOrRoot?: boolean
  // Ya tiene una promoción (sin importar si está activa o no) — el selector
  // de "crear promoción" la excluye para no ofrecer duplicados.
  hasPromotion?: boolean
  // false mientras la carpeta no tiene promoción activa: el dueño/admin/master la ven
  // igual (para promocionarla) pero los instructores/suscriptores no. Útil para un badge.
  isAvailable?: boolean
  djUser?: UserSummary
  tracks: Track[]
}

export interface DjSharedPlaylist {
  id: string
  playlistId?: string
  name: string
  isPublic?: boolean
  status: 'PENDING' | 'APPROVED' | 'REJECTED'
  canPlay: boolean
  warning?: string | null
  albumName?: string
  albumCreatedAt?: string | null
  coverUrl?: string
  hasPromotion?: boolean
  djUser: UserSummary
  toUser: UserSummary
  tracks: Track[]
}

export interface DjSoldShareItem {
  id: string
  status: 'PENDING' | 'APPROVED' | 'REJECTED'
  fromUser: UserSummary
  toUser: UserSummary
  isFromDj?: boolean
  createdAt: string
  respondedAt?: string | null
}

export interface TrackPromotionTrackRef {
  id: string
  title: string
  durationRaw?: string
  thumbnail?: string
  previewUrl?: string
  djSoldPlaylistId?: string
}

export interface CurrencyItem {
  id: string
  currency: string
  rate: string
  iso4217: string
  active: boolean
  isCheckRateApi: boolean
  currencyToId: string | null
}

export interface BillingRateItem {
  id: string
  rateName: string
  average: number
  dateRate: string | null
  available: boolean
  active: boolean
  // MANUAL = la cargó un humano; API = la trajo el worker de sincronización.
  source: 'MANUAL' | 'API'
  currency?: CurrencyItem
}

// Moneda cuyo cobro está detenido por falta de tasa vigente. `pendingRate` es la tasa de hoy
// que el worker ya creó pero está sin activar: permite ofrecer "Activar" en un clic en vez de
// obligar al admin a teclear el valor otra vez.
export interface StaleRateInfo {
  currencyId: string
  currency: string
  iso4217: string
  availableRate: { id: string; dateRate: string | null; average: number; rateName: string } | null
  pendingRate: { id: string; dateRate: string | null; average: number; rateName: string } | null
}

export interface BillingRatesHealth {
  stale: StaleRateInfo[]
  blocking: boolean
}

export interface BillingRateSyncSettings {
  enabled: boolean
  autoActivate: boolean
  alertTime: string
  syncFrom: string
  syncTo: string
  excludedWeekdays: number[]
  notifyByApp: boolean
  notifyByEmail: boolean
  lastRunAt: string | null
  lastRunTrigger: string | null
  lastRunSummary: {
    trigger?: string
    at?: string
    results?: Array<{ currencyId: number; iso4217: string; status: string; average?: number; mode?: 'api' | 'api-fallback' | 'fixed' }>
  } | null
  // Monedas con tasa automática. No es una columna de settings: son las que tienen
  // isCheckRateApi=true (una sola fuente de verdad con la pantalla de Monedas).
  currencyIds: string[]
  currencies: Array<{ id: string; currency: string; iso4217: string; isCheckRateApi: boolean }>
}

export interface BankItem {
  id: string
  bankName: string
  bankCode: string
  active: boolean
}

// PROMOTION: cuenta donde el instructor paga al comprar una promoción de
// pista DJ. MEMBERSHIP: cuenta donde el usuario paga su membresía. Una sola
// tabla/tipo para ambos flujos, distinguidos por `classification`.
export type BankAccountClassification = 'PROMOTION' | 'MEMBERSHIP'

export interface BankAccountItem {
  id: string
  bankId: string
  bank?: BankItem
  accountType: string
  accountNumber: string
  companyName: string
  accountDocument: string
  phone: string
  active: boolean
  isDigital: boolean
  email?: string
  isForeign: boolean
  isPagoMovil: boolean
  isCaja: boolean
  providerName?: string
  currencyId?: string
  currency?: CurrencyItem
  createdAt?: string
  classification: BankAccountClassification
  paymentTypes: MembershipPaymentTypeItem[]
}

export const formatCurrencySelectorLabel = (currency: { rate: string; iso4217: string }) =>
  `${currency.iso4217}`

export interface MembershipSettingsItem {
  id: string
  graceDaysBusiness: number
  billingCycleDays: number
}

export interface MembershipPriceConfigItem {
  id: string
  currencyId: string
  amount: number
  active: boolean
  currency?: CurrencyItem
}

export interface MembershipPaymentTypeItem {
  id: string
  name: string
  type: string
  active: boolean
}

export interface MembershipPaymentRequestItem {
  id: string
  paymentDate: string
  bankName: string
  amount: number
  referenceNo: string
  // DUPLICATE: pago que fue aprobado y luego se detectó como el mismo pago bancario
  // que otro (misma referencia). No cuenta como pago válido y su efecto sobre el
  // vencimiento ya fue revertido.
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'DUPLICATE'
  reviewedAt?: string | null
  createdAt: string
  currency?: CurrencyItem | null
  bankAccount?: BankAccountItem | null
  paymentType?: MembershipPaymentTypeItem | null
  payerBank?: string | null
  configuredAmount?: number | null
  billingRate?: BillingRateItem | null
  user?: UserSummary & { subscriptionActive?: boolean; subscriptionStartedAt?: string | null; membershipSubscription?: { currentDueDate?: string | null; firstPaymentDate?: string | null } }
}

// Moneda válida para pagar una promoción, con la tasa activa resuelta en
// vivo al momento de leer (no una tasa congelada al crear la promoción).
export interface PromotionCurrencyOption {
  currency: CurrencyItem
  // Precio configurado para esta moneda según el tipo de promoción
  // (track_promotion_price_configs); en promociones sin tipo, cae al
  // priceNow manual de la promoción.
  amount: number
  activeBillingRate: { average: number; dateRate: string | null; rateName: string } | null
  // ¿Esta moneda necesita tasa de cambio para poder cobrar? (isCheckRateApi)
  requiresBillingRate: boolean
  // Cobro detenido: requiere tasa y la disponible falta o es de un día ya cerrado.
  rateStale: boolean
}

export interface PromotionTypeItem {
  id: string
  name: string
  active: boolean
}

export interface PromotionPriceConfigItem {
  id: string
  promotionTypeId: string
  currencyId: string
  currency?: CurrencyItem
  amount: number
  active: boolean
}

// Cómo pagó el comprador — declarado al comprar (PurchasePromotionSheet), se
// muestra tanto al comprador (su propio recibo) como al DJ/master revisando
// una venta (para verificarla antes de aprobar/rechazar).
export interface PromotionPaymentInfo {
  amount: number
  referenceNo: string
  payerBank: string
  paymentDate: string
  createdAt: string
  bankAccount: {
    isDigital: boolean
    isForeign: boolean
    isPagoMovil: boolean
    bankName: string | null
    accountType: string
    accountNumber: string | null
    companyName: string
    currency: { id: string; iso4217: string } | null
  } | null
}

export interface TrackPromotionItem {
  id: string
  title: string
  coverUrl?: string
  releaseDate: string
  endDate?: string | null
  propagate: boolean
  active: boolean
  priceNow: number
  // Carpeta pública: la promoción se entrega gratis y no tiene Vendidas/Pendientes.
  isPublic?: boolean
  // Tipo de promoción (Standard/Especial/Retro...): cuando está presente, el
  // precio/monedas se resolvieron desde track_promotion_price_configs.
  promotionType?: { id: string; name: string } | null
  currencies: PromotionCurrencyOption[]
  createdAt?: string
  updatedAt?: string
  // Un DJ sin dj_master_access no puede editar/aprobar/rechazar/liberar/
  // reproducir una promoción creada por Admin/Root, aunque viva en su propia
  // carpeta (dj_master_access permite crear en carpeta ajena).
  createdByAdminOrRoot?: boolean
  track: TrackPromotionTrackRef
  tracks?: TrackPromotionTrackRef[]
  djUser: UserSummary
  purchase?: {
    id: string
    status: 'PENDING' | 'RELEASED' | 'REJECTED'
    releasedAt?: string | null
    payment?: PromotionPaymentInfo | null
  } | null
  purchases?: Array<{
    id: string
    status: 'PENDING' | 'RELEASED' | 'REJECTED'
    createdAt: string
    releasedAt?: string | null
    instructorUser: UserSummary
    payment?: PromotionPaymentInfo | null
  }>
}

export interface PromotionSaleItem {
  id: string
  status: 'PENDING' | 'RELEASED' | 'REJECTED'
  createdAt: string
  releasedAt?: string | null
  instructorUser: UserSummary
  payment?: PromotionPaymentInfo | null
  promotion: {
    id: string
    title: string
    coverUrl?: string
    propagate: boolean
    active: boolean
    priceNow: number
    promotionType?: { id: string; name: string } | null
    currencies: PromotionCurrencyOption[]
    djUser?: UserSummary
    track: TrackPromotionTrackRef
    tracks?: TrackPromotionTrackRef[]
  }
}

const resolveBackendAssetUrl = (value: unknown) => {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw) || raw.startsWith('data:') || raw.startsWith('blob:')) return raw
  return getApiUrl(raw)
}

const normalizeDjSoldTrackUrl = (value: unknown) => {
  const raw = String(value || '').trim()
  if (!raw || raw.includes('/dj-sold-tracks/')) return ''
  return raw
}

const mapDjSoldTrackFromApi = (track: any, isPlaylistPublic?: boolean): Track => ({
  ...track,
  id: String(track?.id || ''),
  trackId: track?.trackId ? String(track.trackId) : undefined,
  title: String(track?.title || ''),
  channel: String(track?.channel || 'Pista Dj'),
  thumbnail: String(track?.thumbnail || ''),
  url: normalizeDjSoldTrackUrl(track?.url),
  durationRaw: String(track?.durationRaw || ''),
  fileName: track?.fileName ? String(track.fileName) : undefined,
  order: Number(track?.order || 0),
  isTrackDjPrivate: isPlaylistPublic === undefined ? track?.isTrackDjPrivate : !isPlaylistPublic,
})

const mapDjSoldPlaylistFromApi = (item: any): DjSoldPlaylist => ({
  ...item,
  id: String(item?.id || ''),
  name: String(item?.name || ''),
  coverUrl: resolveBackendAssetUrl(item?.coverUrl),
  tracks: Array.isArray(item?.tracks) ? item.tracks.map((t: any) => mapDjSoldTrackFromApi(t, !!item?.isPublic)) : [],
})

// The instructor groups shared carpetas by album name. The backend may expose it
// under several shapes; read all known ones so grouping works regardless.
const extractAlbumName = (item: any): string => {
  const candidates = [
    item?.albumName,
    item?.album_name,
    item?.album?.name,
    item?.playlist?.albumName,
    item?.playlist?.album_name,
    item?.playlist?.album?.name,
    item?.djSoldPlaylist?.album?.name,
  ]
  for (const c of candidates) {
    const v = String(c || '').trim()
    if (v) return v
  }
  return ''
}

const mapDjSharedFromApi = (item: any): DjSharedPlaylist => ({
  ...item,
  id: String(item?.id || ''),
  tracks: Array.isArray(item?.tracks)
    ? item.tracks.map((t: any) => mapDjSoldTrackFromApi(t, !!item?.isPublic))
    : [],
  albumName: extractAlbumName(item) || undefined,
  coverUrl: resolveBackendAssetUrl(item?.coverUrl) || undefined,
  albumCreatedAt: item?.albumCreatedAt || item?.album_created_at || item?.album?.createdAt || item?.playlist?.albumCreatedAt || item?.playlist?.createdAt || null,
})

export interface Playlist {
  id: string
  name: string
  isPublic?: boolean
  isPinned?: boolean
  pinnedAt?: string
  // Categoría custom a la que pertenece (tab dentro de Biblioteca). Sin valor =
  // aparece en la pestaña "Playlists" genérica.
  libraryCategoryId?: string | null
  tracks: Track[]
}

// Entrada del directorio de DJs. Los contadores los calcula el backend por agregación:
// la pantalla de DJs ya no necesita cargar el contenido de todos los DJs para mostrarlos.
export interface DjDirectoryEntry extends UserSummary {
  publicFolderCount?: number
  privateFolderCount?: number
  folderCount?: number
  promotionCount?: number
}

// Categoría de Biblioteca: agrupa playlists reales (no contiene canciones
// directamente). Solo categorías custom creadas por el usuario (p.ej.
// "Clases"). Las 4 estándar (Todos, Me Gusta, Playlists, Compartidas) son
// tabs fijos del frontend y no pasan por aquí.
export interface LibraryCategory {
  id: string
  name: string
  order?: number
}

export interface UploadDraft {
  id: string
  name: string
  files: File[]
  createdAt: number
}

interface LibraryState {
  likedSongs: Track[]
  playlists: Playlist[]
  // Canciones agregadas desde el dispositivo a una playlist concreta, indexadas
  // por playlistId. Solo viven en este navegador (audio en IndexedDB vía
  // offlineStorage.ts) y se mezclan dentro de playlists[].tracks al cargarlas;
  // nunca se envían al backend.
  localPlaylistTracks: Record<string, Track[]>
  // Orden visual completo (locales + remotas) por playlist, indexado por
  // playlistId. El backend solo conoce el orden de las remotas; este mapa es
  // lo que permite reconstruir la posición exacta de una canción local entre
  // las demás cuando playlists[] se vuelve a traer del servidor.
  playlistTrackOrder: Record<string, string[]>
  libraryCategories: LibraryCategory[]
  uploadedPlaylists: UploadedPlaylist[]
  uploadDrafts: UploadDraft[]
  djSoldPlaylists: DjSoldPlaylist[]
  djSharedPlaylists: DjSharedPlaylist[]
  activePromotions: TrackPromotionItem[]
  myPromotions: TrackPromotionItem[]
  purchasedPromotions: TrackPromotionItem[]
  promotionSales: PromotionSaleItem[]
  promotionTypes: PromotionTypeItem[]
  promotionPriceConfigs: PromotionPriceConfigItem[]
  currencies: CurrencyItem[]
  billingRates: BillingRateItem[]
  billingRatesHealth: BillingRatesHealth | null
  billingRateSyncSettings: BillingRateSyncSettings | null
  bankAccounts: BankAccountItem[]
  banks: BankItem[]
  membershipSettings: MembershipSettingsItem | null
  membershipPriceConfigs: MembershipPriceConfigItem[]
  membershipPaymentTypes: MembershipPaymentTypeItem[]
  myMembershipPaymentRequests: MembershipPaymentRequestItem[]
  allMembershipPaymentRequests: MembershipPaymentRequestItem[]
  users: UserSummary[]
  djsDirectory: DjDirectoryEntry[]
  notifications: NotificationItem[]
  sharedPlaylists: SharedPlaylist[]
  discoverUsers: SocialUser[]
  socialProfile: SocialUser | null
  sharedWithUser: SharedWithUserItem[]
  loading: boolean
  isLiked: (id: string) => boolean
  fetchLibrary: () => Promise<void>
  fetchLikes: () => Promise<void>
  fetchUsers: () => Promise<void>
  fetchDjsDirectory: () => Promise<void>
  searchPlaylistShareUsers: (query: string, limit?: number) => Promise<UserSummary[]>
  fetchNotifications: () => Promise<void>
  upsertNotification: (notification: NotificationItem) => void
  dismissNotificationLocal: (id: string) => void
  clearNotifications: () => Promise<void>
  markNotificationRead: (id: string) => Promise<void>
  respondShare: (shareId: string, action: 'accept' | 'reject') => Promise<void>
  fetchSharedPlaylists: () => Promise<void>
  setSharedPlaylistPinned: (shareId: string, isPinned: boolean) => Promise<void>
  removeSharedPlaylist: (shareId: string) => Promise<void>
  fetchUploadedPlaylists: () => Promise<void>
  fetchDjSoldPlaylists: () => Promise<void>
  fetchDjSharedPlaylists: () => Promise<void>
  removeDjSharedPlaylist: (shareId: string) => Promise<void>
  fetchActivePromotions: () => Promise<void>
  // scope='all' solo tiene efecto si el usuario tiene dj_master_access (el
  // backend lo re-verifica igual); un DJ normal siempre ve solo lo suyo.
  fetchMyPromotions: (scope?: 'all') => Promise<void>
  fetchPurchasedPromotions: () => Promise<void>
  fetchPromotionSales: (scope?: 'all') => Promise<void>
  fetchCurrencies: () => Promise<void>
  createCurrency: (payload: { currency: string; rate: string; iso4217: string; active?: boolean; isCheckRateApi?: boolean; currencyToId?: string | null }) => Promise<CurrencyItem>
  updateCurrency: (currencyId: string, payload: { currency?: string; rate?: string; iso4217?: string; active?: boolean; isCheckRateApi?: boolean; currencyToId?: string | null }) => Promise<CurrencyItem>
  fetchPromotionTypes: () => Promise<void>
  createPromotionType: (payload: { name: string; active?: boolean }) => Promise<PromotionTypeItem>
  updatePromotionType: (typeId: string, payload: { name?: string; active?: boolean }) => Promise<PromotionTypeItem>
  fetchPromotionPriceConfigs: (promotionTypeId?: string) => Promise<void>
  createPromotionPriceConfig: (payload: { promotionTypeId: string; currencyId: string; amount: number; active?: boolean }) => Promise<PromotionPriceConfigItem>
  updatePromotionPriceConfig: (configId: string, payload: { amount?: number; active?: boolean }) => Promise<PromotionPriceConfigItem>
  fetchDolarApiUrl: () => Promise<string>
  fetchBillingRates: () => Promise<void>
  previewBillingRate: (currencyId: string) => Promise<{ average: number | null; dateRate: string | null }>
  createBillingRate: (payload: { currencyId: string; rateName: string; average: number; dateRate?: string }) => Promise<BillingRateItem>
  updateBillingRate: (rateId: string, payload: { rateName?: string; average?: number; dateRate?: string | null; available?: boolean; active?: boolean }) => Promise<BillingRateItem>
  fetchBillingRatesHealth: () => Promise<void>
  fetchBillingRateSyncSettings: () => Promise<void>
  updateBillingRateSyncSettings: (payload: Partial<Pick<BillingRateSyncSettings, 'enabled' | 'autoActivate' | 'alertTime' | 'syncFrom' | 'syncTo' | 'excludedWeekdays' | 'notifyByApp' | 'notifyByEmail'>> & { currencyIds?: string[] }) => Promise<void>
  runBillingRateSyncNow: () => Promise<BillingRateSyncSettings['lastRunSummary']>
  fetchBanks: () => Promise<void>
  createBank: (payload: { bankName: string; bankCode: string; active?: boolean }) => Promise<BankItem>
  updateBank: (bankId: string, payload: { bankName?: string; bankCode?: string; active?: boolean }) => Promise<BankItem>
  fetchBankAccounts: (filters?: { classification?: BankAccountClassification; currencyId?: string; paymentTypeId?: string }) => Promise<void>
  createBankAccount: (payload: {
    bankId?: string
    accountType: string
    accountNumber?: string
    companyName: string
    accountDocument: string
    phone: string
    isDigital?: boolean
    email?: string
    isForeign?: boolean
    isPagoMovil?: boolean
    isCaja?: boolean
    providerName?: string
    currencyId?: string
    active?: boolean
    classification: BankAccountClassification
    paymentTypeIds?: string[]
  }) => Promise<BankAccountItem>
  updateBankAccount: (accountId: string, payload: {
    bankId?: string
    accountType?: string
    accountNumber?: string
    companyName?: string
    accountDocument?: string
    phone?: string
    isDigital?: boolean
    email?: string
    isForeign?: boolean
    isPagoMovil?: boolean
    isCaja?: boolean
    providerName?: string
    currencyId?: string
    active?: boolean
    classification?: BankAccountClassification
    paymentTypeIds?: string[]
  }) => Promise<BankAccountItem>
  fetchMembershipSettings: () => Promise<void>
  updateMembershipSettings: (payload: { graceDaysBusiness?: number; billingCycleDays?: number }) => Promise<MembershipSettingsItem>
  fetchMembershipPriceConfigs: () => Promise<void>
  upsertMembershipPriceConfig: (payload: { currencyId: string; amount: number; active?: boolean }) => Promise<MembershipPriceConfigItem>
  updateMembershipPriceConfig: (id: string, payload: { amount?: number; active?: boolean }) => Promise<MembershipPriceConfigItem>
  fetchMembershipPaymentTypes: () => Promise<void>
  createMembershipPaymentType: (payload: { name: string; type: string; active?: boolean }) => Promise<MembershipPaymentTypeItem>
  updateMembershipPaymentType: (id: string, payload: { name?: string; type?: string; active?: boolean }) => Promise<MembershipPaymentTypeItem>
  previewMembershipAmount: (currencyId: string) => Promise<{ configuredAmount: number; billingRateId: string | null; billingRateAverage: number | null; totalAmount: number }>
  submitMembershipPayment: (payload: {
    paymentDate: string
    referenceNo: string
    currencyId: string
    bankAccountId: string
    paymentTypeId: string
    payerBank?: string
  }) => Promise<void>
  fetchMyMembershipPayments: () => Promise<void>
  fetchAllMembershipPaymentRequests: (status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'DUPLICATE', userId?: string) => Promise<void>
  // refreshStatus: filtro con el que recargar la cola después de revisar. Sin él la
  // recarga trae TODOS los estados y la vista queda mostrando solicitudes que no
  // corresponden al tab activo.
  reviewMembershipPaymentRequest: (requestId: string, action: 'APPROVE' | 'REJECT', refreshStatus?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'DUPLICATE') => Promise<void>
  updateMembershipDueDate: (userId: string, currentDueDate: string) => Promise<void>
  registerMembershipPaymentManual: (userId: string, payload: {
    paymentDate: string
    referenceNo: string
    bankName: string
    amount: number
    currencyId?: string
    bankAccountId?: string
    paymentTypeId?: string
    payerBank?: string
    // Reancla el ciclo a la fecha de pago (nuevo vencimiento = esa fecha + 1 mes). La fecha
    // resultante la deriva el backend; acá solo viaja la decisión.
    overrideDueDate?: boolean
  }) => Promise<
    | {
      isFirstPayment?: boolean
      firstPaymentDate: string | null
      currentDueDate: string | null
    }
    | { pendingRequest: MembershipPaymentRequestItem }
    | { duplicates: MembershipPaymentRequestItem[] }
  >
  // Marca como DUPLICATE los pagos aprobados que comparten referencia con el elegido,
  // revirtiendo el ciclo que cada uno sumó al vencimiento.
  resolveDuplicatePayments: (userId: string, keepRequestId: string) => Promise<{ duplicatedIds: number[]; currentDueDate: string | null }>
  fetchDiscoverUsers: (query?: string) => Promise<void>
  fetchSocialProfile: (userId: string) => Promise<void>
  followUser: (userId: string) => Promise<void>
  unfollowUser: (userId: string) => Promise<void>
  fetchSharedWithUser: (userId: string) => Promise<void>
  getPromotionById: (promotionId: string) => Promise<TrackPromotionItem | null>
  createPromotion: (payload: {
    title: string
    djSoldTrackId?: string
    djSoldPlaylistId: string
    releaseDate: string
    endDate?: string | null
    propagate: boolean
    priceNow: number
    currencyIds?: string[]
    // Tipo de promoción: cuando se manda, el precio/monedas se resuelven en el
    // backend desde track_promotion_price_configs — priceNow/currencyIds se
    // ignoran en ese caso (solo aplican al flujo manual legacy).
    promotionTypeId?: string
    coverFile?: File | null
  }) => Promise<TrackPromotionItem>
  updatePromotion: (promotionId: string, payload: {
    title: string
    releaseDate: string
    endDate?: string | null
    propagate: boolean
    active: boolean
    priceNow: number
    currencyIds?: string[]
    promotionTypeId?: string
    coverFile?: File | null
  }) => Promise<TrackPromotionItem>
  togglePromotionPropagate: (promotionId: string, payload: { propagate: boolean; active?: boolean }) => Promise<void>
  voidPromotion: (promotionId: string, reason: string) => Promise<void>
  buyPromotionTrack: (promotionId: string, payment?: {
    bankAccountId: string
    payerBank: string
    referenceNo: string
    amount: number
    paymentDate: string
  }) => Promise<{ id: string; status: 'PENDING' | 'RELEASED' | 'REJECTED' }>
  releasePromotionPurchase: (purchaseId: string) => Promise<void>
  rejectPromotionPurchase: (purchaseId: string) => Promise<void>
  createDjSoldPlaylist: (name: string, files: File[], onProgress?: (percent: number) => void) => Promise<void>
  createEmptyDjSoldPlaylist: (name: string, isPublic?: boolean, coverFile?: File | null, ownerUserId?: string) => Promise<string>
  renameDjSoldPlaylist: (playlistId: string, name: string) => Promise<void>
  createDjSoldPlaylistFromLibrary: (
    name: string,
    tracks: Array<Pick<Track, 'title' | 'url' | 'channel' | 'thumbnail' | 'durationRaw' | 'bpm'>>,
    isPublic?: boolean
  ) => Promise<string>
  appendTracksToDjSoldPlaylistFromLibrary: (
    playlistId: string,
    tracks: Array<Pick<Track, 'title' | 'url' | 'channel' | 'thumbnail' | 'durationRaw' | 'bpm'>>
  ) => Promise<void>
  fetchDjSoldPlaylistShares: (playlistId: string) => Promise<DjSoldShareItem[]>
  revokeDjSoldShare: (shareId: string) => Promise<void>
  appendTracksToDjSoldPlaylist: (playlistId: string, files: File[], onProgress?: (percent: number) => void) => Promise<Track[]>
  deleteDjSoldPlaylist: (playlistId: string) => Promise<void>
  deleteDjSoldTrack: (playlistId: string, trackId: string) => Promise<void>
  reorderDjSoldTracks: (playlistId: string, trackIds: string[]) => Promise<void>
  // allowLateSubscribers: el admin confirmó compartir igual con instructores cuya
  // suscripción empezó después de la fecha de la carpeta (el backend los filtra si no).
  shareDjSoldPlaylist: (playlistId: string, toUserIds: string[], albumName?: string, options?: { allowLateSubscribers?: boolean }) => Promise<void>
  broadcastDjSoldPlaylistPublic: (playlistId: string) => Promise<number>
  setDjSoldVisibility: (playlistId: string, isPublic: boolean) => Promise<void>
  approveDjSoldShare: (shareId: string, action: 'approve' | 'reject') => Promise<void>
  setUploadedPlaylistPinned: (uploadedPlaylistId: string, isPinned: boolean) => Promise<void>
  toggleLike: (track: Track) => Promise<void>
  createPlaylist: (name: string, firstTrack?: Track, isPublic?: boolean, libraryCategoryId?: string | null) => Promise<void>
  renamePlaylist: (playlistId: string, name: string) => Promise<void>
  setPlaylistPinned: (playlistId: string, isPinned: boolean) => Promise<void>
  addToPlaylist: (playlistId: string, track: Track) => Promise<void>
  removeFromPlaylist: (playlistId: string, trackId: string) => Promise<void>
  deletePlaylist: (playlistId: string) => Promise<void>
  addLocalTrackToPlaylist: (playlistId: string, file: File) => Promise<void>
  removeLocalTrackFromPlaylist: (playlistId: string, trackId: string) => Promise<void>
  reorderLikedSongs: (trackIds: string[]) => Promise<void>
  reorderPlaylistTracks: (playlistId: string, trackIds: string[]) => Promise<void>
  fetchLibraryCategories: () => Promise<void>
  createLibraryCategory: (name: string) => Promise<string>
  renameLibraryCategory: (categoryId: string, name: string) => Promise<void>
  reorderLibraryCategories: (categoryIds: string[]) => Promise<void>
  deleteLibraryCategory: (categoryId: string) => Promise<void>
  sharePlaylist: (playlistId: string, toUserId: string) => Promise<any>
  shareUploadedPlaylist: (uploadedPlaylistId: string, toUserId: string) => Promise<void>
  deleteUploadedPlaylist: (uploadedPlaylistId: string) => Promise<void>
  deleteUploadedTrack: (uploadedPlaylistId: string, trackId: string) => Promise<void>
  reorderUploadedTracks: (uploadedPlaylistId: string, trackIds: string[]) => Promise<void>
  appendTracksToUploadedPlaylist: (uploadedPlaylistId: string, files: File[], onProgress?: (percent: number) => void) => Promise<void>
  createUploadDraft: (name: string, files?: File[]) => void
  appendFilesToUploadDraft: (id: string, files: File[]) => void
  removeFileFromUploadDraft: (id: string, fileName: string) => void
  removeFileAtFromUploadDraft: (id: string, fileIndex: number) => void
  deleteUploadDraft: (id: string) => void
  syncUploadDraft: (id: string, onProgress?: (percent: number) => void) => Promise<void>
  clearSessionData: () => void
}

const toAPITrack = (track: Track) => ({
  ytId: track.id,
  ytUrl: track.url,
  title: track.title,
  channel: track.channel || '',
  thumbnail: track.thumbnail || '',
  durationRaw: track.durationRaw || '',
  bpm: getEffectiveTrackBpm(track),
  isTrackDjPrivate: track.isTrackDjPrivate,
})

const withPersistBucket = (track: Track): Track => ({ ...track, persist_bucket: true })
const withPersistBucketTracks = (tracks: Track[] = []): Track[] => tracks.map(withPersistBucket)
const withPersistBucketPlaylists = <T extends { tracks: Track[] }>(playlists: T[] = []): T[] =>
  playlists.map((playlist) => ({ ...playlist, tracks: withPersistBucketTracks(playlist.tracks) }))
const trackOrderRefs = (track: Track) =>
  Array.from(new Set([track.trackId, track.id].map((id) => String(id || '').trim()).filter(Boolean)))
const trackOrderKey = (track: Track) => trackOrderRefs(track)[0] || ''
const trackOrderRank = (rank: Map<string, number>, track: Track) => {
  for (const ref of trackOrderRefs(track)) {
    if (rank.has(ref)) return rank.get(ref)!
  }
  return Number.MAX_SAFE_INTEGER
}
// El backend nunca conoce las canciones locales (solo viven en este navegador),
// así que cada vez que se refresca playlists[] desde la API hay que volver a
// mezclarlas adentro. Si hay un orden completo persistido (playlistTrackOrder,
// guardado al reordenar o al agregar una canción local) se usa para intercalar
// las locales en su posición real; si no, se las apila al final (estado nuevo).
const mergeLocalTracksIntoPlaylists = (
  playlists: Playlist[] = [],
  localPlaylistTracks: Record<string, Track[]> = {},
  playlistTrackOrder: Record<string, string[]> = {}
): Playlist[] =>
  playlists.map((playlist) => {
    const localTracks = localPlaylistTracks[playlist.id]
    if (!localTracks?.length) return playlist
    const combined = [...playlist.tracks, ...localTracks]
    const order = playlistTrackOrder[playlist.id]
    if (!order?.length) return { ...playlist, tracks: combined }
    const rank = new Map(order.map((key, index) => [key, index]))
    const sorted = [...combined].sort((a, b) => trackOrderRank(rank, a) - trackOrderRank(rank, b))
    return { ...playlist, tracks: sorted }
  })
const getResponseError = async (res: Response, fallback: string) => {
  const data = await res.json().catch(() => ({}))
  return typeof data?.error === 'string' && data.error.trim() ? data.error : fallback
}

const getTokenHeader = () => {
  const token = useAuthStore.getState().token
  return token ? { Authorization: `Bearer ${token}` } : {}
}

const hasActiveSession = () => {
  const auth = useAuthStore.getState()
  return Boolean(auth.isAuthenticated && auth.token)
}

const canFetchOwnedDjSoldPlaylists = () => {
  const role = String(useAuthStore.getState().user?.role || '').toUpperCase()
  return role === 'DJ' || role === 'ADMINISTRADOR' || role === 'ROOT'
}

const canFetchUsers = () => {
  if (!hasActiveSession()) return false
  const role = String(useAuthStore.getState().user?.role || '').toUpperCase()
  return role === 'DJ' || role === 'ADMINISTRADOR' || role === 'ROOT'
}

const isOfflineMode = () => typeof navigator !== 'undefined' && !navigator.onLine

const sortPinnedFirst = <T extends { isPinned?: boolean; pinnedAt?: string }>(items: T[]) =>
  [...items].sort((a, b) => {
    const pinCmp = Number(!!b.isPinned) - Number(!!a.isPinned)
    if (pinCmp !== 0) return pinCmp
    const aTime = a.pinnedAt ? new Date(a.pinnedAt).getTime() : 0
    const bTime = b.pinnedAt ? new Date(b.pinnedAt).getTime() : 0
    return bTime - aTime
  })

const uploadWithProgress = (
  url: string,
  formData: FormData,
  token: string | null,
  onProgress?: (percent: number) => void,
  isRetry = false
): Promise<any> =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url, true)
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)

    xhr.upload.onprogress = (event) => {
      if (!onProgress || !event.lengthComputable) return
      const percent = Math.min(100, Math.max(0, Math.round((event.loaded / event.total) * 100)))
      onProgress(percent)
    }

    xhr.onload = () => {
      let data: any = {}
      try {
        data = JSON.parse(xhr.responseText || '{}')
      } catch {
        data = {}
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100)
        resolve(data)
        return
      }
      // XMLHttpRequest no pasa por el interceptor global de fetch, asi que el 401 se
      // recupera aca: se refresca la sesion y se reintenta la subida UNA vez con el token
      // nuevo. Sin esto, una subida larga que cruza el vencimiento del token se perdia.
      if (xhr.status === 401 && !isRetry) {
        // Sin notifyOnUnauthorized: recuperar no es decidir que la sesion murio. Eso queda
        // para el socket (revocacion explicita) y ensureFreshSessionOrRecover.
        useAuthStore
          .getState()
          .refreshSession()
          .then((refreshed) => {
            if (!refreshed) {
              reject(new Error('No se pudo subir. Reintenta en unos segundos.'))
              return
            }
            uploadWithProgress(url, formData, useAuthStore.getState().token, onProgress, true)
              .then(resolve)
              .catch(reject)
          })
          .catch(() => reject(new Error(data.error || 'No se pudo subir archivos')))
        return
      }
      reject(new Error(data.error || 'No se pudo subir archivos'))
    }

    xhr.onerror = () => reject(new Error('Error de red al subir archivos'))
    xhr.send(formData)
  })

const formatDurationRawFromSeconds = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

const LIBRARY_CACHE_KEY = 'xtreme_library_cache_v1'
const LIBRARY_FETCH_TIMEOUT_MS = 7000
const NOTIFICATIONS_FETCH_TIMEOUT_MS = 12000

const isAbortLikeError = (error: unknown) => {
  const name = String((error as any)?.name || '').toLowerCase()
  const message = String((error as any)?.message || '').toLowerCase()
  return name === 'aborterror' || message.includes('aborted') || message.includes('abort')
}

const fetchWithTimeout = async (input: RequestInfo | URL, init?: RequestInit, timeoutMs = LIBRARY_FETCH_TIMEOUT_MS) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(input, { ...(init || {}), signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

const readAudioDurationRaw = (file: File): Promise<string> =>
  new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const audio = document.createElement('audio')
    audio.preload = 'metadata'
    audio.src = url
    const done = (value = '') => {
      URL.revokeObjectURL(url)
      resolve(value)
    }
    audio.onloadedmetadata = () => {
      const duration = Number(audio.duration)
      if (!Number.isFinite(duration) || duration <= 0) return done('')
      return done(formatDurationRawFromSeconds(duration))
    }
    audio.onerror = () => done('')
  })

const buildDurationMapByFileName = async (files: File[]) => {
  const pairs = await Promise.all(
    files.map(async (file) => [file.name, await readAudioDurationRaw(file)] as const)
  )
  return Object.fromEntries(pairs.filter(([, durationRaw]) => !!durationRaw))
}

const mapCurrencyFromApi = (item: any): CurrencyItem | null =>
  item
    ? {
      id: String(item?.id || ''),
      currency: String(item?.currency || ''),
      rate: String(item?.rate || ''),
      iso4217: String(item?.iso4217 || ''),
      active: item?.active !== false,
      isCheckRateApi: !!item?.isCheckRateApi,
      currencyToId: item?.currencyToId != null ? String(item.currencyToId) : null,
    }
    : null

const mapBankFromApi = (item: any): BankItem | null =>
  item
    ? {
      id: String(item?.id || ''),
      bankName: String(item?.bankName || ''),
      bankCode: String(item?.bankCode || ''),
      active: item?.active !== false,
    }
    : null

const mapBillingRateFromApi = (item: any): BillingRateItem | null =>
  item
    ? {
      id: String(item?.id || ''),
      rateName: String(item?.rateName || ''),
      average: Number(item?.average || 0),
      dateRate: item?.dateRate ? String(item.dateRate) : null,
      available: item?.available !== false,
      active: item?.active !== false,
      source: item?.source === 'API' ? 'API' : 'MANUAL',
      currency: mapCurrencyFromApi(item?.currency) || undefined,
    }
    : null

const mapStaleRateFromApi = (item: any): StaleRateInfo | null => {
  if (!item) return null
  const mapRate = (raw: any) =>
    raw
      ? {
        id: String(raw?.id || ''),
        dateRate: raw?.dateRate ? String(raw.dateRate) : null,
        average: Number(raw?.average || 0),
        rateName: String(raw?.rateName || ''),
      }
      : null
  return {
    currencyId: String(item?.currencyId || ''),
    currency: String(item?.currency || ''),
    iso4217: String(item?.iso4217 || ''),
    availableRate: mapRate(item?.availableRate),
    pendingRate: mapRate(item?.pendingRate),
  }
}

const mapMembershipPaymentTypeFromApi = (item: any): MembershipPaymentTypeItem | null =>
  item
    ? {
      id: String(item?.id || ''),
      name: String(item?.name || ''),
      type: String(item?.type || ''),
      active: item?.active !== false,
    }
    : null

const mapBankAccountFromApi = (item: any): BankAccountItem => ({
  id: String(item?.id || ''),
  bankId: String(item?.bankId || item?.bank?.id || ''),
  bank: mapBankFromApi(item?.bank) || undefined,
  accountType: String(item?.accountType || ''),
  accountNumber: String(item?.accountNumber || ''),
  companyName: String(item?.companyName || ''),
  accountDocument: String(item?.accountDocument || ''),
  phone: String(item?.phone || ''),
  active: item?.active !== false,
  isDigital: !!item?.isDigital,
  email: item?.email ? String(item.email) : undefined,
  isForeign: !!item?.isForeign,
  isPagoMovil: !!item?.isPagoMovil,
  isCaja: !!item?.isCaja,
  providerName: item?.providerName ? String(item.providerName) : undefined,
  currencyId: item?.currencyId ? String(item.currencyId) : undefined,
  currency: mapCurrencyFromApi(item?.currency) || undefined,
  createdAt: item?.createdAt ? String(item.createdAt) : undefined,
  classification: (item?.classification === 'MEMBERSHIP' ? 'MEMBERSHIP' : 'PROMOTION'),
  paymentTypes: Array.isArray(item?.paymentTypes)
    ? (item.paymentTypes.map((pt: any) => mapMembershipPaymentTypeFromApi(pt?.paymentType || pt)).filter(Boolean) as MembershipPaymentTypeItem[])
    : [],
})

const mapMembershipSettingsFromApi = (item: any): MembershipSettingsItem | null =>
  item
    ? {
      id: String(item?.id || ''),
      graceDaysBusiness: Number(item?.graceDaysBusiness ?? 3),
      billingCycleDays: Number(item?.billingCycleDays ?? 30),
    }
    : null

const mapMembershipPriceConfigFromApi = (item: any): MembershipPriceConfigItem | null =>
  item
    ? {
      id: String(item?.id || ''),
      currencyId: String(item?.currencyId || ''),
      amount: Number(item?.amount || 0),
      active: item?.active !== false,
      currency: mapCurrencyFromApi(item?.currency) || undefined,
    }
    : null

const mapMembershipPaymentRequestFromApi = (item: any): MembershipPaymentRequestItem => ({
  id: String(item?.id || ''),
  paymentDate: String(item?.paymentDate || ''),
  bankName: String(item?.bankName || ''),
  amount: Number(item?.amount || 0),
  referenceNo: String(item?.referenceNo || ''),
  status: (item?.status || 'PENDING') as 'PENDING' | 'APPROVED' | 'REJECTED',
  reviewedAt: item?.reviewedAt || null,
  createdAt: String(item?.createdAt || ''),
  currency: mapCurrencyFromApi(item?.currency),
  bankAccount: item?.bankAccount ? mapBankAccountFromApi(item.bankAccount) : null,
  paymentType: mapMembershipPaymentTypeFromApi(item?.paymentType),
  payerBank: item?.payerBank || null,
  configuredAmount: item?.configuredAmount !== undefined && item?.configuredAmount !== null ? Number(item.configuredAmount) : null,
  billingRate: mapBillingRateFromApi(item?.billingRate),
  user: item?.user
    ? {
      id: String(item.user.id || ''),
      name: String(item.user.name || ''),
      lastName: String(item.user.lastName || ''),
      email: String(item.user.email || ''),
      username: item.user.username || null,
      subscriptionActive: item.user.subscriptionActive,
      subscriptionStartedAt: item.user.subscriptionStartedAt || null,
      membershipSubscription: item.user.membershipSubscription
        ? {
          currentDueDate: item.user.membershipSubscription.currentDueDate || null,
          firstPaymentDate: item.user.membershipSubscription.firstPaymentDate || null,
        }
        : undefined,
    }
    : undefined,
})

const mapPromotionTypeFromApi = (item: any): PromotionTypeItem | null =>
  item
    ? {
      id: String(item?.id || ''),
      name: String(item?.name || ''),
      active: item?.active !== false,
    }
    : null

const mapPromotionPriceConfigFromApi = (item: any): PromotionPriceConfigItem | null =>
  item
    ? {
      id: String(item?.id || ''),
      promotionTypeId: String(item?.promotionTypeId || ''),
      currencyId: String(item?.currencyId || ''),
      amount: Number(item?.amount || 0),
      active: item?.active !== false,
      currency: mapCurrencyFromApi(item?.currency) || undefined,
    }
    : null

const mapPromotionCurrenciesFromApi = (raw: any): PromotionCurrencyOption[] =>
  Array.isArray(raw)
    ? raw
      .map((c: any) => {
        const currency = mapCurrencyFromApi(c?.currency)
        if (!currency) return null
        return {
          currency,
          amount: Number(c?.amount || 0),
          activeBillingRate: c?.activeBillingRate
            ? {
              average: Number(c.activeBillingRate.average || 0),
              dateRate: c.activeBillingRate.dateRate ? String(c.activeBillingRate.dateRate) : null,
              rateName: String(c.activeBillingRate.rateName || ''),
            }
            : null,
          requiresBillingRate: !!c?.requiresBillingRate,
          rateStale: !!c?.rateStale,
        }
      })
      .filter(Boolean) as PromotionCurrencyOption[]
    : []

const mapPaymentInfoFromApi = (raw: any): PromotionPaymentInfo | null =>
  raw
    ? {
      amount: Number(raw.amount || 0),
      referenceNo: String(raw.referenceNo || ''),
      payerBank: String(raw.payerBank || ''),
      paymentDate: String(raw.paymentDate || ''),
      createdAt: String(raw.createdAt || ''),
      bankAccount: raw.bankAccount
        ? {
          isDigital: !!raw.bankAccount.isDigital,
          isForeign: !!raw.bankAccount.isForeign,
          isPagoMovil: !!raw.bankAccount.isPagoMovil,
          bankName: raw.bankAccount.bankName || null,
          accountType: String(raw.bankAccount.accountType || ''),
          accountNumber: raw.bankAccount.accountNumber || null,
          companyName: String(raw.bankAccount.companyName || ''),
          currency: raw.bankAccount.currency
            ? { id: String(raw.bankAccount.currency.id), iso4217: String(raw.bankAccount.currency.iso4217 || '') }
            : null,
        }
        : null,
    }
    : null

const mapPromotionFromApi = (item: any): TrackPromotionItem => ({
  // Covers can come as relative backend path; always resolve against API base
  // so they never depend on current frontend host.
  coverUrl: (() => {
    const raw = String(item?.coverUrl || '').trim()
    if (!raw) return ''
    if (/^https?:\/\//i.test(raw) || raw.startsWith('data:')) return raw
    return getApiUrl(raw)
  })(),
  id: String(item?.id || ''),
  title: String(item?.title || ''),
  releaseDate: String(item?.releaseDate || ''),
  endDate: item?.endDate || null,
  propagate: !!item?.propagate,
  active: item?.active !== false,
  priceNow: Number(item?.priceNow || 0),
  isPublic: !!item?.isPublic,
  promotionType: item?.promotionType ? { id: String(item.promotionType.id), name: String(item.promotionType.name || '') } : null,
  currencies: mapPromotionCurrenciesFromApi(item?.currencies),
  createdAt: item?.createdAt,
  updatedAt: item?.updatedAt,
  createdByAdminOrRoot: !!item?.createdByAdminOrRoot,
  djUser: {
    id: String(item?.djUser?.id || ''),
    name: String(item?.djUser?.name || ''),
    lastName: String(item?.djUser?.lastName || ''),
    email: String(item?.djUser?.email || ''),
    username: item?.djUser?.username || null,
    avatarUrl: item?.djUser?.avatarUrl || null,
  },
  track: {
    id: String(item?.track?.id || ''),
    title: String(item?.track?.title || ''),
    durationRaw: String(item?.track?.durationRaw || ''),
    thumbnail: item?.track?.thumbnail || '',
    previewUrl: item?.track?.previewUrl || '',
    djSoldPlaylistId: item?.track?.djSoldPlaylistId ? String(item.track.djSoldPlaylistId) : undefined,
  },
  tracks: Array.isArray(item?.tracks)
    ? item.tracks.map((track: any) => ({
      id: String(track?.id || ''),
      title: String(track?.title || ''),
      durationRaw: String(track?.durationRaw || ''),
      thumbnail: track?.thumbnail || '',
      previewUrl: track?.previewUrl || '',
      djSoldPlaylistId: track?.djSoldPlaylistId ? String(track.djSoldPlaylistId) : undefined,
    }))
    : [],
  purchase: item?.purchase
    ? {
      id: String(item.purchase.id),
      status: item.purchase.status,
      releasedAt: item.purchase.releasedAt || null,
      payment: mapPaymentInfoFromApi(item.purchase.payment),
    }
    : null,
  purchases: Array.isArray(item?.purchases)
    ? item.purchases.map((purchase: any) => ({
      id: String(purchase?.id || ''),
      status: purchase?.status,
      createdAt: String(purchase?.createdAt || ''),
      releasedAt: purchase?.releasedAt || null,
      instructorUser: {
        id: String(purchase?.instructorUser?.id || ''),
        name: String(purchase?.instructorUser?.name || ''),
        lastName: String(purchase?.instructorUser?.lastName || ''),
        email: String(purchase?.instructorUser?.email || ''),
        username: purchase?.instructorUser?.username || null,
      },
      payment: mapPaymentInfoFromApi(purchase?.payment),
    }))
    : [],
})

const resolveNotificationId = (item: any): string => {
  const id = String(item?.id ?? '').trim()
  if (id) return id
  const eventId = String(item?.eventId ?? '').trim()
  const userId = String(item?.userId ?? '').trim()
  const createdAt = String(item?.createdAt ?? '').trim()
  if (eventId) return [eventId, userId || 'u', createdAt || 't'].join(':')
  return `local:${Date.now()}:${randomIdSuffix(6)}`
}

const normalizeNotificationItem = (item: any): NotificationItem => ({
  id: resolveNotificationId(item),
  type: String(item?.type || 'SYSTEM') as NotificationItem['type'],
  title: String(item?.title || ''),
  message: String(item?.message || ''),
  payload: item?.payload || undefined,
  isRead: !!item?.isRead,
  createdAt: String(item?.createdAt || new Date().toISOString()),
})

const mapNotificationListFromAnyResponse = (payload: any, unreadOnly = false): NotificationItem[] => {
  const maybeItems = Array.isArray(payload?.data?.items)
    ? payload.data.items
    : Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.items)
        ? payload.items
        : []
  const normalized = maybeItems.map(normalizeNotificationItem)
  return unreadOnly ? normalized.filter((item) => !item.isRead) : normalized
}

export const useLibraryStore = create<LibraryState>()(
  persist(
    (set, get) => ({
      likedSongs: [],
      playlists: [],
      localPlaylistTracks: {},
      playlistTrackOrder: {},
      libraryCategories: [],
      uploadedPlaylists: [],
      uploadDrafts: [],
      djSoldPlaylists: [],
      djSharedPlaylists: [],
      activePromotions: [],
      myPromotions: [],
      purchasedPromotions: [],
      promotionSales: [],
      promotionTypes: [],
      promotionPriceConfigs: [],
      currencies: [],
      billingRates: [],
      billingRatesHealth: null,
      billingRateSyncSettings: null,
      bankAccounts: [],
      banks: [],
      membershipSettings: null,
      membershipPriceConfigs: [],
      membershipPaymentTypes: [],
      myMembershipPaymentRequests: [],
      allMembershipPaymentRequests: [],
      users: [],
      djsDirectory: [],
      notifications: [],
      sharedPlaylists: [],
      discoverUsers: [],
      socialProfile: null,
      sharedWithUser: [],
      loading: false,

      isLiked: (id) => get().likedSongs.some((t) => t.id === id),

      fetchLibrary: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        set({ loading: true })
        try {
          const [likesRes, plRes, categoriesRes, uploadedRes] = await Promise.all([
            fetchWithTimeout(getApiUrl('/library/likes'), { headers }),
            fetchWithTimeout(getApiUrl('/library/playlists'), { headers }),
            fetchWithTimeout(getApiUrl('/library/categories'), { headers }),
            fetchWithTimeout(getApiUrl('/library/uploaded-playlists'), { headers }),
          ])
          // Sin este chequeo un 401 (o cualquier error) dejaba `data` en undefined, el
          // `|| []` de abajo lo convertia en arreglo vacio y la biblioteca se BORRABA en
          // pantalla. Preferimos conservar lo que ya estaba y reintentar despues.
          if (!likesRes.ok || !plRes.ok || !categoriesRes.ok || !uploadedRes.ok) {
            console.error(
              `fetchLibrary: respuesta no OK likes=${likesRes.status} playlists=${plRes.status} categories=${categoriesRes.status} uploaded=${uploadedRes.status}`
            )
            return
          }
          const [likesData, plData, categoriesData, uploadedData] = await Promise.all([
            likesRes.json(),
            plRes.json(),
            categoriesRes.json(),
            uploadedRes.json(),
          ])
          set({
            likedSongs: withPersistBucketTracks(likesData.data || []),
            playlists: mergeLocalTracksIntoPlaylists(
              sortPinnedFirst(withPersistBucketPlaylists(plData.data || [])),
              get().localPlaylistTracks,
              get().playlistTrackOrder
            ),
            libraryCategories: categoriesData.data || [],
            uploadedPlaylists: sortPinnedFirst(uploadedData.data || []),
          })
          if (canFetchOwnedDjSoldPlaylists()) {
            await get().fetchDjSoldPlaylists()
          }
          if (useAuthStore.getState().hasPermission('dj_promotion_view')) await get().fetchDjSharedPlaylists()
        } catch (e) {
          console.error('fetchLibrary error', e)
        } finally {
          set({ loading: false })
        }
      },

      fetchLikes: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        try {
          const headers = useAuthStore.getState().getHeaders()
          const res = await fetchWithTimeout(getApiUrl('/library/likes'), { headers })
          if (!res.ok) return
          const data = await res.json()
          set({ likedSongs: withPersistBucketTracks(data.data || []) })
        } catch (e) {
          console.error('fetchLikes error', e)
        }
      },

      fetchUsers: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        if (!canFetchUsers()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/library/users'), { headers })
        const data = await res.json()
        if (res.ok) set({ users: data.data || [] })
      },

      fetchDjsDirectory: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        try {
          const res = await fetchWithTimeout(getApiUrl('/djs/list'), { headers })
          if (!res.ok) return
          const data = await res.json().catch(() => ({}))
          const list = Array.isArray(data.data) ? data.data : []
          set({ djsDirectory: list })
        } catch {
          // Endpoint puede no existir todavía; se ignora silenciosamente.
        }
      },

      searchPlaylistShareUsers: async (query, limit = 20) => {
        if (isOfflineMode()) return []
        if (!hasActiveSession()) return []
        const q = String(query || '').trim()
        if (q.length < 2) return []
        const headers = useAuthStore.getState().getHeaders()
        const params = new URLSearchParams({ q, limit: String(Math.min(Math.max(limit, 1), 50)) })
        const res = await fetchWithTimeout(getApiUrl(`/library/playlists/share-users?${params.toString()}`), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return []
        return Array.isArray(data.data) ? data.data : []
      },

      upsertNotification: (notification) => {
        const normalized = normalizeNotificationItem(notification)
        if (!normalized.id) return
        set((s) => {
          const withoutCurrent = s.notifications.filter((n) => n.id !== normalized.id)
          const next = [normalized, ...withoutCurrent]
          next.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
          return { notifications: next.slice(0, 100) }
        })
      },

      dismissNotificationLocal: (id) => {
        if (!id) return
        set((s) => ({ notifications: s.notifications.filter((n) => n.id !== id) }))
      },

      clearNotifications: async () => {
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getNotificationApiUrl('/clear'), {
          method: 'POST',
          headers,
        })
        if (!res.ok) throw new Error('No se pudieron limpiar las notificaciones')

        set({ notifications: [] })
      },

      fetchNotifications: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        try {
          const headers = useAuthStore.getState().getHeaders()
          const res = await fetchWithTimeout(
            getNotificationApiUrl('?unreadOnly=true&limit=40'),
            { headers },
            NOTIFICATIONS_FETCH_TIMEOUT_MS
          )
          const data = await res.json().catch(() => ({}))
          if (!res.ok) return
          set({ notifications: mapNotificationListFromAnyResponse(data, true) })
        } catch (error) {
          if (isAbortLikeError(error)) return
          console.error('fetchNotifications error', error)
        }
      },

      markNotificationRead: async (id) => {
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getNotificationApiUrl(`/${id}/read`), { method: 'POST', headers })
        if (!res.ok) throw new Error('No se pudo marcar la notificación')
        set((s) => ({ notifications: s.notifications.filter((n) => n.id !== id) }))
      },

      respondShare: async (shareId, action) => {
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/shares/${shareId}/respond`), {
          method: 'POST',
          headers,
          body: JSON.stringify({ action }),
        })
        // Sin este chequeo un 403/404 se veia como exito: la notificacion se descartaba
        // y la playlist nunca aparecia en Compartidas.
        if (!res.ok) throw new Error('No se pudo responder la invitacion')
        if (action === 'accept') await get().fetchSharedPlaylists()
      },

      fetchSharedPlaylists: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/library/shared/playlists'), { headers })
        const data = await res.json()
        if (res.ok) set({ sharedPlaylists: sortPinnedFirst(data.data || []) })
      },

      setSharedPlaylistPinned: async (shareId, isPinned) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/shared/playlists/${shareId}/pin`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ isPinned }),
        })
        if (!res.ok) throw new Error('No se pudo fijar compartida')
        const nowIso = new Date().toISOString()
        set((s) => ({
          sharedPlaylists: sortPinnedFirst(
            s.sharedPlaylists.map((p) =>
              p.id === shareId
                ? { ...p, isPinned, pinnedAt: isPinned ? nowIso : undefined }
                : p
            )
          ),
        }))
      },

      removeSharedPlaylist: async (shareId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/shared/playlists/${shareId}`), {
          method: 'DELETE',
          headers,
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo eliminar compartida')
        set((s) => ({
          sharedPlaylists: s.sharedPlaylists.filter((playlist) => String(playlist.id) !== String(shareId)),
        }))
      },

      fetchUploadedPlaylists: async () => {
        if (isOfflineMode()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/library/uploaded-playlists'), { headers })
        const data = await res.json()
        if (res.ok) set({ uploadedPlaylists: sortPinnedFirst(data.data || []) })
      },

      fetchDjSoldPlaylists: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        if (!canFetchOwnedDjSoldPlaylists()) {
          set({ djSoldPlaylists: [] })
          return
        }
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/library/dj-sold/playlists'), { headers })
        const data = await res.json().catch(() => ({}))
        if (res.ok) set({ djSoldPlaylists: sortPinnedFirst((data.data || []).map(mapDjSoldPlaylistFromApi)) })
      },

      fetchDjSharedPlaylists: async () => {
        if (isOfflineMode()) return
        const headers = useAuthStore.getState().getHeaders()
        // Single source: the flat list returns full carpetas (tracks for playback) and the
        // album name per carpeta. mapDjSharedFromApi reads albumName in any shape the
        // backend uses, so the instructor groups correctly without a second request.
        // Timeout más largo que el resto: este feed devuelve carpetas con sus pistas y es
        // el más pesado de la biblioteca. Con el timeout general de 7 s, un abort dejaba
        // `djSharedPlaylists` vacío y la pantalla de DJs mostraba solo promociones, sin
        // ningún indicio del fallo.
        const res = await fetchWithTimeout(getApiUrl('/library/dj-sold/shared'), { headers }, 25000)
        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          // No se deja el estado anterior en silencio: quien llama necesita poder
          // distinguir "no hay carpetas" de "no se pudieron traer".
          throw new Error(data?.error || 'No se pudieron cargar las carpetas compartidas')
        }
        // The backend is the single source of truth for subscription visibility
        // (date-only gate). No extra client-side filtering — that double-gated and
        // dropped valid carpetas.
        set({ djSharedPlaylists: (data.data || []).map(mapDjSharedFromApi) })
      },

      removeDjSharedPlaylist: async (shareId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/dj-sold/shared/${shareId}`), {
          method: 'DELETE',
          headers,
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo eliminar pista compartida')
        set((s) => ({
          djSharedPlaylists: s.djSharedPlaylists.filter((playlist) => String(playlist.id) !== String(shareId)),
        }))
      },

      fetchActivePromotions: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/library/promotions/active'), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const role = String(useAuthStore.getState().user?.role || '')
        const promotionsRaw = Array.isArray(data?.data) ? data.data.map(mapPromotionFromApi) : []
        const promotions = role === 'INSTRUCTOR'
          ? promotionsRaw.filter((promotion) => promotion.purchase?.status !== 'RELEASED' && promotion.purchase?.status !== 'PENDING')
          : promotionsRaw
        set({ activePromotions: promotions })
      },

      fetchMyPromotions: async (scope) => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const url = scope === 'all' ? '/library/promotions/mine?scope=all' : '/library/promotions/mine'
        const res = await fetchWithTimeout(getApiUrl(url), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const promotions = Array.isArray(data?.data) ? data.data.map(mapPromotionFromApi) : []
        set({ myPromotions: promotions })
      },

      fetchPurchasedPromotions: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/library/promotions/purchased'), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const promotions = Array.isArray(data?.data) ? data.data.map(mapPromotionFromApi) : []
        set({ purchasedPromotions: promotions })
      },

      fetchPromotionSales: async (scope) => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const url = scope === 'all' ? '/library/promotions/sales?scope=all' : '/library/promotions/sales'
        const res = await fetchWithTimeout(getApiUrl(url), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const sales: PromotionSaleItem[] = Array.isArray(data?.data)
          ? data.data.map((row: any) => ({
            id: String(row?.id || ''),
            status: row?.status || 'PENDING',
            createdAt: String(row?.createdAt || ''),
            releasedAt: row?.releasedAt || null,
            payment: mapPaymentInfoFromApi(row?.payment),
            instructorUser: {
              id: String(row?.instructorUser?.id || ''),
              name: String(row?.instructorUser?.name || ''),
              lastName: String(row?.instructorUser?.lastName || ''),
              email: String(row?.instructorUser?.email || ''),
              username: row?.instructorUser?.username || null,
            },
            promotion: {
              id: String(row?.promotion?.id || ''),
              title: String(row?.promotion?.title || ''),
              coverUrl: (() => {
                const raw = String(row?.promotion?.coverUrl || '').trim()
                if (!raw) return ''
                if (/^https?:\/\//i.test(raw) || raw.startsWith('data:')) return raw
                return getApiUrl(raw)
              })(),
              propagate: !!row?.promotion?.propagate,
              active: row?.promotion?.active !== false,
              priceNow: Number(row?.promotion?.priceNow || 0),
              promotionType: row?.promotion?.promotionType
                ? { id: String(row.promotion.promotionType.id), name: String(row.promotion.promotionType.name || '') }
                : null,
              currencies: mapPromotionCurrenciesFromApi(row?.promotion?.currencies),
              djUser: row?.promotion?.djUser
                ? {
                  id: String(row.promotion.djUser.id || ''),
                  name: String(row.promotion.djUser.name || ''),
                  lastName: String(row.promotion.djUser.lastName || ''),
                  email: String(row.promotion.djUser.email || ''),
                  username: row.promotion.djUser.username || null,
                  avatarUrl: row.promotion.djUser.avatarUrl || null,
                }
                : undefined,
              track: {
                id: String(row?.promotion?.track?.id || ''),
                title: String(row?.promotion?.track?.title || ''),
                durationRaw: String(row?.promotion?.track?.durationRaw || ''),
                thumbnail: row?.promotion?.track?.thumbnail || '',
              },
              tracks: Array.isArray(row?.promotion?.tracks)
                ? row.promotion.tracks.map((track: any) => ({
                  id: String(track?.id || ''),
                  title: String(track?.title || ''),
                  durationRaw: String(track?.durationRaw || ''),
                  thumbnail: track?.thumbnail || '',
                  previewUrl: track?.previewUrl || '',
                  djSoldPlaylistId: track?.djSoldPlaylistId ? String(track.djSoldPlaylistId) : undefined,
                }))
                : [],
            },
          }))
          : []
        set({ promotionSales: sales })
      },

      fetchCurrencies: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/billing/currencies'), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const currencies = Array.isArray(data?.data) ? data.data.map(mapCurrencyFromApi).filter(Boolean) as CurrencyItem[] : []
        set({ currencies })
      },

      createCurrency: async (payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/billing/currencies'), {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo crear la moneda')
        const currency = mapCurrencyFromApi(data.data)!
        await get().fetchCurrencies()
        return currency
      },

      updateCurrency: async (currencyId, payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/billing/currencies/${currencyId}`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo actualizar la moneda')
        const currency = mapCurrencyFromApi(data.data)!
        await get().fetchCurrencies()
        return currency
      },

      fetchPromotionTypes: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/billing/promotion-types'), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const promotionTypes = Array.isArray(data?.data) ? data.data.map(mapPromotionTypeFromApi).filter(Boolean) as PromotionTypeItem[] : []
        set({ promotionTypes })
      },

      createPromotionType: async (payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/billing/promotion-types'), {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo crear el tipo de promoción')
        const type = mapPromotionTypeFromApi(data.data)!
        await get().fetchPromotionTypes()
        return type
      },

      updatePromotionType: async (typeId, payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/billing/promotion-types/${typeId}`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo actualizar el tipo de promoción')
        const type = mapPromotionTypeFromApi(data.data)!
        await get().fetchPromotionTypes()
        return type
      },

      fetchPromotionPriceConfigs: async (promotionTypeId) => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const url = promotionTypeId
          ? getApiUrl(`/billing/promotion-price-configs?promotionTypeId=${promotionTypeId}`)
          : getApiUrl('/billing/promotion-price-configs')
        const res = await fetchWithTimeout(url, { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const configs = Array.isArray(data?.data) ? data.data.map(mapPromotionPriceConfigFromApi).filter(Boolean) as PromotionPriceConfigItem[] : []
        set({ promotionPriceConfigs: configs })
      },

      createPromotionPriceConfig: async (payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/billing/promotion-price-configs'), {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo guardar el precio de la promoción')
        const config = mapPromotionPriceConfigFromApi(data.data)!
        await get().fetchPromotionPriceConfigs(payload.promotionTypeId)
        return config
      },

      updatePromotionPriceConfig: async (configId, payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/billing/promotion-price-configs/${configId}`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo actualizar el precio de la promoción')
        const config = mapPromotionPriceConfigFromApi(data.data)!
        await get().fetchPromotionPriceConfigs(config.promotionTypeId)
        return config
      },

      fetchDolarApiUrl: async () => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/billing/dolarapi-url'), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return ''
        return String(data?.data?.url || '')
      },

      fetchBillingRates: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/billing/rates'), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const rates = Array.isArray(data?.data) ? data.data.map(mapBillingRateFromApi).filter(Boolean) as BillingRateItem[] : []
        set({ billingRates: rates })
      },

      previewBillingRate: async (currencyId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl(`/billing/rates/preview?currencyId=${currencyId}`), { headers }, 12_000)
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo consultar la tasa de cambio')
        return {
          average: typeof data?.data?.average === 'number' ? data.data.average : null,
          dateRate: data?.data?.dateRate || null,
        }
      },

      createBillingRate: async (payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/billing/rates'), {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo crear la tasa de cambio')
        const rate = mapBillingRateFromApi(data.data)!
        await get().fetchBillingRates()
        return rate
      },

      updateBillingRate: async (rateId, payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/billing/rates/${rateId}`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo actualizar la tasa de cambio')
        const rate = mapBillingRateFromApi(data.data)!
        await get().fetchBillingRates()
        return rate
      },

      fetchBillingRatesHealth: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/billing/rates/health'), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const stale = Array.isArray(data?.data?.stale)
          ? (data.data.stale.map(mapStaleRateFromApi).filter(Boolean) as StaleRateInfo[])
          : []
        set({ billingRatesHealth: { stale, blocking: !!data?.data?.blocking } })
      },

      fetchBillingRateSyncSettings: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/billing/rates/sync-settings'), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) return
        const raw = data.data
        set({
          billingRateSyncSettings: {
            enabled: raw.enabled !== false,
            autoActivate: !!raw.autoActivate,
            alertTime: String(raw.alertTime || '20:00'),
            syncFrom: String(raw.syncFrom || '00:00'),
            syncTo: String(raw.syncTo || '05:00'),
            excludedWeekdays: Array.isArray(raw.excludedWeekdays) ? raw.excludedWeekdays.map(Number) : [],
            notifyByApp: raw.notifyByApp !== false,
            notifyByEmail: raw.notifyByEmail !== false,
            lastRunAt: raw.lastRunAt ? String(raw.lastRunAt) : null,
            lastRunTrigger: raw.lastRunTrigger ? String(raw.lastRunTrigger) : null,
            lastRunSummary: raw.lastRunSummary || null,
            currencyIds: Array.isArray(raw.currencyIds) ? raw.currencyIds.map(String) : [],
            currencies: Array.isArray(raw.currencies)
              ? raw.currencies.map((c: any) => ({
                id: String(c?.id || ''),
                currency: String(c?.currency || ''),
                iso4217: String(c?.iso4217 || ''),
                isCheckRateApi: !!c?.isCheckRateApi,
              }))
              : [],
          },
        })
      },

      updateBillingRateSyncSettings: async (payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/billing/rates/sync-settings'), {
          method: 'PATCH',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo guardar la configuración')
        // Refetch en vez de merge local: currencyIds se derivan de Currency, así que el
        // servidor es el único que sabe el estado resultante.
        await get().fetchBillingRateSyncSettings()
        await get().fetchCurrencies()
      },

      runBillingRateSyncNow: async () => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/billing/rates/sync-run'), { method: 'POST', headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo ejecutar la sincronización')
        await Promise.all([
          get().fetchBillingRates(),
          get().fetchBillingRatesHealth(),
          get().fetchBillingRateSyncSettings(),
        ])
        return data?.data || null
      },

      fetchBanks: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/billing/banks'), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const banks = Array.isArray(data?.data) ? data.data.map(mapBankFromApi).filter(Boolean) as BankItem[] : []
        set({ banks })
      },

      createBank: async (payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/billing/banks'), {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo crear el banco')
        const bank = mapBankFromApi(data.data)!
        await get().fetchBanks()
        return bank
      },

      updateBank: async (bankId, payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/billing/banks/${bankId}`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo actualizar el banco')
        const bank = mapBankFromApi(data.data)!
        await get().fetchBanks()
        return bank
      },

      fetchBankAccounts: async (filters) => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const params = new URLSearchParams()
        if (filters?.classification) params.set('classification', filters.classification)
        if (filters?.currencyId) params.set('currencyId', filters.currencyId)
        if (filters?.paymentTypeId) params.set('paymentTypeId', filters.paymentTypeId)
        const qs = params.toString()
        const res = await fetchWithTimeout(getApiUrl(`/billing/bank-accounts${qs ? `?${qs}` : ''}`), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const accounts = Array.isArray(data?.data) ? data.data.map(mapBankAccountFromApi) : []
        set({ bankAccounts: accounts })
      },

      createBankAccount: async (payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/billing/bank-accounts'), {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo crear la cuenta bancaria')
        const account = mapBankAccountFromApi(data.data)
        await get().fetchBankAccounts()
        return account
      },

      updateBankAccount: async (accountId, payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/billing/bank-accounts/${accountId}`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo actualizar la cuenta bancaria')
        const account = mapBankAccountFromApi(data.data)
        await get().fetchBankAccounts()
        return account
      },

      fetchMembershipSettings: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/membership/settings'), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        set({ membershipSettings: mapMembershipSettingsFromApi(data?.data) })
      },

      updateMembershipSettings: async (payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/membership/settings'), {
          method: 'PATCH',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo actualizar la configuración de membresía')
        const settings = mapMembershipSettingsFromApi(data.data)!
        set({ membershipSettings: settings })
        return settings
      },

      fetchMembershipPriceConfigs: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/membership/prices'), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const configs = Array.isArray(data?.data) ? data.data.map(mapMembershipPriceConfigFromApi).filter(Boolean) as MembershipPriceConfigItem[] : []
        set({ membershipPriceConfigs: configs })
      },

      upsertMembershipPriceConfig: async (payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/membership/prices'), {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo guardar el precio de membresía')
        const config = mapMembershipPriceConfigFromApi(data.data)!
        await get().fetchMembershipPriceConfigs()
        return config
      },

      updateMembershipPriceConfig: async (id, payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/membership/prices/${id}`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo actualizar el precio de membresía')
        const config = mapMembershipPriceConfigFromApi(data.data)!
        await get().fetchMembershipPriceConfigs()
        return config
      },

      fetchMembershipPaymentTypes: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/membership/payment-types'), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const types = Array.isArray(data?.data) ? data.data.map(mapMembershipPaymentTypeFromApi).filter(Boolean) as MembershipPaymentTypeItem[] : []
        set({ membershipPaymentTypes: types })
      },

      createMembershipPaymentType: async (payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/membership/payment-types'), {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo crear el tipo de pago')
        const type = mapMembershipPaymentTypeFromApi(data.data)!
        await get().fetchMembershipPaymentTypes()
        return type
      },

      updateMembershipPaymentType: async (id, payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/membership/payment-types/${id}`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo actualizar el tipo de pago')
        const type = mapMembershipPaymentTypeFromApi(data.data)!
        await get().fetchMembershipPaymentTypes()
        return type
      },

      previewMembershipAmount: async (currencyId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl(`/membership/preview?currencyId=${currencyId}`), { headers }, 12_000)
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) {
          // Adjuntamos el code (p.ej. MISSING_BILLING_RATE) para que el formulario
          // pueda deshabilitar "Registrar pago" cuando no hay tasa vigente del día.
          const err = new Error(data?.error || 'No se pudo calcular el monto de membresía') as Error & { code?: string }
          err.code = data?.code
          throw err
        }
        return {
          configuredAmount: Number(data.data.configuredAmount || 0),
          billingRateId: data.data.billingRateId ? String(data.data.billingRateId) : null,
          billingRateAverage: typeof data.data.billingRateAverage === 'number' ? data.data.billingRateAverage : null,
          totalAmount: Number(data.data.totalAmount || 0),
        }
      },

      submitMembershipPayment: async (payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/auth/membership/payment-request'), {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo enviar el pago de membresía')
        await get().fetchMyMembershipPayments()
      },

      fetchMyMembershipPayments: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/auth/membership/payment-requests'), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const requests = Array.isArray(data?.data) ? data.data.map(mapMembershipPaymentRequestFromApi) : []
        set({ myMembershipPaymentRequests: requests })
      },

      fetchAllMembershipPaymentRequests: async (status, userId) => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const params = new URLSearchParams()
        if (status) params.set('status', status)
        if (userId) params.set('userId', userId)
        const qs = params.toString() ? `?${params.toString()}` : ''
        const res = await fetchWithTimeout(getApiUrl(`/auth/admin/membership/payment-requests${qs}`), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const requests = Array.isArray(data?.data) ? data.data.map(mapMembershipPaymentRequestFromApi) : []
        set({ allMembershipPaymentRequests: requests })
      },

      reviewMembershipPaymentRequest: async (requestId, action, refreshStatus) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/auth/admin/membership/payment-requests/${requestId}/review`), {
          method: 'POST',
          headers,
          body: JSON.stringify({ action }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo procesar la solicitud')
        await get().fetchAllMembershipPaymentRequests(refreshStatus)
      },

      updateMembershipDueDate: async (userId, currentDueDate) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/auth/admin/users/${userId}/membership-due-date`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ currentDueDate }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo actualizar la fecha de vencimiento')
      },

      registerMembershipPaymentManual: async (userId, payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/auth/admin/users/${userId}/payment`), {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        // El usuario ya tiene una solicitud PENDING: el backend no registra un
        // pago nuevo (evita el duplicado) y devuelve la solicitud existente para
        // que el admin apruebe ESA.
        if (res.status === 409 && data?.code === 'PENDING_REQUEST_EXISTS') {
          return { pendingRequest: mapMembershipPaymentRequestFromApi(data.pendingRequest) }
        }
        // La referencia ya está usada por uno o más pagos aprobados. No es un error a
        // mostrar y ya: el admin necesita ver cuáles son para decidir cuál conservar.
        if (res.status === 409 && data?.code === 'DUPLICATE_REFERENCE' && Array.isArray(data?.duplicates)) {
          return { duplicates: data.duplicates.map(mapMembershipPaymentRequestFromApi) }
        }
        if (!res.ok) throw new Error(data?.error || 'No se pudo registrar el pago')
        return {
          isFirstPayment: !!data?.isFirstPayment,
          firstPaymentDate: data?.firstPaymentDate ?? null,
          currentDueDate: data?.currentDueDate ?? null,
        }
      },

      resolveDuplicatePayments: async (userId, keepRequestId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/auth/admin/users/${userId}/payments/resolve-duplicates`), {
          method: 'POST',
          headers,
          body: JSON.stringify({ keepRequestId }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudieron resolver los pagos duplicados')
        return {
          duplicatedIds: Array.isArray(data?.duplicatedIds) ? data.duplicatedIds : [],
          currentDueDate: data?.currentDueDate ?? null,
        }
      },

      fetchDiscoverUsers: async (query) => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const qs = query?.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''
        const res = await fetchWithTimeout(getApiUrl(`/users/discover${qs}`), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const list: SocialUser[] = Array.isArray(data?.data)
          ? data.data.map((u: any) => ({
            id: String(u?.id || ''),
            name: String(u?.name || ''),
            lastName: String(u?.lastName || ''),
            email: String(u?.email || ''),
            username: u?.username || null,
            avatarUrl: u?.avatarUrl || null,
            subscriptionActive: !!u?.subscriptionActive,
            isFollowing: !!u?.isFollowing,
          }))
          : []
        set({ discoverUsers: list })
      },

      fetchSocialProfile: async (userId) => {
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl(`/users/${userId}`), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) {
          set({ socialProfile: null })
          return
        }
        const u = data.data
        set({
          socialProfile: {
            id: String(u?.id || ''),
            name: String(u?.name || ''),
            lastName: String(u?.lastName || ''),
            email: String(u?.email || ''),
            username: u?.username || null,
            avatarUrl: u?.avatarUrl || null,
            subscriptionActive: !!u?.subscriptionActive,
            isFollowing: !!u?.isFollowing,
            followersCount: typeof u?.followersCount === 'number' ? u.followersCount : undefined,
          },
        })
      },

      followUser: async (userId) => {
        const headers = useAuthStore.getState().getHeaders()
        set((s) => ({
          discoverUsers: s.discoverUsers.map((u) => (u.id === userId ? { ...u, isFollowing: true } : u)),
          socialProfile: s.socialProfile?.id === userId
            ? { ...s.socialProfile, isFollowing: true, followersCount: (s.socialProfile.followersCount ?? 0) + 1 }
            : s.socialProfile,
        }))
        const res = await fetch(getApiUrl(`/users/${userId}/follow`), { method: 'POST', headers })
        if (!res.ok) {
          set((s) => ({
            discoverUsers: s.discoverUsers.map((u) => (u.id === userId ? { ...u, isFollowing: false } : u)),
            socialProfile: s.socialProfile?.id === userId
              ? { ...s.socialProfile, isFollowing: false, followersCount: Math.max(0, (s.socialProfile.followersCount ?? 1) - 1) }
              : s.socialProfile,
          }))
          const data = await res.json().catch(() => ({}))
          throw new Error(data?.error || 'No se pudo seguir al usuario')
        }
      },

      unfollowUser: async (userId) => {
        const headers = useAuthStore.getState().getHeaders()
        set((s) => ({
          discoverUsers: s.discoverUsers.map((u) => (u.id === userId ? { ...u, isFollowing: false } : u)),
          socialProfile: s.socialProfile?.id === userId
            ? { ...s.socialProfile, isFollowing: false, followersCount: Math.max(0, (s.socialProfile.followersCount ?? 1) - 1) }
            : s.socialProfile,
        }))
        const res = await fetch(getApiUrl(`/users/${userId}/follow`), { method: 'DELETE', headers })
        if (!res.ok) {
          set((s) => ({
            discoverUsers: s.discoverUsers.map((u) => (u.id === userId ? { ...u, isFollowing: true } : u)),
            socialProfile: s.socialProfile?.id === userId
              ? { ...s.socialProfile, isFollowing: true, followersCount: (s.socialProfile.followersCount ?? 0) + 1 }
              : s.socialProfile,
          }))
          throw new Error('No se pudo dejar de seguir al usuario')
        }
      },

      fetchSharedWithUser: async (userId) => {
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl(`/library/playlists/shared-with/${userId}`), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const list: SharedWithUserItem[] = Array.isArray(data?.data)
          ? data.data.map((row: any) => ({
            id: String(row?.id || ''),
            status: row?.status || 'PENDING',
            createdAt: String(row?.createdAt || ''),
            name: String(row?.name || ''),
            isPublic: !!row?.isPublic,
            kind: row?.kind === 'uploaded' ? 'uploaded' : 'playlist',
          }))
          : []
        set({ sharedWithUser: list })
      },

      getPromotionById: async (promotionId) => {
        if (!hasActiveSession()) return null
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl(`/library/promotions/${promotionId}`), { headers }, 12_000)
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) return null
        return mapPromotionFromApi(data.data)
      },

      createPromotion: async (payload) => {
        const token = useAuthStore.getState().token
        const form = new FormData()
        form.append('title', payload.title)
        form.append('djSoldPlaylistId', payload.djSoldPlaylistId)
        if (payload.djSoldTrackId) form.append('djSoldTrackId', payload.djSoldTrackId)
        form.append('releaseDate', payload.releaseDate)
        form.append('endDate', payload.endDate ?? '')
        form.append('propagate', String(!!payload.propagate))
        form.append('priceNow', String(Number(payload.priceNow || 0)))
        if (payload.currencyIds?.length) form.append('currencyIds', JSON.stringify(payload.currencyIds))
        if (payload.promotionTypeId) form.append('promotionTypeId', payload.promotionTypeId)
        if (payload.coverFile) form.append('cover', payload.coverFile)
        const res = await fetch(getApiUrl('/library/promotions'), {
          method: 'POST',
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          body: form,
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo crear la promoción')
        const promotion = mapPromotionFromApi(data.data)
        set((s) => ({ myPromotions: [promotion, ...s.myPromotions.filter((item) => item.id !== promotion.id)] }))
        await get().fetchActivePromotions()
        await get().fetchPromotionSales()
        return promotion
      },

      updatePromotion: async (promotionId, payload) => {
        const token = useAuthStore.getState().token
        const form = new FormData()
        form.append('title', payload.title)
        form.append('releaseDate', payload.releaseDate)
        form.append('endDate', payload.endDate ?? '')
        form.append('propagate', String(!!payload.propagate))
        form.append('active', String(!!payload.active))
        form.append('priceNow', String(Number(payload.priceNow || 0)))
        if (payload.currencyIds) form.append('currencyIds', JSON.stringify(payload.currencyIds))
        if (payload.promotionTypeId) form.append('promotionTypeId', payload.promotionTypeId)
        if (payload.coverFile) form.append('cover', payload.coverFile)
        const res = await fetch(getApiUrl(`/library/promotions/${promotionId}`), {
          method: 'PATCH',
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          body: form,
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.data) throw new Error(data?.error || 'No se pudo actualizar la promoción')
        const promotion = mapPromotionFromApi(data.data)
        set((s) => ({
          myPromotions: s.myPromotions.map((item) => (item.id === promotion.id ? promotion : item)),
          activePromotions: s.activePromotions.map((item) => (item.id === promotion.id ? promotion : item)),
        }))
        await get().fetchActivePromotions()
        await get().fetchPromotionSales()
        return promotion
      },

      togglePromotionPropagate: async (promotionId, payload) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/promotions/${promotionId}/propagate`), {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo cambiar estado de promoción')
        await Promise.all([get().fetchMyPromotions(), get().fetchActivePromotions()])
      },

      voidPromotion: async (promotionId, reason) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/promotions/${promotionId}/void`), {
          method: 'POST',
          headers,
          body: JSON.stringify({ reason }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo anular la promoción')
        await Promise.all([
          get().fetchMyPromotions(),
          get().fetchActivePromotions(),
          get().fetchDjSoldPlaylists(),
          get().fetchDjSharedPlaylists(),
        ])
      },

      buyPromotionTrack: async (promotionId, payment) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl(`/library/promotions/${promotionId}/buy`), {
          method: 'POST',
          headers,
          body: payment ? JSON.stringify(payment) : undefined,
        }, 12_000)
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo comprar la pista')
        await get().fetchActivePromotions()
        return {
          id: String(data?.data?.id || ''),
          status: data?.data?.status || 'PENDING',
        }
      },

      releasePromotionPurchase: async (purchaseId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl(`/library/promotions/purchases/${purchaseId}/release`), {
          method: 'POST',
          headers,
        }, 12_000)
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo liberar la pista')
        await Promise.all([get().fetchPromotionSales(), get().fetchDjSharedPlaylists()])
      },

      rejectPromotionPurchase: async (purchaseId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl(`/library/promotions/purchases/${purchaseId}/reject`), {
          method: 'POST',
          headers,
        }, 12_000)
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo rechazar la compra')
        await get().fetchPromotionSales()
      },

      createDjSoldPlaylist: async (name, files, onProgress) => {
        if (!files.length) return
        const formData = new FormData()
        formData.append('name', name)
        const durationMap = await buildDurationMapByFileName(files)
        if (Object.keys(durationMap).length) formData.append('durationsJson', JSON.stringify(durationMap))
        files.forEach((file) => formData.append('files', file))
        const token = useAuthStore.getState().token
        const data = await uploadWithProgress(getApiUrl('/library/dj-sold/playlists/sync'), formData, token, onProgress)
        set((s) => ({
          djSoldPlaylists: sortPinnedFirst([{ id: data.id, name: data.name, tracks: data.tracks || [] }, ...s.djSoldPlaylists]),
        }))
        return data.id as string
      },

      createEmptyDjSoldPlaylist: async (name, isPublic = false, coverFile = null, ownerUserId) => {
        const headers = useAuthStore.getState().getHeaders()
        const body: Record<string, unknown> = { name, isPublic }
        if (ownerUserId) body.ownerUserId = ownerUserId
        let res = await fetch(getApiUrl('/library/dj-sold/playlists'), {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        })
        if (res.status === 404) {
          // Fallback for environments still running old backend without POST /dj-sold/playlists
          res = await fetch(getApiUrl('/library/dj-sold/playlists/from-library'), {
            method: 'POST',
            headers,
            body: JSON.stringify({ ...body, tracks: [] }),
          })
        }
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo crear pista vendida')
        const playlistId = data.id as string

        // Best-effort album cover upload. The backend endpoint is pending; if it isn't
        // available yet we silently keep the default cover (frontend-only stage).
        let coverUrl: string | undefined = resolveBackendAssetUrl(data.coverUrl) || undefined
        if (coverFile && playlistId) {
          try {
            const token = useAuthStore.getState().token
            const form = new FormData()
            form.append('cover', coverFile)
            const coverRes = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/cover`), {
              method: 'POST',
              headers: token ? { Authorization: `Bearer ${token}` } : undefined,
              body: form,
            })
            if (coverRes.ok) {
              const coverData = await coverRes.json().catch(() => ({}))
              if (coverData?.coverUrl) coverUrl = resolveBackendAssetUrl(coverData.coverUrl) || undefined
            }
          } catch {
            // ignore — cover persistence not available yet
          }
        }

        set((s) => ({
          djSoldPlaylists: sortPinnedFirst([{ id: playlistId, name: data.name, tracks: data.tracks || [], coverUrl }, ...s.djSoldPlaylists]),
        }))
        return playlistId
      },

      renameDjSoldPlaylist: async (playlistId, name) => {
        const nextName = String(name || '').trim()
        if (!nextName) throw new Error('Nombre requerido')
        const headers = useAuthStore.getState().getHeaders()
        let triedFallback = false
        let res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ name: nextName }),
        })
        if (res.status === 404) {
          triedFallback = true
          res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/rename`), {
            method: 'POST',
            headers,
            body: JSON.stringify({ name: nextName }),
          })
        }
        if (res.status === 404 && triedFallback) {
          throw new Error('Backend sin ruta de renombrar pista DJ. Debes desplegar la última versión.')
        }
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo actualizar nombre de pista')
        // Tambien en djSharedPlaylists: una carpeta de OTRO DJ (admin/master) vive ahi, y
        // la fila se identifica por playlistId o por id segun de que query venga.
        set((s) => ({
          djSoldPlaylists: s.djSoldPlaylists.map((playlist) =>
            String(playlist.id) === String(playlistId) ? { ...playlist, name: nextName.slice(0, 120) } : playlist
          ),
          djSharedPlaylists: s.djSharedPlaylists.map((playlist) =>
            String(playlist.playlistId ?? playlist.id) === String(playlistId)
              ? { ...playlist, name: nextName.slice(0, 120) }
              : playlist
          ),
        }))
      },

      setDjSoldVisibility: async (playlistId, isPublic) => {
        const headers = useAuthStore.getState().getHeaders()
        // The PATCH endpoint expects the name too, so send the current one alongside.
        const current = get().djSoldPlaylists.find((p) => String(p.id) === String(playlistId))
        const name = String(current?.name || '').trim()
        // Optimistic update
        set((s) => ({
          djSoldPlaylists: s.djSoldPlaylists.map((playlist) =>
            String(playlist.id) === String(playlistId) ? { ...playlist, isPublic } : playlist
          ),
        }))
        const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ name, isPublic }),
        })
        if (!res.ok && res.status !== 404) {
          const data = await res.json().catch(() => ({}))
          throw new Error(data?.error || 'No se pudo actualizar la visibilidad de la carpeta')
        }
      },

      createDjSoldPlaylistFromLibrary: async (name, tracks, isPublic = false) => {
        if (!tracks.length) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/library/dj-sold/playlists/from-library'), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name,
            isPublic,
            tracks: tracks.map((track) => ({
              title: track.title,
              url: track.url,
              channel: track.channel || '',
              thumbnail: track.thumbnail || '',
              durationRaw: track.durationRaw || '',
              bpm: getEffectiveTrackBpm(track),
            })),
          }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo crear pista vendida desde biblioteca')
        set((s) => ({
          djSoldPlaylists: sortPinnedFirst([{ id: data.id, name: data.name, tracks: data.tracks || [] }, ...s.djSoldPlaylists]),
        }))
        return data.id as string
      },

      appendTracksToDjSoldPlaylistFromLibrary: async (playlistId, tracks) => {
        if (!tracks.length) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/tracks/from-library`), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            tracks: tracks.map((track) => ({
              title: track.title,
              url: track.url,
              channel: track.channel || '',
              thumbnail: track.thumbnail || '',
              durationRaw: track.durationRaw || '',
              bpm: getEffectiveTrackBpm(track),
            })),
          }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo agregar canciones de biblioteca')
        const nextTracks = data.tracks || []
        set((s) => ({
          djSoldPlaylists: s.djSoldPlaylists.map((playlist) =>
            playlist.id === playlistId ? { ...playlist, tracks: nextTracks } : playlist
          ),
        }))
      },

      fetchDjSoldPlaylistShares: async (playlistId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/shares`), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo obtener usuarios compartidos')
        return data.data || []
      },

      revokeDjSoldShare: async (shareId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/dj-sold/shares/${shareId}/revoke`), {
          method: 'POST',
          headers,
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo retirar acceso')
      },

      appendTracksToDjSoldPlaylist: async (playlistId, files, onProgress) => {
        if (!files.length) return
        const formData = new FormData()
        const durationMap = await buildDurationMapByFileName(files)
        if (Object.keys(durationMap).length) formData.append('durationsJson', JSON.stringify(durationMap))
        files.forEach((file) => formData.append('files', file))
        const token = useAuthStore.getState().token
        const data = await uploadWithProgress(getApiUrl(`/library/dj-sold/playlists/${playlistId}/tracks`), formData, token, onProgress)
        const tracks = data.tracks || []
        set((s) => ({
          djSoldPlaylists: s.djSoldPlaylists.map((p) => (String(p.id) === String(playlistId) ? { ...p, tracks: [...p.tracks, ...tracks] } : p)),
        }))
        return tracks
      },

      deleteDjSoldPlaylist: async (playlistId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}`), {
          method: 'DELETE',
          headers,
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo eliminar la carpeta')
        // Se limpia de las DOS listas: una carpeta de otro DJ (admin/master) vive en
        // djSharedPlaylists, y ahi la fila puede identificarse por playlistId o por id.
        set((s) => ({
          djSoldPlaylists: s.djSoldPlaylists.filter((playlist) => String(playlist.id) !== String(playlistId)),
          djSharedPlaylists: s.djSharedPlaylists.filter(
            (playlist) => String(playlist.playlistId ?? playlist.id) !== String(playlistId)
          ),
        }))
      },

      deleteDjSoldTrack: async (playlistId, trackId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/tracks/${trackId}`), {
          method: 'DELETE',
          headers,
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo eliminar la canción de la pista')
        const removeTrackFromMatchingPlaylist = (playlist: DjSoldPlaylist): DjSoldPlaylist =>
          String(playlist.id) === String(playlistId)
            ? { ...playlist, tracks: playlist.tracks.filter((track) => String(track.trackId || track.id) !== String(trackId)) }
            : playlist
        set((s) => ({
          djSoldPlaylists: s.djSoldPlaylists.map(removeTrackFromMatchingPlaylist),
        }))
      },

      reorderDjSoldTracks: async (playlistId, trackIds) => {
        const headers = useAuthStore.getState().getHeaders()
        const reorderMatchingPlaylistTracks = (playlist: DjSoldPlaylist): DjSoldPlaylist => {
          if (String(playlist.id) !== String(playlistId)) return playlist
          const rank = new Map(trackIds.map((id, index) => [String(id), index]))
          const sorted = [...playlist.tracks].sort((a, b) => trackOrderRank(rank, a) - trackOrderRank(rank, b))
          return { ...playlist, tracks: sorted }
        }
        set((s) => ({
          djSoldPlaylists: s.djSoldPlaylists.map(reorderMatchingPlaylistTracks),
        }))
        const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/reorder`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ trackIds }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo guardar el orden de la pista')
      },

      shareDjSoldPlaylist: async (playlistId, toUserIds, albumName, options) => {
        if (!Array.isArray(toUserIds) || toUserIds.length === 0) {
          throw new Error('Selecciona al menos un usuario')
        }
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/share`), {
          method: 'POST',
          headers,
          // albumName lets the receiving instructor group carpetas under the DJ's real
          // album name (the DJ knows it from their local album).
          body: JSON.stringify({
            toUserIds,
            ...(albumName ? { albumName } : {}),
            ...(options?.allowLateSubscribers ? { allowLateSubscribers: true } : {}),
          }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          const err = new Error(data.error || 'No se pudo compartir pista de DJ') as Error & {
            code?: string
            lateSubscribers?: Array<{ id: number; email: string; subscriptionStartedAt: string | null }>
            folderCreatedAt?: string | null
          }
          // El backend es el dueño de la regla de fecha: cuando responde LATE_SUBSCRIBERS
          // adjunta a quiénes afecta, para que la UI pueda preguntar y reintentar con el
          // override en vez de mostrar un error genérico.
          err.code = data?.code
          err.lateSubscribers = Array.isArray(data?.lateSubscribers) ? data.lateSubscribers : undefined
          err.folderCreatedAt = data?.folderCreatedAt ?? null
          throw err
        }
      },

      broadcastDjSoldPlaylistPublic: async (playlistId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/dj-sold/playlists/${playlistId}/broadcast-public`), {
          method: 'POST',
          headers,
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo propagar la pista pública')
        return Number(data.sharedCount || 0)
      },

      approveDjSoldShare: async (shareId, action) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/dj-sold/shares/${shareId}/approval`), {
          method: 'POST',
          headers,
          body: JSON.stringify({ action }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo actualizar aprobación')
        await get().fetchDjSharedPlaylists()
      },

      setUploadedPlaylistPinned: async (uploadedPlaylistId, isPinned) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/uploaded-playlists/${uploadedPlaylistId}/pin`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ isPinned }),
        })
        if (!res.ok) throw new Error('No se pudo fijar playlist subida')
        const nowIso = new Date().toISOString()
        set((s) => ({
          uploadedPlaylists: sortPinnedFirst(
            s.uploadedPlaylists.map((p) =>
              p.id === uploadedPlaylistId
                ? { ...p, isPinned, pinnedAt: isPinned ? nowIso : undefined }
                : p
            )
          ),
        }))
      },

      toggleLike: async (track) => {
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const targetId = String(track.id || '')
        const liked = get().likedSongs.some((t) => String(t.id) === targetId || String(t.trackId || '') === targetId)
        const isNotTargetTrack = (t: Track) => String(t.id) !== targetId && String(t.trackId || '') !== targetId
        // Si el DELETE falla, revierte el unlike optimista reinsertando la pista.
        // Extraído para acotar el anidamiento; comportamiento idéntico al original.
        const restoreLikeOnDeleteFailure = (e: unknown) => {
          const persistedTrack = withPersistBucket(track)
          set((s) => ({ likedSongs: [persistedTrack, ...s.likedSongs.filter(isNotTargetTrack)] }))
          console.error(e)
        }
        if (liked) {
          set((s) => ({ likedSongs: s.likedSongs.filter(isNotTargetTrack) }))
          await fetch(getApiUrl(`/library/likes/${encodeURIComponent(targetId)}`), { method: 'DELETE', headers }).catch(restoreLikeOnDeleteFailure)
        } else {
          const persistedTrack = withPersistBucket(track)
          set((s) => ({ likedSongs: [persistedTrack, ...s.likedSongs.filter(isNotTargetTrack)] }))
          const res = await fetch(getApiUrl('/library/likes'), {
            method: 'POST',
            headers,
            body: JSON.stringify(toAPITrack(track)),
          }).catch((e) => {
            console.error(e)
            return null
          })
          if (!res?.ok) {
            set((s) => ({ likedSongs: s.likedSongs.filter(isNotTargetTrack) }))
          }
        }
        // If "Me gusta" is the collection currently playing, keep the queue in sync so a
        // newly liked song folds into the crossfade (and unliked ones drop out).
        usePlayerStore.getState().syncQueueTracks(get().likedSongs)
      },

      createPlaylist: async (name, firstTrack, isPublic = false, libraryCategoryId) => {
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/library/playlists'), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name,
            isPublic,
            libraryCategoryId,
            firstTrack: firstTrack ? toAPITrack(firstTrack) : undefined,
          }),
        })
        const data = await res.json()
        if (res.ok) {
          const persistedFirstTrack = firstTrack ? withPersistBucket(firstTrack) : undefined
          set((s) => ({
            playlists: sortPinnedFirst([
              {
                id: data.id,
                name: data.name,
                isPublic: !!data.isPublic,
                isPinned: !!data.isPinned,
                libraryCategoryId: data.libraryCategoryId ? String(data.libraryCategoryId) : null,
                tracks: persistedFirstTrack ? [persistedFirstTrack] : [],
              },
              ...s.playlists,
            ]),
          }))
        }
      },

      renamePlaylist: async (playlistId, name) => {
        const nextName = String(name || '').trim()
        if (!nextName) throw new Error('Nombre requerido')
        const headers = useAuthStore.getState().getHeaders()
        let triedFallback = false
        let res = await fetch(getApiUrl(`/library/playlists/${playlistId}`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ name: nextName }),
        })
        if (res.status === 404) {
          triedFallback = true
          res = await fetch(getApiUrl(`/library/playlists/${playlistId}/rename`), {
            method: 'POST',
            headers,
            body: JSON.stringify({ name: nextName }),
          })
        }
        if (res.status === 404 && triedFallback) {
          throw new Error('Backend sin ruta de renombrar playlist. Debes desplegar la última versión.')
        }
        if (!res.ok) throw new Error('No se pudo actualizar el nombre')
        set((s) => ({
          playlists: s.playlists.map((p) =>
            String(p.id) === String(playlistId)
              ? { ...p, name: nextName.slice(0, 120) }
              : p
          ),
        }))
      },

      setPlaylistPinned: async (playlistId, isPinned) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/playlists/${playlistId}/pin`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ isPinned }),
        })
        if (!res.ok) throw new Error('No se pudo fijar playlist')
        const nowIso = new Date().toISOString()
        set((s) => ({
          playlists: sortPinnedFirst(
            s.playlists.map((p) =>
              p.id === playlistId
                ? { ...p, isPinned, pinnedAt: isPinned ? nowIso : undefined }
                : p
            )
          ),
        }))
      },

      addToPlaylist: async (playlistId, track) => {
        const headers = useAuthStore.getState().getHeaders()
        const persistedTrack = withPersistBucket(track)
        const appendTrackToMatchingPlaylist = (p: Playlist): Playlist =>
          p.id === playlistId && !p.tracks.some((t) => t.id === track.id)
            ? { ...p, tracks: [...p.tracks, persistedTrack] }
            : p
        set((s) => {
          const existingOrder = s.playlistTrackOrder[playlistId]
          return {
            playlists: s.playlists.map(appendTrackToMatchingPlaylist),
            playlistTrackOrder: existingOrder?.length
              ? { ...s.playlistTrackOrder, [playlistId]: [...existingOrder, trackOrderKey(persistedTrack)] }
              : s.playlistTrackOrder,
          }
        })
        // If this playlist is the one currently playing, fold the new track into the queue
        // (and re-bake the crossfade) so it plays next without a refresh.
        const updatedPlaylist = get().playlists.find((p) => String(p.id) === String(playlistId))
        if (updatedPlaylist) usePlayerStore.getState().syncQueueTracks(updatedPlaylist.tracks)
        await fetch(getApiUrl(`/library/playlists/${playlistId}/tracks`), {
          method: 'POST',
          headers,
          body: JSON.stringify(toAPITrack(track)),
        }).catch(console.error)
      },

      removeFromPlaylist: async (playlistId, trackId) => {
        const headers = useAuthStore.getState().getHeaders()
        const resolvedYtId = String(trackId || '')
        const removeTrackFromMatchingPlaylist = (p: Playlist): Playlist =>
          String(p.id) === String(playlistId)
            ? { ...p, tracks: p.tracks.filter((t) => String(t.id) !== resolvedYtId && String(t.trackId || '') !== resolvedYtId) }
            : p
        set((s) => ({
          playlists: s.playlists.map(removeTrackFromMatchingPlaylist),
          playlistTrackOrder: {
            ...s.playlistTrackOrder,
            [playlistId]: (s.playlistTrackOrder[playlistId] || []).filter((key) => key !== resolvedYtId),
          },
        }))
        const res = await fetch(getApiUrl(`/library/playlists/${playlistId}/tracks/${encodeURIComponent(resolvedYtId)}`), {
          method: 'DELETE',
          headers,
        })
        if (!res.ok) throw new Error('No se pudo eliminar la canción de la playlist')
      },

      deletePlaylist: async (playlistId) => {
        const headers = useAuthStore.getState().getHeaders()
        const localTracks = get().localPlaylistTracks[playlistId] || []
        set((s) => {
          const { [playlistId]: _removed, ...restLocalTracks } = s.localPlaylistTracks
          const { [playlistId]: _removedOrder, ...restOrder } = s.playlistTrackOrder
          return {
            playlists: s.playlists.filter((p) => p.id !== playlistId),
            localPlaylistTracks: restLocalTracks,
            playlistTrackOrder: restOrder,
          }
        })
        await Promise.all(localTracks.map((track) => deleteOfflineTrackBlob(track).catch(() => { })))
        await fetch(getApiUrl(`/library/playlists/${playlistId}`), { method: 'DELETE', headers }).catch(console.error)
      },

      addLocalTrackToPlaylist: async (playlistId, file) => {
        const localId = `local_${Date.now()}_${randomIdSuffix(6)}`
        const durationRaw = await readAudioDurationRaw(file)
        const track: Track = {
          id: localId,
          title: file.name.replace(/\.[^/.]+$/, ''),
          channel: 'Archivo local',
          thumbnail: '',
          url: `local://${localId}`,
          durationRaw,
          isLocalOnly: true,
        }
        await saveOfflineTrackBlob(track, track.url, file)
        const appendLocalTrackToMatchingPlaylist = (p: Playlist): Playlist =>
          String(p.id) === String(playlistId) ? { ...p, tracks: [...p.tracks, track] } : p
        set((s) => {
          const playlist = s.playlists.find((p) => String(p.id) === String(playlistId))
          const existingOrder = s.playlistTrackOrder[playlistId]
          const baseOrder = existingOrder?.length
            ? existingOrder
            : (playlist?.tracks || []).map(trackOrderKey).filter(Boolean)
          return {
            localPlaylistTracks: {
              ...s.localPlaylistTracks,
              [playlistId]: [...(s.localPlaylistTracks[playlistId] || []), track],
            },
            playlistTrackOrder: {
              ...s.playlistTrackOrder,
              [playlistId]: [...baseOrder, trackOrderKey(track)],
            },
            playlists: s.playlists.map(appendLocalTrackToMatchingPlaylist),
          }
        })
      },

      removeLocalTrackFromPlaylist: async (playlistId, trackId) => {
        const track = (get().localPlaylistTracks[playlistId] || []).find((t) => String(t.id) === String(trackId))
        const removeLocalTrackFromMatchingPlaylist = (p: Playlist): Playlist =>
          String(p.id) === String(playlistId)
            ? { ...p, tracks: p.tracks.filter((t) => String(t.id) !== String(trackId)) }
            : p
        set((s) => ({
          localPlaylistTracks: {
            ...s.localPlaylistTracks,
            [playlistId]: (s.localPlaylistTracks[playlistId] || []).filter((t) => String(t.id) !== String(trackId)),
          },
          playlistTrackOrder: {
            ...s.playlistTrackOrder,
            [playlistId]: (s.playlistTrackOrder[playlistId] || []).filter((key) => key !== String(trackId)),
          },
          playlists: s.playlists.map(removeLocalTrackFromMatchingPlaylist),
        }))
        if (track) await deleteOfflineTrackBlob(track).catch(() => { })
      },

      reorderLikedSongs: async (trackIds) => {
        const headers = useAuthStore.getState().getHeaders()
        set((s) => {
          const rank = new Map(trackIds.map((id, index) => [String(id), index]))
          const sorted = [...s.likedSongs].sort((a, b) => trackOrderRank(rank, a) - trackOrderRank(rank, b))
          return { likedSongs: sorted }
        })
        const res = await fetch(getApiUrl('/library/likes/reorder'), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ trackIds }),
        })
        if (!res.ok) throw new Error(await getResponseError(res, 'No se pudo guardar el orden de favoritos'))
      },

      // trackIds es el orden visual COMPLETO (locales + remotas). El backend
      // solo conoce las remotas, así que se filtran antes del PATCH; pero el
      // orden completo se guarda en playlistTrackOrder para que una local
      // mantenga su posición real la próxima vez que se mezcle con el server.
      reorderPlaylistTracks: async (playlistId, trackIds) => {
        const headers = useAuthStore.getState().getHeaders()
        let remoteIds: string[] = []
        const reorderMatchingPlaylistTracks = (playlist: Playlist): Playlist => {
          if (String(playlist.id) !== String(playlistId)) return playlist
          const rank = new Map(trackIds.map((id, index) => [String(id), index]))
          const sorted = [...playlist.tracks].sort((a, b) => trackOrderRank(rank, a) - trackOrderRank(rank, b))
          remoteIds = sorted.filter((t) => !t.isLocalOnly).map(trackOrderKey).filter(Boolean)
          return { ...playlist, tracks: sorted }
        }
        set((s) => ({
          playlists: s.playlists.map(reorderMatchingPlaylistTracks),
          playlistTrackOrder: { ...s.playlistTrackOrder, [playlistId]: trackIds },
        }))
        const res = await fetch(getApiUrl(`/library/playlists/${playlistId}/reorder`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ trackIds: remoteIds }),
        })
        if (!res.ok) throw new Error(await getResponseError(res, 'No se pudo guardar el orden de la playlist'))
      },

      fetchLibraryCategories: async () => {
        if (isOfflineMode()) return
        if (!hasActiveSession()) return
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetchWithTimeout(getApiUrl('/library/categories'), { headers })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        set({ libraryCategories: data.data || [] })
      },

      createLibraryCategory: async (name) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl('/library/categories'), {
          method: 'POST',
          headers,
          body: JSON.stringify({ name }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data?.error || 'No se pudo crear la categoría')
        set((s) => ({
          libraryCategories: [
            ...s.libraryCategories,
            { id: data.id, name: data.name, order: data.order },
          ],
        }))
        return String(data.id)
      },

      renameLibraryCategory: async (categoryId, name) => {
        const nextName = String(name || '').trim()
        if (!nextName) throw new Error('Nombre requerido')
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/categories/${categoryId}`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ name: nextName }),
        })
        if (!res.ok) throw new Error('No se pudo actualizar el nombre')
        set((s) => ({
          libraryCategories: s.libraryCategories.map((c) =>
            String(c.id) === String(categoryId) ? { ...c, name: nextName.slice(0, 120) } : c
          ),
        }))
      },

      reorderLibraryCategories: async (categoryIds) => {
        const headers = useAuthStore.getState().getHeaders()
        set((s) => {
          const rank = new Map(categoryIds.map((id, index) => [String(id), index]))
          const sorted = [...s.libraryCategories]
            .sort((a, b) => (rank.get(String(a.id)) ?? 0) - (rank.get(String(b.id)) ?? 0))
            .map((c, index) => ({ ...c, order: rank.has(String(c.id)) ? index : c.order }))
          return { libraryCategories: sorted }
        })
        const res = await fetch(getApiUrl('/library/categories/reorder'), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ categoryIds }),
        })
        if (!res.ok) throw new Error(await getResponseError(res, 'No se pudo guardar el orden de las categorías'))
      },

      deleteLibraryCategory: async (categoryId) => {
        const headers = useAuthStore.getState().getHeaders()
        set((s) => ({
          libraryCategories: s.libraryCategories.filter((c) => String(c.id) !== String(categoryId)),
          // Las playlists de la categoría no se borran: vuelven a "Playlists" (el
          // backend ya les puso libraryCategoryId = null vía ON DELETE SET NULL).
          playlists: s.playlists.map((p) =>
            String(p.libraryCategoryId || '') === String(categoryId) ? { ...p, libraryCategoryId: null } : p
          ),
        }))
        await fetch(getApiUrl(`/library/categories/${categoryId}`), { method: 'DELETE', headers }).catch(console.error)
      },

      sharePlaylist: async (playlistId, toUserId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/playlists/${playlistId}/share`), {
          method: 'POST',
          headers,
          body: JSON.stringify({ toUserId }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo compartir')
        return data
      },

      shareUploadedPlaylist: async (uploadedPlaylistId, toUserId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/uploaded-playlists/${uploadedPlaylistId}/share`), {
          method: 'POST',
          headers,
          body: JSON.stringify({ toUserId }),
        })
        const data = await res.json().catch(() => ({}))
        // Igual que sharePlaylist: sin esto un 409 (ya compartida) pasaba en silencio
        // y la UI decia "Contenido compartido".
        if (!res.ok) throw new Error(data.error || 'No se pudo compartir')
      },

      deleteUploadedPlaylist: async (uploadedPlaylistId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/uploaded-playlists/${uploadedPlaylistId}`), {
          method: 'DELETE',
          headers,
        })
        if (!res.ok) throw new Error('No se pudo eliminar la playlist subida')
        set((s) => ({
          uploadedPlaylists: s.uploadedPlaylists.filter((p) => p.id !== uploadedPlaylistId),
        }))
      },

      deleteUploadedTrack: async (uploadedPlaylistId, trackId) => {
        const headers = useAuthStore.getState().getHeaders()
        const res = await fetch(getApiUrl(`/library/uploaded-playlists/${uploadedPlaylistId}/tracks/${trackId}`), {
          method: 'DELETE',
          headers,
        })
        if (!res.ok) throw new Error('No se pudo eliminar la cancion')
        const removeTrackFromMatchingUploadedPlaylist = (p: UploadedPlaylist): UploadedPlaylist =>
          String(p.id) === String(uploadedPlaylistId)
            ? { ...p, tracks: p.tracks.filter((t) => String(t.trackId || t.id) !== String(trackId) && String(t.id) !== String(trackId)) }
            : p
        set((s) => ({
          uploadedPlaylists: s.uploadedPlaylists.map(removeTrackFromMatchingUploadedPlaylist),
        }))
      },

      reorderUploadedTracks: async (uploadedPlaylistId, trackIds) => {
        const headers = useAuthStore.getState().getHeaders()
        const reorderMatchingUploadedTracks = (playlist: UploadedPlaylist): UploadedPlaylist => {
          if (String(playlist.id) !== String(uploadedPlaylistId)) return playlist
          const rank = new Map(trackIds.map((id, index) => [String(id), index]))
          const sorted = [...playlist.tracks].sort((a, b) => trackOrderRank(rank, a) - trackOrderRank(rank, b))
          return { ...playlist, tracks: sorted }
        }
        set((s) => ({
          uploadedPlaylists: s.uploadedPlaylists.map(reorderMatchingUploadedTracks),
        }))
        const res = await fetch(getApiUrl(`/library/uploaded-playlists/${uploadedPlaylistId}/reorder`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ trackIds }),
        })
        if (!res.ok) throw new Error(await getResponseError(res, 'No se pudo guardar el orden de la playlist subida'))
      },

      appendTracksToUploadedPlaylist: async (uploadedPlaylistId, files, onProgress) => {
        if (!files.length) return
        const formData = new FormData()
        const durationMap = await buildDurationMapByFileName(files)
        if (Object.keys(durationMap).length) formData.append('durationsJson', JSON.stringify(durationMap))
        files.forEach((file) => formData.append('files', file))
        const token = useAuthStore.getState().token
        const data = await uploadWithProgress(
          getApiUrl(`/library/uploaded-playlists/${uploadedPlaylistId}/tracks`),
          formData,
          token,
          onProgress
        )

        const newTracks = data.tracks || []
        const appendTracksToMatchingUploadedPlaylist = (p: UploadedPlaylist): UploadedPlaylist =>
          String(p.id) === String(uploadedPlaylistId) ? { ...p, tracks: [...p.tracks, ...newTracks] } : p
        set((s) => ({
          uploadedPlaylists: s.uploadedPlaylists.map(appendTracksToMatchingUploadedPlaylist),
        }))
      },

      createUploadDraft: (name, files = []) => {
        set((s) => ({
          uploadDrafts: [
            { id: `draft_${Date.now()}_${randomIdSuffix(10)}`, name, files, createdAt: Date.now() },
            ...s.uploadDrafts,
          ],
        }))
      },

      appendFilesToUploadDraft: (id, files) => {
        if (!files.length) return
        const appendFilesToMatchingDraft = (draft: UploadDraft): UploadDraft => {
          if (draft.id !== id) return draft
          const keyed = new Map<string, File>()
          ;[...draft.files, ...files].forEach((file) => {
            keyed.set(`${file.name}:${file.size}:${file.lastModified}`, file)
          })
          return { ...draft, files: Array.from(keyed.values()) }
        }
        set((s) => ({
          uploadDrafts: s.uploadDrafts.map(appendFilesToMatchingDraft),
        }))
      },

      removeFileFromUploadDraft: (id, fileName) => {
        const removeFileFromMatchingDraft = (draft: UploadDraft): UploadDraft => {
          if (draft.id !== id) return draft
          return { ...draft, files: draft.files.filter((file) => file.name !== fileName) }
        }
        set((s) => ({
          uploadDrafts: s.uploadDrafts.map(removeFileFromMatchingDraft),
        }))
      },

      removeFileAtFromUploadDraft: (id, fileIndex) => {
        const removeFileAtFromMatchingDraft = (draft: UploadDraft): UploadDraft => {
          if (draft.id !== id) return draft
          if (fileIndex < 0 || fileIndex >= draft.files.length) return draft
          return { ...draft, files: draft.files.filter((_, idx) => idx !== fileIndex) }
        }
        set((s) => ({
          uploadDrafts: s.uploadDrafts.map(removeFileAtFromMatchingDraft),
        }))
      },

      deleteUploadDraft: (id) => {
        set((s) => ({ uploadDrafts: s.uploadDrafts.filter((d) => d.id !== id) }))
      },

      syncUploadDraft: async (id, onProgress) => {
        const draft = get().uploadDrafts.find((d) => d.id === id)
        if (!draft) return

        const formData = new FormData()
        formData.append('name', draft.name)
        const durationMap = await buildDurationMapByFileName(draft.files)
        if (Object.keys(durationMap).length) formData.append('durationsJson', JSON.stringify(durationMap))
        draft.files.forEach((file) => formData.append('files', file))

        const token = useAuthStore.getState().token
        const data = await uploadWithProgress(getApiUrl('/library/uploaded-playlists/sync'), formData, token, onProgress)

        set((s) => ({
          uploadDrafts: s.uploadDrafts.filter((d) => d.id !== id),
          uploadedPlaylists: sortPinnedFirst([
            { id: data.id, name: data.name, status: 'SYNCED', isPinned: !!data.isPinned, tracks: data.tracks || [] },
            ...s.uploadedPlaylists,
          ]),
        }))
      },

      clearSessionData: () =>
        set({
          likedSongs: [],
          playlists: [],
          libraryCategories: [],
          uploadedPlaylists: [],
          uploadDrafts: [],
          djSoldPlaylists: [],
          djSharedPlaylists: [],
          activePromotions: [],
          myPromotions: [],
          purchasedPromotions: [],
          promotionSales: [],
          currencies: [],
          billingRates: [],
          billingRatesHealth: null,
          billingRateSyncSettings: null,
          bankAccounts: [],
          banks: [],
          users: [],
          djsDirectory: [],
          notifications: [],
          sharedPlaylists: [],
          discoverUsers: [],
          socialProfile: null,
          sharedWithUser: [],
          loading: false,
        }),
    }),
    {
      name: LIBRARY_CACHE_KEY,
      partialize: (state) => ({
        likedSongs: state.likedSongs,
        playlists: state.playlists,
        localPlaylistTracks: state.localPlaylistTracks,
        playlistTrackOrder: state.playlistTrackOrder,
        libraryCategories: state.libraryCategories,
        uploadedPlaylists: state.uploadedPlaylists,
        djSoldPlaylists: state.djSoldPlaylists,
        djSharedPlaylists: state.djSharedPlaylists,
        activePromotions: state.activePromotions,
        myPromotions: state.myPromotions,
        purchasedPromotions: state.purchasedPromotions,
        promotionSales: state.promotionSales,
        sharedPlaylists: state.sharedPlaylists,
      }),
    }
  )
)
