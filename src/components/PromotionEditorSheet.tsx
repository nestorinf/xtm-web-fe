import { useEffect, useRef, useState } from 'react'
import DatePicker from 'react-datepicker'
import 'react-datepicker/dist/react-datepicker.css'
import {
  type PromotionEditorState,
  parseDateInputValue,
  formatDateInputValue,
  toStartOfDay,
  compressPromotionCover,
  formatAmount,
} from '../utils/promotionHelpers'
import { type CurrencyItem, type PromotionTypeItem, type PromotionPriceConfigItem } from '../stores/libraryStore'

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
  currencyIds?: string
  promotionTypeId?: string
}

type Props = {
  editor: PromotionEditorState
  saving: boolean
  errors?: PromotionEditorErrors
  hasMiniPlayer?: boolean
  currencies?: CurrencyItem[]
  promotionTypes?: PromotionTypeItem[]
  promotionPriceConfigs?: PromotionPriceConfigItem[]
  // Edición acotada (desde el Centro de Promociones): solo precio, monedas y
  // fecha de lanzamiento son editables — título, cover, fecha de fin,
  // propagar/activa y "Detener" quedan fuera de este flujo.
  restrictToPricing?: boolean
  // Solo quien tenga dj_master_access puede anular (Admin/Root/DJ master) —
  // ni el DJ dueño normal, mismo criterio que aprobar/rechazar/liberar.
  canVoid?: boolean
  onClose: () => void
  onChange: (patch: Partial<PromotionEditorState>) => void
  onSave: () => void
  onStopPromotion?: () => void
  onVoidPromotion?: (reason: string) => Promise<void> | void
  onToast?: (msg: string) => void
}

