import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLibraryStore, type BankAccountItem, formatCurrencySelectorLabel } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'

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
}

const ACCOUNT_TYPES = ['Corriente', 'Ahorro', 'Digital']
const PHONE_PREFIXES = ['0424', '0412', '0422', '0414', '0416', '0426']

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
}

export default function BankAccountsAdmin() {
  const navigate = useNavigate()
  const banks = useLibraryStore((s) => s.banks)
  const currencies = useLibraryStore((s) => s.currencies)
  const bankAccounts = useLibraryStore((s) => s.bankAccounts)
  const fetchBanks = useLibraryStore((s) => s.fetchBanks)
  const fetchCurrencies = useLibraryStore((s) => s.fetchCurrencies)
  const fetchBankAccounts = useLibraryStore((s) => s.fetchBankAccounts)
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
  const [toast, setToast] = useState('')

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
    void (async () => {
      setLoading(true)
      try {
        await Promise.all([fetchBanks(), fetchCurrencies(), fetchBankAccounts()])
      } catch (e: any) {
        setError(e?.message || 'No se pudo cargar las cuentas bancarias')
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  const resetForm = () => {
    setEditing(null)
    setForm(EMPTY_FORM)
    setPhonePrefix(PHONE_PREFIXES[0])
    setPhoneNumber('')
    setFormError('')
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
    })
    setPhonePrefix(account.phone?.slice(0, 4) || PHONE_PREFIXES[0])
    setPhoneNumber(account.phone?.slice(4) || '')
    setFormError('')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleSubmit = async () => {
    setFormError('')
    if (!form.companyName.trim()) return setFormError('La razón social es requerida')
    if (phoneNumber.length !== 7) return setFormError('El número de teléfono debe tener 7 dígitos')
    if (!isForeignDigital) {
      if (!form.accountType.trim()) return setFormError('El tipo de cuenta es requerido')
      if (!form.accountDocument.trim()) return setFormError('El número de documento es requerido')
    }
    if (form.isDigital) {
      if (!form.providerName.trim()) return setFormError('El nombre de la cuenta (ej. Binance, Zelle) es requerido')
      if (!isForeignDigital && !form.email.trim()) return setFormError('El email es requerido para una cuenta digital')
    } else {
      if (!form.bankId) return setFormError('Selecciona un banco')
      if (!form.accountNumber.trim()) return setFormError('El número de cuenta es requerido')
    }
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
        email: form.isDigital && !isForeignDigital ? form.email.trim() : '',
        isForeign: form.isForeign,
        providerName: form.isDigital ? form.providerName.trim() : '',
        currencyId: form.currencyId,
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

      <div className="px-4 mt-4 space-y-4">
        {(editing ? canEdit : canCreate) && (
        <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
          <p className="text-sm font-bold">{editing ? 'Editar cuenta' : 'Nueva cuenta'}</p>
          {formError && <p className="text-xs text-red-400">{formError}</p>}

          <div className="flex items-center gap-4 py-1">
            <label className="flex items-center gap-1.5 text-sm">
              <input
                type="radio"
                name="isForeign"
                checked={!form.isForeign}
                onChange={() => setForm((prev) => ({ ...prev, isForeign: false }))}
              />
              Nacional
            </label>
            <label className="flex items-center gap-1.5 text-sm">
              <input
                type="radio"
                name="isForeign"
                checked={form.isForeign}
                onChange={() => setForm((prev) => ({ ...prev, isForeign: true }))}
              />
              Extranjera
            </label>
          </div>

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
              <input
                className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                placeholder="Nombre de la cuenta (ej. Binance, Zelle)"
                value={form.providerName}
                onChange={(e) => setForm((prev) => ({ ...prev, providerName: e.target.value }))}
              />
              {!isForeignDigital && (
                <input
                  className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                  placeholder="Email"
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm((prev) => ({ ...prev, email: e.target.value }))}
                />
              )}
            </>
          ) : (
            <>
              <select
                className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                value={form.bankId}
                onChange={(e) => setForm((prev) => ({ ...prev, bankId: e.target.value }))}
              >
                <option value="">Selecciona un banco</option>
                {banks.map((b) => (
                  <option key={b.id} value={b.id}>{b.bankName} ({b.bankCode})</option>
                ))}
              </select>
              <input
                className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                placeholder="Número de cuenta"
                value={form.accountNumber}
                onChange={(e) => setForm((prev) => ({ ...prev, accountNumber: e.target.value }))}
              />
            </>
          )}
          {!isForeignDigital && (
            <select
              className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
              value={form.accountType}
              onChange={(e) => setForm((prev) => ({ ...prev, accountType: e.target.value }))}
            >
              <option value="">Selecciona tipo de cuenta</option>
              {ACCOUNT_TYPES.map((type) => (
                <option key={type} value={type}>{type}</option>
              ))}
            </select>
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
          <input
            className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
            placeholder="Razón social"
            value={form.companyName}
            onChange={(e) => setForm((prev) => ({ ...prev, companyName: e.target.value }))}
          />
          {!isForeignDigital && (
            <input
              className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
              placeholder="Número de documento"
              value={form.accountDocument}
              onChange={(e) => setForm((prev) => ({ ...prev, accountDocument: e.target.value }))}
            />
          )}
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
              onChange={(e) => setPhoneNumber(e.target.value.replace(/\D/g, '').slice(0, 7))}
              placeholder="1234567"
              inputMode="numeric"
              maxLength={7}
              className="flex-1 min-w-0 theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
            />
          </div>
          <label className="flex items-center gap-2 py-1">
            <input
              type="checkbox"
              checked={form.active}
              onChange={(e) => setForm((prev) => ({ ...prev, active: e.target.checked }))}
            />
            <span className="text-sm">Activa</span>
          </label>
          {editing?.createdAt && (
            <p className="text-xs theme-text-secondary">Creada: {new Date(editing.createdAt).toLocaleDateString()}</p>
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
        {!loading && bankAccounts.length === 0 && (
          <p className="text-sm theme-text-secondary text-center py-6">Aún no hay cuentas bancarias registradas.</p>
        )}

        <div className="space-y-2">
          {bankAccounts.map((account) => (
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
                  {account.active ? (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 border border-emerald-400/30 text-emerald-300">
                      Activa
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-500/15 border border-red-400/30 text-red-300">
                      Inactiva
                    </span>
                  )}
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/10 border border-white/15 text-gray-300">
                    {account.isForeign ? 'Extranjera' : 'Nacional'}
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
