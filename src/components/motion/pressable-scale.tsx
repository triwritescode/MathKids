import * as Haptics from 'expo-haptics';
import { forwardRef } from 'react';
import {
  Platform,
  Pressable,
  type GestureResponderEvent,
  type PressableProps,
  type StyleProp,
  type View,
  type ViewStyle,
} from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';

import { Motion } from '@/constants/theme';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type Props = Omit<PressableProps, 'style'> & {
  style?: StyleProp<ViewStyle>;
  // How far the button sinks while held.
  scaleTo?: number;
  // Light selection tick on press.
  haptic?: boolean;
};

// Drop-in Pressable with a springy "squish" while held — the app-wide press
// feel. Static styles only (no pressed-state function); don't pass a transform
// in `style`, it would be overridden by the scale.
export const PressableScale = forwardRef<View, Props>(function PressableScale(
  { scaleTo = 0.95, haptic = false, style, onPressIn, onPressOut, onPress, disabled, ...rest },
  ref
) {
  const scale = useSharedValue(1);
  const animatedStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  return (
    <AnimatedPressable
      ref={ref}
      {...rest}
      disabled={disabled}
      onPressIn={(e: GestureResponderEvent) => {
        scale.value = withSpring(scaleTo, Motion.press);
        onPressIn?.(e);
      }}
      onPressOut={(e: GestureResponderEvent) => {
        scale.value = withSpring(1, Motion.press);
        onPressOut?.(e);
      }}
      onPress={(e: GestureResponderEvent) => {
        if (haptic && Platform.OS !== 'web') void Haptics.selectionAsync();
        onPress?.(e);
      }}
      style={[style, animatedStyle]}
    />
  );
});
