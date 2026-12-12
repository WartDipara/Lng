import React, { useState } from 'react';
import { FlatList, Modal, Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTheme } from '../theme';
import { useUI } from './UI';
import type { Sense } from '../../src/types.ts';

export function MeaningPicker({ senses, active, onSelect }: { senses: Sense[]; active: Sense; onSelect: (s: Sense) => void }) {
  const ui = useUI(); const { colors: c } = useTheme();
  const [open, setOpen] = useState(false);
  if (senses.length < 2) return <Text style={ui.small}>{active.partOfSpeech}</Text>;
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel="Choose a meaning" accessibilityState={{ expanded: open }} onPress={() => setOpen(true)}
      style={{ flexDirection: 'row', minHeight: 48, gap: 7, alignSelf: 'flex-start', alignItems: 'center' }}>
      <Text style={{ ...ui.body, color: c.teal, fontSize: 15, flexShrink: 1, fontWeight: '600' }}>{active.partOfSpeech} · {senses.indexOf(active) + 1} of {senses.length} meanings</Text>
      <Ionicons name="chevron-down" color={c.teal} size={17} />
    </Pressable>
    <Modal visible={open} transparent onRequestClose={() => setOpen(false)} animationType="none">
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: c.scrim }}>
        <Pressable accessibilityLabel="Dismiss meanings" accessibilityRole="button" style={{ flex: 1 }} onPress={() => setOpen(false)} />
        <SafeAreaView edges={['bottom']} style={{ maxHeight: '80%', width: '100%', maxWidth: 620, alignSelf: 'center', backgroundColor: c.paper, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20 }}>
          <View style={{ flexDirection: 'row', paddingVertical: 7, alignItems: 'center' }}>
            <Text accessibilityRole="header" style={[ui.h2, { flex: 1 }]}>Choose a meaning</Text>
            <Pressable accessibilityLabel="Close meanings" accessibilityRole="button" onPress={() => setOpen(false)} style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="close" color={c.ink} size={24} /></Pressable>
          </View>
          <FlatList data={senses} keyExtractor={item => item.id} initialNumToRender={7} renderItem={({ item, index }) =>
            <Pressable accessibilityRole="button" accessibilityState={{ selected: item.id === active.id }} onPress={() => { setOpen(false); onSelect(item); }}
              style={({ pressed }) => ({ paddingVertical: 15, borderTopWidth: 1, borderColor: c.line, gap: 5, opacity: pressed ? 0.65 : 1 })}>
              <View style={ui.row}><Text style={{ ...ui.small, fontWeight: '600', color: c.teal }}>{index + 1}. {item.partOfSpeech}{item.examples.length ? ' · With examples' : ''}</Text>
                {item.id === active.id && <Ionicons name="checkmark-circle" size={18} color={c.teal} />}</View>
              <Text style={ui.body} numberOfLines={3}>{item.simpleDefinition ?? item.definition}</Text>
            </Pressable>} />
        </SafeAreaView>
      </View>
    </Modal>
  </>;
}
