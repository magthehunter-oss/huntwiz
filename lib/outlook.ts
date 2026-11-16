import { cacheKey, cachedFetch } from './cache';
import { fetchForecasts, fetchStands, type Forecast, type Property } from './huntData';
import { outlookForSits, type Goal, type HuntRating, type SitOutlook } from './planner';
import type { PropertyOutlook } from './outlookRank';
import { fetchBestWind, fetchEvidence, fetchStandSettings } from './plannerData';

export * from './outlookRank';

// The Stand score outside a trip: the planner's own scoring (lib/planner.ts),
// for the "any deer" goal, for every sit in the coming week. It is a planning
// score (0–10) with an evidence figure, never a probability. The Hunt Rating
// (camera-visit probability from the movement model) stays a separate,
// supporting number.
//
// PERFORMANCE: the evidence RPC can take ~7 s cold. This runs as its own cached
// dataset (lib/datasets.ts), refreshed in the background with a longer
// freshness window, so no screen waits for it: screens paint the forecast at
// once and fill in the score when it lands, showing when it was computed.

export const OUTLOOK_MODE: Goal = 'either';
const DAYS_AHEAD = 7;

function localToday(timeZone: string, now = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}
function shift(date: string, n: number): string {
  return new Date(Date.parse(date + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
}

/** One Hunt Rating per (stand, sit): the same value sits on every hour row of the sit. */
export function ratingsFromForecasts(rows: Forecast[]): HuntRating[] {
  const best = new Map<string, HuntRating>();
  for (const r of rows) {
    if (!r.sit_id || !r.sit_id.includes('|') || r.sit_p_any == null) continue;
    const k = `${r.stand_name}|${r.sit_id}`;
    const prev = best.get(k);
    if (!prev || r.sit_p_any > prev.p) best.set(k, { stand_name: r.stand_name, sit_id: r.sit_id, p: r.sit_p_any });
  }
  return [...best.values()];
}

export async function fetchOutlook(p: Property): Promise<PropertyOutlook> {
  if (p.latitude == null || p.longitude == null) throw new Error('This property has no coordinates, so sit times cannot be worked out.');
  const now = Date.now();
  const today = localToday(p.timezone, now);
  const missing: string[] = [];

  // Shared with the screens' own datasets: no second round-trip for these.
  const [forecasts, stands] = await Promise.all([
    cachedFetch(cacheKey(p.slug, 'forecasts'), () => fetchForecasts(p.slug)).catch(() => { missing.push('movement forecast'); return [] as Forecast[]; }),
    cachedFetch(cacheKey(p.slug, 'stands'), () => fetchStands(p.slug)),
  ]);
  const [settingsRes, evidence, windRes] = await Promise.all([
    // null = could not be read. NOT [] — an empty list means "nothing is marked
    // unsafe", which would silently remove every exclusion.
    cachedFetch(cacheKey(p.slug, 'standSettings'), () => fetchStandSettings(p.slug)).catch(() => null),
    fetchEvidence(p.slug, today, 30, 30).catch(() => { missing.push('camera history'); return []; }),
    fetchBestWind(p, shift(today, -1), shift(today, DAYS_AHEAD + 1)),
  ]);

  if (windRes.source === 'none') missing.push('wind forecast');
  if (settingsRes === null) {
    // Eligibility cannot be verified, so nothing is scored and no stand is
    // recommended; screens show the camera forecast, labelled as raw data.
    return { computedAt: new Date(now).toISOString(), mode: OUTLOOK_MODE, eligibility: 'unknown', sits: {}, windIssuedAt: windRes.at, windSource: windRes.source, missing: ['stand setup'] };
  }
  const settings = settingsRes;

  const sitIds: string[] = [];
  for (let i = 0; i < DAYS_AHEAD; i++) {
    const d = shift(today, i);
    sitIds.push(`${d}|dawn`, `${d}|dusk`);
  }
  const outlooks = outlookForSits({
    stands: stands.map((s) => ({ stand_name: s.stand_name, lat: s.lat, lon: s.lon, facing_deg: s.facing_deg, camera_code: s.camera_code })),
    settings,
    evidence,
    wind: windRes.wind,
    ratings: ratingsFromForecasts(forecasts),
    property: { latitude: p.latitude, longitude: p.longitude, timezone: p.timezone },
    now,
  }, sitIds, OUTLOOK_MODE);

  const sits: Record<string, SitOutlook> = {};
  // Sits already over are not an outlook.
  for (const o of outlooks) if (Date.parse(o.end) > now) sits[o.sit_id] = o;
  return { computedAt: new Date(now).toISOString(), mode: OUTLOOK_MODE, eligibility: 'verified', sits, windIssuedAt: windRes.at, windSource: windRes.source, missing };
}

