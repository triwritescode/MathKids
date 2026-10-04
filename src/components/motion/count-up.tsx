import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'react-native-reanimated';

import { ThemedText, type ThemedTextProps } from '@/components/themed-text';
import { Motion } from '@/constants/theme';
import { countAt } from '@/lib/motion';

/**
 * Animated integer: eases from the previously shown value to `target` whenever
 * it changes (first mount starts at `from`, default: no animation). JS-driven —
 * fine for a handful of on-screen numbers, never for per-frame hot paths.
 */
export function useCountUp(target: number, { from, duration = Motion.slow }: { from?: number; duration?: number } = {}) {
  const reduceMotion = useReducedMotion();
  const [value, setValue] = useState(from ?? target);
  const shown = useRef(value);

  useEffect(() => {
    const start = shown.current;
    if (reduceMotion || start === target) {
      shown.current = target;
      setValue(target);
      return;
    }
    const t0 = Date.now();
    let frame = 0;
    const tick = () => {
      const next = countAt(start, target, Date.now() - t0, duration);
      shown.current = next;
      setValue(next);
      if (next !== target) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, duration, reduceMotion]);

  return value;
}

type Props = Omit<ThemedTextProps, 'children'> & {
  value: number;
  from?: number;
  duration?: number;
  format?: (n: number) => string;
};

const formatId = (n: number) => n.toLocaleString('id-ID');

export function CountUp({ value, from, duration, format = formatId, ...textProps }: Props) {
  const shown = useCountUp(value, { from, duration });
  return <ThemedText {...textProps}>{format(shown)}</ThemedText>;
}
