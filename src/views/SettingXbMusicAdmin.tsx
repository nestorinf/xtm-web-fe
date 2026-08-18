import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { getApiUrl } from '../config'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type SettingXbMusic = {
  membershipJobStartHour: string
  membershipJobLastRunAt: string | null
}

const formatDateTime = (raw: string | null) => {
  if (!raw) return 'Nunca'
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return 'Nunca'
  return date.toLocaleString('es-VE', { dateStyle: 'short', timeStyle: 'short' })
}

export default function SettingXbMusicAdmin() {
  const navigate = useNavigate()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const getHeaders = useAuthStore((s) => s.getHeaders)
  const canEdit = hasPermission('gen_validate_payment_membership')

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const [startHour, setStartHour] = useState('03:00')
  const [lastRunAt, setLastRunAt] = useState<string | null>(null)

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2800)
  }

  const fetchSettings = async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch(getApiUrl('/settings'), { headers: getHeaders() })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo cargar la configuración')
      const s = (data.data || {}) as SettingXbMusic
      setStartHour(s.membershipJobStartHour || '03:00')
      setLastRunAt(s.membershipJobLastRunAt ?? null)
    } catch (e: any) {
      setError(e.message || 'Error cargando configuración')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void fetchSettings()
  }, [])

  const handleSave = async () => {
    setSaving(true)
    setError('')
    try {
      const res = await fetch(getApiUrl('/settings'), {
        method: 'PATCH',
        headers: getHeaders(),
        body: JSON.stringify({ membershipJobStartHour: startHour }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo guardar')
      showToast('Configuración guardada')
    } catch (e: any) {
      setError(e.message || 'No se pudo guardar')
    } finally {
      setSaving(false)
    }
  }

  const handleRunNow = async () => {
    setRunning(true)
    setError('')
    try {
      const res = await fetch(getApiUrl('/settings/membership-cutoff/run'), {
        method: 'POST',
        headers: getHeaders(),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo ejecutar el job')
      showToast(data.message || 'Job ejecutado')
      await fetchSettings()
    } catch (e: any) {
      setError(e.message || 'No se pudo ejecutar el job')
    } finally {
      setRunning(false)
    }
  }

  return (
    <div className="px-4 py-4 pb-28 space-y-4">
      <div className="flex items-center gap-3">
        <button onClick={() => navigate(-1)} className="w-9 h-9 rounded-full theme-surface flex items-center justify-center theme-text-secondary shrink-0" aria-label="Volver">
          <Icon name="arrow_back" />
        </button>
        <div className="min-w-0">
          <h1 className="text-lg font-bold truncate">Configuración general</h1>
          <p className="text-sm theme-text-secondary">Job de membresías (corte por vencimiento)</p>
        </div>
      </div>

      {error && <p className="text-sm text-red-300">{error}</p>}

      {loading ? (
        <div className="h-40 rounded-2xl theme-surface border border-white/10 animate-pulse" />
      ) : (
        <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-5">
          <div>
            <p className="text-sm font-bold mb-1">Hora de ejecución diaria</p>
            <p className="text-xs theme-text-secondary mb-3">
              El job corre una vez al día a esta hora y marca inactivos a los usuarios vencidos
              tras los días de gracia.
            </p>
            <input
              type="time"
              value={startHour}
              onChange={(e) => setStartHour(e.target.value)}
              disabled={!canEdit}
              className="w-full theme-soft border border-white/10 rounded-lg px-4 py-3 text-sm outline-none disabled:opacity-50"
            />
          </div>

          <div className="flex items-center justify-between text-sm">
            <span className="theme-text-secondary">Última ejecución</span>
            <span className="font-semibold">{formatDateTime(lastRunAt)}</span>
          </div>

          {canEdit && (
            <div className="flex flex-col gap-2 pt-1">
              <button
                onClick={() => void handleSave()}
                disabled={saving}
                className="w-full btn-base btn-primary rounded-lg px-3 py-3 text-sm font-bold disabled:opacity-50"
              >
                {saving ? 'Guardando...' : 'Guardar hora'}
              </button>
              <button
                onClick={() => void handleRunNow()}
                disabled={running}
                className="w-full theme-soft border border-emerald-400/40 text-emerald-300 rounded-lg px-3 py-3 text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <Icon name="play_arrow" className="text-lg" />
                {running ? 'Ejecutando...' : 'Ejecutar ahora'}
              </button>
            </div>
          )}
        </div>
      )}

      {toast && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[230] fade-in-up">
          {toast}
        </div>
      )}
    </div>
  )
}
