// The chat's entire view of the database.
//
// Every function here wraps a query that ALREADY EXISTS somewhere in this repo —
// lib/huntData.ts, supabase/app_views.sql, or Baseline/schema.sql. That is the
// whole design: this schema has at least six traps that a freshly-written query
// gets wrong silently (clock-skew rows stamped in the future, capture time being
// coalesce(true_capture_datetime, capture_datetime), human rows, camera_hours
// being revoked from `authenticated`, forecasts keeping every run, null wind
// meaning unknown). Those are already solved in the objects below, so wrapping
// them inherits the solutions instead of re-deriving them per question.
//
// THE CLIENT PASSED IN HERE IS BUILT FROM THE CALLER'S JWT. Every query runs
// under the caller's own RLS policies. There is no service-role client anywhere
// in this function, deliberately — see index.ts.

import type { SupabaseClient } from '@supabase/supabase-js';

export interface ToolContext {
  db: SupabaseClient;
  /** Pinned server-side from the request body after a membership check. The
   *  model never supplies this — it is not a parameter on any tool below, so a
   *  cross-property question is not expressible, let alone answerable. */
  propertySlug: string;
  propertyName: string;
  /** IANA zone from properties.timezone, e.g. 'America/New_York'. */
  timezone: string;
}

// ---------- time helpers ----------

/**
 * Format a timestamptz in the property's zone.
 *
 * ONLY for genuinely zoned columns — forecasts.target_hour, weather hours.
 * detections.true_capture_datetime is `timestamp without time zone` holding the
 * camera's own wall clock with no offset; running it through here would apply an
 * offset it never had and shift every photo. lib/huntData.ts:formatCaptureTime
 * hits the same trap and documents it at length.
 */
function localParts(iso: string, tz: string) {
  const d = new Date(iso);
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true,
  });
  const parts = Object.fromEntries(f.formatToParts(d).map((p) => [p.type, p.value]));
  const hour24 = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: false })
      .formatToParts(d).find((p) => p.type === 'hour')!.value,
  );
  // en-CA renders as YYYY-MM-DD, which is what the model passes in `date`.
  const isoDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
  return {
    label: `${parts.weekday} ${parts.month} ${parts.day}, ${parts.hour}:${parts.minute} ${parts.dayPeriod}`,
    date: isoDate,
    weekday: parts.weekday as string,
    hour24,
  };
}

/** Hunting parts of the day, in property-local hours. */
function inPart(hour24: number, part: string): boolean {
  if (part === 'morning') return hour24 >= 5 && hour24 <= 10;
  if (part === 'evening') return hour24 >= 15 && hour24 <= 20;
  if (part === 'midday') return hour24 > 10 && hour24 < 15;
  return true;
}

/** Clamp for capture-time filters — see lib/huntData.ts:captureCutoffIso. At
 *  least one camera has an unset clock and stamps photos days into the future. */
function captureCutoffIso(): string {
  return new Date(Date.now() + 86_400_000).toISOString().slice(0, 19);
}

function pct(x: number | null | undefined): string | null {
  return x == null ? null : `${Math.round(x * 100)}%`;
}

// ---------- 1. forecast ----------

/**
 * Per-stand sit probability for a window.
 *
 * RETURNS sit_p_any AND NEVER expected_events. That is a contract, not a
 * preference. Deer events are rare per camera-hour — 0 in 98.3% of ~323k hours,
 * never above 2 — so expected_events is a number like 0.14 whose honest 80%
 * interval is [0,0]. Summed across a whole dawn/dusk sit the same rates become
 * "about a 1-in-3 chance a deer walks past", which is actionable. The model
 * cannot present a deer count because it is never handed one.
 */
