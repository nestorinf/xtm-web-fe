import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLibraryStore, formatCurrencySelectorLabel, type CurrencyItem } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type CurrencyForm = {
  currency: string
  rate: string
  iso4217: string
  active: boolean
}

const EMPTY_FORM: CurrencyForm = { currency: '', rate: '', iso4217: '', active: true }

export default function CurrenciesAdmin() {
  const navigate = useNavigate()
  const currencies = useLibraryStore((s) => s.currencies)
  const fetchCurrencies = useLibraryStore((s) => s.fetchCurrencies)
  const createCurrency = useLibraryStore((s) => s.createCurrency)
  const updateCurrency = useLibraryStore((s) => s.updateCurrency)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canCreate = hasPermission('gen_currency_create')
  const canEdit = hasPermission('gen_currency_edit')

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<CurrencyItem | null>(null)
  const [form, setForm] = useState<CurrencyForm>(EMPTY_FORM)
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
        await fetchCurrencies()
      } catch (e: any) {
        setError(e?.message || 'No se pudo cargar las monedas')
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  const resetForm = () => {
    setEditing(null)
    setForm(EMPTY_FORM)
    setFormError('')
  }

  const openEdit = (currency: CurrencyItem) => {
    if (!canEdit) return
    setEditing(currency)
    setForm({
      currency: currency.currency,
      rate: currency.rate,
      iso4217: currency.iso4217,
      active: currency.active,
    })
    setFormError('')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleSubmit = async () => {
    setFormError('')
    if (!form.currency.trim()) return setFormError('El nombre de la moneda es requerido')
    if (!form.rate.trim()) return setFormError('El nombre de la tasa es requerido')
    if (!form.iso4217.trim()) return setFormError('El código de moneda es requerido')
    setSubmitting(true)
    try {
      const payload = {
        currency: form.currency.trim(),
        rate: form.rate.trim(),
        iso4217: form.iso4217.trim(),
        active: form.active,
      }
      if (editing) {
        await updateCurrency(editing.id, payload)
        showToast('Moneda actualizada')
      } else {
        await createCurrency(payload)
        showToast('Moneda creada')
      }
      resetForm()
    } catch (e: any) {
      setFormError(e?.message || 'No se pudo guardar la moneda')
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
          <h1 className="text-[22px] font-black leading-none">Monedas</h1>
        </div>
      </div>

      <div className="px-4 mt-4 space-y-4">
        {(editing ? canEdit : canCreate) && (
        <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
          <p className="text-sm font-bold">{editing ? 'Editar moneda' : 'Nueva moneda'}</p>
          {formError && <p className="text-xs text-red-400">{formError}</p>}

          <input
            className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
            placeholder="Moneda (ej: Dólar)"
            value={form.currency}
            onChange={(e) => setForm((prev) => ({ ...prev, currency: e.target.value }))}
          />
          <input
            className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
            placeholder="Nombre tasa (ej: BCV)"
            value={form.rate}
            onChange={(e) => setForm((prev) => ({ ...prev, rate: e.target.value }))}
          />
          <input
            className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
            placeholder="Codigo Moneda (ej: USD)"
            value={form.iso4217}
            onChange={(e) => setForm((prev) => ({ ...prev, iso4217: e.target.value }))}
          />
          <label className="flex items-center gap-2 py-1">
            <input
              type="checkbox"
              checked={form.active}
              onChange={(e) => setForm((prev) => ({ ...prev, active: e.target.checked }))}
            />
            <span className="text-sm">Activa</span>
          </label>
          {form.rate && form.iso4217 && (
            <p className="text-xs theme-text-secondary">
              Selector: {formatCurrencySelectorLabel({ rate: form.rate, iso4217: form.iso4217 })}
            </p>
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
              {submitting ? (editing ? 'Guardando…' : 'Creando…') : (editing ? 'Editar moneda' : 'Crear moneda')}
            </button>
          </div>
        </div>
        )}

        {error && <p className="text-sm text-red-300">{error}</p>}
        {loading && (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-16 rounded-2xl theme-surface border border-white/10 animate-pulse" />
            ))}
          </div>
        )}
        {!loading && currencies.length === 0 && (
          <p className="text-sm theme-text-secondary text-center py-6">Aún no hay monedas registradas.</p>
        )}

        <div className="space-y-2">
          {currencies.map((currency) => (
            <button
              key={currency.id}
              type="button"
              onClick={() => openEdit(currency)}
              disabled={!canEdit}
              className={`w-full text-left theme-surface rounded-2xl p-3 border flex items-center justify-between gap-3 disabled:opacity-60 ${editing?.id === currency.id ? 'border-xtreme-green/50' : 'border-white/10'}`}
            >
              <div className="min-w-0">
                <p className="font-bold flex items-center gap-2">
                  {currency.currency}
                  {currency.active ? (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 border border-emerald-400/30 text-emerald-300">
                      Activa
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-500/15 border border-red-400/30 text-red-300">
                      Inactiva
                    </span>
                  )}
                </p>
                <p className="text-xs theme-text-secondary">{formatCurrencySelectorLabel(currency)}</p>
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
