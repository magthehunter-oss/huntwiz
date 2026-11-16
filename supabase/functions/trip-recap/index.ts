// "Write the recap" — turns a trip's record and the hunters' own words into a
// short written recap plus suggested stand changes, and stores it on the trip.
//
// Same security rule as the chat function (see chat/README.md): there is NO
// service-role client here. Every read and the final write go through a client
// built from the caller's own token, so property membership (RLS) decides what
// this function can see and change. The spend ledger is shared with chat
// (chat_quota / chat_record_usage), so a recap counts against the same daily
// and monthly caps as a question.
//
// What the phone sends: the trip FACTS, computed on the phone by the planner
// engine (it alone can re-score stands). What this reads itself: the trip, its
// hunters, and their notes — the hunters' words are taken from the database,
// never from the request, so the recap always reflects what is saved.
// Suggested changes are only suggestions: nothing here touches stand settings.

import { createClient } from '@supabase/supabase-js';
import { estimateCostUsd } from '../chat/provider.ts';

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';
const MODEL = Deno.env.get('CHAT_MODEL') ?? 'gpt-5-mini';
const MAX_QUESTIONS_PER_DAY = Number(Deno.env.get('CHAT_MAX_QUESTIONS_PER_DAY') ?? '100');
const MAX_GLOBAL_MONTH_USD = Number(Deno.env.get('CHAT_MAX_GLOBAL_MONTH_USD') ?? '20');
// Covers reasoning tokens as well as the visible recap (gpt-5 family).
const MAX_OUTPUT_TOKENS = 4000;
const MAX_FACTS = 12000;
const MAX_LESSONS = 4;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

const SYSTEM = `You write the recap of a deer-hunting trip for a family hunting group, from the trip record and the hunters' own words.

Rules:
1. The hunters' own words matter most. Carry their perspective and their reasons, quote short phrases, and make clear which parts are their read and which are the record.
2. Use only what you are given. Never invent a sighting, harvest, stand, time or wind. If something was not recorded, say so plainly.
3. Scores are the planner's 0-10 planning scores. Never call them odds, chances or probabilities.
4. One trip is a small sample. Frame lessons as things to watch or test next time, not proven rules. A single harvest on a "bad" wind is a clue, not proof.
5. Wind: the record includes a measurement from these properties' cameras: deer move about the same whatever the wind does relative to a stand; the wind decides whether they smell the hunter. Use that when the hunters wonder why a deer came in on a bad wind (height, distance, thermals, where the deer came from).
6. Suggested changes ("lessons"): at most ${MAX_LESSONS}, each about one stand, using its exact name from the stand list, and only where the record or the hunters' words support it:
   - "wind_less": deer came in or were taken on a wind blowing into the stand's lane, and the hunters think the stand is high enough (or the record suggests scent carried over).
   - "wind_more": a deer winded a hunter even though the wind suited the stand.
   - "rating": the results or the hunters' words say the stand deserves a different 1-10 rating; give the number.
   Each "why" is one plain sentence. Suggest nothing rather than something weak.
7. Write the recap in Markdown: one or two opening sentences, then "### Highlights", "### What we learned", "### Next time". Under 350 words, plain hunter language, no headings beyond those, no tables.`;

