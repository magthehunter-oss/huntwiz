import React, { useRef, useState } from 'react';
import { AccessibilityInfo, findNodeHandle, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors } from '../constants/Colors';
import { Type } from '../constants/Type';
import { Icon } from './Icon';
import { useReducedMotion } from 'react-native-reanimated';

type PropertyOption = { slug: string; display_name: string };

/** Presentation only: the existing property store owns selection and persistence. */
export function PropertyPicker({ properties, selected, onSelect, compact = false }: {
  properties: PropertyOption[];
  selected: PropertyOption | null;
  onSelect: (slug: string) => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const reduce = useReducedMotion();
  const insets = useSafeAreaInsets();
  const trigger = useRef<View>(null);
  const heading = useRef<Text>(null);
  const canSwitch = properties.length > 1;
  const focus = (node: View | Text | null) => {
    const tag = node && findNodeHandle(node);
    if (tag) AccessibilityInfo.setAccessibilityFocus(tag);
  };

  if (!selected) return null;
  return (
    <>
      <Pressable
        ref={trigger}
        disabled={!canSwitch}
        onPress={() => setOpen(true)}
        accessibilityRole={canSwitch ? 'button' : 'text'}
        accessibilityLabel={`Property: ${selected.display_name}`}
        accessibilityHint={canSwitch ? 'Opens the property list' : undefined}
        accessibilityState={canSwitch ? { expanded: open } : undefined}
        style={({ pressed }) => [styles.trigger, pressed && styles.pressed]}
      >
        <Text style={[compact ? Type.headline : Type.title2, styles.name]}>{selected.display_name}</Text>
        {canSwitch && <Icon sf="chevron.down" fallback="chevron-down" size={18} color={Colors.tint} weight="semibold" />}
      </Pressable>
      <Modal
        visible={open}
        presentationStyle="pageSheet"
        animationType={reduce ? 'none' : 'slide'}
        onRequestClose={() => setOpen(false)}
        onShow={() => focus(heading.current)}
        onDismiss={() => focus(trigger.current)}
      >
        {/* No top inset: an iOS pageSheet already starts below the status bar,
            so the window's safe-area top would add an empty band above the title. */}
        <View style={[styles.sheet, { paddingTop: 8, paddingBottom: insets.bottom }]} accessibilityViewIsModal onAccessibilityEscape={() => setOpen(false)}>
          <View style={styles.sheetHeader}>
            <Text ref={heading} style={[Type.title2, styles.name]} accessibilityRole="header">Choose property</Text>
            <Pressable onPress={() => setOpen(false)} accessibilityRole="button" accessibilityLabel="Close property list" style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
              <Icon sf="xmark" fallback="close" size={22} color={Colors.label} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.list}>
            {properties.map((property) => (
              <Pressable
                key={property.slug}
                accessibilityRole="button"
                accessibilityState={{ selected: property.slug === selected.slug }}
                accessibilityLabel={property.display_name}
                onPress={() => { onSelect(property.slug); setOpen(false); }}
                style={({ pressed }) => [styles.option, pressed && styles.pressed]}
              >
                <Text style={[Type.body, styles.name]}>{property.display_name}</Text>
                {property.slug === selected.slug && <Icon sf="checkmark" fallback="checkmark" size={20} color={Colors.tint} weight="semibold" />}
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  // The pressed highlight must have the same continuous corners as everything
  // else; a bare fill on a flat-edged Pressable drew a hard rectangle around the
  // rounded controls. Negative margin keeps the text aligned with the screen edge.
  trigger: { alignSelf: 'stretch', minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, paddingHorizontal: 10, marginHorizontal: -10, borderRadius: 14, borderCurve: 'continuous' },
  name: { flex: 1, flexShrink: 1 },
  pressed: { backgroundColor: Colors.fill },
  sheet: { flex: 1, backgroundColor: Colors.background },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 12 },
  close: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 24 },
  list: { paddingHorizontal: 20, paddingBottom: 24 },
  option: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 16, paddingHorizontal: 12, marginHorizontal: -12, borderRadius: 12, borderCurve: 'continuous', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Colors.separator },
});
