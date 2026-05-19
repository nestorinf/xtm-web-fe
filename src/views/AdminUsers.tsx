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
  createdAt: string
}

type AdminUser = {
  id: string
  name: string
  lastName: string
  email: string
  username?: string | null
  cedula: string
  role: 'ADMINISTRADOR' | 'INSTRUCTOR' | 'DJ' | null
  djApproved: boolean
  subscriptionActive: boolean
  paymentHistory?: PaymentHistoryItem[]
}

export default function AdminUsers() {
  const isAdmin = useAuthStore((s) => s.isAdmin())
  const getHeaders = useAuthStore((s) => s.getHeaders)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [users, setUsers] = useState<AdminUser[]>([])
  const [drafts, setDrafts] = useState<Record<string, { paymentDate: string; referenceNo: string; bankName: string }>>({})
  const [confirmSubscriptionAction, setConfirmSubscriptionAction] = useState<{ user: AdminUser; active: boolean } | null>(null)
  const [confirmDjAction, setConfirmDjAction] = useState<{ user: AdminUser; approved: boolean } | null>(null)

  const fetchUsers = async () => {
    if (!isAdmin) return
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
  }, [isAdmin])

  const totals = useMemo(() => {
    const nonAdminUsers = users.filter((u) => u.role !== 'ADMINISTRADOR')
    const total = users.length
    const djs = users.filter((u) => u.role === 'DJ').length
    const active = nonAdminUsers.filter((u) => u.subscriptionActive).length
    const inactive = nonAdminUsers.filter((u) => !u.subscriptionActive).length
    return { total, djs, active, inactive }
  }, [users])

  const updateDraft = (userId: string, patch: Partial<{ paymentDate: string; referenceNo: string; bankName: string }>) => {
    setDrafts((prev) => ({ ...prev, [userId]: { ...(prev[userId] || { paymentDate: '', referenceNo: '', bankName: '' }), ...patch } }))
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
    if (user.role === 'ADMINISTRADOR') return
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
    if (user.role === 'ADMINISTRADOR') return
    const draft = drafts[user.id] || { paymentDate: '', referenceNo: '', bankName: '' }
    const paymentDate = (draft.paymentDate || '').trim()
    const referenceNo = (draft.referenceNo || '').trim()
    const bankName = (draft.bankName || '').trim()
    if (!paymentDate || !referenceNo || !bankName) {
      setError('Para registrar pago debes completar fecha, referencia y banco.')
      return
    }
    try {
      const res = await fetch(getApiUrl(`/auth/admin/users/${user.id}/payment`), {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ paymentDate, referenceNo, bankName }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo registrar pago')
      await fetchUsers()
    } catch (e: any) {
      setError(e.message || 'No se pudo registrar pago')
    }
  }

  if (!isAdmin) {
    return (
      <div className="px-4 py-8">
        <p className="text-sm theme-text-secondary">No tienes acceso a esta sección.</p>
      </div>
    )
  }

  return (
    <div className="px-4 py-4 pb-28 space-y-4">
      <div className="theme-surface rounded-2xl p-4 border border-white/10">
        <h1 className="text-xl font-black">Administrar Usuarios</h1>
        <p className="text-sm theme-text-secondary mt-1">Aprobación DJ y estado de suscripción</p>
        <div className="flex gap-2 mt-3 text-xs">
          <span className="px-2 py-1 rounded-lg theme-soft">Total de usuarios: {totals.total}</span>
          <span className="px-2 py-1 rounded-lg theme-soft">DJ: {totals.djs}</span>
          <span className="px-2 py-1 rounded-lg theme-soft">Suscripción activa: {totals.active}</span>
          <span className="px-2 py-1 rounded-lg theme-soft">Suscripción inactiva: {totals.inactive}</span>
        </div>
      </div>

      {error && <p className="text-sm text-red-300">{error}</p>}
      {loading && <p className="text-sm theme-text-secondary">Cargando usuarios...</p>}

      <div className="space-y-3">
        {users.map((u) => (
          <div key={u.id} className="theme-surface rounded-2xl p-3 border border-white/10">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-bold">{u.name} {u.lastName}</p>
                <p className="text-xs theme-text-secondary">{u.email}</p>
                <p className="text-xs theme-text-secondary">Rol: {u.role || 'SIN ROL'} · Cédula: {u.cedula}</p>
                <p className="text-xs theme-text-secondary">
                  DJ aprobado: {u.djApproved ? 'Sí' : 'No'} · Suscripción:{' '}
                  {u.role === 'ADMINISTRADOR'
                    ? <span className="font-semibold">No aplica</span>
                    : u.subscriptionActive
                      ? <span className="text-emerald-400 font-semibold">Activa</span>
                      : <span className="text-red-400 font-semibold">Inactiva</span>}
                </p>
              </div>
              <Icon name="person" className="text-2xl theme-text-secondary" />
            </div>

            {u.role !== 'ADMINISTRADOR' ? (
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
                </div>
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
                {!!u.paymentHistory?.length && (
                  <div className="mt-3 pt-2 border-t border-white/10">
                    <p className="text-xs font-bold uppercase tracking-wide theme-text-secondary mb-1">Histórico de pagos</p>
                    <div className="space-y-1">
                      {u.paymentHistory.slice(0, 3).map((p) => (
                        <p key={p.id} className="text-xs theme-text-secondary">
                          {new Date(p.paymentDate).toLocaleDateString()} · {p.bankName} · Ref: {p.referenceNo}
                        </p>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="mt-3 pt-2 border-t border-white/10">
                <p className="text-xs theme-text-secondary">Suscripción e historial de pagos: No aplica para ADMINISTRADOR.</p>
              </div>
            )}
          </div>
        ))}
      </div>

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
