# `chat` — Ask your property

The inference endpoint for the build-10 chat. Everything the phone asks goes
through here; the phone never talks to a model provider directly.

## Why this exists here rather than on Railway

The Railway service is a **cron batch job** — `railway.json` sets
`cronSchedule: "*/15 * * * *"` with `restartPolicyType: "NEVER"`, and the
Dockerfile's `CMD` is `Backfill/run_live_ingest.sh`. There is no HTTP listener
there, so serving chat from it would mean standing up a second service with its
own entrypoint and hand-rolling Supabase JWT verification. Here, `verify_jwt` is
on by default and the caller's token arrives with the request.

## The security property this function exists to preserve

Supabase injects `SUPABASE_SERVICE_ROLE_KEY` into every Edge Function, and a
service-role client **bypasses RLS entirely** — which would dissolve the only
thing separating the two properties.

**There is no service-role client in this function.** Every database call is made
through a client built from the caller's own `Authorization` header, so the
caller's RLS policies apply to all of it. `chat_record_usage` is `security
definer` precisely so that writing the spend ledger does not need one either.

If you ever find yourself adding `createClient(url, SERVICE_ROLE_KEY)` here,
stop — that is the bug this paragraph is trying to prevent.

## Deploying

Both steps need the **owner's** credentials and cannot be run by an agent.

```bash
npx supabase login
```

```bash
npx supabase functions deploy chat --project-ref bnduejfppjlqpvkzgskw
```

## Secrets

`SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are injected
automatically. Only these need setting:

```bash
npx supabase secrets set OPENAI_API_KEY=sk-... --project-ref bnduejfppjlqpvkzgskw
```

| Secret | Default | Purpose |
|---|---|---|
| `OPENAI_API_KEY` | *(required)* | Never ship this in the app bundle — `Constants.expoConfig.extra` is baked into the binary and trivially extractable. |
| `CHAT_MODEL` | `gpt-5-mini` | Swap models without a redeploy. Priced models are listed in `provider.ts`; an unpriced one bills at the highest known rate so the cap errs toward stopping early. |
| `CHAT_MAX_QUESTIONS_PER_DAY` | `100` | Per person, rolling 24h. |
| `CHAT_MAX_GLOBAL_MONTH_USD` | `20` | Everyone, per calendar month. |

## Prerequisites

`supabase/chat.sql` must be applied first — it creates `chat_threads`,
`chat_messages`, `chat_usage`, and the `chat_quota()` / `chat_record_usage()`
functions this endpoint calls. `supabase/app_views.sql` must also be re-applied,
for the `buck` / `doe` columns `get_activity_by_hour` reads.

Both were applied to the live database on 2026-08-22.

## Typechecking locally

```bash
npx --yes deno@2 check --node-modules-dir=auto supabase/functions/chat/index.ts
```

`--node-modules-dir=auto` is required because this directory sits inside the Expo
app's tree, and Deno otherwise tries to resolve `npm:` dependencies out of the
app's `node_modules` and fails. It is a **CLI flag rather than a `deno.json`
setting on purpose**: the same file is uploaded to the edge runtime, which
resolves `npm:` specifiers natively and has no business creating a node_modules
directory. The flag leaves a local `node_modules/` here — gitignored, safe to
delete.

The app's own `tsconfig.json` **excludes** this directory. Deno code has
different globals (`Deno.serve`) and module resolution (`.ts` import extensions),
so typechecking it with the React Native config produces about 25 phantom errors
and would bury real ones.

## Cost

Measured basis: ~10,000 raw input and ~700 output tokens per question, over three
model calls sharing a ~2,500-token cached prefix. At `gpt-5-mini` rates
($0.25/$2.00 per MTok, cached input $0.025) that is roughly **$0.004 per
question**, or ~$3.90 per thousand.

If real cost lands materially above that, the prefix is not caching. Check
`chat_usage.cached_input_tokens` — if it is zero across repeated questions,
something volatile has crept into the system prompt. `prompt.ts` explains why the
date deliberately rides in the user turn instead.
