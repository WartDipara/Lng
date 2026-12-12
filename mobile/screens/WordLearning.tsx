import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Pressable, ScrollView, Text, View } from 'react-native';
import type { ScreenProps, Route } from '../routes.ts';
import type { Word, Sense, Target } from '../../src/types.ts';
import {
  learningProgress, learningStages, meaningOf, type LearningProgress, type LearningStage,
} from '../../src/word-learning.ts';
import { checkSpelling } from '../../src/notebook.ts';
import { Button, useUI } from '../components/UI';
import { LearningWindow } from '../components/LearningWindow';
import { WordExplanation, WordHeading, wordPalette } from '../components/WordCard';
import { SpellAction } from '../components/SpellingControls';
import { SpellingScreen } from './SpellingScreen';
import { maskClue } from '../spelling.ts';
import { stopListening } from '../pronounce';
import { useTheme } from '../theme';
import { id } from '../engine.ts';

type Props = ScreenProps & {
  route: Extract<Route, { name: 'word' }>;
  back: () => void;
  onNext: (repeat?: boolean) => Promise<void>;
};
type Card = { word: Word; sense: Sense; choices: string[]; stage: LearningStage; target: Target };

export function WordLearning({ engine, route, refresh, notify, navigate, back, onNext }: Props) {
  const ui = useUI();
  const { isDark, setMode } = useTheme();
  const palette = wordPalette(isDark);
  const [content, setContent] = useState<Card>();
  const [feedback, setFeedback] = useState<{ correct: boolean; next: LearningProgress; revealed: boolean }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const saving = useRef(false);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);

  useEffect(() => {
    let active = true;
    setError('');
    (async () => {
      const word = await engine.word(route.id, route.revision);
      const sense = route.senseId ? word?.senses.find(s => s.id === route.senseId) : word?.senses[0];
      if (!word || !sense || !meaningOf(sense)) throw new Error('This word needs an English meaning before it can be studied.');
      const target: Target = { kind: 'sense', id: sense.id, revision: word.revision };
      const progress = learningProgress(engine.user, target);
      const stage = progress === 'complete' ? 'recognize' : progress ?? 'choice';
      // An older saved recall or spelling step can stand on its own even if
      // some of the original choices are no longer in the current library.
      const choices = stage === 'choice' ? await engine.learningChoices(word, sense.id) : [];
      if (active) setContent({ word, sense, choices, stage, target });
    })().catch(error => { if (active) setError((error as Error).message); });
    return () => { active = false; };
  }, [engine, route.id, route.revision, route.senseId, retry]);

  if (!content) return <View style={ui.page}>
    <View style={{ alignSelf: 'flex-start' }}><SpellAction icon="chevron-back" label="Go back" onPress={back} /></View>
    <Text style={ui.body}>{error || 'Preparing your learning card…'}</Text>
    {!!error && <Button title="Try again" onPress={() => setRetry(value => value + 1)} />}
  </View>;

  const { word, sense, choices, stage, target } = content;
  const addNote = () => { Keyboard.dismiss(); stopListening(); navigate({ name: 'note', target }); };
  const step = learningStages.indexOf(stage) + 1;
  const selfReport = stage === 'recognize' || stage === 'recall';

  async function answer(response: string | boolean, revealed = false, correction = false) {
    if (saving.current || (feedback && !correction)) return;
    saving.current = true;
    setBusy(true);
    try {
      await engine.learningStep({ id: id('learning'), target, stage, response, revealed, correction,
        createdAt: new Date().toISOString() });
      const next = learningProgress(engine.user, target)!;
      setFeedback({ correct: next !== 'choice', next, revealed });
      scroll.current?.scrollTo({ y: 0, animated: false });
      refresh();
    } catch (error) {
      notify((error as Error).message);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  if (stage === 'spell') return <SpellingScreen {...{ word, sense, target, engine, back, notify, refresh, addNote }}
    assisted={false} progress={{ current: step, total: learningStages.length }}
    nextTitle="Next" onNext={() => void onNext(learningProgress(engine.user, target) !== 'complete')}
    showDetails={() => {
      Keyboard.dismiss();
      stopListening();
      navigate({ name: 'word', id: word.id, revision: word.revision, senseId: sense.id });
    }}
    onGrade={async (text, revealed, assisted) => {
      const createdAt = new Date().toISOString();
      // An immediate correction is still practice. Only a fresh, unassisted
      // answer can complete the saved fourth step.
      if (learningProgress(engine.user, target) !== 'spell' ||
          (assisted && !revealed && checkSpelling(text, [word.headword, ...word.variants]))) {
        await engine.wordTest({ id: id('attempt'), target, text, revealed, assisted: true, createdAt });
      } else {
        await engine.learningStep({ id: id('learning'), target, stage, response: text, revealed, createdAt });
      }
    }} />;

  return <>
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 7, minHeight: 54 }}>
      <SpellAction icon="chevron-back" label="Go back" onPress={back} disabled={busy} />
      <Text style={{ flex: 1, fontSize: 16, fontWeight: '600', color: palette.ink }}>Step {step} of {learningStages.length}</Text>
      <SpellAction icon="create-outline" label="Add a note" onPress={addNote} disabled={busy} />
      <SpellAction icon={isDark ? 'sunny-outline' : 'moon-outline'}
        label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
        onPress={() => setMode(isDark ? 'light' : 'dark')} />
    </View>
    <LearningWindow token={route.id + ':' + stage + ':' + (feedback?.next ?? 'answer')}
      feedback={feedback && (feedback.correct ? 'Correct' : feedback.revealed ? 'Answer revealed' : 'Try again this round')}
      correct={feedback?.revealed ? undefined : feedback?.correct}
      onAdvance={async () => {
        if (saving.current || !feedback) return;
        stopListening();
        await onNext(true);
      }}>
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled"
        contentContainerStyle={[ui.page, { flexGrow: 1, gap: 18 }]}>
        {stage === 'recall' && !feedback ?
          <View style={{ gap: 10, flex: 1, justifyContent: 'center', alignItems: 'center' }}>
            <Text style={{ color: palette.secondary, fontSize: 16 }}>Which expression means this?</Text>
            <Text style={{ color: palette.ink, fontWeight: '600', fontSize: 22, lineHeight: 31, textAlign: 'center' }}>
              {maskClue(meaningOf(sense), word, sense)}
            </Text>
          </View> : <WordHeading word={word} sense={sense} notify={notify} />}
        {feedback ? <>
          <WordExplanation word={word} sense={sense} senses={word.senses} notify={notify} />
          {feedback.correct && selfReport && <Button title="I recalled it differently" secondary
            disabled={busy} onPress={() => void answer(false, false, true)} />}
        </> : stage === 'choice' ? <>
          <Text style={{ color: palette.secondary, fontSize: 16 }}>Choose the meaning.</Text>
          <View style={{ flexGrow: 1, minHeight: 8 }} />
          <View style={{ gap: 10 }}>
            {choices.map((option, index) => (
              <Pressable key={option} accessibilityRole="button"
                accessibilityLabel={String.fromCharCode(65 + index) + '. ' + option} disabled={busy}
                onPress={() => void answer(option)}
                style={({ pressed }) => ({ paddingVertical: 13, paddingHorizontal: 16, minHeight: 56,
                  borderRadius: 14, backgroundColor: pressed ? palette.pressed : palette.card,
                  flexDirection: 'row', alignItems: 'center', gap: 12, opacity: busy ? 0.55 : 1 })}>
                <Text style={{ color: palette.secondary, fontSize: 15 }}>{String.fromCharCode(65 + index)}</Text>
                <Text style={[ui.body, { color: palette.ink, flex: 1 }]}>{option}</Text>
              </Pressable>
            ))}
          </View>
          <Button title="Show me the answer" secondary disabled={busy} onPress={() => void answer(false, true)} />
        </> : <>
          {stage === 'recognize' && <Text style={{ color: palette.secondary, fontSize: 16 }}>Recall its meaning without choices.</Text>}
          <View style={{ flexGrow: 1 }} />
          <Button title={stage === 'recognize' ? 'I know the meaning' : 'I can recall the word'}
            busy={busy} onPress={() => void answer(true)} />
          <Button title="I don’t know yet" secondary disabled={busy} onPress={() => void answer(false)} />
        </>}
      </ScrollView>
    </LearningWindow>
  </>;
}
