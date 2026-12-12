import React, { useRef, useState } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { Sense, Target, Word } from '../../src/types.ts';
import { checkSpelling } from '../../src/notebook.ts';
import type { ScreenProps } from '../routes';
import { id } from '../engine';
import { phonetic } from '../phonetics.ts';
import { pronunciationAvailable, stopListening, usePronunciation } from '../pronounce';
import { spellingClue, spellingDiff, starredNote, toggleStar } from '../spelling.ts';
import { useTheme } from '../theme';
import { PhraseBuilder } from '../components/PhraseBuilder';
import { multiword } from '../lessons';
import { phraseExample } from '../phrase-builder';
import { wordPalette } from '../components/WordCard';
import { SpellAction, SpellingOptions, SpellingProgress } from '../components/SpellingControls';

type Props = Pick<ScreenProps, 'engine' | 'refresh' | 'notify'> & {
  word: Word; sense: Sense; target: Target; assisted: boolean; assemble?: boolean;
  back: () => void; progress?: { current: number; total: number };
  nextTitle: string; onNext?: () => void; showDetails: () => void; addNote: () => void;
  onGrade?: (answer: string, revealed: boolean, assisted: boolean) => Promise<void>;
};

type Result = { type: 'correct' | 'incorrect' | 'revealed'; answer: string };

