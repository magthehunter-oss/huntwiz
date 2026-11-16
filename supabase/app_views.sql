-- ============================================================
-- Hunt Wizard app — read-only aggregate views for the phone app.
-- Additive and idempotent; touches nothing Track A/B owns.
--
-- Why these exist: the app's analytics screens need GROUP BY over ~59k
-- detections, PostgREST has no GROUP BY, and shipping 59k rows to a phone to
-- count them there is absurd. Each view collapses the corpus to a few hundred
-- rows at most.
--
-- Every view is security_invoker, same as schema.sql's own views (see its
-- "VIEWS DO NOT ENFORCE THE CALLER'S RLS" note) — so the detections RLS
-- policy applies to whoever queries, and a user only ever sees aggregates of
-- properties they are a member of.
--
-- All of them exclude clock-skew rows (true_capture_datetime in the future —
-- e.g. the camera whose unset clock produced a 2026-09-02 row) and fall back
-- to the email timestamp when the banner was unreadable.
-- ============================================================

-- hour-of-day x category, per property and camera. ~44 cameras x 24h x a few
-- categories ≈ small. Powers the movement-by-hour histogram and per-camera
-- peak hours.
create or replace view public.app_activity_by_hour as
select
    property_slug,
    resolved_camera_code,
    extract(hour from coalesce(true_capture_datetime, capture_datetime))::int as hour_of_day,
    stage1_category,
    count(*) as n,
    -- Sex split, appended for the build-10 chat. "When do bucks move at
    -- Tombstone" is one of the questions the chat exists to answer, and it was
    -- answerable from NO existing view: this one had the hour but not the sex,
    -- app_camera_summary had the sex but not the hour. Two columns close that.
    --
    -- APPEND ONLY, per this file's rule above: `create or replace view` accepts
    -- new columns only at the END of the list, so these go after n and any
    -- future ones go after these.
    --
    -- stage2_sex is null until Stage 2 runs and is 'unknown' when the model
    -- could not tell, so buck + doe is deliberately LESS than n. A caller must
    -- not present buck as a share of n without saying what the remainder is.
    count(*) filter (where stage2_sex = 'buck') as buck,
    count(*) filter (where stage2_sex = 'doe')  as doe
from public.detections
where stage1_processed_at is not null
  -- People are deleted by the pipeline on identification; this keeps any
  -- row still awaiting that purge out of every count the app shows.
  and stage1_category is distinct from 'human'
  and stage1_category is not null
  and coalesce(true_capture_datetime, capture_datetime) <= now() + interval '1 day'
group by 1, 2, 3, 4;

-- one row per camera: totals, sex split, recency. Powers the camera
-- leaderboard, map heat weights, and "last seen" chips.
--
-- The _7d/_30d columns exist because of the owner's build-6 feedback, whose
-- root complaint was that every number in the app was all-time and a hunter
-- acts on what happened THIS week. They live here rather than in a separate
-- view so the leaderboard's window toggle is a column choice, not a second
-- query. APPEND ONLY: `create or replace view` allows new columns only at the
-- END of the list -- renaming or reordering the existing ones forces a
-- drop/recreate -- so any future window columns go after these.
create or replace view public.app_camera_summary as
select
    property_slug,
    resolved_camera_code,
    count(*)                                                    as total,
    count(*) filter (where stage1_category = 'deer')            as deer,
    count(*) filter (where stage2_sex = 'buck')                 as buck,
    count(*) filter (where stage2_sex = 'doe')                  as doe,
    count(*) filter (where stage1_category = 'turkey')          as turkey,
    count(*) filter (where stage1_category = 'bear')            as bear,
    min(coalesce(true_capture_datetime, capture_datetime))      as first_seen,
    max(coalesce(true_capture_datetime, capture_datetime))      as last_seen,
    count(*) filter (where coalesce(true_capture_datetime, capture_datetime) >= now() - interval '7 days')  as total_7d,
    count(*) filter (where coalesce(true_capture_datetime, capture_datetime) >= now() - interval '30 days') as total_30d,
    count(*) filter (where stage1_category = 'deer'
                       and coalesce(true_capture_datetime, capture_datetime) >= now() - interval '7 days')  as deer_7d,
    count(*) filter (where stage1_category = 'deer'
                       and coalesce(true_capture_datetime, capture_datetime) >= now() - interval '30 days') as deer_30d,
    count(*) filter (where stage2_sex = 'buck'
                       and coalesce(true_capture_datetime, capture_datetime) >= now() - interval '7 days')  as buck_7d,
    count(*) filter (where stage2_sex = 'doe'
                       and coalesce(true_capture_datetime, capture_datetime) >= now() - interval '7 days')  as doe_7d
