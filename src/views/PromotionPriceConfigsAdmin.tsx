import { useEffect, useState } from 'react'
import { confirmDialog } from '../components/ConfirmModal'
import { useNavigate } from 'react-router-dom'
import {
  useLibraryStore,
  formatCurrencySelectorLabel,
  type PromotionPriceConfigItem,
} from '../stores/libraryStore'
import { formatAmount } from '../utils/promotionHelpers'
import { useAuthStore } from '../stores/authStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

export default function PromotionPriceConfigsAdmin() {
  const navigate = useNavigate()
  const promotionTypes = useLibraryStore((s) => s.promotionTypes)
  const fetchPromotionTypes = useLibraryStore((s) => s.fetchPromotionTypes)
  const currencies = useLibraryStore((s) => s.currencies)
  const fetchCurrencies = useLibraryStore((s) => s.fetchCurrencies)
  const promotionPriceConfigs = useLibraryStore((s) => s.promotionPriceConfigs)
  const fetchPromotionPriceConfigs = useLibraryStore((s) => s.fetchPromotionPriceConfigs)
  const createPromotionPriceConfig = useLibraryStore((s) => s.createPromotionPriceConfig)
  const updatePromotionPriceConfig = useLibraryStore((s) => s.updatePromotionPriceConfig)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canCreate = hasPermission('gen_promotion_type_create')
  const canEdit = hasPermission('gen_promotion_type_edit')

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedTypeId, setSelectedTypeId] = useState('')
  const [priceCurrencyId, setPriceCurrencyId] = useState('')
  const [priceAmount, setPriceAmount] = useState('')
  const [priceEditingId, setPriceEditingId] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [priceError, setPriceError] = useState('')
  const [toast, setToast] = useState('')

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  useEffect(() => {
    void (async () => {
      setLoading(true)
      try {
        await Promise.all([fetchPromotionTypes(), fetchCurrencies()])
      } catch (e: any) {
        setError(e?.message || 'No se pudo cargar los tipos de promoción')
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  const visibleTypes = promotionTypes.filter((t) => t.active)

  useEffect(() => {
    if (selectedTypeId) void fetchPromotionPriceConfigs(selectedTypeId)
  }, [selectedTypeId])

  const resetPriceForm = () => {
    setPriceCurrencyId('')
    setPriceAmount('')
    setPriceEditingId(null)
    setPriceError('')
  }

  const visiblePriceConfigs = promotionPriceConfigs.filter(
    (c) => c.active && c.promotionTypeId === selectedTypeId
  )
  const visibleCurrencies = currencies.filter((c) => c.active)

  // Elegir una moneda autocarga su precio ya configurado (para editarlo) o
  // deja el monto vacío para registrar uno nuevo — sin distinguir "moneda
  // libre" vs "moneda ya usada", ambas se eligen del mismo selector.
  const selectCurrencyForPrice = (currencyId: string) => {
    setPriceCurrencyId(currencyId)
    setPriceError('')
    const existing = visiblePriceConfigs.find((c) => c.currencyId === currencyId)
    if (existing) {
      setPriceEditingId(existing.id)
      setPriceAmount(String(existing.amount))
    } else {
      setPriceEditingId(null)
      setPriceAmount('')
    }
  }

  const handleSavePrice = async () => {
    if (!selectedTypeId) return
    setPriceError('')
    const amountNum = Number(String(priceAmount).replace(',', '.'))
    if (!priceCurrencyId) {
      setPriceError('Selecciona una moneda')
      return
    }
    if (!amountNum || amountNum <= 0) {
      setPriceError('Indica un monto mayor a 0')
      return
    }
    setSubmitting(true)
    try {
      // El backend hace upsert por (tipo, moneda): crear con la misma moneda
      // ya configurada actualiza el monto en vez de fallar.
      await createPromotionPriceConfig({ promotionTypeId: selectedTypeId, currencyId: priceCurrencyId, amount: amountNum })
      showToast(priceEditingId ? 'Precio actualizado' : 'Precio agregado')
      resetPriceForm()
    } catch (e: any) {
      setPriceError(e?.message || 'No se pudo guardar el precio')
    } finally {
      setSubmitting(false)
    }
  }

  const handleDeletePrice = async (config: PromotionPriceConfigItem) => {
    if (!(await confirmDialog({ message: `¿Eliminar el precio en ${config.currency?.iso4217 || 'esta moneda'}?`, danger: true }))) return
    try {
      await updatePromotionPriceConfig(config.id, { active: false })
      showToast('Precio eliminado')
      if (priceEditingId === config.id) resetPriceForm()
    } catch (e: any) {
      showToast(e?.message || 'No se pudo eliminar el precio')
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
          <h1 className="text-[22px] font-black leading-none">Configuración Precio Promoción</h1>
        </div>
      </div>

      <div className="px-4 mt-4 space-y-4">
        {error && <p className="text-sm text-red-300">{error}</p>}
        {loading && (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-12 rounded-2xl theme-surface border border-white/10 animate-pulse" />
            ))}
          </div>
        )}

        {!loading && visibleTypes.length === 0 && (
          <p className="text-sm theme-text-secondary text-center py-6">
            Primero crea un tipo de promoción en "Tipo de Promoción".
          </p>
        )}

        {!loading && visibleTypes.length > 0 && (
          <>
            <div>
              <label className="text-xs theme-text-secondary font-semibold uppercase tracking-wider">Tipo de promoción</label>
              <select
                className="w-full mt-1 theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                value={selectedTypeId}
                onChange={(e) => {
                  setSelectedTypeId(e.target.value)
                  resetPriceForm()
                }}
              >
                <option value="">Selecciona un tipo…</option>
                {visibleTypes.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
            </div>

            {!selectedTypeId && (
              <p className="text-sm theme-text-secondary text-center py-6">
                Selecciona un tipo de promoción para ver y configurar sus precios.
              </p>
            )}

            {selectedTypeId && (priceEditingId ? canEdit : canCreate) && (
              <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
                <p className="text-sm font-bold">{priceEditingId ? 'Editar precio' : 'Nuevo precio'}</p>
                {priceError && <p className="text-xs text-red-400">{priceError}</p>}
                <div className="flex gap-2">
                  <select
                    className="flex-1 theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                    value={priceCurrencyId}
                    onChange={(e) => selectCurrencyForPrice(e.target.value)}
                  >
                    <option value="">Moneda…</option>
                    {visibleCurrencies.map((c) => (
                      <option key={c.id} value={c.id}>{formatCurrencySelectorLabel(c)}</option>
                    ))}
                  </select>
                  <input
                    className="w-28 theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                    placeholder="Monto"
                    inputMode="decimal"
                    value={priceAmount}
                    onChange={(e) => setPriceAmount(e.target.value)}
                  />
                </div>
                <div className="flex gap-2 pt-1">
                  {priceEditingId && (
                    <button onClick={resetPriceForm} className="flex-1 py-2 rounded-xl bg-white/10 text-xs font-bold">
                      Cancelar
                    </button>
                  )}
                  <button
                    onClick={() => void handleSavePrice()}
                    disabled={submitting}
                    className="flex-1 py-2 rounded-xl bg-xtreme-green text-black font-bold text-xs disabled:opacity-50"
                  >
                    {submitting ? 'Guardando…' : priceEditingId ? 'Actualizar precio' : 'Agregar precio'}
                  </button>
                </div>
              </div>
            )}

            {selectedTypeId && (
              <div className="space-y-1.5">
                {visiblePriceConfigs.length === 0 ? (
                  <p className="text-xs theme-text-secondary py-2">Sin precios configurados para este tipo todavía.</p>
                ) : (
                  visiblePriceConfigs.map((config) => (
                    <div key={config.id} className="flex items-center justify-between gap-2 theme-surface border border-white/10 rounded-2xl px-3 py-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold">{config.currency?.iso4217 || '—'}</p>
                        <p className="text-xs text-xtreme-green font-bold">${formatAmount(config.amount)}</p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button onClick={() => selectCurrencyForPrice(config.currencyId)} className="w-8 h-8 rounded-full theme-pressable flex items-center justify-center">
                          <Icon name="edit" className="text-[15px] theme-text-secondary" />
                        </button>
                        <button onClick={() => void handleDeletePrice(config)} className="w-8 h-8 rounded-full theme-pressable flex items-center justify-center">
                          <Icon name="delete" className="text-[15px] text-red-300" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </>
        )}
      </div>

      {toast && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 bg-black/80 text-white text-sm px-4 py-2 rounded-full z-50">
          {toast}
        </div>
      )}
    </div>
  )
}
