import { supabase } from './supabase';
import { fetchStands, type Property } from './huntData';
import { buildPlan, cleanSessions, collectHunts, sameAssignments, type DaySessions } from './planner';
import { fetchWindLive } from './weather';
import type { WindSource } from './windFreshness';
import type {
  HuntEvidence, HunterGoal, HuntRating, Lock, PlanHunter, PlanInput, PlanStand, PlanTrip, SavedPlan,
  SitRecord, StandEvidence, StandSettings, TripEvent, WindHour,
} from './planner';

/**
 * True when a query failed only because this database has not had a newer
 * migration yet (a missing table or column). The planner keeps working
 * without the newer data instead of failing the whole screen.
 */
function missingSchema(error: { code?: string } | null): boolean {
  return !!error && ['42P01', '42703', 'PGRST200', 'PGRST204', 'PGRST205'].includes(error.code ?? '');
}

// Everything the planner reads and writes. Always fetched fresh (no screen
// cache): a plan has to use the newest forecast, wind and camera activity at
// the moment it is generated — that is the whole point of replanning.

/** The written recap stored on a trip. Lessons are suggestions; only a person applies them. */
export interface RecapLesson {
  stand_name: string;
  kind: 'wind_less' | 'wind_more' | 'rating';
  rating: number | null;
  why: string;
}
export interface StoredRecap { text: string; lessons: RecapLesson[]; model: string; generated_at: string }

export interface TripRow extends PlanTrip {
  id: string;
  property_slug: string;
  name: string;
  accepted_plan: SavedPlan | null;
  accepted_at: string | null;
  created_at: string;
  recap?: StoredRecap | null;
  recap_at?: string | null;
}

export interface HunterRow extends PlanHunter { trip_id: string }

export interface EventRow extends TripEvent { id: number; trip_id: string; note: string | null }

export interface NoteRow { trip_id: string; author_key: string; body: string; updated_at: string }

const TRIP_COLS_BASE =
  'id, property_slug, name, start_date, end_date, sits, legal_before_sunrise_min, legal_after_sunset_min, no_hunt_days, morning_only_days, session_availability, excluded_stands, locks, accepted_plan, accepted_at, created_at';
const TRIP_COLS = `${TRIP_COLS_BASE}, recap, recap_at`;
const EVENT_COLS = 'id, trip_id, hunter_id, kind, stand_name, occurred_at, note, sit_id';

/** Every trip read goes through here: per-day sessions are cleaned (bad dates or days outside the trip are dropped). */
function normalizeTrip(t: any): TripRow {
  return { ...t, session_availability: cleanSessions(t?.session_availability, t?.start_date, t?.end_date) } as TripRow;
}

export async function fetchTrips(propertySlug: string): Promise<TripRow[]> {
  const q = (cols: string) => supabase
    .from('planner_trips')
    .select(cols)
    .eq('property_slug', propertySlug)
    .order('start_date', { ascending: false });
  let { data, error } = await q(TRIP_COLS);
  if (missingSchema(error)) ({ data, error } = await q(TRIP_COLS_BASE));
  if (error) throw error;
  return (data ?? []).map(normalizeTrip);
}

/**
 * The trip whose hunters and left-out stands a new trip starts from: the most
 * recently CREATED trip on the same property. Null when there is none.
 */
export function lastTripOf(trips: TripRow[], propertySlug: string): TripRow | null {
  const same = trips.filter((t) => t.property_slug === propertySlug);
  return same.sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;
}

/**
 * Creates a trip. With `copyFromTripId`, the new trip starts with that trip's
 * hunters (names, weapons, goals) and left-out stands — only from a trip on the
 * SAME property, and only by reading it: the earlier trip and the shared stand
 * settings are never written. Dates, per-day sessions, locks and saved plans are
 * never copied. If adding the hunters fails, the half-made trip is removed.
 */
