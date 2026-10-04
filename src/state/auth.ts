import type { Session, User } from '@supabase/supabase-js';
import { create } from 'zustand';

import { strings } from '@/i18n/strings.id';
import { googleSignOut, isPlayServicesMissing, pickGoogleAccount } from '@/lib/google-auth';
import { supabase } from '@/lib/supabase';
import { startFriends, stopFriends } from '@/state/friends';
import { clearGuest, loadGuest, saveGuest } from '@/state/guest';
import { useProgress } from '@/state/progress';
import {
  clearProfileSnapshot,
  loadProfileSnapshot,
  saveProfileSnapshot,
  startProgressSync,
  stopProgressSync,
} from '@/state/sync';

// Auth + profile store. Mirrors the local-first zustand style of progress.ts,
// but this one is the source of truth for identity. Two kinds of account:
//
// - guest: no Supabase session at all. Fully offline; progress stays on this
//   device (no sync, no friends) and the profile lives in guest.ts.
// - google: Supabase session + the user's profile row (first/last/age), with
//   progress sync and friends.
//
// A guest can sign in with Google at any time (Pengguna tab) to back up their
// progress and use it on other devices; the local progress is adopted into that
// account. The router guard in _layout.tsx reads `status` (and `account`) to
// decide which route group to show.

export type AuthStatus = 'loading' | 'signedOut' | 'needsOnboarding' | 'ready';
export type AccountKind = 'guest' | 'google';

// birthDate is an ISO `YYYY-MM-DD` string; age is derived from it (see lib/age).
export type LocalProfile = { firstName: string; lastName: string; birthDate: string };

type AuthState = {
  status: AuthStatus;
  // null while loading or signed out.
  account: AccountKind | null;
  session: Session | null;
  user: User | null;
  profile: LocalProfile | null;
  // Best-effort name from the Google account, used to prefill onboarding.
  prefill: { firstName: string; lastName: string } | null;
  signingIn: boolean;
  savingProfile: boolean;
  error: string | null;
  init: () => void;
  continueAsGuest: () => Promise<void>;
  // From the login screen: sign in. As a guest: upgrade, keeping local progress.
  signInWithGoogle: () => Promise<void>;
  saveProfile: (firstName: string, lastName: string, birthDate: string) => Promise<void>;
  // For a guest this wipes their (unsynced) progress — the UI must confirm first.
  signOut: () => Promise<void>;
  // Permanently delete the account + all server data, then sign out. Returns
  // false (and leaves the user signed in) if the server call fails. For a guest
  // it is the same as signOut.
  deleteAccount: () => Promise<boolean>;
  clearError: () => void;
};

const signedOutState = {
  status: 'signedOut',
  account: null,
  session: null,
  user: null,
  profile: null,
  prefill: null,
} as const;

let initialized = false;

async function upsertProfile(userId: string, profile: LocalProfile): Promise<void> {
  const { error } = await supabase.from('profiles').upsert({
    id: userId,
    first_name: profile.firstName,
    last_name: profile.lastName,
    birth_date: profile.birthDate,
    onboarding_complete: true,
  });
  if (error) throw error;
}

