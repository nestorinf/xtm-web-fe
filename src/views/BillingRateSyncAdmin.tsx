import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLibraryStore } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

// Convención de getDay() de JS: 0=domingo .. 6=sábado. Debe coincidir con la del backend
// (resolveLastBusinessDay), o los días excluidos quedarían corridos.
const WEEKDAYS = [
  { value: 0, label: 'Dom' },
  { value: 1, label: 'Lun' },
  { value: 2, label: 'Mar' },
  { value: 3, label: 'Mié' },
  { value: 4, label: 'Jue' },
  { value: 5, label: 'Vie' },
  { value: 6, label: 'Sáb' },
]

type FormState = {
  enabled: boolean
  autoActivate: boolean
  alertTime: string
  syncFrom: string
  syncTo: string
  excludedWeekdays: number[]
  notifyByApp: boolean
  notifyByEmail: boolean
  currencyIds: string[]
}

const formatDateTime = (raw: string | null) => {
  if (!raw) return '—'
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('es-VE', { dateStyle: 'short', timeStyle: 'short' })
}

const STATUS_LABELS: Record<string, string> = {
  'already-present': 'Ya existía la tasa de hoy',
  'created-active': 'Creada y activada',
  'created-pending': 'Creada, pendiente de activar',
  'missing/duplicate-day': 'Ya existía la tasa de hoy',
  'missing/error': 'Error al procesar',
}

// Cómo se resolvió el valor de una tasa creada. Sin esto, una tasa de API que cayó al
// respaldo (1) se vería igual que una tasa real, y el admin no sabría que la API falló.
const MODE_LABELS: Record<string, string> = {
  api: 'valor de API',
  'api-fallback': 'API falló → 1',
  fixed: 'moneda fija (1)',
}

