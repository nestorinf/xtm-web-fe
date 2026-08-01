import { useMemo, useRef, useState } from 'react'
import Backdrop from './Backdrop'
import { useLibraryStore } from '../stores/libraryStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

interface SelectableItem {
  id: string
  name: string
  kind: 'playlist' | 'uploaded'
  isPublic: boolean
  trackCount: number
}

export default function ShareToUserSheet({
  targetUserId,
  targetLabel,
  hasMiniPlayer,
  onClose,
  onShared,
}: {
  targetUserId: string
  targetLabel: string
  hasMiniPlayer: boolean
  onClose: () => void
  onShared: () => void
}) {
  const playlists = useLibraryStore((s) => s.playlists)
  const uploadedPlaylists = useLibraryStore((s) => s.uploadedPlaylists)
  const sharePlaylist = useLibraryStore((s) => s.sharePlaylist)
  const shareUploadedPlaylist = useLibraryStore((s) => s.shareUploadedPlaylist)

  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const startYRef = useRef(0)

  const items: SelectableItem[] = useMemo(() => {
    const fromPlaylists = playlists.map((p) => ({
      id: `playlist_${p.id}`,
      name: p.name,
      kind: 'playlist' as const,
      isPublic: !!p.isPublic,
      trackCount: p.tracks.length,
    }))
    const fromUploaded = uploadedPlaylists.map((p) => ({
      id: `uploaded_${p.id}`,
      name: p.name,
      kind: 'uploaded' as const,
      isPublic: false,
      trackCount: p.tracks.length,
    }))
    return [...fromPlaylists, ...fromUploaded]
  }, [playlists, uploadedPlaylists])

  const toggle = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id]))
  }

  const handleSubmit = async () => {
    if (!selectedIds.length || submitting) return
    setSubmitting(true)
    setError('')
    try {
      for (const compositeId of selectedIds) {
        const [kind, ...rest] = compositeId.split('_')
        const rawId = rest.join('_')
        if (kind === 'playlist') {
          await sharePlaylist(rawId, targetUserId)
        } else {
          await shareUploadedPlaylist(rawId, targetUserId)
        }
      }
      onShared()
      onClose()
    } catch (e: any) {
      setError(e?.message || 'No se pudo compartir')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[97] flex flex-col justify-end"
      onTouchStart={(event) => {
        const touch = event.touches[0]
        if (touch) startYRef.current = touch.clientY
      }}
      onTouchEnd={(event) => {
        const touch = event.changedTouches[0]
        if (touch && startYRef.current && touch.clientY - startYRef.current > 90) onClose()
        startYRef.current = 0
      }}
    >
      <Backdrop className="absolute inset-0 bg-black/40" onClose={onClose} />
      <div
        className="relative liquid-glass-strong rounded-t-2xl p-5 pb-[calc(max(env(safe-area-inset-bottom),10px)+65px)] max-h-[calc(100dvh-110px)] overflow-y-auto no-scrollbar overscroll-contain"
        style={{ marginBottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),0px) + 65px)' : 'max(env(safe-area-inset-bottom), 0px)' }}
      >
        <div className="w-12 h-1 rounded-full bg-white/20 mx-auto mb-3" />
        <h3 className="font-bold text-lg mb-1">Compartir con {targetLabel}</h3>
        <p className="text-xs text-gray-400 mb-3">Selecciona 1 o varias playlists para compartir.</p>

        {items.length === 0 ? (
          <p className="text-sm text-gray-500 py-6 text-center">Todavía no tienes playlists para compartir.</p>
        ) : (
          <div className="space-y-1.5 max-h-[42vh] overflow-y-auto no-scrollbar list-end-safe">
            {items.map((item) => {
              const checked = selectedIds.includes(item.id)
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => toggle(item.id)}
                  className={`w-full flex items-center gap-3 p-3 rounded-xl border text-left ${checked ? 'border-xtreme-green bg-xtreme-green/10' : 'border-white/10 theme-soft theme-pressable'}`}
                >
                  <div className="w-10 h-10 rounded-full theme-soft flex items-center justify-center shrink-0">
                    <Icon name={item.kind === 'uploaded' ? 'upload_file' : 'queue_music'} className="text-xtreme-blue" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold truncate">{item.name}</p>
                    <p className="text-xs text-gray-400 truncate">
                      {item.trackCount} canciones{item.kind === 'playlist' ? ' · Privada' : ' · Subida'}
                    </p>
                  </div>
                  <Icon name={checked ? 'check_circle' : 'radio_button_unchecked'} className={checked ? 'text-xtreme-green text-[20px]' : 'text-gray-500 text-[20px]'} />
                </button>
              )
            })}
          </div>
        )}

        {error && <p className="text-xs text-red-400 mt-2">{error}</p>}

        <div className="sticky bottom-0 mt-3 pt-3 bg-[color:var(--bg-elevated)]/88 backdrop-blur-sm rounded-xl">
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={submitting || !selectedIds.length}
            className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-60"
          >
            {submitting ? 'Compartiendo...' : `Compartir (${selectedIds.length})`}
          </button>
        </div>
      </div>
    </div>
  )
}
