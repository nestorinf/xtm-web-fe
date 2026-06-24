import { useRef, useState } from 'react'
import DatePicker from 'react-datepicker'
import 'react-datepicker/dist/react-datepicker.css'
import {
  type PromotionEditorState,
  parseDateInputValue,
  formatDateInputValue,
  toStartOfDay,
  normalizePromotionPriceInput,
  formatPromotionPrice,
  compressPromotionCover,
} from '../utils/promotionHelpers'
import { formatCurrencySelectorLabel, type CurrencyItem } from '../stores/libraryStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type ToggleProps = {
  checked: boolean
  onChange: (val: boolean) => void
  disabled?: boolean
}

function Toggle({ checked, onChange, disabled }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-200 focus:outline-none disabled:opacity-40 ${
        checked ? 'bg-xtreme-green' : 'bg-white/15'
      }`}
    >
      <span
        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform duration-200 ${
          checked ? 'translate-x-5' : 'translate-x-0.5'
        }`}
      />
    </button>
  )
}

export type PromotionEditorErrors = {
  title?: string
  cover?: string
  price?: string
  releaseDate?: string
  currencyId?: string
}

type Props = {
  editor: PromotionEditorState
  saving: boolean
  errors?: PromotionEditorErrors
  hasMiniPlayer?: boolean
  currencies?: CurrencyItem[]
  onClose: () => void
  onChange: (patch: Partial<PromotionEditorState>) => void
  onSave: () => void
  onStopPromotion?: () => void
  onToast?: (msg: string) => void
}

