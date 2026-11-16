// Pure rules for wind data: parsing the live Open-Meteo answer, and saying how
// fresh the wind behind a score is. No network or React here, so it is tested
// directly.
//
// WHY THE PHONE FETCHES WIND ITSELF (2026-10-19): Open-Meteo throttles the
// shared outbound address the pipeline runs on (Railway). The identical request
// succeeded from another network while the pipeline got "429 Too Many Requests"
// on every cycle, so the server's forward wind went 22 hours stale while
// movement scores kept being recomputed on it. Each phone has its own address,
// so the app asks Open-Meteo directly for the latest hourly wind and only falls
// back to the server's copy — and when it does, it says how old that copy is.

export interface WindHourRow { hour: string; dir_deg: number | null; mph: number | null }

export type WindSource = 'live' | 'server' | 'none';

/** Wind older than this is called stale on screen. Open-Meteo's US models update hourly. */
export const WIND_STALE_HOURS = 6;

/**
 * Open-Meteo hourly answer requested with timezone=UTC: times look like
 * "2026-10-22T11:00" with no zone. Returned as ISO instants ("…:00Z").
 */
export function parseOpenMeteoWind(j: any): WindHourRow[] {
  const t: string[] = j?.hourly?.time ?? [];
  const sp: (number | null)[] = j?.hourly?.wind_speed_10m ?? [];
  const dr: (number | null)[] = j?.hourly?.wind_direction_10m ?? [];
  const out: WindHourRow[] = [];
  for (let i = 0; i < t.length; i++) {
    // Only a real "YYYY-MM-DDTHH:MM" time. The JS date parser is lenient: it
    // reads junk like "garbage:00Z" as a date in the year 2000.
    if (typeof t[i] !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t[i])) continue;
    const iso = /Z$|[+-]\d\d:?\d\d$/.test(t[i]) ? t[i] : `${t[i]}:00Z`;
    if (Number.isNaN(Date.parse(iso))) continue;
    out.push({ hour: new Date(Date.parse(iso)).toISOString(), dir_deg: dr[i] ?? null, mph: sp[i] ?? null });
  }
  return out;
}

/** "12 min ago", "22 hr ago". */
export function ageText(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60000));
  if (min < 2) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} hr ago` : `${Math.round(h / 24)} days ago`;
}

/**
 * The one line every screen shows about the wind behind a score. A stale
 * server copy is never presented as current: it says how old it is.
 */
export function windFreshness(source: WindSource | undefined, at: string | null | undefined, now = Date.now()):
  { text: string; stale: boolean; unavailable: boolean } {
  if (!source || source === 'none' || !at) return { text: 'Wind forecast unavailable', stale: false, unavailable: true };
  const ms = now - Date.parse(at);
  const stale = ms > WIND_STALE_HOURS * 3600_000;
  if (source === 'live') {
    return stale
      ? { text: `Wind forecast from ${ageText(ms)} — refresh for the latest`, stale, unavailable: false }
      : { text: `Live wind forecast, updated ${ageText(ms)}`, stale, unavailable: false };
  }
  return stale
    ? { text: `Wind forecast is ${ageText(ms).replace(' ago', '')} old — a newer one couldn't be loaded`, stale, unavailable: false }
    : { text: `Wind forecast issued ${ageText(ms)}`, stale, unavailable: false };
}
