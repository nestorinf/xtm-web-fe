import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { getApiUrl } from '../config'

interface AuthUser {
  id: string
  name: string
  lastName: string
  email: string
  username?: string | null
  role: 'ADMINISTRADOR' | 'INSTRUCTOR' | 'DJ'
  scopes: string[]
  mustChangePassword: boolean
  djApproved?: boolean
}
type AuthRole = AuthUser['role']

const decodeJwtPayload = (token: string): Record<string, any> | null => {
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

const patchUserFromToken = (token: string | null, user: AuthUser | null): AuthUser | null => {
  if (!token || !user) return user
  const payload = decodeJwtPayload(token)
  if (!payload) return user
  const role = payload.role as AuthRole | undefined
  const scopes = Array.isArray(payload.scopes) ? payload.scopes as string[] : undefined
  if (!user.role && !role) return user
  return {
    ...user,
    role: (user.role || role) as AuthRole,
    scopes: user.scopes?.length ? user.scopes : scopes || [],
  }
}

interface AuthState {
  token: string | null
  user: AuthUser | null
  isAuthenticated: boolean
  hasHydrated: boolean
  setHasHydrated: (value: boolean) => void
  login: (email: string, password: string) => Promise<{ mustChangePassword: boolean }>
  register: (data: { name: string; lastName: string; email: string; cedula: string; requestedRole: 'INSTRUCTOR' | 'DJ' }) => Promise<void>
  changePassword: (currentPassword: string, newPassword: string, username?: string) => Promise<void>
  updateUsername: (username: string) => Promise<void>
  logout: () => void
  getHeaders: () => Record<string, string>
  hasScope: (scope: string) => boolean
  isAdmin: () => boolean
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      token: null,
      user: null,
      isAuthenticated: false,
      hasHydrated: false,
      setHasHydrated: (value) => set({ hasHydrated: value }),

      getHeaders: () => {
        const token = get().token
        return token ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' }
      },
      hasScope: (scope) => {
        const user = get().user
        if (!user) return false
        if (user.role === 'ADMINISTRADOR') return true
        return user.scopes.includes('*') || user.scopes.includes(scope)
      },
      isAdmin: () => get().user?.role === 'ADMINISTRADOR',

      login: async (email, password) => {
        const res = await fetch(getApiUrl('/auth/login'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password })
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'Error al iniciar sesión')
        set({ token: data.token, user: patchUserFromToken(data.token, data.user), isAuthenticated: true })
        return { mustChangePassword: data.mustChangePassword }
      },

      register: async ({ name, lastName, email, cedula, requestedRole }) => {
        const res = await fetch(getApiUrl('/auth/register'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, lastName, email, cedula, requestedRole })
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'Error al registrarse')
      },

      changePassword: async (currentPassword, newPassword, username) => {
        const res = await fetch(getApiUrl('/auth/change-password'), {
          method: 'POST',
          headers: get().getHeaders(),
          body: JSON.stringify({ currentPassword, newPassword, username })
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'Error al cambiar contraseña')
        if (data?.user) {
          set({ user: data.user })
        } else {
          set(s => ({
            user: s.user
              ? { ...s.user, mustChangePassword: false, username: username || s.user.username }
              : null
          }))
        }
      },

      updateUsername: async (username) => {
        const res = await fetch(getApiUrl('/auth/profile/username'), {
          method: 'PATCH',
          headers: get().getHeaders(),
          body: JSON.stringify({ username })
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'No se pudo actualizar username')
        if (data?.user) set({ user: data.user })
      },

      logout: () => {
        set({ token: null, user: null, isAuthenticated: false })
        try {
          localStorage.removeItem('xtreme-auth')
        } catch {
          // ignore storage cleanup errors
        }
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
        isAuthenticated: state.isAuthenticated,
      }),
    }
  )
)
