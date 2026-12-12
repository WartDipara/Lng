import { questionTitle } from '../../src/question-display.ts';
import React, { useEffect, useMemo, useState } from 'react';
import { AppState, FlatList, Image, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Button, Card, Heading, Empty, useUI } from '../components/UI';
import { useTheme } from '../theme';
import { completeAnswer, activityDays, localDateKey } from '../../src/practice-session.ts';
import { scopeFilter, studyPlan } from '../study-plan.ts';
import { unfinishedLearningTargets } from '../../src/word-learning.ts';
import type { ScreenProps, StartStudy } from '../routes';

export function TodayScreen({ engine, navigate, start }: ScreenProps & { start: StartStudy }) {
  const ui = useUI(); const { colors: c, isDark } = useTheme();
  const [now, setNow] = useState(() => new Date());
  const { width, fontScale } = useWindowDimensions();
  const narrow = width / fontScale < 355;
  const artWidth = Math.min(267, (Math.min(620, width) - 36) * (narrow ? 0.61 : 0.68));
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30000);
    const sub = AppState.addEventListener('change', state => { if (state === 'active') setNow(new Date()); });
    return () => { clearInterval(timer); sub.remove(); };
  }, []);
  const { limit, learned, next, due, answered } = useMemo(() => studyPlan(engine, now), [engine.user, engine.words, now]);
  // Unfinished stages belong to the original revision and do not use another
  // new-word slot, even after an update or when the daily goal has been met.
  const paused = useMemo(() => {
    const matches = scopeFilter(engine);
    return unfinishedLearningTargets(engine.user).filter(t => engine.targetExists(t) && matches(t));
  }, [engine.user, engine.words]);
  const guided = useMemo(() => due.filter(t => t.kind === 'sense').concat(next), [due, next]);
  const activity = useMemo(() => activityDays(engine.user), [engine.user]);
  const mistakes = engine.user.mistakes.filter(m => !m.mastered).length;
  const unfinished = engine.user.practiceSessions?.find(s => !s.submittedAt);
  const completed = unfinished?.items.filter(i => completeAnswer(i.question, i.answer)).length ?? 0;
  const primary = paused.length ? 'Resume guided study' : due.length ? 'Review ' + due.length + (due.length === 1 ? ' item' : ' items')
    : next.length ? 'Learn new words' : !limit ? 'Set a daily goal' : 'Browse words';
  const week = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(now); date.setDate(date.getDate() - (now.getDay() + 6) % 7 + i);
    return { label: date.toLocaleDateString('en', { weekday: 'short' }), date, done: activity.has(localDateKey(date)) };
  });
  return <ScrollView contentContainerStyle={[ui.page, { gap: 21 }]}>
    <View style={{ borderRadius: 23, backgroundColor: c.sky, overflow: 'hidden' }}>
      <View style={{ minHeight: narrow ? 142 : 159, paddingLeft: 20, justifyContent: 'center', paddingVertical: 15 }}>
        <Image source={isDark ? require('../../assets/coast-night.png') : require('../../assets/coast-day.png')}
          accessible={false} resizeMode="contain" style={{ position: 'absolute', right: 0, bottom: 0, width: artWidth, height: artWidth * 164 / 280 }} />
        <View style={{ gap: 4, alignSelf: 'flex-start', maxWidth: '56%' }}>
          <Text style={{ ...ui.body, fontWeight: '600', fontSize: 15, color: c.teal }}>Daily goal</Text>
          <Text style={{ color: c.ink, fontSize: narrow ? 33 : 42, fontWeight: '700', letterSpacing: -1 }} adjustsFontSizeToFit numberOfLines={1}>
            {learned}<Text style={{ fontSize: 22, fontWeight: '500', color: c.text }}> / {limit}</Text>
          </Text>
          <Text style={{ ...ui.small, color: c.text }}>{!limit ? 'Goal paused' : learned >= limit ? 'Goal reached' : 'New meanings'}</Text>
          <View style={{ width: narrow ? 82 : 103, height: 6, backgroundColor: isDark ? '#405E68' : '#B6DCD4', borderRadius: 4, marginTop: 5 }}
            accessibilityRole="progressbar" accessibilityLabel="New meanings today" accessibilityValue={{ min: 0, max: limit || 1, now: Math.min(limit, learned) }}>
            <View style={{ width: `${Math.min(100, limit ? learned * 100 / limit : 0)}%`, backgroundColor: c.teal, borderRadius: 4, height: 6 }} />
          </View>
        </View>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={primary} onPress={() => paused.length ? start(paused, 'guided') : due.length ? start(due) : next.length ? start(next) : navigate({ name: limit ? 'words' : 'library' })}
        style={({ pressed }) => ({ backgroundColor: c.teal, paddingHorizontal: 19, minHeight: 56, gap: 12, flexDirection: 'row', alignItems: 'center', opacity: pressed ? 0.8 : 1 })}>
        <Ionicons name={due.length ? 'refresh' : 'book-outline'} size={21} color={c.onAccent} />
        <Text style={{ ...ui.body, color: c.onAccent, flex: 1, fontWeight: '600' }}>{primary}</Text>
        <Ionicons name="arrow-forward" size={22} color={c.onAccent} />
      </Pressable>
    </View>
    {!paused.length && !due.length && !!limit && learned < limit && !next.length && <Text style={ui.small}>You’ve studied all available cards in this selection. Change your study topics in Library to see more.</Text>}
    <View style={{ gap: 11 }}>
      <View style={[ui.row, { justifyContent: 'space-between' }]}><Text style={ui.h2}>{now.toLocaleDateString('en', { month: 'long', year: 'numeric' })}</Text><Text style={ui.small}>{week.filter(day => day.done).length} / 7 days active</Text></View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        {week.map(({ date, label, done }) => {
          const today = date.getDay() === now.getDay();
          return <View key={label} accessible accessibilityLabel={date.toDateString() + (done ? ', active' : ', no activity')} style={{ alignItems: 'center', gap: 6, flex: 1 }}>
            <Text style={[ui.small, today && { color: c.teal, fontWeight: '700' }]}>{label}</Text>
            <View style={{ width: narrow ? 30 : 35, aspectRatio: 1, borderRadius: 22, backgroundColor: done ? c.teal : today ? c.paleTeal : c.blue, borderWidth: today ? 1.5 : 0, borderColor: c.teal, alignItems: 'center', justifyContent: 'center' }}>
              {done ? <Ionicons name="checkmark" size={19} color={c.onAccent} /> : <Text style={[ui.small, { color: today ? c.teal : c.text, fontWeight: '600' }]} maxFontSizeMultiplier={1.35}>{date.getDate()}</Text>}
            </View>
          </View>;
        })}
      </View>
    </View>
    <View style={{ gap: 6 }}>
      <Text style={ui.h2}>Study tools</Text>
      <Action icon="pencil" tone="violet" title={unfinished ? 'Resume practice' : 'Use of English'} text={unfinished ? `${completed} of ${unfinished.items.length} answered` : `${answered} answered today`} onPress={() => navigate(unfinished ? { name: 'practice-session', id: unfinished.id } : { name: 'practice' })} />
      {!paused.length && !!guided.length && <Action icon="layers-outline" tone="teal" title="Guided study" text="Four steps from meaning to spelling" onPress={() => start(guided.slice(0, 10), 'guided')} />}
      <Action icon="bookmarks-outline" tone="gold" title="Mistake notebook" text={mistakes ? `${mistakes} to revisit` : 'No mistakes to revisit'} onPress={() => navigate({ name: 'mistakes' })} />
      <Action icon="calendar-outline" tone="teal" title="Review schedule" text={due.length ? `${due.length} due now` : 'All caught up'} onPress={() => navigate({ name: 'reviews' })} />
      {!!paused.length && !!due.length && <Button title="Review due items" secondary onPress={() => start(due)} />}
      {!!(paused.length || due.length) && !!next.length && <Button title="Learn new words" secondary onPress={() => start(next)} />}
    </View>
  </ScrollView>;
}

