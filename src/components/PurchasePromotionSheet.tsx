import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLibraryStore, type TrackPromotionItem } from '../stores/libraryStore'
import { formatAmount, formatDateDisplay } from '../utils/promotionHelpers'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type Step = 'summary' | 'payment'

type FieldErrors = {
  account?: string
  payerBank?: string
  referenceNo?: string
  amount?: string
  paymentDate?: string
}

type Props = {
  promotion: TrackPromotionItem
  hasMiniPlayer?: boolean
  onClose: () => void
  onPurchased: () => void
  onToast?: (msg: string) => void
}

export default function PurchasePromotionSheet({
  promotion,
  hasMiniPlayer = false,
  onClose,
  onPurchased,
  onToast,
}: Props) {
  const bankAccounts = useLibraryStore((s) => s.bankAccounts)
  const fetchBankAccounts = useLibraryStore((s) => s.fetchBankAccounts)
  const banks = useLibraryStore((s) => s.banks)
  const fetchBanks = useLibraryStore((s) => s.fetchBanks)
  const buyPromotionTrack = useLibraryStore((s) => s.buyPromotionTrack)

  const [step, setStep] = useState<Step>('summary')
  const [loadingAccounts, setLoadingAccounts] = useState(false)
  const [selectedAccountId, setSelectedAccountId] = useState('')
  const [expandedAccountId, setExpandedAccountId] = useState('')
  const [isForeignScope, setIsForeignScope] = useState(false)
  const [payerBank, setPayerBank] = useState('')
  const [referenceNo, setReferenceNo] = useState('')
  const [amount, setAmount] = useState('')
  const [paymentDate, setPaymentDate] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [copiedField, setCopiedField] = useState('')

  const allowedCurrencyIds = promotion.currencies.map((c) => c.currency.id)

  // La tasa a usar depende de la moneda de la cuenta elegida — se resuelve en
  // vivo (activeBillingRate ya viene calculado por el backend al leer la
  // promoción), no hay una única tasa "congelada" para toda la promoción.
  const getAverageForCurrency = (currencyId?: string | null) => {
    if (!currencyId) return null
    const entry = promotion.currencies.find((c) => c.currency.id === currencyId)
    return entry?.activeBillingRate?.average || null
  }

  const goToPayment = async () => {
    setStep('payment')
    setLoadingAccounts(true)
    try {
      await Promise.all([fetchBankAccounts({ classification: 'PROMOTION' }), fetchBanks()])
    } finally {
      setLoadingAccounts(false)
    }
  }

  // Cuentas extranjeras se cobran tal cual en su moneda (sin conversión a
  // Bs vía la tasa local): el monto sugerido es el precio base de la
  // promoción (ya en la moneda de esa cuenta), editable si hace falta ajustarlo.
  const applyAmountForAccount = (account: { isForeign: boolean; currency?: { id: string } | null } | null | undefined) => {
    if (!account) return
    if (account.isForeign) {
      setAmount(promotion.priceNow.toFixed(2))
      return
    }
    const average = getAverageForCurrency(account.currency?.id)
    if (average != null) setAmount((promotion.priceNow * average).toFixed(2))
  }

  useEffect(() => {
    const scopedAccounts = bankAccounts.filter(
      (a) => a.active && a.isForeign === isForeignScope && (!a.currency || allowedCurrencyIds.includes(a.currency.id))
    )
    // Preseleccionar la primera cuenta disponible (no solo cuando hay una
    // única) para que el monto a pagar quede reflejado apenas se entra a la
    // pantalla de pago, sin obligar a tocar la cuenta primero.
    if (scopedAccounts.length > 0) {
      setSelectedAccountId(scopedAccounts[0].id)
      setExpandedAccountId(scopedAccounts[0].id)
      applyAmountForAccount(scopedAccounts[0])
    } else {
      setSelectedAccountId('')
      setExpandedAccountId('')
      setAmount('')
    }
  }, [bankAccounts, isForeignScope])

  const handleScopeChange = (foreign: boolean) => {
    setIsForeignScope(foreign)
    setSelectedAccountId('')
    setExpandedAccountId('')
    setPayerBank('')
    setFieldErrors((prev) => ({ ...prev, account: undefined, payerBank: undefined }))
  }

  const selectedAccount = bankAccounts.find((a) => a.id === selectedAccountId) || null
  const showPayerBank = !isForeignScope && !!selectedAccount && !selectedAccount.isDigital && selectedAccount.accountType !== 'Digital'

  const copyField = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedField(label)
      window.setTimeout(() => setCopiedField(''), 1500)
    } catch {
      onToast?.('No se pudo copiar')
    }
  }

  const handleConfirm = async () => {
    setError('')
    const amountNum = Number(amount)
    const errors: FieldErrors = {}
    if (!selectedAccountId) errors.account = 'Selecciona la cuenta a la que pagaste'
    if (showPayerBank && !payerBank.trim()) errors.payerBank = 'Indica el banco emisor del pago'
    if (!referenceNo.trim()) errors.referenceNo = 'Indica el número de referencia'
    if (!amountNum || amountNum <= 0) errors.amount = 'Indica el monto pagado'
    if (!paymentDate) errors.paymentDate = 'Indica la fecha del pago'
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return
    setSubmitting(true)
    try {
      await buyPromotionTrack(promotion.id, {
        bankAccountId: selectedAccountId,
        payerBank: showPayerBank ? payerBank.trim() : '',
        referenceNo: referenceNo.trim(),
        amount: amountNum,
        paymentDate,
      })
      onPurchased()
      onClose()
    } catch (e: any) {
      setError(e?.message || 'No se pudo registrar la compra')
    } finally {
      setSubmitting(false)
    }
  }

  const activeAccounts = bankAccounts.filter(
    (a) => a.active && a.isForeign === isForeignScope && (!a.currency || allowedCurrencyIds.includes(a.currency.id))
  )

  return createPortal(
    <div
      className="fixed inset-x-0 top-[56px] z-[55] theme-app-bg overflow-y-auto no-scrollbar overscroll-contain"
      style={{
        bottom: hasMiniPlayer
          ? 'calc(max(env(safe-area-inset-bottom),110px) + 34px)'
          : 'calc(max(env(safe-area-inset-bottom),60px) + 14px)',
      }}
    >
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
        <button
          onClick={() => (step === 'payment' ? setStep('summary') : onClose())}
          className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0"
          aria-label="Volver"
        >
          <Icon name="arrow_back" />
        </button>
        <h1 className="text-lg font-bold truncate flex-1">
          {step === 'summary' ? 'Comprar promoción' : 'Datos de pago'}
        </h1>
      </div>

      <div className="px-4 pt-4">
        {step === 'summary' ? (
          <>
            <div className="flex gap-3 items-center mb-4">
              {promotion.coverUrl && (
                <img src={promotion.coverUrl} alt={promotion.title} className="w-14 h-14 rounded-lg object-cover shrink-0" />
              )}
              <div className="min-w-0">
                <p className="font-bold truncate">{promotion.title}</p>
                <p className="text-sm theme-text-secondary">Precio: ${formatAmount(promotion.priceNow)}</p>
              </div>
            </div>

            {promotion.currencies.length > 0 ? (
              <div className="rounded-xl theme-soft border border-white/10 p-3 mb-4 space-y-2">
                <p className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Monedas aceptadas</p>
                {promotion.currencies.map((c) => {
                  const rateAverage = c.activeBillingRate?.average || null
                  const convertedAmount = rateAverage ? promotion.priceNow * rateAverage : null
                  return (
                    <div key={c.currency.id} className="flex items-center justify-between gap-2 text-sm">
                      <span className="theme-text-secondary">{c.currency.iso4217}</span>
                      {rateAverage ? (
                        <span className="font-bold">{formatAmount(convertedAmount)}</span>
                      ) : (
                        <span className="text-amber-300 text-xs">Sin tasa activa</span>
                      )}
                    </div>
                  )
                })}
                <p className="text-xs theme-text-secondary mt-1">
                  Fecha de lanzamiento: {formatDateDisplay(promotion.releaseDate)}
                </p>
              </div>
            ) : (
              <p className="text-sm text-amber-300 mb-4">
                Esta promoción no tiene monedas configuradas. No es posible continuar con la compra por ahora.
              </p>
            )}

            <div
              className="sticky bottom-0 mt-3 pt-3 pb-4 bg-[color:var(--bg-elevated)]/88 backdrop-blur-sm rounded-xl"
            >
              <button
                type="button"
                onClick={() => void goToPayment()}
                disabled={promotion.currencies.length === 0}
                className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-60"
              >
                Continuar
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="text-xs text-gray-400 mb-3">
              Realiza el pago a una de estas cuentas y luego completa los datos abajo.
            </p>

            <p className="text-xs text-gray-400 font-semibold uppercase tracking-wider mb-1.5">
              ¿Pagaste a un banco nacional o extranjero?
            </p>
            <div className="flex items-center gap-4 mb-4">
              <label className="flex items-center gap-1.5 text-sm">
                <input
                  type="radio"
                  name="purchaseScope"
                  checked={!isForeignScope}
                  onChange={() => handleScopeChange(false)}
                />
                Nacional
              </label>
              <label className="flex items-center gap-1.5 text-sm">
                <input
                  type="radio"
                  name="purchaseScope"
                  checked={isForeignScope}
                  onChange={() => handleScopeChange(true)}
                />
                Extranjero
              </label>
            </div>

            {loadingAccounts && <p className="text-sm theme-text-secondary mb-3">Cargando cuentas...</p>}
            {!loadingAccounts && activeAccounts.length === 0 && (
              <p className="text-sm text-amber-300 mb-3">No hay cuentas bancarias disponibles por ahora.</p>
            )}

            <div className="space-y-2 mb-4">
              {activeAccounts.map((account) => {
                const fields: { label: string; value: string }[] = account.isDigital
                  ? [
                      { label: 'Email', value: account.email || '' },
                      { label: 'Tipo de cuenta', value: account.accountType },
                      { label: 'Razón social', value: account.companyName },
                      { label: 'Documento', value: account.accountDocument },
                      { label: 'Teléfono', value: account.phone },
                    ]
                  : [
                      { label: 'Banco', value: account.bank?.bankName || '' },
                      { label: 'Tipo de cuenta', value: account.accountType },
                      { label: 'Número de cuenta', value: account.accountNumber },
                      { label: 'Razón social', value: account.companyName },
                      { label: 'Documento', value: account.accountDocument },
                      { label: 'Teléfono', value: account.phone },
                    ]
                const selected = selectedAccountId === account.id
                const expanded = expandedAccountId === account.id
                return (
                  <div
                    key={account.id}
                    className={`rounded-xl border transition-colors ${
                      selected ? 'border-xtreme-green/60 bg-xtreme-green/5' : 'theme-soft border-white/10'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedAccountId(account.id)
                        setExpandedAccountId(expanded ? '' : account.id)
                        setPayerBank('')
                        applyAmountForAccount(account)
                        setFieldErrors((prev) => ({ ...prev, account: undefined }))
                      }}
                      className="w-full flex items-center justify-between gap-2 p-3 text-left"
                    >
                      <span className="text-sm font-semibold truncate">
                        {account.isDigital ? (account.providerName || 'Cuenta digital') : (account.bank?.bankName || 'Banco')}
                      </span>
                      <Icon name={expanded ? 'expand_less' : 'expand_more'} className="text-[18px] text-gray-400 shrink-0" />
                    </button>
                    {expanded && (
                      <div className="px-3 pb-3 space-y-0.5">
                        {fields.map((field) => (
                          <div key={field.label} className="flex items-center justify-between gap-2 py-0.5">
                            <p className="text-xs text-gray-400">
                              {field.label}: <span className="text-white font-semibold">{field.value}</span>
                            </p>
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); void copyField(`${account.id}-${field.label}`, field.value) }}
                              className="shrink-0 w-6 h-6 rounded-full flex items-center justify-center text-gray-400 hover:text-white"
                            >
                              <Icon name={copiedField === `${account.id}-${field.label}` ? 'check' : 'content_copy'} className="text-[14px]" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            {fieldErrors.account && <p className="text-xs text-red-400 -mt-3 mb-4">{fieldErrors.account}</p>}

            <div className="space-y-3">
              {showPayerBank && (
                <div>
                  <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Banco emisor</label>
                  <select
                    value={payerBank}
                    onChange={(e) => {
                      setPayerBank(e.target.value)
                      setFieldErrors((prev) => ({ ...prev, payerBank: undefined }))
                    }}
                    className="w-full mt-1 bg-[#1c1f26] rounded-lg px-4 py-3 text-sm outline-none"
                  >
                    <option value="">Selecciona el banco desde el que pagaste</option>
                    {banks.filter((b) => b.active).map((b) => (
                      <option key={b.id} value={b.bankName}>{b.bankName}</option>
                    ))}
                  </select>
                  {fieldErrors.payerBank && <p className="text-xs text-red-400 mt-1">{fieldErrors.payerBank}</p>}
                </div>
              )}
              <div>
                <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Número de referencia</label>
                <input
                  type="text"
                  value={referenceNo}
                  onChange={(e) => {
                    setReferenceNo(e.target.value)
                    setFieldErrors((prev) => ({ ...prev, referenceNo: undefined }))
                  }}
                  placeholder="Referencia del pago"
                  className="w-full mt-1 bg-[#1c1f26] rounded-lg px-4 py-3 text-sm outline-none"
                />
                {fieldErrors.referenceNo && <p className="text-xs text-red-400 mt-1">{fieldErrors.referenceNo}</p>}
              </div>
              <div>
                <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">
                  Monto total{selectedAccount?.currency ? ` (${selectedAccount.currency.iso4217})` : ''}
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value)
                    setFieldErrors((prev) => ({ ...prev, amount: undefined }))
                  }}
                  placeholder="0.00"
                  className="w-full mt-1 bg-[#1c1f26] rounded-lg px-4 py-3 text-sm outline-none"
                />
                {fieldErrors.amount && <p className="text-xs text-red-400 mt-1">{fieldErrors.amount}</p>}
              </div>
              <div>
                <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Fecha del pago</label>
                <input
                  type="date"
                  value={paymentDate}
                  onChange={(e) => {
                    setPaymentDate(e.target.value)
                    setFieldErrors((prev) => ({ ...prev, paymentDate: undefined }))
                  }}
                  max={new Date().toISOString().slice(0, 10)}
                  className="w-full mt-1 bg-[#1c1f26] rounded-lg px-4 py-3 text-sm outline-none"
                />
                {fieldErrors.paymentDate && <p className="text-xs text-red-400 mt-1">{fieldErrors.paymentDate}</p>}
              </div>
            </div>

            {error && <p className="text-xs text-red-400 mt-3">{error}</p>}
            <div
              className="sticky bottom-0 mt-3 pt-3 pb-4 bg-[color:var(--bg-elevated)]/88 backdrop-blur-sm rounded-xl"
            >
              <button
                type="button"
                onClick={() => void handleConfirm()}
                disabled={submitting}
                className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-60"
              >
                {submitting ? 'Confirmando...' : 'Confirmar compra'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  )
}
