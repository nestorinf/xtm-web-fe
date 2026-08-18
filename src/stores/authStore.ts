import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { getApiUrl, getAuthApiUrl } from '../config'

interface AuthUser {
  id: string
  name: string
  lastName: string
  email: string
  username?: string | null
  avatarUrl?: string | null
  role: 'ROOT' | 'ADMINISTRADOR' | 'INSTRUCTOR' | 'DJ'
  permissions?: string[]
  mustChangePassword: boolean
  djApproved?: boolean
  subscriptionActive?: boolean
  subscriptionStartedAt?: string | null
  mfaEnabled?: boolean
  menus?: MenuItem[]
  membershipCurrentDueDate?: string | null
  // Estado de membresía calculado por el backend (payload de /me): 'grace'/'expired' disparan
  // la alerta "Tu cuenta está por vencer".
  membershipStatus?: 'none' | 'solvent' | 'grace' | 'expired'
  termsAccepted?: boolean
}
type AuthRole = AuthUser['role']

export interface MenuItem {
  id: number
  title: string
  icon?: string | null
  active?: boolean
}

export interface AuthSessionDevice {
  id: string
  current: boolean
  userAgent?: string | null
  ipAddress?: string | null
  createdAt: string
  updatedAt: string
  expiresAt: string
}

const MENU_STORAGE_KEY = 'xtreme-menu'

const readStoredMenus = (): MenuItem[] => {
  if (typeof window === 'undefined') return []
  try {
    const raw = localStorage.getItem(MENU_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

const persistMenus = (menus: MenuItem[]) => {
  if (typeof window === 'undefined') return
  try {
    localStorage.setItem(MENU_STORAGE_KEY, JSON.stringify(Array.isArray(menus) ? menus : []))
  } catch {
    // ignore storage errors
  }
}

// `extra` permite marcar el aviso como ya confirmado (`confirmed: true`) cuando quien
// avisa ya comprobó dos veces que /auth/refresh devuelve 401. App.tsx usa esa marca
// para no volver a confirmar por su cuenta y mostrar el modal en el acto.
export const notifyAuthExpired = (reason?: string, extra?: Record<string, unknown>) => {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent('xtm:auth-expired', { detail: { source: 'auth', reason, ...extra } })
  )
}

// Single-flight: many triggers can ask for a refresh at once (interval, pre-expiry
// timer, foreground focus/pageshow/visibilitychange, authFetch). They all await the
// SAME in-flight request instead of firing parallel POSTs.
let refreshInFlight: Promise<boolean> | null = null

export const decodeJwtPayload = (token: string): Record<string, any> | null => {
  try {
    const payload = token.split('.')[1]
    if (!payload) return null
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4 || 4)) % 4)
    const json = atob(padded)
    return JSON.parse(json)
  } catch {
    return null
  }
}

export const getSessionIdFromToken = (token: string | null) => {
  if (!token) return ''
  const payload = decodeJwtPayload(token)
  return typeof payload?.sessionId === 'string' ? payload.sessionId : ''
}

export const getTokenExpiresAtMs = (token: string | null) => {
  if (!token) return 0
  const payload = decodeJwtPayload(token)
  const exp = Number(payload?.exp || 0)
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0
}

export const shouldRefreshTokenSoon = (token: string | null, windowMs = 5 * 60 * 1000) => {
  const expiresAt = getTokenExpiresAtMs(token)
  if (!expiresAt) return false
  return expiresAt - Date.now() <= windowMs
}

// membershipCurrentDueDate viaja anclado a medianoche UTC (mismo criterio que
// formatDateDisplay, que lee sus componentes con getUTC*) — representa un día
// de calendario, no un instante. "Hoy"/"mañana" en cambio son el día de
// calendario LOCAL del usuario. Comparar todo con Date.setHours (hora local)
// mezclaba ambos criterios: en un huso negativo (ej. Venezuela, UTC-4) el
// vencimiento se leía un día antes de lo real. day() normaliza cada lado a un
// número de día de calendario usando la fuente correcta para cada uno.
const utcDay = (date: Date) => Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86400000)
const localDay = (date: Date) => Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000)

