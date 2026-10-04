import AsyncStorage from '@react-native-async-storage/async-storage';

import { flushPromises, type Handlers, type SupabaseMock } from '../../../test/supabase-mock';

import { useProgress } from '@/state/progress';
import { classifyUpsert, startProgressSync, stopProgressSync } from '@/state/sync';

// Hoisted above the imports by babel-jest.
jest.mock('@/curriculum/bank', () => ({ refreshBankFromRemote: jest.fn(() => Promise.resolve()) }));

// Shared fake client from jest.setup.js.
const { __mock: mock, __handlers: handlers } = jest.requireMock('@/lib/supabase') as {
  __mock: SupabaseMock;
  __handlers: Handlers;
};

const U = 'user-1';

beforeEach(async () => {
  await stopProgressSync({ discard: true });
  await AsyncStorage.clear();
  mock.upserts.length = 0;
  mock.selects.length = 0;
  handlers.select = undefined;
  handlers.upsert = undefined;
  useProgress.getState().resetProgress();
});

describe('classifyUpsert', () => {
  it.each([
    [201, false, 'ok'],
    [0, true, 'transient'], // network down
    [401, true, 'transient'], // token refresh race
    [429, true, 'transient'],
    [503, true, 'transient'],
    [400, true, 'permanent'], // check constraint
    [403, true, 'permanent'], // RLS
    [409, true, 'permanent'],
  ] as const)('status %i (error=%s) → %s', (status, hasError, expected) => {
    expect(classifyUpsert(status, hasError)).toBe(expected);
  });
});

describe('flush', () => {
  // Regression: one rejected row used to throw out of flush() and stall every
  // table behind it forever (endless retry, nothing ever synced).
  it('dead-letters a permanently rejected row without blocking other tables', async () => {
    useProgress.setState({ activeDates: ['2026-10-04'], diamondsEarned: 40, diamonds: 40 });
    handlers.upsert = (table) =>
      table === 'user_stats' ? { status: 400, error: { code: '23514' } } : { status: 201 };

    await startProgressSync(U); // first pull succeeds → full push → flush
    await flushPromises();

    expect(mock.upserts.map((u) => u.table)).toEqual(
      expect.arrayContaining(['active_days', 'user_stats'])
    );
    const outbox = JSON.parse((await AsyncStorage.getItem(`lm-sync:outbox:${U}`)) ?? '{}');
    expect(Object.keys(outbox)).toEqual([]);
    const dead = JSON.parse((await AsyncStorage.getItem(`lm-sync:dead:${U}`)) ?? '[]');
    expect(dead).toHaveLength(1);
    expect(dead[0]).toMatchObject({ table: 'user_stats', status: 400, code: '23514' });
  });

  it('keeps rows queued on a transient failure', async () => {
    useProgress.setState({ activeDates: ['2026-10-04'] });
    handlers.upsert = () => ({ status: 0, error: { message: 'Network request failed' } });

    await startProgressSync(U);
    await flushPromises();

    const outbox = JSON.parse((await AsyncStorage.getItem(`lm-sync:outbox:${U}`)) ?? '{}');
    expect(Object.keys(outbox)).toContain(`active_days:${U}:2026-10-04`);
  });

  // Regression: signing out offline deleted the outbox → progress lost.
  it('preserves unsent writes across an offline sign-out', async () => {
    useProgress.setState({ activeDates: ['2026-10-04'] });
    handlers.upsert = () => ({ status: 0, error: { message: 'Network request failed' } });

    await startProgressSync(U);
    await flushPromises();
    await stopProgressSync();

    const outbox = JSON.parse((await AsyncStorage.getItem(`lm-sync:outbox:${U}`)) ?? '{}');
    expect(Object.keys(outbox)).toContain(`active_days:${U}:2026-10-04`);
  });

  it('writes the diamonds row with lifetime earned + derived balance', async () => {
    useProgress.setState({ diamondsEarned: 120, diamonds: 100, ownedStickers: ['🎉'] });
    await startProgressSync(U);
    await flushPromises();

    const stats = mock.upserts.find((u) => u.table === 'user_stats');
    expect(stats?.rows[0]).toMatchObject({ id: U, user_id: U, diamonds: 100, diamonds_earned: 120 });
  });
});

describe('startProgressSync', () => {
  // Regression: getSession() + INITIAL_SESSION both started sync; the uid guard
  // was only set after awaits, so two engines (two AppState listeners) ran.
  it('dedupes concurrent starts for the same user', async () => {
    await Promise.all([startProgressSync(U), startProgressSync(U)]);
    await flushPromises();
    const pulls = mock.selects.filter((s) => s.table === 'active_days');
    expect(pulls).toHaveLength(1);
  });
});

describe('adoptLocal (guest → Google upgrade)', () => {
  // A previous account's id is still recorded on this device; without
  // adoptLocal that counts as "another account's leftovers" and is wiped.
  beforeEach(() => AsyncStorage.setItem('lm-sync:lastUid', 'previous-user'));

  it('keeps local progress and pushes it to the new account', async () => {
    useProgress.setState({ activeDates: ['2026-10-01'], diamondsEarned: 30, diamonds: 30 });

    await startProgressSync(U, { adoptLocal: true });
    await flushPromises();

    expect(useProgress.getState().activeDates).toEqual(['2026-10-01']);
    expect(useProgress.getState().diamondsEarned).toBe(30);
    const days = mock.upserts.find((u) => u.table === 'active_days');
    expect(days?.rows[0]).toMatchObject({ id: `${U}:2026-10-01`, user_id: U });
  });

  it('still forces the first-pull full push when this account synced here before', async () => {
    await AsyncStorage.setItem(`lm-sync:pulled:${U}`, '1');
    useProgress.setState({ activeDates: ['2026-10-01'] });

    await startProgressSync(U, { adoptLocal: true });
    await flushPromises();

    expect(mock.upserts.map((u) => u.table)).toContain('active_days');
  });

  it('wipes a previous account\'s progress without adoptLocal', async () => {
    useProgress.setState({ activeDates: ['2026-10-01'] });

    await startProgressSync(U);
    await flushPromises();

    expect(useProgress.getState().activeDates).toEqual([]);
  });
});
