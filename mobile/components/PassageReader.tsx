import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Passage } from '../../src/types.ts';
import type { Cloze, Gap } from '../passage-model.ts';
import { useTheme } from '../theme';

export type ReaderMode = 'passage' | 'evidence' | null;
type ReaderProps = {
  passage: Passage;
  prompt: string;
  cloze?: Cloze;
  evidence: string[];
  readerPosition?: React.MutableRefObject<Map<string, number>>;
  mode: ReaderMode;
  onOpen: (mode: ReaderMode) => void;
  onJump?: (index: number) => void;
};

const serif = Platform.select({ android: 'serif', ios: 'Georgia', default: 'Georgia' });
const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  center: { minWidth: 48, minHeight: 48, justifyContent: 'center', alignItems: 'center' },
  chapter: { fontFamily: serif, fontSize: 21, lineHeight: 27, flexShrink: 1 },
  caption: { fontSize: 14, fontWeight: '600', lineHeight: 20 },
  reading: { fontSize: 17, lineHeight: 27, fontFamily: serif },
  expanded: { fontSize: 19, lineHeight: 32 },
  content: { width: '100%', maxWidth: 680, alignSelf: 'center', padding: 18, gap: 21, paddingBottom: 42 },
});

function clipped(value: string) {
  return value.length < 46 ? value : value.slice(0, 44) + '…';
}

/** One inline span for both legacy single blanks and numbered gaps in articles. */
export function InlineGap({ gap, number, active, onPress }: {
  gap: Gap; number?: number; active?: boolean; onPress?: () => void;
}) {
  const { colors: c } = useTheme();
  const { correction, status, response } = gap;
  const prefix = number == null || response ? '' : number + '\u202f';
  const fill = active ? c.teal : c.paleTeal;
  return <Text onPress={onPress} accessibilityRole={onPress ? 'button' : undefined}
    accessibilityLabel={onPress ? 'Go to gap ' + number : undefined}
    style={{ fontWeight: '700', color: c.teal, backgroundColor: status ? c.paleTeal : fill }}>
    {status ? <>
      {correction && <Text style={{ backgroundColor: c.paleRed, color: c.red, textDecorationLine: 'line-through' }}>
        {status === 'blank' ? '—' : clipped(response)}
      </Text>}
      <Text style={{ color: c.teal }}>{(correction ? ' ' : '') + clipped(correction || response)}</Text>
    </> : <Text style={{ color: active ? c.onAccent : c.teal }}>{prefix + (response ? clipped(response) : '____')}</Text>}
  </Text>;
}

function ArticleText({ text, cloze, onJump, expanded, clean }: {
  text: string;
  cloze?: Cloze;
  onJump?: (index: number) => void;
  expanded?: boolean;
  clean?: boolean;
}) {
  const { colors: c } = useTheme();
  return <Text selectable={!cloze} style={[styles.reading, { color: c.text }, expanded && styles.expanded]}>
    {cloze ? text.split(/(\[\[[1-9]\d{0,3}\]\])/g).map((part, i) => {
      if (i % 2 === 0) return part;
      const number = Number(part.slice(2, -2));
      const gap = cloze.gaps.get(number);
      // A mixed set can include just one gap from this article.
      if (!gap) return <Text key={i} style={{ color: c.muted }}>{number}{'\u202f____'}</Text>;
      if (clean && gap.status) return <Text key={i} style={{ fontWeight: '700', color: c.teal }}>{gap.correction || gap.response}</Text>;
      const index = gap.index;
      return <InlineGap key={i} gap={gap} active={number === cloze.current} number={number}
        onPress={onJump && index !== undefined ? () => onJump(index) : undefined} />;
    }) : text}
  </Text>;
}

