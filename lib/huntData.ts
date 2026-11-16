import { supabase } from './supabase';

// Every table below is behind RLS keyed on public.property_members — a signed-in
// user sees a property's rows only if they hold a membership row for that
// property. An empty result is therefore "not a member" far more often than it
// is "no data", which is why the screens say so explicitly instead of rendering
// an empty list.

export interface Property {
  slug: string;
  display_name: string;
  latitude: number | null;
  longitude: number | null;
  timezone: string;
}

export interface Camera {
  code: string;
  property_slug: string;
  latitude: number | null;
  longitude: number | null;
  notes: string | null;
}

export interface Stand {
  stand_name: string;
  property_slug: string | null;
  camera_code: string | null;
  stand_type: string | null;
  elevation: number | null;
  facing_deg: number | null;
  lat: number | null;
  lon: number | null;
  access_notes: string | null;
}

export interface Detection {
  id: number;
  property_slug: string;
  resolved_camera_code: string | null;
  stage1_category: string | null;
  stage1_confidence: number | null;
  stage2_sex: string | null;
  stage2_count: number | null;
  true_capture_datetime: string | null;
  capture_datetime: string;
  capture_time_source: string | null;
  banner_temp_f: number | null;
  storage_bucket: string | null;
  storage_path: string | null;
}

/** Only the columns needed to count activity — kept narrow so 30 days of rows stays a small payload. */
export interface ActivityRow {
  resolved_camera_code: string | null;
  stage1_category: string | null;
  true_capture_datetime: string | null;
}

export async function fetchProperties(): Promise<Property[]> {
  const { data, error } = await supabase
    .from('properties')
    .select('slug, display_name, latitude, longitude, timezone')
    .order('display_name');
  if (error) throw error;
  return data ?? [];
}

export async function fetchCameras(propertySlug: string): Promise<Camera[]> {
  const { data, error } = await supabase
    .from('camera_codes')
    .select('code, property_slug, latitude, longitude, notes')
    .eq('property_slug', propertySlug)
    .order('code');
  if (error) throw error;
  return data ?? [];
}

export async function fetchStands(propertySlug: string): Promise<Stand[]> {
  const { data, error } = await supabase
    .from('stands')
    .select('stand_name, property_slug, camera_code, stand_type, elevation, facing_deg, lat, lon, access_notes')
    .eq('property_slug', propertySlug)
    .order('stand_name');
  if (error) throw error;
  return data ?? [];
}

export interface Forecast {
  stand_name: string;
  target_hour: string;
  generated_at: string;
  model_version: string;
  expected_events: number;
  p_buck: number | null;
  p_doe: number | null;
  /** P(at least one deer event) across the whole dawn/dusk sit containing this hour. */
  sit_p_any: number | null;
  wind_suitability: number | null;
  wind_dir_deg: number | null;
  wind_mph: number | null;
  rank_in_property: number | null;
  /**
   * Which sit sit_p_any was summed over: '2026-09-28|dawn', '2026-09-28|dusk',
   * or a bare hour for hours outside both windows (run_forecast.sit_ids).
   */
  sit_id: string | null;
}

/**
 * The current per-stand forecast — newest run only, from three hours ago out to
 * the end of the horizon (so a sit already in progress comes back whole).
 *
 * Reads `app_forecast_latest`, which picks the newest run per (stand, hour)
 * server-side. `forecasts` itself keeps several runs per hour on purpose (lead-
 * time thinning, for scoring), so reading it directly meant paging ~2,200 rows
 * through three sequential requests to keep ~1,300.
 *
 * Only stands with a mapped camera are ever forecast, so this list is shorter
 * than `fetchStands` returns — the screen says so rather than quietly dropping
 * them.
 */
/**
 * When the server's newest forward-weather forecast was issued for a property —
 * the weather the movement forecast (camera forecast) is computed on. Only
 * future hours are scanned, so this stays a small index range.
 */
