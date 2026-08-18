import { useEffect, useState } from 'react'
import { confirmDialog } from '../components/ConfirmModal'
import { useNavigate } from 'react-router-dom'
import { useLibraryStore } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

export default function CustomLibraryAdmin() {
  const navigate = useNavigate()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canManage = hasPermission('user_library_custom')

  const libraryCategories = useLibraryStore((s) => s.libraryCategories)
  const fetchLibraryCategories = useLibraryStore((s) => s.fetchLibraryCategories)
  const createLibraryCategory = useLibraryStore((s) => s.createLibraryCategory)
  const renameLibraryCategory = useLibraryStore((s) => s.renameLibraryCategory)
  const deleteLibraryCategory = useLibraryStore((s) => s.deleteLibraryCategory)

  const [loading, setLoading] = useState(true)
  const [nameInput, setNameInput] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  useEffect(() => {
    void (async () => {
      setLoading(true)
      try {
        await fetchLibraryCategories()
      } catch (e: any) {
        setError(e?.message || 'No se pudieron cargar las categorías')
      } finally {
        setLoading(false)
      }
    })()
  }, [fetchLibraryCategories])

  const startEditing = (id: string, name: string) => {
    setEditingId(id)
    setNameInput(name)
  }

  const cancelEditing = () => {
    setEditingId(null)
    setNameInput('')
  }

  const handleSubmit = async () => {
    if (!nameInput.trim()) return
    setSubmitting(true)
    setError('')
    try {
      if (editingId) {
        await renameLibraryCategory(editingId, nameInput.trim())
        showToast('Categoría actualizada')
      } else {
        await createLibraryCategory(nameInput.trim())
        showToast('Categoría creada')
      }
      setEditingId(null)
      setNameInput('')
    } catch (e: any) {
      setError(e?.message || 'No se pudo guardar la categoría')
    } finally {
      setSubmitting(false)
    }
  }

  const handleDelete = async (id: string) => {
    if (!(await confirmDialog({ message: '¿Eliminar esta categoría? Las playlists dentro de ella volverán a "Playlists".', danger: true }))) return
    try {
      await deleteLibraryCategory(id)
      if (editingId === id) cancelEditing()
      showToast('Categoría eliminada')
    } catch (e: any) {
      setError(e?.message || 'No se pudo eliminar la categoría')
    }
  }

  const sortedCategories = [...libraryCategories].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
        <button onClick={() => navigate(-1)} className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0" aria-label="Volver">
          <Icon name="arrow_back" />
        </button>
        <h1 className="text-lg font-bold truncate flex-1">Biblioteca Personalizada</h1>
      </div>

      <div className="px-4 pt-4 space-y-4">
        {error && <p className="text-sm text-red-300">{error}</p>}

        {canManage && (
          <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
            <p className="text-sm font-bold">{editingId ? 'Editar categoría' : 'Nueva categoría'}</p>
            <div className="flex gap-2">
              <input
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void handleSubmit()}
                placeholder="Nombre de la categoría..."
                className="flex-1 min-w-0 theme-soft border border-white/10 rounded-lg px-4 py-3 text-sm outline-none"
              />
              {editingId && (
                <button
                  onClick={cancelEditing}
                  className="w-12 rounded-xl theme-soft flex items-center justify-center shrink-0"
                  aria-label="Cancelar edición"
                >
                  <Icon name="close" className="text-xl" />
                </button>
              )}
              <button
                onClick={() => void handleSubmit()}
                disabled={!nameInput.trim() || submitting}
                className="w-12 rounded-xl bg-xtreme-green text-black flex items-center justify-center shrink-0 disabled:opacity-50"
                aria-label={editingId ? 'Guardar nombre' : 'Agregar categoría'}
              >
                <Icon name={editingId ? 'check' : 'add'} className="text-2xl" />
              </button>
            </div>
          </div>
        )}

        {loading && (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-14 rounded-2xl theme-surface border border-white/10 animate-pulse" />
            ))}
          </div>
        )}

        {!loading && sortedCategories.length === 0 && (
          <p className="text-sm theme-text-secondary text-center py-6">Aún no tienes categorías.</p>
        )}

        {!loading && sortedCategories.length > 0 && (
          <div className="theme-surface border border-white/10 rounded-2xl divide-y divide-white/10 overflow-hidden">
            {sortedCategories.map((c) => (
              <div
                key={c.id}
                className={`w-full flex items-center gap-3 px-4 py-3 ${editingId === c.id ? 'bg-white/5' : ''}`}
              >
                <span className="flex-1 text-sm font-semibold truncate">{c.name}</span>
                {canManage && (
                  <>
                    <button
                      onClick={() => startEditing(c.id, c.name)}
                      className="w-8 h-8 rounded-full flex items-center justify-center text-gray-400 shrink-0"
                      aria-label="Editar categoría"
                    >
                      <Icon name="edit" className="text-base" />
                    </button>
                    <button
                      onClick={() => void handleDelete(c.id)}
                      className="w-8 h-8 rounded-full flex items-center justify-center text-red-300 shrink-0"
                      aria-label="Eliminar categoría"
                    >
                      <Icon name="delete" className="text-base" />
                    </button>
                  </>
                )}
              </div>
            ))}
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