export const useAuth = create<AuthState>()((set, get) => {
  function enterGuest(profile: LocalProfile | null) {
    // Keep the existing home-screen greeting working (reads childName).
    if (profile) useProgress.getState().setChildName(profile.firstName);
    set({
      status: profile ? 'ready' : 'needsOnboarding',
      account: 'guest',
      session: null,
      user: null,
      profile,
    });
  }

  function enterReady(session: Session, profile: LocalProfile) {
    useProgress.getState().setChildName(profile.firstName);
    set({ status: 'ready', account: 'google', session, user: session.user, profile, prefill: null });
  }

  // Leaving guest mode: nothing was synced, so this drops the progress for good.
  async function wipeGuest() {
    useProgress.getState().resetProgress();
    await clearGuest();
    set(signedOutState);
  }

  // Derive the next status from a Supabase session (or its absence).
  async function resolveSession(session: Session | null) {
    const guest = await loadGuest();

    if (!session) {
      if (guest) enterGuest(guest.profile);
      else set(signedOutState);
      return;
    }

    // Identity is known → start offline-first progress sync immediately, so
    // local progress is available even before (or without) the network. Friends
    // (online/social) starts on the same seam.
    //
    // A guest record next to a session means a guest just signed in with
    // Google (or the app died mid-upgrade): adopt their local progress into this
    // account. Only drop the record once sync has taken it over, so a crash in
    // between retries the adoption on next launch instead of wiping progress.
    const sync = startProgressSync(session.user.id, { adoptLocal: guest !== null });
    void startFriends(session.user.id);
    if (guest) {
      await sync;
      await clearGuest();
    }

    // The local snapshot is authoritative for "already onboarded". `resolveSession`
    // runs on every auth event (token refresh, app foreground), and each one used
    // to re-query the profile row over the network — so a stale read-replica read
    // right after upsert, or an offline hiccup, could bounce a finished user back
    // to onboarding. Once a user has completed onboarding, resolve `ready` from the
    // snapshot and never downgrade.
    const snap = await loadProfileSnapshot(session.user.id);
    if (snap?.onboarded) {
      enterReady(session, { firstName: snap.firstName, lastName: snap.lastName, birthDate: snap.birthDate });
      return;
    }

    // Already resolved `ready` in-memory for this same user → don't re-query and
    // risk a transient downgrade from a lagging/failing read.
    const cur = get();
    if (cur.status === 'ready' && cur.user?.id === session.user.id) return;

    const guestProfile = guest?.profile ?? null;
    const needsOnboarding = () =>
      set({
        status: 'needsOnboarding',
        account: 'google',
        session,
        user: session.user,
        profile: null,
        // An upgrading guest already told us their name — don't ask twice.
        prefill: guestProfile
          ? { firstName: guestProfile.firstName, lastName: guestProfile.lastName }
          : cur.prefill,
      });

    const { data, error } = await supabase
      .from('profiles')
      .select('first_name, last_name, birth_date, onboarding_complete')
      .eq('id', session.user.id)
      .maybeSingle();

    if (error) {
      // No onboarded snapshot and the network is down → genuinely unknown. Send
      // to onboarding, the safe default for a not-yet-onboarded account.
      needsOnboarding();
      return;
    }

    let profile: LocalProfile | null = null;
    if (data && data.onboarding_complete && data.birth_date) {
      // Existing account: its profile wins over an upgrading guest's.
      profile = { firstName: data.first_name, lastName: data.last_name, birthDate: data.birth_date };
    } else if (guestProfile) {
      // New account from an upgrading guest: carry their profile over.
      try {
        await upsertProfile(session.user.id, guestProfile);
        profile = guestProfile;
      } catch (err) {
        if (__DEV__) console.warn('[auth] guest profile upload failed', err);
      }
    }

    if (!profile) {
      needsOnboarding();
      return;
    }
    // Cache so future auth events short-circuit to `ready` above.
    await saveProfileSnapshot(session.user.id, { ...profile, onboarded: true });
    enterReady(session, profile);
  }

  return {
    status: 'loading',
    account: null,
    session: null,
    user: null,
    profile: null,
    prefill: null,
    signingIn: false,
    savingProfile: false,
    error: null,

    init: () => {
      if (initialized) return;
      initialized = true;

      // onAuthStateChange emits INITIAL_SESSION with the restored session (null
      // for a guest or signed-out device), so a separate getSession() call would
      // resolve (and start sync) twice.
      supabase.auth.onAuthStateChange((_event, session) => {
        void resolveSession(session);
      });
    },

    continueAsGuest: async () => {
      set({ error: null });
      await saveGuest({ profile: null });
      enterGuest(null);
    },

    signInWithGoogle: async () => {
      set({ signingIn: true, error: null });
      try {
        const account = await pickGoogleAccount();
        if (!account) return; // cancelled

        set({ prefill: { firstName: account.givenName, lastName: account.familyName } });

        const { error } = await supabase.auth.signInWithIdToken({
          provider: 'google',
          token: account.idToken,
        });
        if (error) throw error;
        // onAuthStateChange fires → resolveSession sets the next status (and,
        // for a guest, adopts their progress).
      } catch (err) {
        // Raw SDK/server messages are English and technical — log them for
        // developers, show the child a Bahasa message.
        if (__DEV__) console.warn('[auth] sign-in failed', err);
        set({ error: isPlayServicesMissing(err) ? strings.authNoPlayServices : strings.authError });
      } finally {
        set({ signingIn: false });
      }
    },

    saveProfile: async (firstName, lastName, birthDate) => {
      const profile: LocalProfile = { firstName: firstName.trim(), lastName: lastName.trim(), birthDate };

      if (get().account === 'guest') {
        await saveGuest({ profile });
        enterGuest(profile);
        return;
      }

      const user = get().user;
      const session = get().session;
      if (!user || !session) {
        set({ error: strings.authSessionMissing });
        return;
      }
      set({ savingProfile: true, error: null });
      try {
        await upsertProfile(user.id, profile);
        void startProgressSync(user.id);
        // Persist the snapshot BEFORE flipping to `ready` so any auth event that
        // fires next resolves from it instead of a lagging remote read.
        await saveProfileSnapshot(user.id, { ...profile, onboarded: true });
        enterReady(session, profile);
      } catch (err) {
        if (__DEV__) console.warn('[auth] save profile failed', err);
        set({ error: strings.profileSaveError });
      } finally {
        set({ savingProfile: false });
      }
    },

    signOut: async () => {
      if (get().account === 'guest') {
        await wipeGuest();
        return;
      }
      const userId = get().user?.id;
      await googleSignOut();
      // Flush pending progress + clear local state BEFORE dropping the session,
      // so the final push still has a valid token and the next account starts
      // clean instead of inheriting this user's rows. Anything that couldn't be
      // flushed (offline) stays queued for this user's next sign-in.
      await stopProgressSync();
      await stopFriends();
      // The cached profile holds the child's name + birth date: don't leave it
      // on a shared device.
      if (userId) await clearProfileSnapshot(userId);
      await supabase.auth.signOut();
      set(signedOutState);
    },

    deleteAccount: async () => {
      if (get().account === 'guest') {
        await wipeGuest();
        return true;
      }
      const userId = get().user?.id;
      if (!userId) return false;
      const { error } = await supabase.rpc('delete_my_account');
      if (error) {
        if (__DEV__) console.warn('[auth] delete account failed', error);
        return false;
      }
      // Server data is gone — drop local state without trying to flush it.
      await stopProgressSync({ discard: true });
      await stopFriends();
      await clearProfileSnapshot(userId);
      await googleSignOut({ revoke: true });
      // The auth user is deleted server-side; only clear the local session.
      await supabase.auth.signOut({ scope: 'local' });
      set(signedOutState);
      return true;
    },

    clearError: () => set({ error: null }),
  };
});
