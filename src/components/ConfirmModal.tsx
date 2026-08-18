import { useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'

// Modal de confirmación reutilizable que REEMPLAZA a `window.confirm()`.
//
// Se expone como una función imperativa `confirmDialog(...)` que devuelve una Promise<boolean>,
// para que el reemplazo de los `window.confirm` sea casi 1:1:
//   if (!window.confirm(msg)) return   →   if (!(await confirmDialog(msg))) return
//
// Es autocontenido: monta su propio nodo en `document.body` con un `createRoot` aparte, así no
// necesita un Provider en el árbol ni tocar `main.tsx`. Cada llamada crea y destruye su root.

export type ConfirmOptions = {
  /** Texto principal (la pregunta). Acepta el string suelto que usaba `window.confirm`. */
  message: string
  /** Título del modal. Por defecto "Confirmar acción". */
  title?: string
  /** Texto del botón de aceptar. Por defecto "Aceptar". */
  confirmLabel?: string
  /** Texto del botón de cancelar. Por defecto "Cancelar". */
  cancelLabel?: string
  /** Si es una acción destructiva (eliminar), pinta el botón de aceptar en rojo. */
  danger?: boolean
}

type ConfirmModalProps = ConfirmOptions & {
  onResolve: (result: boolean) => void
}

function ConfirmModal({
  message,
  title = 'Confirmar acción',
  confirmLabel = 'Aceptar',
  cancelLabel = 'Cancelar',
  danger = false,
  onResolve,
}: ConfirmModalProps) {
  const [closing, setClosing] = useState(false)

  // Escape = cancelar, Enter = aceptar. Mismo comportamiento que un diálogo nativo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onResolve(false)
      else if (e.key === 'Enter') onResolve(true)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onResolve])

  return (
    <div
      className={`fixed inset-0 z-[1300] bg-black/60 backdrop-blur-[2px] px-4 py-6 flex items-center justify-center ${closing ? 'opacity-0' : ''}`}
      onClick={() => onResolve(false)}
    >
      <div
        className="w-full max-w-md theme-surface border border-white/15 rounded-2xl p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-lg font-extrabold">{title}</h3>
        <p className="mt-2 text-sm theme-text-secondary whitespace-pre-line">{message}</p>
        <div className="mt-4 flex gap-2">
          <button
            onClick={() => onResolve(false)}
            className="flex-1 theme-soft border border-white/15 rounded-lg px-3 py-2 text-sm font-semibold"
          >
            {cancelLabel}
          </button>
          <button
            onClick={() => {
              setClosing(true)
              onResolve(true)
            }}
            className={`flex-1 rounded-lg px-3 py-2 text-sm font-bold ${
              danger
                ? 'theme-soft border border-red-400/40 text-red-300'
                : 'btn-base btn-primary'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * Muestra el modal de confirmación y resuelve `true` (aceptar) o `false` (cancelar/cerrar).
 *
 * Acepta un string (compatible con el uso de `window.confirm`) o un objeto de opciones.
 */
export function confirmDialog(options: string | ConfirmOptions): Promise<boolean> {
  const opts: ConfirmOptions = typeof options === 'string' ? { message: options } : options

  return new Promise<boolean>((resolve) => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    let root: Root | null = createRoot(host)

    const cleanup = (result: boolean) => {
      resolve(result)
      // Desmontar en un microtask: desmontar dentro del propio render/handler lanza warning.
      queueMicrotask(() => {
        root?.unmount()
        root = null
        host.remove()
      })
    }

    root.render(<ConfirmModal {...opts} onResolve={cleanup} />)
  })
}

export default ConfirmModal
