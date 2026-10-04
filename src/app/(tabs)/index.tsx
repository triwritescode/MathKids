import { useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { MasteryMeter } from '@/components/mastery-meter';
import { DiamondCounter } from '@/components/motion/diamond-counter';
import { PressableScale } from '@/components/motion/pressable-scale';
import { StreakCalendar } from '@/components/streak-calendar';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { LabColors } from '@/constants/labs';
import { AccentColor, MaxContentWidth, Motion, Spacing } from '@/constants/theme';
import { skillsForLab } from '@/curriculum';
import { labMasteryPercent } from '@/curriculum/mastery';
import { Operation, OPERATION_SYMBOL } from '@/curriculum/types';
import { LAB_NAMES, strings } from '@/i18n/strings.id';
import { LABS, useProgress } from '@/state/progress';

export default function Beranda() {
  const childName = useProgress((s) => s.childName);
  const diamonds = useProgress((s) => s.diamonds);
  const insets = useSafeAreaInsets();

  return (
    <ThemedView style={styles.container}>
      <StatusBar style="light" />
      <SafeAreaView style={styles.safeArea} edges={['left', 'right']}>
        <View style={[styles.header, { paddingTop: insets.top + Spacing.three }]}>
          <View style={styles.headerText}>
            <ThemedText type="subtitle" style={styles.greeting}>
              {strings.greeting(childName)}
            </ThemedText>
            <ThemedText style={styles.greetingSub}>{strings.greetingSub}</ThemedText>
          </View>
          <DiamondCounter value={diamonds} style={styles.diamondChip} textStyle={styles.diamondChipText} />
        </View>

        <View style={[styles.body, { paddingBottom: Spacing.three, gap: Spacing.five }]}>
          <Animated.View entering={FadeInDown.duration(Motion.base)}>
            <StreakCalendar />
          </Animated.View>

          <View style={styles.labSection}>
            <ThemedText type="smallBold" themeColor="textSecondary" style={styles.sectionTitle}>
              {strings.labList.toUpperCase()}
            </ThemedText>
            <View style={styles.grid}>
              {LABS.map((lab, i) => (
                <LabCard key={lab} lab={lab} index={i} />
              ))}
            </View>
          </View>
        </View>
      </SafeAreaView>
    </ThemedView>
  );
}

const LabCard = memo(function LabCard({ lab, index }: { lab: Operation; index: number }) {
  const router = useRouter();
  const progress = useProgress((s) => s.labs[lab]);
  const colors = LabColors[lab];
  const percent = labMasteryPercent(progress, skillsForLab(lab));

  // Entering lives on a wrapper: the press scale animates the card's own transform.
  return (
    <Animated.View
      entering={FadeInDown.delay(Motion.base + index * Motion.stagger).duration(Motion.base)}
      style={styles.cardSlot}>
      <PressableScale
        onPress={() => router.push(`/lab/${lab}`)}
        haptic
        accessibilityRole="button"
        accessibilityLabel={`${LAB_NAMES[lab]}, ${percent}%`}
        style={[styles.card, { backgroundColor: colors.soft }]}>
        <View style={[styles.symbolBadge, { backgroundColor: colors.main }]}>
          <ThemedText style={styles.symbolText}>{OPERATION_SYMBOL[lab]}</ThemedText>
        </View>
        <ThemedText type="smallBold" style={styles.cardTitle}>
          {LAB_NAMES[lab]}
        </ThemedText>
        <ThemedText type="small" style={styles.cardRank}>
          {progress.rank}
        </ThemedText>
        <View style={styles.cardMeter}>
          <MasteryMeter value={percent} from={0} color={colors.main} height={8} />
          <ThemedText type="small" style={styles.cardPercent}>
            {percent}%
          </ThemedText>
        </View>
      </PressableScale>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  container: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
  },
  safeArea: {
    flex: 1,
    maxWidth: MaxContentWidth,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    backgroundColor: AccentColor,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.four,
    borderBottomLeftRadius: Spacing.five,
    borderBottomRightRadius: Spacing.five,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 10,
    elevation: 4,
  },
  headerText: {
    flexShrink: 1,
    gap: Spacing.half,
  },
  greeting: {
    color: '#fff',
    fontSize: 26,
    lineHeight: 32,
  },
  greetingSub: {
    color: 'rgba(255,255,255,0.85)',
  },
  diamondChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.22)',
  },
  diamondChipText: {
    color: '#fff',
  },
  body: {
    flex: 1,
    padding: Spacing.four,
  },
  labSection: {
    gap: Spacing.three,
  },
  sectionTitle: {
    letterSpacing: 1,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.three,
  },
  cardSlot: {
    flexBasis: '46%',
    flexGrow: 1,
  },
  card: {
    flexGrow: 1,
    borderRadius: Spacing.four,
    padding: Spacing.three,
    gap: Spacing.one,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.08,
    shadowRadius: 6,
    elevation: 2,
  },
  symbolBadge: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.one,
    transform: [{ rotate: '-6deg' }],
  },
  symbolText: {
    color: '#fff',
    fontSize: 26,
    lineHeight: 30,
    fontWeight: 800,
  },
  cardTitle: {
    color: '#1F2937',
    fontSize: 16,
  },
  cardRank: {
    color: '#6B7280',
    fontSize: 12,
    lineHeight: 16,
  },
  cardMeter: {
    marginTop: Spacing.one,
    gap: Spacing.half,
  },
  cardPercent: {
    color: '#6B7280',
    fontSize: 12,
    lineHeight: 14,
    alignSelf: 'flex-end',
  },
});