export async function fetchWeatherIssuedAt(propertySlug: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('weather_forecast_hourly')
    .select('issued_at')
    .eq('property_slug', propertySlug)
    .gte('target_hour', new Date().toISOString())
    .order('issued_at', { ascending: false })
    .limit(1);
  if (error) throw error;
  return (data?.[0]?.issued_at as string | undefined) ?? null;
}

export async function fetchForecasts(propertySlug: string): Promise<Forecast[]> {
  // STILL PAGINATED. PostgREST caps every response at 1,000 rows whatever
  // .limit() says (measured: `content-range: 0-999/*`), and a 7-day hourly
  // horizon for 8 stands is ~1,370 rows. Build 10 once used .limit(2000),
  // silently got 1,000, and the forecast quietly ended on day 3.
  //
  // The first three pages go out IN PARALLEL rather than one after another —
  // that covers ~17 stands, and only a longer list falls through to the
  // sequential tail. Ordered by the view's unique key, so pages never overlap.
  const PAGE = 1000;
  const page = (offset: number) =>
    supabase
      .from('app_forecast_latest')
      // One string literal, not a concatenation: supabase-js infers the row type
      // from the literal, and a built-up string collapses it to an error type.
      .select('stand_name, target_hour, generated_at, model_version, expected_events, p_buck, p_doe, sit_p_any, wind_suitability, wind_dir_deg, wind_mph, rank_in_property, sit_id')
      .eq('property_slug', propertySlug)
      .order('target_hour')
      .order('stand_name')
      .range(offset, offset + PAGE - 1);

  const first = await Promise.all([page(0), page(PAGE), page(2 * PAGE)]);
  const data: Forecast[] = [];
  let last = 0;
  for (const res of first) {
    if (res.error) throw res.error;
    const rows = (res.data ?? []) as Forecast[];
    data.push(...rows);
    last = rows.length;
    if (rows.length < PAGE) break;
  }
  for (let offset = 3 * PAGE; last === PAGE && offset < 10 * PAGE; offset += PAGE) {
    const { data: rows, error } = await page(offset);
    if (error) throw error;
    data.push(...((rows ?? []) as Forecast[]));
    last = rows?.length ?? 0;
  }

  return data.sort(
    (a, b) =>
      a.target_hour.localeCompare(b.target_hour) ||
      (a.rank_in_property ?? 99) - (b.rank_in_property ?? 99),
  );
}

export interface ActivityWindow {
  rows: ActivityRow[];
  /** Oldest and newest capture time present in `rows` — null when there are none. */
  from: string | null;
  to: string | null;
  /** True when `cap` was reached, i.e. rows is the head of a longer list. */
  truncated: boolean;
}

/**
 * The newest classified rows for a property, narrow columns only, aggregated
 * client-side by the callers.
 *
 * Deliberately NOT filtered to a fixed "last N days" window. Classification
 * walks the archive oldest-first, so at any moment the newest *classified*
 * photo can be far behind the newest *stored* photo — as of this build the
 * archive runs to 2026-07-26 while classification has reached 2025-04-01. A
 * hardcoded 30-day filter against that returns zero rows and renders an app
 * that looks broken rather than one that is mid-backfill. Taking the newest
 * `cap` rows and reporting the span they actually cover is never empty and
 * never overstates how current the data is.
 *
 * PostgREST has no GROUP BY, and neither grouped object in the schema is
 * usable here: camera_hours is explicitly revoked from `authenticated`
 * (schema.sql:1350), and detection_events is a whole-corpus window-function
 * view whose cost does not scale down when filtered. Three small columns over
 * an indexed descending scan is the cheap option.
 */
