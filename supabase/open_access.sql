-- !! SUPERSEDED 2026-10-18 by supabase/approved_access.sql. Do NOT run this file again: it gives every
-- !! account (including strangers who sign up) every property. Kept for history only.
-- ============================================================
-- Hunt Wizard — everyone signed in sees everything.
--
-- Owner decision 2026-10-17: "every user should have access to everything.
-- It's a TestFlight app, not a published product." So nobody manages
-- memberships or an invite list any more:
--   * every new account gets every property, the moment it is created;
--   * every new property goes to every existing account;
--   * a one-time backfill fills any gap today.
--
-- WHY THIS SHAPE and not rewriting every policy to `using (true)`: all the
-- existing policies (tables, storage, chat, views) key on property_members,
-- and keeping that table always-full gives exactly "everyone sees everything"
-- with no change to any of them. Tonight's planner work needs the behavior,
-- not a 20-policy rewrite. Rewriting the policies can come later, separately.
--
-- Signed-OUT callers still get nothing. The remaining exposure, stated plainly:
-- anyone who can create an account can see everything, so if public sign-up is
-- left on, the app's anon key is enough to make one. Turning sign-up off in
-- Supabase Auth settings (and inviting testers from the dashboard) closes it.
--
-- Supersedes an earlier invite-list migration. invited_emails is left in place
-- (no data deleted) but nothing reads it any more.
-- ============================================================

create or replace function public.grant_all_properties_to_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    insert into public.property_members (property_slug, user_id, role)
    select p.slug, new.id, 'owner' from public.properties p
    on conflict (property_slug, user_id) do nothing;
    return new;
end;
$$;

create or replace function public.grant_property_to_all_users()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    insert into public.property_members (property_slug, user_id, role)
    select new.slug, u.id, 'owner' from auth.users u
    on conflict (property_slug, user_id) do nothing;
    return new;
end;
$$;

-- Trigger functions only; nobody calls them directly.
revoke all on function public.grant_all_properties_to_user() from public, anon, authenticated;
revoke all on function public.grant_property_to_all_users()  from public, anon, authenticated;

-- The invite-list trigger goes; the new one replaces it.
drop trigger if exists on_auth_user_created_grant_access on auth.users;
drop trigger if exists on_auth_user_confirmed_grant_access on auth.users;
drop trigger if exists on_auth_user_created_grant_all on auth.users;
create trigger on_auth_user_created_grant_all
    after insert on auth.users
    for each row execute function public.grant_all_properties_to_user();

drop trigger if exists on_property_created_grant_all on public.properties;
create trigger on_property_created_grant_all
    after insert on public.properties
    for each row execute function public.grant_property_to_all_users();

-- Backfill: every account x every property.
insert into public.property_members (property_slug, user_id, role)
select p.slug, u.id, 'owner'
from public.properties p cross join auth.users u
on conflict (property_slug, user_id) do nothing;
