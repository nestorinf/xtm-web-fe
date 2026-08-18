import { useEffect, useRef, useState } from 'react'
import { confirmDialog } from '../components/ConfirmModal'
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
  isPagoMovil: boolean
  isCaja: boolean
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
// Pago Móvil solo pide banco, documento y teléfono: se paga desde la app del banco contra un
// número de teléfono, así que no hay número ni tipo de cuenta, y el titular se identifica por
// el documento en vez de por la razón social.
const validatePagoMovilFields = (form: AccountForm, phoneNumber: string): FieldErrors => {
  const errors: FieldErrors = {}
  if (!form.bankId) errors.bankId = 'Selecciona un banco'
  if (!form.accountDocument.trim()) errors.accountDocument = 'El número de documento es requerido'
  if (phoneNumber.length !== 7) errors.phone = 'El número de teléfono debe tener 7 dígitos'
  if (form.classification === 'MEMBERSHIP' && !form.paymentTypeIds.length) {
    errors.paymentTypeIds = 'Selecciona al menos un tipo de pago'
  }
  return errors
}

// Una cuenta de Caja no tiene NINGÚN dato bancario: es una referencia interna para pagos en
// efectivo, no una cuenta a la que alguien transfiera. Lo único que se le pide es la
// clasificación y, si es de membresía, el tipo de pago con el que se enlaza.
const validateCajaFields = (form: AccountForm): FieldErrors => {
  const errors: FieldErrors = {}
  if (form.classification === 'MEMBERSHIP' && !form.paymentTypeIds.length) {
    errors.paymentTypeIds = 'Selecciona al menos un tipo de pago'
  }
  return errors
}

