import { useTheme } from '../theme';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Linking, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Button, Card, Disclosure, Feedback, Field, Heading, useUI } from '../components/UI';
import type { ScreenProps } from '../routes';
import { pickJson, exportJson } from '../storage/documents';
import { planImport } from '../../src/catalog.ts';
import { validatePack, validateUserState } from '../../src/validation.ts';
import type { ContentPack, Source } from '../../src/types.ts';
import { vocabularyTopics } from '../../src/vocabulary-topics.ts';
import type { Backup } from '../engine';

type Icon = React.ComponentProps<typeof Ionicons>['name'];
const appearance = [
  ['system', 'System', 'phone-portrait-outline'], ['light', 'Light', 'sunny-outline'], ['dark', 'Dark', 'moon-outline'],
] as const;
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Please try again.';

function Action({ icon, title, onPress, disabled, expanded }: {
  icon: Icon; title: string; onPress: () => void; disabled?: boolean; expanded?: boolean;
}) {
  const ui = useUI(); const { colors: c } = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ disabled, expanded }}
    disabled={disabled} onPress={onPress} style={({ pressed }) => ({ flexDirection: 'row', minHeight: 52, alignItems: 'center',
      gap: 12, paddingVertical: 6, opacity: disabled ? 0.45 : pressed ? 0.65 : 1 })}>
    <Ionicons name={icon} size={21} color={c.teal} />
    <Text style={[ui.body, { flex: 1, color: c.ink, fontWeight: '600' }]}>{title}</Text>
    <Ionicons name={expanded ? 'chevron-up' : 'chevron-forward'} size={18} color={c.muted} />
  </Pressable>;
}

