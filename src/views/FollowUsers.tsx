import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLibraryStore } from '../stores/libraryStore'
import type { SocialUser } from '../stores/libraryStore'
import { Skeleton, SkeletonCircle } from '../components/Skeleton'
import { getApiUrl } from '../config'
import Avatar from '../components/Avatar'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const PAGE_SIZE = 5

// Defined at module scope (not inside FollowUsers) so its identity stays stable
// across re-renders — otherwise every re-render (e.g. the player progress tick
// while a song is playing) would create a new component type here, forcing
// React to unmount/remount each row (and its Avatar, resetting its skeleton).
function FollowUserRow({
  user,
  workingId,
  onOpen,
  onToggleFollow,
}: {
  user: SocialUser
  workingId: string | null
  onOpen: (id: string) => void
  onToggleFollow: (user: SocialUser) => void
}) {
  const label = user.username || `${user.name} ${user.lastName}`.trim() || '?'
  return (
    <div className="w-full flex items-center gap-3 rounded-2xl theme-surface border border-white/10 p-3">
      <button
        onClick={() => onOpen(user.id)}
        className="flex items-center gap-3 flex-1 min-w-0 text-left theme-pressable"
      >
        <Avatar src={user.avatarUrl ? getApiUrl(user.avatarUrl) : ''} label={label} size={56} />
        <div className="flex-1 min-w-0">
          <p className="font-bold truncate flex items-center gap-1">
            {user.name} {user.lastName}
            <Icon
              name="verified"
              className={`text-[15px] ${user.subscriptionActive ? 'text-blue-500' : 'text-gray-500'}`}
            />
          </p>
          {user.username && <p className="text-xs text-gray-400 truncate">@{user.username}</p>}
        </div>
      </button>
      <button
        type="button"
        disabled={workingId === user.id}
        onClick={() => onToggleFollow(user)}
        className={`shrink-0 px-4 py-2 rounded-full text-xs font-bold transition-colors disabled:opacity-60 ${
          user.isFollowing ? 'theme-soft text-gray-200' : 'bg-xtreme-green text-black'
        }`}
      >
        {workingId === user.id ? '...' : user.isFollowing ? 'Siguiendo' : 'Seguir'}
      </button>
    </div>
  )
}

export default function FollowUsers() {
  const navigate = useNavigate()
  const discoverUsers = useLibraryStore((s) => s.discoverUsers)
  const fetchDiscoverUsers = useLibraryStore((s) => s.fetchDiscoverUsers)
  const followUser = useLibraryStore((s) => s.followUser)
  const unfollowUser = useLibraryStore((s) => s.unfollowUser)

  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [workingId, setWorkingId] = useState<string | null>(null)
  const [toast, setToast] = useState('')
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)

  const showToast = (message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 2200)
  }

  useEffect(() => {
    setLoading(true)
    void fetchDiscoverUsers().finally(() => setLoading(false))
  }, [fetchDiscoverUsers])

  useEffect(() => {
    const handle = window.setTimeout(() => {
      setVisibleCount(PAGE_SIZE)
      void fetchDiscoverUsers(query)
    }, 300)
    return () => window.clearTimeout(handle)
  }, [query, fetchDiscoverUsers])

  const handleToggleFollow = async (user: SocialUser) => {
    if (workingId) return
    setWorkingId(user.id)
    try {
      if (user.isFollowing) {
        await unfollowUser(user.id)
      } else {
        await followUser(user.id)
      }
    } catch (e: any) {
      showToast(e?.message || 'No se pudo procesar la solicitud')
    } finally {
      setWorkingId(null)
    }
  }

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-5 pb-3 flex items-center gap-2">
        <button onClick={() => navigate(-1)} className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0" aria-label="Volver">
          <Icon name="arrow_back" />
        </button>
        <div>
          <h1 className="text-lg font-bold leading-none">Seguir usuarios</h1>
          <p className="text-xs theme-text-secondary mt-1">Descubre y sigue a DJ e Instructores.</p>
        </div>
      </div>

      <div className="px-4 mt-3">
        <div className="relative">
          <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-base theme-text-secondary" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar por usuario, nombre o correo..."
            className="w-full theme-soft border border-white/10 rounded-lg pl-9 pr-3 py-2.5 text-sm"
          />
        </div>
      </div>

      <div className="px-4 mt-3">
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
        ) : discoverUsers.length === 0 ? (
          <p className="text-sm text-gray-500 py-10 text-center">
            {query ? 'No se encontraron usuarios.' : 'Todavía no hay DJ o Instructores para seguir.'}
          </p>
        ) : (
          <>
            <div className="space-y-2 list-end-safe">
              {discoverUsers.slice(0, visibleCount).map((user) => (
                <FollowUserRow
                  key={user.id}
                  user={user}
                  workingId={workingId}
                  onOpen={(id) => navigate(`/people/${id}`)}
                  onToggleFollow={handleToggleFollow}
                />
              ))}
            </div>
            {visibleCount < discoverUsers.length && (
              <button
                onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
                className="btn-base btn-secondary mt-3 w-full py-2 rounded-xl text-sm font-bold"
              >
                Ver más ({discoverUsers.length - visibleCount})
              </button>
            )}
          </>
        )}
      </div>

      {toast && (
        <div className="fixed bottom-36 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[230] fade-in-up">
          {toast}
        </div>
      )}
    </div>
  )
}
