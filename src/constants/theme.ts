/**
 * Below are the colors that are used in the app. The colors are defined in the light and dark mode.
 * There are many other ways to style your app. For example, [Nativewind](https://www.nativewind.dev/), [Tamagui](https://tamagui.dev/), [unistyles](https://reactnativeunistyles.vercel.app), etc.
 */

import '@/global.css';

import { Platform } from 'react-native';

export const Colors = {
  light: {
    text: '#000000',
    background: '#ffffff',
    backgroundElement: '#F0F0F3',
    backgroundSelected: '#E0E1E6',
    textSecondary: '#60646C',
  },
  dark: {
    text: '#ffffff',
    background: '#000000',
    backgroundElement: '#212225',
    backgroundSelected: '#2E3135',
    textSecondary: '#B0B4BA',
  },
} as const;

export type ThemeColor = keyof typeof Colors.light & keyof typeof Colors.dark;

export const Fonts = Platform.select({
  ios: {
    /** iOS `UIFontDescriptorSystemDesignDefault` */
    sans: 'system-ui',
    /** iOS `UIFontDescriptorSystemDesignSerif` */
    serif: 'ui-serif',
    /** iOS `UIFontDescriptorSystemDesignRounded` */
    rounded: 'ui-rounded',
    /** iOS `UIFontDescriptorSystemDesignMonospaced` */
    mono: 'ui-monospace',
  },
  default: {
    sans: 'normal',
    serif: 'serif',
    rounded: 'normal',
    mono: 'monospace',
  },
  web: {
    sans: 'var(--font-display)',
    serif: 'var(--font-serif)',
    rounded: 'var(--font-rounded)',
    mono: 'var(--font-mono)',
  },
});

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const;

export const BottomTabInset = Platform.select({ ios: 50, android: 58 }) ?? 0;
export const MaxContentWidth = 800;

// Active tab / brand accent (matches design reference).
export const AccentColor = '#A90104';

// Motion tokens. Springs use Reanimated's perceptual `duration` + `dampingRatio`
// (lower ratio = bouncier). Every Reanimated animation follows the system
// reduce-motion setting by default; JS-driven ones check useReducedMotion().
export const Motion = {
  press: { duration: 250, dampingRatio: 0.6 },
  pop: { duration: 380, dampingRatio: 0.45 },
  settle: { duration: 450, dampingRatio: 0.8 },
  fast: 150,
  base: 250,
  slow: 600,
  stagger: 60,
} as const;

export const CorrectColor = '#22C55E';
export const ConfettiColors = ['#3B82F6', '#E800DD', '#22C55E', '#EAB308', '#F97316', '#A90104'] as const;
