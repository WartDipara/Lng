import React, { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme';
import { wordPalette } from './WordCard';

type Icon = React.ComponentProps<typeof Ionicons>['name'];

export function SpellAction({ icon, label, onPress, disabled, round, selected, caption }: {
  icon: Icon; label: string; onPress: () => void; disabled?: boolean;
  round?: boolean; selected?: boolean; caption?: string;
}) {
  const { isDark } = useTheme();
  const palette = wordPalette(isDark);
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    accessibilityState={{ disabled: !!disabled, selected }} disabled={disabled}
    style={({ pressed }) => [styles.hit, round && {
      borderRadius: 30, backgroundColor: pressed ? palette.pressed : palette.sound,
    }, { opacity: disabled ? 0.46 : pressed ? 0.7 : 1, transform: [{ scale: pressed ? 0.91 : 1 }] }]}>
    <Ionicons name={icon} color={selected ? (isDark ? '#FFD680' : '#87530C') : palette.ink} size={round ? 27 : 22} />
    {caption && <Text style={{ fontSize: 14, fontWeight: '600', color: palette.ink }}>{caption}</Text>}
  </Pressable>;
}

export function SpellingProgress({ current, total, answered }: { current: number; total: number; answered: boolean }) {
  const { isDark } = useTheme();
  const palette = wordPalette(isDark);
  const done = answered ? current : current - 1;
  const [width, setWidth] = useState(0);
  const count = Math.min(total, 15, Math.floor(width / 9));
  // For long sessions each dot represents a range. The counter is always exact.
  const active = Math.floor((current - 1) * count / total);
  return <View accessible accessibilityRole="progressbar" accessibilityLabel="Words completed"
    accessibilityValue={{ min: 0, now: done, max: total }}
    style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 14, marginRight: 8 }}>
    <Text style={{ color: palette.ink, fontSize: 17, fontWeight: '600', fontVariant: ['tabular-nums'] }}>{done}/{total}</Text>
    <View onLayout={e => setWidth(e.nativeEvent.layout.width)}
      style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly', maxWidth: total * 16 }}>
      {Array.from({ length: count }, (_, i) => {
        const diameter = i === active ? 8 : 5;
        return <View key={i} style={{ width: diameter, height: diameter, borderRadius: 5,
          backgroundColor: i < active || (answered && i === active) ? palette.accent : palette.ink,
          opacity: i > active ? 0.19 : 0.85 }} />;
      })}
    </View>
  </View>;
}

export function SpellingOptions({ showDetails, addNote, busy, answered }: {
  showDetails: () => void; addNote: () => void; busy: boolean; answered: boolean;
}) {
  const { isDark, colors, setMode } = useTheme();
  const { bottom, top } = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const choices: [Icon, string, () => void][] = [
    [isDark ? 'sunny-outline' : 'moon-outline', isDark ? 'Switch to light theme' : 'Switch to dark theme',
      () => setMode(isDark ? 'light' : 'dark')],
    ['book-outline', answered ? 'Word details' : 'Leave spelling and see word', showDetails],
    ['create-outline', 'Add a note', addNote],
  ];
  return <>
    <SpellAction icon="options-outline" label="Spelling options" onPress={() => setOpen(true)} disabled={busy} />
    <Modal visible={open} transparent animationType="fade" onRequestClose={close}>
      <View style={{ flex: 1, backgroundColor: colors.scrim, justifyContent: 'flex-end', paddingTop: top + 8 }}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="Dismiss" onPress={close} />
        <View style={{ width: '100%', maxWidth: 560, maxHeight: '100%', alignSelf: 'center', backgroundColor: colors.paper,
          borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 21, paddingTop: 10, paddingBottom: bottom + 14 }}>
          <ScrollView keyboardShouldPersistTaps="always">
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Text style={{ flex: 1, fontSize: 18, fontWeight: '600', color: colors.ink }}>Spelling</Text>
              <SpellAction label="Close options" icon="close" onPress={close} />
            </View>
            {choices.map(([icon, title, action]) => <Pressable key={title} accessibilityRole="button" accessibilityLabel={title}
              onPress={() => { close(); action(); }}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 15, opacity: pressed ? 0.6 : 1, minHeight: 54 })}>
              <Ionicons name={icon} color={colors.ink} size={21} />
              <Text style={{ flex: 1, color: colors.ink, fontSize: 16 }}>{title}</Text>
            </Pressable>)}
            <Text style={{ color: colors.muted, fontSize: 14, lineHeight: 20, paddingVertical: 10 }}>
              Use × to reveal the answer. The light bulb gives a hint. A star saves this word to your notebook.
            </Text>
          </ScrollView>
        </View>
      </View>
    </Modal>
  </>;
}

const styles = StyleSheet.create({
  hit: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 4 },
});
