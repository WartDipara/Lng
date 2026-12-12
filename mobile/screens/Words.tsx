import React, { useDeferredValue, useMemo, useRef, useState } from 'react';
import { FlatList, Keyboard, Pressable, Text, View, useWindowDimensions } from 'react-native';
import { Button, Empty, SearchBox, useUI } from '../components/UI';
import { useTheme } from '../theme';
import { PhrasesScreen } from './Phrases';
import { StudyTabs } from '../components/LessonShelf';
import type { ScreenProps, StartStudy } from '../routes';
import type { WordRow } from '../engine';
import { vocabularyTopics, wordTopics, topicLabel, displayTopics } from '../../src/vocabulary-topics';

import Ionicons from '@expo/vector-icons/Ionicons';


const icons: Record<string, React.ComponentProps<typeof Ionicons>['name']> = {
  daily: 'sunny-outline', spoken: 'chatbubbles-outline', travel: 'airplane-outline', food: 'restaurant-outline',
  fitness: 'bicycle-outline', academic: 'school-outline', general: 'library-outline', technology: 'laptop-outline',
  medicine: 'medkit-outline', engineering: 'construct-outline', finance: 'wallet-outline', business: 'briefcase-outline',
  law: 'business-outline', science: 'flask-outline',
};
const groups = [...new Set(vocabularyTopics.map(t => t.group))];
const groupTitles = ['Daily life', 'Work & study', 'Specialist'];

export function WordsScreen(props: ScreenProps & { start: StartStudy }) {
  const [page, setPage] = useState(0);
  return <>
    <StudyTabs labels={['Dictionary', 'Phrases']} selected={page} choose={i => { Keyboard.dismiss(); setPage(i); }} />
    {page === 0 ? <DictionaryScreen {...props} /> : <PhrasesScreen {...props} />}
  </>;
}

