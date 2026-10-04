import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

// Device-local preferences (same zustand + AsyncStorage pattern as progress.ts).
// Not synced: a sound preference belongs to the device (a shared tablet in
// class vs. a phone at home), not to the account.

type SettingsState = {
  soundOn: boolean;
  setSoundOn: (on: boolean) => void;
};

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      soundOn: true,
      setSoundOn: (on) => set({ soundOn: on }),
    }),
    {
      name: 'labmatematika-settings',
      storage: createJSONStorage(() => AsyncStorage),
      version: 1,
    }
  )
);
