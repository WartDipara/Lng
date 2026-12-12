import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { Word, Sense } from '../../src/types.ts';
import { useTheme } from '../theme';
import { wordPalette } from './WordCard';
import { phraseExample, tileBank } from '../phrase-builder';
import { spellingClue } from '../spelling';

export function PhraseBuilder({ word, sense, onChange, disabled }: {
  word: Word; sense: Sense; onChange: (text: string) => void; disabled: boolean;
}) {
  const { isDark } = useTheme();
  const p = wordPalette(isDark);
  const [tiles] = useState(() => tileBank(word.headword));
  const [order, setOrder] = useState<number[]>([]);
  const length = word.headword.trim().split(/\s+/u).length;
  const example = phraseExample(word, sense);
  function select(next: number[]) {
    setOrder(next);
    onChange(next.map(key => tiles[key]).join(' '));
  }
  return <View style={{ gap: 19 }}>
    <Text style={{ color: p.secondary, fontSize: 15, textAlign: 'center' }}>Build a {length}-word phrase</Text>
    <Text style={{ color: p.ink, fontSize: 22, lineHeight: 31, fontWeight: '600', textAlign: 'center' }}>
      {spellingClue(word, sense).text}
    </Text>
    {example && <Text style={{ color: p.secondary, fontSize: 17, lineHeight: 25, textAlign: 'center' }}>{example}</Text>}
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, flexWrap: 'wrap',
      minHeight: 75, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: p.line }}>
      {Array.from({ length }, (_, i) => {
        const key = order[i];
        return key === undefined ? <View key={i} style={{ width: 38, height: 3, borderRadius: 2, backgroundColor: p.line }} /> :
          <Pressable key={i} accessibilityRole="button" accessibilityLabel={'Remove ' + tiles[key]}
            disabled={disabled} onPress={() => select(order.filter(k => k !== key))}
            style={({ pressed }) => ({ paddingHorizontal: 11, minHeight: 48, justifyContent: 'center',
              borderRadius: 12, backgroundColor: p.ink, opacity: pressed ? 0.6 : 1 })}>
            <Text style={{ fontSize: 19, color: isDark ? '#123348' : '#FFFFFF', fontWeight: '600' }}>{tiles[key]}</Text>
          </Pressable>;
      })}
    </View>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, flexWrap: 'wrap' }}>
      {tiles.map((tile, index) => {
        const used = order.includes(index);
        const locked = used || disabled || order.length === length;
        return <Pressable key={index} accessibilityRole="button" accessibilityLabel={'Add ' + tile} accessibilityState={{ disabled: locked }}
          disabled={locked} onPress={() => select([...order, index])}
          style={({ pressed }) => ({ paddingHorizontal: 17, paddingVertical: 10, minHeight: 49, minWidth: 52, alignItems: 'center',
            justifyContent: 'center', borderRadius: 13, backgroundColor: pressed ? p.pressed : p.card, opacity: used ? 0.28 : locked ? 0.6 : 1 })}>
          <Text style={{ fontSize: 18, color: p.ink, fontWeight: '500' }}>{tile}</Text>
        </Pressable>;
      })}
    </View>
  </View>;
}
