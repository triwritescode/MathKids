import { useEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { Motion, Spacing } from '@/constants/theme';

type Props = {
  prompt: string;
  input: string;
  // Answer color once judged (e.g. green when correct); default text color.
  answerColor?: string;
};

// "12 + 7 = 19" with the typed answer in its own pill that pops on every digit,
// so each tap on the numpad visibly lands.
export function AnswerLine({ prompt, input, answerColor }: Props) {
  const scale = useSharedValue(1);
  const prevLength = useRef(input.length);

  useEffect(() => {
    if (input.length > prevLength.current) {
      scale.value = withSequence(withTiming(1.15, { duration: 70 }), withSpring(1, Motion.pop));
    }
    prevLength.current = input.length;
  }, [input, scale]);

  const animatedStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  return (
    <View style={styles.row}>
      <ThemedText style={styles.text}>{prompt} =</ThemedText>
      <Animated.View style={animatedStyle}>
        <ThemedText style={[styles.text, answerColor ? { color: answerColor } : undefined]}>
          {input || '…'}
        </ThemedText>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    alignItems: 'center',
    columnGap: Spacing.two,
  },
  text: {
    fontSize: 44,
    lineHeight: 56,
    fontWeight: 800,
    textAlign: 'center',
  },
});
