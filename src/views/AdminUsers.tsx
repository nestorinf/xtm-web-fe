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
  // Ya venían en /auth/admin/users (listUsers los calcula), solo no se estaban
  // declarando ni usando aquí. 'none' sin fecha = activada pero esperando el
  // primer pago manual, que es cuando nace el vencimiento.
  membershipStatus?: 'none' | 'solvent' | 'grace' | 'expired'
  membershipCurrentDueDate?: string | null
  hasMembershipSubscription?: boolean
  paymentHistory?: PaymentHistoryItem[]
  paymentRequests?: MembershipPaymentRequest[]
  // Bloqueo por intentos fallidos de login. Lo escribe xtm-auth-backend y el
  // backend ya deriva `isLocked`, así que el frontend no depende de cómo se
  // represente. El bloqueo es indefinido: sólo lo abre un administrador.
  isLocked?: boolean
  failedLoginAttempts?: number
  lockedAt?: string | null
}

// El bloqueo NO se levanta solo: sólo lo abre un administrador. Esto es informativo
// para que se vea desde cuándo está cerrada la cuenta.
const lockedSinceText = (value?: string | null) => {
  if (!value) return ''
  const since = new Date(value)
  if (Number.isNaN(since.getTime())) return ''
  return since.toLocaleString('es-VE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}

// La suscripción está activa solo si se cumple TODO: el flag, subscriptionStartedAt y
// que exista la fila en user_membership_subscriptions. Las tres las produce de una vez
// el registro del pago manual, así que cualquier combinación parcial es un usuario a
// medio dar de alta, que además no puede iniciar sesión.
const isSubscriptionFullyActive = (u: AdminUser) =>
  u.subscriptionActive && !!u.subscriptionStartedAt && !!u.hasMembershipSubscription

// Admin y root no tienen ciclo de membresía, así que no cuentan ni como activos ni como
// inactivos. Compartido entre los totales y los filtros que esos totales disparan, para que
// el número del indicador y la lista filtrada nunca discrepen.
const isCountedForSubscription = (u: AdminUser) => u.role !== 'ADMINISTRADOR' && u.role !== 'ROOT'

// El estado real de la membresía NO es el flag subscriptionActive: activar deja al
// usuario sin fecha a propósito, y sin fecha el gate de login lo rechaza. La fecha
// nace cuando el administrador registra el primer pago manual. Mostrar solo
// "Activa" en ese limbo era engañoso: parecía listo y no podía entrar.
const membershipMeta = (u: AdminUser): { text: string; cls: string } => {
  if (u.role === 'ROOT') return { text: 'No aplica', cls: 'theme-text-secondary' }
  if (!u.membershipCurrentDueDate || u.membershipStatus === 'none') {
    return { text: 'Sin fecha · pendiente del primer pago', cls: 'text-amber-300' }
  }
  const date = formatDateDisplay(u.membershipCurrentDueDate)
  if (u.membershipStatus === 'expired') return { text: `Vencida el ${date}`, cls: 'text-red-400' }
  if (u.membershipStatus === 'grace') return { text: `Vence ${date} · en gracia`, cls: 'text-amber-300' }
  return { text: `Vence el ${date}`, cls: 'text-emerald-400' }
}

// Badge del estado de suscripción en la fila expandida. Extraído del map de
// usuarios para acotar su complejidad; el criterio es idéntico al original.
const subscriptionBadge = (u: AdminUser) => {
  if (u.role === 'ROOT') return <span className="font-semibold">No aplica</span>
  if (isSubscriptionFullyActive(u)) return <span className="text-emerald-400 font-semibold">Activa</span>
  return <span className="text-red-400 font-semibold">Inactiva</span>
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
  const [toast, setToast] = useState('')
  const showToast = (message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 2200)
  }
  const [resendingId, setResendingId] = useState<string | null>(null)
  // Separado de `loading`: al refrescar por el filtro NO se vacía la lista ni se
  // sustituye por "Cargando usuarios...", que haría saltar la vista. Sólo se marca
  // que hay una actualización en curso.
  const [refreshing, setRefreshing] = useState(false)
  const [unlockingId, setUnlockingId] = useState<string | null>(null)
  const [users, setUsers] = useState<AdminUser[]>([])
  const [confirmSubscriptionAction, setConfirmSubscriptionAction] = useState<{ user: AdminUser; active: boolean } | null>(null)
  const [confirmDjAction, setConfirmDjAction] = useState<{ user: AdminUser; approved: boolean } | null>(null)
  // Edición de email (solo admin/root, permiso gen_users_create).
  const [editEmailUser, setEditEmailUser] = useState<AdminUser | null>(null)
  const [editEmailValue, setEditEmailValue] = useState('')
  const [savingEmail, setSavingEmail] = useState(false)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const fetchUsers = async (options: { silent?: boolean } = {}) => {
    if (!canViewUsers) return
    if (options.silent) setRefreshing(true)
    else setLoading(true)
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
      setRefreshing(false)
    }
  }

  useEffect(() => {
    void fetchUsers()
  }, [canViewUsers])


  const totals = useMemo(() => {
    const nonAdminUsers = users.filter(isCountedForSubscription)
    const total = users.length
    const djs = users.filter((u) => u.role === 'DJ').length
    // Mismo criterio completo que la etiqueta de cada fila, para que los totales no
    // contradigan lo que se ve al desplegar cada usuario.
    const active = nonAdminUsers.filter(isSubscriptionFullyActive).length
    const inactive = nonAdminUsers.length - active
    return { total, djs, active, inactive }
  }, [users])

  // Las 4 primeras claves son las que disparan los indicadores de arriba: cada una filtra
  // EXACTAMENTE el mismo conjunto que cuenta su total, para que el número y la lista no se
  // contradigan (por eso 'subs_active'/'subs_inactive' repiten el criterio de `totals`).
  type RoleFilter =
    | 'all'
    | 'djs'
    | 'subs_active'
    | 'subs_inactive'
    | 'instructor'
    | 'dj_active'
    | 'instructor_subscribed'
    | 'locked'
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [page, setPage] = useState(1)
  const PAGE_SIZE = 3

  const filteredUsers = useMemo(() => {
    let list = users
    // Mismo criterio que `totals` (incluido excluir ADMINISTRADOR/ROOT en los de suscripción).
    if (roleFilter === 'djs') list = list.filter((u) => u.role === 'DJ')
    else if (roleFilter === 'subs_active') list = list.filter(isCountedForSubscription).filter(isSubscriptionFullyActive)
    else if (roleFilter === 'subs_inactive') list = list.filter(isCountedForSubscription).filter((u) => !isSubscriptionFullyActive(u))
    else if (roleFilter === 'instructor') list = list.filter((u) => u.role === 'INSTRUCTOR')
    else if (roleFilter === 'dj_active') list = list.filter((u) => u.role === 'DJ' && u.djApproved)
    else if (roleFilter === 'instructor_subscribed') list = list.filter((u) => u.role === 'INSTRUCTOR' && u.subscriptionStartedAt != null)
    // Cuentas bloqueadas por intentos fallidos: es el filtro que usa un admin
    // cuando alguien llama diciendo que no puede entrar.
    else if (roleFilter === 'locked') list = list.filter((u) => u.isLocked)

    const q = searchQuery.trim().toLowerCase()
    if (q) {
      // Un solo input contra todos los campos por los que se busca a una persona.
      // Antes sólo miraba correo, cédula y usuario: escribir el nombre de alguien
      // no devolvía nada, que es lo primero que se intenta cuando llaman por
      // teléfono. Se incluye `name lastName` concatenado para que "nestor infante"
      // acierte — por separado ninguno de los dos campos contiene esa cadena.
      list = list.filter((u) =>
        [u.name, u.lastName, `${u.name} ${u.lastName}`, u.email, u.username, u.cedula]
          .filter(Boolean)
          .some((field) => String(field).toLowerCase().includes(q))
      )
    }
    return list
  }, [users, roleFilter, searchQuery])

  useEffect(() => {
    setPage(1)
  }, [roleFilter, searchQuery])
  // El estado de bloqueo cambia por su cuenta —un usuario se bloquea solo al
  // equivocarse, sin que el panel intervenga—, así que la lista en memoria queda
  // desfasada. Al entrar al filtro "Bloqueados" se recarga: antes había que
  // refrescar la página entera para ver a alguien que acababa de bloquearse.
  //
  // Sólo en ese filtro, y no en cada cambio de chip, porque /auth/admin/users
  // devuelve todos los usuarios con su historial de pagos y solicitudes: es una
  // respuesta pesada y no tiene sentido repetirla al alternar entre filtros que se
  // resuelven en memoria.
  useEffect(() => {
    if (roleFilter !== 'locked') return
    void fetchUsers({ silent: true })
  }, [roleFilter])

  const totalPages = Math.max(1, Math.ceil(filteredUsers.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const pagedUsers = filteredUsers.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)

  const lockedCount = useMemo(() => users.filter((u) => u.isLocked).length, [users])

  const roleFilterOptions: { key: RoleFilter; label: string }[] = [
    { key: 'all', label: 'Todos' },
    { key: 'instructor', label: 'Instructores' },
    { key: 'dj_active', label: 'DJ activos' },
    { key: 'instructor_subscribed', label: 'Instructores con suscripción' },
    // El contador va en la etiqueta para que un administrador vea de un vistazo si
    // hay alguien bloqueado sin tener que entrar al filtro.
    { key: 'locked', label: lockedCount > 0 ? `Bloqueados (${lockedCount})` : 'Bloqueados' },
  ]

  const openEditEmail = (user: AdminUser) => {
    setEditEmailUser(user)
    setEditEmailValue(user.email)
    setError('')
  }

  const submitEditEmail = async () => {
    if (!editEmailUser) return
    const email = editEmailValue.trim().toLowerCase()
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError('Correo inválido')
      return
    }
    if (email === editEmailUser.email.toLowerCase()) {
      setEditEmailUser(null)
      return
    }
    setSavingEmail(true)
    try {
      const res = await fetch(getApiUrl(`/auth/admin/users/${editEmailUser.id}/email`), {
        method: 'PATCH',
        headers: getHeaders(),
        body: JSON.stringify({ email }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo actualizar el correo')
      showToast(`Correo actualizado a ${email}`)
      setEditEmailUser(null)
      await fetchUsers()
    } catch (e: any) {
      setError(e.message || 'No se pudo actualizar el correo')
    } finally {
      setSavingEmail(false)
    }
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

  // Desbloquea una cuenta bloqueada por intentos fallidos de login. El bloqueo es
  // temporal y exponencial (se levanta solo), pero un usuario que agotó varios
  // ciclos puede quedarse esperando hasta una hora: esto le devuelve el acceso al
  // instante. Sólo limpia el bloqueo, no toca la contraseña.
  const unlockUser = async (user: AdminUser) => {
    setError('')
    setUnlockingId(user.id)
    try {
      const res = await fetch(getApiUrl(`/auth/admin/users/${user.id}/unlock`), {
        method: 'POST',
        headers: getHeaders(),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo desbloquear la cuenta')
      showToast(data.message || `Cuenta de ${user.email} desbloqueada`)
      await fetchUsers()
    } catch (e: any) {
      setError(e.message || 'No se pudo desbloquear la cuenta')
    } finally {
      setUnlockingId(null)
    }
  }

  // Reenvía la clave temporal a un usuario que aún no ingresó por primera vez.
  // El backend valida (mustChangePassword) y regenera la clave; reusa el mismo
  // correo de creación.
  const resendTempPassword = async (user: AdminUser) => {
    setError('')
    setResendingId(user.id)
    try {
      const res = await fetch(getApiUrl(`/auth/admin/users/${user.id}/resend-temp-password`), {
        method: 'POST',
        headers: getHeaders(),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo reenviar la contraseña')
      showToast(`Se reenvió la clave temporal a ${user.email}`)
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

  // Botones de acción de un usuario expandido (reenviar contraseña, aprobar DJ,
  // membresía). Extraído del .map para acotar su complejidad; el criterio de
  // cada acción es idéntico al original.
  const renderUserActionButtons = (u: AdminUser) => (
    <div className="mt-3 flex flex-wrap gap-2">
      {canCreateUsers && (
        <button
          onClick={() => openEditEmail(u)}
          className="theme-soft border border-sky-400/40 text-sky-300 rounded-lg px-3 py-2 text-xs font-bold inline-flex items-center gap-1"
        >
          <Icon name="edit" className="text-sm" />
          Editar correo
        </button>
      )}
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
      {u.isLocked && canEditUsers && (
        <button
          onClick={() => unlockUser(u)}
          disabled={unlockingId === u.id}
          className="theme-soft border border-orange-400/60 text-orange-300 rounded-lg px-3 py-2 text-xs font-bold inline-flex items-center gap-1 disabled:opacity-50"
        >
          <Icon name="lock_open" className="text-sm" />
          {unlockingId === u.id ? 'Desbloqueando...' : 'Desbloquear cuenta'}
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
      {/* La suscripción no se activa desde aquí: activarla sin pago dejaba al
          usuario sin fecha y sin poder iniciar sesión. El alta la produce el
          registro del pago manual, que fija subscriptionActive,
          subscriptionStartedAt y crea la fila de suscripción de una sola vez.
          Así que este botón lleva a esa pantalla con el usuario ya elegido, y
          solo queda como acción directa el inactivar.
          "Marcar Inactiva" solo si además YA tiene pago registrado: un usuario
          marcado activo pero sin primer pago (p.ej. alta manual) igual necesita
          "Activar con pago" para registrar ese primer pago. */}
      {isSubscriptionFullyActive(u) && u.paymentHistory?.length ? (
        <button
          onClick={() => setConfirmSubscriptionAction({ user: u, active: false })}
          className="theme-soft border border-red-400/40 text-red-300 rounded-lg px-3 py-2 text-xs font-bold"
        >
          Marcar Inactiva
        </button>
      ) : canValidateMembership ? (
        <button
          onClick={() => navigate(`/admin/membership/requests?userId=${u.id}`)}
          className="theme-soft border border-emerald-400/40 text-emerald-300 rounded-lg px-3 py-2 text-xs font-bold inline-flex items-center gap-1"
        >
          <Icon name="payments" className="text-sm" />
          Activar con pago
        </button>
      ) : null}
    </div>
  )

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
        {/* Indicadores clicables: cada uno aplica el filtro que corresponde a su propio conteo.
            Volver a tocar el activo regresa a "Todos". */}
        <div className="flex gap-2 mt-3 text-xs overflow-x-auto no-scrollbar">
          {([
            { key: 'all', label: 'Total de usuarios', value: totals.total },
            { key: 'djs', label: 'DJ', value: totals.djs },
            { key: 'subs_active', label: 'Suscripción activa', value: totals.active },
            { key: 'subs_inactive', label: 'Suscripción inactiva', value: totals.inactive },
          ] as { key: RoleFilter; label: string; value: number }[]).map((card) => (
            <button
              key={card.key}
              onClick={() => setRoleFilter((prev) => (prev === card.key ? 'all' : card.key))}
              className={`shrink-0 px-2 py-1 rounded-lg font-semibold transition-colors ${
                roleFilter === card.key ? 'btn-primary' : 'theme-soft'
              }`}
            >
              {card.label}: {card.value}
            </button>
          ))}
        </div>
      </div>

      <div className="theme-surface rounded-2xl p-3 border border-white/10 space-y-3">
        <div className="relative">
          <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-base theme-text-secondary" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar por nombre, correo, usuario o cédula..."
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
          // A medio dar de alta: tiene el flag en true pero le falta alguna de las otras
          // condiciones, así que no puede iniciar sesión y le falta que el administrador
          // le registre el primer pago. Se marca en la fila colapsada para detectarlo sin
          // abrir cada usuario.
          const awaitingFirstPayment =
            u.role !== 'ROOT' && u.subscriptionActive && !isSubscriptionFullyActive(u)
          return (
          <div key={u.id} className="theme-surface rounded-2xl p-3 border border-white/10">
            <button
              type="button"
              onClick={() => toggleExpanded(u.id)}
              className="w-full flex items-start justify-between gap-3 text-left"
            >
              <div className="min-w-0">
                <p className="font-bold flex items-center gap-2 flex-wrap">
                  {u.name} {u.lastName}
                  {hasPendingRequests && (
                    <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" title="Pagos pendientes por validar" />
                  )}
                  {awaitingFirstPayment && (
                    <span
                      className="shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full border border-amber-400/40 bg-amber-500/15 text-amber-300"
                      title="Membresía activada sin fecha: no puede iniciar sesión hasta que se le registre el primer pago manual"
                    >
                      Pendiente 1er pago
                    </span>
                  )}
                </p>
                {isExpanded && (
                  <>
                    <p className="text-xs theme-text-secondary truncate">{u.email}</p>
                    <p className="text-xs theme-text-secondary">Rol: {u.role || 'SIN ROL'} · Cédula: {u.cedula}</p>
                    <p className="text-xs theme-text-secondary">
                      DJ aprobado: {u.djApproved ? 'Sí' : 'No'} · Suscripción:{' '}
                      {subscriptionBadge(u)}
                    </p>
                    <p className="text-xs theme-text-secondary">
                      Membresía:{' '}
                      <span className={`font-semibold ${membershipMeta(u).cls}`}>{membershipMeta(u).text}</span>
                    </p>
                    {u.isLocked && (
                      <p className="text-xs text-orange-300 font-semibold">
                        Cuenta bloqueada por {u.failedLoginAttempts ?? 0} intentos fallidos
                        {lockedSinceText(u.lockedAt) ? ` · desde ${lockedSinceText(u.lockedAt)}` : ''}
                        {' · requiere desbloqueo manual'}
                      </p>
                    )}
                  </>
                )}
              </div>
              <Icon name={isExpanded ? 'expand_less' : 'expand_more'} className="text-2xl theme-text-secondary shrink-0" />
            </button>

            {isExpanded && (u.role !== 'ROOT' ? (
              <>
                {(canEditUsers || canCreateUsers) && renderUserActionButtons(u)}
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
            {/* Solo inactivar: el alta ocurre al registrar el pago manual. */}
            <p className="mt-2 text-sm theme-text-secondary">
              ¿Deseas marcar como inactiva la suscripción de{' '}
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
                className="flex-1 rounded-lg px-3 py-2 text-sm font-bold theme-soft border border-red-400/40 text-red-300"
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

      {editEmailUser && (
        <div className="fixed inset-0 z-[1200] bg-black/60 backdrop-blur-[2px] px-4 py-6 flex items-center justify-center">
          <div className="w-full max-w-md theme-surface border border-white/15 rounded-2xl p-4">
            <h3 className="text-lg font-extrabold">Editar correo</h3>
            <p className="mt-1 text-sm theme-text-secondary">
              Usuario:{' '}
              <span className="font-semibold">
                {editEmailUser.name} {editEmailUser.lastName}
              </span>
            </p>
            <input
              type="email"
              value={editEmailValue}
              onChange={(e) => setEditEmailValue(e.target.value)}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="correo@ejemplo.com"
              className="mt-3 w-full theme-soft border border-white/15 rounded-lg px-3 py-2 text-sm outline-none focus:border-sky-400/60"
            />
            <div className="mt-4 flex gap-2">
              <button
                onClick={() => setEditEmailUser(null)}
                disabled={savingEmail}
                className="flex-1 theme-soft border border-white/15 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                onClick={() => void submitEditEmail()}
                disabled={savingEmail}
                className="flex-1 btn-base btn-primary rounded-lg px-3 py-2 text-sm font-bold disabled:opacity-50"
              >
                {savingEmail ? 'Guardando...' : 'Guardar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-36 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[230] fade-in-up">
          {toast}
        </div>
      )}
    </div>
  )
}
