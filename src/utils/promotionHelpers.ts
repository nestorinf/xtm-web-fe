export type PromotionEditorState = {
  mode: 'create' | 'edit'
  promotionId?: string
  djSoldTrackId?: string
  djSoldPlaylistId: string
  // Carpetas públicas no tienen precio (se entregan gratis) y se propagan a todos
  // por defecto; el editor usa este flag para bloquear el campo precio y ocultar
  // los tabs de Vendidas/Pendientes en el detalle de la promoción.
  isPublicFolder: boolean
  title: string
  releaseDate: string
  endDate: string
  propagate: boolean
  active: boolean
  priceNow: string
  currencyIds: string[]
  // Tipo de promoción (Standard/Especial/Retro...): cuando está seleccionado,
  // el precio y las monedas se resuelven en el backend desde
  // track_promotion_price_configs — priceNow/currencyIds dejan de editarse a
  // mano. Vacío = carpeta pública, o promoción legacy sin tipo.
  promotionTypeId: string
  coverFile: File | null
  coverPreview: string
  originalTitle: string
  originalReleaseDate: string
  originalEndDate: string
  originalPriceNow: number
}

/**
 * "YYYY-MM-DD" en hora LOCAL, no en UTC.
 *
 * `toISOString()` convierte a UTC antes de cortar, así que en Venezuela (UTC-4) entre las
 * 20:00 y las 23:59 devuelve el día SIGUIENTE. El backend hace lo contrario: interpreta
 * "2026-08-01" como medianoche local (`new Date(y, m-1, d)` en parseDateOrNull).
 *
 * Con las dos cosas juntas, una promoción creada a las 22:30 del 31-jul se guardaba con
 * releaseDate = 01-ago 00:00 Caracas (04:00 UTC), o sea 1.5 h en el FUTURO. Como
 * getActivePromotions filtra por `releaseDate <= now`, la promoción existía pero no se veía
 * en ningún lado hasta el día siguiente.
 */
