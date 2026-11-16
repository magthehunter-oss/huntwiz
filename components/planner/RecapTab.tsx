import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { Colors } from '../../constants/Colors';
import { Type } from '../../constants/Type';
import { EmptyState, surface } from '../ui';
import { ChatMarkdown } from '../ChatMarkdown';
import { Chip, GOAL_LABEL, PlannerBusy, Pill, Stepper, dayLabel, hunterLabel, stampIn } from './PlanParts';
import { standLabel } from '../../lib/outlookRank';
import { compassWord, tripRecap, type PlanInput, type RecapRow, type RecapSit, type StandSettings, type Surprise, type TripRecap } from '../../lib/planner';
import { defaultSettings, fetchObservedWind, type RecapLesson, type TripBundle } from '../../lib/plannerData';

// The trip as it happened, the hunters' own words, and what the planner
// should learn from it. Copy rules: a re-score is "what the planner would have
// said", never odds; one harvest is a prompt for the owner's judgement, never
// an automatic change; anything not recorded says so.

function dayShift(date: string, n: number): string {
  return new Date(Date.parse(date + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
}

const sitName = (s: { date: string; daypart: string }) => `${dayLabel(s.date)} ${s.daypart === 'dawn' ? 'morning' : 'evening'}`;

/** How the wind that blew suited the stand's best lane, in words. */
export function windWord(fit: number | null): string | null {
  if (fit == null) return null;
  if (fit >= 0.75) return 'wind blowing from the lane toward the stand';
  if (fit >= 0.4) return 'crosswind';
  if (fit >= 0.25) return 'wind quartering into the lane';
  return 'wind blowing into the lane it watches';
}

function deerText(r: RecapRow): string {
  const parts: string[] = [];
  if (r.deer_seen != null) parts.push(r.deer_seen === 0 ? 'saw nothing' : `saw ${r.deer_seen >= 5 ? '5+' : r.deer_seen} deer`);
  else if (r.saw) parts.push('saw deer');
  for (const h of r.harvest) parts.push(h === 'buck' ? 'buck down' : 'doe down');
  if (r.winded) parts.push('winded');
  return parts.length ? parts.join(' · ') : 'outcome not recorded';
}

/** The trip as plain facts — for the recap writer and the share sheet. */
export function recapFacts(bundle: TripBundle, recap: TripRecap, names: Map<string, string>, settings: Map<string, StandSettings>, input: PlanInput): string {
  const { trip, hunters } = bundle;
  const name = (id: string) => names.get(id) ?? 'A hunter';
  const lines: string[] = [
    `Trip: ${trip.name}, ${dayLabel(trip.start_date)} to ${dayLabel(trip.end_date)}.`,
    `Hunters: ${hunters.map((h) => `${hunterLabel(h)} (${GOAL_LABEL[h.goal].toLowerCase()}${h.weapon ? `, ${h.weapon}` : ''})`).join('; ')}.`,
    `Totals: ${recap.totals.hunter_sits} hunter-sits, deer seen on ${recap.totals.with_deer}, ${recap.totals.bucks} buck(s) and ${recap.totals.does} doe(s) taken; ${recap.totals.off_plan} sit(s) away from the plan; ${recap.totals.unrecorded} with no record (plan only).`,
    '',
    'Sit by sit (score = the planner\'s 0-10 score for that stand, recalculated with the wind that actually blew; a planning score, not odds):',
  ];
  for (const s of recap.sits) {
    const w = s.wind ? `wind from ${compassWord(s.wind.dir_deg)} ${s.wind.mph} mph (${s.wind_source})` : 'wind unknown';
    lines.push(`${sitName(s)} — ${w}`);
    for (const r of s.rows) {
      if (r.hunted === false) { lines.push(`- ${name(r.hunter_id)}: did not hunt`); continue; }
      if (!r.stand) { lines.push(`- ${name(r.hunter_id)}: nothing recorded`); continue; }
      const where = r.source === 'plan' ? `${standLabel(r.stand)} (planned; not recorded)`
        : r.off_plan ? `${standLabel(r.stand)} (the plan had ${r.planned ? standLabel(r.planned) : 'no stand'})` : standLabel(r.stand);
      const bits = [where, deerText(r)];
      if (r.score != null) bits.push(`score ${r.score.toFixed(1)}/10`);
      const ww = windWord(r.wind_fit);
      if (ww) bits.push(ww);
      if (r.note) bits.push(`note: "${r.note.slice(0, 300)}"`);
      lines.push(`- ${name(r.hunter_id)}: ${bits.join(' · ')}`);
    }
  }
  const sat = new Set(recap.sits.flatMap((s) => s.rows.map((r) => r.stand)).filter((x): x is string => !!x));
  if (sat.size) {
    lines.push('', 'Stands sat:');
    for (const st of sat) {
      const meta = input.stands.find((x) => x.stand_name === st);
      const set = settings.get(st);
      const lanes = set?.facing_lanes?.length ? set.facing_lanes : meta?.facing_deg != null ? [meta.facing_deg] : [];
      lines.push(`- ${standLabel(st)}: ${lanes.length ? `faces ${lanes.map((l) => compassWord(l)).join(' + ')}` : 'facing not set'}; ${meta?.camera_code ? 'has a camera' : 'no camera'}; wind matters: ${set?.wind_sensitivity ?? 'normal'}; owner rating ${set?.owner_rating != null ? `${set.owner_rating}/10` : 'not set'}.`);
    }
  }
  lines.push('', 'Measured on these properties: deer pass the cameras at about the same rate whatever the wind does relative to a stand (9.5% of sits with wind from the lane, 11.2% crosswind, 10.0% wind into the lane; 13,523 camera-up sits). Wind decides whether deer smell the hunter, not whether they move.');
  return lines.join('\n');
}

export function RecapTab({ bundle, input, tz, hunterNames, settings, onRecord, onStandChange, onSaveNote, onWrite }: {
  bundle: TripBundle; input: PlanInput; tz: string; hunterNames: Map<string, string>; settings: Map<string, StandSettings>;
  onRecord: (sitId: string, hunterId: string) => void;
  onStandChange: (s: StandSettings) => void;
  onSaveNote: (authorKey: string, body: string) => void;
  onWrite: (drafts: Record<string, string>, facts: string) => void;
}) {
  const busy = useContext(PlannerBusy);
  const { trip, hunters, notes } = bundle;
  const [observed, setObserved] = useState<PlanInput['wind'] | null>(null);
  useEffect(() => {
    let live = true;
    fetchObservedWind(trip.property_slug, dayShift(trip.start_date, -1), dayShift(trip.end_date, 2))
      .then((w) => { if (live) setObserved(w); })
      .catch(() => { if (live) setObserved([]); });
    return () => { live = false; };
  }, [trip.property_slug, trip.start_date, trip.end_date]);
  const recap = useMemo(() => tripRecap(input, observed ?? []), [input, observed]);

  const saved = useMemo<Record<string, string>>(() => Object.fromEntries(notes.map((n) => [n.author_key, n.body])), [notes]);
  const [drafts, setDrafts] = useState<Record<string, string>>(saved);
  // Newly saved notes (from this phone or another) replace a box only if it has no unsaved typing in it.
  const prevSaved = useRef(saved);
  useEffect(() => {
    const before = prevSaved.current;
    prevSaved.current = saved;
    setDrafts((d) => {
      const next = { ...d };
      for (const k of new Set([...Object.keys(saved), ...Object.keys(before)])) {
        const mine = (d[k] ?? '').trim();
        if (mine === (before[k] ?? '') || mine === (saved[k] ?? '')) next[k] = saved[k] ?? '';
      }
      return next;
    });
  }, [saved]);
  const authors: { key: string; label: string; hint: string }[] = [
    { key: 'group', label: 'The trip, in your words', hint: 'What worked, what didn\'t, what surprised you. E.g. "Kyle\'s buck came in at Oak Flats on a NE wind — that stand is high enough the wind may not matter."' },
    ...hunters.map((h) => ({ key: h.id, label: `${hunterLabel(h)}'s take`, hint: `What ${hunterLabel(h)} saw, where they really sat, what they'd do differently.` })),
  ];

  const name = (id: string) => hunterNames.get(id) ?? 'A hunter';
  const setting = (stand: string) => settings.get(stand) ?? defaultSettings(stand);
  const facts = () => recapFacts(bundle, recap, hunterNames, settings, input);

  if (!bundle.historyEnabled) {
    return <EmptyState title="Recaps need a database update" body="Recording sits and writing recaps needs the planner_recap.sql change applied to the database. Nothing else is affected." />;
  }
  if (recap.sits.length === 0) {
    return <EmptyState title="Nothing to recap yet" body="The recap fills in once the first sit of the trip has started." />;
  }

  return (
    <View style={{ gap: 16 }}>
      <View style={[surface, styles.card]}>
        <Text style={Type.headline}>{trip.name}</Text>
        <Text style={[Type.subhead, { color: Colors.label }]}>
          {recap.totals.hunter_sits} sit{recap.totals.hunter_sits === 1 ? '' : 's'} hunted · deer seen on {recap.totals.with_deer}
          {recap.totals.bucks ? ` · ${recap.totals.bucks} buck${recap.totals.bucks > 1 ? 's' : ''}` : ''}
          {recap.totals.does ? ` · ${recap.totals.does} doe${recap.totals.does > 1 ? 's' : ''}` : ''}
        </Text>
        {recap.totals.off_plan ? (
          <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
            {recap.totals.off_plan} sit{recap.totals.off_plan > 1 ? 's were' : ' was'} somewhere other than the plan.
          </Text>
        ) : null}
        {recap.totals.unrecorded ? (
          <Text style={[Type.footnote, { color: Colors.warning }]}>
            {recap.totals.unrecorded} sit{recap.totals.unrecorded > 1 ? 's have' : ' has'} only the plan to go on. Record where you really sat (below) — the planner learns only from recorded sits.
          </Text>
        ) : null}
        {observed == null ? <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>Loading the wind that actually blew…</Text> : null}
      </View>

      {recap.surprises.length ? (
        <View style={{ gap: 12 }}>
          <Text style={[Type.title3, { paddingHorizontal: 4 }]}>What to learn</Text>
          {recap.surprises.map((s, i) => (
            <SurpriseCard key={i} s={s} who={name(s.hunter_id)} sit={recap.sits.find((x) => x.sit_id === s.sit_id)!}
              set={setting(s.stand_name)} onStandChange={onStandChange} />
          ))}
        </View>
      ) : null}

      <View style={{ gap: 12 }}>
        <Text style={[Type.title3, { paddingHorizontal: 4 }]}>Sit by sit</Text>
        {recap.sits.map((s) => <SitCard key={s.sit_id} sit={s} hunterNames={hunterNames} onRecord={onRecord} />)}
      </View>

      <View style={[surface, styles.card]}>
        <Text style={Type.headline}>Your take</Text>
        <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
          Write it the way you'd tell it. The recap is written from these words and the record above, and your read of a stand (too high for the wind to matter, deer come from the swamp side) is what turns one sit into a lesson.
        </Text>
        {authors.map((a) => (
          <View key={a.key} style={{ gap: 6, marginTop: 6 }}>
            <Text style={[Type.subhead, { fontWeight: '600' }]}>{a.label}</Text>
            <TextInput editable={!busy} value={drafts[a.key] ?? ''} onChangeText={(t) => setDrafts((d) => ({ ...d, [a.key]: t }))}
              onEndEditing={() => { if ((drafts[a.key] ?? '').trim() !== (saved[a.key] ?? '')) onSaveNote(a.key, drafts[a.key] ?? ''); }}
              multiline maxLength={4000} placeholder={a.hint} placeholderTextColor={Colors.tertiaryLabel}
              style={styles.note} accessibilityLabel={a.label} />
          </View>
        ))}
      </View>

      <View style={[surface, styles.card]}>
        <Text style={Type.headline}>The recap</Text>
        {trip.recap ? (
          <>
            <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>Written {stampIn(trip.recap_at ?? trip.recap.generated_at, tz)}</Text>
            <ChatMarkdown text={trip.recap.text} />
            {trip.recap.lessons.length ? (
              <View style={{ gap: 10, marginTop: 4 }}>
                <Text style={[Type.subhead, { fontWeight: '600' }]}>Suggested changes — nothing changes unless you tap</Text>
                {trip.recap.lessons.map((l, i) => <LessonRow key={i} l={l} set={setting(l.stand_name)} onStandChange={onStandChange} />)}
              </View>
            ) : null}
          </>
        ) : (
          <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>
            Not written yet. It reads the record and everyone's take above, so add yours first.
          </Text>
        )}
        <Pressable disabled={busy || observed == null} accessibilityState={{ disabled: busy || observed == null }} accessibilityRole="button"
          onPress={() => onWrite(drafts, facts())}
          style={({ pressed }) => [styles.primary, (pressed || busy || observed == null) && { opacity: 0.6 }]}>
          <Text style={[Type.headline, { color: Colors.onTint }]}>{trip.recap ? 'Rewrite the recap' : 'Write the recap'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Share the recap as text"
          onPress={() => { Share.share({ message: trip.recap ? `${trip.name}\n\n${trip.recap.text}` : facts() }).catch(() => {}); }}
          style={({ pressed }) => [styles.link, { alignItems: 'center', opacity: pressed ? 0.6 : 1 }]}>
          <Text style={[Type.headline, { color: Colors.tint }]}>Share recap</Text>
        </Pressable>
      </View>
    </View>
  );
}

function SurpriseCard({ s, who, sit, set, onStandChange }: {
  s: Surprise; who: string; sit: RecapSit; set: StandSettings; onStandChange: (s: StandSettings) => void;
}) {
  const stand = standLabel(s.stand_name);
  const wind = s.wind_dir_deg != null ? `from the ${compassWord(s.wind_dir_deg)}` : 'unknown';
  const facing = s.lanes.length ? s.lanes.map((l) => compassWord(l)).join(' + ') : null;
  const headline = s.kind === 'harvest'
    ? `${who} took a ${s.harvest} at ${stand} — ${sitName(sit)}`
    : `A deer winded ${who} at ${stand} — ${sitName(sit)}`;
  const body: string[] = [];
  if (s.kind === 'harvest') {
    if (s.reasons.includes('low_score') && s.score != null) body.push(`The planner would have scored it ${s.score.toFixed(1)}/10 for that sit.`);
    if (s.reasons.includes('wind_into_lane')) {
      body.push(`The wind blew ${wind}${facing ? `, into the ${facing} lane the stand watches` : ''} — the planner counts that against a stand.`);
      body.push('Your cameras show deer move about the same whatever the wind; what wind changes is whether they smell you. If this stand is high enough that your scent carries over them, say so and the wind will count for less here.');
    }
  } else {
    body.push(`Wind ${wind}, which suits the way the stand faces. If deer keep winding you here (swirl, thermals, a low stand), make wind count for more.`);
  }
  return (
    <View style={[surface, styles.card]}>
      <Text style={Type.headline}>{headline}</Text>
      {body.map((b, i) => <Text key={i} style={[Type.subhead, { color: Colors.label }]}>{b}</Text>)}
      <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>One sit is a clue, not proof — your call.</Text>
      <View style={styles.wrap}>
        {s.suggest.includes('wind_less') ? (
          <Chip label={set.wind_sensitivity === 'less' ? 'Wind matters less here ✓' : 'Wind matters less here'} selected={set.wind_sensitivity === 'less'}
            onPress={() => onStandChange({ ...set, wind_sensitivity: set.wind_sensitivity === 'less' ? null : 'less' })} />
        ) : null}
        {s.suggest.includes('wind_more') ? (
          <Chip label={set.wind_sensitivity === 'more' ? 'Wind matters more here ✓' : 'Wind matters more here'} selected={set.wind_sensitivity === 'more'}
            onPress={() => onStandChange({ ...set, wind_sensitivity: set.wind_sensitivity === 'more' ? null : 'more' })} />
        ) : null}
      </View>
      {s.suggest.includes('rate') ? (
        <Stepper label={`Your rating for ${stand}`} value={set.owner_rating} display={set.owner_rating == null ? 'Not set' : `${set.owner_rating}/10`}
          min={1} max={10} onChange={(v) => onStandChange({ ...set, owner_rating: v })} />
      ) : null}
    </View>
  );
}

function LessonRow({ l, set, onStandChange }: { l: RecapLesson; set: StandSettings; onStandChange: (s: StandSettings) => void }) {
  const stand = standLabel(l.stand_name);
  const applied = l.kind === 'wind_less' ? set.wind_sensitivity === 'less'
    : l.kind === 'wind_more' ? set.wind_sensitivity === 'more'
    : set.owner_rating === l.rating;
  const label = l.kind === 'wind_less' ? `${stand}: wind matters less`
    : l.kind === 'wind_more' ? `${stand}: wind matters more`
    : `${stand}: rate ${l.rating}/10`;
  const apply = () => onStandChange(
    l.kind === 'wind_less' ? { ...set, wind_sensitivity: 'less' }
    : l.kind === 'wind_more' ? { ...set, wind_sensitivity: 'more' }
    : { ...set, owner_rating: l.rating },
  );
  return (
    <View style={{ gap: 4 }}>
      <Text style={[Type.subhead, { color: Colors.label }]}>{l.why}</Text>
      <View style={styles.wrap}>
        <Chip label={applied ? `${label} ✓` : label} selected={applied} onPress={applied ? undefined : apply} />
      </View>
    </View>
  );
}

function SitCard({ sit, hunterNames, onRecord }: { sit: RecapSit; hunterNames: Map<string, string>; onRecord: (sitId: string, hunterId: string) => void }) {
  const busy = useContext(PlannerBusy);
  return (
    <View style={[surface, styles.card]}>
      <Text style={Type.headline}>{sitName(sit)}</Text>
      <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
        {sit.wind ? `Wind from ${compassWord(sit.wind.dir_deg)} · ${sit.wind.mph} mph (${sit.wind_source === 'observed' ? 'what blew' : 'forecast'})` : 'Wind unknown'}
      </Text>
      {sit.rows.map((r) => {
        const who = hunterNames.get(r.hunter_id) ?? 'Hunter';
        const where = r.hunted === false ? 'Did not hunt' : r.stand ? standLabel(r.stand) : 'Not recorded';
        const ww = windWord(r.wind_fit);
        return (
          <View key={r.hunter_id} style={styles.row}>
            <View style={{ flex: 1, gap: 2 }}>
              <View style={styles.rowHead}>
                <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>{who}</Text>
                {r.source === 'record' ? <Pill text="Recorded" tone="good" /> : r.stand ? <Pill text="Plan only" tone="warn" /> : null}
                {r.harvest.length ? <Pill text={r.harvest.map((h) => (h === 'buck' ? 'Buck' : 'Doe')).join(' + ')} tone="good" /> : null}
              </View>
              <Text style={Type.body}>{where}{r.off_plan ? ` (plan: ${r.planned ? standLabel(r.planned) : 'none'})` : ''}</Text>
              {r.hunted !== false && r.stand ? (
                <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
                  {deerText(r)}{r.score != null ? ` · score ${r.score.toFixed(1)}/10` : ''}{ww ? ` · ${ww}` : ''}
                </Text>
              ) : null}
              {r.note ? <Text style={[Type.footnote, { color: Colors.label }]}>“{r.note}”</Text> : null}
            </View>
            <Pressable disabled={busy} accessibilityState={{ disabled: busy }} onPress={() => onRecord(r.sit_id, r.hunter_id)}
              accessibilityRole="button" accessibilityLabel={`Record ${who}'s ${sitName(sit)}`} style={styles.edit}>
              <Text style={[Type.footnote, { color: Colors.tint, fontWeight: '600' }]}>{r.source === 'record' ? 'Edit' : 'Record'}</Text>
            </Pressable>
          </View>
        );
      })}
      <Text style={[Type.caption1, { color: Colors.secondaryLabel }]}>
        Scores are the planner's 0–10 for that stand, recalculated with the wind that actually blew — what it would have said, not the odds.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 8 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Colors.separator },
  rowHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  edit: { minHeight: 44, minWidth: 56, justifyContent: 'center', alignItems: 'flex-end' },
  note: { ...Type.body, minHeight: 88, padding: 12, borderRadius: 10, backgroundColor: Colors.fill, color: Colors.label, textAlignVertical: 'top' },
  primary: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.tintFill, marginTop: 4 },
  link: { minHeight: 44, justifyContent: 'center' },
});
