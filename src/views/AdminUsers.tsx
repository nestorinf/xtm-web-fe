import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { getApiUrl } from '../config'
import { formatAmount, formatDateDisplay } from '../utils/promotionHelpers'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type PaymentHistoryItem = {
  id: number
  paymentDate: string
  referenceNo: string
  bankName: string
  amount?: number | string | null
  createdAt: string
}

type MembershipPaymentRequest = {
  id: number
  paymentDate: string
  referenceNo: string
  bankName: string
  amount: number | string
  status: 'PENDING' | 'APPROVED' | 'REJECTED'
  createdAt: string
}

type AdminUser = {
  id: string
  name: string
  lastName: string
  email: string
  username?: string | null
  cedula: string
  role: 'ROOT' | 'ADMINISTRADOR' | 'INSTRUCTOR' | 'DJ' | null
  djApproved: boolean
  mustChangePassword?: boolean
  subscriptionActive: boolean
  subscriptionStartedAt?: string | null
  paymentHistory?: PaymentHistoryItem[]
  paymentRequests?: MembershipPaymentRequest[]
}

export default function AdminUsers() {
  const navigate = useNavigate()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canViewUsers = hasPermission('gen_users_list')
  const canCreateUsers = hasPermission('gen_users_create')
  const canEditUsers = hasPermission('gen_users_edit')
  const canValidateMembership = hasPermission('gen_validate_payment_membership')
  const getHeaders = useAuthStore((s) => s.getHeaders)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [resendingId, setResendingId] = useState<string | null>(null)
  const [users, setUsers] = useState<AdminUser[]>([])
  const [confirmSubscriptionAction, setConfirmSubscriptionAction] = useState<{ user: AdminUser; active: boolean } | null>(null)
  const [confirmDjAction, setConfirmDjAction] = useState<{ user: AdminUser; approved: boolean } | null>(null)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const fetchUsers = async () => {
    if (!canViewUsers) return
    setLoading(true)
    setError('')
    try {
      const res = await fetch(getApiUrl('/auth/admin/users'), { headers: getHeaders() })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo cargar usuarios')
      const list = (data.data || []) as AdminUser[]
      setUsers(list)
    } catch (e: any) {
      setError(e.message || 'Error cargando usuarios')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void fetchUsers()
  }, [canViewUsers])

  const totals = useMemo(() => {
    const nonAdminUsers = users.filter((u) => u.role !== 'ADMINISTRADOR' && u.role !== 'ROOT')
    const total = users.length
    const djs = users.filter((u) => u.role === 'DJ').length
    const active = nonAdminUsers.filter((u) => u.subscriptionActive).length
    const inactive = nonAdminUsers.filter((u) => !u.subscriptionActive).length
    return { total, djs, active, inactive }
  }, [users])

  type RoleFilter = 'all' | 'instructor' | 'dj_active' | 'instructor_subscribed'
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [page, setPage] = useState(1)
  const PAGE_SIZE = 3

  const filteredUsers = useMemo(() => {
    let list = users
    if (roleFilter === 'instructor') list = list.filter((u) => u.role === 'INSTRUCTOR')
    else if (roleFilter === 'dj_active') list = list.filter((u) => u.role === 'DJ' && u.djApproved)
    else if (roleFilter === 'instructor_subscribed') list = list.filter((u) => u.role === 'INSTRUCTOR' && u.subscriptionStartedAt != null)

    const q = searchQuery.trim().toLowerCase()
    if (q) {
      list = list.filter((u) =>
        u.email.toLowerCase().includes(q) ||
        u.cedula.toLowerCase().includes(q) ||
        (u.username || '').toLowerCase().includes(q)
      )
    }
    return list
  }, [users, roleFilter, searchQuery])

  useEffect(() => {
    setPage(1)
  }, [roleFilter, searchQuery])

  const totalPages = Math.max(1, Math.ceil(filteredUsers.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const pagedUsers = filteredUsers.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)

  const roleFilterOptions: { key: RoleFilter; label: string }[] = [
    { key: 'all', label: 'Todos' },
    { key: 'instructor', label: 'Instructores' },
    { key: 'dj_active', label: 'DJ activos' },
    { key: 'instructor_subscribed', label: 'Instructores con suscripción' },
  ]

  const updateDjApproval = async (userId: string, approved: boolean) => {
    try {
      const res = await fetch(getApiUrl(`/auth/admin/users/${userId}/dj-approval`), {
        method: 'PATCH',
        headers: getHeaders(),
        body: JSON.stringify({ approved }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo actualizar DJ')
      await fetchUsers()
    } catch (e: any) {
      setError(e.message || 'No se pudo actualizar DJ')
    }
  }

  const updateSubscription = async (user: AdminUser, active: boolean) => {
    if (user.role === 'ROOT') return
    try {
      const body: Record<string, any> = { subscriptionActive: active }
      const res = await fetch(getApiUrl(`/auth/admin/users/${user.id}/subscription`), {
        method: 'PATCH',
        headers: getHeaders(),
        body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo actualizar suscripción')
      await fetchUsers()
    } catch (e: any) {
      setError(e.message || 'No se pudo actualizar suscripción')
    }
  }

  // Reenvía la clave temporal a un usuario que aún no ingresó por primera vez.
  // El backend valida (mustChangePassword) y regenera la clave; reusa el mismo
  // correo de creación.
  const resendTempPassword = async (user: AdminUser) => {
    setError('')
    setNotice('')
    setResendingId(user.id)
    try {
      const res = await fetch(getApiUrl(`/auth/admin/users/${user.id}/resend-temp-password`), {
        method: 'POST',
        headers: getHeaders(),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo reenviar la contraseña')
      setNotice(`Se reenvió la clave temporal a ${user.email}`)
    } catch (e: any) {
      setError(e.message || 'No se pudo reenviar la contraseña')
    } finally {
      setResendingId(null)
    }
  }

  if (!canViewUsers) {
    return (
      <div className="px-4 py-8">
        <p className="text-sm theme-text-secondary">No tienes acceso a esta sección.</p>
      </div>
    )
  }

  return (
    <div className="px-4 py-4 pb-28 space-y-4">
      <div className="flex items-center gap-3">
        <button onClick={() => navigate(-1)} className="w-9 h-9 rounded-full theme-surface flex items-center justify-center theme-text-secondary shrink-0">
          <Icon name="arrow_back" />
        </button>
        <h1 className="text-lg font-bold truncate flex-1">Administrar Usuarios</h1>
      </div>
      <div className="theme-surface rounded-2xl p-4 border border-white/10">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm theme-text-secondary">Alta, aprobación DJ y membresías</p>
          </div>
          {canCreateUsers && (
            <button
              onClick={() => navigate('/admin/users/create')}
              className="btn-base btn-primary rounded-full px-3 py-2 text-xs font-bold inline-flex items-center gap-1"
            >
              <Icon name="group_add" className="text-base" />
              Usuario
            </button>
          )}
        </div>
        <div className="flex gap-2 mt-3 text-xs">
          <span className="px-2 py-1 rounded-lg theme-soft">Total de usuarios: {totals.total}</span>
          <span className="px-2 py-1 rounded-lg theme-soft">DJ: {totals.djs}</span>
          <span className="px-2 py-1 rounded-lg theme-soft">Suscripción activa: {totals.active}</span>
          <span className="px-2 py-1 rounded-lg theme-soft">Suscripción inactiva: {totals.inactive}</span>
        </div>
      </div>

      <div className="theme-surface rounded-2xl p-3 border border-white/10 space-y-3">
        <div className="relative">
          <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-base theme-text-secondary" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar por correo, cédula o usuario..."
            className="w-full theme-soft border border-white/10 rounded-lg pl-9 pr-3 py-2 text-sm"
          />
        </div>
        <div className="flex gap-2 overflow-x-auto no-scrollbar">
          {roleFilterOptions.map((opt) => (
            <button
              key={opt.key}
              onClick={() => setRoleFilter(opt.key)}
              className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                roleFilter === opt.key ? 'btn-primary' : 'btn-secondary'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {error && <p className="text-sm text-red-300">{error}</p>}
      {notice && <p className="text-sm text-green-300">{notice}</p>}
      {loading && <p className="text-sm theme-text-secondary">Cargando usuarios...</p>}
      {!loading && filteredUsers.length === 0 && (
        <p className="text-sm theme-text-secondary text-center py-6">No se encontraron usuarios con ese filtro.</p>
      )}

      <div className="space-y-3">
        {pagedUsers.map((u) => {
          const isExpanded = expandedIds.has(u.id)
          const hasPendingRequests = !!u.paymentRequests?.length
          return (
          <div key={u.id} className="theme-surface rounded-2xl p-3 border border-white/10">
            <button
              type="button"
              onClick={() => toggleExpanded(u.id)}
              className="w-full flex items-start justify-between gap-3 text-left"
            >
              <div className="min-w-0">
                <p className="font-bold flex items-center gap-2">
                  {u.name} {u.lastName}
                  {hasPendingRequests && (
                    <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" title="Pagos pendientes por validar" />
                  )}
                </p>
                {isExpanded && (
                  <>
                    <p className="text-xs theme-text-secondary truncate">{u.email}</p>
                    <p className="text-xs theme-text-secondary">Rol: {u.role || 'SIN ROL'} · Cédula: {u.cedula}</p>
                    <p className="text-xs theme-text-secondary">
                      DJ aprobado: {u.djApproved ? 'Sí' : 'No'} · Suscripción:{' '}
                      {u.role === 'ROOT'
                        ? <span className="font-semibold">No aplica</span>
                        : u.subscriptionActive
                          ? <span className="text-emerald-400 font-semibold">Activa</span>
                          : <span className="text-red-400 font-semibold">Inactiva</span>}
                    </p>
                  </>
                )}
              </div>
              <Icon name={isExpanded ? 'expand_less' : 'expand_more'} className="text-2xl theme-text-secondary shrink-0" />
            </button>

            {isExpanded && (u.role !== 'ROOT' ? (
              <>
                {canEditUsers && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {(u.mustChangePassword || u.subscriptionActive) && (
                    <button
                      onClick={() => resendTempPassword(u)}
                      disabled={resendingId === u.id}
                      className="theme-soft border border-amber-400/40 text-amber-300 rounded-lg px-3 py-2 text-xs font-bold inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <Icon name="mail" className="text-sm" />
                      {resendingId === u.id ? 'Enviando...' : 'Reenviar contraseña'}
                    </button>
                  )}
                  {u.role === 'DJ' && (
                    <button
                      onClick={() => setConfirmDjAction({ user: u, approved: !u.djApproved })}
                      className={u.djApproved
                        ? 'theme-soft border border-red-400/40 text-red-300 rounded-lg px-3 py-2 text-xs font-bold'
                        : 'btn-base btn-primary rounded-lg px-3 py-2 text-xs font-bold'}
                    >
                      {u.djApproved ? 'Quitar aprobación DJ' : 'Aprobar DJ'}
                    </button>
                  )}
                  {canValidateMembership && (
                    <button
                      onClick={() => navigate(`/admin/membership/history?userId=${u.id}`)}
                      className="btn-base btn-primary rounded-lg px-3 py-2 text-xs font-bold"
                    >
                      Ver membresía
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setConfirmSubscriptionAction({ user: u, active: !u.subscriptionActive })
                    }}
                    className={u.subscriptionActive
                      ? 'theme-soft border border-red-400/40 text-red-300 rounded-lg px-3 py-2 text-xs font-bold'
                      : 'theme-soft border border-emerald-400/40 text-emerald-300 rounded-lg px-3 py-2 text-xs font-bold'}
                  >
                    {u.subscriptionActive ? 'Marcar Inactiva' : 'Activar suscripción'}
                  </button>
                </div>
                )}
                {!!u.paymentHistory?.length && (
                  <div className="mt-3 pt-2 border-t border-white/10">
                    <p className="text-xs font-bold uppercase tracking-wide theme-text-secondary mb-1">Histórico de pagos</p>
                    <div className="space-y-1">
                      {u.paymentHistory.slice(0, 3).map((p) => (
                        <p key={p.id} className="text-xs theme-text-secondary">
                          {formatDateDisplay(p.paymentDate)} · {p.bankName} · Ref: {p.referenceNo}
                          {p.amount ? ` · $${formatAmount(p.amount)}` : ''}
                        </p>
                      ))}
                    </div>
                  </div>
                )}
                {!!u.paymentRequests?.length && (
                  <div className="mt-3 pt-2 border-t border-amber-300/20">
                    <p className="text-xs font-bold uppercase tracking-wide text-amber-300 mb-2">
                      {u.paymentRequests.length} pago(s) pendiente(s) por validar
                    </p>
                    <button
                      onClick={() => navigate(`/admin/membership/requests?userId=${u.id}`)}
                      className="text-xs font-bold text-amber-300 underline"
                    >
                      Ir a revisión de membresía
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="mt-3 pt-2 border-t border-white/10">
                <p className="text-xs theme-text-secondary">Suscripción e historial de pagos: No aplica para ROOT.</p>
              </div>
            ))}
          </div>
          )
        })}
      </div>

      {filteredUsers.length > PAGE_SIZE && (
        <div className="flex items-center justify-between gap-2 pt-1">
          <button
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={safePage <= 1}
            className="btn-base btn-secondary rounded-full px-3 py-1.5 text-xs font-bold disabled:opacity-40"
          >
            <Icon name="chevron_left" className="text-base" />
          </button>
          <p className="text-xs theme-text-secondary">Página {safePage} de {totalPages}</p>
          <button
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={safePage >= totalPages}
            className="btn-base btn-secondary rounded-full px-3 py-1.5 text-xs font-bold disabled:opacity-40"
          >
            <Icon name="chevron_right" className="text-base" />
          </button>
        </div>
      )}

      {confirmSubscriptionAction && (
        <div className="fixed inset-0 z-[1200] bg-black/60 backdrop-blur-[2px] px-4 py-6 flex items-center justify-center">
          <div className="w-full max-w-md theme-surface border border-white/15 rounded-2xl p-4">
            <h3 className="text-lg font-extrabold">Confirmar acción</h3>
            <p className="mt-2 text-sm theme-text-secondary">
              {confirmSubscriptionAction.active ? '¿Deseas activar' : '¿Deseas marcar como inactiva'} la suscripción de{' '}
              <span className="font-semibold">
                {confirmSubscriptionAction.user.name} {confirmSubscriptionAction.user.lastName}
              </span>
              ?
            </p>
            <div className="mt-4 flex gap-2">
              <button
                onClick={() => setConfirmSubscriptionAction(null)}
                className="flex-1 theme-soft border border-white/15 rounded-lg px-3 py-2 text-sm font-semibold"
              >
                Cancelar
              </button>
              <button
                onClick={() => {
                  const action = confirmSubscriptionAction
                  setConfirmSubscriptionAction(null)
                  if (action) void updateSubscription(action.user, action.active)
                }}
                className={`flex-1 rounded-lg px-3 py-2 text-sm font-bold theme-soft ${
                  confirmSubscriptionAction.active
                    ? 'border border-emerald-400/40 text-emerald-300'
                    : 'border border-red-400/40 text-red-300'
                }`}
              >
                Aceptar
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmDjAction && (
        <div className="fixed inset-0 z-[1200] bg-black/60 backdrop-blur-[2px] px-4 py-6 flex items-center justify-center">
          <div className="w-full max-w-md theme-surface border border-white/15 rounded-2xl p-4">
            <h3 className="text-lg font-extrabold">Confirmar acción</h3>
            <p className="mt-2 text-sm theme-text-secondary">
              {confirmDjAction.approved ? '¿Deseas aprobar' : '¿Deseas quitar la aprobación DJ de'}{' '}
              <span className="font-semibold">
                {confirmDjAction.user.name} {confirmDjAction.user.lastName}
              </span>
              ?
            </p>
            <div className="mt-4 flex gap-2">
              <button
                onClick={() => setConfirmDjAction(null)}
                className="flex-1 theme-soft border border-white/15 rounded-lg px-3 py-2 text-sm font-semibold"
              >
                Cancelar
              </button>
              <button
                onClick={() => {
                  const action = confirmDjAction
                  setConfirmDjAction(null)
                  if (action) void updateDjApproval(action.user.id, action.approved)
                }}
                className={`flex-1 rounded-lg px-3 py-2 text-sm font-bold theme-soft ${
                  confirmDjAction.approved
                    ? 'border border-emerald-400/40 text-emerald-300'
                    : 'border border-red-400/40 text-red-300'
                }`}
              >
                Aceptar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
