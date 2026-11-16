import React, { createContext, useContext, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Colors } from '../../constants/Colors';
import { Type } from '../../constants/Type';
import { Icon } from '../Icon';
import { compassWord, type Assignment, type Goal, type HunterGoal, type PlannedSit } from '../../lib/planner';
import { suitabilityText } from '../../lib/scorePresentation';
import { standLabel } from '../../lib/outlookRank';

export const PlannerBusy = createContext(false);

// Shared building blocks for the Hunting Planner screens. Copy rules, from the
// design: Suitability is a planning score, never a chance of anything; unknown
// stays "unknown"; every number shows where it came from.

export function hunterLabel(h: { name: string | null; position: number }): string {
  return h.name?.trim() ? h.name.trim() : `Hunter ${h.position}`;
}

export const GOAL_LABEL: Record<HunterGoal, string> = {
  group: 'Doe, then buck',
  doe: 'Doe only',
  buck: 'Buck only',
  either: 'Any deer',
};
export const MODE_LABEL: Record<Goal, string> = { doe: 'doe', buck: 'buck', either: 'any deer' };

export function dayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function timeIn(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone });
}

export function stampIn(iso: string | null, timeZone: string): string {
  if (!iso) return 'unavailable';
  return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone });
}

/** Camera photo times are property-local wall clock with no zone. */
export function localStamp(wallClock: string | null): string {
  if (!wallClock) return 'unavailable';
  const [d, t] = wallClock.replace('T', ' ').split(' ');
  const [hh, mm] = (t ?? '00:00').split(':').map(Number);
  const h12 = ((hh + 11) % 12) + 1;
  return `${dayLabel(d)}, ${h12}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`;
}

export function sitHeading(sit: PlannedSit, timeZone: string): string {
  const part = sit.daypart === 'dawn' ? 'Morning' : 'Evening';
  return `${dayLabel(sit.date)} · ${part} · ${timeIn(sit.start, timeZone)}–${timeIn(sit.end, timeZone)}`;
}

export function windLabel(sit: PlannedSit): string {
  return sit.wind ? `Wind from ${compassWord(sit.wind.dir_deg)} · ${sit.wind.mph} mph` : 'Wind forecast unavailable';
}

// ---------------------------------------------------------------- small controls

export function Chip({ label, selected, onPress, disabled }: { label: string; selected?: boolean; onPress?: () => void; disabled?: boolean }) {
  const busy = useContext(PlannerBusy);
  const unavailable = disabled || busy || !onPress;
  return (
    <Pressable
      onPress={onPress}
      disabled={unavailable}
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected, disabled: !!unavailable }}
      style={({ pressed }) => [styles.chip, selected && styles.chipOn, pressed && { opacity: 0.6 }, disabled && { opacity: 0.4 }]}
    >
      <Text style={[Type.subhead, { color: selected ? Colors.onTint : Colors.label, fontWeight: selected ? '600' : '400' }]}>{label}</Text>
    </Pressable>
  );
}

export function Stepper({ label, value, display, onChange, min, max, step = 1 }: {
  label: string; value: number | null; display?: string; onChange: (v: number | null) => void;
  min: number; max: number; step?: number;
}) {
  const busy = useContext(PlannerBusy);
  const shown = display ?? (value == null ? 'Not set' : String(value));
  return (
    <View style={styles.stepper}>
      <Text style={[Type.body, { width: '100%' }]}>{label}</Text>
      <Pressable disabled={busy} accessibilityState={{ disabled: busy }} accessibilityRole="button" accessibilityLabel={`Decrease ${label}`} style={styles.stepBtn}
        onPress={() => onChange(value == null ? min : value - step < min ? null : value - step)}>
        <Icon sf="minus" fallback="remove" size={18} color={Colors.tint} />
      </Pressable>
      <Text style={[Type.headline, styles.stepValue]} accessibilityLabel={`${label}: ${shown}`}>{shown}</Text>
      <Pressable disabled={busy || (value != null && value >= max)} accessibilityState={{ disabled: busy || (value != null && value >= max) }} accessibilityRole="button" accessibilityLabel={`Increase ${label}`} style={styles.stepBtn}
        onPress={() => onChange(value == null ? min : Math.min(max, value + step))}>
        <Icon sf="plus" fallback="add" size={18} color={Colors.tint} />
      </Pressable>
    </View>
  );
}

const COMPASS8: [string, number][] = [['N', 0], ['NE', 45], ['E', 90], ['SE', 135], ['S', 180], ['SW', 225], ['W', 270], ['NW', 315]];

