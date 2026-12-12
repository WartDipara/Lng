import React, { useMemo, useState } from 'react';
import { Linking, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import app from '../../app.json' with { type: 'json' };
import { Button, Card, Disclosure, useUI } from '../components/UI';
import { useTheme } from '../theme';
import { activityDays, localDateKey, sessionSummary } from '../../src/practice-session.ts';
import type { ScreenProps } from '../routes';

type Result = ReturnType<typeof sessionSummary> & { id: string; submittedAt: string };
const shortDate = (date: Date) => date.toLocaleDateString('en', { month: 'short', day: 'numeric' });

export function ProfileScreen({ engine, navigate, notify }: ScreenProps) {
  const ui = useUI(); const { colors: c } = useTheme();
  const [shown, setShown] = useState(5);
  const stats = useMemo(() => {
    const results: Result[] = [];
    const setAttempts = new Set<string>();
    let correct = 0, total = 0, individual = 0, individualCorrect = 0;
    for (const session of engine.user.practiceSessions ?? []) {
      if (!session.submittedAt) continue;
      const result = sessionSummary(session);
      correct += result.correct;
      total += result.total;
      results.push({ id: session.id, submittedAt: session.submittedAt, ...result });
      for (const item of session.items) if (item.attemptId) setAttempts.add(item.attemptId);
    }
    const words = new Set<string>();
    for (const attempt of engine.user.attempts) {
      if (attempt.target.kind === 'sense') words.add(attempt.target.id);
      else if (!setAttempts.has(attempt.id)) {
        individual++;
        if (attempt.score === attempt.maxScore) individualCorrect++;
      }
    }
    results.sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt));
    return { correct, total, results, individual, individualCorrect, meanings: words.size, days: activityDays(engine.user) };
  }, [engine.user]);
  const { results, total, correct, days } = stats;
  const openSet = (id: string) => navigate({ name: 'practice-session', id });
  return <ScrollView contentContainerStyle={[ui.page, { gap: 18 }]}>
    <View style={{ backgroundColor: c.sky, borderRadius: 20, paddingVertical: 18, flexDirection: 'row' }}>
      {[[days.size, 'Active days'], [stats.meanings, 'Meanings'], [results.length, 'Sets']].map(([value, label], index) =>
        <View key={label} style={{ flex: 1, borderLeftWidth: index ? 1 : 0, borderColor: c.line, gap: 2, paddingHorizontal: 4, alignItems: 'center' }}>
          <Text style={{ color: c.teal, fontSize: 27, fontWeight: '700' }} numberOfLines={1} adjustsFontSizeToFit>{value.toLocaleString()}</Text>
          <Text style={[ui.small, { color: c.text, textAlign: 'center' }]}>{label}</Text>
        </View>)}
    </View>
    <Card>
      <View style={[ui.row, { justifyContent: 'space-between' }]}>
        <Text style={ui.h2}>Practice accuracy</Text>
        {!!total && <Text style={{ color: c.teal, fontWeight: '700', fontSize: 26 }}>{Math.round(correct * 100 / total)}%</Text>}
      </View>
      {total ? <>
        <Text style={ui.small}>{correct}/{total} correct · Blanks count in the total</Text>
        <AccuracyChart results={results.slice(0, 30).reverse()} open={openSet} />
      </> : <>
        <Text style={ui.subtitle}>Finish a set to see your trend.</Text>
        <Button title="Go to practice" onPress={() => navigate({ name: 'practice' })} />
      </>}
      {!!stats.individual && <Text style={ui.small}>Single questions · {stats.individualCorrect}/{stats.individual} correct ({Math.round(stats.individualCorrect * 100 / stats.individual)}%)</Text>}
    </Card>
    <Heatmap days={days} />
    <Pressable accessibilityRole="button" accessibilityLabel="Open library and backups" onPress={() => navigate({ name: 'library' })}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 13, opacity: pressed ? 0.6 : 1, paddingVertical: 4 })}>
      <View style={{ padding: 12, borderRadius: 15, backgroundColor: c.lilac }}><Ionicons name="folder-open-outline" color={c.violet} size={23} /></View>
      <Text style={[ui.body, { flex: 1, color: c.ink, fontWeight: '600' }]}>Library &amp; backups</Text>
      <Ionicons name="chevron-forward" size={20} color={c.muted} />
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel="App updates" onPress={() => navigate({ name: 'updates' })}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 13, opacity: pressed ? 0.6 : 1, paddingVertical: 4 })}>
      <View style={{ padding: 12, borderRadius: 15, backgroundColor: c.paleTeal }}><Ionicons name="download-outline" color={c.teal} size={23} /></View>
      <Text style={[ui.body, { flex: 1, color: c.ink, fontWeight: '600' }]}>App updates</Text>
      <Text style={ui.small}>v{app.expo.version}</Text>
      <Ionicons name="chevron-forward" size={20} color={c.muted} />
    </Pressable>
    {!!results.length && <View>
      <Text style={[ui.h2, { marginBottom: 4 }]}>Practice history</Text>
      {results.slice(0, shown).map(result => <Pressable key={result.id} accessibilityRole="button" accessibilityLabel="Review this set"
        accessibilityHint={shortDate(new Date(result.submittedAt)) + ', ' + result.accuracy + '% correct'} onPress={() => openSet(result.id)}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 13, borderBottomWidth: 1, borderColor: c.line, opacity: pressed ? 0.6 : 1 })}>
        <Text style={{ color: c.teal, fontSize: 18, fontWeight: '700' }}>{result.accuracy}%</Text>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[ui.subtitle, { color: c.ink, fontWeight: '600' }]}>{new Date(result.submittedAt).toLocaleString('en', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</Text>
          <Text style={ui.small}>{result.correct}/{result.total} correct · {result.unanswered} blank</Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={c.muted} />
      </Pressable>)}
      {shown < results.length && <View style={{ marginTop: 12 }}><Button title="Show older sets" secondary onPress={() => setShown(shown + 10)} /></View>}
    </View>}
    <Disclosure title="Device & manual updates">
      <Text style={ui.body}>{engine.user.profile?.name ?? 'My learning'} · v{app.expo.version}</Text>
      <Text selectable style={ui.small}>Local ID · {engine.user.profile?.id}</Text>
      <Text style={ui.small}>Export a backup before changing phones. Uninstalling or clearing storage removes your records.</Text>
      <Text style={ui.body}>Install the new APK over this app. If Android blocks an update, keep this installation and back up first.</Text>
      <Button title="Open GitHub Releases" secondary onPress={() => {
        void Linking.openURL('https://github.com/WartDipara/Lng/releases/latest').catch(() => notify('Could not open GitHub. Check your internet connection.'));
      }} />
    </Disclosure>
  </ScrollView>;
}

