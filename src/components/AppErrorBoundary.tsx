import { Component } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import * as Sentry from '@sentry/react'
import { plog } from '../playerDiagnostics'

// Sin esto, CUALQUIER error de render deja la pantalla en blanco y sin rastro: React
// desmonta el árbol entero y no queda nada que mirar. Y como la app se usa en PWA
// instalada (sin consola, sin barra de direcciones), el reporte que llega es siempre
// "se puso en blanco", que es indistinguible de otros dos fallos con el mismo síntoma:
//
//   · recarga completa de Vite/Fast Refresh (solo en dev)  → parpadea y vuelve solo
//   · el sistema mata la pestaña por memoria               → se cierra o recarga sola
//
// Que este componente muestre algo ya es el diagnóstico: si aparece el detalle del error,
// fue un error de JS; si la pantalla se queda blanca igual, fue una de las otras dos.
//
// El error también se escribe en el diagnóstico del player para poder leerlo en
// /debug/player desde el propio teléfono.

type Props = { children: ReactNode }
type State = { error: Error | null; info: string | null }

export default class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null, info: null }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // El stack de componentes es lo que dice QUÉ vista reventó; el stack de JS solo dice
    // en qué función. Se recortan porque el diagnóstico vive en localStorage y tiene cuota.
    const componentStack = (info?.componentStack || '').trim().split('\n').slice(0, 12).join('\n')
    this.setState({ info: componentStack })
    plog('render:error', {
      message: String(error?.message || error),
      stack: String(error?.stack || '').split('\n').slice(0, 6).join('\n'),
      componentStack,
      hidden: typeof document !== 'undefined' ? document.hidden : null,
    })
    // También a consola, para cuando SÍ hay inspector conectado.
    console.error('[AppErrorBoundary]', error, componentStack)
    // Y a Sentry, para ver los errores del resto de los usuarios y no solo los
    // que se reproducen a mano. El diagnóstico local de arriba se mantiene: es
    // el que sirve en la PWA instalada, sin consola y a veces sin red.
    Sentry.captureException(error, {
      contexts: { react: { componentStack } },
      tags: { source: 'AppErrorBoundary' },
    })
  }

  render() {
    const { error, info } = this.state
    if (!error) return this.props.children

    return (
      <div className="min-h-screen w-full bg-[#0b1120] text-white p-5 overflow-y-auto">
        <div className="max-w-xl mx-auto space-y-4">
          <div>
            <h1 className="text-lg font-bold">La pantalla falló al dibujarse</h1>
            <p className="text-sm text-white/60 mt-1">
              La reproducción puede seguir sonando. Este detalle queda guardado en el
              diagnóstico del player.
            </p>
          </div>

          <div className="rounded-lg bg-black/40 border border-white/10 p-3">
            <p className="text-xs uppercase tracking-wide text-white/40 mb-1">Error</p>
            <p className="text-sm font-mono break-words">{String(error.message || error)}</p>
          </div>

          {info && (
            <div className="rounded-lg bg-black/40 border border-white/10 p-3">
              <p className="text-xs uppercase tracking-wide text-white/40 mb-1">Componente</p>
              <pre className="text-[11px] font-mono whitespace-pre-wrap break-words text-white/70">{info}</pre>
            </div>
          )}

          <div className="flex gap-2">
            {/* Reintentar re-monta el árbol sin recargar: si el error fue por un dato
                puntual (una pista rara en los resultados), la app vuelve sin perder la
                reproducción, que vive en el store y en el elemento <audio>. */}
            <button
              type="button"
              onClick={() => this.setState({ error: null, info: null })}
              className="flex-1 py-2.5 rounded-lg bg-[#1c2535] text-xtreme-blue font-semibold text-sm"
            >
              Reintentar
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="flex-1 py-2.5 rounded-lg bg-white/10 font-semibold text-sm"
            >
              Recargar
            </button>
          </div>
        </div>
      </div>
    )
  }
}
