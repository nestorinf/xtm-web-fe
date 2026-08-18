import { useEffect, useState, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { getAuthApiUrl } from '../config'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type Permission = {
  id: number
  name: string
  description: string | null
  active: boolean
}

type Role = {
  id: number
  code: string
  name: string
  active: boolean
}

type UserSummary = {
  id: number
  name: string
  lastName: string
  email?: string
  username: string | null
  role?: { code: string; name: string } | null
  hasOverrides?: boolean
}

type UserPermissionOverride = {
  userId: number
  permissionId: number
  active: boolean
  // GRANT: le agrega un permiso que su rol no le da. DENY: le excluye uno
  // que su rol SÍ le da (solo a este usuario, el rol no se toca).
  type: 'GRANT' | 'DENY'
  permission: Permission
}

// ─── Categorías (solo presentación, no afecta el prefijo gen_/dj_/user_) ────

const CATEGORY_ORDER = [
  'Inicio', 'Buscar', 'Biblioteca', 'Djs', 'DJ — Gestión', 'Usuario', 'Administración', 'Otros',
] as const

const PERMISSION_CATEGORY: Record<string, string> = {
  gen_home_view: 'Inicio',

  gen_search: 'Buscar',
  gen_xtm: 'Buscar',

  gen_playlist_create: 'Biblioteca',
  gen_playlist_edit: 'Biblioteca',
  gen_playlist_delete: 'Biblioteca',
  gen_playlist_pin: 'Biblioteca',
  gen_playlist_visibility: 'Biblioteca',
  gen_playlist_share: 'Biblioteca',
  gen_track_like: 'Biblioteca',
  gen_track_upload: 'Biblioteca',
  gen_bpm_edit: 'Biblioteca',
  gen_playlist_detail_view: 'Biblioteca',

  gen_djs_directory_view: 'Djs',
  gen_mixer_access: 'Djs',
  gen_promotion_purchase: 'Djs',
  dj_promotion_view: 'Djs',
  gen_people_view: 'Djs',

  dj_folder_create: 'DJ — Gestión',
  dj_folder_edit: 'DJ — Gestión',
  dj_folder_delete: 'DJ — Gestión',
  dj_folder_share_private: 'DJ — Gestión',
  dj_folder_private_manage: 'DJ — Gestión',
  dj_folder_public_manage: 'DJ — Gestión',
  dj_album_create: 'DJ — Gestión',
  dj_promotion_create: 'DJ — Gestión',
  dj_promotion_manage: 'DJ — Gestión',
  dj_promotion_share: 'DJ — Gestión',
  dj_promotion_approve: 'DJ — Gestión',
  dj_master_access: 'DJ — Gestión',

  user_edit_profile: 'Usuario',
  user_change_password: 'Usuario',
  user_manage_sessions: 'Usuario',
  user_mfa: 'Usuario',
  user_change_theme: 'Usuario',
  user_membership: 'Usuario',
  user_library_custom: 'Usuario',

  gen_users_list: 'Administración',
  gen_users_create: 'Administración',
  gen_users_edit: 'Administración',
  gen_users_sessions: 'Administración',
  gen_permissions_admin: 'Administración',
  gen_app_versions_view: 'Administración',
  gen_app_versions_publish: 'Administración',
  gen_currency_list: 'Administración',
  gen_currency_create: 'Administración',
  gen_currency_edit: 'Administración',
  gen_bank_list: 'Administración',
  gen_bank_create: 'Administración',
  gen_bank_edit: 'Administración',
  gen_reports: 'Administración',
  gen_promotion_type_list: 'Administración',
  gen_promotion_type_create: 'Administración',
  gen_promotion_type_edit: 'Administración',
  gen_bank_account_list: 'Administración',
  gen_bank_account_create: 'Administración',
  gen_bank_account_edit: 'Administración',
  gen_billing_rate_list: 'Administración',
  gen_billing_rate_create: 'Administración',
  gen_billing_rate_edit: 'Administración',
  gen_billing_rate_automatic: 'Administración',
}

const categoryOf = (name: string) => PERMISSION_CATEGORY[name] ?? 'Otros'

function groupByCategory<T extends { name: string }>(items: T[]): { category: string; items: T[] }[] {
  const buckets = new Map<string, T[]>()
  for (const item of items) {
    const category = categoryOf(item.name)
    if (!buckets.has(category)) buckets.set(category, [])
    buckets.get(category)!.push(item)
  }
  return CATEGORY_ORDER
    .filter((category) => buckets.has(category))
    .map((category) => ({ category, items: buckets.get(category)! }))
}

// ─── Tab: Permisos ──────────────────────────────────────────────────────────

function TabPermisos() {
  const [permissions, setPermissions] = useState<Permission[]>([])
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [formName, setFormName] = useState('')
  const [formDesc, setFormDesc] = useState('')
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const [editing, setEditing] = useState<Permission | null>(null)
  const [deletingId, setDeletingId] = useState<number | null>(null)

  const headers = useAuthStore.getState().getHeaders()

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  const resetForm = () => {
    setEditing(null)
    setFormName('')
    setFormDesc('')
    setError('')
  }

  const openEdit = (p: Permission) => {
    setEditing(p)
    setFormName(p.name)
    setFormDesc(p.description ?? '')
    setError('')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(getAuthApiUrl('/admin/permissions'), { headers })
      const json = await res.json().catch(() => ({}))
      if (res.ok) setPermissions(json.data ?? [])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const handleSubmit = async () => {
    setError('')
    const name = formName.trim()
    const desc = formDesc.trim()
    if (!name) { setError('El nombre es requerido'); return }
    if (!desc) { setError('La descripción es requerida'); return }
    setSubmitting(true)
    try {
      if (editing) {
        const res = await fetch(getAuthApiUrl(`/admin/permissions/${editing.id}`), {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ description: desc }),
        })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(json?.message || 'No se pudo guardar')
        setPermissions((prev) => prev.map((item) => item.id === editing.id ? { ...item, description: desc } : item))
        showToast('Permiso actualizado')
        resetForm()
      } else {
        const res = await fetch(getAuthApiUrl('/admin/permissions'), {
          method: 'POST',
          headers,
          body: JSON.stringify({ name, description: desc }),
        })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(json?.message || 'No se pudo crear')
        showToast('Permiso creado')
        resetForm()
        void load()
      }
    } catch (e: any) {
      setError(e?.message || 'Error')
    } finally {
      setSubmitting(false)
    }
  }

  const handleDelete = async (p: Permission, e: React.MouseEvent) => {
    e.stopPropagation()
    if (deletingId === p.id) return
    setDeletingId(p.id)
    try {
      const res = await fetch(getAuthApiUrl(`/admin/permissions/${p.id}`), {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ active: false }),
      })
      if (!res.ok) throw new Error()
      setPermissions((prev) => prev.filter((item) => item.id !== p.id))
      if (editing?.id === p.id) resetForm()
      showToast('Permiso eliminado')
    } catch {
      showToast('No se pudo eliminar')
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <div className="space-y-4">
      {/* Form crear / editar */}
      <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-3">
        <p className="text-sm font-bold">{editing ? 'Editar permiso' : 'Nuevo permiso'}</p>
        <input
          className={`w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm ${editing ? 'opacity-50 pointer-events-none' : ''}`}
          placeholder="Nombre del permiso"
          value={formName}
          onChange={(e) => setFormName(e.target.value)}
          readOnly={!!editing}
        />
        <input
          className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
          placeholder="Descripción"
          value={formDesc}
          onChange={(e) => setFormDesc(e.target.value)}
        />
        {error && <p className="text-xs text-red-400">{error}</p>}
        <div className="flex gap-2">
          {editing && (
            <button
              onClick={resetForm}
              className="flex-1 py-2 rounded-xl bg-white/10 text-sm font-bold transition-opacity"
            >
              Cancelar
            </button>
          )}
          <button
            onClick={() => void handleSubmit()}
            disabled={submitting}
            className="flex-1 py-2 rounded-xl bg-xtreme-green text-black font-bold text-sm transition-opacity disabled:opacity-50"
          >
            {submitting ? (editing ? 'Guardando…' : 'Creando…') : (editing ? 'Editar permiso' : 'Crear permiso')}
          </button>
        </div>
      </div>

      {/* List */}
      {loading ? (
        <p className="text-sm text-gray-500 text-center py-6">Cargando…</p>
      ) : (
        <div className="space-y-2">
          {permissions.map((p) => (
            <div
              key={p.id}
              className={`flex items-center justify-between theme-surface border rounded-xl px-4 py-3 gap-3 ${editing?.id === p.id ? 'border-xtreme-green/50' : 'border-white/10'}`}
            >
              <button
                onClick={() => openEdit(p)}
                className="flex-1 min-w-0 text-left theme-pressable"
              >
                <p className="text-sm font-bold">{p.description || p.name}</p>
              </button>
              <button
                title="Eliminar permiso"
                onClick={(e) => void handleDelete(p, e)}
                disabled={deletingId === p.id}
                className="shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-gray-500 hover:text-red-400 hover:bg-red-400/10 transition-colors disabled:opacity-40"
              >
                <Icon name={deletingId === p.id ? 'hourglass_empty' : 'delete'} className="text-[18px]" />
              </button>
            </div>
          ))}
        </div>
      )}

      {toast && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 bg-black/80 text-white text-sm px-4 py-2 rounded-full z-50">
          {toast}
        </div>
      )}
    </div>
  )
}

