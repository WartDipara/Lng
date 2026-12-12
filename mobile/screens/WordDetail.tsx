import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Pressable, ScrollView, Text, View, useWindowDimensions, type ViewStyle } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Button, Reveal, useUI } from '../components/UI';
import { MeaningCards, WordExplanation, WordHeading, wordPalette } from '../components/WordCard';
import { useTheme } from '../theme';
import type { ScreenProps, Route } from '../routes';
import type { Word, Sense, Target } from '../../src/types.ts';
import { multiword } from '../lessons';
import { SpellingScreen } from './SpellingScreen';
import { id } from '../engine';
import { meaningOptions, type MeaningCandidate, type MeaningOption } from '../meaning-options.ts';
import { stopListening } from '../pronounce';

export function wordBackground(dark: boolean): ViewStyle {
  return {
    backgroundColor: dark ? '#123548' : '#ACDEEC',
    backgroundImage: dark
      ? 'linear-gradient(164deg, #1E4268 0%, #17384D 47%, #0C3038 100%)'
      : 'linear-gradient(165deg, #79BFF6 0%, #B5E4F1 48%, #8FDCD5 100%)',
  };
}

type WordProps = ScreenProps & {
  route: Extract<Route, { name: 'word' }>;
  back: () => void;
  progress?: { current: number; total: number };
  onNext?: () => void;
};
type Phase = 'meaning' | 'details' | 'spelling';
type Selection = MeaningOption | 'revealed';