export function SpellingScreen({ word, sense, engine, target, assisted, assemble, refresh, notify, back,
  progress, onNext, nextTitle, showDetails, addNote, onGrade }: Props) {
  const { isDark } = useTheme();
  const p = wordPalette(isDark);
  const { width, fontScale } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const [height, setHeight] = useState(500);
  const compact = height / fontScale < 405 || width / fontScale < 340;
  const phrase = multiword(word.headword);
  const [building, setBuilding] = useState(phrase && !!assemble);
  const [typed, setTyped] = useState('');
  const [hint, setHint] = useState(false);
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const helped = useRef(assisted || building);
  const gradedAt = useRef(0);
  const field = useRef<React.ComponentRef<typeof TextInput>>(null);
  const { playing, say } = usePronunciation(word.headword, sense.partOfSpeech, notify);
  const ipa = phonetic(word.headword, sense.partOfSpeech);
  const clue = spellingClue(word, sense);
  const example = phrase && !building ? phraseExample(word, sense) : undefined;
  const incomplete = building ? !typed || typed.split(' ').length !== word.headword.trim().split(/\s+/u).length : !typed.trim();
  const star = starredNote(engine.user.notes, target);

  async function save(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try { await action(); refresh(); }
    catch (e) { notify((e as Error).message); }
    finally { locked.current = false; setBusy(false); }
  }

  function bookmark() {
    void save(async () => {
      const note = toggleStar(star, target, word, sense, id('star'), new Date().toISOString());
      if (note) await engine.note(note);
      else if (star) await engine.deleteNote(star.id);
    });
  }

  function check(revealed = false) {
    const answer = typed.trim();
    if (result || (!revealed && incomplete)) return;
    void save(async () => {
      const correct = checkSpelling(answer, [word.headword, ...word.variants]);
      if (onGrade) await onGrade(answer, revealed, helped.current);
      else await engine.wordTest({ id: id('attempt'), target, text: answer, assisted: helped.current,
        ...(building && { method: 'tiles' as const }), revealed, createdAt: new Date().toISOString() });
      gradedAt.current = Date.now();
      setResult({ type: revealed ? 'revealed' : correct ? 'correct' : 'incorrect', answer });
      setTyped('');
    });
  }

  function retry(value = '') {
    if (locked.current) return;
    helped.current = true;
    setResult(undefined);
    setHint(false);
    setTyped(value);
    field.current?.focus();
  }

  function advance() {
    if (!result || busy) return;
    stopListening();
    Keyboard.dismiss();
    if (onNext) onNext();
    else showDetails();
  }

  function requestHint() {
    helped.current = true;
    setHint(true);
    if (!ipa && pronunciationAvailable) void say();
  }

  const soundLabel = playing ? 'Stop pronunciation' : 'Listen to pronunciation';
  const next = onNext ? nextTitle : 'Word details';
  const fontSize = Math.max(21, Math.min(compact ? 34 : 42, (width - 44) / (Math.max(1, typed.length) * 0.62 * fontScale)));
  return <View style={{ flex: 1 }} onLayout={e => setHeight(e.nativeEvent.layout.height)}>
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { top: -top, bottom: -bottom,
      backgroundColor: isDark ? '#23334C' : '#B1CCE8',
      backgroundImage: isDark
        ? 'linear-gradient(175deg, #163955 0%, #23344C 51%, #423646 100%)'
        : 'linear-gradient(172deg, #9ABFE4 0%, #C0D1E6 48%, #EFD3CE 100%)' }]} />
    <View style={{ width: '100%', alignSelf: 'center', maxWidth: 620, flex: 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 5, paddingTop: compact ? 1 : 8 }}>
        <SpellAction icon="chevron-back" label="Go back" onPress={back} disabled={busy} />
        {onGrade && progress ? <Text style={{ flex: 1, fontSize: 16, fontWeight: '600', color: p.ink }}>
          Step {progress.current} of {progress.total}
        </Text> : progress ? <SpellingProgress {...progress} answered={!!result} /> :
          <Text style={{ flex: 1, fontSize: 17, fontWeight: '600', color: p.ink }}>{building ? 'Phrase builder' : 'Spelling'}</Text>}
        <SpellAction icon={star ? 'star' : 'star-outline'} label={star ? 'Unstar word' : 'Star word'}
          selected={!!star} onPress={bookmark} disabled={busy} />
        <SpellingOptions {...{ addNote, busy }} showDetails={() => { helped.current = true; showDetails(); }} answered={!!result} />
      </View>
      <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="always"
        contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingHorizontal: 22, paddingVertical: 8 }}>
        <View style={{ paddingBottom: compact ? 10 : 33 }}>
          {/* Keep the same focused native input when showing a correction. The next
              keystroke can start a retry without closing and reopening the IME. */}
          {!building && <TextInput ref={field} autoFocus accessibilityLabel="Your spelling" autoComplete="off"
            value={typed} maxLength={180} autoCapitalize="none" autoCorrect={false} spellCheck={false}
            importantForAutofill="no" underlineColorAndroid="transparent" selectionColor={p.accent}
            returnKeyType="done" submitBehavior="submit"
            onChangeText={value => {
              if (locked.current) return;
              if (!result) setTyped(value);
              else if (value.length) retry(value);
            }}
            onSubmitEditing={() => { if (!result) check(); else if (Date.now() - gradedAt.current > 400) advance(); }}
            style={[{ textAlign: 'center', fontSize, fontWeight: '600', color: p.ink,
              minHeight: compact ? 52 : 66, paddingVertical: 2, paddingHorizontal: 0 },
              result && { position: 'absolute', width: 1, height: 1, minHeight: 1, opacity: 0 }]} />}
          {result ? <>
            <Correction {...{ word, result, compact, building }} />
            {!!onGrade && helped.current && result.type === 'correct' &&
              <Text style={{ marginTop: 8, fontSize: 15, color: p.secondary, textAlign: 'center' }}>Saved as assisted practice.</Text>}
          </> :
            building ? <PhraseBuilder word={word} sense={sense} disabled={busy} onChange={setTyped} /> :
            <Pressable onPress={() => field.current?.focus()} accessible={false}
              style={{ alignItems: 'center', minHeight: 60, paddingHorizontal: compact ? 0 : 7, gap: 13 }}>
              <View style={{ height: 2, width: typed ? 0 : 44, borderRadius: 1, backgroundColor: p.line }} />
              <Text style={{ color: p.ink, fontSize: compact ? 18 : 20, lineHeight: compact ? 25 : 29, textAlign: 'center' }}>
                <Text style={{ fontSize: compact ? 16 : 18, fontStyle: 'italic', color: p.secondary }}>{clue.pos}  </Text>
                {clue.text}
              </Text>
              {example && <Text style={{ color: p.secondary, fontSize: 16, lineHeight: 23, textAlign: 'center' }}>{example}</Text>}
            </Pressable>}
          {building && <Pressable accessibilityRole="button" accessibilityLabel="Type the phrase" disabled={busy}
            onPress={() => { setBuilding(false); retry(); }} style={{ paddingHorizontal: 14, minHeight: 50, marginTop: 13,
              flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
            <Ionicons name="pencil-outline" size={18} color={p.ink} />
            <Text style={{ color: p.ink, fontSize: 16, fontWeight: '500' }}>Type the phrase</Text>
          </Pressable>}
        </View>
      </ScrollView>
      <View style={{ alignItems: 'center', justifyContent: 'space-between', flexDirection: 'row',
        paddingHorizontal: compact ? 16 : 22, paddingTop: 6, paddingBottom: compact ? 12 : Math.min(42, height * 0.075) }}>
        {result ? <SpellAction round icon="refresh" label="Try spelling again" onPress={() => retry()} /> :
          <SpellAction round icon="close" label="Show answer" onPress={() => check(true)} disabled={busy} />}
        {hint || result ?
          <Pressable accessibilityRole={pronunciationAvailable ? 'button' : 'text'}
            accessibilityLabel={pronunciationAvailable ? soundLabel : undefined} accessibilityHint={ipa}
            onPress={pronunciationAvailable ? say : undefined}
            style={({ pressed }) => ({ flexShrink: 1, minHeight: 48, borderRadius: 28,
              flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginHorizontal: 9,
              backgroundColor: pressed ? p.pressed : p.sound, paddingVertical: 7, paddingHorizontal: compact ? 12 : 17 })}>
            {pronunciationAvailable && <Ionicons name={playing ? 'stop' : 'volume-high-outline'} color={p.ink} size={19} />}
            <Text style={{ color: p.ink, fontSize: compact ? 16 : 18, flexShrink: 1, textAlign: 'center' }}>
              {ipa ?? (pronunciationAvailable ? 'Listen' : word.headword.charAt(0) + '…')}
            </Text>
          </Pressable> :
          <SpellAction round icon="bulb-outline" label="Show hint" onPress={requestHint} disabled={busy} />}
        {result ? <SpellAction round icon={onNext && progress && progress.current === progress.total ? 'checkmark' : 'arrow-forward'}
          label={next} onPress={advance} /> :
          <SpellAction round icon="checkmark" label={building ? 'Check phrase' : 'Check spelling'} onPress={() => check()} disabled={busy || incomplete} />}
      </View>
    </View>
  </View>;
}

function Correction({ word, result, compact, building }: { word: Word; result: Result; compact: boolean; building: boolean }) {
  const { isDark } = useTheme();
  const p = wordPalette(isDark);
  const wrong = result.type === 'incorrect';
  const heading = wrong ? 'Keep practising' : result.type === 'correct' ? (building ? 'Correct phrase' : 'Correct spelling') : 'Answer shown';
  const answer = result.type === 'correct' ? result.answer : word.headword;
  return <View accessibilityLiveRegion="polite" style={{ alignItems: 'center', gap: compact ? 7 : 11 }}>
    {wrong && <Text accessibilityLabel={'Your answer: ' + result.answer} numberOfLines={2} adjustsFontSizeToFit
      style={{ textAlign: 'center', color: isDark ? '#FFA8AD' : '#B72840', fontSize: compact ? 32 : 39, fontWeight: '600' }}>
      {result.answer}
    </Text>}
    <Text accessibilityLabel={'Correct spelling: ' + answer} numberOfLines={2} adjustsFontSizeToFit
      style={{ textAlign: 'center', fontSize: compact ? 38 : 46, fontWeight: '700', color: isDark ? '#87E9CF' : '#076D5C' }}>
      {wrong ? spellingDiff(result.answer, answer).map(({ letter, missed }, index) =>
        <Text key={index} style={missed && result.answer.length > 1 ? { textDecorationLine: 'underline' } : undefined}>{letter}</Text>) : answer}
    </Text>
    <Text style={{ color: p.secondary, fontSize: 15, textAlign: 'center' }}>{heading}</Text>
  </View>;
}
