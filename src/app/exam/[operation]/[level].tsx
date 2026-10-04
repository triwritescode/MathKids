import * as Haptics from 'expo-haptics';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Award, X } from 'lucide-react-native';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, FadeInRight, FadeInUp, ZoomIn } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import { MasteryMeter } from '@/components/mastery-meter';
import { AnswerLine } from '@/components/motion/answer-line';
import { Confetti } from '@/components/motion/confetti';
import { CountUp } from '@/components/motion/count-up';
import { PressableScale } from '@/components/motion/pressable-scale';
import { Numpad } from '@/components/numpad';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { LabColors } from '@/constants/labs';
import { MaxContentWidth, Motion, Spacing } from '@/constants/theme';
import { getSkill } from '@/curriculum';
import { buildExam, ExamAnswer, judgeExam } from '@/curriculum/exam';
import { Operation } from '@/curriculum/types';
import { useTheme } from '@/hooks/use-theme';
import { playSfx } from '@/lib/sfx';
import { strings } from '@/i18n/strings.id';
import { useProgress } from '@/state/progress';

// Ujian Kenaikan Level: test conditions — no hints, no explanations,
// no re-queue, NO timer (specs §4.3).
export default function Ujian() {
  const params = useLocalSearchParams<{ operation: Operation; level: string }>();
  const router = useRouter();
  const theme = useTheme();
  const lab = params.operation as Operation;
  const level = Number(params.level);
  const colors = LabColors[lab];

  const passLevel = useProgress((s) => s.passLevel);
  const touchStreak = useProgress((s) => s.touchStreak);
  const addDiamonds = useProgress((s) => s.addDiamonds);
  // Read after passLevel() so the verdict shows the rank actually earned.
  const rank = useProgress((s) => s.labs[lab].rank);

  const [questions] = useState(() => buildExam(lab, level));
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<ExamAnswer[]>([]);
  const [input, setInput] = useState('');
  const [finished, setFinished] = useState(false);
  // Guards the terminal award (passLevel/streak/diamonds) against a double-tap
  // firing submit twice on the last question before the re-render disables it.
  const finalized = useRef(false);

  const question = questions[index];

  function submit() {
    if (!input) return;
    Haptics.selectionAsync();
    const nextAnswers = [
      ...answers,
      { question, correct: Number(input) === question.answer },
    ];
    setAnswers(nextAnswers);
    setInput('');
    if (index + 1 < questions.length) {
      setIndex(index + 1);
    } else {
      if (finalized.current) return;
      finalized.current = true;
      const verdict = judgeExam(nextAnswers);
      if (verdict.passed) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        playSfx('levelup');
        passLevel(lab, level);
      }
      touchStreak();
      // Earn 1 diamond per correct answer (runs once — this branch is terminal).
      if (verdict.correctCount > 0) addDiamonds(verdict.correctCount);
      setFinished(true);
    }
  }

  // Stable numpad callbacks so the memoized Numpad doesn't re-render on every
  // keystroke. submit() closes over fresh state, so route it through a ref.
  const submitRef = useRef(submit);
  useLayoutEffect(() => {
    submitRef.current = submit;
  });
  const onSubmit = useCallback(() => submitRef.current(), []);
  const onDigit = useCallback((d: string) => setInput((cur) => (cur.length < 6 ? cur + d : cur)), []);
  const onBackspace = useCallback(() => setInput((cur) => cur.slice(0, -1)), []);

  if (finished) {
    const verdict = judgeExam(answers);
    const failedLevel = verdict.failedLevelId ? getSkill(verdict.failedLevelId) : undefined;
    return (
      <ThemedView style={styles.container}>
        <SafeAreaView style={[styles.safeArea, styles.verdictWrap]}>
          <Animated.View
            entering={(verdict.passed ? ZoomIn : FadeInDown).duration(Motion.base)}
            style={[styles.verdictCard, { backgroundColor: theme.backgroundElement }]}>
            {verdict.passed && (
              <Animated.View
                entering={ZoomIn.delay(Motion.base).duration(Motion.base)}
                style={[styles.awardBadge, { backgroundColor: colors.main }]}>
                <Award color="#fff" size={40} strokeWidth={2.2} />
              </Animated.View>
            )}
            <ThemedText type="subtitle" style={styles.verdictTitle}>
              {verdict.passed ? strings.lulus : strings.hampir}
            </ThemedText>
            <CountUp
              value={verdict.correctCount}
              from={0}
              themeColor="textSecondary"
              format={(n) => strings.examScore(n, answers.length)}
            />

            {verdict.passed ? (
              <>
                <Animated.View entering={FadeInUp.delay(Motion.slow).duration(Motion.base)} style={styles.rankBlock}>
                  <ThemedText type="smallBold" style={{ color: colors.main }}>
                    {strings.naikTingkat(level + 1)}
                  </ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {strings.rankBaru(rank)}
                  </ThemedText>
                </Animated.View>
                <PressableScale
                  onPress={() => router.back()}
                  style={[styles.button, { backgroundColor: colors.main }]}>
                  <ThemedText type="smallBold" style={{ color: '#fff' }}>
                    {strings.lanjut}
                  </ThemedText>
                </PressableScale>
              </>
            ) : (
              <>
                {failedLevel && (
                  <ThemedText type="smallBold">
                    {strings.perluDikuatkan(failedLevel.labelId)}
                  </ThemedText>
                )}
                <PressableScale
                  onPress={() =>
                    failedLevel
                      ? router.replace(`/practice/${lab}/${failedLevel.id}`)
                      : router.back()
                  }
                  style={[styles.button, { backgroundColor: colors.main }]}>
                  <ThemedText type="smallBold" style={{ color: '#fff' }}>
                    {strings.latihanLagi}
                  </ThemedText>
                </PressableScale>
                <PressableScale
                  onPress={() => router.back()}
                  style={[styles.button, { backgroundColor: theme.backgroundSelected }]}>
                  <ThemedText type="smallBold">{strings.kembali}</ThemedText>
                </PressableScale>
              </>
            )}
          </Animated.View>
        </SafeAreaView>
        {verdict.passed && <Confetti seed={level * 31 + verdict.correctCount} />}
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.header}>
          <Pressable onPress={() => router.back()} hitSlop={12}>
            <X color={theme.textSecondary} size={26} />
          </Pressable>
          <View style={styles.headerCenter}>
            <ThemedText type="small" themeColor="textSecondary">
              {strings.ujian} · {strings.level(level)}
            </ThemedText>
            <ThemedText type="smallBold">
              {strings.soalOf(index + 1, questions.length)}
            </ThemedText>
          </View>
          <View style={styles.headerSpacer} />
        </View>
        <MasteryMeter value={(index / questions.length) * 100} color={colors.main} height={6} />

        <View style={styles.questionArea}>
          <ThemedText type="small" themeColor="textSecondary" style={styles.rules}>
            {strings.ujianRules}
          </ThemedText>
          <Animated.View key={index} entering={FadeInRight.duration(Motion.base)}>
            <AnswerLine prompt={question.prompt} input={input} />
          </Animated.View>
        </View>

        <View style={styles.numpadWrap}>
          <Numpad
            onDigit={onDigit}
            onBackspace={onBackspace}
            onSubmit={onSubmit}
            submitDisabled={!input}
            accentColor={colors.main}
          />
        </View>
      </SafeAreaView>
    </ThemedView>
  );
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
  rules: {
    textAlign: 'center',
  },
  numpadWrap: {
    paddingTop: Spacing.two,
  },
  verdictWrap: {
    justifyContent: 'center',
  },
  verdictCard: {
    borderRadius: Spacing.four,
    padding: Spacing.four,
    gap: Spacing.three,
  },
  verdictTitle: {
    fontSize: 30,
    lineHeight: 36,
  },
  button: {
    borderRadius: 999,
    paddingVertical: Spacing.two + 2,
    alignItems: 'center',
  },
  awardBadge: {
    alignSelf: 'center',
    width: 80,
    height: 80,
    borderRadius: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rankBlock: {
    gap: Spacing.one,
  },
});
