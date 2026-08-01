import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLibraryStore, type BankAccountItem, type BankAccountClassification, formatCurrencySelectorLabel } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'
import { formatTimestampDisplay } from '../utils/promotionHelpers'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type AccountForm = {
  bankId: string
  accountType: string
  accountNumber: string
  companyName: string
  accountDocument: string
  active: boolean
  isDigital: boolean
  email: string
  isForeign: boolean
  providerName: string
  currencyId: string
  classification: BankAccountClassification
  paymentTypeIds: string[]
}

type FieldErrors = {
  companyName?: string
  phone?: string
  accountType?: string
  accountDocument?: string
  providerName?: string
  email?: string
  bankId?: string
  accountNumber?: string
  paymentTypeIds?: string
}

const ACCOUNT_TYPES = ['Corriente', 'Ahorro', 'Digital']
const PHONE_PREFIXES = ['0424', '0412', '0422', '0414', '0416', '0426']
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Valida los campos exclusivos de cuenta NO extranjera-digital.
const validateNonForeignDigitalFields = (form: AccountForm, errors: FieldErrors) => {
  if (!form.accountType.trim()) errors.accountType = 'El tipo de cuenta es requerido'
  if (!form.accountDocument.trim()) errors.accountDocument = 'El número de documento es requerido'
}

// Valida los campos exclusivos de cuenta digital (Binance, Zelle, etc.) vs.
// cuenta bancaria tradicional — son mutuamente excluyentes.
const validatePaymentMethodFields = (form: AccountForm, errors: FieldErrors) => {
  if (form.isDigital) {
    if (!form.providerName.trim()) errors.providerName = 'El nombre de la cuenta (ej. Binance, Zelle) es requerido'
    if (!form.email.trim()) errors.email = 'El email es requerido para una cuenta digital'
    else if (!EMAIL_REGEX.test(form.email.trim())) errors.email = 'El email no tiene un formato válido'
  } else {
    if (!form.bankId) errors.bankId = 'Selecciona un banco'
    if (!form.accountNumber.trim()) errors.accountNumber = 'El número de cuenta es requerido'
  }
}

// Validación pura del formulario de cuenta bancaria. Devuelve el mapa de errores
// (vacío si es válido). Extraída de handleSubmit y dividida por grupo de campos
// para acotar su complejidad; las reglas son idénticas a las originales.
const validateBankAccountForm = (form: AccountForm, phoneNumber: string): FieldErrors => {
  const errors: FieldErrors = {}
  const isForeignDigital = form.isDigital && form.isForeign
  if (!form.companyName.trim()) errors.companyName = 'La razón social es requerida'
  if (phoneNumber.length !== 7) errors.phone = 'El número de teléfono debe tener 7 dígitos'
  if (!isForeignDigital) validateNonForeignDigitalFields(form, errors)
  validatePaymentMethodFields(form, errors)
  if (form.classification === 'MEMBERSHIP' && !form.paymentTypeIds.length) {
    errors.paymentTypeIds = 'Selecciona al menos un tipo de pago'
  }
  return errors
}

const EMPTY_FORM: AccountForm = {
  bankId: '',
  accountType: '',
  accountNumber: '',
  companyName: '',
  accountDocument: '',
  active: true,
  isDigital: false,
  email: '',
  isForeign: false,
  providerName: '',
  currencyId: '',
  classification: 'PROMOTION',
  paymentTypeIds: [],
}

type ClassificationFilter = 'ALL' | BankAccountClassification

