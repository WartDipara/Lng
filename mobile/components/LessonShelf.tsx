import React, { useMemo, useRef, useState } from 'react';
import { Image, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { completeAnswer, sessionSummary } from '../../src/practice-session.ts';
import type { ScreenProps, StartStudy } from '../routes';
import { courseLessons, lastRun, senseTargets, type LessonMode } from '../lessons';
import { useTheme } from '../theme';
import { Button, useUI } from './UI';

type Icon = React.ComponentProps<typeof Ionicons>['name'];
const symbols: Record<string, Icon> = {
  'life-crossing': 'boat-outline', 'life-market': 'swap-horizontal-outline', 'life-rota': 'calendar-outline',
  'life-repairs': 'bicycle-outline', 'study-pools': 'water-outline', 'study-streets': 'bus-outline',
  'study-speech': 'chatbubbles-outline', 'study-method': 'color-palette-outline',
};

export function StudyTabs({ labels, selected, choose }: {
  labels: [string, string]; selected: number; choose: (index: number) => void;
}) {
  const { colors: c } = useTheme();
  const ui = useUI();
  return <View style={[ui.page, { paddingTop: 2, paddingBottom: 5 }]}>
    <View style={{ flexDirection: 'row', borderBottomColor: c.line, borderBottomWidth: 1 }}>
      {labels.map((label, i) => <Pressable key={label} accessibilityRole="button" accessibilityLabel={label}
        accessibilityState={{ selected: i === selected }} onPress={() => choose(i)}
        style={({ pressed }) => ({ minHeight: 48, flex: 1, paddingVertical: 9, justifyContent: 'center', alignItems: 'center',
          opacity: pressed ? 0.6 : 1, borderBottomWidth: 3, borderBottomColor: selected === i ? c.teal : 'transparent' })}>
        <Text style={{ fontSize: 16, fontWeight: i === selected ? '700' : '500', color: i === selected ? c.teal : c.muted, textAlign: 'center' }}>{label}</Text>
      </Pressable>)}
    </View>
  </View>;
}

export function LessonShelf({ engine, navigate, refresh, notify, start }: ScreenProps & { start: StartStudy }) {
  const { colors: c, isDark } = useTheme();
  const ui = useUI();
  const { width, fontScale } = useWindowDimensions();
  const stacked = width / fontScale < 308;
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const lessons = useMemo(() => courseLessons(engine.questions, engine.words), [engine.questions, engine.words]);
  const sessions = engine.user.practiceSessions ?? [];
  const unfinished = sessions.find(s => !s.submittedAt);
  const [chosen, setChosen] = useState(() => lessons.find(l => l.reading.includes(unfinished?.items[0].question.id ?? '') ||
    l.cloze.includes(unfinished?.items[0].question.id ?? ''))?.id);
  const [busy, setBusy] = useState(false);
  const lesson = lessons.find(l => l.id === chosen) ?? lessons[0];
  if (!lesson) return <Text style={[ui.body, { padding: 20 }]}>Import a lesson pack or use the question bank.</Text>;
  const artWidth = Math.min(213, (width - 44) * 0.49);
  const art = lesson.id === 'life-crossing' && !stacked;
  const words = senseTargets(engine, lesson.phrases);
  async function run(mode: LessonMode) {
    if (busy || unfinished) return;
    setBusy(true);
    try {
      const ids = lesson[mode];
      const id = await engine.startPractice(ids.length, ids, 'passage');
      refresh(); navigate({ name: 'practice-session', id });
    } catch (e) { notify((e as Error).message); }
    finally { setBusy(false); }
  }
  function option(icon: Icon, title: string, subtitle: string, act: () => void, disabled: boolean) {
    return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityHint={subtitle}
      accessibilityState={{ disabled }} onPress={act} disabled={disabled}
      style={({ pressed }) => ({ flex: stacked ? undefined : 1, minHeight: stacked ? 50 : 96, gap: stacked ? 12 : 4,
        alignItems: 'center', justifyContent: stacked ? 'flex-start' : 'center', flexDirection: stacked ? 'row' : 'column',
        paddingHorizontal: stacked ? 12 : 2, paddingVertical: 9, opacity: disabled ? 0.52 : pressed ? 0.6 : 1 })}>
      <Ionicons name={icon} color={c.teal} size={23} />
      <Text style={{ color: c.ink, flex: stacked ? 1 : undefined, fontWeight: '600', fontSize: 15 }}>{title}</Text>
      <Text style={ui.small}>{subtitle}</Text>
    </Pressable>;
  }
  const lastReading = lastRun(sessions, lesson.reading);
  const lastCloze = lastRun(sessions, lesson.cloze);
  const totals = (n: number, noun: string) => n + ' ' + noun + (n === 1 ? '' : 's');
  const score = (s: NonNullable<typeof lastReading>) => sessionSummary(s).correct + '/' + s.items.length + ' right';
  return <ScrollView ref={scroll} contentContainerStyle={[ui.page, { gap: 15 }]}>
    {unfinished && <Button title={'Resume practice · ' + unfinished.items.filter(i => completeAnswer(i.question, i.answer)).length + '/' + unfinished.items.length}
      onPress={() => navigate({ name: 'practice-session', id: unfinished.id })} />}
    <View style={{ borderRadius: 21, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line, overflow: 'hidden' }}>
      <View style={{ minHeight: 119, justifyContent: 'center', backgroundColor: c.sky, padding: 18, gap: 6 }}>
        {art && <Image source={isDark ? require('../../assets/coast-night.png') : require('../../assets/coast-day.png')}
          resizeMode="contain" accessible={false} style={{ position: 'absolute', right: 0, bottom: 0, width: artWidth, height: artWidth * 164 / 280 }} />}
        <Text style={{ color: c.teal, fontSize: 14, fontWeight: '600' }}>{lesson.level ? lesson.level + '   ·   ' : ''}
          {lesson.cloze.length ? (lesson.id.startsWith('life-') ? 'Everyday English' : lesson.id.startsWith('study-') ? 'Academic English' : 'Reading & cloze') : 'Reading'}</Text>
        <Text accessibilityRole="header" accessibilityLiveRegion="polite"
          style={[ui.title, { width: art ? '57%' : '100%', fontSize: 27, lineHeight: 33 }]}>{lesson.title}</Text>
      </View>
      <View style={{ flexDirection: stacked ? 'column' : 'row', padding: 4 }}>
        {!!lesson.reading.length && option('book-outline', 'Reading', lastReading ? score(lastReading) : totals(lesson.reading.length, 'question'), () => run('reading'), busy || !!unfinished)}
        {!!lesson.cloze.length && option('create-outline', 'Cloze', lastCloze ? score(lastCloze) : totals(lesson.cloze.length, 'gap'), () => run('cloze'), busy || !!unfinished)}
        {!!words.length && option('layers-outline', 'Build phrases', totals(words.length, 'phrase'), () => start(words, 'assemble'), busy)}
      </View>
    </View>
    <View>
      <Text style={[ui.h2, { paddingBottom: 5 }]}>All lessons</Text>
      {lessons.map(l => {
        const selected = l.id === lesson.id;
        const completed = [l.reading, l.cloze].filter(ids => lastRun(sessions, ids)).length;
        const modes = Number(!!l.reading.length) + Number(!!l.cloze.length);
        return <Pressable key={l.id} accessibilityRole="button" accessibilityLabel={l.title} accessibilityState={{ selected }}
          disabled={busy} onPress={() => { setChosen(l.id); scroll.current?.scrollTo({ y: 0, animated: !stacked }); }}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 15,
            borderBottomWidth: 1, borderColor: c.line, opacity: pressed ? 0.6 : 1 })}>
          <Ionicons name={symbols[l.id] ?? 'document-text-outline'} size={23} color={selected ? c.teal : c.muted} />
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={[ui.body, { fontWeight: '600', color: selected ? c.teal : c.ink }]}>{l.title}</Text>
            <Text style={ui.small}>{l.level ? l.level + '   ·   ' : ''}{l.cloze.length ? 'Reading & cloze' : 'Reading'}
              {completed > 0 ? '   ·   ' + completed + '/' + modes + ' done' : ''}</Text>
          </View>
          <Ionicons name={completed === modes ? 'checkmark-circle' : selected ? 'radio-button-on' : 'chevron-forward'} size={18} color={completed === modes || selected ? c.teal : c.muted} />
        </Pressable>;
      })}
    </View>
  </ScrollView>;
}
