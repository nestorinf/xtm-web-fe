import { useEffect, useRef, useState } from 'react'
import { useLibraryStore, type BankAccountItem } from '../stores/libraryStore'
import { formatAmount } from '../utils/promotionHelpers'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

export type MembershipUserOption = {
  id: string
  name: string
  lastName: string
  email: string
  cedula?: string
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
  d.setDate(d.getDate() - 3)
  return d.toISOString().slice(0, 10)
}

const maskAccountNumber = (value: string) => {
  const digits = String(value || '').replace(/\D/g, '')
  if (digits.length <= 4) return digits
  return `**** ${digits.slice(-4)}`
}

const accountLabel = (a: BankAccountItem) => a.isDigital ? (a.providerName || 'Cuenta digital') : (a.bank?.bankName || 'Banco')
const accountSubLabel = (a: BankAccountItem) => a.isDigital ? (a.email || a.companyName) : `${a.companyName} · ${maskAccountNumber(a.accountNumber)}`

type Props =
  | { mode: 'self'; onSubmitted?: () => void }
  | { mode: 'admin'; users: MembershipUserOption[]; initialUserId?: string; onSubmitted?: () => void }

export default function MembershipPaymentForm(props: Props) {
  const { mode, onSubmitted } = props
  const users = mode === 'admin' ? props.users : []
  const initialUserId = mode === 'admin' ? props.initialUserId : undefined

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
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})

  useEffect(() => {
    if (initialUserId) setUserId(initialUserId)
  }, [initialUserId])

  useEffect(() => {
    setLoading(true)
    Promise.all([fetchCurrencies(), fetchMembershipPaymentTypes(), fetchBanks()]).finally(() => setLoading(false))
  }, [fetchCurrencies, fetchMembershipPaymentTypes, fetchBanks])

  useEffect(() => {
    if (!currencyId) {
      setPreview(null)
      return
    }
    setPreviewLoading(true)
    setPreviewError('')
    previewMembershipAmount(currencyId)
      .then((res) => setPreview(res))
      .catch((e: any) => {
        setPreview(null)
        setPreviewError(e?.message || 'No se pudo calcular el monto')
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
  const showPayerBank = !!selectedAccount && !selectedAccount.isDigital && selectedAccount.accountType !== 'Digital' && !selectedAccount.isForeign

  const availablePaymentTypes = (selectedAccount
    ? membershipPaymentTypes.filter((t) => t.active && selectedAccount.paymentTypes.some((pt) => pt.id === t.id))
    : membershipPaymentTypes.filter((t) => t.active)
  )

  const selectedUser = mode === 'admin' ? users.find((u) => u.id === userId) || null : null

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

  const handleAccountSelect = (account: BankAccountItem) => {
    setBankAccountId(account.id)
    setPayerBank('')
    setFieldErrors((prev) => ({ ...prev, bankAccountId: undefined }))
    if (paymentTypeId && !account.paymentTypes.some((pt) => pt.id === paymentTypeId)) {
      setPaymentTypeId('')
    }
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

  const handleSubmit = async () => {
    setError('')
    setMessage('')
    const errors: FieldErrors = {}
    if (mode === 'admin' && !userId) errors.userId = 'Selecciona el usuario'
    if (!currencyId) errors.currencyId = 'Selecciona la moneda'
    if (!bankAccountId) errors.bankAccountId = 'Selecciona la cuenta a la que pagaste'
    if (!paymentTypeId) errors.paymentTypeId = 'Selecciona el tipo de pago'
    if (showPayerBank && !payerBank.trim()) errors.payerBank = 'Selecciona el banco emisor del pago'
    if (!referenceNo.trim()) errors.referenceNo = 'Indica el número de referencia'
    if (!paymentDate) errors.paymentDate = 'Indica la fecha del pago'
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return

    setSubmitting(true)
    try {
      if (mode === 'self') {
        await submitMembershipPayment({
          paymentDate,
          referenceNo: referenceNo.trim(),
          currencyId,
          bankAccountId,
          paymentTypeId,
          payerBank: showPayerBank ? payerBank.trim() : undefined,
        })
        setMessage('Pago enviado para validación')
      } else {
        const bankName = selectedAccount?.isDigital
          ? (selectedAccount.providerName || 'Cuenta digital')
          : (selectedAccount?.bank?.bankName || '')
        await registerMembershipPaymentManual(userId, {
          paymentDate,
          referenceNo: referenceNo.trim(),
          bankName,
          amount: preview?.totalAmount || 0,
          currencyId,
          bankAccountId,
          paymentTypeId,
          payerBank: showPayerBank ? payerBank.trim() : undefined,
        })
        setMessage('Pago registrado')
      }
      resetFields()
      onSubmitted?.()
    } catch (e: any) {
      setError(e?.message || 'No se pudo procesar el pago')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-4">
      {message && <p className="text-sm text-xtreme-green font-semibold">{message}</p>}
      {error && <p className="text-sm text-red-300 font-semibold">{error}</p>}

      {mode === 'admin' && (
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
                    onClick={() => {
                      setUserId(u.id)
                      setUserQuery('')
                      setUserDropdownOpen(false)
                      setFieldErrors((prev) => ({ ...prev, userId: undefined }))
                    }}
                    className={`w-full text-left px-4 py-2.5 text-sm hover:bg-white/5 transition-colors ${u.id === userId ? 'bg-xtreme-green/10' : ''}`}
                  >
                    <p className="font-semibold truncate">{u.name} {u.lastName}</p>
                    <p className="text-xs theme-text-secondary truncate">{u.email}</p>
                  </button>
                ))
              )}
            </div>
          )}
          {fieldErrors.userId && <p className="text-xs text-red-400 mt-1">{fieldErrors.userId}</p>}
        </div>
      )}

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
            {preview.billingRateAverage && (
              <p className="text-xs theme-text-secondary mt-1">Tasa aplicada: {preview.billingRateAverage} - {selectedCurrency.iso4217}</p>
            )}
          </>
        ) : (
          <p className="text-sm theme-text-secondary mt-1">Selecciona una moneda</p>
        )}
      </div>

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

      {currencyId && (
        <div>
          <p className="text-xs theme-text-muted font-semibold uppercase tracking-wider mb-2">Cuenta destino</p>
          {bankAccounts.length === 0 ? (
            <p className="text-xs text-amber-300">No hay cuentas configuradas para esa moneda.</p>
          ) : (
            <div className="space-y-2">
              {bankAccounts.map((a) => {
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
      )}

      <div>
        <p className="text-xs theme-text-muted font-semibold uppercase tracking-wider mb-2">Tipo de pago</p>
        <div className="flex flex-wrap gap-2">
          {availablePaymentTypes.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setPaymentTypeId(t.id)
                setFieldErrors((prev) => ({ ...prev, paymentTypeId: undefined }))
              }}
              className={`px-4 py-2 rounded-full text-sm font-bold border transition-colors ${paymentTypeId === t.id ? 'bg-xtreme-green text-black border-transparent' : 'theme-soft border-white/10 theme-text-secondary'}`}
            >
              {t.name}
            </button>
          ))}
        </div>
        {fieldErrors.paymentTypeId && <p className="text-xs text-red-400 mt-1">{fieldErrors.paymentTypeId}</p>}
      </div>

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
        <div className="relative mt-1">
          <Icon name="calendar_month" className="absolute left-3 top-1/2 -translate-y-1/2 text-lg theme-text-secondary pointer-events-none" />
          <input
            type="date"
            value={paymentDate}
            min={minPaymentDateIso()}
            max={todayIso()}
            onChange={(e) => {
              setPaymentDate(e.target.value)
              setFieldErrors((prev) => ({ ...prev, paymentDate: undefined }))
            }}
            className="w-full theme-surface border rounded-xl pl-10 pr-4 py-3 text-sm outline-none"
          />
        </div>
        {fieldErrors.paymentDate && <p className="text-xs text-red-400 mt-1">{fieldErrors.paymentDate}</p>}
      </div>

      <button
        onClick={() => void handleSubmit()}
        disabled={submitting}
        className="w-full btn-base btn-primary py-3 rounded-xl disabled:opacity-60"
      >
        {submitting ? (mode === 'self' ? 'Enviando...' : 'Registrando...') : (mode === 'self' ? 'Enviar pago' : 'Registrar pago')}
      </button>
      <p className="text-[11px] theme-text-muted -mt-2">
        <Icon name="info" className="text-xs align-middle mr-1" />
        {mode === 'self' ? 'Días de pago permitidos: hoy y hasta 3 días atrás.' : 'Días de pago permitidos: hoy y hasta 3 días atrás. Este registro se aplica de inmediato, sin pasar por validación.'}
      </p>

      {detailAccount && (() => {
        const detailRows = [
          { label: 'Banco', value: accountLabel(detailAccount) },
          { label: 'Tipo', value: detailAccount.accountType },
          ...(!detailAccount.isDigital ? [{ label: 'Número de cuenta', value: detailAccount.accountNumber }] : []),
          ...(detailAccount.isDigital && detailAccount.email ? [{ label: 'Email', value: detailAccount.email }] : []),
          { label: 'Titular', value: detailAccount.companyName },
          ...(detailAccount.accountDocument ? [{ label: 'Documento', value: detailAccount.accountDocument }] : []),
          ...(detailAccount.phone ? [{ label: 'Teléfono', value: detailAccount.phone }] : []),
          ...(detailAccount.currency ? [{ label: 'Moneda', value: detailAccount.currency.iso4217 }] : []),
          { label: 'Ámbito', value: detailAccount.isForeign ? 'Extranjera' : 'Nacional' },
          ...(detailAccount.paymentTypes.length > 0
            ? [{ label: 'Tipos de pago', value: detailAccount.paymentTypes.map((t) => t.name).join(', ') }]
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
      })()}
    </div>
  )
}
