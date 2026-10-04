import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ArrowLeft, Award, Brain, Calculator, Check, Lock, Star, Zap } from 'lucide-react-native';
import { memo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, ZoomIn } from 'react-native-reanimated';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { MasteryMeter } from '@/components/mastery-meter';
import { PressableScale } from '@/components/motion/pressable-scale';
import { PulseRing } from '@/components/motion/pulse-ring';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { LabColors } from '@/constants/labs';
import { MaxContentWidth, Motion, Spacing } from '@/constants/theme';
import { skillsForLevel, skillsForLab, levelsForLab } from '@/curriculum';
import {
  currentLevel,
  isExamReady,
  isSkillUnlocked,
  labMasteryPercent,
  masteryBand,
} from '@/curriculum/mastery';
import { Skill, Operation, OPERATION_SYMBOL, Tipe } from '@/curriculum/types';
import { useTheme } from '@/hooks/use-theme';
import { LAB_NAMES, strings } from '@/i18n/strings.id';
import { useProgress } from '@/state/progress';

const NODE_SIZE = 48;
const EXAM_NODE_SIZE = 56;
const TIMELINE_COL_WIDTH = 64;

const TIPE_ICON: Record<Tipe, typeof Zap> = {
  fakta: Zap,
  algoritma: Calculator,
  konsep: Brain,
};

const TIPE_LABEL: Record<Tipe, string> = {
  fakta: 'Fakta cepat',
  algoritma: 'Algoritma',
  konsep: 'Konsep',
};

