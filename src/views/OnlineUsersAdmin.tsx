import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { getApiUrl } from '../config'
import Avatar from '../components/Avatar'
import { confirmDialog } from '../components/ConfirmModal'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

/**
 * `online` / `away` vienen del heartbeat del socket (precisión de segundos).
 * `session_only` significa que hay sesión abierta pero no hay socket: es el caso
 * normal de la app móvil, que todavía no usa socket.io. NO es "desconectado".
 */
type ConnectionState = 'online' | 'away' | 'session_only'

type ActiveSession = {
  sessionId: string
  userId: number
  name: string
  lastName: string
  email: string
  username?: string | null
  avatarUrl?: string | null
  role: 'ROOT' | 'ADMINISTRADOR' | 'INSTRUCTOR' | 'DJ' | null
  isLocked?: boolean
  connectionState: ConnectionState
  lastSeenAt?: string | null
  deviceKind: 'mobile' | 'web' | 'unknown'
  userAgent?: string | null
  ipAddress?: string | null
  sessionStartedAt?: string | null
  sessionExpiresAt?: string | null
}

type SessionsSummary = {
  total: number
  online: number
  away: number
  sessionOnly: number
  // false = Redis no respondió. Sin esto la vista mostraría cero conectados y
  // parecería que no hay nadie, cuando lo que falla es la fuente del dato.
  presenceAvailable: boolean
}

type Pagination = { page: number; pageSize: number; totalPages: number; totalFiltered: number }

type StateFilter = 'all' | ConnectionState

const PAGE_SIZE = 25

const STATE_META: Record<ConnectionState, { label: string; dot: string; text: string }> = {
  online: { label: 'En línea', dot: 'bg-emerald-400', text: 'text-emerald-400' },
  away: { label: 'Ausente', dot: 'bg-amber-400', text: 'text-amber-300' },
  session_only: { label: 'Sesión activa', dot: 'bg-slate-500', text: 'theme-text-muted' },
}

const DEVICE_ICON: Record<ActiveSession['deviceKind'], string> = {
  mobile: 'smartphone',
  web: 'language',
  unknown: 'devices_other',
}

/**
 * "40 s", "12 min". Sin el prefijo "hace": en una fila compacta el prefijo se repite
 * 25 veces y no aporta nada que no diga la columna. Se recalcula en cada refresco
 * automático (30 s), que es la resolución que necesita la vista.
 */
