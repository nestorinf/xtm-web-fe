import { useRef, useState } from 'react'
import Backdrop from './Backdrop'
import type { DjSoldPlaylist } from '../stores/libraryStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const PAGE_SIZE = 12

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
      <Backdrop className="absolute inset-0 bg-black/60" onClose={onClose} />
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
            <FolderSection
              title="Públicas"
              icon="public"
              accentClassName="text-xtreme-green"
              folders={publicFolders}
              selected={selected}
              onSelect={setSelected}
            />
            <FolderSection
              title="Privadas"
              icon="lock"
              accentClassName="text-gray-400"
              folders={privateFolders}
              selected={selected}
              onSelect={setSelected}
            />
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

function FolderSection({
  title,
  icon,
  accentClassName,
  folders,
  selected,
  onSelect,
}: {
  title: string
  icon: string
  accentClassName: string
  folders: DjSoldPlaylist[]
  selected: string | null
  onSelect: (id: string) => void
}) {
  const [collapsed, setCollapsed] = useState(false)
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)

  if (folders.length === 0) return null

  const visible = folders.slice(0, visibleCount)
  const remaining = folders.length - visible.length

  return (
    <div className="mt-4">
      <button
        type="button"
        onClick={() => setCollapsed((v) => !v)}
        className="w-full flex items-center justify-between gap-1.5 mb-2"
      >
        <span className={`text-[11px] font-bold uppercase tracking-wider flex items-center gap-1.5 ${accentClassName}`}>
          <Icon name={icon} className="text-[14px]" /> {title} ({folders.length})
        </span>
        <Icon name={collapsed ? 'expand_more' : 'expand_less'} className="text-[16px] text-gray-400" />
      </button>
      {!collapsed && (
        <>
          <div className="grid grid-cols-4 gap-1.5">
            {visible.map((f) => (
              <FolderCard key={f.id} folder={f} selected={selected === String(f.id)} onSelect={() => onSelect(String(f.id))} />
            ))}
          </div>
          {remaining > 0 && (
            <button
              type="button"
              onClick={() => setVisibleCount((v) => v + PAGE_SIZE)}
              className="w-full mt-2 py-1.5 rounded-lg theme-soft text-[11px] font-semibold text-gray-300"
            >
              Cargar {Math.min(remaining, PAGE_SIZE)} más ({remaining} restantes)
            </button>
          )}
        </>
      )}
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
      className={`relative flex flex-col rounded-lg overflow-hidden transition-all theme-pressable ${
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
          <span className="material-icons text-xtreme-green text-lg">folder</span>
        )}
      </div>

      {/* Check overlay */}
      {selected && (
        <div className="absolute top-1 right-1 w-4 h-4 rounded-full bg-xtreme-green flex items-center justify-center">
          <span className="material-icons text-black text-[11px]">check</span>
        </div>
      )}

      {/* Info */}
      <div className="p-1 bg-white/5 flex-1">
        <p className="text-[9px] font-bold truncate leading-tight text-left">{folder.name}</p>
        {djLabel ? (
          <p className="text-[8px] text-xtreme-green truncate leading-tight text-left">{djLabel}</p>
        ) : (
          <p className="text-[8px] text-gray-400 leading-tight text-left">{folder.tracks.length} pistas</p>
        )}
      </div>
    </button>
  )
}
