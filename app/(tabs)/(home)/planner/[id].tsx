import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Colors } from '../../../../constants/Colors';
import { Type } from '../../../../constants/Type';
import { EmptyState, Loading, Segmented, surface } from '../../../../components/ui';
import {
  AssignmentRow, Chip, CompassPicker, GOAL_LABEL, Pill, PlannerBusy, StandChooser, Stepper, type StandChoice, dayLabel, hunterLabel, localStamp, sitHeading, stampIn, windLabel,
} from '../../../../components/planner/PlanParts';
import { SitReport, type SitReportValue } from '../../../../components/planner/SitReport';
import { RecapTab } from '../../../../components/planner/RecapTab';
import { refreshPlannerInputs } from '../../../../lib/datasets';
import { WindNote } from '../../../../components/WindNote';
import { standLabel } from '../../../../lib/outlookRank';
import { useProperty } from '../../../../lib/propertyStore';
import { suitabilityText } from '../../../../lib/scorePresentation';
import {
  buildPlan, daySessions, nextHunterPosition, sitOfEntry, tripDates, type Daypart, type DaySessions, type HunterGoal, type PlanInput,
  type PlannedSit, type PlanResult, type StandSettings, type TripEvent, type WindSensitivity,
} from '../../../../lib/planner';
import {
  acceptIfCurrent, addHunter, defaultSettings, deleteEvent, deleteSitRecord, fetchTripBundle, loadPlanInput, logEvent, removeHunter,
  deleteTrip, saveNote, saveSitRecord, saveStandSetting, sessionsPatch, setLock, updateHunter, updateTrip, writeRecap,
  type AcceptOutcome, type EventRow, type Freshness, type TripBundle,
} from '../../../../lib/plannerData';

type Tab = 'plan' | 'setup' | 'mine' | 'recap';

/** A day's sessions with one sit added or removed. */
function withSit(current: DaySessions, part: Daypart, on: boolean): DaySessions {
  const dawn = current === 'both' || current === 'dawn' ? !(part === 'dawn' && !on) : part === 'dawn' && on;
  const dusk = current === 'both' || current === 'dusk' ? !(part === 'dusk' && !on) : part === 'dusk' && on;
  return dawn && dusk ? 'both' : dawn ? 'dawn' : dusk ? 'dusk' : 'none';
}

/** The harvest entries for one hunter at one sit (entries from earlier builds are matched by time). */
function harvestsAt(events: EventRow[], sits: PlannedSit[], sitId: string, hunterId: string): EventRow[] {
  return events.filter((e) => e.hunter_id === hunterId && (e.kind === 'harvest_doe' || e.kind === 'harvest_buck') && sitOfEntry(e, sits) === sitId);
}

