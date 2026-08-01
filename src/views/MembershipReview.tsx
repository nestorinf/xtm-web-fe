import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useLibraryStore, type MembershipPaymentRequestItem } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'
import { getApiUrl } from '../config'
import { formatAmount, formatDateDisplay } from '../utils/promotionHelpers'
import MembershipPaymentForm, { type MembershipUserOption } from '../components/MembershipPaymentForm'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type StatusFilter = 'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'DUPLICATE'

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
  // Llegar con ?userId= significa que vienen de "Activar con pago" en la lista de
  // usuarios, así que el formulario se abre solo con ese usuario ya seleccionado en
  // vez de obligar a pulsar el "+" y buscarlo de nuevo.
  const [showManualForm, setShowManualForm] = useState(() => !!searchParams.get('userId'))
  const [manualUsers, setManualUsers] = useState<MembershipUserOption[]>([])
  const [toast, setToast] = useState('')
  // Filtro por usuario, en cliente: la cola ya viene cargada por estado, así que buscar
  // acá evita un round-trip por cada tecla.
  const [userQuery, setUserQuery] = useState('')

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  // Los usuarios del registro manual traen su vencimiento y su estado de membresía, y el
  // formulario los usa para decidir si es primer pago y para proyectar las fechas del
  // diálogo. Por eso hay que RECARGARLOS después de registrar un pago: con la lista vieja,
  // volver a buscar al mismo usuario mostraría la fecha anterior y, peor, un segundo pago
  // se calcularía sobre un vencimiento que ya cambió.
  //
  // Declarado antes de los efectos que lo referencian: en las deps de un useEffect se
  // evalúa en tiempo de render, así que declararlo después rompía la pantalla completa.
  const loadManualUsers = useCallback(async () => {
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
  }, [getHeaders])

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

  const didMountRef = useRef(false)
  useEffect(() => {
    void load(statusFilter)
    // Cambiar de tab cierra el registro manual si estaba abierto — el unmount
    // del formulario ya limpia sus valores internos. Se omite en el montaje: este
    // efecto también corre entonces, y cerraría el formulario que ?userId= acaba
    // de abrir.
    if (!didMountRef.current) {
      didMountRef.current = true
      return
    }
    setShowManualForm(false)
  }, [statusFilter])

  // Reactividad: un pago nuevo por validar llega como notificación por socket, y la cola
  // debe reflejarlo sin que el admin recargue. Se recarga con el filtro del tab activo
  // (statusFilter está en las deps, así que el listener siempre usa el vigente) y sin
  // tocar `loading`, para no parpadear la lista que el admin está leyendo.
  useEffect(() => {
    const onMembershipChange = () => {
      fetchAllMembershipPaymentRequests(statusFilter === 'ALL' ? undefined : statusFilter).catch(() => null)
      // También los usuarios: si otro admin validó un pago, su vencimiento cambió.
      void loadManualUsers()
    }
    window.addEventListener('xtm:membership:refresh', onMembershipChange)
    return () => window.removeEventListener('xtm:membership:refresh', onMembershipChange)
  }, [statusFilter, fetchAllMembershipPaymentRequests, loadManualUsers])

  useEffect(() => {
    void loadManualUsers()
  }, [loadManualUsers])

  const handleReview = async (requestId: string, action: 'APPROVE' | 'REJECT') => {
    setReviewingId(requestId)
    try {
      await reviewMembershipPaymentRequest(requestId, action, statusFilter === 'ALL' ? undefined : statusFilter)
      showToast(action === 'APPROVE' ? 'Pago validado' : 'Pago rechazado')
      // Aprobar también mueve el vencimiento del usuario, así que la lista del registro
      // manual queda vieja igual que al registrar un pago.
      void loadManualUsers()
    } catch (e: any) {
      setError(e?.message || 'No se pudo procesar la solicitud')
    } finally {
      setReviewingId('')
    }
  }

  // Se busca por nombre, apellido, correo, usuario y referencia del pago: el admin
  // muchas veces llega con la referencia del comprobante en la mano, no con el nombre.
  const visibleRequests = (() => {
    const q = userQuery.trim().toLowerCase()
    if (!q) return allMembershipPaymentRequests
    return allMembershipPaymentRequests.filter((r) => {
      const u = r.user
      return (
        `${u?.name || ''} ${u?.lastName || ''}`.toLowerCase().includes(q) ||
        (u?.email || '').toLowerCase().includes(q) ||
        (u?.username || '').toLowerCase().includes(q) ||
        (r.referenceNo || '').toLowerCase().includes(q)
      )
    })
  })()

  const statusMeta = (status: MembershipPaymentRequestItem['status']) =>
    status === 'APPROVED'
      ? { label: 'Pago validado', cls: 'text-emerald-300 bg-emerald-500/15 border-emerald-400/25' }
      : status === 'REJECTED'
        ? { label: 'Rechazado', cls: 'text-red-300 bg-red-500/15 border-red-400/25' }
        : status === 'DUPLICATE'
          ? { label: 'Duplicado', cls: 'text-orange-300 bg-orange-500/15 border-orange-400/25' }
          : { label: 'Validación de pago', cls: 'text-amber-300 bg-amber-500/15 border-amber-400/25' }

  const filters: { key: StatusFilter; label: string }[] = [
    { key: 'PENDING', label: 'Pendientes' },
    { key: 'APPROVED', label: 'Validados' },
    { key: 'REJECTED', label: 'Rechazados' },
    { key: 'DUPLICATE', label: 'Duplicados' },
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
        <div className="relative mt-2">
          <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-[18px] theme-text-muted pointer-events-none" />
          <input
            value={userQuery}
            onChange={(e) => setUserQuery(e.target.value)}
            placeholder="Buscar por usuario, correo o referencia..."
            className="w-full theme-soft border border-white/10 rounded-xl pl-10 pr-9 py-2 text-sm"
          />
          {userQuery && (
            <button
              onClick={() => setUserQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full flex items-center justify-center theme-text-secondary"
              aria-label="Limpiar búsqueda"
            >
              <Icon name="close" className="text-[16px]" />
            </button>
          )}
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
                // Recarga los usuarios para que su vencimiento recién guardado esté al día
                // si el admin vuelve a buscarlos.
                void loadManualUsers()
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
        {/* Se distingue "no hay nada en este estado" de "la búsqueda no encontró nada":
            con un solo mensaje el admin no sabe si limpiar el filtro o cambiar de tab. */}
        {!loading && allMembershipPaymentRequests.length > 0 && visibleRequests.length === 0 && (
          <p className="text-sm theme-text-secondary text-center py-6">
            Ninguna solicitud coincide con «{userQuery.trim()}».
          </p>
        )}

        <div className="space-y-2">
          {visibleRequests.map((request) => {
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