export async function getForecast(
  ctx: ToolContext,
  args: { date?: string | null; part_of_day?: string | null; stand?: string | null },
) {
  const part = args.part_of_day ?? 'all';

  // `forecasts` keeps every run — a re-forecast INSERTS rather than overwrites —
  // so the newest generated_at per (stand, hour) has to be picked out here.
  //
  // PAGINATED, AND THAT IS NOT OPTIONAL. PostgREST caps every response at 1000
  // rows no matter what `.limit()` says (measured: asking for 2000 returns
  // exactly 1000, content-range `0-999/*`). Remis Ranch already has 2160 future
  // rows across runs, so a single request ordered by target_hour could only
  // reach 2026-08-25 — under 3 days of a 7-day forecast — and silently returned
  // nothing for the rest. It gets worse over time, because the 15-minute
  // pipeline adds a run's worth of rows on every cycle and pushes the reachable
  // horizon earlier.
  //
  // NOTE FOR WHOEVER TOUCHES THE APP: lib/huntData.ts:fetchForecasts has this
  // exact bug, same .limit(2000), same ordering. The Movement tab is subject to
  // it too.
  const PAGE = 1000;
  const rows: any[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await ctx.db
      .from('forecasts')
      .select('stand_name, target_hour, generated_at, sit_p_any, wind_suitability, wind_dir_deg, wind_mph, rank_in_property')
      .eq('property_slug', ctx.propertySlug)
      .gte('target_hour', new Date().toISOString())
      .order('target_hour')
      .order('generated_at', { ascending: false })
      .range(offset, offset + PAGE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
    // Bound the loop: 10 pages is 10k rows, far past any plausible horizon, and
    // stops a pathological run count from turning one question into a crawl.
    if (offset / PAGE >= 9) break;
  }

  const newest = new Map<string, any>();
  for (const row of rows) {
    const key = `${row.stand_name}|${row.target_hour}`;
    const seen = newest.get(key);
    if (!seen || row.generated_at > seen.generated_at) newest.set(key, row);
  }

  // Best hour per stand inside the requested window — the same reduction the
  // Movement screen does for its "tonight" card.
  function select(useDate: string | null) {
    const byStand = new Map<string, any>();
    let n = 0;
    for (const row of newest.values()) {
      const lp = localParts(row.target_hour, ctx.timezone);
      if (useDate && lp.date !== useDate) continue;
      if (!inPart(lp.hour24, part)) continue;
      if (args.stand && !row.stand_name.toLowerCase().includes(args.stand.toLowerCase())) continue;
      n++;
      const cur = byStand.get(row.stand_name);
      if (!cur || (row.sit_p_any ?? 0) > (cur.sit_p_any ?? 0)) {
        byStand.set(row.stand_name, { ...row, _local: lp });
      }
    }
    return { byStand, n };
  }

  let { byStand: bestByStand, n: matched } = select(args.date ?? null);

  // AUTOMATIC SUBSTITUTION WHEN THE REQUESTED WINDOW IS EMPTY.
  //
  // Found in testing: asked "where should I sit Saturday morning" at 11:36pm on
  // Saturday, the model correctly requested that morning, got zero hours (it was
  // 17 hours past, and the forecast only covers target_hour >= now), and replied
  // that it could not help. A first fix added an `available_dates` hint to the
  // response — and the model ignored it and answered from hours_matched:0 anyway.
  //
  // So the tool substitutes rather than hinting. Handing back real stands from
  // the nearest matching window is something the model cannot overlook, where a
  // field it is supposed to read clearly can be. Same principle as never
  // returning expected_events: put it in the contract, not the instructions.
  // `substituted` below makes the swap impossible to report as if it were the
  // window that was asked for.
  let substituted: { requested: string; showing: string } | null = null;
  if (matched === 0 && args.date) {
    const retry = select(null);
    if (retry.n > 0) {
      const soonest = [...retry.byStand.values()]
        .sort((a, b) => a.target_hour.localeCompare(b.target_hour))[0];
      const showDate = soonest._local.date;
      const scoped = select(showDate);
      bestByStand = scoped.byStand;
      matched = scoped.n;
      substituted = { requested: args.date, showing: `${soonest._local.weekday} ${showDate}` };
    }
  }

  // Fetched BEFORE the mapping below, and that ordering is load-bearing: the
  // wind_note ternary closes over `facingOf`. When this block sat after the
  // mapping, the fallback branch referenced a const still in its temporal dead
  // zone -- a ReferenceError that would fire the first time a null
  // wind_suitability appeared, i.e. exactly when the defensive branch was
  // supposed to save us. Typechecking does not catch it inside a closure.
  //
  // schema.sql gates the forecasts table on stands.camera_code: a stand with no
  // camera has no evidence and gets NO ROW, deliberately. Naming those stands in
  // the response means the model is handed the honest answer rather than being
  // trusted to remember the rule.
  const { data: allStands } = await ctx.db
    .from('stands')
    .select('stand_name, camera_code, facing_deg')
    .eq('property_slug', ctx.propertySlug);
  const facingOf = new Map<string, number | null>(
    (allStands ?? []).map((s) => [s.stand_name, s.facing_deg]),
  );

  const stands = [...bestByStand.values()]
    .sort((a, b) => (b.sit_p_any ?? 0) - (a.sit_p_any ?? 0))
    .map((r) => ({
      stand: r.stand_name,
      when: r._local.label,
      sit_probability: pct(r.sit_p_any),
      rank_in_property: r.rank_in_property,
      // Null must render as "unknown", NEVER as 0 — zero means the wind is
      // actively bad, which is a different and much stronger claim. Handing the
      // model an explicit note rather than a bare null removes the ambiguity.
      //
      // TWO DIFFERENT CAUSES, and saying the wrong one is its own small lie.
      // Checked against live data 2026-08-22: every stand on both properties has
      // a facing_deg, and after the newest-per-(stand,hour) dedupe above there
      // are currently ZERO null rows — the 285 nulls in the raw table all sit in
      // superseded rows this function already drops. So neither branch fires
      // today. They stay because both causes are real and recur: a new stand is
      // added before anyone walks out with a compass, or a run reaches past the
      // forward-weather horizon.
      wind_note: r.wind_suitability != null
        ? `${pct(r.wind_suitability)} suitable`
        : facingOf.get(r.stand_name) == null
          ? 'unknown - this stand has no surveyed facing, so wind cannot be scored'
          : 'unknown - no wind forecast covered this hour when the prediction was made',
      wind_mph: r.wind_mph,
      wind_from_deg: r.wind_dir_deg,
    }));

  return {
    property: ctx.propertyName,
    window: {
      date: args.date ?? 'next 7 days',
      part_of_day: part,
      hours_matched: matched,
      ...(substituted ? {
        substituted: true,
        requested_date: substituted.requested,
        showing_instead: substituted.showing,
        why: 'The requested window has no forecast hours left - it is already past, or beyond the 7-day horizon. These stands are for the nearest window of the same part of day. SAY WHICH DATE YOU ARE GIVING.',
      } : {}),
      ...(matched === 0 ? {
        why_empty: 'No forecast hours fall in that window, and no later window of the same part of day exists either. The forecast covers roughly the next few days only.',
      } : {}),
    },
    stands,
    not_forecastable: (allStands ?? [])
      .filter((s) => !s.camera_code)
      .map((s) => ({
        stand: s.stand_name,
        reason: 'no trail camera is mapped to this stand, so there is no evidence to forecast from',
      })),
    note: 'sit_probability is the chance at least one deer passes during the whole sit, not a count of deer.',
  };
}

// ---------- 2. activity by hour ----------

/**
 * When animals move, from the classified archive. Reads app_activity_by_hour,
 * whose buck/doe columns were appended for this tool.
 *
 * hour_of_day there is derived from the camera's own naive local clock, so it is
 * ALREADY property-local — no conversion here, and none wanted.
 */
export async function getActivityByHour(
  ctx: ToolContext,
  args: { species?: string | null; sex?: string | null; camera?: string | null },
) {
  const species = args.species ?? 'deer';
  let q = ctx.db
    .from('app_activity_by_hour')
    .select('resolved_camera_code, hour_of_day, stage1_category, n, buck, doe')
    .eq('property_slug', ctx.propertySlug)
    .eq('stage1_category', species);
  if (args.camera) q = q.ilike('resolved_camera_code', `%${args.camera}%`);

  const { data, error } = await q;
  if (error) throw error;

  const col = args.sex === 'buck' ? 'buck' : args.sex === 'doe' ? 'doe' : 'n';
  const hours = new Array(24).fill(0);
  const cameras = new Set<string>();
  for (const r of data ?? []) {
    hours[(r as any).hour_of_day] += Number((r as any)[col] ?? 0);
    if ((r as any).resolved_camera_code) cameras.add((r as any).resolved_camera_code);
  }
  const total = hours.reduce((a, b) => a + b, 0);
  const peak = hours.map((n, h) => ({ h, n })).filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n).slice(0, 3);

  const label = (h: number) =>
    h === 0 ? '12am' : h < 12 ? `${h}am` : h === 12 ? '12pm' : `${h - 12}pm`;

  return {
    property: ctx.propertyName,
    species,
    sex: args.sex ?? 'any',
    cameras_included: args.camera ? [...cameras] : 'all cameras on the property',
    total_photos: total,
    by_hour: hours.map((n, h) => ({ hour: label(h), photos: n })).filter((x) => x.photos > 0),
    peak_hours: peak.map((p) => label(p.h)),
    // Stated so the model never reports buck+doe as if it summed to the total.
    note: args.sex
      ? 'Counts are photos whose sex was identified in Stage 2. Photos where sex could not be told are excluded, so this is lower than the all-deer count.'
      : 'Counts are photos, not individual animals — one deer can trip a camera repeatedly.',
  };
}

