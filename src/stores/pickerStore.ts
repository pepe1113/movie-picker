import { create } from 'zustand'
import { persist } from 'zustand/middleware'

interface PickerStore {
  /** TMDB ids of the streaming services the user subscribes to. */
  providers: number[]
  setProviders: (providers: number[]) => void
}

export const usePickerStore = create<PickerStore>()(
  persist(
    (set) => ({
      providers: [],
      setProviders: (providers) => set({ providers }),
    }),
    { name: 'picker-preferences' },
  ),
)