function AccuracyChart({ results, open }: { results: Result[]; open: (id: string) => void }) {
  const ui = useUI(); const { colors: c } = useTheme();
  const [width, setWidth] = useState(180);
  const [selectedId, setSelectedId] = useState<string>();
  const selected = results.find(r => r.id === selectedId) ?? results[results.length - 1];
  const point = (i: number) => ({
    x: results.length === 1 ? width / 2 : 7 + (width - 14) * i / (results.length - 1),
    y: 10 + (100 - results[i].accuracy),
  });
  return <View style={{ gap: 6 }}>
    <View style={{ flexDirection: 'row', gap: 7 }}>
      <View style={{ height: 120, justifyContent: 'space-between', alignItems: 'flex-end' }}>
        {[100, 50, 0].map(value => <Text key={value} style={ui.small} maxFontSizeMultiplier={1.15}>{value}%</Text>)}
      </View>
      <Pressable onLayout={e => setWidth(e.nativeEvent.layout.width)} accessibilityRole="adjustable" accessibilityLabel="Practice set accuracy"
        accessibilityValue={{ text: shortDate(new Date(selected.submittedAt)) + ', ' + selected.accuracy + '%' }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={e => {
          const next = results.indexOf(selected) + (e.nativeEvent.actionName === 'increment' ? 1 : -1);
          if (results[next]) setSelectedId(results[next].id);
        }}
        onPress={e => {
          const fraction = Math.max(0, Math.min(1, (e.nativeEvent.locationX - 7) / Math.max(1, width - 14)));
          setSelectedId(results[Math.round(fraction * (results.length - 1))].id);
        }}
        style={{ flex: 1, height: 120 }}>
        <View pointerEvents="none" style={{ flex: 1 }}>
          {[10, 60, 110].map(top => <View key={top} style={{ position: 'absolute', left: 0, right: 0, top, height: 1, backgroundColor: c.line }} />)}
          {results.slice(1).map((end, i) => {
            const a = point(i), b = point(i + 1), length = Math.hypot(b.x - a.x, b.y - a.y);
            return <View key={end.id} style={{ position: 'absolute', left: (a.x + b.x - length) / 2, top: (a.y + b.y) / 2 - 1, width: length, height: 2, backgroundColor: c.teal, transform: [{ rotate: Math.atan2(b.y - a.y, b.x - a.x) + 'rad' }] }} />;
          })}
          {results.map((result, i) => {
            const p = point(i), radius = result === selected ? 6 : 3;
            return <View key={result.id} style={{ position: 'absolute', left: p.x - radius, top: p.y - radius, width: radius * 2, height: radius * 2, borderRadius: radius, backgroundColor: result === selected ? c.violet : c.teal }} />;
          })}
        </View>
      </Pressable>
    </View>
    {results.length > 1 && <View style={[ui.row, { justifyContent: 'space-between', paddingLeft: 38 }]}>
      <Text style={ui.small}>{shortDate(new Date(results[0].submittedAt))}</Text>
      <Text style={ui.small}>{shortDate(new Date(results[results.length - 1].submittedAt))}</Text>
    </View>}
    <Text style={ui.small}>{results.length === 1 ? 'First set' : 'Tap a point · Last ' + results.length + ' sets'}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel="Review selected set" onPress={() => open(selected.id)}
      style={({ pressed }) => ({ backgroundColor: c.lilac, paddingHorizontal: 12, paddingVertical: 8, minHeight: 48, gap: 8, flexDirection: 'row', alignItems: 'center', borderRadius: 12, opacity: pressed ? 0.65 : 1 })}>
      <Text style={[ui.subtitle, { flex: 1, color: c.violet, fontWeight: '600' }]}>{shortDate(new Date(selected.submittedAt))} · {selected.correct}/{selected.total} correct</Text>
      <Text style={[ui.body, { color: c.violet, fontWeight: '700' }]}>{selected.accuracy}%</Text>
      <Ionicons name="chevron-forward" size={16} color={c.violet} />
    </Pressable>
  </View>;
}

function Heatmap({ days }: { days: Map<string, number> }) {
  const ui = useUI(); const { colors: c, isDark } = useTheme();
  const { width } = useWindowDimensions();
  const palette = isDark ? [c.line, '#326F60', '#43AC8E', '#85E9C8'] : [c.blue, '#A8DFCD', '#46AC90', c.teal];
  const today = new Date();
  const start = new Date(today);
  start.setHours(12, 0, 0, 0);
  start.setDate(start.getDate() - (start.getDay() + 6) % 7 - 84);
  let active = 0;
  const weeks = Array.from({ length: 13 }, (_, week) => Array.from({ length: 7 }, (_, weekday) => {
    const date = new Date(start); date.setDate(start.getDate() + week * 7 + weekday);
    const key = localDateKey(date), count = days.get(key) ?? 0;
    const future = key > localDateKey(today);
    if (count && !future) active++;
    return { key, count, future };
  }));
  const cell = Math.min(19, Math.max(8, Math.floor((width - 70 - 27 - 36) / 13)));
  return <Card>
    <View style={[ui.row, { justifyContent: 'space-between' }]}><Text style={ui.h2}>Learning activity</Text><Text style={ui.small}>{active} active {active === 1 ? 'day' : 'days'}</Text></View>
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
      <View style={{ gap: 3 }}>
        {['M', '', 'W', '', 'F', '', 'S'].map((label, i) => <Text key={i} maxFontSizeMultiplier={1.15} style={{ width: 16, height: cell, fontSize: 10, lineHeight: cell, color: c.muted }}>{label}</Text>)}
      </View>
      {weeks.map(week => <View key={week[0].key} style={{ gap: 3 }}>
        {week.map(({ key, count, future }) => <View key={key} accessible={!future} accessibilityLabel={key + ', ' + count + ' attempts'}
          style={{ width: cell, height: cell, borderRadius: 3, opacity: future ? 0 : 1, backgroundColor: palette[count >= 8 ? 3 : count >= 3 ? 2 : count ? 1 : 0] }} />)}
      </View>)}
    </View>
    <View style={[ui.row, { justifyContent: 'space-between' }]}>
      <Text style={ui.small}>Last 13 weeks</Text>
      <View style={[ui.row, { gap: 4 }]}><Text style={ui.small}>Less</Text>
        {palette.map(color => <View key={color} style={{ width: 11, height: 11, borderRadius: 3, backgroundColor: color }} />)}
        <Text style={ui.small}>More</Text>
      </View>
    </View>
  </Card>;
}
