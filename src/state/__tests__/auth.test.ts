import AsyncStorage from '@react-native-async-storage/async-storage';

import { flushPromises, type Handlers, type SupabaseMock } from '../../../test/supabase-mock';

import { pickGoogleAccount } from '@/lib/google-auth';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/state/auth';
import { useProgress } from '@/state/progress';
import { stopProgressSync } from '@/state/sync';

// Hoisted above the imports by babel-jest.
jest.mock('@/curriculum/bank', () => ({ refreshBankFromRemote: jest.fn(() => Promise.resolve()) }));
jest.mock('@/state/friends', () => ({
  startFriends: jest.fn(() => Promise.resolve()),
  stopFriends: jest.fn(() => Promise.resolve()),
}));
jest.mock('@/lib/google-auth', () => ({
  pickGoogleAccount: jest.fn(),
  isPlayServicesMissing: jest.fn(() => false),
  googleSignOut: jest.fn(() => Promise.resolve()),
}));

// Shared fake client from jest.setup.js.
const { __mock: mock, __handlers: handlers } = jest.requireMock('@/lib/supabase') as {
  __mock: SupabaseMock;
  __handlers: Handlers;
};

const U = 'user-1';
const session = { user: { id: U } };
const GUEST_PROFILE = { firstName: 'Budi', lastName: 'Santoso', birthDate: '2018-01-01' };

// The real client emits auth events to onAuthStateChange listeners; the fake
// only needs to do the same for sign-in/out.
let emit: (event: string, session: unknown) => void = () => {};
Object.assign(supabase, {
  auth: {
    onAuthStateChange: (cb: typeof emit) => {
      emit = cb;
      return { data: { subscription: { unsubscribe() {} } } };
    },
    signInWithIdToken: jest.fn(async () => {
      emit('SIGNED_IN', session);
      return { data: { session }, error: null };
    }),
    signOut: jest.fn(async () => {
      emit('SIGNED_OUT', null);
      return { error: null };
    }),
  },
});

beforeAll(() => useAuth.getState().init());

beforeEach(async () => {
  await stopProgressSync({ discard: true });
  await AsyncStorage.clear();
  mock.upserts.length = 0;
  mock.selects.length = 0;
  handlers.select = undefined;
  handlers.upsert = undefined;
  useProgress.getState().resetProgress();
  useAuth.setState({ status: 'loading', account: null, session: null, user: null, profile: null, prefill: null });
  jest.mocked(pickGoogleAccount).mockResolvedValue({ idToken: 'id-token', givenName: 'G', familyName: 'User' });
});

async function becomeGuest() {
  await useAuth.getState().continueAsGuest();
  await useAuth.getState().saveProfile(GUEST_PROFILE.firstName, GUEST_PROFILE.lastName, GUEST_PROFILE.birthDate);
}

describe('guest mode', () => {
  it('onboards fully offline, without touching the server', async () => {
    await useAuth.getState().continueAsGuest();
    expect(useAuth.getState()).toMatchObject({ status: 'needsOnboarding', account: 'guest' });

    await useAuth.getState().saveProfile('Budi', 'Santoso', '2018-01-01');

    expect(useAuth.getState()).toMatchObject({ status: 'ready', account: 'guest', profile: GUEST_PROFILE });
    expect(useProgress.getState().childName).toBe('Budi');
    expect(mock.upserts).toEqual([]);
  });

  it('restores a guest on app start (no Supabase session)', async () => {
    await becomeGuest();
    useAuth.setState({ status: 'loading', account: null, profile: null });

    emit('INITIAL_SESSION', null);
    await flushPromises();

    expect(useAuth.getState()).toMatchObject({ status: 'ready', account: 'guest', profile: GUEST_PROFILE });
  });

  it('sign-out wipes guest progress and the guest record', async () => {
    await becomeGuest();
    useProgress.setState({ activeDates: ['2026-10-01'] });

    await useAuth.getState().signOut();

    expect(useAuth.getState()).toMatchObject({ status: 'signedOut', account: null });
    expect(useProgress.getState().activeDates).toEqual([]);
    expect(await AsyncStorage.getItem('lm-auth:guest')).toBeNull();
  });
});

describe('guest → Google upgrade', () => {
  it('keeps local progress and carries the guest profile into a new account', async () => {
    // A previous account used this device: must not count as its leftovers.
    await AsyncStorage.setItem('lm-sync:lastUid', 'previous-user');
    await becomeGuest();
    useProgress.setState({ activeDates: ['2026-10-01'], diamondsEarned: 30, diamonds: 30 });

    await useAuth.getState().signInWithGoogle();
    await flushPromises();

    expect(useAuth.getState()).toMatchObject({ status: 'ready', account: 'google', profile: GUEST_PROFILE });
    expect(useProgress.getState().activeDates).toEqual(['2026-10-01']);
    expect(useProgress.getState().diamondsEarned).toBe(30);
    expect(mock.upserts.find((u) => u.table === 'profiles')?.rows).toMatchObject({
      id: U,
      first_name: 'Budi',
      birth_date: '2018-01-01',
      onboarding_complete: true,
    });
    expect(mock.upserts.find((u) => u.table === 'active_days')?.rows[0]).toMatchObject({ id: `${U}:2026-10-01` });
    expect(await AsyncStorage.getItem('lm-auth:guest')).toBeNull();
  });

  it('merges into an existing account, whose profile wins', async () => {
    await becomeGuest();
    useProgress.setState({ activeDates: ['2026-10-01'] });
    handlers.select = (table) => {
      if (table === 'profiles')
        return {
          data: { first_name: 'Cloud', last_name: 'Name', birth_date: '2017-05-05', onboarding_complete: true },
        };
      if (table === 'active_days') return { data: [{ id: `${U}:2026-09-30`, user_id: U, day: '2026-09-30' }] };
      return { data: undefined };
    };

    await useAuth.getState().signInWithGoogle();
    await flushPromises();

    expect(useAuth.getState()).toMatchObject({
      status: 'ready',
      account: 'google',
      profile: { firstName: 'Cloud', lastName: 'Name', birthDate: '2017-05-05' },
    });
    expect(useProgress.getState().activeDates).toEqual(['2026-09-30', '2026-10-01']);
    expect(mock.upserts.some((u) => u.table === 'profiles')).toBe(false);
  });

  it('stays a guest when the account picker is cancelled', async () => {
    await becomeGuest();
    jest.mocked(pickGoogleAccount).mockResolvedValueOnce(null);

    await useAuth.getState().signInWithGoogle();
    await flushPromises();

    expect(useAuth.getState()).toMatchObject({ status: 'ready', account: 'guest', signingIn: false });
    expect(await AsyncStorage.getItem('lm-auth:guest')).not.toBeNull();
  });
});
