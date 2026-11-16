// "Ask your property" — the chat endpoint.
//
// WHY THIS RUNS HERE AND NOT ON RAILWAY: the Railway service is a cron batch job
// (railway.json sets cronSchedule with restartPolicyType NEVER, and the
// Dockerfile CMD is run_live_ingest.sh). There is no HTTP listener there, so
// serving chat from it would mean a second service plus hand-rolled JWT
// verification. Here, verify_jwt is on by default and the caller's token is
// already in the request.
//
// THE SECURITY PROPERTY THIS FILE EXISTS TO PRESERVE:
// Supabase injects SUPABASE_SERVICE_ROLE_KEY into every Edge Function, and a
// service-role client bypasses RLS entirely — which would silently dissolve the
// only thing keeping the two properties apart. There is NO service-role client
// in this file. Every database call goes through a client built from the
// caller's own Authorization header, so RLS applies to all of it. Do not add one
// "just for the ledger" — chat_record_usage is security definer precisely so
// that is unnecessary.

import { createClient } from '@supabase/supabase-js';
import { TOOL_IMPLS, type ToolContext } from './tools.ts';
import { callModel, estimateCostUsd } from './provider.ts';
import { buildSystemPrompt } from './prompt.ts';

// Layer 1 of the spend ceiling — see Layers 2 and 3 below. Bounds the worst
// single question regardless of what the model decides to do.
const MAX_TOOL_ITERATIONS = 5;
const MAX_OUTPUT_TOKENS = 1024;

// Layer 2 and 3. Overridable by secret so the ceiling can be raised without a
// redeploy, but with defaults that hold if the secrets are never set.
const MAX_QUESTIONS_PER_DAY = Number(Deno.env.get('CHAT_MAX_QUESTIONS_PER_DAY') ?? '100');
const MAX_GLOBAL_MONTH_USD = Number(Deno.env.get('CHAT_MAX_GLOBAL_MONTH_USD') ?? '20');

const MODEL = Deno.env.get('CHAT_MODEL') ?? 'gpt-5-mini';

