-- ============================================================
-- Hunt Wizard — approved-user access (replaces open_access.sql).
--
-- PROBLEM (found 2026-10-18): open_access.sql gave EVERY new account EVERY
-- property the instant it was created, and the planner tables were
-- `using (true)` for any signed-in user. Supabase public sign-up is ON
-- (GET /auth/v1/settings -> disable_signup:false), and the anon key ships in
-- the app binary, so any stranger with an email address could create an
-- account, confirm it, and read all hunting data (photos, stand locations,
-- forecasts, plans) and write trips.
--
-- MODEL: one approved list, public.invited_emails (the family; lowercase).
--   * An account is APPROVED when its email is CONFIRMED and is on the list.
--     Confirmation proves the person owns the mailbox; the list proves it is
--     one of ours.
--   * Approved accounts are members of EVERY property (family experience
--     unchanged: everyone approved sees everything). Everyone else is a member
--     of nothing, so every existing membership-keyed policy (tables, storage,
--     chat, app views) shows them nothing — no policy rewrite needed.
--   * property_members always equals approved-users x properties. It is kept
--     that way by triggers on all four things that can change it:
--       - account created already confirmed (OAuth, admin-created)
--       - account confirmed, or its email changed to a confirmed address
--       - email added to / removed from / edited on the approved list
--         (REMOVING an email revokes that person's access immediately)
--       - a property created
--   * The planner tables now check property membership like everything else.
--   * Two RPC gaps closed (chat_record_usage membership; chat_quota not
--     callable signed-out).
--
-- To add a family member:   insert into public.invited_emails (email) values ('x@y.com');
-- To remove one:            delete from public.invited_emails where email = 'x@y.com';
-- (If they already have an account the change takes effect at once; if not,
--  it takes effect when they sign up and confirm that address.)
--
-- Supersedes supabase/open_access.sql and an earlier invite-list migration — do not
-- run either again. Idempotent: safe to re-run. Run as ONE transaction (the
-- Supabase SQL editor does; psycopg2 with autocommit off does).
-- ============================================================


-- ---------- 0. The approved list is lowercase, trimmed ----------
-- Matching is lower(btrim(account email)) = email, so a mixed-case row would
-- silently never match. Enforce it instead of hoping.
do $$
begin
    if not exists (select 1 from pg_constraint where conname = 'invited_emails_lowercase'
                      and conrelid = 'public.invited_emails'::regclass) then
        alter table public.invited_emails
            add constraint invited_emails_lowercase check (email = lower(btrim(email)));
    end if;
end $$;


-- ---------- 1. Grant functions ----------
-- Account created or changed -> membership iff confirmed AND approved.
create or replace function public.grant_approved_access()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    if new.email is null or new.email_confirmed_at is null then
        return new;
    end if;
    insert into public.property_members (property_slug, user_id, role)
    select p.slug, new.id, ie.role
    from public.invited_emails ie
    cross join public.properties p
    where ie.email = lower(btrim(new.email))
    on conflict (property_slug, user_id) do nothing;
    return new;
end;
$$;

-- New property -> every approved, confirmed account (not every account).
create or replace function public.grant_property_to_approved_users()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    insert into public.property_members (property_slug, user_id, role)
    select new.slug, u.id, ie.role
    from auth.users u
    join public.invited_emails ie on ie.email = lower(btrim(u.email))
    where u.email_confirmed_at is not null
    on conflict (property_slug, user_id) do nothing;
    return new;
end;
$$;

-- Approved list edited -> existing account gains or loses access immediately.
create or replace function public.sync_approved_email()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.email is distinct from new.email) then
        delete from public.property_members pm
        using auth.users u
        where pm.user_id = u.id
          and lower(btrim(u.email)) = old.email;
    end if;
    if tg_op in ('INSERT', 'UPDATE') then
        insert into public.property_members (property_slug, user_id, role)
        select p.slug, u.id, new.role
        from auth.users u
        cross join public.properties p
        where lower(btrim(u.email)) = new.email
          and u.email_confirmed_at is not null
        on conflict (property_slug, user_id) do update set role = excluded.role;
    end if;
    return null;
