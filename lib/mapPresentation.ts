import type { Sit } from './forecast';
import { liveSits, type PropertyOutlook } from './outlookRank';
import { destinationPoint } from './planner';

export interface MapSession {
  id: string;
  date: string;
  kind: string;
  wind: { dir_deg: number; mph: number } | null;
}

/** Session selection only. All suitability still comes from outlookForSits. */
export function mapSessions(sits: Sit[], outlook: PropertyOutlook | undefined, now = Date.now()): MapSession[] {
  const scored = liveSits(outlook, now);
  if (scored.length) return scored.map((s) => ({ id: s.sit_id, date: s.date, kind: s.daypart, wind: s.wind }));
  return sits.filter((s) => Date.parse(s.end) + 3600_000 > now).map((s) => ({
    id: s.id, date: s.date, kind: s.kind,
    wind: s.best.windDirDeg != null && s.best.windMph != null ? { dir_deg: s.best.windDirDeg, mph: s.best.windMph } : null,
  }));
}

/** Meteorological wind comes FROM a bearing; the map arrow points TOWARD. */
export function windToward(from: number): number {
  return ((from + 180) % 360 + 360) % 360;
}

export function windArrow(lat: number, lon: number, from: number, length = 110) {
  const toward = windToward(from);
  const tip = destinationPoint(lat, lon, toward, length);
  const head = Math.max(20, length * 0.18);
  return {
    shaft: [{ latitude: lat, longitude: lon }, tip],
    head: [destinationPoint(tip.latitude, tip.longitude, toward + 150, head), tip,
      destinationPoint(tip.latitude, tip.longitude, toward - 150, head)],
  };
}

/**
 * A few wind arrows spread across the stands, sized to the property (about a
 * sixth of its span, 120–500 m) and centred on their spots so they read as
 * "the wind across this ground" rather than belonging to any one stand.
 */
export function propertyWindArrows(points: { lat: number; lon: number }[], from: number) {
  if (!points.length) return [];
  const lats = points.map((p) => p.lat), lons = points.map((p) => p.lon);
  const [la0, la1, lo0, lo1] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
  const midLat = (la0 + la1) / 2;
  const span = Math.hypot((la1 - la0) * 111_000, (lo1 - lo0) * 111_000 * Math.cos(midLat * Math.PI / 180));
  const length = Math.min(500, Math.max(120, span / 6));
  const spots = points.length < 3 ? [[0.5, 0.5]] : [[0.5, 0.5], [0.15, 0.15], [0.15, 0.85], [0.85, 0.15], [0.85, 0.85]];
  return spots.map(([a, b]) => {
    const start = destinationPoint(la0 + (la1 - la0) * a, lo0 + (lo1 - lo0) * b, from, length / 2);
    return windArrow(start.latitude, start.longitude, from, length);
  });
}

/** Never infer an exclusion merely because a score is absent. */
export function standStatus(outlook: PropertyOutlook | undefined, sitId: string | undefined, name: string, loading: boolean): string {
  if (outlook?.eligibility === 'unknown') return 'Stand setup could not be read. Availability and safety are unverified; no suitability score is shown.';
  if (outlook?.eligibility === 'verified' && sitId) {
    const excluded = outlook.sits[sitId]?.excluded.find((s) => s.stand_name === name);
    if (excluded) return `Not recommended: ${excluded.why}.`;
  }
  return loading ? 'Loading stand suitability…' : 'Stand suitability is unavailable for this session. You can still view its location and camera photos.';
}