function addDays(date: string, n: number): string {
  return new Date(Date.parse(date + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
}

export default function TripScreen() {
  const { id, tab: tabParam } = useLocalSearchParams<{ id: string; tab?: string }>();
  return <TripDetail key={id} id={id} tabParam={tabParam} />;
}

function TripDetail({ id, tabParam }: { id: string; tabParam?: string }) {
  const router = useRouter();
  const { properties } = useProperty();
  const [tab, setTab] = useState<Tab>(tabParam === 'setup' ? 'setup' : tabParam === 'recap' ? 'recap' : 'plan');
  const [bundle, setBundle] = useState<TripBundle | null>(null);
  const [plan, setPlan] = useState<PlanResult | null>(null);
  const [planInput, setPlanInput] = useState<PlanInput | null>(null);
  const [report, setReport] = useState<{ sitId: string; hunterId: string } | null>(null);
  const [freshness, setFreshness] = useState<Freshness | null>(null);
  const [settings, setSettings] = useState<Map<string, StandSettings>>(new Map());
  const [standNames, setStandNames] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [editRevision, setEditRevision] = useState(0);
  const accepting = useRef(false);
  const editing = useRef(false);
  const loading = useRef(false);
  const request = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; request.current++; }; }, []);

  const property = useMemo(
    () => properties.find((p) => p.slug === bundle?.trip.property_slug) ?? null,
    [properties, bundle?.trip.property_slug],
  );

  // Every load is a full recalculation from the newest information.
  const load = useCallback(async () => {
    if (!id || !mounted.current) return;
    const mine = ++request.current;
    loading.current = true;
    setBusy(true);
    setError(null);
    try {
      const b = await fetchTripBundle(id);
      const prop = properties.find((p) => p.slug === b.trip.property_slug);
      if (!prop) throw new Error('This trip belongs to a property this account cannot see.');
      const { input, freshness: f } = await loadPlanInput(prop, b);
      if (mine !== request.current) return;
      const nextPlan = buildPlan(input);
      // Commit one coherent snapshot. Never show new trip settings with the old plan.
      setBundle(b);
      setSettings(new Map(input.settings.map((s) => [s.stand_name, s])));
      setStandNames(input.stands.map((s) => s.stand_name).sort((a, z) => a.localeCompare(z)));
      setPlan(nextPlan);
      setPlanInput(input);
      setFreshness(f);
      setDirty(false);
    } catch (e: any) {
      if (mine === request.current) setError(e?.message ?? 'Could not build the plan.');
    } finally {
      if (mine === request.current) { loading.current = false; setBusy(false); }
    }
  }, [id, properties]);

  useEffect(() => { load(); }, [load]);

  async function edit(title: string, save: () => Promise<void>) {
    if (editing.current || accepting.current || loading.current) return;
    editing.current = true;
    setBusy(true);
    try { await save(); }
    catch (e: any) {
      if (mounted.current) {
        setEditRevision((v) => v + 1); // Restore uncontrolled text fields to saved values too.
        Alert.alert(title, e?.message ?? 'Try again.');
      }
    }
    finally { editing.current = false; if (mounted.current) setBusy(false); }
  }

  // Setup edits are saved as they happen; the plan is recalculated when you go back to it.
  function switchTab(t: Tab) {
    if (editing.current || accepting.current || loading.current) return;
    setTab(t);
    if (t !== 'setup' && dirty) load();
  }

  const hunterNames = useMemo(
    () => new Map((bundle?.hunters ?? []).map((h) => [h.id, hunterLabel(h)])),
    [bundle?.hunters],
  );

  // The sit report sheet: one hunter, one sit, opened from the Plan, My sit or Recap tab.
  const reportSit = report && plan ? plan.sits.find((s) => s.sit_id === report.sitId) : undefined;
  const reportInitial = useMemo<SitReportValue>(() => {
    const empty: SitReportValue = { hunted: true, stand_name: null, deer_seen: null, winded: null, note: '', doe: false, buck: false };
    if (!report || !bundle || !plan) return empty;
    const rec = bundle.records.find((r) => r.sit_id === report.sitId && r.hunter_id === report.hunterId);
    const a = plan.sits.find((s) => s.sit_id === report.sitId)?.assignments.find((x) => x.hunter_id === report.hunterId);
    const h = harvestsAt(bundle.events, plan.sits, report.sitId, report.hunterId);
    return {
      hunted: rec ? rec.hunted : true,
      stand_name: rec ? rec.stand_name : a?.stand_name ?? null,
      deer_seen: rec?.deer_seen ?? null, winded: rec?.winded ?? null, note: rec?.note ?? '',
      doe: h.some((e) => e.kind === 'harvest_doe'), buck: h.some((e) => e.kind === 'harvest_buck'),
    };
  }, [report, bundle, plan]);

  if (!bundle && !error) return <Loading label="Building the plan…" />;
  if (!bundle) return <EmptyState title="Couldn't open this trip" body={error ?? ''} action="Try again" onAction={load} />;
  const { trip, hunters } = bundle;
  const tz = property?.timezone ?? 'America/New_York';

  const openReport = (sitId: string, hunterId: string) => {
    if (!bundle.historyEnabled) {
      Alert.alert('Needs a database update', 'Recording where you sat needs the planner_recap.sql change applied to the database first.');
      return;
    }
    setReport({ sitId, hunterId });
  };

  const saveReport = (v: SitReportValue) => {
    const target = report;
    setReport(null);
    if (!target || !plan) return;
    const sit = plan.sits.find((s) => s.sit_id === target.sitId);
    if (!sit) return;
    const run = () => edit('Could not save that sit', async () => {
      await saveSitRecord(trip.id, {
        sit_id: target.sitId, hunter_id: target.hunterId, hunted: v.hunted, stand_name: v.hunted ? v.stand_name : null,
        deer_seen: v.hunted ? v.deer_seen : null, winded: v.hunted ? v.winded : null, note: v.note || null,
      });
      // Harvests stay entries (a doe switches the group to bucks). Add or remove only the difference.
      const have = harvestsAt(bundle.events, plan.sits, target.sitId, target.hunterId);
      const want = { harvest_doe: v.hunted && v.doe, harvest_buck: v.hunted && v.buck };
      // Inside the sit, so "after this sit" means every later one.
      const at = new Date(Math.min(Date.now(), Date.parse(sit.end) - 60_000)).toISOString();
      for (const kind of ['harvest_doe', 'harvest_buck'] as const) {
        const mine = have.filter((e) => e.kind === kind);
        if (want[kind] && mine.length === 0) {
          await logEvent(trip.id, { kind, hunter_id: target.hunterId, stand_name: v.stand_name, sit_id: target.sitId, occurred_at: at });
        } else if (!want[kind]) {
          for (const e of mine) await deleteEvent(e.id);
        }
      }
      await load();
    });
    run();
  };

  const clearReport = () => {
    const target = report;
    setReport(null);
    if (!target) return;
    edit('Could not remove that record', async () => { await deleteSitRecord(trip.id, target.sitId, target.hunterId); await load(); });
  };

  const changeSit = (date: string, part: Daypart, on: boolean) => edit(on ? 'Could not add the sit' : 'Could not remove the sit', async () => {
    await updateTrip(trip.id, sessionsPatch(trip, date, withSit(daySessions(trip, date), part, on)));
    await load();
  });

  const standChange = (s: StandSettings) => edit('Could not save the stand', async () => {
    await saveStandSetting(trip.property_slug, s);
    if (property) refreshPlannerInputs(property);
    if (!mounted.current) return;
    setSettings((prev) => new Map(prev).set(s.stand_name, s)); setDirty(true);
  });

  return (
    <PlannerBusy.Provider value={busy}>
    <View style={{ flex: 1, backgroundColor: Colors.background }}>
      <Stack.Screen options={{ title: trip.name }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={styles.body}
        refreshControl={<RefreshControl refreshing={busy} onRefresh={() => { if (!editing.current && !accepting.current) load(); }} tintColor={Colors.label} />}
      >
        <Segmented
          options={[{ key: 'plan', label: 'Plan' }, { key: 'mine', label: 'My sit' }, { key: 'recap', label: 'Recap' }, { key: 'setup', label: 'Setup' }]}
          value={tab}
          onChange={(t) => switchTab(t as Tab)}
          style={{ marginBottom: 16 }}
        />
        {error ? <Text style={[Type.subhead, { color: Colors.negative, marginBottom: 12 }]}>{error}</Text> : null}
        {busy && <Text style={[Type.footnote, { color: Colors.secondaryLabel, marginBottom: 12 }]} accessibilityLiveRegion="polite">Updating trip…</Text>}

        {tab === 'plan' && plan ? (
          <PlanTab bundle={bundle} plan={plan} freshness={freshness} tz={tz} busy={busy || dirty || !!error} hunterNames={hunterNames}
            settings={settings} standNames={standNames}
            onAccept={async () => {
              // A double tap would otherwise see its own first save as "someone else saved".
              if (!property || accepting.current || editing.current || loading.current || dirty || error) return;
              accepting.current = true;
              setBusy(true);
              let outcome: AcceptOutcome;
              try { outcome = await acceptIfCurrent(property, trip.id, plan.saved, trip.accepted_at); }
              catch (e: any) { setBusy(false); Alert.alert('Could not save the plan', e?.message ?? 'Try again.'); return; }
              finally { accepting.current = false; }
              await load();
              if (!mounted.current) return;
              if (outcome === 'plan_changed') {
                Alert.alert('The plan just changed', 'Newer information moved at least one hunter. Nothing was saved. Review the updated plan, then save it.');
              } else if (outcome === 'saved_elsewhere') {
                Alert.alert('Someone else saved this plan', 'Another phone saved a plan for this trip a moment ago. Nothing was overwritten. Review the current plan, then accept again if needed.');
              }
            }}
            onLock={(sit_id, hunter_id, stand_name, on) => edit('Could not change the lock', async () => {
              await setLock(trip, { sit_id, hunter_id, stand_name }, on); await load();
            })}
            onRecord={openReport}
            onChangeSit={(date, part, on) => {
              if (on) { changeSit(date, part, true); return; }
              const sit = plan.sits.find((s) => s.date === date && s.daypart === part);
              const recorded = bundle.records.filter((r) => r.sit_id === `${date}|${part}`).length;
              Alert.alert(
                `Remove ${dayLabel(date)} ${part === 'dawn' ? 'morning' : 'evening'}?`,
                sit && sit.status !== 'upcoming'
                  ? `Use this when nobody hunted it. It leaves the plan and the recap${recorded ? `; the ${recorded} record${recorded > 1 ? 's' : ''} for it ${recorded > 1 ? 'are' : 'is'} kept and come back if you add the sit again` : ''}. One hunter sitting out? Record "Didn't hunt" for them instead.`
                  : 'The sit leaves the plan. You can add it back any time.',
                [{ text: 'Cancel', style: 'cancel' }, { text: 'Remove', style: 'destructive', onPress: () => changeSit(date, part, false) }],
              );
            }}
          />
        ) : null}

        {tab === 'recap' && planInput ? (
          <RecapTab bundle={bundle} input={planInput} tz={tz} hunterNames={hunterNames} settings={settings}
            onRecord={openReport}
            onStandChange={standChange}
            onSaveNote={(key, body) => edit('Could not save your notes', async () => {
              await saveNote(trip.id, key, body);
              if (!mounted.current) return;
              const text = body.trim();
              setBundle((b) => b && ({
                ...b,
                notes: text
                  ? [...b.notes.filter((n) => n.author_key !== key), { trip_id: trip.id, author_key: key, body: text, updated_at: new Date().toISOString() }]
                  : b.notes.filter((n) => n.author_key !== key),
              }));
            })}
            onWrite={(drafts, facts) => edit('Could not write the recap', async () => {
              // Save any unsaved typing first: the recap is written from the saved notes.
              for (const [key, body] of Object.entries(drafts)) {
                const before = bundle.notes.find((n) => n.author_key === key)?.body ?? '';
                if (body.trim() !== before) await saveNote(trip.id, key, body);
              }
              const out = await writeRecap(trip.id, facts);
              if ('error' in out) throw new Error(out.error);
              await load();
            })}
          />
        ) : null}

        {tab === 'setup' ? (
          <SetupTab key={editRevision} bundle={bundle} standNames={standNames} settings={settings} propertySlug={trip.property_slug}
            onTripChange={(patch) => edit('Could not save the trip', async () => {
              await updateTrip(trip.id, patch);
              if (!mounted.current) return;
              setBundle((b) => b && ({ ...b, trip: { ...b.trip, ...patch } })); setDirty(true);
            })}
            onHunterChange={(hid, patch) => edit('Could not save the hunter', async () => {
              await updateHunter(hid, patch);
              if (!mounted.current) return;
              setBundle((b) => b && ({ ...b, hunters: b.hunters.map((h) => h.id === hid ? { ...h, ...patch } : h) })); setDirty(true);
            })}
            onAddHunter={() => edit('Could not add a hunter', async () => {
              const position = nextHunterPosition(hunters.map((h) => h.position));
              if (position == null) return;
              await addHunter(trip.id, position); await load();
            })}
            onRemoveHunter={(hid) => edit('Could not remove the hunter', async () => { await removeHunter(hid); await load(); })}
            onDelete={() => {
              const logged = bundle.events.length;
              Alert.alert(
                `Delete “${trip.name}”?`,
                logged > 0
                  ? `This trip has ${logged} logged ${logged === 1 ? 'entry' : 'entries'}. Trips with logged sightings or harvests are kept so that history isn't lost.`
                  : 'The trip, its hunters and its saved plan are removed for everyone. Stand setup and camera photos are not affected.',
                logged > 0
                  ? [{ text: 'OK', style: 'cancel' }]
                  : [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => edit('Could not delete the trip', async () => {
                      await deleteTrip(trip.id);
                      if (mounted.current) router.back();
                    }) }],
              );
            }}
            onStandChange={standChange}
          />
        ) : null}

        {tab === 'mine' && plan ? (
          <MineTab bundle={bundle} plan={plan} tz={tz} hunterNames={hunterNames}
            onLog={(kind, hunter_id, stand_name, sit_id) => edit('Could not log that', async () => {
                await logEvent(trip.id, { kind, hunter_id, stand_name, sit_id });
                await load();
                if (mounted.current) Alert.alert('Logged', 'Review the latest recommendations on the Plan tab before accepting changes.');
            })}
            onUndo={(eid) => edit('Could not undo', async () => { await deleteEvent(eid); await load(); })}
            onRecord={openReport}
          />
        ) : null}
      </ScrollView>

      <SitReport
        visible={!!report && !!reportSit}
        title={report ? `${hunterNames.get(report.hunterId) ?? 'Hunter'} — what happened` : ''}
        subtitle={reportSit ? sitHeading(reportSit, tz) : ''}
        stands={standNames.map((name) => {
          const st = settings.get(name);
          const other = reportSit?.assignments.find((x) => x.stand_name === name && x.hunter_id !== report?.hunterId && x.recorded);
          const notes = [
            other ? `${hunterNames.get(other.hunter_id) ?? 'Another hunter'} is recorded here` : null,
            st && !st.available ? 'marked unavailable' : null,
          ].filter(Boolean);
          return { stand_name: name, note: notes.length ? notes.join(' · ') : undefined };
        })}
        planned={reportSit?.assignments.find((x) => x.hunter_id === report?.hunterId)?.planned}
        initial={reportInitial}
        onSave={saveReport}
        onClear={report && bundle.records.some((r) => r.sit_id === report.sitId && r.hunter_id === report.hunterId) ? clearReport : undefined}
        onClose={() => setReport(null)}
      />
    </View>
    </PlannerBusy.Provider>
  );
}