// How much of the prior conversation to replay. Deliberately small: this is a
// question-and-answer tool, not a long collaboration, and every replayed turn is
// billed on every subsequent question.
const HISTORY_TURNS = 8;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return json({ error: 'Not signed in.' }, 401);

    // The caller's token, not the service role. Every query below inherits the
    // caller's RLS policies because of this line.
    const db = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } },
    );

    const { data: { user } } = await db.auth.getUser();
    if (!user) return json({ error: 'Not signed in.' }, 401);

    const body = await req.json();
    const propertySlug: string = body.property_slug;
    const question: string = (body.message ?? '').trim();
    let threadId: string | null = body.thread_id ?? null;

    if (!propertySlug || !question) {
      return json({ error: 'A property and a question are both required.' }, 400);
    }
    if (question.length > 1000) {
      return json({ error: 'That question is too long — try asking it in a sentence or two.' }, 400);
    }

    // ---------- property, pinned server-side ----------
    // Read through RLS: if the caller is not a member, this returns no row and
    // the request stops here. The model is never given a property parameter, so
    // there is no path by which it could ask about the other one.
    const { data: property } = await db
      .from('properties')
      .select('slug, display_name, timezone')
      .eq('slug', propertySlug)
      .maybeSingle();

    if (!property) {
      return json({ error: 'That property is not available on this account.' }, 403);
    }

    // ---------- the key ----------
    // Checked explicitly, and non-empty rather than merely present. `supabase
    // secrets set OPENAI_API_KEY=$(...)` with a failing command substitution
    // sets the secret to an EMPTY STRING and reports success -- which happened
    // during this build's own deploy. Without this guard that surfaces as a 401
    // thrown deep in the tool loop and reported to the user as a generic
    // "something went wrong", which is the least useful thing it could say.
    const apiKey = Deno.env.get('OPENAI_API_KEY');
    if (!apiKey) {
      console.error('OPENAI_API_KEY is missing or empty');
      return json({
        error: 'The assistant is not configured yet — its API key is missing on the server.',
      }, 503);
    }

    // ---------- spend gates ----------
    const { data: quota, error: quotaErr } = await db.rpc('chat_quota').single();
    if (quotaErr) throw quotaErr;

    const asked = (quota as any)?.questions_today ?? 0;
    const globalMonth = Number((quota as any)?.global_month_usd ?? 0);

    if (asked >= MAX_QUESTIONS_PER_DAY) {
      return json({
        refusal: `You have asked ${asked} questions in the last 24 hours, which is the daily limit. It resets as those questions age out.`,
        quota: { questions_today: asked, limit: MAX_QUESTIONS_PER_DAY },
      }, 429);
    }
    if (globalMonth >= MAX_GLOBAL_MONTH_USD) {
      return json({
        refusal: `Chat has used its $${MAX_GLOBAL_MONTH_USD} budget for this month. It resets on the 1st.`,
        quota: { global_month_usd: globalMonth, limit: MAX_GLOBAL_MONTH_USD },
      }, 429);
    }

    // ---------- thread ----------
    // A supplied thread must be this caller's AND this property's. RLS on
    // chat_messages only checks that the caller owns the thread, so without this
    // a thread about one property could be continued against another: the
    // question answered from the second property's data, with the first
    // property's history replayed into the prompt as if it were about it.
    if (threadId) {
      const { data: thread, error: threadErr } = await db
        .from('chat_threads')
        .select('id, property_slug')
        .eq('id', threadId)
        .maybeSingle();
      if (threadErr) throw threadErr;
      if (!thread) {
        return json({ error: 'That conversation is not available on this account.' }, 404);
      }
      if (thread.property_slug !== propertySlug) {
        return json({ error: 'That conversation belongs to a different property. Start a new one here.' }, 409);
      }
    }
    if (!threadId) {
      const { data: created, error } = await db
        .from('chat_threads')
        .insert({
          property_slug: propertySlug,
          user_id: user.id,
          title: question.slice(0, 80),
        })
        .select('id')
        .single();
      if (error) throw error;
      threadId = created.id;
    }

    const { error: userMsgErr } = await db.from('chat_messages').insert({
      thread_id: threadId,
      role: 'user',
      content: { text: question },
    });
    if (userMsgErr) throw userMsgErr;

    // ---------- context for prompt and tools ----------
    const ctx: ToolContext = {
      db,
      propertySlug,
      propertyName: property.display_name,
      timezone: property.timezone,
    };

    const [{ data: standRows }, { data: cameraRows }] = await Promise.all([
      db.from('stands').select('stand_name, camera_code, facing_deg')
        .eq('property_slug', propertySlug).order('stand_name'),
      db.from('camera_codes').select('code')
        .eq('property_slug', propertySlug).order('code'),
    ]);

    const systemPrompt = buildSystemPrompt({
      propertyName: property.display_name,
      timezone: property.timezone,
      stands: (standRows ?? []).map((s) => ({
        stand: s.stand_name,
        camera: s.camera_code,
        forecastable: !!s.camera_code,
        wind_scoreable: s.facing_deg != null,
      })),
      cameras: (cameraRows ?? []).map((c) => c.code),
    });

    // ---------- prior turns ----------
    const { data: history } = await db
      .from('chat_messages')
      .select('role, content')
      .eq('thread_id', threadId)
      .order('created_at', { ascending: false })
      .limit(HISTORY_TURNS + 1);

    // Ordered newest-first, so history[0] IS the question just inserted above —
    // slice it off (sending it twice would have the model answer an echo), then
    // reverse back into chronological order for the API.
    const priorTurns = (history ?? []).slice(1).reverse().map((m) => ({
      role: m.role,
      content: (m.content as any)?.text ?? '',
    })).filter((m) => m.content);

    // Today's date rides in the USER turn, never the system prompt — see
    // prompt.ts on why the prefix has to stay byte-stable.
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: property.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
    const weekday = new Intl.DateTimeFormat('en-US', {
      timeZone: property.timezone, weekday: 'long',
    }).format(new Date());

    const messages: any[] = [
      { role: 'system', content: systemPrompt },
      ...priorTurns,
      { role: 'user', content: `[Today is ${weekday}, ${today}]\n\n${question}` },
    ];

    // ---------- tool loop ----------
    const trace: { tool: string; args: unknown; ok: boolean; error?: string }[] = [];
    let totalIn = 0, totalCached = 0, totalOut = 0;
    let answer: string | null = null;

    for (let i = 0; i < MAX_TOOL_ITERATIONS; i++) {
      const turn = await callModel(apiKey, MODEL, messages, MAX_OUTPUT_TOKENS);
      totalIn += turn.usage.input;
      totalCached += turn.usage.cached;
      totalOut += turn.usage.output;

      if (turn.toolCalls.length === 0) {
        answer = turn.content;
        break;
      }

      messages.push({
        role: 'assistant',
        content: turn.content,
        tool_calls: turn.toolCalls.map((t) => ({
          id: t.id, type: 'function', function: { name: t.name, arguments: t.args },
        })),
      });

      for (const call of turn.toolCalls) {
        const impl = TOOL_IMPLS[call.name];
        let result: unknown;
        let ok = true;
        let errText: string | undefined;
        try {
          if (!impl) throw new Error(`no such tool: ${call.name}`);
          result = await impl(ctx, JSON.parse(call.args || '{}'));
        } catch (e) {
          // A failed tool comes back to the model as a result, not as a thrown
          // request. Dropping it would leave a dangling tool_call the API
          // rejects on the next turn, and the model can often recover by asking
          // differently.
          ok = false;
          errText = e instanceof Error ? e.message : String(e);
          result = { error: errText };
        }
        trace.push({ tool: call.name, args: safeParse(call.args), ok, error: errText });
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(result),
        });
      }
    }

    if (!answer) {
      answer = 'I could not work that one out from your data. Try asking it a different way, or ask about a specific stand or camera.';
    }

    // ---------- record ----------
    // ONE ledger row per question, not per model call. chat_quota() counts rows
    // to enforce the daily limit, so a row per call would make a single question
    // count as three and burn the cap at triple speed.
    const cost = estimateCostUsd(MODEL, totalIn, totalCached, totalOut);
    const { error: usageErr } = await db.rpc('chat_record_usage', {
      p_property_slug: propertySlug,
      p_model: MODEL,
      p_input_tokens: totalIn,
      p_cached_input_tokens: totalCached,
      p_output_tokens: totalOut,
      p_cost_usd: cost,
    });
    if (usageErr) console.error('usage ledger write failed', usageErr);

    await db.from('chat_messages').insert({
      thread_id: threadId,
      role: 'assistant',
      content: { text: answer },
      tool_trace: trace,
    });
    await db.from('chat_threads')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', threadId);

    return json({
      thread_id: threadId,
      answer,
      tools_used: trace.map((t) => t.tool),
      usage: {
        input_tokens: totalIn,
        cached_input_tokens: totalCached,
        output_tokens: totalOut,
        cost_usd: Number(cost.toFixed(6)),
      },
    });
  } catch (e) {
    console.error('chat failed', e);
    return json({ error: 'Something went wrong answering that. Try again in a moment.' }, 500);
  }
});

function safeParse(s: string): unknown {
  try { return JSON.parse(s || '{}'); } catch { return s; }
}
