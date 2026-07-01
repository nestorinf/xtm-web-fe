import { useCallback, useEffect, useMemo, useRef, useState, type TouchEvent } from 'react'
import { Routes, Route, Link, useLocation, Navigate, useNavigate } from 'react-router-dom'
import { usePlayerStore } from './stores/playerStore'
import { useLibraryStore } from './stores/libraryStore'
import { getSessionIdFromToken, getTokenExpiresAtMs, useAuthStore } from './stores/authStore'
import type { AuthSessionDevice, MenuItem } from './stores/authStore'
import type { TrackPromotionItem } from './stores/libraryStore'
import { cacheTracksInBackground } from './audioCache'
import { useLocalStore } from './stores/localStore'
import Home from './views/Home'
import Search from './views/Search'
import Library from './views/Library'
import Mixer from './views/Mixer'
import AdminUsers from './views/AdminUsers'
import DjPromotions from './views/DjPromotions'
import DjsList from './views/DjsList'
import DjProfile from './views/DjProfile'
import FollowUsers from './views/FollowUsers'
import UserSocialProfile from './views/UserSocialProfile'
import Profile from './views/Profile'
import AppVersions from './views/AppVersions'
import PermissionsAdmin from './views/PermissionsAdmin'
import BillingRatesAdmin from './views/BillingRatesAdmin'
import BankAccountsAdmin from './views/BankAccountsAdmin'
import CurrenciesAdmin from './views/CurrenciesAdmin'
import BanksAdmin from './views/BanksAdmin'
import PlaylistDetail from './views/PlaylistDetail'
import Login from './views/Login'
import ChangePassword from './views/ChangePassword'
import ForgotPassword from './views/ForgotPassword'
import ResetPassword from './views/ResetPassword'
import TopPromptStack, { topPromptStackOffsetClass, type TopPromptItem } from './components/TopPromptStack'
import { getApiUrl } from './config'
import { notificationSocket } from './services/notificationSocket'

const Icon = ({ name, className = '', style }: { name: string; className?: string; style?: React.CSSProperties }) => (
  <span className={`material-icons ${className}`} style={style}>{name}</span>
)
type MembershipPaymentRequest = {
  id: number
  paymentDate: string
  bankName: string
  amount: number | string
  referenceNo: string
  status: 'PENDING' | 'APPROVED' | 'REJECTED'
  reviewedAt?: string | null
  createdAt: string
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
  { id: 'spotify', label: 'Spotify' },
] as const
type ThemeId = typeof THEMES[number]['id']
const normalizeBuildVersion = (value: unknown) =>
  String(value ?? '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')

