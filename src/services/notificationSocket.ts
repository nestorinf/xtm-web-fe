import { io, Socket } from 'socket.io-client'
import { randomIdSuffix } from '../utils/secureRandom'
import { NOTIFICATION_SOCKET_PATH, NOTIFICATION_SOCKET_RUNTIME_URL } from '../config'
import { getSessionIdFromToken, useAuthStore } from '../stores/authStore'
import { useLibraryStore, type NotificationItem } from '../stores/libraryStore'

type SocketNotificationPayload = Partial<NotificationItem> & {
  id?: string | number
  eventId?: string
  userId?: string | number
}

class NotificationSocketClient {
  private socket: Socket | null = null
  private heartbeatTimer: number | null = null
  private promotionRefreshTimer: number | null = null
  private contentRefreshTimer: number | null = null
  private reconnectResumeTimer: number | null = null
  private lastToken = ''
  private reconnectBlockedUntil = 0

  private canConnect() {
    return Date.now() >= this.reconnectBlockedUntil
  }

  private blockReconnect(ms: number) {
    this.reconnectBlockedUntil = Date.now() + ms
    if (this.reconnectResumeTimer) {
      window.clearTimeout(this.reconnectResumeTimer)
      this.reconnectResumeTimer = null
    }
    this.reconnectResumeTimer = window.setTimeout(() => {
      this.reconnectResumeTimer = null
      if (!this.lastToken) return
      this.connect(this.lastToken)
    }, ms + 500)
  }

  connect(token: string) {
    if (!token) return
    if (!this.canConnect()) return
    if (this.socket) {
      this.updateToken(token)
      if (!this.socket.connected && !this.socket.active) {
        this.socket.connect()
      }
      return
    }
    this.lastToken = token
    const sessionId = getSessionIdFromToken(token)

    console.info('[notification-socket] connecting', {
      url: NOTIFICATION_SOCKET_RUNTIME_URL,
      path: NOTIFICATION_SOCKET_PATH,
      sessionId,
      hasToken: Boolean(token),
    })

    this.socket = io(NOTIFICATION_SOCKET_RUNTIME_URL, {
      path: NOTIFICATION_SOCKET_PATH,
      withCredentials: true,
      transports: ['websocket'],
      upgrade: false,
      auth: {
        token: `Bearer ${token}`,
      },
      reconnection: true,
      reconnectionAttempts: 8,
      reconnectionDelay: 2500,
      reconnectionDelayMax: 30000,
      randomizationFactor: 0.65,
      timeout: 15000,
    })

    this.socket.on('connect', () => {
      this.reconnectBlockedUntil = 0
      console.info('[notification-socket] connected', {
        socketId: this.socket?.id,
        sessionId,
      })
      this.sendHeartbeat('online')
      this.startHeartbeat()
      // Catch up on anything that arrived while we were disconnected (initial
      // connect AND every automatic reconnection). Event-driven, not polling.
      useLibraryStore.getState().fetchNotifications().catch(() => null)
    })

    this.socket.on('disconnect', (reason) => {
      console.info('[notification-socket] disconnected', { reason, sessionId })
      this.stopHeartbeat()
      // socket.io auto-reconnects transport drops on its own (socket stays "active").
      // A server-forced disconnect (e.g. token expiry → 'io server disconnect') leaves
      // the socket inactive; we DON'T reconnect here to avoid a tight loop. Revival
      // happens with a fresh token on the next session refresh (updateToken) or when
      // the app returns to the foreground (ensureConnected) — both gated on !active.
    })

    this.socket.on('connect_error', (error) => {
      const message = error?.message || String(error)
      console.warn('[notification-socket] connect_error', {
        message,
        sessionId,
        url: NOTIFICATION_SOCKET_RUNTIME_URL,
        path: NOTIFICATION_SOCKET_PATH,
      })
      if (/ip limit|rate limit|too many/i.test(message)) {
        this.blockReconnect(60000)
        this.socket?.disconnect()
      }
    })

    this.socket.on('notification.created', (payload: SocketNotificationPayload) => {
      const id = String(payload?.id || '').trim()
      const fallbackId = String(payload?.eventId || '').trim()
      const userId = String(payload?.userId || '').trim()
      const next: NotificationItem = {
        id: id || (fallbackId ? `${fallbackId}:${userId || 'u'}` : `socket:${Date.now()}:${randomIdSuffix(6)}`),
        type: (payload?.type as NotificationItem['type']) || 'SYSTEM',
        title: String(payload?.title || ''),
        message: String(payload?.message || ''),
        payload: payload?.payload || undefined,
        isRead: false,
        createdAt: String(payload?.createdAt || new Date().toISOString()),
      }
      useLibraryStore.getState().upsertNotification(next)
      if (this.shouldRefreshPromotions(next)) {
        this.schedulePromotionRefresh()
      }
      if (this.shouldRefreshSharedContent(next)) {
        this.scheduleSharedContentRefresh()
      }
      if (this.shouldRefreshMixes(next)) {
        this.notifyMixRefresh()
      }
      if (this.shouldRefreshMembership(next)) {
        this.notifyMembershipRefresh(next)
      }
    })

    this.socket.on('permissions.updated', (payload: unknown) => {
      const data = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
      const userId = Number(data.userId || 0)
      const currentUserId = Number(useAuthStore.getState().user?.id || 0)
      if (userId && userId === currentUserId) {
        console.info('[notification-socket] permissions.updated — refreshing session', { userId })
        void useAuthStore.getState().refreshSession().catch(() => null)
      }
    })

    // Aviso al panel de usuarios conectados de que alguien entró o salió. Sólo lo
    // reciben los sockets con permiso (el servidor los mete en su propia sala), y no
    // trae datos del usuario: es un disparador para que el panel recargue en el acto
    // en vez de esperar a su siguiente sondeo.
    this.socket.on('admin.sessions.changed', (payload: unknown) => {
      if (typeof window === 'undefined') return
      const detail = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
      window.dispatchEvent(new CustomEvent('xtm:admin-sessions-changed', { detail }))
    })

    this.socket.on('auth.session.revoked', (payload: unknown) => {
      if (typeof window === 'undefined') return
      const detail = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
      console.info('[notification-socket] auth.session.revoked received', detail)
      window.dispatchEvent(new CustomEvent('xtm:auth-expired', { detail: { ...detail, source: 'socket' } }))
    })
  }

