import { memo, useEffect, useMemo } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';

import { ConfettiColors, Motion } from '@/constants/theme';
import { makeConfetti, makeSparkles, type ConfettiParticle, type Sparkle } from '@/lib/confetti';

// Celebration bursts drawn with plain Reanimated views — no extra dependency.
// Both render nothing under the system reduce-motion setting. Mount (or change
// the `key`) to fire; they never block touches.

type ConfettiProps = {
  count?: number;
  colors?: readonly string[];
  seed?: number;
};

export function Confetti({ count = 40, colors = ConfettiColors, seed = 1 }: ConfettiProps) {
  const reduceMotion = useReducedMotion();
  const { width, height } = useWindowDimensions();
  const particles = useMemo(() => makeConfetti(count, colors, seed), [count, colors, seed]);
  if (reduceMotion) return null;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {particles.map((p, i) => (
        <ConfettiPiece key={i} p={p} originX={width / 2} originY={height * 0.35} width={width} height={height} />
      ))}
    </View>
  );
}

const ConfettiPiece = memo(function ConfettiPiece({
  p,
  originX,
  originY,
  width,
  height,
}: {
  p: ConfettiParticle;
  originX: number;
  originY: number;
  width: number;
  height: number;
}) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withDelay(p.delay, withTiming(1, { duration: p.duration, easing: Easing.linear }));
  }, [t, p]);

  const style = useAnimatedStyle(() => {
    const k = t.value;
    // Ballistic arc: launches up by `up`, lands `fall` below the origin.
    const y = (-p.up * k + (p.up + p.fall) * k * k) * height;
    const x = p.dx * (width / 2) * (1 - (1 - k) * (1 - k));
    return {
      opacity: k < 0.8 ? 1 : (1 - k) / 0.2,
      transform: [{ translateX: x }, { translateY: y }, { rotate: `${p.spin * k}deg` }],
    };
  });

  return (
    <Animated.View
      style={[
        styles.piece,
        {
          left: originX - p.size / 2,
          top: originY,
          width: p.size,
          height: p.round ? p.size : p.size * 0.5,
          borderRadius: p.round ? p.size / 2 : 2,
          backgroundColor: p.color,
        },
        style,
      ]}
    />
  );
});

/** Small radial sparkle pop, centered in its (relative) parent. */
export function SparkleBurst({ color, count = 8, seed = 1 }: { color: string; count?: number; seed?: number }) {
  const reduceMotion = useReducedMotion();
  const sparkles = useMemo(() => makeSparkles(count, seed), [count, seed]);
  if (reduceMotion) return null;
  return (
    <View pointerEvents="none" style={styles.sparkleCenter}>
      {sparkles.map((s, i) => (
        <SparkleDot key={i} s={s} color={color} />
      ))}
    </View>
  );
}

const SparkleDot = memo(function SparkleDot({ s, color }: { s: Sparkle; color: string }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withDelay(s.delay, withTiming(1, { duration: Motion.slow, easing: Easing.out(Easing.cubic) }));
  }, [t, s]);

  const style = useAnimatedStyle(() => ({
    opacity: 1 - t.value,
    transform: [
      { translateX: Math.cos(s.angle) * s.distance * t.value },
      { translateY: Math.sin(s.angle) * s.distance * t.value },
      { scale: 1 - 0.5 * t.value },
    ],
  }));

  return (
    <Animated.View
      style={[
        styles.sparkle,
        { width: s.size, height: s.size, borderRadius: s.size / 2, marginLeft: -s.size / 2, marginTop: -s.size / 2, backgroundColor: color },
        style,
      ]}
    />
  );
});

const styles = StyleSheet.create({
  piece: {
    position: 'absolute',
  },
  sparkleCenter: {
    position: 'absolute',
    left: '50%',
    top: '50%',
  },
  sparkle: {
    position: 'absolute',
  },
});
