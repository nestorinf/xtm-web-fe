import { useEffect, useState } from 'react'
import { confirmDialog } from '../components/ConfirmModal'
import { useNavigate } from 'react-router-dom'
import { useLibraryStore, type MembershipPriceConfigItem } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type PriceForm = { currencyId: string; amount: string }
type SettingsForm = { graceDaysBusiness: string; billingCycleDays: string }

export default function MembershipConfigAdmin() {
  const navigate = useNavigate()
  const currencies = useLibraryStore((s) => s.currencies)
  const fetchCurrencies = useLibraryStore((s) => s.fetchCurrencies)
  const membershipPriceConfigs = useLibraryStore((s) => s.membershipPriceConfigs)
  const fetchMembershipPriceConfigs = useLibraryStore((s) => s.fetchMembershipPriceConfigs)
  const upsertMembershipPriceConfig = useLibraryStore((s) => s.upsertMembershipPriceConfig)
  const updateMembershipPriceConfig = useLibraryStore((s) => s.updateMembershipPriceConfig)
  const membershipSettings = useLibraryStore((s) => s.membershipSettings)
  const fetchMembershipSettings = useLibraryStore((s) => s.fetchMembershipSettings)
  const updateMembershipSettings = useLibraryStore((s) => s.updateMembershipSettings)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canEdit = hasPermission('gen_validate_payment_membership')

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')

  const [priceForm, setPriceForm] = useState<PriceForm>({ currencyId: '', amount: '' })
  const [priceError, setPriceError] = useState('')
  const [priceFieldError, setPriceFieldError] = useState('')
  const [savingPrice, setSavingPrice] = useState(false)

  const [settingsForm, setSettingsForm] = useState<SettingsForm>({ graceDaysBusiness: '3', billingCycleDays: '30' })
  const [settingsError, setSettingsError] = useState('')
  const [savingSettings, setSavingSettings] = useState(false)

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  useEffect(() => {
    void (async () => {
      setLoading(true)
      try {
        await Promise.all([fetchCurrencies(), fetchMembershipPriceConfigs(), fetchMembershipSettings()])
      } catch (e: any) {
        setError(e?.message || 'No se pudo cargar la configuración de membresía')
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  useEffect(() => {
    if (membershipSettings) {
      setSettingsForm({
        graceDaysBusiness: String(membershipSettings.graceDaysBusiness),
        billingCycleDays: String(membershipSettings.billingCycleDays),
      })
    }
  }, [membershipSettings])

  const visiblePriceConfigs = membershipPriceConfigs.filter((c) => c.active)

  const openEditPrice = (config: MembershipPriceConfigItem) => {
    setPriceForm({ currencyId: config.currencyId, amount: String(config.amount) })
    setPriceError('')
    setPriceFieldError('')
  }

  const handleSavePrice = async () => {
    setPriceError('')
    const amountNum = Number(priceForm.amount)
    if (!priceForm.currencyId) {
      setPriceFieldError('Selecciona una moneda')
      return
    }
    if (!amountNum || amountNum <= 0) {
      setPriceFieldError('Indica un monto válido')
      return
    }
    setPriceFieldError('')
    setSavingPrice(true)
    try {
      await upsertMembershipPriceConfig({ currencyId: priceForm.currencyId, amount: amountNum })
      showToast('Precio de membresía guardado')
      setPriceForm({ currencyId: '', amount: '' })
    } catch (e: any) {
      setPriceError(e?.message || 'No se pudo guardar el precio')
    } finally {
      setSavingPrice(false)
    }
  }

  const handleDeletePrice = async (config: MembershipPriceConfigItem) => {
    if (!(await confirmDialog({ message: '¿Eliminar este precio de membresía?', danger: true }))) return
    try {
      await updateMembershipPriceConfig(config.id, { active: false })
      showToast('Precio eliminado')
    } catch (e: any) {
      setPriceError(e?.message || 'No se pudo eliminar el precio')
    }
  }

  const handleSaveSettings = async () => {
    setSettingsError('')
    const grace = Number(settingsForm.graceDaysBusiness)
    const cycle = Number(settingsForm.billingCycleDays)
    if (!Number.isInteger(grace) || grace < 0) {
      setSettingsError('Los días de gracia deben ser un entero >= 0')
      return
    }
    if (!Number.isInteger(cycle) || cycle < 1) {
      setSettingsError('El ciclo de facturación debe ser un entero >= 1')
      return
    }
    setSavingSettings(true)
    try {
      await updateMembershipSettings({ graceDaysBusiness: grace, billingCycleDays: cycle })
      showToast('Configuración global actualizada')
    } catch (e: any) {
      setSettingsError(e?.message || 'No se pudo actualizar la configuración')
    } finally {
      setSavingSettings(false)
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
          <h1 className="text-[22px] font-black leading-none">Configuración de membresía</h1>
        </div>
      </div>

      <div className="px-4 mt-4 space-y-4">
        {error && <p className="text-sm text-red-300">{error}</p>}

        {canEdit && (
          <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
            <p className="text-sm font-bold">Precio por moneda</p>
            {priceError && <p className="text-xs text-red-400">{priceError}</p>}
            <div>
              <select
                className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                value={priceForm.currencyId}
                onChange={(e) => { setPriceForm((p) => ({ ...p, currencyId: e.target.value })); setPriceFieldError('') }}
              >
                <option value="">Selecciona la moneda</option>
                {currencies.filter((c) => c.active).map((c) => (
                  <option key={c.id} value={c.id}>{c.currency} ({c.iso4217})</option>
                ))}
              </select>
            </div>
            <div>
              <input
                type="number"
                min="0"
                step="0.01"
                className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                placeholder="Monto"
                value={priceForm.amount}
                onChange={(e) => { setPriceForm((p) => ({ ...p, amount: e.target.value })); setPriceFieldError('') }}
              />
              {priceFieldError && <p className="text-xs text-red-400 mt-1">{priceFieldError}</p>}
            </div>
            <button
              onClick={() => void handleSavePrice()}
              disabled={savingPrice}
              className="w-full py-2 rounded-xl bg-xtreme-green text-black font-bold text-sm disabled:opacity-50"
            >
              {savingPrice ? 'Guardando…' : 'Guardar precio'}
            </button>
          </div>
        )}

        {loading ? (
          <div className="h-16 rounded-2xl theme-surface border border-white/10 animate-pulse" />
        ) : (
          <div className="space-y-2">
            {visiblePriceConfigs.length === 0 && (
              <p className="text-sm theme-text-secondary text-center py-4">Aún no hay precios de membresía configurados.</p>
            )}
            {visiblePriceConfigs.map((config) => (
              <div key={config.id} className="theme-surface rounded-2xl p-3 border border-white/10 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-bold">{config.currency?.currency} ({config.currency?.iso4217})</p>
                  <p className="text-xs theme-text-secondary">Monto: {config.amount}</p>
                </div>
                {canEdit && (
                  <div className="flex gap-2 shrink-0">
                    <button onClick={() => openEditPrice(config)} className="w-8 h-8 rounded-full theme-soft flex items-center justify-center">
                      <Icon name="edit" className="text-[16px]" />
                    </button>
                    <button onClick={() => void handleDeletePrice(config)} className="w-8 h-8 rounded-full bg-red-500/10 border border-red-400/30 text-red-300 flex items-center justify-center">
                      <Icon name="delete" className="text-[16px]" />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {canEdit && (
          <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
            <p className="text-sm font-bold">Configuración global</p>
            {settingsError && <p className="text-xs text-red-400">{settingsError}</p>}
            <div>
              <label className="text-xs theme-text-secondary">Días hábiles de gracia post-vencimiento</label>
              <input
                type="number"
                min="0"
                className="w-full mt-1 theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                value={settingsForm.graceDaysBusiness}
                onChange={(e) => setSettingsForm((p) => ({ ...p, graceDaysBusiness: e.target.value }))}
              />
            </div>
            <div>
              <label className="text-xs theme-text-secondary">Ciclo de facturación (días)</label>
              <input
                type="number"
                min="1"
                className="w-full mt-1 theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                value={settingsForm.billingCycleDays}
                onChange={(e) => setSettingsForm((p) => ({ ...p, billingCycleDays: e.target.value }))}
              />
            </div>
            <button
              onClick={() => void handleSaveSettings()}
              disabled={savingSettings}
              className="w-full py-2 rounded-xl bg-xtreme-green text-black font-bold text-sm disabled:opacity-50"
            >
              {savingSettings ? 'Guardando…' : 'Guardar configuración'}
            </button>
          </div>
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