export default function PromotionEditorSheet({
  editor,
  saving,
  errors,
  hasMiniPlayer = false,
  currencies = [],
  onClose,
  onChange,
  onSave,
  onStopPromotion,
  onToast,
}: Props) {
  const [swipeY, setSwipeY] = useState(0)
  const [dragging, setDragging] = useState(false)
  const startYRef = useRef<number | null>(null)

  const todayDate = toStartOfDay(new Date())
  const tomorrowDate = new Date(todayDate)
  tomorrowDate.setDate(tomorrowDate.getDate() + 1)

  const onTouchStart = (e: React.TouchEvent) => {
    startYRef.current = e.touches[0]?.clientY ?? null
    setDragging(true)
  }
  const onTouchMove = (e: React.TouchEvent) => {
    const start = startYRef.current
    if (start == null) return
    const el = e.currentTarget as HTMLDivElement
    const dy = (e.touches[0]?.clientY ?? start) - start
    if (dy <= 0 || el.scrollTop > 0) { if (swipeY !== 0) setSwipeY(0); return }
    setSwipeY(Math.min(dy, 260))
  }
  const onTouchEnd = () => {
    const offset = swipeY
    setDragging(false)
    setSwipeY(0)
    startYRef.current = null
    if (offset > 110) onClose()
  }

  const handleCoverChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const compressed = await compressPromotionCover(file)
      const preview = URL.createObjectURL(compressed)
      onChange({ coverFile: compressed, coverPreview: preview })
    } catch {
      onToast?.('No se pudo procesar imagen de cover')
    }
  }

  const isEdit = editor.mode === 'edit'
  const canStop = isEdit && (editor.propagate || editor.active) && !!editor.promotionId
  const pb = hasMiniPlayer
    ? 'calc(max(env(safe-area-inset-bottom),12px) + 140px)'
    : 'calc(max(env(safe-area-inset-bottom),12px) + 76px)'

  return (
    <div className="fixed inset-x-0 bottom-0 top-[56px] z-[270] flex flex-col justify-end">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div
        className="relative liquid-glass-strong rounded-t-2xl px-5 pt-2 max-h-[80vh] overflow-y-auto no-scrollbar overscroll-contain"
        style={{
          paddingBottom: pb,
          transform: `translateY(${swipeY}px)`,
          transition: dragging ? 'none' : 'transform 200ms ease-out',
        }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
      >
        {/* Handle */}
        <div className="mx-auto mb-2 h-1.5 w-10 rounded-full bg-white/25" />

        {/* Header */}
        <div className="flex items-center justify-between mb-4">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-wider text-xtreme-green">
              {isEdit ? 'Editar promoción' : 'Nueva promoción'}
            </span>
            <h3 className="font-bold text-lg leading-tight">Configura la promoción</h3>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-full theme-soft flex items-center justify-center shrink-0" aria-label="Cerrar">
            <Icon name="close" className="text-[18px]" />
          </button>
        </div>

        {/* Cover + Título */}
        <div className="flex gap-3 items-start mb-4">
          <label className="cursor-pointer shrink-0">
            <div className="w-16 h-16 rounded-lg overflow-hidden theme-soft border border-gray-800 flex items-center justify-center">
              {editor.coverPreview
                ? <img src={editor.coverPreview} alt="Cover" className="w-full h-full object-cover" />
                : <Icon name="add_photo_alternate" className="text-xtreme-green text-2xl" />
              }
            </div>
            <p className="text-[10px] text-gray-500 text-center mt-1">Cover *</p>
            <input type="file" accept="image/*" className="hidden" onChange={handleCoverChange} />
            {errors?.cover && (
              <p className="text-[10px] text-red-400 mt-1 text-center max-w-[64px]">{errors.cover}</p>
            )}
          </label>
          <div className="flex-1">
            <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Título *</label>
            <input
              autoFocus
              value={editor.title}
              onChange={(e) => onChange({ title: e.target.value })}
              placeholder="Título de la promoción"
              className={`w-full mt-1 bg-[#222] rounded-lg px-4 py-3 border outline-none mb-1 ${
                errors?.title ? 'border-red-500' : 'border-gray-700 focus:border-xtreme-green'
              }`}
            />
            {errors?.title && <p className="text-[11px] text-red-400 mb-1">{errors.title}</p>}
            {editor.coverPreview && (
              <button type="button" onClick={() => onChange({ coverFile: null, coverPreview: '' })} className="text-[10px] text-gray-500 hover:text-red-400">
                Quitar cover
              </button>
            )}
          </div>
        </div>

        {/* Precio */}
        <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">
          Precio {!editor.isPublicFolder && '*'}
        </label>
        <div className="relative mt-1 mb-1">
          <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">$</span>
          <input
            type="text"
            inputMode="decimal"
            value={editor.isPublicFolder ? '0.00' : editor.priceNow}
            disabled={editor.isPublicFolder}
            onChange={(e) => onChange({ priceNow: normalizePromotionPriceInput(e.target.value) })}
            onBlur={() => onChange({ priceNow: formatPromotionPrice(editor.priceNow) })}
            placeholder="0.00"
            className={`w-full bg-[#222] rounded-lg pl-8 pr-4 py-3 border outline-none disabled:opacity-60 disabled:cursor-not-allowed ${
              errors?.price ? 'border-red-500' : 'border-gray-700 focus:border-xtreme-green'
            }`}
          />
        </div>
        {editor.isPublicFolder && (
          <p className="text-[11px] text-gray-500 mb-3">Carpeta pública: se entrega gratis a todos los instructores.</p>
        )}
        {errors?.price && <p className="text-[11px] text-red-400 mb-3">{errors.price}</p>}

        {/* Moneda */}
        {!editor.isPublicFolder && (
          <>
            <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Moneda *</label>
            <select
              value={editor.currencyId}
              onChange={(e) => onChange({ currencyId: e.target.value })}
              className={`w-full mt-1 mb-1 bg-[#222] rounded-lg px-4 py-3 border outline-none ${
                errors?.currencyId ? 'border-red-500' : 'border-gray-700 focus:border-xtreme-green'
              }`}
            >
              <option value="">Selecciona una moneda</option>
              {currencies.map((c) => (
                <option key={c.id} value={c.id}>{formatCurrencySelectorLabel(c)}</option>
              ))}
            </select>
            {errors?.currencyId && <p className="text-[11px] text-red-400 mb-3">{errors.currencyId}</p>}
          </>
        )}
        {!errors?.price && !errors?.currencyId && !editor.isPublicFolder && <div className="mb-4" />}

        {/* Fechas */}
        <div className="grid grid-cols-2 gap-3 mb-4">
          <div>
            <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Lanzamiento *</label>
            <DatePicker
              selected={parseDateInputValue(editor.releaseDate)}
              onChange={(date) => onChange({ releaseDate: formatDateInputValue(date as Date | null) })}
              dateFormat="yyyy-MM-dd"
              minDate={todayDate}
              showMonthDropdown
              showYearDropdown
              dropdownMode="select"
              className="w-full mt-1 bg-[#222] rounded-lg px-3 py-2.5 border border-gray-700 focus:border-xtreme-green outline-none text-white"
              calendarClassName="xtm-datepicker theme-surface border border-white/10"
              popperClassName="z-[290]"
              autoComplete="off"
            />
            {errors?.releaseDate && <p className="text-[11px] text-red-400 mt-1">{errors.releaseDate}</p>}
          </div>
          <div>
            <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Fin (opcional)</label>
            <DatePicker
              selected={parseDateInputValue(editor.endDate)}
              onChange={(date) => onChange({ endDate: formatDateInputValue(date as Date | null) })}
              dateFormat="yyyy-MM-dd"
              minDate={tomorrowDate}
              showMonthDropdown
              showYearDropdown
              dropdownMode="select"
              isClearable
              placeholderText="Sin fecha"
              className="w-full mt-1 bg-[#222] rounded-lg px-3 py-2.5 border border-gray-700 focus:border-xtreme-green outline-none text-white"
              calendarClassName="xtm-datepicker theme-surface border border-white/10"
              popperClassName="z-[290]"
              autoComplete="off"
            />
            {!!editor.endDate && (
              <button type="button" onClick={() => onChange({ endDate: '' })} className="mt-1 inline-flex items-center gap-1 text-[11px] text-gray-500 hover:text-gray-300">
                <Icon name="event_busy" className="text-[13px]" /> Limpiar
              </button>
            )}
          </div>
        </div>

        {/* Toggles */}
        <div className="space-y-2 mb-4">
          <label className="flex items-center justify-between rounded-xl border border-white/10 px-3 py-2.5 theme-soft">
            <span className="text-sm font-semibold">Propagar</span>
            <Toggle checked={editor.propagate} onChange={(val) => onChange({ propagate: val })} />
          </label>
          {isEdit && (
            <label className="flex items-center justify-between rounded-xl border border-white/10 px-3 py-2.5 theme-soft">
              <span className="text-sm font-semibold">Activa</span>
              <Toggle checked={editor.active} onChange={(val) => onChange({ active: val })} />
            </label>
          )}
        </div>

        {/* Detener */}
        {canStop && onStopPromotion && (
          <button
            onClick={onStopPromotion}
            className="w-full mb-4 rounded-xl border border-red-400/40 bg-red-500/10 text-red-200 text-sm font-bold py-2.5 flex items-center justify-center gap-2"
          >
            <Icon name="stop_circle" className="text-[18px]" />
            Dejar de promocionar
          </button>
        )}

        <p className="text-[11px] text-gray-500 mb-3">* Campos obligatorios</p>

        {/* Botones */}
        <div className="grid grid-cols-2 gap-2">
          <button onClick={onClose} className="w-full theme-soft text-white font-bold py-3 rounded-xl">
            Cerrar
          </button>
          <button
            onClick={onSave}
            disabled={saving}
            className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-60 flex items-center justify-center gap-1.5"
          >
            {saving ? <><Icon name="autorenew" className="text-[16px] animate-spin" />Guardando…</> : <><Icon name="check" className="text-[16px]" />{isEdit ? 'Guardar' : 'Crear'}</>}
          </button>
        </div>
      </div>
    </div>
  )
}