// ---------- 3. camera activity ----------

export async function getCameraActivity(
  ctx: ToolContext,
  args: { window?: string | null; camera?: string | null },
) {
  const { data, error } = await ctx.db
    .from('app_camera_summary')
    .select('*')
    .eq('property_slug', ctx.propertySlug)
    .order('total', { ascending: false });
  if (error) throw error;

  const rows = (data ?? [])
    .filter((c) => !args.camera ||
      c.resolved_camera_code.toLowerCase().includes(args.camera.toLowerCase()))
    .map((c) => ({
      camera: c.resolved_camera_code,
      deer_last_7_days: c.deer_7d,
      deer_last_30_days: c.deer_30d,
      bucks_last_7_days: c.buck_7d,
      all_photos_last_7_days: c.total_7d,
      deer_all_time: c.deer,
      // A naive timestamp from the camera's clock — shown as stored, not
      // converted. See localParts()'s warning.
      last_seen: c.last_seen,
      first_seen: c.first_seen,
    }));

  return {
    property: ctx.propertyName,
    window_requested: args.window ?? '7d',
    cameras: rows,
    note: rows.length === 0 && args.camera
      ? `No camera matching "${args.camera}" on this property. Use get_stands to list what exists.`
      : 'last_seen is the camera own-clock reading, not a converted timezone.',
  };
}

