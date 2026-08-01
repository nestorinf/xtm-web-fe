import { useEffect, useMemo, useState } from 'react'
import { useLibraryStore, type DjSoldShareItem } from '../stores/libraryStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const PAGE_SIZE = 8

const shareStatusLabel = (status: DjSoldShareItem['status']) =>
  status === 'APPROVED' ? 'Aceptada' : status === 'REJECTED' ? 'Rechazada' : 'Pendiente'

// Funciones de módulo (no closures del componente): la fila del listado tenía
// demasiada rama de decisión metida en el callback de .map — se separan aquí
// para que Sonar puntúe cada una por su cuenta.
const rowStatusIcon = (tab: 'available' | 'shared', eligible: boolean, checked: boolean) => {
  if (tab !== 'available') return <Icon name="check_circle" className="text-[20px] text-emerald-300" />
  if (!eligible) return <Icon name="block" className="text-[20px] text-amber-300" />
  return (
    <Icon
      name={checked ? 'check_box' : 'check_box_outline_blank'}
      className={`text-[20px] ${checked ? 'text-xtreme-green' : 'theme-text-muted'}`}
    />
  )
}

const rowClassName = (tab: 'available' | 'shared', selectable: boolean, checked: boolean, eligible: boolean) => {
  const selection = selectable && checked ? 'border-xtreme-green bg-xtreme-green/10' : 'theme-soft border-white/10'
  const cursor = selectable ? '' : 'cursor-default'
  const dimmed = tab === 'available' && !eligible ? 'opacity-60' : ''
  return `w-full text-left rounded-xl px-3 py-2 border flex items-center gap-3 ${selection} ${cursor} ${dimmed}`
}