from public.detections
where stage1_processed_at is not null
  -- People are deleted by the pipeline on identification; this keeps any
  -- row still awaiting that purge out of every count the app shows.
  and stage1_category is distinct from 'human'
  and resolved_camera_code is not null
  and coalesce(true_capture_datetime, capture_datetime) <= now() + interval '1 day'
group by 1, 2;

-- month x category, per property. Powers the seasonal trend chart.
create or replace view public.app_monthly_summary as
select
    property_slug,
    date_trunc('month', coalesce(true_capture_datetime, capture_datetime))::date as month,
    stage1_category,
    count(*)                                        as n,
    count(*) filter (where stage2_sex = 'buck')     as buck,
    count(*) filter (where stage2_sex = 'doe')      as doe
from public.detections
where stage1_processed_at is not null
  -- People are deleted by the pipeline on identification; this keeps any
  -- row still awaiting that purge out of every count the app shows.
  and stage1_category is distinct from 'human'
  and stage1_category is not null
  and coalesce(true_capture_datetime, capture_datetime) <= now() + interval '1 day'
group by 1, 2, 3;

-- one row per property x category: the headline numbers.
-- Windowed columns appended for the same reason as app_camera_summary's, and
-- under the same append-only rule. n_prior_7d is days 8-14, so the Home tile
-- can say "up/down vs last week" from two columns of one row.
create or replace view public.app_species_summary as
select
    property_slug,
    stage1_category,
    count(*)                                        as n,
    count(*) filter (where stage2_sex = 'buck')     as buck,
    count(*) filter (where stage2_sex = 'doe')      as doe,
    count(*) filter (where stage2_sex = 'unknown')  as sex_unknown,
    max(coalesce(true_capture_datetime, capture_datetime)) as last_seen,
    count(*) filter (where coalesce(true_capture_datetime, capture_datetime) >= now() - interval '7 days')  as n_7d,
    count(*) filter (where coalesce(true_capture_datetime, capture_datetime) >= now() - interval '14 days'
                       and coalesce(true_capture_datetime, capture_datetime) <  now() - interval '7 days')  as n_prior_7d,
    count(*) filter (where coalesce(true_capture_datetime, capture_datetime) >= now() - interval '30 days') as n_30d,
    count(*) filter (where stage2_sex = 'buck'
                       and coalesce(true_capture_datetime, capture_datetime) >= now() - interval '7 days')  as buck_7d,
    count(*) filter (where stage2_sex = 'doe'
                       and coalesce(true_capture_datetime, capture_datetime) >= now() - interval '7 days')  as doe_7d,
    count(*) filter (where stage2_sex = 'buck'
                       and coalesce(true_capture_datetime, capture_datetime) >= now() - interval '30 days') as buck_30d,
    count(*) filter (where stage2_sex = 'doe'
                       and coalesce(true_capture_datetime, capture_datetime) >= now() - interval '30 days') as doe_30d
from public.detections
where stage1_processed_at is not null
  -- People are deleted by the pipeline on identification; this keeps any
  -- row still awaiting that purge out of every count the app shows.
  and stage1_category is distinct from 'human'
  and stage1_category is not null
  and coalesce(true_capture_datetime, capture_datetime) <= now() + interval '1 day'
group by 1, 2;

-- Same treatment schema.sql gives its own views: without security_invoker a
-- view runs as its owner and silently bypasses the underlying RLS.
alter view public.app_activity_by_hour  set (security_invoker = true);
alter view public.app_camera_summary    set (security_invoker = true);
alter view public.app_monthly_summary   set (security_invoker = true);
alter view public.app_species_summary   set (security_invoker = true);

grant select on public.app_activity_by_hour,
                public.app_camera_summary,
                public.app_monthly_summary,
                public.app_species_summary
to authenticated;


