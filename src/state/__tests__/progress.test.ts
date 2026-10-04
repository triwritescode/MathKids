import { balanceOf, priceOf } from '@/constants/stickers';
import type { RemoteProgress } from '@/state/progress';
import { computeStreak, remoteEarned, useProgress } from '@/state/progress';

const emptyRemote: RemoteProgress = { skills: [], labMeta: [], levels: [], days: [], stats: null, owned: [] };
const meta = { created_at: '', updated_at: '', deleted: false };

function statsRow(diamonds: number, diamonds_earned: number) {
  return { id: 'u', user_id: 'u', diamonds, diamonds_earned, ...meta };
}

beforeEach(() => {
  useProgress.getState().resetProgress();
});

describe('computeStreak', () => {
  it('counts the run ending today or yesterday', () => {
    expect(computeStreak(['2026-10-02', '2026-10-03', '2026-10-04'], '2026-10-04')).toBe(3);
    expect(computeStreak(['2026-10-02', '2026-10-03'], '2026-10-04')).toBe(2);
    expect(computeStreak(['2026-10-01', '2026-10-02'], '2026-10-04')).toBe(0);
  });
});

describe('diamonds', () => {
  it('derives the balance from earned minus owned sticker prices', () => {
    const s = useProgress.getState();
    s.addDiamonds(100);
    expect(useProgress.getState().diamonds).toBe(100);
    expect(useProgress.getState().buySticker('🎉')).toBe(true);
    expect(useProgress.getState().diamonds).toBe(100 - priceOf('🎉'));
    expect(useProgress.getState().diamondsEarned).toBe(100);
  });

  it('refuses a purchase the balance cannot cover', () => {
    useProgress.getState().addDiamonds(10);
    expect(useProgress.getState().buySticker('🐲')).toBe(false);
    expect(useProgress.getState().ownedStickers).toEqual([]);
  });

  // Regression: mergeRemote used Math.max on the *balance*, so pulling the
  // server's pre-purchase balance refunded a sticker bought locally.
  it('a pull cannot refund a sticker bought on this device', () => {
    const s = useProgress.getState();
    s.addDiamonds(100);
    s.buySticker('🎉'); // balance 80 locally, server still says 100
    useProgress.getState().mergeRemote({ ...emptyRemote, stats: statsRow(100, 100) });
    const after = useProgress.getState();
    expect(after.ownedStickers).toContain('🎉');
    expect(after.diamonds).toBe(100 - priceOf('🎉'));
  });

  it('takes earned diamonds from another device (max) and unions stickers', () => {
    useProgress.getState().addDiamonds(50);
    useProgress.getState().mergeRemote({
      ...emptyRemote,
      stats: statsRow(130, 250),
      owned: [{ id: 'u:🚀', user_id: 'u', sticker_id: '🚀', ...meta }],
    });
    const after = useProgress.getState();
    expect(after.diamondsEarned).toBe(250);
    expect(after.ownedStickers).toEqual(['🚀']);
    expect(after.diamonds).toBe(balanceOf(250, ['🚀']));
  });
});

describe('remoteEarned', () => {
  it('reconstructs earned for legacy rows that only stored the balance', () => {
    expect(remoteEarned(statsRow(30, 0), ['🎉'])).toBe(30 + priceOf('🎉'));
  });
  it('prefers the stored lifetime value when present', () => {
    expect(remoteEarned(statsRow(10, 500), [])).toBe(500);
  });
  it('ignores missing or deleted rows', () => {
    expect(remoteEarned(null, ['🎉'])).toBe(0);
    expect(remoteEarned({ ...statsRow(10, 10), deleted: true }, [])).toBe(0);
  });
});
