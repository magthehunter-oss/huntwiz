import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Colors } from '../../../../constants/Colors';
import { Type } from '../../../../constants/Type';
import { EmptyState, ListGroup, ListRow, Loading, surface } from '../../../../components/ui';
import { Chip, Stepper, dayLabel } from '../../../../components/planner/PlanParts';
import { useProperty } from '../../../../lib/propertyStore';
import { createTrip, fetchTrips, lastTripOf, type TripRow } from '../../../../lib/plannerData';
import type { Property } from '../../../../lib/huntData';

// Hunt Planner home: this property's trips, and a new-trip form. Nothing here
// is specific to one property or one trip.

function localToday(timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function addDays(date: string, n: number): string {
  return new Date(Date.parse(date + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
}

export default function PlannerHome() {
  const { selected } = useProperty();
  if (!selected) return <EmptyState title="No property selected" body="Pick a property on Home first." />;
  return <PropertyTrips key={selected.slug} selected={selected} />;
}

function PropertyTrips({ selected }: { selected: Property }) {
  const router = useRouter();
  const [trips, setTrips] = useState<TripRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const today = selected ? localToday(selected.timezone) : new Date().toISOString().slice(0, 10);
  const [name, setName] = useState('');
  const [start, setStart] = useState(addDays(today, 1));
  const [days, setDays] = useState(4);
  const [hunters, setHunters] = useState(3);
  // Start from the last trip on this property (its hunters and left-out stands) unless turned off.
  const [copyLast, setCopyLast] = useState(true);
  const [saving, setSaving] = useState(false);
  const creating = useRef(false);
  const request = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; request.current++; }; }, []);

  const load = useCallback(async () => {
    const mine = ++request.current;
    setError(null);
    try { const rows = await fetchTrips(selected.slug); if (mine === request.current) setTrips(rows); }
    catch (e: any) { if (mine === request.current) setError(e?.message ?? 'Could not load trips.'); }
  }, [selected]);
  useFocusEffect(useCallback(() => { load(); return () => { request.current++; }; }, [load]));

  async function onCreate() {
    if (creating.current) return;
    creating.current = true;
    setSaving(true);
    try {
      const id = await createTrip({
        property_slug: selected.slug,
        name: name.trim() || `${selected.display_name} hunt`,
        start_date: start,
        end_date: addDays(start, days - 1),
        hunterCount: hunters,
        copyFromTripId: copyLast && selected ? lastTripOf(trips ?? [], selected.slug)?.id ?? null : null,
      });
      if (!mounted.current) return;
      setName('');
      router.push({ pathname: '/planner/[id]', params: { id, tab: 'setup' } });
    } catch (e: any) {
      if (mounted.current) Alert.alert('Could not create the trip', e?.message ?? 'Try again.');
    } finally {
      creating.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  const upcoming = (trips ?? []).filter((t) => t.end_date >= today);
  const past = (trips ?? []).filter((t) => t.end_date < today);
  const startChoices = Array.from({ length: 30 }, (_, i) => addDays(today, i));

  return (
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.body}>
      <Text style={[Type.subhead, { color: Colors.secondaryLabel, marginBottom: 16 }]}>
        {selected.display_name}. A plan recalculates from the latest forecast, wind and camera activity every time you open it.
      </Text>

      {trips == null && !error ? <Loading /> : null}
      {error ? <EmptyState title="Couldn’t refresh trips" body={error} action="Try again" onAction={load} /> : null}

      {upcoming.length ? (
        <ListGroup header="Trips">
          {upcoming.map((t, i) => (
            <ListRow key={t.id} title={t.name} subtitle={`${dayLabel(t.start_date)} – ${dayLabel(t.end_date)}${t.accepted_at ? ' · plan saved' : ' · not planned yet'}`}
              icon="calendar" iconFallback="calendar-outline" onPress={() => router.push({ pathname: '/planner/[id]', params: { id: t.id } })}
              last={i === upcoming.length - 1} />
          ))}
        </ListGroup>
      ) : null}

      <ListGroup header="New trip">
        <View style={[surface, styles.form]}>
          <TextInput
            value={name} onChangeText={setName} placeholder={`${selected.display_name} hunt`}
            placeholderTextColor={Colors.tertiaryLabel} style={styles.input} accessibilityLabel="Trip name (optional)" maxLength={60}
          />
          <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>First day</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {startChoices.map((d) => <Chip key={d} label={d === today ? 'Today' : dayLabel(d)} selected={d === start} onPress={() => setStart(d)} />)}
          </ScrollView>
          <Stepper label="Days" value={days} onChange={(v) => setDays(v ?? 1)} min={1} max={10} />
          {(() => {
            const last = selected ? lastTripOf(trips ?? [], selected.slug) : null;
            return last ? (
              <Chip label={copyLast ? `Same hunters & left-out stands as “${last.name}”` : `Start fresh (not from “${last.name}”)`}
                selected={copyLast} onPress={() => setCopyLast((v) => !v)} />
            ) : null;
          })()}
          {!(copyLast && selected && lastTripOf(trips ?? [], selected.slug)) ? (
            <Stepper label="Hunters" value={hunters} onChange={(v) => setHunters(v ?? 1)} min={1} max={6} />
          ) : null}
          <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
            {dayLabel(start)} – {dayLabel(addDays(start, days - 1))}. Names, goals and stands come next.
          </Text>
          <Pressable onPress={onCreate} disabled={saving} accessibilityRole="button"
            accessibilityState={{ disabled: saving, busy: saving }}
            style={({ pressed }) => [styles.primary, (pressed || saving) && { opacity: 0.6 }]}>
            <Text style={[Type.headline, { color: Colors.onTint }]}>{saving ? 'Creating…' : 'Create trip'}</Text>
          </Pressable>
        </View>
      </ListGroup>

      {past.length ? (
        <ListGroup header="Past trips">
          {past.map((t, i) => (
            <ListRow key={t.id} title={t.name} subtitle={`${dayLabel(t.start_date)} – ${dayLabel(t.end_date)}`}
              icon="clock" iconFallback="time-outline" iconColor={Colors.fillStrong}
              onPress={() => router.push({ pathname: '/planner/[id]', params: { id: t.id } })} last={i === past.length - 1} />
          ))}
        </ListGroup>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, paddingBottom: 96 },
  form: { padding: 16, gap: 12 },
  input: { ...Type.body, minHeight: 44, paddingHorizontal: 12, borderRadius: 10, backgroundColor: Colors.fill, color: Colors.label },
  primary: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.tintFill },
});