-- ---------- the current forecast, one row per stand-hour (build 11) ----------
-- `forecasts` keeps several runs per (stand, target_hour) on purpose — the
-- pipeline's lead-time thinning retains up to four so accuracy can be scored by
-- horizon. The app only ever wants the newest, and deduplicating client-side
-- meant paging through ~2,200 rows (three sequential PostgREST requests, each
-- capped at 1,000) to keep ~1,300. This view does the pick server-side.
--
-- property_slug is in the DISTINCT ON list even though stand names are unique
-- per property: Postgres only pushes an outer WHERE into a DISTINCT ON subquery
-- when the qual references DISTINCT ON columns, and the app always filters by
-- property. Without it the view would dedupe every property before filtering.
--
-- Starts three hours back rather than at now() so a sit already in progress is
-- still returned whole, with its start time intact.
--
-- sit_id is lifted out of `inputs` (run_forecast.sit_ids): '<local date>|dawn',
-- '<local date>|dusk', or a bare hour for hours outside both sit windows. It is
-- what lets the app group hours into the sits sit_p_any was computed over,
-- instead of re-deriving sunrise windows on the phone.
create or replace view public.app_forecast_latest as
select distinct on (property_slug, stand_name, target_hour)
    property_slug,
    stand_name,
    target_hour,
    generated_at,
    model_version,
    expected_events,
    p_buck,
    p_doe,
    sit_p_any,
    wind_suitability,
    wind_dir_deg,
    wind_mph,
    rank_in_property,
    inputs ->> 'sit_id' as sit_id
from public.forecasts
where target_hour >= now() - interval '3 hours'
order by property_slug, stand_name, target_hour, generated_at desc;

alter view public.app_forecast_latest set (security_invoker = true);
grant select on public.app_forecast_latest to authenticated;


-- ============================================================
-- NOTE: app_forecast_accuracy / app_forecast_skill USED to live here and have
-- MOVED to Baseline/schema.sql (its "FORECAST ACCURACY, APP-READABLE" section).
--
-- Not a stylistic move. They are built on public.detection_events, and
-- schema.sql drops that view with CASCADE on every apply before recreating it
-- -- so any dependent object defined outside that file is silently deleted the
-- next time run_schema.py runs. That is exactly what happened once; the file
-- even warns about it at the drop statement. Anything built on
-- detection_events belongs in schema.sql, rebuilt inside the same transaction.
--
-- The views below are safe here because they read `detections` directly, which
-- is a table and is never dropped.
-- ============================================================




-- Why a property has (or lacks) a movement forecast, as a fact the app can
-- state instead of guess from an empty forecast array (UI audit item D1).
-- One row per property the caller is a member of.
--
--   available          a forecast row exists for an hour >= now()
--   stale              forecasts exist but all are in the past, stands linked
--   no_linked_cameras  no stand has a camera_code -> nothing is forecastable
--   no_photos          stands are linked, but no classified photo resolves
--                      to any linked camera yet
--   unavailable        none of the above explains it (e.g. the model could not
--                      be fitted) -- the app shows no reason rather than invent one
--
-- forecast_until is max(target_hour), read off idx_forecasts_property_hour
-- backward (index-only). max(generated_at) took ~2 s per property; this ~2 ms.
-- Reads tables only (no detection_events), so it is safe in this file.
create or replace view public.app_property_readiness as
select
    p.slug as property_slug,
    st.n_stands,
    st.n_linked_stands,
    ph.has_linked_photos,
    fc.forecast_until,
    case
        when fc.forecast_until >= now() then 'available'
        when fc.forecast_until is not null and st.n_linked_stands > 0 then 'stale'
        when st.n_linked_stands = 0 then 'no_linked_cameras'
        when not ph.has_linked_photos then 'no_photos'
        else 'unavailable'
    end as status
from public.properties p
cross join lateral (
    select count(*)::int as n_stands, count(s.camera_code)::int as n_linked_stands
    from public.stands s
    where s.property_slug = p.slug
) st
cross join lateral (
    select exists (
        select 1
        from public.detections d
        join public.stands s
          on s.property_slug = d.property_slug and s.camera_code = d.resolved_camera_code
        where d.property_slug = p.slug and d.stage1_processed_at is not null
    ) as has_linked_photos
) ph
cross join lateral (
    select max(f.target_hour) as forecast_until
    from public.forecasts f
    where f.property_slug = p.slug
) fc;

alter view public.app_property_readiness set (security_invoker = true);
grant select on public.app_property_readiness to authenticated;
