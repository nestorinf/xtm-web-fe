import { useEffect, useState } from 'react'
import { SkeletonCircle } from './Skeleton'
import { hueOf, initialOf } from '../utils/avatarColor'

export default function Avatar({
  src,
  label,
  size = 40,
  uploading = false,
  className = '',
}: {
  src: string
  label: string
  size?: number
  uploading?: boolean
  className?: string
}) {
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setLoaded(false)
    setFailed(false)
  }, [src])

  const showSkeleton = !!src && !loaded && !failed
  const showInitials = !src || failed

  return (
    <div className={`relative shrink-0 rounded-full overflow-hidden ${className}`} style={{ width: size, height: size }}>
      {showSkeleton && <SkeletonCircle size={size} className="absolute inset-0" />}
      {showInitials && (
        <div
          className="absolute inset-0 rounded-full flex items-center justify-center"
          style={{ background: `hsl(${hueOf(label)},45%,32%)` }}
        >
          <span className="font-bold text-white" style={{ fontSize: size * 0.4 }}>{initialOf(label)}</span>
        </div>
      )}
      {!!src && !failed && (
        <img
          src={src}
          alt={label}
          className={`absolute inset-0 w-full h-full rounded-full object-cover transition-opacity duration-200 ${loaded ? 'opacity-100' : 'opacity-0'}`}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      )}
      {uploading && (
        <span className="absolute inset-0 rounded-full bg-black/60 flex items-center justify-center">
          <span className="material-icons text-white animate-spin" style={{ fontSize: size * 0.35 }}>autorenew</span>
        </span>
      )}
    </div>
  )
}
