import AsyncStorage from '@react-native-async-storage/async-storage';

import type { LocalProfile } from '@/state/auth';

// Guest ("Main sebagai Tamu") record: the device-local stand-in for a Supabase
// session. A guest has no account, so nothing syncs — progress lives only in the
// progress store, and the profile lives here. Its presence is also the signal
// that the next Google sign-in is an UPGRADE: auth.ts then adopts the local
// progress into that account instead of wiping it (see startProgressSync).

const GUEST_KEY = 'lm-auth:guest';

export type GuestRecord = { profile: LocalProfile | null };

export async function loadGuest(): Promise<GuestRecord | null> {
  try {
    const raw = await AsyncStorage.getItem(GUEST_KEY);
    return raw ? (JSON.parse(raw) as GuestRecord) : null;
  } catch {
    return null;
  }
}

export function saveGuest(record: GuestRecord): Promise<void> {
  return AsyncStorage.setItem(GUEST_KEY, JSON.stringify(record));
}

export function clearGuest(): Promise<void> {
  return AsyncStorage.removeItem(GUEST_KEY);
}
