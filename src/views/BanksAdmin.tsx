import { useEffect, useState } from 'react'
import { confirmDialog } from '../components/ConfirmModal'
import { useNavigate } from 'react-router-dom'
import { useLibraryStore, type BankItem } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type BankForm = {
  bankName: string
  bankCode: string
  active: boolean
}

type FieldErrors = {
  bankName?: string
  bankCode?: string
}

const EMPTY_FORM: BankForm = { bankName: '', bankCode: '', active: true }

export default function BanksAdmin() {
  const navigate = useNavigate()
  const banks = useLibraryStore((s) => s.banks)
  const fetchBanks = useLibraryStore((s) => s.fetchBanks)
  const createBank = useLibraryStore((s) => s.createBank)
  const updateBank = useLibraryStore((s) => s.updateBank)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canCreate = hasPermission('gen_bank_create')
  const canEdit = hasPermission('gen_bank_edit')

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<BankItem | null>(null)
  const [form, setForm] = useState<BankForm>(EMPTY_FORM)
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [toast, setToast] = useState('')

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  useEffect(() => {
    void (async () => {
      setLoading(true)
      try {
        await fetchBanks()
      } catch (e: any) {
        setError(e?.message || 'No se pudo cargar los bancos')
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  // La lista solo muestra bancos activos — "Eliminar" es un soft-delete
  // (active:false) en el backend, pero desaparece de este listado.
  const visibleBanks = banks.filter((b) => b.active)

  const resetForm = () => {
    setEditing(null)
    setForm(EMPTY_FORM)
    setFormError('')
    setFieldErrors({})
  }

  const openEdit = (bank: BankItem) => {
    if (!canEdit) return
    setEditing(bank)
    setForm({ bankName: bank.bankName, bankCode: bank.bankCode, active: bank.active })
    setFormError('')
    setFieldErrors({})
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleDelete = async () => {
    if (!editing) return
    if (!(await confirmDialog({ message: '¿Eliminar este banco? Dejará de estar disponible.', danger: true }))) return
    setSubmitting(true)
    try {
      await updateBank(editing.id, { active: false })
      showToast('Banco eliminado')
      resetForm()
    } catch (e: any) {
      setFormError(e?.message || 'No se pudo eliminar el banco')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmit = async () => {
    setFormError('')
    const errors: FieldErrors = {
      bankName: !form.bankName.trim() ? 'El nombre del banco es requerido' : undefined,
      bankCode: !form.bankCode.trim() ? 'El código del banco es requerido' : undefined,
    }
    setFieldErrors(errors)
    if (Object.values(errors).some(Boolean)) return
    setSubmitting(true)
    try {
      const payload = { bankName: form.bankName.trim(), bankCode: form.bankCode.trim(), active: form.active }
      if (editing) {
        await updateBank(editing.id, payload)
        showToast('Banco actualizado')
      } else {
        await createBank(payload)
        showToast('Banco creado')
      }
      resetForm()
    } catch (e: any) {
      setFormError(e?.message || 'No se pudo guardar el banco')
    } finally {
      setSubmitting(false)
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
          <h1 className="text-[22px] font-black leading-none">Bancos</h1>
        </div>
      </div>

      <div className="px-4 mt-4 space-y-4">
        {(editing ? canEdit : canCreate) && (
        <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
          <p className="text-sm font-bold">{editing ? 'Editar banco' : 'Nuevo banco'}</p>
          {formError && <p className="text-xs text-red-400">{formError}</p>}

          <div>
            <input
              className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
              placeholder="Nombre del banco"
              value={form.bankName}
              onChange={(e) => {
                setForm((prev) => ({ ...prev, bankName: e.target.value }))
                setFieldErrors((prev) => ({ ...prev, bankName: undefined }))
              }}
            />
            {fieldErrors.bankName && <p className="text-xs text-red-400 mt-1">{fieldErrors.bankName}</p>}
          </div>
          <div>
            <input
              className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
              placeholder="Código del banco"
              value={form.bankCode}
              onChange={(e) => {
                setForm((prev) => ({ ...prev, bankCode: e.target.value }))
                setFieldErrors((prev) => ({ ...prev, bankCode: undefined }))
              }}
            />
            {fieldErrors.bankCode && <p className="text-xs text-red-400 mt-1">{fieldErrors.bankCode}</p>}
          </div>
          <label className="flex items-center gap-2 py-1 opacity-60">
            <input type="checkbox" checked={form.active} disabled />
            <span className="text-sm">Activo</span>
          </label>

          <div className="flex gap-2 pt-1">
            {editing && (
              <button
                onClick={resetForm}
                className="flex-1 py-2 rounded-xl bg-white/10 text-sm font-bold transition-opacity"
              >
                Cancelar
              </button>
            )}
            <button
              onClick={() => void handleSubmit()}
              disabled={submitting}
              className="flex-1 py-2 rounded-xl bg-xtreme-green text-black font-bold text-sm transition-opacity disabled:opacity-50"
            >
              {submitting ? (editing ? 'Guardando…' : 'Creando…') : (editing ? 'Editar banco' : 'Crear banco')}
            </button>
          </div>
          {editing && (
            <button
              onClick={() => void handleDelete()}
              disabled={submitting}
              className="w-full py-2 rounded-xl bg-red-500/10 border border-red-400/30 text-red-300 text-sm font-bold transition-opacity disabled:opacity-50"
            >
              Eliminar banco
            </button>
          )}
        </div>
        )}

        {error && <p className="text-sm text-red-300">{error}</p>}
        {loading && (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-14 rounded-2xl theme-surface border border-white/10 animate-pulse" />
            ))}
          </div>
        )}
        {!loading && visibleBanks.length === 0 && (
          <p className="text-sm theme-text-secondary text-center py-6">Aún no hay bancos registrados.</p>
        )}

        <div className="space-y-2">
          {visibleBanks.map((bank) => (
            <button
              key={bank.id}
              type="button"
              onClick={() => openEdit(bank)}
              disabled={!canEdit}
              className={`w-full text-left theme-surface rounded-2xl p-3 border flex items-center justify-between gap-3 disabled:opacity-60 ${editing?.id === bank.id ? 'border-xtreme-green/50' : 'border-white/10'}`}
            >
              <div className="min-w-0">
              <p className="font-bold flex items-center gap-2">{bank.bankName}</p>
              <p className="text-xs theme-text-secondary">Código: {bank.bankCode}</p>
              </div>
              <Icon name="chevron_right" className="text-xl theme-text-secondary shrink-0" />
            </button>
          ))}
        </div>
      </div>

      {toast && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 bg-black/80 text-white text-sm px-4 py-2 rounded-full z-50">
          {toast}
        </div>
      )}
    </div>
  )
}