export default function BillingRateSyncAdmin() {
  const navigate = useNavigate()
  const settings = useLibraryStore((s) => s.billingRateSyncSettings)
  const fetchSettings = useLibraryStore((s) => s.fetchBillingRateSyncSettings)
  const updateSettings = useLibraryStore((s) => s.updateBillingRateSyncSettings)
  const runSyncNow = useLibraryStore((s) => s.runBillingRateSyncNow)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canEdit = hasPermission('gen_billing_rate_edit')
  const canRun = hasPermission('gen_billing_rate_create')

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [form, setForm] = useState<FormState | null>(null)
  const [saving, setSaving] = useState(false)
  const [running, setRunning] = useState(false)
  const [toast, setToast] = useState('')

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  useEffect(() => {
    void (async () => {
      setLoading(true)
      try {
        await fetchSettings()
      } catch (e: any) {
        setError(e?.message || 'No se pudo cargar la configuración')
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  // El formulario se hidrata del store una sola vez: si se re-sincronizara en cada cambio del
  // store, el refetch posterior a guardar pisaría lo que el usuario esté editando.
  useEffect(() => {
    if (!settings || form) return
    setForm({
      enabled: settings.enabled,
      autoActivate: settings.autoActivate,
      alertTime: settings.alertTime,
      syncFrom: settings.syncFrom,
      syncTo: settings.syncTo,
      excludedWeekdays: settings.excludedWeekdays,
      notifyByApp: settings.notifyByApp,
      notifyByEmail: settings.notifyByEmail,
      currencyIds: settings.currencyIds,
    })
  }, [settings])

  const lastRunResults = useMemo(() => settings?.lastRunSummary?.results || [], [settings])

  const patch = (changes: Partial<FormState>) => setForm((prev) => (prev ? { ...prev, ...changes } : prev))

  const toggleWeekday = (value: number) => {
    if (!form) return
    const next = form.excludedWeekdays.includes(value)
      ? form.excludedWeekdays.filter((d) => d !== value)
      : [...form.excludedWeekdays, value]
    // Los 7 días excluidos apagarían el cron por configuración; el backend también lo rechaza.
    if (next.length >= 7) {
      showToast('No se pueden excluir los 7 días')
      return
    }
    patch({ excludedWeekdays: next })
  }

  const toggleCurrency = (id: string) => {
    if (!form) return
    patch({
      currencyIds: form.currencyIds.includes(id)
        ? form.currencyIds.filter((c) => c !== id)
        : [...form.currencyIds, id],
    })
  }

  const handleSave = async () => {
    if (!form || !canEdit) return
    setSaving(true)
    setError('')
    try {
      await updateSettings(form)
      showToast('Configuración guardada')
    } catch (e: any) {
      setError(e?.message || 'No se pudo guardar')
    } finally {
      setSaving(false)
    }
  }

  const handleRunNow = async () => {
    if (!canRun) return
    setRunning(true)
    setError('')
    try {
      const summary = await runSyncNow()
      const created = (summary?.results || []).filter((r) => r.status.startsWith('created')).length
      showToast(created ? `Ejecutado: ${created} tasa(s) creada(s)` : 'Ejecutado: sin cambios')
    } catch (e: any) {
      setError(e?.message || 'No se pudo ejecutar')
    } finally {
      setRunning(false)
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
          <h1 className="text-[22px] font-black leading-none">Configuración Tasa Automática</h1>
        </div>
      </div>

      <div className="px-4 mt-4 space-y-4">
        {error && <p className="text-xs text-red-400">{error}</p>}
        {loading && <p className="text-sm theme-text-secondary">Cargando...</p>}

        {!loading && form && (
          <>
            {/* Toggle general: apaga TODO el worker (no crea ni alerta). */}
            <div className="theme-surface border border-white/10 rounded-2xl p-4">
              <label className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-bold">Sincronización automática</p>
                  <p className="text-xs theme-text-secondary mt-0.5">
                    Apagarla detiene la carga automática y las alertas.
                  </p>
                </div>
                <input
                  type="checkbox"
                  className="w-5 h-5"
                  disabled={!canEdit}
                  checked={form.enabled}
                  onChange={(e) => patch({ enabled: e.target.checked })}
                />
              </label>
            </div>

            <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-3">
              <p className="text-sm font-bold">Crear automáticamente</p>
              <label className="flex items-center justify-between gap-3">
                <p className="text-xs theme-text-secondary">
                  Si está activo, la tasa que trae el cron pasa a disponible sola y reemplaza a la
                  anterior. Si no, queda pendiente hasta que la actives.
                </p>
                <input
                  type="checkbox"
                  className="w-5 h-5 shrink-0"
                  disabled={!canEdit}
                  checked={form.autoActivate}
                  onChange={(e) => patch({ autoActivate: e.target.checked })}
                />
              </label>
            </div>

            <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-3">
              <p className="text-sm font-bold">Horarios</p>
              <div>
                <p className="text-xs theme-text-secondary mb-1">Hora alerta notificación interna</p>
                <input
                  type="time"
                  className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                  disabled={!canEdit}
                  value={form.alertTime}
                  onChange={(e) => patch({ alertTime: e.target.value })}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <p className="text-xs theme-text-secondary mb-1">Ejecución desde</p>
                  <input
                    type="time"
                    className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                    disabled={!canEdit}
                    value={form.syncFrom}
                    onChange={(e) => patch({ syncFrom: e.target.value })}
                  />
                </div>
                <div>
                  <p className="text-xs theme-text-secondary mb-1">Hasta</p>
                  <input
                    type="time"
                    className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                    disabled={!canEdit}
                    value={form.syncTo}
                    onChange={(e) => patch({ syncTo: e.target.value })}
                  />
                </div>
              </div>
            </div>

            <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
              <p className="text-sm font-bold">Monedas Tasa Automática</p>
              <p className="text-xs theme-text-secondary">
                Se les crea la tasa del día automáticamente. Las marcadas como "por API" toman el
                valor de la API; el resto se crean con valor 1.
              </p>
              <div className="space-y-1 pt-1">
                {(settings?.currencies || []).map((c) => (
                  <label key={c.id} className="flex items-center gap-2 py-1">
                    <input
                      type="checkbox"
                      className="w-4 h-4"
                      disabled={!canEdit}
                      checked={form.currencyIds.includes(c.id)}
                      onChange={() => toggleCurrency(c.id)}
                    />
                    <span className="text-sm">
                      {c.currency} <span className="theme-text-secondary">({c.iso4217})</span>
                      {c.isCheckRateApi ? (
                        <span className="ml-2 text-[10px] font-bold text-xtreme-green">por API</span>
                      ) : (
                        <span className="ml-2 text-[10px] theme-text-secondary">valor 1</span>
                      )}
                    </span>
                  </label>
                ))}
              </div>
            </div>

            <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
              <p className="text-sm font-bold">Canales de notificación</p>
              <label className="flex items-center gap-2 py-1">
                <input
                  type="checkbox"
                  className="w-4 h-4"
                  disabled={!canEdit}
                  checked={form.notifyByApp}
                  onChange={(e) => patch({ notifyByApp: e.target.checked })}
                />
                <span className="text-sm">Aplicación</span>
              </label>
              <label className="flex items-center gap-2 py-1">
                <input
                  type="checkbox"
                  className="w-4 h-4"
                  disabled={!canEdit}
                  checked={form.notifyByEmail}
                  onChange={(e) => patch({ notifyByEmail: e.target.checked })}
                />
                <span className="text-sm">Correo</span>
              </label>
            </div>

            <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
              <p className="text-sm font-bold">Días que no se ejecuta</p>
              <p className="text-xs theme-text-secondary">
                En estos días no se carga la tasa, no se alerta y se acepta la tasa del último día
                hábil (no se detiene el cobro).
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                {WEEKDAYS.map((day) => {
                  const selected = form.excludedWeekdays.includes(day.value)
                  return (
                    <button
                      key={day.value}
                      type="button"
                      disabled={!canEdit}
                      onClick={() => toggleWeekday(day.value)}
                      className={`px-3 py-1.5 rounded-full text-xs font-bold border ${
                        selected
                          ? 'bg-amber-400/20 border-amber-400/40 text-amber-300'
                          : 'theme-soft border-white/10 theme-text-secondary'
                      }`}
                    >
                      {day.label}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Estado de la última corrida: sin esto el admin prende el toggle y no tiene forma
                de saber si el cron está vivo. */}
            <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
              <p className="text-sm font-bold">Última ejecución</p>
              <p className="text-xs theme-text-secondary">
                {formatDateTime(settings?.lastRunAt || null)}
                {settings?.lastRunTrigger ? ` · ${settings.lastRunTrigger}` : ''}
              </p>
              {lastRunResults.length > 0 && (
                <div className="pt-1 space-y-1">
                  {lastRunResults.map((r) => (
                    <div key={`${r.currencyId}-${r.iso4217}`} className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold">{r.iso4217}</span>
                      <span className="text-xs theme-text-secondary text-right">
                        {STATUS_LABELS[r.status] || r.status}
                        {typeof r.average === 'number' ? ` · ${r.average}` : ''}
                        {r.mode ? ` · ${MODE_LABELS[r.mode] || r.mode}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex gap-2">
              {canEdit && (
                <button
                  onClick={() => void handleSave()}
                  disabled={saving}
                  className="flex-1 py-3 rounded-xl bg-xtreme-green text-black text-sm font-bold transition-opacity disabled:opacity-50"
                >
                  {saving ? 'Guardando...' : 'Guardar'}
                </button>
              )}
              {canRun && (
                <button
                  onClick={() => void handleRunNow()}
                  disabled={running}
                  className="flex-1 py-3 rounded-xl theme-soft border border-white/10 text-sm font-bold disabled:opacity-60"
                >
                  {running ? 'Ejecutando...' : 'Ejecutar ahora'}
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {toast && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full liquid-glass text-sm font-semibold">
          {toast}
        </div>
      )}
    </div>
  )
}
