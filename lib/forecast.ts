import { Colors } from '../constants/Colors';
import type { Forecast, PropertyReadiness } from './huntData';

/**
 * The one sentence a "Forecast unavailable" card may add, from the server's
 * stated reason. Undefined when the reason is unknown ('unavailable'), when no
 * readiness row came back, or when the server says a forecast exists but none
 * survived into a sit here — in those cases the honest answer is no reason.
 */
export function readinessExplanation(r: PropertyReadiness | null | undefined): string | undefined {
  switch (r?.status) {
    case 'no_linked_cameras':
      return "None of this property's stands are linked to a trail camera yet, so there is nothing to forecast from.";
    case 'no_photos':
      return 'The trail cameras at these stands have not sent any classified photos yet.';
    case 'stale':
      return 'The last forecast has expired and a new one has not arrived yet.';
    default:
      return undefined;
  }
}

// Pure shaping of the model's output for the screens. Nothing here computes a
// probability: sit_p_any, p_buck and wind_suitability all arrive from
// run_forecast.py, and this file only groups, ranks and labels them. That keeps
// the "the app never re-derives the rating" rule the pipeline was built around.
//
// The unit a hunter decides on is the SIT — a dawn or dusk window — not the
// hour, and the pipeline already labels every hour with the sit its
// probability was summed over (sit_id = '<local date>|dawn' | '|dusk'). So the
// grouping key is the model's own, not a sunrise window recomputed here.

export type SitKind = 'dawn' | 'dusk';

export interface StandSit {
  stand_name: string;
  /** P(at least one deer) across the sit — the Hunt Rating. */
  p: number;
  /** Share of the sit's expected deer events that are bucks (weighted by rate). */
  buckShare: number | null;
  /** Mean wind suitability over the sit's hours; null when the stand's facing is unsurveyed. */
  wind: number | null;
  windDirDeg: number | null;
  windMph: number | null;
  /** Hour within the sit with the highest predicted rate. */
  peakHour: string;
}

