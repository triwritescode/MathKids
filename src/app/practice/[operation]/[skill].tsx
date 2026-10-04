import * as Haptics from 'expo-haptics';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Gem, X } from 'lucide-react-native';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import Animated, {
  FadeIn,
  FadeInDown,
  FadeInRight,
  FadeInUp,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
  ZoomIn,
} from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import { MasteryMeter } from '@/components/mastery-meter';
import { AnswerLine } from '@/components/motion/answer-line';
import { Confetti } from '@/components/motion/confetti';
import { CountUp } from '@/components/motion/count-up';
import { PressableScale } from '@/components/motion/pressable-scale';
import { Numpad } from '@/components/numpad';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { DiamondColor, LabColors, StreakColor } from '@/constants/labs';
import { CorrectColor, MaxContentWidth, Motion, Spacing } from '@/constants/theme';
import { createSampler, getSkill } from '@/curriculum';
import { sessionDiamonds } from '@/curriculum/mastery';
import { Operation, Question } from '@/curriculum/types';
import { useTheme } from '@/hooks/use-theme';
import { playSfx } from '@/lib/sfx';
import { strings } from '@/i18n/strings.id';
import { useProgress } from '@/state/progress';

const SESSION_SIZE = 10;
// Correct answers in a row before the combo chip shows up.
const COMBO_MIN = 3;

type Phase = 'question' | 'correct' | 'wrong' | 'done';