const validateBankAccountForm = (form: AccountForm, phoneNumber: string): FieldErrors => {
  // Sale por su propio camino en vez de ir restando reglas al de abajo: sus obligatorios son
  // una lista corta y cerrada, y mezclarlos haría ilegibles ambos.
  if (form.isCaja) return validateCajaFields(form)
  if (form.isPagoMovil) return validatePagoMovilFields(form, phoneNumber)

  const errors: FieldErrors = {}
  if (!form.companyName.trim()) errors.companyName = 'La razón social es requerida'
  // El teléfono no aplica a una cuenta digital: se recibe contra un email o un usuario del
  // proveedor, no contra un número.
  if (!form.isDigital && phoneNumber.length !== 7) errors.phone = 'El número de teléfono debe tener 7 dígitos'
  // Tipo de cuenta y documento tampoco aplican a una digital: el tipo es siempre "Digital" y
  // al proveedor no se le paga contra una cédula. Antes solo se saltaban en las extranjeras.
  if (!form.isDigital) validateNonForeignDigitalFields(form, errors)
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
  isPagoMovil: false,
  isCaja: false,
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
      isPagoMovil: account.isPagoMovil,
      isCaja: account.isCaja,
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
      // En Pago Móvil los campos que no aplican se mandan vacíos a propósito: si la cuenta se
      // convirtió desde una tradicional, hay que BORRAR el número y la razón social viejos, no
      // dejarlos ocultos en la base mostrándose luego al comprador.
      const payload = {
        // Una Caja no manda ningún dato bancario: si la cuenta se convirtió desde una normal,
        // hay que BORRAR banco, número, razón social, documento y teléfono, no dejarlos
        // ocultos en la base.
        bankId: form.isDigital || form.isCaja ? '' : form.bankId,
        // Una cuenta digital es siempre de tipo "Digital" y no lleva documento: el tipo deja de
        // ser una elección del admin y el documento no aplica al proveedor.
        accountType: form.isCaja ? '' : (form.isDigital ? 'Digital' : (form.isPagoMovil ? '' : form.accountType.trim())),
        // En digital, este campo es el ID del usuario dentro del proveedor y es opcional.
        accountNumber: form.isPagoMovil || form.isCaja ? '' : form.accountNumber.trim(),
        companyName: form.isPagoMovil || form.isCaja ? '' : form.companyName.trim(),
        accountDocument: form.isDigital || form.isCaja ? '' : form.accountDocument.trim(),
        phone: form.isDigital || form.isCaja ? '' : phonePrefix + phoneNumber,
        active: form.active,
        isDigital: form.isDigital,
        email: form.isDigital ? form.email.trim() : '',
        isForeign: form.isForeign,
        isPagoMovil: form.isPagoMovil,
        isCaja: form.isCaja,
        providerName: form.isDigital ? form.providerName.trim() : '',
        currencyId: form.isDigital ? '' : form.currencyId,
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
    if (!(await confirmDialog({ message: '¿Eliminar esta cuenta bancaria? Dejará de estar disponible para pagos.', danger: true }))) return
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

          {/* Excluyentes entre sí: una cuenta digital no tiene banco, y Pago Móvil es
              precisamente un pago contra un banco nacional. Marcar una desmarca la otra. */}
          <label className="flex items-center gap-2 py-1">
            <input
              type="checkbox"
              checked={form.isDigital}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  isDigital: e.target.checked,
                  isPagoMovil: e.target.checked ? false : prev.isPagoMovil,
                  isCaja: e.target.checked ? false : prev.isCaja,
                }))
              }
            />
            <span className="text-sm">Cuenta digital (ej. Binance, sin banco ni número de cuenta)</span>
          </label>

          <label className="flex items-center gap-2 py-1">
            <input
              type="checkbox"
              checked={form.isPagoMovil}
              onChange={(e) => {
                setForm((prev) => ({
                  ...prev,
                  isPagoMovil: e.target.checked,
                  isDigital: e.target.checked ? false : prev.isDigital,
                  isCaja: e.target.checked ? false : prev.isCaja,
                }))
                // Se limpian los errores de los campos que dejan de pedirse, para que no
                // queden mensajes en rojo bajo campos que ya no se ven.
                setFieldErrors((prev) => ({
                  ...prev,
                  companyName: undefined,
                  accountType: undefined,
                  accountNumber: undefined,
                }))
              }}
            />
            <span className="text-sm">Pago Móvil (solo banco, documento y teléfono)</span>
          </label>

          {/* Caja: cuenta interna para pagos en efectivo. Nunca se le muestra al comprador —
              existe para que un pago en efectivo tenga a qué apuntar. Se enlaza con el tipo de
              pago Efectivo desde el selector de tipos de pago de abajo. */}
          <label className="flex items-center gap-2 py-1">
            <input
              type="checkbox"
              checked={form.isCaja}
              onChange={(e) => {
                setForm((prev) => ({
                  ...prev,
                  isCaja: e.target.checked,
                  // Excluyente con las otras dos: una Caja no es una cuenta digital ni un
                  // Pago Móvil, no tiene datos bancarios de ningún tipo.
                  isDigital: e.target.checked ? false : prev.isDigital,
                  isPagoMovil: e.target.checked ? false : prev.isPagoMovil,
                }))
                // Al marcarla no queda ningún campo bancario a la vista: se limpian sus
                // errores para no dejar mensajes en rojo bajo campos que ya no existen.
                setFieldErrors({})
              }}
            />
            <span className="text-sm">Caja (efectivo — no se le muestra al comprador)</span>
          </label>

          {/* Una Caja no tiene datos bancarios: ni banco, ni número, ni proveedor. */}
          {!form.isCaja && (form.isDigital ? (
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
              {/* El ID del usuario dentro del proveedor (ej. el ID de Binance). Opcional:
                  en varios proveedores basta el email para recibir. */}
              <div>
                <input
                  className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                  placeholder="ID (opcional)"
                  value={form.accountNumber}
                  onChange={(e) => setForm((prev) => ({ ...prev, accountNumber: e.target.value }))}
                />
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
              {/* Pago Móvil no tiene número de cuenta: se paga contra el teléfono. */}
              {!form.isPagoMovil && (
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
              )}
            </>
          ))}
          {!form.isDigital && !form.isPagoMovil && !form.isCaja && (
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
          {/* La moneda la define el proveedor (Binance, Zelle), así que no se pide en digital. */}
          {!form.isDigital && (
            <select
              className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
              value={form.currencyId}
              onChange={(e) => setForm((prev) => ({ ...prev, currencyId: e.target.value }))}
            >
              <option value="">Selecciona la moneda</option>
              {currencies.map((c) => (
                <option key={c.id} value={c.id}>{formatCurrencySelectorLabel(c)}</option>
              ))}
            </select>
          )}
          {/* En Pago Móvil el titular se identifica por el documento, no por la razón social.
              En Caja no hay titular: es una referencia interna. */}
          {!form.isPagoMovil && !form.isCaja && (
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
          )}
          {/* El documento no aplica a una digital ni a una Caja. */}
          {!form.isDigital && !form.isCaja && (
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
          {/* El teléfono no aplica a una digital ni a una Caja. */}
          {!form.isDigital && !form.isCaja && (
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
          )}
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
                {/* Pago Móvil no tiene tipo ni número de cuenta: mostrar esa línea dejaría
                    " · " suelto. Se sustituye por la etiqueta del método. */}
                <p className="text-xs theme-text-secondary">
                  {account.isCaja
                    ? 'Caja (efectivo)'
                    : account.isPagoMovil
                      ? 'Pago Móvil'
                      : account.isDigital
                        ? `${account.accountType} · ${account.email}`
                        : `${account.accountType} · ${account.accountNumber}`}
                </p>
                {/* Una Caja no tiene titular ni teléfono: se omiten ambas líneas en vez de
                    dejarlas vacías o con separadores sueltos. */}
                {!account.isCaja && (
                  <p className="text-xs theme-text-secondary">
                    {account.companyName ? `${account.companyName} · ` : ''}{account.accountDocument}
                  </p>
                )}
                {!account.isCaja && !!account.phone && (
                  <p className="text-xs theme-text-secondary">{account.phone.slice(0, 4)}-{account.phone.slice(4)}</p>
                )}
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
