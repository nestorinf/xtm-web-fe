import { useEffect, useMemo, useState } from 'react'
import { normalizeTrackBpm } from '../utils/bpmStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type BpmEditorSheetProps = {
  open: boolean
  title?: string
  subtitle?: string
  initialBpm: number
  offsetBottomPx?: number
  onClose: () => void
  onSave: (bpm: number) => void
}

export default function BpmEditorSheet({
  open,
  title = 'Editar BPM',
  subtitle,
  initialBpm,
  offsetBottomPx = 70,
  onClose,
  onSave,
}: BpmEditorSheetProps) {
  const [value, setValue] = useState(String(initialBpm))
  const [error, setError] = useState('')
  const [entered, setEntered] = useState(false)
  const [swipeStartY, setSwipeStartY] = useState<number | null>(null)
  const [swipeOffsetY, setSwipeOffsetY] = useState(0)
  const [swipeDragging, setSwipeDragging] = useState(false)
  const [swipeClosing, setSwipeClosing] = useState(false)

  const SWIPE_CLOSE_THRESHOLD = 140
  const SWIPE_DRAG_RESISTANCE = 0.62

  useEffect(() => {
    if (!open) return
    setValue(String(initialBpm))
    setError('')
    setEntered(false)
    setSwipeStartY(null)
    setSwipeOffsetY(0)
    setSwipeDragging(false)
    setSwipeClosing(false)
    const id = window.requestAnimationFrame(() => setEntered(true))
    return () => window.cancelAnimationFrame(id)
  }, [open, initialBpm])

  const normalizedPreview = useMemo(() => normalizeTrackBpm(value.replace(',', '.')), [value])

  const handleSave = () => {
    const parsed = normalizeTrackBpm(value.replace(',', '.'))
    if (!parsed) {
      setError('Ingresa un BPM valido entre 40 y 260')
      return
    }
    onSave(parsed)
  }

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-[200] flex flex-col justify-end"
      onTouchStart={(event) => {
        if (event.touches.length !== 1) return
        setSwipeStartY(event.touches[0].clientY)
        setSwipeDragging(false)
        setSwipeClosing(false)
      }}
      onTouchMove={(event) => {
        if (event.touches.length !== 1 || swipeStartY == null) return
        const delta = event.touches[0].clientY - swipeStartY
        if (delta <= 0) {
          setSwipeOffsetY(0)
          setSwipeDragging(false)
          return
        }
        const softened = Math.pow(delta, 0.96) * SWIPE_DRAG_RESISTANCE
        setSwipeDragging(true)
        setSwipeOffsetY(softened)
      }}
      onTouchEnd={() => {
        if (!swipeDragging) {
          setSwipeStartY(null)
          return
        }
        const shouldClose = swipeOffsetY > SWIPE_CLOSE_THRESHOLD
        if (shouldClose) {
          setSwipeClosing(true)
          setSwipeOffsetY(0)
          setTimeout(() => onClose(), 240)
        } else {
          setSwipeOffsetY(0)
          setSwipeDragging(false)
          setSwipeClosing(false)
        }
        setSwipeStartY(null)
      }}
    >
      <button
        type="button"
        onClick={onClose}
        className="absolute inset-0 bg-black/60"
        aria-label="Cerrar editor de BPM"
      />
      <div
        className={`transform transition-transform duration-300 ease-out ${entered ? 'translate-y-0' : 'translate-y-full'}`}
      >
        <div
          className="relative liquid-glass-strong rounded-t-2xl p-5"
          style={{
            paddingBottom: `calc(20px + ${Math.max(0, offsetBottomPx)}px)`,
            transform: `translateY(${swipeOffsetY}px)`,
            transition: swipeDragging
              ? 'none'
              : (swipeClosing
                ? 'transform 240ms cubic-bezier(0.16, 1, 0.3, 1)'
                : 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)'),
            willChange: 'transform',
          }}
        >
          <div className="w-12 h-1 rounded-full bg-white/20 mx-auto mb-4" />
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-full bg-[#1f2530] flex items-center justify-center shrink-0">
              <Icon name="speed" className="text-xtreme-green" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-lg text-white">{title}</h3>
              {subtitle && <p className="text-sm text-gray-400 truncate">{subtitle}</p>}
            </div>
          </div>

          <div className="mt-4">
            <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">BPM</label>
            <input
              value={value}
              onChange={(e) => {
                setValue(e.target.value)
                if (error) setError('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSave()
              }}
              inputMode="numeric"
              type="number"
              min={40}
              max={260}
              step={1}
              className="w-full mt-1 bg-[#222] rounded-lg px-4 py-3 border border-gray-700 focus:border-xtreme-green outline-none text-white"
              placeholder="Ejemplo: 128"
            />
            <div className="mt-2 flex items-center justify-between">
              <p className={`text-xs ${error ? 'text-red-300' : 'text-gray-500'}`}>
                {error || 'Rango recomendado: 40 - 260 BPM'}
              </p>
              <p className="text-xs text-xtreme-green font-bold">
                {normalizedPreview ? `${normalizedPreview} BPM` : '--'}
              </p>
            </div>
          </div>

          <div className="mt-5 flex gap-3">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-3 rounded-xl bg-[#2a2a2a] text-gray-200 font-bold"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="flex-1 py-3 rounded-xl bg-xtreme-green text-black font-bold"
            >
              Guardar BPM
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