// ---------- 4. recent detections ----------

export async function getRecentDetections(
  ctx: ToolContext,
  args: { camera?: string | null; species?: string | null; since?: string | null; limit?: number | null },
) {
  const limit = Math.min(args.limit ?? 25, 50);
  let q = ctx.db
    .from('detections')
    .select('resolved_camera_code, stage1_category, stage2_sex, stage2_count, true_capture_datetime, capture_datetime, banner_temp_f')
    .eq('property_slug', ctx.propertySlug)
    .not('stage1_processed_at', 'is', null)
    // Belt and braces: the pipeline deletes human rows outright, but a photo of
    // a person must not reach the app even between classification and purge.
    .neq('stage1_category', 'human')
    .or(`true_capture_datetime.is.null,true_capture_datetime.lte.${captureCutoffIso()}`)
    .order('true_capture_datetime', { ascending: false, nullsFirst: false })
    .limit(limit);

  if (args.camera) q = q.ilike('resolved_camera_code', `%${args.camera}%`);
  if (args.species) q = q.eq('stage1_category', args.species);
  if (args.since) q = q.gte('true_capture_datetime', args.since);

  const { data, error } = await q;
  if (error) throw error;

  return {
    property: ctx.propertyName,
    filters: {
      camera: args.camera ?? 'any',
      species: args.species ?? 'any',
      since: args.since ?? 'no cutoff',
    },
    count: (data ?? []).length,
    detections: (data ?? []).map((d) => ({
      camera: d.resolved_camera_code,
      what: d.stage1_category,
      sex: d.stage2_sex,
      how_many_in_frame: d.stage2_count,
      when: d.true_capture_datetime ?? d.capture_datetime,
      temp_f: d.banner_temp_f,
    })),
    note: 'Times are the camera own clock. Classification runs oldest-first, so the newest CLASSIFIED photo can lag the newest STORED photo — check get_property_overview for how current the data is.',
  };
}