function Action({ icon, tone, title, text, onPress }: { icon: React.ComponentProps<typeof Ionicons>['name']; tone: 'teal' | 'gold' | 'violet'; title: string; text: string; onPress: () => void }) {
  const ui = useUI(); const { colors: c } = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityHint={text} onPress={onPress}
    style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 13, paddingVertical: 10, opacity: pressed ? 0.65 : 1 })}>
    <View style={{ width: 44, height: 44, borderRadius: 15, backgroundColor: tone === 'teal' ? c.paleTeal : tone === 'gold' ? c.sand : c.lilac, alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name={icon} color={c[tone]} size={22} />
    </View>
    <View style={{ flex: 1 }}><Text style={{ ...ui.body, fontWeight: '600', color: c.ink }}>{title}</Text><Text style={ui.small}>{text}</Text></View>
    <Ionicons name="chevron-forward" color={c.muted} size={19} />
  </Pressable>;
}

export function ReviewsScreen({ engine, openTarget }: ScreenProps) {
  const ui = useUI();
  const reviews = useMemo(() => {
    const matches = scopeFilter(engine);
    return engine.user.reviews.filter(r => matches(r.target)).sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
  }, [engine.user, engine.words]);
  return <FlatList data={reviews} contentContainerStyle={ui.page} initialNumToRender={6} windowSize={5}
    keyExtractor={r => JSON.stringify(r.target)}
    ListHeaderComponent={<Heading title="Review schedule" subtitle={reviews.length + ' scheduled'} />}
    ListEmptyComponent={<Empty title="No scheduled reviews" text="Practise spelling or answer a question to start your schedule." />}
    renderItem={({ item }) => <ReviewRow engine={engine} review={item} onPress={() => openTarget(item.target)} />} />;
}
function ReviewRow({ engine, review, onPress }: { engine: ScreenProps['engine']; review: ScreenProps['engine']['user']['reviews'][number]; onPress: () => void }) {
  const ui = useUI(); const { colors: c } = useTheme();
  const [title, setTitle] = React.useState('Opening content…');
  React.useEffect(() => { let active = true; (async () => {
    const label = review.target.kind === 'question' ? await engine.question(review.target.id, review.target.revision).then(q => q && questionTitle(q)) : (await engine.sense(review.target.id, review.target.revision))?.word.headword;
    if (active) setTitle(label ?? 'Content unavailable');
  })().catch(() => active && setTitle('Content unavailable')); return () => { active = false; }; }, [review.target.id, review.target.revision]);
  const due = Date.parse(review.dueAt) <= Date.now();
  return <Card><Text style={ui.h2}>{title}</Text><Text style={{ ...ui.small, color: due ? c.teal : c.muted }}>{due ? 'Ready to review' : `Next review: ${new Date(review.dueAt).toLocaleString('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`}</Text><Button title="Practise now" secondary onPress={onPress} disabled={!engine.targetExists(review.target)} /></Card>;
}
