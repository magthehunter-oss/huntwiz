import React from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors } from '../constants/Colors';
import { Type } from '../constants/Type';
import type { MapSession } from '../lib/mapPresentation';
import { dayLabel } from './planner/PlanParts';
import { Icon } from './Icon';
import { useReducedMotion } from 'react-native-reanimated';

export const sessionLabel = (s: MapSession) => `${dayLabel(s.date)} · ${s.kind === 'dawn' ? 'Morning' : 'Evening'}`;

export function SessionPicker({ visible, sessions, selectedId, onSelect, onClose }: {
  visible: boolean; sessions: MapSession[]; selectedId?: string; onSelect: (id: string) => void; onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const reduce = useReducedMotion();
  return (
    <Modal visible={visible} presentationStyle="pageSheet" animationType={reduce ? 'none' : 'slide'} onRequestClose={onClose}>
      <View style={[styles.root, { paddingBottom: insets.bottom }]} accessibilityViewIsModal onAccessibilityEscape={onClose}>
        <View style={styles.head}>
          <Text style={[Type.title2, { flex: 1 }]} accessibilityRole="header">Hunting session</Text>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close session list" style={styles.close}>
            <Icon sf="xmark" fallback="close" size={20} color={Colors.label} />
          </Pressable>
        </View>
        <Text style={[Type.footnote, styles.explain]}>Wind and stand suitability update for the session you choose.</Text>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24 }}>
          {sessions.map((s) => <Pressable key={s.id} onPress={() => { onSelect(s.id); onClose(); }} accessibilityRole="button" accessibilityState={{ selected: s.id === selectedId }}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: Colors.fill }]}>
            <Text style={[Type.body, { flex: 1 }]}>{sessionLabel(s)}</Text>
            {s.id === selectedId && <Icon sf="checkmark" fallback="checkmark" size={18} color={Colors.tint} />}
          </Pressable>)}
          {!sessions.length && <Text style={Type.body}>No upcoming sessions available. Refresh the map to check again.</Text>}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.background },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 20 },
  close: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  explain: { color: Colors.secondaryLabel, marginHorizontal: 20, marginBottom: 12 },
  row: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 12, borderCurve: 'continuous' },
});
