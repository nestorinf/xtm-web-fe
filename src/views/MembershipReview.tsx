import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useLibraryStore, type MembershipPaymentRequestItem } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'
import { getApiUrl } from '../config'
import { formatAmount, formatDateDisplay } from '../utils/promotionHelpers'
import MembershipPaymentForm, { type MembershipUserOption } from '../components/MembershipPaymentForm'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type StatusFilter = 'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED'

export default function MembershipReview() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canValidate = hasPermission('gen_validate_payment_membership')
  const getHeaders = useAuthStore((s) => s.getHeaders)

  const allMembershipPaymentRequests = useLibraryStore((s) => s.allMembershipPaymentRequests)
  const fetchAllMembershipPaymentRequests = useLibraryStore((s) => s.fetchAllMembershipPaymentRequests)
  const reviewMembershipPaymentRequest = useLibraryStore((s) => s.reviewMembershipPaymentRequest)

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('PENDING')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reviewingId, setReviewingId] = useState('')
  const [showManualForm, setShowManualForm] = useState(false)
  const [manualUsers, setManualUsers] = useState<MembershipUserOption[]>([])
  const [toast, setToast] = useState('')

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  const load = async (status: StatusFilter) => {
    setLoading(true)
    setError('')
    try {
      await fetchAllMembershipPaymentRequests(status === 'ALL' ? undefined : status)
    } catch (e: any) {
      setError(e?.message || 'No se pudo cargar las solicitudes de membresía')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load(statusFilter)
    // Cambiar de tab cierra el registro manual si estaba abierto — el unmount
    // del formulario ya limpia sus valores internos.
    setShowManualForm(false)
  }, [statusFilter])

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(getApiUrl('/auth/admin/users'), { headers: getHeaders() })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const list = (data.data || []) as Array<{ id: string; name: string; lastName: string; email: string; cedula?: string; role: string | null; membershipCurrentDueDate?: string | null; membershipStatus?: 'none' | 'solvent' | 'grace' | 'expired' }>
        // ADMINISTRADOR ahora paga membresía: solo se excluye ROOT del registro manual.
        setManualUsers(list.filter((u) => u.role !== 'ROOT'))
      } catch {
        // no bloquea la revisión si falla la carga de usuarios para el registro manual
      }
    })()
  }, [])

  const handleReview = async (requestId: string, action: 'APPROVE' | 'REJECT') => {
    setReviewingId(requestId)
    try {
      await reviewMembershipPaymentRequest(requestId, action)
      showToast(action === 'APPROVE' ? 'Pago validado' : 'Pago rechazado')
    } catch (e: any) {
      setError(e?.message || 'No se pudo procesar la solicitud')
    } finally {
      setReviewingId('')
    }
  }

  const statusMeta = (status: MembershipPaymentRequestItem['status']) =>
    status === 'APPROVED'
      ? { label: 'Pago validado', cls: 'text-emerald-300 bg-emerald-500/15 border-emerald-400/25' }
      : status === 'REJECTED'
        ? { label: 'Rechazado', cls: 'text-red-300 bg-red-500/15 border-red-400/25' }
        : { label: 'Validación de pago', cls: 'text-amber-300 bg-amber-500/15 border-amber-400/25' }

  const filters: { key: StatusFilter; label: string }[] = [
    { key: 'PENDING', label: 'Pendientes' },
    { key: 'APPROVED', label: 'Validados' },
    { key: 'REJECTED', label: 'Rechazados' },
    { key: 'ALL', label: 'Todos' },
  ]

  if (!canValidate) {
    return (
      <div className="px-4 py-8">
        <p className="text-sm theme-text-secondary">No tienes acceso a esta sección.</p>
      </div>
    )
  }

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-5 pb-3">
        <div className="flex items-center gap-3">
          <button onClick={() => navigate(-1)} className="w-9 h-9 rounded-full theme-surface flex items-center justify-center theme-text-secondary">
            <Icon name="arrow_back" />
          </button>
          <h1 className="text-[22px] font-black leading-none flex-1">Revisión de membresía</h1>
          <button
            onClick={() => setShowManualForm((v) => !v)}
            className="w-10 h-10 rounded-full bg-xtreme-green text-black flex items-center justify-center shrink-0 theme-pressable"
            aria-label="Registrar pago manual"
          >
            <Icon name={showManualForm ? 'close' : 'add'} className="text-xl" />
          </button>
        </div>
        <div className="flex gap-2 mt-3 overflow-x-auto no-scrollbar">
          {filters.map((f) => (
            <button
              key={f.key}
              onClick={() => setStatusFilter(f.key)}
              className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-bold border ${statusFilter === f.key ? 'bg-xtreme-green text-black border-transparent' : 'theme-soft border-white/10'}`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="px-4 mt-4 space-y-4">
        {showManualForm && (
          <div className="theme-surface border border-white/10 rounded-2xl p-4">
            <MembershipPaymentForm
              mode="admin"
              users={manualUsers}
              initialUserId={searchParams.get('userId') || undefined}
              onSubmitted={() => {
                showToast('Pago registrado')
                setShowManualForm(false)
                void load(statusFilter)
              }}
            />
          </div>
        )}

        {error && <p className="text-sm text-red-300">{error}</p>}
        {loading && (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-24 rounded-2xl theme-surface border border-white/10 animate-pulse" />
            ))}
          </div>
        )}
        {!loading && allMembershipPaymentRequests.length === 0 && (
          <p className="text-sm theme-text-secondary text-center py-6">No hay solicitudes en este estado.</p>
        )}

        <div className="space-y-2">
          {allMembershipPaymentRequests.map((request) => {
            const meta = statusMeta(request.status)
            return (
              <div key={request.id} className="theme-surface rounded-2xl p-3 border border-white/10">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-bold truncate">
                      {request.user?.name} {request.user?.lastName}
                    </p>
                    <p className="text-xs theme-text-secondary truncate">{request.user?.email}</p>
                  </div>
                  <span className={`shrink-0 text-[11px] font-bold px-2 py-1 rounded-full border ${meta.cls}`}>
                    {meta.label}
                  </span>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs theme-text-secondary">
                  <p>Tipo de pago: {request.paymentType?.name || '—'}</p>
                  <p>Moneda: {request.currency?.iso4217 || '—'}</p>
                  <p>Banco receptor: {request.bankAccount?.bank?.bankName || request.bankName}</p>
                  <p>Banco emisor: {request.payerBank || '—'}</p>
                  <p>Referencia: {request.referenceNo}</p>
                  <p>Fecha de pago: {formatDateDisplay(request.paymentDate)}</p>
                  <p>Monto: {formatAmount(request.amount)}</p>
                  <p>Monto configurado: {request.configuredAmount != null ? formatAmount(request.configuredAmount) : '—'}</p>
                  <p>Vencimiento actual: {request.user?.membershipSubscription?.currentDueDate ? formatDateDisplay(request.user.membershipSubscription.currentDueDate) : '—'}</p>
                  <p>Inicio de membresía: {request.user?.membershipSubscription?.firstPaymentDate ? formatDateDisplay(request.user.membershipSubscription.firstPaymentDate) : '—'}</p>
                </div>
                {request.status === 'PENDING' && (
                  <div className="mt-3 flex gap-2">
                    <button
                      onClick={() => void handleReview(request.id, 'APPROVE')}
                      disabled={reviewingId === request.id}
                      className="flex-1 rounded-lg px-3 py-2 text-xs font-bold bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 disabled:opacity-60"
                    >
                      Aprobar pago
                    </button>
                    <button
                      onClick={() => void handleReview(request.id, 'REJECT')}
                      disabled={reviewingId === request.id}
                      className="flex-1 rounded-lg px-3 py-2 text-xs font-bold bg-red-500/15 border border-red-400/30 text-red-300 disabled:opacity-60"
                    >
                      Rechazar pago
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {toast && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 bg-black/80 text-white text-sm px-4 py-2 rounded-full z-50">
          {toast}
        </div>
      )}
    </div>
  )
}
