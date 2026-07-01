import { useEffect, useMemo, useState } from 'react'
import { useAuthStore } from '../stores/authStore'
import { getApiUrl } from '../config'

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
  subscriptionActive: boolean
  subscriptionStartedAt?: string | null
  paymentHistory?: PaymentHistoryItem[]
  paymentRequests?: MembershipPaymentRequest[]
}

type CreateUserForm = {
  name: string
  lastName: string
  email: string
  cedula: string
  username: string
  requestedRole: string
}

export default function AdminUsers() {
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canViewUsers = hasPermission('gen_users_list')
  const canCreateUsers = hasPermission('gen_users_create')
  const canEditUsers = hasPermission('gen_users_edit')
  const getHeaders = useAuthStore((s) => s.getHeaders)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [users, setUsers] = useState<AdminUser[]>([])
  const [drafts, setDrafts] = useState<Record<string, { paymentDate: string; referenceNo: string; bankName: string }>>({})
  const [amountDrafts, setAmountDrafts] = useState<Record<string, string>>({})
  const [createOpen, setCreateOpen] = useState(false)
  const [createForm, setCreateForm] = useState<CreateUserForm>({ name: '', lastName: '', email: '', cedula: '', username: '', requestedRole: 'INSTRUCTOR' })
  const [createErrors, setCreateErrors] = useState<Partial<Record<keyof CreateUserForm, string>>>({})
  const [createServerError, setCreateServerError] = useState('')
  const [createLoading, setCreateLoading] = useState(false)
  const [reviewingRequestId, setReviewingRequestId] = useState<number | null>(null)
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
      setDrafts((prev) => {
        const next = { ...prev }
        for (const u of list) {
          if (!next[u.id]) {
            next[u.id] = { paymentDate: '', referenceNo: '', bankName: '' }
          }
        }
        return next
      })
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

  const updateDraft = (userId: string, patch: Partial<{ paymentDate: string; referenceNo: string; bankName: string }>) => {
    setDrafts((prev) => ({ ...prev, [userId]: { ...(prev[userId] || { paymentDate: '', referenceNo: '', bankName: '' }), ...patch } }))
  }

  const updateCreateForm = (key: keyof CreateUserForm, value: string) => {
    setCreateForm((prev) => ({ ...prev, [key]: value }))
    setCreateErrors((prev) => ({ ...prev, [key]: '' }))
    setCreateServerError('')
  }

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
    if (user.role === 'ADMINISTRADOR' || user.role === 'ROOT') return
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

  const registerPayment = async (user: AdminUser) => {
    if (user.role === 'ADMINISTRADOR' || user.role === 'ROOT') return
    const draft = drafts[user.id] || { paymentDate: '', referenceNo: '', bankName: '' }
    const paymentDate = (draft.paymentDate || '').trim()
    const referenceNo = (draft.referenceNo || '').trim()
    const bankName = (draft.bankName || '').trim()
    const amount = (amountDrafts[user.id] || '').trim()
    if (!paymentDate || !referenceNo || !bankName) {
      setError('Para registrar pago debes completar fecha, referencia, banco y monto.')
      return
    }
    try {
      const res = await fetch(getApiUrl(`/auth/admin/users/${user.id}/payment`), {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ paymentDate, referenceNo, bankName, amount }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo registrar pago')
      await fetchUsers()
    } catch (e: any) {
      setError(e.message || 'No se pudo registrar pago')
    }
  }

  const createUser = async () => {
    setError('')
    setCreateServerError('')
    const payload = {
      ...createForm,
      email: createForm.email.trim().toLowerCase(),
      cedula: createForm.cedula.replace(/\D/g, ''),
      username: createForm.username.trim(),
    }
    const nextErrors: Partial<Record<keyof CreateUserForm, string>> = {}
    if (!payload.name.trim()) nextErrors.name = 'Nombre requerido'
    if (!payload.lastName.trim()) nextErrors.lastName = 'Apellido requerido'
    if (!payload.email) nextErrors.email = 'Correo requerido'
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) nextErrors.email = 'Correo inválido'
    if (!payload.cedula) nextErrors.cedula = 'Cédula requerida'
    else if (!/^\d{1,12}$/.test(payload.cedula)) nextErrors.cedula = 'Solo números, máximo 12 dígitos'
    if (payload.username && !/^[a-zA-Z0-9_]{3,40}$/.test(payload.username)) nextErrors.username = 'Solo letras, números o _, mínimo 3'
    if (!payload.requestedRole) nextErrors.requestedRole = 'Rol requerido'
    if (Object.keys(nextErrors).length) {
      setCreateErrors(nextErrors)
      return
    }
    setCreateLoading(true)
    try {
      const res = await fetch(getApiUrl('/auth/admin/users'), {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo crear usuario')
      setCreateOpen(false)
      setCreateForm({ name: '', lastName: '', email: '', cedula: '', username: '', requestedRole: 'INSTRUCTOR' })
      await fetchUsers()
    } catch (e: any) {
      setCreateServerError(e.message || 'No se pudo crear usuario')
    } finally {
      setCreateLoading(false)
    }
  }

  const reviewPaymentRequest = async (requestId: number, action: 'APPROVE' | 'REJECT') => {
    setReviewingRequestId(requestId)
    setError('')
    try {
      const res = await fetch(getApiUrl(`/auth/admin/membership/payment-requests/${requestId}/review`), {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ action }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo validar solicitud')
      await fetchUsers()
    } catch (e: any) {
      setError(e.message || 'No se pudo validar solicitud')
    } finally {
      setReviewingRequestId(null)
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
      <div className="theme-surface rounded-2xl p-4 border border-white/10">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-black">Administrar Usuarios</h1>
            <p className="text-sm theme-text-secondary mt-1">Alta, aprobación DJ y membresías</p>
          </div>
          {canCreateUsers && (
            <button
              onClick={() => {
                setCreateErrors({})
                setCreateServerError('')
                setCreateOpen(true)
              }}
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
                      {u.role === 'ADMINISTRADOR' || u.role === 'ROOT'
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

            {isExpanded && (u.role !== 'ADMINISTRADOR' && u.role !== 'ROOT' ? (
              <>
                <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-2">
                  <input
                    type="date"
                    value={(drafts[u.id]?.paymentDate || '')}
                    onChange={(e) => updateDraft(u.id, { paymentDate: e.target.value })}
                    className="theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                  />
                  <input
                    type="text"
                    placeholder="Referencia"
                    value={(drafts[u.id]?.referenceNo || '')}
                    onChange={(e) => updateDraft(u.id, { referenceNo: e.target.value })}
                    className="theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                  />
                  <input
                    type="text"
                    placeholder="Banco"
                    value={(drafts[u.id]?.bankName || '')}
                    onChange={(e) => updateDraft(u.id, { bankName: e.target.value })}
                    className="theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Monto"
                    value={amountDrafts[u.id] || ''}
                    onChange={(e) => setAmountDrafts((prev) => ({ ...prev, [u.id]: e.target.value }))}
                    className="theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                  />
                </div>
                {canEditUsers && (
                <div className="mt-3 flex flex-wrap gap-2">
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
                  <button
                    onClick={() => void registerPayment(u)}
                    className="btn-base btn-primary rounded-lg px-3 py-2 text-xs font-bold"
                  >
                    Registrar pago
                  </button>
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
                          {new Date(p.paymentDate).toLocaleDateString()} · {p.bankName} · Ref: {p.referenceNo}
                          {p.amount ? ` · $${Number(p.amount).toFixed(2)}` : ''}
                        </p>
                      ))}
                    </div>
                  </div>
                )}
                {!!u.paymentRequests?.length && (
                  <div className="mt-3 pt-2 border-t border-amber-300/20">
                    <p className="text-xs font-bold uppercase tracking-wide text-amber-300 mb-2">Pagos pendientes por validar</p>
                    <div className="space-y-2">
                      {u.paymentRequests.map((request) => (
                        <div key={request.id} className="rounded-xl theme-soft border border-amber-300/20 p-2">
                          <p className="text-xs theme-text-secondary">
                            {new Date(request.paymentDate).toLocaleDateString()} · {request.bankName} · Ref: {request.referenceNo} · ${Number(request.amount).toFixed(2)}
                          </p>
                          {canEditUsers && (
                          <div className="mt-2 flex gap-2">
                            <button
                              onClick={() => void reviewPaymentRequest(request.id, 'APPROVE')}
                              disabled={reviewingRequestId === request.id}
                              className="flex-1 rounded-lg px-3 py-2 text-xs font-bold bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 disabled:opacity-60"
                            >
                              Aprobar
                            </button>
                            <button
                              onClick={() => void reviewPaymentRequest(request.id, 'REJECT')}
                              disabled={reviewingRequestId === request.id}
                              className="flex-1 rounded-lg px-3 py-2 text-xs font-bold bg-red-500/15 border border-red-400/30 text-red-300 disabled:opacity-60"
                            >
                              Rechazar
                            </button>
                          </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="mt-3 pt-2 border-t border-white/10">
                <p className="text-xs theme-text-secondary">Suscripción e historial de pagos: No aplica para ADMINISTRADOR.</p>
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

      {createOpen && (
        <div className="fixed inset-0 z-[1200] bg-black/60 backdrop-blur-[2px] px-4 py-6 pb-[calc(max(env(safe-area-inset-bottom),12px)+96px)] flex items-end sm:items-center justify-center">
          <div className="w-full max-w-md theme-surface border border-white/15 rounded-2xl p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-lg font-extrabold">Registrar usuario</h3>
              <button
                onClick={() => {
                  setCreateOpen(false)
                  setCreateErrors({})
                  setCreateServerError('')
                }}
                className="w-9 h-9 rounded-full theme-soft flex items-center justify-center"
              >
                <Icon name="close" className="text-lg" />
              </button>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-2">
              {createServerError && <p className="text-sm text-red-300 font-semibold">{createServerError}</p>}
              <div>
                <input
                  className={`theme-soft border rounded-lg px-3 py-2 text-sm w-full ${createErrors.name ? 'border-red-400/70' : 'border-white/10'}`}
                  placeholder="Nombre"
                  value={createForm.name}
                  onChange={(e) => updateCreateForm('name', e.target.value)}
                />
                {createErrors.name && <p className="mt-1 text-xs text-red-300">{createErrors.name}</p>}
              </div>
              <div>
                <input
                  className={`theme-soft border rounded-lg px-3 py-2 text-sm w-full ${createErrors.lastName ? 'border-red-400/70' : 'border-white/10'}`}
                  placeholder="Apellido"
                  value={createForm.lastName}
                  onChange={(e) => updateCreateForm('lastName', e.target.value)}
                />
                {createErrors.lastName && <p className="mt-1 text-xs text-red-300">{createErrors.lastName}</p>}
              </div>
              <div>
                <input
                  className={`theme-soft border rounded-lg px-3 py-2 text-sm w-full ${createErrors.email ? 'border-red-400/70' : 'border-white/10'}`}
                  placeholder="Correo"
                  value={createForm.email}
                  onChange={(e) => updateCreateForm('email', e.target.value)}
                />
                {createErrors.email && <p className="mt-1 text-xs text-red-300">{createErrors.email}</p>}
              </div>
              <div>
                <input
                  className={`theme-soft border rounded-lg px-3 py-2 text-sm w-full ${createErrors.cedula ? 'border-red-400/70' : 'border-white/10'}`}
                  placeholder="Cédula"
                  value={createForm.cedula}
                  onChange={(e) => updateCreateForm('cedula', e.target.value.replace(/\D/g, '').slice(0, 12))}
                />
                {createErrors.cedula && <p className="mt-1 text-xs text-red-300">{createErrors.cedula}</p>}
              </div>
              <div>
                <input
                  className={`theme-soft border rounded-lg px-3 py-2 text-sm w-full ${createErrors.username ? 'border-red-400/70' : 'border-white/10'}`}
                  placeholder="Username opcional"
                  value={createForm.username}
                  onChange={(e) => updateCreateForm('username', e.target.value)}
                />
                {createErrors.username && <p className="mt-1 text-xs text-red-300">{createErrors.username}</p>}
              </div>
              <div>
                <select
                  className={`theme-soft border rounded-lg px-3 py-2 text-sm w-full ${createErrors.requestedRole ? 'border-red-400/70' : 'border-white/10'}`}
                  value={createForm.requestedRole}
                  onChange={(e) => updateCreateForm('requestedRole', e.target.value)}
                >
                  <option value="INSTRUCTOR">Instructor</option>
                  <option value="DJ">DJ</option>
                  <option value="ADMINISTRADOR">Administrador</option>
                </select>
                {createErrors.requestedRole && <p className="mt-1 text-xs text-red-300">{createErrors.requestedRole}</p>}
              </div>
            </div>
            <p className="mt-3 text-xs theme-text-muted">
              Instructor/DJ quedan bloqueados hasta registrar el primer pago. Al registrar ese pago se envía la clave temporal.
            </p>
            <div className="mt-4 flex gap-2">
              <button
                onClick={() => {
                  setCreateOpen(false)
                  setCreateErrors({})
                  setCreateServerError('')
                }}
                className="flex-1 theme-soft border border-white/15 rounded-lg px-3 py-2 text-sm font-semibold"
              >
                Cancelar
              </button>
              <button onClick={() => void createUser()} disabled={createLoading} className="flex-1 btn-base btn-primary rounded-lg px-3 py-2 text-sm font-bold disabled:opacity-60">
                {createLoading ? 'Creando...' : 'Crear'}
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