export default function PromotionEditorSheet({
  editor,
  saving,
  errors,
  hasMiniPlayer = false,
  promotionTypes = [],
  promotionPriceConfigs = [],
  restrictToPricing = false,
  canVoid = false,
  onClose,
  onChange,
  onSave,
  onStopPromotion,
  onVoidPromotion,
  onToast,
}: Props) {
  const [swipeY, setSwipeY] = useState(0)
  const [dragging, setDragging] = useState(false)
  const startYRef = useRef<number | null>(null)
  const [voidModalOpen, setVoidModalOpen] = useState(false)
  const [voidReason, setVoidReason] = useState('')
  const [voidSubmitting, setVoidSubmitting] = useState(false)
  const [voidError, setVoidError] = useState('')

  const selectedTypeConfigs = promotionPriceConfigs.filter(
    (c) => c.active && c.promotionTypeId === editor.promotionTypeId
  )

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

  const handleVoidSubmit = async () => {
    const reason = voidReason.trim()
    if (!reason) {
      setVoidError('Indica el motivo de la anulación')
      return
    }
    setVoidSubmitting(true)
    setVoidError('')
    try {
      await onVoidPromotion?.(reason)
      setVoidModalOpen(false)
      setVoidReason('')
    } catch (e: any) {
      setVoidError(e?.message || 'No se pudo anular la promoción')
    } finally {
      setVoidSubmitting(false)
    }
  }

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
            <h3 className="font-bold text-lg leading-tight">{isEdit ? 'Editar promoción' : 'Configura la promoción'}</h3>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-full theme-soft flex items-center justify-center shrink-0" aria-label="Cerrar">
            <Icon name="close" className="text-[18px]" />
          </button>
        </div>

        {restrictToPricing && (
          <>
            <p className="text-[11px] text-gray-500 mb-3">
              Solo puedes modificar el título, el precio, la fecha de lanzamiento y las monedas que acepta.
            </p>
            <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Título *</label>
            <input
              autoFocus
              value={editor.title}
              onChange={(e) => onChange({ title: e.target.value })}
              placeholder="Título de la promoción"
              className={`w-full mt-1 mb-1 bg-[#222] rounded-lg px-4 py-3 border outline-none ${
                errors?.title ? 'border-red-500' : 'border-gray-700 focus:border-xtreme-green'
              }`}
            />
            {errors?.title && <p className="text-[11px] text-red-400 mb-3">{errors.title}</p>}
            {!errors?.title && <div className="mb-3" />}
          </>
        )}

        {/* Cover + Título */}
        {!restrictToPricing && (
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
        )}

        {/* Precio: carpeta pública siempre gratis; privada se resuelve por Tipo de promoción */}
        {editor.isPublicFolder ? (
          <>
            <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Precio</label>
            <div className="relative mt-1 mb-1">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-bold">$</span>
              <input
                type="text"
                value="0,00"
                disabled
                className="w-full bg-[#222] rounded-lg pl-8 pr-4 py-3 border border-gray-700 outline-none disabled:opacity-60 disabled:cursor-not-allowed"
              />
            </div>
            <p className="text-[11px] text-gray-500 mb-3">Carpeta pública: se entrega gratis a todos los instructores.</p>
          </>
        ) : (
          <>
            <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Tipo de promoción *</label>
            <select
              value={editor.promotionTypeId}
              onChange={(e) => onChange({ promotionTypeId: e.target.value })}
              className={`w-full mt-1 mb-1 bg-[#222] rounded-lg px-4 py-3 border outline-none ${
                errors?.promotionTypeId ? 'border-red-500' : 'border-gray-700 focus:border-xtreme-green'
              }`}
            >
              <option value="">Selecciona un tipo…</option>
              {promotionTypes.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
            {errors?.promotionTypeId && <p className="text-[11px] text-red-400 mt-1">{errors.promotionTypeId}</p>}
            {editor.promotionTypeId && selectedTypeConfigs.length > 0 && (
              <div className="mt-2 mb-3 flex flex-wrap gap-1.5">
                {selectedTypeConfigs.map((c) => (
                  <span key={c.id} className="px-2 py-0.5 rounded-full text-xs font-bold bg-xtreme-green/15 border border-xtreme-green/30 text-xtreme-green">
                    {c.currency?.iso4217}: ${formatAmount(c.amount)}
                  </span>
                ))}
              </div>
            )}
            {editor.promotionTypeId && selectedTypeConfigs.length === 0 && (
              <p className="text-[11px] text-amber-400 mt-1 mb-3">Este tipo no tiene precios configurados todavía.</p>
            )}
            {!editor.promotionTypeId && !errors?.promotionTypeId && <div className="mb-3" />}
          </>
        )}

        {/* Fechas */}
        <div className={restrictToPricing ? 'mb-4' : 'grid grid-cols-2 gap-3 mb-4'}>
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
              className="w-full mt-1 theme-surface rounded-lg px-3 py-2.5 border focus:border-xtreme-green outline-none"
              calendarClassName="xtm-datepicker theme-surface border border-white/10"
              popperClassName="z-[290]"
              autoComplete="off"
            />
            {errors?.releaseDate && <p className="text-[11px] text-red-400 mt-1">{errors.releaseDate}</p>}
          </div>
          {!restrictToPricing && (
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
                className="w-full mt-1 theme-surface rounded-lg px-3 py-2.5 border focus:border-xtreme-green outline-none"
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
          )}
        </div>

        {/* Toggles */}
        {!restrictToPricing && (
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
        )}

        {/* Detener */}
        {!restrictToPricing && canStop && onStopPromotion && (
          <button
            onClick={onStopPromotion}
            className="w-full mb-3 rounded-xl border border-red-400/40 bg-red-500/10 text-red-200 text-sm font-bold py-2.5 flex items-center justify-center gap-2"
          >
            <Icon name="stop_circle" className="text-[18px]" />
            Dejar de promocionar
          </button>
        )}

        {/* Anular: distinto de "Detener" — libera la carpeta para poder crear
            una nueva promoción sobre ella. Exige dj_master_access. */}
        {isEdit && canVoid && onVoidPromotion && !!editor.promotionId && (
          <button
            onClick={() => { setVoidModalOpen(true); setVoidError(''); setVoidReason('') }}
            className="w-full mb-4 rounded-xl border border-red-500/60 bg-red-600/15 text-red-300 text-sm font-bold py-2.5 flex items-center justify-center gap-2"
          >
            <Icon name="cancel" className="text-[18px]" />
            Anular promoción
          </button>
        )}

        <p className="text-[11px] text-gray-500 mb-3">* Campos obligatorios</p>

        {/* Botones */}
        <div className="grid grid-cols-2 gap-2">
          <button onClick={onClose} className="w-full theme-soft theme-text-primary font-bold py-3 rounded-xl">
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

      {voidModalOpen && (
        <div className="fixed inset-0 z-[300] flex items-center justify-center px-4">
          <div className="absolute inset-0 bg-black/60" onClick={() => !voidSubmitting && setVoidModalOpen(false)} />
          <div className="relative w-full sm:max-w-sm max-h-[85dvh] overflow-y-auto liquid-glass-strong rounded-2xl border border-white/10 p-5">
            <h4 className="font-bold text-lg mb-1">Anular promoción</h4>
            <p className="text-xs text-gray-400 mb-3">
              Esta acción no se puede deshacer. La carpeta quedará libre para crear una nueva promoción sobre ella.
              Quienes ya hayan comprado y recibido la pista conservan su acceso — no se les quita nada.
            </p>
            <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Motivo *</label>
            <textarea
              autoFocus
              value={voidReason}
              onChange={(e) => { setVoidReason(e.target.value); setVoidError('') }}
              placeholder="¿Por qué se anula esta promoción?"
              rows={3}
              className={`w-full mt-1 mb-1 bg-[#222] rounded-lg px-4 py-3 border outline-none resize-none ${
                voidError ? 'border-red-500' : 'border-gray-700 focus:border-xtreme-green'
              }`}
            />
            {voidError && <p className="text-[11px] text-red-400 mb-2">{voidError}</p>}
            <div className="grid grid-cols-2 gap-2 mt-3">
              <button
                onClick={() => setVoidModalOpen(false)}
                disabled={voidSubmitting}
                className="w-full theme-soft theme-text-primary font-bold py-3 rounded-xl disabled:opacity-60"
              >
                Cancelar
              </button>
              <button
                onClick={() => void handleVoidSubmit()}
                disabled={voidSubmitting}
                className="w-full bg-red-600 text-white font-bold py-3 rounded-xl disabled:opacity-60 flex items-center justify-center gap-1.5"
              >
                {voidSubmitting ? <><Icon name="autorenew" className="text-[16px] animate-spin" />Anulando…</> : 'Anular'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
