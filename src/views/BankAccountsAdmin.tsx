import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLibraryStore, type BankAccountItem } from '../stores/libraryStore'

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
}

export default function BankAccountsAdmin() {
  const navigate = useNavigate()
  const banks = useLibraryStore((s) => s.banks)
  const bankAccounts = useLibraryStore((s) => s.bankAccounts)
  const fetchBanks = useLibraryStore((s) => s.fetchBanks)
  const fetchBankAccounts = useLibraryStore((s) => s.fetchBankAccounts)
  const createBankAccount = useLibraryStore((s) => s.createBankAccount)
  const updateBankAccount = useLibraryStore((s) => s.updateBankAccount)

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

  useEffect(() => {
    void (async () => {
      setLoading(true)
      try {
        await Promise.all([fetchBanks(), fetchBankAccounts()])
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
    setEditing(account)
    setForm({
      bankId: account.bankId,
      accountType: account.accountType,
      accountNumber: account.accountNumber,
      companyName: account.companyName,
      accountDocument: account.accountDocument,
      active: account.active,
    })
    setPhonePrefix(account.phone?.slice(0, 4) || PHONE_PREFIXES[0])
    setPhoneNumber(account.phone?.slice(4) || '')
    setFormError('')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleSubmit = async () => {
    setFormError('')
    if (!form.bankId) return setFormError('Selecciona un banco')
    if (!form.accountType.trim()) return setFormError('El tipo de cuenta es requerido')
    if (!form.accountNumber.trim()) return setFormError('El número de cuenta es requerido')
    if (!form.companyName.trim()) return setFormError('La razón social es requerida')
    if (!form.accountDocument.trim()) return setFormError('El número de documento es requerido')
    if (phoneNumber.length !== 7) return setFormError('El número de teléfono debe tener 7 dígitos')
    setSubmitting(true)
    try {
      const payload = {
        bankId: form.bankId,
        accountType: form.accountType.trim(),
        accountNumber: form.accountNumber.trim(),
        companyName: form.companyName.trim(),
        accountDocument: form.accountDocument.trim(),
        phone: phonePrefix + phoneNumber,
        active: form.active,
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
        <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
          <p className="text-sm font-bold">{editing ? 'Editar cuenta' : 'Nueva cuenta'}</p>
          {formError && <p className="text-xs text-red-400">{formError}</p>}

          <select
            className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
            value={form.bankId}
            onChange={(e) => setForm((prev) => ({ ...prev, bankId: e.target.value }))}
          >
            <option value="">Selecciona un banco</option>
            {banks.map((b) => (
              <option key={b.id} value={b.id}>{b.bankName}</option>
            ))}
          </select>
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
          <input
            className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
            placeholder="Número de cuenta"
            value={form.accountNumber}
            onChange={(e) => setForm((prev) => ({ ...prev, accountNumber: e.target.value }))}
          />
          <input
            className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
            placeholder="Razón social"
            value={form.companyName}
            onChange={(e) => setForm((prev) => ({ ...prev, companyName: e.target.value }))}
          />
          <input
            className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
            placeholder="Número de documento"
            value={form.accountDocument}
            onChange={(e) => setForm((prev) => ({ ...prev, accountDocument: e.target.value }))}
          />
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
              className={`w-full text-left theme-surface rounded-2xl p-3 border flex items-center justify-between gap-3 ${editing?.id === account.id ? 'border-xtreme-green/50' : 'border-white/10'}`}
            >
              <div className="min-w-0">
                <p className="font-bold flex items-center gap-2">
                  {account.bank?.bankName || 'Banco'}
                  {account.active ? (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 border border-emerald-400/30 text-emerald-300">
                      Activa
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-500/15 border border-red-400/30 text-red-300">
                      Inactiva
                    </span>
                  )}
                </p>
                <p className="text-xs theme-text-secondary">{account.accountType} · {account.accountNumber}</p>
                <p className="text-xs theme-text-secondary">{account.companyName} · {account.accountDocument}</p>
                <p className="text-xs theme-text-secondary">{account.phone?.slice(0, 4)}-{account.phone?.slice(4)}</p>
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
