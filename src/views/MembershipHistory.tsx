import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useLibraryStore } from '../stores/libraryStore'
import { formatAmount, formatDateDisplay } from '../utils/promotionHelpers'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const PAGE_SIZE = 10

const statusMeta = (status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'DUPLICATE') =>
  status === 'APPROVED'
    ? { label: 'Validado', cls: 'text-emerald-300 bg-emerald-500/15 border-emerald-400/25' }
    : status === 'REJECTED'
      ? { label: 'Rechazado', cls: 'text-red-300 bg-red-500/15 border-red-400/25' }
      : status === 'DUPLICATE'
        ? { label: 'Duplicado', cls: 'text-orange-300 bg-orange-500/15 border-orange-400/25' }
        : { label: 'Pendiente', cls: 'text-amber-300 bg-amber-500/15 border-amber-400/25' }

// Historial completo de membresía de UN usuario ("Ver membresía" en AdminUsers):
// todas sus solicitudes de pago sin importar el estado, en una simple lista de
// cards paginada — a diferencia de MembershipReview (cola de revisión general,
// con filtros de estado y acciones de aprobar/rechazar), esta pantalla es de
// solo lectura.
export default function MembershipHistory() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const userId = searchParams.get('userId') || ''

  const allMembershipPaymentRequests = useLibraryStore((s) => s.allMembershipPaymentRequests)
  const fetchAllMembershipPaymentRequests = useLibraryStore((s) => s.fetchAllMembershipPaymentRequests)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)

  useEffect(() => {
    if (!userId) return
    setLoading(true)
    setError('')
    fetchAllMembershipPaymentRequests(undefined, userId)
      .catch((e: any) => setError(e?.message || 'No se pudo cargar el historial de membresía'))
      .finally(() => setLoading(false))
  }, [userId])

  const requests = allMembershipPaymentRequests
  const visibleRequests = requests.slice(0, visibleCount)
  const remaining = requests.length - visibleRequests.length
  const user = requests[0]?.user

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-5 pb-3">
        <div className="flex items-center gap-3">
          <button onClick={() => navigate(-1)} className="w-9 h-9 rounded-full theme-surface flex items-center justify-center theme-text-secondary">
            <Icon name="arrow_back" />
          </button>
          <div className="flex-1 min-w-0">
            <h1 className="text-[22px] font-black leading-none">Historial de membresía</h1>
            {user && (
              <p className="text-xs theme-text-secondary truncate mt-1">
                {user.name} {user.lastName} · {user.email}
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="px-4 mt-4 space-y-2">
        {error && <p className="text-sm text-red-300">{error}</p>}
        {loading && (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-24 rounded-2xl theme-surface border border-white/10 animate-pulse" />
            ))}
          </div>
        )}
        {!loading && requests.length === 0 && (
          <p className="text-sm theme-text-secondary text-center py-6">Este usuario no tiene membresías registradas.</p>
        )}

        {visibleRequests.map((request) => {
          const meta = statusMeta(request.status)
          return (
            <div key={request.id} className="theme-surface rounded-2xl p-3 border border-white/10">
              <div className="flex items-start justify-between gap-2">
                <p className="text-sm font-bold">Fecha de pago: {formatDateDisplay(request.paymentDate)}</p>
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
                <p>Monto: {formatAmount(request.amount)}</p>
                <p>Monto configurado: {request.configuredAmount != null ? formatAmount(request.configuredAmount) : '—'}</p>
              </div>
            </div>
          )
        })}

        {!loading && remaining > 0 && (
          <button
            onClick={() => setVisibleCount((v) => v + PAGE_SIZE)}
            className="w-full mt-2 py-2.5 rounded-xl theme-soft text-sm font-bold text-gray-300"
          >
            Ver más ({remaining} restantes)
          </button>
        )}
      </div>
    </div>
  )
}
