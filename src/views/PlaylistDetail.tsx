import { useParams, useNavigate } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { useLibraryStore } from '../stores/libraryStore'
import { useAuthStore } from '../stores/authStore'
import { usePlayerStore } from '../stores/playerStore'
import type { Track } from '../stores/libraryStore'
import { downloadManyTracksOffline, downloadTrackOffline } from '../utils/download'
import { isTrackCached } from '../audioCache'
import { formatTrackMeta } from '../utils/trackMeta'
import { getEffectiveTrackBpm, setStoredTrackBpm } from '../utils/bpmStore'
import BpmEditorSheet from '../components/BpmEditorSheet'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)
const DEFAULT_BPM = 120
const CROSSFADE_OPTIONS = [0, 3, 5, 8, 10, 15, 20, 30]

const parseDurationToSec = (raw?: string) => {
  const value = String(raw || '').trim()
  if (!value) return 0
  const parts = value.split(':').map((p) => Number(p))
  if (parts.some((p) => Number.isNaN(p))) return 0
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  return parts[0] || 0
}

const formatTotalDuration = (totalSec: number) => {
  const safe = Math.max(0, Math.floor(totalSec))
  const minutes = Math.floor(safe / 60)
  const seconds = safe % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export default function PlaylistDetail() {
  const { id } = useParams()
  const navigate = useNavigate()

  const playlists = useLibraryStore(s => s.playlists)
  const toggleLike = useLibraryStore(s => s.toggleLike)
  const isLiked = useLibraryStore(s => s.isLiked)
  const hasPermission = useAuthStore(s => s.hasPermission)
  const canLike = hasPermission('gen_track_like')
  const deletePlaylist = useLibraryStore(s => s.deletePlaylist)
  const setPlaylistVisibility = useLibraryStore(s => s.setPlaylistVisibility)

  const play = usePlayerStore(s => s.play)
  const playContinuous = usePlayerStore(s => s.playContinuous)
  const currentTrack = usePlayerStore(s => s.currentTrack)
  const crossfadeSec = usePlayerStore(s => s.crossfadeSec)
  const getCrossfadeSecForScope = usePlayerStore(s => s.getCrossfadeSecForScope)
  const setCrossfadeSecForScope = usePlayerStore(s => s.setCrossfadeSecForScope)
  const applyCrossfadeScope = usePlayerStore(s => s.applyCrossfadeScope)

  const [toast, setToast] = useState('')
  const [cachedTrackIds, setCachedTrackIds] = useState<Record<string, boolean>>({})
  const [bpmTrack, setBpmTrack] = useState<Track | null>(null)
  const [crossfadeOpen, setCrossfadeOpen] = useState(false)
  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  const playlist = playlists.find(p => p.id === id)
  const crossfadeScopeKey = playlist?.id ? `playlist:${playlist.id}` : null
  const scopedCrossfadeSec = crossfadeScopeKey ? getCrossfadeSecForScope(crossfadeScopeKey) : crossfadeSec

  useEffect(() => {
    if (crossfadeScopeKey) applyCrossfadeScope(crossfadeScopeKey)
  }, [applyCrossfadeScope, crossfadeScopeKey])

  useEffect(() => {
    if (!playlist?.tracks?.length) return
    let mounted = true
      ; (async () => {
        const next: Record<string, boolean> = {}
        for (const track of playlist.tracks) {
          // eslint-disable-next-line no-await-in-loop
          next[track.id] = await isTrackCached(track)
        }
        if (mounted) setCachedTrackIds(next)
      })()
    return () => {
      mounted = false
    }
  }, [playlist])

  if (!playlist) {
    return (
      <div className="bg-black min-h-screen text-white flex flex-col items-center justify-center p-8">
        <Icon name="error_outline" className="text-6xl text-gray-700 mb-4" />
        <p className="text-xl font-bold text-gray-400">Playlist no encontrada</p>
        <button onClick={() => navigate('/library')} className="mt-6 text-xtreme-green font-bold">Volver</button>
      </div>
    )
  }

  const handleDelete = () => {
    if (confirm('¿Seguro que deseas eliminar esta playlist?')) {
      deletePlaylist(playlist.id)
      navigate('/library')
    }
  }

  const addToMix = () => {
    if (playlist.tracks.length === 0) return
    navigate('/mixer', { state: { addTracks: playlist.tracks } })
  }

  const toggleVisibility = async () => {
    try {
      await setPlaylistVisibility(playlist.id, !playlist.isPublic)
      showToast(`Playlist ${!playlist.isPublic ? 'pública' : 'privada'}`)
    } catch {
      showToast('No se pudo cambiar visibilidad')
    }
  }

  const selectCrossfade = (seconds: number) => {
    if (crossfadeScopeKey) {
      setCrossfadeSecForScope(crossfadeScopeKey, seconds)
    }
    setCrossfadeOpen(false)
    showToast(seconds > 0 ? `Crossfade: ${seconds}s` : 'Crossfade desactivado')
  }

  const playWithPlaylistCrossfade = (track: Track, queue: Track[]) => {
    if (crossfadeScopeKey) applyCrossfadeScope(crossfadeScopeKey)
    if (scopedCrossfadeSec > 0) {
      playContinuous(track, queue, scopedCrossfadeSec)
      return
    }
    play(track, queue)
  }

  return (
    <div className="bg-[#0a0a0a] min-h-screen text-white pb-28">
      {/* Header */}
      <div className="relative h-64 bg-gradient-to-b from-[#1a2a10] to-[#0a0a0a] flex flex-col justify-end p-5">
        <button
          onClick={() => navigate(-1)}
          className="fixed top-4 left-4 w-10 h-10 bg-black/45 rounded-full flex items-center justify-center backdrop-blur z-[65]"
          style={{ top: 'calc(env(safe-area-inset-top, 0px) + 72px)' }}
        >
          <Icon name="arrow_back" />
        </button>
        <div className="absolute top-4 right-4 space-x-2">
          <button onClick={toggleVisibility} className="w-10 h-10 bg-black/40 rounded-full flex items-center justify-center backdrop-blur text-gray-200">
            <Icon name={playlist.isPublic ? 'public' : 'lock'} />
          </button>
          <button onClick={handleDelete} className="w-10 h-10 bg-black/40 rounded-full flex items-center justify-center backdrop-blur text-gray-300 hover:text-red-400">
            <Icon name="delete_outline" />
          </button>
        </div>

        <div className="flex items-end space-x-4">
          <div className="w-32 h-32 bg-[#222] shadow-2xl rounded-xl flex items-center justify-center flex-shrink-0">
            <Icon name="queue_music" className="text-xtreme-blue text-5xl opacity-50" />
          </div>
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-gray-400 mb-1">{playlist.isPublic ? 'Playlist Pública' : 'Playlist Privada'}</p>
            <h1 className="text-3xl font-black mb-2 leading-tight">{playlist.name}</h1>
            <div className="flex items-center justify-between gap-2 text-sm text-gray-400">
              <span>{playlist.tracks.length} canciones</span>
              {playlist.tracks.length > 0 && (
                <span className="flex items-center gap-1 shrink-0">
                  <Icon name="schedule" className="text-[15px]" />
                  {formatTotalDuration(playlist.tracks.reduce((acc, t) => acc + parseDurationToSec(t.durationRaw), 0))} min
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Action Bar */}
      <div className="px-5 py-4 flex items-center space-x-4">
        <div className="relative">
          <button
            onClick={() => setCrossfadeOpen((prev) => !prev)}
            className={`relative w-14 h-14 rounded-full shadow-[0_0_20px_rgba(164,212,108,0.3)] flex items-center justify-center hover:scale-105 transition-transform ${
              scopedCrossfadeSec > 0 ? 'bg-xtreme-blue text-white' : 'bg-xtreme-green text-black'
            }`}
            title={scopedCrossfadeSec > 0 ? `Crossfade ${scopedCrossfadeSec}s` : 'Seleccionar crossfade'}
          >
            <Icon name="compare_arrows" className="text-3xl" />
            {scopedCrossfadeSec > 0 && (
              <span className="absolute -bottom-1.5 rounded-full bg-black/70 px-1.5 py-0.5 text-[9px] font-black leading-none text-white">
                {scopedCrossfadeSec}s
              </span>
            )}
          </button>
          {crossfadeOpen && (
            <div className="absolute left-0 top-16 z-[1200] w-48 rounded-2xl theme-modal-panel p-2 shadow-[0_12px_34px_rgba(0,0,0,0.35)]">
              <p className="px-2 py-1 text-[10px] font-black uppercase tracking-[0.18em] text-gray-400">
                Crossfade
              </p>
              <div className="grid grid-cols-4 gap-1">
                {CROSSFADE_OPTIONS.map((seconds) => (
                  <button
                    key={seconds}
                    onClick={() => selectCrossfade(seconds)}
                    className={`h-9 rounded-xl text-xs font-black transition-colors ${
                      scopedCrossfadeSec === seconds
                        ? 'bg-xtreme-green text-black'
                        : 'theme-soft theme-pressable text-white'
                    }`}
                  >
                    {seconds === 0 ? 'Off' : `${seconds}s`}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        <button
          onClick={() => playlist.tracks.length > 0 && playWithPlaylistCrossfade(playlist.tracks[0], playlist.tracks)}
          className="w-14 h-14 bg-xtreme-green text-black rounded-full shadow-[0_0_20px_rgba(164,212,108,0.3)] flex items-center justify-center hover:scale-105 transition-transform"
        >
          <Icon name="play_arrow" className="text-3xl" />
        </button>
        <button
          onClick={addToMix}
          className="px-6 py-3 border border-gray-600 rounded-full text-sm font-bold flex items-center space-x-2 hover:border-white transition-colors"
        >
          <Icon name="tune" className="text-lg" />
          <span>Mixer</span>
        </button>
        <button
          onClick={async () => {
            const pending = playlist.tracks.filter((track) => !cachedTrackIds[track.id])
            if (!pending.length) return showToast('Playlist ya disponible offline')
            await downloadManyTracksOffline(pending)
            const updates: Record<string, boolean> = {}
            for (const track of pending) {
              // eslint-disable-next-line no-await-in-loop
              updates[track.id] = await isTrackCached(track)
            }
            setCachedTrackIds((prev) => ({ ...prev, ...updates }))
            const completed = pending.every((track) => updates[track.id])
            showToast(completed ? 'Playlist disponible offline' : 'Algunas canciones no se descargaron')
          }}
          className="px-5 py-3 border border-gray-600 rounded-full text-sm font-bold flex items-center space-x-2 hover:border-white transition-colors"
        >
          <Icon name="download" className={`text-lg ${playlist.tracks.length > 0 && playlist.tracks.every((track) => cachedTrackIds[track.id]) ? 'text-xtreme-green' : ''}`} />
          <span>Offline</span>
        </button>
      </div>

      {/* Tracklist */}
      <div className="px-3 mt-2">
        {playlist.tracks.length > 0 ? (
          <div className="space-y-1 list-end-safe">
            {playlist.tracks.map((song, i) => (
              <div key={song.id} onClick={() => playWithPlaylistCrossfade(song, playlist.tracks)}
                className="flex items-center space-x-3 p-2.5 rounded-xl cursor-pointer hover:bg-[#1f1f1f] transition-colors group">
                <span className="text-gray-500 text-sm font-mono w-5 text-center shrink-0 group-hover:text-white">
                  {currentTrack?.id === song.id ? <Icon name="equalizer" className="text-xtreme-green text-sm" /> : i + 1}
                </span>
                <img src={song.thumbnail} alt={song.title} className="w-11 h-11 rounded object-cover shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className={`text-[15px] font-semibold truncate ${currentTrack?.id === song.id ? 'text-xtreme-green' : 'text-white'}`}>
                    {song.title}
                  </p>
                  <p className="text-xs text-gray-400 truncate">{song.channel || 'Sin canal'} · {formatTrackMeta(song)}</p>
                </div>
                {canLike && (
                <button onClick={e => { e.stopPropagation(); toggleLike(song) }}
                  className="px-2 transition-colors">
                  <Icon name={isLiked(song.id) ? 'favorite' : 'favorite_border'}
                    className={`text-lg ${isLiked(song.id) ? 'text-xtreme-green' : 'text-gray-500 hover:text-white'}`} />
                </button>
                )}
                <button
                  onClick={e => { e.stopPropagation(); setBpmTrack(song) }}
                  className="pl-1 pr-2 text-gray-400 hover:text-white transition-colors"
                  title="Editar BPM"
                >
                  <Icon name="speed" className="text-lg" />
                </button>
                <button
                  onClick={async e => {
                    e.stopPropagation()
                    if (cachedTrackIds[song.id]) {
                      showToast('Ya esta disponible offline')
                      return
                    }
                    await downloadTrackOffline(song)
                    const ok = await isTrackCached(song)
                    if (!ok) throw new Error('Cache validation failed')
                    setCachedTrackIds((prev) => ({ ...prev, [song.id]: true }))
                    showToast('Disponible offline')
                  }}
                  className={`pl-1 pr-2 transition-colors ${cachedTrackIds[song.id] ? 'text-xtreme-green' : 'text-white hover:text-xtreme-green'}`}
                  title="Descargar offline"
                >
                  <Icon name="download" className="text-lg" />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-center py-16 px-4">
            <Icon name="music_off" className="text-6xl text-gray-800 mb-4" />
            <p className="text-gray-400 text-lg font-semibold">Playlist vacía</p>
            <p className="text-gray-600 text-sm mt-2">Busca canciones y agrégalas desde los 3 puntitos</p>
          </div>
        )}
      </div>

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-36 left-1/2 -translate-x-1/2 bg-[#282828] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-50 transition-opacity">
          {toast}
        </div>
      )}

      <BpmEditorSheet
        open={!!bpmTrack}
        title="Editar BPM"
        subtitle={bpmTrack?.title || ''}
        initialBpm={getEffectiveTrackBpm(bpmTrack, DEFAULT_BPM)}
        offsetBottomPx={currentTrack ? 120 : 70}
        onClose={() => setBpmTrack(null)}
        onSave={(bpm) => {
          if (!bpmTrack) return
          const resolved = setStoredTrackBpm(bpmTrack, bpm)
          showToast(`BPM actualizado: ${resolved}`)
          setBpmTrack(null)
        }}
      />
    </div>
  )
}
