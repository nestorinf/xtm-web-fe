import type { CSSProperties } from 'react'

// Bloque base de skeleton: usa .theme-skeleton (index.css), que lee las CSS
// vars del tema activo (--bg-soft/--bg-elevated), así el shimmer se adapta
// automáticamente sin lógica de JS.
export function Skeleton({
  className = '',
  style,
}: {
  className?: string
  style?: CSSProperties
}) {
  return <div className={`theme-skeleton rounded-lg ${className}`} style={style} />
}

export function SkeletonCircle({ size = 40, className = '' }: { size?: number; className?: string }) {
  return (
    <div
      className={`theme-skeleton rounded-full shrink-0 ${className}`}
      style={{ width: size, height: size }}
    />
  )
}

export function SkeletonText({ width = '100%', className = '' }: { width?: string | number; className?: string }) {
  return <div className={`theme-skeleton rounded h-3 ${className}`} style={{ width }} />
}

// Fila tipo "canción": carátula + dos líneas de texto.
export function SkeletonTrackRow({ className = '' }: { className?: string }) {
  return (
    <div className={`flex items-center gap-3 ${className}`}>
      <Skeleton className="w-12 h-12 shrink-0" />
      <div className="flex-1 min-w-0 space-y-2">
        <div className="theme-skeleton rounded h-3" style={{ width: '70%' }} />
        <div className="theme-skeleton rounded h-2.5" style={{ width: '45%' }} />
      </div>
    </div>
  )
}

// Tarjeta tipo "playlist/carpeta/promoción": cover cuadrado + título.
export function SkeletonCard({ className = '' }: { className?: string }) {
  return (
    <div className={className}>
      <Skeleton className="w-full aspect-square mb-2" />
      <div className="theme-skeleton rounded h-3 mb-1.5" style={{ width: '85%' }} />
      <div className="theme-skeleton rounded h-2.5" style={{ width: '55%' }} />
    </div>
  )
}

// Lista de N filas tipo canción.
export function SkeletonTrackList({ count = 5, className = '' }: { count?: number; className?: string }) {
  return (
    <div className={`space-y-3 ${className}`}>
      {Array.from({ length: count }).map((_, i) => (
        <SkeletonTrackRow key={i} />
      ))}
    </div>
  )
}

// Grid de N tarjetas (playlists/carpetas/promociones).
export function SkeletonCardGrid({
  count = 6,
  columns = 3,
  className = '',
}: {
  count?: number
  columns?: number
  className?: string
}) {
  return (
    <div className={`grid gap-3 ${className}`} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      {Array.from({ length: count }).map((_, i) => (
        <SkeletonCard key={i} />
      ))}
    </div>
  )
}
