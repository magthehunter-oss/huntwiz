-- ============================================================
-- Hunt Wizard — "Ask your property" chat (build 10).
--
-- Three tables and two functions. Additive and idempotent; touches nothing
-- Track A/B owns.
--
-- WHY THIS FILE AND NOT Baseline/schema.sql: that file drops
-- public.detection_events with CASCADE on every apply, and has already silently
-- deleted a dependent object once (see its own note at the drop statement, and
-- the matching warning in app_views.sql). Nothing here reads detection_events,
-- so this file is safe — but the convention of keeping app-owned objects out of
-- the pipeline's schema file is what stops that from happening again.
--
-- Run in the Supabase SQL editor, or through the pooler the same way
-- Baseline/run_schema.py connects.
-- ============================================================


-- ---------- 1. Threads ----------
-- One row per conversation. Property-scoped because every answer is about one
-- property's data — a thread that spanned both would produce answers whose
-- provenance could not be stated, which is the opposite of what this feature is
-- for.
create table if not exists public.chat_threads (
    id             uuid primary key default gen_random_uuid(),
    property_slug  text not null references public.properties(slug),
    user_id        uuid not null references auth.users(id) on delete cascade,

    -- First question, truncated, written by the client. Purely a label for the
    -- thread list; nothing reads it back into a prompt.
    title          text,

    created_at     timestamptz not null default now(),
    -- Bumped on every message so the thread list can sort by recency without
    -- aggregating chat_messages.
    updated_at     timestamptz not null default now()
);

create index if not exists idx_chat_threads_user
    on public.chat_threads(user_id, updated_at desc);


-- ---------- 2. Messages ----------
-- Append-only transcript. `content` is jsonb rather than text because an
-- assistant turn is not always one string — a refusal carries a reason code, and
-- a future streamed turn will carry parts.
--
-- tool_trace records which tools ran and what they returned. It is the single
-- most useful column in this file: when the chat says something wrong, the
-- question is always "did the model misread the data, or did the tool hand it
-- the wrong data", and without the trace that is unanswerable after the fact.
-- Same reasoning as forecasts.inputs in Baseline/schema.sql.
create table if not exists public.chat_messages (
    id          bigserial primary key,
    thread_id   uuid not null references public.chat_threads(id) on delete cascade,
    role        text not null check (role in ('user', 'assistant')),
    content     jsonb not null,
    tool_trace  jsonb,
    created_at  timestamptz not null default now()
);

create index if not exists idx_chat_messages_thread
    on public.chat_messages(thread_id, created_at);


