import { Gem } from 'lucide-react-native';
import { useEffect, useRef } from 'react';
import type { StyleProp, TextStyle, ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from 'react-native-reanimated';

import { CountUp } from '@/components/motion/count-up';
import { Motion } from '@/constants/theme';

type Props = {
  value: number;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  iconColor?: string;
  iconSize?: number;
};

// Diamond balance chip: the number counts to its new value and the chip bumps
// whenever the balance changes (earned in a session, spent in Toko).
export function DiamondCounter({ value, style, textStyle, iconColor = '#fff', iconSize = 20 }: Props) {
  const scale = useSharedValue(1);
  const prev = useRef(value);

  useEffect(() => {
    if (prev.current === value) return;
    prev.current = value;
    scale.value = withSequence(withTiming(1.15, { duration: Motion.fast }), withSpring(1, Motion.pop));
  }, [value, scale]);

  const animatedStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  return (
    <Animated.View style={[style, animatedStyle]}>
      <Gem color={iconColor} fill={iconColor} size={iconSize} />
      <CountUp type="smallBold" style={textStyle} value={value} />
    </Animated.View>
  );
}