// ─── Tab: Por Rol ────────────────────────────────────────────────────────────

// Botón de un permiso individual dentro de un rol expandido. Extraído del
// .map anidado (rol → categoría → permiso) de TabPorRol para acotar su
// complejidad; el JSX y el criterio de estilos son idénticos al original.
function PermissionButton({
  role,
  perm,
  isAssigned,
  isBusy,
  onToggle,
}: {
  role: Role
  perm: Permission
  isAssigned: boolean
  isBusy: boolean
  onToggle: (roleCode: string, roleId: number, permId: number, isAssigned: boolean) => void
}) {
  return (
    <button
      onClick={() => onToggle(role.code, role.id, perm.id, isAssigned)}
      disabled={isBusy}
      className={`w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-all ${isAssigned
          ? 'bg-xtreme-green/15 border border-xtreme-green/40'
          : 'bg-white/5 border border-white/10'
        } ${isBusy ? 'opacity-50' : ''}`}
    >
      <Icon
        name={isBusy ? 'autorenew' : isAssigned ? 'check_circle' : 'radio_button_unchecked'}
        className={`text-lg shrink-0 ${isBusy ? 'animate-spin' : isAssigned ? 'text-xtreme-green' : 'text-gray-500'}`}
      />
      <span className={`text-sm ${isAssigned ? 'theme-text-primary font-semibold' : 'theme-text-muted'}`}>
        {perm.description || perm.name}
      </span>
    </button>
  )
}