export function LibraryScreen({ engine, refresh, notify, announce, onDirtyChange }: ScreenProps & { onDirtyChange: (dirty: boolean) => void }) {
  const ui = useUI(); const { colors: c, isDark, mode, setMode, error: themeError } = useTheme();
  const [busy, setBusy] = useState(false); const [progress, setProgress] = useState('');
  const [fileError, setFileError] = useState('');
  const [packs, setPacks] = useState<ContentPack[]>([]); const [summary, setSummary] = useState('');
  const [backup, setBackup] = useState<Backup>(); const [limit, setLimit] = useState(String(engine.user.settings.dailyNewLimit));
  const [tags, setTags] = useState(engine.user.settings.selectedTags);
  const [custom, setCustom] = useState('');
  const [topicsOpen, setTopicsOpen] = useState(false);
  const [packageList, setPackageList] = useState(false);
  const lock = useRef(false);
  const study = useMemo(() => {
    const cards = engine.words.filter(w => w.ready.length);
    const counts = new Map<string, number>();
    for (const word of cards) for (const tag of word.tags) counts.set(tag, (counts.get(tag) ?? 0) + word.ready.length);
    const choices = vocabularyTopics.map(t => ({ ...t, tag: 'TOPIC:' + t.id })).filter(t => counts.has(t.tag));
    return { cards, counts, choices, headwords: new Set(engine.words.map(w => w.headword)).size };
  }, [engine.words]);
  const selection = [...new Set([...tags, ...custom.split(',').map(t => t.trim()).filter(Boolean)])];
  const matches = (entry: { tags: string[] }) => !selection.length || entry.tags.some(tag => selection.includes(tag));
  const count = study.cards.reduce((n, w) => n + (matches(w) ? w.ready.length : 0), 0);
  const tasks = engine.questions.filter(matches).length;
  const otherTags = tags.filter(tag => !study.choices.some(t => t.tag === tag));
  const valid = /^\d+$/.test(limit) && (Number(limit) <= 200 || Number(limit) === engine.user.settings.dailyNewLimit);
  const changed = limit !== String(engine.user.settings.dailyNewLimit)
    || JSON.stringify(selection) !== JSON.stringify(engine.user.settings.selectedTags);
  useEffect(() => { onDirtyChange(changed); }, [changed]);
  function begin(message: string) {
    if (lock.current) return false;
    lock.current = true; setBusy(true); setProgress(message); setFileError(''); return true;
  }
  function finish() { lock.current = false; setBusy(false); setProgress(''); }
  function clearSelection() { setPacks([]); setBackup(undefined); setFileError(''); }
  async function selectFiles(kind: 'content' | 'backup') {
    if (!begin('Opening files…')) return;
    clearSelection();
    try {
      const files = await pickJson(); if (!files.length) return;
      const values = files.map(f => {
        try { return { name: f.name, value: JSON.parse(f.text) }; }
        catch { throw new Error(f.name + ' could not be read. Choose a valid JSON file.'); }
      });
      if (values.length === 1 && values[0].value?.format === 'engdictionary-backup') {
        const candidate = values[0].value as Backup; validateUserState(candidate.user);
        if (candidate.version !== 1 || !Array.isArray(candidate.packs)) throw new Error('This backup version is not supported.');
        setBackup(candidate); setPacks([]); return;
      }
      if (kind === 'backup' || values.some(v => v.value?.format === 'engdictionary-backup')) {
        throw new Error('Choose one backup file by itself. Use Import JSON files for study packs.');
      }
      const remaining = values.map(v => { try { validatePack(v.value); return v.value as ContentPack; } catch (e) { throw new Error(`${v.name}: ${(e as Error).message}. Select a content pack, not its index file.`); } });
      const ordered: ContentPack[] = []; let simulated = await engine.previewCatalog(remaining); let added = 0, updated = 0, skipped = 0;
      while (remaining.length) {
        const index = remaining.findIndex(p => p.requires.every(r => (simulated.packs[r.packId]?.version ?? 0) >= r.minVersion)
          && !remaining.some(other => other.packId === p.packId && other.packVersion < p.packVersion));
        if (index < 0) throw new Error('A required earlier package is missing. Select the missing package together with this update.');
        const pack = remaining.splice(index, 1)[0]; const preview = planImport(simulated, pack);
        simulated = preview.catalog; ordered.push(pack); added += preview.counts.added; updated += preview.counts.updated; skipped += preview.counts.skipped;
        setProgress(`Checking ${ordered.length} of ${values.length} files…`); await new Promise(r => setTimeout(r, 0));
      }
      setPacks(ordered); setBackup(undefined);
      setSummary(`${added} new · ${updated} updated · ${skipped} unchanged`);
    } catch (e) { setFileError(errorText(e)); } finally { finish(); }
  }
  async function apply() {
    if (!packs.length || !begin('Importing…')) return;
    try {
      setProgress(`Importing ${packs.length} ${packs.length === 1 ? 'file' : 'files'}…`);
      await engine.importMany(packs);
      setPacks([]); refresh(); announce('Content ready offline');
    } catch (e) { setFileError(errorText(e) + ' You can retry this import.'); refresh(); }
    finally { finish(); }
  }
  async function restore() {
    if (!backup || !begin('Restoring your progress…')) return;
    try {
      await engine.restore(backup); setBackup(undefined);
      setLimit(String(engine.user.settings.dailyNewLimit)); setTags(engine.user.settings.selectedTags); setCustom('');
      setTopicsOpen(false); notify('Backup restored.');
    } catch (e) { setFileError(errorText(e)); } finally { refresh(); finish(); }
  }
  async function exportBackup() {
    if (!begin('Preparing your backup…')) return;
    try { await exportJson(`english-in-practice-${new Date().toISOString().replace(/[:.]/g, '-')}.json`, await engine.backup()); }
    catch (e) { setFileError(errorText(e)); } finally { finish(); }
  }
  async function settings() {
    const daily = Number(limit);
    if (!valid || !begin('')) return;
    Keyboard.dismiss();
    try {
      await engine.updateUser(user => ({ ...user, settings: { dailyNewLimit: daily, selectedTags: selection } }));
      setLimit(String(daily)); setTags(selection); setCustom(''); setTopicsOpen(false);
      refresh(); onDirtyChange(false); announce('Preferences saved');
    } catch (e) { notify(errorText(e)); } finally { finish(); }
  }
  function adjust(value: number) {
    Keyboard.dismiss(); setLimit(String(Math.min(200, Math.max(0, value))));
  }
  const label = selection.map(tag => study.choices.find(t => t.tag === tag)?.label ?? tag);
  return <ScrollView contentContainerStyle={ui.page} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
    <Heading title="Library" subtitle={study.headwords.toLocaleString('en') + ' words · ' + engine.questions.length + ' questions offline'} />
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', gap: 9, alignItems: 'center' }}>
        <Ionicons name="flag-outline" size={21} color={c.teal} />
        <Text accessibilityRole="header" style={[ui.h2, { flex: 1 }]}>Daily goal</Text>
      </View>
      <View style={{ backgroundColor: c.sky, padding: 12, gap: 4, borderRadius: 16 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {([-1, 1] as const).map(step => {
            const off = busy || !Number.isFinite(Number(limit)) || (step === -1 ? Number(limit) <= 0 : Number(limit) >= 200);
            return <React.Fragment key={step}>
              {step === 1 && <TextInput accessibilityLabel="New meanings per day" keyboardType="number-pad" inputMode="numeric"
                editable={!busy} selectTextOnFocus keyboardAppearance={isDark ? 'dark' : 'light'} value={limit}
                onChangeText={setLimit} returnKeyType="done"
                style={{ color: valid ? c.ink : c.red, fontWeight: '600', textAlign: 'center', fontSize: 31, flex: 1, minWidth: 0, minHeight: 52, padding: 0 }} />}
              <Pressable accessibilityRole="button" accessibilityLabel={step < 0 ? 'Decrease daily goal' : 'Increase daily goal'}
                accessibilityState={{ disabled: off }} disabled={off} onPress={() => adjust(Number(limit) + step)}
                style={({ pressed }) => ({ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: c.paper, opacity: off ? 0.4 : pressed ? 0.65 : 1 })}>
                <Ionicons name={step < 0 ? 'remove' : 'add'} color={c.teal} size={24} />
              </Pressable>
            </React.Fragment>;
          })}
        </View>
        <Text accessibilityLiveRegion="polite" style={[ui.small, { textAlign: 'center', color: valid ? c.text : c.red }]}>
          {!valid ? 'Enter a number from 0 to 200.' : Number(limit) === 0 ? 'New cards paused · reviews stay on' : 'New meanings per day'}
        </Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Study topics" accessibilityState={{ expanded: topicsOpen }}
        onPress={() => setTopicsOpen(!topicsOpen)}
        style={({ pressed }) => ({ minHeight: 62, flexDirection: 'row', alignItems: 'center', gap: 7, paddingVertical: 5, opacity: pressed ? 0.65 : 1 })}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[ui.body, { color: c.ink, fontWeight: '600' }]}>Study topics</Text>
          <Text numberOfLines={2} style={ui.small}>{label.join(', ') || 'All topics'} · {count.toLocaleString('en')} cards</Text>
        </View>
        <Ionicons name={topicsOpen ? 'chevron-up' : 'chevron-down'} size={19} color={c.teal} />
      </Pressable>
      {topicsOpen && <View style={{ gap: 3 }}>
        <Text style={ui.small}>Choose one or more topics for new cards and scheduled reviews.</Text>
        {[{ tag: '', label: 'All topics' }, ...study.choices].map(({ tag, label }) => {
          const picked = tag ? selection.includes(tag) : !selection.length;
          return <Pressable key={tag} accessibilityRole="checkbox" accessibilityState={{ checked: picked }} accessibilityLabel={label}
            disabled={busy} onPress={() => {
              const next = !tag ? [] : picked ? selection.filter(t => t !== tag) : [...selection, tag];
              setTags(next); setCustom('');
            }} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingVertical: 7, opacity: pressed ? 0.6 : 1 })}>
            <Ionicons name={picked ? 'checkbox' : 'square-outline'} size={21} color={picked ? c.teal : c.muted} />
            <Text style={[ui.body, { flex: 1, color: picked ? c.teal : c.text }]}>{label}</Text>
            {!!tag && <Text style={ui.small}>{study.counts.get(tag)}</Text>}
          </Pressable>;
        })}
        <Disclosure title="Custom tags" initiallyOpen={otherTags.length > 0 || !!custom}>
          {otherTags.map((tag, i) => <Pressable accessibilityRole="button" accessibilityLabel={'Remove ' + tag}
            key={tag + i} disabled={busy} onPress={() => setTags(tags.filter(t => t !== tag))}
            style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: c.paleTeal, paddingHorizontal: 12, minHeight: 48, borderRadius: 12 }}>
            <Text style={[ui.body, { color: c.teal, flex: 1 }]}>{tag}</Text><Ionicons name="close" size={20} color={c.teal} />
          </Pressable>)}
          <Field label="Add tags, separated by commas" value={custom} editable={!busy} autoCapitalize="none" autoCorrect={false}
            onChangeText={setCustom} placeholder="advanced, work" />
        </Disclosure>
      </View>}
      {!count && Number(limit) > 0 && <Text style={[ui.small, { color: c.gold }]}>Choose All topics to include new cards.</Text>}
      {topicsOpen && !!selection.length && !tasks && <Text style={ui.small}>No question reviews match these topics.</Text>}
      {changed && <Button title="Save preferences" onPress={settings} disabled={busy || !valid} />}
    </View>
    <View style={{ gap: 10 }}>
      <Text accessibilityRole="header" style={ui.h2}>Appearance</Text>
      <View style={{ flexDirection: 'row', padding: 4, backgroundColor: c.blue, borderRadius: 16 }}>
        {appearance.map(([value, title, icon]) => {
          const active = mode === value;
          return <Pressable key={value} accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ selected: active }}
            onPress={() => setMode(value)} style={({ pressed }) => ({ flex: 1, gap: 4, paddingVertical: 9, borderRadius: 13, backgroundColor: active ? c.paper : 'transparent', alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
            <Ionicons name={icon} size={19} color={active ? c.teal : c.muted} />
            <Text style={[ui.small, { color: active ? c.teal : c.muted, fontWeight: '600', textAlign: 'center' }]}>{title}</Text>
          </Pressable>;
        })}
      </View>
      {!!themeError && <Text accessibilityRole="alert" style={[ui.small, { color: c.red }]}>{themeError}</Text>}
    </View>
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={ui.h2}>Content & backups</Text>
      <View style={{ gap: 2 }}>
        {!backup && !packs.length && <Action title="Import JSON files" icon="add-circle-outline" disabled={busy} onPress={() => selectFiles('content')} />}
        {!packs.length && <Action title="Export backup" icon="share-outline" disabled={busy} onPress={exportBackup} />}
        {!backup && !packs.length && <Action title="Restore backup" icon="refresh-outline" disabled={busy} onPress={() => selectFiles('backup')} />}
        {!!progress && <Text accessibilityLiveRegion="polite" style={ui.small}>{progress}</Text>}
        {!!fileError && <Feedback kind="error"><Text selectable style={[ui.body, { color: c.red }]}>{fileError}</Text></Feedback>}
        {!!packs.length && <Feedback kind="info">
          <Text style={ui.body}>{summary}</Text>
          <Button title="Import these packs" onPress={apply} disabled={busy} />
          <Button title="Cancel import" secondary onPress={clearSelection} disabled={busy} />
        </Feedback>}
        {backup && <Feedback kind="info">
          <Text style={ui.h2}>Replace local progress?</Text>
          <Text style={ui.body}>{backup.user.notes.length} notes · {backup.user.attempts.length} attempts</Text>
          <Text style={ui.small}>This replaces your notes, settings and study history. Export a backup first to keep a copy.</Text>
          <Button title="Restore and replace" danger onPress={restore} disabled={busy} />
          <Button title="Keep current data" secondary onPress={clearSelection} disabled={busy} />
        </Feedback>}
      </View>
    </View>
    <Action title={packageList ? 'Hide content sources' : 'View content sources'} icon="information-circle-outline"
      expanded={packageList} onPress={() => setPackageList(!packageList)} />
    {packageList && <Sources engine={engine} notify={notify} />}
  </ScrollView>;
}

