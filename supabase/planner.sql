-- ============================================================
-- Hunt Wizard — Hunting Planner (build 13). App-owned, additive, idempotent.
--
-- Four tables and one read function. Any signed-in user can read and write
-- them (owner decision 2026-10-17: everyone sees everything, see
-- open_access.sql); signed-out callers (`anon`) get nothing.
-- The planner's logic lives in the app (lib/planner.ts); the database only
-- stores what people enter and serves the camera evidence.
--
-- Design: PLANNER_ENGINE_DESIGN.md v3.
-- ============================================================


-- ---------- 1. Stand settings people enter (shared by the family) ----------
-- Current state of a stand, not per trip: whether it is usable, how you walk
-- in, your rating. facing_lanes holds the directions a multi-lane stand watches
-- (Dario's W + E); single-facing stands leave it null and use stands.facing_deg.
create table if not exists public.planner_stand_settings (
    stand_name        text primary key references public.stands(stand_name) on update cascade on delete cascade,
    property_slug     text not null references public.properties(slug),
    available         boolean not null default true,
    condition         text check (condition in ('ok', 'needs_work', 'unsafe')),
    visibility        text check (visibility in ('open', 'limited', 'blocked')),
    -- Compass direction the hunter comes FROM on the walk in (0 = from the north).
    walk_in_from_deg  real check (walk_in_from_deg >= 0 and walk_in_from_deg < 360),
    owner_rating      smallint check (owner_rating between 1 and 10),
    facing_lanes      real[],
    updated_by        uuid default auth.uid(),
    updated_at        timestamptz not null default now()
);


-- ---------- 2. Trips ----------
create table if not exists public.planner_trips (
    id                        uuid primary key default gen_random_uuid(),
    property_slug             text not null references public.properties(slug),
    name                      text not null default 'Hunt' check (char_length(name) <= 60),
    start_date                date not null,
    end_date                  date not null,
    sits                      text not null default 'both' check (sits in ('both', 'dawn', 'dusk')),
    legal_before_sunrise_min  smallint not null default 30 check (legal_before_sunrise_min between 0 and 90),
    legal_after_sunset_min    smallint not null default 30 check (legal_after_sunset_min between 0 and 90),
    no_hunt_days              date[] not null default '{}',
    morning_only_days         date[] not null default '{}',
    -- Stands left out of THIS trip (the global "available" flag still applies).
    excluded_stands           text[] not null default '{}',
    -- Manual locks: [{"sit_id": "2026-10-22|dawn", "hunter_id": "...", "stand_name": "..."}].
    -- A recalculation never moves a locked hunter.
    locks                     jsonb not null default '[]'::jsonb,
    -- The plan the family ACCEPTED. A recalculation is only a preview until it
    -- is accepted; sits already hunted are copied from here unchanged.
    accepted_plan             jsonb,
    accepted_at               timestamptz,
    accepted_by               uuid,
    created_by                uuid not null default auth.uid(),
    created_at                timestamptz not null default now(),
    check (end_date >= start_date and end_date - start_date <= 30)
);
create index if not exists idx_planner_trips_property on public.planner_trips(property_slug, start_date);


-- ---------- 3. Hunters on a trip (names and weapons optional) ----------
create table if not exists public.planner_trip_hunters (
    id        uuid primary key default gen_random_uuid(),
    trip_id   uuid not null references public.planner_trips(id) on delete cascade,
    position  smallint not null check (position between 1 and 6),
    name      text check (char_length(name) <= 40),
    weapon    text check (char_length(weapon) <= 30),
    -- 'group' follows the group (doe first, then buck); the others are personal.
    goal      text not null default 'group' check (goal in ('group', 'doe', 'buck', 'either')),
    unique (trip_id, position)
);


-- ---------- 4. What happened on a trip ----------
-- A logged doe harvest switches the group to buck mode for every later sit.
create table if not exists public.planner_trip_events (
    id           bigint generated always as identity primary key,
    trip_id      uuid not null references public.planner_trips(id) on delete cascade,
    hunter_id    uuid references public.planner_trip_hunters(id) on delete set null,
    kind         text not null check (kind in ('harvest_doe', 'harvest_buck', 'saw_deer', 'sat', 'blew_out', 'stand_unavailable')),
    stand_name   text,
    occurred_at  timestamptz not null default now(),
    note         text check (char_length(note) <= 500),
    created_by   uuid not null default auth.uid(),
    created_at   timestamptz not null default now()
);
create index if not exists idx_planner_trip_events_trip on public.planner_trip_events(trip_id, occurred_at);


-- ============================================================
-- ROW LEVEL SECURITY — any signed-in user; RLS stays ON so `anon` has no way in.
-- ============================================================
alter table public.planner_stand_settings enable row level security;
alter table public.planner_trips          enable row level security;
alter table public.planner_trip_hunters   enable row level security;
alter table public.planner_trip_events    enable row level security;

drop policy if exists planner_stand_settings_member on public.planner_stand_settings;
drop policy if exists planner_stand_settings_signed_in on public.planner_stand_settings;
create policy planner_stand_settings_signed_in on public.planner_stand_settings
    for all to authenticated
    using (true)
    -- still keep the row honest: the stand must belong to the property named
    with check (exists (select 1 from public.stands s
                         where s.stand_name = planner_stand_settings.stand_name
                           and s.property_slug = planner_stand_settings.property_slug));

drop policy if exists planner_trips_member on public.planner_trips;
drop policy if exists planner_trips_signed_in on public.planner_trips;
create policy planner_trips_signed_in on public.planner_trips
    for all to authenticated using (true) with check (true);

drop policy if exists planner_trip_hunters_member on public.planner_trip_hunters;
drop policy if exists planner_trip_hunters_signed_in on public.planner_trip_hunters;
create policy planner_trip_hunters_signed_in on public.planner_trip_hunters
    for all to authenticated using (true) with check (true);

drop policy if exists planner_trip_events_member on public.planner_trip_events;
drop policy if exists planner_trip_events_signed_in on public.planner_trip_events;
create policy planner_trip_events_signed_in on public.planner_trip_events
    for all to authenticated using (true) with check (true);

-- Nothing here is for signed-out callers.
revoke all on public.planner_stand_settings, public.planner_trips,
              public.planner_trip_hunters, public.planner_trip_events from anon;
grant select, insert, update, delete on public.planner_stand_settings, public.planner_trips,
              public.planner_trip_hunters, public.planner_trip_events to authenticated;


-- ============================================================
-- Camera evidence for the planner — per stand and daypart.
--
-- SECURITY INVOKER (the default, stated anyway): it reads detections, stands
-- and weather_hourly under the caller's own access rules.
--
-- The rules from the design review, in SQL:
--   * VISITS, NOT PHOTOS: activity comes from detection_events (photo bursts
--     collapsed into visits).
--   * OBSERVATION TIME: a sit counts only if the camera was up -- it sent any
--     photo (empty frames included) within 3 days either side. Sits with the
--     camera down are left out of numerator AND denominator, never scored as 0.
--   * The result is "share of sits (camera up) with at least one deer / doe /
--     buck visit" -- the same shape as the Hunt Rating's question.
-- Sit windows follow legal light: dawn = sunrise - p_before .. sunrise + 3 h,
-- dusk = sunset - 3 h .. sunset + p_after. Sun times come from weather_hourly.
-- "Same season" = within 21 days of p_center's day of year in earlier seasons;
-- "recent" = the 14 days before today.
-- ============================================================
create or replace function public.planner_stand_evidence(
    p_property  text,
    p_center    date,
    p_before    integer default 30,
    p_after     integer default 30
)
returns table (
    stand_name         text,
    camera_code        text,
    camera_last_photo  timestamp,
    daypart            text,
    season_sits        integer,
    season_deer        integer,
    season_doe         integer,
    season_buck        integer,
    recent_sits        integer,
    recent_deer        integer,
    recent_doe         integer,
    recent_buck        integer
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
with prop as (
    select timezone as tz from public.properties where slug = p_property
),
cams as (
    select s.stand_name, s.camera_code
    from public.stands s
    where s.property_slug = p_property and s.camera_code is not null
),
-- Sunrise and sunset whose OWN local date is d. Hour rows late in the evening
-- can carry the next day's values, so "min/max over the day's rows" put dusk
-- windows a day late -- the filters are the fix, not decoration.
sun as (
    select x.d, min(x.sunrise_utc) filter (where (x.sunrise_utc at time zone (select tz from prop))::date = x.d) as sunrise,
                min(x.sunset_utc)  filter (where (x.sunset_utc  at time zone (select tz from prop))::date = x.d) as sunset
    from (
        select (w.observed_hour at time zone (select tz from prop))::date as d, w.sunrise_utc, w.sunset_utc
        from public.weather_hourly w
        where w.property_slug = p_property
          and w.sunrise_utc is not null and w.sunset_utc is not null
    ) x
    group by x.d
),
days as (
    select d, sunrise, sunset, 'season'::text as kind
    from sun
    where d < p_center - 180
      and abs(extract(doy from d) - extract(doy from p_center)) <= 21
      and sunrise is not null and sunset is not null
    union all
    select d, sunrise, sunset, 'recent'
    from sun
    where d between current_date - 14 and current_date - 1
      and sunrise is not null and sunset is not null
),
sits as (
    select c.stand_name, c.camera_code, dy.kind, dy.d, dp.daypart,
           case dp.daypart when 'dawn' then dy.sunrise - make_interval(mins => p_before)
                           else dy.sunset - interval '3 hours' end as win_start,
           case dp.daypart when 'dawn' then dy.sunrise + interval '3 hours'
                           else dy.sunset + make_interval(mins => p_after) end as win_end
    from cams c
    cross join days dy
    cross join (values ('dawn'), ('dusk')) as dp(daypart)
),
-- Days each camera counts as up: every day within 3 of a day it sent a photo.
-- Expanded up front so the sit join below is an equality (hash) join.
up_days as (
    select pd.camera_code, pd.pd + g as d
    from (
        select d.resolved_camera_code as camera_code, d.true_capture_datetime::date as pd
        from public.detections d
        where d.property_slug = p_property
          and d.resolved_camera_code is not null
          and d.true_capture_datetime is not null
        group by 1, 2
    ) pd
    cross join generate_series(-3, 3) as g
    group by 1, 2
),
exposed as (
    select s.*
    from sits s
    join up_days u on u.camera_code = s.camera_code and u.d = s.d
),
-- Deer visits for THIS property only. Same rule as public.detection_events (a
-- new visit when > 30 min since that camera's previous deer photo), computed
-- here because the shared view runs its window over every property's photos
-- before any filter can apply (measured: the difference between ~7 s and ~1 s).
-- If detection_events' rule changes, change this one with it.
deer as (
    select d.resolved_camera_code as camera_code, d.true_capture_datetime as ts, d.stage2_sex as sex,
           d.true_capture_datetime - lag(d.true_capture_datetime) over (
               partition by d.resolved_camera_code order by d.true_capture_datetime) as gap
    from public.detections d
    where d.property_slug = p_property
      and d.stage1_category = 'deer'
      and d.stage1_processed_at is not null
      and d.resolved_camera_code is not null
      and d.true_capture_datetime is not null
),
deer_grouped as (
    select *, sum(case when gap is null or gap > interval '30 minutes' then 1 else 0 end)
                  over (partition by camera_code order by ts rows between unbounded preceding and current row) as grp
    from deer
),
visits as (
    select camera_code,
           min(ts)::date                                  as d,
           min(ts) at time zone (select tz from prop)     as t,
           bool_or(sex = 'doe')                           as doe,
           bool_or(sex = 'buck')                          as buck
    from deer_grouped
    group by camera_code, grp
),
-- A dawn or dusk window never crosses local midnight, so joining on the
-- visit's local date is exact and keeps this a hash join.
hits as (
    select x.stand_name, x.kind, x.daypart, x.d,
           bool_or(v.doe)  as any_doe,
           bool_or(v.buck) as any_buck
    from exposed x
    join visits v on v.camera_code = x.camera_code and v.d = x.d
                 and v.t >= x.win_start and v.t < x.win_end
    group by 1, 2, 3, 4
),
scored as (
    select x.stand_name, x.camera_code, x.kind, x.daypart,
           h.stand_name is not null    as any_deer,
           coalesce(h.any_doe, false)  as any_doe,
           coalesce(h.any_buck, false) as any_buck
    from exposed x
    left join hits h on h.stand_name = x.stand_name and h.kind = x.kind
                    and h.daypart = x.daypart and h.d = x.d
),
last_photo as (
    select d.resolved_camera_code as camera_code, max(d.true_capture_datetime) as last_photo
    from public.detections d
    where d.property_slug = p_property and d.resolved_camera_code is not null
    group by 1
)
select c.stand_name, c.camera_code, lp.last_photo, dp.daypart,
       count(*) filter (where s.kind = 'season')::int,
       count(*) filter (where s.kind = 'season' and s.any_deer)::int,
       count(*) filter (where s.kind = 'season' and s.any_doe)::int,
       count(*) filter (where s.kind = 'season' and s.any_buck)::int,
       count(*) filter (where s.kind = 'recent')::int,
       count(*) filter (where s.kind = 'recent' and s.any_deer)::int,
       count(*) filter (where s.kind = 'recent' and s.any_doe)::int,
       count(*) filter (where s.kind = 'recent' and s.any_buck)::int
from cams c
cross join (values ('dawn'), ('dusk')) as dp(daypart)
left join last_photo lp on lp.camera_code = c.camera_code
left join scored s on s.stand_name = c.stand_name and s.daypart = dp.daypart
group by c.stand_name, c.camera_code, lp.last_photo, dp.daypart
order by c.stand_name, dp.daypart;
$$;

revoke all on function public.planner_stand_evidence(text, date, integer, integer) from public, anon;
grant execute on function public.planner_stand_evidence(text, date, integer, integer) to authenticated;


-- ---------- 5. Seed: the facing lanes Manny gave on 2026-10-17 ----------
-- Only the multi-lane stands need a row; everything else uses stands.facing_deg.
insert into public.planner_stand_settings (stand_name, property_slug, facing_lanes)
select v.stand_name, 'Roxobel', v.lanes
from (values
    ('Dario’s',        array[270, 90]::real[]),
    ('Smokehouse',     array[45, 270]::real[]),
    ('2nd Box Stand',  array[90, 270, 0]::real[]),
    ('Corridor',       array[0, 180]::real[]),
    ('Norfleets',      array[0, 45, 180]::real[]),
    ('Roxobel Funnel', array[270, 45]::real[]),
    ('Josh Box',       array[270, 90]::real[])
) as v(stand_name, lanes)
where exists (select 1 from public.stands s where s.stand_name = v.stand_name and s.property_slug = 'Roxobel')
on conflict (stand_name) do update set facing_lanes = excluded.facing_lanes
where planner_stand_settings.facing_lanes is null;