export interface Sit {
  id: string;
  /** Property-local date, YYYY-MM-DD. */
  date: string;
  kind: SitKind;
  /** First and last target hour (ISO, UTC) in the sit. */
  start: string;
  end: string;
  stands: StandSit[];
  best: StandSit;
  /**
   * Stands the model returned rows for but no Hunt Rating (every sit_p_any
   * null). Kept out of `stands`, so they are never ranked, never "best" and
   * never read as a 0% "Slow" sit -- unknown is not zero.
   */
  unrated: string[];
}

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function localDateOf(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/** Group the forecast into sits, best stand first, soonest sit first. Past sits are dropped. */
export function buildSits(forecasts: Forecast[], now = Date.now()): Sit[] {
  const bySit = new Map<string, Map<string, Forecast[]>>();
  for (const f of forecasts) {
    if (!f.sit_id || !f.sit_id.includes('|')) continue;
    let stands = bySit.get(f.sit_id);
    if (!stands) bySit.set(f.sit_id, (stands = new Map()));
    const rows = stands.get(f.stand_name);
    if (rows) rows.push(f);
    else stands.set(f.stand_name, [f]);
  }

  const sits: Sit[] = [];
  for (const [id, stands] of bySit) {
    const [date, kind] = id.split('|') as [string, SitKind];
    let start = '';
    let end = '';
    const ranked: StandSit[] = [];
    const unrated: string[] = [];
    for (const [stand_name, rows] of stands) {
      rows.sort((a, b) => a.target_hour.localeCompare(b.target_hour));
      if (!start || rows[0].target_hour < start) start = rows[0].target_hour;
      const lastHour = rows[rows.length - 1].target_hour;
      if (!end || lastHour > end) end = lastHour;

      // Only real ratings count. `?? 0` here used to turn a missing rating
      // into a 0% sit that ranked last and read as "Slow".
      const rated = rows.map((r) => r.sit_p_any).filter((v): v is number => v != null);
      if (rated.length === 0) {
        unrated.push(stand_name);
        continue;
      }
      const p = Math.max(...rated);
      let wSum = 0;
      let buckW = 0;
      let windSum = 0;
      let windN = 0;
      let peak = rows[0];
      for (const r of rows) {
        if (r.expected_events > peak.expected_events) peak = r;
        if (r.p_buck != null) {
          buckW += r.p_buck * r.expected_events;
          wSum += r.expected_events;
        }
        if (r.wind_suitability != null) {
          windSum += r.wind_suitability;
          windN += 1;
        }
      }
      ranked.push({
        stand_name,
        p,
        buckShare: wSum > 0 ? buckW / wSum : null,
        wind: windN > 0 ? windSum / windN : null,
        windDirDeg: peak.wind_dir_deg,
        windMph: peak.wind_mph,
        peakHour: peak.target_hour,
      });
    }
    // Rank by rating; the wind tiebreak is the one run_forecast uses for its
    // hourly rank, and the one a hunter would apply.
    ranked.sort((a, b) => b.p - a.p || (b.wind ?? -1) - (a.wind ?? -1));
    if (ranked.length === 0) continue;
    // A sit is over once its last hour has passed.
    if (Date.parse(end) + 3600_000 < now) continue;
    sits.push({ id, date, kind, start, end, stands: ranked, best: ranked[0], unrated: unrated.sort() });
  }
  return sits.sort((a, b) => a.start.localeCompare(b.start));
}

export interface DayOutlook {
  date: string;
  dawn?: Sit;
  dusk?: Sit;
}

export function buildDays(sits: Sit[]): DayOutlook[] {
  const days = new Map<string, DayOutlook>();
  for (const s of sits) {
    const d = days.get(s.date) ?? { date: s.date };
    d[s.kind] = s;
    days.set(s.date, d);
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** "Today", "Tomorrow", or the weekday. */
export function dayName(date: string, now = new Date(), long = false): string {
  const today = localDateOf(now);
  const tomorrow = localDateOf(new Date(now.getTime() + 86400_000));
  if (date === today) return 'Today';
  if (date === tomorrow) return 'Tomorrow';
  const d = new Date(`${date}T12:00:00`);
  return (long ? DAY_LONG : DAY)[d.getDay()];
}

/** "Today" or the short weekday — the Weather app's day column. */
export function weekdayShort(date: string, now = new Date()): string {
  if (date === localDateOf(now)) return 'Today';
  return DAY[new Date(`${date}T12:00:00`).getDay()];
}

/** "This evening", "Tomorrow morning", "Saturday evening". */
export function sitTitle(sit: Sit, now = new Date()): string {
  const part = sit.kind === 'dawn' ? 'morning' : 'evening';
  const day = dayName(sit.date, now, true);
  if (day === 'Today') return `This ${part}`;
  return `${day} ${part}`;
}

/** "AM" / "PM" short form for compact cells. */
export function sitShort(sit: Sit): string {
  return sit.kind === 'dawn' ? 'AM' : 'PM';
}

function clock(iso: string, withMeridiem = true): string {
  const d = new Date(iso);
  const h = d.getHours();
  const hh = h % 12 === 0 ? 12 : h % 12;
  const mm = d.getMinutes();
  const t = mm === 0 ? `${hh}` : `${hh}:${String(mm).padStart(2, '0')}`;
  return withMeridiem ? `${t} ${h < 12 ? 'AM' : 'PM'}` : t;
}

/** "5–8 PM" — the sit's hours in the phone's local time. The end is the last hour's close. */
export function sitHours(sit: Sit): string {
  const endIso = new Date(Date.parse(sit.end) + 3600_000).toISOString();
  const sameHalf = new Date(sit.start).getHours() < 12 === new Date(endIso).getHours() < 12;
  return sameHalf ? `${clock(sit.start, false)}–${clock(endIso)}` : `${clock(sit.start)}–${clock(endIso)}`;
}

export function hourClock(iso: string): string {
  return clock(iso);
}

export function isInProgress(sit: Sit, now = Date.now()): boolean {
  return Date.parse(sit.start) <= now && now < Date.parse(sit.end) + 3600_000;
}

/** Whole-percent string; em dash when the model had no answer. */
export function pct(x: number | null | undefined): string {
  return x == null ? '—' : `${Math.round(x * 100)}%`;
}

/**
 * A word for a rating, RELATIVE to the best sit in the horizon. Absolute sit
 * probabilities cluster around 10–40% (deer are rare in any one camera's view),
 * so "31%" alone does not tell a hunter whether that is a good night. Where it
 * sits against the rest of this week does.
 */
export function strength(p: number, weekBest: number): { label: string; color: string } {
  const r = weekBest > 0 ? p / weekBest : 0;
  if (r >= 0.97) return { label: 'Best this week', color: Colors.positive };
  if (r >= 0.8) return { label: 'Strong', color: Colors.positive };
  if (r >= 0.6) return { label: 'Fair', color: Colors.tint };
  return { label: 'Slow', color: Colors.tertiaryLabel };
}

/** Compass point for a bearing. */
export function compass(deg: number | null | undefined): string {
  if (deg == null) return '—';
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

/** Wind suitability as a word: the stand's facing against the forecast wind. */
export function windWord(w: number | null): string {
  if (w == null) return 'Unknown';
  if (w >= 0.75) return 'Good';
  if (w >= 0.45) return 'Crosswind';
  return 'Poor';
}

export interface CurvePoint {
  hour: string;
  value: number;
}

/**
 * Predicted deer movement across the property, hour by hour: the mean expected
 * event rate over the forecast stands. A mean rather than a sum because two
 * stands can share one camera (Lookout) and would otherwise double-count it; the
 * curve is read for its SHAPE — when movement rises and peaks — not its units.
 */
export function movementCurve(forecasts: Forecast[], now = Date.now()): CurvePoint[] {
  const byHour = new Map<string, { sum: number; n: number }>();
  const floor = now - 3600_000;
  for (const f of forecasts) {
    if (Date.parse(f.target_hour) < floor) continue;
    const e = byHour.get(f.target_hour) ?? { sum: 0, n: 0 };
    e.sum += f.expected_events;
    e.n += 1;
    byHour.set(f.target_hour, e);
  }
  return [...byHour.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([hour, e]) => ({ hour, value: e.sum / e.n }));
}

/** The next sit that has not ended, or null. */
export function nextSit(sits: Sit[], now = Date.now()): Sit | null {
  return sits.find((s) => Date.parse(s.end) + 3600_000 > now) ?? null;
}

/** Newest generated_at across the rows shown — when the forecast was last issued. */
export function forecastIssuedAt(forecasts: Forecast[]): string | null {
  let newest: string | null = null;
  for (const f of forecasts) if (!newest || f.generated_at > newest) newest = f.generated_at;
  return newest;
}

/** "12 min ago", "3 hr ago". */
export function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return '';
  const min = (now - Date.parse(iso)) / 60000;
  if (min < 2) return 'just now';
  if (min < 60) return `${Math.round(min)} min ago`;
  if (min < 60 * 48) return `${Math.round(min / 60)} hr ago`;
  return `${Math.round(min / 1440)} days ago`;
}
