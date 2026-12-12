import React, { useDeferredValue, useMemo, useRef, useState } from 'react';
import { FlatList, Keyboard, Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Button, Empty, SearchBox, useUI } from '../components/UI';
import { useTheme } from '../theme';
import { multiword, phraseQueue, senseTargets, tag } from '../lessons';
import { searchWords } from '../word-search';
import { latest } from '../../src/catalog.ts';
import type { ScreenProps, StartStudy } from '../routes';

const filters = ['Cards', 'Starred', 'All phrases'];
export function PhrasesScreen({ engine, navigate, start }: ScreenProps & { start: StartStudy }) {
  const ui = useUI();
  const { colors: c } = useTheme();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState(0);
  const needle = useDeferredValue(query);
  const list = useRef<FlatList>(null);
  const phrases = useMemo(() => engine.words.filter(w => multiword(w.headword)), [engine.words]);
  const { rows, targets, seen } = useMemo(() => {
    const stars = new Set(engine.user.notes.filter(n => n.tags.includes('starred') && n.target?.kind === 'sense').map(n => n.target!.id));
    const seen = new Set(engine.user.attempts.filter(a => a.target.kind === 'sense').map(a => a.target.id));
    const matches = searchWords(phrases, needle, '', filter === 0, Infinity);
    const rows = matches.flatMap(w => {
      // Include reference entries only on request. Keep the exact sense of
      // a bookmarked expression, even when the entry has multiple meanings.
      const entry = latest(engine.catalog.entities.vocabulary[w.id]);
      const senses = entry?.senseIds ?? [];
      const selected = filter === 1 ? senses.filter(id => stars.has(id)) :
        w.ready.length ? w.ready : senses.slice(0, 1);
      if (filter === 1 && !selected.length) return [];
      return [{ ...w, selected, starred: senses.some(id => stars.has(id)) }];
    });
    const learnable = rows.filter(w => w.selected.length > 0)
      .sort((a, b) => Number(!!tag(b.tags, 'PHRASE')) - Number(!!tag(a.tags, 'PHRASE')) ||
        tag(a.tags, 'LESSON').localeCompare(tag(b.tags, 'LESSON')));
    const targets = phraseQueue(senseTargets(engine, learnable.map(w => ({ ...w, ready: w.selected }))), engine.user);
    return { rows, targets: targets.slice(0, 5), seen };
  }, [engine.user, phrases, filter, needle]);
  function reset() { list.current?.scrollToOffset({ offset: 0, animated: false }); }
  return <View style={{ flex: 1 }}>
    <View style={[ui.page, { gap: 6, paddingBottom: 2 }]}>
      <SearchBox label="Find a phrase" value={query} placeholder="Search phrases"
        onChangeText={s => { setQuery(s); reset(); }} />
      <View style={[ui.row, { gap: 5 }]}>
        {filters.map((label, i) => <Pressable key={label} accessibilityRole="button" accessibilityLabel={label}
          accessibilityState={{ selected: i === filter }} onPress={() => { setFilter(i); reset(); }}
          style={{ minHeight: 48, justifyContent: 'center' }}>
          <Text style={[ui.small, { color: filter === i ? c.teal : c.muted, paddingVertical: 7, paddingHorizontal: 12,
            fontWeight: '600', backgroundColor: filter === i ? c.paleTeal : 'transparent', borderRadius: 18 }]}>{label}</Text>
        </Pressable>)}
      </View>
    </View>
    <FlatList ref={list} data={rows} keyExtractor={w => w.id} initialNumToRender={9} windowSize={5}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={[ui.page, { gap: 0, paddingTop: 0 }]}
      ListHeaderComponent={rows.length ? <View style={{ gap: 10, paddingBottom: 4 }}>
        {!!targets.length && <View style={{ flexDirection: 'row', gap: 9, alignItems: 'center' }}>
          <View style={{ flex: 1 }}><Button title={'Build ' + targets.length + (targets.length === 1 ? ' phrase' : ' phrases')}
          disabled={needle !== query} onPress={() => { Keyboard.dismiss(); start(targets, 'assemble'); }} /></View>
          <Button title="Recall" secondary disabled={needle !== query}
            onPress={() => { Keyboard.dismiss(); start(targets, 'recall'); }} />
        </View>}
        <Text style={ui.small}>{rows.length.toLocaleString()} {rows.length === 1 ? 'phrase' : 'phrases'}
          {filter === 0 && '   ·   ' + rows.filter(w => w.selected.some(id => seen.has(id))).length + ' tried'}</Text>
      </View> : undefined}
      ListEmptyComponent={<Empty title={filter === 1 ? 'No starred phrases here' : 'No phrases found'}
        text={filter === 1 ? 'Star an expression during practice to keep it here.' : 'Try a shorter search or choose All phrases.'} />}
      renderItem={({ item }) => {
        const kind = tag(item.tags, 'PHRASE').replace(/-/g, ' ');
        const category = kind ? kind[0].toUpperCase() + kind.slice(1) : item.ready.length ? 'Phrase' : 'Reference';
        return <Pressable accessibilityRole="button" accessibilityLabel={'Open ' + item.headword}
          onPress={() => { Keyboard.dismiss(); navigate({ name: 'word', id: item.id, senseId: item.selected[0] }); }}
          style={({ pressed }) => ({ paddingVertical: 14, minHeight: 62, flexDirection: 'row', alignItems: 'center', gap: 10,
            borderBottomWidth: 1, borderColor: c.line, opacity: pressed ? 0.6 : 1 })}>
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={ui.h2}>{item.headword}</Text>
            <Text style={ui.small}>{category}{item.selected.some((id: string) => seen.has(id)) ? '   ·   Tried' : ''}</Text>
          </View>
          {item.starred && <Ionicons name="star" color={c.gold} size={18} />}
          <Ionicons name="chevron-forward" color={c.muted} size={17} />
        </Pressable>;
      }} />
  </View>;
}