end;
$$;

-- Trigger functions only; nobody calls them directly.
revoke all on function public.grant_approved_access()            from public, anon, authenticated;
revoke all on function public.grant_property_to_approved_users() from public, anon, authenticated;
revoke all on function public.sync_approved_email()              from public, anon, authenticated;


-- ---------- 2. Triggers (old open-access / invite triggers go) ----------
drop trigger if exists on_auth_user_created_grant_all     on auth.users;
drop trigger if exists on_auth_user_created_grant_access  on auth.users;
drop trigger if exists on_auth_user_confirmed_grant_access on auth.users;
drop trigger if exists on_property_created_grant_all      on public.properties;

create trigger on_auth_user_created_grant_approved
    after insert on auth.users
    for each row execute function public.grant_approved_access();

-- Confirmation, or an email change that lands on a confirmed address
-- (covers Supabase's email-change flow whichever column it touches).
create trigger on_auth_user_confirmed_grant_approved
    after update of email, email_confirmed_at on auth.users
    for each row
    when (new.email_confirmed_at is not null
          and (old.email_confirmed_at is null or old.email is distinct from new.email))
    execute function public.grant_approved_access();

create trigger on_property_created_grant_approved
    after insert on public.properties
    for each row execute function public.grant_property_to_approved_users();

drop trigger if exists on_invited_email_changed on public.invited_emails;
create trigger on_invited_email_changed
    after insert or update or delete on public.invited_emails
    for each row execute function public.sync_approved_email();

-- Replaced by the functions above; nothing references them any more.
drop function if exists public.grant_all_properties_to_user();
drop function if exists public.grant_property_to_all_users();
drop function if exists public.grant_invited_access();


-- ---------- 3. Planner tables: membership, not "any signed-in user" ----------
-- Same rule as every other table in the app. Because every approved user is a
-- member of every property, the family sees exactly what they saw before.
drop policy if exists planner_stand_settings_signed_in on public.planner_stand_settings;
drop policy if exists planner_stand_settings_member    on public.planner_stand_settings;
create policy planner_stand_settings_member on public.planner_stand_settings
    for all to authenticated
    using (exists (select 1 from public.property_members pm
                    where pm.user_id = auth.uid()
                      and pm.property_slug = planner_stand_settings.property_slug))
    with check (
        exists (select 1 from public.property_members pm
                 where pm.user_id = auth.uid()
                   and pm.property_slug = planner_stand_settings.property_slug)
        and exists (select 1 from public.stands s
                     where s.stand_name = planner_stand_settings.stand_name
                       and s.property_slug = planner_stand_settings.property_slug));

drop policy if exists planner_trips_signed_in on public.planner_trips;
drop policy if exists planner_trips_member    on public.planner_trips;
create policy planner_trips_member on public.planner_trips
    for all to authenticated
    using (exists (select 1 from public.property_members pm
                    where pm.user_id = auth.uid()
                      and pm.property_slug = planner_trips.property_slug))
    with check (exists (select 1 from public.property_members pm
                         where pm.user_id = auth.uid()
                           and pm.property_slug = planner_trips.property_slug));

-- Hunters and events belong to a trip; access follows the trip's property.
drop policy if exists planner_trip_hunters_signed_in on public.planner_trip_hunters;
drop policy if exists planner_trip_hunters_member    on public.planner_trip_hunters;
create policy planner_trip_hunters_member on public.planner_trip_hunters
    for all to authenticated
    using (exists (select 1 from public.planner_trips t
                    join public.property_members pm
                      on pm.property_slug = t.property_slug and pm.user_id = auth.uid()
                    where t.id = planner_trip_hunters.trip_id))
    with check (exists (select 1 from public.planner_trips t
                         join public.property_members pm
                           on pm.property_slug = t.property_slug and pm.user_id = auth.uid()
                         where t.id = planner_trip_hunters.trip_id));

drop policy if exists planner_trip_events_signed_in on public.planner_trip_events;
drop policy if exists planner_trip_events_member    on public.planner_trip_events;
create policy planner_trip_events_member on public.planner_trip_events
    for all to authenticated
    using (exists (select 1 from public.planner_trips t
                    join public.property_members pm
                      on pm.property_slug = t.property_slug and pm.user_id = auth.uid()
                    where t.id = planner_trip_events.trip_id))
    with check (exists (select 1 from public.planner_trips t
                         join public.property_members pm
                           on pm.property_slug = t.property_slug and pm.user_id = auth.uid()
                         where t.id = planner_trip_events.trip_id));


-- ---------- 4. Other places "signed in" was treated as "trusted" ----------
-- pipeline_health was `using (true)` for any signed-in user (host names and
-- raw pipeline error text). Members only now.
drop policy if exists pipeline_health_select_authed on public.pipeline_health;
drop policy if exists pipeline_health_select_member on public.pipeline_health;
create policy pipeline_health_select_member on public.pipeline_health
    for select to authenticated
    using (exists (select 1 from public.property_members pm where pm.user_id = auth.uid()));

-- chat_record_usage is SECURITY DEFINER and only checked "someone is signed
-- in". Any stranger with an account could write a ledger row with an enormous
-- cost_usd, push the family-wide monthly total past the cap that chat_quota()
-- enforces, and switch chat off for everyone. It now also requires membership
-- of the property it bills.
create or replace function public.chat_record_usage(
    p_property_slug text,
    p_model text,
    p_input_tokens integer,
    p_cached_input_tokens integer,
    p_output_tokens integer,
    p_cost_usd numeric
)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
    if auth.uid() is null then
        raise exception 'chat_record_usage requires an authenticated caller';
    end if;
    if not exists (select 1 from public.property_members pm
                    where pm.user_id = auth.uid()
                      and pm.property_slug = p_property_slug) then
        raise exception 'chat_record_usage: not a member of that property';
    end if;

    insert into public.chat_usage (
        user_id, property_slug, model,
        input_tokens, cached_input_tokens, output_tokens, cost_usd
    )
    values (
        auth.uid(), p_property_slug, p_model,
        greatest(coalesce(p_input_tokens, 0), 0),
        greatest(coalesce(p_cached_input_tokens, 0), 0),
        greatest(coalesce(p_output_tokens, 0), 0),
        greatest(coalesce(p_cost_usd, 0), 0)
    );
end;
$$;

-- Supabase grants EXECUTE on new functions to anon by default; the earlier
-- `revoke ... from public` never removed that. chat_quota() returns the whole
-- family's monthly chat spend to a signed-out caller holding only the anon key.
revoke all on function public.chat_quota() from public, anon;
grant execute on function public.chat_quota() to authenticated;
revoke all on function public.chat_record_usage(text, text, integer, integer, integer, numeric) from public, anon;
grant execute on function public.chat_record_usage(text, text, integer, integer, integer, numeric) to authenticated;


-- ---------- 5. Reconcile: membership == approved x properties, today ----------
-- Removes any membership held by an account that is not (confirmed AND on the
-- list), then fills any gap for those that are. On 2026-10-18 production this
-- changes nothing: 10 approved accounts, 30 memberships, no strangers.
delete from public.property_members pm
where not exists (
    select 1
    from auth.users u
    join public.invited_emails ie on ie.email = lower(btrim(u.email))
    where u.id = pm.user_id and u.email_confirmed_at is not null
);

insert into public.property_members (property_slug, user_id, role)
select p.slug, u.id, ie.role
from auth.users u
join public.invited_emails ie on ie.email = lower(btrim(u.email))
cross join public.properties p
where u.email_confirmed_at is not null
on conflict (property_slug, user_id) do nothing;