function WordToolbar({ back, progress, addNote, busy }: Pick<WordProps, 'back' | 'progress'> & {
  addNote?: () => void; busy: boolean;
}) {
  const { isDark, setMode } = useTheme();
  const p = wordPalette(isDark);
  const iconStyle: ViewStyle = { minWidth: 48, minHeight: 48, justifyContent: 'center', alignItems: 'center' };
  return <View style={{ width: '100%', maxWidth: 620, alignSelf: 'center', paddingHorizontal: 7,
    minHeight: 54, flexDirection: 'row', alignItems: 'center' }}>
    <Pressable accessibilityRole="button" accessibilityLabel="Go back" accessibilityHint={progress ? 'End session' : undefined}
      onPress={back} disabled={busy} style={({ pressed }) => [iconStyle, { opacity: pressed ? 0.5 : 1 }]}>
      <Ionicons name="chevron-back" size={25} color={p.ink} />
    </Pressable>
    <View style={{ flex: 1 }}>
      {progress && <Text accessibilityLabel={'Word ' + progress.current + ' of ' + progress.total}
        style={{ fontWeight: '600', fontSize: 16, color: p.ink, fontVariant: ['tabular-nums'] }}>
        {progress.current} <Text style={{ color: p.secondary, fontWeight: '400' }}>/ {progress.total}</Text>
      </Text>}
    </View>
    {addNote && <Pressable accessibilityRole="button" accessibilityLabel="Add a note" disabled={busy}
      onPress={addNote} style={({ pressed }) => [iconStyle, { opacity: pressed ? 0.55 : 1 }]}>
      <Ionicons name="create-outline" color={p.ink} size={23} />
    </Pressable>}
    <Pressable accessibilityRole="button" accessibilityLabel={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      onPress={() => setMode(isDark ? 'light' : 'dark')} style={({ pressed }) => [iconStyle, { opacity: pressed ? 0.55 : 1 }]}>
      <Ionicons name={isDark ? 'sunny-outline' : 'moon-outline'} color={p.ink} size={21} />
    </Pressable>
  </View>;
}

export function WordDetail(props: WordProps) {
  const { engine, route, back, progress, navigate } = props;
  const ui = useUI();
  const [word, setWord] = useState<Word | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const lookup = route.senseId
      ? engine.sense(route.senseId, route.revision).then(found => found?.word)
      : engine.word(route.id, route.revision);
    lookup.then(value => {
      if (!active) return;
      if (value) setWord(value);
      else setError('This word is unavailable. Import the original content pack.');
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [engine, route.id, route.revision, route.senseId]);

  const senses = useMemo(() => [...word?.senses ?? []].sort((a, b) =>
    Number(b.status === 'ready') - Number(a.status === 'ready')), [word]);
  const sense = route.senseId ? senses.find(s => s.id === route.senseId) : senses[0];
  if (word && sense) return <StudyWord {...props} word={word} initial={sense} senses={senses} />;
  return <>
    <WordToolbar back={back} progress={progress} busy={false} />
    <View style={ui.page}>
      <Text style={ui.h2}>{error || (word ? word.headword : 'Opening word…')}</Text>
      {word && <>
        <Text style={ui.body}>This entry has no available meaning.</Text>
        <Button title="Write a note" onPress={() => navigate({ name: 'note' })} />
      </>}
    </View>
  </>;
}

function StudyWord({ engine, word, initial, senses, route, back, progress, refresh, notify, navigate, onNext }: WordProps & {
  word: Word; initial: Sense; senses: Sense[];
}) {
  const { isDark, colors: c } = useTheme();
  const p = wordPalette(isDark);
  const ui = useUI();
  const { width, height, fontScale } = useWindowDimensions();
  const compact = width / fontScale < 350 || height / fontScale < 710;
  const [sense, setSense] = useState(initial);
  const [assemble, setAssemble] = useState(!!route.assemble);
  const [phase, setPhase] = useState<Phase>(() => route.assemble ? 'spelling' : route.introduce ? 'meaning' : route.study ? 'spelling' : 'details');
  const [choice, setChoice] = useState<Selection>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const seen = useRef(!route.study || !!route.introduce);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const [options] = useState<MeaningOption[]>(() => {
    if (!route.introduce || route.assemble) return [];
    const pool: MeaningCandidate[] = require('../assets/meaning-pool.json');
    return meaningOptions(word, initial, pool, id('choices'));
  });
  const target: Target = { kind: 'sense', id: sense.id, revision: word.revision };
  const isQuestion = phase === 'meaning';
  const isSpelling = phase === 'spelling';
  const correct = choice && choice !== 'revealed' && choice.correct;
  function changePhase(next: Phase) {
    Keyboard.dismiss();
    stopListening();
    scroll.current?.scrollTo({ y: 0, animated: false });
    setPhase(next);
  }
  function practise(build = false) {
    setAssemble(build);
    seen.current = true;
    changePhase('spelling');
  }
  function changeSense(value: Sense) {
    setSense(value); setChoice(undefined);
    changePhase('details');
  }
  async function respond(option?: MeaningOption) {
    if (lock.current || !isQuestion || choice) return;
    lock.current = true; setBusy(true);
    try {
      // If we cannot build an unambiguous set, reveal the word for free.
      if (options.length) {
        await engine.meaningTest({ id: id('attempt'), target, choiceId: option?.id ?? null,
          choice: option?.text ?? null, createdAt: new Date().toISOString() });
        refresh();
      }
      setChoice(option ?? 'revealed'); changePhase('details');
    } catch (error) { notify((error as Error).message); }
    finally { lock.current = false; setBusy(false); }
  }
  const nextTitle = progress && progress.current === progress.total ? 'Finish session' : multiword(word.headword) ? 'Next phrase' : route.introduce ? 'Next word' : 'Next review';
  const addNote = () => { stopListening(); navigate({ name: 'note', target }); };
  const stageGap = compact ? 16 : 24;
  if (isSpelling) return <SpellingScreen {...{ engine, word, sense, target, back, progress, refresh, notify, onNext, nextTitle, addNote }}
    assisted={seen.current} assemble={assemble}
    showDetails={() => { setChoice(undefined); changePhase('details'); }} />;
  return <>
    <WordToolbar back={back} progress={progress} busy={busy} addNote={addNote} />
    <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      contentContainerStyle={{ flexGrow: 1, alignItems: 'center', paddingBottom: compact ? 10 : 20 }}>
      <View style={{ width: '100%', maxWidth: 620, flexGrow: 1, paddingHorizontal: compact ? 14 : 19 }}>
        <View style={{ paddingTop: compact ? 12 : Math.min(50, height * 0.047), paddingHorizontal: 7, gap: 13 }}>
          <WordHeading word={word} sense={sense} notify={notify} />
          {isQuestion && <Text style={{ color: p.secondary, fontSize: 16, lineHeight: 23 }}>
            {options.length ? 'Choose the meaning.' : 'Can you recall the meaning?'}
          </Text>}
        </View>
        {isQuestion ? <>
          <View style={{ flexGrow: 1, minHeight: stageGap }} />
          <MeaningCards options={options} select={option => respond(option)} busy={busy} />
          <TextAction title="Show answer" disabled={busy} onPress={() => respond()} />
        </> : <>
          <View style={{ flexGrow: 1, minHeight: stageGap }} />
          <Reveal visible key={phase}>
              {choice && !!options.length && <View accessibilityLiveRegion="polite" style={{ gap: 6, paddingHorizontal: 5 }}>
                <View style={[ui.row, { gap: 7 }]}>
                  <Ionicons name={correct ? 'checkmark-circle' : choice === 'revealed' ? 'eye-outline' : 'close-circle'}
                    size={22} color={correct ? p.accent : choice === 'revealed' ? p.ink : c.red} />
                  <Text style={{ fontWeight: '600', fontSize: 17, color: p.ink }}>
                    {correct ? 'Correct' : choice === 'revealed' ? 'Meaning revealed' : 'Not quite'}
                  </Text>
                </View>
                {choice !== 'revealed' && !correct &&
                  <Text style={{ color: p.secondary, fontSize: 15, lineHeight: 21 }}>You chose “{choice.text}”</Text>}
              </View>}
              <WordExplanation word={word} sense={sense} senses={senses} choose={route.study ? undefined : changeSense} notify={notify} />
          </Reveal>
          <View style={{ marginTop: stageGap, gap: 9 }}>
            {multiword(word.headword) && <Button title="Build phrase" onPress={() => practise(true)} />}
            <Button title="Practise spelling" secondary={multiword(word.headword)} onPress={() => practise()} />
          </View>
        </>}
      </View>
    </ScrollView>
  </>;
}

function TextAction({ title, disabled, onPress }: { title: string; disabled?: boolean; onPress: () => void }) {
  const p = wordPalette(useTheme().isDark);
  return <Pressable accessibilityRole="button" accessibilityLabel={title} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ minHeight: 56, paddingVertical: 12, alignItems: 'center', justifyContent: 'center', opacity: pressed || disabled ? 0.5 : 1 })}>
    <Text style={{ fontSize: 16, color: p.ink, fontWeight: '600' }}>{title}</Text>
  </Pressable>;
}
