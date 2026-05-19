import { useEffect, useRef, useState } from 'react'
import { Routes, Route, NavLink, useLocation, Navigate, useNavigate } from 'react-router-dom'
import { usePlayerStore } from './stores/playerStore'
import { useLibraryStore } from './stores/libraryStore'
import { useAuthStore } from './stores/authStore'
import { cacheTracksInBackground } from './audioCache'
import { useLocalStore } from './stores/localStore'
import Home from './views/Home'
import Search from './views/Search'
import Library from './views/Library'
import Mixer from './views/Mixer'
import AdminUsers from './views/AdminUsers'
import PlaylistDetail from './views/PlaylistDetail'
import Login from './views/Login'
import Register from './views/Register'
import ChangePassword from './views/ChangePassword'
import ForgotPassword from './views/ForgotPassword'
import ResetPassword from './views/ResetPassword'
import { getEffectiveTrackBpm } from './utils/bpmStore'
import BpmEditorSheet from './components/BpmEditorSheet'

const Icon = ({ name, className = '', style }: { name: string; className?: string; style?: React.CSSProperties }) => (
  <span className={`material-icons ${className}`} style={style}>{name}</span>
)
const MIX_KEYS = ['1A', '2A', '3A', '4A', '5A', '6A', '7A', '8A', '1B', '2B', '3B', '4B']
const DEFAULT_BPM = 120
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

