import { useRef, useState } from 'react'
import type { DjSoldPlaylist } from '../stores/libraryStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type Props = {
  folders: DjSoldPlaylist[]
  isMaster?: boolean
  onNext: (folder: DjSoldPlaylist) => void
  onClose: () => void
  hasMiniPlayer?: boolean
}

export default function DjFolderPickerSheet({ folders, isMaster = false, onNext, onClose, hasMiniPlayer = false }: Props) {
  const [selected, setSelected] = useState<string | null>(null)
  const [swipeY, setSwipeY] = useState(0)
  const [dragging, setDragging] = useState(false)
  const startYRef = useRef<number | null>(null)

  const onTouchStart = (e: React.TouchEvent) => {
    startYRef.current = e.touches[0]?.clientY ?? null
    setDragging(true)
  }
  const onTouchMove = (e: React.TouchEvent) => {
    const start = startYRef.current
    if (start == null) return
    const el = e.currentTarget as HTMLDivElement
    const dy = (e.touches[0]?.clientY ?? start) - start
    if (dy <= 0 || el.scrollTop > 0) { if (swipeY !== 0) setSwipeY(0); return }
    setSwipeY(Math.min(dy, 260))
  }
  const onTouchEnd = () => {
    const offset = swipeY
    setDragging(false)
    setSwipeY(0)
    startYRef.current = null
    if (offset > 110) onClose()
  }

  const handleNext = () => {
    const folder = folders.find((f) => String(f.id) === selected)
    if (folder) onNext(folder)
  }

  const pb = hasMiniPlayer
    ? 'calc(max(env(safe-area-inset-bottom),12px) + 140px)'
    : 'calc(max(env(safe-area-inset-bottom),12px) + 76px)'

  const publicFolders = folders.filter((f) => f.isPublic)
  const privateFolders = folders.filter((f) => !f.isPublic)

  return (
    <div className="fixed inset-x-0 bottom-0 top-[56px] z-[260] flex flex-col justify-end">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div
        className="relative liquid-glass-strong rounded-t-2xl px-5 pt-2 max-h-[88vh] overflow-y-auto no-scrollbar overscroll-contain"
        style={{
          paddingBottom: pb,
          transform: `translateY(${swipeY}px)`,
          transition: dragging ? 'none' : 'transform 200ms ease-out',
        }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
      >
        {/* Handle */}
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-white/25" />

        {/* Header */}
        <div className="flex items-center justify-between mb-1">
          <div>
            <h3 className="font-bold text-lg">Selecciona una carpeta</h3>
            <p className="text-xs text-gray-400 mt-0.5">
              {isMaster ? 'Elige la carpeta para promocionar' : 'La promoción se asociará a esta carpeta'}
            </p>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-full theme-soft flex items-center justify-center shrink-0" aria-label="Cerrar">
            <Icon name="close" className="text-[18px]" />
          </button>
        </div>

        {folders.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-12 text-center">
            <span className="w-14 h-14 rounded-full bg-white/5 flex items-center justify-center">
              <Icon name="folder_off" className="text-gray-500 text-3xl" />
            </span>
            <p className="text-sm text-gray-400">No tienes carpetas creadas aún.</p>
            <p className="text-xs text-gray-500">Crea una carpeta pública o privada primero.</p>
          </div>
        ) : (
          <>
            {publicFolders.length > 0 && (
              <div className="mt-4">
                <p className="text-[11px] font-bold uppercase tracking-wider text-xtreme-green mb-2 flex items-center gap-1.5">
                  <Icon name="public" className="text-[14px]" /> Públicas
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {publicFolders.map((f) => (
                    <FolderCard key={f.id} folder={f} selected={selected === String(f.id)} onSelect={() => setSelected(String(f.id))} />
                  ))}
                </div>
              </div>
            )}

            {privateFolders.length > 0 && (
              <div className="mt-4">
                <p className="text-[11px] font-bold uppercase tracking-wider text-gray-400 mb-2 flex items-center gap-1.5">
                  <Icon name="lock" className="text-[14px]" /> Privadas
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {privateFolders.map((f) => (
                    <FolderCard key={f.id} folder={f} selected={selected === String(f.id)} onSelect={() => setSelected(String(f.id))} />
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {/* Footer */}
        {folders.length > 0 && (
          <div className="mt-5">
            <button
              onClick={handleNext}
              disabled={!selected}
              className="w-full bg-xtreme-green text-black font-bold py-3.5 rounded-xl disabled:opacity-40 flex items-center justify-center gap-2"
            >
              Siguiente
              <Icon name="arrow_forward" className="text-[18px]" />
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function FolderCard({ folder, selected, onSelect }: { folder: DjSoldPlaylist; selected: boolean; onSelect: () => void }) {
  const djLabel = folder.djUser
    ? folder.djUser.username ? `@${folder.djUser.username}` : `${folder.djUser.name}`
    : ''

  return (
    <button
      onClick={onSelect}
      className={`relative flex flex-col rounded-xl overflow-hidden transition-all theme-pressable ${
        selected
          ? 'ring-2 ring-xtreme-green ring-offset-1 ring-offset-black/50'
          : 'ring-1 ring-white/10'
      }`}
    >
      {/* Cover */}
      <div className="w-full aspect-square bg-white/5 flex items-center justify-center overflow-hidden">
        {folder.coverUrl ? (
          <img src={folder.coverUrl} alt={folder.name} className="w-full h-full object-cover" />
        ) : (
          <span className="material-icons text-xtreme-green text-2xl">folder</span>
        )}
      </div>

      {/* Check overlay */}
      {selected && (
        <div className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-xtreme-green flex items-center justify-center">
          <span className="material-icons text-black text-[13px]">check</span>
        </div>
      )}

      {/* Info */}
      <div className="p-1.5 bg-white/5 flex-1">
        <p className="text-[10px] font-bold truncate leading-tight text-left">{folder.name}</p>
        {djLabel ? (
          <p className="text-[9px] text-xtreme-green truncate leading-tight text-left">{djLabel}</p>
        ) : (
          <p className="text-[9px] text-gray-400 leading-tight text-left">{folder.tracks.length} pistas</p>
        )}
      </div>
    </button>
  )
}