// Compartir UNA carpeta pública de DJ con N instructores. Es el inverso de
// ShareToUserSheet (que elige N carpetas para 1 usuario), así que no se pudo reutilizar.
export default function ShareFolderToUsersSheet({
  folderId,
  folderName,
  folderCreatedAt,
  ownerUserId,
  hasMiniPlayer = false,
  onClose,
  onShared,
}: {
  folderId: string
  folderName: string
  // Fecha de creación de la carpeta: define quién puede recibirla según su membresía.
  folderCreatedAt?: string | null
  // El DJ dueño de la carpeta no aparece entre los destinatarios: ya la tiene.
  ownerUserId?: string
  hasMiniPlayer?: boolean
  onClose: () => void
  onShared: (count: number) => void
}) {
  const users = useLibraryStore((s) => s.users)
  const fetchUsers = useLibraryStore((s) => s.fetchUsers)
  const shareDjSoldPlaylist = useLibraryStore((s) => s.shareDjSoldPlaylist)
  const fetchDjSoldPlaylistShares = useLibraryStore((s) => s.fetchDjSoldPlaylistShares)

  const [tab, setTab] = useState<'available' | 'shared'>('available')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [shares, setShares] = useState<DjSoldShareItem[]>([])
  const [loadingShares, setLoadingShares] = useState(true)
  const [confirmLate, setConfirmLate] = useState(false)
  // Datos que devuelve el backend en el 409 LATE_SUBSCRIBERS. Tienen prioridad sobre el
  // cálculo local: el backend siempre tiene ambas fechas.
  const [serverLate, setServerLate] = useState<{
    users: Array<{ id: number; email: string; subscriptionStartedAt: string | null }>
    folderCreatedAt: string | null
  } | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    void fetchUsers().catch(() => null)
  }, [fetchUsers])

  useEffect(() => {
    let cancelled = false
    setLoadingShares(true)
    fetchDjSoldPlaylistShares(folderId)
      .then((rows) => {
        if (!cancelled) setShares(rows)
      })
      .catch(() => {
        // Si falla, se muestran todos los usuarios: es mejor poder compartir de más que
        // quedarse sin poder compartir. El backend igual ignora duplicados.
        if (!cancelled) setShares([])
      })
      .finally(() => {
        if (!cancelled) setLoadingShares(false)
      })
    return () => {
      cancelled = true
    }
  }, [folderId, fetchDjSoldPlaylistShares])

  // Una carpeta RECHAZADA no la tiene el usuario, así que vuelve a estar disponible para
  // reenviarla. Solo pendientes y aceptadas cuentan como "ya la tienen".
  const activeShares = useMemo(() => shares.filter((s) => s.status !== 'REJECTED'), [shares])
  const sharedUserIds = useMemo(
    () => new Set(activeShares.map((s) => String(s.toUser.id))),
    [activeShares]
  )

  // Solo instructores: son quienes reciben carpetas. El endpoint devuelve todos los
  // usuarios, así que el filtro va acá. Los de rol desconocido NO se descartan: si el
  // backend que responde todavía no expone `role`, filtrar por igualdad dejaría la lista
  // vacía — así degrada a "muestra todo" en vez de a "no muestra nada".
  const instructors = useMemo(
    () =>
      users.filter((u) => {
        if (ownerUserId && String(u.id) === String(ownerUserId)) return false
        const role = (u.role || '').toUpperCase()
        return !role || role === 'INSTRUCTOR'
      }),
    [users, ownerUserId]
  )

  // El backend exige suscripción ACTIVA para recibir una carpeta (además de que la
  // suscripción haya empezado en o antes de la fecha de la carpeta — esa segunda parte no
  // se puede evaluar acá porque la fecha de la carpeta no viaja hasta este componente).
  // Marcar los inelegibles evita el caso en que el admin selecciona a alguien y solo
  // recibe "No hay usuarios válidos para compartir", sin saber a quién se refiere.
  const isEligible = (u: { subscriptionActive?: boolean | null }) =>
    u.subscriptionActive === undefined || u.subscriptionActive === null || u.subscriptionActive === true

  const availableUsers = useMemo(
    () => instructors.filter((u) => !sharedUserIds.has(String(u.id))),
    [instructors, sharedUserIds]
  )

  const matches = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase())
  const filteredAvailable = useMemo(() => {
    if (!query.trim()) return availableUsers
    return availableUsers.filter(
      (u) => matches(`${u.name} ${u.lastName}`) || matches(u.email || '') || matches(u.username || '')
    )
  }, [availableUsers, query])

  const filteredShared = useMemo(() => {
    if (!query.trim()) return activeShares
    return activeShares.filter((s) => {
      const u = s.toUser
      return matches(`${u.name} ${u.lastName}`) || matches(u.email || '') || matches(u.username || '')
    })
  }, [activeShares, query])

  const rows: Array<{ key: string; user: DjSoldShareItem['toUser']; status?: DjSoldShareItem['status'] }> =
    tab === 'available'
      ? filteredAvailable.map((u) => ({ key: u.id, user: u }))
      : filteredShared.map((s) => ({ key: s.id, user: s.toUser, status: s.status }))

  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  // Si el filtro reduce la lista y la página actual ya no existe, se cae a la última.
  const currentPage = Math.min(page, totalPages)
  const pageStart = (currentPage - 1) * PAGE_SIZE
  const visible = rows.slice(pageStart, pageStart + PAGE_SIZE)

  useEffect(() => {
    setPage(1)
  }, [query, tab])

  const toggle = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))

  // Opera sobre el conjunto FILTRADO completo, no sobre la página: "todos" limitado a los
  // 8 que se ven sería engañoso. La selección se conserva al cambiar de página.
  // "Todos" solo abarca los elegibles: incluir a los que el backend rechaza convertiría
  // el atajo en un error garantizado.
  const selectableUsers = useMemo(() => filteredAvailable.filter(isEligible), [filteredAvailable])
  const allFilteredSelected =
    selectableUsers.length > 0 && selectableUsers.every((u) => selectedIds.includes(u.id))
  const toggleAllFiltered = () => {
    // Set en vez de .some() anidado dentro del updater: mismo resultado, un nivel
    // menos de función anidada (S2004 marcaba >4 niveles con el .some() adentro).
    const selectableIds = new Set(selectableUsers.map((u) => u.id))
    setSelectedIds((prev) =>
      allFilteredSelected
        ? prev.filter((id) => !selectableIds.has(id))
        : [...new Set([...prev, ...selectableIds])]
    )
  }

  // Instructores seleccionados cuya membresía empezó DESPUÉS de la fecha de la carpeta.
  // Comparación solo por día (yyyy-mm-dd), igual criterio que el backend: la hora no cuenta.
  const dayKey = (value?: string | null) => (value ? String(value).slice(0, 10) : '')
  const folderDay = dayKey(folderCreatedAt)
  const lateSelectedUsers = useMemo(() => {
    if (!folderDay) return []
    return availableUsers.filter((u) => {
      if (!selectedIds.includes(u.id)) return false
      const started = dayKey(u.subscriptionStartedAt)
      return !!started && started > folderDay
    })
  }, [availableUsers, selectedIds, folderDay])

  const doShare = async (allowLateSubscribers: boolean) => {
    setSubmitting(true)
    setError('')
    try {
      await shareDjSoldPlaylist(folderId, selectedIds, undefined, { allowLateSubscribers })
      onShared(selectedIds.length)
    } catch (e: any) {
      // El backend detectó membresías posteriores a la carpeta y devolvió a quiénes afecta:
      // se abre la confirmación con SUS datos. Este es el camino confiable — el cálculo
      // local solo sirve cuando el frontend recibió las dos fechas, y no siempre las tiene.
      if (e?.code === 'LATE_SUBSCRIBERS' && Array.isArray(e?.lateSubscribers)) {
        setServerLate({ users: e.lateSubscribers, folderCreatedAt: e.folderCreatedAt ?? null })
        setConfirmLate(true)
        setSubmitting(false)
        return
      }
      setError(e?.message || 'No se pudo compartir la carpeta')
      setConfirmLate(false)
    } finally {
      setSubmitting(false)
    }
  }

  const submit = async () => {
    if (!selectedIds.length) {
      setError('Selecciona al menos un usuario')
      return
    }
    // Si alguno se suscribió después de la carpeta, se pregunta antes de enviar: el backend
    // los descartaría en silencio y el admin solo vería un error genérico.
    if (lateSelectedUsers.length) {
      setError('')
      setConfirmLate(true)
      return
    }
    await doShare(false)
  }

  return (
    <div className="fixed inset-0 z-[240] flex flex-col justify-end">
      <button type="button" className="absolute inset-0 bg-black/60" onClick={onClose} aria-label="Cerrar" />
      <div
        // pb generoso: los botones quedaban por debajo de la barra de navegación inferior.
        className="relative liquid-glass-strong rounded-t-2xl p-5 pb-[calc(max(env(safe-area-inset-bottom),12px)+100px)] max-h-[calc(100dvh-110px)] overflow-y-auto no-scrollbar overscroll-contain"
        style={{ marginBottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),0px) + 65px)' : 'max(env(safe-area-inset-bottom), 0px)' }}
      >
        <div className="w-12 h-1 rounded-full bg-white/20 mx-auto mb-3" />
        <h3 className="font-bold text-lg mb-1">Compartir «{folderName}»</h3>
        <p className="text-[11px] theme-text-muted mb-3">
          Solo instructores con suscripción activa y que se hayan suscrito antes de la fecha de
          esta carpeta pueden recibirla.
        </p>

        <div className="flex gap-2 mb-3">
          <button
            type="button"
            onClick={() => setTab('available')}
            className={`px-3 py-1.5 rounded-full text-xs font-bold border ${
              tab === 'available' ? 'bg-xtreme-green text-black border-transparent' : 'theme-soft border-white/10'
            }`}
          >
            Sin la carpeta ({availableUsers.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('shared')}
            className={`px-3 py-1.5 rounded-full text-xs font-bold border ${
              tab === 'shared' ? 'bg-xtreme-green text-black border-transparent' : 'theme-soft border-white/10'
            }`}
          >
            Ya la tienen ({activeShares.length})
          </button>
        </div>

        <div className="mb-3 h-11 rounded-xl theme-soft border border-white/10 px-3 flex items-center gap-2">
          <Icon name="search" className="theme-text-secondary text-[20px]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar por nombre, correo o usuario..."
            className="flex-1 bg-transparent outline-none text-sm"
          />
          {query && (
            <button onClick={() => setQuery('')} aria-label="Limpiar" className="theme-text-secondary">
              <Icon name="close" className="text-[18px]" />
            </button>
          )}
        </div>

        {tab === 'available' && (
          <div className="mb-3 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={toggleAllFiltered}
              disabled={!filteredAvailable.length}
              className="px-3 py-1.5 rounded-full text-xs font-bold theme-soft theme-pressable disabled:opacity-50"
            >
              {allFilteredSelected ? 'Deseleccionar todos' : `Seleccionar todos (${selectableUsers.length})`}
            </button>
            <span className="text-xs theme-text-secondary">{selectedIds.length} seleccionado(s)</span>
          </div>
        )}

        <div className="space-y-1 mb-4">
          {loadingShares && (
            <p className="text-sm theme-text-secondary text-center py-4">Cargando...</p>
          )}
          {!loadingShares && rows.length === 0 && (
            <p className="text-sm theme-text-secondary text-center py-4">
              {tab === 'available'
                ? availableUsers.length === 0
                  ? 'Todos los instructores ya tienen esta carpeta.'
                  : 'Ningún usuario coincide con la búsqueda.'
                : activeShares.length === 0
                  ? 'Todavía nadie tiene esta carpeta.'
                  : 'Ningún usuario coincide con la búsqueda.'}
            </p>
          )}
          {!loadingShares &&
            visible.map((row) => {
              const checked = selectedIds.includes(row.user.id)
              const eligible = isEligible(row.user)
              const selectable = tab === 'available' && eligible
              return (
                <button
                  key={row.key}
                  type="button"
                  onClick={() => selectable && toggle(row.user.id)}
                  disabled={!selectable}
                  className={rowClassName(tab, selectable, checked, eligible)}
                >
                  {rowStatusIcon(tab, eligible, checked)}
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold truncate">
                      {row.user.name} {row.user.lastName}
                    </span>
                    <span className="block text-[11px] theme-text-secondary truncate">
                      {row.user.username ? `@${row.user.username} · ` : ''}{row.user.email}
                    </span>
                  </span>
                  {row.status && (
                    <span className="text-[10px] font-bold theme-text-secondary shrink-0">
                      {shareStatusLabel(row.status)}
                    </span>
                  )}
                  {tab === 'available' && !eligible && (
                    <span className="text-[10px] font-bold text-amber-300 shrink-0">Sin suscripción</span>
                  )}
                </button>
              )
            })}
        </div>

        {rows.length > PAGE_SIZE && (
          <div className="flex items-center justify-between gap-2 mb-4">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={currentPage <= 1}
              className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center disabled:opacity-40"
              aria-label="Página anterior"
            >
              <Icon name="chevron_left" className="text-[20px]" />
            </button>
            <span className="text-[11px] theme-text-secondary">
              {pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, rows.length)} de {rows.length}
              <span className="theme-text-muted"> · pág. {currentPage}/{totalPages}</span>
            </span>
            <button
              type="button"
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage >= totalPages}
              className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center disabled:opacity-40"
              aria-label="Página siguiente"
            >
              <Icon name="chevron_right" className="text-[20px]" />
            </button>
          </div>
        )}

        {error && (
          <p className="text-xs text-red-300 bg-red-500/10 border border-red-400/30 rounded-lg px-3 py-2 mb-3">
            {error}
          </p>
        )}

        <div className="flex gap-2">
          <button
            onClick={onClose}
            disabled={submitting}
            className="flex-1 theme-soft border border-white/10 rounded-xl py-2.5 text-sm font-bold disabled:opacity-60"
          >
            Cerrar
          </button>
          {tab === 'available' && (
            <button
              onClick={() => void submit()}
              disabled={submitting || !selectedIds.length}
              className="flex-1 btn-base btn-primary rounded-xl py-2.5 text-sm font-bold disabled:opacity-60"
            >
              {submitting ? 'Compartiendo...' : 'Compartir'}
            </button>
          )}
        </div>
      </div>

      {/* Confirmación: hay seleccionados cuya membresía nació después de la carpeta.
          "Sí" comparte con TODOS los seleccionados (el backend recibe el override).
          "No" no comparte nada y deja la selección intacta para que el admin destilde. */}
      {confirmLate && (
        <div className="absolute inset-0 z-[10] flex items-center justify-center bg-black/70 px-4">
          <div className="w-full max-w-sm rounded-2xl theme-surface border border-white/10 p-5 space-y-4">
            <h4 className="text-base font-bold">Membresía posterior a la carpeta</h4>
            <p className="text-sm theme-text-secondary">
              Existen usuarios donde su fecha de membresía fue después de la creación de esta
              carpeta, ¿estás seguro de compartirla?
            </p>
            <div className="theme-soft rounded-lg px-3 py-2 max-h-40 overflow-y-auto">
              {(serverLate
                ? serverLate.users.map((u) => ({ key: String(u.id), email: u.email, started: u.subscriptionStartedAt }))
                : lateSelectedUsers.map((u) => ({ key: u.id, email: u.email, started: u.subscriptionStartedAt }))
              ).map((u) => (
                <p key={u.key} className="text-xs font-semibold truncate">
                  {u.email}
                  <span className="theme-text-muted font-normal">
                    {' '}· membresía {dayKey(u.started) || 'sin fecha'}
                  </span>
                </p>
              ))}
            </div>
            <p className="text-[11px] theme-text-muted">
              Carpeta creada el {dayKey(serverLate?.folderCreatedAt) || folderDay || '—'}. Si eliges
              «No», no se comparte nada y puedes destildar esos usuarios.
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => { setConfirmLate(false); setServerLate(null) }}
                disabled={submitting}
                className="flex-1 theme-soft border border-white/10 rounded-xl py-2.5 text-sm font-bold disabled:opacity-60"
              >
                No
              </button>
              <button
                onClick={() => void doShare(true)}
                disabled={submitting}
                className="flex-1 btn-base btn-primary rounded-xl py-2.5 text-sm font-bold disabled:opacity-60"
              >
                {submitting ? 'Compartiendo...' : 'Sí, compartir'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