export async function fetchActivity(propertySlug: string, cap = 2000): Promise<ActivityWindow> {
  const { data, error } = await supabase
    .from('detections')
    .select('resolved_camera_code, stage1_category, true_capture_datetime')
    .eq('property_slug', propertySlug)
    .not('stage1_processed_at', 'is', null)
    // Clock-skew rows sort above everything real; see captureCutoffIso.
    .or(`true_capture_datetime.is.null,true_capture_datetime.lte.${captureCutoffIso()}`)
    .order('true_capture_datetime', { ascending: false, nullsFirst: false })
    .limit(cap);
  if (error) throw error;
  const rows = data ?? [];
  // Ordered newest-first, but rows with an unreadable banner sort last with a
  // null time — scan for real values rather than trusting the endpoints.
  const times = rows.map((r) => r.true_capture_datetime).filter((t): t is string => !!t);
  return {
    rows,
    to: times.length ? times[0] : null,
    from: times.length ? times[times.length - 1] : null,
    truncated: rows.length >= cap,
  };
}

// ---------- aggregate views (supabase/app_views.sql) ----------
// Server-side GROUP BY over the whole corpus; each returns a few hundred rows
// at most. All are security_invoker, so RLS still scopes them per user.

export interface HourBucket {
  property_slug: string;
  resolved_camera_code: string | null;
  hour_of_day: number;
  stage1_category: string;
  n: number;
}

export interface CameraSummary {
  property_slug: string;
  resolved_camera_code: string;
  total: number;
  deer: number;
  buck: number;
  doe: number;
  turkey: number;
  bear: number;
  first_seen: string | null;
  last_seen: string | null;
  // Windowed counts (build-6 feedback: all-time numbers don't drive decisions).
  total_7d: number;
  total_30d: number;
  deer_7d: number;
  deer_30d: number;
  buck_7d: number;
  doe_7d: number;
}

export interface MonthBucket {
  property_slug: string;
  month: string;
  stage1_category: string;
  n: number;
  buck: number;
  doe: number;
}

export interface SpeciesSummary {
  property_slug: string;
  stage1_category: string;
  n: number;
  buck: number;
  doe: number;
  sex_unknown: number;
  last_seen: string | null;
  // Windowed counts. n_prior_7d is days 8-14, so "vs last week" is two columns
  // of one row rather than a second query.
  n_7d: number;
  n_prior_7d: number;
  n_30d: number;
  buck_7d: number;
  doe_7d: number;
  buck_30d: number;
  doe_30d: number;
}

// ---------- herd estimate + forecast accuracy (Data screen) ----------

export interface HerdEstimate {
  property_slug: string;
  computed_at: string;
  window_days: number;
  /** Minimum known alive — the most deer provably distinct at one moment. */
  floor_n: number | null;
  /** Random Encounter Model range: average deer present at a given instant. */
  rem_low: number | null;
  rem_high: number | null;
  inputs: Record<string, unknown> | null;
}

/** Computed by the pipeline each cycle (the inputs live in a matview the app
 *  deliberately cannot read); one row per property, RLS-scoped. */