// ---------- 5. weather ----------

export async function getWeather(ctx: ToolContext, args: { date?: string | null }) {
  // The column is target_hour, matching forecasts.target_hour — NOT hour_utc,
  // which is what camera_hours uses. Verified against information_schema; an
  // earlier draft of this file had hour_utc here and would have thrown on every
  // weather question.
  const { data: fc, error } = await ctx.db
    .from('weather_forecast_latest')
    .select('property_slug, target_hour, temp_f, wind_mph, wind_dir_deg, precip_in, cloud_cover_pct, pressure_delta_3h')
    .eq('property_slug', ctx.propertySlug)
    .gte('target_hour', new Date().toISOString())
    .order('target_hour')
    .limit(400);
  if (error) throw error;

  const rows = (fc ?? [])
    .map((w: any) => ({ ...w, _local: localParts(w.target_hour, ctx.timezone) }))
    .filter((w: any) => !args.date || w._local.date === args.date);

  // One row per local day is enough to answer "what is the wind doing Saturday";
  // 168 hourly rows would crowd the context for no gain.
  const byDay = new Map<string, any[]>();
  for (const r of rows) {
    const list = byDay.get(r._local.date) ?? [];
    list.push(r);
    byDay.set(r._local.date, list);
  }

  const dirName = (deg: number | null) => {
    if (deg == null) return null;
    const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    return names[Math.round(deg / 45) % 8];
  };

  return {
    property: ctx.propertyName,
    days: [...byDay.entries()].map(([date, list]) => {
      const temps = list.map((r) => r.temp_f).filter((t) => t != null);
      const mid = list[Math.floor(list.length / 2)];
      return {
        date,
        weekday: list[0]._local.weekday,
        low_f: temps.length ? Math.round(Math.min(...temps)) : null,
        high_f: temps.length ? Math.round(Math.max(...temps)) : null,
        wind_from: dirName(mid?.wind_dir_deg ?? null),
        wind_from_deg: mid?.wind_dir_deg ?? null,
        wind_mph: mid?.wind_mph == null ? null : Math.round(mid.wind_mph),
      };
    }),
    note: 'wind_from is the direction the wind blows FROM (Open-Meteo convention), which is what stand facing is scored against.',
  };
}

// ---------- 6. stands ----------

