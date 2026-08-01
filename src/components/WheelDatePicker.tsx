import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

// Alto de cada fila y filas visibles. El relleno superior/inferior es lo que permite
// centrar el primer y el último elemento en la fila resaltada.
const ITEM_H = 40
const VISIBLE = 7
const PAD = ITEM_H * Math.floor(VISIBLE / 2)

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

const daysInMonth = (year: number, month: number) => new Date(year, month + 1, 0).getDate()

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())

const pad2 = (n: number) => String(n).padStart(2, '0')

// Sin `export`: solo se usa acá dentro, y exportar una función no-componente desde un
// módulo de componentes rompe Fast Refresh (escala a recarga completa de página, que en
// dev se ve como un parpadeo en blanco y corta la reproducción). Si en algún momento hace
// falta afuera, se muda a `utils/` en vez de exportarse desde acá.
const formatWheelDate = (date: Date | null): string =>
  date && !Number.isNaN(date.getTime())
    ? `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()}`
    : ''

type WheelItem = { value: number; label: string }

// Una columna. El scroll nativo con scroll-snap hace el trabajo pesado: se siente
// como una rueda en móvil sin librerías ni listeners de gestos.
function Wheel({
  items,
  value,
  onChange,
  ariaLabel,
}: {
  items: WheelItem[]
  value: number
  onChange: (value: number) => void
  ariaLabel: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Un scroll disparado por código no debe volver a emitir onChange: sin este guard
  // el centrado inicial y la corrección al recortar días entran en bucle.
  const programmatic = useRef(false)
  const selectedIndex = Math.max(0, items.findIndex((i) => i.value === value))
  const [activeIndex, setActiveIndex] = useState(selectedIndex)

  const scrollToIndex = (index: number, smooth: boolean) => {
    const el = ref.current
    if (!el) return
    programmatic.current = true
    el.scrollTo({ top: index * ITEM_H, behavior: smooth ? 'smooth' : 'auto' })
    // Se libera tras el asentamiento; 'smooth' no avisa cuándo termina.
    window.setTimeout(() => {
      programmatic.current = false
    }, smooth ? 320 : 60)
  }

  // Centrar en el valor actual al abrir y cuando cambia desde fuera (p. ej. el día
  // se recorta al pasar a un mes más corto).
  useLayoutEffect(() => {
    setActiveIndex(selectedIndex)
    scrollToIndex(selectedIndex, false)
  }, [selectedIndex, items.length])

  const handleScroll = () => {
    const el = ref.current
    if (!el) return
    const index = Math.round(el.scrollTop / ITEM_H)
    // El índice activo se actualiza en vivo para que el desvanecido siga al dedo.
    setActiveIndex(Math.max(0, Math.min(items.length - 1, index)))
    if (programmatic.current) return
    if (settleTimer.current) clearTimeout(settleTimer.current)
    settleTimer.current = setTimeout(() => {
      const settled = Math.max(0, Math.min(items.length - 1, Math.round(el.scrollTop / ITEM_H)))
      const item = items[settled]
      if (item && item.value !== value) onChange(item.value)
    }, 90)
  }

  useEffect(() => () => {
    if (settleTimer.current) clearTimeout(settleTimer.current)
  }, [])

  return (
    <div className="relative flex-1 min-w-0" style={{ height: VISIBLE * ITEM_H }}>
      {/* Fila resaltada: va detrás del texto y no intercepta el scroll. */}
      <div
        aria-hidden
        className="absolute left-0 right-0 rounded-xl theme-soft pointer-events-none"
        style={{ top: PAD, height: ITEM_H }}
      />
      <div
        ref={ref}
        role="listbox"
        aria-label={ariaLabel}
        onScroll={handleScroll}
        className="absolute inset-0 overflow-y-auto no-scrollbar snap-y snap-mandatory overscroll-contain"
        style={{ paddingTop: PAD, paddingBottom: PAD, scrollbarWidth: 'none' }}
      >
        {items.map((item, i) => {
          const distance = Math.abs(i - activeIndex)
          const opacity = distance === 0 ? 1 : distance === 1 ? 0.5 : distance === 2 ? 0.25 : 0.1
          return (
            <button
              key={item.value}
              type="button"
              role="option"
              aria-selected={item.value === value}
              onClick={() => {
                scrollToIndex(i, true)
                if (item.value !== value) onChange(item.value)
              }}
              className="w-full snap-center flex items-center justify-center text-base font-semibold transition-opacity"
              style={{ height: ITEM_H, opacity }}
            >
              {item.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

type Props = {
  /** Fecha seleccionada. `null` = sin fecha. */
  value: Date | null
  onChange: (date: Date | null) => void
  minDate?: Date | null
  maxDate?: Date | null
  placeholder?: string
  /** Muestra el botón "Limpiar" para volver a sin fecha. */
  clearable?: boolean
  disabled?: boolean
  /** Clases del disparador, para conservar el estilo de cada formulario. */
  className?: string
  invalid?: boolean
}

// Selector de fecha en ruedas (día / mes / año), pensado para móvil: reemplaza al
// calendario de react-datepicker, cuya cuadrícula obliga a apuntar a celdas pequeñas.
// Se abre en una hoja inferior y solo confirma al pulsar "Listo", así que arrastrar
// las ruedas no dispara cambios a medias en el formulario.
export default function WheelDatePicker({
  value,
  onChange,
  minDate,
  maxDate,
  placeholder = 'Seleccionar fecha',
  clearable = false,
  disabled = false,
  className = '',
  invalid = false,
}: Props) {
  const [open, setOpen] = useState(false)

  const min = minDate ? startOfDay(minDate) : null
  const max = maxDate ? startOfDay(maxDate) : null

  // Borrador interno: las ruedas mueven esto y el formulario solo se entera al confirmar.
  const initial = value && !Number.isNaN(value.getTime()) ? startOfDay(value) : null
  const fallback = useMemo(() => {
    const today = startOfDay(new Date())
    if (min && today < min) return min
    if (max && today > max) return max
    return today
  }, [min?.getTime(), max?.getTime()])

  const [draft, setDraft] = useState(initial || fallback)

  useEffect(() => {
    if (open) setDraft(initial || fallback)
  }, [open])

  const years = useMemo(() => {
    const currentYear = new Date().getFullYear()
    const from = min ? min.getFullYear() : currentYear - 100
    const to = max ? max.getFullYear() : currentYear + 20
    const list: WheelItem[] = []
    for (let y = from; y <= Math.max(from, to); y += 1) list.push({ value: y, label: String(y) })
    return list
  }, [min?.getTime(), max?.getTime()])

  // Meses y días se recortan según min/max: así la rueda nunca ofrece una fecha
  // inválida y no hace falta avisar del error después de elegirla.
  const months = useMemo(() => {
    const y = draft.getFullYear()
    const from = min && y === min.getFullYear() ? min.getMonth() : 0
    const to = max && y === max.getFullYear() ? max.getMonth() : 11
    return MONTHS.slice(from, to + 1).map((label, i) => ({ value: from + i, label }))
  }, [draft.getFullYear(), min?.getTime(), max?.getTime()])

  const days = useMemo(() => {
    const y = draft.getFullYear()
    const m = draft.getMonth()
    const from = min && y === min.getFullYear() && m === min.getMonth() ? min.getDate() : 1
    const to =
      max && y === max.getFullYear() && m === max.getMonth() ? max.getDate() : daysInMonth(y, m)
    const list: WheelItem[] = []
    for (let d = from; d <= Math.max(from, to); d += 1) list.push({ value: d, label: pad2(d) })
    return list
  }, [draft.getFullYear(), draft.getMonth(), min?.getTime(), max?.getTime()])

  // Reencaja el borrador dentro de los rangos permitidos tras mover cualquier rueda
  // (cambiar a un mes más corto, o a un año que estrecha los límites).
  const commitDraft = (year: number, month: number, day: number) => {
    const clampedMonth = Math.min(
      Math.max(month, min && year === min.getFullYear() ? min.getMonth() : 0),
      max && year === max.getFullYear() ? max.getMonth() : 11,
    )
    const lastDay = daysInMonth(year, clampedMonth)
    const lowDay =
      min && year === min.getFullYear() && clampedMonth === min.getMonth() ? min.getDate() : 1
    const highDay =
      max && year === max.getFullYear() && clampedMonth === max.getMonth()
        ? max.getDate()
        : lastDay
    const clampedDay = Math.min(Math.max(day, lowDay), Math.min(highDay, lastDay))
    setDraft(new Date(year, clampedMonth, clampedDay))
  }

  const label = formatWheelDate(value)

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className={`w-full flex items-center gap-2 text-left disabled:opacity-50 ${className}`}
      >
        <Icon name="calendar_today" className="text-base theme-text-secondary shrink-0" />
        <span className={`flex-1 min-w-0 truncate ${label ? '' : 'theme-text-muted'}`}>
          {label || placeholder}
        </span>
        {invalid && <Icon name="error_outline" className="text-base text-red-400 shrink-0" />}
      </button>

      {open && (
        <div className="fixed inset-0 z-[400] flex items-end justify-center bg-black/60 backdrop-blur-[2px]">
          {/* Cerrar tocando fuera equivale a cancelar: no se toca el valor original. */}
          <button
            type="button"
            aria-label="Cerrar"
            className="absolute inset-0 cursor-default"
            onClick={() => setOpen(false)}
          />
          {/* El relleno inferior libra la barra de navegación fija: sin él los botones
              quedaban debajo del menú. Mismo valor que las otras hojas de la app. */}
          <div className="relative w-full max-w-md theme-surface border-t border-white/15 rounded-t-2xl p-4 pb-[calc(max(env(safe-area-inset-bottom),12px)+76px)] max-h-[85dvh] overflow-y-auto">
            <div className="flex items-center justify-between gap-2">
              <p className="text-base font-extrabold">Seleccionar fecha</p>
              <p className="text-sm font-semibold theme-text-secondary">{formatWheelDate(draft)}</p>
            </div>

            <div className="mt-3 flex gap-2">
              <Wheel
                ariaLabel="Día"
                items={days}
                value={draft.getDate()}
                onChange={(d) => commitDraft(draft.getFullYear(), draft.getMonth(), d)}
              />
              <Wheel
                ariaLabel="Mes"
                items={months}
                value={draft.getMonth()}
                onChange={(m) => commitDraft(draft.getFullYear(), m, draft.getDate())}
              />
              <Wheel
                ariaLabel="Año"
                items={years}
                value={draft.getFullYear()}
                onChange={(y) => commitDraft(y, draft.getMonth(), draft.getDate())}
              />
            </div>

            <div className="mt-4 flex gap-2">
              {clearable && (
                <button
                  type="button"
                  onClick={() => {
                    onChange(null)
                    setOpen(false)
                  }}
                  className="flex-1 theme-soft border border-white/15 rounded-xl px-3 py-2.5 text-sm font-bold text-red-300"
                >
                  Limpiar
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="flex-1 theme-soft border border-white/15 rounded-xl px-3 py-2.5 text-sm font-semibold"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  onChange(draft)
                  setOpen(false)
                }}
                className="flex-1 bg-xtreme-green text-black rounded-xl px-3 py-2.5 text-sm font-bold"
              >
                Listo
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