export async function createTrip(p: {
  property_slug: string; name: string; start_date: string; end_date: string; hunterCount: number;
  copyFromTripId?: string | null;
}): Promise<string> {
  let excluded: string[] = [];
  let hunters: { position: number; name: string | null; weapon: string | null; goal: HunterGoal }[] = [];
  if (p.copyFromTripId) {
    const src = await fetchTripBundle(p.copyFromTripId);
    if (src.trip.property_slug !== p.property_slug) throw new Error('Can only copy a trip from the same property.');
    excluded = src.trip.excluded_stands ?? [];
    hunters = src.hunters.map((h) => ({ position: h.position, name: h.name, weapon: h.weapon, goal: h.goal }));
  }
  if (hunters.length === 0) {
    hunters = Array.from({ length: p.hunterCount }, (_, i) => ({ position: i + 1, name: null, weapon: null, goal: 'group' as HunterGoal }));
  }
  const { data, error } = await supabase
    .from('planner_trips')
    .insert({ property_slug: p.property_slug, name: p.name, start_date: p.start_date, end_date: p.end_date, excluded_stands: excluded })
    .select('id')
    .single();
  if (error) throw error;
  const { error: hErr } = await supabase.from('planner_trip_hunters').insert(hunters.map((h) => ({ ...h, trip_id: data.id })));
  if (hErr) {
    await supabase.from('planner_trips').delete().eq('id', data.id);
    throw hErr;
  }
  return data.id as string;
}

/** How many things were logged on a trip: sightings and harvests, recorded sits, and notes. */
export async function tripEventCount(id: string): Promise<number> {
  const count = async (table: string) => {
    const { count: n, error } = await supabase.from(table).select('trip_id', { count: 'exact', head: true }).eq('trip_id', id);
    if (missingSchema(error)) return 0;
    if (error) throw error;
    return n ?? 0;
  };
  const [events, sits, notes] = await Promise.all([count('planner_trip_events'), count('planner_trip_sits'), count('planner_trip_notes')]);
  return events + sits + notes;
}

/**
 * Deletes a trip and its hunter list. A trip with anything logged on it
 * (sightings, harvests, recorded sits, notes) is NOT deleted: that is hunting
 * history the planner learns from, and deleting the trip would delete it too.
 * Camera photos and detections are separate and never touched by a trip.
 */
export async function deleteTrip(id: string): Promise<void> {
  const logged = await tripEventCount(id);
  if (logged > 0) {
    throw new Error(`This trip has ${logged} logged ${logged === 1 ? 'entry' : 'entries'} (sits, sightings, harvests or notes). Trips with logged history are kept so that record isn't lost.`);
  }
  const { error } = await supabase.from('planner_trips').delete().eq('id', id);
  if (error) throw error;
}

/**
 * Sets one day's sessions. Writes the per-day map AND keeps the older
 * no_hunt_days / morning_only_days lists in step where they can express the
 * choice, so phones on an earlier build still see "no hunting" and "morning only".
 */
export function sessionsPatch(trip: TripRow, date: string, value: DaySessions): TripPatch {
  const map = { ...cleanSessions(trip.session_availability, trip.start_date, trip.end_date), [date]: value };
  return {
    session_availability: map,
    no_hunt_days: value === 'none' ? [...trip.no_hunt_days.filter((d) => d !== date), date] : trip.no_hunt_days.filter((d) => d !== date),
    morning_only_days: value === 'dawn' ? [...trip.morning_only_days.filter((d) => d !== date), date] : trip.morning_only_days.filter((d) => d !== date),
  };
}

export interface TripBundle {
  trip: TripRow; hunters: HunterRow[]; events: EventRow[];
  /** What really happened at each sit (planner_trip_sits). */
  records: SitRecord[];
  notes: NoteRow[];
  /** False when this database predates sit records and notes (planner_recap.sql not applied). */
  historyEnabled: boolean;
}

const SIT_COLS = 'sit_id, hunter_id, hunted, stand_name, deer_seen, winded, note';

