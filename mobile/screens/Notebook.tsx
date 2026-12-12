import { questionTitle } from '../../src/question-display.ts';
import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, ScrollView, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Button, Card, Chip, Empty, Field, Heading, SearchBox, useUI } from '../components/UI';
import type { ScreenProps, Route } from '../routes';
import type { Attempt, Note, UserState } from '../../src/types.ts';
import { id } from '../engine';
import { useTheme } from '../theme';

function day(iso: string) {
  const date = new Date(iso);
  return date.toLocaleDateString('en', { month: 'short', day: 'numeric', ...(date.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
}

export function NotebookScreen({ engine, navigate }: ScreenProps) {
  const ui = useUI(); const { colors: c } = useTheme();
  const [query, setQuery] = useState('');
  const search = useDeferredValue(query.trim().toLowerCase());
  const list = useRef<FlatList<{ note: Note; match: string }>>(null);
  const notes = useMemo(() => engine.user.notes.map(note => ({
    note, match: [note.title, note.body, ...note.tags].join(' ').toLowerCase(),
  })).sort((a, b) => Date.parse(b.note.updatedAt) - Date.parse(a.note.updatedAt)), [engine.user.notes]);
  const results = useMemo(() => search ? notes.filter(n => n.match.includes(search)) : notes, [notes, search]);
  const pending = engine.user.mistakes.filter(m => !m.mastered).length;
  return <View style={{ flex: 1 }}>
    <View style={[ui.page, { flexDirection: 'row', gap: 10, paddingBottom: 8 }]}>
      <View style={{ flex: 1 }}><SearchBox label="Search notes and tags" placeholder="Search notes or tags" value={query}
        onChangeText={text => { setQuery(text); list.current?.scrollToOffset({ offset: 0, animated: false }); }} /></View>
      <Pressable accessibilityRole="button" accessibilityLabel="Write a note" onPress={() => navigate({ name: 'note' })}
        style={({ pressed }) => ({ width: 52, minHeight: 52, justifyContent: 'center', alignItems: 'center', backgroundColor: c.teal, borderRadius: 15, opacity: pressed ? 0.7 : 1 })}>
        <Ionicons name="add" size={28} color={c.onAccent} />
      </Pressable>
    </View>
    <FlatList ref={list} data={results} keyExtractor={n => n.note.id} keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled"
      contentContainerStyle={[ui.page, { paddingTop: 4, gap: 12 }]} initialNumToRender={6} windowSize={5}
      ListHeaderComponent={<View style={{ gap: 20 }}>
        {!query.trim() && <Pressable accessibilityRole="button" accessibilityLabel="Mistake notebook" accessibilityHint={pending + ' to revisit'} onPress={() => navigate({ name: 'mistakes' })}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 15, borderRadius: 18, backgroundColor: c.sand, opacity: pressed ? 0.7 : 1 })}>
          <Ionicons name="bookmarks-outline" size={25} color={c.gold} />
          <View style={{ flex: 1 }}><Text style={[ui.body, { color: c.ink, fontWeight: '600' }]}>Mistake notebook</Text>
            <Text style={[ui.small, { color: c.gold }]}>{pending ? pending + ' to revisit' : 'All caught up'}</Text></View>
          <Ionicons name="chevron-forward" color={c.gold} size={19} />
        </Pressable>}
        {!!results.length && <View style={[ui.row, { justifyContent: 'space-between' }]}>
          <Text style={ui.h2}>{search ? 'Search results' : 'My notes'}</Text>
          <Text accessibilityLiveRegion="polite" style={ui.small}>{results.length} {results.length === 1 ? 'note' : 'notes'}</Text>
        </View>}
      </View>}
      ListEmptyComponent={search ? <Empty title="No matching notes" text="Try a shorter phrase or search for a tag." /> :
        <View style={{ alignItems: 'center', padding: 22, gap: 9 }}>
          <View style={{ borderRadius: 24, padding: 19, backgroundColor: c.paleTeal }}><Ionicons name="create-outline" color={c.teal} size={34} /></View>
          <Text style={[ui.h2, { textAlign: 'center' }]}>What did you notice?</Text>
          <Text style={[ui.subtitle, { textAlign: 'center', maxWidth: 280 }]}>Tap + to save a phrase or example.</Text>
        </View>}
      renderItem={({ item: { note } }) => <Pressable accessibilityRole="button" accessibilityLabel={'Edit ' + note.title}
        onPress={() => navigate({ name: 'note', note })} style={({ pressed }) => [ui.card, { gap: 6, opacity: pressed ? 0.68 : 1 }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={[ui.h2, { flex: 1 }]} numberOfLines={2}>{note.title}</Text><Ionicons name="chevron-forward" color={c.muted} size={16} />
        </View>
        {!!note.body && <Text style={ui.body} numberOfLines={2}>{note.body}</Text>}
        {!!note.tags.length && <Text style={[ui.small, { color: c.teal }]} numberOfLines={1}>{note.tags.map(tag => '#' + tag).join('   ')}</Text>}
        <View style={ui.row}><Text style={ui.small}>{day(note.updatedAt)}</Text>
          {note.target && <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}><Ionicons name="link-outline" size={15} color={c.muted} />
            <Text style={ui.small}>{note.target.kind === 'sense' ? 'Word' : 'Practice'}</Text></View>}</View>
      </Pressable>} />
  </View>;
}

export function NoteEditor({ engine, refresh, notify, announce, route, openTarget, onDirtyChange, onSaved }: ScreenProps & { route: Extract<Route, { name: 'note' }>; onDirtyChange: (dirty: boolean) => void; onSaved: () => void }) {
  const ui = useUI();
  const [title, setTitle] = useState(route.note?.title ?? ''); const [body, setBody] = useState(route.note?.body ?? '');
  const [tags, setTags] = useState(route.note?.tags.join(', ') ?? ''); const [busy, setBusy] = useState(false); const [confirmDelete, setConfirmDelete] = useState(false);
  const target = route.note?.target ?? route.target;
  const dirty = title !== (route.note?.title ?? '') || body !== (route.note?.body ?? '') || tags !== (route.note?.tags.join(', ') ?? '');
  useEffect(() => { onDirtyChange(dirty); }, [dirty]);
  useEffect(() => () => onDirtyChange(false), []);
  async function save() {
    if (!title.trim() || busy) return; setBusy(true);
    try {
      const now = new Date().toISOString();
      await engine.note({ id: route.note?.id ?? id('note'), title: title.trim(), body, tags: [...new Set(tags.split(',').map(t => t.trim()).filter(Boolean))], createdAt: route.note?.createdAt ?? now, updatedAt: now, ...(target ? { target } : {}) });
      refresh(); onDirtyChange(false); onSaved(); announce('Note saved');
    } catch (e) { notify((e as Error).message); } finally { setBusy(false); }
  }
  async function remove() {
    if (!route.note) return; setBusy(true);
    try { await engine.deleteNote(route.note.id); refresh(); onDirtyChange(false); onSaved(); announce('Note deleted'); }
    catch (e) { notify((e as Error).message); } finally { setBusy(false); }
  }
  return <ScrollView contentContainerStyle={ui.page} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
    <View style={[ui.row, { justifyContent: 'space-between' }]}>
      <Heading title={route.note ? 'Edit note' : 'New note'} />
      <Button title="Save note" onPress={save} disabled={!title.trim()} busy={busy} />
    </View>
    {target && <Button title={engine.targetExists(target) ? 'Open linked content' : 'Linked content is unavailable'} secondary disabled={!engine.targetExists(target)} onPress={() => openTarget(target)} />}
    <Field label="Note title" value={title} onChangeText={setTitle} editable={!busy} placeholder="A word or short title" />
    <Field label="Your notes" multiline value={body} onChangeText={setBody} editable={!busy} placeholder="Write an example or explain the difference…" style={{ minHeight: 175, lineHeight: 26 }} />
    <Field label="Tags, separated by commas" value={tags} onChangeText={setTags} editable={!busy} placeholder="collocations, work, writing" autoCapitalize="none" />
    {route.note && (!confirmDelete ? <Button title="Delete note" secondary danger onPress={() => setConfirmDelete(true)} /> : <Card><Text style={ui.body}>Delete this note? Its linked practice history will remain.</Text><View style={ui.row}><Button title="Keep note" secondary onPress={() => setConfirmDelete(false)} /><Button title="Delete permanently" danger onPress={remove} busy={busy} /></View></Card>)}
  </ScrollView>;
}

export function MistakesScreen({ engine, openTarget, notify, refresh }: ScreenProps) {
  const ui = useUI(); const { colors: c } = useTheme();
  const [showMastered, setShowMastered] = useState(false); const [kind, setKind] = useState('all');
  const attempts = useMemo(() => new Map(engine.user.attempts.map(a => [a.id, a])), [engine.user.attempts]);
  const rows = useMemo(() => engine.user.mistakes.filter(m => (showMastered || !m.mastered) && (kind === 'all' || m.target.kind === kind))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)), [engine.user.mistakes, showMastered, kind]);
  return <FlatList data={rows} keyExtractor={m => m.target.kind + ':' + m.target.id + ':' + m.target.revision}
    contentContainerStyle={ui.page} initialNumToRender={4} windowSize={5}
    ListHeaderComponent={<View style={{ gap: 10 }}><Heading title="Mistake notebook" />
      <View style={[ui.row, { gap: 7 }]}>{[['all', 'All'], ['sense', 'Words'], ['question', 'Practice']].map(([key, label]) =>
        <Chip key={key} label={label} selected={kind === key} onPress={() => setKind(key)} />)}</View>
      <View style={[ui.row, { justifyContent: 'space-between' }]}>
        <Text style={ui.small}>{rows.length} {rows.length === 1 ? 'item' : 'items'}</Text>
        <Pressable accessibilityRole="switch" accessibilityState={{ checked: showMastered }} accessibilityLabel="Include mastered"
          onPress={() => setShowMastered(!showMastered)} style={[ui.row, { minHeight: 48, gap: 7 }]}>
          <Ionicons name={showMastered ? 'checkbox' : 'square-outline'} size={21} color={showMastered ? c.teal : c.muted} />
          <Text style={ui.small}>Include mastered</Text>
        </Pressable>
      </View></View>}
    ListEmptyComponent={<Empty title="Nothing to revisit here" text={engine.user.mistakes.length ? 'Try another filter or include mastered items.' : 'Missed words and practice questions will appear here automatically.'} />}
    renderItem={({ item }) => <MistakeCard engine={engine} item={item} attempts={attempts} open={() => openTarget(item.target)}
      mark={async () => { try { await engine.mastery(item.target, !item.mastered); refresh(); } catch (e) { notify((e as Error).message); } }} />} />;
}

