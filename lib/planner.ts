// The Hunting Planner engine (PLANNER_ENGINE_DESIGN.md v3).
//
// ONE pure function, buildPlan(): everything it knows arrives in PlanInput, so
// it runs the same on the phone, in tests, and in a backtest. No network, no
// clock (now is an input), no randomness.
//
// What it is NOT: a probability. Suitability is a 0–100 heuristic fit for a
// hunter's goal; Evidence coverage says how much of that score rests on real
// data. Neither is a chance of seeing or killing a deer, and the screens must
// never present them that way. The Hunt Rating (camera-visit probability from
// the movement model) is one input among several and keeps its own meaning.

export type Goal = 'doe' | 'buck' | 'either';
export type HunterGoal = 'group' | Goal;
export type Daypart = 'dawn' | 'dusk';

export const PLANNER_CONFIG_VERSION = 'planner-2026.11.01';

// ---------------------------------------------------------------- inputs

export interface PlanTrip {
  start_date: string; // YYYY-MM-DD, property-local
  end_date: string;
  sits: 'both' | 'dawn' | 'dusk';
  legal_before_sunrise_min: number;
  legal_after_sunset_min: number;
  no_hunt_days: string[];
  morning_only_days: string[];
  /**
   * Per-day sessions, e.g. {"2026-10-22": "dusk"} for an afternoon arrival.
   * A listed day wins; an unlisted day follows `sits` and the older
   * no_hunt_days / morning_only_days lists. Optional: trips saved before this
   * column existed (and older app builds) simply have none.
   */
  session_availability?: Record<string, DaySessions>;
  excluded_stands: string[];
  locks: Lock[];
}

export type DaySessions = 'both' | 'dawn' | 'dusk' | 'none';
const DAY_SESSIONS: DaySessions[] = ['both', 'dawn', 'dusk', 'none'];

/** True for a real calendar date written YYYY-MM-DD (rejects 2026-99-99, 2026-02-30). */
export function isCalendarDate(d: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = Date.parse(d + 'T12:00:00Z');
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
}

/**
 * Only valid entries for days inside the trip survive: real calendar dates,
 * within start..end, with a known value. Used on every read and every save,
 * so a bad or out-of-trip entry can never shape a plan.
 */
export function cleanSessions(map: unknown, start: string, end: string): Record<string, DaySessions> {
  const out: Record<string, DaySessions> = {};
  if (!map || typeof map !== 'object' || Array.isArray(map)) return out;
  for (const [d, v] of Object.entries(map as Record<string, unknown>)) {
    if (isCalendarDate(d) && d >= start && d <= end && DAY_SESSIONS.includes(v as DaySessions)) out[d] = v as DaySessions;
  }
  return out;
}

/** Which sessions a trip day is hunted in. */
export function daySessions(trip: Pick<PlanTrip, 'start_date' | 'end_date' | 'sits' | 'no_hunt_days' | 'morning_only_days' | 'session_availability'>, date: string): DaySessions {
  const explicit = cleanSessions(trip.session_availability, trip.start_date, trip.end_date)[date];
  if (explicit) return explicit;
  if (trip.no_hunt_days.includes(date)) return 'none';
  const base: DaySessions = trip.sits;
  if (trip.morning_only_days.includes(date)) return base === 'dusk' ? 'none' : 'dawn';
  return base;
}

export interface Lock { sit_id: string; hunter_id: string; stand_name: string }

export interface PlanHunter {
  id: string;
  position: number;
  name: string | null;
  weapon: string | null;
  goal: HunterGoal;
}

export interface PlanStand {
  stand_name: string;
  lat: number | null;
  lon: number | null;
  facing_deg: number | null;
  camera_code: string | null;
}

export interface StandSettings {
  stand_name: string;
  available: boolean;
  condition: 'ok' | 'needs_work' | 'unsafe' | null;
  visibility: 'open' | 'limited' | 'blocked' | null;
  walk_in_from_deg: number | null;
  owner_rating: number | null; // 1–10
  facing_lanes: number[] | null;
  /** How much the wind at the stand counts: 'less' for a stand high enough that scent tends to carry over. Null = normal. */
  wind_sensitivity?: WindSensitivity | null;
}

export type WindSensitivity = 'less' | 'normal' | 'more';

/** One row of planner_stand_evidence(): sits counted only while the camera was up. */
export interface StandEvidence {
  stand_name: string;
  camera_code: string;
  camera_last_photo: string | null; // property-local wall clock, no zone
  daypart: Daypart;
  season_sits: number; season_deer: number; season_doe: number; season_buck: number;
  recent_sits: number; recent_deer: number; recent_doe: number; recent_buck: number;
}

export interface WindHour { hour: string; dir_deg: number | null; mph: number | null }
export interface HuntRating { stand_name: string; sit_id: string; p: number }

export interface TripEvent {
  kind: 'harvest_doe' | 'harvest_buck' | 'saw_deer' | 'sat' | 'blew_out' | 'stand_unavailable';
  hunter_id: string | null;
  stand_name: string | null;
  occurred_at: string; // ISO with zone
  /** The sit it happened in. Null on entries logged by earlier builds: those are matched by time. */
  sit_id?: string | null;
}

/**
 * What really happened at one sit for one hunter — entered after the fact or
 * during it. Wins over the saved plan for any sit that has started.
 */
export interface SitRecord {
  sit_id: string;
  hunter_id: string;
  /** False: this hunter sat this one out (then stand_name is null). */
  hunted: boolean;
  stand_name: string | null;
  /** Null = not recorded; 0 = saw nothing. Only recorded outcomes count as evidence. */
  deer_seen: number | null;
  winded: boolean | null;
  note: string | null;
}

/** Your group's own recorded sits at a stand, across every trip on the property. */
export interface HuntEvidence {
  stand_name: string;
  daypart: Daypart;
  /** Sits with a known stand AND a known outcome. */
  sits: number;
  /** Of those, sits where deer were seen or taken. */
  deer_sits: number;
  harvests: number;
}

export interface PlanInput {
  trip: PlanTrip;
  hunters: PlanHunter[];
  stands: PlanStand[];
  settings: StandSettings[];
  evidence: StandEvidence[];
  wind: WindHour[];
  ratings: HuntRating[];
  events: TripEvent[];
  /** What really happened at sits on this trip. Optional: older callers pass none. */
  records?: SitRecord[];
  /**
   * Your group's recorded sits across the property's trips. Absent = not
   * loaded, and the component is left out entirely (as it is for a daypart
   * nobody has recorded yet), so plans are unchanged until people record sits.
   */
  hunts?: HuntEvidence[];
  /** The plan the family accepted earlier, if any. Sits already hunted are kept from it. */
  accepted: SavedPlan | null;
  property: { latitude: number; longitude: number; timezone: string };
  now: number; // ms since epoch
}

// ---------------------------------------------------------------- outputs

export interface Component {
  key: 'season' | 'recent' | 'rating' | 'hunts' | 'stand_wind' | 'access_wind' | 'owner';
  label: string;
  weight: number;
  known: boolean;
  /** 0–1 as scored; for an unknown component, the neutral value used in its place. */
  value: number;
  line: string;
}

export interface Assignment {
  hunter_id: string;
  stand_name: string | null;
  locked: boolean;
  mode: Goal;
  suitability: number | null;
  coverage: number | null;
  components: Component[];
  lane: string | null;
  warnings: string[];
  alternatives: { stand_name: string; suitability: number; coverage: number }[];
  /** Set when stand_name is null. */
  no_assignment_reason: string | null;
  distances: { hunter_id: string; meters: number }[];
  /** From a sit record (what really happened), not the plan. */
  recorded?: boolean;
  /** Recorded as not hunted. */
  sat_out?: boolean;
  /** The saved plan's stand for this hunter and sit; undefined when the sit was never in a saved plan. */
  planned?: string | null;
}