export async function fetchTripBundle(id: string): Promise<TripBundle> {
  const [t0, h, e0, s, n] = await Promise.all([
    supabase.from('planner_trips').select(TRIP_COLS).eq('id', id).single(),
    supabase.from('planner_trip_hunters').select('id, trip_id, position, name, weapon, goal').eq('trip_id', id).order('position'),
    supabase.from('planner_trip_events').select(EVENT_COLS).eq('trip_id', id).order('occurred_at'),
    supabase.from('planner_trip_sits').select(SIT_COLS).eq('trip_id', id),
    supabase.from('planner_trip_notes').select('trip_id, author_key, body, updated_at').eq('trip_id', id),
  ]);
  let t: { data: unknown; error: any } = t0, e: { data: unknown; error: any } = e0;
  if (missingSchema(t.error)) t = await supabase.from('planner_trips').select(TRIP_COLS_BASE).eq('id', id).single();
  if (missingSchema(e.error)) e = await supabase.from('planner_trip_events').select(EVENT_COLS.replace(', sit_id', '')).eq('trip_id', id).order('occurred_at');
  if (t.error) throw t.error;
  if (h.error) throw h.error;
  if (e.error) throw e.error;
  const historyEnabled = !missingSchema(s.error) && !missingSchema(n.error);
  if (s.error && !missingSchema(s.error)) throw s.error;
  if (n.error && !missingSchema(n.error)) throw n.error;
  return {
    trip: normalizeTrip(t.data), hunters: (h.data ?? []) as HunterRow[], events: (e.data ?? []) as unknown as EventRow[],
    records: historyEnabled ? (s.data ?? []) as SitRecord[] : [],
    notes: historyEnabled ? (n.data ?? []) as NoteRow[] : [],
    historyEnabled,
  };
}

// ---------------------------------------------------------------- what really happened

/** Saves one hunter's record of one sit (where they sat, or that they did not hunt). */
export async function saveSitRecord(tripId: string, r: SitRecord): Promise<void> {
  const row = r.hunted ? r : { ...r, stand_name: null, deer_seen: null, winded: null };
  const { error } = await supabase
    .from('planner_trip_sits')
    .upsert({ ...row, trip_id: tripId, updated_at: new Date().toISOString() }, { onConflict: 'trip_id,sit_id,hunter_id' });
  if (error) throw error;
}

export async function deleteSitRecord(tripId: string, sitId: string, hunterId: string): Promise<void> {
  const { error } = await supabase.from('planner_trip_sits').delete()
    .eq('trip_id', tripId).eq('sit_id', sitId).eq('hunter_id', hunterId);
  if (error) throw error;
}

/** One hunter's (or the group's, author_key 'group') own words about the trip. Empty text removes it. */
export async function saveNote(tripId: string, authorKey: string, body: string): Promise<void> {
  const text = body.trim();
  const { error } = text
    ? await supabase.from('planner_trip_notes')
      .upsert({ trip_id: tripId, author_key: authorKey, body: text, updated_at: new Date().toISOString() }, { onConflict: 'trip_id,author_key' })
    : await supabase.from('planner_trip_notes').delete().eq('trip_id', tripId).eq('author_key', authorKey);
  if (error) throw error;
}

/**
 * Your group's recorded sits on every trip on this property, as evidence per
 * stand and daypart. Null when it cannot be read — the planner then leaves the
 * component out rather than guessing.
 */
export async function fetchHunts(property: Property): Promise<HuntEvidence[] | null> {
  if (property.latitude == null || property.longitude == null) return null;
  const trips = await fetchTrips(property.slug);
  if (trips.length === 0) return [];
  const ids = trips.map((t) => t.id);
  const [h, e, s] = await Promise.all([
    supabase.from('planner_trip_hunters').select('id, trip_id, position, name, weapon, goal').in('trip_id', ids),
    supabase.from('planner_trip_events').select(EVENT_COLS).in('trip_id', ids).limit(5000),
    supabase.from('planner_trip_sits').select(`trip_id, ${SIT_COLS}`).in('trip_id', ids).limit(5000),
  ]);
  if (missingSchema(s.error) || missingSchema(e.error)) return null;
  if (h.error) throw h.error;
  if (e.error) throw e.error;
  if (s.error) throw s.error;
  const by = <T extends { trip_id: string }>(rows: T[] | null, id: string) => (rows ?? []).filter((r) => r.trip_id === id);
  return collectHunts(trips.map((t) => ({
    trip: t,
    hunters: by(h.data as HunterRow[], t.id),
    events: by(e.data as unknown as EventRow[], t.id),
    records: by(s.data as (SitRecord & { trip_id: string })[], t.id),
    accepted: t.accepted_plan,
  })), { latitude: property.latitude, longitude: property.longitude, timezone: property.timezone }, Date.now());
}

