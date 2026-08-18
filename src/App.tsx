import { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense, type TouchEvent } from 'react'
import Backdrop from './components/Backdrop'
import { Routes, Route, Link, useLocation, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { usePlayerStore } from './stores/playerStore'
import { useLibraryStore } from './stores/libraryStore'
import { getSessionIdFromToken, getTokenExpiresAtMs, useAuthStore } from './stores/authStore'
import type { AuthSessionDevice, MenuItem } from './stores/authStore'
import { cacheTracksInBackground } from './audioCache'
import { cacheTrackComments, getCachedTrackComments } from './offlineStorage'
import { useLocalStore } from './stores/localStore'
import Home from './views/Home'
import Search from './views/Search'
import Library from './views/Library'
import DjPromotions from './views/DjPromotions'
import DjsList from './views/DjsList'
import DjProfile from './views/DjProfile'
import FollowUsers from './views/FollowUsers'
import UserSocialProfile from './views/UserSocialProfile'
import Profile from './views/Profile'
import { isPlayerDiagEnabled } from './playerDiagnostics'
import ChangePasswordSelf from './views/ChangePasswordSelf'
import PlaylistDetail from './views/PlaylistDetail'

// LAZY: vistas de administración y de uso poco frecuente. No entran en el chunk de arranque;
// se descargan solo cuando el usuario navega a su ruta (envueltas en <Suspense> más abajo).
// Un usuario normal (instructor/DJ) casi nunca abre estas pantallas, así que sacarlas del
// arranque aligera la carga inicial en móvil.
const AdminUsers = lazy(() => import('./views/AdminUsers'))
const OnlineUsersAdmin = lazy(() => import('./views/OnlineUsersAdmin'))
const AppVersions = lazy(() => import('./views/AppVersions'))
const PermissionsAdmin = lazy(() => import('./views/PermissionsAdmin'))
const BillingRatesAdmin = lazy(() => import('./views/BillingRatesAdmin'))
const BillingRateSyncAdmin = lazy(() => import('./views/BillingRateSyncAdmin'))
const SettingXbMusicAdmin = lazy(() => import('./views/SettingXbMusicAdmin'))
const BankAccountsAdmin = lazy(() => import('./views/BankAccountsAdmin'))
const CurrenciesAdmin = lazy(() => import('./views/CurrenciesAdmin'))
const BanksAdmin = lazy(() => import('./views/BanksAdmin'))
const PromotionTypesAdmin = lazy(() => import('./views/PromotionTypesAdmin'))
const PromotionPriceConfigsAdmin = lazy(() => import('./views/PromotionPriceConfigsAdmin'))
const ReportsAdmin = lazy(() => import('./views/ReportsAdmin'))
const MembershipPayment = lazy(() => import('./views/MembershipPayment'))
const MembershipConfigAdmin = lazy(() => import('./views/MembershipConfigAdmin'))
const MembershipPaymentTypesAdmin = lazy(() => import('./views/MembershipPaymentTypesAdmin'))
const MembershipReview = lazy(() => import('./views/MembershipReview'))
const MembershipHistory = lazy(() => import('./views/MembershipHistory'))
const PlayerDiagnostics = lazy(() => import('./views/PlayerDiagnostics'))
const CustomLibraryAdmin = lazy(() => import('./views/CustomLibraryAdmin'))
const CreateUserAdmin = lazy(() => import('./views/CreateUserAdmin'))
import Login from './views/Login'
import Terms from './views/Terms'
import ChangePassword from './views/ChangePassword'
import ForgotPassword from './views/ForgotPassword'
import ResetPassword from './views/ResetPassword'
import TopPromptStack, { type TopPromptItem } from './components/TopPromptStack'
import { topPromptStackOffsetClass } from './utils/topPromptLayout'
import Avatar from './components/Avatar'
import { getApiUrl } from './config'
import { notificationSocket } from './services/notificationSocket'

const Icon = ({ name, className = '', style }: { name: string; className?: string; style?: React.CSSProperties }) => (
  <span className={`material-icons ${className}`} style={style}>{name}</span>
)
const SETTINGS_NAV_KEY = '__settings__'

// Confirma que la sesión está realmente muerta antes de mostrar el modal de
// sesión expirada: un 401 transitorio (radio despertando en background, red
// inestable, rotación de token en curso) NUNCA debe desloguear. Reintenta el
// refresh contra la cookie deslizante de 30 días con un delay, y solo si
// ambos intentos fallan (confirmado) llama a onConfirmedExpired. Extraída del
// IIFE anidado dentro de onAuthExpired para acotar su complejidad; la
// secuencia de reintento es idéntica a la original.
const confirmSessionExpiredWithRetry = async (onConfirmedExpired: () => void) => {
  const refresh = () => useAuthStore.getState().refreshSession().catch(() => true)
  // refreshSession returns false ONLY on a confirmed 401 (network errors and
  // 5xx return true), which is exactly the "really revoked" signal we need.
  if (await refresh()) return
  await new Promise((resolve) => setTimeout(resolve, 2000))
  if (await refresh()) return
  if (!useAuthStore.getState().isAuthenticated) return
  onConfirmedExpired()
}
const NAV_ICON_BY_PATH: Record<string, string> = {
  '/': 'home',
  '/search': 'search',
}
const NAV_LABEL_BY_PATH: Record<string, string> = {
  '/': 'Inicio',
  '/search': 'Buscar',
}
const resolveAvatarUrl = (value: unknown) => {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw) || raw.startsWith('data:') || raw.startsWith('blob:')) return raw
  return getApiUrl(raw)
}
const THEME_KEY = 'xtm-theme'
const THEMES = [
  { id: 'dark', label: 'XTM' },
  { id: 'light', label: 'Light' },
  { id: 'monokai', label: 'Monokai' },
  { id: 'ocean', label: 'Ocean' },
  { id: 'tokyo-night', label: 'Tokio Night' },
  { id: 'pink-soft', label: 'Pink' },
  { id: 'purple', label: 'Purple' },
  { id: 'spotify', label: 'Green' },
] as const
const THEME_PREVIEW: Record<ThemeId, { bgApp: string; bgElevated: string; accent: string; accent2: string; text: string }> = {
  dark: { bgApp: '#0a0f1a', bgElevated: '#0f1728', accent: '#9efe3c', accent2: '#0000e8', text: '#ffffff' },
  light: { bgApp: '#edf2fb', bgElevated: '#ffffff', accent: '#63b85b', accent2: '#4d79d8', text: '#172033' },
  monokai: { bgApp: '#1f1f1c', bgElevated: '#2d2a2e', accent: '#a6e22e', accent2: '#66d9ef', text: '#f8f8f2' },
  ocean: { bgApp: '#07151e', bgElevated: '#0c2333', accent: '#7fd6c2', accent2: '#73a7ff', text: '#ecf8ff' },
  'tokyo-night': { bgApp: '#14182a', bgElevated: '#1f2335', accent: '#7aa2f7', accent2: '#bb9af7', text: '#c0caf5' },
  'pink-soft': { bgApp: '#f9f1f7', bgElevated: '#ffffff', accent: '#e79ac8', accent2: '#b784df', text: '#2f2330' },
  purple: { bgApp: '#140f1e', bgElevated: '#1e1630', accent: '#c084fc', accent2: '#818cf8', text: '#f6efff' },
  spotify: { bgApp: '#0a1110', bgElevated: '#121b19', accent: '#1ed760', accent2: '#1db954', text: '#ecfff6' },
}
type ThemeId = typeof THEMES[number]['id']
const readAuthRefreshIntervalMs = () => {
  const rawMs = Number(import.meta.env.VITE_AUTH_REFRESH_INTERVAL_MS || 0)
  if (Number.isFinite(rawMs) && rawMs > 0) return Math.max(30_000, rawMs)

  const rawSeconds = Number(import.meta.env.VITE_AUTH_REFRESH_INTERVAL_SECONDS || 180)
  const seconds = Number.isFinite(rawSeconds) && rawSeconds > 0 ? rawSeconds : 180
  return Math.max(30_000, seconds * 1000)
}
const AUTH_REFRESH_INTERVAL_MS = readAuthRefreshIntervalMs()
const AUTH_REFRESH_BEFORE_EXPIRY_MS = 5 * 60 * 1000
const formatTime = (s: number) => {
  if (!s || Number.isNaN(s)) return '0:00'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec < 10 ? '0' : ''}${sec}`
}

const parseDurationToSec = (raw?: string | null) => {
  const value = String(raw || '').trim()
  if (!value) return 0
  const parts = value.split(':').map(Number)
  if (parts.some((part) => Number.isNaN(part))) return 0
  if (parts.length === 3) return Math.max(0, parts[0] * 3600 + parts[1] * 60 + parts[2])
  if (parts.length === 2) return Math.max(0, parts[0] * 60 + parts[1])
  if (parts.length === 1) return Math.max(0, parts[0])
  return 0
}

const extractTimeRefsFromComment = (text: string) => {
  const refs: number[] = []
  const input = String(text || '')

  const hhmmssRegex = /\b(\d{1,2}):([0-5]\d):([0-5]\d)\b/g
  const mmssRegex = /\b(\d{1,3}):([0-5]\d)\b/g

  for (const match of input.matchAll(hhmmssRegex)) {
    const hh = Number(match[1] || 0)
    const mm = Number(match[2] || 0)
    const ss = Number(match[3] || 0)
    refs.push(hh * 3600 + mm * 60 + ss)
  }

  for (const match of input.matchAll(mmssRegex)) {
    const full = match[0]
    if (/^\d{1,2}:[0-5]\d:[0-5]\d$/.test(full)) continue
    const mm = Number(match[1] || 0)
    const ss = Number(match[2] || 0)
    refs.push(mm * 60 + ss)
  }

  return refs
}

const isCommentTimeActive = (text: string, playbackSec: number) => {
  if (!Number.isFinite(playbackSec) || playbackSec < 0) return false
  const refs = extractTimeRefsFromComment(text)
  if (!refs.length) return false
  const SNAP_WINDOW_SEC = 1.3
  return refs.some((sec) => Math.abs(playbackSec - sec) <= SNAP_WINDOW_SEC)
}

const hasCommentTimeRefs = (text: string) => extractTimeRefsFromComment(text).length > 0

type TrackUserComment = {
  id: number
  trackId: string
  comment: string
  createdAt: string
  updatedAt?: string
}

function RequireAuth({ children }: Readonly<{ children: React.ReactNode }>) {
  const isAuthenticated = useAuthStore(s => s.isAuthenticated)
  if (!isAuthenticated) return <Navigate to="/login" replace />
  return <>{children}</>
}

// Funciones de módulo (no closures del componente) para que su complejidad no
// se sume a la de App — mismo criterio del resto de la limpieza de Sonar.
const resolveActiveNavPath = (fromSection: string | undefined, pathname: string): string => {
  if (fromSection) return `/${fromSection}`
  if (pathname.startsWith('/dj') && !pathname.startsWith('/dj/promotions')) return '/djs'
  return pathname
}

const resolveHomeFallbackPath = (canViewSearch: boolean, canViewLibrary: boolean): string => {
  if (canViewSearch) return '/search'
  if (canViewLibrary) return '/library'
  return '/profile'
}

export default function App() {
  const location = useLocation()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const authPages = ['/login', '/register', '/change-password', '/forgot-password', '/reset-password']
  const isAuthPage = authPages.includes(location.pathname)

  const isAuthenticated = useAuthStore(s => s.isAuthenticated)
  const authToken = useAuthStore(s => s.token)
  const authMenus = useAuthStore(s => s.menus)
  const hasHydrated = useAuthStore(s => s.hasHydrated)
  const mustChangePassword = useAuthStore(s => s.user?.mustChangePassword)
  const authUser = useAuthStore(s => s.user)
  const uploadAvatar = useAuthStore(s => s.uploadAvatar)
  const refreshSession = useAuthStore(s => s.refreshSession)
  const refreshMe = useAuthStore(s => s.refreshMe)
  const getMfaStatus = useAuthStore(s => s.getMfaStatus)
  const startMfaSetup = useAuthStore(s => s.startMfaSetup)
  const verifyMfaSetup = useAuthStore(s => s.verifyMfaSetup)
  const disableMfa = useAuthStore(s => s.disableMfa)
  const listSessions = useAuthStore(s => s.listSessions)
  const revokeSession = useAuthStore(s => s.revokeSession)
  const revokeOtherSessions = useAuthStore(s => s.revokeOtherSessions)
  const logout = useAuthStore(s => s.logout)
  const hasPermission = useAuthStore(s => s.hasPermission)
  // Booleanos de rol: solo para lógica de presentación (textos, labels). El
  // acceso a rutas/acciones se decide con hasPermission(...), no con estos.
  const isRoot = String(authUser?.role || '') === 'ROOT'
  const isDj = authUser?.role === 'DJ'
  const canViewDjsDirectory = hasPermission('gen_djs_directory_view')
  const canViewHome = hasPermission('gen_home_view')
  const canViewSearch = hasPermission('gen_search')
  const canViewLibrary = hasPermission('gen_xtm')
  const canEditPlaylist = hasPermission('gen_playlist_edit')
  const canCustomLibrary = hasPermission('user_library_custom')
  const canChangeTheme = hasPermission('user_change_theme')
  const canEditProfile = hasPermission('user_edit_profile')
  const canLikeTrack = hasPermission('gen_track_like')
  const canViewPeople = hasPermission('gen_people_view')
  const canViewPlaylistDetail = hasPermission('gen_playlist_detail_view')
  const fetchLibrary = useLibraryStore(s => s.fetchLibrary)
  const notifications = useLibraryStore(s => s.notifications)
  const fetchNotifications = useLibraryStore(s => s.fetchNotifications)
  const clearNotifications = useLibraryStore(s => s.clearNotifications)
  const markNotificationRead = useLibraryStore(s => s.markNotificationRead)
  const dismissNotificationLocal = useLibraryStore(s => s.dismissNotificationLocal)
  const respondShare = useLibraryStore(s => s.respondShare)
  const fetchSharedPlaylists = useLibraryStore(s => s.fetchSharedPlaylists)
  const getPromotionById = useLibraryStore(s => s.getPromotionById)
  const fetchCurrencies = useLibraryStore(s => s.fetchCurrencies)
  const clearLibrarySession = useLibraryStore(s => s.clearSessionData)

  const currentTrack = usePlayerStore(s => s.currentTrack)
  const djSoldPlaylistsForArt = useLibraryStore(s => s.djSoldPlaylists)
  const djSharedPlaylistsForArt = useLibraryStore(s => s.djSharedPlaylists)
  const isPlaying = usePlayerStore(s => s.isPlaying)
  const isBuffering = usePlayerStore(s => s.isBuffering)
  const progress = usePlayerStore(s => s.progress)
  const duration = usePlayerStore(s => s.duration)
  const isExpanded = usePlayerStore(s => s.isExpanded)
  const hideTrackNav = usePlayerStore(s => s.hideTrackNav)
  const togglePlay = usePlayerStore(s => s.togglePlay)
  const seek = usePlayerStore(s => s.seek)
  const next = usePlayerStore(s => s.next)
  const prev = usePlayerStore(s => s.prev)
  const stopAndClose = usePlayerStore(s => s.stopAndClose)
  const setExpanded = usePlayerStore(s => s.setExpanded)

  const isLiked = useLibraryStore(s => s.isLiked)
  const toggleLike = useLibraryStore(s => s.toggleLike)
  const playlists = useLibraryStore(s => s.playlists)
  const createPlaylist = useLibraryStore(s => s.createPlaylist)
  const addToPlaylist = useLibraryStore(s => s.addToPlaylist)
  const clearLocalUserData = useLocalStore(s => s.clearUserData)

  const [playerMenuOpen, setPlayerMenuOpen] = useState(false)
  const [playerPlaylistOpen, setPlayerPlaylistOpen] = useState(false)
  const [playerNewPL, setPlayerNewPL] = useState('')
  const [playerToast, setPlayerToast] = useState('')
  const [notifOpen, setNotifOpen] = useState(false)
  const [navBounceKey, setNavBounceKey] = useState(0)
  const [clearingNotifications, setClearingNotifications] = useState(false)
  const [uploadingAvatar, setUploadingAvatar] = useState(false)
  const avatarFileInputRef = useRef<HTMLInputElement | null>(null)
  // El panel de "Perfil" (antes un drawer con estado local) ahora vive en la
  // URL (?panel=account&view=mfa|sessions|themes) para que el botón atrás del
  // navegador/dispositivo funcione igual que en cualquier otra pantalla: cada
  // apertura de sub-vista empuja una entrada real al historial.
  const settingsOpen = searchParams.get('panel') === 'account'
  const settingsView = (searchParams.get('view') as 'main' | 'themes' | 'mfa' | 'sessions') || 'main'
  // Navigate explícito preservando pathname (nunca setSearchParams a secas):
  // abrir "Perfil" desde una ruta con params (ej. /dj/:id, viendo el detalle
  // de una promoción) debe quedar en esa MISMA ruta + ?panel=account, no
  // saltar a /djs.
  //
  // Antes de navegar, se avisa a la vista actual (xtm:close-local-layers) para
  // que cierre sheets/capas locales abiertas (ej. detalle de promoción en
  // DjProfile) consumiendo su propia entrada de historial primero — si no,
  // el panel se apila SOBRE esa capa y un solo "atrás" desde el panel cae en
  // el sheet ya cerrado en vez de volver a la pantalla anterior real.
  const openSettingsPanel = () => {
    window.dispatchEvent(new CustomEvent('xtm:close-local-layers'))
    navigate({ pathname: location.pathname, search: '?panel=account' })
  }
  const openSettingsView = (view: 'themes' | 'mfa' | 'sessions') =>
    navigate({ pathname: location.pathname, search: `?panel=account&view=${view}` })
  const closeSettingsPanel = (options?: { replace?: boolean }) => {
    const next = new URLSearchParams(searchParams)
    next.delete('panel')
    next.delete('view')
    setSearchParams(next, options)
  }
  const [mfaEnabled, setMfaEnabled] = useState(false)
  const [mfaQrDataUrl, setMfaQrDataUrl] = useState('')
  const [mfaOtpAuth, setMfaOtpAuth] = useState('')
  const [mfaCode, setMfaCode] = useState('')
  const [mfaPassword, setMfaPassword] = useState('')
  const [mfaLoading, setMfaLoading] = useState(false)
  const [mfaError, setMfaError] = useState('')
  const [mfaSecretCopied, setMfaSecretCopied] = useState(false)
  // Dismiss is temporary: the MFA reminder reappears when the user changes section
  // (and keeps reappearing until they actually configure MFA).
  const [mfaPromptDismissed, setMfaPromptDismissed] = useState(false)
  const dismissMfaPrompt = () => setMfaPromptDismissed(true)
  useEffect(() => {
    // Re-show the MFA reminder on every section change until MFA is configured.
    setMfaPromptDismissed(false)
  }, [location.pathname])

  // Extract the raw base32 secret from the otpauth:// URI for manual entry in GA.
  const mfaManualSecret = useMemo(() => {
    if (!mfaOtpAuth) return ''
    try {
      return new URL(mfaOtpAuth).searchParams.get('secret') || ''
    } catch {
      const match = /[?&]secret=([^&]+)/i.exec(mfaOtpAuth)
      return match ? decodeURIComponent(match[1]) : ''
    }
  }, [mfaOtpAuth])

  const copyMfaSecret = async () => {
    if (!mfaManualSecret) return
    try {
      await navigator.clipboard.writeText(mfaManualSecret)
      setMfaSecretCopied(true)
      window.setTimeout(() => setMfaSecretCopied(false), 1800)
    } catch {
      setMfaError('No se pudo copiar la clave')
    }
  }
  const [sessionDevices, setSessionDevices] = useState<AuthSessionDevice[]>([])
  const [sessionsLoading, setSessionsLoading] = useState(false)
  const [sessionsError, setSessionsError] = useState('')
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null)
  const [playerCommentsOpen, setPlayerCommentsOpen] = useState(false)
  const [trackComments, setTrackComments] = useState<TrackUserComment[]>([])
  const [commentDraft, setCommentDraft] = useState('')
  const [isCommentsLoading, setIsCommentsLoading] = useState(false)
  const [isSavingComment, setIsSavingComment] = useState(false)
  const [deletingCommentId, setDeletingCommentId] = useState<number | null>(null)
  const [promotionPreviewLoadingId, setPromotionPreviewLoadingId] = useState<string | null>(null)
  const [notificationActionIds, setNotificationActionIds] = useState<Record<string, boolean>>({})
  const [sessionExpiredOpen, setSessionExpiredOpen] = useState(false)
  const [isOffline, setIsOffline] = useState(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  )
  // True while an offline download is running (emitted by Library) — locks the bottom
  // nav so the user can't switch sections mid-download.
  const [downloadBusy, setDownloadBusy] = useState(false)
  const [theme, setTheme] = useState<ThemeId>(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY) as ThemeId | null
      return saved && THEMES.some(t => t.id === saved) ? saved : 'dark'
    } catch {
      return 'dark'
    }
  })
  const notifButtonRef = useRef<HTMLButtonElement | null>(null)
  const notifPanelRef = useRef<HTMLDivElement | null>(null)
  const handledPromotionStateRef = useRef<string | null>(null)
  const playerSwipeStartRef = useRef<{ x: number; y: number; at: number } | null>(null)
  const playerSwipeCloseTimerRef = useRef<number | null>(null)
  const sessionValidationRef = useRef(false)
  const initialMeFetchedRef = useRef(false)
  const sessionExpiredLogoutRef = useRef(false)
  const pendingSessionExpiredRef = useRef(false)
  const [playerSwipeOffsetY, setPlayerSwipeOffsetY] = useState(0)
  const [playerSwipeClosing, setPlayerSwipeClosing] = useState(false)
  const [playerSwipeDragging, setPlayerSwipeDragging] = useState(false)

  const showPlayerToast = (msg: string) => {
    setPlayerToast(msg)
    setTimeout(() => setPlayerToast(''), 2200)
  }


  const normalizeMenuTitle = (value: string) => String(value || '').trim().toUpperCase()
  const resolveMenuRoute = (title: string) => {
    const key = normalizeMenuTitle(title)
    if (key === 'INICIO') return '/'
    if (key === 'BUSCAR') return '/search'
    if (key === 'BIBLIOTECA') return '/library'
    return null
  }

  const buildNavFromMenus = (menus: MenuItem[]) => {
    const defaults = [
      { to: '/', icon: 'home', label: 'Inicio' },
      { to: '/search', icon: 'search', label: 'Buscar' },
      { to: '/library', icon: 'library_music', label: 'Biblioteca' },
    ]
    const dbEntries = (Array.isArray(menus) ? menus : [])
      .filter((item) => item && item.active !== false)
      .map((item) => {
        const to = resolveMenuRoute(String(item.title || ''))
        if (!to) return null
        return {
          to,
          icon: String(item.icon || '').trim() || (NAV_ICON_BY_PATH[to] ?? 'library_music'),
          label: String(item.title || '').trim() || (NAV_LABEL_BY_PATH[to] ?? 'Biblioteca'),
        }
      })
      .filter((item): item is { to: string; icon: string; label: string } => !!item)

    const navPermissionMap: Record<string, boolean> = {
      '/': canViewHome,
      '/search': canViewSearch,
      '/library': canViewLibrary,
    }
    const filteredByRole = dbEntries.filter((entry) => navPermissionMap[entry.to] ?? true)
    const merged = filteredByRole.length
      ? filteredByRole
      : defaults.filter((entry) => navPermissionMap[entry.to] ?? true)
    const dedup = new Map<string, { to: string; icon: string; label: string }>()
    merged.forEach((item) => dedup.set(item.to, item))
    const result = Array.from(dedup.values())

    // "DJs" is not backend-menu-driven: client-only entry, gated by role, placed
    // right after Biblioteca.
    if (canViewDjsDirectory) {
      const djsItem = { to: '/djs', icon: 'album', label: 'DJs' }
      const libraryIndex = result.findIndex((item) => item.to === '/library')
      if (libraryIndex >= 0) result.splice(libraryIndex + 1, 0, djsItem)
      else result.push(djsItem)
    }

    // "Perfil" reemplaza el antiguo ícono de engranaje del header: abre el
    // menú de cuenta/ajustes a pantalla completa en vez de navegar a una ruta.
    result.push({ to: SETTINGS_NAV_KEY, icon: 'person', label: 'Perfil' })

    return result
  }


  const handleAvatarPick = async (file: File | null) => {
    if (!file || !canEditProfile) return
    setUploadingAvatar(true)
    try {
      await uploadAvatar(file)
      showPlayerToast('Avatar actualizado')
    } catch (e: any) {
      showPlayerToast(e?.message || 'No se pudo subir el avatar')
    } finally {
      setUploadingAvatar(false)
    }
  }

  const openProfileEditor = () => {
    navigate('/profile')
  }

  const openMfaSettings = async () => {
    openSettingsView('mfa')
    setMfaError('')
    setMfaCode('')
    setMfaPassword('')
    setMfaQrDataUrl('')
    setMfaOtpAuth('')
    setMfaLoading(true)
    try {
      const status = await getMfaStatus()
      setMfaEnabled(status.enabled)
    } catch (error: any) {
      setMfaError(error?.message || 'No se pudo consultar MFA')
    } finally {
      setMfaLoading(false)
    }
  }

  const handleStartMfaSetup = async () => {
    setMfaError('')
    setMfaLoading(true)
    try {
      const setup = await startMfaSetup()
      setMfaQrDataUrl(setup.qrDataUrl)
      setMfaOtpAuth(setup.otpauth)
      setMfaCode('')
    } catch (error: any) {
      setMfaError(error?.message || 'No se pudo generar el QR')
    } finally {
      setMfaLoading(false)
    }
  }

  const handleVerifyMfaSetup = async () => {
    const code = mfaCode.trim()
    if (!/^\d{6}$/.test(code)) {
      setMfaError('Ingresa el código de 6 dígitos')
      return
    }
    setMfaError('')
    setMfaLoading(true)
    try {
      await verifyMfaSetup(code)
      setMfaEnabled(true)
      setMfaQrDataUrl('')
      setMfaOtpAuth('')
      setMfaCode('')
      showPlayerToast('MFA activado')
    } catch (error: any) {
      setMfaError(error?.message || 'Código MFA inválido')
    } finally {
      setMfaLoading(false)
    }
  }

  const handleDisableMfa = async () => {
    const code = mfaCode.trim()
    if (!mfaPassword || !/^\d{6}$/.test(code)) {
      setMfaError('Ingresa tu contraseña y el código de 6 dígitos')
      return
    }
    setMfaError('')
    setMfaLoading(true)
    try {
      await disableMfa(mfaPassword, code)
      setMfaEnabled(false)
      setMfaCode('')
      setMfaPassword('')
      showPlayerToast('MFA desactivado')
    } catch (error: any) {
      setMfaError(error?.message || 'No se pudo desactivar MFA')
    } finally {
      setMfaLoading(false)
    }
  }

  const formatSessionDate = (value?: string | null) => {
    if (!value) return 'Sin fecha'
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return 'Sin fecha'
    return date.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
  }

  const summarizeUserAgent = (value?: string | null) => {
    const ua = String(value || '').trim()
    if (!ua) return 'Dispositivo desconocido'
    const browserRules: [RegExp, string][] = [
      [/CriOS|Chrome/i, 'Chrome'],
      [/Safari/i, 'Safari'],
      [/Firefox/i, 'Firefox'],
      [/Edg/i, 'Edge'],
    ]
    const deviceRules: [RegExp, string][] = [
      [/iPhone/i, 'iPhone'],
      [/iPad/i, 'iPad'],
      [/Android/i, 'Android'],
      [/Macintosh|Mac OS/i, 'Mac'],
      [/Windows/i, 'Windows'],
    ]
    const browser = browserRules.find(([re]) => re.test(ua))?.[1] || 'Navegador'
    const device = deviceRules.find(([re]) => re.test(ua))?.[1] || 'Dispositivo'
    return `${browser} · ${device}`
  }

  const openSessionsSettings = async () => {
    openSettingsView('sessions')
    setSessionsError('')
    setSessionsLoading(true)
    try {
      setSessionDevices(await listSessions())
    } catch (error: any) {
      setSessionsError(error?.message || 'No se pudieron cargar las sesiones')
      setSessionDevices([])
    } finally {
      setSessionsLoading(false)
    }
  }

  const handleRevokeSession = async (sessionId: string) => {
    if (!sessionId || revokingSessionId) return
    setSessionsError('')
    setRevokingSessionId(sessionId)
    try {
      const result = await revokeSession(sessionId)
      if (result.revokedCurrent) {
        void handleLogout()
        return
      }
      setSessionDevices((prev) => prev.filter((item) => item.id !== sessionId))
      showPlayerToast('Sesión cerrada')
    } catch (error: any) {
      setSessionsError(error?.message || 'No se pudo cerrar la sesión')
    } finally {
      setRevokingSessionId(null)
    }
  }

  const handleRevokeOtherSessions = async () => {
    if (revokingSessionId) return
    setSessionsError('')
    setRevokingSessionId('__others__')
    try {
      const result = await revokeOtherSessions()
      setSessionDevices((prev) => prev.filter((item) => item.current))
      showPlayerToast(`Sesiones cerradas: ${result.revokedCount}`)
    } catch (error: any) {
      setSessionsError(error?.message || 'No se pudieron cerrar las sesiones')
    } finally {
      setRevokingSessionId(null)
    }
  }

  useEffect(() => {
    if (isAuthenticated) sessionExpiredLogoutRef.current = false
  }, [isAuthenticated])

  // When playback stops, surface a deferred "session expired" modal (it was held
  // back so it wouldn't interrupt the music).
  useEffect(() => {
    if (!isPlaying && pendingSessionExpiredRef.current) {
      pendingSessionExpiredRef.current = false
      if (!useAuthStore.getState().isAuthenticated) return
      stopAndClose()
      setNotifOpen(false)
      closeSettingsPanel({ replace: true })
      setSessionExpiredOpen(true)
    }
  }, [isPlaying, stopAndClose])

  useEffect(() => {
    if (!hasHydrated) return
    const onAuthExpired = (event: Event) => {
      if (!useAuthStore.getState().isAuthenticated) return
      const detail = event instanceof CustomEvent ? event.detail : null
      const isSocketEvent = detail?.source === 'socket'
      const eventSessionIds = Array.from(
        new Set([
          String(detail?.sessionId || '').trim(),
          ...(Array.isArray(detail?.sessionIds) ? detail.sessionIds.map((sessionId: unknown) => String(sessionId || '').trim()) : []),
        ].filter(Boolean))
      )
      const currentSessionId = getSessionIdFromToken(useAuthStore.getState().token)
      if (isSocketEvent) {
        console.info('[auth-expired] socket event received', {
          eventSessionIds,
          currentSessionId,
          reason: detail?.reason,
        })
        if (!eventSessionIds.length || !currentSessionId) {
          console.warn('[auth-expired] socket event ignored: missing session id', {
            eventSessionIds,
            currentSessionIdPresent: Boolean(currentSessionId),
          })
          return
        }
        if (!eventSessionIds.includes(currentSessionId)) {
          console.info('[auth-expired] socket event ignored: different session', {
            eventSessionIds,
            currentSessionId,
          })
          return
        }
      }
      // Spotify-style session resilience: a transient 401 (radio waking up from
      // background, flaky network, mid-flight token rotation) must NEVER log the
      // user out. For non-socket events, CONFIRM the session is really dead by
      // refreshing against the 30-day sliding cookie (with one delayed retry).
      // Only a confirmed 401 from /auth/refresh opens the expired-session modal.
      // Socket events skip this: they are explicit server-side revocations
      // (logout elsewhere, password change) already filtered by session id.
      const surfaceExpiredSession = () => {
        console.info('[auth-expired] opening expired session modal', {
          source: detail?.source || 'auth',
          currentSessionId,
        })
        notificationSocket.disconnect()
        // Do NOT interrupt active playback. If a track is playing, defer the expired
        // session modal (and the logout) until playback stops; the watcher effect on
        // isPlaying will surface it then.
        //
        // Excepción: la expulsión decidida por un administrador desde el panel de
        // usuarios conectados. Ahí el sentido de la acción es sacar a la persona AHORA,
        // y aplazarla hasta que acabe la canción la dejaba navegando con normalidad
        // durante minutos — el admin veía la sesión cerrada en la base de datos pero
        // al usuario seguir dentro. El resto de revocaciones (cierre de sesión en otro
        // dispositivo, cambio de contraseña, fuerza de login) mantienen el aplazamiento:
        // en esas cortar la música no aporta nada.
        const isAdminRevocation = String(detail?.reason || '') === 'admin_revoked'
        // Sesión muerta ya confirmada contra el servidor (dos 401 seguidos en
        // /auth/refresh). Tampoco se aplaza: con la sesión caída TODAS las peticiones
        // fallan, así que esperar a que acabe la canción sólo deja al usuario mirando
        // una app que no carga nada, sin saber por qué.
        const isConfirmedDead = detail?.confirmed === true
        const isPlayingNow = usePlayerStore.getState().isPlaying && !!usePlayerStore.getState().currentTrack
        if (isPlayingNow && !isAdminRevocation && !isConfirmedDead) {
          pendingSessionExpiredRef.current = true
          return
        }
        stopAndClose()
        setNotifOpen(false)
        closeSettingsPanel({ replace: true })
        setSessionExpiredOpen(true)
      }

      // Los eventos de socket son revocaciones explícitas del servidor, ya filtradas por
      // id de sesión. Y `confirmed` marca los que ya vienen comprobados dos veces contra
      // /auth/refresh (los emite el interceptor de fetch). En ninguno de los dos casos
      // hay nada que reconfirmar: repetirlo sólo retrasaría el modal otros 2 s.
      if (isSocketEvent || detail?.confirmed === true) {
        surfaceExpiredSession()
        return
      }

      void confirmSessionExpiredWithRetry(surfaceExpiredSession)
    }
    window.addEventListener('xtm:auth-expired', onAuthExpired)
    return () => window.removeEventListener('xtm:auth-expired', onAuthExpired)
  }, [hasHydrated])

  useEffect(() => {
    if (!hasHydrated) return
    if (!isAuthenticated) {
      sessionValidationRef.current = false
      return
    }
    if (sessionValidationRef.current) return
    if (typeof navigator !== 'undefined' && !navigator.onLine) return

    sessionValidationRef.current = true
    void refreshSession().catch(() => null)
  }, [hasHydrated, isAuthenticated])

  // Keep the session alive across long background suspensions (the iPhone PWA bug
  // where the access token expires while suspended and the app got "stuck" needing a
  // manual kill+reopen). Strategy:
  //  1. Refresh proactively when the token is at/near expiry.
  //  2. If the in-app refresh CANNOT renew the token (e.g. on iOS the refresh cookie
  //     isn't carried by a background fetch, but IS sent on a top-level navigation),
  //     recover by reloading once — that's exactly what the manual kill+reopen does,
  //     automated and seamless. Guarded so it never loops and never cuts live audio.
  const ensureFreshSessionOrRecover = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return
    if (!useAuthStore.getState().isAuthenticated) return
    const token = useAuthStore.getState().token
    const expiresAt = getTokenExpiresAtMs(token)
    // Nothing to do while the token is comfortably valid.
    if (expiresAt && expiresAt - Date.now() > AUTH_REFRESH_BEFORE_EXPIRY_MS) return

    const ok = await refreshSession().catch(() => true)
    const newExpiresAt = getTokenExpiresAtMs(useAuthStore.getState().token)
    const stillStale = !ok || !newExpiresAt || newExpiresAt - Date.now() <= 0
    if (!stillStale) return // refresh renewed the token — all good

    // In-app refresh couldn't renew. Reload to re-send the refresh cookie via a
    // top-level navigation. Guards:
    //  - never while a track is actively playing (don't cut the music)
    //  - at most once per minute (survives the reload via sessionStorage) so a
    //    genuinely-dead session falls through to the normal expired-session flow
    //    instead of reloading forever.
    if (usePlayerStore.getState().isPlaying && usePlayerStore.getState().currentTrack) return
    try {
      const last = Number(sessionStorage.getItem('xtm_auth_reload_at') || 0)
      if (Date.now() - last < 60_000) return
      sessionStorage.setItem('xtm_auth_reload_at', String(Date.now()))
    } catch { }
    window.location.reload()
  }, [refreshSession])

  useEffect(() => {
    if (!hasHydrated || !isAuthenticated) return
    const timer = window.setInterval(() => { void ensureFreshSessionOrRecover() }, AUTH_REFRESH_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [hasHydrated, isAuthenticated, ensureFreshSessionOrRecover])

  useEffect(() => {
    if (!hasHydrated || !isAuthenticated || !authToken) return
    const expiresAt = getTokenExpiresAtMs(authToken)

    // Proactive refresh shortly before the token expires.
    const timer = expiresAt
      ? window.setTimeout(() => { void ensureFreshSessionOrRecover() },
        Math.max(15_000, expiresAt - Date.now() - AUTH_REFRESH_BEFORE_EXPIRY_MS))
      : undefined

    // Resume-from-background signals. iOS standalone fires these unreliably, so the
    // interval above is the safety net; here we react as soon as one does fire.
    const onResume = () => { void ensureFreshSessionOrRecover() }
    window.addEventListener('focus', onResume)
    window.addEventListener('pageshow', onResume)
    document.addEventListener('visibilitychange', onResume)
    window.addEventListener('online', onResume)

    return () => {
      if (timer) window.clearTimeout(timer)
      window.removeEventListener('focus', onResume)
      window.removeEventListener('pageshow', onResume)
      document.removeEventListener('visibilitychange', onResume)
      window.removeEventListener('online', onResume)
    }
  }, [hasHydrated, isAuthenticated, authToken, ensureFreshSessionOrRecover])

  // Tracks the last time fetchLibrary ran so the foreground-resume listener can
  // skip re-fetches that happen too close together (token refreshes, quick
  // app-switches). 5 minutes is enough to feel fresh without hammering the API.
  const lastLibraryFetchRef = useRef<number>(0)
  const LIBRARY_STALE_MS = 5 * 60 * 1000

  // Initial data load: runs ONCE per authenticated session (login / hydration).
  // Intentionally NOT keyed on authToken — the silent session refresh rotates the
  // token, and re-running this here would re-fire fetchLibrary/notifications/shared
  // on every refresh, adding unnecessary background requests. Only the session
  // refresh and the socket should run in the background.
  //
  // Always refreshes the token first: after iOS kills the PWA process (1h+ background),
  // the app does a full reload with a persisted-but-expired token. Without the refresh
  // the initial fetchLibrary hits the API with a 401, stamps lastLibraryFetchRef, and
  // then onForeground (pageshow) skips its own refresh because the stale check passes.
  useEffect(() => {
    if (!hasHydrated) return
    if (typeof navigator !== 'undefined' && !navigator.onLine) return
    if (!isAuthenticated || !useAuthStore.getState().token) return
    const load = async () => {
      await refreshSession().catch(() => null)
      if (!useAuthStore.getState().isAuthenticated) return
      lastLibraryFetchRef.current = Date.now()
      fetchLibrary()
      fetchNotifications()
      fetchSharedPlaylists()
      fetchCurrencies()
      if (!initialMeFetchedRef.current) {
        initialMeFetchedRef.current = true
        void refreshMe().catch(() => null)
      }
    }
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasHydrated, isAuthenticated])

  // Re-fetch library data when the app returns to the foreground after a background
  // suspension (the "Me Gusta / playlists not loading" bug). The initial load above
  // runs only once per session, so coming back from background leaves stale data.
  //
  // IMPORTANT: /auth/refresh must complete before any library endpoint is called.
  // The parallel onResume handler (token refresh) races with this — if fetchLibrary
  // fires first it hits the API with the expired token and gets 401. Awaiting
  // refreshSession() here serializes the two so data calls always have a fresh token.
  useEffect(() => {
    if (!hasHydrated || !isAuthenticated) return
    const onForeground = async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return
      if (typeof document !== 'undefined' && document.hidden) return
      if (Date.now() - lastLibraryFetchRef.current < LIBRARY_STALE_MS) return
      lastLibraryFetchRef.current = Date.now()
      await refreshSession().catch(() => null)
      if (!useAuthStore.getState().isAuthenticated) return
      fetchLibrary()
      fetchSharedPlaylists()
      fetchNotifications()
      fetchCurrencies()
    }
    window.addEventListener('focus', onForeground)
    window.addEventListener('pageshow', onForeground)
    document.addEventListener('visibilitychange', onForeground)
    return () => {
      window.removeEventListener('focus', onForeground)
      window.removeEventListener('pageshow', onForeground)
      document.removeEventListener('visibilitychange', onForeground)
    }
  }, [hasHydrated, isAuthenticated, fetchLibrary, fetchSharedPlaylists, fetchNotifications, fetchCurrencies, refreshSession])

  // Connect the socket ONCE per session. Not keyed on authToken: the silent refresh
  // rotates the token, and reconnecting on every rotation caused repeated connects.
  useEffect(() => {
    if (!isAuthenticated || !useAuthStore.getState().token) {
      notificationSocket.disconnect()
      return
    }
    notificationSocket.connect(useAuthStore.getState().token!)
    return () => {
      notificationSocket.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated])

  // Keep the socket's auth token fresh after a refresh, without reconnecting.
  useEffect(() => {
    if (isAuthenticated && authToken) notificationSocket.updateToken(authToken)
  }, [isAuthenticated, authToken])

  // When the app returns to the foreground, make sure the socket is connected so
  // notifications resume immediately (the 'connect' handler then syncs missed ones).
  useEffect(() => {
    if (!isAuthenticated) return
    const onForeground = () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return
      if (typeof document !== 'undefined' && document.hidden) return
      notificationSocket.ensureConnected()
    }
    window.addEventListener('focus', onForeground)
    window.addEventListener('pageshow', onForeground)
    window.addEventListener('online', onForeground)
    document.addEventListener('visibilitychange', onForeground)
    return () => {
      window.removeEventListener('focus', onForeground)
      window.removeEventListener('pageshow', onForeground)
      window.removeEventListener('online', onForeground)
      document.removeEventListener('visibilitychange', onForeground)
    }
  }, [isAuthenticated])

  useEffect(() => {
    if (!isAuthenticated || !currentTrack) return
    const kind = String(currentTrack.id || '').startsWith('playlist_') ? 'playlist' : 'track'
    notificationSocket.sendPlaybackStatus({
      kind,
      title: currentTrack.title || 'Reproduciendo',
      itemId: currentTrack.id,
      status: isPlaying ? 'playing' : 'paused',
    })
  }, [isAuthenticated, currentTrack?.id, currentTrack?.title, isPlaying])

  useEffect(() => {
    // Keep auth screens with original look; apply custom themes only after login.
    document.documentElement.dataset.theme = isAuthenticated ? theme : 'dark'
  }, [theme, isAuthenticated])

  // Temas de fondo claro: el logo blanco del header se pierde sobre ellos, así
  // que se cambia por la variante con el gradiente de marca. Igual que arriba,
  // el tema solo aplica autenticado (fuera de eso el fondo siempre es oscuro).
  const isLightTheme = isAuthenticated && (theme === 'light' || theme === 'pink-soft')

  useEffect(() => {
    // Only persist the theme while logged in, so it never lingers after logout.
    if (!isAuthenticated) return
    try {
      localStorage.setItem(THEME_KEY, theme)
    } catch {
      // ignore
    }
  }, [theme, isAuthenticated])

  // On logout (transition authenticated → not), reset the in-memory theme and clear
  // the stored one so the previous user's theme doesn't carry over to the next user.
  const prevAuthForThemeRef = useRef(isAuthenticated)
  useEffect(() => {
    if (prevAuthForThemeRef.current && !isAuthenticated) {
      setTheme('dark')
      try {
        localStorage.removeItem(THEME_KEY)
      } catch {
        // ignore
      }
    }
    prevAuthForThemeRef.current = isAuthenticated
  }, [isAuthenticated])

  useEffect(() => {
    const onDownloadBusy = (e: Event) => setDownloadBusy(!!(e as CustomEvent).detail?.busy)
    window.addEventListener('xtm:download-busy', onDownloadBusy as EventListener)
    return () => window.removeEventListener('xtm:download-busy', onDownloadBusy as EventListener)
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    // La sonda de conectividad solo importa DENTRO de una sesión activa: sin token
    // no hay app con la cual "estar offline". Sin esto, /health se pegaba en la
    // pantalla de login y con la pestaña parada sin sesión — innecesario.
    if (!isAuthenticated) {
      setIsOffline(false)
      return
    }
    let disposed = false
    let probeInFlight = false

    const setOfflineSafely = (offline: boolean) => {
      if (!disposed) setIsOffline(offline)
    }

    const probeConnectivity = async () => {
      if (disposed || probeInFlight) return
      if (!navigator.onLine) {
        setOfflineSafely(true)
        return
      }

      probeInFlight = true
      const controller = new AbortController()
      const timeout = window.setTimeout(() => controller.abort(), 4500)
      try {
        // navigator.onLine can remain true in iOS standalone mode with airplane
        // mode enabled. A no-store health request verifies real app connectivity.
        const separator = getApiUrl('/health').includes('?') ? '&' : '?'
        const response = await fetch(
          `${getApiUrl('/health')}${separator}_xtm_connectivity=${Date.now()}`,
          {
            method: 'GET',
            cache: 'no-store',
            signal: controller.signal,
            headers: { Accept: 'application/json' },
          }
        )
        setOfflineSafely(!response.ok)
      } catch {
        setOfflineSafely(true)
      } finally {
        window.clearTimeout(timeout)
        probeInFlight = false
      }
    }

    const handleOffline = () => setOfflineSafely(true)
    const handleOnline = () => void probeConnectivity()
    const handleForeground = () => {
      if (!document.hidden) void probeConnectivity()
    }

    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    window.addEventListener('focus', handleForeground)
    window.addEventListener('pageshow', handleForeground)
    document.addEventListener('visibilitychange', handleForeground)
    void probeConnectivity()

    return () => {
      disposed = true
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('focus', handleForeground)
      window.removeEventListener('pageshow', handleForeground)
      document.removeEventListener('visibilitychange', handleForeground)
    }
  }, [isAuthenticated])

  // Recovery poll: while OFFLINE, re-probe connectivity every few seconds so the
  // banner clears as soon as wifi/data returns. The main effect only re-checks on
  // online/focus/visibility events, which iOS standalone PWAs fire unreliably — so
  // without this the "Modo offline" legend could stay stuck after the network is
  // back. Runs ONLY while offline (no background polling once online). Ignores
  // navigator.onLine (stale on iOS) — the real test is whether /health responds.
  useEffect(() => {
    if (!isOffline || !isAuthenticated || typeof window === 'undefined') return
    let disposed = false
    let inFlight = false
    const probe = async () => {
      if (disposed || inFlight) return
      inFlight = true
      const controller = new AbortController()
      const timeout = window.setTimeout(() => controller.abort(), 4500)
      try {
        const separator = getApiUrl('/health').includes('?') ? '&' : '?'
        const response = await fetch(
          `${getApiUrl('/health')}${separator}_xtm_connectivity=${Date.now()}`,
          { method: 'GET', cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/json' } }
        )
        if (!disposed && response.ok) setIsOffline(false)
      } catch {
        // still offline — keep polling
      } finally {
        window.clearTimeout(timeout)
        inFlight = false
      }
    }
    const timer = window.setInterval(() => void probe(), 5000)
    void probe()
    return () => {
      disposed = true
      window.clearInterval(timer)
    }
  }, [isOffline, isAuthenticated])

  useEffect(() => {
    const handleOutsideTap = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null
      if (!target) return

      if (notifOpen) {
        const tappedNotifButton = !!notifButtonRef.current?.contains(target)
        const tappedNotifPanel = !!notifPanelRef.current?.contains(target)
        if (!tappedNotifButton && !tappedNotifPanel) setNotifOpen(false)
      }
    }

    document.addEventListener('mousedown', handleOutsideTap)
    document.addEventListener('touchstart', handleOutsideTap, { passive: true })
    return () => {
      document.removeEventListener('mousedown', handleOutsideTap)
      document.removeEventListener('touchstart', handleOutsideTap)
    }
  }, [settingsOpen, notifOpen])

  const pct = duration ? (progress / duration) * 100 : 0
  const currentTrackDurationSec = Math.max(duration || 0, parseDurationToSec(currentTrack?.durationRaw))
  const sortedTrackComments = [...trackComments].sort((a, b) => {
    const aActive = isCommentTimeActive(a.comment, progress)
    const bActive = isCommentTimeActive(b.comment, progress)
    if (aActive !== bActive) return aActive ? -1 : 1

    const aTimed = hasCommentTimeRefs(a.comment)
    const bTimed = hasCommentTimeRefs(b.comment)
    if (aTimed !== bTimed) return aTimed ? -1 : 1

    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  })
  const isRenderedClipTrack = !!currentTrack && (
    currentTrack.id?.startsWith('rendered_mix_') ||
    ((currentTrack.url || '').includes('/mixer/') && (currentTrack.url || '').includes('/rendered-stream')) ||
    currentTrack.channel === 'Render bucket'
  )
  const renderedClipDurationLabel = `Duración ${formatTime(duration || 0)}`

  // DJ "pistas" have no per-track thumbnail — fall back to the cover image loaded on
  // their carpeta (dj-sold for the DJ, dj-shared for the instructor). Used everywhere
  // the maximized player shows artwork (background blur, the art tile, the equalizer).
  const playerArtwork = useMemo(() => {
    const t = currentTrack
    if (!t) return ''
    if (t.thumbnail) return t.thumbnail
    const isDjPista =
      String(t.id || '').startsWith('djsale_') || !!t.trackId || t.channel === 'Pista en venta'
    if (!isDjPista) return ''
    const matches = (track: { id?: string; trackId?: string }) =>
      (track.id && String(track.id) === String(t.id)) ||
      (track.trackId && t.trackId && String(track.trackId) === String(t.trackId))
    const fromSold = djSoldPlaylistsForArt.find((p) => p.tracks?.some(matches))?.coverUrl
    if (fromSold) return fromSold
    const fromShared = djSharedPlaylistsForArt.find((p) => p.tracks?.some(matches))?.coverUrl
    return fromShared || ''
  }, [currentTrack, djSoldPlaylistsForArt, djSharedPlaylistsForArt])

  const handleLogout = async (loginState?: Record<string, string>) => {
    notificationSocket.disconnect()
    stopAndClose()
    clearLibrarySession()
    clearLocalUserData()
    try {
      localStorage.removeItem('xtreme-auth')
      localStorage.removeItem('xtreme-local-storage')
      localStorage.removeItem('xtreme-recent')
      localStorage.removeItem('xtreme-offline-track-keys')
      localStorage.removeItem('xtreme-menu')
    } catch {
      // ignore storage cleanup errors
    }
    await logout().catch(() => null)
    navigate('/login', loginState ? { state: loginState } : undefined)
  }

  const completeExpiredSessionLogout = async () => {
    if (sessionExpiredLogoutRef.current) return
    sessionExpiredLogoutRef.current = true
    setSessionExpiredOpen(false)
    await handleLogout()
  }

  const handleClosePlayer = () => {
    stopAndClose()
  }

  const shouldIgnorePlayerSwipe = (target: EventTarget | null) => {
    if (!(target instanceof HTMLElement)) return false
    return !!target.closest('button, input, textarea, [data-player-swipe-ignore="true"]')
  }

  const handlePlayerTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (event.touches.length !== 1) return
    if (playerSwipeCloseTimerRef.current) {
      window.clearTimeout(playerSwipeCloseTimerRef.current)
      playerSwipeCloseTimerRef.current = null
    }
    setPlayerSwipeClosing(false)
    if (shouldIgnorePlayerSwipe(event.target)) {
      playerSwipeStartRef.current = null
      setPlayerSwipeDragging(false)
      return
    }
    const touch = event.touches[0]
    playerSwipeStartRef.current = { x: touch.clientX, y: touch.clientY, at: Date.now() }
    setPlayerSwipeDragging(true)
  }

  const handlePlayerTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
    const start = playerSwipeStartRef.current
    if (!start || !isExpanded || event.touches.length !== 1) return
    if (shouldIgnorePlayerSwipe(event.target)) return
    const touch = event.touches[0]
    const deltaY = touch.clientY - start.y
    const deltaX = Math.abs(touch.clientX - start.x)
    if (deltaY <= 0 || deltaX > 130) {
      if (playerSwipeOffsetY !== 0) setPlayerSwipeOffsetY(0)
      return
    }
    // Sin preventDefault: React registra `touchmove` como PASSIVE, así que llamarlo
    // acá no hacía nada salvo ensuciar la consola con "Unable to preventDefault inside
    // passive event listener". El gesto se acota con `touch-action: none` en el
    // contenedor, que es la vía que sí funciona (y no bloquea el hilo de scroll).
    const maxTravel = typeof window !== 'undefined'
      ? Math.round(window.innerHeight * 0.92)
      : 760
    setPlayerSwipeOffsetY(Math.min(deltaY, maxTravel))
  }

  const handlePlayerTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    const start = playerSwipeStartRef.current
    playerSwipeStartRef.current = null
    setPlayerSwipeDragging(false)
    if (!start || event.changedTouches.length !== 1) return
    if (!isExpanded) return
    const touch = event.changedTouches[0]
    const deltaY = touch.clientY - start.y
    const deltaX = Math.abs(touch.clientX - start.x)
    const elapsed = Date.now() - start.at

    const SWIPE_MIN_DELTA_Y = 88
    const SWIPE_MAX_DELTA_X = 120
    const SWIPE_MAX_DURATION_MS = 900

    if (deltaY >= SWIPE_MIN_DELTA_Y && deltaX <= SWIPE_MAX_DELTA_X && elapsed <= SWIPE_MAX_DURATION_MS) {
      const closeTarget = typeof window !== 'undefined'
        ? Math.round(window.innerHeight * 0.96)
        : 820
      setPlayerSwipeClosing(true)
      setPlayerSwipeOffsetY(Math.max(deltaY, closeTarget))
      playerSwipeCloseTimerRef.current = window.setTimeout(() => {
        setExpanded(false)
        setPlayerSwipeOffsetY(0)
        setPlayerSwipeClosing(false)
        playerSwipeCloseTimerRef.current = null
      }, 170)
      return
    }
    setPlayerSwipeOffsetY(0)
  }

  useEffect(() => {
    if (isExpanded) return
    if (playerSwipeCloseTimerRef.current) {
      window.clearTimeout(playerSwipeCloseTimerRef.current)
      playerSwipeCloseTimerRef.current = null
    }
    setPlayerSwipeOffsetY(0)
    setPlayerSwipeClosing(false)
    setPlayerSwipeDragging(false)
  }, [isExpanded])

  useEffect(() => {
    return () => {
      if (playerSwipeCloseTimerRef.current) {
        window.clearTimeout(playerSwipeCloseTimerRef.current)
        playerSwipeCloseTimerRef.current = null
      }
    }
  }, [])

  const loadTrackComments = async (trackId: string) => {
    if (!trackId || !isAuthenticated) return
    // Offline: no tiene sentido intentar la red — se muestra directo el último
    // resultado exitoso cacheado localmente para esa canción (si existe).
    if (isOffline) {
      setTrackComments(getCachedTrackComments(trackId))
      return
    }
    setIsCommentsLoading(true)
    try {
      const res = await fetch(getApiUrl(`/library/track-comments/${encodeURIComponent(trackId)}`), {
        headers: useAuthStore.getState().getHeaders(),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok) throw new Error(json?.error || 'No se pudieron cargar los comentarios')
      const comments = Array.isArray(json?.data) ? json.data : []
      setTrackComments(comments)
      cacheTrackComments(trackId, comments)
    } catch (error) {
      console.error('[track-comments] load failed', error)
      setTrackComments(getCachedTrackComments(trackId))
    } finally {
      setIsCommentsLoading(false)
    }
  }

  const submitTrackComment = async () => {
    const trackId = String(currentTrack?.id || '').trim()
    const comment = commentDraft.trim()
    if (!trackId || !comment || isSavingComment) return
    setIsSavingComment(true)
    try {
      const res = await fetch(getApiUrl('/library/track-comments'), {
        method: 'POST',
        headers: useAuthStore.getState().getHeaders(),
        body: JSON.stringify({ trackId, comment }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok) throw new Error(json?.error || 'No se pudo guardar el comentario')
      setCommentDraft('')
      await loadTrackComments(trackId)
      showPlayerToast('Comentario guardado')
    } catch (error: any) {
      showPlayerToast(error?.message || 'No se pudo guardar el comentario')
    } finally {
      setIsSavingComment(false)
    }
  }

  const removeTrackComment = async (commentId: number) => {
    if (!Number.isFinite(commentId) || deletingCommentId) return
    setDeletingCommentId(commentId)
    try {
      const res = await fetch(getApiUrl(`/library/track-comments/${commentId}`), {
        method: 'DELETE',
        headers: useAuthStore.getState().getHeaders(),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok) throw new Error(json?.error || 'No se pudo eliminar')
      setTrackComments((prev) => {
        const next = prev.filter((item) => item.id !== commentId)
        if (next.length === 0) setPlayerCommentsOpen(false)
        return next
      })
      showPlayerToast('Comentario eliminado')
    } catch (error: any) {
      showPlayerToast(error?.message || 'No se pudo eliminar')
    } finally {
      setDeletingCommentId(null)
    }
  }

  const toggleCommentsPanel = async () => {
    const trackId = String(currentTrack?.id || '').trim()
    if (!trackId) return
    const nextOpen = !playerCommentsOpen
    setPlayerCommentsOpen(nextOpen)
    if (nextOpen) {
      await loadTrackComments(trackId)
    }
  }

  useEffect(() => {
    if (!isExpanded) {
      setPlayerCommentsOpen(false)
      setCommentDraft('')
      return
    }
    const trackId = String(currentTrack?.id || '').trim()
    if (!trackId) {
      setTrackComments([])
      setCommentDraft('')
      setPlayerCommentsOpen(false)
      return
    }
    void loadTrackComments(trackId)
  }, [isExpanded, currentTrack?.id, isAuthenticated])

  const unreadCount = notifications.filter(n => !n.isRead).length
  const pendingNotifications = notifications.filter(n => !n.isRead)
  const setNotificationActionBusy = (notificationId: string, busy: boolean) => {
    if (!notificationId) return
    setNotificationActionIds((prev) => {
      if (busy) return { ...prev, [notificationId]: true }
      const next = { ...prev }
      delete next[notificationId]
      return next
    })
  }

  const handleShareResponse = async (notification: any, action: 'accept' | 'reject') => {
    const shareId = notification?.payload?.shareId
    const notificationId = String(notification?.id || '')
    if (!shareId) return
    setNotificationActionBusy(notificationId, true)

    void (async () => {
      try {
        // La notificacion se descarta SOLO si el backend confirmo: si falla, sigue
        // visible y se puede reintentar Aceptar.
        await respondShare(shareId, action)
        if (action === 'accept') {
          await fetchSharedPlaylists()
          const shared = useLibraryStore
            .getState()
            .sharedPlaylists.find((s) => String(s.id) === String(shareId))
          if (shared) {
            void cacheTracksInBackground(shared.tracks, 40)
          }
        }
        dismissNotificationLocal(notificationId)
        setNotifOpen(false)
        showPlayerToast(
          action === 'accept' ? 'Playlist compartida aceptada' : 'Playlist compartida rechazada'
        )
        await markNotificationRead(notificationId)
      } catch {
        showPlayerToast('No se pudo procesar la notificación')
        await fetchNotifications().catch(() => null)
      } finally {
        setNotificationActionBusy(notificationId, false)
      }
    })()
  }

  const openPromotionFromNotification = async (notification: any) => {
    const promotionId = String(notification?.payload?.promotionId || '').trim()
    const notificationId = String(notification?.id || '').trim() || 'promotion-open'
    if (!promotionId) return
    try {
      setPromotionPreviewLoadingId(notificationId)
      const promotion = await getPromotionById(promotionId)
      if (!promotion) throw new Error('No se pudo cargar la promoción')
      dismissNotificationLocal(notificationId)
      void markNotificationRead(notificationId).catch(() => null)
      setNotifOpen(false)

      // Admin/Root, y un DJ dueño (o con dj_master_access): pantalla de gestión
      // (Centro de Promociones — Pendientes/Vendidas/Rechazadas, Liberar/
      // Rechazar), mismo criterio que openPromotion en DjProfile.tsx. El resto
      // (instructor, o DJ comprando la promoción de otro DJ) va al perfil del
      // DJ dueño, directo al detalle de ESA promoción (vista de comprador,
      // con botón Comprar si aplica).
      const isManagementViewer =
        authUser?.role === 'ADMINISTRADOR' ||
        authUser?.role === 'ROOT' ||
        (isDj && (String(promotion.djUser.id) === String(authUser?.id || '') || hasPermission('dj_master_access')))
      if (isManagementViewer) {
        navigate(`/dj/promotions/${promotion.id}`)
      } else {
        navigate(`/dj/${promotion.djUser.id}`, { state: { openPromotionId: promotion.id } })
      }
    } catch (error: any) {
      showPlayerToast(error?.message || 'No se pudo abrir la promoción')
    } finally {
      setPromotionPreviewLoadingId((current) => (current === notificationId ? null : current))
    }
  }

  // Deep-link genérico por openPromotionId en location.state (ej. push
  // notification nativa abriendo la web): mismo destino que el clic "Ver" en
  // notificaciones — perfil del DJ, pantalla de detalle de esa promoción,
  // para todos los roles. DjProfile.tsx es quien realmente abre el detalle;
  // acá solo se redirige una vez por navegación para no hacer un loop.
  useEffect(() => {
    if (!isAuthenticated) return
    const state = (location.state || {}) as { openPromotionId?: string }
    const promotionId = String(state.openPromotionId || '').trim()
    if (!promotionId) return
    if (/^\/dj\/[^/]+$/.test(location.pathname)) return
    const stateKey = `${location.key}:${promotionId}`
    if (handledPromotionStateRef.current === stateKey) return
    handledPromotionStateRef.current = stateKey

    let cancelled = false
      ; (async () => {
        try {
          setPromotionPreviewLoadingId('route-open')
          const promotion = await getPromotionById(promotionId)
          if (!promotion) throw new Error('No se pudo cargar la promoción')
          if (cancelled) return
          const isManagementViewer =
            authUser?.role === 'ADMINISTRADOR' ||
            authUser?.role === 'ROOT' ||
            (isDj && (String(promotion.djUser.id) === String(authUser?.id || '') || hasPermission('dj_master_access')))
          if (isManagementViewer) {
            navigate(`/dj/promotions/${promotion.id}`, { replace: true })
          } else {
            navigate(`/dj/${promotion.djUser.id}`, { state: { openPromotionId: promotion.id }, replace: true })
          }
        } catch (error: any) {
          if (cancelled) return
          showPlayerToast(error?.message || 'No se pudo abrir la promoción')
        } finally {
          if (!cancelled) setPromotionPreviewLoadingId(null)
        }
      })()

    return () => {
      cancelled = true
    }
  }, [isAuthenticated, location.key, location.state, location.pathname, getPromotionById])

  const closePromotionNotification = async (notification: any) => {
    const notificationId = String(notification?.id || '')
    dismissNotificationLocal(notificationId)
    void markNotificationRead(notificationId).catch(() => null)
  }


  // Una playlist compartida solo llega a "Compartidas" si el receptor la ACEPTA.
  // Descartar la notificacion aqui dejaria el share en PENDING y sin forma de
  // aceptarlo nunca: se mantiene viva hasta que se responda con Aceptar/Rechazar.
  // El llamador SIEMPRE sale tras invocarla (maneja la notificación por completo).
  const openSharedPlaylistNotification = (notificationId: string, payload: any) => {
    const alreadyAccepted = useLibraryStore
      .getState()
      .sharedPlaylists.some((s) => String(s.id) === String(payload.shareId))
    if (!alreadyAccepted) return

    dismissNotificationLocal(notificationId)
    void markNotificationRead(notificationId).catch(() => null)
    navigate('/library', { state: { openSharedPlaylistId: String(payload.shareId) } })
    setNotifOpen(false)
  }

  const openDjSoldNotification = (payload: any) => {
    void useLibraryStore.getState().fetchDjSharedPlaylists().catch(() => null)
    navigate('/library', {
      state: {
        openDjSharedId: payload.djSoldShareId ? String(payload.djSoldShareId) : undefined,
        openDjPlaylistId: payload.djSoldPlaylistId ? String(payload.djSoldPlaylistId) : undefined,
      },
    })
    setNotifOpen(false)
  }

  // Solicitud de pago nueva: le llega a admin/root y su razón de ser es ir a validarla,
  // así que abre la cola de revisión (que arranca en el tab Pendientes). NO se pasa
  // ?userId=, porque ese parámetro abre el formulario de registro manual — acá el admin
  // viene a aprobar la solicitud que ya existe, no a crear un pago nuevo.
  const openPaymentRequestNotification = () => {
    if (hasPermission('gen_validate_payment_membership')) {
      navigate('/admin/membership/requests')
    }
    setNotifOpen(false)
  }

  // "Se debe cargar la tasa del día": el tap lleva a Tasas de cambio, donde el banner
  // muestra qué monedas faltan y permite activar la pendiente de un clic.
  const openBillingRateMissingNotification = () => {
    if (hasPermission('gen_billing_rate_list')) {
      navigate('/admin/billing-rates')
    }
    setNotifOpen(false)
  }

  // Puramente informativo (título/mensaje ya explican el resultado) — solo
  // refresca el usuario para traer subscriptionActive/vencimiento
  // actualizados sin esperar al próximo refresh de sesión.
  const openMembershipStatusNotification = async () => {
    await useAuthStore.getState().refreshMe?.().catch(() => null)
    setNotifOpen(false)
  }

  const handleNotificationOpen = async (notification: any) => {
    const notificationId = String(notification?.id || '')
    const payload = notification?.payload || {}

    if (notification?.type === 'PLAYLIST_SHARED' && payload?.shareId) {
      openSharedPlaylistNotification(notificationId, payload)
      return
    }

    dismissNotificationLocal(notificationId)
    void markNotificationRead(notificationId).catch(() => null)

    if (payload?.djSoldShareId || payload?.djSoldPlaylistId) {
      openDjSoldNotification(payload)
      return
    }

    if (payload?.promotionId) {
      await openPromotionFromNotification(notification)
      return
    }

    if (payload?.action === 'membership:payment-request') {
      openPaymentRequestNotification()
      return
    }

    if (payload?.action === 'billing-rate:missing') {
      openBillingRateMissingNotification()
      return
    }

    if (payload?.action === 'membership:approved' || payload?.action === 'membership:rejected') {
      await openMembershipStatusNotification()
      return
    }

    setNotifOpen(false)
  }

  const handleClearNotifications = async () => {
    try {
      setClearingNotifications(true)
      await clearNotifications()
      showPlayerToast('Notificaciones limpiadas')
    } catch {
      showPlayerToast('No se pudieron limpiar las notificaciones')
    } finally {
      setClearingNotifications(false)
    }
  }

  const NAV = buildNavFromMenus(authMenus)
  const fromSection = (location.state as any)?.fromSection
  const activeNavPath = resolveActiveNavPath(fromSection, location.pathname)
  // Alerta "Tu cuenta está por vencer": aparece cuando la membresía está en gracia o ya venció.
  // Solo para usuarios con ciclo de membresía (no ROOT/ADMINISTRADOR, que nunca llegan a
  // 'grace'/'expired').
  const membershipStatus = authUser?.membershipStatus
  const showMembershipDuePrompt = Boolean(
    !isAuthPage &&
    isAuthenticated &&
    !mustChangePassword &&
    authUser &&
    (membershipStatus === 'grace' || membershipStatus === 'expired')
  )

  // La alerta de membresía tiene PRIORIDAD: cuando aplica, se oculta la de MFA para no apilar
  // dos avisos y dejar clara la acción urgente (pagar). La de MFA vuelve en cuanto la membresía
  // esté solvente.
  const showMfaPrompt = Boolean(
    !isAuthPage &&
    isAuthenticated &&
    !mustChangePassword &&
    authUser &&
    authUser.mfaEnabled !== true &&
    !mfaPromptDismissed &&
    !showMembershipDuePrompt
  )

  const handleOpenMfaPrompt = () => {
    setNotifOpen(false)
    void openMfaSettings()
  }
  const handleOpenMembershipPayment = () => {
    setNotifOpen(false)
    navigate('/membership')
  }
  const topPrompts: TopPromptItem[] = [
    // Membresía primero: es la de mayor prioridad. Si el usuario no tiene MFA y además está por
    // vencer, esta se muestra encima.
    ...(showMembershipDuePrompt
      ? [{
        id: 'membership-due',
        title: 'Tu cuenta está por vencer',
        description: membershipStatus === 'expired'
          ? 'Tu membresía venció. Toca aquí para registrar tu pago.'
          : 'Tu membresía está por vencer. Toca aquí para registrar tu pago.',
        icon: 'warning',
        tone: 'warning' as const,
        onClick: handleOpenMembershipPayment,
      }]
      : []),
    ...(showMfaPrompt
      ? [{
        id: 'mfa-security',
        title: 'Protege tu cuenta configura tu MFA',
        description: 'Toca aquí para generar el QR de Google Authenticator.',
        icon: 'shield',
        tone: 'info' as const,
        onClick: handleOpenMfaPrompt,
        onDismiss: dismissMfaPrompt,
      }]
      : []),
  ]

  if (!hasHydrated) {
    return (
      <div className="h-[100dvh] theme-app-bg flex items-center justify-center">
        <div className="flex items-center gap-3">
          <div className="w-6 h-6 border-2 border-xtreme-green border-t-transparent rounded-full animate-spin" />
          <span className="text-sm theme-text-secondary">Cargando sesión...</span>
        </div>
      </div>
    )
  }

  // Envuelve una ruta protegida: si el usuario debe cambiar la contraseña se le
  // manda a /change-password; si no tiene permiso, a `fallback`; si todo ok,
  // renderiza `element`. Evita ternarios anidados repetidos en cada <Route>.
  const guard = (allowed: boolean, element: React.ReactNode, fallback = '/') => {
    if (mustChangePassword) return <Navigate to="/change-password" replace />
    if (!allowed) return <Navigate to={fallback} replace />
    return element
  }

  // Mismo motivo que guard: evita repetir el ternario isAuthenticated ? ... en
  // cada ruta pública (login/terms/forgot-password).
  const publicOnly = (redirectTo: string, element: React.ReactNode) =>
    isAuthenticated ? <Navigate to={redirectTo} replace /> : element

  // Destino cuando un usuario sin acceso a Home entra a "/": la primera vista
  // que sí tenga permitida.
  const homeFallbackPath = resolveHomeFallbackPath(canViewSearch, canViewLibrary)

  // Adónde mandar a un usuario ya autenticado que abre /login o /forgot-password.
  const authedHomePath = mustChangePassword ? '/change-password' : '/'

  // Cada bloque grande del JSX de retorno vive en su propio const con nombre.
  // Mismos closures del componente (estado, handlers) — Sonar puntúa la
  // complejidad cognitiva de cada función por separado, así que sacar el JSX
  // de acá reduce la del componente sin cambiar nada en runtime (mismo
  // criterio aplicado en el resto de la limpieza de Sonar).
  const renderHeader = () => (
    <header className="fixed top-0 left-0 right-0 z-40 px-4 py-3 flex items-center justify-between liquid-glass border-b border-white/5">
      <div className="flex items-center space-x-2">
        {/* El logo es blanco: sobre los temas claros (light / pink-soft, ambos
                con fondo casi blanco) se perdía. En esos se usa la variante
                pintada con el gradiente azul marino → verde de la marca. */}
        <img src={isLightTheme ? '/logo-gradient.png' : '/logo-transparent.png'} alt="XTM" className="w-9 h-9 object-contain" />
      </div>
      {isOffline && (
        <div className="absolute left-1/2 -translate-x-1/2 text-[12px] font-semibold text-orange-400 pointer-events-none">
          ✈️ Modo offline
        </div>
      )}
      <div className="flex items-center space-x-3 text-xl relative">
        {canViewPeople && (
          <button
            disabled={downloadBusy}
            className={`theme-text-secondary hover:text-white transition-all duration-200 ease-out active:scale-95 ${downloadBusy ? 'opacity-50 pointer-events-none' : ''}`}
            onClick={() => navigate('/people')}
            title="Seguir usuarios"
          >
            <Icon name="group" />
          </button>
        )}
        <button
          ref={notifButtonRef}
          disabled={downloadBusy}
          className={`text-xtreme-green animate-pulse transition-transform duration-200 ease-out active:scale-95 ${downloadBusy ? 'opacity-50 pointer-events-none' : ''}`}
          onClick={() => setNotifOpen(v => !v)}
        >
          <div className="relative">
            <Icon name="notifications_active" />
            {unreadCount > 0 && (
              <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-[10px] text-white font-bold flex items-center justify-center">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            )}
          </div>
        </button>
      </div>
    </header>
  )

  const renderMiniPlayer = () => (
    <div
      className="fixed left-0 right-0 z-[50] px-3 fade-in-up"
      style={{ bottom: 'calc(max(env(safe-area-inset-bottom), 8px) + 75px)' }}
      onClick={() => setExpanded(true)}>
      <div className="rounded-2xl flex items-center p-2.5 relative overflow-hidden player-surface">
        {isRenderedClipTrack ? (
          <div className="w-10 h-10 rounded-lg flex-shrink-0 theme-soft border border-white/10 flex items-center justify-center">
            <Icon name="content_cut" className="text-xtreme-green text-[20px]" />
          </div>
        ) : (
          <img src={currentTrack.thumbnail} alt={currentTrack.title}
            className="w-10 h-10 rounded-lg flex-shrink-0 object-cover" />
        )}
        <div className="flex-1 min-w-0 ml-3">
          <p className="text-[13px] font-bold text-white truncate">{currentTrack.title}</p>
          <p className="text-[11px] text-gray-400 truncate">{isRenderedClipTrack ? renderedClipDurationLabel : currentTrack.channel}</p>
        </div>
        <div className="flex items-center space-x-2.5 pr-1" onClick={e => e.stopPropagation()}>
          <button
            onClick={(e) => {
              e.stopPropagation()
              togglePlay()
            }}
            className="w-10 h-10 rounded-full player-control flex items-center justify-center transition-transform active:scale-95"
            aria-label={isPlaying ? 'Pausar reproducción' : 'Reanudar reproducción'}
          >
            <Icon name={isPlaying ? 'pause' : 'play_arrow'} className="text-[24px]" />
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation()
              handleClosePlayer()
            }}
            className="w-8 h-8 rounded-full player-control text-gray-300 hover:text-white flex items-center justify-center transition-colors"
            title="Cerrar reproductor"
            aria-label="Cerrar reproductor"
          >
            <Icon name="close" className="text-[18px]" />
          </button>
        </div>
        {isBuffering && (
          <div className="absolute top-0 left-0 right-0 h-[2px] overflow-hidden">
            <div className="h-full w-1/3 bg-xtreme-blue/90 animate-[loadingSlide_1s_ease-in-out_infinite]" />
          </div>
        )}
        <div className="absolute bottom-0 left-0 right-0 h-[3px] theme-soft">
          <div className="h-full bg-gradient-to-r from-xtreme-green to-xtreme-blue transition-all duration-100" style={{ width: `${pct}%` }} />
        </div>
      </div>
    </div>
  )

  // Extraído de renderFullScreenPlayer para acotar su complejidad; el JSX es
  // idéntico al original (mismo criterio del resto de la limpieza de Sonar).
  const renderCommentsPanel = () => (
    <div className="mt-4 rounded-2xl player-surface p-3">
      <p className="text-xs font-bold uppercase tracking-wider text-gray-300 mb-2">Comentarios privados</p>
      <textarea
        value={commentDraft}
        onChange={(e) => setCommentDraft(e.target.value)}
        maxLength={1000}
        placeholder="Escribe una nota sobre esta canción..."
        className="w-full min-h-[74px] max-h-[120px] resize-y rounded-xl bg-black/25 border border-white/10 px-3 py-2 text-sm text-white placeholder:text-gray-400 outline-none focus:border-xtreme-blue"
      />
      <div className="mt-2 flex items-center justify-between">
        <span className="text-[11px] text-gray-400">{commentDraft.length}/1000</span>
        <button
          onClick={submitTrackComment}
          disabled={!commentDraft.trim() || isSavingComment}
          className="btn-base btn-primary px-3 py-1.5 rounded-lg text-xs font-bold disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isSavingComment ? 'Guardando...' : 'Guardar comentario'}
        </button>
      </div>
      <div className="mt-3 max-h-[150px] overflow-y-auto no-scrollbar space-y-2 pr-1">
        {isCommentsLoading && <p className="text-xs text-gray-400">Cargando comentarios...</p>}
        {!isCommentsLoading && trackComments.length === 0 && (
          <p className="text-xs text-gray-400">No tienes comentarios en esta canción.</p>
        )}
        {sortedTrackComments.map((item) => (
          <div
            key={item.id}
            className={`rounded-xl bg-black/20 p-2.5 transition-all duration-1000 ${isCommentTimeActive(item.comment, progress) &&
              extractTimeRefsFromComment(item.comment).some((sec) => currentTrackDurationSec > 0 && sec <= currentTrackDurationSec)
              ? 'border border-emerald-400/70 shadow-[0_0_14px_rgba(16,185,129,0.24)]'
              : 'border border-white/10'
              }`}
          >
            <p className="text-sm text-white whitespace-pre-wrap break-words">{item.comment}</p>
            <div className="mt-2 flex items-center justify-between">
              <span className="text-[10px] text-gray-400">
                {new Date(item.createdAt).toLocaleString()}
              </span>
              <button
                onClick={() => removeTrackComment(item.id)}
                disabled={deletingCommentId === item.id}
                className="text-[11px] text-red-300 hover:text-red-200 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {deletingCommentId === item.id ? 'Eliminando...' : 'Eliminar'}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )

  // Extraídos de renderFullScreenPlayer para acotar su complejidad; el JSX es
  // idéntico al original (mismo criterio del resto de la limpieza de Sonar).
  const renderPlayerArtworkBackground = () => (
    playerArtwork ? (
      <>
        <img src={playerArtwork} alt="" className="w-full h-full object-cover blur-3xl scale-110 opacity-35" />
        <div className="absolute inset-0 player-overlay" />
      </>
    ) : (
      <div className="absolute inset-0 player-overlay" />
    )
  )

  const renderPlayerArtwork = () => (
    isRenderedClipTrack ? (
      <div className="w-full h-full flex items-center justify-center theme-soft">
        <Icon name="content_cut" className="text-xtreme-green opacity-90" style={{ fontSize: 120 }} />
      </div>
    ) : playerArtwork ? (
      <img src={playerArtwork} alt={currentTrack.title} className="w-full h-full object-cover" />
    ) : (
      <Icon name="library_music" className="text-xtreme-green opacity-80" style={{ fontSize: 120 }} />
    )
  )

  const renderFullScreenPlayer = () => (
    <div
      className="fixed inset-0 z-[56] flex flex-col text-white overflow-hidden"
      onTouchStart={handlePlayerTouchStart}
      onTouchMove={handlePlayerTouchMove}
      onTouchEnd={handlePlayerTouchEnd}
      style={{
        height: '100dvh',
        // Reemplaza al preventDefault() que no podía funcionar en un listener
        // passive: le dice al navegador que acá el gesto lo manejamos nosotros,
        // así el arrastre no compite con el scroll ni con el pull-to-refresh.
        touchAction: 'none',
        transform: `translateY(${playerSwipeOffsetY}px)`,
        transition: playerSwipeDragging
          ? 'none'
          : (playerSwipeClosing
            ? 'transform 170ms cubic-bezier(0.22, 1, 0.36, 1)'
            : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)'),
        willChange: 'transform',
      }}>
      <div className="absolute inset-0">
        {renderPlayerArtworkBackground()}
      </div>
      {/* Bigger tap target to close player (top-left, above thumbnail area) */}
      <button
        aria-label="Cerrar reproductor"
        onClick={() => setExpanded(false)}
        className="absolute top-0 left-0 z-[2] w-[58%] h-[180px] bg-transparent"
      />
      <div className="relative z-[4] flex justify-between items-center px-4 py-3">
        <button
          onClick={() => setExpanded(false)}
          className="w-11 h-11 rounded-full player-control text-2xl flex items-center justify-center transition-all active:scale-95"
        >
          <Icon name="keyboard_arrow_down" />
        </button>
        <div className="text-center">
          <p className="text-[10px] uppercase tracking-widest text-gray-400 font-bold">{isRenderedClipTrack ? 'Recorte renderizado' : 'Reproduciendo de'}</p>
          <p className="text-xs font-bold text-white truncate max-w-[200px]">{isRenderedClipTrack ? renderedClipDurationLabel : currentTrack.channel}</p>
        </div>
        <button
          className="w-11 h-11 rounded-full player-control text-2xl flex items-center justify-center transition-all active:scale-95"
          onClick={(e) => {
            e.stopPropagation()
            setPlayerMenuOpen(true)
          }}
        >
          <Icon name="more_vert" />
        </button>
      </div>

      <div className="relative z-[5] flex-1 flex items-center justify-center px-8 min-h-0 max-h-[59vh]">
        <div
          className="w-full max-w-[340px] aspect-square player-surface-strong rounded-[30px] flex items-center justify-center overflow-hidden"
          style={{
            animation: isPlaying ? 'xtmArtFloat 5.5s ease-in-out infinite' : 'none',
            willChange: 'transform',
          }}
        >
          {renderPlayerArtwork()}
        </div>
      </div>

      <div className="relative z-[6] px-6 pb-16">
        <div className="flex items-end justify-between mb-5">
          <div className="min-w-0 flex-1 pr-4">
            <h2 className="text-2xl font-bold text-white truncate">{currentTrack.title}</h2>
            <p className="text-gray-400 text-base truncate">{isRenderedClipTrack ? renderedClipDurationLabel : currentTrack.channel}</p>
          </div>
          {!isRenderedClipTrack && (
            <div className="flex items-center gap-2 mb-1">
              <button
                onClick={toggleCommentsPanel}
                className={`text-3xl transition-colors ${playerCommentsOpen ? 'text-xtreme-blue' : 'text-gray-500'}`}
                title="Comentarios privados"
                aria-label="Comentarios privados"
              >
                <Icon name="sticky_note_2" />
              </button>
              <button
                onClick={() => { toggleLike(currentTrack) }}
                className={`text-3xl transition-colors ${isLiked(currentTrack.id) ? 'text-xtreme-green' : 'text-gray-500'}`}
                title="Me gusta"
                aria-label="Me gusta"
              >
                <Icon name={isLiked(currentTrack.id) ? 'favorite' : 'favorite_border'} />
              </button>
            </div>
          )}
        </div>

        <div className="mb-4 rounded-2xl player-surface px-3 py-3">
          <input type="range" min={0} max={duration || 1} step={1} value={progress}
            onChange={e => seek(Number(e.target.value))}
            className="w-full h-1 rounded-full player-range cursor-pointer"
            style={{ appearance: 'none', background: `linear-gradient(to right, var(--accent) ${pct}%, var(--bg-soft) ${pct}%)` }}
          />
          <div className="flex justify-between text-[11px] text-gray-400 font-mono mt-1">
            <span>{formatTime(progress)}</span>
            <span>{formatTime(duration)}</span>
          </div>
        </div>

        <div className="flex items-center justify-center gap-4">
          {!hideTrackNav && (
            <button onClick={prev} className="w-12 h-12 rounded-full player-control text-4xl active:opacity-50 transition-opacity flex items-center justify-center"><Icon name="skip_previous" /></button>
          )}
          <button onClick={togglePlay}
            className="w-16 h-16 rounded-full flex items-center justify-center shadow-[0_0_30px_rgba(0,0,232,0.4),inset_0_1px_0_rgba(255,255,255,0.25)] hover:scale-105 active:scale-95 transition-transform bg-gradient-to-br from-xtreme-blue to-[#3d3dff]">
            <Icon
              name={isBuffering ? 'autorenew' : (isPlaying ? 'pause' : 'play_arrow')}
              className={`text-white ${isBuffering ? 'text-3xl animate-spin' : 'text-4xl'}`}
            />
          </button>
          {!hideTrackNav && (
            <button onClick={next} className="w-12 h-12 rounded-full player-control text-4xl active:opacity-50 transition-opacity flex items-center justify-center"><Icon name="skip_next" /></button>
          )}
        </div>
        <div className="mt-3 h-[2px] w-full rounded-full overflow-hidden bg-transparent">
          {isBuffering && (
            <>
              <div className="absolute" />
              <div className="h-full w-full bg-white/15">
                <div className="h-full w-1/4 bg-xtreme-green animate-[loadingSlide_1s_ease-in-out_infinite]" />
              </div>
            </>
          )}
        </div>
        {isBuffering && (
          <p className="mt-0 mb-2 text-center text-xs text-gray-300">Cargando audio...</p>
        )}

        {!isRenderedClipTrack && playerCommentsOpen && renderCommentsPanel()}
      </div>
    </div>
  )

  const renderPlayerMenu = () => (
    <div className="fixed inset-0 z-[95] flex flex-col justify-end">
      <Backdrop className="absolute inset-0 bg-black/60" onClose={() => setPlayerMenuOpen(false)} />
      <div className="relative liquid-glass-strong rounded-t-2xl text-white py-3 pb-[calc(max(env(safe-area-inset-bottom),12px)+76px)]">
        {([
          ...(canEditPlaylist ? [{ icon: 'playlist_add', label: 'Agregar a Playlist', action: () => { setPlayerMenuOpen(false); setTimeout(() => setPlayerPlaylistOpen(true), 50) } }] : []),
          { icon: 'queue_music', label: 'Agregar a cola', action: () => { usePlayerStore.setState(s => ({ queue: [...s.queue, { ...currentTrack }] })); setPlayerMenuOpen(false); showPlayerToast('Añadida a la cola') } },
          ...(canLikeTrack ? [{ icon: isLiked(currentTrack.id) ? 'favorite' : 'favorite_border', label: isLiked(currentTrack.id) ? 'Quitar de Me Gusta' : 'Guardar en Me Gusta', action: () => { toggleLike(currentTrack); setPlayerMenuOpen(false) } }] : []),
        ] as { icon: string; label: string; action: () => void }[]).map(item => (
          <button key={item.label} onClick={item.action}
            className="w-full flex items-center space-x-4 px-6 py-3.5 hover:bg-white/5 transition-colors">
            <Icon name={item.icon} className="text-xl text-gray-300" />
            <span className="font-semibold">{item.label}</span>
          </button>
        ))}
      </div>
    </div>
  )

  const renderPlayerPlaylistDialog = () => (
    <div className="fixed inset-0 z-[95] flex flex-col justify-end">
      <Backdrop className="absolute inset-0 bg-black/60" onClose={() => setPlayerPlaylistOpen(false)} />
      <div className="relative liquid-glass-strong rounded-t-2xl text-white p-5 pb-[calc(max(env(safe-area-inset-bottom),12px)+76px)] max-h-[70vh] overflow-y-auto no-scrollbar">
        <h3 className="font-bold text-lg mb-4">Agregar a Playlist</h3>
        <div className="flex items-center space-x-2 mb-4">
          <input value={playerNewPL} onChange={e => setPlayerNewPL(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && playerNewPL.trim()) { createPlaylist(playerNewPL.trim(), currentTrack); setPlayerNewPL(''); setPlayerPlaylistOpen(false); showPlayerToast('Playlist creada ✓') } }}
            placeholder="Nueva playlist..."
            className="flex-1 bg-[#222] rounded-lg px-4 py-2.5 text-sm text-white outline-none border border-gray-700 focus:border-xtreme-green" />
          <button onClick={() => { if (playerNewPL.trim()) { createPlaylist(playerNewPL.trim(), currentTrack); setPlayerNewPL(''); setPlayerPlaylistOpen(false); showPlayerToast('Playlist creada ✓') } }}
            className="btn-base btn-primary p-2.5 rounded-lg font-bold"><Icon name="add" /></button>
        </div>
        <div className="space-y-1">
          {playlists.map(pl => (
            <button key={pl.id} onClick={() => { addToPlaylist(pl.id, currentTrack); setPlayerPlaylistOpen(false); showPlayerToast('Agregada ✓') }}
              className="w-full flex items-center space-x-3 p-2.5 rounded-xl hover:bg-[#1f1f1f] transition-colors">
              <div className="w-10 h-10 bg-[#282828] rounded flex items-center justify-center flex-shrink-0">
                <Icon name="queue_music" className="text-xtreme-blue text-lg" />
              </div>
              <div className="text-left">
                <p className="font-semibold text-sm">{pl.name}</p>
                <p className="text-xs text-gray-500">{pl.tracks.length} canciones</p>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  )

  const renderNotifPanel = () => (
    <div ref={notifPanelRef} className="fixed top-[56px] right-2 left-2 sm:left-auto sm:w-[390px] theme-dropdown-layer liquid-glass-strong rounded-2xl shadow-2xl overflow-hidden">
      <div className="px-4 py-3 border-b border-gray-800 flex items-center justify-between">
        <p className="font-bold">Notificaciones</p>
        <div className="flex items-center gap-2">
          {pendingNotifications.length > 0 && (
            <button
              className="px-2.5 py-1 rounded-md bg-[#2a2a2f] text-gray-200 text-xs font-bold disabled:opacity-60"
              onClick={() => void handleClearNotifications()}
              disabled={clearingNotifications}
            >
              {clearingNotifications ? 'Limpiando...' : 'Limpiar'}
            </button>
          )}
          <button className="text-gray-400 hover:text-white" onClick={() => setNotifOpen(false)}>
            <Icon name="close" />
          </button>
        </div>
      </div>
      <div className="max-h-[55vh] overflow-y-auto no-scrollbar">
        {pendingNotifications.length === 0 ? (
          <p className="text-sm text-gray-400 p-4">No tienes notificaciones nuevas.</p>
        ) : (
          pendingNotifications.map((n) => (
            <div
              key={n.id}
              className="p-4 border-b border-gray-900 theme-pressable cursor-pointer"
              onClick={() => void handleNotificationOpen(n)}
            >
              <p className="text-sm font-bold text-white">{n.title}</p>
              <p className="text-xs text-gray-400 mt-1">{n.message}</p>
              {/* Responder una invitacion que YA recibiste no depende de
                      gen_playlist_share (ese permiso es para compartir): sin esto, un
                      rol sin ese permiso veia la notificacion pero no podia aceptarla
                      nunca, y la playlist jamas llegaba a Compartidas. */}
              {n.type === 'PLAYLIST_SHARED' && n.payload?.shareId && (
                <div className="flex items-center gap-2 mt-3">
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      void handleShareResponse(n, 'accept')
                    }}
                    className="btn-base btn-primary px-3 py-1.5 rounded-lg text-xs font-bold disabled:opacity-60"
                    disabled={!!notificationActionIds[String(n.id)]}
                  >
                    Aceptar
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      void handleShareResponse(n, 'reject')
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#2a2a2f] text-gray-200 text-xs font-bold disabled:opacity-60"
                    disabled={!!notificationActionIds[String(n.id)]}
                  >
                    Rechazar
                  </button>
                </div>
              )}
              {n.payload?.promotionId && (
                <div className="flex items-center gap-2 mt-3">
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      void openPromotionFromNotification(n)
                    }}
                    className="btn-base btn-primary px-3 py-1.5 rounded-lg text-xs font-bold"
                  >
                    {promotionPreviewLoadingId === String(n.id) ? 'Cargando...' : 'Ver'}
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      void closePromotionNotification(n)
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#2a2a2f] text-gray-200 text-xs font-bold"
                  >
                    Cerrar
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  )

  // El panel de Ajustes tenía 4 vistas mutuamente excluyentes metidas en un
  // solo ternario anidado — cada una en su propio const para que Sonar la
  // puntúe aparte (mismo criterio del resto de la limpieza de Sonar).
  const renderSettingsMain = () => (
    <div className="space-y-5 pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
        <button
          onClick={() => closeSettingsPanel()}
          className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0"
          aria-label="Cerrar"
        >
          <Icon name="arrow_back" />
        </button>
        <h1 className="text-lg font-bold truncate flex-1">Perfil</h1>
      </div>

      <div className="px-4 flex items-center gap-4">
        <button
          onClick={() => canEditProfile && avatarFileInputRef.current?.click()}
          disabled={uploadingAvatar || !canEditProfile}
          className="relative w-20 h-20 shrink-0"
          aria-label="Cambiar avatar"
        >
          <Avatar
            src={resolveAvatarUrl(authUser?.avatarUrl)}
            label={authUser?.username || `${authUser?.name || ''} ${authUser?.lastName || ''}`.trim() || '?'}
            size={80}
            uploading={uploadingAvatar}
          />
          {!uploadingAvatar && canEditProfile && (
            <span className="absolute bottom-0 right-0 w-7 h-7 rounded-full bg-xtreme-green text-black flex items-center justify-center border-2 border-black/40">
              <Icon name="photo_camera" className="text-[14px]" />
            </span>
          )}
        </button>
        <input
          ref={avatarFileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => void handleAvatarPick(e.target.files?.[0] || null)}
        />
        <div className="min-w-0">
          <p className="text-xl font-black truncate">
            {authUser?.name} {authUser?.lastName}
          </p>
          {authUser?.username && <p className="text-sm text-gray-400 truncate">@{authUser.username}</p>}
        </div>
      </div>

      <div className="px-3 space-y-5">
        {([
          {
            title: 'Cuenta',
            items: [
              { key: 'profile', visible: true, icon: 'person', label: 'Editar perfil', onClick: () => openProfileEditor() },
              { key: 'theme', visible: canChangeTheme, icon: 'palette', label: 'Cambiar tema', onClick: () => openSettingsView('themes') },
              { key: 'mfa', visible: hasPermission('user_mfa'), icon: 'shield', label: 'Seguridad MFA', onClick: () => void openMfaSettings() },
              { key: 'sessions', visible: hasPermission('user_manage_sessions'), icon: 'devices', label: 'Sesiones activas', onClick: () => void openSessionsSettings() },
            ],
          },
          {
            title: 'XTM',
            items: [
              { key: 'library', visible: canCustomLibrary, icon: 'label', label: 'Biblioteca Personalizada', onClick: () => navigate('/library/categories') },
              { key: 'membership', visible: !isRoot && hasPermission('user_membership'), icon: 'workspace_premium', label: 'Membresía', onClick: () => navigate('/membership') },
              // "Promociones DJ" es el Centro de Promociones (gestión: editar,
              // liberar/rechazar) — un INSTRUCTOR nunca gestiona promociones,
              // solo las compra desde el perfil del DJ, así que no debe verlo
              // acá aunque dj_promotion_view (permiso también usado para ver
              // carpetas públicas) esté activo en su rol.
              { key: 'dj-promotions', visible: authUser?.role !== 'INSTRUCTOR' && hasPermission('dj_promotion_view'), icon: 'campaign', label: 'Promociones DJ', onClick: () => navigate('/dj/promotions') },
            ],
          },
          {
            title: 'Promociones',
            items: [
              { key: 'promotion-types', visible: hasPermission('gen_promotion_type_list'), icon: 'sell', label: 'Tipo de Promoción', onClick: () => navigate('/admin/promotion-types') },
              { key: 'promotion-price-configs', visible: hasPermission('gen_promotion_type_list'), icon: 'price_change', label: 'Configuración Precio Promoción', onClick: () => navigate('/admin/promotion-price-configs') },
            ],
          },
          {
            title: 'Reportes',
            items: [
              { key: 'reports', visible: hasPermission('gen_reports'), icon: 'summarize', label: 'Reportes', onClick: () => navigate('/admin/reports') },
            ],
          },
          {
            // Temporal, para diagnosticar los cortes de audio en la clase. Como
            // PWA instalada no hay barra de direcciones, así que la pantalla
            // tiene que ser alcanzable desde el menú.
            title: 'Diagnóstico',
            items: [
              // Visible para admins, y para CUALQUIER rol en el dispositivo donde
              // el diagnóstico esté activado. El corte de audio se reproduce con
              // el perfil instructor y con el teléfono bloqueado: sin esto, quien
              // hace la prueba no tiene forma de abrir el log (en la PWA no hay
              // barra de direcciones). Apagado por defecto, así que un instructor
              // normal nunca lo ve.
              { key: 'player-diagnostics', visible: authUser?.role === 'ROOT' || authUser?.role === 'ADMINISTRADOR' || isPlayerDiagEnabled(), icon: 'monitor_heart', label: 'Diagnóstico del player', onClick: () => navigate('/debug/player') },
            ],
          },
          {
            title: 'Administración',
            items: [
              { key: 'users', visible: hasPermission('gen_users_list'), icon: 'groups', label: 'Usuarios', onClick: () => navigate('/admin/users') },
              { key: 'online-users', visible: hasPermission('gen_users_sessions'), icon: 'wifi_tethering', label: 'Usuarios conectados', onClick: () => navigate('/admin/online-users') },
              { key: 'permissions', visible: hasPermission('gen_permissions_admin'), icon: 'key', label: 'Permisos', onClick: () => navigate('/admin/permissions') },
              { key: 'membership-requests', visible: hasPermission('gen_validate_payment_membership'), icon: 'fact_check', label: 'Revisión de membresía', onClick: () => navigate('/admin/membership/requests') },
              { key: 'membership-config', visible: hasPermission('gen_validate_payment_membership'), icon: 'workspace_premium', label: 'Configuración de membresía', onClick: () => navigate('/admin/membership/config') },
              { key: 'membership-payment-types', visible: hasPermission('gen_validate_payment_membership'), icon: 'payment', label: 'Tipos de pago (membresía)', onClick: () => navigate('/admin/membership/payment-types') },
              { key: 'setting-xb-music', visible: hasPermission('gen_validate_payment_membership'), icon: 'settings', label: 'Configuración general', onClick: () => navigate('/admin/settings/general') },
              { key: 'billing-rates', visible: hasPermission('gen_billing_rate_list'), icon: 'currency_exchange', label: 'Tasas de cambio', onClick: () => navigate('/admin/billing-rates') },
              { key: 'billing-rate-sync', visible: hasPermission('gen_billing_rate_automatic'), icon: 'update', label: 'Configuración Tasa Automática', onClick: () => navigate('/admin/billing-rate-sync') },
              { key: 'bank-accounts', visible: hasPermission('gen_bank_account_list'), icon: 'account_balance', label: 'Cuentas bancarias', onClick: () => navigate('/admin/bank-accounts') },
              { key: 'currencies', visible: hasPermission('gen_currency_list'), icon: 'payments', label: 'Monedas', onClick: () => navigate('/admin/currencies') },
              { key: 'banks', visible: hasPermission('gen_bank_list'), icon: 'account_balance_wallet', label: 'Bancos', onClick: () => navigate('/admin/banks') },
              { key: 'app-versions', visible: hasPermission('gen_app_versions_view'), icon: 'new_releases', label: 'Versiones App', onClick: () => navigate('/admin/app-versions') },
            ],
          },
        ] as { title: string; items: { key: string; visible: boolean; icon: string; label: string; onClick: () => void }[] }[]).map((section) => {
          const visibleItems = section.items.filter((item) => item.visible)
          if (visibleItems.length === 0) return null
          return (
            <div key={section.title}>
              <h3 className="text-xs font-bold uppercase tracking-wider theme-text-secondary mb-2 px-1">{section.title}</h3>
              <div className="theme-surface border border-white/10 rounded-2xl divide-y divide-white/10 overflow-hidden">
                {visibleItems.map((item) => (
                  <button
                    key={item.key}
                    onClick={item.onClick}
                    className="w-full flex items-center gap-3 px-4 py-3 text-left transition-colors duration-150 ease-out active:scale-[0.99] hover:bg-white/5"
                  >
                    <span className="w-9 h-9 rounded-xl theme-soft flex items-center justify-center shrink-0">
                      <Icon name={item.icon} className="text-lg theme-text-secondary" />
                    </span>
                    <span className="flex-1 text-sm font-semibold">{item.label}</span>
                    <Icon name="chevron_right" className="text-lg theme-text-secondary shrink-0" />
                  </button>
                ))}
              </div>
            </div>
          )
        })}
        <button
          onClick={() => {
            closeSettingsPanel()
            handleLogout()
          }}
          className="w-full flex items-center gap-3 px-4 py-3 rounded-2xl theme-surface border border-red-400/20 transition-all duration-200 ease-out active:scale-[0.985] hover:bg-white/5 text-red-300"
        >
          <span className="w-9 h-9 rounded-xl bg-red-500/10 flex items-center justify-center shrink-0">
            <Icon name="logout" className="text-lg text-red-300" />
          </span>
          <span className="flex-1 text-sm font-semibold text-left">Cerrar sesión</span>
        </button>
      </div>
    </div>
  )

  const renderSettingsThemes = () => (
    <div className="space-y-2 p-3 pb-28">
      <button
        onClick={() => navigate(-1)}
        className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
      >
        <Icon name="arrow_back" className="text-base" />
        Atrás
      </button>
      {THEMES.map((t) => {
        const preview = THEME_PREVIEW[t.id]
        const isSelected = theme === t.id
        return (
          <button
            key={t.id}
            onClick={() => {
              setTheme(t.id)
              closeSettingsPanel()
            }}
            className={`w-full flex items-center gap-3 px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] ${isSelected ? 'bg-white/10 text-white' : 'theme-text-secondary hover:bg-white/5 hover:text-white'}`}
          >
            <span
              className="relative w-16 h-11 rounded-lg shrink-0 overflow-hidden flex items-end justify-center pb-1"
              style={{
                background: preview.bgApp,
                boxShadow: isSelected ? `0 0 0 2px ${preview.accent}` : '0 0 0 1px rgba(255,255,255,0.08)',
              }}
            >
              <span
                className="absolute top-1.5 right-1.5 w-3 h-3 rounded-full flex items-center justify-center"
                style={{ background: preview.bgElevated }}
              >
                <span className="w-1 h-1 rounded-full" style={{ background: preview.accent }} />
              </span>
              <span
                className="flex items-center gap-1 rounded-full px-1.5 py-1"
                style={{ background: preview.bgElevated }}
              >
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: preview.accent }} />
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: preview.accent2 }} />
                <span className="w-1.5 h-1.5 rounded-full opacity-40" style={{ background: preview.text }} />
              </span>
            </span>
            <span className="flex-1 text-left text-sm font-medium">{t.label}</span>
            {isSelected && <Icon name="check_circle" className="text-lg" style={{ color: preview.accent }} />}
          </button>
        )
      })}
    </div>
  )

  const renderSettingsMfa = () => (
    <div className="w-full min-w-0 space-y-3 overflow-x-hidden p-3 pb-28">
      <button
        onClick={() => {
          setMfaError('')
          navigate(-1)
        }}
        className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
      >
        <Icon name="arrow_back" className="text-base" />
        Atrás
      </button>
      <div className="px-3">
        <h3 className="font-bold text-lg">Seguridad MFA</h3>
        <p className="text-xs theme-text-muted mt-1">
          Usa Google Authenticator para proteger login, cambio y recuperación de contraseña.
        </p>
      </div>
      {mfaLoading && (
        <div className="mx-3 rounded-xl theme-soft p-4 flex items-center gap-2 text-sm">
          <div className="w-4 h-4 border-2 border-xtreme-green border-t-transparent rounded-full animate-spin" />
          Procesando...
        </div>
      )}
      {mfaError && <p className="mx-3 text-sm text-red-300">{mfaError}</p>}
      {!mfaLoading && (
        <div className="mx-3 rounded-2xl theme-soft border border-white/10 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold">Estado</span>
            <span className={`text-xs font-bold px-2 py-1 rounded-full ${mfaEnabled ? 'bg-xtreme-green/20 text-xtreme-green' : 'bg-amber-400/15 text-amber-300'}`}>
              {mfaEnabled ? 'Activo' : 'Inactivo'}
            </span>
          </div>

          {!mfaEnabled && !mfaQrDataUrl && (
            <button
              onClick={() => void handleStartMfaSetup()}
              className="w-full btn-base btn-primary py-3 rounded-xl"
            >
              Generar QR
            </button>
          )}

          {!mfaEnabled && mfaQrDataUrl && (
            <div className="space-y-3">
              <div className="bg-white rounded-2xl p-3">
                <img src={mfaQrDataUrl} alt="QR MFA" className="w-full rounded-xl" />
              </div>
              <p className="text-[11px] theme-text-muted text-center">
                Abre Google Authenticator y escanea el QR. Si no puedes escanear,
                copia la clave y añádela manualmente (entrada manual).
              </p>
              {mfaManualSecret && (
                <button
                  type="button"
                  onClick={() => void copyMfaSecret()}
                  className="w-full btn-base btn-secondary py-3 rounded-xl flex items-center justify-center gap-2"
                >
                  <Icon name={mfaSecretCopied ? 'check' : 'content_copy'} />
                  {mfaSecretCopied ? 'Clave copiada' : 'Copiar clave'}
                </button>
              )}
              <input
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                inputMode="numeric"
                maxLength={6}
                placeholder="Código 123456"
                className="w-full theme-surface border rounded-xl px-4 py-3 text-sm outline-none focus:border-xtreme-green transition-colors tracking-[0.35em]"
              />
              <button
                onClick={() => void handleVerifyMfaSetup()}
                className="w-full btn-base btn-primary py-3 rounded-xl"
              >
                Activar MFA
              </button>
            </div>
          )}

          {mfaEnabled && (
            <div className="space-y-3">
              <p className="text-xs theme-text-muted">
                Para desactivar MFA confirma tu contraseña y el código actual.
              </p>
              <input
                type="password"
                value={mfaPassword}
                onChange={(e) => setMfaPassword(e.target.value)}
                placeholder="Contraseña"
                className="w-full theme-surface border rounded-xl px-4 py-3 text-sm outline-none focus:border-xtreme-green transition-colors"
              />
              <input
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                inputMode="numeric"
                maxLength={6}
                placeholder="Código 123456"
                className="w-full theme-surface border rounded-xl px-4 py-3 text-sm outline-none focus:border-xtreme-green transition-colors tracking-[0.35em]"
              />
              <button
                onClick={() => void handleDisableMfa()}
                className="w-full rounded-xl py-3 font-bold text-red-200 bg-red-500/15 border border-red-400/20"
              >
                Desactivar MFA
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )

  const renderSettingsSessions = () => (
    <div className="space-y-3 p-3 pb-28">
      <button
        onClick={() => {
          setSessionsError('')
          navigate(-1)
        }}
        className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
      >
        <Icon name="arrow_back" className="text-base" />
        Atrás
      </button>
      <div className="px-3">
        <h3 className="font-bold text-lg">Sesiones activas</h3>
        <p className="text-xs theme-text-muted mt-1">
          Revisa dónde está iniciada tu cuenta y cierra accesos que no reconozcas.
        </p>
      </div>
      {sessionsLoading && (
        <div className="mx-3 rounded-xl theme-soft p-4 flex items-center gap-2 text-sm">
          <div className="w-4 h-4 border-2 border-xtreme-green border-t-transparent rounded-full animate-spin" />
          Cargando sesiones...
        </div>
      )}
      {sessionsError && <p className="mx-3 text-sm text-red-300">{sessionsError}</p>}
      {!sessionsLoading && (
        <>
          <div className="mx-3 space-y-2 max-h-[calc(100dvh-250px)] overflow-y-auto no-scrollbar pr-1">
            {sessionDevices.length === 0 ? (
              <div className="rounded-2xl theme-soft border border-white/10 p-4 text-sm theme-text-muted">
                No hay sesiones activas para mostrar.
              </div>
            ) : (
              sessionDevices.map((session) => (
                <div key={session.id} className="rounded-2xl theme-soft border border-white/10 p-3">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-xl bg-white/5 flex items-center justify-center shrink-0">
                      <Icon name={session.current ? 'phone_iphone' : 'devices'} className="text-xtreme-green text-[20px]" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <p className="font-semibold text-sm truncate">{summarizeUserAgent(session.userAgent)}</p>
                        {session.current && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-xtreme-green/15 text-xtreme-green font-bold">
                            Actual
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] theme-text-muted truncate">{session.ipAddress || 'IP no disponible'}</p>
                      <p className="text-[11px] theme-text-muted">Creada: {formatSessionDate(session.createdAt)}</p>
                      <p className="text-[11px] theme-text-muted">Expira: {formatSessionDate(session.expiresAt)}</p>
                    </div>
                  </div>
                  <button
                    onClick={() => void handleRevokeSession(session.id)}
                    disabled={!!revokingSessionId || session.current}
                    className={`mt-3 w-full rounded-xl py-2 text-xs font-bold border transition-colors disabled:opacity-60 ${session.current
                      ? 'text-xtreme-green bg-xtreme-green/10 border-xtreme-green/20 cursor-not-allowed'
                      : 'text-gray-200 bg-white/5 border-white/10'
                      }`}
                  >
                    {revokingSessionId === session.id
                      ? 'Cerrando...'
                      : session.current
                        ? 'Sesión actual'
                        : 'Cerrar sesión'}
                  </button>
                </div>
              ))
            )}
          </div>
          {sessionDevices.some((item) => !item.current) && (
            <div className="mx-3 pt-1">
              <button
                onClick={() => void handleRevokeOtherSessions()}
                disabled={!!revokingSessionId}
                className="w-full rounded-xl py-3 font-bold text-red-200 bg-red-500/15 border border-red-400/20 disabled:opacity-60"
              >
                {revokingSessionId === '__others__' ? 'Cerrando...' : 'Cerrar otras sesiones'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )

  const renderSettingsPanel = () => (
    <div
      className={`fixed top-[56px] left-0 right-0 bottom-0 z-[45] theme-app-bg transition-transform duration-300 ease-out ${settingsOpen ? 'translate-x-0' : 'translate-x-full pointer-events-none'}`}
    >
      <aside className="h-full overflow-y-auto no-scrollbar">
        {settingsView === 'main'
          ? renderSettingsMain()
          : settingsView === 'themes'
            ? renderSettingsThemes()
            : settingsView === 'mfa'
              ? renderSettingsMfa()
              : renderSettingsSessions()}
      </aside>
    </div>
  )

  const renderSessionExpiredDialog = () => (
    <div
      className="fixed inset-0 z-[2000] flex items-center justify-center bg-black/78 px-5 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="session-expired-title"
      onPointerDown={() => void completeExpiredSessionLogout()}
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#111317] p-6 text-center shadow-2xl"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-red-500/15 text-red-300">
          <Icon name="lock_clock" className="text-[30px]" />
        </div>
        <h2 id="session-expired-title" className="text-xl font-black text-white">
          Sesión expirada
        </h2>
        <p className="mt-2 text-sm leading-6 text-gray-300">
          Esta sesión fue cerrada o invalidada. Por seguridad debes iniciar sesión nuevamente.
        </p>
        <button
          type="button"
          onClick={() => void completeExpiredSessionLogout()}
          className="mt-6 w-full rounded-xl bg-xtreme-green px-4 py-3 text-sm font-black text-black transition-transform active:scale-[0.98]"
        >
          Cerrar e ir al login
        </button>
      </div>
    </div>
  )

  // Extraídos del .map de renderBottomNav: envolver esa sección en su propio
  // const sumó un nivel de anidamiento y estos 3 handlers, que ya venían justo
  // en el límite, pasaron a 5 niveles (S2004 marca >4). Sacarlos del .map como
  // funciones nombradas les resta ese nivel sin cambiar el comportamiento.
  const handleSettingsTabClick = () => {
    setNotifOpen(false)
    openSettingsPanel()
    setNavBounceKey(k => k + 1)
  }

  const handleNavLinkTouchEnd = (e: React.TouchEvent) => {
    const target = e.currentTarget as HTMLAnchorElement
    window.setTimeout(() => target.blur(), 0)
  }

  const handleNavLinkClick = () => {
    // Igual que al abrir "Perfil": si hay un sheet/capa local abierta
    // (ej. detalle de promoción en DjProfile), cerrarla primero — si no,
    // ese overlay (portal en document.body) queda visible tapando la
    // nueva sección tras cambiar de ruta.
    window.dispatchEvent(new CustomEvent('xtm:close-local-layers'))
    setNavBounceKey(k => k + 1)
  }

  const renderBottomNav = () => (
    <nav
      className={`fixed left-0 right-0 z-[60] px-6 pb-0 liquid-nav bottom-[max(calc(env(safe-area-inset-bottom)+14px),18px)] transition-opacity ${downloadBusy ? 'opacity-50 pointer-events-none' : ''}`}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div key={navBounceKey} className="mx-auto max-w-[460px] h-[60px] rounded-full theme-nav-panel theme-nav-floating nav-bounce-anim flex items-center">
        {NAV.map(item => {
          const isSettingsTab = item.to === SETTINGS_NAV_KEY
          const isNavActive = isSettingsTab
            ? settingsOpen
            : !settingsOpen && (item.to === '/' ? activeNavPath === '/' : activeNavPath.startsWith(item.to))
          const sharedClassName = `mx-0.5 flex-1 flex flex-col items-center justify-center rounded-full h-[48px] transition-all duration-250 ease-out active:scale-90
                   ${isNavActive
              ? 'theme-nav-active'
              : 'text-gray-500 hover:text-gray-200 hover:bg-white/[0.04]'}`
          const iconClassName = 'text-[21px]'
          if (isSettingsTab) {
            return (
              <button
                key={item.to}
                type="button"
                onClick={handleSettingsTabClick}
                className={sharedClassName}
              >
                <Icon name={item.icon} className={iconClassName} />
                <span className="text-[10px] font-semibold">{item.label}</span>
              </button>
            )
          }
          return (
            <Link key={item.to} to={item.to}
              draggable={false}
              onContextMenu={(e) => e.preventDefault()}
              onMouseUp={(e) => (e.currentTarget as HTMLAnchorElement).blur()}
              onTouchEnd={handleNavLinkTouchEnd}
              onClick={handleNavLinkClick}
              className={sharedClassName}>
              <Icon name={item.icon} className={iconClassName} />
              <span className="text-[10px] font-semibold">{item.label}</span>
            </Link>
          )
        })}
      </div>
    </nav>
  )

  return (
    <div className="h-[100dvh] theme-app-bg font-sans overflow-hidden flex flex-col">
      {/* Global Header */}
      {!isAuthPage && isAuthenticated && renderHeader()}
      <TopPromptStack prompts={topPrompts} />
      {/* Routes */}
      <main
        className={`flex-1 overflow-y-auto overflow-x-hidden no-scrollbar overscroll-contain ${!isAuthPage && isAuthenticated ? topPromptStackOffsetClass(topPrompts.length) : ''
          }`}
      >
        <div key={location.pathname} className="fade-in-up">
          {/* Suspense para las vistas lazy (admin/poco frecuentes): mientras se descarga el
              chunk de la ruta, se muestra un fallback mínimo. Las vistas de navegación
              principal siguen siendo estáticas, así que su render no espera nada. */}
          <Suspense fallback={<div className="min-h-[50vh]" aria-busy="true" />}>
          <Routes>
            <Route path="/login" element={publicOnly(authedHomePath, <Login />)} />
            <Route path="/terms" element={publicOnly('/', <Terms />)} />
            <Route path="/register" element={<Navigate to="/login" replace />} />
            <Route path="/forgot-password" element={publicOnly(authedHomePath, <ForgotPassword />)} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route
              path="/change-password"
              element={
                <RequireAuth>
                  {mustChangePassword ? <ChangePassword /> : <Navigate to="/" replace />}
                </RequireAuth>
              }
            />
            <Route
              path="/"
              element={
                <RequireAuth>
                  {guard(canViewHome, <Home />, homeFallbackPath)}
                </RequireAuth>
              }
            />
            <Route
              path="/search"
              element={
                <RequireAuth>
                  {guard(canViewSearch, <Search />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/library"
              element={
                <RequireAuth>
                  {guard(canViewLibrary, <Library />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/djs"
              element={
                <RequireAuth>
                  {guard(canViewDjsDirectory, <DjsList />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/dj/:userId/folder/:visibility/:folderId"
              element={
                <RequireAuth>
                  {guard(canViewDjsDirectory, <Library />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/dj/:id"
              element={
                <RequireAuth>
                  {guard(canViewDjsDirectory, <DjProfile />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/people"
              element={
                <RequireAuth>
                  {guard(canViewPeople, <FollowUsers />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/people/:id"
              element={
                <RequireAuth>
                  {guard(canViewPeople, <UserSocialProfile />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/users"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_users_list'), <AdminUsers />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/online-users"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_users_sessions'), <OnlineUsersAdmin />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/users/create"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_users_create'), <CreateUserAdmin />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/app-versions"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_app_versions_view'), <AppVersions />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/permissions"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_permissions_admin'), <PermissionsAdmin />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/billing-rates"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_billing_rate_list'), <BillingRatesAdmin />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/billing-rate-sync"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_billing_rate_automatic'), <BillingRateSyncAdmin />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/settings/general"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_validate_payment_membership'), <SettingXbMusicAdmin />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/bank-accounts"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_bank_account_list'), <BankAccountsAdmin />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/currencies"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_currency_list'), <CurrenciesAdmin />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/banks"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_bank_list'), <BanksAdmin />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/promotion-types"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_promotion_type_list'), <PromotionTypesAdmin />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/promotion-price-configs"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_promotion_type_list'), <PromotionPriceConfigsAdmin />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/reports"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_reports'), <ReportsAdmin />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/membership"
              element={
                <RequireAuth>
                  {guard(hasPermission('user_membership'), <MembershipPayment />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/membership/config"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_validate_payment_membership'), <MembershipConfigAdmin />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/membership/payment-types"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_validate_payment_membership'), <MembershipPaymentTypesAdmin />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/membership/requests"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_validate_payment_membership'), <MembershipReview />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/membership/history"
              element={
                <RequireAuth>
                  {guard(hasPermission('gen_validate_payment_membership'), <MembershipHistory />, '/')}
                </RequireAuth>
              }
            />
            {/* Diagnóstico de cortes de audio del player. Sin permiso extra: hay que
                poder abrirla en el propio teléfono justo después de la corrida. */}
            <Route
              path="/debug/player"
              element={
                <RequireAuth>
                  {guard(true, <PlayerDiagnostics />)}
                </RequireAuth>
              }
            />
            <Route
              path="/dj/promotions"
              element={
                <RequireAuth>
                  {/* Centro de Promociones (gestión): un INSTRUCTOR nunca gestiona
                      promociones, solo las compra desde el perfil del DJ. */}
                  {guard(authUser?.role !== 'INSTRUCTOR' && hasPermission('dj_promotion_view'), <DjPromotions />)}
                </RequireAuth>
              }
            />
            <Route
              path="/dj/promotions/:promotionId"
              element={
                <RequireAuth>
                  {guard(authUser?.role !== 'INSTRUCTOR' && hasPermission('dj_promotion_view'), <DjPromotions />)}
                </RequireAuth>
              }
            />
            <Route
              path="/playlist/:id"
              element={
                <RequireAuth>
                  {guard(canViewPlaylistDetail, <PlaylistDetail />, '/library')}
                </RequireAuth>
              }
            />
            <Route
              path="/profile"
              element={<RequireAuth>{guard(true, <Profile />)}</RequireAuth>}
            />
            <Route
              path="/account/change-password"
              element={
                <RequireAuth>
                  {guard(hasPermission('user_change_password'), <ChangePasswordSelf />, '/')}
                </RequireAuth>
              }
            />
            <Route
              path="/library/categories"
              element={
                <RequireAuth>
                  {guard(canCustomLibrary, <CustomLibraryAdmin />, '/')}
                </RequireAuth>
              }
            />
            <Route path="*" element={<Navigate to={isAuthenticated ? '/' : '/login'} replace />} />
          </Routes>
          </Suspense>
        </div>
      </main>

      {/* Mini Player */}
      {!isAuthPage && isAuthenticated && currentTrack && !isExpanded && renderMiniPlayer()}

      {/* Full-Screen Player */}
      {isExpanded && currentTrack && renderFullScreenPlayer()}

      {/* Player action menu (more_vert) */}
      {playerMenuOpen && currentTrack && renderPlayerMenu()}

      {/* Player playlist dialog */}
      {playerPlaylistOpen && currentTrack && renderPlayerPlaylistDialog()}

      {playerToast && (
        <div className="fixed bottom-36 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[70] fade-in-up">
          {playerToast}
        </div>
      )}

      {notifOpen && renderNotifPanel()}

      {renderSettingsPanel()}

      {sessionExpiredOpen && renderSessionExpiredDialog()}

      {/* Bottom Navigation */}
      {!isAuthPage && isAuthenticated && renderBottomNav()}
    </div>
  )
}
