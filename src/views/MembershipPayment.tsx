import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore, isMembershipExpiringTomorrow } from '../stores/authStore'
import { useLibraryStore, type MembershipPaymentRequestItem } from '../stores/libraryStore'
import { formatAmount, formatDateDisplay, formatTimestampDisplay } from '../utils/promotionHelpers'
import Backdrop from '../components/Backdrop'
import MembershipPaymentForm from '../components/MembershipPaymentForm'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const statusMeta = (status: MembershipPaymentRequestItem['status']) =>
  status === 'APPROVED'
    ? { label: 'APROBADO', cls: 'text-emerald-300 bg-emerald-500/15 border-emerald-400/25' }
    : status === 'REJECTED'
      ? { label: 'RECHAZADO', cls: 'text-red-300 bg-red-500/15 border-red-400/25' }
      : status === 'DUPLICATE'
        ? { label: 'DUPLICADO', cls: 'text-orange-300 bg-orange-500/15 border-orange-400/25' }
        : { label: 'PENDIENTE', cls: 'text-amber-300 bg-amber-500/15 border-amber-400/25' }

export default function MembershipPayment() {
  const navigate = useNavigate()
  const authUser = useAuthStore((s) => s.user)

  const myMembershipPaymentRequests = useLibraryStore((s) => s.myMembershipPaymentRequests)
  const fetchMyMembershipPayments = useLibraryStore((s) => s.fetchMyMembershipPayments)

  const [historyLoading, setHistoryLoading] = useState(true)
  const [detailRequestId, setDetailRequestId] = useState('')

  const loadHistory = () => {
    setHistoryLoading(true)
    fetchMyMembershipPayments().finally(() => setHistoryLoading(false))
  }

  useEffect(() => {
    loadHistory()
  }, [fetchMyMembershipPayments])

  // Reactividad: cuando el admin aprueba o rechaza el pago, el usuario recibe la
  // notificación por socket y su historial debe cambiar de estado solo. Sin tocar
  // `historyLoading` para no mostrar el spinner sobre una lista ya visible.
  useEffect(() => {
    const onMembershipChange = () => {
      fetchMyMembershipPayments().catch(() => null)
    }
    window.addEventListener('xtm:membership:refresh', onMembershipChange)
    return () => window.removeEventListener('xtm:membership:refresh', onMembershipChange)
  }, [fetchMyMembershipPayments])

  const expiringTomorrow = isMembershipExpiringTomorrow(authUser?.membershipCurrentDueDate)
  const detailRequest = myMembershipPaymentRequests.find((r) => r.id === detailRequestId) || null

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
        <button onClick={() => navigate(-1)} className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0" aria-label="Volver">
          <Icon name="arrow_back" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-bold truncate">Pagar membresía</h1>
          {authUser?.membershipCurrentDueDate && (
            <p className="text-xs theme-text-secondary truncate">Vence el {formatDateDisplay(authUser.membershipCurrentDueDate)}</p>
          )}
        </div>
      </div>

      <div className="px-4 pt-4 space-y-4">
        {expiringTomorrow && (
          <div className="rounded-xl bg-amber-500/15 border border-amber-400/25 p-3">
            <p className="text-sm text-amber-200 font-semibold">Tu membresía vence mañana.</p>
          </div>
        )}

        <MembershipPaymentForm mode="self" onSubmitted={loadHistory} />

        <div className="rounded-2xl theme-soft border border-white/10 p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h4 className="text-sm font-bold">Historial</h4>
            {historyLoading && <div className="w-4 h-4 border-2 border-xtreme-green border-t-transparent rounded-full animate-spin" />}
          </div>
          {!historyLoading && myMembershipPaymentRequests.length === 0 ? (
            <p className="text-xs theme-text-muted">Aún no has registrado pagos de membresía.</p>
          ) : (
            <div className="space-y-2 max-h-[280px] overflow-y-auto no-scrollbar pr-1">
              {myMembershipPaymentRequests.map((request) => {
                const meta = statusMeta(request.status)
                return (
                  <div key={request.id} className="rounded-xl theme-surface border border-white/10 p-3 min-w-0 overflow-hidden">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold truncate">
                          {formatAmount(request.amount)} {request.currency?.iso4217 || ''} · {request.bankName}
                        </p>
                        <p className="text-xs theme-text-muted truncate">
                          Ref {request.referenceNo} · {formatDateDisplay(request.paymentDate)}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className={`text-[11px] font-bold px-2 py-1 rounded-full border ${meta.cls}`}>
                          {meta.label}
                        </span>
                        <button
                          onClick={() => setDetailRequestId(request.id)}
                          className="w-7 h-7 rounded-full flex items-center justify-center theme-text-secondary"
                          aria-label="Ver detalle del pago"
                        >
                          <Icon name="visibility" className="text-lg" />
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {detailRequest && (
        <div className="fixed inset-0 z-[300] flex items-end sm:items-center justify-center px-4 py-6">
          <Backdrop className="absolute inset-0 bg-black/60" onClose={() => setDetailRequestId('')} />
          <div
            className="relative w-full max-w-md theme-surface border border-white/15 rounded-2xl p-4"
          >
            <div className="flex items-center justify-between gap-2 mb-3">
              <h3 className="text-lg font-extrabold">Detalle del pago</h3>
              <button onClick={() => setDetailRequestId('')} className="w-9 h-9 rounded-full theme-soft flex items-center justify-center" aria-label="Cerrar">
                <Icon name="close" className="text-lg" />
              </button>
            </div>
            <div className="space-y-2 text-sm">
              <p>
                <span className={`text-[11px] font-bold px-2 py-1 rounded-full border ${statusMeta(detailRequest.status).cls}`}>
                  {statusMeta(detailRequest.status).label}
                </span>
              </p>
              <p><span className="theme-text-muted">Monto: </span>{formatAmount(detailRequest.amount)} {detailRequest.currency?.iso4217 || ''}</p>
              {detailRequest.configuredAmount != null && (
                <p><span className="theme-text-muted">Monto configurado: </span>{formatAmount(detailRequest.configuredAmount)}</p>
              )}
              {!!detailRequest.billingRate?.average && (
                <p><span className="theme-text-muted">Tasa aplicada: </span>{detailRequest.billingRate.average}</p>
              )}
              <p><span className="theme-text-muted">Tipo de pago: </span>{detailRequest.paymentType?.name || '—'}</p>
              <p><span className="theme-text-muted">Cuenta destino: </span>{detailRequest.bankName}</p>
              {detailRequest.bankAccount?.companyName && (
                <p><span className="theme-text-muted">Titular: </span>{detailRequest.bankAccount.companyName}</p>
              )}
              {detailRequest.bankAccount?.accountNumber && (
                <p><span className="theme-text-muted">Número de cuenta: </span>{detailRequest.bankAccount.accountNumber}</p>
              )}
              {detailRequest.bankAccount?.email && (
                <p><span className="theme-text-muted">Email: </span>{detailRequest.bankAccount.email}</p>
              )}
              {detailRequest.payerBank && (
                <p><span className="theme-text-muted">Banco emisor: </span>{detailRequest.payerBank}</p>
              )}
              <p><span className="theme-text-muted">Referencia: </span>{detailRequest.referenceNo}</p>
              <p><span className="theme-text-muted">Fecha de pago: </span>{formatDateDisplay(detailRequest.paymentDate)}</p>
              <p><span className="theme-text-muted">Registrado: </span>{formatTimestampDisplay(detailRequest.createdAt)}</p>
              {detailRequest.reviewedAt && (
                <p><span className="theme-text-muted">Revisado: </span>{formatTimestampDisplay(detailRequest.reviewedAt)}</p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