/** Observed hourly wind for the property between two dates (for the recap: the wind that actually blew). */
export async function fetchObservedWind(propertySlug: string, from: string, to: string): Promise<WindHour[]> {
  const { data, error } = await supabase
    .from('weather_hourly')
    .select('observed_hour, wind_dir_deg, wind_mph')
    .eq('property_slug', propertySlug)
    .gte('observed_hour', `${from}T00:00:00Z`)
    .lte('observed_hour', `${to}T00:00:00Z`)
    .order('observed_hour')
    .limit(1000);
  if (error) throw error;
  return (data ?? []).map((r: any) => ({ hour: r.observed_hour, dir_deg: r.wind_dir_deg, mph: r.wind_mph }));
}

export type RecapOutcome = { recap: StoredRecap } | { error: string };

/**
 * Asks the server to write the recap from the trip facts (computed on the
 * phone by the planner) and the hunters' notes (read on the server). The
 * server stores it on the trip.
 */
export async function writeRecap(tripId: string, facts: string): Promise<RecapOutcome> {
  const { data, error } = await supabase.functions.invoke('trip-recap', { body: { trip_id: tripId, facts } });
  if (error) {
    let message = 'The recap could not be written right now. Try again in a moment.';
    try {
      const body = await (error as any).context?.json?.();
      if (body?.error || body?.refusal) message = body.error ?? body.refusal;
    } catch {
      // keep the generic message
    }
    if ((error as any).context?.status === 404) message = 'The recap writer is not set up on the server yet.';
    return { error: message };
  }
  if (!data?.recap) return { error: 'The recap came back empty. Try again.' };
  return { recap: data.recap as StoredRecap };
}

export type TripPatch = Partial<Pick<TripRow,
  'name' | 'start_date' | 'end_date' | 'sits' | 'legal_before_sunrise_min' | 'legal_after_sunset_min'
  | 'no_hunt_days' | 'morning_only_days' | 'session_availability' | 'excluded_stands' | 'locks'>>;

export async function updateTrip(id: string, patch: TripPatch): Promise<void> {
  const { error } = await supabase.from('planner_trips').update(patch).eq('id', id);
  if (error) throw error;
}

export async function updateHunter(id: string, patch: { name?: string | null; weapon?: string | null; goal?: HunterGoal }): Promise<void> {
  const { error } = await supabase.from('planner_trip_hunters').update(patch).eq('id', id);
  if (error) throw error;
}

export async function addHunter(tripId: string, position: number): Promise<void> {
  const { error } = await supabase.from('planner_trip_hunters').insert({ trip_id: tripId, position, goal: 'group' });
  if (error) throw error;
}

export async function removeHunter(id: string): Promise<void> {
  const { error } = await supabase.from('planner_trip_hunters').delete().eq('id', id);
  if (error) throw error;
}

export async function logEvent(tripId: string, e: {
  kind: TripEvent['kind']; hunter_id?: string | null; stand_name?: string | null; note?: string | null;
  sit_id?: string | null; occurred_at?: string;
}): Promise<void> {
  let { error } = await supabase.from('planner_trip_events').insert({ trip_id: tripId, ...e });
  // A database without sit_id yet still takes the entry; it is matched to its sit by time.
  if (missingSchema(error) && e.sit_id !== undefined) {
    const { sit_id: _drop, ...rest } = e;
    ({ error } = await supabase.from('planner_trip_events').insert({ trip_id: tripId, ...rest }));
  }
  if (error) throw error;
}

export async function deleteEvent(id: number): Promise<void> {
  const { error } = await supabase.from('planner_trip_events').delete().eq('id', id);
  if (error) throw error;
}

