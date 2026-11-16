import type { Sit, StandSit } from './forecast';
import type { Goal, SitOutlook, StandOutlook } from './planner';

// Pure rules for turning the outlook (planner scoring) and the camera forecast
// into what a screen may say. Kept free of any network or React import so they
// are tested directly.

export interface PropertyOutlook {
  computedAt: string;
  mode: Goal;
  /**
   * 'verified'  — stand setup (available / unsafe / blocked view) was read, so
   *               exclusions are applied and scores are valid.
   * 'unknown'   — stand setup could not be read. NOTHING is scored: without it an
   *               unsafe stand could look like the best choice. `sits` is empty.
   */
  eligibility: 'verified' | 'unknown';
  sits: Record<string, SitOutlook>;
  /** When the wind behind these scores was fetched (live) or issued (server). */
  windIssuedAt: string | null;
  /** 'live' = fetched by this phone from Open-Meteo; 'server' = the pipeline's copy. Absent on older cached outlooks. */
  windSource?: 'live' | 'server' | 'none';
  /** Inputs that could not be loaded; the score treats them as unknown and says so. */
  missing: string[];
}

export interface RankedStand {
  stand_name: string;
  /** Planner stand score for this sit; null when there is no valid score. */
  score: StandOutlook | null;
  /** The movement model's rating for this stand and sit; null when it has no camera/forecast. */
  forecast: StandSit | null;
}

/**
 * What the screen may claim for a sit:
 *   scored      — valid stand scores; rows are best first.
 *   none_usable — setup was read and EVERY stand is unavailable/unsafe/blocked:
 *                 rows is empty, and the screen says so (never a camera pick).
 *   unverified  — setup could not be read: camera forecast only, no recommendation.
 *   camera_only — score not loaded yet (or no outlook for this sit): camera
 *                 forecast only, labelled as such.
 */
export type RankStatus = 'scored' | 'none_usable' | 'unverified' | 'camera_only';

/**
 * An outlook may only be used if it says, in so many words, that stand setup was
 * read. One persisted by an older build has no such field: it is ignored, never
 * trusted (it could have been scored after a failed setup read).
 */
function trusted(o: PropertyOutlook | undefined): o is PropertyOutlook {
  return !!o && o.eligibility === 'verified';
}

export function rankSit(sit: Sit, o: PropertyOutlook | undefined): { rows: RankedStand[]; scored: boolean; status: RankStatus } {
  const fc = new Map(sit.stands.map((s) => [s.stand_name, s]));
  const camera = (): RankedStand[] => sit.stands.map((s) => ({ stand_name: s.stand_name, score: null, forecast: s }));
  if (o?.eligibility === 'unknown') return { rows: camera(), scored: false, status: 'unverified' };
  if (!trusted(o)) return { rows: camera(), scored: false, status: 'camera_only' };
  const so = o.sits[sit.id];
  if (so) {
    if (so.stands.length > 0) {
      return {
        status: 'scored',
        scored: true,
        rows: so.stands.map((s) => ({ stand_name: s.stand_name, score: s, forecast: fc.get(s.stand_name) ?? null })),
      };
    }
    // Setup was read and nothing is usable: do NOT fall back to the camera's pick.
    return { rows: [], scored: false, status: 'none_usable' };
  }
  return { rows: camera(), scored: false, status: 'camera_only' };
}

/** The outlook for one stand in one sit, or null when it was not scored (excluded or unknown). */
export function standOutlook(o: PropertyOutlook | undefined, sitId: string, stand: string): StandOutlook | null {
  if (!trusted(o)) return null;
  return o.sits[sitId]?.stands.find((s) => s.stand_name === stand) ?? null;
}

/** Sits that have not ended. A cached outlook (persisted across launches) can hold yesterday's. */
export function liveSits(o: PropertyOutlook | undefined, now = Date.now()): SitOutlook[] {
  if (!trusted(o)) return [];
  return Object.values(o.sits)
    .filter((s) => Date.parse(s.end) > now)
    .sort((a, b) => a.start.localeCompare(b.start));
}

/** Whole number for display: "7/10". */
export function scoreText(s: StandOutlook | null | undefined): string {
  return s ? `${Math.round(s.score)}/10` : '—';
}

/** A word for a stand score — absolute, not relative to the week. */
export function scoreWord(score: number): string {
  if (score >= 8) return 'Excellent';
  if (score >= 6.5) return 'Good';
  if (score >= 5) return 'Fair';
  return 'Weak';
}

/**
 * A stand's name for display. stand_name is globally unique, so a stand whose
 * natural name another property already uses is stored with its property in
 * front ("Roxobel Funnel", because Remis Ranch has "Funnel"). On screen the
 * property is already known, so the prefix is dropped. Stored names never change.
 */
const PROPERTY_PREFIXES = ['Roxobel ', 'Remis Ranch ', 'Remis_Ranch ', '10-5 '];
export function standLabel(name: string | null | undefined): string {
  if (!name) return '';
  for (const p of PROPERTY_PREFIXES) if (name.startsWith(p) && name.length > p.length) return name.slice(p.length);
  return name;
}
