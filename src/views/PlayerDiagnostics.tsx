import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import * as Sentry from '@sentry/react'
import {
  clearPlayerDiag,
  isPlayerDiagEnabled,
  readPlayerDiag,
  setPlayerDiagEnabled,
  type DiagEntry,
} from '../playerDiagnostics'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const clockOf = (t: number) => {
  const d = new Date(t)
  const pad = (n: number, len = 2) => String(n).padStart(len, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

// Los eventos que explican un corte se resaltan: un stall, un swap que tardó en
// arrancar, o un bake que se comió el main thread.
const toneOf = (entry: DiagEntry) => {
  const gapMs = Number(entry.data?.gapMs ?? 0)
  const playMs = Number(entry.data?.playMs ?? 0)
  if (entry.tag === 'stall' || gapMs > 300 || playMs > 300) return 'text-red-300 border-red-400/30 bg-red-500/10'
  if (entry.tag.startsWith('swap')) return 'text-amber-300 border-amber-400/30 bg-amber-500/10'
  if (entry.tag.startsWith('bake') || entry.tag.startsWith('prime'))
    return 'text-sky-300 border-sky-400/30 bg-sky-500/10'
  return 'theme-text-secondary border-white/10'
}

// Diagnóstico de cortes de audio del player. Existe porque el fallo solo se reproduce
// en el dispositivo (iPhone con pantalla bloqueada, modo avión), donde no hay consola:
// el log se persiste durante la corrida y se lee aquí al desbloquear.
export default function PlayerDiagnostics() {
  const navigate = useNavigate()
  const [entries, setEntries] = useState<DiagEntry[]>(() => readPlayerDiag())
  const [enabled, setEnabled] = useState(() => isPlayerDiagEnabled())
  const [copied, setCopied] = useState(false)
  const [sentryTestSent, setSentryTestSent] = useState(false)

  const asText = useMemo(
    () =>
      entries
        .map((e) => `${clockOf(e.t)} ${e.tag}${e.data ? ` ${JSON.stringify(e.data)}` : ''}`)
        .join('\n'),
    [entries],
  )

  const summary = useMemo(() => {
    const stalls = entries.filter((e) => e.tag === 'stall')
    const swaps = entries.filter((e) => e.tag === 'swap:playing')
    const bakes = entries.filter((e) => e.tag === 'bake:done')
    const worst = (list: DiagEntry[], field: string) =>
      list.reduce((max, e) => Math.max(max, Number(e.data?.[field] ?? 0)), 0)
    return {
      stalls: stalls.length,
      worstGapMs: worst(stalls, 'gapMs'),
      swaps: swaps.length,
      worstPlayMs: worst(swaps, 'playMs'),
      bakes: bakes.length,
      worstBakeMs: worst(bakes, 'ms'),
      inPlace: swaps.filter((e) => e.data?.path === 'in-place-reload').length,
    }
  }, [entries])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(asText)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Sin permiso de portapapeles queda el textarea de abajo para copiar a mano.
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
          <h1 className="text-[22px] font-black leading-none">Diagnóstico del player</h1>
        </div>
      </div>

      <div className="px-4 mt-4 space-y-3">
        <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold">Registro activo</p>
              <p className="text-xs theme-text-secondary mt-0.5">
                Viene apagado. Enciéndelo aquí <b>antes</b> de reproducir la clase.
              </p>
            </div>
            <button
              onClick={() => {
                const next = !enabled
                setPlayerDiagEnabled(next)
                setEnabled(next)
              }}
              className={`px-3 py-2 rounded-xl font-bold text-sm ${
                enabled ? 'bg-xtreme-green text-black' : 'theme-soft theme-text-secondary'
              }`}
            >
              {enabled ? 'Activado' : 'Desactivado'}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="theme-soft rounded-lg px-2 py-2">
              <p className="theme-text-secondary">Cortes detectados</p>
              <p className="text-base font-black">{summary.stalls}</p>
              <p className="theme-text-secondary">peor: {summary.worstGapMs} ms</p>
            </div>
            <div className="theme-soft rounded-lg px-2 py-2">
              <p className="theme-text-secondary">Saltos de ventana</p>
              <p className="text-base font-black">{summary.swaps}</p>
              <p className="theme-text-secondary">peor arranque: {summary.worstPlayMs} ms</p>
            </div>
            <div className="theme-soft rounded-lg px-2 py-2">
              <p className="theme-text-secondary">Horneados</p>
              <p className="text-base font-black">{summary.bakes}</p>
              <p className="theme-text-secondary">peor: {summary.worstBakeMs} ms</p>
            </div>
            <div className="theme-soft rounded-lg px-2 py-2">
              <p className="theme-text-secondary">Saltos con recarga</p>
              <p className="text-base font-black">{summary.inPlace}</p>
              <p className="theme-text-secondary">de {summary.swaps}</p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <button
              onClick={() => setEntries(readPlayerDiag())}
              className="py-2.5 rounded-xl theme-soft font-bold text-sm flex items-center justify-center gap-1"
            >
              <Icon name="refresh" className="text-[18px]" />
              Refrescar
            </button>
            <button
              onClick={() => void copy()}
              className="py-2.5 rounded-xl bg-xtreme-green text-black font-bold text-sm flex items-center justify-center gap-1"
            >
              <Icon name="content_copy" className="text-[18px]" />
              {copied ? 'Copiado' : 'Copiar'}
            </button>
            <button
              onClick={() => {
                clearPlayerDiag()
                setEntries([])
              }}
              className="py-2.5 rounded-xl theme-soft font-bold text-sm text-red-300 flex items-center justify-center gap-1"
            >
              <Icon name="delete" className="text-[18px]" />
              Limpiar
            </button>
          </div>

          {/* Prueba de extremo a extremo de Sentry: confirma que el reporte sale del
              teléfono y llega al panel. Es un error a propósito — no rompe nada, la
              reproducción sigue. Quitar cuando ya no haga falta verificarlo. */}
          <button
            onClick={() => {
              Sentry.captureException(new Error('Prueba Sentry XTM — disparada a mano desde /debug/player'), {
                tags: { source: 'debug-button' },
                extra: {
                  userAgent: navigator.userAgent,
                  standalone: (navigator as any).standalone ?? null,
                },
              })
              setSentryTestSent(true)
              window.setTimeout(() => setSentryTestSent(false), 4000)
            }}
            className="w-full mt-2 py-2.5 rounded-xl theme-soft font-bold text-sm text-amber-300 flex items-center justify-center gap-1"
          >
            <Icon name="bug_report" className="text-[18px]" />
            {sentryTestSent ? 'Enviado — revisa el panel de Sentry' : 'Probar Sentry'}
          </button>
        </div>

        {entries.length === 0 && (
          <p className="text-sm theme-text-secondary text-center py-6">
            Sin eventos todavía. Deja el registro activado, reproduce la playlist y vuelve aquí.
          </p>
        )}

        {entries.length > 0 && (
          <>
            <textarea
              readOnly
              value={asText}
              className="w-full h-28 theme-soft border border-white/10 rounded-xl p-2 text-[10px] font-mono"
            />
            <div className="space-y-1">
              {entries
                .slice()
                .reverse()
                .map((entry, i) => (
                  <div
                    key={`${entry.t}-${i}`}
                    className={`rounded-lg border px-2 py-1.5 text-[11px] font-mono break-all ${toneOf(entry)}`}
                  >
                    <span className="opacity-70">{clockOf(entry.t)}</span> <b>{entry.tag}</b>
                    {entry.data && <span> {JSON.stringify(entry.data)}</span>}
                  </div>
                ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