/**
 * Saves a plan as THE plan for this trip — only if the saved plan is still the
 * one `expectedAcceptedAt` names (null = none saved yet). Returns false, writing
 * nothing, when someone else saved in between: two phones accepting at once
 * must not silently overwrite each other.
 */
export async function acceptPlan(tripId: string, plan: SavedPlan, expectedAcceptedAt: string | null): Promise<boolean> {
  const { data: { user } } = await supabase.auth.getUser();
  let q = supabase
    .from('planner_trips')
    .update({ accepted_plan: plan, accepted_at: new Date().toISOString(), accepted_by: user?.id ?? null })
    .eq('id', tripId);
  q = expectedAcceptedAt == null ? q.is('accepted_at', null) : q.eq('accepted_at', expectedAcceptedAt);
  const { data, error } = await q.select('id');
  if (error) throw error;
  return (data ?? []).length === 1;
}

export type AcceptOutcome = 'saved' | 'plan_changed' | 'saved_elsewhere';

/**
 * Accepts the plan the user is looking at, but never a stale one. Re-reads the
 * trip and recalculates from the newest data first:
 *   - someone saved a plan since the screen loaded  -> 'saved_elsewhere', nothing written
 *   - newer data moves any hunter to another stand  -> 'plan_changed', nothing written
 *   - otherwise the fresh plan (same stands) is saved, conditionally (acceptPlan).
 */
export async function acceptIfCurrent(
  property: Property, tripId: string, shown: SavedPlan, shownAcceptedAt: string | null,
): Promise<AcceptOutcome> {
  const bundle = await fetchTripBundle(tripId);
  if (bundle.trip.accepted_at !== shownAcceptedAt) return 'saved_elsewhere';
  const { input } = await loadPlanInput(property, bundle);
  const fresh = buildPlan(input);
  if (!sameAssignments(shown, fresh.saved)) return 'plan_changed';
  // Last look just before writing: if anyone changed the trip (locks, days), its
  // hunters, its log or a stand setting while we recalculated, start over rather
  // than save a plan built without it. This narrows the race to one round trip;
  // a fully atomic check needs a server-side revision (a database change).
  const [again, settingsAgain] = await Promise.all([fetchTripBundle(tripId), fetchStandSettings(property.slug)]);
  if (again.trip.accepted_at !== shownAcceptedAt) return 'saved_elsewhere';
  if (inputsKey(again, settingsAgain) !== inputsKey(bundle, input.settings)) return 'plan_changed';
  return (await acceptPlan(tripId, fresh.saved, shownAcceptedAt)) ? 'saved' : 'saved_elsewhere';
}

/** Everything people edit that a plan is built from, in a stable order. Notes and the recap do not shape a plan. */
function inputsKey(b: TripBundle, settings: StandSettings[]): string {
  const { recap: _r, recap_at: _ra, ...trip } = b.trip;
  return JSON.stringify({
    trip, hunters: b.hunters, events: b.events,
    records: [...b.records].sort((x, y) => `${x.sit_id}|${x.hunter_id}`.localeCompare(`${y.sit_id}|${y.hunter_id}`)),
    settings: [...settings].sort((x, y) => x.stand_name.localeCompare(y.stand_name)),
  });
}

export async function setLock(trip: TripRow, lock: Lock, on: boolean): Promise<Lock[]> {
  const rest = trip.locks.filter((l) => !(l.sit_id === lock.sit_id && l.hunter_id === lock.hunter_id));
  const locks = on ? [...rest, lock] : rest;
  await updateTrip(trip.id, { locks });
  return locks;
}

// ---------------------------------------------------------------- stand settings

const SETTINGS_COLS = 'stand_name, available, condition, visibility, walk_in_from_deg, owner_rating, facing_lanes';

export async function fetchStandSettings(propertySlug: string): Promise<StandSettings[]> {
  const q = (cols: string) => supabase.from('planner_stand_settings').select(cols).eq('property_slug', propertySlug);
  let { data, error } = await q(`${SETTINGS_COLS}, wind_sensitivity`);
  if (missingSchema(error)) ({ data, error } = await q(SETTINGS_COLS));
  if (error) throw error;
  return (data ?? []) as unknown as StandSettings[];
}