export const isMembershipExpiringTomorrow = (dueDateIso?: string | null): boolean => {
  if (!dueDateIso) return false
  const due = new Date(dueDateIso)
  if (Number.isNaN(due.getTime())) return false
  return utcDay(due) === localDay(new Date()) + 1
}

// El usuario solo puede reportar su pago si la membresía ya venció o le
// faltan 3 días o menos — mismo criterio day-level. Sin fecha previa (nunca
// pagó) siempre se permite: es el primer pago.
export const canReportMembershipPayment = (dueDateIso?: string | null): boolean => {
  if (!dueDateIso) return true
  const due = new Date(dueDateIso)
  if (Number.isNaN(due.getTime())) return true
  return utcDay(due) - localDay(new Date()) <= 3
}

const patchUserFromToken = (token: string | null, user: AuthUser | null): AuthUser | null => {
  if (!token || !user) return user
  const payload = decodeJwtPayload(token)
  if (!payload) return user
  const role = payload.role as AuthRole | undefined
  const permissions = Array.isArray(payload.permissions) ? payload.permissions as string[] : undefined
  if (!user.role && !role) return user
  return {
    ...user,
    role: (user.role || role) as AuthRole,
    permissions: permissions ?? user.permissions ?? [],
  }
}

type AuthFetchOptions = RequestInit & { skipRefresh?: boolean }
type RefreshSessionOptions = { notifyOnUnauthorized?: boolean }

interface AuthState {
  token: string | null
  user: AuthUser | null
  menus: MenuItem[]
  isAuthenticated: boolean
  hasHydrated: boolean
  setHasHydrated: (value: boolean) => void
  login: (email: string, password: string, forceLogin?: boolean) => Promise<{ mustChangePassword: boolean } | { mfaRequired: true; challengeId: string; expiresAt: string } | { sessionConflict: true; deviceInfo: { userAgent?: string | null; ipAddress?: string | null; lastSeenAt?: string } } | { termsRequired: true }>
  verifyLoginMfa: (challengeId: string, code: string) => Promise<{ mustChangePassword: boolean }>
  precheckTerms: (email: string, password: string) => Promise<{ termsAccepted: boolean }>
  acceptTerms: (email: string, password: string) => Promise<void>
  register: (data: { name: string; lastName: string; email: string; cedula: string; password: string; requestedRole: 'INSTRUCTOR' | 'DJ' }) => Promise<void>
  changePassword: (currentPassword: string, newPassword: string, confirmPassword?: string, mfaCode?: string, username?: string) => Promise<void>
  requestPasswordChange: (currentPassword: string, newPassword: string, confirmPassword: string, mfaCode?: string) => Promise<{ challengeId: string }>
  confirmPasswordChange: (challengeId: string, code: string) => Promise<void>
  requestPasswordRecovery: (email: string) => Promise<string>
  validatePasswordRecoveryToken: (token: string) => Promise<{ valid: boolean; emailHint?: string; expiresAt?: string; mfaRequired?: boolean }>
  resetPasswordWithToken: (token: string, newPassword: string, confirmPassword: string, mfaCode?: string) => Promise<void>
  getMfaStatus: () => Promise<{ enabled: boolean }>
  startMfaSetup: () => Promise<{ otpauth: string; qrDataUrl: string }>
  verifyMfaSetup: (code: string) => Promise<void>
  disableMfa: (password: string, code: string) => Promise<void>
  refreshSession: (options?: RefreshSessionOptions) => Promise<boolean>
  authFetch: (url: string, options?: AuthFetchOptions) => Promise<Response>
  listSessions: () => Promise<AuthSessionDevice[]>
  revokeSession: (sessionId: string) => Promise<{ revokedCurrent: boolean }>
  revokeOtherSessions: () => Promise<{ revokedCount: number }>
  refreshMe: () => Promise<void>
  activePermissionNames: string[]
  fetchActivePermissionNames: () => Promise<void>
  updateUsername: (username: string) => Promise<void>
  uploadAvatar: (file: File) => Promise<void>
  fetchPhone: () => Promise<string | null>
  updatePhone: (phone: string) => Promise<void>
  fetchSocialNetworks: () => Promise<{ redSocial: string; username: string }[]>
  updateSocialNetwork: (redSocial: string, username: string) => Promise<void>
  logout: () => Promise<void>
  getHeaders: () => Record<string, string>
  hasPermission: (name: string) => boolean
  isAdmin: () => boolean
  canUseDjMix: () => boolean
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      token: null,
      user: null,
      menus: readStoredMenus(),
      isAuthenticated: false,
      hasHydrated: false,
      activePermissionNames: [],
      setHasHydrated: (value) => set({ hasHydrated: value }),