export default function LatihanTerarah() {
  const { skill: skillId } = useLocalSearchParams<{ operation: Operation; skill: string }>();
  const router = useRouter();
  const theme = useTheme();

  const skill = getSkill(skillId);
  const colors = LabColors[skill.lab];

  const recordAnswer = useProgress((s) => s.recordAnswer);
  const touchStreak = useProgress((s) => s.touchStreak);
  const addDiamonds = useProgress((s) => s.addDiamonds);
  // Guards the once-per-session diamond award against re-runs / restart.
  const awarded = useRef(false);
  const masteryNow = useProgress((s) => s.labs[skill.lab].skills[skill.id]?.mastery ?? 0);
  const [masteryStart, setMasteryStart] = useState(masteryNow);

  // Per-session sampler: draws authored questions from the bank, mixed
  // difficulty, no repeats within a Latihan until the skill's pool is exhausted.
  const [sampler, setSampler] = useState(() => createSampler(skill));
  const [question, setQuestion] = useState<Question>(() => sampler.next());
  // Bumped whenever a new question is shown — keys its entering animation.
  const [questionKey, setQuestionKey] = useState(0);
  const [asked, setAsked] = useState(1); // fresh questions served
  const [answered, setAnswered] = useState(0);
  const [correctCount, setCorrectCount] = useState(0);
  const [streak, setStreak] = useState(0);
  const [requeue, setRequeue] = useState<Question[]>([]);
  const [isRetry, setIsRetry] = useState(false);
  const [input, setInput] = useState('');
  const [phase, setPhase] = useState<Phase>('question');
  const [showSteps, setShowSteps] = useState(false);
  const [mascotLine, setMascotLine] = useState('');
  // Monotonic: only grows when a question is actually requeued, so the
  // displayed total never shrinks mid-session (e.g. 12 -> 11).
  const [totalPlanned, setTotalPlanned] = useState(SESSION_SIZE);

  // Question card feedback: a happy bounce when right, a soft nudge when wrong
  // (never a harsh shake — mistakes are part of learning, specs §14).
  const bounce = useSharedValue(1);
  const nudge = useSharedValue(0);
  const cardStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: nudge.value }, { scale: bounce.value }],
  }));

  function submit() {
    if (!input) return;
    const correct = Number(input) === question.answer;
    recordAnswer(skill.lab, skill.id, correct, question.diff, streak);
    setAnswered((n) => n + 1);
    if (correct) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      playSfx('correct');
      // .set() rather than .value= — React Compiler-safe mutation of a shared value.
      bounce.set(withSequence(withTiming(1.08, { duration: 120 }), withSpring(1, Motion.pop)));
      setCorrectCount((n) => n + 1);
      setStreak((s) => s + 1);
      setMascotLine(pickLine(strings.mascotCorrect));
      setPhase('correct');
    } else {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      playSfx('wrong');
      nudge.set(
        withSequence(
          withTiming(-8, { duration: 60 }),
          withTiming(8, { duration: 60 }),
          withTiming(-4, { duration: 60 }),
          withTiming(0, { duration: 60 })
        )
      );
      setStreak(0);
      setMascotLine(pickLine(strings.mascotWrong));
      // Missed items re-queue in-session (once).
      if (!isRetry) {
        setRequeue((q) => [...q, question]);
        setTotalPlanned((t) => t + 1);
      }
      setPhase('wrong');
    }
  }

  function showQuestion(next: Question, retry: boolean) {
    setQuestion(next);
    setQuestionKey((k) => k + 1);
    setIsRetry(retry);
    setPhase('question');
  }

  function advance() {
    setInput('');
    setShowSteps(false);
    if (asked < SESSION_SIZE) {
      setAsked((n) => n + 1);
      showQuestion(sampler.next(), false);
    } else if (requeue.length > 0) {
      const [next, ...rest] = requeue;
      setRequeue(rest);
      showQuestion(next, true);
    } else {
      setPhase('done');
    }
  }

  // Stable numpad callbacks so the memoized Numpad doesn't re-render on every
  // keystroke. submit() closes over fresh state, so route it through a ref.
  const submitRef = useRef(submit);
  useLayoutEffect(() => {
    submitRef.current = submit;
  });
  const onSubmit = useCallback(() => submitRef.current(), []);
  const onDigit = useCallback(
    (d: string) => {
      if (phase !== 'question') return;
      setInput((cur) => (cur.length < 6 ? cur + d : cur));
    },
    [phase]
  );
  const onBackspace = useCallback(() => setInput((cur) => cur.slice(0, -1)), []);

  // Correct answers advance automatically after a short beat.
  useEffect(() => {
    if (phase !== 'correct') return;
    const t = setTimeout(advance, 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // Record the daily streak once the session is actually finished. Keyed on the
  // 'done' phase (not buried in advance()) so it can't be skipped by a stale
  // closure. touchStreak() is idempotent per day.
  useEffect(() => {
    if (phase !== 'done' || awarded.current) return;
    awarded.current = true;
    touchStreak();
    // Full rate while learning, quarter rate reviewing an already-mastered skill.
    const reward = sessionDiamonds(correctCount, masteryStart);
    if (reward > 0) addDiamonds(reward);
    if (masteryNow >= 100 && masteryStart < 100) playSfx('levelup');
  }, [phase, touchStreak, addDiamonds, correctCount, masteryStart, masteryNow]);

  function restart() {
    awarded.current = false;
    setMasteryStart(masteryNow);
    const fresh = createSampler(skill);
    setSampler(fresh);
    setAsked(1);
    setAnswered(0);
    setCorrectCount(0);
    setStreak(0);
    setRequeue([]);
    setTotalPlanned(SESSION_SIZE);
    setInput('');
    setShowSteps(false);
    showQuestion(fresh.next(), false);
  }

  if (phase === 'done') {
    const reward = sessionDiamonds(correctCount, masteryStart);
    // Celebrate the milestone that matters: the skill just became mastered.
    const justMastered = masteryNow >= 100 && masteryStart < 100;
    return (
      <ThemedView style={styles.container}>
        <SafeAreaView style={[styles.safeArea, styles.doneWrap]}>
          <Animated.View
            entering={ZoomIn.duration(Motion.base)}
            style={[styles.doneCard, { backgroundColor: theme.backgroundElement }]}>
            <ThemedText type="subtitle" style={styles.doneTitle}>
              {justMastered ? strings.keahlianDikuasai : strings.sessionDone}
            </ThemedText>
            <CountUp
              value={correctCount}
              from={0}
              themeColor="textSecondary"
              format={(n) => strings.sessionScore(n, answered)}
            />
            <ThemedText type="smallBold" style={{ color: colors.main }}>
              {strings.masteryUp(masteryStart, masteryNow)}
            </ThemedText>
            <MasteryMeter value={masteryNow} from={masteryStart} color={colors.main} />
            {reward > 0 && (
              <Animated.View entering={FadeInUp.delay(Motion.slow).duration(Motion.base)} style={styles.rewardChip}>
                <Gem color={DiamondColor} fill={DiamondColor} size={18} />
                <CountUp
                  type="smallBold"
                  style={{ color: DiamondColor }}
                  value={reward}
                  from={0}
                  format={strings.berlianDidapat}
                />
              </Animated.View>
            )}
            <View style={styles.doneButtons}>
              <PressableScale
                onPress={restart}
                style={[styles.button, { backgroundColor: theme.backgroundSelected }]}>
                <ThemedText type="smallBold">{strings.ulangi}</ThemedText>
              </PressableScale>
              <PressableScale
                onPress={() => router.back()}
                style={[styles.button, { backgroundColor: colors.main }]}>
                <ThemedText type="smallBold" style={{ color: '#fff' }}>
                  {strings.selesai}
                </ThemedText>
              </PressableScale>
            </View>
          </Animated.View>
        </SafeAreaView>
        {justMastered && <Confetti seed={correctCount + answered} />}
      </ThemedView>
    );
  }

  const progressIndex = Math.min(answered + 1, totalPlanned);

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.header}>
          <Pressable onPress={() => router.back()} hitSlop={12}>
            <X color={theme.textSecondary} size={26} />
          </Pressable>
          <View style={styles.headerCenter}>
            <ThemedText type="small" themeColor="textSecondary">
              {skill.labelId}
            </ThemedText>
            <ThemedText type="smallBold">{strings.soalOf(progressIndex, totalPlanned)}</ThemedText>
          </View>
          <View style={styles.headerSpacer} />
        </View>
        <MasteryMeter
          value={(progressIndex / totalPlanned) * 100}
          color={colors.main}
          height={6}
        />

        <View style={styles.questionArea}>
          <View style={styles.comboSlot}>
            {streak >= COMBO_MIN && (
              <Animated.View
                key={streak}
                entering={ZoomIn.duration(Motion.base)}
                style={[styles.combo, { backgroundColor: `${StreakColor}22` }]}>
                <ThemedText type="smallBold" style={{ color: StreakColor }}>
                  {strings.comboBeruntun(streak)}
                </ThemedText>
              </Animated.View>
            )}
          </View>

          <Animated.View key={questionKey} entering={FadeInRight.duration(Motion.base)}>
            <Animated.View style={cardStyle}>
              <AnswerLine
                prompt={question.prompt}
                input={input}
                answerColor={phase === 'correct' ? CorrectColor : undefined}
              />
            </Animated.View>
          </Animated.View>

          {phase === 'correct' && (
            <Animated.View
              entering={FadeInDown.duration(Motion.base)}
              style={[styles.banner, styles.bannerCorrect]}>
              <ThemedText type="smallBold" style={styles.bannerTextCorrect}>
                {strings.benar} {mascotLine}
              </ThemedText>
            </Animated.View>
          )}

          {phase === 'wrong' && (
            <Animated.View entering={FadeInDown.duration(Motion.base)} layout={LinearTransition} style={styles.wrongWrap}>
              <View style={[styles.banner, styles.bannerWrong]}>
                <ThemedText type="smallBold" style={styles.bannerTextWrong}>
                  {strings.belumTepat} — {strings.jawabanBenar(question.answer)}
                </ThemedText>
                <ThemedText type="small" style={styles.bannerTextWrong}>
                  {mascotLine}
                </ThemedText>
              </View>
              {showSteps ? (
                <Animated.View entering={FadeIn.duration(Motion.base)}>
                  <ScrollView
                    style={[styles.steps, { backgroundColor: theme.backgroundElement }]}
                    contentContainerStyle={styles.stepsContent}>
                    <ThemedText type="small">{question.explanation}</ThemedText>
                  </ScrollView>
                </Animated.View>
              ) : (
                <PressableScale
                  onPress={() => setShowSteps(true)}
                  style={[styles.button, { backgroundColor: theme.backgroundSelected }]}>
                  <ThemedText type="smallBold">{strings.lihatCaranya}</ThemedText>
                </PressableScale>
              )}
              <PressableScale onPress={advance} style={[styles.button, { backgroundColor: colors.main }]}>
                <ThemedText type="smallBold" style={{ color: '#fff' }}>
                  {strings.lanjut}
                </ThemedText>
              </PressableScale>
            </Animated.View>
          )}
        </View>

        <View style={styles.numpadWrap}>
          <Numpad
            onDigit={onDigit}
            onBackspace={onBackspace}
            onSubmit={onSubmit}
            submitDisabled={!input || phase !== 'question'}
            accentColor={colors.main}
          />
        </View>
      </SafeAreaView>
    </ThemedView>
  );
}

