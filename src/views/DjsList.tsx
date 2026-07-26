import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { useLibraryStore } from '../stores/libraryStore'
import type { UserSummary } from '../stores/libraryStore'
import { Skeleton, SkeletonCircle } from '../components/Skeleton'
import { getApiUrl } from '../config'
import Avatar from '../components/Avatar'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

// Defined at module scope (not inside DjsList) so its identity stays stable
// across re-renders — otherwise every re-render (e.g. the player progress tick
// while a song is playing) would create a new component type here, forcing
// React to unmount/remount each row (and its Avatar, resetting its skeleton).
function DjListRow({
  djUser,
  folders,
  promotions,
  onOpen,
}: {
  djUser: UserSummary
  folders: number
  promotions: number
  onOpen: (id: string) => void
}) {
  const label = djUser.username || `${djUser.name} ${djUser.lastName}`.trim() || '?'
  return (
    <button
      onClick={() => onOpen(djUser.id)}
      className="w-full flex items-center gap-3 rounded-2xl theme-surface border border-white/10 p-3 theme-pressable text-left"
    >
      <Avatar src={djUser.avatarUrl ? getApiUrl(djUser.avatarUrl) : ''} label={label} size={56} />
      <div className="flex-1 min-w-0">
        <p className="font-bold truncate">{djUser.name} {djUser.lastName}</p>
        {djUser.username && <p className="text-xs text-gray-400 truncate">@{djUser.username}</p>}
        <p className="text-[11px] text-gray-500 mt-0.5">
          {folders === 0 && promotions === 0 && 'Sin contenido aún'}
          {folders > 0 && `${folders} carpeta${folders === 1 ? '' : 's'}`}
          {folders > 0 && promotions > 0 && ' · '}
          {promotions > 0 && `${promotions} promoción${promotions === 1 ? '' : 'es'}`}
        </p>
      </div>
      <Icon name="chevron_right" className="text-gray-500" />
    </button>
  )
}

