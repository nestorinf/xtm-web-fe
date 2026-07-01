import { useEffect, useRef, useState } from 'react'
import { useLibraryStore, type TrackPromotionItem } from '../stores/libraryStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type Step = 'summary' | 'payment'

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
  const [copiedField, setCopiedField] = useState('')
  const startYRef = useRef(0)

  const average = promotion.billingRate?.average || null
  const convertedAmount = average ? promotion.priceNow * average : null

  const goToPayment = async () => {
    setStep('payment')
    setLoadingAccounts(true)
    try {
      await Promise.all([fetchBankAccounts(), fetchBanks()])
    } finally {
      setLoadingAccounts(false)
    }
  }

  // Cuentas extranjeras se cobran tal cual en su moneda (sin conversión a
  // Bs vía la tasa local), así que el monto sugerido arranca en 0 y lo
  // completa el instructor manualmente.
  const applyAmountForAccount = (account: { isForeign: boolean } | null | undefined) => {
    if (!account) return
    if (account.isForeign) {
      setAmount('0')
    } else if (convertedAmount != null) {
      setAmount(convertedAmount.toFixed(2))
    }
  }

  useEffect(() => {
    const scopedAccounts = bankAccounts.filter((a) => a.active && a.isForeign === isForeignScope)
    if (scopedAccounts.length === 1) {
      setSelectedAccountId(scopedAccounts[0].id)
      setExpandedAccountId(scopedAccounts[0].id)
      applyAmountForAccount(scopedAccounts[0])
    }
  }, [bankAccounts, isForeignScope])

  const handleScopeChange = (foreign: boolean) => {
    setIsForeignScope(foreign)
    setSelectedAccountId('')
    setExpandedAccountId('')
    setPayerBank('')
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
    if (!selectedAccountId) return setError('Selecciona la cuenta a la que pagaste')
    if (showPayerBank && !payerBank.trim()) return setError('Indica el banco emisor del pago')
    if (!referenceNo.trim()) return setError('Indica el número de referencia')
    const amountNum = Number(amount)
    if (!amountNum || amountNum <= 0) return setError('Indica el monto pagado')
    if (!paymentDate) return setError('Indica la fecha del pago')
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

  const activeAccounts = bankAccounts.filter((a) => a.active && a.isForeign === isForeignScope)

  return (
    <div
      className="fixed inset-0 z-[280] flex flex-col justify-end"
      onTouchStart={(event) => {
        const touch = event.touches[0]
        if (touch) startYRef.current = touch.clientY
      }}
      onTouchEnd={(event) => {
        const touch = event.changedTouches[0]
        if (touch && startYRef.current && touch.clientY - startYRef.current > 90) onClose()
        startYRef.current = 0
      }}
    >
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div
        className="relative liquid-glass-strong rounded-t-2xl p-5 max-h-[calc(100dvh-110px)] overflow-y-auto no-scrollbar overscroll-contain"
        style={{
          marginBottom: 'max(env(safe-area-inset-bottom), 0px)',
          paddingBottom: hasMiniPlayer
            ? 'calc(max(env(safe-area-inset-bottom),10px) + 130px)'
            : 'calc(max(env(safe-area-inset-bottom),10px) + 65px)',
        }}
      >
        <div className="w-12 h-1 rounded-full bg-white/20 mx-auto mb-3" />

        {step === 'summary' ? (
          <>
            <h3 className="font-bold text-lg mb-3">Comprar promoción</h3>
            <div className="flex gap-3 items-center mb-4">
              {promotion.coverUrl && (
                <img src={promotion.coverUrl} alt={promotion.title} className="w-14 h-14 rounded-lg object-cover shrink-0" />
              )}
              <div className="min-w-0">
                <p className="font-bold truncate">{promotion.title}</p>
                <p className="text-sm theme-text-secondary">Precio: ${promotion.priceNow.toFixed(2)}</p>
              </div>
            </div>

            {average ? (
              <div className="rounded-xl theme-soft border border-white/10 p-3 mb-4">
                <p className="text-sm">
                  Monto a pagar en Bs: <span className="font-bold">{convertedAmount?.toFixed(2)}</span>
                </p>
                <p className="text-xs theme-text-secondary mt-1">
                  Tasa: {average} ({promotion.billingRate?.currency?.currency}) ·{' '}
                  {promotion.billingRate?.dateRate ? new Date(promotion.billingRate.dateRate).toLocaleDateString() : ''}
                </p>
                <p className="text-xs theme-text-secondary mt-1">
                  Fecha de lanzamiento: {new Date(promotion.releaseDate).toLocaleDateString()}
                </p>
              </div>
            ) : (
              <p className="text-sm text-amber-300 mb-4">
                Esta promoción no tiene una tasa de cambio asociada. No es posible continuar con la compra por ahora.
              </p>
            )}

            <div
              className="sticky mt-3 pt-3 bg-[color:var(--bg-elevated)]/88 backdrop-blur-sm rounded-xl"
              style={{ bottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),0px) + 10px)' : '0px' }}
            >
              <button
                type="button"
                onClick={() => void goToPayment()}
                disabled={!average}
                className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-60"
              >
                Continuar
              </button>
            </div>
          </>
        ) : (
          <>
            <button type="button" onClick={() => setStep('summary')} className="flex items-center gap-1 text-xs text-gray-400 mb-3">
              <Icon name="arrow_back" className="text-[16px]" />
              Volver
            </button>
            <h3 className="font-bold text-lg mb-1">Datos de pago</h3>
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

            <div className="space-y-3">
              {showPayerBank && (
                <div>
                  <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Banco emisor</label>
                  <select
                    value={payerBank}
                    onChange={(e) => setPayerBank(e.target.value)}
                    className="w-full mt-1 bg-[#1c1f26] rounded-lg px-4 py-3 text-sm outline-none"
                  >
                    <option value="">Selecciona el banco desde el que pagaste</option>
                    {banks.filter((b) => b.active).map((b) => (
                      <option key={b.id} value={b.bankName}>{b.bankName}</option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Número de referencia</label>
                <input
                  type="text"
                  value={referenceNo}
                  onChange={(e) => setReferenceNo(e.target.value)}
                  placeholder="Referencia del pago"
                  className="w-full mt-1 bg-[#1c1f26] rounded-lg px-4 py-3 text-sm outline-none"
                />
              </div>
              <div>
                <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">
                  Monto total{selectedAccount?.currency ? ` (${selectedAccount.currency.iso4217})` : ''}
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  className="w-full mt-1 bg-[#1c1f26] rounded-lg px-4 py-3 text-sm outline-none"
                />
              </div>
              <div>
                <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Fecha del pago</label>
                <input
                  type="date"
                  value={paymentDate}
                  onChange={(e) => setPaymentDate(e.target.value)}
                  max={new Date().toISOString().slice(0, 10)}
                  className="w-full mt-1 bg-[#1c1f26] rounded-lg px-4 py-3 text-sm outline-none"
                />
              </div>
            </div>

            {error && <p className="text-xs text-red-400 mt-3">{error}</p>}
            <div
              className="sticky mt-3 pt-3 bg-[color:var(--bg-elevated)]/88 backdrop-blur-sm rounded-xl"
              style={{ bottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),0px) + 10px)' : '0px' }}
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
    </div>
  )
}