function TabPorRol() {
  const [roles, setRoles] = useState<Role[]>([])
  const [permissions, setPermissions] = useState<Permission[]>([])
  const [assigned, setAssigned] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [toast, setToast] = useState('')
  const [expandedRoleIds, setExpandedRoleIds] = useState<Set<number>>(new Set())

  const headers = useAuthStore.getState().getHeaders()

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  const toggleExpanded = (roleId: number) => {
    setExpandedRoleIds((prev) => {
      const next = new Set(prev)
      if (next.has(roleId)) next.delete(roleId)
      else next.add(roleId)
      return next
    })
  }

  useEffect(() => {
    void (async () => {
      setLoading(true)
      try {
        const res = await fetch(getAuthApiUrl('/admin/role-permissions'), { headers })
        const json = await res.json().catch(() => ({}))
        if (res.ok) {
          setRoles(json.roles ?? [])
          setPermissions(json.permissions ?? [])
          setAssigned(new Set(json.assigned ?? []))
        }
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  const toggle = async (roleCode: string, roleId: number, permId: number, isAssigned: boolean) => {
    const key = `${roleId}:${permId}`
    if (busy === key) return
    setBusy(key)
    try {
      const method = isAssigned ? 'DELETE' : 'POST'
      const res = await fetch(getAuthApiUrl(`/admin/role-permissions/${roleCode}/${permId}`), { method, headers, body: '{}' })
      if (!res.ok) throw new Error()
      setAssigned((prev) => {
        const next = new Set(prev)
        if (isAssigned) next.delete(key)
        else next.add(key)
        return next
      })
      showToast(isAssigned ? 'Permiso eliminado del rol' : 'Permiso asignado al rol')
    } catch {
      showToast('No se pudo actualizar')
    } finally {
      setBusy(null)
    }
  }

  if (loading) return <p className="text-sm text-gray-500 text-center py-6">Cargando…</p>

  // Categorías/permisos de un rol expandido. Extraído del .map anidado (rol →
  // categoría → permiso) para acotar su complejidad; el JSX es idéntico al
  // original.
  const renderRolePermissionCategories = (role: Role) => (
    <div className="space-y-3 pt-1">
      {groupByCategory(permissions).map(({ category, items }) => (
        <div key={category} className="space-y-1.5">
          <p className="text-xs font-bold text-gray-500 uppercase tracking-wide px-1">{category}</p>
          {items.map((perm) => {
            const key = `${role.id}:${perm.id}`
            return (
              <PermissionButton
                key={perm.id}
                role={role}
                perm={perm}
                isAssigned={assigned.has(key)}
                isBusy={busy === key}
                onToggle={toggle}
              />
            )
          })}
        </div>
      ))}
    </div>
  )

  return (
    <div className="space-y-4">
      {roles.map((role) => {
        const isExpanded = expandedRoleIds.has(role.id)
        const assignedCount = permissions.filter((perm) => assigned.has(`${role.id}:${perm.id}`)).length
        return (
          <div key={role.id} className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
            <button
              type="button"
              onClick={() => toggleExpanded(role.id)}
              className="w-full flex items-center justify-between gap-3 text-left"
            >
              <p className="text-sm font-bold">
                {role.name} <span className="text-gray-500 font-mono text-xs">({role.code})</span>
                <span className="text-gray-500 text-xs font-normal ml-2">{assignedCount}/{permissions.length} permisos</span>
              </p>
              <Icon name={isExpanded ? 'expand_less' : 'expand_more'} className="text-xl text-gray-400 shrink-0" />
            </button>
            {isExpanded && renderRolePermissionCategories(role)}
          </div>
        )
      })}

      {toast && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 bg-black/80 text-white text-sm px-4 py-2 rounded-full z-50">
          {toast}
        </div>
      )}
    </div>
  )
}

// ─── Tab: Por Usuario ────────────────────────────────────────────────────────

const initialOf = (name: string) => (name.trim()[0] || '?').toUpperCase()
const hueOf = (name: string) => (name.charCodeAt(0) * 47) % 360

// Funciones de módulo: mismas reglas de badge/ícono que tenía inline
// UserPermissionButton, separadas para que Sonar puntúe su complejidad
// aparte (mismo criterio usado en el resto de la limpieza de Sonar).
const permissionBadge = (override: UserPermissionOverride | undefined, comesFromRole: boolean): string | null => {
  if (override) return override.type === 'DENY' ? 'Excluido' : 'Agregado'
  if (comesFromRole) return 'Por rol'
  return null
}

const permissionBadgeClassName = (override: UserPermissionOverride | undefined) => {
  if (override?.type === 'DENY') return 'bg-red-500/15 text-red-300'
  if (override?.type === 'GRANT') return 'bg-xtreme-green/15 text-xtreme-green'
  return 'bg-white/10 text-gray-400'
}

const permissionIconName = (isBusy: boolean, effectiveChecked: boolean) =>
  isBusy ? 'autorenew' : effectiveChecked ? 'check_circle' : 'radio_button_unchecked'

const permissionIconTint = (isBusy: boolean, effectiveChecked: boolean) => {
  if (isBusy) return ''
  if (effectiveChecked) return 'text-xtreme-green'
  return 'text-gray-500'
}

// Botón de un permiso individual para un usuario (con override GRANT/DENY).
// Extraído del .map anidado (categoría → permiso) de TabPorUsuario para
// acotar su complejidad; el JSX y las reglas de badge son idénticas.
function UserPermissionButton({
  perm,
  override,
  comesFromRole,
  isBusy,
  onToggle,
}: {
  perm: Permission
  override: UserPermissionOverride | undefined
  comesFromRole: boolean
  isBusy: boolean
  onToggle: (permId: number) => void
}) {
  const effectiveChecked = override ? override.type === 'GRANT' : comesFromRole
  const badge = permissionBadge(override, comesFromRole)
  const badgeClassName = permissionBadgeClassName(override)

  const buttonClassName = `w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-all ${effectiveChecked
      ? 'bg-xtreme-green/15 border border-xtreme-green/40'
      : 'bg-white/5 border border-white/10'
    } ${isBusy ? 'opacity-50' : ''}`
  const iconName = permissionIconName(isBusy, effectiveChecked)
  const iconClassName = `text-lg shrink-0 ${isBusy ? 'animate-spin' : permissionIconTint(isBusy, effectiveChecked)}`
  const labelClassName = `flex-1 min-w-0 text-sm ${effectiveChecked ? 'theme-text-primary font-semibold' : 'theme-text-muted'}`

  return (
    <button onClick={() => onToggle(perm.id)} disabled={isBusy} className={buttonClassName}>
      <Icon name={iconName} className={iconClassName} />
      <span className={labelClassName}>{perm.description || perm.name}</span>
      {badge && (
        <span className={`shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded-full ${badgeClassName}`}>
          {badge}
        </span>
      )}
    </button>
  )
}

function TabPorUsuario() {
  const [djUsers, setDjUsers] = useState<UserSummary[]>([])
  const [loadingList, setLoadingList] = useState(true)
  const [selectedUser, setSelectedUser] = useState<UserSummary | null>(null)
  const [allPermissions, setAllPermissions] = useState<Permission[]>([])
  const [overrides, setOverrides] = useState<UserPermissionOverride[]>([])
  // Permisos que el usuario ya tiene por defecto vía su rol asignado — se
  // muestran tildados aunque no exista override, y sirven para decidir si
  // marcar/desmarcar crea un GRANT o un DENY.
  const [rolePermissionIds, setRolePermissionIds] = useState<number[]>([])
  const [loadingUser, setLoadingUser] = useState(false)
  const [busy, setBusy] = useState<number | null>(null)
  const [toast, setToast] = useState('')

  const headers = useAuthStore.getState().getHeaders()

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  useEffect(() => {
    void (async () => {
      setLoadingList(true)
      try {
        const res = await fetch(getAuthApiUrl('/admin/dj-users'), { headers })
        const json = await res.json().catch(() => ({}))
        if (res.ok) setDjUsers(json.data ?? [])
      } finally {
        setLoadingList(false)
      }
    })()
  }, [])

  const selectUser = async (user: UserSummary) => {
    if (selectedUser?.id === user.id) { setSelectedUser(null); return }
    setSelectedUser(user)
    setLoadingUser(true)
    try {
      const res = await fetch(getAuthApiUrl(`/admin/user-permissions/${user.id}`), { headers })
      const json = await res.json().catch(() => ({}))
      if (res.ok) {
        setAllPermissions(json.allPermissions ?? [])
        setOverrides(json.overrides ?? [])
        setRolePermissionIds(json.rolePermissionIds ?? [])
      }
    } finally {
      setLoadingUser(false)
    }
  }

  // Si hay override, siempre lo quitamos (vuelve al default de su rol). Si no
  // hay override, creamos uno: DENY si el permiso venía por su rol (lo
  // excluye solo para este usuario), GRANT si no (se lo agrega solo a él).
  // El rol en sí nunca se modifica desde acá.
  const toggleOverride = async (permId: number) => {
    if (busy === permId || !selectedUser) return
    const existing = overrides.find((o) => o.permissionId === permId)
    const comesFromRole = rolePermissionIds.includes(permId)
    setBusy(permId)
    try {
      if (existing) {
        const res = await fetch(getAuthApiUrl(`/admin/user-permissions/${selectedUser.id}/${permId}`), {
          method: 'DELETE', headers, body: '{}',
        })
        if (!res.ok) throw new Error()
        const next = overrides.filter((o) => o.permissionId !== permId)
        setOverrides(next)
        setDjUsers((prev) => prev.map((u) => u.id === selectedUser.id ? { ...u, hasOverrides: next.length > 0 } : u))
        showToast(comesFromRole ? 'Restaurado al valor del rol' : 'Permiso quitado')
      } else {
        const type: 'GRANT' | 'DENY' = comesFromRole ? 'DENY' : 'GRANT'
        const res = await fetch(getAuthApiUrl(`/admin/user-permissions/${selectedUser.id}/${permId}`), {
          method: 'POST', headers, body: JSON.stringify({ type }),
        })
        if (!res.ok) throw new Error()
        const perm = allPermissions.find((p) => p.id === permId)!
        setOverrides((prev) => [...prev, { userId: selectedUser.id, permissionId: permId, active: true, type, permission: perm }])
        setDjUsers((prev) => prev.map((u) => u.id === selectedUser.id ? { ...u, hasOverrides: true } : u))
        showToast(type === 'DENY' ? 'Permiso excluido para este usuario' : 'Permiso añadido')
      }
    } catch {
      showToast('No se pudo actualizar')
    } finally {
      setBusy(null)
    }
  }

  // Categorías/permisos con override del usuario seleccionado. Extraído del
  // .map anidado (usuario → categoría → permiso) para acotar su complejidad;
  // el JSX es idéntico al original.
  const renderUserPermissionCategories = () => {
    // Map en vez de buscar con .find() dentro del .map anidado: mismo resultado,
    // un nivel menos de función anidada (S2004 marcaba >4 niveles) y evita el
    // recorrido O(n) de overrides por cada permiso listado.
    const overrideByPermId = new Map(overrides.map((o) => [o.permissionId, o]))
    return (
      <div className="space-y-3">
        {groupByCategory(allPermissions).map(({ category, items }) => (
          <div key={category} className="space-y-1.5">
            <p className="text-xs font-bold text-gray-500 uppercase tracking-wide px-1">{category}</p>
            {items.map((perm) => (
              <UserPermissionButton
                key={perm.id}
                perm={perm}
                override={overrideByPermId.get(perm.id)}
                comesFromRole={rolePermissionIds.includes(perm.id)}
                isBusy={busy === perm.id}
                onToggle={toggleOverride}
              />
            ))}
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Lista de DJs */}
      {loadingList ? (
        <p className="text-sm text-gray-500 text-center py-6">Cargando DJs…</p>
      ) : djUsers.length === 0 ? (
        <p className="text-sm text-gray-500 text-center py-6">No hay usuarios con rol DJ.</p>
      ) : (
        <div className="space-y-2">
          {djUsers.map((u) => {
            const label = `${u.name} ${u.lastName}`.trim()
            const isSelected = selectedUser?.id === u.id
            return (
              <div key={u.id}>
                <button
                  onClick={() => void selectUser(u)}
                  className={`w-full flex items-center gap-3 rounded-2xl border p-3 text-left transition-all theme-pressable ${isSelected
                      ? 'border-xtreme-green/60 bg-xtreme-green/5'
                      : 'theme-surface border-white/10'
                    }`}
                >
                  <div
                    className="w-10 h-10 rounded-full flex items-center justify-center shrink-0"
                    style={{ background: `hsl(${hueOf(label)},45%,32%)` }}
                  >
                    <span className="text-base font-bold text-white">{initialOf(label)}</span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold truncate">{label}</p>
                    {u.username && <p className="text-xs text-gray-400 truncate">@{u.username}</p>}
                    {u.hasOverrides && (
                      <p className="text-[11px] text-xtreme-green font-semibold mt-0.5">Este usuario tiene permisos asignados</p>
                    )}
                  </div>
                  <Icon name={isSelected ? 'expand_less' : 'expand_more'} className="text-xl text-gray-400 shrink-0" />
                </button>

                {/* Permisos del usuario — aparecen justo debajo de él, no al final de la lista */}
                {isSelected && (
                  <div className="theme-surface border border-white/10 rounded-2xl p-4 mt-2 space-y-3">
                    {loadingUser ? (
                      <p className="text-sm text-gray-500 text-center py-4">Cargando…</p>
                    ) : (
                      renderUserPermissionCategories()
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {toast && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 bg-black/80 text-white text-sm px-4 py-2 rounded-full z-50">
          {toast}
        </div>
      )}
    </div>
  )
}

// ─── Vista principal ─────────────────────────────────────────────────────────

type Tab = 'permisos' | 'por-rol' | 'por-usuario'

export default function PermissionsAdmin() {
  const navigate = useNavigate()
  const [tab, setTab] = useState<Tab>('permisos')

  const TABS: { id: Tab; label: string }[] = [
    { id: 'permisos', label: 'Permisos' },
    { id: 'por-rol', label: 'Por Rol' },
    { id: 'por-usuario', label: 'Por Usuario' },
  ]

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      {/* Header */}
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-5 pb-3">
        <div className="flex items-center gap-3 mb-3">
          <button
            onClick={() => navigate(-1)}
            className="w-9 h-9 rounded-full theme-surface flex items-center justify-center theme-text-secondary"
          >
            <Icon name="arrow_back" />
          </button>
          <h1 className="text-[22px] font-black leading-none">Permisos</h1>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 theme-soft rounded-xl p-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all ${tab === t.id
                  ? 'bg-xtreme-green text-black'
                  : 'theme-text-secondary'
                }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="px-4 mt-4">
        {tab === 'permisos' && <TabPermisos />}
        {tab === 'por-rol' && <TabPorRol />}
        {tab === 'por-usuario' && <TabPorUsuario />}
      </div>
    </div>
  )
}
