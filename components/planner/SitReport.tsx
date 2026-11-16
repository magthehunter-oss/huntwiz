import React, { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Colors } from '../../constants/Colors';
import { Type } from '../../constants/Type';
import { Icon } from '../Icon';
import { standLabel } from '../../lib/outlookRank';
import { Chip, type StandChoice } from './PlanParts';

/** What one hunter says happened at one sit. */
export interface SitReportValue {
  hunted: boolean;
  stand_name: string | null;
  deer_seen: number | null;
  winded: boolean | null;
  note: string;
  doe: boolean;
  buck: boolean;
}

const SEEN: [string, number][] = [['None', 0], ['1', 1], ['2', 2], ['3', 3], ['4', 4], ['5+', 5]];

/**
 * Record what really happened at a sit, at any time — during it, right after,
 * or days later. Where you sat wins over the saved plan; deer seen, harvests
 * and being winded are what the planner learns from. Left blank = not recorded,
 * never "saw nothing".
 */
export function SitReport({ visible, title, subtitle, stands, planned, initial, onSave, onClear, onClose }: {
  visible: boolean;
  title: string;
  subtitle: string;
  stands: StandChoice[];
  /** The saved plan's stand for this hunter and sit, if any. */
  planned: string | null | undefined;
  initial: SitReportValue;
  onSave: (v: SitReportValue) => void;
  /** Remove the record and go back to the plan's stand. Absent when there is no record. */
  onClear?: () => void;
  onClose: () => void;
}) {
  const [v, setV] = useState<SitReportValue>(initial);
  // A new sit or hunter opens with its own saved values.
  useEffect(() => { if (visible) setV(initial); }, [visible, initial]);
  const set = (patch: Partial<SitReportValue>) => setV((x) => ({ ...x, ...patch }));
  const canSave = !v.hunted || !!v.stand_name;

  return (
    <Modal visible={visible} presentationStyle="pageSheet" animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: Colors.background }} accessibilityViewIsModal>
        <View style={styles.head}>
          <View style={{ flex: 1 }}>
            <Text style={Type.title3} accessibilityRole="header">{title}</Text>
            <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>{subtitle}</Text>
          </View>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" style={styles.close}>
            <Icon sf="xmark" fallback="close" size={18} color={Colors.label} />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          <Text style={Type.headline}>Where did you sit?</Text>
          <Pressable onPress={() => set({ hunted: false, stand_name: null, deer_seen: null, winded: null, doe: false, buck: false })}
            accessibilityRole="button" accessibilityState={{ selected: !v.hunted }}
            style={({ pressed }) => [styles.option, pressed && { backgroundColor: Colors.fill }]}>
            <Text style={[Type.body, { flex: 1 }]}>Didn't hunt this sit</Text>
            {!v.hunted ? <Icon sf="checkmark" fallback="checkmark" size={16} color={Colors.tint} weight="semibold" /> : null}
          </Pressable>
          {stands.map((c) => {
            const on = v.hunted && v.stand_name === c.stand_name;
            const note = [c.stand_name === planned ? 'The plan' : null, c.note].filter(Boolean).join(' · ');
            return (
              <Pressable key={c.stand_name} disabled={c.disabled} onPress={() => set({ hunted: true, stand_name: c.stand_name })}
                accessibilityRole="button" accessibilityState={{ selected: on, disabled: !!c.disabled }}
                accessibilityLabel={`${standLabel(c.stand_name)}${note ? `, ${note}` : ''}`}
                style={({ pressed }) => [styles.option, pressed && { backgroundColor: Colors.fill }, c.disabled && { opacity: 0.45 }]}>
                <View style={{ flex: 1 }}>
                  <Text style={Type.body}>{standLabel(c.stand_name)}</Text>
                  {note ? <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>{note}</Text> : null}
                </View>
                {on ? <Icon sf="checkmark" fallback="checkmark" size={16} color={Colors.tint} weight="semibold" /> : null}
              </Pressable>
            );
          })}

          {v.hunted ? (
            <View style={{ gap: 10, marginTop: 12 }}>
              <Text style={Type.headline}>Deer seen</Text>
              <View style={styles.wrap}>
                {SEEN.map(([label, n]) => (
                  <Chip key={label} label={label} selected={v.deer_seen === n} onPress={() => set({ deer_seen: v.deer_seen === n ? null : n })} />
                ))}
              </View>
              <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>Leave blank if you don't remember — blank is "not recorded", not "none".</Text>

              <Text style={Type.headline}>Taken</Text>
              <View style={styles.wrap}>
                <Chip label="Doe down" selected={v.doe} onPress={() => set({ doe: !v.doe })} />
                <Chip label="Buck down" selected={v.buck} onPress={() => set({ buck: !v.buck })} />
              </View>
              {v.doe && !initial.doe ? (
                <Text style={[Type.footnote, { color: Colors.warning }]}>Hunters set to "Doe, then buck" switch to bucks for every sit after this one.</Text>
              ) : null}

              <Text style={Type.headline}>Did a deer wind you?</Text>
              <View style={styles.wrap}>
                <Chip label="Not recorded" selected={v.winded == null} onPress={() => set({ winded: null })} />
                <Chip label="No" selected={v.winded === false} onPress={() => set({ winded: false })} />
                <Chip label="Yes — blew or bolted" selected={v.winded === true} onPress={() => set({ winded: true })} />
              </View>
            </View>
          ) : null}

          <Text style={[Type.headline, { marginTop: 12 }]}>Notes</Text>
          <TextInput value={v.note} onChangeText={(t) => set({ note: t })} multiline maxLength={1000}
            placeholder="Anything worth remembering — where they came from, the wind you felt, why you moved"
            placeholderTextColor={Colors.tertiaryLabel} style={styles.note} accessibilityLabel="Notes for this sit" />

          <Pressable disabled={!canSave} onPress={() => onSave({ ...v, note: v.note.trim() })} accessibilityRole="button"
            accessibilityState={{ disabled: !canSave }}
            style={({ pressed }) => [styles.primary, (pressed || !canSave) && { opacity: 0.6 }]}>
            <Text style={[Type.headline, { color: Colors.onTint }]}>Save</Text>
          </Pressable>
          {onClear ? (
            <Pressable onPress={onClear} accessibilityRole="button" style={styles.link}>
              <Text style={[Type.subhead, { color: Colors.negative }]}>Remove this record (go back to the plan)</Text>
            </Pressable>
          ) : null}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 16 },
  close: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.fill },
  body: { paddingHorizontal: 16, paddingBottom: 48, gap: 4 },
  option: { minHeight: 48, paddingVertical: 8, paddingHorizontal: 12, borderRadius: 12, borderCurve: 'continuous', flexDirection: 'row', alignItems: 'center', gap: 10 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  note: { ...Type.body, minHeight: 96, padding: 12, borderRadius: 10, backgroundColor: Colors.fill, color: Colors.label, textAlignVertical: 'top' },
  primary: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.tintFill, marginTop: 16 },
  link: { minHeight: 44, justifyContent: 'center', alignItems: 'center' },
});
