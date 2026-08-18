import { useEffect, useRef, useState } from 'react'
import WheelDatePicker from './WheelDatePicker'
import { stopKey } from '../utils/a11y'
import { useLibraryStore, type BankAccountItem, type MembershipPaymentRequestItem } from '../stores/libraryStore'
import { useAuthStore, canReportMembershipPayment } from '../stores/authStore'
import { formatAmount, parseDateInputValue, formatDateInputValue, formatDateDisplay } from '../utils/promotionHelpers'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

export type MembershipStatus = 'none' | 'solvent' | 'grace' | 'expired'

export type MembershipUserOption = {
  id: string
  name: string
  lastName: string
  email: string
  cedula?: string
  membershipCurrentDueDate?: string | null
  membershipStatus?: MembershipStatus
}

type FieldErrors = {
  userId?: string
  currencyId?: string
  paymentTypeId?: string
  bankAccountId?: string
  payerBank?: string
  referenceNo?: string
  paymentDate?: string
}

const todayIso = () => new Date().toISOString().slice(0, 10)
const minPaymentDateIso = () => {
  const d = new Date()
  d.setDate(d.getDate() - 30)
  return d.toISOString().slice(0, 10)
}

const maskAccountNumber = (value: string) => {
  const digits = String(value || '').replace(/\D/g, '')
  if (digits.length <= 4) return digits
  return `**** ${digits.slice(-4)}`
}

const accountLabel = (a: BankAccountItem) => a.isDigital ? (a.providerName || 'Cuenta digital') : (a.bank?.bankName || 'Banco')
const accountSubLabel = (a: BankAccountItem) => a.isDigital ? (a.email || a.companyName) : `${a.companyName} · ${maskAccountNumber(a.accountNumber)}`

// Función de módulo (no closure del componente) para que su complejidad no
// se sume a la de MembershipPaymentForm — mismo criterio que accountLabel.
const submitHintText = (mode: Props['mode'], canSubmitSelfPayment: boolean, isSelectedUserSolvent: boolean) =>
  mode === 'self'
    ? (canSubmitSelfPayment
      ? 'Días de pago permitidos: hoy y hasta 3 días atrás.'
      : 'Todavía no puedes reportar tu pago: solo se habilita cuando falten 3 días o menos para tu vencimiento.')
    : (isSelectedUserSolvent
      ? 'Este usuario está solvente: su membresía aún no vence, no aplica registrar un pago todavía.'
      : 'Días de pago permitidos: hoy y hasta 3 días atrás. Este registro se aplica de inmediato, sin pasar por validación.')

type Props =
  | { mode: 'self'; onSubmitted?: () => void }
  | { mode: 'admin'; users: MembershipUserOption[]; initialUserId?: string; onSubmitted?: () => void }

