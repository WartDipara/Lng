import React from 'react';
import { Linking, Pressable, Text, View, useWindowDimensions } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTheme } from '../theme';
import { Chip, Disclosure, HighlightText, useUI } from './UI';
import { MeaningPicker } from './MeaningPicker';
import { exampleTerms } from '../spelling.ts';
import { pronunciationAvailable, usePronunciation } from '../pronounce';
import { phonetic } from '../phonetics.ts';
import type { Sense, Word } from '../../src/types.ts';
import type { MeaningOption } from '../meaning-options.ts';

export function wordPalette(dark: boolean) {
  return dark ? {
    ink: '#F1FBFF', secondary: '#C0DEEE', card: 'rgba(234,248,255,0.11)', accent: '#93EEDE',
    pressed: 'rgba(230,249,255,0.23)', sound: 'rgba(233,250,255,0.15)', line: 'rgba(226,250,255,0.18)',
  } : {
    ink: '#0B2B40', secondary: '#284F65', card: 'rgba(255,255,255,0.75)', accent: '#075448',
    pressed: 'rgba(255,255,255,0.98)', sound: 'rgba(245,253,255,0.46)', line: 'rgba(18,69,85,0.15)',
  };
}
export function WordHeading({ word, sense, notify }: { word: Word; sense: Sense; notify: (message: string) => void }) {
  const { isDark } = useTheme();
  const p = wordPalette(isDark);
  const { width, fontScale } = useWindowDimensions();
  const compact = width / fontScale < 350;
  const { playing, say } = usePronunciation(word.headword, sense.partOfSpeech, notify);
  const ipa = phonetic(word.headword, sense.partOfSpeech);
  const size = word.headword.length > 18 ? 31 : word.headword.length > 11 ? 36 : compact ? 41 : 48;
  return <View style={{ gap: 4 }}>
    <Text accessibilityRole="header" adjustsFontSizeToFit numberOfLines={word.headword.length > 14 ? 2 : 1}
      style={{ color: p.ink, fontWeight: '700', fontSize: size, letterSpacing: -1.15, lineHeight: size + 11 }}>{word.headword}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 11, minHeight: 42 }}>
      {pronunciationAvailable && <Pressable accessibilityRole="button" accessibilityLabel={playing ? 'Stop pronunciation' : 'Listen to pronunciation'}
        onPress={say} style={({ pressed }) => ({ minHeight: 48, minWidth: 48, justifyContent: 'center', opacity: pressed ? 0.62 : 1 })}>
        <View style={{ borderRadius: 18, backgroundColor: p.sound, alignItems: 'center', justifyContent: 'center', minHeight: 34, paddingHorizontal: 13 }}>
          <Ionicons name={playing ? 'stop' : 'volume-high-outline'} color={p.ink} size={20} />
        </View>
      </Pressable>}
      <Text style={{ fontSize: 17, lineHeight: 25, color: p.secondary, flexShrink: 1 }}>{ipa ?? sense.partOfSpeech}</Text>
      {word.tags.includes('REGISTER:strong-language') && <Text style={{ color: p.ink, fontSize: 14 }}>Strong language</Text>}
    </View>
  </View>;
}

export function MeaningCards({ options, select, busy }: {
  options: readonly MeaningOption[]; select: (item: MeaningOption) => void; busy: boolean;
}) {
  const { isDark } = useTheme();
  const p = wordPalette(isDark);
  const { height, width, fontScale } = useWindowDimensions();
  const compact = height / fontScale < 740 || width < 350;
  return <View style={{ gap: compact ? 8 : 11 }}>
    {options.map(option => <Pressable key={option.id} accessibilityRole="button"
      accessibilityLabel={option.partOfSpeech + '. ' + option.text} accessibilityState={{ disabled: busy }}
      disabled={busy} onPress={() => select(option)}
      style={({ pressed }) => ({
        paddingVertical: compact ? 10 : 13, paddingHorizontal: compact ? 15 : 18,
        gap: 3, justifyContent: 'center', borderRadius: 13, minHeight: compact ? 65 : 76,
        opacity: busy ? 0.8 : 1, transform: [{ scale: pressed ? 0.987 : 1 }],
        backgroundColor: pressed ? p.pressed : p.card,
      })}>
      <Text style={{ fontSize: 13, lineHeight: 17, fontStyle: 'italic', color: p.secondary }}>{option.partOfSpeech}</Text>
      <Text style={{ fontSize: compact ? 16 : 17, lineHeight: compact ? 22 : 24, color: p.ink }}>{option.text}</Text>
    </Pressable>)}
  </View>;
}