export interface PlannedSit {
  sit_id: string;
  date: string;
  daypart: Daypart;
  start: string; // ISO, legal-light clipped
  end: string;
  status: 'upcoming' | 'in_progress' | 'done';
  /** Done or in progress, and taken unchanged from the accepted plan. */
  frozen: boolean;
  wind: { dir_deg: number; mph: number } | null;
  assignments: Assignment[];
}

export interface SavedAssignment {
  hunter_id: string; stand_name: string | null; suitability: number | null;
  coverage: number | null; mode: Goal; locked: boolean;
}
export interface SavedPlan {
  generated_at: string;
  config_version: string;
  sits: { sit_id: string; wind_dir_deg: number | null; assignments: SavedAssignment[] }[];
}

export interface PlanChange {
  sit_id: string;
  hunter_id: string;
  from: string | null;
  to: string | null;
  reason: string;
}

export interface PlanResult {
  sits: PlannedSit[];
  changes: PlanChange[];
  saved: SavedPlan;
}

// ---------------------------------------------------------------- config

/**
 * Initial heuristics (design §4.3), not validated odds. Habitat is not in this build.
 * `hunts` (your own recorded sits) only enters a sit's scoring once someone has
 * recorded a sit in that daypart on the property — before that it is left out,
 * not counted as unknown, so every plan made before Build 17 scores the same.
 */
export const WEIGHTS: Record<Goal, Record<Component['key'], number>> = {
  doe:    { season: 30, recent: 20, rating: 10, hunts: 15, stand_wind: 15, access_wind: 15, owner: 5 },
  either: { season: 30, recent: 20, rating: 10, hunts: 15, stand_wind: 15, access_wind: 15, owner: 5 },
  buck:   { season: 30, recent: 10, rating: 5,  hunts: 15, stand_wind: 15, access_wind: 15, owner: 15 },
};

/**
 * How far the at-the-stand wind check moves the score away from neutral.
 * Measured 2026-11-01 over 13,523 camera-up sits on all three properties: deer
 * pass the camera at about the same rate whatever the wind does relative to the
 * stand (9.5% wind from the lane, 11.2% crosswind, 10.0% wind into the lane),
 * so this check is about the hunter's scent reaching them, not whether they
 * move — which is exactly what stand height changes.
 */
export const WIND_SENSITIVITY_FACTOR: Record<WindSensitivity, number> = { less: 0.4, normal: 1, more: 1.3 };
const PRESSURE_PENALTY = 10;      // per earlier sit of the same stand, same daypart, this trip
const LIMITED_VIEW_PENALTY = 15;
// Missing evidence costs up to this many points, in proportion to what is
// missing. Measured need (2026-10-17, real Roxobel inputs): with neutral
// imputation alone, stands with no camera and 16% coverage won later sits at
// ~64 over proven stands. This is the guard against that.
const UNCERTAINTY_PENALTY = 15;
const SHRINK_SITS = 5;            // pulls small samples toward the property rate
const SILENT_DISCOUNT = 0.5;      // history from a camera silent 30+ days
const ACTIVE_DAYS = 3;
const SILENT_DAYS = 30;
const LOW_EVIDENCE = 40;
const SEARCH_TOP_K = 8;

// ---------------------------------------------------------------- small helpers

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export function compassWord(d: number): string {
  return COMPASS[Math.round((((d % 360) + 360) % 360) / 22.5) % 16];
}

function addDays(date: string, n: number): string {
  const t = Date.parse(date + 'T12:00:00Z') + n * 86400_000;
  return new Date(t).toISOString().slice(0, 10);
}