export async function saveStandSetting(propertySlug: string, s: StandSettings): Promise<void> {
  const save = (row: Partial<StandSettings>) => supabase
    .from('planner_stand_settings')
    .upsert({ ...row, property_slug: propertySlug, updated_at: new Date().toISOString() }, { onConflict: 'stand_name' });
  let { error } = await save(s);
  if (missingSchema(error)) {
    const { wind_sensitivity: _w, ...older } = s;
    if (s.wind_sensitivity != null && s.wind_sensitivity !== 'normal') throw new Error('This database does not have the wind setting yet.');
    ({ error } = await save(older));
  }
  if (error) throw error;
}

export function defaultSettings(stand_name: string): StandSettings {
  return { stand_name, available: true, condition: null, visibility: null, walk_in_from_deg: null, owner_rating: null, facing_lanes: null, wind_sensitivity: null };
}

// ---------------------------------------------------------------- plan inputs

export interface Freshness {
  /** When this plan was computed. */
  computedAt: string;
  /** Newest movement-forecast run used, or null if none covered the trip. */
  forecastAt: string | null;
  /** When the wind used was fetched (live) or issued (server), or null if none covered the trip. */
  windIssuedAt: string | null;
  /** Where the wind came from: the phone's own live fetch, the server's copy, or nowhere. */
  windSource: WindSource;
  /** Newest camera photo among this property's linked cameras (property-local time). */
  newestPhoto: string | null;
  /** Inputs that could not be loaded at all — the plan says so instead of guessing. */
  missing: string[];
}

/** Forecast wind for a property between two dates (inclusive of the day after `to`). */
export async function fetchWindHours(propertySlug: string, from: string, to: string): Promise<{ wind: WindHour[]; issuedAt: string | null }> {
  const { data, error } = await supabase
    .from('weather_forecast_latest')
    .select('target_hour, wind_dir_deg, wind_mph, issued_at')
    .eq('property_slug', propertySlug)
    .gte('target_hour', `${from}T00:00:00Z`)
    .lte('target_hour', `${to}T00:00:00Z`)
    .order('target_hour')
    .limit(1000);
  if (error) throw error;
  let issuedAt: string | null = null;
  for (const r of data ?? []) if (!issuedAt || r.issued_at > issuedAt) issuedAt = r.issued_at;
  return { wind: (data ?? []).map((r: any) => ({ hour: r.target_hour, dir_deg: r.wind_dir_deg, mph: r.wind_mph })), issuedAt };
}

/**
 * The freshest wind available for [from, to]: the phone's own live Open-Meteo
 * fetch first (unaffected by the pipeline's throttled server address), then the
 * server's stored forecast. Both carry the time they represent so the screen can
 * say how fresh the wind behind a score is.
 */
export async function fetchBestWind(
  property: Pick<Property, 'slug' | 'latitude' | 'longitude'>, from: string, to: string,
): Promise<{ wind: WindHour[]; at: string | null; source: WindSource }> {
  const lo = Date.parse(`${from}T00:00:00Z`);
  const hi = Date.parse(`${to}T00:00:00Z`);
  if (property.latitude != null && property.longitude != null) {
    try {
      const live = await fetchWindLive(property.latitude, property.longitude);
      const inRange = live.wind.filter((h) => { const t = Date.parse(h.hour); return t >= lo && t <= hi; });
      if (inRange.length) return { wind: inRange, at: live.fetchedAt, source: 'live' };
    } catch {
      // fall through to the server's copy
    }
  }
  try {
    const server = await fetchWindHours(property.slug, from, to);
    if (server.wind.length) return { wind: server.wind, at: server.issuedAt, source: 'server' };
  } catch {
    // neither source: wind is unknown, never assumed
  }
  return { wind: [], at: null, source: 'none' };
}

export async function fetchEvidence(propertySlug: string, center: string, before: number, after: number): Promise<StandEvidence[]> {
  const call = () => supabase.rpc('planner_stand_evidence', {
    p_property: propertySlug, p_center: center, p_before: before, p_after: after,
  });
  // A cold first call can take several seconds on the server; one retry covers it.
  let { data, error } = await call();
  if (error) ({ data, error } = await call());
  if (error) throw error;
  return (data ?? []) as StandEvidence[];
}

