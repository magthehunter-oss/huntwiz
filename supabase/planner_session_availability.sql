-- ============================================================
-- Hunt Wizard — per-day hunting sessions on a trip (Build 16).
--
-- One additive column. Each trip day can be hunted in the morning, the
-- evening, both, or not at all — e.g. arrive Thursday afternoon (evening
-- only), leave Sunday at noon (morning only).
--
--   session_availability = { "2026-10-22": "dusk", "2026-10-25": "dawn" }
--     value: 'both' | 'dawn' | 'dusk' | 'none'
--     a date that is not listed keeps the trip's default (its `sits` setting,
--     then the older no_hunt_days / morning_only_days), so every existing trip
--     behaves exactly as before ('{}' = nothing overridden).
--
-- The older no_hunt_days / morning_only_days columns stay (nothing is
-- removed): earlier app builds still read them, and the new app keeps them in
-- step where they can express the choice. RLS is unchanged — the existing
-- planner_trips_member policy (FOR ALL, property members only) covers the new
-- column.
--
-- Idempotent; run as one transaction.
-- ============================================================

alter table public.planner_trips
    add column if not exists session_availability jsonb not null default '{}'::jsonb;

-- Only an object of  "YYYY-MM-DD": 'both' | 'dawn' | 'dusk' | 'none'.
alter table public.planner_trips drop constraint if exists planner_trips_session_availability_valid;
alter table public.planner_trips add constraint planner_trips_session_availability_valid check (
    jsonb_typeof(session_availability) = 'object'
    and not jsonb_path_exists(
        session_availability,
        '$.keyvalue() ? (!(@.key like_regex "^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
                       || !(@.value == "both" || @.value == "dawn" || @.value == "dusk" || @.value == "none"))'
    )
);

comment on column public.planner_trips.session_availability is
    'Per-day sessions: {"YYYY-MM-DD": "both"|"dawn"|"dusk"|"none"}. Unlisted days follow sits / no_hunt_days / morning_only_days.';