export function tripDates(trip: PlanTrip): string[] {
  const out: string[] = [];
  for (let d = trip.start_date; d <= trip.end_date; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Local calendar date of an instant in a time zone. */
function localDate(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

/** Whole days between two YYYY-MM-DD dates (b - a). */
function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400_000);
}

export function haversineMeters(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371000;
  const dLat = rad(bLat - aLat);
  const dLon = rad(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** The point `meters` away from (lat, lon) along a compass bearing. Small-distance flat-earth approximation. */
export function destinationPoint(lat: number, lon: number, bearingDeg: number, meters: number): { latitude: number; longitude: number } {
  const b = rad(bearingDeg);
  return {
    latitude: lat + (meters * Math.cos(b)) / 111320,
    longitude: lon + (meters * Math.sin(b)) / (111320 * Math.cos(rad(lat))),
  };
}

/** A pie-slice polygon centred on a stand, opening toward `bearingDeg` — the lane it watches. */
export function wedgePoints(lat: number, lon: number, bearingDeg: number, halfAngleDeg = 30, meters = 90, step = 10): { latitude: number; longitude: number }[] {
  const pts = [{ latitude: lat, longitude: lon }];
  for (let a = -halfAngleDeg; a <= halfAngleDeg; a += step) pts.push(destinationPoint(lat, lon, bearingDeg + a, meters));
  if ((halfAngleDeg * 2) % step !== 0) pts.push(destinationPoint(lat, lon, bearingDeg + halfAngleDeg, meters));
  return pts;
}

/** The lanes a stand watches: the owner's multi-lane setting if present, else its single facing. */
export function standLanes(set: { facing_lanes: number[] | null } | undefined, st: { facing_deg: number | null } | undefined): number[] {
  return set?.facing_lanes?.length ? set.facing_lanes : st?.facing_deg != null ? [st.facing_deg] : [];
}

/**
 * Sunrise and sunset for a local calendar date (the standard sunrise equation,
 * accurate to a minute or two at these latitudes). Computed here rather than
 * read from the weather forecast so trips beyond the forecast horizon still get
 * sit windows.
 */
export function sunTimes(date: string, lat: number, lon: number): { sunrise: number; sunset: number } | null {
  const J = Date.parse(date + 'T12:00:00Z') / 86400_000 + 2440587.5;
  const n = Math.round(J - 2451545.0 + 0.0008);
  const Jstar = n - lon / 360;
  const M = (357.5291 + 0.98560028 * Jstar) % 360;
  const C = 1.9148 * Math.sin(rad(M)) + 0.02 * Math.sin(rad(2 * M)) + 0.0003 * Math.sin(rad(3 * M));
  const lambda = (M + C + 180 + 102.9372) % 360;
  const Jtransit = 2451545.0 + Jstar + 0.0053 * Math.sin(rad(M)) - 0.0069 * Math.sin(rad(2 * lambda));
  const decl = Math.asin(Math.sin(rad(lambda)) * Math.sin(rad(23.4397)));
  const cosW = (Math.sin(rad(-0.833)) - Math.sin(rad(lat)) * Math.sin(decl)) / (Math.cos(rad(lat)) * Math.cos(decl));
  if (cosW < -1 || cosW > 1) return null;
  const w = deg(Math.acos(cosW));
  const toMs = (j: number) => (j - 2440587.5) * 86400_000;
  return { sunrise: toMs(Jtransit - w / 360), sunset: toMs(Jtransit + w / 360) };
}

function meanWind(hours: WindHour[], start: number, end: number): { dir_deg: number; mph: number } | null {
  let x = 0, y = 0, mph = 0, n = 0;
  for (const h of hours) {
    const t = Date.parse(h.hour);
    // an hour row covers [t, t+1h); count it if it overlaps the sit
    if (t + 3600_000 <= start || t >= end || h.dir_deg == null || h.mph == null) continue;
    x += Math.sin(rad(h.dir_deg)) * h.mph;
    y += Math.cos(rad(h.dir_deg)) * h.mph;
    mph += h.mph;
    n += 1;
  }
  if (n === 0) return null;
  const dir = (deg(Math.atan2(x, y)) + 360) % 360;
  return { dir_deg: Math.round(dir), mph: Math.round(mph / n) };
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const pct = (a: number, b: number) => (b > 0 ? Math.round((100 * a) / b) : 0);
const goalWord = (g: Goal) => (g === 'either' ? 'deer' : g);

// ---------------------------------------------------------------- sits

interface SitFrame { sit_id: string; date: string; daypart: Daypart; start: number; end: number }

function sitFrames(input: Pick<PlanInput, 'trip' | 'property'>): SitFrame[] {
  const { trip, property } = input;
  const frames: SitFrame[] = [];
  for (const date of tripDates(trip)) {
    const day = daySessions(trip, date);
    if (day === 'none') continue;
    const sun = sunTimes(date, property.latitude, property.longitude);
    if (!sun) continue;
    if (day === 'both' || day === 'dawn') {
      frames.push({
        sit_id: `${date}|dawn`, date, daypart: 'dawn',
        start: sun.sunrise - trip.legal_before_sunrise_min * 60_000,
        end: sun.sunrise + 3 * 3600_000,
      });
    }
    if (day === 'both' || day === 'dusk') {
      frames.push({
        sit_id: `${date}|dusk`, date, daypart: 'dusk',
        start: sun.sunset - 3 * 3600_000,
        end: sun.sunset + trip.legal_after_sunset_min * 60_000,
      });
    }
  }
  return frames;
}

// ---------------------------------------------------------------- scoring

interface Scored {
  stand_name: string;
  suitability: number;
  coverage: number;
  components: Component[];
  lane: string | null;
  warnings: string[];
}

interface Context {
  input: PlanInput;
  today: string;
  settingsBy: Map<string, StandSettings>;
  evidenceBy: Map<string, StandEvidence>; // `${stand}|${daypart}`
  standBy: Map<string, PlanStand>;
}

function cameraStatus(ctx: Context, ev: StandEvidence | undefined): { status: 'active' | 'quiet' | 'silent' | 'none'; since: string | null } {
  if (!ev) return { status: 'none', since: null };
  if (!ev.camera_last_photo) return { status: 'silent', since: null };
  const last = ev.camera_last_photo.slice(0, 10);
  const age = dayDiff(last, ctx.today);
  if (age <= ACTIVE_DAYS) return { status: 'active', since: last };
  if (age < SILENT_DAYS) return { status: 'quiet', since: last };
  return { status: 'silent', since: last };
}

function shortDate(d: string | null): string {
  if (!d) return 'unknown';
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** Why a stand cannot be used for this sit, or null if it can. */
function ineligibility(ctx: Context, stand: string, frame: SitFrame): string | null {
  const { trip, events } = ctx.input;
  if (trip.excluded_stands.includes(stand)) return 'left out of this trip';
  const s = ctx.settingsBy.get(stand);
  if (s && !s.available) return 'marked unavailable';
  if (s?.condition === 'unsafe') return 'marked unsafe';
  if (s?.visibility === 'blocked') return 'view marked blocked';
  const reported = events.find((e) => e.kind === 'stand_unavailable' && e.stand_name === stand
    && Date.parse(e.occurred_at) <= frame.start);
  if (reported) return 'reported unavailable during the trip';
  return null;
}

function scoreStands(ctx: Context, frame: SitFrame, mode: Goal, eligible: string[], wind: { dir_deg: number; mph: number } | null): Scored[] {
  const w = WEIGHTS[mode];
  const ratingBy = new Map(ctx.input.ratings.filter((r) => r.sit_id === frame.sit_id).map((r) => [r.stand_name, r.p]));
  const maxRating = Math.max(0, ...eligible.map((s) => ratingBy.get(s) ?? 0));

  // Property-level rates for shrinkage and for normalizing history.
  const goalHits = (ev: StandEvidence, kind: 'season' | 'recent') =>
    mode === 'doe' ? ev[`${kind}_doe`] : mode === 'buck' ? ev[`${kind}_buck`] : ev[`${kind}_deer`];
  const rows = eligible.map((s) => ctx.evidenceBy.get(`${s}|${frame.daypart}`)).filter((e): e is StandEvidence => !!e);
  const propRate = (kind: 'season' | 'recent') => {
    const sits = rows.reduce((a, e) => a + e[`${kind}_sits`], 0);
    const hits = rows.reduce((a, e) => a + goalHits(e, kind), 0);
    return sits > 0 ? hits / sits : 0;
  };
  const prop = { season: propRate('season'), recent: propRate('recent') };
  const shrunk = (ev: StandEvidence, kind: 'season' | 'recent') =>
    (goalHits(ev, kind) + SHRINK_SITS * prop[kind]) / (ev[`${kind}_sits`] + SHRINK_SITS);
  const maxShrunk = (kind: 'season' | 'recent') =>
    Math.max(0, ...rows.filter((e) => e[`${kind}_sits`] > 0).map((e) => shrunk(e, kind)));
  const top = { season: maxShrunk('season'), recent: maxShrunk('recent') };

  // Your own recorded sits, the same way: shrunk toward the property's rate for
  // this daypart, then scaled to the best eligible stand.
  const huntRows = (ctx.input.hunts ?? []).filter((h) => h.daypart === frame.daypart && h.sits > 0);
  const huntsOn = huntRows.length > 0;
  const huntBy = new Map(huntRows.map((h) => [h.stand_name, h]));
  const huntSits = huntRows.reduce((a, h) => a + h.sits, 0);
  const huntProp = huntSits > 0 ? huntRows.reduce((a, h) => a + h.deer_sits, 0) / huntSits : 0;
  const huntShrunk = (h: HuntEvidence) => (h.deer_sits + SHRINK_SITS * huntProp) / (h.sits + SHRINK_SITS);
  const huntTop = Math.max(0, ...eligible.map((s) => huntBy.get(s)).filter((h): h is HuntEvidence => !!h).map(huntShrunk));

  const raw = eligible.map((stand) => {
    const ev = ctx.evidenceBy.get(`${stand}|${frame.daypart}`);
    const set = ctx.settingsBy.get(stand);
    const st = ctx.standBy.get(stand);
    const cam = cameraStatus(ctx, ev);
    const comps: Component[] = [];
    const warnings: string[] = [];
    const word = goalWord(mode);
    const dp = frame.daypart === 'dawn' ? 'morning' : 'evening';

    // 1. Same season, earlier years
    if (ev && ev.season_sits > 0) {
      let v = top.season > 0 ? shrunk(ev, 'season') / top.season : 0;
      let line = `Same time in earlier seasons: ${word} in ${goalHits(ev, 'season')} of ${ev.season_sits} ${dp} sits with the camera up (${pct(goalHits(ev, 'season'), ev.season_sits)}%).`;
      if (cam.status === 'silent') {
        v *= SILENT_DISCOUNT;
        line += ` History only — camera not reporting since ${shortDate(cam.since)}, so it counts for half.`;
      }
      comps.push({ key: 'season', label: 'Same-season history', weight: w.season, known: true, value: v, line });
    } else {
      comps.push({ key: 'season', label: 'Same-season history', weight: w.season, known: false, value: 0,
        line: ev ? 'No earlier-season sits with the camera up.' : 'No camera history at this stand.' });
    }

    // 2. Recent activity (only from a camera that is reporting now)
    if (ev && cam.status === 'active' && ev.recent_sits > 0) {
      const v = top.recent > 0 ? shrunk(ev, 'recent') / top.recent : 0;
      comps.push({ key: 'recent', label: 'Last 14 days', weight: w.recent, known: true, value: v,
        line: `Last 14 days: ${word} in ${goalHits(ev, 'recent')} of ${ev.recent_sits} ${dp} sits with the camera up.` });
    } else {
      const why = !ev ? 'No camera at this stand.'
        : cam.status === 'active' ? 'No recent sits with the camera up.'
        : `Camera ${cam.status === 'quiet' ? 'quiet' : 'not reporting'} since ${shortDate(cam.since)} — no current activity data.`;
      comps.push({ key: 'recent', label: 'Last 14 days', weight: w.recent, known: false, value: 0, line: why });
    }

    // 3. Hunt Rating (movement forecast)
    const p = ratingBy.get(stand);
    if (p != null) {
      comps.push({ key: 'rating', label: 'Hunt Rating', weight: w.rating, known: true, value: maxRating > 0 ? p / maxRating : 0,
        line: `Hunt Rating ${Math.round(p * 100)}% — the forecast chance a camera records a deer during this sit (not a chance of a shot).` });
    } else {
      comps.push({ key: 'rating', label: 'Hunt Rating', weight: w.rating, known: false, value: 0,
        line: st?.camera_code ? 'No movement forecast for this sit yet.' : 'No movement forecast (no camera).' });
    }

    // 3b. Your own recorded sits here (any trip) — the one input a stand with no camera can earn.
    if (huntsOn) {
      const h = huntBy.get(stand);
      if (h) {
        const harvest = h.harvests ? `, ${h.harvests} taken` : '';
        comps.push({ key: 'hunts', label: 'Your sits here', weight: w.hunts, known: true, value: huntTop > 0 ? huntShrunk(h) / huntTop : 0,
          line: `Your recorded ${dp} sits here: deer seen on ${h.deer_sits} of ${h.sits}${harvest}.` });
      } else {
        comps.push({ key: 'hunts', label: 'Your sits here', weight: w.hunts, known: false, value: 0,
          line: `No recorded ${dp} sits here yet.` });
      }
    }

    // 4. Wind at the stand, per lane
    const lanes = standLanes(set, st);
    let lane: string | null = null;
    if (wind && lanes.length) {
      const scored = lanes.map((l) => ({ l, v: (1 + Math.cos(rad(wind.dir_deg - l))) / 2 }));
      scored.sort((a, b) => b.v - a.v);
      const best = scored[0];
      lane = lanes.length > 1 ? compassWord(best.l) : null;
      const scentTo = compassWord(wind.dir_deg + 180);
      let line = `Wind from ${compassWord(wind.dir_deg)} ${wind.mph} mph carries your scent ${scentTo}.`;
      if (lanes.length > 1) {
        line += ` Watch the ${compassWord(best.l)} lane.`;
        const fouled = scored.filter((s) => s.v < 0.25).map((s) => compassWord(s.l));
        if (fouled.length) line += ` Your scent drifts into the ${fouled.join(' and ')} lane${fouled.length > 1 ? 's' : ''}.`;
      } else {
        line += best.v >= 0.75 ? ' Good for the way this stand faces.' : best.v >= 0.4 ? ' Crosswind for the way this stand faces.' : ' Blows toward where you are watching.';
      }
      const sens: WindSensitivity = set?.wind_sensitivity ?? 'normal';
      const value = Math.max(0, Math.min(1, 0.5 + (best.v - 0.5) * WIND_SENSITIVITY_FACTOR[sens]));
      if (sens === 'less') line += ' You marked this stand high enough that wind matters less here.';
      else if (sens === 'more') line += ' You marked wind as mattering more here.';
      comps.push({ key: 'stand_wind', label: 'Wind at the stand', weight: w.stand_wind, known: true, value, line });
    } else {
      comps.push({ key: 'stand_wind', label: 'Wind at the stand', weight: w.stand_wind, known: false, value: 0,
        line: !lanes.length ? 'Facing not set — wind check unavailable.' : 'Wind forecast unavailable for this sit.' });
    }

    // 5. Wind on the walk in — separate from the stand
    const walk = set?.walk_in_from_deg;
    if (wind && walk != null) {
      const v = (1 - Math.cos(rad(wind.dir_deg - walk))) / 2;
      const line = v >= 0.6
        ? `Walking in from the ${compassWord(walk)} into a ${compassWord(wind.dir_deg)} wind keeps your scent behind you.`
        : v >= 0.35
          ? `Walking in from the ${compassWord(walk)} with a ${compassWord(wind.dir_deg)} crosswind — some scent drifts sideways.`
          : `Walking in from the ${compassWord(walk)} with a ${compassWord(wind.dir_deg)} wind pushes your scent ahead toward the stand.`;
      comps.push({ key: 'access_wind', label: 'Wind on the walk in', weight: w.access_wind, known: true, value: v, line });
    } else {
      comps.push({ key: 'access_wind', label: 'Wind on the walk in', weight: w.access_wind, known: false, value: 0,
        line: walk == null ? 'Walk-in direction not set — access check unavailable.' : 'Wind forecast unavailable for this sit.' });
    }

    // 6. Owner rating
    if (set?.owner_rating != null) {
      comps.push({ key: 'owner', label: 'Your rating', weight: w.owner, known: true, value: set.owner_rating / 10,
        line: `Your rating: ${set.owner_rating}/10.` });
    } else {
      comps.push({ key: 'owner', label: 'Your rating', weight: w.owner, known: false, value: 0, line: 'Not rated.' });
    }

    // An unset condition is surfaced once on the plan screen, not on every row.
    if (set?.condition === 'needs_work') warnings.push('Marked as needing work');
    if (set?.visibility === 'limited') warnings.push('View marked limited');
    if (!st?.camera_code) warnings.push('No camera history');
    else if (cam.status === 'silent') warnings.push(`Camera not reporting since ${shortDate(cam.since)}`);

    return { stand, comps, lane, warnings, set };
  });

  // Missing inputs score NEUTRAL (the median of the known values for that
  // component this sit), never their best case and never zero — and coverage
  // drops by their weight. This is what stops a stand with one good input
  // outranking a fully evidenced one (the v1 re-normalization flaw).
  const neutral = new Map<Component['key'], number>();
  for (const key of Object.keys(w) as Component['key'][]) {
    const known = raw.flatMap((r) => r.comps.filter((c) => c.key === key && c.known).map((c) => c.value));
    neutral.set(key, median(known) ?? 0.5);
  }

  return raw.map((r) => {
    let total = 0, wsum = 0, known = 0;
    for (const c of r.comps) {
      if (!c.known) c.value = neutral.get(c.key)!;
      total += c.weight * c.value;
      wsum += c.weight;
      if (c.known) known += c.weight;
    }
    let suit = wsum > 0 ? (100 * total) / wsum : 0;
    if (r.set?.visibility === 'limited') suit -= LIMITED_VIEW_PENALTY;
    const coverage = wsum > 0 ? Math.round((100 * known) / wsum) : 0;
    suit -= UNCERTAINTY_PENALTY * (1 - coverage / 100);
    if (coverage < LOW_EVIDENCE) r.warnings.push('Low evidence');
    return {
      stand_name: r.stand,
      suitability: Math.max(0, Math.min(100, suit)),
      coverage,
      components: r.comps,
      lane: r.lane,
      warnings: r.warnings,
    };
  });
}

// ---------------------------------------------------------------- assignment

function bestAssignment(
  hunters: string[],
  options: Map<string, Scored[]>, // per hunter, sorted best first
  taken: Set<string>,
): Map<string, Scored | null> {
  let bestScore = -Infinity;
  let bestCov = -Infinity;
  let best = new Map<string, Scored | null>();
  const pick = new Map<string, Scored | null>();
  const used = new Set(taken);
  const go = (i: number, score: number, cov: number) => {
    if (i === hunters.length) {
      if (score > bestScore || (score === bestScore && cov > bestCov)) {
        bestScore = score; bestCov = cov; best = new Map(pick);
      }
      return;
    }
    const h = hunters[i];
    const cands = (options.get(h) ?? []).filter((c) => !used.has(c.stand_name)).slice(0, SEARCH_TOP_K);
    if (cands.length === 0) { pick.set(h, null); go(i + 1, score, cov); pick.delete(h); return; }
    for (const c of cands) {
      used.add(c.stand_name); pick.set(h, c);
      go(i + 1, score + c.suitability, cov + c.coverage);
      used.delete(c.stand_name); pick.delete(h);
    }
  };
  go(0, 0, 0);
  return best;
}

// ---------------------------------------------------------------- the plan

function makeContext(input: PlanInput): Context {
  return {
    input,
    today: localDate(input.now, input.property.timezone),
    settingsBy: new Map(input.settings.map((s) => [s.stand_name, s])),
    evidenceBy: new Map(input.evidence.map((e) => [`${e.stand_name}|${e.daypart}`, e])),
    standBy: new Map(input.stands.map((s) => [s.stand_name, s])),
  };
}

// ---------------------------------------------------------------- stand outlook (no trip)

/**
 * The outlook outside a trip: for one sit and ONE goal, every usable stand scored
 * by exactly the planner's scoring (same components, neutral imputation,
 * uncertainty penalty) — but with no hunters, locks or trip pressure. It answers
 * "how good is each stand for this sit if I just go", which is a different
 * question from a trip plan's assignment, and the screens must say which one
 * they show.
 */
export interface StandOutlook {
  stand_name: string;
  /** 0–10, one decimal: Suitability / 10. A planning score, not a chance of anything. */
  score: number;
  suitability: number;
  coverage: number;
  lane: string | null;
  warnings: string[];
  components: Component[];
}
export interface SitOutlook {
  sit_id: string;
  date: string;
  daypart: Daypart;
  start: string;
  end: string;
  mode: Goal;
  wind: { dir_deg: number; mph: number } | null;
  /** Best first; ties broken by evidence. */
  stands: StandOutlook[];
  /** Stands left out of scoring, and why (unavailable, unsafe, blocked view). */
  excluded: { stand_name: string; why: string }[];
}

export type OutlookInput = Pick<PlanInput, 'stands' | 'settings' | 'evidence' | 'wind' | 'ratings' | 'property' | 'now'> & {
  legal_before_sunrise_min?: number;
  legal_after_sunset_min?: number;
};

export function outlookForSits(input: OutlookInput, sitIds: string[], mode: Goal = 'either'): SitOutlook[] {
  const dates = [...new Set(sitIds.map((s) => s.split('|')[0]))].sort();
  if (dates.length === 0) return [];
  const full: PlanInput = {
    ...input,
    trip: {
      start_date: dates[0], end_date: dates[dates.length - 1], sits: 'both',
      legal_before_sunrise_min: input.legal_before_sunrise_min ?? 30,
      legal_after_sunset_min: input.legal_after_sunset_min ?? 30,
      no_hunt_days: [], morning_only_days: [], excluded_stands: [], locks: [],
    },
    hunters: [], events: [], accepted: null,
  };
  const ctx = makeContext(full);
  const wanted = new Set(sitIds);
  const out: SitOutlook[] = [];
  for (const frame of sitFrames(full)) {
    if (!wanted.has(frame.sit_id)) continue;
    const wind = meanWind(full.wind, frame.start, frame.end);
    const excluded: SitOutlook['excluded'] = [];
    const eligible: string[] = [];
    for (const s of full.stands) {
      const why = ineligibility(ctx, s.stand_name, frame);
      if (why) excluded.push({ stand_name: s.stand_name, why });
      else eligible.push(s.stand_name);
    }
    const stands = scoreStands(ctx, frame, mode, eligible, wind)
      .sort((a, b) => b.suitability - a.suitability || b.coverage - a.coverage)
      .map((s) => ({
        stand_name: s.stand_name,
        score: Math.round(s.suitability) / 10,
        suitability: Math.round(s.suitability),
        coverage: s.coverage,
        lane: s.lane,
        warnings: s.warnings,
        components: s.components,
      }));
    out.push({ ...frameOut(frame), mode, wind, stands, excluded });
  }
  return out;
}

export function buildPlan(input: PlanInput): PlanResult {
  const { trip, hunters, now } = input;
  const ctx = makeContext(input);
  const acceptedBy = new Map((input.accepted?.sits ?? []).map((s) => [s.sit_id, s]));
  const doeDownAt = input.events
    .filter((e) => e.kind === 'harvest_doe')
    .map((e) => Date.parse(e.occurred_at))
    .sort((a, b) => a - b)[0];

  const recordBy = new Map((input.records ?? []).map((r) => [`${r.sit_id}|${r.hunter_id}`, r]));
  const pressure = new Map<string, number>(); // `${stand}|${daypart}` → sits so far
  const sits: PlannedSit[] = [];
  /** Saved-plan rows for frozen sits: what was PLANNED, never what was recorded. */
  const savedFrozen = new Map<string, SavedAssignment[]>();

  for (const frame of sitFrames(input)) {
    const status: PlannedSit['status'] = frame.end <= now ? 'done' : frame.start <= now ? 'in_progress' : 'upcoming';
    const wind = meanWind(input.wind, frame.start, frame.end);
    const groupMode: Goal = doeDownAt != null && doeDownAt < frame.start ? 'buck' : 'doe';
    const modeOf = (h: PlanHunter): Goal => (h.goal === 'group' ? groupMode : h.goal);
    const prev = acceptedBy.get(frame.sit_id);
    const recs = new Map(hunters.map((h) => [h.id, recordBy.get(`${frame.sit_id}|${h.id}`)]));
    const anyRecord = [...recs.values()].some(Boolean);

    // A sit that has started keeps what happened: a hunter's record of where
    // they really sat wins, then the accepted plan. Today's data never invents
    // an assignment nobody hunted, so a finished sit with neither is shown
    // empty — ready to be filled in — and adds no pressure.
    if (status !== 'upcoming' && (prev || anyRecord || status === 'done')) {
      const assignments: Assignment[] = hunters.map((h) => {
        const planned = prev?.assignments.find((x) => x.hunter_id === h.id);
        const rec = recs.get(h.id);
        const stand = rec ? (rec.hunted ? rec.stand_name : null) : planned?.stand_name ?? null;
        if (stand) {
          const k = `${stand}|${frame.daypart}`;
          pressure.set(k, (pressure.get(k) ?? 0) + 1);
        }
        // The plan's score only describes the stand the plan chose.
        const sameAsPlan = !!planned && planned.stand_name === stand;
        return {
          hunter_id: h.id, stand_name: stand, locked: sameAsPlan ? planned!.locked : false, mode: planned?.mode ?? modeOf(h),
          suitability: sameAsPlan ? planned!.suitability : null, coverage: sameAsPlan ? planned!.coverage : null,
          components: [], lane: null, warnings: [], alternatives: [], distances: [],
          no_assignment_reason: stand ? null
            : rec && !rec.hunted ? 'Did not hunt this sit.'
            : prev ? (planned ? 'No stand in the accepted plan' : 'Not in the accepted plan — record where you sat.')
            : 'This sit was not in a saved plan — record where you sat.',
          recorded: !!rec, sat_out: !!rec && !rec.hunted,
          planned: prev ? planned?.stand_name ?? null : undefined,
        };
      });
      if (prev) {
        savedFrozen.set(frame.sit_id, hunters.map((h) => {
          const a = prev.assignments.find((x) => x.hunter_id === h.id);
          return { hunter_id: h.id, stand_name: a?.stand_name ?? null, suitability: a?.suitability ?? null,
            coverage: a?.coverage ?? null, mode: a?.mode ?? modeOf(h), locked: a?.locked ?? false };
        }));
      }
      sits.push({ ...frameOut(frame), status, frozen: true, wind, assignments });
      continue;
    }

    const allStands = input.stands.map((s) => s.stand_name);
    const eligible = allStands.filter((s) => ineligibility(ctx, s, frame) == null);
    const scoredByMode = new Map<Goal, Scored[]>();
    const scoredFor = (m: Goal) => {
      if (!scoredByMode.has(m)) {
        const sc = scoreStands(ctx, frame, m, eligible, wind).map((s) => {
          const n = pressure.get(`${s.stand_name}|${frame.daypart}`) ?? 0;
          if (n > 0) {
            s.suitability = Math.max(0, s.suitability - PRESSURE_PENALTY * n);
            s.warnings.push(`Sat ${n}× this trip in the ${frame.daypart === 'dawn' ? 'morning' : 'evening'}`);
          }
          return s;
        });
        sc.sort((a, b) => b.suitability - a.suitability || b.coverage - a.coverage);
        scoredByMode.set(m, sc);
      }
      return scoredByMode.get(m)!;
    };

    // Locks first: a locked hunter is never moved, even onto a stand that has
    // since become unusable — that is flagged, not overridden.
    const result = new Map<string, Assignment>();
    const taken = new Set<string>();
    // One hunter per stand per sit holds for locks too: a second lock on a stand
    // another hunter already holds does not stick — that hunter is planned
    // normally and told why.
    const lockClash = new Map<string, string>();
    for (const h of hunters) {
      const lock = trip.locks.find((l) => l.sit_id === frame.sit_id && l.hunter_id === h.id);
      if (!lock) continue;
      if (taken.has(lock.stand_name)) { lockClash.set(h.id, lock.stand_name); continue; }
      const mode = modeOf(h);
      const why = ineligibility(ctx, lock.stand_name, frame);
      const sc = scoredFor(mode).find((s) => s.stand_name === lock.stand_name)
        ?? scoreStands(ctx, frame, mode, [lock.stand_name], wind)[0];
      taken.add(lock.stand_name);
      result.set(h.id, assignmentOf(h.id, sc, mode, true, why ? [`Locked, but ${why}`] : []));
    }

    const free = hunters.filter((h) => !result.has(h.id));
    const options = new Map(free.map((h) => [h.id, scoredFor(modeOf(h))]));
    const chosen = bestAssignment(free.map((h) => h.id), options, taken);
    for (const h of free) {
      const c = chosen.get(h.id) ?? null;
      const clash = lockClash.get(h.id);
      const clashNote = clash ? [`Your pick ${clash} is already taken by another hunter this sit`] : [];
      if (c) {
        result.set(h.id, assignmentOf(h.id, c, modeOf(h), false, clashNote));
      } else {
        const blocked = allStands.length - eligible.length;
        result.set(h.id, {
          hunter_id: h.id, stand_name: null, locked: false, mode: modeOf(h), suitability: null, coverage: null,
          components: [], lane: null, warnings: [], alternatives: [], distances: [],
          no_assignment_reason: `No safe assignment: every remaining stand is taken${blocked ? ` or unusable (${blocked} unavailable, unsafe, blocked or left out)` : ''}.`,
        });
      }
    }

    // Alternatives and distances, once everyone is placed.
    const assignedStands = new Set([...result.values()].map((a) => a.stand_name).filter((s): s is string => !!s));
    for (const h of hunters) {
      const a = result.get(h.id)!;
      a.alternatives = scoredFor(modeOf(h))
        .filter((s) => s.stand_name !== a.stand_name && !assignedStands.has(s.stand_name))
        .slice(0, 2)
        .map((s) => ({ stand_name: s.stand_name, suitability: Math.round(s.suitability), coverage: s.coverage }));
      const me = a.stand_name ? ctx.standBy.get(a.stand_name) : undefined;
      if (me?.lat != null && me.lon != null) {
        for (const o of hunters) {
          if (o.id === h.id) continue;
          const other = result.get(o.id)?.stand_name;
          const os = other ? ctx.standBy.get(other) : undefined;
          if (os?.lat != null && os.lon != null) {
            a.distances.push({ hunter_id: o.id, meters: Math.round(haversineMeters(me.lat, me.lon, os.lat, os.lon)) });
          }
        }
      }
      if (a.stand_name) {
        const k = `${a.stand_name}|${frame.daypart}`;
        pressure.set(k, (pressure.get(k) ?? 0) + 1);
      }
    }

    sits.push({ ...frameOut(frame), status, frozen: false, wind, assignments: hunters.map((h) => result.get(h.id)!) });
  }

  // A sit that has started is saved exactly as it was planned (records are
  // history, not plan); one that was never planned is not added after the fact.
  const saved: SavedPlan = {
    generated_at: new Date(now).toISOString(),
    config_version: PLANNER_CONFIG_VERSION,
    sits: sits.filter((s) => !s.frozen || savedFrozen.has(s.sit_id)).map((s) => ({
      sit_id: s.sit_id,
      wind_dir_deg: s.frozen ? acceptedBy.get(s.sit_id)?.wind_dir_deg ?? null : s.wind?.dir_deg ?? null,
      assignments: s.frozen ? savedFrozen.get(s.sit_id)! : s.assignments.map((a) => ({
        hunter_id: a.hunter_id, stand_name: a.stand_name, suitability: a.suitability == null ? null : Math.round(a.suitability),
        coverage: a.coverage, mode: a.mode, locked: a.locked,
      })),
    })),
  };

  return { sits, changes: diffPlans(input, sits, ctx), saved };
}

/**
 * True when two plans put every hunter on the same stand in the same sits.
 * Scores may differ; this is "would accepting b change what the user saw in a".
 */
export function sameAssignments(a: SavedPlan, b: SavedPlan): boolean {
  if (a.sits.length !== b.sits.length) return false;
  const key = (p: SavedPlan) => p.sits
    .map((s) => `${s.sit_id}:${s.assignments.map((x) => `${x.hunter_id}=${x.stand_name ?? '-'}`).sort().join(',')}`)
    .sort()
    .join(';');
  return key(a) === key(b);
}

/** Matches planner_trip_hunters.position's check (1–6). */
export const MAX_HUNTERS = 6;

/** Lowest free hunter position, so removing Hunter 2 and adding one reuses 2. Null when the trip is full. */
export function nextHunterPosition(used: number[]): number | null {
  for (let p = 1; p <= MAX_HUNTERS; p++) if (!used.includes(p)) return p;
  return null;
}

function frameOut(f: SitFrame): { sit_id: string; date: string; daypart: Daypart; start: string; end: string } {
  return { sit_id: f.sit_id, date: f.date, daypart: f.daypart, start: new Date(f.start).toISOString(), end: new Date(f.end).toISOString() };
}

function assignmentOf(hunter_id: string, s: Scored, mode: Goal, locked: boolean, extra: string[]): Assignment {
  return {
    hunter_id, stand_name: s.stand_name, locked, mode,
    suitability: Math.round(s.suitability), coverage: s.coverage, components: s.components, lane: s.lane,
    warnings: [...extra, ...s.warnings], alternatives: [], no_assignment_reason: null, distances: [],
  };
}

// ---------------------------------------------------------------- what changed, and why

function diffPlans(input: PlanInput, sits: PlannedSit[], ctx: Context): PlanChange[] {
  const accepted = input.accepted;
  if (!accepted) return [];
  const prevBy = new Map(accepted.sits.map((s) => [s.sit_id, s]));
  const changes: PlanChange[] = [];
  for (const sit of sits) {
    if (sit.frozen) continue;
    const prev = prevBy.get(sit.sit_id);
    const frame: SitFrame = { sit_id: sit.sit_id, date: sit.date, daypart: sit.daypart, start: Date.parse(sit.start), end: Date.parse(sit.end) };
    for (const a of sit.assignments) {
      const old = prev?.assignments.find((x) => x.hunter_id === a.hunter_id);
      if (!prev) {
        changes.push({ sit_id: sit.sit_id, hunter_id: a.hunter_id, from: null, to: a.stand_name, reason: 'New sit in this plan.' });
        continue;
      }
      if ((old?.stand_name ?? null) === a.stand_name) continue;
      let reason: string;
      const oldWhy = old?.stand_name ? ineligibility(ctx, old.stand_name, frame) : null;
      if (oldWhy) reason = `${old!.stand_name} is now ${oldWhy}.`;
      else if (old && old.mode !== a.mode) reason = a.mode === 'buck' ? 'A doe is down — this hunter is now hunting a buck.' : `Goal changed to ${goalWord(a.mode)}.`;
      else if (a.locked) reason = `Locked to ${a.stand_name}.`;
      else if (a.stand_name == null) reason = a.no_assignment_reason ?? 'No usable stand left.';
      else {
        const windNow = sit.wind?.dir_deg;
        const windThen = prev.wind_dir_deg;
        const turned = windNow != null && windThen != null
          && Math.abs(((windNow - windThen + 540) % 360) - 180) >= 30;
        reason = turned
          ? `Wind forecast turned from ${compassWord(windThen!)} to ${compassWord(windNow!)}; ${a.stand_name} now fits better (${a.suitability}).`
          : `Newer information scores ${a.stand_name} higher (${a.suitability}) than ${old?.stand_name ?? 'before'}${old?.suitability != null ? ` (${old.suitability} then)` : ''}.`;
      }
      changes.push({ sit_id: sit.sit_id, hunter_id: a.hunter_id, from: old?.stand_name ?? null, to: a.stand_name, reason });
    }
  }
  return changes;
}

// ---------------------------------------------------------------- what really happened

/** One hunter at one sit that has started, from the best record available. */
export interface HunterSit {
  sit_id: string;
  date: string;
  daypart: Daypart;
  start: string;
  end: string;
  hunter_id: string;
  /** The saved plan's stand; undefined when the sit was never in a saved plan. */
  planned: string | null | undefined;
  /** Where they sat: their record, else a logged entry's stand, else the plan. */
  stand: string | null;
  source: 'record' | 'event' | 'plan' | null;
  /** False = recorded as not hunted; null = nobody said. */
  hunted: boolean | null;
  deer_seen: number | null;
  /** A "saw deer" entry was logged. */
  saw: boolean;
  harvest: ('doe' | 'buck')[];
  winded: boolean | null;
  note: string | null;
  /** Deer seen or taken; false when recorded as none; null when nobody said. */
  deer: boolean | null;
}

/** An entry's sit: its own sit_id, else (entries from earlier builds) the sit nearest in time, within 3 hours. */
function sitOfEvent(e: TripEvent, frames: SitFrame[]): SitFrame | null {
  if (e.sit_id) return frames.find((f) => f.sit_id === e.sit_id) ?? null;
  const t = Date.parse(e.occurred_at);
  let best: SitFrame | null = null;
  let bestGap = 3 * 3600_000 + 1;
  for (const f of frames) {
    const gap = t < f.start ? f.start - t : t > f.end ? t - f.end : 0;
    if (gap < bestGap) { best = f; bestGap = gap; }
  }
  return best;
}

/** The sit_id an entry belongs to, among the given sits (ISO start/end) — same rule as the recap. */
export function sitOfEntry(e: TripEvent, sits: { sit_id: string; date: string; daypart: Daypart; start: string; end: string }[]): string | null {
  const frames = sits.map((s) => ({ sit_id: s.sit_id, date: s.date, daypart: s.daypart, start: Date.parse(s.start), end: Date.parse(s.end) }));
  return sitOfEvent(e, frames)?.sit_id ?? null;
}

/** Every hunter at every sit of a trip that has started, records first. */
export function hunterSits(input: Pick<PlanInput, 'trip' | 'property' | 'hunters' | 'events' | 'records' | 'accepted' | 'now'>): HunterSit[] {
  const frames = sitFrames(input).filter((f) => f.start <= input.now);
  const acceptedBy = new Map((input.accepted?.sits ?? []).map((s) => [s.sit_id, s]));
  const recordBy = new Map((input.records ?? []).map((r) => [`${r.sit_id}|${r.hunter_id}`, r]));
  const evBy = new Map<string, TripEvent[]>();
  for (const e of input.events) {
    if (!e.hunter_id || e.kind === 'stand_unavailable') continue;
    const f = sitOfEvent(e, frames);
    if (!f) continue;
    const k = `${f.sit_id}|${e.hunter_id}`;
    evBy.set(k, [...(evBy.get(k) ?? []), e]);
  }
  const out: HunterSit[] = [];
  for (const f of frames) {
    const prev = acceptedBy.get(f.sit_id);
    for (const h of input.hunters) {
      const k = `${f.sit_id}|${h.id}`;
      const rec = recordBy.get(k);
      const evs = evBy.get(k) ?? [];
      const planned = prev ? prev.assignments.find((a) => a.hunter_id === h.id)?.stand_name ?? null : undefined;
      const evStand = evs.find((e) => e.stand_name)?.stand_name ?? null;
      const [stand, source]: [string | null, HunterSit['source']] = rec ? [rec.hunted ? rec.stand_name : null, 'record']
        : evStand ? [evStand, 'event'] : planned ? [planned, 'plan'] : [null, null];
      const saw = evs.some((e) => e.kind === 'saw_deer');
      const harvest = evs.filter((e) => e.kind === 'harvest_doe' || e.kind === 'harvest_buck')
        .map((e) => (e.kind === 'harvest_doe' ? 'doe' : 'buck') as 'doe' | 'buck');
      const hunted = rec ? rec.hunted : saw || harvest.length ? true : null;
      const deer = hunted === false ? null
        : (rec?.deer_seen ?? 0) > 0 || saw || harvest.length > 0 ? true
        : rec?.deer_seen === 0 ? false : null;
      out.push({
        ...frameOut(f), hunter_id: h.id, planned, stand, source, hunted,
        deer_seen: rec?.deer_seen ?? null, saw, harvest, winded: rec?.winded ?? null, note: rec?.note ?? null, deer,
      });
    }
  }
  return out;
}

/**
 * Your group's own evidence, per stand and daypart, from every trip on the
 * property: only sits where the stand came from a record or a logged entry (not
 * just the plan — people went elsewhere) AND the outcome is known.
 */
export function collectHunts(
  trips: Pick<PlanInput, 'trip' | 'hunters' | 'events' | 'records' | 'accepted'>[],
  property: PlanInput['property'],
  now: number,
): HuntEvidence[] {
  const by = new Map<string, HuntEvidence>();
  for (const t of trips) {
    for (const s of hunterSits({ ...t, property, now })) {
      if (s.source === 'plan' || !s.stand || s.hunted === false || s.deer == null) continue;
      const k = `${s.stand}|${s.daypart}`;
      const e = by.get(k) ?? { stand_name: s.stand, daypart: s.daypart, sits: 0, deer_sits: 0, harvests: 0 };
      e.sits += 1;
      if (s.deer) e.deer_sits += 1;
      e.harvests += s.harvest.length;
      by.set(k, e);
    }
  }
  return [...by.values()];
}

// ---------------------------------------------------------------- the trip recap

export interface RecapRow extends HunterSit {
  /** The planner's score (0–10) for the stand they sat, recalculated with the wind that actually blew. */
  score: number | null;
  coverage: number | null;
  /** 0–1: how the wind that blew suited the stand's best lane (1 = from the lane toward you, 0 = into it). */
  wind_fit: number | null;
  /** Sat somewhere other than the saved plan said. */
  off_plan: boolean;
  mode: Goal;
}

export interface RecapSit {
  sit_id: string;
  date: string;
  daypart: Daypart;
  start: string;
  end: string;
  wind: { dir_deg: number; mph: number } | null;
  wind_source: 'observed' | 'forecast' | null;
  rows: RecapRow[];
}

/** Where what happened disagrees with what the planner expected — the cases worth learning from. */
export interface Surprise {
  kind: 'harvest' | 'winded';
  sit_id: string;
  hunter_id: string;
  stand_name: string;
  harvest: 'doe' | 'buck' | null;
  score: number | null;
  wind_fit: number | null;
  wind_dir_deg: number | null;
  lanes: number[];
  reasons: ('low_score' | 'wind_into_lane' | 'good_wind')[];
  /** One-tap follow-ups the owner can choose; nothing is applied automatically. */
  suggest: ('wind_less' | 'wind_more' | 'rate')[];
}

export interface TripRecap {
  sits: RecapSit[];
  totals: { hunter_sits: number; with_deer: number; bucks: number; does: number; off_plan: number; unrecorded: number };
  surprises: Surprise[];
}

const LOW_SCORE = 4;          // out of 10
const WIND_INTO_LANE = 0.25;
const GOOD_WIND = 0.6;

/**
 * The trip as it happened. Each stand someone sat is re-scored with the wind
 * that actually blew (observed, else forecast) and the planner's current
 * evidence — but WITHOUT your own recorded sits, so a harvest is never used to
 * explain itself. A score here answers "what would the planner have said",
 * not "what were the odds".
 */
export function tripRecap(input: PlanInput, observed: WindHour[]): TripRecap {
  const ctx = makeContext({ ...input, hunts: undefined });
  const doeDownAt = input.events.filter((e) => e.kind === 'harvest_doe').map((e) => Date.parse(e.occurred_at)).sort((a, b) => a - b)[0];
  const hs = hunterSits(input);
  const sits: RecapSit[] = [];
  const surprises: Surprise[] = [];
  const totals = { hunter_sits: 0, with_deer: 0, bucks: 0, does: 0, off_plan: 0, unrecorded: 0 };

  for (const frame of sitFrames(input)) {
    const mine = hs.filter((s) => s.sit_id === frame.sit_id);
    if (mine.length === 0) continue;
    const obs = meanWind(observed, frame.start, frame.end);
    const wind = obs ?? meanWind(input.wind, frame.start, frame.end);
    const sat = mine.map((s) => s.stand).filter((s): s is string => !!s);
    const pool = [...new Set([...input.stands.map((s) => s.stand_name).filter((s) => ineligibility(ctx, s, frame) == null), ...sat])];
    const scored = new Map<Goal, Map<string, Scored>>();
    const scoreOf = (mode: Goal, stand: string) => {
      if (!scored.has(mode)) scored.set(mode, new Map(scoreStands(ctx, frame, mode, pool, wind).map((x) => [x.stand_name, x])));
      return scored.get(mode)!.get(stand);
    };
    const plannedSit = input.accepted?.sits.find((x) => x.sit_id === frame.sit_id);
    const rows: RecapRow[] = mine.map((s) => {
      const h = input.hunters.find((x) => x.id === s.hunter_id);
      const plannedMode = plannedSit?.assignments.find((a) => a.hunter_id === s.hunter_id)?.mode;
      const mode: Goal = plannedMode ?? (h && h.goal !== 'group' ? h.goal : doeDownAt != null && doeDownAt < frame.start ? 'buck' : 'doe');
      const sc = s.stand && s.hunted !== false ? scoreOf(mode, s.stand) : undefined;
      const lanes = s.stand ? standLanes(ctx.settingsBy.get(s.stand), ctx.standBy.get(s.stand)) : [];
      const wind_fit = wind && lanes.length ? Math.max(...lanes.map((l) => (1 + Math.cos(rad(wind.dir_deg - l))) / 2)) : null;
      const off_plan = s.planned !== undefined && s.source !== 'plan' && s.hunted !== false && s.stand !== s.planned;
      if (s.hunted !== false && s.stand) {
        totals.hunter_sits += 1;
        if (s.deer) totals.with_deer += 1;
        if (s.source === 'plan') totals.unrecorded += 1;
      } else if (s.hunted == null) totals.unrecorded += 1;
      if (off_plan) totals.off_plan += 1;
      for (const k of s.harvest) { if (k === 'buck') totals.bucks += 1; else totals.does += 1; }
      return { ...s, score: sc ? Math.round(sc.suitability) / 10 : null, coverage: sc?.coverage ?? null, wind_fit, off_plan, mode };
    });

    for (const r of rows) {
      if (!r.stand || r.hunted === false) continue;
      const lanes = standLanes(ctx.settingsBy.get(r.stand), ctx.standBy.get(r.stand));
      const sens = ctx.settingsBy.get(r.stand)?.wind_sensitivity ?? 'normal';
      const base = { sit_id: frame.sit_id, hunter_id: r.hunter_id, stand_name: r.stand, score: r.score, wind_fit: r.wind_fit, wind_dir_deg: wind?.dir_deg ?? null, lanes };
      for (const kind of r.harvest) {
        const reasons: Surprise['reasons'] = [];
        if (r.score != null && r.score < LOW_SCORE) reasons.push('low_score');
        if (r.wind_fit != null && r.wind_fit < WIND_INTO_LANE) reasons.push('wind_into_lane');
        if (!reasons.length) continue;
        const suggest: Surprise['suggest'] = [];
        if (reasons.includes('wind_into_lane') && sens !== 'less') suggest.push('wind_less');
        if (reasons.includes('low_score')) suggest.push('rate');
        surprises.push({ ...base, kind: 'harvest', harvest: kind, reasons, suggest });
      }
      if (r.winded) {
        const good = r.wind_fit != null && r.wind_fit >= GOOD_WIND;
        surprises.push({ ...base, kind: 'winded', harvest: null, reasons: good ? ['good_wind'] : [],
          suggest: good && sens !== 'more' ? ['wind_more'] : [] });
      }
    }
    sits.push({ ...frameOut(frame), wind, wind_source: obs ? 'observed' : wind ? 'forecast' : null, rows });
  }
  return { sits, totals, surprises };
}