export function WordExplanation({ word, sense, senses, choose, notify }: {
  word: Word; sense: Sense; senses: Sense[]; choose?: (s: Sense) => void; notify: (message: string) => void;
}) {
  const { isDark, colors: c } = useTheme();
  const p = wordPalette(isDark);
  const ui = useUI();
  const terms = exampleTerms(word, sense);
  return <View style={{ gap: 14, paddingHorizontal: 18, paddingVertical: 18, backgroundColor: p.card, borderRadius: 17 }}>
    <View style={{ gap: 5 }}>
      {choose && senses.length > 1 ? <MeaningPicker active={sense} senses={senses} onSelect={choose} /> :
        <Text style={{ fontSize: 15, fontStyle: 'italic', color: p.secondary }}>{sense.partOfSpeech}</Text>}
      <Text style={{ color: p.ink, fontWeight: '600', fontSize: 20, lineHeight: 29 }}>
        {sense.simpleDefinition ?? sense.definition ?? 'No definition available.'}
      </Text>
    </View>
    {!!sense.examples.length && <View style={{ paddingTop: 14, borderTopWidth: 1, borderTopColor: p.line }}>
      <HighlightText text={sense.examples[0]} terms={terms} style={{ color: p.ink, fontSize: 18, lineHeight: 28 }} />
    </View>}
    <View>
      {sense.examples.length > 1 && <Disclosure title="More examples">{sense.examples.slice(1).map((example, i) =>
        <HighlightText key={i} text={example} terms={terms} style={ui.body} />)}</Disclosure>}
      {!!sense.synonyms.length && <Disclosure title="Similar words">
        <Text style={[ui.body, { color: c.teal }]}>{sense.synonyms.join(', ')}</Text>
        {!!sense.synonymNote && <Text style={ui.body}>{sense.synonymNote}</Text>}
      </Disclosure>}
      {!!sense.collocations.length && <Disclosure title="Often used with">
        <View style={ui.row}>{sense.collocations.map(t => <Chip key={t} label={t} />)}</View>
      </Disclosure>}
      {sense.sourceIds.some(source => source.startsWith('wiktionary:')) ? <Disclosure title="Dictionary source">
        <Text style={ui.small}>Wiktionary contributors · CC BY-SA 4.0. Extracted by Kaikki and filtered for this library.</Text>
        <Pressable accessibilityRole="link" style={{ minHeight: 48, justifyContent: 'center' }} onPress={() => {
          const language = sense.sourceIds.includes('wiktionary:simple') ? 'simple' : 'en';
          void Linking.openURL('https://' + language + '.wiktionary.org/wiki/' + encodeURIComponent(word.headword))
            .catch(() => notify('Could not open the source page. Your offline library is still available.'));
        }}><Text style={{ ...ui.small, color: c.teal, textDecorationLine: 'underline' }}>Original dictionary page (online)</Text></Pressable>
      </Disclosure> : sense.status !== 'ready' && <Text style={ui.small}>
        {sense.sourceIds.some(source => source.startsWith('publisher:')) ? 'NGSL Project'
          : sense.sourceIds.includes('oewn:2025') ? 'Open English WordNet' : 'Reference entry'}
      </Text>}
    </View>
  </View>;
}
