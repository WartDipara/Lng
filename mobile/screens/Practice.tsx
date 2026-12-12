import { completeAnswer, sessionSummary } from '../../src/practice-session.ts';
import { latest } from '../../src/catalog.ts';
import React, { useEffect, useMemo, useState } from 'react';
import { FlatList, Keyboard, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Button, Empty, SearchBox, useUI } from '../components/UI';
import { QuestionPanel } from '../components/QuestionPanel';
import { LessonShelf, StudyTabs } from '../components/LessonShelf';
import type { ScreenProps, Route, StartStudy } from '../routes';
import type { Passage, Question, Target } from '../../src/types.ts';
import { questionFeedback, type QuestionOutcome } from '../../src/question-progress.ts';
import { id } from '../engine';
import { useTheme } from '../theme';

import Ionicons from '@expo/vector-icons/Ionicons';
import { SafeAreaView } from 'react-native-safe-area-context';

const typeLabel = (type: string) => type ? type[0].toUpperCase() + type.slice(1).replaceAll('-', ' ') : 'All types';

export function PracticeScreen(props: ScreenProps & { start: StartStudy }) {
  const [page, setPage] = useState(0);
  return <>
    <StudyTabs labels={['Lessons', 'Question bank']} selected={page} choose={value => { Keyboard.dismiss(); setPage(value); }} />
    {page === 0 ? <LessonShelf {...props} /> : <QuestionBank {...props} />}
  </>;
}