// ================================================================ Plan

function PlanTab({ bundle, plan, freshness, tz, busy, hunterNames, settings, standNames, onAccept, onLock, onRecord, onChangeSit }: {
  bundle: TripBundle; plan: PlanResult; freshness: Freshness | null; tz: string; busy: boolean;
  hunterNames: Map<string, string>; settings: Map<string, StandSettings>; standNames: string[];
  onAccept: () => void; onLock: (sit: string, hunter: string, stand: string, on: boolean) => void;
  onRecord: (sit: string, hunter: string) => void;
  /** Add or remove one sit (morning or evening) on one day. */
  onChangeSit: (date: string, part: Daypart, on: boolean) => void;
}) {
  const { trip, hunters } = bundle;
  const accepted = trip.accepted_plan;
  const savedBy = new Map((accepted?.sits ?? []).map((s) => [s.sit_id, s]));
  const usable = standNames.filter((n) => !trip.excluded_stands.includes(n));
  const noWalk = usable.filter((n) => settings.get(n)?.walk_in_from_deg == null).length;
  const noCondition = usable.filter((n) => settings.get(n)?.condition == null).length;
  const [choosing, setChoosing] = useState<{ sitId: string; hunterId: string } | null>(null);

  /** Every stand for the chooser, with why it is unusual and whether it can be picked. */
  const choicesFor = (sitId: string, hunterId: string): StandChoice[] => {
    const sit = plan.sits.find((x) => x.sit_id === sitId);
    const mine = sit?.assignments.find((x) => x.hunter_id === hunterId)?.stand_name ?? null;
    return standNames.map((name) => {
      const st = settings.get(name);
      const holder = sit?.assignments.find((x) => x.stand_name === name && x.hunter_id !== hunterId);
      if (holder) return { stand_name: name, note: `${hunterNames.get(holder.hunter_id) ?? 'Another hunter'} is here this sit`, disabled: true };
      if (st && !st.available) return { stand_name: name, note: 'Marked unavailable', disabled: true };
      if (st?.condition === 'unsafe') return { stand_name: name, note: 'Marked unsafe', disabled: true };
      const notes = [
        trip.excluded_stands.includes(name) ? 'left out of this trip' : null,
        st?.visibility === 'blocked' ? 'view marked blocked' : st?.visibility === 'limited' ? 'view limited' : null,
        st?.condition === 'needs_work' ? 'needs work' : null,
      ].filter(Boolean);
      return { stand_name: name, note: notes.length ? `Your call — ${notes.join(', ')}` : undefined, current: name === mine };
    });
  };
  const chooserSit = choosing ? plan.sits.find((x) => x.sit_id === choosing.sitId) : undefined;

  return (
    <View style={{ gap: 16 }}>
      <View style={[surface, styles.card]}>
        <Text style={Type.headline}>
          {!accepted ? 'Not saved yet' : plan.changes.length ? `${plan.changes.length} change${plan.changes.length > 1 ? 's' : ''} since you saved` : 'Matches your saved plan'}
        </Text>
        <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>
          {!accepted
            ? 'This plan uses the information available right now. Save it to make it the trip\'s plan; it will keep checking for newer information.'
            : plan.changes.length
              ? `Saved ${stampIn(trip.accepted_at, tz)}. Newer information suggests these changes. Nothing changes until you accept.`
              : `Saved ${stampIn(trip.accepted_at, tz)} and still the best fit for the latest information.`}
        </Text>
        {plan.changes.map((c, i) => (
          <Text key={i} style={[Type.footnote, { color: Colors.label }]}>
            • {dayLabel(c.sit_id.split('|')[0])} {c.sit_id.endsWith('dawn') ? 'morning' : 'evening'}, {hunterNames.get(c.hunter_id) ?? 'Hunter'}: {c.from ? standLabel(c.from) : 'none'} → {c.to ? standLabel(c.to) : 'no safe assignment'}. {c.reason}
          </Text>
        ))}
        {!accepted || plan.changes.length ? (
          <Pressable onPress={onAccept} disabled={busy} accessibilityState={{ disabled: busy }} accessibilityRole="button" style={({ pressed }) => [styles.primary, (pressed || busy) && { opacity: 0.6 }]}>
            <Text style={[Type.headline, { color: Colors.onTint }]}>{!accepted ? 'Save this plan' : 'Accept changes'}</Text>
          </Pressable>
        ) : null}
        {plan.sits.length ? (
          <Pressable onPress={() => { Share.share({ message: planText(bundle, plan, tz, hunterNames) }).catch(() => {}); }}
            accessibilityRole="button" accessibilityLabel="Share this plan as text"
            style={({ pressed }) => [styles.link, { alignItems: 'center', opacity: pressed ? 0.6 : 1 }]}>
            <Text style={[Type.headline, { color: Colors.tint }]}>Share plan</Text>
          </Pressable>
        ) : null}
      </View>

      {freshness ? (
        <View style={styles.fresh}>
          <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
            Calculated {stampIn(freshness.computedAt, tz)} · movement forecast {stampIn(freshness.forecastAt, tz)} · newest camera photo {localStamp(freshness.newestPhoto)}
          </Text>
          <WindNote source={freshness.windSource} at={freshness.windIssuedAt} />
          {freshness.missing.length ? (
            <Text style={[Type.footnote, { color: Colors.warning }]}>Unavailable right now: {freshness.missing.join(', ')}. The plan treats them as unknown.</Text>
          ) : null}
          <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>Pull down to recalculate.</Text>
        </View>
      ) : null}

      {noWalk || noCondition ? (
        <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
          Setup: {noWalk ? `walk-in direction not set for ${noWalk} stand${noWalk > 1 ? 's' : ''}` : ''}{noWalk && noCondition ? '; ' : ''}
          {noCondition ? `condition not set for ${noCondition}` : ''}. Those checks count as unknown.
        </Text>
      ) : null}

      {plan.sits.length === 0 ? (
        <EmptyState title="No sits in this trip" body="Every day is marked no hunting, or the sun times could not be worked out. Add a sit below or check Setup." />
      ) : null}

      {tripDates(trip).map((date) => {
        const daySits = plan.sits.filter((s) => s.date === date);
        const missing = (['dawn', 'dusk'] as Daypart[]).filter((p) => !daySits.some((s) => s.daypart === p));
        return (
          <React.Fragment key={date}>
            {daySits.map((sit) => {
              const saved = savedBy.get(sit.sit_id);
              return (
                <View key={sit.sit_id} style={[surface, styles.card]}>
                  <View style={styles.sitHead}>
                    <Text style={[Type.headline, { flex: 1 }]}>{sitHeading(sit, tz)}</Text>
                    {sit.status === 'done' ? <Pill text="Done" /> : sit.status === 'in_progress' ? <Pill text="Now" tone="good" /> : null}
                  </View>
                  <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>{windLabel(sit)}</Text>
                  {sit.frozen && sit.assignments.some((a) => !a.recorded) ? (
                    <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>Went somewhere else, or sat it out? Open a hunter and record it.</Text>
                  ) : null}
                  {sit.assignments.map((a, i) => {
                    const h = hunters.find((x) => x.id === a.hunter_id);
                    if (!h) return null;
                    const savedStand = saved ? (saved.assignments.find((x) => x.hunter_id === a.hunter_id)?.stand_name ?? null) : undefined;
                    return (
                      <AssignmentRow key={a.hunter_id} hunter={h} a={a} savedStand={savedStand} frozen={sit.frozen}
                        hunterNames={hunterNames} last={i === sit.assignments.length - 1}
                        onLock={(on) => a.stand_name && onLock(sit.sit_id, a.hunter_id, a.stand_name, on)}
                        onChoose={() => setChoosing({ sitId: sit.sit_id, hunterId: a.hunter_id })}
                        onRecord={sit.status !== 'upcoming' ? () => onRecord(sit.sit_id, a.hunter_id) : undefined} />
                    );
                  })}
                  <Pressable disabled={busy} accessibilityState={{ disabled: busy }} onPress={() => onChangeSit(sit.date, sit.daypart, false)}
                    accessibilityRole="button" accessibilityLabel={`Remove the ${dayLabel(sit.date)} ${sit.daypart === 'dawn' ? 'morning' : 'evening'} sit`}
                    style={({ pressed }) => [styles.link, (pressed || busy) && { opacity: 0.6 }]}>
                    <Text style={[Type.subhead, { color: Colors.negative }]}>{sit.status === 'upcoming' ? 'Remove this sit' : "Nobody hunted this — remove it"}</Text>
                  </Pressable>
                </View>
              );
            })}
            {missing.length ? (
              <View style={styles.addRow}>
                <Text style={[Type.footnote, { color: Colors.secondaryLabel, flex: 1 }]}>
                  {dayLabel(date)}: {missing.length === 2 ? 'no sits' : `no ${missing[0] === 'dawn' ? 'morning' : 'evening'} sit`}
                </Text>
                {missing.map((p) => (
                  <Chip key={p} label={`Add ${p === 'dawn' ? 'morning' : 'evening'}`} onPress={() => onChangeSit(date, p, true)} />
                ))}
              </View>
            ) : null}
          </React.Fragment>
        );
      })}

      <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
        Suitability is the existing planner score shown out of 10, not a chance of seeing or taking a deer. Trip goals, pressure and locks can make it differ from the general outlook. Evidence shows how much rests on real data.
      </Text>

      <StandChooser
        visible={!!choosing}
        title={`Choose a stand for ${choosing ? hunterNames.get(choosing.hunterId) ?? 'this hunter' : ''}`}
        subtitle={chooserSit ? `${sitHeading(chooserSit, tz)} · your pick stays when the plan refreshes` : ''}
        choices={choosing ? choicesFor(choosing.sitId, choosing.hunterId) : []}
        onPick={(stand) => { const c = choosing; setChoosing(null); if (c) onLock(c.sitId, c.hunterId, stand, true); }}
        onClose={() => setChoosing(null)}
      />
    </View>
  );
}

