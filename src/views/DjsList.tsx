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

export default function DjsList() {
  const navigate = useNavigate()
  const authUser = useAuthStore((s) => s.user)
  const isDj = authUser?.role === 'DJ'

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
      ? [fetchDjSoldPlaylists(), fetchMyPromotions()]
      : [fetchDjSharedPlaylists(), fetchActivePromotions(), fetchDjsDirectory()]
    void Promise.allSettled(tasks).then(() => setLoading(false))
  }, [isDj, fetchDjSharedPlaylists, fetchActivePromotions, fetchDjSoldPlaylists, fetchMyPromotions, fetchDjsDirectory])

  // Para DJ: entrada única con su propio perfil
  const ownDjEntry = useMemo((): { djUser: UserSummary; folders: number; promotions: number } | null => {
    if (!isDj || !authUser) return null
    return {
      djUser: {
        id: String(authUser.id),
        name: authUser.name,
        lastName: authUser.lastName,
        username: authUser.username ?? null,
      } as UserSummary,
      folders: djSoldPlaylists.length,
      promotions: myPromotions.length,
    }
  }, [isDj, authUser, djSoldPlaylists.length, myPromotions.length])

  // Para instructor/admin: lista todos los DJs registrados (con o sin contenido visible aún)
  const djs = useMemo(() => {
    if (isDj) return []
    const map = new Map<string, { djUser: UserSummary; folders: number; promotions: number }>()
    djsDirectory.forEach((u) => {
      const id = String(u.id)
      if (!id) return
      map.set(id, { djUser: u, folders: 0, promotions: 0 })
    })
    djSharedPlaylists
      .filter((pl) => pl.isPublic)
      .forEach((pl) => {
        const id = String(pl.djUser.id)
        const entry = map.get(id) || { djUser: pl.djUser, folders: 0, promotions: 0 }
        entry.folders += 1
        map.set(id, entry)
      })
    activePromotions.forEach((promo) => {
      const id = String(promo.djUser.id)
      const entry = map.get(id) || { djUser: promo.djUser, folders: 0, promotions: 0 }
      entry.promotions += 1
      map.set(id, entry)
    })
    return Array.from(map.values()).sort((a, b) =>
      `${a.djUser.name} ${a.djUser.lastName}`.localeCompare(`${b.djUser.name} ${b.djUser.lastName}`)
    )
  }, [isDj, djSharedPlaylists, activePromotions, djsDirectory])

  const DjRow = ({ djUser, folders, promotions }: { djUser: UserSummary; folders: number; promotions: number }) => {
    const label = djUser.username || `${djUser.name} ${djUser.lastName}`.trim() || '?'
    return (
      <button
        onClick={() => navigate(`/dj/${djUser.id}`)}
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

  const list = isDj ? (ownDjEntry ? [ownDjEntry] : []) : djs
  const emptyMsg = 'Todavía no hay carpetas públicas ni promociones disponibles para ti.'

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-5 pb-3">
        <h1 className="text-[26px] leading-none font-black">DJs</h1>
        <p className="text-sm theme-text-secondary mt-2">
          {isDj ? 'Tu contenido como DJ.' : 'Carpetas públicas y promociones por DJ.'}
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
            {list.map(({ djUser, folders, promotions }) => (
              <DjRow key={djUser.id} djUser={djUser} folders={folders} promotions={promotions} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
