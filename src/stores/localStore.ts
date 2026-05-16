import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import type { Track } from './libraryStore'

export type MixTrack = Track & { bpm: number; key: string }

interface LocalState {
  mixerQueue: MixTrack[]
  setMixerQueue: (updater: MixTrack[] | ((prev: MixTrack[]) => MixTrack[])) => void
  currentMixId: string | null
  currentMixName: string | null
  setCurrentMix: (id: string | null, name: string | null) => void
  libraryViewMode: 'list' | 'grid'
  setLibraryViewMode: (mode: 'list' | 'grid') => void
  clearUserData: () => void
}

export const useLocalStore = create<LocalState>()(
  persist(
    (set) => ({
      mixerQueue: [],
      setMixerQueue: (updater) => set((state) => ({
        mixerQueue: typeof updater === 'function' ? updater(state.mixerQueue) : updater
      })),
      currentMixId: null,
      currentMixName: null,
      setCurrentMix: (id, name) => set({ currentMixId: id, currentMixName: name }),
      libraryViewMode: 'list',
      setLibraryViewMode: (mode) => set({ libraryViewMode: mode }),
      clearUserData: () => set({ mixerQueue: [], currentMixId: null, currentMixName: null, libraryViewMode: 'list' }),
    }),
    {
      name: 'xtreme-local-storage',
      storage: createJSONStorage(() => localStorage),
    }
  )
)