  // Update the auth token in place after a silent session refresh, WITHOUT tearing
  // down the connection. The new token is used on the next (re)connection attempt.
  // Avoids a disconnect/connect cycle on every token rotation.
  updateToken(token: string) {
    if (!token || !this.socket) return
    this.lastToken = token
    this.socket.auth = { token: `Bearer ${token}` }
    if (!this.canConnect()) return
    // Revive ONLY if socket.io has fully given up (not connected and not reconnecting).
    // `active` stays true while connecting/reconnecting, so this never fires a duplicate
    // connect during the initial handshake or socket.io's own backoff.
    if (!this.socket.active) {
      try {
        this.socket.connect()
      } catch {
        // ignore — next refresh / foreground will retry
      }
    }
  }

  // Revive the socket on foreground only if it fully gave up (e.g. server kicked us on
  // token expiry). Guarded by `active` so it's a no-op while connected or reconnecting.
  ensureConnected() {
    if (!this.canConnect()) return
    if (!this.socket && this.lastToken) {
      this.connect(this.lastToken)
      return
    }
    if (this.socket && !this.socket.active) {
      this.socket.connect()
    }
  }

  get connected() {
    return Boolean(this.socket?.connected)
  }

  disconnect() {
    this.stopHeartbeat()
    if (this.promotionRefreshTimer) {
      window.clearTimeout(this.promotionRefreshTimer)
      this.promotionRefreshTimer = null
    }
    if (this.contentRefreshTimer) {
      window.clearTimeout(this.contentRefreshTimer)
      this.contentRefreshTimer = null
    }
    if (this.reconnectResumeTimer) {
      window.clearTimeout(this.reconnectResumeTimer)
      this.reconnectResumeTimer = null
    }
    if (this.socket) {
      this.socket.removeAllListeners()
      this.socket.disconnect()
      this.socket = null
    }
    this.lastToken = ''
    this.reconnectBlockedUntil = 0
  }

  sendPlaybackStatus(input: { kind: 'track' | 'playlist'; title: string; itemId?: string; status?: 'playing' | 'paused' | 'stopped' }) {
    if (!this.socket || !this.socket.connected) return
    this.socket.emit('playback.status.set', {
      kind: input.kind,
      title: input.title,
      itemId: input.itemId,
      status: input.status || 'playing',
    })
  }

  private sendHeartbeat(state: 'online' | 'away') {
    if (!this.socket || !this.socket.connected) return
    this.socket.emit('presence.heartbeat', { state })
  }