export function PassageReader({ passage, cloze, evidence, mode, onOpen, onJump, readerPosition, prompt }: ReaderProps) {
  const { colors: c } = useTheme();
  const { fontScale, width } = useWindowDimensions();
  const positionKey = passage.id + '@' + passage.revision;
  const { paragraphs } = passage;
  const evidenceIndex = paragraphs.findIndex(p => evidence.includes(p.id));
  const [index, setIndex] = useState(() => Math.min(paragraphs.length - 1, readerPosition?.current.get(positionKey) ?? 0));
  const [collapsed, setCollapsed] = useState(false);
  const active = cloze?.paragraph ?? index;
  const current = paragraphs[active];
  const showEvidence = !cloze && evidence.includes(current.id);
  const close = () => onOpen(null);

  useEffect(() => {
    if (evidenceIndex < 0) return;
    setIndex(evidenceIndex);
    setCollapsed(false);
  }, [evidenceIndex]);

  function select(i: number) {
    setIndex(i);
    readerPosition?.current.set(positionKey, i);
  }

  function jump(i: number) {
    if (!onJump) return;
    Keyboard.dismiss();
    close();
    onJump(i);
  }

  const steps = cloze ? [...cloze.gaps.keys()] : paragraphs.map((_, i) => i + 1);
  const narrow = width / fontScale < 350;
  const navigation = steps.length > 1 && <View style={[styles.row, { flexWrap: 'wrap', marginBottom: 7 }]}>
    <Text style={[styles.caption, { color: c.muted, marginRight: 6 }]}>{cloze ? 'Gap' : 'Paragraph'}</Text>
    {steps.map(n => {
      const gap = cloze?.gaps.get(n);
      const selected = cloze ? n === cloze.current : n === active + 1;
      const disabled = !!cloze && (!onJump || gap?.index === undefined);
      const related = !cloze && evidence.includes(paragraphs[n - 1].id);
      const tone = gap?.status === 'incorrect' ? c.red : gap?.status === 'blank' ? c.muted : c.teal;
      const symbol = gap?.status === 'incorrect' ? '×' : gap?.status === 'blank' ? '–' : gap?.status === 'correct' ? '✓' : '';
      return <Pressable key={n} accessibilityRole="button" accessibilityLabel={(cloze ? 'Gap ' : 'Paragraph ') + n}
        accessibilityState={{ selected, disabled }} disabled={disabled}
        accessibilityHint={gap?.status ?? (gap?.response ? 'Answered' : related ? 'Evidence for this answer' : undefined)}
        onPress={() => cloze ? gap?.index !== undefined && jump(gap.index) : select(n - 1)}
        style={({ pressed }) => [styles.center, { paddingHorizontal: 4, opacity: pressed ? 0.6 : 1 }]}>
        <View style={[styles.row, { justifyContent: 'center', minHeight: 31, minWidth: 35, borderRadius: 16,
          paddingHorizontal: 5, backgroundColor: selected ? tone : related || gap?.response ? c.paleTeal : 'transparent' }]}>
          <Text style={[styles.caption, { color: selected ? c.onAccent : tone }]}>{n}{symbol}</Text>
        </View>
      </Pressable>;
    })}
  </View>;

  return <View style={{ paddingBottom: collapsed ? 0 : 14, borderBottomWidth: 1, borderBottomColor: c.line }}>
    <View style={styles.row}>
      <Pressable accessibilityRole="button" accessibilityLabel={collapsed ? 'Show text' : 'Fold text'}
        accessibilityState={{ expanded: !collapsed }} onPress={() => setCollapsed(!collapsed)}
        style={({ pressed }) => [styles.row, { flex: 1, gap: 6, minHeight: 48, opacity: pressed ? 0.6 : 1 }]}>
        <Text accessibilityRole="header" style={[styles.chapter, { color: c.ink }]}>{passage.title}</Text>
        <Ionicons name={collapsed ? 'chevron-down' : 'chevron-up'} size={16} color={c.muted} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Read passage" onPress={() => {
        Keyboard.dismiss(); onOpen('passage');
      }} style={({ pressed }) => [styles.center, { backgroundColor: pressed ? c.blue : 'transparent', borderRadius: 15 }]}>
        <Ionicons name="expand-outline" size={21} color={c.teal} />
      </Pressable>
    </View>
    {!collapsed && <>
      {navigation}
      <View style={showEvidence ? { paddingLeft: 12, borderLeftWidth: 3, borderLeftColor: c.teal, gap: 5 } : undefined}>
        {showEvidence && <Text style={[styles.caption, { color: c.teal }]}>Evidence for this answer</Text>}
        <ArticleText text={current.text} cloze={cloze} onJump={onJump ? jump : undefined} />
      </View>
    </>}
    {mode && <FullText passage={passage} prompt={prompt} cloze={cloze} evidence={evidence}
      start={mode === 'evidence' && evidenceIndex >= 0 ? evidenceIndex : active}
      onClose={close} onJump={onJump ? jump : undefined} narrow={narrow} onParagraph={select} />}
  </View>;
}