/** The plan as plain text for the iPhone share sheet (Messages, email, notes). */
function planText(bundle: TripBundle, plan: PlanResult, tz: string, hunterNames: Map<string, string>): string {
  const { trip } = bundle;
  const lines = [`${trip.name} (${dayLabel(trip.start_date)} – ${dayLabel(trip.end_date)})`,
    trip.accepted_plan ? 'Saved plan' : 'Suggested plan, not saved yet'];
  for (const sit of plan.sits) {
    lines.push('', sitHeading(sit, tz), windLabel(sit));
    for (const a of sit.assignments) {
      lines.push(`• ${hunterNames.get(a.hunter_id) ?? 'Hunter'}: ${a.stand_name ? standLabel(a.stand_name) : 'no safe stand'}`);
    }
  }
  lines.push('', 'Sent from Hunt Wizard');
  return lines.join('\n');
}

// ================================================================ Setup

function SetupTab({ bundle, standNames, settings, propertySlug, onTripChange, onHunterChange, onAddHunter, onRemoveHunter, onStandChange, onDelete }: {
  bundle: TripBundle; standNames: string[]; settings: Map<string, StandSettings>; propertySlug: string;
  onTripChange: (p: Parameters<typeof updateTrip>[1]) => void;
  onHunterChange: (id: string, p: { name?: string | null; weapon?: string | null; goal?: HunterGoal }) => void;
  onAddHunter: () => void; onRemoveHunter: (id: string) => void; onStandChange: (s: StandSettings) => void;
  onDelete: () => void;
}) {
  const { trip, hunters } = bundle;
  const busy = useContext(PlannerBusy);
  const [openStand, setOpenStand] = useState<string | null>(null);
  const dates = tripDates(trip);
  const days = dates.length;

  // One choice per day: arriving Thursday afternoon is "Evening", leaving
  // Sunday at noon is "Morning". Saved to the per-day map (and mirrored into the
  // older lists so earlier app builds still understand no-hunt / morning-only).
  const setDay = (d: string, value: DaySessions) => onTripChange(sessionsPatch(trip, d, value));

  return (
    <View style={{ gap: 20 }}>
      <View style={[surface, styles.card]}>
        <Text style={Type.headline}>Trip</Text>
        <TextInput editable={!busy} defaultValue={trip.name} onEndEditing={(e) => e.nativeEvent.text.trim() && onTripChange({ name: e.nativeEvent.text.trim() })}
          style={styles.input} accessibilityLabel="Trip name" maxLength={60} placeholderTextColor={Colors.tertiaryLabel} />
        <Stepper label="Days" value={days} min={1} max={10}
          display={`${days} (${dayLabel(trip.start_date)} – ${dayLabel(trip.end_date)})`}
          onChange={(v) => onTripChange({ end_date: addDays(trip.start_date, (v ?? 1) - 1) })} />
        <View style={styles.wrap}>
          <Chip label="Mornings & evenings" selected={trip.sits === 'both'} onPress={() => onTripChange({ sits: 'both' })} />
          <Chip label="Mornings" selected={trip.sits === 'dawn'} onPress={() => onTripChange({ sits: 'dawn' })} />
          <Chip label="Evenings" selected={trip.sits === 'dusk'} onPress={() => onTripChange({ sits: 'dusk' })} />
        </View>
        <Text style={[Type.subhead, { color: Colors.secondaryLabel, marginTop: 4 }]}>When you can hunt each day</Text>
        {dates.map((d) => {
          const mode = daySessions(trip, d);
          return (
            <View key={d} style={styles.dayRow}>
              <Text style={[Type.body, { width: 110 }]}>{dayLabel(d)}</Text>
              <View style={styles.wrap}>
                <Chip label="Morning & evening" selected={mode === 'both'} onPress={() => setDay(d, 'both')} />
                <Chip label="Morning" selected={mode === 'dawn'} onPress={() => setDay(d, 'dawn')} />
                <Chip label="Evening" selected={mode === 'dusk'} onPress={() => setDay(d, 'dusk')} />
                <Chip label="No hunting" selected={mode === 'none'} onPress={() => setDay(d, 'none')} />
              </View>
            </View>
          );
        })}
        <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>Sit times follow sunrise and sunset for each day automatically. Check your state's season and Sunday rules.</Text>
      </View>

      <View style={[surface, styles.card]}>
        <Text style={Type.headline}>Hunters</Text>
        {hunters.map((h) => (
          <View key={h.id} style={styles.hunter}>
            <View style={styles.hunterHead}>
              <TextInput editable={!busy} defaultValue={h.name ?? ''} placeholder={`Hunter ${h.position} (name optional)`} placeholderTextColor={Colors.tertiaryLabel}
                onEndEditing={(e) => onHunterChange(h.id, { name: e.nativeEvent.text.trim() || null })}
                style={[styles.input, { flex: 1 }]} accessibilityLabel={`Hunter ${h.position} name`} maxLength={40} />
              {hunters.length > 1 ? (
                <Pressable disabled={busy} accessibilityState={{ disabled: busy }} onPress={() => onRemoveHunter(h.id)} accessibilityRole="button" accessibilityLabel={`Remove ${hunterLabel(h)}`} style={styles.remove}>
                  <Text style={[Type.subhead, { color: Colors.negative }]}>Remove</Text>
                </Pressable>
              ) : null}
            </View>
            <TextInput editable={!busy} defaultValue={h.weapon ?? ''} placeholder="Weapon (optional)" placeholderTextColor={Colors.tertiaryLabel}
              onEndEditing={(e) => onHunterChange(h.id, { weapon: e.nativeEvent.text.trim() || null })}
              style={styles.input} accessibilityLabel={`${hunterLabel(h)} weapon`} maxLength={30} />
            <View style={styles.wrap}>
              {(['group', 'doe', 'buck', 'either'] as HunterGoal[]).map((g) => (
                <Chip key={g} label={GOAL_LABEL[g]} selected={h.goal === g} onPress={() => onHunterChange(h.id, { goal: g })} />
              ))}
            </View>
          </View>
        ))}
        {hunters.length < 6 ? (
          <Pressable disabled={busy} accessibilityState={{ disabled: busy }} onPress={onAddHunter} accessibilityRole="button" style={styles.link}>
            <Text style={[Type.headline, { color: Colors.tint }]}>Add a hunter</Text>
          </Pressable>
        ) : null}
        <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>"Doe, then buck" follows the group: everyone hunts a doe until one is logged, then bucks.</Text>
      </View>

      <View style={[surface, styles.card]}>
        <Text style={Type.headline}>Stands</Text>
        <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>Tap a stand to set how it is right now. These settings are shared with everyone and kept for future trips.</Text>
        {standNames.map((name) => {
          const s = settings.get(name) ?? defaultSettings(name);
          const inTrip = !trip.excluded_stands.includes(name);
          const open = openStand === name;
          const summary = [
            inTrip ? null : 'left out of this trip',
            s.available ? null : 'unavailable',
            s.condition === 'unsafe' ? 'unsafe' : s.condition === 'needs_work' ? 'needs work' : null,
            s.visibility === 'blocked' ? 'view blocked' : s.visibility === 'limited' ? 'view limited' : null,
            s.owner_rating != null ? `rated ${s.owner_rating}/10` : null,
            s.walk_in_from_deg != null ? 'walk-in set' : null,
            s.wind_sensitivity === 'less' ? 'wind matters less' : s.wind_sensitivity === 'more' ? 'wind matters more' : null,
          ].filter(Boolean).join(' · ');
          return (
            <View key={name} style={styles.standRow}>
              <Pressable onPress={() => setOpenStand(open ? null : name)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={{ minHeight: 44, justifyContent: 'center' }}>
                <Text style={[Type.body, { color: inTrip && s.available ? Colors.label : Colors.secondaryLabel }]}>{name}</Text>
                {summary ? <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>{summary}</Text> : null}
              </Pressable>
              {open ? (
                <View style={{ gap: 10, paddingBottom: 8 }}>
                  <View style={styles.wrap}>
                    <Chip label="Use on this trip" selected={inTrip}
                      onPress={() => onTripChange({ excluded_stands: inTrip ? [...trip.excluded_stands, name] : trip.excluded_stands.filter((x) => x !== name) })} />
                    <Chip label={s.available ? 'Available' : 'Unavailable'} selected={s.available} onPress={() => onStandChange({ ...s, available: !s.available })} />
                  </View>
                  <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>Condition</Text>
                  <View style={styles.wrap}>
                    <Chip label="Not set" selected={s.condition == null} onPress={() => onStandChange({ ...s, condition: null })} />
                    <Chip label="OK" selected={s.condition === 'ok'} onPress={() => onStandChange({ ...s, condition: 'ok' })} />
                    <Chip label="Needs work" selected={s.condition === 'needs_work'} onPress={() => onStandChange({ ...s, condition: 'needs_work' })} />
                    <Chip label="Unsafe" selected={s.condition === 'unsafe'} onPress={() => onStandChange({ ...s, condition: 'unsafe' })} />
                  </View>
                  <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>View (e.g. cotton not picked)</Text>
                  <View style={styles.wrap}>
                    <Chip label="Not set" selected={s.visibility == null} onPress={() => onStandChange({ ...s, visibility: null })} />
                    <Chip label="Open" selected={s.visibility === 'open'} onPress={() => onStandChange({ ...s, visibility: 'open' })} />
                    <Chip label="Limited" selected={s.visibility === 'limited'} onPress={() => onStandChange({ ...s, visibility: 'limited' })} />
                    <Chip label="Blocked" selected={s.visibility === 'blocked'} onPress={() => onStandChange({ ...s, visibility: 'blocked' })} />
                  </View>
                  <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>You walk in from the…</Text>
                  <CompassPicker value={s.walk_in_from_deg} onChange={(v) => onStandChange({ ...s, walk_in_from_deg: v })} />
                  <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>How much the wind at the stand matters</Text>
                  <View style={styles.wrap}>
                    {([['less', 'Less (high stand)'], ['normal', 'Normal'], ['more', 'More (ground / low)']] as [WindSensitivity, string][]).map(([k, label]) => (
                      <Chip key={k} label={label} selected={(s.wind_sensitivity ?? 'normal') === k}
                        onPress={() => onStandChange({ ...s, wind_sensitivity: k === 'normal' ? null : k })} />
                    ))}
                  </View>
                  <Stepper label="Your rating" value={s.owner_rating} display={s.owner_rating == null ? 'Not set' : `${s.owner_rating}/10`}
                    min={1} max={10} onChange={(v) => onStandChange({ ...s, owner_rating: v })} />
                </View>
              ) : null}
            </View>
          );
        })}
      </View>

      <Pressable disabled={busy} accessibilityState={{ disabled: busy }} onPress={onDelete} accessibilityRole="button"
        style={({ pressed }) => [styles.link, { alignItems: 'center', opacity: pressed || busy ? 0.6 : 1 }]}>
        <Text style={[Type.headline, { color: Colors.negative }]}>Delete this trip</Text>
      </Pressable>
    </View>
  );
}

// ================================================================ My sit

function MineTab({ bundle, plan, tz, hunterNames, onLog, onUndo, onRecord }: {
  bundle: TripBundle; plan: PlanResult; tz: string; hunterNames: Map<string, string>;
  onLog: (kind: TripEvent['kind'], hunter_id: string, stand_name: string | null, sit_id: string | null) => void;
  onUndo: (eventId: number) => void;
  onRecord: (sit: string, hunter: string) => void;
}) {
  const { trip, hunters, events } = bundle;
  const busy = useContext(PlannerBusy);
  const [me, setMe] = useState<string>(hunters[0]?.id ?? '');
  useEffect(() => { if (!hunters.some((h) => h.id === me)) setMe(hunters[0]?.id ?? ''); }, [hunters, me]);
  const accepted = trip.accepted_plan;
  const next = plan.sits.find((s) => s.status !== 'done');
  // What a log entry belongs to: the sit under way, else one that ended in the
  // last 3 hours (logging on the walk out), else the next one.
  const now = Date.now();
  const justEnded = [...plan.sits].reverse().find((s) => s.status === 'done' && now - Date.parse(s.end) < 3 * 3600_000);
  const logSit = plan.sits.find((s) => s.status === 'in_progress') ?? justEnded ?? next;
  const logStand = logSit?.assignments.find((a) => a.hunter_id === me)?.stand_name ?? null;
  const recommended = next?.assignments.find((a) => a.hunter_id === me);
  // undefined = this sit is not in the saved plan (e.g. days were added after saving)
  const savedSit = next && accepted ? accepted.sits.find((s) => s.sit_id === next.sit_id) : undefined;
  const savedStand = savedSit ? (savedSit.assignments.find((a) => a.hunter_id === me)?.stand_name ?? null) : undefined;
  // A recorded sit shows where you really are; otherwise the saved plan, then the latest recommendation.
  const stand = recommended?.recorded ? recommended.stand_name : savedStand !== undefined ? savedStand : recommended?.stand_name ?? null;
  const detail = recommended && recommended.stand_name === stand ? recommended : null;
  const order: string[] = ['stand_wind', 'access_wind', 'season', 'recent', 'rating', 'owner'];

  const LOG: { kind: TripEvent['kind']; label: string }[] = [
    { kind: 'harvest_doe', label: 'Doe down' },
    { kind: 'harvest_buck', label: 'Buck down' },
    { kind: 'saw_deer', label: 'Saw deer' },
    { kind: 'stand_unavailable', label: 'Stand unusable' },
  ];

  return (
    <View style={{ gap: 16 }}>
      <View style={styles.wrap}>
        {hunters.map((h) => <Chip key={h.id} label={hunterLabel(h)} selected={h.id === me} onPress={() => setMe(h.id)} />)}
      </View>

      {!next ? (
        <EmptyState title="No sits left" body="Every sit on this trip is over." />
      ) : (
        <View style={[surface, styles.card]}>
          <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>
            {savedSit ? 'From the saved plan' : accepted ? 'This sit is not in the saved plan yet — latest recommendation' : 'Not saved yet — from the latest recommendation'}
          </Text>
          <Text style={Type.headline}>{sitHeading(next, tz)}</Text>
          <Text style={Type.title2}>{stand ?? 'No safe assignment'}</Text>
          {recommended && !stand ? <Text style={[Type.subhead, { color: Colors.warning }]}>{recommended.no_assignment_reason}</Text> : null}
          {savedStand !== undefined && recommended && !recommended.recorded && recommended.stand_name !== savedStand ? (
            <Text style={[Type.subhead, { color: Colors.warning }]}>
              Newer information recommends {recommended.stand_name ?? 'no stand'} instead. Review it on the Plan tab.
            </Text>
          ) : null}
          <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>
            {windLabel(next)}{detail?.lane ? ` · watch the ${detail.lane} lane` : ''}
          </Text>
          {detail ? (
            <>
              {[...detail.components].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)).map((c) => (
                <Text key={c.key} style={[Type.footnote, { color: c.known ? Colors.label : Colors.secondaryLabel }]}>
                  <Text style={{ fontWeight: '600' }}>{c.label}: </Text>{c.line}
                </Text>
              ))}
              <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
                Suitability {suitabilityText(detail.suitability)} · Evidence {detail.coverage}% — a planning score, not a chance of a deer.
              </Text>
              {detail.distances.length ? (
                <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
                  {detail.distances.map((d) => `${hunterNames.get(d.hunter_id) ?? 'Hunter'} is ${d.meters} m away`).join(' · ')}
                </Text>
              ) : null}
            </>
          ) : null}
        </View>
      )}

      <View style={[surface, styles.card]}>
        <Text style={Type.headline}>Log what happened</Text>
        <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
          {logSit ? `${sitHeading(logSit, tz)} · ` : ''}{hunterNames.get(me) ?? 'this hunter'}{logStand ? ` at ${standLabel(logStand)}` : ''}. The remaining plan is recalculated; finished sits and locks stay put.
        </Text>
        <View style={styles.wrap}>
          {LOG.map((l) => (
            <Chip key={l.kind} label={l.label} disabled={!me || (l.kind === 'stand_unavailable' && !logStand)} onPress={() => {
              if (l.kind === 'stand_unavailable' && !logStand) return;
              const sitId = logSit?.sit_id ?? null;
              if (l.kind === 'harvest_doe') {
                // One tap here switches the whole group to bucks; make it deliberate.
                Alert.alert(
                  `Log a doe for ${hunterNames.get(me) ?? 'this hunter'}?`,
                  'Everyone set to "Doe, then buck" switches to bucks for the rest of the trip. You can undo it below.',
                  [{ text: 'Cancel', style: 'cancel' }, { text: 'Log doe', onPress: () => onLog(l.kind, me, logStand, sitId) }],
                );
                return;
              }
              onLog(l.kind, me, logStand, sitId);
            }} />
          ))}
        </View>
        {logSit && logSit.status !== 'upcoming' && me ? (
          <Pressable disabled={busy} accessibilityState={{ disabled: busy }} onPress={() => onRecord(logSit.sit_id, me)} accessibilityRole="button"
            style={({ pressed }) => [styles.link, (pressed || busy) && { opacity: 0.6 }]}>
            <Text style={[Type.headline, { color: Colors.tint }]}>Not at {logStand ? standLabel(logStand) : 'that stand'}? Record where you sat</Text>
          </Pressable>
        ) : null}
        {events.slice().reverse().slice(0, 8).map((e) => (
          <View key={e.id} style={styles.event}>
            <Text style={[Type.footnote, { flex: 1 }]}>
              {stampIn(e.occurred_at, tz)} · {hunterNames.get(e.hunter_id ?? '') ?? 'Someone'} · {LOG.find((l) => l.kind === e.kind)?.label ?? e.kind}{e.stand_name ? ` · ${standLabel(e.stand_name)}` : ''}
            </Text>
            <Pressable disabled={busy} accessibilityState={{ disabled: busy }} onPress={() => onUndo(e.id)} accessibilityRole="button" accessibilityLabel="Undo this entry" style={styles.undo}>
              <Text style={[Type.footnote, { color: Colors.tint }]}>Undo</Text>
            </Pressable>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, paddingBottom: 96 },
  card: { padding: 16, gap: 8 },
  sitHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  fresh: { gap: 4, paddingHorizontal: 4 },
  primary: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.tintFill, marginTop: 4 },
  input: { ...Type.body, minHeight: 44, paddingHorizontal: 12, borderRadius: 10, backgroundColor: Colors.fill, color: Colors.label },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  dayRow: { gap: 6, paddingVertical: 4 },
  hunter: { gap: 8, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Colors.separator },
  hunterHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  remove: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  link: { minHeight: 44, justifyContent: 'center' },
  standRow: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Colors.separator },
  event: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36 },
  addRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingHorizontal: 4 },
  undo: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
});
