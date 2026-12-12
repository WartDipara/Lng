import { PracticeSessionScreen } from './mobile/screens/PracticeSession';
import { ProfileScreen } from './mobile/screens/Profile';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Keyboard, KeyboardAvoidingView, Modal, ScrollView, useWindowDimensions, Platform, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import Ionicons from '@expo/vector-icons/Ionicons';
import { StudyEngine, type BootProgress } from './mobile/engine';
import Constants from 'expo-constants';
import { io } from './mobile/storage/io';
import { bundle } from './mobile/storage/bundle';
import type { MainTab, Route, ScreenProps, StartStudy } from './mobile/routes';
import { TodayScreen, ReviewsScreen } from './mobile/screens/Today';
import { WordsScreen } from './mobile/screens/Words';
import { WordDetail, wordBackground } from './mobile/screens/WordDetail';
import { PracticeScreen, QuestionScreen } from './mobile/screens/Practice';
import { NotebookScreen, NoteEditor, MistakesScreen } from './mobile/screens/Notebook';
import { LibraryScreen } from './mobile/screens/Library';
import { Button, Card, useUI } from './mobile/components/UI';
import { ThemeProvider, useTheme, type Colors } from './mobile/theme';
import type { Target } from './src/types.ts';

const tabs: { name: MainTab; label: string; icon: React.ComponentProps<typeof Ionicons>['name'] }[] = [
  { name: 'today', label: 'Today', icon: 'sunny-outline' }, { name: 'words', label: 'Words', icon: 'book-outline' },
  { name: 'practice', label: 'Practice', icon: 'create-outline' }, { name: 'notebook', label: 'Notebook', icon: 'journal-outline' }, { name: 'profile', label: 'Profile', icon: 'person-outline' },
];
const titles: Record<MainTab, string> = {
  today: 'Today', words: 'Words', practice: 'Use of English', notebook: 'Notebook', profile: 'My progress', library: 'Library',
};
export default function App() { return <SafeAreaProvider><ThemeProvider><StudyApp /></ThemeProvider></SafeAreaProvider>; }
function StudyApp() {
  const { colors: c, isDark, setMode } = useTheme(); const ui = useUI(); const styles = useMemo(() => createStyles(c), [c]);
  const [engine] = useState(() => new StudyEngine(io, bundle));
  const [loaded, setLoaded] = useState(false); const [bootError, setBootError] = useState('');
  const [bootProgress, setBootProgress] = useState<BootProgress>({ phase: 'Opening bundled library', completed: 0, total: 1 });
  const [bootSeconds, setBootSeconds] = useState(0);
  const bootStarted = useRef(Date.now());
  const bootBusy = useRef(false);
  const bootEvents = useRef<string[]>([]);
  const [stack, setStack] = useState<Route[]>([{ name: 'today' }]);
  const route = stack[stack.length - 1];
  const tab = stack[0].name as MainTab;
  const { width } = useWindowDimensions();
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setTyping(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setTyping(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  const [, setVersion] = useState(0); const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 2400);
    return () => clearTimeout(timer);
  }, [notice]);
  const [pending, setPending] = useState<Route | 'back'>(); const dirty = useRef(false);
  const session = useRef<Target[]>([]);
  const sessionDepth = useRef(1);
  const exercise = useRef<'assemble' | 'recall' | undefined>(undefined);
  const [position, setPosition] = useState(0);
  const opening = useRef(false);
  const navVersion = useRef(0);
  const refresh = () => setVersion(v => v + 1);
  function diagnostics(error = bootError) {
    return `English in Practice ${Constants.expoConfig?.version ?? 'unknown'}\n${Platform.OS} ${Platform.Version}\nStartup: ${Math.round((Date.now() - bootStarted.current) / 1000)}s\n${bootEvents.current.join('\n')}\n${error}`;
  }
  async function initialize() {
    if (bootBusy.current) return;
    bootBusy.current = true; bootStarted.current = Date.now(); bootEvents.current = [];
    setBootSeconds(0); setBootError('');
    try {
      await engine.initialize(progress => {
        setBootProgress(progress);
        bootEvents.current.push(`${Math.round((Date.now() - bootStarted.current) / 1000)}s ${progress.phase}: ${progress.completed}/${progress.total}`);
        if (bootEvents.current.length > 12) bootEvents.current.shift();
      });
      setLoaded(true);
      void io.write('startup-diagnostics.json', diagnostics('')).catch(() => {});
      if (engine.recovered) setMessage('Recovered your last intact saved data.');
    } catch (e) {
      const error = (e as Error).message; setBootError(error);
      void io.write('startup-diagnostics.json', diagnostics(error)).catch(() => {});
    } finally { bootBusy.current = false; }
  }
  useEffect(() => { initialize(); }, []);
  useEffect(() => {
    if (loaded || bootError) return;
    const timer = setInterval(() => setBootSeconds(Math.floor((Date.now() - bootStarted.current) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [loaded, bootError]);
  function go(next: Route | 'back', forced = false) {
    if (dirty.current && !forced) { setPending(next); return; }
    navVersion.current++;
    setNotice('');
    dirty.current = false;
    if (next === 'back') {
      if (stack.length <= sessionDepth.current + 1) { session.current = []; setPosition(0); }
      setStack(previous => previous.length > 1 ? previous.slice(0, -1) : [{ name: 'today' }]);
    } else if (tabs.some(t => t.name === next.name)) {
      session.current = []; setPosition(0);
      setStack([next]);
    } else {
      const replace = forced || (next.name === 'practice-session' && route.name === 'practice-session');
      setStack(previous => [...(replace ? previous.slice(0, -1) : previous), next]);
    }
  }
  function back() { go('back'); }
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (stack.length === 1 && tab === 'today') return false;
      back(); return true;
    });
    return () => sub.remove();
  }, [stack]);
  async function openTarget(target: Target, batch?: Target[], step = 0) {
    if (opening.current) return;
    const version = navVersion.current;
    opening.current = true;
    try {
      let next: Route;
      if (target.kind === 'question') next = { name: 'question', id: target.id, revision: target.revision };
      else {
        const found = await engine.sense(target.id, target.revision);
        if (!found) throw new Error('This meaning is unavailable. Import its original content pack.');
        const introduce = !!batch && !exercise.current && !engine.user.attempts.some(a => a.target.kind === 'sense' && a.target.id === target.id);
        next = { name: 'word', id: found.word.id, revision: found.word.revision, senseId: target.id, study: true, introduce, assemble: !!batch && exercise.current === 'assemble' };
      }
      if (version !== navVersion.current) return;
      if (batch) {
        session.current = batch; setPosition(step);
        // Replace the last exercise. Back exits study instead of replaying old tests.
        setStack(previous => [...(step ? previous.slice(0, -1) : previous), next]);
      } else go(next);
    } catch (e) { setMessage((e as Error).message); }
    finally { opening.current = false; }
  }
  const start: StartStudy = (targets, mode) => {
    if (!targets.length || opening.current) return;
    sessionDepth.current = stack.length;
    exercise.current = mode;
    void openTarget(targets[0], targets);
  };
  async function next() {
    if (position + 1 < session.current.length) await openTarget(session.current[position + 1], session.current, position + 1);
    else { back(); setNotice('Session complete. Progress saved.'); }
  }
  const props: ScreenProps = { engine, refresh, navigate: go, notify: setMessage, announce: setNotice, openTarget: target => openTarget(target) };
  function renderPage(route: Route, depth: number) {
    const isSession = depth === sessionDepth.current && session.current.length > 0;
    let screen: React.ReactNode;
    const key = 'id' in route ? `${route.name}:${route.id}:${'revision' in route ? route.revision ?? 'latest' : ''}${route.name === 'word' ? `:${route.senseId ?? ''}:${route.study ?? false}` : ''}` : route.name === 'note' ? `note:${route.note?.id ?? 'new'}` : route.name;
    if (route.name === 'today') screen = <TodayScreen {...props} start={start} />;
    else if (route.name === 'words') screen = <WordsScreen {...props} start={start} />;
    else if (route.name === 'word') screen = <WordDetail {...props} route={route} back={back} progress={isSession ? { current: position + 1, total: session.current.length } : undefined} onNext={isSession ? next : undefined} />;
    else if (route.name === 'practice') screen = <PracticeScreen {...props} start={start} />;
    else if (route.name === 'question') screen = <QuestionScreen {...props} route={route} onNext={isSession ? next : undefined} />;
    else if (route.name === 'practice-session') screen = <PracticeSessionScreen {...props} start={start} sessionId={route.id} onDirtyChange={value => { dirty.current = value; }} />;
    else if (route.name === 'profile') screen = <ProfileScreen {...props} />;
    else if (route.name === 'notebook') screen = <NotebookScreen {...props} />;
    else if (route.name === 'note') screen = <NoteEditor {...props} route={route} onDirtyChange={v => { dirty.current = v; }} onSaved={() => { dirty.current = false; go('back', true); }} />;
    else if (route.name === 'mistakes') screen = <MistakesScreen {...props} />;
    else if (route.name === 'reviews') screen = <ReviewsScreen {...props} />;
    else screen = <LibraryScreen {...props} onDirtyChange={value => { dirty.current = value; }} />;
    return <React.Fragment key={key}>{screen}</React.Fragment>;
  }
  const isMain = stack.length === 1;
  const focused = route.name === 'library' || route.name === 'practice-session' || route.name === 'question' || route.name === 'note' || (route.name === 'word' && !!route.study);
  const showCount = session.current.length > 0 && stack.length === 2;
  const startup = <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 30, gap: 18, alignItems: 'center' }}>
    <Text style={ui.title}>English in Practice</Text>{bootError ? <><Text style={ui.body}>{bootError}</Text><Button title="Try again" onPress={initialize} /></> : <><ActivityIndicator size="large" color={c.teal} /><Text style={ui.body}>Opening your offline library…</Text></>}
    <Text accessibilityLiveRegion="polite" style={ui.body}>{bootProgress.phase}</Text>
    <Text style={ui.small}>{bootProgress.completed.toLocaleString('en')} / {bootProgress.total.toLocaleString('en')} · {bootSeconds}s</Text>
    <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: bootProgress.total, now: bootProgress.completed }} style={{ width: '100%', height: 7, borderRadius: 4, backgroundColor: c.line }}><View style={{ width: `${Math.min(100, bootProgress.completed / Math.max(1, bootProgress.total) * 100)}%`, height: 7, borderRadius: 4, backgroundColor: c.teal }} /></View>
    {(!!bootError || bootSeconds >= 30) && <><Text style={ui.small}>Taking longer than expected? Share these startup details to help identify the slow step.</Text><Button title="Share startup details" secondary onPress={() => Share.share({ message: diagnostics() }).catch(e => setMessage(e.message))} /></>}
  </ScrollView>;
  const wordPage = loaded && route.name === 'word';
  return <SafeAreaView style={{ flex: 1, backgroundColor: c.background }}>
    {wordPage && <View pointerEvents="none" style={[StyleSheet.absoluteFill, wordBackground(isDark)]} />}
    <StatusBar style={isDark ? 'light' : 'dark'} />
    {loaded && !wordPage && <View style={[styles.header, isMain && { minHeight: 64 }]}>
      {!isMain ? <Pressable accessibilityRole="button" accessibilityLabel="Go back" onPress={back} style={styles.back}>
        <Ionicons name="chevron-back" size={22} color={c.ink} /><Text style={ui.body}>{showCount ? 'End session' : 'Back'}</Text>
      </Pressable> : <Text accessibilityRole="header" adjustsFontSizeToFit numberOfLines={1} style={[ui.title, { flex: 1, fontSize: width < 365 ? 26 : 30 }]}>{titles[tab]}</Text>}
      {showCount && <Text style={{ ...ui.body, color: c.teal, fontWeight: '600' }}>{position + 1} / {session.current.length}</Text>}
      <View style={{ flexDirection: 'row' }}>
        {isMain && <Pressable accessibilityRole="button" accessibilityLabel="Study settings and backups" onPress={() => go({ name: 'library' })} style={styles.toolbarButton}>
          <Ionicons name="options-outline" size={22} color={c.ink} />
        </Pressable>}
        <Pressable accessibilityRole="button" accessibilityLabel={isDark ? 'Switch to light theme' : 'Switch to dark theme'} onPress={() => setMode(isDark ? 'light' : 'dark')} style={styles.toolbarButton}>
          <Ionicons name={isDark ? 'sunny-outline' : 'moon-outline'} size={21} color={c.ink} />
        </Pressable>
      </View>
    </View>}
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'web' ? undefined : 'padding'}>
      {!loaded ? startup : stack.map((page, depth) => {
        const visible = depth === stack.length - 1;
        // Keep the caller mounted so Back restores its exact filters, scroll and draft.
        return <View key={depth} style={{ flex: 1, display: visible ? 'flex' : 'none' }}
          accessibilityElementsHidden={!visible} importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}>
          {renderPage(page, depth)}
        </View>;
      })}
    </KeyboardAvoidingView>
    {loaded && !focused && !typing && <View style={styles.tabs}>{tabs.map(t => {
      const selected = tab === t.name;
      return <Pressable accessibilityRole="tab" accessibilityState={{ selected }} accessibilityLabel={t.label} key={t.name}
        onPress={() => { if (!selected || !isMain) go({ name: t.name }); }} style={({ pressed }) => [styles.tab, pressed && { opacity: 0.6 }]}>
        <View style={{ paddingHorizontal: 13, paddingVertical: 4, borderRadius: 22, backgroundColor: selected ? c.paleTeal : 'transparent' }}>
          <Ionicons name={t.icon} size={22} color={selected ? c.teal : c.muted} />
        </View>
        <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.3} style={{ fontSize: width < 360 ? 11 : 12, color: selected ? c.teal : c.muted, fontWeight: selected ? '700' : '500' }}>{t.label}</Text>
      </Pressable>;
    })}</View>}
    {!!notice && !message && <View pointerEvents="none" style={{ position: 'absolute', bottom: focused ? 80 : 96, alignSelf: 'center', backgroundColor: c.hero, borderRadius: 16, paddingHorizontal: 17, paddingVertical: 10, maxWidth: '90%' }}>
      <Text accessibilityLiveRegion="polite" style={[ui.body, { color: c.heroText }]}>{notice}</Text>
    </View>}
    <Modal visible={!!message} transparent animationType="none" onRequestClose={() => setMessage('')}><View style={styles.scrim}><Card style={{ width: '100%', maxWidth: 460 }}><Text accessibilityLiveRegion="polite" style={ui.body}>{message}</Text><Button title="Got it" onPress={() => setMessage('')} /></Card></View></Modal>
    <Modal visible={!!pending} transparent animationType="none" onRequestClose={() => setPending(undefined)}><View style={styles.scrim}><Card style={{ width: '100%', maxWidth: 460 }}><Text style={ui.h2}>Keep your draft?</Text><Text style={ui.body}>Some changes have not been saved yet.</Text><Button title="Keep editing" onPress={() => setPending(undefined)} /><Button title="Discard changes" secondary danger onPress={() => { const destination = pending!; dirty.current = false; setPending(undefined); go(destination, true); }} /></Card></View></Modal>
  </SafeAreaView>;
}
const createStyles = (c: Colors) => StyleSheet.create({
  header: { minHeight: 54, paddingLeft: 18, paddingRight: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', width: '100%', maxWidth: 620, alignSelf: 'center' },
  toolbarButton: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  back: { flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: 4 },
  tabs: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: c.line, backgroundColor: c.paper, paddingVertical: 7 },
  tab: { flex: 1, minHeight: 50, justifyContent: 'center', alignItems: 'center', gap: 3 },
  scrim: { flex: 1, backgroundColor: c.scrim, justifyContent: 'center', alignItems: 'center', padding: 24 },
});
