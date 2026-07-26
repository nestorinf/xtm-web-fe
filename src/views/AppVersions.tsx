import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { getApiUrl } from '../config'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type AppVersionRow = {
  id: number
  buildVersion: string
  active: boolean
  forceRefresh: boolean
  createdAt: string
  updatedAt: string
}

export default function AppVersions() {
  const navigate = useNavigate()
  const user = useAuthStore((s) => s.user)
  const getHeaders = useAuthStore((s) => s.getHeaders)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canView = hasPermission('gen_app_versions_view')
  const canPublish = hasPermission('gen_app_versions_publish')
  const [rows, setRows] = useState<AppVersionRow[]>([])
  const [loading, setLoading] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [buildVersion, setBuildVersion] = useState('')
  const [forceRefresh, setForceRefresh] = useState(true)
  const [msg, setMsg] = useState('')

  const showMsg = (text: string) => {
    setMsg(text)
    window.setTimeout(() => setMsg(''), 2600)
  }

  const fetchRows = useCallback(async () => {
    if (!canView) return
    setLoading(true)
    try {
      const res = await fetch(getApiUrl('/auth/admin/app-version/list'), { headers: getHeaders() })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'No se pudo listar versiones')
      setRows(Array.isArray(data?.data) ? data.data : [])
    } catch (error: any) {
      showMsg(error?.message || 'Error listando versiones')
    } finally {
      setLoading(false)
    }
  }, [getHeaders, canView])

  useEffect(() => {
    void fetchRows()
  }, [fetchRows])

  const latest = useMemo(() => rows[0] || null, [rows])

  const publish = async () => {
    const next = String(buildVersion || '').trim()
    if (!next) return showMsg('Ingresa buildVersion')
    setPublishing(true)
    try {
      const res = await fetch(getApiUrl('/auth/admin/app-version/publish'), {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ buildVersion: next, forceRefresh }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'No se pudo publicar versión')
      setBuildVersion('')
      showMsg(`Versión publicada. Notificados: ${Number(data?.notifiedUsers || 0)}`)
      await fetchRows()
    } catch (error: any) {
      showMsg(error?.message || 'Error publicando versión')
    } finally {
      setPublishing(false)
    }
  }

  if (!canView) {
    return (
      <div className="p-4">
        <div className="flex items-center gap-3 mb-4">
          <button onClick={() => navigate(-1)} className="w-9 h-9 rounded-full theme-surface flex items-center justify-center theme-text-secondary shrink-0">
            <Icon name="arrow_back" />
          </button>
          <h1 className="text-lg font-bold truncate flex-1">Versiones de App</h1>
        </div>
        <div className="theme-surface rounded-2xl p-4 border border-white/10">
          <p className="text-sm theme-text-secondary">No tienes acceso a esta sección.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="p-4 pb-32">
      <div className="flex items-center gap-3 mb-4">
        <button onClick={() => navigate(-1)} className="w-9 h-9 rounded-full theme-surface flex items-center justify-center theme-text-secondary shrink-0">
          <Icon name="arrow_back" />
        </button>
        <h1 className="text-lg font-bold truncate flex-1">Versiones de App</h1>
      </div>
      <div className="theme-surface rounded-2xl p-4 border border-white/10">
        <p className="text-sm theme-text-secondary">Solo ROOT puede publicar y notificar versiones.</p>

        {canPublish && (
        <div className="mt-4 rounded-xl border border-white/10 p-3 theme-soft">
          <p className="text-xs theme-text-secondary uppercase tracking-wide mb-2">Publicar nueva versión</p>
          <input
            value={buildVersion}
            onChange={(e) => setBuildVersion(e.target.value)}
            placeholder="Ej: 1.0.24"
            className="w-full theme-surface border border-white/10 rounded-lg px-3 py-2 text-sm outline-none"
          />
          <label className="mt-3 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={forceRefresh}
              onChange={(e) => setForceRefresh(e.target.checked)}
              className="accent-xtreme-green"
            />
            <span>Forzar actualización</span>
          </label>
          <button
            onClick={() => void publish()}
            disabled={publishing}
            className="mt-3 w-full btn-base btn-primary py-2.5 rounded-xl font-bold disabled:opacity-60"
          >
            {publishing ? 'Publicando...' : 'Publicar y notificar'}
          </button>
        </div>
        )}

        <div className="mt-4 flex items-center justify-between">
          <p className="text-xs theme-text-secondary">
            Activa: {latest?.buildVersion || 'N/A'}
          </p>
          <button
            onClick={() => void fetchRows()}
            disabled={loading}
            className="px-3 py-1.5 rounded-lg theme-soft border border-white/10 text-xs font-semibold"
          >
            {loading ? 'Cargando...' : 'Recargar'}
          </button>
        </div>
      </div>

      <div className="mt-3 space-y-2">
        {rows.map((row) => (
          <div key={row.id} className="theme-surface rounded-xl border border-white/10 p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="font-semibold">{row.buildVersion}</p>
              <div className="flex items-center gap-1.5">
                {row.active && (
                  <span className="inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-400/30">
                    <Icon name="check_circle" className="text-[14px]" />
                    Activa
                  </span>
                )}
                {row.forceRefresh && (
                  <span className="inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-400/30">
                    <Icon name="notifications_active" className="text-[14px]" />
                    Force
                  </span>
                )}
              </div>
            </div>
            <p className="text-[11px] theme-text-secondary mt-1">
              Creada: {new Date(row.createdAt).toLocaleString()}
            </p>
          </div>
        ))}
        {!rows.length && !loading && (
          <p className="text-sm theme-text-secondary">No hay versiones registradas.</p>
        )}
      </div>

      {msg && (
        <div className="fixed bottom-32 left-1/2 -translate-x-1/2 theme-soft theme-text-primary text-sm font-semibold px-4 py-2 rounded-full shadow-xl z-[80]">
          {msg}
        </div>
      )}
    </div>
  )
}