export default function BankAccountsAdmin() {
  const navigate = useNavigate()
  const banks = useLibraryStore((s) => s.banks)
  const currencies = useLibraryStore((s) => s.currencies)
  const bankAccounts = useLibraryStore((s) => s.bankAccounts)
  const membershipPaymentTypes = useLibraryStore((s) => s.membershipPaymentTypes)
  const fetchBanks = useLibraryStore((s) => s.fetchBanks)
  const fetchCurrencies = useLibraryStore((s) => s.fetchCurrencies)
  const fetchBankAccounts = useLibraryStore((s) => s.fetchBankAccounts)
  const fetchMembershipPaymentTypes = useLibraryStore((s) => s.fetchMembershipPaymentTypes)
  const createBankAccount = useLibraryStore((s) => s.createBankAccount)
  const updateBankAccount = useLibraryStore((s) => s.updateBankAccount)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canCreate = hasPermission('gen_bank_account_create')
  const canEdit = hasPermission('gen_bank_account_edit')

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<BankAccountItem | null>(null)
  const [form, setForm] = useState<AccountForm>(EMPTY_FORM)
  const [phonePrefix, setPhonePrefix] = useState(PHONE_PREFIXES[0])
  const [phoneNumber, setPhoneNumber] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [toast, setToast] = useState('')
  const [classificationFilter, setClassificationFilter] = useState<ClassificationFilter>('ALL')
  const [paymentTypesOpen, setPaymentTypesOpen] = useState(false)
  const paymentTypesRef = useRef<HTMLDivElement | null>(null)

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  const isForeignDigital = form.isDigital && form.isForeign

  useEffect(() => {
    if (!isForeignDigital || form.currencyId) return
    const usd = currencies.find((c) => c.iso4217 === 'USD')
    if (usd) setForm((prev) => ({ ...prev, currencyId: usd.id }))
  }, [isForeignDigital, form.currencyId, currencies])

  useEffect(() => {
    if (!paymentTypesOpen) return
    const onOutside = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null
      if (target && paymentTypesRef.current?.contains(target)) return
      setPaymentTypesOpen(false)
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('touchstart', onOutside, { passive: true })
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('touchstart', onOutside)
    }
  }, [paymentTypesOpen])

  useEffect(() => {
    void (async () => {
      setLoading(true)
      try {
        await Promise.all([fetchBanks(), fetchCurrencies(), fetchBankAccounts(), fetchMembershipPaymentTypes()])
      } catch (e: any) {
        setError(e?.message || 'No se pudo cargar las cuentas bancarias')
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  // La lista solo muestra cuentas activas — "Eliminar" es un soft-delete
  // (active:false) en el backend, pero desaparece de este listado.
  const visibleBankAccounts = bankAccounts.filter((a) => a.active && (classificationFilter === 'ALL' || a.classification === classificationFilter))

  const resetForm = () => {
    setEditing(null)
    setForm(EMPTY_FORM)
    setPhonePrefix(PHONE_PREFIXES[0])
    setPhoneNumber('')
    setFormError('')
    setFieldErrors({})
    setPaymentTypesOpen(false)
  }

  const togglePaymentType = (id: string) => {
    setForm((prev) => ({
      ...prev,
      paymentTypeIds: prev.paymentTypeIds.includes(id)
        ? prev.paymentTypeIds.filter((x) => x !== id)
        : [...prev.paymentTypeIds, id],
    }))
    setFieldErrors((prev) => ({ ...prev, paymentTypeIds: undefined }))
  }

  const openEdit = (account: BankAccountItem) => {
    if (!canEdit) return
    setEditing(account)
    setForm({
      bankId: account.bankId,
      accountType: account.accountType,
      accountNumber: account.accountNumber,
      companyName: account.companyName,
      accountDocument: account.accountDocument,
      active: account.active,
      isDigital: account.isDigital,
      email: account.email || '',
      isForeign: account.isForeign,
      providerName: account.providerName || '',
      currencyId: account.currencyId || '',
      classification: account.classification,
      paymentTypeIds: account.paymentTypes.map((t) => t.id),
    })
    setPhonePrefix(account.phone?.slice(0, 4) || PHONE_PREFIXES[0])
    setPhoneNumber(account.phone?.slice(4) || '')
    setFormError('')
    setFieldErrors({})
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleSubmit = async () => {
    setFormError('')
    const errors = validateBankAccountForm(form, phoneNumber)
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return
    setSubmitting(true)
    try {
      const payload = {
        bankId: form.isDigital ? '' : form.bankId,
        accountType: isForeignDigital ? 'Digital' : form.accountType.trim(),
        accountNumber: form.isDigital ? '' : form.accountNumber.trim(),
        companyName: form.companyName.trim(),
        accountDocument: isForeignDigital ? '' : form.accountDocument.trim(),
        phone: phonePrefix + phoneNumber,
        active: form.active,
        isDigital: form.isDigital,
        email: form.isDigital ? form.email.trim() : '',
        isForeign: form.isForeign,
        providerName: form.isDigital ? form.providerName.trim() : '',
        currencyId: form.currencyId,
        classification: form.classification,
        paymentTypeIds: form.classification === 'MEMBERSHIP' ? form.paymentTypeIds : [],
      }
      if (editing) {
        await updateBankAccount(editing.id, payload)
        showToast('Cuenta actualizada')
      } else {
        await createBankAccount(payload)
        showToast('Cuenta creada')
      }
      resetForm()
    } catch (e: any) {
      setFormError(e?.message || 'No se pudo guardar la cuenta bancaria')
    } finally {
      setSubmitting(false)
    }
  }

  // "Eliminar" no borra la fila — solo pone active en false, mismo efecto que
  // desmarcar el checkbox "Activa". Se deja como acción explícita porque es
  // el flujo natural para dar de baja una cuenta, y sigue siendo reversible.
  const handleDelete = async () => {
    if (!editing) return
    if (!window.confirm('¿Eliminar esta cuenta bancaria? Dejará de estar disponible para pagos.')) return
    setSubmitting(true)
    try {
      await updateBankAccount(editing.id, { active: false })
      showToast('Cuenta eliminada')
      resetForm()
    } catch (e: any) {
      setFormError(e?.message || 'No se pudo eliminar la cuenta bancaria')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-5 pb-3">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate(-1)}
            className="w-9 h-9 rounded-full theme-surface flex items-center justify-center theme-text-secondary"
          >
            <Icon name="arrow_back" />
          </button>
          <h1 className="text-[22px] font-black leading-none">Cuentas bancarias</h1>
        </div>
      </div>

      <div className="px-4 mt-3 flex gap-2 overflow-x-auto no-scrollbar">
        {([['ALL', 'Todas'], ['PROMOTION', 'Promoción'], ['MEMBERSHIP', 'Membresía']] as [ClassificationFilter, string][]).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setClassificationFilter(key)}
            className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-bold border ${classificationFilter === key ? 'bg-xtreme-green text-black border-transparent' : 'theme-soft border-white/10'}`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="px-4 mt-4 space-y-4">
        {(editing ? canEdit : canCreate) && (
        <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
          <p className="text-sm font-bold">{editing ? 'Editar cuenta' : 'Nueva cuenta'}</p>
          {formError && <p className="text-xs text-red-400">{formError}</p>}

          <div>
            <p className="text-xs text-gray-400 mb-1">Clasificación de la cuenta</p>
            <select
              className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
              value={form.classification}
              onChange={(e) => setForm((prev) => ({ ...prev, classification: e.target.value as BankAccountClassification }))}
            >
              <option value="PROMOTION">Cuenta Promoción</option>
              <option value="MEMBERSHIP">Cuenta Membresía</option>
            </select>
          </div>

          {form.classification === 'MEMBERSHIP' && (
            <div ref={paymentTypesRef} className="relative">
              <p className="text-xs text-gray-400 mb-1">Tipos de pago que acepta</p>
              <button
                type="button"
                onClick={() => setPaymentTypesOpen((v) => !v)}
                className={`w-full theme-soft border rounded-lg px-3 py-2 text-sm text-left flex items-center justify-between gap-2 ${paymentTypesOpen ? 'border-xtreme-green/50' : 'border-white/10'}`}
              >
                {form.paymentTypeIds.length === 0 ? (
                  <span className="text-gray-500">Selecciona los tipos de pago</span>
                ) : (
                  <span className="flex flex-wrap gap-1.5 py-0.5">
                    {membershipPaymentTypes
                      .filter((t) => form.paymentTypeIds.includes(t.id))
                      .map((t) => (
                        <span key={t.id} className="px-2 py-0.5 rounded-full text-xs font-bold bg-xtreme-green/15 border border-xtreme-green/30 text-xtreme-green">
                          {t.name}
                        </span>
                      ))}
                  </span>
                )}
                <Icon name={paymentTypesOpen ? 'expand_less' : 'expand_more'} className="text-lg text-gray-400 shrink-0" />
              </button>

              {paymentTypesOpen && (
                <div className="absolute z-20 mt-1.5 w-full theme-surface border border-white/10 rounded-xl shadow-xl overflow-hidden">
                  {membershipPaymentTypes.filter((t) => t.active).map((t) => {
                    const checked = form.paymentTypeIds.includes(t.id)
                    return (
                      <button
                        type="button"
                        key={t.id}
                        onClick={() => togglePaymentType(t.id)}
                        className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-left hover:bg-white/5 transition-colors"
                      >
                        <span className={`w-[18px] h-[18px] rounded-md border flex items-center justify-center shrink-0 ${checked ? 'bg-xtreme-green border-xtreme-green' : 'border-white/25'}`}>
                          {checked && <Icon name="check" className="text-[13px] text-black" />}
                        </span>
                        {t.name}
                      </button>
                    )
                  })}
                  {membershipPaymentTypes.filter((t) => t.active).length === 0 && (
                    <p className="px-3 py-2.5 text-xs theme-text-secondary">No hay tipos de pago activos.</p>
                  )}
                </div>
              )}
              {fieldErrors.paymentTypeIds && <p className="text-xs text-red-400 mt-1">{fieldErrors.paymentTypeIds}</p>}
            </div>
          )}

          <select
            className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
            value={form.isForeign ? 'foreign' : 'national'}
            onChange={(e) => setForm((prev) => ({ ...prev, isForeign: e.target.value === 'foreign' }))}
          >
            <option value="national">Nacional</option>
            <option value="foreign">Extranjera</option>
          </select>

          <label className="flex items-center gap-2 py-1">
            <input
              type="checkbox"
              checked={form.isDigital}
              onChange={(e) => setForm((prev) => ({ ...prev, isDigital: e.target.checked }))}
            />
            <span className="text-sm">Cuenta digital (ej. Binance, sin banco ni número de cuenta)</span>
          </label>

          {form.isDigital ? (
            <>
              <div>
                <input
                  className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                  placeholder="Nombre de la cuenta (ej. Binance, Zelle)"
                  value={form.providerName}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, providerName: e.target.value }))
                    setFieldErrors((prev) => ({ ...prev, providerName: undefined }))
                  }}
                />
                {fieldErrors.providerName && <p className="text-xs text-red-400 mt-1">{fieldErrors.providerName}</p>}
              </div>
              <div>
                <input
                  className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                  placeholder="Email"
                  type="email"
                  value={form.email}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, email: e.target.value }))
                    setFieldErrors((prev) => ({ ...prev, email: undefined }))
                  }}
                />
                {fieldErrors.email && <p className="text-xs text-red-400 mt-1">{fieldErrors.email}</p>}
              </div>
            </>
          ) : (
            <>
              <div>
                <select
                  className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                  value={form.bankId}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, bankId: e.target.value }))
                    setFieldErrors((prev) => ({ ...prev, bankId: undefined }))
                  }}
                >
                  <option value="">Selecciona un banco</option>
                  {banks.map((b) => (
                    <option key={b.id} value={b.id}>{b.bankName} ({b.bankCode})</option>
                  ))}
                </select>
                {fieldErrors.bankId && <p className="text-xs text-red-400 mt-1">{fieldErrors.bankId}</p>}
              </div>
              <div>
                <input
                  className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                  placeholder="Número de cuenta"
                  value={form.accountNumber}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, accountNumber: e.target.value }))
                    setFieldErrors((prev) => ({ ...prev, accountNumber: undefined }))
                  }}
                />
                {fieldErrors.accountNumber && <p className="text-xs text-red-400 mt-1">{fieldErrors.accountNumber}</p>}
              </div>
            </>
          )}
          {!isForeignDigital && (
            <div>
              <select
                className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                value={form.accountType}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, accountType: e.target.value }))
                  setFieldErrors((prev) => ({ ...prev, accountType: undefined }))
                }}
              >
                <option value="">Selecciona tipo de cuenta</option>
                {ACCOUNT_TYPES.map((type) => (
                  <option key={type} value={type}>{type}</option>
                ))}
              </select>
              {fieldErrors.accountType && <p className="text-xs text-red-400 mt-1">{fieldErrors.accountType}</p>}
            </div>
          )}
          <select
            className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
            value={form.currencyId}
            onChange={(e) => setForm((prev) => ({ ...prev, currencyId: e.target.value }))}
          >
            <option value="">Selecciona la moneda</option>
            {currencies.map((c) => (
              <option key={c.id} value={c.id}>{isForeignDigital ? c.iso4217 : formatCurrencySelectorLabel(c)}</option>
            ))}
          </select>
          <div>
            <input
              className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
              placeholder="Razón social"
              value={form.companyName}
              onChange={(e) => {
                setForm((prev) => ({ ...prev, companyName: e.target.value }))
                setFieldErrors((prev) => ({ ...prev, companyName: undefined }))
              }}
            />
            {fieldErrors.companyName && <p className="text-xs text-red-400 mt-1">{fieldErrors.companyName}</p>}
          </div>
          {!isForeignDigital && (
            <div>
              <input
                className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                placeholder="Número de documento"
                value={form.accountDocument}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, accountDocument: e.target.value }))
                  setFieldErrors((prev) => ({ ...prev, accountDocument: undefined }))
                }}
              />
              {fieldErrors.accountDocument && <p className="text-xs text-red-400 mt-1">{fieldErrors.accountDocument}</p>}
            </div>
          )}
          <div>
            <div className="flex items-center gap-2">
              <select
                value={phonePrefix}
                onChange={(e) => setPhonePrefix(e.target.value)}
                className="theme-soft border border-white/10 rounded-lg px-2.5 py-2 text-sm shrink-0"
              >
                {PHONE_PREFIXES.map((prefix) => (
                  <option key={prefix} value={prefix}>{prefix}</option>
                ))}
              </select>
              <input
                value={phoneNumber}
                onChange={(e) => {
                  setPhoneNumber(e.target.value.replace(/\D/g, '').slice(0, 7))
                  setFieldErrors((prev) => ({ ...prev, phone: undefined }))
                }}
                placeholder="1234567"
                inputMode="numeric"
                maxLength={7}
                className="flex-1 min-w-0 theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
              />
            </div>
            {fieldErrors.phone && <p className="text-xs text-red-400 mt-1">{fieldErrors.phone}</p>}
          </div>
          <label className="flex items-center gap-2 py-1 opacity-60">
            <input type="checkbox" checked={form.active} disabled />
            <span className="text-sm">Activa</span>
          </label>
          {editing?.createdAt && (
            <p className="text-xs theme-text-secondary">Creada: {formatTimestampDisplay(editing.createdAt)}</p>
          )}

          <div className="flex gap-2 pt-1">
            {editing && (
              <button
                onClick={resetForm}
                className="flex-1 py-2 rounded-xl bg-white/10 text-sm font-bold transition-opacity"
              >
                Cancelar
              </button>
            )}
            <button
              onClick={() => void handleSubmit()}
              disabled={submitting}
              className="flex-1 py-2 rounded-xl bg-xtreme-green text-black font-bold text-sm transition-opacity disabled:opacity-50"
            >
              {submitting ? (editing ? 'Guardando…' : 'Creando…') : (editing ? 'Editar cuenta' : 'Crear cuenta')}
            </button>
          </div>
          {editing && (
            <button
              onClick={() => void handleDelete()}
              disabled={submitting}
              className="w-full py-2 rounded-xl bg-red-500/10 border border-red-400/30 text-red-300 text-sm font-bold transition-opacity disabled:opacity-50"
            >
              Eliminar cuenta
            </button>
          )}
        </div>
        )}

        {error && <p className="text-sm text-red-300">{error}</p>}
        {loading && (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-20 rounded-2xl theme-surface border border-white/10 animate-pulse" />
            ))}
          </div>
        )}
        {!loading && visibleBankAccounts.length === 0 && (
          <p className="text-sm theme-text-secondary text-center py-6">Aún no hay cuentas bancarias registradas.</p>
        )}

        <div className="space-y-2">
          {visibleBankAccounts.map((account) => (
            <button
              key={account.id}
              onClick={() => openEdit(account)}
              disabled={!canEdit}
              className={`w-full text-left theme-surface rounded-2xl p-3 border flex items-center justify-between gap-3 disabled:opacity-60 ${editing?.id === account.id ? 'border-xtreme-green/50' : 'border-white/10'}`}
            >
              <div className="min-w-0">
                <p className="font-bold flex items-center gap-2">
                  {account.isDigital
                    ? (account.providerName || 'Cuenta digital')
                    : `${account.bank?.bankName || 'Banco'}${account.bank?.bankCode ? ` (${account.bank.bankCode})` : ''}`}
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/10 border border-white/15 text-gray-300">
                    {account.isForeign ? 'Extranjera' : 'Nacional'}
                  </span>
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${account.classification === 'MEMBERSHIP' ? 'bg-purple-500/15 border-purple-400/30 text-purple-300' : 'bg-blue-500/15 border-blue-400/30 text-blue-300'}`}>
                    {account.classification === 'MEMBERSHIP' ? 'Membresía' : 'Promoción'}
                  </span>
                </p>
                <p className="text-xs theme-text-secondary">
                  {account.isDigital ? `${account.accountType} · ${account.email}` : `${account.accountType} · ${account.accountNumber}`}
                </p>
                <p className="text-xs theme-text-secondary">{account.companyName} · {account.accountDocument}</p>
                <p className="text-xs theme-text-secondary">{account.phone?.slice(0, 4)}-{account.phone?.slice(4)}</p>
                {account.currency && (
                  <p className="text-xs theme-text-secondary">Moneda: {account.currency.iso4217}</p>
                )}
                {account.classification === 'MEMBERSHIP' && account.paymentTypes.length > 0 && (
                  <p className="text-xs theme-text-secondary">{account.paymentTypes.map((t) => t.name).join(', ')}</p>
                )}
              </div>
              <Icon name="chevron_right" className="text-xl theme-text-secondary shrink-0" />
            </button>
          ))}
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