function Sources({ engine, notify }: Pick<ScreenProps, 'engine' | 'notify'>) {
  const ui = useUI(); const { colors: c } = useTheme();
  const [sources, setSources] = useState<Source[]>([]);
  const [notices, setNotices] = useState<{ title: string; text: string }[]>([]);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<'loading' | 'partial' | 'loaded'>('loading');
  const records = engine.catalog.entities.sources;
  React.useEffect(() => {
    let active = true;
    setState('loading');
    void (async () => {
      const ids = Object.keys(records);
      const sources: Source[] = [];
      for (let i = 0; i < ids.length && active; i += 4) {
        const batch = await Promise.allSettled(ids.slice(i, i + 4).map(id => engine.entity<Source>('sources', id)));
        for (const result of batch) if (result.status === 'fulfilled' && result.value) sources.push(result.value);
      }
      const licenses = await engine.notices().catch(() => null);
      if (active) {
        setNotices(licenses ?? []);
        setSources(sources);
        setState(licenses && sources.length === ids.length ? 'loaded' : 'partial');
      }
    })();
    return () => { active = false; };
  }, [records, retry]);
  return <Card>
    <Text style={ui.h2}>Sources and attribution</Text>
    {state === 'loading' && <Text style={ui.small}>Loading sources…</Text>}
    {state === 'partial' && <><Text style={ui.small}>Some sources could not be read.</Text><Button title="Retry sources" secondary onPress={() => setRetry(retry + 1)} /></>}
    {sources.map(source => <View key={source.id} style={{ gap: 4 }}>
      <Text style={ui.body}>{source.title}</Text>
      <Text style={ui.small}>{source.license}</Text>
      {/^https?:\/\//i.test(source.url) ? <Pressable accessibilityRole="link" accessibilityLabel={'Open ' + source.title + ' online'}
        onPress={() => Linking.openURL(source.url).catch(() => notify('Could not open the source. Check your browser or connection.'))}
        style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: 7 }}>
        <Ionicons name="open-outline" size={18} color={c.teal} />
        <Text style={[ui.small, { color: c.teal, flex: 1 }]}>Open source online</Text>
      </Pressable> : <Text selectable style={ui.small}>{source.url}</Text>}
    </View>)}
    <Text style={ui.small}>Includes Princeton WordNet and Open English WordNet. Practice questions are original exercises.</Text>
    {notices.map(n => <Disclosure key={n.title} title={n.title}><Text selectable style={ui.small}>{n.text}</Text></Disclosure>)}
  </Card>;
}