export const toLocalDateInputValue = (date: Date): string => {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export const toDateInputValue = (iso?: string | null): string => {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return toLocalDateInputValue(date)
}

export const toStartOfDay = (date: Date): Date => {
  const d = new Date(date)
  d.setHours(0, 0, 0, 0)
  return d
}

export const parseDateInputValue = (value?: string | null): Date | null => {
  const raw = String(value || '').trim()
  if (!raw) return null
  const [yearRaw, monthRaw, dayRaw] = raw.split('-')
  const year = Number(yearRaw)
  const month = Number(monthRaw)
  const day = Number(dayRaw)
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const date = new Date(year, month - 1, day)
  if (Number.isNaN(date.getTime())) return null
  return date
}

export const formatDateInputValue = (date: Date | null): string => {
  if (!date || Number.isNaN(date.getTime())) return ''
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

// Decimal por coma (formato regional): el usuario teclea "12,50", no "12.50".
// Un punto tecleado también se acepta y se normaliza a coma para mostrar.
export const normalizePromotionPriceInput = (raw: string): string => {
  const cleaned = String(raw || '').replace('.', ',').replace(/[^0-9,]/g, '')
  if (!cleaned) return ''
  const parts = cleaned.split(',')
  const integerPart = String(parts[0] || '0').replace(/^0+(?=\d)/, '')
  const decimalPart = parts.slice(1).join('').slice(0, 2)
  if (!cleaned.includes(',')) return integerPart || '0'
  return `${integerPart || '0'},${decimalPart}`
}

export const parsePromotionPrice = (value: string): number => {
  const normalized = normalizePromotionPriceInput(value)
  if (!normalized) return 0
  const parsed = Number(normalized.replace(',', '.'))
  if (!Number.isFinite(parsed)) return 0
  return Math.max(0, parsed)
}

export const formatPromotionPrice = (value: string): string => parsePromotionPrice(value).toFixed(2).replace('.', ',')

// Formato venezolano para montos mostrados en pantalla (punto de miles, coma
// decimal): 6258.05 -> "6.258,05". No usar en inputs editables tipo number,
// que requieren punto decimal.
const AMOUNT_DISPLAY_FORMATTER = new Intl.NumberFormat('es-VE', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

export const formatAmount = (value: number | string | null | undefined): string => {
  const num = typeof value === 'number' ? value : Number(value || 0)
  return AMOUNT_DISPLAY_FORMATTER.format(Number.isFinite(num) ? num : 0)
}

// DD/MM/YYYY para fechas mostradas en pantalla (ej. dateRate de una tasa de
// cambio) — evita depender de toLocaleDateString(), cuyo formato varía según
// el locale del navegador. Usa getters UTC: estos valores llegan del backend
// como medianoche UTC (fecha pura, sin hora significativa); leerlos con los
// getters en hora local desplaza el día en cualquier timezone detrás de UTC
// (ej. "2026-07-02T00:00:00.000Z" se leía como 1 de julio en Venezuela, UTC-4).
export const formatDateDisplay = (value: string | Date | null | undefined): string => {
  const date = value instanceof Date ? value : new Date(String(value || ''))
  if (Number.isNaN(date.getTime())) return ''
  const day = String(date.getUTCDate()).padStart(2, '0')
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const year = date.getUTCFullYear()
  return `${day}/${month}/${year}`
}

// Para INSTANTES reales (createdAt, reviewedAt, releasedAt...) hay que formatear en hora
// LOCAL, no en UTC. formatDateDisplay usa getters UTC a propósito, pero eso solo vale
// para fechas de calendario (vencimiento, fecha de pago, lanzamiento), guardadas a
// medianoche UTC. Aplicado a un instante adelantaba un día: una compra registrada a las
// 20:30 en Venezuela (UTC-4) ya es el día siguiente en UTC, y se mostraba con +1.
export const formatTimestampDisplay = (value: string | Date | null | undefined): string => {
  const date = value instanceof Date ? value : new Date(String(value || ''))
  if (Number.isNaN(date.getTime())) return ''
  const day = String(date.getDate()).padStart(2, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${day}/${month}/${date.getFullYear()}`
}

// Monto real a pagar en esta moneda: si tiene una tasa activa (ej. VES, que fluctúa),
// el precio configurado para el tipo de promoción se multiplica por esa tasa; sin tasa
// (ej. USD, moneda base) se muestra el precio configurado tal cual.
//
// Vive acá y no en PromotionDetailSheet.tsx: exportar una función que no es componente
// desde un módulo de componente rompe Fast Refresh de Vite, y esa invalidación escalaba
// a RECARGA COMPLETA de la app con cualquier edición en el árbol de App.tsx. Se tipa de
// forma estructural (no se importa PromotionCurrencyOption) para no acoplar este módulo
// de utilidades al store.
// Devuelve null cuando la moneda REQUIERE tasa y la vigente falta o venció: en ese caso no
// existe un monto correcto que mostrar, y devolver el precio sin convertir mostraría ~700x
// menos en VES. Los llamadores deben tratar null como "sin monto disponible", no como 0.
export const resolveCurrencyAmount = (c: {
  amount: number
  activeBillingRate: { average: number } | null
  requiresBillingRate?: boolean
  rateStale?: boolean
}): number | null => {
  if (c.requiresBillingRate && (c.rateStale || !c.activeBillingRate)) return null
  return c.activeBillingRate ? c.amount * c.activeBillingRate.average : c.amount
}

// ¿La promoción se puede comprar hoy? Solo aplica a promociones de pago: si TODAS sus monedas
// requieren tasa y ninguna la tiene vigente, no hay monto que cobrar → el botón Comprar debe
// quedar deshabilitado. Con al menos una moneda con tasa vigente (o una moneda fija), sí.
// Las promociones gratis (priceNow<=0) no dependen de tasa, así que siempre son comprables.
export const promotionHasPurchasableCurrency = (promotion: {
  priceNow?: number
  currencies?: Array<{
    amount: number
    activeBillingRate: { average: number } | null
    requiresBillingRate?: boolean
    rateStale?: boolean
  }>
}): boolean => {
  if (Number(promotion.priceNow || 0) <= 0) return true
  const currencies = promotion.currencies || []
  if (!currencies.length) return true // sin monedas configuradas no es este el bloqueo
  return currencies.some((c) => resolveCurrencyAmount(c) != null)
}

export const hasPromotionKeyChanges = (
  original: { title: string; releaseDate: string; endDate: string; priceNow: number },
  next: { title: string; releaseDate: string; endDate: string; priceNow: number; coverFile: File | null }
): boolean =>
  !!next.coverFile ||
  original.title.trim() !== next.title.trim() ||
  original.releaseDate.trim() !== next.releaseDate.trim() ||
  original.endDate.trim() !== next.endDate.trim() ||
  Math.abs(original.priceNow - next.priceNow) > 0.0001

export const compressPromotionCover = async (file: File): Promise<File> => {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('No se pudo leer imagen'))
    reader.readAsDataURL(file)
  })
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('No se pudo procesar imagen'))
    img.src = dataUrl
  })
  const maxSize = 1200
  const ratio = Math.min(1, maxSize / Math.max(image.width, image.height))
  const width = Math.max(1, Math.round(image.width * ratio))
  const height = Math.max(1, Math.round(image.height * ratio))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('No se pudo comprimir imagen')
  ctx.drawImage(image, 0, 0, width, height)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.82))
  if (!blob) throw new Error('No se pudo comprimir imagen')
  const baseName = (file.name || 'cover').replace(/\.[^/.]+$/, '')
  return new File([blob], `${baseName}.webp`, { type: 'image/webp' })
}
