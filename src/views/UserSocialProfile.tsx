import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { useLibraryStore } from '../stores/libraryStore'
import { usePlayerStore } from '../stores/playerStore'
import { SkeletonCircle, SkeletonText } from '../components/Skeleton'
import ShareToUserSheet from '../components/ShareToUserSheet'
import { getApiUrl } from '../config'
import Avatar from '../components/Avatar'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const statusLabel: Record<string, string> = {
  PENDING: 'Pendiente',
  ACCEPTED: 'Aceptada',
  REJECTED: 'Rechazada',
}

export default function UserSocialProfile() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const authUser = useAuthStore((s) => s.user)
  const socialProfile = useLibraryStore((s) => s.socialProfile)
  const fetchSocialProfile = useLibraryStore((s) => s.fetchSocialProfile)
  const sharedWithUser = useLibraryStore((s) => s.sharedWithUser)
  const fetchSharedWithUser = useLibraryStore((s) => s.fetchSharedWithUser)
  const followUser = useLibraryStore((s) => s.followUser)
  const unfollowUser = useLibraryStore((s) => s.unfollowUser)

  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isExpanded = usePlayerStore((s) => s.isExpanded)
  const hasMiniPlayer = !!currentTrack && !isExpanded

  const [loading, setLoading] = useState(true)
  const [followWorking, setFollowWorking] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [toast, setToast] = useState('')

  const showToast = (message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 2200)
  }

  useEffect(() => {
    if (!id) return
    setLoading(true)
    void Promise.allSettled([fetchSocialProfile(id), fetchSharedWithUser(id)]).then(() => setLoading(false))
  }, [id, fetchSocialProfile, fetchSharedWithUser])

  const isSelf = !!authUser && String(authUser.id) === String(id)

  const handleToggleFollow = async () => {
    if (!socialProfile || followWorking) return
    setFollowWorking(true)
    try {
      if (socialProfile.isFollowing) {
        await unfollowUser(socialProfile.id)
      } else {
        await followUser(socialProfile.id)
      }
    } catch (e: any) {
      showToast(e?.message || 'No se pudo procesar la solicitud')
    } finally {
      setFollowWorking(false)
    }
  }

  if (loading) {
    return (
      <div className="theme-app-bg min-h-screen pb-28 px-4 pt-5">
        <div className="flex items-center gap-4">
          <SkeletonCircle size={80} />
          <div className="flex-1 space-y-2">
            <SkeletonText width="60%" />
            <SkeletonText width="40%" />
          </div>
        </div>
      </div>
    )
  }

  if (!socialProfile) {
    return (
      <div className="theme-app-bg min-h-screen pb-28">
        <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
          <button onClick={() => navigate(-1)} className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0" aria-label="Volver">
            <Icon name="arrow_back" />
          </button>
          <h1 className="text-lg font-bold">Perfil</h1>
        </div>
        <p className="text-sm text-gray-500 px-4 py-10 text-center">No se encontró este usuario.</p>
      </div>
    )
  }

  const label = socialProfile.username || `${socialProfile.name} ${socialProfile.lastName}`.trim() || '?'

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
        <button onClick={() => navigate(-1)} className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0" aria-label="Volver">
          <Icon name="arrow_back" />
        </button>
        <h1 className="text-lg font-bold">Perfil</h1>
      </div>

      <div className="px-4 pt-4 flex items-center gap-4">
        <Avatar src={socialProfile.avatarUrl ? getApiUrl(socialProfile.avatarUrl) : ''} label={label} size={80} />
        <div className="flex-1 min-w-0">
          <p className="text-lg font-bold truncate flex items-center gap-1">
            {socialProfile.name} {socialProfile.lastName}
            <Icon
              name="verified"
              className={`text-[16px] ${socialProfile.subscriptionActive ? 'text-blue-500' : 'text-gray-500'}`}
            />
          </p>
          {socialProfile.username && <p className="text-sm text-gray-400 truncate">@{socialProfile.username}</p>}
          <p className="text-xs text-gray-400 mt-1">
            Seguidores: <span className="font-bold text-white">{socialProfile.followersCount ?? 0}</span>
          </p>
        </div>
      </div>

      {!isSelf && (
        <div className="px-4 mt-4 flex items-center gap-2">
          <button
            type="button"
            disabled={followWorking}
            onClick={() => void handleToggleFollow()}
            className={`flex-1 py-2.5 rounded-full text-sm font-bold transition-colors disabled:opacity-60 ${
              socialProfile.isFollowing ? 'theme-soft text-gray-200' : 'bg-xtreme-green text-black'
            }`}
          >
            {followWorking ? '...' : socialProfile.isFollowing ? 'Siguiendo' : 'Seguir'}
          </button>
          <button
            type="button"
            onClick={() => setShareOpen(true)}
            className="flex-1 py-2.5 rounded-full text-sm font-bold theme-soft text-gray-200 theme-pressable"
          >
            Compartir
          </button>
        </div>
      )}

      <div className="px-4 mt-6">
        <h2 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Playlists compartidas</h2>
        {sharedWithUser.length === 0 ? (
          <p className="text-sm text-gray-500">Todavía no le has compartido ninguna playlist.</p>
        ) : (
          <div className="space-y-2 list-end-safe">
            {sharedWithUser.map((item) => (
              <div key={item.id} className="rounded-xl theme-surface border border-white/10 p-3 flex items-center gap-3">
                <div className="w-10 h-10 rounded-full theme-soft flex items-center justify-center shrink-0">
                  <Icon name={item.kind === 'uploaded' ? 'upload_file' : 'queue_music'} className="text-xtreme-blue" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold truncate">{item.name}</p>
                  <p className="text-[11px] text-gray-400 truncate">
                    {item.kind === 'playlist' ? (item.isPublic ? 'Pública' : 'Privada') : 'Subida'}
                  </p>
                </div>
                <span
                  className={`text-[10px] font-bold px-2 py-1 rounded-full shrink-0 ${
                    item.status === 'ACCEPTED'
                      ? 'bg-xtreme-green/20 text-xtreme-green'
                      : item.status === 'REJECTED'
                      ? 'bg-red-500/20 text-red-300'
                      : 'bg-yellow-500/20 text-yellow-300'
                  }`}
                >
                  {statusLabel[item.status] || item.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {shareOpen && (
        <ShareToUserSheet
          targetUserId={socialProfile.id}
          targetLabel={socialProfile.name}
          hasMiniPlayer={hasMiniPlayer}
          onClose={() => setShareOpen(false)}
          onShared={() => {
            showToast('Playlists compartidas')
            void fetchSharedWithUser(socialProfile.id)
          }}
        />
      )}

      {toast && (
        <div className="fixed bottom-36 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[230] fade-in-up">
          {toast}
        </div>
      )}
    </div>
  )
}
