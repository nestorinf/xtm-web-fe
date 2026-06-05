import { io, Socket } from 'socket.io-client'
import { NOTIFICATION_SOCKET_PATH, NOTIFICATION_SOCKET_RUNTIME_URL } from '../config'
import { getSessionIdFromToken } from '../stores/authStore'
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

  connect(token: string) {
    if (!token) return
    this.disconnect()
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
      auth: {
        token: `Bearer ${token}`,
      },
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 800,
      reconnectionDelayMax: 8000,
      timeout: 12000,
    })

    this.socket.on('connect', () => {
      console.info('[notification-socket] connected', {
        socketId: this.socket?.id,
        sessionId,
      })
      this.sendHeartbeat('online')
      this.startHeartbeat()
    })

    this.socket.on('disconnect', (reason) => {
      console.info('[notification-socket] disconnected', { reason, sessionId })
      this.stopHeartbeat()
    })

    this.socket.on('connect_error', (error) => {
      console.warn('[notification-socket] connect_error', {
        message: error?.message || String(error),
        sessionId,
        url: NOTIFICATION_SOCKET_RUNTIME_URL,
        path: NOTIFICATION_SOCKET_PATH,
      })
    })

    this.socket.on('notification.created', (payload: SocketNotificationPayload) => {
      const id = String(payload?.id || '').trim()
      const fallbackId = String(payload?.eventId || '').trim()
      const userId = String(payload?.userId || '').trim()
      const next: NotificationItem = {
        id: id || (fallbackId ? `${fallbackId}:${userId || 'u'}` : `socket:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`),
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
    })

    this.socket.on('auth.session.revoked', (payload: unknown) => {
      if (typeof window === 'undefined') return
      const detail = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
      console.info('[notification-socket] auth.session.revoked received', detail)
      window.dispatchEvent(new CustomEvent('xtm:auth-expired', { detail: { ...detail, source: 'socket' } }))
    })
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
    if (this.socket) {
      this.socket.removeAllListeners()
      this.socket.disconnect()
      this.socket = null
    }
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
    }, 350)
  }

  private shouldRefreshSharedContent(notification: NotificationItem) {
    const payload = notification?.payload || {}
    if (notification.type === 'PLAYLIST_SHARED' || notification.type === 'SHARE_ACCEPTED' || notification.type === 'SHARE_REJECTED') {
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
