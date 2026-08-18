import { useEffect, useState } from 'react'
import { confirmDialog } from '../components/ConfirmModal'
import { useNavigate } from 'react-router-dom'
import { useLibraryStore, type PromotionTypeItem } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type TypeForm = {
  name: string
  active: boolean
}

const EMPTY_FORM: TypeForm = { name: '', active: true }

export default function PromotionTypesAdmin() {
  const navigate = useNavigate()
  const promotionTypes = useLibraryStore((s) => s.promotionTypes)
  const fetchPromotionTypes = useLibraryStore((s) => s.fetchPromotionTypes)
  const createPromotionType = useLibraryStore((s) => s.createPromotionType)
  const updatePromotionType = useLibraryStore((s) => s.updatePromotionType)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canCreate = hasPermission('gen_promotion_type_create')
  const canEdit = hasPermission('gen_promotion_type_edit')

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<PromotionTypeItem | null>(null)
  const [form, setForm] = useState<TypeForm>(EMPTY_FORM)
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState('')
  const [nameError, setNameError] = useState('')
  const [toast, setToast] = useState('')

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  useEffect(() => {
    void (async () => {
      setLoading(true)
      try {
        await fetchPromotionTypes()
      } catch (e: any) {
        setError(e?.message || 'No se pudo cargar los tipos de promoción')
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  // La lista solo muestra tipos activos — "Eliminar" es un soft-delete
  // (active:false) en el backend, pero desaparece de este listado.
  const visibleTypes = promotionTypes.filter((t) => t.active)

  const resetForm = () => {
    setEditing(null)
    setForm(EMPTY_FORM)
    setFormError('')
    setNameError('')
  }

  const openEdit = (type: PromotionTypeItem) => {
    if (!canEdit) return
    setEditing(type)
    setForm({ name: type.name, active: type.active })
    setFormError('')
    setNameError('')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleDelete = async () => {
    if (!editing) return
    if (!(await confirmDialog({ message: '¿Eliminar este tipo de promoción? Dejará de estar disponible.', danger: true }))) return
    setSubmitting(true)
    try {
      await updatePromotionType(editing.id, { active: false })
      showToast('Tipo de promoción eliminado')
      resetForm()
    } catch (e: any) {
      setFormError(e?.message || 'No se pudo eliminar el tipo de promoción')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmit = async () => {
    setFormError('')
    const nameTrimmed = form.name.trim()
    setNameError(!nameTrimmed ? 'El nombre es requerido' : '')
    if (!nameTrimmed) return
    setSubmitting(true)
    try {
      if (editing) {
        await updatePromotionType(editing.id, { name: nameTrimmed, active: form.active })
        showToast('Tipo de promoción actualizado')
        setEditing((prev) => (prev ? { ...prev, name: nameTrimmed } : prev))
      } else {
        const created = await createPromotionType({ name: nameTrimmed })
        showToast('Tipo de promoción creado')
        openEdit(created)
      }
    } catch (e: any) {
      setFormError(e?.message || 'No se pudo guardar el tipo de promoción')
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
          <h1 className="text-[22px] font-black leading-none">Tipos de Promoción</h1>
        </div>
      </div>

      <div className="px-4 mt-4 space-y-4">
        {(editing ? canEdit : canCreate) && (
          <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
            <p className="text-sm font-bold">{editing ? `Editar "${editing.name}"` : 'Nuevo tipo de promoción'}</p>
            {formError && <p className="text-xs text-red-400">{formError}</p>}

            <div>
              <input
                className="w-full theme-soft border border-white/10 rounded-lg px-3 py-2 text-sm"
                placeholder="Nombre (ej: Standard)"
                value={form.name}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, name: e.target.value }))
                  setNameError('')
                }}
              />
              {nameError && <p className="text-xs text-red-400 mt-1">{nameError}</p>}
            </div>

            <label className="flex items-center gap-2 py-1 opacity-60">
              <input type="checkbox" checked={form.active} disabled />
              <span className="text-sm">Activo</span>
            </label>

            <div className="flex gap-2 pt-1">
              {editing && (
                <button onClick={resetForm} className="flex-1 py-2 rounded-xl bg-white/10 text-sm font-bold transition-opacity">
                  Cancelar
                </button>
              )}
              <button
                onClick={() => void handleSubmit()}
                disabled={submitting}
                className="flex-1 py-2 rounded-xl bg-xtreme-green text-black font-bold text-sm transition-opacity disabled:opacity-50"
              >
                {submitting ? (editing ? 'Guardando…' : 'Creando…') : (editing ? 'Guardar' : 'Crear tipo')}
              </button>
            </div>
            {editing && (
              <button
                onClick={() => void handleDelete()}
                disabled={submitting}
                className="w-full py-2 rounded-xl bg-red-500/10 border border-red-400/30 text-red-300 text-sm font-bold transition-opacity disabled:opacity-50"
              >
                Eliminar tipo de promoción
              </button>
            )}
          </div>
        )}

        {error && <p className="text-sm text-red-300">{error}</p>}
        {loading && (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-16 rounded-2xl theme-surface border border-white/10 animate-pulse" />
            ))}
          </div>
        )}
        {!loading && visibleTypes.length === 0 && (
          <p className="text-sm theme-text-secondary text-center py-6">Aún no hay tipos de promoción registrados.</p>
        )}

        <div className="space-y-2">
          {visibleTypes.map((type) => (
            <button
              key={type.id}
              type="button"
              onClick={() => openEdit(type)}
              disabled={!canEdit}
              className={`w-full text-left theme-surface rounded-2xl p-3 border flex items-center justify-between gap-3 disabled:opacity-60 ${editing?.id === type.id ? 'border-xtreme-green/50' : 'border-white/10'}`}
            >
              <p className="font-bold">{type.name}</p>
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
