import { makeConfetti, makeSparkles, seededRandom } from '@/lib/confetti';
import { countAt, easeOutCubic } from '@/lib/motion';

describe('countAt', () => {
  it('starts at from and lands exactly on to', () => {
    expect(countAt(0, 7, 0, 600)).toBe(0);
    expect(countAt(0, 7, 600, 600)).toBe(7);
    expect(countAt(0, 7, 5000, 600)).toBe(7); // overshoot clamps
  });

  it('counts down too (spending diamonds)', () => {
    expect(countAt(100, 40, 600, 600)).toBe(40);
    expect(countAt(100, 40, 300, 600)).toBeLessThan(100);
  });

  it('is front-loaded (ease-out)', () => {
    expect(countAt(0, 100, 300, 600)).toBeGreaterThan(50);
    expect(easeOutCubic(0.5)).toBeCloseTo(0.875);
  });

  it('jumps straight to the target with no duration', () => {
    expect(countAt(3, 9, 0, 0)).toBe(9);
  });
});

describe('confetti', () => {
  const colors = ['#f00', '#0f0', '#00f'];

  it('is deterministic per seed', () => {
    expect(makeConfetti(20, colors, 7)).toEqual(makeConfetti(20, colors, 7));
    expect(makeConfetti(20, colors, 7)).not.toEqual(makeConfetti(20, colors, 8));
  });

  it('keeps every particle within its visual bounds', () => {
    const particles = makeConfetti(200, colors, 42);
    expect(particles).toHaveLength(200);
    for (const p of particles) {
      expect(Math.abs(p.dx)).toBeLessThanOrEqual(1);
      expect(p.up).toBeGreaterThan(0);
      expect(p.fall).toBeGreaterThan(p.up); // always lands below its launch point
      expect(p.delay).toBeGreaterThanOrEqual(0);
      expect(p.delay).toBeLessThanOrEqual(180);
      expect(colors).toContain(p.color);
    }
  });

  it('uses every palette color', () => {
    const used = new Set(makeConfetti(9, colors, 1).map((p) => p.color));
    expect(used.size).toBe(colors.length);
  });

  it('spreads sparkles all the way around', () => {
    const sparkles = makeSparkles(8, 3);
    expect(sparkles).toHaveLength(8);
    const xs = sparkles.map((s) => Math.cos(s.angle));
    expect(Math.min(...xs)).toBeLessThan(-0.5);
    expect(Math.max(...xs)).toBeGreaterThan(0.5);
  });

  it('seededRandom stays in [0, 1)', () => {
    const rand = seededRandom(123);
    for (let i = 0; i < 1000; i++) {
      const v = rand();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});
