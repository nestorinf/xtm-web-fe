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
  onClose: () => void
  onSave: (bpm: number) => void
}

export default function BpmEditorSheet({
  open,
  title = 'Editar BPM',
  subtitle,
  initialBpm,
  onClose,
  onSave,
}: BpmEditorSheetProps) {
  const [value, setValue] = useState(String(initialBpm))
  const [error, setError] = useState('')
  const [entered, setEntered] = useState(false)

  useEffect(() => {
    if (!open) return
    setValue(String(initialBpm))
    setError('')
    setEntered(false)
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
    <div className="fixed inset-0 z-[200] flex flex-col justify-end">
      <button
        type="button"
        onClick={onClose}
        className="absolute inset-0 bg-black/60"
        aria-label="Cerrar editor de BPM"
      />
      <div
        className={`relative liquid-glass-strong rounded-t-2xl p-5 transform transition-transform duration-300 ease-out ${
          entered ? 'translate-y-0' : 'translate-y-full'
        }`}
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
  )
}