const shortAge = (value?: string | null): string => {
  if (!value) return ''
  const then = new Date(value).getTime()
  if (Number.isNaN(then)) return ''
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000))
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h`
  return `${Math.round(hours / 24)} d`
}

// Instante absoluto (inicio de sesión), en la fila expandida. Local, no UTC:
// formatDateDisplay de promotionHelpers usa getters UTC a propósito para fechas de
// calendario y aquí desplazaría la hora.
const absoluteTime = (value?: string | null): string => {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('es-VE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}

const fullName = (s: ActiveSession) => `${s.name} ${s.lastName}`.trim() || s.email

export default function OnlineUsersAdmin() {
  const navigate = useNavigate()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const getHeaders = useAuthStore((s) => s.getHeaders)
  const currentUserId = useAuthStore((s) => s.user?.id)
  const canViewSessions = hasPermission('gen_users_sessions')

  const [sessions, setSessions] = useState<ActiveSession[]>([])
  const [summary, setSummary] = useState<SessionsSummary | null>(null)
  const [pagination, setPagination] = useState<Pagination | null>(null)
  const [loading, setLoading] = useState(false)
  // Separado de `loading`: el refresco automático no debe vaciar la lista ni
  // sustituirla por "Cargando...", que haría saltar la vista cada 30 segundos.
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [stateFilter, setStateFilter] = useState<StateFilter>('all')
  const [searchInput, setSearchInput] = useState('')
  // Valor con el que de verdad se consulta. Va aparte del que se teclea para no
  // lanzar una petición por pulsación con 800 sesiones detrás.
  const [searchQuery, setSearchQuery] = useState('')
  const [page, setPage] = useState(1)
  const [expandedId, setExpandedId] = useState<string | null>(null)

  const showToast = (message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 2200)
  }

  useEffect(() => {
    const timer = window.setTimeout(() => setSearchQuery(searchInput.trim()), 350)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  // Cambiar filtro o búsqueda vuelve a la primera página: mantener la 12 sobre un
  // resultado de 3 páginas mostraría una lista vacía.
  useEffect(() => {
    setPage(1)
  }, [stateFilter, searchQuery])

  // El intervalo se monta una sola vez; sin esta referencia tendría que recrearse
  // en cada render (y en cada cambio de página o filtro) para no llamar a una
  // versión vieja de fetchSessions con los parámetros anteriores.
  const fetchRef = useRef<(options?: { silent?: boolean }) => Promise<void>>()
  // Acotan los refrescos disparados por los avisos en vivo (ver el efecto de abajo).
  const lastLiveRefreshRef = useRef(0)
  const trailingTimerRef = useRef<number | null>(null)

  const fetchSessions = async (options: { silent?: boolean } = {}) => {
    if (!canViewSessions) return
    if (options.silent) setRefreshing(true)
    else setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(PAGE_SIZE),
        state: stateFilter,
      })
      if (searchQuery) params.set('q', searchQuery)
      const res = await fetch(getApiUrl(`/auth/admin/sessions?${params.toString()}`), {
        headers: getHeaders(),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudieron cargar los usuarios conectados')
      setSessions((data.data || []) as ActiveSession[])
      setSummary((data.summary || null) as SessionsSummary | null)
      const nextPagination = (data.pagination || null) as Pagination | null
      setPagination(nextPagination)
      // El servidor acota la página al rango real. Si la corrigió, se adopta su
      // valor para que los controles no queden apuntando a una página inexistente.
      if (nextPagination && nextPagination.page !== page) setPage(nextPagination.page)
    } catch (e: any) {
      setError(e.message || 'Error cargando usuarios conectados')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }
  fetchRef.current = fetchSessions

  // Recarga silenciosa al cambiar de página, filtro o búsqueda: la lista anterior
  // se queda en pantalla mientras llega la nueva, sin parpadeo.
  useEffect(() => {
    if (!canViewSessions) return
    void fetchRef.current?.({ silent: sessions.length > 0 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canViewSessions, page, stateFilter, searchQuery])

  // Aviso en vivo: el servidor manda `admin.sessions.changed` en cuanto alguien
  // conecta o se va, y el panel recarga en el acto en vez de esperar al sondeo.
  //
  // Va acotado a un refresco cada 3 s: con cientos de usuarios entrando a la vez
  // (una clase que empieza) los avisos llegan en ráfaga y no tiene sentido pedir la
  // página una vez por cada uno. El temporizador de cola garantiza que el último
  // aviso de la ráfaga también se atiende y la lista no se queda desfasada.
  useEffect(() => {
    if (!canViewSessions) return
    const MIN_GAP_MS = 3000
    const onSessionsChanged = () => {
      if (document.hidden) return
      const elapsed = Date.now() - lastLiveRefreshRef.current
      if (elapsed >= MIN_GAP_MS) {
        lastLiveRefreshRef.current = Date.now()
        void fetchRef.current?.({ silent: true })
        return
      }
      if (trailingTimerRef.current) return
      trailingTimerRef.current = window.setTimeout(() => {
        trailingTimerRef.current = null
        lastLiveRefreshRef.current = Date.now()
        void fetchRef.current?.({ silent: true })
      }, MIN_GAP_MS - elapsed)
    }
    window.addEventListener('xtm:admin-sessions-changed', onSessionsChanged)
    return () => {
      window.removeEventListener('xtm:admin-sessions-changed', onSessionsChanged)
      if (trailingTimerRef.current) {
        window.clearTimeout(trailingTimerRef.current)
        trailingTimerRef.current = null
      }
    }
  }, [canViewSessions])

  // Sondeo de respaldo. Sigue haciendo falta con el aviso en vivo: la app móvil no
  // abre socket, así que sus sesiones no generan ningún evento; y cubre el caso de
  // que el socket del propio admin se caiga. Pausado con la pestaña oculta: es un
  // panel que se deja abierto de fondo. Al volver al primer plano se refresca en el
  // acto, porque en ese rato el estado ha podido cambiar entero.
  useEffect(() => {
    if (!canViewSessions) return
    const timer = window.setInterval(() => {
      if (!document.hidden) void fetchRef.current?.({ silent: true })
    }, 30000)
    const onVisibilityChange = () => {
      if (!document.hidden) void fetchRef.current?.({ silent: true })
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [canViewSessions])

  const revokeSession = async (session: ActiveSession) => {
    const confirmed = await confirmDialog({
      title: 'Cerrar sesión',
      message: `Se cerrará la sesión de ${fullName(session)} y saldrá de la aplicación de inmediato, cortando su reproducción. Podrá volver a iniciar sesión cuando quiera.`,
      confirmLabel: 'Cerrar sesión',
      danger: true,
    })
    if (!confirmed) return

    setError('')
    setRevokingId(session.sessionId)
    try {
      const res = await fetch(getApiUrl(`/auth/admin/sessions/${session.sessionId}/revoke`), {
        method: 'POST',
        headers: getHeaders(),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo cerrar la sesión')
      showToast(data.message || 'Sesión cerrada')
      // Se quita ya de la fila en vez de esperar al refresco: la acción tiene
      // efecto inmediato en el servidor y dejarla visible parece que ha fallado.
      setSessions((prev) => prev.filter((s) => s.sessionId !== session.sessionId))
      await fetchSessions({ silent: true })
    } catch (e: any) {
      setError(e.message || 'No se pudo cerrar la sesión')
    } finally {
      setRevokingId(null)
    }
  }

  if (!canViewSessions) {
    return (
      <div className="px-4 py-8">
        <p className="text-sm theme-text-secondary">No tienes acceso a esta sección.</p>
      </div>
    )
  }

  // Contadores del servidor, calculados sobre TODAS las sesiones y no sobre la
  // página: con 800 conectados, contar lo que hay en pantalla no diría nada.
  const filterOptions: { key: StateFilter; label: string; count: number }[] = [
    { key: 'all', label: 'Todas', count: summary?.total ?? 0 },
    { key: 'online', label: 'En línea', count: summary?.online ?? 0 },
    { key: 'away', label: 'Ausentes', count: summary?.away ?? 0 },
    { key: 'session_only', label: 'Solo sesión', count: summary?.sessionOnly ?? 0 },
  ]

  const totalPages = pagination?.totalPages ?? 1
  const totalFiltered = pagination?.totalFiltered ?? 0
  const rangeStart = totalFiltered === 0 ? 0 : (page - 1) * PAGE_SIZE + 1
  const rangeEnd = Math.min(page * PAGE_SIZE, totalFiltered)

  return (
    <div className="px-4 py-4 pb-28 space-y-3">
      <div className="flex items-center gap-3">
        <button
          onClick={() => navigate(-1)}
          className="w-9 h-9 rounded-full theme-surface flex items-center justify-center theme-text-secondary shrink-0"
        >
          <Icon name="arrow_back" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-bold truncate">Usuarios Conectados</h1>
          <p className="text-[11px] theme-text-muted">
            {summary ? `${summary.online} en línea · ${summary.total} sesiones` : 'Cargando...'}
          </p>
        </div>
        <button
          onClick={() => void fetchSessions({ silent: true })}
          disabled={refreshing}
          className="w-9 h-9 rounded-full theme-surface flex items-center justify-center theme-text-secondary shrink-0 disabled:opacity-50"
          aria-label="Actualizar"
        >
          <Icon name="refresh" className={`text-base ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Redis caído: el censo de sesiones sigue siendo válido, pero no se sabe
          quién está realmente delante. Decirlo es mejor que mostrar cero en línea. */}
      {summary && !summary.presenceAvailable && summary.total > 0 && (
        <div className="theme-surface rounded-xl p-2.5 border border-amber-400/40 flex items-start gap-2">
          <Icon name="warning" className="text-sm text-amber-300 shrink-0" />
          <p className="text-[11px] text-amber-200">
            El servicio de presencia en tiempo real no responde. Se muestran las sesiones abiertas,
            pero no se puede confirmar quién está activo.
          </p>
        </div>
      )}

      <div className="theme-surface rounded-xl p-2.5 border border-white/10 space-y-2">
        <div className="relative">
          <Icon name="search" className="absolute left-2.5 top-1/2 -translate-y-1/2 text-sm theme-text-secondary" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Buscar por nombre, correo o IP..."
            className="w-full theme-soft border border-white/10 rounded-lg pl-8 pr-3 py-1.5 text-xs"
          />
        </div>
        <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
          {filterOptions.map((opt) => (
            <button
              key={opt.key}
              onClick={() => setStateFilter(opt.key)}
              className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors ${
                stateFilter === opt.key ? 'btn-primary' : 'btn-secondary'
              }`}
            >
              {opt.label} {opt.count}
            </button>
          ))}
        </div>
      </div>

      {error && <p className="text-xs text-red-300">{error}</p>}
      {loading && <p className="text-xs theme-text-secondary py-2">Cargando usuarios conectados...</p>}
      {!loading && sessions.length === 0 && (
        <p className="text-xs theme-text-secondary text-center py-6">
          {summary?.total === 0 ? 'No hay sesiones abiertas.' : 'Ninguna sesión coincide con el filtro.'}
        </p>
      )}

      {/* Lista tipo bandeja de entrada: una fila por sesión, separadas por hairline
          en vez de una tarjeta por persona. Con 25 filas por página las tarjetas
          sueltas obligaban a hacer scroll cuatro veces para ver lo mismo. */}
      {sessions.length > 0 && (
        <div className="theme-surface rounded-xl border border-white/10 overflow-hidden divide-y divide-white/[0.06]">
          {sessions.map((s) => {
            const state = STATE_META[s.connectionState]
            const isExpanded = expandedId === s.sessionId
            // ROOT y la propia sesión no se pueden cerrar; el backend también lo
            // rechaza, esto solo evita ofrecer un botón que va a fallar.
            const canRevoke = s.role !== 'ROOT' && Number(s.userId) !== Number(currentUserId)
            return (
              <div key={s.sessionId}>
                <button
                  onClick={() => setExpandedId(isExpanded ? null : s.sessionId)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-2 text-left"
                >
                  <div className="relative shrink-0">
                    <Avatar src={s.avatarUrl ? getApiUrl(s.avatarUrl) : ''} label={fullName(s)} size={32} />
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-black/50 ${state.dot}`}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <p className="text-[13px] font-semibold truncate">{fullName(s)}</p>
                      <Icon name={DEVICE_ICON[s.deviceKind]} className="text-[13px] theme-text-muted shrink-0" />
                    </div>
                    <p className="text-[11px] theme-text-secondary truncate">{s.email}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className={`text-[11px] font-semibold ${state.text}`}>{shortAge(s.lastSeenAt)}</p>
                    <p className="text-[10px] theme-text-muted">{state.label}</p>
                  </div>
                  <Icon
                    name={isExpanded ? 'expand_less' : 'expand_more'}
                    className="text-base theme-text-muted shrink-0"
                  />
                </button>

                {isExpanded && (
                  <div className="px-2.5 pb-2.5 pt-0.5 space-y-1.5">
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] theme-text-secondary">
                      {s.role && (
                        <span className="truncate">
                          Rol: <span className="font-semibold">{s.role}</span>
                        </span>
                      )}
                      <span className="truncate">IP: {s.ipAddress || '—'}</span>
                      <span className="truncate col-span-2">
                        Sesión iniciada el {absoluteTime(s.sessionStartedAt) || '—'}
                      </span>
                    </div>

                    {/* 'Sesión activa' no significa lo mismo en móvil que en web, y
                        sin explicarlo se lee como "no está", que es lo contrario. */}
                    {s.connectionState === 'session_only' && (
                      <p className="text-[10px] theme-text-muted leading-snug">
                        {s.deviceKind === 'mobile'
                          ? 'La app móvil no reporta presencia en tiempo real; se muestra la última actividad de la sesión.'
                          : 'Sin conexión en tiempo real: la pestaña está cerrada o en segundo plano. La sesión sigue abierta.'}
                      </p>
                    )}

                    {canRevoke && (
                      <button
                        onClick={() => void revokeSession(s)}
                        disabled={revokingId === s.sessionId}
                        className="theme-soft border border-red-400/50 text-red-300 rounded-lg px-2.5 py-1.5 text-[11px] font-bold inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <Icon name="logout" className="text-[13px]" />
                        {revokingId === s.sessionId ? 'Cerrando...' : 'Cerrar sesión'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {totalFiltered > PAGE_SIZE && (
        <div className="flex items-center justify-between gap-2">
          <button
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1}
            className="theme-soft border border-white/10 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-40"
          >
            Anterior
          </button>
          <p className="text-[11px] theme-text-secondary text-center">
            {rangeStart}-{rangeEnd} de {totalFiltered}
            <br />
            <span className="theme-text-muted">
              Página {page} de {totalPages}
            </span>
          </p>
          <button
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page >= totalPages}
            className="theme-soft border border-white/10 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-40"
          >
            Siguiente
          </button>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-36 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[230] fade-in-up">
          {toast}
        </div>
      )}
    </div>
  )
}