const formatTime = (s: number) => {
  if (!s || isNaN(s)) return '0:00'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec < 10 ? '0' : ''}${sec}`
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
  const hasHydrated = useAuthStore(s => s.hasHydrated)
  const mustChangePassword = useAuthStore(s => s.user?.mustChangePassword)
  const authUser = useAuthStore(s => s.user)
  const updateUsername = useAuthStore(s => s.updateUsername)
  const logout = useAuthStore(s => s.logout)
  const isAdmin = useAuthStore(s => s.isAdmin())
  const fetchLibrary = useLibraryStore(s => s.fetchLibrary)
  const notifications = useLibraryStore(s => s.notifications)
  const fetchNotifications = useLibraryStore(s => s.fetchNotifications)
  const markNotificationRead = useLibraryStore(s => s.markNotificationRead)
  const respondShare = useLibraryStore(s => s.respondShare)
  const fetchSharedPlaylists = useLibraryStore(s => s.fetchSharedPlaylists)
  const clearLibrarySession = useLibraryStore(s => s.clearSessionData)

  const currentTrack = usePlayerStore(s => s.currentTrack)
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
  const setTrackBpm = usePlayerStore(s => s.setTrackBpm)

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
  const [playerBpmEditor, setPlayerBpmEditor] = useState<{ trackId: string; bpm: number } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsView, setSettingsView] = useState<'main' | 'themes'>('main')
  const [showProfileEdit, setShowProfileEdit] = useState(false)
  const [profileUsername, setProfileUsername] = useState('')
  const [isOffline, setIsOffline] = useState(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  )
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
  const profileSheetRef = useRef<HTMLDivElement | null>(null)

  const showPlayerToast = (msg: string) => {
    setPlayerToast(msg)
    setTimeout(() => setPlayerToast(''), 2200)
  }

  const profileRoleLabel =
    authUser?.role === 'ADMINISTRADOR'
      ? 'Administrador'
      : authUser?.role === 'DJ'
        ? 'DJ'
        : authUser?.role === 'INSTRUCTOR'
          ? 'Instructor'
          : 'Sin rol'

  const openProfileEditor = () => {
    setSettingsOpen(false)
    setSettingsView('main')
    setProfileUsername((authUser?.username || '').toLowerCase())
    setShowProfileEdit(true)
  }

  const saveProfileUsername = async () => {
    const username = profileUsername.trim().toLowerCase()
    if (!username) {
      showPlayerToast('Username requerido')
      return
    }
    try {
      await updateUsername(username)
      setShowProfileEdit(false)
      showPlayerToast('Perfil actualizado')
    } catch (error: any) {
      showPlayerToast(error?.message || 'No se pudo actualizar username')
    }
  }

  const isTrackMatchId = (track: { id?: string; trackId?: string } | null | undefined, trackId: string) =>
    !!track && (track.id === trackId || track.trackId === trackId)

  const showEditBpm = (trackId: string, bpm = DEFAULT_BPM) => {
    if (!trackId) return
    setPlayerMenuOpen(false)
    window.setTimeout(() => setPlayerBpmEditor({ trackId, bpm }), 0)
  }

  const updateBpm = (trackId: string, bpm: number) => {
    if (!currentTrack || !isTrackMatchId(currentTrack, trackId)) return
    setTrackBpm(currentTrack, bpm)
    showPlayerToast(`BPM actualizado a ${bpm}`)
  }

  // Fetch library on auth
  useEffect(() => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return
    if (isAuthenticated) {
      fetchLibrary()
      fetchNotifications()
      fetchSharedPlaylists()
    }
  }, [isAuthenticated])

  useEffect(() => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return
    if (!isAuthenticated) return
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      fetchNotifications()
    }, 15000)
    return () => clearInterval(timer)
  }, [isAuthenticated, fetchNotifications])

  useEffect(() => {
    // Keep auth screens with original look; apply custom themes only after login.
    document.documentElement.setAttribute('data-theme', isAuthenticated ? theme : 'dark')
  }, [theme, isAuthenticated])

  useEffect(() => {
    try {
      localStorage.setItem(THEME_KEY, theme)
    } catch {
      // ignore
    }
  }, [theme])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const syncOnlineStatus = () => setIsOffline(!navigator.onLine)
    syncOnlineStatus()
    window.addEventListener('online', syncOnlineStatus)
    window.addEventListener('offline', syncOnlineStatus)
    return () => {
      window.removeEventListener('online', syncOnlineStatus)
      window.removeEventListener('offline', syncOnlineStatus)
    }
  }, [])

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
  const isRenderedClipTrack = !!currentTrack && (
    currentTrack.id?.startsWith('rendered_mix_') ||
    ((currentTrack.url || '').includes('/mixer/') && (currentTrack.url || '').includes('/rendered-stream')) ||
    currentTrack.channel === 'Render bucket'
  )
  const renderedClipDurationLabel = `Duración ${formatTime(duration || 0)}`
  const hasMiniPlayer = !!currentTrack && !isExpanded

  const handleLogout = () => {
    stopAndClose()
    clearLibrarySession()
    clearLocalUserData()
    try {
      localStorage.removeItem('xtreme-auth')
      localStorage.removeItem('xtreme-local-storage')
      localStorage.removeItem('xtreme-recent')
      localStorage.removeItem('xtreme-offline-track-keys')
    } catch {
      // ignore storage cleanup errors
    }
    logout()
    navigate('/login')
  }

  const handleClosePlayer = () => {
    stopAndClose()
  }

  useEffect(() => {
    if (!showProfileEdit) return
    setShowProfileEdit(false)
  }, [location.pathname])

  useEffect(() => {
    if (!showProfileEdit) return
    const closeOnSearchFocus = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null
      if (!(target instanceof HTMLInputElement)) return
      const placeholder = (target.placeholder || '').toLowerCase()
      const isSearchInput = target.type === 'search' || placeholder.includes('buscar') || placeholder.includes('search')
      if (!isSearchInput) return
      setShowProfileEdit(false)
    }
    const closeOnSearchTyping = (event: Event) => {
      const target = event.target as HTMLElement | null
      if (!(target instanceof HTMLInputElement)) return
      const placeholder = (target.placeholder || '').toLowerCase()
      const isSearchInput = target.type === 'search' || placeholder.includes('buscar') || placeholder.includes('search')
      if (!isSearchInput) return
      if (!target.value?.length) return
      setShowProfileEdit(false)
    }
    document.addEventListener('focusin', closeOnSearchFocus)
    document.addEventListener('input', closeOnSearchTyping)
    return () => {
      document.removeEventListener('focusin', closeOnSearchFocus)
      document.removeEventListener('input', closeOnSearchTyping)
    }
  }, [showProfileEdit])

  useEffect(() => {
    if (!showProfileEdit) return
    const closeOnOutsideTap = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (profileSheetRef.current?.contains(target)) return
      setShowProfileEdit(false)
    }
    document.addEventListener('mousedown', closeOnOutsideTap)
    document.addEventListener('touchstart', closeOnOutsideTap, { passive: true })
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideTap)
      document.removeEventListener('touchstart', closeOnOutsideTap)
    }
  }, [showProfileEdit])

  const unreadCount = notifications.filter(n => !n.isRead).length
  const pendingNotifications = notifications.filter(n => !n.isRead)

  const handleShareResponse = async (notification: any, action: 'accept' | 'reject') => {
    const shareId = notification?.payload?.shareId
    if (!shareId) return

    try {
      await respondShare(shareId, action)
      await markNotificationRead(notification.id)

      if (action === 'accept') {
        await fetchSharedPlaylists()
        const shared = useLibraryStore.getState().sharedPlaylists.find((s) => s.id === shareId)
        if (shared) {
          void cacheTracksInBackground(shared.tracks, 40)
        }
        showPlayerToast('Playlist compartida aceptada')
      } else {
        showPlayerToast('Playlist compartida rechazada')
      }
    } catch {
      showPlayerToast('No se pudo procesar la notificación')
    } finally {
      setNotifOpen(false)
    }
  }

  const handleNotificationOpen = async (notification: any) => {
    try {
      await markNotificationRead(notification.id)
    } catch { }

    const payload = notification?.payload || {}
    if (notification?.type === 'PLAYLIST_SHARED' && payload?.shareId) {
      await fetchSharedPlaylists()
      navigate('/library', { state: { openSharedPlaylistId: String(payload.shareId) } })
      setNotifOpen(false)
      return
    }

    if (payload?.djSoldShareId || payload?.djSoldPlaylistId) {
      await useLibraryStore.getState().fetchDjSharedPlaylists()
      navigate('/library', {
        state: {
          openDjSharedId: payload.djSoldShareId ? String(payload.djSoldShareId) : undefined,
          openDjPlaylistId: payload.djSoldPlaylistId ? String(payload.djSoldPlaylistId) : undefined,
        },
      })
      setNotifOpen(false)
      return
    }

    setNotifOpen(false)
  }

  const NAV = [
    { to: '/', icon: 'home', label: 'Inicio' },
    { to: '/search', icon: 'search', label: 'Buscar' },
    { to: '/mixer', icon: 'graphic_eq', label: 'DJ Mix' },
    { to: '/library', icon: 'library_music', label: 'Biblioteca' },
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
            <button ref={notifButtonRef} className="text-xtreme-green animate-pulse" onClick={() => setNotifOpen(v => !v)}>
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
              className="theme-text-secondary hover:text-white transition-colors"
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
      {/* Routes */}
      <main
        className={`flex-1 overflow-y-auto overflow-x-hidden no-scrollbar overscroll-contain ${!isAuthPage && isAuthenticated ? 'pt-[56px]' : ''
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
            <Route path="/register" element={<Register />} />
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
              element={<RequireAuth>{mustChangePassword ? <Navigate to="/change-password" replace /> : <Home />}</RequireAuth>}
            />
            <Route
              path="/search"
              element={<RequireAuth>{mustChangePassword ? <Navigate to="/change-password" replace /> : <Search />}</RequireAuth>}
            />
            <Route
              path="/mixer"
              element={<RequireAuth>{mustChangePassword ? <Navigate to="/change-password" replace /> : <Mixer />}</RequireAuth>}
            />
            <Route
              path="/library"
              element={<RequireAuth>{mustChangePassword ? <Navigate to="/change-password" replace /> : <Library />}</RequireAuth>}
            />
            <Route
              path="/admin/users"
              element={
                <RequireAuth>
                  {mustChangePassword
                    ? <Navigate to="/change-password" replace />
                    : (isAdmin ? <AdminUsers /> : <Navigate to="/" replace />)}
                </RequireAuth>
              }
            />
            <Route
              path="/playlist/:id"
              element={<RequireAuth>{mustChangePassword ? <Navigate to="/change-password" replace /> : <PlaylistDetail />}</RequireAuth>}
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
        <div className="fixed inset-0 z-50 flex flex-col text-white overflow-hidden"
          style={{ height: '100dvh' }}>
          <div className="absolute inset-0">
            {currentTrack.thumbnail ? (
              <>
                <img src={currentTrack.thumbnail} className="w-full h-full object-cover blur-3xl scale-110 opacity-35" />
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

          <div className="relative flex-1 flex items-center justify-center px-8 min-h-0">
            <div className="w-full max-w-[340px] aspect-square player-surface-strong rounded-[30px] flex items-center justify-center overflow-hidden">
              {isRenderedClipTrack ? (
                <div className="w-full h-full flex items-center justify-center theme-soft">
                  <Icon name="content_cut" className="text-xtreme-green opacity-90" style={{ fontSize: 120 }} />
                </div>
              ) : currentTrack.thumbnail ? (
                <img src={currentTrack.thumbnail} alt={currentTrack.title} className="w-full h-full object-cover" />
              ) : (
                <Icon name="library_music" className="text-xtreme-green opacity-80" style={{ fontSize: 120 }} />
              )}
            </div>
          </div>

          <div className="relative px-6 pb-16">
            <div className="flex items-end justify-between mb-5">
              <div className="min-w-0 flex-1 pr-4">
                <h2 className="text-2xl font-bold text-white truncate">{currentTrack.title}</h2>
                <p className="text-gray-400 text-base truncate">{isRenderedClipTrack ? renderedClipDurationLabel : currentTrack.channel}</p>
              </div>
              {!isRenderedClipTrack && (
                <button onClick={() => { toggleLike(currentTrack) }}
                  className={`text-3xl mb-1 transition-colors ${isLiked(currentTrack.id) ? 'text-xtreme-green' : 'text-gray-500'}`}>
                  <Icon name={isLiked(currentTrack.id) ? 'favorite' : 'favorite_border'} />
                </button>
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
                <Icon name={isPlaying ? 'pause' : 'play_arrow'} className="text-white text-4xl" />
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
          </div>
        </div>
      )}

      {/* Player action menu (more_vert) */}
      {playerMenuOpen && currentTrack && (
        <div className="fixed inset-0 z-[95] flex flex-col justify-end">
          <div className="absolute inset-0 bg-black/60" onClick={() => setPlayerMenuOpen(false)} />
          <div className="relative liquid-glass-strong rounded-t-2xl text-white py-3 pb-[calc(max(env(safe-area-inset-bottom),12px)+76px)]">
            {([
              { icon: 'playlist_add', label: 'Agregar a Playlist', action: () => { setPlayerMenuOpen(false); setTimeout(() => setPlayerPlaylistOpen(true), 50) } },
              { icon: 'queue_music', label: 'Agregar a cola', action: () => { usePlayerStore.setState(s => ({ queue: [...s.queue, { ...currentTrack }] })); setPlayerMenuOpen(false); showPlayerToast('Añadida a la cola') } },
              { icon: isLiked(currentTrack.id) ? 'favorite' : 'favorite_border', label: isLiked(currentTrack.id) ? 'Quitar de Me Gusta' : 'Guardar en Me Gusta', action: () => { toggleLike(currentTrack); setPlayerMenuOpen(false) } },
              {
                icon: 'tune',
                label: 'Enviar a DJ Mix',
                action: () => {
                  const bpm = getEffectiveTrackBpm(currentTrack, DEFAULT_BPM)
                  setMixerQueue(prev => {
                    if (prev.some(p => p.id === currentTrack.id)) return prev
                    return [
                      ...prev,
                      {
                        ...currentTrack,
                        bpm,
                        key: MIX_KEYS[Math.floor(Math.random() * MIX_KEYS.length)],
                      },
                    ]
                  })
                  setPlayerMenuOpen(false)
                  showPlayerToast('Enviada al DJ Mix')
                },
              },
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
        <div className="fixed bottom-28 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[70] fade-in-up">
          {playerToast}
        </div>
      )}

      <BpmEditorSheet
        open={!!playerBpmEditor}
        title="Editar BPM"
        subtitle={currentTrack?.title || ''}
        initialBpm={playerBpmEditor?.bpm || getEffectiveTrackBpm(currentTrack, DEFAULT_BPM)}
        onClose={() => setPlayerBpmEditor(null)}
        onSave={(bpm) => {
          if (!playerBpmEditor) return
          updateBpm(playerBpmEditor.trackId, bpm)
          setPlayerBpmEditor(null)
        }}
      />

      {notifOpen && (
        <div ref={notifPanelRef} className="fixed top-[56px] right-2 left-2 sm:left-auto sm:w-[390px] theme-dropdown-layer liquid-glass-strong rounded-2xl shadow-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-gray-800 flex items-center justify-between">
            <p className="font-bold">Notificaciones</p>
            <button className="text-gray-400 hover:text-white" onClick={() => setNotifOpen(false)}>
              <Icon name="close" />
            </button>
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
                  {n.type === 'PLAYLIST_SHARED' && n.payload?.shareId && (
                    <div className="flex items-center gap-2 mt-3">
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleShareResponse(n, 'accept')
                        }}
                        className="btn-base btn-primary px-3 py-1.5 rounded-lg text-xs font-bold"
                      >
                        Aceptar
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleShareResponse(n, 'reject')
                        }}
                        className="px-3 py-1.5 rounded-lg bg-[#2a2a2f] text-gray-200 text-xs font-bold"
                      >
                        Rechazar
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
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
              <button
                onClick={() => setSettingsView('themes')}
                className="w-full text-left px-3 py-3 rounded-lg transition-colors theme-text-secondary hover:bg-white/5 hover:text-white flex items-center justify-between"
              >
                <span className="flex items-center gap-2">
                  <Icon name="palette" className="text-base" />
                  Cambiar tema
                </span>
                <Icon name="chevron_right" className="text-base" />
              </button>
              <button
                onClick={() => {
                  openProfileEditor()
                }}
                className="w-full text-left px-3 py-3 rounded-lg transition-colors theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
              >
                <Icon name="person" className="text-base" />
                Editar perfil
              </button>
              {isAdmin && (
                <button
                  onClick={() => {
                    setSettingsOpen(false)
                    setSettingsView('main')
                    navigate('/admin/users')
                  }}
                  className="w-full text-left px-3 py-3 rounded-lg transition-colors theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
                >
                  <Icon name="groups" className="text-base" />
                  Usuarios
                </button>
              )}
              <button
                onClick={() => {
                  setSettingsOpen(false)
                  setSettingsView('main')
                  handleLogout()
                }}
                className="w-full text-left px-3 py-3 rounded-lg transition-colors text-red-300 hover:bg-white/5 flex items-center gap-2"
              >
                <Icon name="logout" className="text-base" />
                Cerrar sesión
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <button
                onClick={() => setSettingsView('main')}
                className="w-full text-left px-3 py-3 rounded-lg transition-colors theme-text-secondary hover:bg-white/5 hover:text-white flex items-center gap-2"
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
                  className={`w-full text-left px-3 py-3 rounded-lg transition-colors ${theme === t.id ? 'bg-white/10 text-white' : 'theme-text-secondary hover:bg-white/5 hover:text-white'}`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}
        </aside>
      </div>

      {showProfileEdit && (
        <div className="fixed inset-0 z-[41] flex flex-col justify-end pointer-events-none">
          <div
            ref={profileSheetRef}
            className={`relative pointer-events-auto liquid-glass-strong rounded-t-2xl p-5 max-h-[calc(100dvh-140px)] overflow-y-auto no-scrollbar overscroll-contain ${hasMiniPlayer ? 'pb-[calc(max(env(safe-area-inset-bottom),110px)+34px)]' : 'pb-[calc(max(env(safe-area-inset-bottom),60px)+14px)]'}`}
            style={{ marginBottom: 'max(env(safe-area-inset-bottom), 0px)' }}
          >
            <button
              onClick={() => setShowProfileEdit(false)}
              className="absolute top-3 right-3 w-8 h-8 rounded-full theme-soft flex items-center justify-center"
              aria-label="Cerrar editar perfil"
            >
              <Icon name="close" className="text-[18px]" />
            </button>
            <h3 className="font-bold text-lg mb-1">Editar perfil</h3>
            <p className="text-xs text-gray-400 mb-4">Usuario: {authUser?.name} {authUser?.lastName}</p>
            <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Rol</label>
            <input
              value={profileRoleLabel}
              readOnly
              className="w-full mt-1 mb-4 theme-soft text-gray-300 rounded-lg px-4 py-3 border border-gray-700 outline-none cursor-not-allowed"
            />
            <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Username</label>
            <input
              value={profileUsername}
              onChange={(e) => setProfileUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24))}
              placeholder="username"
              className="w-full mt-1 mb-4 bg-[#222] rounded-lg px-4 py-3 border border-gray-700 focus:border-xtreme-green outline-none"
            />
            <button onClick={() => void saveProfileUsername()} className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl">
              Actualizar
            </button>
          </div>
        </div>
      )}

      {/* Bottom Navigation */}
      {!isAuthPage && isAuthenticated && (
        <nav className="fixed left-0 right-0 z-[60] px-3 pb-0 pt-1 liquid-nav bottom-[max(env(safe-area-inset-bottom),8px)]">
          <div className="h-[62px] rounded-[24px] theme-nav-panel flex items-center">
            {NAV.map(item => (
              <NavLink key={item.to} to={item.to} end={item.to === '/'}
                className={({ isActive }) =>
                  `mx-1 flex-1 flex flex-col items-center justify-center rounded-xl h-[52px] transition-all duration-300 ease-out
                   ${isActive
                    ? 'theme-nav-active'
                    : 'text-gray-500 hover:text-gray-200 hover:bg-white/[0.04] hover:-translate-y-[1px] hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_8px_14px_rgba(0,0,0,0.22)]'}`
                }>
                <Icon name={item.icon} className="text-[22px]" />
                <span className="text-[10px] font-semibold">{item.label}</span>
              </NavLink>
            ))}
          </div>
        </nav>
      )}
    </div>
  )
}