-- ---------- 3. Usage ledger ----------
-- One row per model call. Separate from pipeline_runs deliberately:
-- pipeline_runs is RLS deny-all by design (schema.sql:1323, "the app has no
-- reason to read it") and is keyed to ingestion stages. The owner explicitly
-- wants chat spend VISIBLE in the app, which needs a member-readable table.
--
-- cached_input_tokens is stored separately from input_tokens because OpenAI
-- bills cached prefix tokens at 10% — folding them together would overstate
-- spend by roughly 2x and make the Settings figure wrong in the direction that
-- causes needless worry.
create table if not exists public.chat_usage (
    id                   bigserial primary key,
    user_id              uuid not null references auth.users(id) on delete cascade,
    property_slug        text references public.properties(slug),
    model                text not null,
    input_tokens         integer not null default 0,
    cached_input_tokens  integer not null default 0,
    output_tokens        integer not null default 0,
    cost_usd             numeric(10, 6) not null default 0,
    created_at           timestamptz not null default now()
);

-- Both quota reads are "this user, last 24h" and "everyone, this month".
create index if not exists idx_chat_usage_user_time
    on public.chat_usage(user_id, created_at desc);
create index if not exists idx_chat_usage_time
    on public.chat_usage(created_at desc);


-- ============================================================
-- ROW LEVEL SECURITY
--
-- Same shape as every other table in this schema: membership in
-- property_members is the boundary, and it is what keeps the two properties
-- apart. The chat Edge Function queries with the CALLER'S JWT precisely so
-- these policies apply to it — it never holds a service_role client.
--
-- `create policy` has no IF NOT EXISTS, so each is drop-then-create. That is
-- idempotent and also means editing a policy here actually takes effect.
-- ============================================================

-- Threads: yours, and only for properties you belong to. BOTH clauses matter —
-- user_id alone would survive a membership being revoked, leaving a user reading
-- old threads about a property they have been removed from.
alter table public.chat_threads enable row level security;

drop policy if exists chat_threads_select_own on public.chat_threads;
create policy chat_threads_select_own on public.chat_threads
    for select to authenticated
    using (
        user_id = auth.uid()
        and exists (select 1 from public.property_members pm
                     where pm.property_slug = chat_threads.property_slug
                       and pm.user_id = auth.uid())
    );

drop policy if exists chat_threads_insert_own on public.chat_threads;
create policy chat_threads_insert_own on public.chat_threads
    for insert to authenticated
    with check (
        user_id = auth.uid()
        and exists (select 1 from public.property_members pm
                     where pm.property_slug = chat_threads.property_slug
                       and pm.user_id = auth.uid())
    );

-- updated_at is the one mutable field, so UPDATE is granted but nothing else is
-- writable that matters: the USING and WITH CHECK are identical, so a row cannot
-- be moved to another user or another property by updating it.
drop policy if exists chat_threads_update_own on public.chat_threads;
create policy chat_threads_update_own on public.chat_threads
    for update to authenticated
    using (user_id = auth.uid())
    with check (user_id = auth.uid());


-- Messages: reachable only through a thread you can already see. Written as a
-- subquery against chat_threads rather than duplicating user_id onto the message
-- row — denormalising it would create a second source of truth for who owns a
-- message, and the two could drift.
alter table public.chat_messages enable row level security;

drop policy if exists chat_messages_select_own on public.chat_messages;
create policy chat_messages_select_own on public.chat_messages
    for select to authenticated
    using (exists (select 1 from public.chat_threads t
                    where t.id = chat_messages.thread_id
                      and t.user_id = auth.uid()));

drop policy if exists chat_messages_insert_own on public.chat_messages;
create policy chat_messages_insert_own on public.chat_messages
    for insert to authenticated
    with check (exists (select 1 from public.chat_threads t
                         where t.id = chat_messages.thread_id
                           and t.user_id = auth.uid()));

-- NO UPDATE OR DELETE POLICY, deliberately. A transcript is append-only from the
-- phone — the same discipline app_access.sql applies to uploaded photos, and for
-- the same reason: editing history is an operator action, not something a client
-- does. It also means the usage ledger cannot be reset by deleting the messages
-- it corresponds to.


-- Usage: readable, never client-writable. Writes go through chat_record_usage()
-- below, so the ledger cannot be written with an arbitrary user_id.
alter table public.chat_usage enable row level security;

drop policy if exists chat_usage_select_own on public.chat_usage;
create policy chat_usage_select_own on public.chat_usage
    for select to authenticated
    using (user_id = auth.uid());


-- ============================================================
-- QUOTA AND LEDGER
--
-- Both are `security definer` because they must see rows the caller cannot:
-- the global monthly ceiling is a sum over EVERY member's spend, which no
-- RLS-scoped view can compute. They expose aggregates only — never another
-- user's rows.
--
-- `set search_path` on both is not decoration. A security definer function that
-- inherits the caller's search_path can be hijacked by a same-named object in a
-- schema the caller controls, and it would run with the definer's rights.
-- ============================================================

-- Returns everything both the gate and the Settings line need, in one round
-- trip. questions_today is a rolling 24h count, not calendar-day — a cap that
-- resets at local midnight is trivially worked around and is also surprising at
-- 11pm.
create or replace function public.chat_quota()
returns table (
    questions_today   integer,
    user_month_usd    numeric,
    global_month_usd  numeric
)
language sql
security definer
set search_path = public, pg_temp
stable
as $$
    select
        (select count(*)::integer from public.chat_usage
          where user_id = auth.uid()
            and created_at >= now() - interval '24 hours'),
        (select coalesce(sum(cost_usd), 0) from public.chat_usage
          where user_id = auth.uid()
            and created_at >= date_trunc('month', now())),
        (select coalesce(sum(cost_usd), 0) from public.chat_usage
          where created_at >= date_trunc('month', now()));
$$;

revoke all on function public.chat_quota() from public;
grant execute on function public.chat_quota() to authenticated;


-- The only write path into chat_usage. user_id is taken from auth.uid() rather
-- than from a parameter, so a caller cannot bill another member.
--
-- HONEST LIMITATION, stated rather than papered over: a caller CAN invoke this
-- directly with a low cost, understating their own spend. Closing that would
-- mean moving the ledger behind a service-role-only path, which would put the
-- API key back in reach of a client. For a two-property family app this is the
-- right trade — the cap exists to stop a runaway retry loop and to make ordinary
-- spend visible, not to defend against the owner's own family. Revisit if the
-- app ever opens to strangers.
create or replace function public.chat_record_usage(
    p_property_slug       text,
    p_model               text,
    p_input_tokens        integer,
    p_cached_input_tokens integer,
    p_output_tokens       integer,
    p_cost_usd            numeric
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    if auth.uid() is null then
        raise exception 'chat_record_usage requires an authenticated caller';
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

revoke all on function public.chat_record_usage(text, text, integer, integer, integer, numeric) from public;
grant execute on function public.chat_record_usage(text, text, integer, integer, integer, numeric) to authenticated;


grant select, insert on public.chat_threads to authenticated;
grant update (title, updated_at) on public.chat_threads to authenticated;
grant select, insert on public.chat_messages to authenticated;
grant select on public.chat_usage to authenticated;
grant usage, select on sequence public.chat_messages_id_seq to authenticated;


-- ---------- verification ----------
-- Expect RLS enabled on all three, with the policies named above.
--   select tablename, policyname, cmd from pg_policies
--    where schemaname = 'public' and tablename like 'chat_%' order by 1, 2;
--
-- Expect three zeros for a fresh account:
--   select * from public.chat_quota();
