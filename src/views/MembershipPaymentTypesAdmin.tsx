import { useEffect, useState } from 'react'
import { confirmDialog } from '../components/ConfirmModal'
import { useNavigate } from 'react-router-dom'
import { useLibraryStore, type MembershipPaymentTypeItem } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type Form = { name: string; type: string }
type FieldErrors = { name?: string; type?: string }

const EMPTY_FORM: Form = { name: '', type: '' }

export default function MembershipPaymentTypesAdmin() {
  const navigate = useNavigate()
  const membershipPaymentTypes = useLibraryStore((s) => s.membershipPaymentTypes)
  const fetchMembershipPaymentTypes = useLibraryStore((s) => s.fetchMembershipPaymentTypes)
  const createMembershipPaymentType = useLibraryStore((s) => s.createMembershipPaymentType)
  const updateMembershipPaymentType = useLibraryStore((s) => s.updateMembershipPaymentType)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canEdit = hasPermission('gen_validate_payment_membership')

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<MembershipPaymentTypeItem | null>(null)
  const [form, setForm] = useState<Form>(EMPTY_FORM)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [toast, setToast] = useState('')

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  useEffect(() => {
    void (async () => {
      setLoading(true)
      try {
        await fetchMembershipPaymentTypes()
      } catch (e: any) {
        setError(e?.message || 'No se pudo cargar los tipos de pago')
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  const visibleTypes = membershipPaymentTypes.filter((t) => t.active)

  const resetForm = () => {
    setEditing(null)
    setForm(EMPTY_FORM)
    setFormError('')
    setFieldErrors({})
  }

  const openEdit = (type: MembershipPaymentTypeItem) => {
    if (!canEdit) return
    setEditing(type)
    setForm({ name: type.name, type: type.type })
    setFormError('')
    setFieldErrors({})
  }

  const handleDelete = async () => {
    if (!editing) return
    if (!(await confirmDialog({ message: '¿Eliminar este tipo de pago?', danger: true }))) return
    setSubmitting(true)
    try {
      await updateMembershipPaymentType(editing.id, { active: false })
      showToast('Tipo de pago eliminado')
      resetForm()
    } catch (e: any) {
      setFormError(e?.message || 'No se pudo eliminar el tipo de pago')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmit = async () => {
    setFormError('')
    const errors: FieldErrors = {
      name: !form.name.trim() ? 'El nombre es requerido' : undefined,
      type: !form.type.trim() ? 'El código es requerido' : undefined,
    }
    setFieldErrors(errors)
    if (Object.values(errors).some(Boolean)) return
    setSubmitting(true)
    try {
      const payload = { name: form.name.trim(), type: form.type.trim().toUpperCase() }
      if (editing) {
        await updateMembershipPaymentType(editing.id, payload)
        showToast('Tipo de pago actualizado')
      } else {
        await createMembershipPaymentType(payload)
        showToast('Tipo de pago creado')
      }
      resetForm()
    } catch (e: any) {
      setFormError(e?.message || 'No se pudo guardar el tipo de pago')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-5 pb-3">
        <div className="flex items-center gap-3">
          <button onClick={() => navigate(-1)} className="w-9 h-9 rounded-full theme-surface flex items-center justify-center theme-text-secondary">
            <Icon name="arrow_back" />
          </button>
          <h1 className="text-[22px] font-black leading-none">Tipos de pago</h1>
        </div>
      </div>

      <div className="px-4 mt-4 space-y-4">
        {canEdit && (
          <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
            <p className="text-sm font-bold">{editing ? 'Editar tipo de pago' : 'Nuevo tipo de pago'}</p>
            {formError && <p className="text-xs text-red-400">{formError}</p>}
            <div>
              <input
                className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                placeholder="Nombre (ej: Pago Móvil)"
                value={form.name}
                onChange={(e) => { setForm((p) => ({ ...p, name: e.target.value })); setFieldErrors((p) => ({ ...p, name: undefined })) }}
              />
              {fieldErrors.name && <p className="text-xs text-red-400 mt-1">{fieldErrors.name}</p>}
            </div>
            <div>
              <input
                className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                placeholder="Código (ej: PM)"
                value={form.type}
                onChange={(e) => { setForm((p) => ({ ...p, type: e.target.value })); setFieldErrors((p) => ({ ...p, type: undefined })) }}
              />
              {fieldErrors.type && <p className="text-xs text-red-400 mt-1">{fieldErrors.type}</p>}
            </div>
            <div className="flex gap-2 pt-1">
              {editing && (
                <button onClick={resetForm} className="flex-1 py-2 rounded-xl bg-white/10 text-sm font-bold">Cancelar</button>
              )}
              <button
                onClick={() => void handleSubmit()}
                disabled={submitting}
                className="flex-1 py-2 rounded-xl bg-xtreme-green text-black font-bold text-sm disabled:opacity-50"
              >
                {submitting ? (editing ? 'Guardando…' : 'Creando…') : (editing ? 'Guardar' : 'Crear tipo de pago')}
              </button>
            </div>
            {editing && (
              <button
                onClick={() => void handleDelete()}
                disabled={submitting}
                className="w-full py-2 rounded-xl bg-red-500/10 border border-red-400/30 text-red-300 text-sm font-bold disabled:opacity-50"
              >
                Eliminar tipo de pago
              </button>
            )}
          </div>
        )}

        {error && <p className="text-sm text-red-300">{error}</p>}
        {loading && <div className="h-16 rounded-2xl theme-surface border border-white/10 animate-pulse" />}
        {!loading && visibleTypes.length === 0 && (
          <p className="text-sm theme-text-secondary text-center py-6">Aún no hay tipos de pago registrados.</p>
        )}
        <div className="space-y-2">
          {visibleTypes.map((type) => (
            <button
              key={type.id}
              onClick={() => openEdit(type)}
              disabled={!canEdit}
              className={`w-full text-left theme-surface rounded-2xl p-3 border flex items-center justify-between gap-3 disabled:opacity-60 ${editing?.id === type.id ? 'border-xtreme-green/50' : 'border-white/10'}`}
            >
              <div className="min-w-0">
                <p className="font-bold">{type.name}</p>
                <p className="text-xs theme-text-secondary">{type.type}</p>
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