  private startHeartbeat() {
    this.stopHeartbeat()
    this.heartbeatTimer = window.setInterval(() => {
      this.sendHeartbeat(document.hidden ? 'away' : 'online')
    }, 15000)
  }

  private stopHeartbeat() {
    if (!this.heartbeatTimer) return
    window.clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
  }

  private shouldRefreshPromotions(notification: NotificationItem) {
    const promotionTypes = new Set<NotificationItem['type']>([
      'TRACK_PROMOTION_CREATED',
      'TRACK_PROMOTION_UPDATED',
      'TRACK_PROMOTION_PURCHASED',
      'TRACK_PROMOTION_RELEASED',
      'TRACK_PROMOTION_REJECTED',
    ])
    const payloadAction = String(notification?.payload?.action || '')
    return promotionTypes.has(notification.type) || payloadAction.startsWith('promotion:')
  }

  private schedulePromotionRefresh() {
    if (this.promotionRefreshTimer) return
    this.promotionRefreshTimer = window.setTimeout(() => {
      this.promotionRefreshTimer = null
      useLibraryStore.getState().fetchActivePromotions().catch(() => null)
      // Sin esto, el DJ/master parado en el Centro de Promociones (tab
      // Pendientes/Vendidas/Rechazadas) no ve una compra nueva ni una
      // liberación/rechazo hasta recargar — la vista debe reaccionar sola.
      const permissions = useAuthStore.getState().user?.permissions ?? []
      const scope = permissions.includes('dj_master_access') ? 'all' : undefined
      useLibraryStore.getState().fetchPromotionSales(scope).catch(() => null)
    }, 350)
  }

  private shouldRefreshSharedContent(notification: NotificationItem) {
    const payload = notification?.payload || {}
    if (notification.type === 'PLAYLIST_SHARED' || notification.type === 'SHARE_ACCEPTED' || notification.type === 'SHARE_REJECTED') {
      return true
    }
    // Una promoción pública entrega/comparte automáticamente su carpeta al
    // instructor: al llegar la notificación refrescamos "Pistas de DJ" para que
    // la carpeta promocionada aparezca de una vez, sin acción manual.
    if (notification.type === 'TRACK_PROMOTION_CREATED' || notification.type === 'TRACK_PROMOTION_UPDATED') {
      return true
    }
    if (String(payload?.action || '').startsWith('promotion:')) {
      return true
    }
    if (payload?.shareId || payload?.djSoldShareId || payload?.djSoldPlaylistId) {
      return true
    }
    return false
  }

  private shouldRefreshMixes(notification: NotificationItem) {
    const payload = notification?.payload || {}
    const action = String(payload?.action || '')
    return action === 'mix:view' || !!payload?.sourceMixId || !!payload?.clonedMixId
  }

  private notifyMixRefresh() {
    if (typeof window === 'undefined') return
    window.dispatchEvent(new CustomEvent('xtm:mixes:refresh'))
  }

  private shouldRefreshMembership(notification: NotificationItem) {
    // membership:payment-request (le llega al admin al recibir un pago por validar),
    // membership:approved y membership:rejected (le llegan al usuario tras la revisión).
    return String(notification?.payload?.action || '').startsWith('membership:')
  }

  // Se emite un evento en vez de refrescar el store directo: la cola de revisión
  // consulta con el filtro de estado del tab activo, así que refrescar sin ese filtro
  // desde acá le metería solicitudes de otros estados a la vista. Cada pantalla
  // recarga con sus propios parámetros, igual que el patrón de los mixes.
  private notifyMembershipRefresh(notification: NotificationItem) {
    if (typeof window === 'undefined') return
    window.dispatchEvent(new CustomEvent('xtm:membership:refresh'))
    // Aprobación/rechazo cambian la membresía del propio usuario (vencimiento, acceso).
    // Sin refrescar la sesión seguiría viendo su estado anterior hasta recargar la app.
    const action = String(notification?.payload?.action || '')
    if (action === 'membership:approved' || action === 'membership:rejected') {
      void useAuthStore.getState().refreshSession().catch(() => null)
    }
  }

  private scheduleSharedContentRefresh() {
    if (this.contentRefreshTimer) return
    this.contentRefreshTimer = window.setTimeout(() => {
      this.contentRefreshTimer = null
      const store = useLibraryStore.getState()
      Promise.allSettled([
        store.fetchLibrary(),
        store.fetchSharedPlaylists(),
        store.fetchDjSharedPlaylists(),
      ]).catch(() => null)
    }, 350)
  }
}

export const notificationSocket = new NotificationSocketClient()