function MistakeCard({ engine, item, attempts, open, mark }: { engine: ScreenProps['engine']; item: UserState['mistakes'][number]; attempts: Map<string, Attempt>; open: () => void; mark: () => Promise<void> }) {
  const ui = useUI(); const { colors: c } = useTheme();
  const [title, setTitle] = useState('Opening saved content…');
  const [busy, setBusy] = useState(false);
  const { target } = item;
  useEffect(() => {
    let active = true;
    const load = async () => target.kind === 'question' ? await engine.question(target.id, target.revision).then(q => q && questionTitle(q))
      : (await engine.sense(target.id, target.revision))?.word.headword;
    load().then(value => { if (active) setTitle(value ?? 'Content unavailable'); })
      .catch(() => { if (active) setTitle('Content unavailable'); });
    return () => { active = false; };
  }, [target.kind, target.id, target.revision, engine.catalog]);
  return <Card>
    <View style={[ui.row, { justifyContent: 'space-between' }]}>
      <Text style={[ui.small, { color: item.mastered ? c.teal : c.gold, fontWeight: '600' }]}>{target.kind === 'question' ? 'Use of English' : 'Vocabulary'}{item.mastered ? ' · Mastered' : ''}</Text>
      <Text style={ui.small}>{item.attemptIds.length} missed</Text>
    </View>
    <Text style={ui.h2}>{title}</Text>
    {item.attemptIds.slice(-3).reverse().map(attemptId => {
      const record = attempts.get(attemptId);
      if (!record) return null;
      const answer = record.answer;
      const result = record.kind === 'question' ? record.score + '/' + record.maxScore :
        record.kind === 'recall' && answer && typeof answer === 'object' && 'choice' in answer ?
          (answer.choice ? 'Selected “' + String(answer.choice) + '”' : 'Meaning revealed') :
        answer && typeof answer === 'object' && 'outcome' in answer ? ('text' in answer && answer.text ? String(answer.text) : 'Answer shown') : String(answer);
      return <View key={attemptId} style={[ui.row, { gap: 12 }]}><Text style={ui.small}>{day(record.createdAt)}</Text>
        <Text style={[ui.body, { flex: 1, color: c.red }]}>{result}</Text></View>;
    })}
    <Button title="Try again" disabled={!engine.targetExists(target)} onPress={open} />
    <Button title={item.mastered ? 'Mark for practice' : 'Mark mastered'} secondary busy={busy} onPress={async () => { setBusy(true); try { await mark(); } finally { setBusy(false); } }} />
  </Card>;
}
