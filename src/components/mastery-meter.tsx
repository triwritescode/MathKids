import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { Motion } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type Props = {
  value: number; // 0..100
  color: string;
  height?: number;
  // Fill animates from here on mount (e.g. mastery before a session); defaults
  // to `value`, i.e. no mount animation. Later changes always animate.
  from?: number;
};

const clamp = (v: number) => Math.min(100, Math.max(0, v));

export function MasteryMeter({ value, color, height = 10, from }: Props) {
  const theme = useTheme();
  const pct = clamp(value);
  const width = useSharedValue(clamp(from ?? value));

  useEffect(() => {
    width.value = withTiming(pct, { duration: Motion.slow, easing: Easing.out(Easing.cubic) });
  }, [pct, width]);

  const fillStyle = useAnimatedStyle(() => ({ width: `${width.value}%` }));

  return (
    <View
      style={[styles.track, { height, borderRadius: height / 2, backgroundColor: theme.backgroundSelected }]}
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: pct }}>
      <Animated.View style={[styles.fill, { borderRadius: height / 2, backgroundColor: color }, fillStyle]} />
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    width: '100%',
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
  },
});