export function CompassPicker({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  return (
    <View style={styles.wrapRow}>
      <Chip label="Not set" selected={value == null} onPress={() => onChange(null)} />
      {COMPASS8.map(([w, d]) => <Chip key={w} label={w} selected={value === d} onPress={() => onChange(d)} />)}
    </View>
  );
}

export function Pill({ text, tone = 'neutral' }: { text: string; tone?: 'neutral' | 'good' | 'warn' | 'bad' }) {
  const color = tone === 'good' ? Colors.positive : tone === 'warn' ? Colors.warning : tone === 'bad' ? Colors.negative : Colors.secondaryLabel;
  return (
    <View style={[styles.pill, { borderColor: color }]}>
      <Text style={[Type.caption1, { color, fontWeight: '600' }]}>{text}</Text>
    </View>
  );
}

// ---------------------------------------------------------------- an assignment

export function AssignmentRow({ hunter, a, savedStand, frozen, hunterNames, onLock, onChoose, onRecord, last }: {
  hunter: { id: string; name: string | null; position: number };
  a: Assignment;
  /** The stand in the saved plan for this sit, when it differs from the recommendation. */
  savedStand?: string | null;
  frozen: boolean;
  hunterNames: Map<string, string>;
  onLock?: (on: boolean) => void;
  /** Open the stand chooser for this hunter and sit. */
  onChoose?: () => void;
  /** Record what really happened (a sit that has started). */
  onRecord?: () => void;
  last?: boolean;
}) {
  const busy = useContext(PlannerBusy);
  const [open, setOpen] = useState(false);
  // Started sits: show where they really sat against the plan; upcoming: the saved plan against the new recommendation.
  const changed = !frozen && savedStand !== undefined && savedStand !== a.stand_name;
  const offPlan = frozen && a.recorded && !a.sat_out && a.planned !== undefined && a.planned !== a.stand_name;
  return (
    <View style={[styles.row, !last && styles.rowRule]}>
      <Pressable onPress={() => setOpen((o) => !o)} accessibilityRole="button" accessibilityState={{ expanded: open }}
        accessibilityLabel={`${hunterLabel(hunter)}: ${a.stand_name ?? (a.sat_out ? 'did not hunt' : 'no safe assignment')}`}>
        <View style={styles.rowHead}>
          <Text style={[Type.subhead, { color: Colors.secondaryLabel, flex: 1 }]}>
            {hunterLabel(hunter)} · {MODE_LABEL[a.mode]}
          </Text>
          {a.locked ? <Pill text="Your pick" /> : null}
          {changed ? <Pill text="Changed" tone="warn" /> : null}
          {frozen && a.recorded ? <Pill text={a.sat_out ? 'Sat out' : 'Recorded'} tone="good" /> : null}
          {frozen && !a.recorded && a.stand_name ? <Pill text="Planned" /> : null}
        </View>
        {a.stand_name ? (
          <>
            <Text style={Type.title3}>{standLabel(a.stand_name)}</Text>
            <Text style={[Type.subhead, { color: Colors.label }]}>
              Suitability {suitabilityText(a.suitability)}
              {a.coverage != null ? ` · Evidence ${a.coverage}%` : ''}
              {a.lane ? ` · watch the ${a.lane} lane` : ''}
            </Text>
          </>
        ) : (
          <Text style={[Type.headline, { color: a.sat_out ? Colors.secondaryLabel : Colors.warning }]}>{a.no_assignment_reason ?? 'No safe assignment'}</Text>
        )}
        {changed ? (
          <Text style={[Type.footnote, { color: Colors.warning }]}>Saved plan: {savedStand ?? 'none'}</Text>
        ) : null}
        {offPlan ? (
          <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>The plan had {a.planned ? standLabel(a.planned) : 'no stand'}.</Text>
        ) : null}
        {a.warnings.length ? <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>{a.warnings.join(' · ')}</Text> : null}
        {frozen && onRecord ? (
          <Pressable disabled={busy} accessibilityState={{ disabled: busy }} onPress={onRecord} accessibilityRole="button"
            style={({ pressed }) => [styles.lockBtn, pressed && { opacity: 0.6 }]}>
            <Icon sf="square.and.pencil" fallback="create-outline" size={16} color={Colors.tint} />
            <Text style={[Type.subhead, { color: Colors.tint, fontWeight: '600' }]}>
              {a.recorded ? 'Change what happened' : 'Record where you sat'}
            </Text>
          </Pressable>
        ) : (
          <Text style={[Type.footnote, { color: Colors.tint, marginTop: 6 }]}>{open ? 'Hide details ↑' : 'Why this assignment? ↓'}</Text>
        )}
      </Pressable>

      {open ? (
        <View style={styles.detail}>
          {frozen ? (
            <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
              This sit has started or is over. The plan stays as saved; what you record is what the planner learns from.
            </Text>
          ) : null}
          {a.components.map((c) => (
            <View key={c.key} style={styles.compRow}>
              <Text style={[Type.footnote, { color: c.known ? Colors.label : Colors.secondaryLabel }]}>
                <Text style={{ fontWeight: '600' }}>{c.label}{c.known ? '' : ' (unknown)'}: </Text>{c.line}
              </Text>
            </View>
          ))}
          {a.components.length ? (
            <Text style={[Type.caption1, { color: Colors.secondaryLabel }]}>
              Suitability is the planner’s 0–100 score shown out of 10. It is not a chance of seeing or taking a deer.
              Unknown inputs count as typical for this property and lower the evidence figure.
            </Text>
          ) : null}
          {a.distances.length ? (
            <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
              {a.distances.map((d) => `${hunterNames.get(d.hunter_id) ?? 'Hunter'} ${d.meters} m away`).join(' · ')}
            </Text>
          ) : null}
          {a.alternatives.length ? (
            <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
              Next best: {a.alternatives.map((x) => `${standLabel(x.stand_name)} (${suitabilityText(x.suitability)}, evidence ${x.coverage}%)`).join(' · ')}
            </Text>
          ) : null}
          {!frozen && onChoose ? (
            <Pressable disabled={busy} accessibilityState={{ disabled: busy }} onPress={onChoose} accessibilityRole="button" style={({ pressed }) => [styles.lockBtn, pressed && { opacity: 0.6 }]}>
              <Icon sf="list.bullet" fallback="list-outline" size={16} color={Colors.tint} />
              <Text style={[Type.subhead, { color: Colors.tint, fontWeight: '600' }]}>Choose a different stand</Text>
            </Pressable>
          ) : null}
          {!frozen && onLock && a.stand_name ? (
            <Pressable disabled={busy} accessibilityState={{ disabled: busy }} onPress={() => onLock(!a.locked)} accessibilityRole="button" style={({ pressed }) => [styles.lockBtn, pressed && { opacity: 0.6 }]}>
              <Icon sf={a.locked ? 'lock.open' : 'lock'} fallback={a.locked ? 'lock-open-outline' : 'lock-closed-outline'} size={16} color={Colors.tint} />
              <Text style={[Type.subhead, { color: Colors.tint, fontWeight: '600' }]}>
                {a.locked ? 'Let the planner choose again' : `Keep ${hunterLabel(hunter)} at ${standLabel(a.stand_name)}`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export interface StandChoice {
  stand_name: string;
  /** Why it is unusual: left out of the trip, view blocked, another hunter there… */
  note?: string;
  /** Cannot be picked (marked unsafe or unavailable, or another hunter holds it this sit). */
  disabled?: boolean;
  current?: boolean;
}

/**
 * Pick a stand yourself. The pick is saved as a lock: refreshing or replanning
 * never moves it; only "Let the planner choose again" does. Stands marked unsafe
 * or unavailable, or already taken by another hunter this sit, cannot be chosen.
 */
export function StandChooser({ visible, title, subtitle, choices, onPick, onClose }: {
  visible: boolean; title: string; subtitle: string; choices: StandChoice[];
  onPick: (stand: string) => void; onClose: () => void;
}) {
  return (
    <Modal visible={visible} presentationStyle="pageSheet" animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: Colors.background }} accessibilityViewIsModal>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 16 }}>
          <View style={{ flex: 1 }}>
            <Text style={Type.title3} accessibilityRole="header">{title}</Text>
            <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>{subtitle}</Text>
          </View>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.fill }}>
            <Icon sf="xmark" fallback="close" size={18} color={Colors.label} />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}>
          {choices.map((c) => (
            <Pressable key={c.stand_name} disabled={c.disabled} onPress={() => onPick(c.stand_name)} accessibilityRole="button"
              accessibilityState={{ disabled: !!c.disabled, selected: !!c.current }}
              accessibilityLabel={`${standLabel(c.stand_name)}${c.note ? `, ${c.note}` : ''}`}
              style={({ pressed }) => [{ minHeight: 52, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 12, borderCurve: 'continuous', flexDirection: 'row', alignItems: 'center', gap: 10 },
                pressed && { backgroundColor: Colors.fill }, c.disabled && { opacity: 0.45 }]}>
              <View style={{ flex: 1 }}>
                <Text style={Type.body}>{standLabel(c.stand_name)}</Text>
                {c.note ? <Text style={[Type.footnote, { color: c.disabled ? Colors.secondaryLabel : Colors.warning }]}>{c.note}</Text> : null}
              </View>
              {c.current ? <Icon sf="checkmark" fallback="checkmark" size={16} color={Colors.tint} weight="semibold" /> : null}
            </Pressable>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  chip: { minHeight: 44, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 18, borderCurve: 'continuous', backgroundColor: Colors.fill, justifyContent: 'center' },
  chipOn: { backgroundColor: Colors.tintFill },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stepper: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, minHeight: 48 },
  stepBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.fill },
  stepValue: { flex: 1, minWidth: 72, textAlign: 'center' },
  pill: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  row: { paddingVertical: 12, gap: 2 },
  rowRule: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Colors.separator },
  rowHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  detail: { marginTop: 8, gap: 6 },
  compRow: { paddingVertical: 1 },
  lockBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
});
