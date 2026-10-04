// Pure particle generators for celebration bursts (see components/motion/confetti).
// Seeded so a burst is deterministic for a given seed — testable, and stable
// across re-renders of the same burst.

export type ConfettiParticle = {
  // Horizontal travel as a fraction of half the screen width, -1..1.
  dx: number;
  // Upward launch and final fall, as fractions of the screen height.
  up: number;
  fall: number;
  spin: number; // total rotation, degrees
  delay: number; // ms
  duration: number; // ms
  size: number; // px
  round: boolean;
  color: string;
};

export type Sparkle = {
  angle: number; // radians
  distance: number; // px
  size: number; // px
  delay: number; // ms
};

// mulberry32: tiny, fast, good-enough PRNG for visuals.
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const between = (rand: () => number, min: number, max: number) => min + (max - min) * rand();

export function makeConfetti(count: number, colors: readonly string[], seed: number): ConfettiParticle[] {
  const rand = seededRandom(seed);
  return Array.from({ length: count }, (_, i) => ({
    dx: between(rand, -1, 1),
    up: between(rand, 0.15, 0.4),
    fall: between(rand, 0.45, 0.75),
    spin: between(rand, -720, 720),
    delay: Math.round(between(rand, 0, 180)),
    duration: Math.round(between(rand, 1400, 2200)),
    size: Math.round(between(rand, 7, 13)),
    round: rand() < 0.35,
    color: colors[i % colors.length],
  }));
}

/** Small radial burst, evenly spread with a little jitter (sticker purchase). */
export function makeSparkles(count: number, seed: number): Sparkle[] {
  const rand = seededRandom(seed);
  return Array.from({ length: count }, (_, i) => ({
    angle: (i / count) * Math.PI * 2 + between(rand, -0.25, 0.25),
    distance: between(rand, 34, 52),
    size: Math.round(between(rand, 6, 10)),
    delay: Math.round(between(rand, 0, 60)),
  }));
}
