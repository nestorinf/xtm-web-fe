import { useEffect, useState } from 'react'
import { confirmDialog } from '../components/ConfirmModal'
import { useNavigate } from 'react-router-dom'
import WheelDatePicker from '../components/WheelDatePicker'
import { useLibraryStore, formatCurrencySelectorLabel, type BillingRateItem } from '../stores/libraryStore'
import { parseDateInputValue, formatDateInputValue, formatDateDisplay } from '../utils/promotionHelpers'
import { useAuthStore } from '../stores/authStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type RateForm = {
  currencyId: string
  rateName: string
  average: string
  dateRate: string
  available: boolean
}

type InverseForm = {
  enabled: boolean
  currencyId: string
  average: string
  dateRate: string
}

type FieldErrors = {
  currencyId?: string
  rateName?: string
  average?: string
  dateRate?: string
  inverseCurrencyId?: string
  inverseAverage?: string
}

const EMPTY_FORM: RateForm = { currencyId: '', rateName: '', average: '', dateRate: '', available: true }
const EMPTY_INVERSE: InverseForm = { enabled: false, currencyId: '', average: '1', dateRate: '' }

export default function BillingRatesAdmin() {
  const navigate = useNavigate()
  const currencies = useLibraryStore((s) => s.currencies)
  const billingRates = useLibraryStore((s) => s.billingRates)
  const fetchCurrencies = useLibraryStore((s) => s.fetchCurrencies)
  const fetchBillingRates = useLibraryStore((s) => s.fetchBillingRates)
  const previewBillingRate = useLibraryStore((s) => s.previewBillingRate)
  const createBillingRate = useLibraryStore((s) => s.createBillingRate)
  const updateBillingRate = useLibraryStore((s) => s.updateBillingRate)
  const billingRatesHealth = useLibraryStore((s) => s.billingRatesHealth)
  const fetchBillingRatesHealth = useLibraryStore((s) => s.fetchBillingRatesHealth)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canCreate = hasPermission('gen_billing_rate_create')
  const canEdit = hasPermission('gen_billing_rate_edit')

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<BillingRateItem | null>(null)
  const [form, setForm] = useState<RateForm>(EMPTY_FORM)
  const [inverse, setInverse] = useState<InverseForm>(EMPTY_INVERSE)
  // Mientras el usuario no toque la fecha de la tasa inversa a mano, se
  // mantiene sincronizada con la fecha de la tasa principal (sigue siendo
  // opcional/editable, solo cambia el valor por defecto).
  const [inverseDateTouched, setInverseDateTouched] = useState(false)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewWarning, setPreviewWarning] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [toast, setToast] = useState('')

  const [activatingId, setActivatingId] = useState('')

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  // Activar la tasa pendiente del banner. Reusa PATCH /rates/:id, que ya apaga las demás
  // available de esa moneda en transacción.
  const handleActivatePending = async (rateId: string) => {
    setActivatingId(rateId)
    try {
      await updateBillingRate(rateId, { available: true })
      await fetchBillingRatesHealth()
      showToast('Tasa activada')
    } catch (e: any) {
      showToast(e?.message || 'No se pudo activar la tasa')
    } finally {
      setActivatingId('')
    }
  }

  useEffect(() => {
    void (async () => {
      setLoading(true)
      try {
        await Promise.all([fetchCurrencies(), fetchBillingRates(), fetchBillingRatesHealth()])
      } catch (e: any) {
        setError(e?.message || 'No se pudo cargar la información')
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  // La lista solo muestra tasas activas — "Eliminar" es un soft-delete
  // (active:false) en el backend, pero desaparece de este listado.
  const visibleBillingRates = billingRates.filter((r) => r.active)

  const resetForm = () => {
    setEditing(null)
    setForm(EMPTY_FORM)
    setInverse(EMPTY_INVERSE)
    setInverseDateTouched(false)
    setFormError('')
    setFieldErrors({})
    setPreviewWarning('')
  }

  const openEdit = (rate: BillingRateItem) => {
    if (!canEdit) return
    setEditing(rate)
    setForm({
      currencyId: rate.currency?.id || '',
      rateName: rate.rateName || '',
      average: String(rate.average ?? ''),
      dateRate: rate.dateRate ? rate.dateRate.slice(0, 10) : '',
      available: rate.available,
    })
    setInverse(EMPTY_INVERSE)
    setInverseDateTouched(false)
    setFormError('')
    setFieldErrors({})
    setPreviewWarning('')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleCurrencyChange = async (currencyId: string) => {
    // Limpia promedio y fecha de la moneda anterior — nunca deben quedar
    // pegados al cambiar de moneda, se rellenan de nuevo solo si el preview
    // automático trae datos para la nueva.
    setForm((prev) => ({ ...prev, currencyId, average: '', dateRate: '' }))
    setFieldErrors((prev) => ({ ...prev, currencyId: undefined, average: undefined, dateRate: undefined }))
    setPreviewWarning('')
    // La tasa inversa no puede compartir moneda con la tasa principal.
    setInverse((prev) => (prev.currencyId === currencyId ? { ...prev, currencyId: '' } : prev))
    if (!currencyId || editing) return
    setPreviewLoading(true)
    try {
      const preview = await previewBillingRate(currencyId)
      if (preview.average != null && preview.dateRate) {
        const nextDateRate = preview.dateRate!.slice(0, 10)
        setForm((prev) => ({
          ...prev,
          average: String(preview.average),
          dateRate: nextDateRate,
        }))
        setInverse((prev) => (inverseDateTouched ? prev : { ...prev, dateRate: nextDateRate }))
      } else {
        setPreviewWarning('No se pudo obtener la tasa automáticamente. Complétala manualmente.')
      }
    } catch {
      setPreviewWarning('No se pudo obtener la tasa automáticamente. Complétala manualmente.')
    } finally {
      setPreviewLoading(false)
    }
  }

  const handleDelete = async () => {
    if (!editing) return
    if (!(await confirmDialog({ message: '¿Eliminar esta tasa de cambio? Dejará de estar disponible.', danger: true }))) return
    setSubmitting(true)
    try {
      await updateBillingRate(editing.id, { active: false })
      showToast('Tasa eliminada')
      resetForm()
    } catch (e: any) {
      setFormError(e?.message || 'No se pudo eliminar la tasa de cambio')
    } finally {
      setSubmitting(false)
    }
  }

  // Valida el formulario (y, si aplica, la tasa inversa). Pura respecto al
  // estado: recibe los valores actuales y devuelve los errores por campo.
  const buildRateFieldErrors = (rateName: string, average: number): FieldErrors => {
    const errors: FieldErrors = {
      currencyId: !editing && !form.currencyId ? 'Selecciona una moneda' : undefined,
      rateName: !rateName ? 'Ingresa el nombre de la tasa' : (rateName.length > 10 ? 'Máximo 10 caracteres' : undefined),
      average: !average || average <= 0 ? 'Ingresa un promedio válido' : undefined,
      dateRate: !form.dateRate ? 'Ingresa la fecha de actualización' : undefined,
    }
    if (!editing && inverse.enabled) {
      const inverseAverage = Number(inverse.average)
      errors.inverseCurrencyId = !inverse.currencyId ? 'Selecciona la moneda de la tasa inversa' : undefined
      errors.inverseAverage = !inverseAverage || inverseAverage <= 0 ? 'Ingresa un promedio válido' : undefined
    }
    return errors
  }

  // Persiste la tasa (edición o creación + tasa inversa opcional) y notifica
  // el resultado. Mismo comportamiento que tenía inline en handleSubmit.
  const saveRate = async (rateName: string, average: number) => {
    if (editing) {
      await updateBillingRate(editing.id, {
        rateName,
        average,
        dateRate: form.dateRate,
        available: form.available,
      })
      showToast('Tasa actualizada')
      return
    }
    // Este formulario no expone "disponible": el backend decide por la fecha — de hoy nace
    // disponible y releva a la anterior; de otro día nace pendiente.
    await createBillingRate({
      currencyId: form.currencyId,
      rateName,
      average,
      dateRate: form.dateRate,
    })
    if (inverse.enabled) {
      await createBillingRate({
        currencyId: inverse.currencyId,
        rateName,
        average: Number(inverse.average),
        dateRate: inverse.dateRate || undefined,
      })
    }
    showToast(inverse.enabled ? 'Tasa y tasa inversa creadas' : 'Tasa creada')
  }

  const handleSubmit = async () => {
    setFormError('')
    const average = Number(form.average)
    const rateName = form.rateName.trim()
    const errors = buildRateFieldErrors(rateName, average)
    setFieldErrors(errors)
    if (Object.values(errors).some(Boolean)) return
    setSubmitting(true)
    try {
      await saveRate(rateName, average)
      // El banner de cobro detenido se deriva del backend, así que hay que refrescarlo para
      // que desaparezca (o siga) según lo que acabó de pasar.
      await fetchBillingRatesHealth()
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
        {/* Banner de cobro detenido. Se deriva en vivo del backend, así que desaparece solo en
            cuanto se carga o activa la tasa — no hay estado que sincronizar. */}
        {(billingRatesHealth?.stale.length || 0) > 0 && (
          <div className="rounded-2xl border border-amber-400/40 bg-amber-400/10 p-4 space-y-2">
            <div className="flex items-start gap-2">
              <Icon name="warning" className="text-amber-300 text-[20px]" />
              <div className="flex-1">
                <p className="text-sm font-bold text-amber-200">Se debe cargar la tasa del día</p>
                <p className="text-xs text-amber-200/80 mt-0.5">
                  El cobro de membresías y promociones está detenido en estas monedas.
                </p>
              </div>
            </div>
            {billingRatesHealth!.stale.map((item) => (
              <div key={item.currencyId} className="flex items-center justify-between gap-2 pt-1">
                <div className="min-w-0">
                  <p className="text-xs font-semibold truncate">
                    {item.currency} <span className="theme-text-secondary">({item.iso4217})</span>
                  </p>
                  <p className="text-[11px] theme-text-secondary">
                    {item.availableRate
                      ? `Vigente: ${item.availableRate.average} · ${item.availableRate.dateRate ? formatDateDisplay(item.availableRate.dateRate.slice(0, 10)) : 'sin fecha'}`
                      : 'Sin tasa disponible'}
                  </p>
                </div>
                {/* El worker pudo haber creado ya la tasa de hoy sin activarla: activarla de un
                    clic evita que el admin tenga que buscar y teclear el valor otra vez. */}
                {item.pendingRate && canEdit && (
                  <button
                    onClick={() => void handleActivatePending(item.pendingRate!.id)}
                    disabled={activatingId === item.pendingRate.id}
                    className="shrink-0 px-3 py-1.5 rounded-lg bg-xtreme-green text-black text-xs font-bold transition-opacity disabled:opacity-50"
                  >
                    {activatingId === item.pendingRate.id ? 'Activando…' : `Activar ${item.pendingRate.average}`}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {(editing ? canEdit : canCreate) && (
          <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
            <p className="text-sm font-bold">{editing ? 'Editar tasa' : 'Nueva tasa'}</p>
            {formError && <p className="text-xs text-red-400">{formError}</p>}

            <div>
              <input
                type="text"
                maxLength={10}
                className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                placeholder="Nombre de la tasa (ej. BCV)"
                value={form.rateName}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, rateName: e.target.value }))
                  setFieldErrors((prev) => ({ ...prev, rateName: undefined }))
                }}
              />
              {fieldErrors.rateName && <p className="text-xs text-red-400 mt-1">{fieldErrors.rateName}</p>}
            </div>

            {!editing && (
              <div>
                <select
                  className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                  value={form.currencyId}
                  onChange={(e) => void handleCurrencyChange(e.target.value)}
                >
                  <option value="">Selecciona una moneda</option>
                  {currencies.map((c) => (
                    <option key={c.id} value={c.id}>{c.iso4217}</option>
                  ))}
                </select>
                {fieldErrors.currencyId && <p className="text-xs text-red-400 mt-1">{fieldErrors.currencyId}</p>}
              </div>
            )}
            {editing && (
              <p className="text-sm theme-text-secondary">
                Moneda: <span className="font-semibold">{editing.currency ? formatCurrencySelectorLabel(editing.currency) : ''}</span>
              </p>
            )}

            {previewLoading && <p className="text-xs theme-text-secondary">Consultando tasa actual...</p>}
            {previewWarning && <p className="text-xs text-amber-300">{previewWarning}</p>}

            <div>
              <input
                type="number"
                step="0.01"
                className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                placeholder="Promedio"
                value={form.average}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, average: e.target.value }))
                  setFieldErrors((prev) => ({ ...prev, average: undefined }))
                }}
              />
              {fieldErrors.average && <p className="text-xs text-red-400 mt-1">{fieldErrors.average}</p>}
            </div>
            <div>
              <WheelDatePicker
                value={parseDateInputValue(form.dateRate)}
                onChange={(date) => {
                  const nextDateRate = formatDateInputValue(date)
                  setForm((prev) => ({ ...prev, dateRate: nextDateRate }))
                  setFieldErrors((prev) => ({ ...prev, dateRate: undefined }))
                  setInverse((prev) => (inverseDateTouched ? prev : { ...prev, dateRate: nextDateRate }))
                }}
                placeholder="Fecha de la tasa"
                className="theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                invalid={!!fieldErrors.dateRate}
              />
              {fieldErrors.dateRate && <p className="text-xs text-red-400 mt-1">{fieldErrors.dateRate}</p>}
            </div>

            {editing ? (
              <>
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
              </>
            ) : (
              <p className="text-xs theme-text-secondary">
                Si la fecha es de hoy, la tasa queda disponible y reemplaza a la anterior. Si es
                de otro día, queda pendiente hasta que la actives.
              </p>
            )}

            {!editing && (
              <div className="pt-1 border-t border-white/10">
                <label className="flex items-center gap-2 py-2">
                  <input
                    type="checkbox"
                    checked={inverse.enabled}
                    onChange={(e) => {
                      const enabled = e.target.checked
                      setInverse((prev) => ({
                        ...prev,
                        enabled,
                        dateRate: enabled && !inverseDateTouched ? form.dateRate : prev.dateRate,
                      }))
                    }}
                  />
                  <span className="text-sm">Tasa inversa</span>
                </label>
                {inverse.enabled && (
                  <div className="space-y-2 pl-1">
                    <p className="text-xs theme-text-secondary">
                      Crea además esta misma tasa expresada en otra moneda (promedio 1 por defecto, editable).
                    </p>
                    <div>
                      <select
                        className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                        value={inverse.currencyId}
                        onChange={(e) => {
                          setInverse((prev) => ({ ...prev, currencyId: e.target.value }))
                          setFieldErrors((prev) => ({ ...prev, inverseCurrencyId: undefined }))
                        }}
                      >
                        <option value="">Selecciona la moneda de la tasa inversa</option>
                        {currencies.filter((c) => c.id !== form.currencyId).map((c) => (
                          <option key={c.id} value={c.id}>{c.iso4217}</option>
                        ))}
                      </select>
                      {fieldErrors.inverseCurrencyId && <p className="text-xs text-red-400 mt-1">{fieldErrors.inverseCurrencyId}</p>}
                    </div>
                    <div>
                      <input
                        type="number"
                        step="0.01"
                        className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                        placeholder="Promedio"
                        value={inverse.average}
                        onChange={(e) => {
                          setInverse((prev) => ({ ...prev, average: e.target.value }))
                          setFieldErrors((prev) => ({ ...prev, inverseAverage: undefined }))
                        }}
                      />
                      {fieldErrors.inverseAverage && <p className="text-xs text-red-400 mt-1">{fieldErrors.inverseAverage}</p>}
                    </div>
                    <div>
                      <WheelDatePicker
                        value={parseDateInputValue(inverse.dateRate)}
                        onChange={(date) => {
                          setInverseDateTouched(true)
                          setInverse((prev) => ({ ...prev, dateRate: formatDateInputValue(date) }))
                        }}
                        placeholder="Fecha (opcional)"
                        clearable
                        className="theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                      />
                    </div>
                  </div>
                )}
              </div>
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
            {editing && (
              <button
                onClick={() => void handleDelete()}
                disabled={submitting}
                className="w-full py-2 rounded-xl bg-red-500/10 border border-red-400/30 text-red-300 text-sm font-bold transition-opacity disabled:opacity-50"
              >
                Eliminar tasa
              </button>
            )}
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
        {!loading && visibleBillingRates.length === 0 && (
          <p className="text-sm theme-text-secondary text-center py-6">Aún no hay tasas registradas.</p>
        )}

        <div className="space-y-2">
          {visibleBillingRates.map((rate) => (
            <button
              key={rate.id}
              type="button"
              onClick={() => openEdit(rate)}
              disabled={!canEdit}
              className={`w-full text-left theme-surface rounded-2xl p-3 border flex items-center justify-between gap-3 disabled:opacity-60 ${editing?.id === rate.id ? 'border-xtreme-green/50' : 'border-white/10'}`}
            >
              <div className="min-w-0">
                <p className="font-bold flex items-center gap-2">
                  {rate.rateName ? `${rate.rateName} · ` : ''}{rate.currency ? rate.currency.iso4217 : 'Moneda'}
                  {rate.available && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 border border-emerald-400/30 text-emerald-300">
                      Disponible
                    </span>
                  )}
                </p>
                <p className="text-xs theme-text-secondary">
                  Promedio: {rate.average}{rate.dateRate ? ` · Tasa: ${formatDateDisplay(rate.dateRate)}` : ''}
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