function FullText({ passage, prompt, cloze, evidence, start, onClose, onJump, narrow, onParagraph }: {
  passage: Passage; prompt: string; cloze?: Cloze; evidence: string[]; start: number;
  onClose: () => void; onJump?: (index: number) => void; narrow: boolean; onParagraph: (i: number) => void;
}) {
  const { colors: c } = useTheme();
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const positions = useRef<number[]>([]);
  const focused = useRef(start);
  const corrected = !!cloze?.gaps.get(cloze.current)?.status;
  const positioned = useRef(start === 0);
  function showStart() {
    const top = positions.current[start];
    if (!positioned.current && top !== undefined) {
      positioned.current = true;
      scroll.current?.scrollTo({ y: Math.max(0, top - 16), animated: false });
    }
  }
  function close() {
    if (!cloze) onParagraph(focused.current);
    onClose();
  }
  return <Modal visible animationType="none" presentationStyle="fullScreen" onRequestClose={close}>
    <SafeAreaView style={{ flex: 1, backgroundColor: c.paper }}>
      <View style={[styles.row, { paddingHorizontal: 16, paddingVertical: 6, gap: 12, borderBottomColor: c.line,
        borderBottomWidth: StyleSheet.hairlineWidth }]}>
        <Text accessibilityRole="header" numberOfLines={2} style={[styles.chapter, { color: c.ink, flex: 1 }]}>{passage.title}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Close passage" onPress={close} style={styles.center}>
          <Text style={{ fontSize: 16, fontWeight: '600', color: c.teal }}>Done</Text>
        </Pressable>
      </View>
      <ScrollView ref={scroll} style={{ flex: 1 }} contentContainerStyle={styles.content} onContentSizeChange={showStart}
        scrollEventThrottle={80} onScroll={event => {
          const y = event.nativeEvent.contentOffset.y + 30;
          if (positioned.current) {
            let index = 0;
            while (positions.current[index + 1] <= y) index++;
            focused.current = index;
          }
        }}>
        {passage.paragraphs.map((p, i) => {
          const relevant = !cloze && evidence.includes(p.id);
          return <View key={p.id} onLayout={e => { positions.current[i] = e.nativeEvent.layout.y; showStart(); }}
            style={[{ gap: 6 }, relevant && { paddingLeft: 12, borderLeftWidth: 3, borderLeftColor: c.teal }]}>
            <Text style={[styles.caption, { color: relevant ? c.teal : c.muted }]}>
              Paragraph {i + 1}{relevant ? ' · Evidence' : ''}
            </Text>
            <ArticleText text={p.text} cloze={cloze} expanded={!narrow} onJump={onJump} clean={corrected} />
          </View>;
        })}
      </ScrollView>
      {!corrected && <ScrollView style={{ maxHeight: '31%', flexGrow: 0, backgroundColor: c.paleTeal }}
        contentContainerStyle={{ paddingHorizontal: 19, paddingVertical: 13 }}>
        <Text style={{ fontSize: 16, lineHeight: 23, fontWeight: '600', color: c.ink }}>{prompt}</Text>
      </ScrollView>}
    </SafeAreaView>
  </Modal>;
}