const APP_BUILD_VERSION = normalizeBuildVersion(
  import.meta.env.VITE_APP_BUILD_VERSION || import.meta.env.VITE_APP_VERSION || 'dev'
)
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
  if (!s || isNaN(s)) return '0:00'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec < 10 ? '0' : ''}${sec}`
}

const parseDurationToSec = (raw?: string | null) => {
  const value = String(raw || '').trim()
  if (!value) return 0
  const parts = value.split(':').map((part) => Number(part))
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

function RequireAuth({ children }: { children: React.ReactNode }) {
  const isAuthenticated = useAuthStore(s => s.isAuthenticated)
  if (!isAuthenticated) return <Navigate to="/login" replace />
  return <>{children}</>
}

export default function App() {
  const location = useLocation()
  const navigate = useNavigate()
  const authPages = ['/login', '/register', '/change-password', '/forgot-password', '/reset-password']
  const isAuthPage = authPages.includes(location.pathname)

  const isAuthenticated = useAuthStore(s => s.isAuthenticated)
  const authToken = useAuthStore(s => s.token)
  const authMenus = useAuthStore(s => s.menus)
  const hasHydrated = useAuthStore(s => s.hasHydrated)
  const mustChangePassword = useAuthStore(s => s.user?.mustChangePassword)
  const authUser = useAuthStore(s => s.user)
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
  const isAdmin = useAuthStore(s => s.isAdmin())
  const isRoot = String(authUser?.role || '') === 'ROOT'
  const isDj = authUser?.role === 'DJ'
  const isInstructor = authUser?.role === 'INSTRUCTOR'
  const canUseDjMix = hasPermission('gen_mixer_access')
  const canViewDjsDirectory = hasPermission('gen_djs_directory_view')
  const canViewHome = hasPermission('gen_home_view')
  const canViewSearch = hasPermission('gen_search')
  const canViewLibrary = hasPermission('gen_xtm')
  const canEditPlaylist = hasPermission('gen_playlist_edit')
  const canCustomLibrary = hasPermission('user_library_custom')
  const canChangeTheme = hasPermission('user_change_theme')
  const canLikeTrack = hasPermission('gen_track_like')
  const canShare = hasPermission('gen_playlist_share')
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
  const fetchDjSharedPlaylists = useLibraryStore(s => s.fetchDjSharedPlaylists)
  const fetchCurrencies = useLibraryStore(s => s.fetchCurrencies)
  const releasePromotionPurchase = useLibraryStore(s => s.releasePromotionPurchase)
  const rejectPromotionPurchase = useLibraryStore(s => s.rejectPromotionPurchase)
  const clearLibrarySession = useLibraryStore(s => s.clearSessionData)
  const libraryCategories = useLibraryStore(s => s.libraryCategories)
  const createLibraryCategory = useLibraryStore(s => s.createLibraryCategory)
  const renameLibraryCategory = useLibraryStore(s => s.renameLibraryCategory)
  const deleteLibraryCategory = useLibraryStore(s => s.deleteLibraryCategory)

  const currentTrack = usePlayerStore(s => s.currentTrack)
  const djSoldPlaylistsForArt = useLibraryStore(s => s.djSoldPlaylists)
  const djSharedPlaylistsForArt = useLibraryStore(s => s.djSharedPlaylists)
  const isPlaying = usePlayerStore(s => s.isPlaying)
  const isBuffering = usePlayerStore(s => s.isBuffering)
  const progress = usePlayerStore(s => s.progress)
  const duration = usePlayerStore(s => s.duration)
  const isExpanded = usePlayerStore(s => s.isExpanded)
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
  const [clearingNotifications, setClearingNotifications] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false)
  const [categoryNameInput, setCategoryNameInput] = useState('')
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null)
  const [categorySheetSwipeY, setCategorySheetSwipeY] = useState(0)
  const [categorySheetDragging, setCategorySheetDragging] = useState(false)
  const categorySheetStartYRef = useRef<number | null>(null)
  const [settingsView, setSettingsView] = useState<'main' | 'themes' | 'mfa' | 'sessions' | 'membership'>('main')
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
      const match = mfaOtpAuth.match(/[?&]secret=([^&]+)/i)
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
  const [membershipForm, setMembershipForm] = useState({ paymentDate: '', bankName: '', amount: '', referenceNo: '' })
  const [membershipLoading, setMembershipLoading] = useState(false)
  const [membershipHistoryLoading, setMembershipHistoryLoading] = useState(false)
  const [membershipMessage, setMembershipMessage] = useState('')
  const [membershipError, setMembershipError] = useState('')
  const [membershipRequests, setMembershipRequests] = useState<MembershipPaymentRequest[]>([])
  const [playerCommentsOpen, setPlayerCommentsOpen] = useState(false)
  const [trackComments, setTrackComments] = useState<TrackUserComment[]>([])
  const [commentDraft, setCommentDraft] = useState('')
  const [isCommentsLoading, setIsCommentsLoading] = useState(false)
  const [isSavingComment, setIsSavingComment] = useState(false)
  const [deletingCommentId, setDeletingCommentId] = useState<number | null>(null)
  const [promotionPreview, setPromotionPreview] = useState<TrackPromotionItem | null>(null)
  const [promotionPreviewLoadingId, setPromotionPreviewLoadingId] = useState<string | null>(null)
  const [promotionDecisionLoadingId, setPromotionDecisionLoadingId] = useState<string | null>(null)
  const [notificationActionIds, setNotificationActionIds] = useState<Record<string, boolean>>({})
  const [promotionSwipeOffsetY, setPromotionSwipeOffsetY] = useState(0)
  const [promotionSwipeDragging, setPromotionSwipeDragging] = useState(false)
  const [promotionSwipeClosing, setPromotionSwipeClosing] = useState(false)
  const [sessionExpiredOpen, setSessionExpiredOpen] = useState(false)
  const [isOffline, setIsOffline] = useState(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  )
  // True while an offline download is running (emitted by Library) — locks the bottom
  // nav so the user can't switch sections mid-download.
  const [downloadBusy, setDownloadBusy] = useState(false)
  const [hasVersionUpdate, setHasVersionUpdate] = useState(false)
  const [availableBuildVersion, setAvailableBuildVersion] = useState<string | null>(null)
  const [checkingVersion, setCheckingVersion] = useState(false)
  const [refreshingUpdate, setRefreshingUpdate] = useState(false)
  const [theme, setTheme] = useState<ThemeId>(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY) as ThemeId | null
      return saved && THEMES.some(t => t.id === saved) ? saved : 'dark'
    } catch {
      return 'dark'
    }
  })
  const settingsButtonRef = useRef<HTMLButtonElement | null>(null)
  const notifButtonRef = useRef<HTMLButtonElement | null>(null)
  const notifPanelRef = useRef<HTMLDivElement | null>(null)
  const handledPromotionStateRef = useRef<string | null>(null)
  const promotionSwipeStartRef = useRef<{ y: number; at: number } | null>(null)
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

  const startEditingCategory = (categoryId: string, name: string) => {
    setEditingCategoryId(categoryId)
    setCategoryNameInput(name)
  }

  const cancelEditingCategory = () => {
    setEditingCategoryId(null)
    setCategoryNameInput('')
  }

  const closeCategoryManager = () => {
    setCategoryManagerOpen(false)
    setCategorySheetSwipeY(0)
    setCategorySheetDragging(false)
    cancelEditingCategory()
  }

  const onCategorySheetTouchStart = (e: React.TouchEvent) => {
    categorySheetStartYRef.current = e.touches[0]?.clientY ?? null
    setCategorySheetDragging(true)
  }
  const onCategorySheetTouchMove = (e: React.TouchEvent) => {
    const start = categorySheetStartYRef.current
    if (start == null) return
    const el = e.currentTarget as HTMLDivElement
    const dy = (e.touches[0]?.clientY ?? start) - start
    if (dy <= 0 || el.scrollTop > 0) {
      if (categorySheetSwipeY !== 0) setCategorySheetSwipeY(0)
      return
    }
    setCategorySheetSwipeY(Math.min(dy, 260))
  }
  const onCategorySheetTouchEnd = () => {
    const offset = categorySheetSwipeY
    setCategorySheetDragging(false)
    setCategorySheetSwipeY(0)
    categorySheetStartYRef.current = null
    if (offset > 110) closeCategoryManager()
  }

  const submitCategoryInput = async () => {
    if (!categoryNameInput.trim()) return
    if (editingCategoryId) {
      try {
        await renameLibraryCategory(editingCategoryId, categoryNameInput.trim())
      } catch {
        showPlayerToast('No se pudo renombrar la categoría')
      }
      setEditingCategoryId(null)
      setCategoryNameInput('')
      return
    }
    try {
      await createLibraryCategory(categoryNameInput.trim())
      showPlayerToast('Categoría creada')
    } catch (e: any) {
      showPlayerToast(e?.message || 'No se pudo crear la categoría')
    }
    setCategoryNameInput('')
  }

  const removeCategory = async (categoryId: string) => {
    try {
      await deleteLibraryCategory(categoryId)
      if (editingCategoryId && String(editingCategoryId) === String(categoryId)) cancelEditingCategory()
      showPlayerToast('Categoría eliminada')
    } catch {
      showPlayerToast('No se pudo eliminar la categoría')
    }
  }

  const normalizeMenuTitle = (value: string) => String(value || '').trim().toUpperCase()
  const resolveMenuRoute = (title: string) => {
    const key = normalizeMenuTitle(title)
    if (key === 'INICIO') return '/'
    if (key === 'BUSCAR') return '/search'
    if (key === 'DJ MIX' || key === 'MIXER') return '/mixer'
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
          icon: String(item.icon || '').trim() || (
            to === '/' ? 'home' : to === '/search' ? 'search' : to === '/mixer' ? 'graphic_eq' : 'library_music'
          ),
          label: String(item.title || '').trim() || (to === '/' ? 'Inicio' : to === '/search' ? 'Buscar' : to === '/mixer' ? 'DJ Mix' : 'Biblioteca'),
        }
      })
      .filter((item): item is { to: string; icon: string; label: string } => !!item)

    const navPermissionMap: Record<string, boolean> = {
      '/': canViewHome,
      '/search': canViewSearch,
      '/library': canViewLibrary,
      '/mixer': canUseDjMix,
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

    return result
  }

  const forceRefreshApp = async () => {
    if (refreshingUpdate) return
    setRefreshingUpdate(true)
    setHasVersionUpdate(false)
    setAvailableBuildVersion(null)
    const fallbackReload = window.setTimeout(() => {
      const fallbackUrl = new URL(window.location.href)
      fallbackUrl.searchParams.set('_xtm_update', String(Date.now()))
      window.location.replace(fallbackUrl.toString())
    }, 3000)
    try {
      if (typeof window !== 'undefined' && 'caches' in window) {
        const cacheKeys = await caches.keys()
        await Promise.all(cacheKeys.map((key) => caches.delete(key)))
      }
    } catch {
      // ignore cache cleanup errors
    }
    try {
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations()
        await Promise.all(
          regs.map(async (reg) => {
            try {
              await reg.update()
            } catch {
              // ignore update errors
            }
            try {
              await reg.unregister()
            } catch {
              // ignore unregister errors
            }
          })
        )
      }
    } catch {
      // ignore sw update errors
    }
    window.clearTimeout(fallbackReload)
    const nextUrl = new URL(window.location.href)
    nextUrl.searchParams.set('_xtm_update', String(Date.now()))
    window.location.replace(nextUrl.toString())
  }

  const cleanupUpdateQueryParam = () => {
    if (typeof window === 'undefined') return
    const current = new URL(window.location.href)
    if (!current.searchParams.has('_xtm_update')) return
    current.searchParams.delete('_xtm_update')
    const nextSearch = current.searchParams.toString()
    const cleanedUrl = `${current.pathname}${nextSearch ? `?${nextSearch}` : ''}${current.hash}`
    window.history.replaceState({}, '', cleanedUrl)
  }

  const applyVersionAvailability = (buildVersion: string) => {
    const required = normalizeBuildVersion(buildVersion)
    if (!required) return
    if (required === APP_BUILD_VERSION) {
      setHasVersionUpdate(false)
      setAvailableBuildVersion(null)
      return
    }
    setHasVersionUpdate(true)
    setAvailableBuildVersion(required)
  }

  const canBuyPromotions = authUser?.role === 'INSTRUCTOR'

  const openProfileEditor = () => {
    setSettingsOpen(false)
    setSettingsView('main')
    navigate('/profile')
  }

  const openMfaSettings = async () => {
    setSettingsView('mfa')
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
    const browser = /CriOS|Chrome/i.test(ua)
      ? 'Chrome'
      : /Safari/i.test(ua)
        ? 'Safari'
        : /Firefox/i.test(ua)
          ? 'Firefox'
          : /Edg/i.test(ua)
            ? 'Edge'
            : 'Navegador'
    const device = /iPhone/i.test(ua)
      ? 'iPhone'
      : /iPad/i.test(ua)
        ? 'iPad'
        : /Android/i.test(ua)
          ? 'Android'
          : /Macintosh|Mac OS/i.test(ua)
            ? 'Mac'
            : /Windows/i.test(ua)
              ? 'Windows'
              : 'Dispositivo'
    return `${browser} · ${device}`
  }

  const openSessionsSettings = async () => {
    setSettingsView('sessions')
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

  const fetchMembershipRequests = async () => {
    setMembershipHistoryLoading(true)
    try {
      const res = await fetch(getApiUrl('/auth/membership/payment-requests'), {
        headers: useAuthStore.getState().getHeaders(),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && Array.isArray(data.data)) setMembershipRequests(data.data)
    } finally {
      setMembershipHistoryLoading(false)
    }
  }

  const openMembershipSettings = () => {
    setSettingsView('membership')
    setMembershipError('')
    setMembershipMessage('')
    void fetchMembershipRequests()
  }

  const submitMembershipPayment = async () => {
    setMembershipError('')
    setMembershipMessage('')
    if (!membershipForm.paymentDate || !membershipForm.bankName.trim() || !membershipForm.amount.trim() || !membershipForm.referenceNo.trim()) {
      setMembershipError('Completa fecha, banco, monto y referencia.')
      return
    }
    setMembershipLoading(true)
    try {
      const res = await fetch(getApiUrl('/auth/membership/payment-request'), {
        method: 'POST',
        headers: useAuthStore.getState().getHeaders(),
        body: JSON.stringify(membershipForm),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo enviar el pago')
      setMembershipMessage(data.message || 'Pago enviado para validación')
      setMembershipForm({ paymentDate: '', bankName: '', amount: '', referenceNo: '' })
      await fetchMembershipRequests()
    } catch (error: any) {
      setMembershipError(error?.message || 'No se pudo enviar el pago')
    } finally {
      setMembershipLoading(false)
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

  const isTrackMatchId = (track: { id?: string; trackId?: string } | null | undefined, trackId: string) =>
    !!track && (track.id === trackId || track.trackId === trackId)

  // Fetch base data after auth state is fully hydrated (page refresh safe).
  useEffect(() => {
    cleanupUpdateQueryParam()
  }, [])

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
      setSettingsOpen(false)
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
        const isPlayingNow = usePlayerStore.getState().isPlaying && !!usePlayerStore.getState().currentTrack
        if (isPlayingNow) {
          pendingSessionExpiredRef.current = true
          return
        }
        stopAndClose()
        setNotifOpen(false)
        setSettingsOpen(false)
        setSessionExpiredOpen(true)
      }

      if (isSocketEvent) {
        surfaceExpiredSession()
        return
      }

      void (async () => {
        const refresh = () => useAuthStore.getState().refreshSession().catch(() => true)
        // refreshSession returns false ONLY on a confirmed 401 (network errors and
        // 5xx return true), which is exactly the "really revoked" signal we need.
        if (await refresh()) return
        await new Promise((resolve) => setTimeout(resolve, 2000))
        if (await refresh()) return
        if (!useAuthStore.getState().isAuthenticated) return
        surfaceExpiredSession()
      })()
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

  // App-version check: once per session (+ after an update refresh). NOT keyed on
  // authToken so the silent session refresh doesn't re-fire this background request.
  useEffect(() => {
    if (!hasHydrated || !isAuthenticated || !useAuthStore.getState().token) return
    if (checkingVersion) return
    if (refreshingUpdate) return
    setCheckingVersion(true)
    void fetch(getApiUrl(`/auth/app-version?buildVersion=${encodeURIComponent(APP_BUILD_VERSION)}`), {
      headers: useAuthStore.getState().getHeaders(),
    })
      .then(async (res) => {
        const json = await res.json().catch(() => null)
        if (!res.ok || !json) return
        const buildVersion = normalizeBuildVersion(json?.appVersion?.buildVersion || '')
        applyVersionAvailability(buildVersion)
      })
      .catch(() => null)
      .finally(() => setCheckingVersion(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasHydrated, isAuthenticated, refreshingUpdate])

  useEffect(() => {
    if (!notifications.length) return
    const relevant = [...notifications]
      .reverse()
      .find((item) => String(item?.payload?.action || '') === 'app:version:published')
    if (!relevant) return
    const buildVersion = normalizeBuildVersion(relevant.payload?.buildVersion || '')
    if (!buildVersion) return
    applyVersionAvailability(buildVersion)
  }, [notifications])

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
    document.documentElement.setAttribute('data-theme', isAuthenticated ? theme : 'dark')
  }, [theme, isAuthenticated])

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
  }, [])

  // Recovery poll: while OFFLINE, re-probe connectivity every few seconds so the
  // banner clears as soon as wifi/data returns. The main effect only re-checks on
  // online/focus/visibility events, which iOS standalone PWAs fire unreliably — so
  // without this the "Modo offline" legend could stay stuck after the network is
  // back. Runs ONLY while offline (no background polling once online). Ignores
  // navigator.onLine (stale on iOS) — the real test is whether /health responds.
  useEffect(() => {
    if (!isOffline || typeof window === 'undefined') return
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
  }, [isOffline])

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
  const hasMiniPlayer = !!currentTrack && !isExpanded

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
    setHasVersionUpdate(false)
    setAvailableBuildVersion(null)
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
    event.preventDefault()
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
    setIsCommentsLoading(true)
    try {
      const res = await fetch(getApiUrl(`/library/track-comments/${encodeURIComponent(trackId)}`), {
        headers: useAuthStore.getState().getHeaders(),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok) throw new Error(json?.error || 'No se pudieron cargar los comentarios')
      setTrackComments(Array.isArray(json?.data) ? json.data : [])
    } catch (error) {
      console.error('[track-comments] load failed', error)
      setTrackComments([])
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
    setNotifOpen(false)
    dismissNotificationLocal(notificationId)
    setNotificationActionBusy(notificationId, true)
    if (action === 'accept') showPlayerToast('Playlist compartida aceptada')
    else showPlayerToast('Playlist compartida rechazada')

    void (async () => {
      try {
        await respondShare(shareId, action)
        if (action === 'accept') {
          await fetchSharedPlaylists()
          const shared = useLibraryStore.getState().sharedPlaylists.find((s) => s.id === shareId)
          if (shared) {
            void cacheTracksInBackground(shared.tracks, 40)
          }
        }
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
      // The promotion always targets a DJ carpeta (dj-sold playlist). Take the user
      // straight to that carpeta to see the tracks — same UX as "Notificar a todos" —
      // instead of a preview modal. Works for public and private promotions: the
      // carpeta is already shared to the instructor, so Library opens it by playlist
      // id. Refresh "Pistas de DJ" first so a just-delivered carpeta is present.
      const carpetaId =
        promotion.track?.djSoldPlaylistId ||
        promotion.tracks?.find((t) => t.djSoldPlaylistId)?.djSoldPlaylistId ||
        ''
      if (carpetaId) {
        await useLibraryStore.getState().fetchDjSharedPlaylists().catch(() => null)
        navigate('/library', { state: { openDjPlaylistId: String(carpetaId) } })
      } else {
        // No carpeta reference (legacy promotion): fall back to the preview modal.
        setPromotionPreview(promotion)
        void useLibraryStore.getState().fetchDjSharedPlaylists().catch(() => null)
      }
    } catch (error: any) {
      showPlayerToast(error?.message || 'No se pudo abrir la promoción')
    } finally {
      setPromotionPreviewLoadingId((current) => (current === notificationId ? null : current))
    }
  }

  useEffect(() => {
    if (!isAuthenticated) return
    const state = (location.state || {}) as { openPromotionId?: string; readOnly?: boolean; hidePlayback?: boolean }
    const promotionId = String(state.openPromotionId || '').trim()
    if (!promotionId) return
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
          // Go straight to the promoted carpeta (same as the notification "Ver").
          const carpetaId =
            promotion.track?.djSoldPlaylistId ||
            promotion.tracks?.find((t) => t.djSoldPlaylistId)?.djSoldPlaylistId ||
            ''
          if (carpetaId) {
            await useLibraryStore.getState().fetchDjSharedPlaylists().catch(() => null)
            if (cancelled) return
            // Replace (not push) when read-only: this whole effect run already
            // consumed the pushed "/library" entry from DjProfile's navigate — add
            // another and a single back-tap would land on a blank library instead
            // of the DJ profile.
            navigate('/library', {
              state: { openDjPlaylistId: String(carpetaId), readOnly: !!state.readOnly, hidePlayback: !!state.hidePlayback },
              replace: !!state.readOnly,
            })
          } else {
            setPromotionPreview(promotion)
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
  }, [isAuthenticated, location.key, location.state, getPromotionById])

  const closePromotionNotification = async (notification: any) => {
    const notificationId = String(notification?.id || '')
    dismissNotificationLocal(notificationId)
    void markNotificationRead(notificationId).catch(() => null)
  }

  const closePromotionPreviewWithSwipe = () => {
    setPromotionSwipeClosing(true)
    setPromotionSwipeDragging(false)
    setPromotionSwipeOffsetY(160)
    window.setTimeout(() => {
      setPromotionPreview(null)
      setPromotionSwipeClosing(false)
      setPromotionSwipeOffsetY(0)
      promotionSwipeStartRef.current = null
    }, 180)
  }

  const resetPromotionSwipe = () => {
    setPromotionSwipeDragging(false)
    setPromotionSwipeOffsetY(0)
    promotionSwipeStartRef.current = null
  }

  const handlePromotionTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    if (!promotionPreview) return
    const touch = event.touches[0]
    if (!touch) return
    promotionSwipeStartRef.current = { y: touch.clientY, at: Date.now() }
    setPromotionSwipeDragging(true)
  }

  const handlePromotionTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    const start = promotionSwipeStartRef.current
    if (!start || !promotionSwipeDragging) return
    const touch = event.touches[0]
    if (!touch) return
    const deltaY = touch.clientY - start.y
    if (deltaY <= 0) {
      setPromotionSwipeOffsetY(0)
      return
    }
    setPromotionSwipeOffsetY(Math.min(deltaY, 220))
  }

  const handlePromotionTouchEnd = () => {
    const start = promotionSwipeStartRef.current
    if (!start) return
    const elapsed = Math.max(1, Date.now() - start.at)
    const velocity = promotionSwipeOffsetY / elapsed
    const shouldClose = promotionSwipeOffsetY > 96 || velocity > 0.75
    if (shouldClose) {
      closePromotionPreviewWithSwipe()
      return
    }
    resetPromotionSwipe()
  }

  const handlePromotionDecision = async (notification: any, action: 'release' | 'reject') => {
    const purchaseId = String(notification?.payload?.purchaseId || '').trim()
    const notificationId = String(notification?.id || '').trim()
    if (!purchaseId) return
    setNotifOpen(false)
    dismissNotificationLocal(notificationId)
    setNotificationActionBusy(notificationId, true)
    setPromotionDecisionLoadingId(`${action}:${notificationId || purchaseId}`)
    if (action === 'release') showPlayerToast('Liberando pista...')
    else showPlayerToast('Rechazando compra...')

    void (async () => {
      try {
        if (action === 'release') {
          await releasePromotionPurchase(purchaseId)
          showPlayerToast('Pista liberada')
        } else {
          await rejectPromotionPurchase(purchaseId)
          showPlayerToast('Compra rechazada')
        }
        await markNotificationRead(notificationId)
      } catch (error: any) {
        showPlayerToast(error?.message || 'No se pudo procesar la solicitud')
        await fetchNotifications().catch(() => null)
      } finally {
        setPromotionDecisionLoadingId(null)
        setNotificationActionBusy(notificationId, false)
      }
    })()
  }

  const handleNotificationOpen = async (notification: any) => {
    const notificationId = String(notification?.id || '')
    dismissNotificationLocal(notificationId)
    void markNotificationRead(notificationId).catch(() => null)

    const payload = notification?.payload || {}
    if (notification?.type === 'PLAYLIST_SHARED' && payload?.shareId) {
      void fetchSharedPlaylists().catch(() => null)
      navigate('/library', { state: { openSharedPlaylistId: String(payload.shareId) } })
      setNotifOpen(false)
      return
    }

    if (payload?.djSoldShareId || payload?.djSoldPlaylistId) {
      void useLibraryStore.getState().fetchDjSharedPlaylists().catch(() => null)
      navigate('/library', {
        state: {
          openDjSharedId: payload.djSoldShareId ? String(payload.djSoldShareId) : undefined,
          openDjPlaylistId: payload.djSoldPlaylistId ? String(payload.djSoldPlaylistId) : undefined,
        },
      })
      setNotifOpen(false)
      return
    }

    if (payload?.promotionId) {
      await openPromotionFromNotification(notification)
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
  const activeNavPath = fromSection
    ? `/${fromSection}`
    : location.pathname.startsWith('/dj')
      ? '/djs'
      : location.pathname
  const showMfaPrompt = Boolean(
    !isAuthPage &&
    isAuthenticated &&
    !mustChangePassword &&
    authUser &&
    authUser.mfaEnabled !== true &&
    !mfaPromptDismissed
  )

  const handleOpenMfaPrompt = () => {
    setNotifOpen(false)
    setSettingsOpen(true)
    void openMfaSettings()
  }
  const topPrompts: TopPromptItem[] = [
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

  return (
    <div className="h-[100dvh] theme-app-bg font-sans overflow-hidden flex flex-col">
      {/* Global Header */}
      {!isAuthPage && isAuthenticated && (
        <header className="fixed top-0 left-0 right-0 z-40 px-4 py-3 flex items-center justify-between liquid-glass border-b border-white/5">
          <div className="flex items-center space-x-2">
            <div className="font-black text-2xl tracking-tighter text-xtreme-green">XTM</div>
          </div>
          {isOffline && (
            <div className="absolute left-1/2 -translate-x-1/2 text-[12px] font-semibold text-orange-400 pointer-events-none">
              ✈️ Modo offline
            </div>
          )}
          <div className="flex items-center space-x-3 text-xl relative">
            {hasVersionUpdate && (
              <button
                className="theme-text-secondary hover:text-xtreme-green transition-all duration-200 ease-out active:scale-95"
                onClick={() => void forceRefreshApp()}
                title={availableBuildVersion ? `Actualizar a versión ${availableBuildVersion}` : 'Actualizar app'}
              >
                <div className="relative">
                  <Icon name={refreshingUpdate ? 'autorenew' : 'system_update_alt'} className={refreshingUpdate ? 'animate-spin' : ''} />
                  <span className="absolute -top-1.5 -right-1.5 w-2.5 h-2.5 rounded-full bg-red-500" />
                </div>
              </button>
            )}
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
            <button
              ref={settingsButtonRef}
              disabled={downloadBusy}
              className={`theme-text-secondary hover:text-white transition-all duration-200 ease-out active:scale-95 ${downloadBusy ? 'opacity-50 pointer-events-none' : ''}`}
              onClick={() => {
                setNotifOpen(false)
                setSettingsOpen((prev) => {
                  const next = !prev
                  if (next) setSettingsView('main')
                  return next
                })
              }}
              title="Configuración"
            >
              <Icon name="settings" />
            </button>
          </div>
        </header>
      )}
      <TopPromptStack prompts={topPrompts} />
      {/* Routes */}
      <main
        className={`flex-1 overflow-y-auto overflow-x-hidden no-scrollbar overscroll-contain ${!isAuthPage && isAuthenticated ? topPromptStackOffsetClass(topPrompts.length) : ''
          }`}
      >
        <div key={location.pathname} className="fade-in-up">
          <Routes>
            <Route
              path="/login"
              element={
                isAuthenticated
                  ? <Navigate to={mustChangePassword ? '/change-password' : '/'} replace />
                  : <Login />
              }
            />
            <Route path="/register" element={<Navigate to="/login" replace />} />
            <Route
              path="/forgot-password"
              element={
                isAuthenticated
                  ? <Navigate to={mustChangePassword ? '/change-password' : '/'} replace />
                  : <ForgotPassword />
              }
            />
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
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (canViewHome ? <Home /> : <Navigate to={canViewSearch ? '/search' : canViewLibrary ? '/library' : '/profile'} replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/search"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (canViewSearch ? <Search /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/mixer"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (canUseDjMix ? <Mixer /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/library"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (canViewLibrary ? <Library /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/djs"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (canViewDjsDirectory ? <DjsList /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/dj/:userId/folder/:visibility/:folderId"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (canViewDjsDirectory ? <Library /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/dj/:id"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (canViewDjsDirectory ? <DjProfile /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/people"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (canViewPeople ? <FollowUsers /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/people/:id"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (canViewPeople ? <UserSocialProfile /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/users"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (hasPermission('gen_users_list') ? <AdminUsers /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/app-versions"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (hasPermission('gen_app_versions_view') ? <AppVersions /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/permissions"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (hasPermission('gen_permissions_admin') ? <PermissionsAdmin /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/billing-rates"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (hasPermission('gen_billing_rate_list') ? <BillingRatesAdmin /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/bank-accounts"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (hasPermission('gen_bank_account_list') ? <BankAccountsAdmin /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/currencies"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (hasPermission('gen_currency_list') ? <CurrenciesAdmin /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/admin/banks"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (hasPermission('gen_bank_list') ? <BanksAdmin /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/dj/promotions"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (hasPermission('dj_promotion_view') ? <DjPromotions /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/dj/promotions/:promotionId"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (hasPermission('dj_promotion_view') ? <DjPromotions /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/playlist/:id"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (canViewPlaylistDetail ? <PlaylistDetail /> : <Navigate to="/library" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/profile"
              element={<RequireAuth>{mustChangePassword ? <Navigate to="/change-password" replace /> : <Profile />}</RequireAuth>}
            />
            <Route path="*" element={<Navigate to={isAuthenticated ? '/' : '/login'} replace />} />
          </Routes>
        </div>
      </main>

      {/* Mini Player */}
      {!isAuthPage && isAuthenticated && currentTrack && !isExpanded && (
        <div
          className="fixed left-0 right-0 z-[50] px-3 fade-in-up"
          style={{ bottom: 'calc(max(env(safe-area-inset-bottom), 8px) + 65px)' }}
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
      )}

      {/* Full-Screen Player */}
      {isExpanded && currentTrack && (
        <div
          className="fixed inset-0 z-50 flex flex-col text-white overflow-hidden"
          onTouchStart={handlePlayerTouchStart}
          onTouchMove={handlePlayerTouchMove}
          onTouchEnd={handlePlayerTouchEnd}
          style={{
            height: '100dvh',
            transform: `translateY(${playerSwipeOffsetY}px)`,
            transition: playerSwipeDragging
              ? 'none'
              : (playerSwipeClosing
                ? 'transform 170ms cubic-bezier(0.22, 1, 0.36, 1)'
                : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)'),
            willChange: 'transform',
          }}>
          <div className="absolute inset-0">
            {playerArtwork ? (
              <>
                <img src={playerArtwork} className="w-full h-full object-cover blur-3xl scale-110 opacity-35" />
                <div className="absolute inset-0 player-overlay" />
              </>
            ) : (
              <div className="absolute inset-0 player-overlay" />
            )}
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

          <div className="relative z-[5] flex-1 flex items-center justify-center px-8 min-h-0">
            <div
              className="w-full max-w-[340px] aspect-square player-surface-strong rounded-[30px] flex items-center justify-center overflow-hidden"
              style={{
                animation: isPlaying ? 'xtmArtFloat 5.5s ease-in-out infinite' : 'none',
                willChange: 'transform',
              }}
            >
              {isRenderedClipTrack ? (
                <div className="w-full h-full flex items-center justify-center theme-soft">
                  <Icon name="content_cut" className="text-xtreme-green opacity-90" style={{ fontSize: 120 }} />
                </div>
              ) : playerArtwork ? (
                <img src={playerArtwork} alt={currentTrack.title} className="w-full h-full object-cover" />
              ) : (
                <Icon name="library_music" className="text-xtreme-green opacity-80" style={{ fontSize: 120 }} />
              )}
            </div>
          </div>

          <div className="relative z-[5] px-6 pb-16">
            <div className="flex items-end justify-between mb-5">
              <div className="min-w-0 flex-1 pr-4">
                <h2 className="text-2xl font-bold text-white truncate">{currentTrack.title}</h2>
                <p className="text-gray-400 text-base truncate">{isRenderedClipTrack ? renderedClipDurationLabel : currentTrack.channel}</p>
              </div>
              {!isRenderedClipTrack && (
                <div className="flex items-center gap-3 mb-1">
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

            <div className="flex items-center justify-between">
              <button className="w-11 h-11 rounded-full player-control text-gray-300 text-2xl hover:text-white transition-colors flex items-center justify-center"><Icon name="shuffle" /></button>
              <button onClick={prev} className="w-12 h-12 rounded-full player-control text-4xl active:opacity-50 transition-opacity flex items-center justify-center"><Icon name="skip_previous" /></button>
              <button onClick={togglePlay}
                className="w-16 h-16 rounded-full flex items-center justify-center shadow-[0_0_30px_rgba(100,132,255,0.4),inset_0_1px_0_rgba(255,255,255,0.25)] hover:scale-105 active:scale-95 transition-transform bg-gradient-to-br from-xtreme-blue to-[#6f8fff]">
                <Icon
                  name={isBuffering ? 'autorenew' : (isPlaying ? 'pause' : 'play_arrow')}
                  className={`text-white ${isBuffering ? 'text-3xl animate-spin' : 'text-4xl'}`}
                />
              </button>
              <button onClick={next} className="w-12 h-12 rounded-full player-control text-4xl active:opacity-50 transition-opacity flex items-center justify-center"><Icon name="skip_next" /></button>
              <button className="w-11 h-11 rounded-full player-control text-gray-300 text-2xl hover:text-white transition-colors flex items-center justify-center"><Icon name="repeat" /></button>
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

            {!isRenderedClipTrack && playerCommentsOpen && (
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
            )}
          </div>
        </div>
      )}

      {categoryManagerOpen && (
        <div className="fixed inset-0 z-[96] flex flex-col justify-end" onClick={closeCategoryManager}>
          <div className="absolute inset-0 bg-black/60" />
          <div
            className="relative liquid-glass-strong rounded-t-2xl p-5 pb-[calc(max(env(safe-area-inset-bottom),12px)+130px)] max-h-[85vh] overflow-y-auto"
            style={{
              transform: `translateY(${categorySheetSwipeY}px)`,
              transition: categorySheetDragging ? 'none' : 'transform 200ms ease-out',
            }}
            onClick={(e) => e.stopPropagation()}
            onTouchStart={onCategorySheetTouchStart}
            onTouchMove={onCategorySheetTouchMove}
            onTouchEnd={onCategorySheetTouchEnd}
            onTouchCancel={onCategorySheetTouchEnd}
          >
            <div className="w-12 h-1 rounded-full bg-white/20 mx-auto mb-4" />
            <h3 className="font-bold text-lg mb-4">Tus categorías</h3>
            {canCustomLibrary && (
            <div className="flex gap-2 mb-4">
              <input
                value={categoryNameInput}
                onChange={(e) => setCategoryNameInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void submitCategoryInput()}
                placeholder="Nombre de la nueva categoría..."
                className="flex-1 min-w-0 bg-[#222] rounded-lg px-4 py-3 border border-gray-700 focus:border-xtreme-green outline-none"
              />
              {editingCategoryId && (
                <button
                  onClick={cancelEditingCategory}
                  className="w-12 rounded-xl theme-soft flex items-center justify-center"
                  aria-label="Cancelar edición"
                >
                  <Icon name="close" className="text-xl" />
                </button>
              )}
              <button
                onClick={() => void submitCategoryInput()}
                disabled={!categoryNameInput.trim()}
                className="w-12 rounded-xl bg-xtreme-green text-black flex items-center justify-center disabled:opacity-50"
                aria-label={editingCategoryId ? 'Guardar nombre' : 'Agregar categoría'}
              >
                <Icon name={editingCategoryId ? 'edit' : 'add'} className="text-2xl" />
              </button>
            </div>
            )}
            {libraryCategories.length === 0 ? (
              <p className="text-center text-gray-600 text-sm py-4">No tienes categorías todavía</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {[...libraryCategories].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((c) => (
                  <div
                    key={c.id}
                    className={`flex items-center gap-1 pl-3 pr-1 py-1 rounded-full theme-soft border ${editingCategoryId === c.id ? 'ring-1 ring-xtreme-green' : ''}`}
                  >
                    <span className="text-sm font-semibold max-w-[140px] truncate">{c.name}</span>
                    {canCustomLibrary && (
                    <>
                    <button
                      onClick={() => startEditingCategory(c.id, c.name)}
                      className="w-6 h-6 rounded-full flex items-center justify-center text-gray-400 shrink-0"
                      aria-label="Editar categoría"
                    >
                      <Icon name="edit" className="text-sm" />
                    </button>
                    <button
                      onClick={() => void removeCategory(c.id)}
                      className="w-6 h-6 rounded-full flex items-center justify-center text-red-300 shrink-0"
                      aria-label="Eliminar categoría"
                    >
                      <Icon name="close" className="text-base" />
                    </button>
                    </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Player action menu (more_vert) */}
      {playerMenuOpen && currentTrack && (
        <div className="fixed inset-0 z-[95] flex flex-col justify-end">
          <div className="absolute inset-0 bg-black/60" onClick={() => setPlayerMenuOpen(false)} />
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
      )}

      {/* Player playlist dialog */}
      {playerPlaylistOpen && currentTrack && (
        <div className="fixed inset-0 z-[95] flex flex-col justify-end">
          <div className="absolute inset-0 bg-black/60" onClick={() => setPlayerPlaylistOpen(false)} />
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
      )}

      {playerToast && (
        <div className="fixed bottom-36 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[70] fade-in-up">
          {playerToast}
        </div>
      )}

      {notifOpen && (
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
                  {canShare && n.type === 'PLAYLIST_SHARED' && n.payload?.shareId && (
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
                  {n.payload?.promotionId && n.payload?.action !== 'promotion:release' && (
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
                  {n.payload?.action === 'promotion:release' && n.payload?.purchaseId && (
                    <div className="flex items-center gap-2 mt-3">
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          void handlePromotionDecision(n, 'release')
                        }}
                        className="btn-base btn-primary px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1 disabled:opacity-60"
                        disabled={promotionDecisionLoadingId === `release:${String(n.id)}` || promotionDecisionLoadingId === `reject:${String(n.id)}`}
                      >
                        <Icon name="lock_open" className="text-[14px]" />
                        <span>{promotionDecisionLoadingId === `release:${String(n.id)}` ? 'Liberando...' : 'Liberar'}</span>
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          void handlePromotionDecision(n, 'reject')
                        }}
                        className="px-3 py-1.5 rounded-lg bg-[#2a2a2f] text-gray-200 text-xs font-bold disabled:opacity-60"
                        disabled={promotionDecisionLoadingId === `release:${String(n.id)}` || promotionDecisionLoadingId === `reject:${String(n.id)}`}
                      >
                        {promotionDecisionLoadingId === `reject:${String(n.id)}` ? 'Rechazando...' : 'Rechazar'}
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {promotionPreview && (
        <div className="fixed inset-0 z-[58] flex flex-col justify-end">
          <div
            className="absolute inset-0 bg-black/65"
            onClick={() => {
              resetPromotionSwipe()
              setPromotionPreview(null)
            }}
          />
          <div
            className={`relative w-full mb-0 rounded-t-[26px] liquid-glass-strong border border-white/10 overflow-hidden ${promotionSwipeClosing ? '' : 'promotion-sheet-in'}`}
            style={{
              transform: `translateY(${promotionSwipeOffsetY}px)`,
              transition: promotionSwipeDragging ? 'none' : 'transform 180ms ease-out',
              willChange: 'transform',
            }}
            onTouchStart={handlePromotionTouchStart}
            onTouchMove={handlePromotionTouchMove}
            onTouchEnd={handlePromotionTouchEnd}
            onTouchCancel={handlePromotionTouchEnd}
          >
            <div className="p-4 border-b border-white/10 flex items-center justify-between">
              <button
                className="w-11 h-11 rounded-full theme-soft flex items-center justify-center"
                onClick={() => closePromotionPreviewWithSwipe()}
              >
                <Icon name="arrow_back" className="text-[24px]" />
              </button>
              <button
                className="w-11 h-11 rounded-full theme-soft flex items-center justify-center"
                onClick={() => closePromotionPreviewWithSwipe()}
              >
                <Icon name="close" className="text-[22px]" />
              </button>
            </div>
            <div className="p-5 pb-[calc(max(env(safe-area-inset-bottom),8px)+90px)] max-h-[calc(100dvh-120px)] overflow-y-auto no-scrollbar">
              <div className="rounded-2xl theme-surface border border-white/10 overflow-hidden">
                {promotionPreview.coverUrl ? (
                  <div className="w-full h-44 theme-soft flex items-center justify-center">
                    <img src={promotionPreview.coverUrl} alt={promotionPreview.title} className="w-full h-full object-contain" />
                  </div>
                ) : (
                  <div className="w-full h-44 flex items-center justify-center theme-soft">
                    <Icon name="campaign" className="text-xtreme-green text-[56px]" />
                  </div>
                )}
                <div className="p-4">
                  <p className="text-xs uppercase tracking-widest text-gray-400 mb-2">Nueva Pista promocial</p>
                  <h3 className="text-2xl font-black leading-tight">{promotionPreview.title}</h3>
                  <p className="mt-2 text-sm text-gray-300">
                    DJ: {promotionPreview.djUser.name} {promotionPreview.djUser.lastName}
                    {promotionPreview.djUser.username ? ` · @${promotionPreview.djUser.username}` : ''}
                  </p>
                  <p className="mt-1 text-xs text-gray-400">
                    Lanzamiento: {new Date(promotionPreview.releaseDate).toLocaleDateString()}
                    {promotionPreview.endDate ? ` · Finaliza: ${new Date(promotionPreview.endDate).toLocaleDateString()}` : ''}
                  </p>
                  <div className="mt-4 rounded-xl theme-soft border border-white/10 p-3">
                    <p className="text-xs text-gray-400 uppercase tracking-wider mb-1">Pistas promocionadas</p>
                    <div className="space-y-2">
                      {(promotionPreview.tracks && promotionPreview.tracks.length ? promotionPreview.tracks : [promotionPreview.track]).map((track, index) => (
                        <div key={`${track.id || 'track'}_${index}`} className="flex items-center gap-3">
                          <div className="w-11 h-11 rounded-lg theme-soft flex items-center justify-center overflow-hidden">
                            {track.thumbnail ? (
                              <img src={track.thumbnail} alt={track.title} className="w-full h-full object-cover" />
                            ) : (
                              <Icon name="music_note" className="text-xtreme-green" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="font-semibold truncate">{track.title}</p>
                            <p className="text-xs text-gray-400 truncate">{track.durationRaw || '0:00'} · Solo lectura</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {canBuyPromotions && promotionPreview.purchase?.status === 'RELEASED' && (
                    <div className="mt-4">
                      <p className="text-sm font-semibold text-xtreme-green">Disponible en Pistas de DJ.</p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <div
        className={`fixed inset-0 z-[85] transition-all duration-300 ${settingsOpen ? 'pointer-events-auto' : 'pointer-events-none'}`}
      >
        <button
          aria-label="Cerrar configuración"
          className={`absolute inset-0 transition-opacity duration-300 ${settingsOpen ? 'bg-black/50 opacity-100' : 'bg-black/0 opacity-0'}`}
          onClick={() => {
            setSettingsOpen(false)
            setSettingsView('main')
          }}
        />
        <aside
          className={`absolute right-0 top-[56px] h-[calc(100dvh-56px)] w-[84%] max-w-[320px] liquid-glass-strong border-l border-white/10 p-3 overflow-y-auto no-scrollbar transition-transform duration-300 ease-out ${settingsOpen ? 'translate-x-0' : 'translate-x-full'}`}
        >
          {settingsView === 'main' ? (
            <div className="space-y-2">
              {canChangeTheme && (
              <button
                onClick={() => setSettingsView('themes')}
                className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center justify-between"
              >
                <span className="flex items-center gap-2">
                  <Icon name="palette" className="text-base" />
                  Cambiar tema
                </span>
                <Icon name="chevron_right" className="text-base" />
              </button>
              )}
              <button
                onClick={() => {
                  openProfileEditor()
                }}
                className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
              >
                <Icon name="person" className="text-base" />
                Editar perfil
              </button>
              {canCustomLibrary && (
                <button
                  onClick={() => {
                    setSettingsOpen(false)
                    setSettingsView('main')
                    setCategoryManagerOpen(true)
                  }}
                  className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
                >
                  <Icon name="label" className="text-base" />
                  Biblioteca Personalizada
                </button>
              )}
              {hasPermission('user_mfa') && (
              <button
                onClick={() => void openMfaSettings()}
                className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center justify-between"
              >
                <span className="flex items-center gap-2">
                  <Icon name="shield" className="text-base" />
                  Seguridad MFA
                </span>
                <Icon name="chevron_right" className="text-base" />
              </button>
              )}
              {hasPermission('user_manage_sessions') && (
                <button
                  onClick={() => void openSessionsSettings()}
                  className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center justify-between"
                >
                  <span className="flex items-center gap-2">
                    <Icon name="devices" className="text-base" />
                    Sesiones activas
                  </span>
                  <Icon name="chevron_right" className="text-base" />
                </button>
              )}
              {!isAdmin && hasPermission('user_membership') && (
                <button
                  onClick={() => openMembershipSettings()}
                  className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center justify-between"
                >
                  <span className="flex items-center gap-2">
                    <Icon name="workspace_premium" className="text-base" />
                    Membresía
                  </span>
                  <Icon name="chevron_right" className="text-base" />
                </button>
              )}
              {hasPermission('gen_users_list') && (
                <button
                  onClick={() => {
                    setSettingsOpen(false)
                    setSettingsView('main')
                    navigate('/admin/users')
                  }}
                  className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
                >
                  <Icon name="groups" className="text-base" />
                  Usuarios
                </button>
              )}
              {hasPermission('gen_permissions_admin') && (
                <button
                  onClick={() => {
                    setSettingsOpen(false)
                    setSettingsView('main')
                    navigate('/admin/permissions')
                  }}
                  className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
                >
                  <Icon name="key" className="text-base" />
                  Permisos
                </button>
              )}
              {hasPermission('gen_billing_rate_list') && (
                <button
                  onClick={() => {
                    setSettingsOpen(false)
                    setSettingsView('main')
                    navigate('/admin/billing-rates')
                  }}
                  className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
                >
                  <Icon name="currency_exchange" className="text-base" />
                  Tasas de cambio
                </button>
              )}
              {hasPermission('gen_bank_account_list') && (
                <button
                  onClick={() => {
                    setSettingsOpen(false)
                    setSettingsView('main')
                    navigate('/admin/bank-accounts')
                  }}
                  className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
                >
                  <Icon name="account_balance" className="text-base" />
                  Cuentas bancarias
                </button>
              )}
              {hasPermission('gen_currency_list') && (
                <button
                  onClick={() => {
                    setSettingsOpen(false)
                    setSettingsView('main')
                    navigate('/admin/currencies')
                  }}
                  className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
                >
                  <Icon name="payments" className="text-base" />
                  Monedas
                </button>
              )}
              {hasPermission('gen_bank_list') && (
                <button
                  onClick={() => {
                    setSettingsOpen(false)
                    setSettingsView('main')
                    navigate('/admin/banks')
                  }}
                  className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
                >
                  <Icon name="account_balance_wallet" className="text-base" />
                  Bancos
                </button>
              )}
              {hasPermission('gen_app_versions_view') && (
                <button
                  onClick={() => {
                    setSettingsOpen(false)
                    setSettingsView('main')
                    navigate('/admin/app-versions')
                  }}
                  className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
                >
                  <Icon name="new_releases" className="text-base" />
                  Versiones App
                </button>
              )}
              {hasPermission('dj_promotion_view') && (
                <button
                  onClick={() => {
                    setSettingsOpen(false)
                    setSettingsView('main')
                    navigate('/dj/promotions')
                  }}
                  className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
                >
                  <Icon name="campaign" className="text-base" />
                  Promociones DJ
                </button>
              )}
              <button
                onClick={() => {
                  setSettingsOpen(false)
                  setSettingsView('main')
                  handleLogout()
                }}
                className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] text-red-300 hover:bg-white/5 flex items-center gap-2"
              >
                <Icon name="logout" className="text-base" />
                Cerrar sesión
              </button>
            </div>
          ) : settingsView === 'themes' ? (
            <div className="space-y-2">
              <button
                onClick={() => setSettingsView('main')}
                className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
              >
                <Icon name="arrow_back" className="text-base" />
                Atrás
              </button>
              {THEMES.map((t) => (
                <button
                  key={t.id}
                  onClick={() => {
                    setTheme(t.id)
                    setSettingsOpen(false)
                    setSettingsView('main')
                  }}
                  className={`w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] ${theme === t.id ? 'bg-white/10 text-white' : 'theme-text-secondary hover:bg-white/5 hover:text-white'}`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          ) : settingsView === 'mfa' ? (
            <div className="w-full min-w-0 space-y-3 overflow-x-hidden">
              <button
                onClick={() => {
                  setSettingsView('main')
                  setMfaError('')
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
          ) : settingsView === 'membership' ? (
            <div className="space-y-3">
              <button
                onClick={() => {
                  setSettingsView('main')
                  setMembershipError('')
                  setMembershipMessage('')
                }}
                className="w-full text-left px-3 py-3 rounded-lg transition-all duration-200 ease-out active:scale-[0.985] theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
              >
                <Icon name="arrow_back" className="text-base" />
                Atrás
              </button>
              <div className="px-3">
                <h3 className="font-bold text-lg">Membresía</h3>
                <p className="text-xs theme-text-muted mt-1">
                  Registra los datos de tu pago mensual para que administración valide tu acceso.
                </p>
              </div>
              <div className="mx-3 max-w-full min-w-0 rounded-2xl theme-soft border border-white/10 p-4 space-y-3 overflow-hidden">
                {membershipMessage && <p className="text-sm text-xtreme-green font-semibold">{membershipMessage}</p>}
                {membershipError && <p className="text-sm text-red-300 font-semibold">{membershipError}</p>}
                <div className="min-w-0">
                  <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Fecha de pago</label>
                  <input
                    type="date"
                    value={membershipForm.paymentDate}
                    onChange={(e) => setMembershipForm((prev) => ({ ...prev, paymentDate: e.target.value }))}
                    className="mt-1 block w-full max-w-full min-w-0 box-border theme-surface border rounded-xl px-4 py-3 text-sm outline-none focus:border-xtreme-green transition-colors"
                  />
                </div>
                <div className="min-w-0">
                  <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Banco</label>
                  <input
                    type="text"
                    value={membershipForm.bankName}
                    onChange={(e) => setMembershipForm((prev) => ({ ...prev, bankName: e.target.value }))}
                    placeholder="Banco"
                    maxLength={80}
                    className="mt-1 block w-full max-w-full min-w-0 box-border theme-surface border rounded-xl px-4 py-3 text-sm outline-none focus:border-xtreme-green transition-colors"
                  />
                </div>
                <div className="min-w-0">
                  <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Monto</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={membershipForm.amount}
                    onChange={(e) => setMembershipForm((prev) => ({ ...prev, amount: e.target.value }))}
                    placeholder="0.00"
                    className="mt-1 block w-full max-w-full min-w-0 box-border theme-surface border rounded-xl px-4 py-3 text-sm outline-none focus:border-xtreme-green transition-colors"
                  />
                </div>
                <div className="min-w-0">
                  <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Referencia</label>
                  <input
                    type="text"
                    value={membershipForm.referenceNo}
                    onChange={(e) => setMembershipForm((prev) => ({ ...prev, referenceNo: e.target.value }))}
                    placeholder="Referencia bancaria"
                    maxLength={80}
                    className="mt-1 block w-full max-w-full min-w-0 box-border theme-surface border rounded-xl px-4 py-3 text-sm outline-none focus:border-xtreme-green transition-colors"
                  />
                </div>
                <button
                  onClick={() => void submitMembershipPayment()}
                  disabled={membershipLoading}
                  className="w-full max-w-full min-w-0 box-border btn-base btn-primary py-3 rounded-xl disabled:opacity-60"
                >
                  {membershipLoading ? 'Enviando...' : 'Enviar pago'}
                </button>
              </div>
              <div className="mx-3 max-w-full min-w-0 rounded-2xl theme-soft border border-white/10 p-4 overflow-hidden">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <h4 className="text-sm font-bold">Historial de membresía</h4>
                  {membershipHistoryLoading && (
                    <div className="w-4 h-4 border-2 border-xtreme-green border-t-transparent rounded-full animate-spin" />
                  )}
                </div>
                {!membershipHistoryLoading && membershipRequests.length === 0 ? (
                  <p className="text-xs theme-text-muted">Aún no has registrado pagos de membresía.</p>
                ) : (
                  <div className="space-y-2 max-h-[240px] overflow-y-auto no-scrollbar pr-1">
                    {membershipRequests.map((request) => {
                      const statusMeta =
                        request.status === 'APPROVED'
                          ? { label: 'Aprobada', cls: 'text-emerald-300 bg-emerald-500/15 border-emerald-400/25' }
                          : request.status === 'REJECTED'
                            ? { label: 'Rechazada', cls: 'text-red-300 bg-red-500/15 border-red-400/25' }
                            : { label: 'Pendiente', cls: 'text-amber-300 bg-amber-500/15 border-amber-400/25' }
                      return (
                        <div key={request.id} className="rounded-xl theme-surface border border-white/10 p-3 min-w-0 overflow-hidden">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-sm font-semibold truncate">
                                {request.bankName} · ${Number(request.amount || 0).toFixed(2)}
                              </p>
                              <p className="text-xs theme-text-muted truncate">
                                {new Date(request.paymentDate).toLocaleDateString()} · Ref: {request.referenceNo}
                              </p>
                            </div>
                            <span className={`shrink-0 text-[11px] font-bold px-2 py-1 rounded-full border ${statusMeta.cls}`}>
                              {statusMeta.label}
                            </span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <button
                onClick={() => {
                  setSettingsView('main')
                  setSessionsError('')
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
          )}
        </aside>
      </div>

      {sessionExpiredOpen && (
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
      )}

      {/* Bottom Navigation */}
      {!isAuthPage && isAuthenticated && (
        <nav
          className={`fixed left-0 right-0 z-[60] px-3 pb-0 pt-1 liquid-nav bottom-[max(env(safe-area-inset-bottom),8px)] transition-opacity ${downloadBusy ? 'opacity-50 pointer-events-none' : ''}`}
          aria-disabled={downloadBusy}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="h-[62px] rounded-[24px] theme-nav-panel flex items-center">
            {NAV.map(item => {
              const isNavActive = item.to === '/' ? activeNavPath === '/' : activeNavPath.startsWith(item.to)
              return (
                <Link key={item.to} to={item.to}
                  draggable={false}
                  onContextMenu={(e) => e.preventDefault()}
                  onMouseUp={(e) => (e.currentTarget as HTMLAnchorElement).blur()}
                  onTouchEnd={(e) => {
                    const target = e.currentTarget as HTMLAnchorElement
                    window.setTimeout(() => target.blur(), 0)
                  }}
                  className={`mx-1 flex-1 flex flex-col items-center justify-center rounded-xl h-[52px] transition-all duration-250 ease-out active:scale-[0.97]
                   ${isNavActive
                      ? 'theme-nav-active'
                      : 'text-gray-500 hover:text-gray-200 hover:bg-white/[0.04] hover:-translate-y-[1px] hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_8px_14px_rgba(0,0,0,0.22)]'}`
                  }>
                  <Icon name={item.icon} className="text-[22px]" />
                  <span className="text-[10px] font-semibold">{item.label}</span>
                </Link>
              )
            })}
          </div>
        </nav>
      )}
    </div>
  )
}