const RESPONSE_FORMAT = {
  type: 'json_schema',
  json_schema: {
    name: 'trip_recap',
    strict: true,
    schema: {
      type: 'object',
      properties: {
        recap: { type: 'string' },
        lessons: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              stand_name: { type: 'string' },
              kind: { type: 'string', enum: ['wind_less', 'wind_more', 'rating'] },
              rating: { type: ['integer', 'null'] },
              why: { type: 'string' },
            },
            required: ['stand_name', 'kind', 'rating', 'why'],
            additionalProperties: false,
          },
        },
      },
      required: ['recap', 'lessons'],
      additionalProperties: false,
    },
  },
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return json({ error: 'Not signed in.' }, 401);
    const db = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: { user } } = await db.auth.getUser();
    if (!user) return json({ error: 'Not signed in.' }, 401);

    const body = await req.json();
    const tripId: string = body.trip_id ?? '';
    const facts: string = (body.facts ?? '').trim();
    if (!/^[0-9a-f-]{36}$/.test(tripId) || !facts) return json({ error: 'A trip and its record are both required.' }, 400);
    if (facts.length > MAX_FACTS) return json({ error: 'This trip record is too long to recap in one go.' }, 400);

    // ---------- the trip, through RLS: not a member = no row = stop ----------
    const { data: trip } = await db.from('planner_trips').select('id, property_slug, name').eq('id', tripId).maybeSingle();
    if (!trip) return json({ error: 'That trip is not available on this account.' }, 403);

    const apiKey = Deno.env.get('OPENAI_API_KEY');
    if (!apiKey) {
      console.error('OPENAI_API_KEY is missing or empty');
      return json({ error: 'The recap writer is not configured yet — its API key is missing on the server.' }, 503);
    }

    // ---------- spend gates, shared with chat ----------
    const { data: quota, error: quotaErr } = await db.rpc('chat_quota').single();
    if (quotaErr) throw quotaErr;
    const asked = (quota as any)?.questions_today ?? 0;
    const globalMonth = Number((quota as any)?.global_month_usd ?? 0);
    if (asked >= MAX_QUESTIONS_PER_DAY) {
      return json({ refusal: `You have used today's ${MAX_QUESTIONS_PER_DAY} questions and recaps. It resets as they age out.` }, 429);
    }
    if (globalMonth >= MAX_GLOBAL_MONTH_USD) {
      return json({ refusal: `The assistant has used its $${MAX_GLOBAL_MONTH_USD} budget for this month. It resets on the 1st.` }, 429);
    }

    const [hunters, notes, stands, prop] = await Promise.all([
      db.from('planner_trip_hunters').select('id, position, name').eq('trip_id', tripId).order('position'),
      db.from('planner_trip_notes').select('author_key, body').eq('trip_id', tripId),
      db.from('stands').select('stand_name').eq('property_slug', trip.property_slug).order('stand_name'),
      db.from('properties').select('display_name').eq('slug', trip.property_slug).maybeSingle(),
    ]);
    if (hunters.error) throw hunters.error;
    if (notes.error) throw notes.error;
    if (stands.error) throw stands.error;

    const hunterName = new Map((hunters.data ?? []).map((h: any) => [h.id, h.name?.trim() || `Hunter ${h.position}`]));
    const words = (notes.data ?? [])
      .map((n: any) => `- ${n.author_key === 'group' ? 'The group' : hunterName.get(n.author_key) ?? 'A former hunter on this trip'}: ${n.body}`)
      .join('\n');
    const standNames: string[] = (stands.data ?? []).map((s: any) => s.stand_name);

    const userTurn = [
      `Property: ${prop.data?.display_name ?? trip.property_slug}. Trip: ${trip.name}.`,
      '',
      'TRIP RECORD',
      facts,
      '',
      "THE HUNTERS' OWN WORDS",
      words || '(Nobody has written anything yet. Say so in one line and keep the recap to the record.)',
      '',
      'STANDS ON THIS PROPERTY (exact names)',
      standNames.join('; '),
    ].join('\n');

    const res = await fetch(OPENAI_URL, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: userTurn }],
        response_format: RESPONSE_FORMAT,
        max_completion_tokens: MAX_OUTPUT_TOKENS,
        reasoning_effort: 'low',
      }),
    });
    if (!res.ok) throw new Error(`model call failed (${res.status}): ${(await res.text()).slice(0, 400)}`);
    const data = await res.json();
    const u = data.usage ?? {};
    const usage = { input: u.prompt_tokens ?? 0, cached: u.prompt_tokens_details?.cached_tokens ?? 0, output: u.completion_tokens ?? 0 };

    // Bill it whatever happens next: the tokens were spent.
    const cost = estimateCostUsd(MODEL, usage.input, usage.cached, usage.output);
    const { error: usageErr } = await db.rpc('chat_record_usage', {
      p_property_slug: trip.property_slug,
      p_model: MODEL,
      p_input_tokens: usage.input,
      p_cached_input_tokens: usage.cached,
      p_output_tokens: usage.output,
      p_cost_usd: cost,
    });
    if (usageErr) console.error('usage ledger write failed', usageErr);

    let parsed: { recap?: unknown; lessons?: unknown } = {};
    try { parsed = JSON.parse(data.choices?.[0]?.message?.content ?? '{}'); } catch { /* handled below */ }
    const text = typeof parsed.recap === 'string' ? parsed.recap.trim() : '';
    if (!text) return json({ error: 'The recap came back empty. Try again.' }, 502);

    // Keep only lessons that name a real stand here and make sense.
    const known = new Set(standNames);
    const lessons = (Array.isArray(parsed.lessons) ? parsed.lessons : [])
      .filter((l: any) => l && known.has(l.stand_name) && ['wind_less', 'wind_more', 'rating'].includes(l.kind)
        && typeof l.why === 'string' && l.why.trim()
        && (l.kind !== 'rating' || (Number.isInteger(l.rating) && l.rating >= 1 && l.rating <= 10)))
      .slice(0, MAX_LESSONS)
      .map((l: any) => ({ stand_name: l.stand_name, kind: l.kind, rating: l.kind === 'rating' ? l.rating : null, why: l.why.trim().slice(0, 300) }));

    const recap = { text: text.slice(0, 6000), lessons, model: MODEL, generated_at: new Date().toISOString() };
    const { error: saveErr } = await db.from('planner_trips').update({ recap, recap_at: recap.generated_at }).eq('id', tripId);
    if (saveErr) throw saveErr;

    return json({ recap });
  } catch (e) {
    console.error('trip-recap failed', e);
    return json({ error: 'Something went wrong writing the recap. Try again in a moment.' }, 500);
  }
});
