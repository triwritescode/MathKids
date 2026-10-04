// Pure motion math shared by JS-driven animations (e.g. count-up numbers).
// Worklet animations use Reanimated's own easings; these exist so the few
// JS-thread animations stay testable.

export function easeOutCubic(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return 1 - (1 - c) ** 3;
}

/** Integer value of a count from `from` to `to` after `elapsed` of `duration` ms. */
export function countAt(from: number, to: number, elapsed: number, duration: number): number {
  if (duration <= 0) return to;
  return Math.round(from + (to - from) * easeOutCubic(elapsed / duration));
}
