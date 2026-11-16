-- ============================================================
-- Hunt Wizard — what really happened on a trip, and the trip recap (Build 17).
--
-- Additive and idempotent; run as one transaction. Nothing existing changes
-- meaning: every new column is nullable or defaulted, and the existing
-- planner_trips_member policy already covers the new planner_trips columns.
--
-- Why (Roxobel, Oct 22-25 2026): the saved plan said where each hunter WOULD
-- sit, but people went elsewhere and could not correct it once the sit had
-- started — Mario's buck at Al Jazeera is in no record at all, because the plan
-- never had him there. The planner can only learn from outcomes it can see.
--
--   1. planner_trip_sits    one row per (trip, sit, hunter): where they really
--                           sat (or that they did not hunt), deer seen, winded.
--   2. planner_trip_events  + sit_id: a harvest or sighting names its sit, so
--                           logging after the fact lands on the right one.
--   3. planner_trip_notes   the hunters' own words about the trip, kept per
--                           hunter (or 'group'), fed to the recap.
--   4. planner_trips        + recap / recap_at: the written recap.
--   5. planner_stand_settings + wind_sensitivity: the owner's call that wind
--                           matters less (high stand) or more (ground) here.
-- ============================================================


-- ---------- 1. Where each hunter really sat ----------
-- A sit_id is "YYYY-MM-DD|dawn" or "YYYY-MM-DD|dusk", the planner's own key.
-- hunted = false means the hunter sat this one out; then there is no stand.
-- deer_seen null = not recorded (unknown), 0 = saw nothing. That difference
-- matters: only recorded outcomes count as evidence.
-- (hunter_id, trip_id) must name a hunter ON THIS TRIP — enforced by the
-- composite key below, not trusted from the client.
-- Added only if missing: once planner_trip_sits references it, it cannot be dropped and re-added.
do $$
begin
    if not exists (select 1 from pg_constraint
                    where conname = 'planner_trip_hunters_id_trip'
                      and conrelid = 'public.planner_trip_hunters'::regclass) then
        alter table public.planner_trip_hunters add constraint planner_trip_hunters_id_trip unique (id, trip_id);
    end if;
end $$;

create table if not exists public.planner_trip_sits (
    trip_id     uuid not null references public.planner_trips(id) on delete cascade,
    sit_id      text not null check (sit_id ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}\|(dawn|dusk)$'),
    hunter_id   uuid not null,
    hunted      boolean not null default true,
    stand_name  text,
    deer_seen   smallint check (deer_seen between 0 and 99),
    winded      boolean,
    note        text check (char_length(note) <= 1000),
    updated_by  uuid default auth.uid(),
    updated_at  timestamptz not null default now(),
    primary key (trip_id, sit_id, hunter_id),
    foreign key (hunter_id, trip_id) references public.planner_trip_hunters(id, trip_id) on delete cascade,
    check (hunted = (stand_name is not null)),
    check (hunted or (deer_seen is null and winded is null))
);


-- ---------- 2. Events name their sit ----------
-- Null on rows logged by earlier builds; the app attributes those by time.
alter table public.planner_trip_events
    add column if not exists sit_id text;
alter table public.planner_trip_events drop constraint if exists planner_trip_events_sit_id_valid;
alter table public.planner_trip_events add constraint planner_trip_events_sit_id_valid
    check (sit_id is null or sit_id ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}\|(dawn|dusk)$');


-- ---------- 3. The hunters' own words ----------
-- author_key is 'group' (the whole trip) or a hunter's id as text. Not a
-- foreign key on purpose: removing a hunter from the trip must not delete what
-- was written about it.
create table if not exists public.planner_trip_notes (
    trip_id     uuid not null references public.planner_trips(id) on delete cascade,
    author_key  text not null check (author_key = 'group'
                    or author_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    body        text not null check (char_length(body) between 1 and 4000),
    updated_by  uuid default auth.uid(),
    updated_at  timestamptz not null default now(),
    primary key (trip_id, author_key)
);


-- ---------- 4. The written recap ----------
-- {"text": markdown, "lessons": [...], "model": ..., "generated_at": ...}.
-- Lessons are suggestions only; nothing applies them except a person tapping.
alter table public.planner_trips
    add column if not exists recap    jsonb,
    add column if not exists recap_at timestamptz;
alter table public.planner_trips drop constraint if exists planner_trips_recap_object;
alter table public.planner_trips add constraint planner_trips_recap_object
    check (recap is null or jsonb_typeof(recap) = 'object');


-- ---------- 5. How much wind matters at a stand ----------
-- Null = normal. 'less' for a stand high enough that scent tends to carry over
-- (the owner's read after a buck came in on a wind blowing into the lane);
-- 'more' for ground blinds. Scales only the at-the-stand wind check; the walk
-- in is on the ground either way.
alter table public.planner_stand_settings
    add column if not exists wind_sensitivity text;
alter table public.planner_stand_settings drop constraint if exists planner_stand_settings_wind_sensitivity_valid;
alter table public.planner_stand_settings add constraint planner_stand_settings_wind_sensitivity_valid
    check (wind_sensitivity is null or wind_sensitivity in ('less', 'normal', 'more'));


-- ============================================================
-- ROW LEVEL SECURITY — same rule as the other planner tables
-- (approved_access.sql): access follows the trip's property membership.
-- ============================================================
alter table public.planner_trip_sits  enable row level security;
alter table public.planner_trip_notes enable row level security;

drop policy if exists planner_trip_sits_member on public.planner_trip_sits;
create policy planner_trip_sits_member on public.planner_trip_sits
    for all to authenticated
    using (exists (select 1 from public.planner_trips t
                    join public.property_members pm
                      on pm.property_slug = t.property_slug and pm.user_id = auth.uid()
                    where t.id = planner_trip_sits.trip_id))
    with check (exists (select 1 from public.planner_trips t
                         join public.property_members pm
                           on pm.property_slug = t.property_slug and pm.user_id = auth.uid()
                         where t.id = planner_trip_sits.trip_id));

drop policy if exists planner_trip_notes_member on public.planner_trip_notes;
create policy planner_trip_notes_member on public.planner_trip_notes
    for all to authenticated
    using (exists (select 1 from public.planner_trips t
                    join public.property_members pm
                      on pm.property_slug = t.property_slug and pm.user_id = auth.uid()
                    where t.id = planner_trip_notes.trip_id))
    with check (exists (select 1 from public.planner_trips t
                         join public.property_members pm
                           on pm.property_slug = t.property_slug and pm.user_id = auth.uid()
                         where t.id = planner_trip_notes.trip_id));

revoke all on public.planner_trip_sits, public.planner_trip_notes from anon;
grant select, insert, update, delete on public.planner_trip_sits, public.planner_trip_notes to authenticated;

comment on table public.planner_trip_sits is
    'What really happened at each sit, per hunter: where they sat (or that they did not hunt), deer seen, winded. Wins over the saved plan for sits that have started.';
comment on table public.planner_trip_notes is
    'The hunters'' own words about a trip (author_key = ''group'' or a hunter id), fed to the trip recap.';