function QuestionBank({ engine, navigate, refresh, notify }: ScreenProps) {
  const ui = useUI(); const { colors: c } = useTheme();
  const styles = useMemo(() => createStyles(c), [c]);
  const [size, setSize] = useState(String(engine.user.practiceSize ?? 10));
  const [custom, setCustom] = useState(!['5', '10', '20'].includes(size));
  const [starting, setStarting] = useState(false);
  const [query, setQuery] = useState('');
  const [type, setType] = useState('');
  const [choosing, setChoosing] = useState(false);
  const list = React.useRef<FlatList>(null);
  const { unfinished, attempts, accuracy } = useMemo(() => {
    const sessions = engine.user.practiceSessions ?? [];
    let right = 0, total = 0;
    for (const session of sessions) {
      if (!session.submittedAt) continue;
      const result = sessionSummary(session);
      right += result.correct; total += result.total;
    }
    const attempts = new Map(engine.user.attempts.filter(a =>
      a.kind === 'question' && latest(engine.catalog.entities.questions[a.target.id])?.revision === a.target.revision
    ).map(a => [a.target.id, a]));
    return { unfinished: sessions.find(s => !s.submittedAt), attempts, accuracy: total ? Math.round(right / total * 100) + '%' : '—' };
  }, [engine.user, engine.questions]);

  const { rows, types } = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = engine.questions.filter(q => [q.title, typeLabel(q.type), ...q.tags].join(' ').toLowerCase().includes(needle));
    const types = new Map([['', matches.length]]);
    for (const q of matches) types.set(q.type, (types.get(q.type) ?? 0) + 1);
    return { rows: type ? matches.filter(q => q.type === type) : matches, types };
  }, [engine.questions, type, query]);
  const max = Math.min(50, rows.length);
  const count = Math.min(Number(size), max);
  const valid = /^\d+$/.test(size) && Number(size) <= 50 && count > 0;
  function resetList() { list.current?.scrollToOffset({ offset: 0, animated: false }); }
  function choose(value: string) { setType(value); setChoosing(false); resetList(); }
  async function start() {
    if (!valid || starting) return;
    Keyboard.dismiss(); setStarting(true);
    try {
      const id = await engine.startPractice(count, rows.map(q => q.id));
      refresh(); navigate({ name: 'practice-session', id });
    } catch (e) { notify((e as Error).message); }
    finally { setStarting(false); }
  }
  return <View style={{ flex: 1 }}>
    <View style={[ui.page, { paddingBottom: 6, gap: 8 }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1 }}><SearchBox label="Find a practice task" value={query} onChangeText={value => { setQuery(value); resetList(); }} placeholder="Search questions" /></View>
        <Pressable accessibilityRole="button" accessibilityLabel="Filter by question type" accessibilityState={{ expanded: choosing }}
          onPress={() => { Keyboard.dismiss(); setChoosing(true); }}
          style={{ backgroundColor: type ? c.teal : c.blue, borderRadius: 15, width: 52, height: 52, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="filter-outline" size={22} color={type ? c.onAccent : c.ink} />
        </Pressable>
      </View>
      {!!type && <Pressable accessibilityRole="button" accessibilityLabel="Clear type filter" onPress={() => choose('')} style={[ui.row, { minHeight: 48 }]}>
        <Text style={[ui.body, { color: c.teal, flexShrink: 1 }]}>{typeLabel(type)}</Text><Ionicons name="close-circle" size={20} color={c.teal} />
      </Pressable>}
    </View>
    <FlatList ref={list} data={rows} keyExtractor={q => q.id} contentContainerStyle={[ui.page, { gap: 0 }]} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      ListHeaderComponent={<View style={{ gap: 18, paddingBottom: 8 }}>
        <View style={{ flexDirection: 'row' }}>
          {[[engine.questions.length, 'Available'], [attempts.size, 'Attempted'], [accuracy, 'Set accuracy']].map(([value, label], i) =>
            <View key={label} style={{ alignItems: 'center', flex: 1, borderColor: c.line, borderLeftWidth: i ? 1 : 0 }}>
              <Text style={[ui.h2, { color: i === 2 ? c.teal : c.ink, fontSize: 23, lineHeight: 31 }]}>{value}</Text>
              <Text style={[ui.small, { textAlign: 'center' }]}>{label}</Text>
            </View>)}
        </View>
        {unfinished ? <Button title={'Resume practice · ' + unfinished.items.filter(i => completeAnswer(i.question, i.answer)).length + '/' + unfinished.items.length}
          onPress={() => navigate({ name: 'practice-session', id: unfinished.id })} /> :
          !!max && <View style={{ gap: 12, padding: 15, backgroundColor: c.sky, borderRadius: 19 }}>
            <View style={[ui.row, { justifyContent: 'space-between' }]}>
              <Text style={[ui.body, { fontWeight: '600' }]}>Questions per set</Text>
              {(!!type || !!query) && <Text style={ui.small}>{rows.length} matching</Text>}
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {[5, 10, 20].filter(n => n <= max).map(n =>
                <Pressable key={n} accessibilityRole="button" accessibilityLabel={n + ' questions'} accessibilityState={{ selected: count === n }}
                  onPress={() => { setCustom(false); setSize(String(n)); Keyboard.dismiss(); }}
                  style={{ flex: 1, minWidth: 48, borderRadius: 13, backgroundColor: count === n ? c.teal : c.paper, alignItems: 'center', justifyContent: 'center', minHeight: 48 }}>
                  <Text style={[ui.body, { fontWeight: '600', color: count === n ? c.onAccent : c.ink }]}>{n}</Text>
                </Pressable>)}
              <TextInput accessibilityLabel="Questions per set" keyboardType="number-pad" value={custom || Number(size) > max ? size : ''} placeholder="Other" placeholderTextColor={c.muted} selectTextOnFocus maxLength={2} onChangeText={value => { setCustom(true); setSize(value); }}
                style={[ui.input, { flex: 1, minWidth: 58, flexShrink: 1, textAlign: 'center', borderColor: valid ? c.line : c.red, paddingHorizontal: 5 }]} />
            </View>
            {!valid && <Text accessibilityRole="alert" style={[ui.small, { color: c.red }]}>Enter a number from 1 to {max}.</Text>}
            <Button title={valid ? 'Start ' + count + (count === 1 ? ' question' : ' questions') : 'Start practice'} disabled={!valid} busy={starting} onPress={start} />
          </View>}
        {!!rows.length && <Text style={ui.h2}>Individual questions</Text>}
      </View>}
      ListEmptyComponent={<Empty title="No matching questions" text="Try another topic or clear the filter." />}
      renderItem={({ item }) => {
        const attempt = attempts.get(item.id);
        return <Pressable accessibilityRole="button" onPress={() => navigate({ name: 'question', id: item.id })}
          style={({ pressed }) => [styles.taskRow, pressed && styles.taskPressed]}>
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={ui.small}>{typeLabel(item.type)}</Text>
            <Text style={[ui.body, { fontWeight: '600', color: c.ink }]}>{item.title}</Text>
          </View>
          {attempt && <Text accessibilityLabel={'Last score ' + attempt.score + ' of ' + attempt.maxScore} style={[ui.small, { color: attempt.score === attempt.maxScore ? c.teal : c.red }]}>{attempt.score}/{attempt.maxScore}</Text>}
          <Ionicons name="chevron-forward" color={c.muted} size={16} />
        </Pressable>;
      }} />
    <Modal transparent visible={choosing} animationType="fade" onRequestClose={() => setChoosing(false)}>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: c.scrim }}>
        <Pressable style={{ flex: 1 }} accessibilityLabel="Close type filter" accessibilityRole="button" onPress={() => setChoosing(false)} />
        <SafeAreaView edges={['bottom', 'left', 'right']} style={{ backgroundColor: c.paper, maxHeight: '80%', borderTopLeftRadius: 22, borderTopRightRadius: 22 }}>
          <View style={[ui.row, { paddingHorizontal: 20, paddingTop: 12, justifyContent: 'space-between' }]}>
            <Text style={ui.h2}>Question type</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => setChoosing(false)} style={{ padding: 13 }}><Ionicons name="close" color={c.ink} size={22} /></Pressable>
          </View>
          <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24 }}>
            {Array.from(types, ([key, n]) => <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: key === type }} accessibilityLabel={typeLabel(key)} onPress={() => choose(key)}
              style={[ui.row, { minHeight: 52, borderBottomColor: c.line, borderBottomWidth: StyleSheet.hairlineWidth }]}>
              <Text style={[ui.body, { flex: 1, color: key === type ? c.teal : c.ink }]}>{typeLabel(key)}</Text>
              {key === type && <Ionicons name="checkmark" color={c.teal} size={19} />}
              <Text style={ui.small}>{n}</Text>
            </Pressable>)}
          </ScrollView>
        </SafeAreaView>
      </View>
    </Modal>
  </View>;
}

