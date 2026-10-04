import AsyncStorage from '@react-native-async-storage/async-storage';

import type { Handlers, SupabaseMock } from '../../../test/supabase-mock';

import { mergeBankRows, questionsForLevel, refreshBankFromRemote, type RemoteRow } from '@/curriculum/bank';

// Shared fake client from jest.setup.js.
const { __mock: mock, __handlers: handlers } = jest.requireMock('@/lib/supabase') as {
  __mock: SupabaseMock;
  __handlers: Handlers;
};

function row(i: number, updated_at: string, extra: Partial<RemoteRow> = {}): RemoteRow {
  return {
    code: `TST${String(i).padStart(5, '0')}`,
    skill_id: 'test.skill',
    lab: 'add',
    prompt: `${i} + 0`,
    answer: i,
    difficulty: 'mudah',
    explanation: '',
    updated_at,
    deleted: false,
    ...extra,
  };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  mock.selects.length = 0;
});

describe('mergeBankRows', () => {
  it('advances the watermark and applies tombstones', () => {
    const first = mergeBankRows(
      [],
      [row(1, '2026-10-01T00:00:00+00:00'), row(2, '2026-10-02T00:00:00+00:00')],
      '1970-01-01T00:00:00Z'
    );
    expect(first).toMatchObject({ watermark: '2026-10-02T00:00:00+00:00', changed: true });
    const next = mergeBankRows(first.list, [row(1, '2026-10-03T00:00:00+00:00', { deleted: true })], first.watermark);
    expect(next.list.map((q) => q.code)).toEqual(['TST00002']);
  });

  it('reports no change when only rows at the watermark come back', () => {
    const w = '2026-10-02T00:00:00+00:00';
    expect(mergeBankRows([], [row(2, w)], w).changed).toBe(false);
  });
});

describe('refreshBankFromRemote', () => {
  // Regression: one unordered, unpaged query was capped at max_rows (1000) and
  // the watermark jumped past rows that never arrived.
  it('pages past the 1000-row cap, ordered, from the watermark inclusive', async () => {
    const ts = '2026-10-04T00:00:00+00:00';
    const all = Array.from({ length: 1091 }, (_, i) => row(i, ts));
    handlers.select = (_table, calls) => {
      const range = calls.find(([m]) => m === 'range')?.[1] as [number, number];
      return { data: all.slice(range[0], range[1] + 1) };
    };

    await refreshBankFromRemote();

    expect(mock.selects).toHaveLength(2);
    const methods = mock.selects[0].calls.map(([m, args]) => `${m}:${String(args[0])}`);
    expect(methods).toEqual(
      expect.arrayContaining(['gte:updated_at', 'order:updated_at', 'order:code', 'range:0'])
    );
    expect(questionsForLevel('test.skill')).toHaveLength(1091);
    expect(await AsyncStorage.getItem('lm-bank:pulledAt')).toBe(ts);
  });

  it('shares one in-flight pull between concurrent callers', async () => {
    handlers.select = () => ({ data: [] });
    await Promise.all([refreshBankFromRemote(), refreshBankFromRemote()]);
    expect(mock.selects).toHaveLength(1);
  });
});
