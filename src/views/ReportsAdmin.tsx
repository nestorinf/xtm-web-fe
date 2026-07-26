import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import DatePicker from 'react-datepicker'
import { useAuthStore } from '../stores/authStore'
import { useLibraryStore } from '../stores/libraryStore'
import { getApiUrl } from '../config'
import { parseDateInputValue, formatDateInputValue } from '../utils/promotionHelpers'
import 'react-datepicker/dist/react-datepicker.css'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type ReportKey = 'memberships' | 'promotions'
type ReportFormat = 'pdf' | 'xlsx'

type ReportUserOption = { id: string; name: string; lastName: string; email: string }

const REPORTS: { key: ReportKey; title: string; description: string; endpointBase: string; filenameBase: string }[] = [
  {
    key: 'memberships',
    title: 'Reporte de Membresías',
    description: 'Todas las solicitudes de pago de membresía del rango elegido, con usuario, banco, referencia, monto y estado.',
    endpointBase: '/reports/memberships',
    filenameBase: 'reporte-membresias',
  },
  {
    key: 'promotions',
    title: 'Reporte de Promociones',
    description: 'Todas las promociones creadas en el rango elegido, con DJ, tipo, precio, fechas y ventas.',
    endpointBase: '/reports/promotions',
    filenameBase: 'reporte-promociones',
  },
]