export async function fetchHerdEstimate(propertySlug: string): Promise<HerdEstimate | null> {
  const { data, error } = await supabase
    .from('herd_estimate')
    .select('*')
    .eq('property_slug', propertySlug)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export interface PipelineHealth {
  host: string;
  last_cycle_at: string;
  cycle_seconds: number | null;
  steps_ok: number | null;
  steps_failed: number | null;
  last_error: string | null;
  /**
   * Newest classified photo in the database, as opposed to when a cycle last
   * ran. These are genuinely different facts and the difference is the whole
   * point: on 2026-08-21 a cycle spanned ten hours of machine sleep, delivered
   * nothing, and still reported "11 ok, 0 failed". `last_cycle_at` said healthy
   * while the data was ten hours old. Null until the first cycle writes it.
   */
  newest_capture_at: string | null;
}

/**
 * When did ingestion last actually complete a cycle?
 *
 * Exists because the pipeline once stopped for 59 hours while the app kept
 * serving stale numbers that looked perfectly plausible — the only signal was
 * the owner noticing his data felt old. Now the app can say so itself.
 */
export async function fetchPipelineHealth(): Promise<PipelineHealth | null> {
  const { data, error } = await supabase
    .from('pipeline_health')
    .select('*')
    .order('last_cycle_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export interface ForecastSkill {
  property_slug: string;
  model_version: string;
  n_scored: number;
  mae: number;
  /** Empirical share of hours where the actual landed inside [pi_low, pi_high]. */
  pi_coverage: number;
  pi_level_nominal: number;
  actual_total: number;
  expected_total: number;
  first_hour: string;
  last_hour: string;
}

/** The owner's "no way to hide it" number: measured forecast accuracy, scored
 *  against what the cameras actually recorded once each hour passed. */
export async function fetchForecastSkill(propertySlug: string): Promise<ForecastSkill[]> {
  const { data, error } = await supabase
    .from('app_forecast_skill')
    .select('*')
    .eq('property_slug', propertySlug)
    .order('model_version', { ascending: false });
  if (error) throw error;
  return data ?? [];
}

/** Why a property does or doesn't have a forecast — see app_property_readiness. */
export type ReadinessStatus = 'available' | 'stale' | 'no_linked_cameras' | 'no_photos' | 'unavailable';

export interface PropertyReadiness {
  property_slug: string;
  n_stands: number;
  n_linked_stands: number;
  has_linked_photos: boolean;
  /** Last forecast hour on record (ISO), or null if the property never had one. */
  forecast_until: string | null;
  status: ReadinessStatus;
}

/** Null when the view returns no row (not a member, or the property is gone) — never a guessed status. */
export async function fetchReadiness(propertySlug: string): Promise<PropertyReadiness | null> {
  const { data, error } = await supabase
    .from('app_property_readiness')
    .select('*')
    .eq('property_slug', propertySlug)
    .maybeSingle();
  if (error) throw error;
  return (data as PropertyReadiness | null) ?? null;
}

export async function fetchHourBuckets(propertySlug: string): Promise<HourBucket[]> {
  const { data, error } = await supabase
    .from('app_activity_by_hour')
    .select('*')
    .eq('property_slug', propertySlug);
  if (error) throw error;
  return data ?? [];
}

export async function fetchCameraSummaries(propertySlug: string): Promise<CameraSummary[]> {
  const { data, error } = await supabase
    .from('app_camera_summary')
    .select('*')
    .eq('property_slug', propertySlug)
    .order('total', { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function fetchMonthBuckets(propertySlug: string): Promise<MonthBucket[]> {
  const { data, error } = await supabase
    .from('app_monthly_summary')
    .select('*')
    .eq('property_slug', propertySlug)
    .order('month');
  if (error) throw error;
  return data ?? [];
}

export async function fetchSpeciesSummaries(propertySlug: string): Promise<SpeciesSummary[]> {
  const { data, error } = await supabase
    .from('app_species_summary')
    .select('*')
    .eq('property_slug', propertySlug)
    .order('n', { ascending: false });
  if (error) throw error;
  return data ?? [];
}

// ---------- map ----------

export interface MapFeature {
  id: number;
  property_slug: string;
  name: string;
  feature_type: string;
  latitude: number | null;
  longitude: number | null;
  geometry: string;
  geometry_json: [number, number][] | null;
}

export async function fetchMapFeatures(propertySlug: string): Promise<MapFeature[]> {
  const { data, error } = await supabase
    .from('map_features')
    .select('id, property_slug, name, feature_type, latitude, longitude, geometry, geometry_json')
    .eq('property_slug', propertySlug);
  if (error) throw error;
  return data ?? [];
}

/**
 * Upper clamp for capture-time filters. At least one camera has an unset clock
 * and stamps photos days into the future (a live 2026-09-02 row exists); +1 day
 * tolerates ordinary clock drift while keeping those rows from squatting at the
 * top of every newest-first list.
 */
export function captureCutoffIso(): string {
  return new Date(Date.now() + 86400_000).toISOString().slice(0, 19);
}

/** Total classified photos on a property — a HEAD request, no rows transferred. */
export async function countClassified(propertySlug: string): Promise<number> {
  const { count, error } = await supabase
    .from('detections')
    .select('id', { count: 'exact', head: true })
    .eq('property_slug', propertySlug)
    .not('stage1_processed_at', 'is', null);
  if (error) throw error;
  return count ?? 0;
}

/**
 * The species the photo gallery offers — the owner's call ("deer, bear and all,
 * no turkey"). "All" in the gallery means these, not every category: raccoons,
 * empty frames and turkey have no photo in Storage anyway, and a grid of
 * placeholder tiles is not a gallery.
 */
export const GALLERY_SPECIES = ['deer', 'bear'] as const;

export interface DetectionQuery {
  propertySlug: string;
  cameraCode?: string | null;
  /** null = every classified category, otherwise 'deer' | 'turkey' | 'bear' | ... */
  category?: string | null;
  /** Restrict to any of these categories. Ignored when `category` is set. */
  categories?: readonly string[];
  /** Only rows whose photo is actually in Storage — for the gallery and feeds. */
  withPhoto?: boolean;
  limit?: number;
  offset?: number;
}

export async function fetchDetections(q: DetectionQuery): Promise<Detection[]> {
  const limit = q.limit ?? 40;
  const offset = q.offset ?? 0;
  let query = supabase
    .from('detections')
    // One unbroken literal on purpose: supabase-js infers the row type from the
    // select string at compile time, and a concatenated expression widens to
    // `string`, which makes the result type collapse to a parse error.
    .select('id, property_slug, resolved_camera_code, stage1_category, stage1_confidence, stage2_sex, stage2_count, true_capture_datetime, capture_datetime, capture_time_source, banner_temp_f, storage_bucket, storage_path')
    .eq('property_slug', q.propertySlug)
    .not('stage1_processed_at', 'is', null)
    // Belt and braces. The pipeline deletes human rows outright, so this should
    // never match anything — but a photo of a person must not reach the app even
    // in the window between classification and the next purge step.
    .neq('stage1_category', 'human')
    // Clock-skew rows sort above everything real; see captureCutoffIso.
    .or(`true_capture_datetime.is.null,true_capture_datetime.lte.${captureCutoffIso()}`)
    // nullsFirst:false keeps rows whose banner was unreadable at the bottom
    // rather than at the top, where a null would otherwise sort first.
    .order('true_capture_datetime', { ascending: false, nullsFirst: false })
    .range(offset, offset + limit - 1);

  if (q.cameraCode) query = query.eq('resolved_camera_code', q.cameraCode);
  if (q.category) query = query.eq('stage1_category', q.category);
  else if (q.categories && q.categories.length > 0) query = query.in('stage1_category', [...q.categories]);
  if (q.withPhoto) query = query.not('storage_path', 'is', null);

  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}

// Signed URLs, remembered per object. Build 10 re-signed every photo on every
// visit, and because each signature is a new URL the image cache missed every
// time too — so the same thumbnails re-downloaded on each tab switch. A URL is
// reused until it is within ten minutes of expiring, and screens pass the
// storage path as the image cache key so even a re-signed URL hits the cache.
const SIGN_TTL_S = 6 * 3600;
const signed = new Map<string, { url: string; expires: number }>();

/**
 * A viewable URL for a detection's photo, or null when the bytes aren't in
 * Storage yet.
 *
 * Photos land in Storage from the pipeline: deer during Stage 2, and (from build
 * 11) bear via the archive step after Stage 1. Other categories are never
 * uploaded, so a classified row legitimately has no image; callers render the
 * classification on its own in that case rather than showing a broken tile.
 *
 * The bucket is private, so this must be a signed URL; a plain public URL
 * returns 400.
 */
export async function photoUrls(detections: Detection[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  const now = Date.now();
  // Group by bucket — createSignedUrls signs a batch of paths within one
  // bucket, and signing a page of photos in one request beats one round trip
  // per tile on a phone connection.
  const byBucket = new Map<string, Detection[]>();
  for (const d of detections) {
    if (!d.storage_path) continue;
    const bucket = d.storage_bucket ?? 'deer-photos';
    const hit = signed.get(`${bucket}/${d.storage_path}`);
    if (hit && hit.expires - now > 600_000) {
      out.set(d.id, hit.url);
      continue;
    }
    const list = byBucket.get(bucket);
    if (list) list.push(d);
    else byBucket.set(bucket, [d]);
  }

  await Promise.all([...byBucket].map(async ([bucket, rows]) => {
    const { data, error } = await supabase.storage
      .from(bucket)
      .createSignedUrls(rows.map((r) => r.storage_path as string), SIGN_TTL_S);
    if (error || !data) return;
    // createSignedUrls returns results positionally, and per-path errors come
    // back as a null signedUrl rather than throwing — skip those individually
    // instead of dropping the whole page.
    data.forEach((entry, i) => {
      if (!entry?.signedUrl) return;
      out.set(rows[i].id, entry.signedUrl);
      signed.set(`${bucket}/${rows[i].storage_path}`, { url: entry.signedUrl, expires: now + SIGN_TTL_S * 1000 });
    });
  }));
  return out;
}

/** Stable image-cache key for a detection's photo: its storage path, not its (rotating) signed URL. */
export function photoCacheKey(d: Detection): string | undefined {
  return d.storage_path ? `${d.storage_bucket ?? 'deer-photos'}/${d.storage_path}` : undefined;
}

// ---------- formatting ----------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Formats a Postgres `timestamp without time zone` for display.
 *
 * These values are the camera's own local clock and carry no offset, so they
 * are parsed by hand rather than through `new Date(...)` — passing the raw
 * string to Date makes the runtime apply the phone's timezone to a timestamp
 * that never had one, shifting every photo by the UTC offset.
 */
export function formatCaptureTime(ts: string | null): string {
  if (!ts) return 'Unknown time';
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(ts);
  if (!m) return ts;
  const [, y, mo, d, hh, mm] = m;
  const hour24 = parseInt(hh, 10);
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const ampm = hour24 < 12 ? 'AM' : 'PM';
  return `${MONTHS[parseInt(mo, 10) - 1]} ${parseInt(d, 10)}, ${y} · ${hour12}:${mm} ${ampm}`;
}

/** "Mar 2025 – Apr 2025", or a single month when the span sits inside one. */
export function formatSpan(from: string | null, to: string | null): string {
  const short = (ts: string) => {
    const m = /^(\d{4})-(\d{2})/.exec(ts);
    return m ? `${MONTHS[parseInt(m[2], 10) - 1]} ${m[1]}` : ts;
  };
  if (!from || !to) return 'no dated photos';
  const a = short(from);
  const b = short(to);
  return a === b ? a : `${a} – ${b}`;
}

/** The trustworthy timestamp when the banner was read, the email's otherwise. */
export function captureTimeOf(d: Detection): string | null {
  return d.true_capture_datetime ?? d.capture_datetime ?? null;
}

export function describeDetection(d: Detection): string {
  const cat = d.stage1_category ?? 'unclassified';
  if (cat !== 'deer') return cat.charAt(0).toUpperCase() + cat.slice(1);
  const parts: string[] = [];
  if (d.stage2_count && d.stage2_count > 1) parts.push(`${d.stage2_count} deer`);
  else parts.push('Deer');
  if (d.stage2_sex && d.stage2_sex !== 'unknown') parts.push(d.stage2_sex);
  return parts.join(' · ');
}