export default function PetaKeahlian() {
  const { operation } = useLocalSearchParams<{ operation: Operation }>();
  const router = useRouter();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const lab = operation as Operation;
  const progress = useProgress((s) => s.labs[lab]);
  const colors = LabColors[lab];
  const levels = levelsForLab(lab);
  const activeLevel = currentLevel(progress, lab);
  const overallPercent = labMasteryPercent(progress, skillsForLab(lab));

  const [selectedLevel, setSelectedLevel] = useState(activeLevel);
  const selectedSkills = skillsForLevel(lab, selectedLevel);
  const selectedPassed = progress.levelsPassed.includes(selectedLevel);
  const selectedReachable = selectedLevel <= activeLevel;
  // "Start here": the first unlocked, not-yet-mastered skill of this level; once
  // all are mastered, the level's exam (if ready) takes the highlight.
  const nextSkillId = selectedReachable
    ? selectedSkills.find((s) => isSkillUnlocked(progress, s) && masteryBand(progress.skills[s.id]?.mastery ?? 0) !== 'dikuasai')?.id
    : undefined;

  // Bring the highlighted step into view (long levels push it off-screen).
  const scrollRef = useRef<ScrollView>(null);
  const scrollToNext = (y: number) => scrollRef.current?.scrollTo({ y: Math.max(0, y - Spacing.five), animated: true });

  return (
    <ThemedView style={styles.container}>
      <StatusBar style="light" />
      <SafeAreaView style={styles.safeArea} edges={['bottom', 'left', 'right']}>
        <View
          style={[styles.header, { backgroundColor: colors.main, paddingTop: insets.top + Spacing.two }]}>
          <Pressable
            onPress={() => router.back()}
            hitSlop={12}
            style={({ pressed }) => [styles.backButton, pressed && styles.rowPressed]}>
            <ArrowLeft color={colors.main} size={22} />
          </Pressable>

          <View style={[styles.symbolBadge, { backgroundColor: theme.background }]}>
            <ThemedText style={[styles.symbolText, { color: colors.main }]}>
              {OPERATION_SYMBOL[lab]}
            </ThemedText>
          </View>
          <ThemedText type="subtitle" style={styles.title}>
            {LAB_NAMES[lab]}
          </ThemedText>
          <View style={styles.rankPill}>
            <Award color="#fff" size={14} />
            <ThemedText type="small" style={styles.rankPillText}>
              {progress.rank}
            </ThemedText>
          </View>

          <View style={styles.headerMeter}>
            <MasteryMeter value={overallPercent} color="#fff" height={10} />
            <ThemedText type="small" style={styles.headerMeterLabel}>
              {strings.penguasaan}: {overallPercent}%
            </ThemedText>
          </View>
        </View>

        <View style={styles.tabsWrap}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.tabsContent}>
            {levels.map((level) => {
              const passed = progress.levelsPassed.includes(level);
              const reachable = level <= activeLevel;
              const active = level === selectedLevel;
              return (
                <Pressable
                  key={level}
                  onPress={() => setSelectedLevel(level)}
                  style={({ pressed }) => [styles.tab, pressed && styles.rowPressed]}>
                  <ThemedText
                    type={active ? 'smallBold' : 'small'}
                    themeColor={active ? undefined : 'textSecondary'}
                    style={active && { color: colors.main }}>
                    {strings.level(level)}
                  </ThemedText>
                  <View style={styles.tabSub}>
                    {!reachable && <Lock size={11} color={theme.textSecondary} />}
                    {passed && <Check size={12} color={colors.main} strokeWidth={3} />}
                    <ThemedText type="small" themeColor="textSecondary" style={styles.tabSubText}>
                      {passed
                        ? 'Selesai'
                        : reachable
                          ? `${skillsForLevel(lab, level).length} Keahlian`
                          : 'Terkunci'}
                    </ThemedText>
                  </View>
                  <View style={[styles.tabUnderline, active && { backgroundColor: colors.main }]} />
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        <ScrollView ref={scrollRef} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          {/* Keyed by level so switching tabs replays the entrance. */}
          <View key={selectedLevel} style={styles.timeline}>
            <View
              style={[
                styles.timelineLine,
                { left: TIMELINE_COL_WIDTH / 2, borderColor: theme.backgroundSelected },
              ]}
            />
            {selectedSkills.map((skill, i) => (
              <TimelineNode
                key={skill.id}
                skill={skill}
                index={i}
                reachable={selectedReachable}
                isNext={skill.id === nextSkillId}
                onNextLayout={scrollToNext}
              />
            ))}
            <TimelineExamNode
              lab={lab}
              level={selectedLevel}
              index={selectedSkills.length}
              passed={selectedPassed}
              reachable={selectedReachable}
              highlight={!nextSkillId}
              onNextLayout={scrollToNext}
            />
          </View>
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

type NodeMotionProps = {
  index: number;
  // Reports the row's y (within the timeline) when it is the highlighted step.
  onNextLayout: (y: number) => void;
};

const TimelineNode = memo(function TimelineNode({
  skill,
  reachable,
  isNext,
  index,
  onNextLayout,
}: { skill: Skill; reachable: boolean; isNext: boolean } & NodeMotionProps) {
  const router = useRouter();
  const theme = useTheme();
  const progress = useProgress((s) => s.labs[skill.lab]);
  const colors = LabColors[skill.lab];
  const mastery = progress.skills[skill.id]?.mastery ?? 0;
  const unlocked = reachable && isSkillUnlocked(progress, skill);
  const band = masteryBand(mastery);
  const mastered = band === 'dikuasai';
  const TipeIcon = TIPE_ICON[skill.tipe];

  return (
    <Animated.View
      entering={FadeInDown.delay(index * Motion.stagger).duration(Motion.base)}
      onLayout={isNext ? (e) => onNextLayout(e.nativeEvent.layout.y) : undefined}>
      <PressableScale
        disabled={!unlocked}
        scaleTo={0.97}
        onPress={() => router.push(`/practice/${skill.lab}/${skill.id}`)}
        accessibilityRole="button"
        accessibilityState={{ disabled: !unlocked }}
        accessibilityLabel={`${skill.labelId}, ${!unlocked ? '—' : mastered ? 'Selesai' : `${mastery}%`}`}
        style={styles.row}>
        <View style={styles.rowIconCol}>
          <View style={styles.nodeWrap}>
            {isNext && <PulseRing color={colors.main} radius={NODE_SIZE / 2} />}
            <View
              style={[
                styles.node,
                { backgroundColor: theme.background },
                !unlocked && { backgroundColor: theme.backgroundSelected },
                unlocked && !mastered && { borderWidth: 3, borderColor: colors.main },
                unlocked && mastered && { backgroundColor: colors.main, borderWidth: 0 },
              ]}>
              {!unlocked ? (
                <Lock color={theme.textSecondary} size={18} />
              ) : mastered ? (
                <Animated.View entering={ZoomIn.delay(index * Motion.stagger + Motion.base).duration(Motion.base)}>
                  <Check color="#fff" size={20} strokeWidth={3} />
                </Animated.View>
              ) : (
                <TipeIcon color={colors.main} size={20} />
              )}
              {skill.isCore && (
                <View
                  style={[styles.coreBadge, { backgroundColor: unlocked ? '#F59E0B' : theme.backgroundSelected }]}>
                  <Star color="#fff" fill="#fff" size={10} />
                </View>
              )}
            </View>
          </View>
        </View>

        <View
          style={[
            styles.card,
            { backgroundColor: theme.backgroundElement },
            unlocked && styles.cardShadow,
            !unlocked && styles.cardLocked,
          ]}>
          <View style={styles.cardMain}>
            <ThemedText type="smallBold" themeColor={unlocked ? undefined : 'textSecondary'}>
              {skill.labelId}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {TIPE_LABEL[skill.tipe]}
            </ThemedText>
          </View>
          <ThemedText
            type="smallBold"
            themeColor={unlocked ? undefined : 'textSecondary'}
            style={mastered ? { color: colors.main } : undefined}>
            {!unlocked ? '—' : mastered ? 'Selesai' : `${mastery}%`}
          </ThemedText>
        </View>
      </PressableScale>
    </Animated.View>
  );
});

const TimelineExamNode = memo(function TimelineExamNode({
  lab,
  level,
  passed,
  reachable,
  highlight,
  index,
  onNextLayout,
}: {
  lab: Operation;
  level: number;
  passed: boolean;
  reachable: boolean;
  highlight: boolean;
} & NodeMotionProps) {
  const router = useRouter();
  const theme = useTheme();
  const progress = useProgress((s) => s.labs[lab]);
  const colors = LabColors[lab];
  const ready = reachable && !passed && isExamReady(progress, lab, level);
  const active = passed || ready;
  const isNext = highlight && ready;

  return (
    <Animated.View
      entering={FadeInDown.delay(index * Motion.stagger).duration(Motion.base)}
      onLayout={isNext ? (e) => onNextLayout(e.nativeEvent.layout.y) : undefined}>
      <PressableScale
        disabled={!ready}
        scaleTo={0.97}
        onPress={() => router.push(`/exam/${lab}/${level}`)}
        accessibilityRole="button"
        accessibilityState={{ disabled: !ready }}
        accessibilityLabel={strings.ujian}
        style={styles.row}>
        <View style={styles.rowIconCol}>
          <View style={[styles.nodeWrap, styles.examNodeWrap]}>
            {isNext && <PulseRing color={colors.main} radius={EXAM_NODE_SIZE / 2} />}
            <View
              style={[
                styles.node,
                styles.examNode,
                { backgroundColor: theme.background },
                !active && { backgroundColor: theme.backgroundSelected },
                ready && { borderWidth: 3, borderColor: colors.main },
                passed && { backgroundColor: colors.main, borderWidth: 0 },
              ]}>
              {passed ? (
                <Check color="#fff" size={24} strokeWidth={3} />
              ) : (
                <Award color={ready ? colors.main : theme.textSecondary} size={24} />
              )}
            </View>
          </View>
        </View>

        <View
          style={[
            styles.card,
            { backgroundColor: theme.backgroundElement },
            active && styles.cardShadow,
            !active && styles.cardLocked,
          ]}>
          <View style={styles.cardMain}>
            <ThemedText type="smallBold" themeColor={active ? undefined : 'textSecondary'} style={active && { color: colors.main }}>
              {strings.ujian}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {passed ? strings.ujianRules : ready ? strings.ujianReady : strings.ujianLocked(level)}
            </ThemedText>
          </View>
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
    alignItems: 'center',
    gap: Spacing.one,
    padding: Spacing.four,
    paddingTop: Spacing.two,
    borderBottomLeftRadius: Spacing.five,
    borderBottomRightRadius: Spacing.five,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 10,
    elevation: 4,
  },
  backButton: {
    alignSelf: 'flex-start',
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#fff',
    marginBottom: Spacing.one,
  },
  symbolBadge: {
    width: 56,
    height: 56,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    transform: [{ rotate: '-6deg' }],
  },
  symbolText: {
    fontSize: 30,
    lineHeight: 34,
    fontWeight: 800,
  },
  title: {
    color: '#fff',
    fontSize: 22,
    lineHeight: 28,
  },
  rankPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.half,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.22)',
  },
  rankPillText: {
    color: '#fff',
  },
  headerMeter: {
    width: '100%',
    gap: Spacing.half,
    marginTop: Spacing.two,
  },
  headerMeterLabel: {
    alignSelf: 'center',
    color: 'rgba(255,255,255,0.9)',
  },
  tabsWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(128,128,128,0.2)',
  },
  tabsContent: {
    paddingHorizontal: Spacing.four,
    gap: Spacing.five,
  },
  tab: {
    alignItems: 'center',
    gap: Spacing.half,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.two,
    minWidth: 84,
  },
  tabSub: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.half,
  },
  tabSubText: {
    fontSize: 11,
  },
  tabUnderline: {
    marginTop: Spacing.one,
    height: 3,
    width: '100%',
    borderRadius: 2,
  },
  content: {
    padding: Spacing.four,
    paddingTop: Spacing.five,
  },
  timeline: {
    position: 'relative',
  },
  timelineLine: {
    position: 'absolute',
    top: NODE_SIZE / 2,
    bottom: EXAM_NODE_SIZE / 2,
    width: 0,
    borderLeftWidth: 2,
    borderStyle: 'dashed',
  },
  row: {
    flexDirection: 'row',
    marginBottom: Spacing.three,
  },
  rowIconCol: {
    width: TIMELINE_COL_WIDTH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nodeWrap: {
    width: NODE_SIZE,
    height: NODE_SIZE,
  },
  examNodeWrap: {
    width: EXAM_NODE_SIZE,
    height: EXAM_NODE_SIZE,
  },
  node: {
    width: NODE_SIZE,
    height: NODE_SIZE,
    borderRadius: NODE_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  examNode: {
    width: EXAM_NODE_SIZE,
    height: EXAM_NODE_SIZE,
    borderRadius: EXAM_NODE_SIZE / 2,
  },
  coreBadge: {
    position: 'absolute',
    top: -3,
    right: -3,
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#fff',
  },
  card: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    borderRadius: Spacing.three,
    paddingVertical: Spacing.three,
    paddingHorizontal: Spacing.four,
  },
  cardMain: {
    gap: Spacing.half,
    flexShrink: 1,
  },
  cardShadow: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 6,
    elevation: 2,
  },
  cardLocked: {
    opacity: 0.55,
  },
  rowPressed: {
    opacity: 0.75,
  },
});