export default function MembershipPaymentForm(props: Props) {
  const { mode, onSubmitted } = props
  const users = mode === 'admin' ? props.users : []
  const initialUserId = mode === 'admin' ? props.initialUserId : undefined

  // Self-service: no se puede reportar un pago mientras la membresía
  // propia todavía no esté por vencer (más de 3 días de margen). El registro
  // manual de admin (mode 'admin') no aplica esta restricción — es una
  // acción de confianza para corregir/registrar casos fuera de flujo.
  const ownDueDate = useAuthStore((s) => s.user?.membershipCurrentDueDate)
  const canSubmitSelfPayment = mode !== 'self' || canReportMembershipPayment(ownDueDate)

  const currencies = useLibraryStore((s) => s.currencies)
  const fetchCurrencies = useLibraryStore((s) => s.fetchCurrencies)
  const membershipPaymentTypes = useLibraryStore((s) => s.membershipPaymentTypes)
  const fetchMembershipPaymentTypes = useLibraryStore((s) => s.fetchMembershipPaymentTypes)
  const bankAccounts = useLibraryStore((s) => s.bankAccounts)
  const fetchBankAccounts = useLibraryStore((s) => s.fetchBankAccounts)
  const banks = useLibraryStore((s) => s.banks)
  const fetchBanks = useLibraryStore((s) => s.fetchBanks)
  const previewMembershipAmount = useLibraryStore((s) => s.previewMembershipAmount)
  const submitMembershipPayment = useLibraryStore((s) => s.submitMembershipPayment)
  const registerMembershipPaymentManual = useLibraryStore((s) => s.registerMembershipPaymentManual)
  const membershipSettings = useLibraryStore((s) => s.membershipSettings)
  const fetchMembershipSettings = useLibraryStore((s) => s.fetchMembershipSettings)
  const reviewMembershipPaymentRequest = useLibraryStore((s) => s.reviewMembershipPaymentRequest)
  const resolveDuplicatePayments = useLibraryStore((s) => s.resolveDuplicatePayments)

  const [loading, setLoading] = useState(true)
  const [userId, setUserId] = useState(initialUserId || '')
  const [userQuery, setUserQuery] = useState('')
  const [userDropdownOpen, setUserDropdownOpen] = useState(false)
  const userSearchRef = useRef<HTMLDivElement | null>(null)
  const [currencyId, setCurrencyId] = useState('')
  const [paymentTypeId, setPaymentTypeId] = useState('')
  const [bankAccountId, setBankAccountId] = useState('')
  const [detailAccountId, setDetailAccountId] = useState('')
  const [copiedField, setCopiedField] = useState('')
  const [swipeStartY, setSwipeStartY] = useState<number | null>(null)
  const [swipeOffsetY, setSwipeOffsetY] = useState(0)
  const [swipeDragging, setSwipeDragging] = useState(false)
  const [payerBank, setPayerBank] = useState('')
  const [referenceNo, setReferenceNo] = useState('')
  const [paymentDate, setPaymentDate] = useState('')
  const [preview, setPreview] = useState<{ configuredAmount: number; totalAmount: number; billingRateAverage: number | null } | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState('')
  // Cuando el preview falla por falta de tasa vigente del día (MISSING_BILLING_RATE),
  // "Registrar pago" queda deshabilitado también en modo admin: no hay monto que asentar.
  const [previewMissingRate, setPreviewMissingRate] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  // Diálogo (solo admin): tras registrar el pago, se pregunta si quiere fijar el
  // vencimiento a la fecha de pago seleccionada. Guarda los datos a mostrar y el
  // contexto necesario para reenviar con overrideDueDate.
  // Diálogo (solo admin): se abre ANTES de registrar nada. Guarda el payload pendiente y
  // las tres fechas que el admin compara: la vigente, la que deja el cálculo normal ("No")
  // y la del reancla ("Sí"). El pago se envía recién al elegir una de las dos.
  const [dueDatePrompt, setDueDatePrompt] = useState<{
    name: string
    selectedPaymentDate: string
    currentDueDate: string | null
    // Las dos fechas que compara el admin: la del ciclo normal puesto al día ("No") y la
    // del reancla a la fecha de pago ("Sí").
    keepDueDate: string | null
    rebasedDueDate: string | null
    payload: Parameters<typeof registerMembershipPaymentManual>[1]
    userId: string
  } | null>(null)
  const [overriding, setOverriding] = useState(false)
  // El error del override se muestra DENTRO del diálogo: el `error` general vive en el
  // cuerpo del formulario, que queda tapado por el modal, así que un fallo al actualizar
  // el vencimiento era invisible y se veía igual que un éxito.
  const [overrideError, setOverrideError] = useState('')
  // Diálogo (solo admin): el usuario ya tenía una solicitud PENDING; se muestra
  // para aprobar ESA en vez de crear un pago duplicado.
  const [pendingPrompt, setPendingPrompt] = useState<{ name: string; request: MembershipPaymentRequestItem } | null>(null)
  const [approvingPending, setApprovingPending] = useState(false)
  // Diálogo (solo admin): la referencia ya está usada por pagos aprobados. Con dos o más
  // son duplicados reales y el admin elige cuál conservar; con uno solo es una colisión
  // de referencia y lo único que aplica es mostrar cuál pago ya existe.
  const [duplicatePrompt, setDuplicatePrompt] = useState<{
    name: string
    userId: string
    referenceNo: string
    payments: MembershipPaymentRequestItem[]
  } | null>(null)
  const [keepPaymentId, setKeepPaymentId] = useState('')
  const [resolvingDuplicates, setResolvingDuplicates] = useState(false)
  const [duplicateError, setDuplicateError] = useState('')
  const [duplicateResult, setDuplicateResult] = useState('')

  useEffect(() => {
    if (initialUserId) setUserId(initialUserId)
  }, [initialUserId])

  useEffect(() => {
    setLoading(true)
    // La configuración de membresía (ciclo de facturación) se carga junto al resto de los
    // catálogos: hace falta para proyectar las fechas del diálogo ANTES de registrar nada.
    // Solo en modo admin — el usuario final no ve esa pregunta y el endpoint pide permiso
    // de validación de membresía.
    const initial: Promise<unknown>[] = [fetchCurrencies(), fetchMembershipPaymentTypes(), fetchBanks()]
    if (mode === 'admin') initial.push(fetchMembershipSettings().catch(() => null))
    Promise.all(initial).finally(() => setLoading(false))
  }, [fetchCurrencies, fetchMembershipPaymentTypes, fetchBanks, fetchMembershipSettings, mode])

  useEffect(() => {
    if (!currencyId) {
      setPreview(null)
      setPreviewMissingRate(false)
      return
    }
    setPreviewLoading(true)
    setPreviewError('')
    setPreviewMissingRate(false)
    previewMembershipAmount(currencyId)
      .then((res) => setPreview(res))
      .catch((e: any) => {
        setPreview(null)
        setPreviewError(e?.message || 'No se pudo calcular el monto')
        setPreviewMissingRate(e?.code === 'MISSING_BILLING_RATE')
      })
      .finally(() => setPreviewLoading(false))
  }, [currencyId, previewMembershipAmount])

  useEffect(() => {
    if (!currencyId) return
    void fetchBankAccounts({ classification: 'MEMBERSHIP', currencyId })
  }, [currencyId, fetchBankAccounts])

  useEffect(() => {
    if (!userDropdownOpen) return
    const onOutside = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null
      if (target && userSearchRef.current?.contains(target)) return
      setUserDropdownOpen(false)
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('touchstart', onOutside, { passive: true })
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('touchstart', onOutside)
    }
  }, [userDropdownOpen])

  const selectedCurrency = currencies.find((c) => c.id === currencyId) || null
  const selectedAccount = bankAccounts.find((a) => a.id === bankAccountId) || null
  const detailAccount = bankAccounts.find((a) => a.id === detailAccountId) || null
  // Qué tipos de pago se cobran por Caja se deduce del vínculo cuenta <-> tipo que ya
  // existía, NO de un código 'EF'/'EFECTIVO' hardcodeado: si el tipo se renombra o se crea
  // otro equivalente, esto sigue funcionando solo con marcar la cuenta como Caja.
  const cashPaymentTypeIds = new Set(
    bankAccounts.filter((a) => a.isCaja && a.active).flatMap((a) => a.paymentTypes.map((t) => t.id)),
  )
  const isCashPaymentType = !!paymentTypeId && cashPaymentTypeIds.has(paymentTypeId)
  // Mismo criterio para Pago Móvil: qué tipo ES el de Pago Móvil se deduce de las cuentas que
  // llevan el check `isPagoMovil`, no de un código 'PM' hardcodeado.
  const pagoMovilPaymentTypeIds = new Set(
    bankAccounts.filter((a) => a.isPagoMovil && a.active).flatMap((a) => a.paymentTypes.map((t) => t.id)),
  )
  const isPagoMovilPaymentType = !!paymentTypeId && pagoMovilPaymentTypeIds.has(paymentTypeId)
  // Cuentas que se le ofrecen al comprador: las del tipo de pago elegido, sin las de Caja
  // (internas: no hay nada que copiar ni a dónde transferir). Va DESPUÉS de los derivados de
  // arriba porque los usa — declararla antes rompía en runtime con "Cannot access
  // 'isPagoMovilPaymentType' before initialization", y `tsc` no lo ve porque la referencia
  // está dentro del callback de `.filter()`.
  const selectableAccounts = bankAccounts.filter(
    (a) =>
      !a.isCaja &&
      (!paymentTypeId || a.paymentTypes.some((pt) => pt.id === paymentTypeId)) &&
      // Con Pago Móvil elegido, el check manda: solo se ofrecen las cuentas marcadas como
      // tal. El vínculo con el tipo no basta — una cuenta normal asociada por error a ese
      // tipo aparecería como si se pudiera pagar por Pago Móvil, y no se puede.
      (!isPagoMovilPaymentType || a.isPagoMovil),
  )
  const showPayerBank = !!selectedAccount && !selectedAccount.isDigital && selectedAccount.accountType !== 'Digital' && !selectedAccount.isForeign

  // El tipo de pago ya no se filtra por la cuenta elegida: ahora va ANTES que la cuenta y es
  // él quien decide qué cuentas se ofrecen. La dependencia está invertida respecto a la
  // versión anterior, donde primero se elegía cuenta y eso acotaba los tipos.
  const availablePaymentTypes = membershipPaymentTypes.filter((t) => t.active)

  // Comparación por String: el id llega como número en el JSON del backend, mientras
  // que un initialUserId tomado de la query string es texto. Con === estricto, entrar
  // desde "Activar con pago" no resolvía el usuario y el input se veía vacío pese a
  // tener el id.
  const selectedUser = mode === 'admin' ? users.find((u) => String(u.id) === String(userId)) || null : null
  // Estado de membresía del usuario elegido (calculado en backend con el mismo
  // criterio de gracia hábil del login). Solvente ⇒ no tiene sentido registrar
  // un pago todavía, así que el botón queda deshabilitado.
  const selectedUserStatus = selectedUser?.membershipStatus ?? null
  const isSelectedUserSolvent = selectedUserStatus === 'solvent'
  const dueDateBadge = (() => {
    if (mode !== 'admin' || !selectedUser) return null
    if (!selectedUser.membershipCurrentDueDate || selectedUserStatus === 'none') {
      return { text: 'Sin vencimiento registrado (primer pago)', cls: 'theme-soft theme-text-secondary border border-white/10' }
    }
    const dateTxt = formatDateDisplay(selectedUser.membershipCurrentDueDate)
    if (selectedUserStatus === 'expired') {
      return { text: `Vencida el ${dateTxt}`, cls: 'bg-red-500/15 text-red-300 border border-red-400/40' }
    }
    if (selectedUserStatus === 'grace') {
      return { text: `Vence ${dateTxt} · en periodo de gracia`, cls: 'bg-amber-500/15 text-amber-300 border border-amber-400/40' }
    }
    // solvent
    return { text: `Solvente · vence el ${dateTxt}`, cls: 'bg-emerald-500/15 text-emerald-300 border border-emerald-400/40' }
  })()

  // Primer pago del usuario: sin vencimiento registrado (o estado 'none', que el backend
  // devuelve cuando no hay firstPaymentDate). Se resuelve con lo que ya trae la lista de
  // usuarios para no tener que consultar al backend antes de preguntar.
  const isFirstPaymentForSelectedUser =
    mode === 'admin' && (!selectedUser?.membershipCurrentDueDate || selectedUserStatus === 'none')

  // Fecha que se le muestra al admin para la opción "No", calculada acá porque no se puede
  // consultar al backend antes de que decida. Espejo de addCalendarMonths /
  // computeCatchUpDueDate del backend.
  //
  // Getters/setters UTC: estas fechas son de calendario, guardadas a medianoche UTC, y
  // leerlas en hora local las corre un día en cualquier zona detrás de UTC.
  const addCalendarMonths = (base: Date, months: number): Date => {
    const anchorDay = base.getUTCDate()
    const target = new Date(base)
    target.setUTCDate(1)
    target.setUTCMonth(target.getUTCMonth() + months)
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
    target.setUTCDate(Math.min(anchorDay, lastDay))
    return target
  }

  // "No": avanza al menos un mes desde el vencimiento programado conservando el día, y si
  // el usuario se saltó meses sigue avanzando hasta pasar la fecha de pago. Ej: vencía el
  // 16-jun, no pagó junio y paga el 27-jul -> 16-ago (no 16-jul, que ya pasó).
  const catchUpDueDate = ((): string | null => {
    const raw = selectedUser?.membershipCurrentDueDate
    if (!raw || !paymentDate) return null
    const current = new Date(String(raw))
    const paid = new Date(`${paymentDate}T00:00:00.000Z`)
    if (Number.isNaN(current.getTime()) || Number.isNaN(paid.getTime())) return null
    let months = 1
    let candidate = addCalendarMonths(current, months)
    while (candidate.getTime() <= paid.getTime() && months < 240) {
      months += 1
      candidate = addCalendarMonths(current, months)
    }
    return candidate.toISOString()
  })()

  // "Sí": reancla el ciclo a la MISMA fecha que el admin eligió para el pago — un mes
  // calendario desde ahí. Solo se muestra; el backend la deriva de la fecha de pago, no la
  // recibe del cliente. Espejo de computeRebasedDueDate.
  const rebasedDueDate = ((): string | null => {
    if (!paymentDate) return null
    const paid = new Date(`${paymentDate}T00:00:00.000Z`)
    if (Number.isNaN(paid.getTime())) return null
    return addCalendarMonths(paid, 1).toISOString()
  })()

  const filteredUsers = (() => {
    const q = userQuery.trim().toLowerCase()
    if (!q) return users.slice(0, 30)
    return users
      .filter((u) =>
        `${u.name} ${u.lastName}`.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.cedula || '').toLowerCase().includes(q)
      )
      .slice(0, 30)
  })()

  const handleCurrencyChange = (value: string) => {
    setCurrencyId(value)
    setBankAccountId('')
    setPaymentTypeId('')
    setPayerBank('')
    setFieldErrors((prev) => ({ ...prev, currencyId: undefined, bankAccountId: undefined }))
  }

  const selectUser = (u: MembershipUserOption) => {
    setUserId(u.id)
    setUserQuery('')
    setUserDropdownOpen(false)
    setFieldErrors((prev) => ({ ...prev, userId: undefined }))
  }

  const handleAccountSelect = (account: BankAccountItem) => {
    setBankAccountId(account.id)
    setPayerBank('')
    setFieldErrors((prev) => ({ ...prev, bankAccountId: undefined }))
    // Antes, elegir una cuenta que no soportara el tipo ya elegido lo borraba. Con el orden
    // invertido eso no puede pasar: las cuentas que se muestran ya son las de ese tipo.
  }

  const openAccountDetail = (accountId: string) => {
    setSwipeStartY(null)
    setSwipeOffsetY(0)
    setSwipeDragging(false)
    setCopiedField('')
    setDetailAccountId(accountId)
  }

  const closeAccountDetail = () => setDetailAccountId('')

  const copyDetailValue = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedField(label)
      window.setTimeout(() => setCopiedField((prev) => (prev === label ? '' : prev)), 1500)
    } catch {
      // Sin permisos de portapapeles: no hay feedback visible salvo que el icono no cambia a "check".
    }
  }

  const resetFields = () => {
    setCurrencyId('')
    setPaymentTypeId('')
    setBankAccountId('')
    setPayerBank('')
    setReferenceNo('')
    setPaymentDate('')
    if (mode === 'admin') {
      setUserId('')
      setUserQuery('')
    }
  }

  // Única llamada que registra el pago (payment_history_users +
  // membership_payment_requests) y actualiza la membresía. `override` decide si el
  // vencimiento se reancla a la fecha de pago o sigue el cálculo normal. Se invoca SOLO
  // después de que el admin resolvió la pregunta, nunca antes.
  const submitManualPayment = async (
    payload: Parameters<typeof registerMembershipPaymentManual>[1],
    override: boolean
  ): Promise<boolean> => {
    const result = await registerMembershipPaymentManual(userId, { ...payload, overrideDueDate: override })
    // Ya tenía una solicitud PENDING: no se registró un pago nuevo. Se ofrece aprobar ESA.
    if ('pendingRequest' in result) {
      setPendingPrompt({
        name: selectedUser ? `${selectedUser.name} ${selectedUser.lastName}` : '',
        request: result.pendingRequest,
      })
      return false
    }
    // La referencia ya está en uso: no se registró nada, el admin resuelve el duplicado.
    if ('duplicates' in result) {
      setDuplicateError('')
      setDuplicateResult('')
      setKeepPaymentId(result.duplicates[0]?.id || '')
      setDuplicatePrompt({
        name: selectedUser ? `${selectedUser.name} ${selectedUser.lastName}` : '',
        userId,
        referenceNo: payload.referenceNo,
        payments: result.duplicates,
      })
      return false
    }
    // Se muestra el vencimiento REAL que devolvió el backend, no el proyectado: si alguna
    // vez difirieran, el admin lo ve de una en vez de quedar silencioso.
    setMessage(`Pago registrado · vence el ${formatDateDisplay(result.currentDueDate)}`)
    resetFields()
    onSubmitted?.()
    return true
  }

  // Valida los campos obligatorios del formulario. Aparte de handleSubmit para
  // que Sonar puntúe su complejidad por separado (mismo criterio que en
  // BillingRatesAdmin/buildRateFieldErrors).
  const buildPaymentFieldErrors = (): FieldErrors => {
    const errors: FieldErrors = {}
    if (mode === 'admin' && !userId) errors.userId = 'Selecciona el usuario'
    if (!currencyId) errors.currencyId = 'Selecciona la moneda'
    // En efectivo no se eligió cuenta porque no se mostró ninguna: el backend resuelve la
    // cuenta interna de Caja a partir del tipo de pago.
    if (!isCashPaymentType && !bankAccountId) errors.bankAccountId = 'Selecciona la cuenta a la que pagaste'
    if (!paymentTypeId) errors.paymentTypeId = 'Selecciona el tipo de pago'
    if (showPayerBank && !payerBank.trim()) errors.payerBank = 'Selecciona el banco emisor del pago'
    if (!referenceNo.trim()) errors.referenceNo = 'Indica el número de referencia'
    if (!paymentDate) errors.paymentDate = 'Indica la fecha del pago'
    return errors
  }

  const submitSelfPayment = async () => {
    await submitMembershipPayment({
      paymentDate,
      referenceNo: referenceNo.trim(),
      currencyId,
      bankAccountId,
      paymentTypeId,
      payerBank: showPayerBank ? payerBank.trim() : undefined,
    })
    setMessage('Pago enviado para validación')
  }

  const submitAdminPaymentFlow = async () => {
    // `bankName` es la etiqueta de DÓNDE salió el pago, y se muestra tal cual en el historial
    // ("Banesco · 100"). En efectivo no hay cuenta seleccionada, así que sin esto quedaba
    // vacío y el historial mostraba " · 100". La columna es NOT NULL.
    const bankName = isCashPaymentType
      ? 'Efectivo'
      : selectedAccount?.isDigital
        ? (selectedAccount.providerName || 'Cuenta digital')
        : (selectedAccount?.bank?.bankName || '')
    const payload = {
      paymentDate,
      referenceNo: referenceNo.trim(),
      bankName,
      amount: preview?.totalAmount || 0,
      currencyId,
      bankAccountId,
      paymentTypeId,
      payerBank: showPayerBank ? payerBank.trim() : undefined,
    }
    // PRIMER pago: el vencimiento nace de la fecha que eligió el administrador, así
    // que no hay nada que preguntar y se registra de una. Se decide con los datos
    // que ya trae el usuario seleccionado, SIN consultar al backend.
    if (isFirstPaymentForSelectedUser) {
      await submitManualPayment(payload, false)
      return
    }
    // Ya tiene un primer pago: el cálculo normal parte del vencimiento anterior, que
    // puede haber quedado en el pasado si estuvo ausente. Se PREGUNTA PRIMERO y no se
    // dispara ningún endpoint hasta que el admin decida — el registro del pago y la
    // actualización de la membresía ocurren en una sola llamada, después.
    setDueDatePrompt({
      name: selectedUser ? `${selectedUser.name} ${selectedUser.lastName}` : '',
      selectedPaymentDate: paymentDate,
      currentDueDate: selectedUser?.membershipCurrentDueDate ?? null,
      keepDueDate: catchUpDueDate,
      rebasedDueDate,
      payload,
      userId,
    })
    setSubmitting(false)
  }

  const handleSubmit = async () => {
    setError('')
    setMessage('')
    const errors = buildPaymentFieldErrors()
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return

    setSubmitting(true)
    try {
      if (mode === 'self') {
        await submitSelfPayment()
      } else {
        await submitAdminPaymentFlow()
        return
      }
      resetFields()
      onSubmitted?.()
    } catch (e: any) {
      setError(e?.message || 'No se pudo procesar el pago')
    } finally {
      setSubmitting(false)
    }
  }

  // Resuelve la pregunta y RECIÉN AHÍ registra: una sola llamada que crea el pago y deja
  // la membresía como corresponda. `override` = true reancla el ciclo a la fecha de pago;
  // false lo deja seguir el cálculo normal. Ambas ramas registran el pago.
  const resolveDueDateQuestion = async (override: boolean) => {
    if (!dueDatePrompt) return
    setOverriding(true)
    setError('')
    setOverrideError('')
    try {
      const ok = await submitManualPayment(dueDatePrompt.payload, override)
      // En pendingRequest/duplicates no se registró nada y ya se abrió el diálogo
      // correspondiente: se cierra este para no apilar dos modales.
      setDueDatePrompt(null)
      if (!ok) return
    } catch (e: any) {
      // El diálogo NO se cierra: nada quedó registrado, así que el admin puede reintentar
      // sin perder los datos del formulario.
      setOverrideError(e?.message || 'No se pudo registrar el pago')
    } finally {
      setOverriding(false)
    }
  }

  // Cancelar: ahora sí no registra NADA (antes el pago ya estaba creado al llegar acá).
  const dismissOverrideDueDate = () => {
    setOverrideError('')
    setDueDatePrompt(null)
  }

  // El admin confirma cuál pago conservar: el resto de los aprobados con esa referencia
  // pasan a DUPLICATE y su efecto sobre el vencimiento se revierte en el backend.
  const confirmResolveDuplicates = async () => {
    if (!duplicatePrompt || !keepPaymentId) return
    setResolvingDuplicates(true)
    setDuplicateError('')
    try {
      const res = await resolveDuplicatePayments(duplicatePrompt.userId, keepPaymentId)
      setDuplicateResult(
        res.duplicatedIds.length
          ? `${res.duplicatedIds.length} pago(s) marcado(s) como duplicado. Vencimiento corregido a ${formatDateDisplay(res.currentDueDate)}.`
          : 'No había pagos duplicados con esa referencia.'
      )
      // Se refresca la lista de solicitudes para que los DUPLICATE se vean de inmediato,
      // pero el diálogo NO se cierra: el admin tiene que leer cómo quedó el vencimiento.
      onSubmitted?.()
    } catch (e: any) {
      setDuplicateError(e?.message || 'No se pudieron resolver los pagos duplicados')
    } finally {
      setResolvingDuplicates(false)
    }
  }

  const dismissDuplicatePrompt = () => {
    setDuplicatePrompt(null)
    setKeepPaymentId('')
    setDuplicateError('')
    setDuplicateResult('')
  }

  // El admin aprueba la solicitud PENDING existente en vez de crear un pago
  // duplicado. Reusa el mismo flujo de aprobación de la revisión de membresía.
  const approvePendingRequest = async () => {
    if (!pendingPrompt) return
    setApprovingPending(true)
    setError('')
    try {
      await reviewMembershipPaymentRequest(pendingPrompt.request.id, 'APPROVE')
      setMessage('Solicitud de pago aprobada')
      setPendingPrompt(null)
      resetFields()
      onSubmitted?.()
    } catch (e: any) {
      setError(e?.message || 'No se pudo aprobar la solicitud pendiente')
    } finally {
      setApprovingPending(false)
    }
  }

  // Cada bloque grande del JSX vive en su propio const con nombre — mismos
  // closures del componente, pero Sonar puntúa la complejidad de cada función
  // por separado (mismo criterio que en DjPromotions/PromotionEditorSheet).
  const renderUserSearchField = () => (
    <div ref={userSearchRef} className="relative">
      <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Usuario</label>
      <div className="relative mt-1">
        <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-lg theme-text-secondary pointer-events-none" />
        <input
          type="text"
          value={userDropdownOpen ? userQuery : (selectedUser ? `${selectedUser.name} ${selectedUser.lastName} — ${selectedUser.email}` : '')}
          onFocus={() => {
            setUserDropdownOpen(true)
            setUserQuery('')
          }}
          onChange={(e) => {
            setUserQuery(e.target.value)
            if (userId) {
              setUserId('')
              setFieldErrors((prev) => ({ ...prev, userId: undefined }))
            }
          }}
          placeholder="Buscar por nombre, correo o cédula..."
          className="block w-full theme-surface border rounded-xl pl-10 pr-4 py-3 text-sm outline-none"
        />
      </div>

      {userDropdownOpen && (
        <div className="absolute z-20 mt-1.5 w-full theme-surface border border-white/10 rounded-xl shadow-xl max-h-64 overflow-y-auto">
          {filteredUsers.length === 0 ? (
            <p className="px-4 py-2.5 text-xs theme-text-secondary">Sin resultados.</p>
          ) : (
            filteredUsers.map((u) => (
              <button
                type="button"
                key={u.id}
                onClick={() => selectUser(u)}
                className={`w-full text-left px-4 py-2.5 text-sm hover:bg-white/5 transition-colors ${String(u.id) === String(userId) ? 'bg-xtreme-green/10' : ''}`}
              >
                <p className="font-semibold truncate">{u.name} {u.lastName}</p>
                <p className="text-xs theme-text-secondary truncate">{u.email}</p>
              </button>
            ))
          )}
        </div>
      )}
      {fieldErrors.userId && <p className="text-xs text-red-400 mt-1">{fieldErrors.userId}</p>}
      {dueDateBadge && (
        <div className={`mt-2 rounded-lg px-3 py-2 text-xs font-semibold ${dueDateBadge.cls}`}>
          {dueDateBadge.text}
        </div>
      )}
    </div>
  )

  const renderAmountPreview = () => (
    <div className="theme-surface border border-white/10 rounded-2xl p-4">
      <p className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Monto de la membresía</p>
      {previewLoading ? (
        <p className="text-sm theme-text-secondary mt-1">Calculando monto...</p>
      ) : previewError ? (
        <p className="text-sm text-amber-300 mt-1">{previewError}</p>
      ) : preview && selectedCurrency ? (
        <>
          <p className="text-2xl font-black text-xtreme-green mt-1">
            {formatAmount(preview.totalAmount)} {selectedCurrency.iso4217}
          </p>
          <p className="text-sm theme-text-secondary mt-1">Monto Ref: {formatAmount(preview.configuredAmount)}</p>
          {!!preview.billingRateAverage && (
            <p className="text-xs theme-text-secondary mt-1">Tasa aplicada: {preview.billingRateAverage} - {selectedCurrency.iso4217}</p>
          )}
        </>
      ) : (
        <p className="text-sm theme-text-secondary mt-1">Selecciona una moneda</p>
      )}
    </div>
  )

  const renderBankAccountPicker = () => (
    <div>
      <p className="text-xs theme-text-muted font-semibold uppercase tracking-wider mb-2">Cuenta destino</p>
      {selectableAccounts.length === 0 ? (
        <p className="text-xs text-amber-300">No hay cuentas configuradas para esa moneda.</p>
      ) : (
        <div className="space-y-2">
          {selectableAccounts.map((a) => {
            const isSelected = bankAccountId === a.id
            return (
              <div
                key={a.id}
                onClick={() => handleAccountSelect(a)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => e.key === 'Enter' && handleAccountSelect(a)}
                className={`w-full flex items-center gap-3 p-3 rounded-2xl border cursor-pointer transition-colors ${isSelected ? 'border-xtreme-green bg-xtreme-green/5' : 'theme-surface border-white/10 hover:bg-white/5'}`}
              >
                <span className="w-10 h-10 rounded-xl theme-soft flex items-center justify-center shrink-0">
                  <Icon name="account_balance" className="text-lg theme-text-secondary" />
                </span>
                <span className="flex-1 min-w-0">
                  <p className="text-sm font-bold truncate">
                    {accountLabel(a)} · {a.accountType}
                  </p>
                  <p className="text-xs theme-text-secondary truncate">{accountSubLabel(a)}</p>
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    openAccountDetail(a.id)
                  }}
                  className="w-8 h-8 rounded-full flex items-center justify-center theme-text-secondary shrink-0"
                  aria-label="Ver detalle de la cuenta"
                >
                  <Icon name="visibility" className="text-lg" />
                </button>
                {isSelected && <Icon name="check_circle" className="text-xtreme-green text-xl shrink-0" />}
              </div>
            )
          })}
        </div>
      )}
      {fieldErrors.bankAccountId && <p className="text-xs text-red-400 mt-1">{fieldErrors.bankAccountId}</p>}
    </div>
  )

  // Los 4 diálogos/hojas también viven en su propio const — mismo motivo.
  const renderAccountDetailSheet = (account: NonNullable<typeof detailAccount>) => {
    const detailRows = [
      { label: 'Banco', value: accountLabel(account) },
      // En Pago Móvil el comprador teclea banco + documento + teléfono en su app bancaria, así
      // que conviene decirle explícitamente que es ese método. Las filas de tipo y número de
      // cuenta se caen solas por el `.filter` del final: llegan vacías.
      ...(account.isPagoMovil ? [{ label: 'Método', value: 'Pago Móvil' }] : []),
      { label: 'Tipo', value: account.accountType },
      ...(!account.isDigital ? [{ label: 'Número de cuenta', value: account.accountNumber }] : []),
      ...(account.isDigital && account.email ? [{ label: 'Email', value: account.email }] : []),
      { label: 'Titular', value: account.companyName },
      ...(account.accountDocument ? [{ label: 'Documento', value: account.accountDocument }] : []),
      ...(account.phone ? [{ label: 'Teléfono', value: account.phone }] : []),
      ...(account.currency ? [{ label: 'Moneda', value: account.currency.iso4217 }] : []),
      { label: 'Ámbito', value: account.isForeign ? 'Extranjera' : 'Nacional' },
      ...(account.paymentTypes.length > 0
        ? [{ label: 'Tipos de pago', value: account.paymentTypes.map((t) => t.name).join(', ') }]
        : []),
    ].filter((row) => !!row.value)

    return (
      <div
        className="fixed inset-0 z-[300] flex flex-col justify-end"
        onTouchStart={(event) => {
          if (event.touches.length !== 1) return
          setSwipeStartY(event.touches[0].clientY)
          setSwipeDragging(false)
        }}
        onTouchMove={(event) => {
          if (event.touches.length !== 1 || swipeStartY == null) return
          const delta = event.touches[0].clientY - swipeStartY
          if (delta <= 0) {
            setSwipeOffsetY(0)
            setSwipeDragging(false)
            return
          }
          setSwipeDragging(true)
          setSwipeOffsetY(Math.pow(delta, 0.96) * 0.62)
        }}
        onTouchEnd={() => {
          const shouldClose = swipeDragging && swipeOffsetY > 140
          setSwipeOffsetY(0)
          setSwipeDragging(false)
          setSwipeStartY(null)
          if (shouldClose) closeAccountDetail()
        }}
      >
        <button
          type="button"
          className="absolute inset-0 bg-black/60"
          onClick={closeAccountDetail}
          aria-label="Cerrar detalle de la cuenta"
        />
        <div
          className="relative w-full liquid-glass-strong rounded-t-2xl p-4 pb-[calc(max(env(safe-area-inset-bottom),12px)+76px)]"
          style={{
            transform: `translateY(${swipeOffsetY}px)`,
            transition: swipeDragging ? 'none' : 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={stopKey}
        >
          <div className="w-12 h-1 rounded-full bg-white/20 mx-auto mb-4" />
          <h3 className="text-lg font-extrabold mb-3">Detalle de la cuenta</h3>
          <div className="space-y-1 text-sm">
            {detailRows.map((row) => (
              <div key={row.label} className="flex items-center justify-between gap-2 py-1.5 border-b border-white/5 last:border-0">
                <p className="min-w-0 truncate">
                  <span className="theme-text-muted">{row.label}: </span>
                  <span className="font-semibold">{row.value}</span>
                </p>
                <button
                  type="button"
                  onClick={() => void copyDetailValue(row.label, row.value)}
                  className="w-8 h-8 rounded-full flex items-center justify-center theme-text-secondary shrink-0"
                  aria-label={`Copiar ${row.label}`}
                >
                  <Icon name={copiedField === row.label ? 'check' : 'content_copy'} className="text-[16px]" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    )
  }

  const renderDueDatePrompt = (prompt: NonNullable<typeof dueDatePrompt>) => (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 px-4">
      <div className="w-full max-w-sm rounded-2xl theme-surface border border-white/10 p-5 space-y-4">
        <h3 className="text-base font-bold">¿Actualizar la fecha de membresía?</h3>
        <p className="text-sm theme-text-secondary">
          <span className="font-semibold">{prompt.name}</span> ya tiene pagos previos. Elige
          cómo queda su vencimiento. <span className="theme-text-muted">El pago se registra al elegir:
          todavía no se ha guardado nada.</span>
        </p>
        <div className="space-y-2">
          <div className="theme-soft rounded-lg px-3 py-2 flex items-center justify-between gap-2">
            <span className="text-[11px] uppercase tracking-wider theme-text-muted">Vence hoy en</span>
            <span className="text-sm font-semibold">{formatDateDisplay(prompt.currentDueDate) || '—'}</span>
          </div>
          <div className="theme-soft rounded-lg px-3 py-2">
            <p className="text-[11px] uppercase tracking-wider theme-text-muted">
              No · sigue el ciclo anterior
            </p>
            <p className="text-sm font-semibold">
              {formatDateDisplay(prompt.keepDueDate) || 'Cálculo normal'}
            </p>
          </div>
          <div className="rounded-lg px-3 py-2 bg-xtreme-green/10 border border-xtreme-green/30">
            <p className="text-[11px] uppercase tracking-wider theme-text-muted">
              Sí · reancla al pago del {formatDateDisplay(prompt.selectedPaymentDate)}
            </p>
            <p className="text-sm font-semibold text-xtreme-green">
              {formatDateDisplay(prompt.rebasedDueDate) || 'Mismo día del mes siguiente'}
            </p>
          </div>
        </div>
        {overrideError && (
          <p className="text-xs text-red-300 bg-red-500/10 border border-red-400/30 rounded-lg px-3 py-2">
            {overrideError}
          </p>
        )}
        <div className="space-y-2 pt-1">
          <div className="flex gap-2">
            <button
              onClick={() => void resolveDueDateQuestion(false)}
              disabled={overriding}
              className="flex-1 theme-soft border border-white/10 rounded-xl py-2.5 text-sm font-bold disabled:opacity-60"
            >
              {overriding ? '...' : 'No'}
            </button>
            <button
              onClick={() => void resolveDueDateQuestion(true)}
              disabled={overriding}
              className="flex-1 btn-base btn-primary rounded-xl py-2.5 text-sm font-bold disabled:opacity-60"
            >
              {overriding ? 'Registrando...' : 'Sí, actualizar'}
            </button>
          </div>
          <button
            onClick={dismissOverrideDueDate}
            disabled={overriding}
            className="w-full rounded-xl py-2 text-xs font-bold theme-text-secondary disabled:opacity-60"
          >
            Cancelar sin registrar
          </button>
        </div>
      </div>
    </div>
  )

  const renderDuplicatePrompt = (prompt: NonNullable<typeof duplicatePrompt>) => {
    const many = prompt.payments.length > 1
    return (
      <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 px-4">
        <div className="w-full max-w-sm rounded-2xl theme-surface border border-white/10 p-5 space-y-4 max-h-[85dvh] overflow-y-auto">
          <h3 className="text-base font-bold">
            {many ? 'Pagos duplicados' : 'Referencia ya registrada'}
          </h3>
          <p className="text-sm theme-text-secondary">
            {many ? (
              <>
                <span className="font-semibold">{prompt.name}</span> tiene{' '}
                {prompt.payments.length} pagos aprobados con la referencia{' '}
                <span className="font-semibold">{prompt.referenceNo}</span>. Elige cuál es el
                válido: los demás se marcan como duplicados y se les revierte el ciclo que sumaron al
                vencimiento.
              </>
            ) : (
              <>
                <span className="font-semibold">{prompt.name}</span> ya tiene este pago
                registrado con la referencia{' '}
                <span className="font-semibold">{prompt.referenceNo}</span>, así que no se
                registró nada nuevo. Si querías corregir el vencimiento, usa el cambio de fecha de
                membresía.
              </>
            )}
          </p>

          <div className="space-y-2">
            {prompt.payments.map((p) => {
              const selected = keepPaymentId === p.id
              return (
                <button
                  key={p.id}
                  onClick={() => many && setKeepPaymentId(p.id)}
                  disabled={!many || resolvingDuplicates || !!duplicateResult}
                  className={`w-full text-left rounded-lg px-3 py-2 border ${
                    many && selected
                      ? 'border-xtreme-green bg-xtreme-green/10'
                      : 'theme-soft border-white/10'
                  } ${many && !duplicateResult ? '' : 'cursor-default'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold">{formatDateDisplay(p.paymentDate)}</span>
                    {many && (
                      <Icon
                        name={selected ? 'radio_button_checked' : 'radio_button_unchecked'}
                        className={`text-[18px] ${selected ? 'text-xtreme-green' : 'theme-text-muted'}`}
                      />
                    )}
                  </div>
                  <p className="text-xs theme-text-secondary mt-0.5">
                    {p.bankName} · {formatAmount(p.amount)}
                    {p.currency?.iso4217 ? ` ${p.currency.iso4217}` : ''}
                  </p>
                  <p className="text-[10px] theme-text-muted mt-0.5">
                    Registrado el {formatDateDisplay(p.createdAt)}
                  </p>
                </button>
              )
            })}
          </div>

          {duplicateError && (
            <p className="text-xs text-red-300 bg-red-500/10 border border-red-400/30 rounded-lg px-3 py-2">
              {duplicateError}
            </p>
          )}
          {duplicateResult && (
            <p className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-400/30 rounded-lg px-3 py-2">
              {duplicateResult}
            </p>
          )}

          <div className="flex gap-2 pt-1">
            <button
              onClick={dismissDuplicatePrompt}
              disabled={resolvingDuplicates}
              className="flex-1 theme-soft border border-white/10 rounded-xl py-2.5 text-sm font-bold disabled:opacity-60"
            >
              {duplicateResult || !many ? 'Cerrar' : 'Cancelar'}
            </button>
            {many && !duplicateResult && (
              <button
                onClick={() => void confirmResolveDuplicates()}
                disabled={resolvingDuplicates || !keepPaymentId}
                className="flex-1 btn-base btn-primary rounded-xl py-2.5 text-sm font-bold disabled:opacity-60"
              >
                {resolvingDuplicates ? 'Resolviendo...' : 'Conservar este'}
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  const renderPendingPrompt = (prompt: NonNullable<typeof pendingPrompt>) => (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 px-4">
      <div className="w-full max-w-sm rounded-2xl theme-surface border border-white/10 p-5 space-y-4">
        <h3 className="text-base font-bold">Solicitud de pago pendiente</h3>
        <p className="text-sm theme-text-secondary">
          <span className="font-semibold">{prompt.name}</span> ya tiene una solicitud de pago pendiente. Revisa los datos y apruébala en lugar de registrar un pago nuevo.
        </p>
        <div className="space-y-2">
          <div className="theme-soft rounded-lg px-3 py-2 flex justify-between gap-2">
            <span className="text-xs theme-text-muted">Fecha de pago</span>
            <span className="text-sm font-semibold">{formatDateDisplay(prompt.request.paymentDate)}</span>
          </div>
          <div className="theme-soft rounded-lg px-3 py-2 flex justify-between gap-2">
            <span className="text-xs theme-text-muted">Referencia</span>
            <span className="text-sm font-semibold">{prompt.request.referenceNo}</span>
          </div>
          <div className="theme-soft rounded-lg px-3 py-2 flex justify-between gap-2">
            <span className="text-xs theme-text-muted">Banco</span>
            <span className="text-sm font-semibold">{prompt.request.bankName}</span>
          </div>
          <div className="theme-soft rounded-lg px-3 py-2 flex justify-between gap-2">
            <span className="text-xs theme-text-muted">Monto</span>
            <span className="text-sm font-semibold">
              {formatAmount(prompt.request.amount)}
              {prompt.request.currency?.iso4217 ? ` ${prompt.request.currency.iso4217}` : ''}
            </span>
          </div>
        </div>
        <div className="flex gap-2 pt-1">
          <button
            onClick={() => setPendingPrompt(null)}
            disabled={approvingPending}
            className="flex-1 theme-soft border border-white/10 rounded-xl py-2.5 text-sm font-bold disabled:opacity-60"
          >
            Cerrar
          </button>
          <button
            onClick={() => void approvePendingRequest()}
            disabled={approvingPending}
            className="flex-1 btn-base btn-primary rounded-xl py-2.5 text-sm font-bold disabled:opacity-60"
          >
            {approvingPending ? 'Aprobando...' : 'Aprobar este pago'}
          </button>
        </div>
      </div>
    </div>
  )

  return (
    <div className="space-y-4">
      {message && <p className="text-sm text-xtreme-green font-semibold">{message}</p>}
      {error && <p className="text-sm text-red-300 font-semibold">{error}</p>}

      {mode === 'admin' && renderUserSearchField()}

      <div>
        <p className="text-xs theme-text-muted font-semibold uppercase tracking-wider mb-2">Moneda</p>
        <div className="flex flex-wrap gap-2">
          {currencies.filter((c) => c.active).map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => handleCurrencyChange(c.id)}
              className={`px-4 py-2 rounded-full text-sm font-bold border transition-colors ${currencyId === c.id ? 'bg-xtreme-green text-black border-transparent' : 'theme-soft border-white/10 theme-text-secondary'}`}
            >
              {c.iso4217}
            </button>
          ))}
        </div>
        {fieldErrors.currencyId && <p className="text-xs text-red-400 mt-1">{fieldErrors.currencyId}</p>}
      </div>

      {/* ORDEN: moneda -> tipo de pago -> cuenta -> monto. El tipo va antes que la cuenta
          porque es el que decide qué cuentas se ofrecen. */}
      <div>
        <p className="text-xs theme-text-muted font-semibold uppercase tracking-wider mb-2">Tipo de pago</p>
        <div className="flex flex-wrap gap-2">
          {availablePaymentTypes.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setPaymentTypeId(t.id)
                // Si el tipo se cobra por Caja, el selector de cuentas desaparece: hay que
                // soltar la cuenta que se hubiera elegido antes para que no viaje en el
                // payload de un pago en efectivo.
                // Cambiar de tipo cambia las cuentas ofrecidas, así que la elegida antes deja
                // de ser válida. En efectivo además no se muestra ninguna.
                setBankAccountId('')
                setPayerBank('')
                setFieldErrors((prev) => ({ ...prev, paymentTypeId: undefined, bankAccountId: undefined }))
              }}
              className={`px-4 py-2 rounded-full text-sm font-bold border transition-colors ${paymentTypeId === t.id ? 'bg-xtreme-green text-black border-transparent' : 'theme-soft border-white/10 theme-text-secondary'}`}
            >
              {t.name}
            </button>
          ))}
        </div>
        {fieldErrors.paymentTypeId && <p className="text-xs text-red-400 mt-1">{fieldErrors.paymentTypeId}</p>}
      </div>

      {/* La cuenta solo aparece con moneda Y tipo ya elegidos. En efectivo no se muestra
          ninguna: la resuelve el backend contra la cuenta interna de Caja. */}
      {currencyId && paymentTypeId && !isCashPaymentType && renderBankAccountPicker()}

      {/* El monto va después de la cuenta: es lo que el comprador debe pagar a ESA cuenta.
          Condicionado a la moneda porque su estado vacío dice "Selecciona una moneda", y ahí
          abajo ese aviso ya no orienta a nadie: el selector de moneda está arriba del todo. */}
      {currencyId && renderAmountPreview()}

      {showPayerBank && (
        <div>
          <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Banco emisor</label>
          <select
            value={payerBank}
            onChange={(e) => {
              setPayerBank(e.target.value)
              setFieldErrors((prev) => ({ ...prev, payerBank: undefined }))
            }}
            className="mt-1 block w-full theme-surface border rounded-xl px-4 py-3 text-sm outline-none"
          >
            <option value="">Selecciona el banco emisor</option>
            {banks.filter((b) => b.active).map((b) => (
              <option key={b.id} value={b.bankName}>{b.bankName} ({b.bankCode})</option>
            ))}
          </select>
          {fieldErrors.payerBank && <p className="text-xs text-red-400 mt-1">{fieldErrors.payerBank}</p>}
        </div>
      )}

      <div>
        <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Referencia</label>
        <div className="relative mt-1">
          <Icon name="tag" className="absolute left-3 top-1/2 -translate-y-1/2 text-lg theme-text-secondary pointer-events-none" />
          <input
            type="text"
            value={referenceNo}
            onChange={(e) => {
              setReferenceNo(e.target.value)
              setFieldErrors((prev) => ({ ...prev, referenceNo: undefined }))
            }}
            placeholder="Número de referencia"
            className="w-full theme-surface border rounded-xl pl-10 pr-4 py-3 text-sm outline-none"
          />
        </div>
        {fieldErrors.referenceNo && <p className="text-xs text-red-400 mt-1">{fieldErrors.referenceNo}</p>}
      </div>

      <div>
        <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Fecha del pago</label>
        <div className="mt-1">
          <WheelDatePicker
            value={parseDateInputValue(paymentDate)}
            onChange={(date) => {
              setPaymentDate(formatDateInputValue(date))
              setFieldErrors((prev) => ({ ...prev, paymentDate: undefined }))
            }}
            minDate={parseDateInputValue(minPaymentDateIso())}
            maxDate={parseDateInputValue(todayIso())}
            placeholder="Fecha del pago"
            className="theme-surface border rounded-xl px-4 py-3 text-sm"
          />
        </div>
        {fieldErrors.paymentDate && <p className="text-xs text-red-400 mt-1">{fieldErrors.paymentDate}</p>}
      </div>

      <button
        onClick={() => void handleSubmit()}
        // Sin tasa vigente el preview falla y no hay monto que reportar, así que el usuario no
        // puede enviar. En modo admin NO se bloquea: ese flujo asienta un pago que ya ocurrió,
        // con el monto real del comprobante (el backend también solo advierte ahí).
        disabled={submitting || !canSubmitSelfPayment || isSelectedUserSolvent || previewMissingRate || (mode === 'self' && !!previewError)}
        className="w-full btn-base btn-primary py-3 rounded-xl disabled:opacity-60"
      >
        {submitting ? (mode === 'self' ? 'Enviando...' : 'Registrando...') : (mode === 'self' ? 'Enviar pago' : 'Registrar pago')}
      </button>
      {previewMissingRate && (
        <p className="text-[11px] text-amber-300 -mt-2">
          <Icon name="warning" className="text-xs align-middle mr-1" />
          No hay tasa de cambio vigente del día para esta moneda. Carguen la tasa antes de registrar el pago.
        </p>
      )}
      <p className="text-[11px] theme-text-muted -mt-2">
        <Icon name="info" className="text-xs align-middle mr-1" />
        {submitHintText(mode, canSubmitSelfPayment, isSelectedUserSolvent)}
      </p>

      {detailAccount && renderAccountDetailSheet(detailAccount)}

      {dueDatePrompt && renderDueDatePrompt(dueDatePrompt)}

      {duplicatePrompt && renderDuplicatePrompt(duplicatePrompt)}

      {pendingPrompt && renderPendingPrompt(pendingPrompt)}
    </div>
  )
}