export function QuestionScreen({ engine, refresh, notify, navigate, route, onNext }: ScreenProps & { route: Extract<Route, { name: 'question' }>; onNext?: () => void }) {
  const ui = useUI();
  const { colors: c } = useTheme();
  const styles = useMemo(() => createStyles(c), [c]);
  const [question, setQuestion] = useState<Question | null>(null); const [passage, setPassage] = useState<Passage>();
  const [answer, setAnswer] = useState<unknown>(null); const [result, setResult] = useState<{ score: number; maxScore: number; outcome: QuestionOutcome }>();
  const [error, setError] = useState('');
  useEffect(() => { let active = true;
    setQuestion(null); setPassage(undefined); setAnswer(null); setResult(undefined); setError('');
    (async () => { const q = await engine.question(route.id, route.revision); if (!q) throw new Error('This question is unavailable. Import its original content pack.');
      const p = q.passageId ? await engine.passage(q.passageId, q.passageRevision!) : undefined;
      if (active) { setQuestion(q); setPassage(p ?? undefined); }
    })().catch(e => active && setError(e.message));
    return () => { active = false; };
  }, [route.id, route.revision]);
  if (!question) return <View style={ui.page}><Text style={ui.body}>{error || 'Opening practice…'}</Text></View>;
  const target: Target = { kind: 'question', id: question.id, revision: question.revision };
  async function submit() {
    if (!question || result) return;
    try {
      const score = await engine.questionTest({ id: id('attempt'), target, answer, createdAt: new Date().toISOString() });
      setResult(score); refresh();
    } catch (e) { notify((e as Error).message); throw e; }
  }
  async function openWord(sid: string) { const value = await engine.sense(sid); if (value) navigate({ name: 'word', id: value.word.id, senseId: sid }); else notify('Import the vocabulary pack for this word.'); }
  return <ScrollView contentContainerStyle={ui.page} keyboardShouldPersistTaps="handled"><QuestionPanel key={`${question.id}:${question.revision}`} question={question} passage={passage} answer={answer} onChange={setAnswer} submitted={!!result} result={result} feedback={result ? questionFeedback[result.outcome] : undefined} onSubmit={submit} onNext={onNext} onNote={() => navigate({ name: 'note', target })} onWord={openWord} phraseLabel={result && question.senseIds.length ? engine.words.find(w => w.ready.includes(question.senseIds[0]))?.headword : undefined} />
    <Text style={styles.footnote}>Practice scores do not predict an IELTS band.</Text>
  </ScrollView>;
}

const createStyles = (c: ReturnType<typeof useTheme>['colors']) => StyleSheet.create({
  taskRow: { paddingVertical: 15, borderBottomWidth: 1, borderBottomColor: c.line, gap: 12, flexDirection: 'row', alignItems: 'center' },
  taskPressed: { opacity: 0.65 },
  footnote: { color: c.muted, fontSize: 12, lineHeight: 19, paddingBottom: 8 },
});
