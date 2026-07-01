import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import DatePicker from 'react-datepicker'
import 'react-datepicker/dist/react-datepicker.css'
import { useLibraryStore, formatCurrencySelectorLabel, type BillingRateItem } from '../stores/libraryStore'
import { parseDateInputValue, formatDateInputValue } from '../utils/promotionHelpers'
import { useAuthStore } from '../stores/authStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type RateForm = {
  currencyId: string
  average: string
  dateRate: string
  available: boolean
}

const EMPTY_FORM: RateForm = { currencyId: '', average: '', dateRate: '', available: true }

export default function BillingRatesAdmin() {
  const navigate = useNavigate()
  const currencies = useLibraryStore((s) => s.currencies)
  const billingRates = useLibraryStore((s) => s.billingRates)
  const fetchCurrencies = useLibraryStore((s) => s.fetchCurrencies)
  const fetchBillingRates = useLibraryStore((s) => s.fetchBillingRates)
  const previewBillingRate = useLibraryStore((s) => s.previewBillingRate)
  const createBillingRate = useLibraryStore((s) => s.createBillingRate)
  const updateBillingRate = useLibraryStore((s) => s.updateBillingRate)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canCreate = hasPermission('gen_billing_rate_create')
  const canEdit = hasPermission('gen_billing_rate_edit')

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<BillingRateItem | null>(null)
  const [form, setForm] = useState<RateForm>(EMPTY_FORM)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewWarning, setPreviewWarning] = useState('')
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
        await Promise.all([fetchCurrencies(), fetchBillingRates()])
      } catch (e: any) {
        setError(e?.message || 'No se pudo cargar la información')
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  const resetForm = () => {
    setEditing(null)
    setForm(EMPTY_FORM)
    setFormError('')
    setPreviewWarning('')
  }

  const openEdit = (rate: BillingRateItem) => {
    if (!canEdit) return
    setEditing(rate)
    setForm({
      currencyId: rate.currency?.id || '',
      average: String(rate.average ?? ''),
      dateRate: rate.dateRate ? rate.dateRate.slice(0, 10) : '',
      available: rate.available,
    })
    setFormError('')
    setPreviewWarning('')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleCurrencyChange = async (currencyId: string) => {
    setForm((prev) => ({ ...prev, currencyId }))
    setPreviewWarning('')
    if (!currencyId || editing) return
    setPreviewLoading(true)
    try {
      const preview = await previewBillingRate(currencyId)
      if (preview.average != null && preview.dateRate) {
        setForm((prev) => ({
          ...prev,
          average: String(preview.average),
          dateRate: preview.dateRate!.slice(0, 10),
        }))
      } else {
        setPreviewWarning('No se pudo obtener la tasa automáticamente. Complétala manualmente.')
      }
    } catch {
      setPreviewWarning('No se pudo obtener la tasa automáticamente. Complétala manualmente.')
    } finally {
      setPreviewLoading(false)
    }
  }

  const handleSubmit = async () => {
    setFormError('')
    const average = Number(form.average)
    if (!editing && !form.currencyId) return setFormError('Selecciona una moneda')
    if (!average || average <= 0) return setFormError('Ingresa un promedio válido')
    if (!form.dateRate) return setFormError('Ingresa la fecha de actualización')
    setSubmitting(true)
    try {
      if (editing) {
        await updateBillingRate(editing.id, {
          average,
          dateRate: form.dateRate,
          available: form.available,
        })
        showToast('Tasa actualizada')
      } else {
        await createBillingRate({
          currencyId: form.currencyId,
          average,
          dateRate: form.dateRate,
          available: form.available,
        })
        showToast('Tasa creada')
      }
      resetForm()
    } catch (e: any) {
      setFormError(e?.message || 'No se pudo guardar la tasa de cambio')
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
          <h1 className="text-[22px] font-black leading-none">Tasas de cambio</h1>
        </div>
      </div>

      <div className="px-4 mt-4 space-y-4">
        {(editing ? canEdit : canCreate) && (
        <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
          <p className="text-sm font-bold">{editing ? 'Editar tasa' : 'Nueva tasa'}</p>
          {formError && <p className="text-xs text-red-400">{formError}</p>}

          {!editing && (
            <select
              className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
              value={form.currencyId}
              onChange={(e) => void handleCurrencyChange(e.target.value)}
            >
              <option value="">Selecciona una moneda</option>
              {currencies.map((c) => (
                <option key={c.id} value={c.id}>{formatCurrencySelectorLabel(c)}</option>
              ))}
            </select>
          )}
          {editing && (
            <p className="text-sm theme-text-secondary">
              Moneda: <span className="font-semibold">{editing.currency ? formatCurrencySelectorLabel(editing.currency) : ''}</span>
            </p>
          )}

          {previewLoading && <p className="text-xs theme-text-secondary">Consultando tasa actual...</p>}
          {previewWarning && <p className="text-xs text-amber-300">{previewWarning}</p>}

          <input
            type="number"
            step="0.01"
            className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
            placeholder="Promedio"
            value={form.average}
            onChange={(e) => setForm((prev) => ({ ...prev, average: e.target.value }))}
          />
          <DatePicker
            selected={parseDateInputValue(form.dateRate)}
            onChange={(date) => setForm((prev) => ({ ...prev, dateRate: formatDateInputValue(date as Date | null) }))}
            dateFormat="yyyy-MM-dd"
            placeholderText="Fecha de la tasa"
            showMonthDropdown
            showYearDropdown
            dropdownMode="select"
            className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
            calendarClassName="xtm-datepicker theme-surface border border-white/10"
            popperClassName="z-[290]"
            autoComplete="off"
            wrapperClassName="w-full"
          />
          <label className="flex items-center gap-2 py-1">
            <input
              type="checkbox"
              checked={form.available}
              onChange={(e) => setForm((prev) => ({ ...prev, available: e.target.checked }))}
            />
            <span className="text-sm">Disponible</span>
          </label>
          {form.available && (
            <p className="text-xs theme-text-secondary">
              Al activarla se desactivará la tasa anterior de esta moneda.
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
              {submitting ? (editing ? 'Guardando…' : 'Creando…') : (editing ? 'Editar tasa' : 'Crear tasa')}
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
        {!loading && billingRates.length === 0 && (
          <p className="text-sm theme-text-secondary text-center py-6">Aún no hay tasas registradas.</p>
        )}

        <div className="space-y-2">
          {billingRates.map((rate) => (
            <button
              key={rate.id}
              type="button"
              onClick={() => openEdit(rate)}
              disabled={!canEdit}
              className={`w-full text-left theme-surface rounded-2xl p-3 border flex items-center justify-between gap-3 disabled:opacity-60 ${editing?.id === rate.id ? 'border-xtreme-green/50' : 'border-white/10'}`}
            >
              <div className="min-w-0">
                <p className="font-bold flex items-center gap-2">
                  {rate.currency ? formatCurrencySelectorLabel(rate.currency) : 'Moneda'}
                  {rate.available && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 border border-emerald-400/30 text-emerald-300">
                      Disponible
                    </span>
                  )}
                </p>
                <p className="text-xs theme-text-secondary">
                  Promedio: {rate.average} · Tasa: {new Date(rate.dateRate).toLocaleDateString()}
                </p>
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