function DictionaryScreen({ engine, navigate, notify }: ScreenProps) {
  const ui = useUI(); const { colors: c } = useTheme();
  const [query, setQuery] = useState(''); const delayed = useDeferredValue(query);
  const [topic, setTopic] = useState(''); const [ready, setReady] = useState(false);
  const [group, setGroup] = useState(groups[0]);
  const list = useRef<FlatList>(null);
  const { width, fontScale } = useWindowDimensions();
  const localRows = useMemo(() => engine.searchWords(delayed, '', ready, Infinity, topic), [engine.words, delayed, topic, ready]);
  const [lookup, setLookup] = useState<{ key: string; matches: WordRow[] }>();
  const expand = !!delayed.trim() && !topic && !ready;
  const rows = expand && lookup?.key === delayed ? lookup.matches : localRows;
  React.useEffect(() => {
    if (!expand) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      engine.findWords(delayed, '', false, 150, controller.signal)
        .then(matches => { if (!controller.signal.aborted) setLookup({ key: delayed, matches }); })
        .catch(e => { if (!controller.signal.aborted) notify(e.message); });
    }, 170);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [engine.words, expand, delayed]);
  const counts = useMemo(() => {
    const values = new Map<string, Set<string>>();
    for (const word of engine.words) {
      if (ready && !word.ready.length) continue;
      for (const t of wordTopics(word.tags)) {
        if (!values.has(t)) values.set(t, new Set());
        values.get(t)!.add(word.headword);
      }
    }
    return values;
  }, [engine.words, ready]);
  function resetScroll() { list.current?.scrollToOffset({ offset: 0, animated: false }); }
  const selected = vocabularyTopics.find(t => t.id === topic);
  return <View style={{ flex: 1 }}>
    <View style={[ui.page, { gap: 12, paddingBottom: 8 }]}>
      <SearchBox label="Search the offline dictionary" placeholder="Search a word or phrase" value={query} onChangeText={value => { setQuery(value); resetScroll(); }} />
      {!!selected && <Pressable accessibilityRole="button" accessibilityLabel="All topics" onPress={() => { setTopic(''); resetScroll(); }}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 13, borderRadius: 14, backgroundColor: c.paleTeal }}>
        <Ionicons name={icons[topic]} color={c.teal} size={20} /><Text style={[ui.body, { flex: 1, color: c.teal, fontWeight: '600' }]}>{selected.label}</Text><Ionicons name="close" color={c.teal} size={20} />
      </Pressable>}
    </View>
    <FlatList ref={list} data={rows} keyExtractor={w => w.id} contentContainerStyle={[ui.page, { gap: 0, paddingTop: 0 }]} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" initialNumToRender={10} windowSize={5}
      ListHeaderComponent={<View style={{ gap: 13, paddingVertical: 8 }}>
        {!topic && !query.trim() && <>
          <View style={{ flexDirection: 'row', borderRadius: 14, backgroundColor: c.blue, padding: 3 }}>
            {groups.map((name, i) => <Pressable key={name} accessibilityRole="button" accessibilityLabel={name} accessibilityState={{ selected: group === name }}
              onPress={() => setGroup(name)} style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 4, minHeight: 48, borderRadius: 11, backgroundColor: group === name ? c.paper : 'transparent' }}>
              <Text style={{ ...ui.small, textAlign: 'center', color: group === name ? c.teal : c.muted, fontWeight: '600' }}>{groupTitles[i] ?? name}</Text>
            </Pressable>)}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>{vocabularyTopics.filter(t => t.group === group).map((t, i) => {
            const count = counts.get(t.id)?.size ?? 0;
            const [fg, bg] = [[c.teal, c.paleTeal], [c.violet, c.lilac], [c.gold, c.sand], [c.red, c.paleRed], [c.violet, c.lilac], [c.teal, c.paleTeal]][i % 6];
            return <Pressable key={t.id} accessibilityRole="button" accessibilityLabel={`Browse ${t.label}`} accessibilityHint={count + (ready ? ' cards' : ' words')}
              onPress={() => { setTopic(t.id); resetScroll(); }} style={({ pressed }) => ({ flexBasis: width / fontScale < 305 ? '100%' : '46%', flexGrow: 1, padding: 13, borderRadius: 17, backgroundColor: c.paper, borderColor: c.line, borderWidth: 1, gap: 7, opacity: pressed ? 0.6 : 1 })}>
              <View style={{ ...ui.row, justifyContent: 'space-between' }}><View style={{ width: 35, height: 35, borderRadius: 12, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}><Ionicons name={icons[t.id] ?? 'book-outline'} color={fg} size={20} /></View><Ionicons name="chevron-forward" color={c.muted} size={15} /></View>
              <View><Text style={{ ...ui.body, fontWeight: '600', color: c.ink, fontSize: 15, lineHeight: 21 }}>{t.label}</Text>
              <Text style={ui.small}>{count.toLocaleString()} {ready ? 'cards' : 'words'}</Text></View>
            </Pressable>;
          })}</View>
        </>}
        <View style={[ui.row, { justifyContent: 'space-between' }]}>
          <Text accessibilityLiveRegion="polite" style={ui.small}>{expand && lookup?.key === delayed && rows.length === 150 ? 'First 150 matches' :
            rows.length.toLocaleString() + (ready ? ' cards' : ' words') + (delayed ? ' found' : '')}</Text>
          <Pressable accessibilityRole="switch" accessibilityLabel="Learning cards only" accessibilityState={{ checked: ready }}
          onPress={() => { setReady(!ready); resetScroll(); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 48 }}>
          <Text style={{ ...ui.small, color: ready ? c.teal : c.muted, fontWeight: '600' }}>Cards only</Text>
          <Ionicons name={ready ? 'checkbox' : 'square-outline'} size={21} color={ready ? c.teal : c.muted} />
        </Pressable>
        </View>
      </View>}
      ListEmptyComponent={<View style={{ gap: 12 }}><Empty title="No matching words" text="Try a different spelling or search across the whole dictionary." />
        {(!!topic || ready) && <Button title="Search all words" onPress={() => { setTopic(''); setReady(false); }} />}</View>}
      renderItem={({ item }) => <Pressable accessibilityRole="button" accessibilityLabel={`Open ${item.headword}`} onPress={() => { Keyboard.dismiss(); navigate({ name: 'word', id: item.id }); }}
        style={({ pressed }) => ({ paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: c.line, opacity: pressed ? 0.55 : 1, gap: 3 })}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}><Text style={{ ...ui.h2, flex: 1 }}>{item.headword}</Text>{item.ready.length > 0 && <Ionicons name="layers-outline" size={17} color={c.teal} accessibilityLabel="Learning card available" />}<Ionicons name="chevron-forward" size={17} color={c.muted} /></View>
        <Text numberOfLines={1} style={ui.small}>{displayTopics(item.headword, item.tags).slice(0, 2).map(topicLabel).join(' / ') || 'Reference'}</Text>
      </Pressable>} />
  </View>;
}