export default function ReportsAdmin() {
  const navigate = useNavigate()
  const getHeaders = useAuthStore((s) => s.getHeaders)
  const djsDirectory = useLibraryStore((s) => s.djsDirectory)
  const fetchDjsDirectory = useLibraryStore((s) => s.fetchDjsDirectory)

  const [ranges, setRanges] = useState<Record<ReportKey, { from: string; to: string }>>({
    memberships: { from: '', to: '' },
    promotions: { from: '', to: '' },
  })
  // Filtros opcionales: usuario para el reporte de membresía, DJ para el de
  // promociones — sin seleccionar nada, el reporte sigue trayendo todos.
  const [membershipUserId, setMembershipUserId] = useState('')
  const [promotionDjUserId, setPromotionDjUserId] = useState('')
  const [membershipUsers, setMembershipUsers] = useState<ReportUserOption[]>([])
  const [exporting, setExporting] = useState<{ key: ReportKey; format: ReportFormat } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    void fetchDjsDirectory()
    void (async () => {
      try {
        const res = await fetch(getApiUrl('/auth/admin/users'), { headers: getHeaders() })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        const list = (data.data || []) as Array<{ id: string; name: string; lastName: string; email: string; role: string | null }>
        setMembershipUsers(list.filter((u) => u.role !== 'ADMINISTRADOR' && u.role !== 'ROOT'))
      } catch {
        // no bloquea el reporte si falla la carga de usuarios para el filtro
      }
    })()
  }, [])

  const setRange = (key: ReportKey, field: 'from' | 'to', value: string) => {
    setRanges((prev) => ({ ...prev, [key]: { ...prev[key], [field]: value } }))
    setError('')
  }

  const exportReport = async (report: (typeof REPORTS)[number], format: ReportFormat) => {
    const range = ranges[report.key]
    setError('')
    setExporting({ key: report.key, format })
    try {
      const params = new URLSearchParams()
      if (range.from) params.set('dateFrom', range.from)
      if (range.to) params.set('dateTo', range.to)
      if (report.key === 'memberships' && membershipUserId) params.set('userId', membershipUserId)
      if (report.key === 'promotions' && promotionDjUserId) params.set('djUserId', promotionDjUserId)
      const query = params.toString()
      const res = await fetch(getApiUrl(`${report.endpointBase}.${format}${query ? `?${query}` : ''}`), {
        headers: getHeaders(),
      })
      if (!res.ok) {
        const json = await res.json().catch(() => null)
        throw new Error(json?.error || 'No se pudo generar el reporte')
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${report.filenameBase}.${format}`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch (e: any) {
      setError(e?.message || 'No se pudo generar el reporte')
    } finally {
      setExporting(null)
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
          <h1 className="text-[22px] font-black leading-none">Reportes</h1>
        </div>
      </div>

      <div className="px-4 mt-4 space-y-4">
        {error && <p className="text-sm text-red-300">{error}</p>}

        {REPORTS.map((report) => {
          const range = ranges[report.key]
          const exportingPdf = exporting?.key === report.key && exporting.format === 'pdf'
          const exportingXlsx = exporting?.key === report.key && exporting.format === 'xlsx'
          return (
            <div key={report.key} className="theme-surface border border-white/10 rounded-2xl p-4 space-y-3">
              <div>
                <p className="text-sm font-bold">{report.title}</p>
                <p className="text-xs theme-text-secondary mt-0.5">{report.description}</p>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="min-w-0">
                  <label className="text-[11px] theme-text-secondary font-semibold uppercase tracking-wider">Desde</label>
                  <DatePicker
                    selected={parseDateInputValue(range.from)}
                    onChange={(date) => setRange(report.key, 'from', formatDateInputValue(date as Date | null))}
                    maxDate={parseDateInputValue(range.to) || undefined}
                    dateFormat="dd/MM/yyyy"
                    placeholderText="Desde"
                    calendarClassName="xtm-datepicker theme-surface border border-white/10"
                    popperClassName="z-[290]"
                    autoComplete="off"
                    wrapperClassName="w-full min-w-0"
                    className="w-full min-w-0 mt-1 theme-soft border border-white/10 rounded-lg px-2 py-2 text-sm"
                  />
                </div>
                <div className="min-w-0">
                  <label className="text-[11px] theme-text-secondary font-semibold uppercase tracking-wider">Hasta</label>
                  <DatePicker
                    selected={parseDateInputValue(range.to)}
                    onChange={(date) => setRange(report.key, 'to', formatDateInputValue(date as Date | null))}
                    minDate={parseDateInputValue(range.from) || undefined}
                    dateFormat="dd/MM/yyyy"
                    placeholderText="Hasta"
                    calendarClassName="xtm-datepicker theme-surface border border-white/10"
                    popperClassName="z-[290]"
                    autoComplete="off"
                    wrapperClassName="w-full min-w-0"
                    className="w-full min-w-0 mt-1 theme-soft border border-white/10 rounded-lg px-2 py-2 text-sm"
                  />
                </div>
              </div>

              {report.key === 'memberships' && (
                <div className="min-w-0">
                  <label className="text-[11px] theme-text-secondary font-semibold uppercase tracking-wider">
                    Usuario (opcional)
                  </label>
                  <select
                    value={membershipUserId}
                    onChange={(e) => setMembershipUserId(e.target.value)}
                    className="w-full mt-1 theme-soft border border-white/10 rounded-lg px-2 py-2 text-sm"
                  >
                    <option value="">Todos los usuarios</option>
                    {membershipUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} {u.lastName} · {u.email}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {report.key === 'promotions' && (
                <div className="min-w-0">
                  <label className="text-[11px] theme-text-secondary font-semibold uppercase tracking-wider">
                    DJ (opcional)
                  </label>
                  <select
                    value={promotionDjUserId}
                    onChange={(e) => setPromotionDjUserId(e.target.value)}
                    className="w-full mt-1 theme-soft border border-white/10 rounded-lg px-2 py-2 text-sm"
                  >
                    <option value="">Todos los DJs</option>
                    {djsDirectory.map((dj) => (
                      <option key={dj.id} value={dj.id}>
                        {dj.username ? `@${dj.username}` : `${dj.name} ${dj.lastName}`.trim()}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => void exportReport(report, 'pdf')}
                  disabled={!!exporting}
                  className="w-full py-2.5 rounded-xl bg-xtreme-green text-black font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <Icon name="picture_as_pdf" className="text-[18px]" />
                  {exportingPdf ? 'Generando…' : 'Exportar PDF'}
                </button>
                <button
                  onClick={() => void exportReport(report, 'xlsx')}
                  disabled={!!exporting}
                  className="w-full py-2.5 rounded-xl theme-soft theme-pressable font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <Icon name="grid_on" className="text-[18px]" />
                  {exportingXlsx ? 'Generando…' : 'Exportar Excel'}
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
