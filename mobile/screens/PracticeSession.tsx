import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Pressable, ScrollView, Text, View } from 'react-native';
import { Button, Card, Heading, useUI } from '../components/UI';
import { QuestionPanel } from '../components/QuestionPanel';
import { completeAnswer, hasAnswer, itemStatus, sessionSummary } from '../../src/practice-session.ts';
import { courseLessons, lessonForSession, missedQuestionIds, senseTargets } from '../lessons';
import type { ScreenProps, StartStudy } from '../routes';
import { useTheme } from '../theme';

export function PracticeSessionScreen({ engine, refresh, navigate, notify, sessionId, onDirtyChange, start }: ScreenProps & { start: StartStudy; sessionId: string; onDirtyChange: (dirty: boolean) => void }) {
  const ui = useUI(); const { colors: c, isDark } = useTheme();
  const session = engine.user.practiceSessions?.find(s => s.id === sessionId);
  const readerPosition = useRef(new Map<string, number>());
  const lessons = React.useMemo(() => courseLessons(engine.questions, engine.words), [engine.questions, engine.words]);
  const [index, setIndex] = useState(() => session && !session.submittedAt ?
    Math.max(0, session.items.findIndex(i => !completeAnswer(i.question, i.answer))) : 0);
  const [grid, setGrid] = useState(!!session?.submittedAt && session.items.length <= 15);
  const [saving, setSaving] = useState(0);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<unknown>(session?.items[index]?.answer ?? null);
  const pending = useRef(Promise.resolve());
  const saveVersion = useRef(0);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  useEffect(() => () => { saveVersion.current++; }, []);
  const item = session?.items[index];
  if (!session || !item) return <View style={ui.page}><Heading title="Practice unavailable" /></View>;
  const done = !!session.submittedAt;
  // Before 1.4 a question could be graded and locked before the whole set was submitted.
  const reviewed = done || !!item.attemptId;
  const course = done ? lessonForSession(lessons, session) : undefined;
  const missed = done ? missedQuestionIds(session) : [];
  const phraseLabel = done && item.question.senseIds.length
    ? engine.words.find(w => w.ready.includes(item.question.senseIds[0]))?.headword : undefined;
  const pendingSet = done && engine.user.practiceSessions?.some(s => !s.submittedAt);
  const related = course ? senseTargets(engine, course.lesson.phrases) : [];
  async function practise(create: () => Promise<string>) {
    if (busy || !done) return;
    setBusy(true);
    try {
      const id = await create();
      refresh(); navigate({ name: 'practice-session', id });
    } catch (e) { notify((e as Error).message); }
    finally { setBusy(false); }
  }
  async function openWord(sid: string) {
    try {
      const found = await engine.sense(sid);
      if (!found) throw new Error('Import the linked vocabulary pack to study this expression.');
      navigate({ name: 'word', id: found.word.id, revision: found.word.revision, senseId: sid });
    } catch (error) { notify((error as Error).message); }
  }
  const completed = session.items.filter(i => completeAnswer(i.question, i.answer)).length;
  const summary = sessionSummary(session);
  const locked = !!saving || !!error || busy;
  const last = index === summary.total - 1;
  const moveToTop = () => { Keyboard.dismiss(); scroll.current?.scrollTo({ y: 0, animated: false }); };

  function save(answer: unknown) {
    if (busy || done) return;
    onDirtyChange(true); setDraft(answer); setSaving(n => n + 1); setError(''); setConfirm(false);
    const version = ++saveVersion.current;
    pending.current = pending.current.then(() => engine.savePracticeAnswer(sessionId, index, answer))
      .then(() => { if (version === saveVersion.current) { setError(''); onDirtyChange(false); refresh(); } })
      .catch(e => { if (version === saveVersion.current) setError((e as Error).message); })
      .finally(() => setSaving(n => n - 1));
  }
  function select(next: number) {
    if (locked || !session?.items[next]) return;
    setIndex(next); setDraft(session!.items[next].answer); setConfirm(false); setGrid(false); moveToTop();
  }
  async function submit() {
    if (locked || done) return;
    if (!confirm && completed < summary.total) { Keyboard.dismiss(); setConfirm(true); return; }
    setBusy(true);
    try {
      await pending.current;
      await engine.submitPractice(sessionId);
      refresh(); setConfirm(false); setGrid(summary.total <= 15); setIndex(0); moveToTop();
    } catch (e) { notify((e as Error).message); }
    finally { setBusy(false); }
  }

  return <View style={{ flex: 1 }}>
    <ScrollView ref={scroll} contentContainerStyle={[ui.page, { gap: 14 }]} keyboardShouldPersistTaps="handled">
      {done && <View style={{ gap: 8 }}>
        <View style={[ui.row, { justifyContent: 'space-between' }]}>
          <Text accessibilityRole="header" style={ui.h2}>Practice results</Text>
          <Text style={[ui.title, { color: c.teal }]}>{summary.accuracy}%</Text>
        </View>
        <Text style={ui.small}>{summary.correct} correct · {summary.incorrect} incorrect · {summary.unanswered} blank</Text>
        {!pendingSet && <View style={[ui.row, { columnGap: 20, rowGap: 1 }]}>
          {!!missed.length && <NextStep label={'Retry missed (' + missed.length + ')'} action={() => practise(() => engine.retryMissed(sessionId))} disabled={busy} />}
          {course?.mode === 'reading' && !!course.lesson.cloze.length &&
            <NextStep label="Try the cloze" action={() => practise(() => engine.startPractice(course.lesson.cloze.length, course.lesson.cloze, 'passage'))} disabled={busy} />}
          {!!related.length && <NextStep label="Build phrases" action={() => start(related, 'assemble')} disabled={busy} />}
        </View>}
      </View>}
      <View style={{ gap: 7 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <View style={{ flex: 1 }}>
            <Text accessibilityLiveRegion="polite" style={[ui.body, { fontWeight: '600', color: c.ink }]}>Question {index + 1} of {summary.total}</Text>
            {!done && <Text accessibilityLiveRegion="polite" style={ui.small}>{saving ? 'Saving…' : completed + ' answered · ' + (summary.total - completed) + ' left'}</Text>}
          </View>
          {summary.total > 1 && <Pressable accessibilityRole="button" accessibilityLabel="All questions" accessibilityState={{ expanded: grid }}
            onPress={() => { Keyboard.dismiss(); setGrid(!grid); }}
            style={[ui.row, { flexWrap: 'nowrap', gap: 6, minHeight: 48, paddingHorizontal: 12, borderRadius: 15, backgroundColor: grid ? c.paleTeal : c.blue }]}>
            <Ionicons name="grid-outline" size={17} color={c.teal} />
            <Text style={[ui.small, { color: c.teal, fontWeight: '600' }]}>{grid ? 'Hide' : 'All'}</Text>
          </Pressable>}
        </View>
        {!done && <View accessibilityRole="progressbar" accessibilityLabel="Completed questions" accessibilityValue={{ min: 0, max: summary.total, now: completed }} style={{ backgroundColor: c.line, height: 5, borderRadius: 4 }}>
          <View style={{ backgroundColor: c.teal, height: 5, borderRadius: 4, width: `${completed / summary.total * 100}%` }} />
        </View>}
      </View>
      {grid && summary.total > 1 && <View style={{ gap: 10 }}>
        <View style={[ui.row, { gap: 7 }]}>{session.items.map((entry, i) => {
          const status = done ? itemStatus(entry) : completeAnswer(entry.question, entry.answer) ? 'answered' : hasAnswer(entry.answer) ? 'partial' : 'unanswered';
          const correct = status === 'correct', wrong = status === 'incorrect';
          const fill = correct ? (isDark ? '#65CE80' : '#217939') : wrong ? c.red : status === 'answered' ? c.paleTeal : status === 'partial' ? c.sand : c.line;
          return <Pressable key={entry.question.id} accessibilityRole="button" accessibilityLabel={`Question ${i + 1}, ${status}`}
            accessibilityState={{ selected: i === index, disabled: locked }} disabled={locked} onPress={() => select(i)}
            style={{ minWidth: 48, minHeight: 48, borderRadius: 12, padding: 3, backgroundColor: fill, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: i === index ? c.ink : fill }}>
            <Text style={{ color: correct || wrong ? c.paper : c.ink, fontWeight: '600' }}>{i + 1}{correct || status === 'answered' ? ' ✓' : wrong ? ' ×' : status === 'partial' ? ' …' : done ? ' –' : ''}</Text>
          </Pressable>;
        })}</View>
        <Text style={ui.small}>{done ? 'Only fully correct answers count towards accuracy.' : '✓ Answered   … Incomplete   ·   Unmarked questions are blank.'}</Text>
      </View>}
      <View pointerEvents={busy ? 'none' : 'auto'}>
        <QuestionPanel sessionId={session.id} key={session.id + ':' + index} question={item.question} passage={item.passage}
          answer={reviewed ? item.answer : draft} onChange={save} deferred submitted={reviewed}
          readerPosition={readerPosition} onJump={locked ? undefined : select} contextItems={session.items}
          onWord={openWord} phraseLabel={phraseLabel}
          result={reviewed && item.score !== undefined ? { score: item.score, maxScore: item.maxScore! } : undefined}
          feedback={done && !hasAnswer(item.answer) ? 'Unanswered' : undefined} onSubmit={() => {}}
          onNote={() => navigate({ name: 'note', target: { kind: 'question', id: item.question.id, revision: item.question.revision } })} />
      </View>
      {!done && !last && !confirm && <Button title="Submit practice set" secondary disabled={locked} onPress={submit} />}
    </ScrollView>
    <View style={[ui.page, { backgroundColor: c.paper, paddingBottom: 10, borderTopWidth: 1, borderColor: c.line, gap: 9 }]}>
      {error ? <Card><Text accessibilityRole="alert" style={ui.body}>Draft not saved. {error}</Text>
        <Button title="Retry saving" onPress={() => save(draft)} /></Card> :
        confirm ? <>
          <Text style={ui.body}>Submit with {summary.total - completed} incomplete? Your answers will be locked.</Text>
          <Button title="Submit with incomplete answers" onPress={submit} disabled={locked} busy={busy} />
          <Button title="Keep answering" secondary onPress={() => setConfirm(false)} />
        </> : <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          {summary.total > 1 && <Pressable accessibilityRole="button" accessibilityLabel="Previous question" accessibilityState={{ disabled: !index || locked }} disabled={!index || locked}
            onPress={() => select(index - 1)} style={{ width: 52, minHeight: 50, borderRadius: 15, backgroundColor: c.blue, alignItems: 'center', justifyContent: 'center', opacity: !index || locked ? 0.45 : 1 }}>
            <Ionicons name="arrow-back" color={c.ink} size={22} />
          </Pressable>}
          <View style={{ flex: 1 }}>
            {last ? done ? <Button title="View my progress" onPress={() => navigate({ name: 'profile' })} /> :
              <Button title="Submit practice set" onPress={submit} disabled={locked} busy={busy} /> :
              <Button title="Next question" disabled={locked} onPress={() => select(index + 1)} />}
          </View>
        </View>}
    </View>
  </View>;
}

function NextStep({ label, action, disabled }: { label: string; action: () => void; disabled: boolean }) {
  const { colors: c } = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={action}
    style={({ pressed }) => ({ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 4, opacity: pressed || disabled ? 0.6 : 1 })}>
    <Text style={{ fontWeight: '600', color: c.teal, fontSize: 15 }}>{label}</Text>
    <Ionicons name="arrow-forward" size={16} color={c.teal} />
  </Pressable>;
}