export async function getStands(ctx: ToolContext) {
  const { data, error } = await ctx.db
    .from('stands')
    .select('stand_name, camera_code, stand_type, facing_deg, elevation')
    .eq('property_slug', ctx.propertySlug)
    .order('stand_name');
  if (error) throw error;

  return {
    property: ctx.propertyName,
    stands: (data ?? []).map((s) => ({
      stand: s.stand_name,
      type: s.stand_type,
      camera: s.camera_code,
      forecastable: !!s.camera_code,
      facing_deg: s.facing_deg,
      wind_scoreable: s.facing_deg != null,
      elevation_ft: s.elevation,
    })),
    note: 'A stand with no camera gets no forecast at all — that is by design, not missing data. A stand with no facing_deg cannot have its wind scored.',
  };
}

// ---------- 7. property overview ----------

export async function getPropertyOverview(ctx: ToolContext) {
  const [species, herd, health] = await Promise.all([
    ctx.db.from('app_species_summary').select('*').eq('property_slug', ctx.propertySlug),
    ctx.db.from('herd_estimate').select('*').eq('property_slug', ctx.propertySlug).maybeSingle(),
    ctx.db.from('pipeline_health').select('*')
      .order('last_cycle_at', { ascending: false }).limit(1).maybeSingle(),
  ]);

  return {
    property: ctx.propertyName,
    species: (species.data ?? []).map((s: any) => ({
      what: s.stage1_category,
      photos_all_time: s.n,
      photos_last_7_days: s.n_7d,
      photos_previous_7_days: s.n_prior_7d,
      bucks_last_30_days: s.buck_30d,
      does_last_30_days: s.doe_30d,
      last_seen: s.last_seen,
    })),
    herd_estimate: herd.data ? {
      minimum_known_alive: herd.data.floor_n,
      estimated_range_low: herd.data.rem_low,
      estimated_range_high: herd.data.rem_high,
      window_days: herd.data.window_days,
      caveat: (herd.data.inputs as any)?.caveats,
    } : null,
    // These two are DIFFERENT FACTS and the difference is the point: a cycle
    // once reported "11 steps ok, 0 failed" over ten-hour-old data. Always
    // report freshness from newest_classified_photo, never from last_pipeline_cycle.
    data_freshness: health.data ? {
      last_pipeline_cycle: health.data.last_cycle_at,
      newest_classified_photo: health.data.newest_capture_at,
      steps_failed_last_cycle: health.data.steps_failed,
    } : null,
    note: 'Photo counts are photos, not animals. Herd estimates use literature values for whitetail movement, not measured ones.',
  };
}

// ---------- 8. forecast skill ----------

export async function getForecastSkill(ctx: ToolContext) {
  const { data, error } = await ctx.db
    .from('app_forecast_skill')
    .select('*')
    .eq('property_slug', ctx.propertySlug)
    .order('model_version', { ascending: false });
  if (error) throw error;

  return {
    property: ctx.propertyName,
    scored_versions: (data ?? []).map((s) => ({
      model_version: s.model_version,
      hours_scored: s.n_scored,
      mean_absolute_error: s.mae,
      interval_coverage: pct(s.pi_coverage),
      interval_coverage_claimed: pct(s.pi_level_nominal),
      actual_deer_events: s.actual_total,
      predicted_deer_events: s.expected_total,
      scored_from: s.first_hour,
      scored_to: s.last_hour,
    })),
    note: 'Coverage far above the claimed level means the intervals are wider than advertised — expected at this base rate. Far below means the model is overconfident.',
  };
}

// ---------- dispatch ----------

export const TOOL_IMPLS: Record<string, (ctx: ToolContext, args: any) => Promise<unknown>> = {
  get_forecast: getForecast,
  get_activity_by_hour: getActivityByHour,
  get_camera_activity: getCameraActivity,
  get_recent_detections: getRecentDetections,
  get_weather: getWeather,
  get_stands: (ctx) => getStands(ctx),
  get_property_overview: (ctx) => getPropertyOverview(ctx),
  get_forecast_skill: (ctx) => getForecastSkill(ctx),
};