      getHeaders: () => {
        const token = get().token
        return token ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' }
      },
      hasPermission: (name) => {
        const user = get().user
        return Array.isArray(user?.permissions) && user!.permissions!.includes(name)
      },
      isAdmin: () => ['ADMINISTRADOR', 'ROOT'].includes(String(get().user?.role || '')),
      canUseDjMix: () => String(get().user?.role || '') === 'ROOT',

      refreshSession: async (options = {}) => {
        if (refreshInFlight != null) return refreshInFlight
        const run = async (): Promise<boolean> => {
          const res = await fetch(getAuthApiUrl('/auth/refresh'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
            credentials: 'include',
          }).catch(() => null)
          if (!res) return true
          if (res.status === 401) {
            if (options.notifyOnUnauthorized) notifyAuthExpired()
            return false
          }
          // 403 = cuenta bloqueada (membresía vencida o rol inválido). El backend ya
          // revocó la sesión al detectarlo, así que es DEFINITIVO: no tiene sentido
          // conservarla ni reintentar. Lo normal es que el socket
          // (auth.session.revoked) ya haya expulsado al usuario; esto es la red de
          // seguridad para cuando el socket no está conectado.
          //
          // Va antes del `!res.ok` a propósito: ese trata 429 y 5xx como
          // transitorios y CONSERVA la sesión, que es lo correcto para ellos.
          if (res.status === 403) {
            const blocked = await res.json().catch(() => null)
            notifyAuthExpired(blocked?.error)
            return false
          }
          if (!res.ok) return true
          const data = await res.json().catch(() => null)
          if (!data?.token || !data?.user) return true
          const nextUser = patchUserFromToken(data.token, data.user)
          const nextMenus: MenuItem[] = Array.isArray(data?.menus)
            ? data.menus
            : Array.isArray(nextUser?.menus)
              ? nextUser!.menus!
              : get().menus
          persistMenus(nextMenus)
          set({ token: data.token, user: nextUser, menus: nextMenus, isAuthenticated: true })
          return true
        }
        refreshInFlight = run().finally(() => {
          refreshInFlight = null
        })
        return refreshInFlight
      },

      authFetch: async (url, options = {}) => {
        const { skipRefresh, ...fetchOptions } = options
        if (!skipRefresh && shouldRefreshTokenSoon(get().token, 2 * 60 * 1000)) {
          await get().refreshSession().catch(() => true)
        }
        const res = await fetch(url, {
          ...fetchOptions,
          credentials: 'include',
        })
        if (res.status !== 401) return res
        if (skipRefresh) {
          notifyAuthExpired()
          return res
        }
        const refreshed = await get().refreshSession({ notifyOnUnauthorized: true })
        if (!refreshed) return res
        return fetch(url, {
          ...fetchOptions,
          headers: {
            ...(fetchOptions.headers as Record<string, string> | undefined),
            ...get().getHeaders(),
          },
          credentials: 'include',
        })
      },