function pickLine(lines: readonly string[]): string {
  return lines[Math.floor(Math.random() * lines.length)];
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
  },
  safeArea: {
    flex: 1,
    maxWidth: MaxContentWidth,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: Spacing.three,
  },
  headerCenter: {
    alignItems: 'center',
    gap: Spacing.half,
  },
  headerSpacer: {
    width: 26,
  },
  questionArea: {
    flex: 1,
    justifyContent: 'center',
    gap: Spacing.three,
  },
  // Fixed height so the chip appearing doesn't shift the question.
  comboSlot: {
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  combo: {
    borderRadius: 999,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.one,
  },
  banner: {
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.one,
  },
  bannerCorrect: {
    backgroundColor: '#22C55E22',
  },
  bannerWrong: {
    backgroundColor: '#EF444422',
  },
  bannerTextCorrect: {
    color: '#15803D',
    textAlign: 'center',
  },
  bannerTextWrong: {
    color: '#B91C1C',
  },
  wrongWrap: {
    gap: Spacing.two,
  },
  steps: {
    maxHeight: 180,
    borderRadius: Spacing.three,
  },
  stepsContent: {
    padding: Spacing.three,
    gap: Spacing.one,
  },
  button: {
    borderRadius: 999,
    paddingVertical: Spacing.two + 2,
    alignItems: 'center',
    flexGrow: 1,
  },
  numpadWrap: {
    paddingTop: Spacing.two,
  },
  doneWrap: {
    justifyContent: 'center',
  },
  doneCard: {
    borderRadius: Spacing.four,
    padding: Spacing.four,
    gap: Spacing.three,
  },
  doneTitle: {
    fontSize: 26,
    lineHeight: 32,
  },
  rewardChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: Spacing.one,
    borderRadius: 999,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.one,
    backgroundColor: `${DiamondColor}18`,
  },
  doneButtons: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
});