export default function DjsList() {
  const navigate = useNavigate()
  const authUser = useAuthStore((s) => s.user)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const isDj = authUser?.role === 'DJ'
  // Un DJ normal solo ve su propia entrada. Con gen_djs_directory_view (o
  // dj_master_access, que ya incluye esto) también ve al resto de DJs.
  const canViewDjDirectory = hasPermission('gen_djs_directory_view') || hasPermission('dj_master_access')

  const djSharedPlaylists = useLibraryStore((s) => s.djSharedPlaylists)
  const activePromotions = useLibraryStore((s) => s.activePromotions)
  const djsDirectory = useLibraryStore((s) => s.djsDirectory)
  const fetchDjSharedPlaylists = useLibraryStore((s) => s.fetchDjSharedPlaylists)
  const fetchActivePromotions = useLibraryStore((s) => s.fetchActivePromotions)
  const fetchDjsDirectory = useLibraryStore((s) => s.fetchDjsDirectory)

  const djSoldPlaylists = useLibraryStore((s) => s.djSoldPlaylists)
  const myPromotions = useLibraryStore((s) => s.myPromotions)
  const fetchDjSoldPlaylists = useLibraryStore((s) => s.fetchDjSoldPlaylists)
  const fetchMyPromotions = useLibraryStore((s) => s.fetchMyPromotions)

  const [loading, setLoading] = useState(true)

  useEffect(() => {
    setLoading(true)
    const tasks = isDj
      ? canViewDjDirectory
        ? [fetchDjSoldPlaylists(), fetchMyPromotions(), fetchDjSharedPlaylists(), fetchActivePromotions(), fetchDjsDirectory()]
        : [fetchDjSoldPlaylists(), fetchMyPromotions()]
      : [fetchDjSharedPlaylists(), fetchActivePromotions(), fetchDjsDirectory()]
    void Promise.allSettled(tasks).then(() => setLoading(false))
  }, [isDj, canViewDjDirectory, fetchDjSharedPlaylists, fetchActivePromotions, fetchDjSoldPlaylists, fetchMyPromotions, fetchDjsDirectory])

  // Para DJ: entrada única con su propio perfil
  const ownDjEntry = useMemo((): { djUser: UserSummary; folders: number; promotions: number } | null => {
    if (!isDj || !authUser) return null
    return {
      djUser: {
        id: String(authUser.id),
        name: authUser.name,
        lastName: authUser.lastName,
        username: authUser.username ?? null,
        avatarUrl: authUser.avatarUrl ?? null,
      } as UserSummary,
      folders: djSoldPlaylists.length,
      promotions: myPromotions.length,
    }
  }, [isDj, authUser, djSoldPlaylists.length, myPromotions.length])

  // Para instructor/admin, y para DJ con gen_djs_directory_view: lista los
  // demás DJs registrados (con o sin contenido visible aún). Un DJ nunca se
  // ve a sí mismo repetido acá — ya tiene su propia entrada en ownDjEntry.
  const djs = useMemo(() => {
    if (isDj && !canViewDjDirectory) return []
    const ownId = isDj ? String(authUser?.id || '') : ''
    const map = new Map<string, { djUser: UserSummary; folders: number; promotions: number }>()
    djsDirectory.forEach((u) => {
      const id = String(u.id)
      if (!id || id === ownId) return
      map.set(id, { djUser: u, folders: 0, promotions: 0 })
    })
    djSharedPlaylists
      .filter((pl) => pl.isPublic)
      .forEach((pl) => {
        const id = String(pl.djUser.id)
        if (id === ownId) return
        const entry = map.get(id) || { djUser: pl.djUser, folders: 0, promotions: 0 }
        entry.folders += 1
        map.set(id, entry)
      })
    activePromotions.forEach((promo) => {
      const id = String(promo.djUser.id)
      if (id === ownId) return
      const entry = map.get(id) || { djUser: promo.djUser, folders: 0, promotions: 0 }
      entry.promotions += 1
      map.set(id, entry)
    })
    return Array.from(map.values()).sort((a, b) =>
      `${a.djUser.name} ${a.djUser.lastName}`.localeCompare(`${b.djUser.name} ${b.djUser.lastName}`)
    )
  }, [isDj, canViewDjDirectory, authUser?.id, djSharedPlaylists, activePromotions, djsDirectory])

  // No-DJ: una sola lista plana, como siempre. DJ: su propia fila separada del
  // resto con un encabezado "Otros DJs" (solo si además puede verlos).
  const list = isDj ? [...(ownDjEntry ? [ownDjEntry] : []), ...djs] : djs
  const showOthersHeader = isDj && canViewDjDirectory && !loading && djs.length > 0
  const emptyMsg = 'Todavía no hay carpetas públicas ni promociones disponibles para ti.'

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-5 pb-3">
        <h1 className="text-[26px] leading-none font-black">DJs</h1>
        <p className="text-sm theme-text-secondary mt-2">
          {isDj
            ? canViewDjDirectory
              ? 'Tu contenido y el de los demás DJs.'
              : 'Tu contenido como DJ.'
            : 'Carpetas públicas y promociones por DJ.'}
        </p>
      </div>

      <div className="px-4 mt-2">
        {loading ? (
          <div className="space-y-2">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="w-full flex items-center gap-3 rounded-2xl theme-surface border border-white/10 p-3">
                <SkeletonCircle size={56} />
                <div className="flex-1 min-w-0 space-y-2">
                  <Skeleton className="h-3.5" style={{ width: '50%' }} />
                  <Skeleton className="h-2.5" style={{ width: '30%' }} />
                </div>
              </div>
            ))}
          </div>
        ) : list.length === 0 ? (
          <p className="text-sm text-gray-500 py-10 text-center">{emptyMsg}</p>
        ) : (
          <div className="space-y-2 list-end-safe">
            {isDj && ownDjEntry && (
              <DjListRow
                key={ownDjEntry.djUser.id}
                djUser={ownDjEntry.djUser}
                folders={ownDjEntry.folders}
                promotions={ownDjEntry.promotions}
                onOpen={(id) => navigate(`/dj/${id}`)}
              />
            )}
            {showOthersHeader && (
              <p className="pt-3 pb-1 text-xs font-bold uppercase tracking-wider text-gray-500">
                Otros DJs
              </p>
            )}
            {djs.map(({ djUser, folders, promotions }) => (
              <DjListRow
                key={djUser.id}
                djUser={djUser}
                folders={folders}
                promotions={promotions}
                onOpen={(id) => navigate(`/dj/${id}`)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