      login: async (email, password, forceLogin) => {
        const res = await fetch(getAuthApiUrl('/auth/login'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, ...(forceLogin ? { forceLogin: true } : {}) }),
          credentials: 'include',
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'Error al iniciar sesión')
        if (data?.sessionConflict) {
          return {
            sessionConflict: true,
            deviceInfo: {
              userAgent: data.deviceInfo?.userAgent ?? null,
              ipAddress: data.deviceInfo?.ipAddress ?? null,
              lastSeenAt: data.deviceInfo?.lastSeenAt,
            },
          }
        }
        if (data?.mfaRequired) {
          return {
            mfaRequired: true,
            challengeId: String(data.challengeId || ''),
            expiresAt: String(data.expiresAt || ''),
          }
        }
        if (data?.termsRequired) {
          return { termsRequired: true }
        }
        const nextUser = patchUserFromToken(data.token, data.user)
        const nextMenus: MenuItem[] = Array.isArray(data?.menus)
          ? data.menus
          : Array.isArray(nextUser?.menus)
            ? nextUser!.menus!
            : []
        persistMenus(nextMenus)
        set({ token: data.token, user: nextUser, menus: nextMenus, isAuthenticated: true })
        return {
          mustChangePassword: Boolean(nextUser?.mustChangePassword ?? data.mustChangePassword),
        }
      },

      verifyLoginMfa: async (challengeId, code) => {
        const res = await fetch(getAuthApiUrl('/auth/mfa/verify-login'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ challengeId, code }),
          credentials: 'include',
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'Código MFA inválido')
        const nextUser = patchUserFromToken(data.token, data.user)
        const nextMenus: MenuItem[] = Array.isArray(data?.menus)
          ? data.menus
          : Array.isArray(nextUser?.menus)
            ? nextUser!.menus!
            : []
        persistMenus(nextMenus)
        set({ token: data.token, user: nextUser, menus: nextMenus, isAuthenticated: true })
        return {
          mustChangePassword: Boolean(nextUser?.mustChangePassword ?? data.mustChangePassword),
        }
      },

      // Sin token todavía: valida credenciales igual que /login pero nunca
      // crea sesión — le dice al frontend si hay que mostrar /terms antes de
      // llamar al login real.
      precheckTerms: async (email, password) => {
        const res = await fetch(getAuthApiUrl('/auth/terms/precheck'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
          credentials: 'include',
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'Error al iniciar sesión')
        return { termsAccepted: Boolean(data.termsAccepted) }
      },

      // Igual, sin token: revalida credenciales y marca termsAcceptedAt. El
      // caller debe llamar a login() después para obtener el token real.
      acceptTerms: async (email, password) => {
        const res = await fetch(getAuthApiUrl('/auth/terms/accept'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
          credentials: 'include',
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo registrar la aceptación')
      },

      register: async ({ name, lastName, email, cedula, password, requestedRole }) => {
        const res = await fetch(getAuthApiUrl('/auth/register'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, lastName, email, cedula, password, requestedRole })
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'Error al registrarse')
      },

      changePassword: async (currentPassword, newPassword, confirmPassword, mfaCode, username) => {
        const res = await get().authFetch(getAuthApiUrl('/auth/change-password'), {
          method: 'POST',
          headers: get().getHeaders(),
          body: JSON.stringify({
            currentPassword,
            newPassword,
            confirmPassword: confirmPassword || newPassword,
            ...(mfaCode ? { mfaCode } : {}),
            ...(username ? { username } : {}),
          })
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'Error al cambiar contraseña')
        if (data?.user) {
          const nextUser = patchUserFromToken(get().token, data.user)
          const nextMenus: MenuItem[] = Array.isArray(data?.menus)
            ? data.menus
            : Array.isArray(nextUser?.menus)
              ? nextUser!.menus!
              : get().menus
          persistMenus(nextMenus)
          set({ user: nextUser, menus: nextMenus })
        } else {
          set(s => ({
            user: s.user
              ? { ...s.user, mustChangePassword: false, username: username || s.user.username }
              : null
          }))
        }
      },

      requestPasswordChange: async (currentPassword, newPassword, confirmPassword, mfaCode) => {
        const res = await get().authFetch(getAuthApiUrl('/auth/change-password/request'), {
          method: 'POST',
          headers: get().getHeaders(),
          body: JSON.stringify({
            currentPassword,
            newPassword,
            confirmPassword,
            ...(mfaCode ? { mfaCode } : {}),
          })
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo iniciar el cambio de contraseña')
        return { challengeId: String(data.challengeId || '') }
      },

      confirmPasswordChange: async (challengeId, code) => {
        const res = await get().authFetch(getAuthApiUrl('/auth/change-password/confirm'), {
          method: 'POST',
          headers: get().getHeaders(),
          body: JSON.stringify({ challengeId, code })
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'Código inválido')
        await get().refreshMe().catch(() => null)
      },

      requestPasswordRecovery: async (email) => {
        const res = await fetch(getAuthApiUrl('/auth/password-recovery/request'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'No se pudo enviar el link de recuperación')
        return data.message || 'Si el correo existe, enviamos un link de recuperación'
      },

      validatePasswordRecoveryToken: async (token) => {
        // POST con el token en el CUERPO, no en la query: la query acaba escrita en
        // los logs del servidor y del ingress, y el token basta para cambiar la
        // contraseña de esa cuenta.
        const res = await fetch(getAuthApiUrl('/auth/password-recovery/validate'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'El link de recuperación es inválido o expiró')
        return {
          valid: !!data.valid,
          emailHint: data.emailHint,
          expiresAt: data.expiresAt,
          mfaRequired: Boolean(data.mfaRequired),
        }
      },

      resetPasswordWithToken: async (token, newPassword, confirmPassword, mfaCode) => {
        const res = await fetch(getAuthApiUrl('/auth/password-recovery/reset'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token, newPassword, confirmPassword, ...(mfaCode ? { mfaCode } : {}) }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo restablecer la contraseña')
      },

      getMfaStatus: async () => {
        const res = await get().authFetch(getAuthApiUrl('/auth/mfa/status'), {
          headers: get().getHeaders(),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo consultar MFA')
        return { enabled: Boolean(data.enabled) }
      },

      startMfaSetup: async () => {
        const res = await get().authFetch(getAuthApiUrl('/auth/mfa/setup/start'), {
          method: 'POST',
          headers: get().getHeaders(),
          body: JSON.stringify({}),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo iniciar MFA')
        return { otpauth: String(data.otpauth || ''), qrDataUrl: String(data.qrDataUrl || '') }
      },

      verifyMfaSetup: async (code) => {
        const res = await get().authFetch(getAuthApiUrl('/auth/mfa/setup/verify'), {
          method: 'POST',
          headers: get().getHeaders(),
          body: JSON.stringify({ code }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'Código MFA inválido')
        set((s) => ({ user: s.user ? { ...s.user, mfaEnabled: true } as any : null }))
      },

      disableMfa: async (password, code) => {
        const res = await get().authFetch(getAuthApiUrl('/auth/mfa/disable'), {
          method: 'POST',
          headers: get().getHeaders(),
          body: JSON.stringify({ password, code }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo desactivar MFA')
        set((s) => ({ user: s.user ? { ...s.user, mfaEnabled: false } as any : null }))
      },

      listSessions: async () => {
        const res = await get().authFetch(getAuthApiUrl('/auth/sessions'), {
          headers: get().getHeaders(),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudieron cargar las sesiones')
        return Array.isArray(data.sessions) ? data.sessions : []
      },

      revokeSession: async (sessionId) => {
        const res = await get().authFetch(getAuthApiUrl(`/auth/sessions/${encodeURIComponent(sessionId)}/revoke`), {
          method: 'POST',
          headers: get().getHeaders(),
          body: JSON.stringify({}),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudo cerrar la sesión')
        return { revokedCurrent: Boolean(data.revokedCurrent) }
      },

      revokeOtherSessions: async () => {
        const res = await get().authFetch(getAuthApiUrl('/auth/sessions/revoke-others'), {
          method: 'POST',
          headers: get().getHeaders(),
          body: JSON.stringify({}),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'No se pudieron cerrar las sesiones')
        return { revokedCount: Number(data.revokedCount || 0) }
      },

      refreshMe: async () => {
        const token = get().token
        if (!token) return
        const res = await get().authFetch(getAuthApiUrl('/auth/me'), {
          headers: get().getHeaders(),
        }).catch(() => null)
        if (!res?.ok) return
        const data = await res.json().catch(() => null)
        if (!data) return
        set((s) => {
          const userPayload = data?.user || data
          const nextUser = patchUserFromToken(s.token, userPayload)
          const nextMenus = Array.isArray(data?.menus)
            ? data.menus
            : Array.isArray(nextUser?.menus)
              ? nextUser!.menus!
              : s.menus
          persistMenus(nextMenus)
          return { user: nextUser, menus: nextMenus }
        })
      },

      // Catálogo global de permisos activos (no lo que tiene asignado el
      // usuario, sino qué permisos siguen habilitados en el sistema). Se usa
      // para que un permiso desactivado oculte su botón de acción incluso
      // para Admin/Root, que de otro modo bypasean el check por rol.
      fetchActivePermissionNames: async () => {
        const token = get().token
        if (!token) return
        const res = await fetch(getApiUrl('/auth/permissions/active'), {
          headers: get().getHeaders(),
        }).catch(() => null)
        if (!res?.ok) return
        const data = await res.json().catch(() => null)
        set({ activePermissionNames: Array.isArray(data?.data) ? data.data : [] })
      },

      updateUsername: async (username) => {
        const res = await fetch(getApiUrl('/auth/profile/username'), {
          method: 'PATCH',
          headers: get().getHeaders(),
          body: JSON.stringify({ username })
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'No se pudo actualizar username')
        if (data?.user) {
          const nextUser = patchUserFromToken(get().token, data.user)
          const nextMenus: MenuItem[] = Array.isArray(data?.menus)
            ? data.menus
            : Array.isArray(nextUser?.menus)
              ? nextUser!.menus!
              : get().menus
          persistMenus(nextMenus)
          set({ user: nextUser, menus: nextMenus })
        }
      },

      fetchPhone: async () => {
        const res = await fetch(getApiUrl('/auth/profile/phone'), {
          headers: get().getHeaders(),
        }).catch(() => null)
        if (!res?.ok) return null
        const data = await res.json().catch(() => null)
        return data?.phone || null
      },

      updatePhone: async (phone) => {
        const res = await fetch(getApiUrl('/auth/profile/phone'), {
          method: 'PATCH',
          headers: get().getHeaders(),
          body: JSON.stringify({ phone })
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo actualizar el teléfono')
      },

      fetchSocialNetworks: async () => {
        const res = await fetch(getApiUrl('/red-social'), {
          headers: get().getHeaders(),
        }).catch(() => null)
        if (!res?.ok) return []
        const data = await res.json().catch(() => null)
        return Array.isArray(data?.data) ? data.data : []
      },

      updateSocialNetwork: async (redSocial, username) => {
        const res = await fetch(getApiUrl('/red-social'), {
          method: 'POST',
          headers: get().getHeaders(),
          body: JSON.stringify({ redSocial, username })
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo actualizar la red social')
      },

      uploadAvatar: async (file) => {
        const token = get().token
        const form = new FormData()
        form.append('avatar', file)
        const res = await fetch(getApiUrl('/auth/profile/avatar'), {
          method: 'POST',
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          body: form,
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'No se pudo subir el avatar')
        if (data?.user) {
          const nextUser = patchUserFromToken(get().token, data.user)
          const nextMenus: MenuItem[] = Array.isArray(data?.menus)
            ? data.menus
            : Array.isArray(nextUser?.menus)
              ? nextUser!.menus!
              : get().menus
          persistMenus(nextMenus)
          set({ user: nextUser, menus: nextMenus })
        }
      },

      logout: async () => {
        const token = get().token
        const headers = token ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' }
        set({ token: null, user: null, menus: [], isAuthenticated: false })
        try {
          localStorage.removeItem('xtreme-auth')
          localStorage.removeItem(MENU_STORAGE_KEY)
          // Clear the previous user's UI theme so the next user doesn't inherit it.
          localStorage.removeItem('xtm-theme')
        } catch {
          // ignore storage cleanup errors
        }
        if (token) {
          await fetch(getAuthApiUrl('/auth/logout'), {
            method: 'POST',
            headers,
            body: JSON.stringify({}),
            credentials: 'include',
          }).catch(() => null)
        }
        await fetch(getAuthApiUrl('/auth/session/clear-cookie'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
          credentials: 'include',
        }).catch(() => null)
      }
    }),
    {
      name: 'xtreme-auth',
      onRehydrateStorage: () => (state, error) => {
        if (error) {
          // Keep app usable even if persisted auth payload is corrupted.
          console.error('auth store rehydrate error', error)
        }
        state?.setHasHydrated(true)
      },
      partialize: (state) => ({
        token: state.token,
        user: state.user,
        menus: state.menus,
        isAuthenticated: state.isAuthenticated,
      }),
    }
  )
)