function dayShift(date: string, n: number): string {
  return new Date(Date.parse(date + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
}

export async function loadPlanInput(property: Property, bundle: TripBundle): Promise<{ input: PlanInput; freshness: Freshness }> {
  const { trip } = bundle;
  const missing: string[] = [];
  const mid = dayShift(trip.start_date, Math.floor((Date.parse(trip.end_date) - Date.parse(trip.start_date)) / 2 / 86400_000));

  const [stands, settings, evidence, windRes, ratingRes, hunts] = await Promise.all([
    fetchStands(property.slug),
    fetchStandSettings(property.slug),
    fetchEvidence(property.slug, mid, trip.legal_before_sunrise_min, trip.legal_after_sunset_min)
      .catch(() => { missing.push('camera history'); return [] as StandEvidence[]; }),
    fetchBestWind(property, dayShift(trip.start_date, -1), dayShift(trip.end_date, 2)),
    // Only the hours inside a dawn/dusk sit: the API caps a response at 1,000
    // rows, and every hour for a 4-day, 11-stand trip is ~1,300 — the cap
    // silently dropped ratings. Sit hours only is ~440.
    supabase
      .from('app_forecast_latest')
      .select('stand_name, sit_id, sit_p_any, generated_at')
      .eq('property_slug', property.slug)
      .like('sit_id', '%|%')
      .not('sit_p_any', 'is', null)
      .gte('target_hour', `${dayShift(trip.start_date, -1)}T00:00:00Z`)
      .lte('target_hour', `${dayShift(trip.end_date, 2)}T00:00:00Z`)
      .limit(1000),
    // Your group's recorded sits on every trip here. Unreadable = left out, said so.
    fetchHunts(property).catch(() => { missing.push('your recorded sits'); return null; }),
  ]);

  const wind: WindHour[] = windRes.wind;
  const windIssuedAt: string | null = windRes.at;
  if (windRes.source === 'none') missing.push('wind forecast');

  // The Hunt Rating for a sit is the same on every hour row of that sit; keep one per (stand, sit).
  const ratings: HuntRating[] = [];
  let forecastAt: string | null = null;
  if (ratingRes.error) missing.push('movement forecast');
  else {
    const seen = new Map<string, HuntRating>();
    for (const r of ratingRes.data ?? []) {
      if (!r.sit_id || !String(r.sit_id).includes('|') || r.sit_p_any == null) continue;
      const k = `${r.stand_name}|${r.sit_id}`;
      const prev = seen.get(k);
      if (!prev || r.sit_p_any > prev.p) seen.set(k, { stand_name: r.stand_name, sit_id: r.sit_id, p: r.sit_p_any });
      if (!forecastAt || r.generated_at > forecastAt) forecastAt = r.generated_at;
    }
    ratings.push(...seen.values());
  }

  let newestPhoto: string | null = null;
  for (const e of evidence) if (e.camera_last_photo && (!newestPhoto || e.camera_last_photo > newestPhoto)) newestPhoto = e.camera_last_photo;

  const planStands: PlanStand[] = stands.map((s) => ({
    stand_name: s.stand_name, lat: s.lat, lon: s.lon, facing_deg: s.facing_deg, camera_code: s.camera_code,
  }));

  if (property.latitude == null || property.longitude == null) throw new Error('This property has no coordinates, so sunrise and sunset cannot be worked out.');

  const input: PlanInput = {
    trip,
    hunters: bundle.hunters,
    stands: planStands,
    settings,
    evidence,
    wind,
    ratings,
    events: bundle.events,
    records: bundle.records,
    hunts: hunts ?? undefined,
    accepted: trip.accepted_plan,
    property: { latitude: property.latitude, longitude: property.longitude, timezone: property.timezone },
    now: Date.now(),
  };
  return {
    input,
    freshness: { computedAt: new Date(input.now).toISOString(), forecastAt, windIssuedAt, windSource: windRes.source, newestPhoto, missing },
  };
}
