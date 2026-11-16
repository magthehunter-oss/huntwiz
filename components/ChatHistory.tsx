import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors } from '../constants/Colors';
import { Type } from '../constants/Type';
import { ChatThread, fetchThreads } from '../lib/chat';
import { ago } from '../lib/forecast';
import { Icon } from './Icon';
import { useReducedMotion } from 'react-native-reanimated';

// Earlier conversations for THIS property, newest first. Threads belong to one
// property and one account (RLS enforces both); the list is filtered by the
// property on screen, and the screen re-checks the property before opening one.

export function ChatHistory({ visible, propertySlug, propertyName, currentId, onSelect, onClose }: {
  visible: boolean;
  propertySlug: string | null;
  propertyName: string;
  currentId: string | null;
  onSelect: (t: ChatThread) => void;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const reduce = useReducedMotion();
  const [threads, setThreads] = useState<ChatThread[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Each load is tagged; a response for an older load (another property, or the
  // sheet closed and reopened) is dropped, so one property's titles can never
  // appear under another's name.
  const req = useRef(0);
  const load = useCallback(async () => {
    if (!propertySlug) return;
    const mine = ++req.current;
    setError(null);
    try {
      const rows = await fetchThreads(propertySlug);
      if (req.current !== mine) return;
      setThreads(rows.filter((t) => t.property_slug === propertySlug));
    } catch (e: any) {
      if (req.current !== mine) return;
      setError(e?.message ?? 'Could not load earlier conversations.');
    }
  }, [propertySlug]);

  useEffect(() => {
    setThreads(null);
    if (visible) load(); else req.current += 1;
  }, [visible, propertySlug, load]);

  return (
    <Modal visible={visible} presentationStyle="pageSheet" animationType={reduce ? 'none' : 'slide'} onRequestClose={onClose}>
      <View style={[styles.sheet, { paddingBottom: insets.bottom }]} accessibilityViewIsModal onAccessibilityEscape={onClose}>
        <View style={styles.head}>
          <View style={{ flex: 1 }}>
            <Text style={Type.title2} accessibilityRole="header">Earlier conversations</Text>
            <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>{propertyName}</Text>
          </View>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close earlier conversations" style={styles.close}>
            <Icon sf="xmark" fallback="close" size={18} color={Colors.label} />
          </Pressable>
        </View>
        {error ? (
          <View style={styles.center}>
            <Text style={[Type.body, { color: Colors.secondaryLabel, textAlign: 'center' }]}>{error}</Text>
            <Pressable onPress={load} accessibilityRole="button" style={styles.retry}>
              <Text style={[Type.headline, { color: Colors.tint }]}>Try again</Text>
            </Pressable>
          </View>
        ) : threads == null ? (
          <View style={styles.center}><ActivityIndicator color={Colors.secondaryLabel} /></View>
        ) : threads.length === 0 ? (
          <View style={styles.center}>
            <Text style={[Type.body, { color: Colors.secondaryLabel, textAlign: 'center' }]}>
              No earlier conversations about {propertyName} yet.
            </Text>
          </View>
        ) : (
          <FlatList
            data={threads}
            keyExtractor={(t) => t.id}
            contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
            renderItem={({ item }) => (
              <Pressable
                onPress={() => onSelect(item)}
                accessibilityRole="button"
                accessibilityState={{ selected: item.id === currentId }}
                accessibilityLabel={`${item.title ?? 'Conversation'}, ${ago(item.updated_at)}`}
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: Colors.fill }]}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={Type.body} numberOfLines={2}>{item.title ?? 'Conversation'}</Text>
                  <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>{ago(item.updated_at)}</Text>
                </View>
                {item.id === currentId ? <Icon sf="checkmark" fallback="checkmark" size={16} color={Colors.tint} weight="semibold" /> : null}
              </Pressable>
            )}
          />
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1, backgroundColor: Colors.background },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 16 },
  close: { width: 44, height: 44, borderRadius: 22, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.fill },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 },
  retry: { minHeight: 44, justifyContent: 'center' },
  row: {
    minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingVertical: 12, paddingHorizontal: 12, marginHorizontal: -12, borderRadius: 12, borderCurve: 'continuous',
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Colors.separator,
  },
});
