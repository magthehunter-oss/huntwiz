// The only provider-specific file in this function.
//
// Everything else — the tool implementations, the gates, the transcript, the
// ledger — is provider-neutral. That split is deliberate: OpenAI is where this
// shipped, but the model choice was made against a shifting picture (the
// Anthropic key in Baseline/.env is an empty string, and gemini-2.5-flash-lite
// now 404s as "no longer available to new users"). Keeping the API shape in one
// file means switching provider is one file, not a rewrite.
//
// Switching MODELS within OpenAI is just the CHAT_MODEL secret.

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';

/** $ per 1,000,000 tokens. Verified against OpenAI's pricing page 2026-08-22.
 *  Mirrors the shape of Baseline/lib/cost.py, which fails loud on an unpriced
 *  model rather than silently reporting $0 — same rule here. */
const PRICING: Record<string, { input: number; cached: number; output: number }> = {
  'gpt-5-mini': { input: 0.25, cached: 0.025, output: 2.00 },
  'gpt-5-nano': { input: 0.05, cached: 0.005, output: 0.40 },
  'gpt-5.4-mini': { input: 0.75, cached: 0.075, output: 4.50 },
};

export function estimateCostUsd(
  model: string,
  inputTokens: number,
  cachedTokens: number,
  outputTokens: number,
): number {
  const p = PRICING[model];
  // An unpriced model must not silently bill as free — that would make the
  // monthly ceiling unenforceable and the Settings figure a lie. Fall back to
  // the most expensive known rate so the cap errs toward stopping early.
  const rate = p ?? { input: 0.75, cached: 0.075, output: 4.50 };
  const uncachedInput = Math.max(inputTokens - cachedTokens, 0);
  return (
    (uncachedInput / 1e6) * rate.input +
    (cachedTokens / 1e6) * rate.cached +
    (outputTokens / 1e6) * rate.output
  );
}

/**
 * Tool schemas, in OpenAI function-calling format.
 *
 * `strict: true` with `additionalProperties: false` guarantees the arguments
 * validate against the schema, which is what lets the dispatcher in index.ts
 * trust them without defensive parsing of every field.
 *
 * NOTE WHAT IS ABSENT: no tool takes a property. The property is pinned
 * server-side from the request body after a membership check, so a
 * cross-property question is not expressible in the tool surface at all. That is
 * a stronger guarantee than any instruction in the system prompt, and it sits
 * behind RLS as a second layer regardless.
 */
export const TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'get_forecast',
      description:
        'Ranked stands for a hunt, by the chance at least one deer passes during the sit. ' +
        'Use for "where should I sit", "best stand", "is tonight any good". ' +
        'Also returns which stands cannot be forecast at all and why.',
      parameters: {
        type: 'object',
        properties: {
          date: {
            type: ['string', 'null'],
            description: 'Local date as YYYY-MM-DD. Null means the whole 7-day horizon.',
          },
          part_of_day: {
            type: ['string', 'null'],
            enum: ['morning', 'midday', 'evening', 'all', null],
            description: 'morning is 5am-10am local, evening is 3pm-8pm local.',
          },
          stand: {
            type: ['string', 'null'],
            description: 'Substring of one stand name, to ask about a single stand.',
          },
        },
        required: ['date', 'part_of_day', 'stand'],
        additionalProperties: false,
      },
      strict: true,
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_activity_by_hour',
      description:
        'Historical movement by hour of day from the classified photo archive. ' +
        'Use for "when do deer move", "what time are bucks active at X". ' +
        'This is measured history, not a prediction.',
      parameters: {
        type: 'object',
        properties: {
          species: {
            type: ['string', 'null'],
            enum: ['deer', 'turkey', 'bear', null],
            description: 'Defaults to deer.',
          },
          sex: {
            type: ['string', 'null'],
            enum: ['buck', 'doe', null],
            description: 'Deer only. Null counts every deer photo regardless of sex.',
          },
          camera: {
            type: ['string', 'null'],
            description: 'Substring of a camera name to narrow to one location.',
          },
        },
        required: ['species', 'sex', 'camera'],
        additionalProperties: false,
      },
      strict: true,
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_camera_activity',
      description:
        'Per-camera totals and recency — what each camera has seen in the last 7 and 30 days, ' +
        'and when it last saw anything. Use for "has X seen anything", "which camera is hottest".',
      parameters: {
        type: 'object',
        properties: {
          camera: { type: ['string', 'null'], description: 'Substring of a camera name.' },
          window: { type: ['string', 'null'], enum: ['7d', '30d', 'all', null] },
        },
        required: ['camera', 'window'],
        additionalProperties: false,
      },
      strict: true,
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_recent_detections',
      description:
        'Individual recent photo records with timestamps. Use when the question is about ' +
        'specific sightings or a specific date range, e.g. "anything since Tuesday".',
      parameters: {
        type: 'object',
        properties: {
          camera: { type: ['string', 'null'] },
          species: { type: ['string', 'null'], enum: ['deer', 'turkey', 'bear', null] },
          since: { type: ['string', 'null'], description: 'YYYY-MM-DD cutoff.' },
          limit: { type: ['integer', 'null'], description: 'Max 50, default 25.' },
        },
        required: ['camera', 'species', 'since', 'limit'],
        additionalProperties: false,
      },
      strict: true,
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_weather',
      description:
        'Forecast weather for the property by day, including wind direction and speed. ' +
        'Use for wind questions and to reason about fronts.',
      parameters: {
        type: 'object',
        properties: {
          date: { type: ['string', 'null'], description: 'Local YYYY-MM-DD, or null for all days.' },
        },
        required: ['date'],
        additionalProperties: false,
      },
      strict: true,
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_stands',
      description:
        'Every stand on the property, whether it can be forecast, and whether its wind can be scored. ' +
        'Use to answer "what stands do I have" or to explain why a stand is missing from a ranking.',
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      strict: true,
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_property_overview',
      description:
        'Headline totals by species, the herd estimate, and how fresh the data is. ' +
        'Use for "how is the property doing" and whenever the answer depends on how current the data is.',
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      strict: true,
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_forecast_skill',
      description:
        'Measured accuracy of the forecast model, scored against what cameras actually recorded. ' +
        'Use for "how good is this forecast", "should I trust it".',
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      strict: true,
    },
  },
];

export interface ModelTurn {
  content: string | null;
  toolCalls: { id: string; name: string; args: string }[];
  usage: { input: number; cached: number; output: number };
  finishReason: string;
}

/**
 * One round trip to the model.
 *
 * `messages` must already carry the full transcript including tool results —
 * this function is stateless on purpose so the loop in index.ts owns iteration
 * and can enforce its own cap.
 */
export async function callModel(
  apiKey: string,
  model: string,
  messages: unknown[],
  maxOutputTokens: number,
): Promise<ModelTurn> {
  const res = await fetch(OPENAI_URL, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages,
      tools: TOOL_SCHEMAS,
      // gpt-5 family: the output cap is max_completion_tokens, and it covers
      // reasoning tokens as well as visible ones. `max_tokens` is rejected.
      max_completion_tokens: maxOutputTokens,
      // Low effort keeps reasoning tokens — which bill at the output rate —
      // down. The tools already did the analysis; the model is routing and
      // phrasing, not deriving.
      reasoning_effort: 'low',
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`model call failed (${res.status}): ${body.slice(0, 400)}`);
  }

  const data = await res.json();
  const choice = data.choices?.[0] ?? {};
  const msg = choice.message ?? {};
  const u = data.usage ?? {};

  return {
    content: msg.content ?? null,
    toolCalls: (msg.tool_calls ?? []).map((t: any) => ({
      id: t.id,
      name: t.function?.name,
      args: t.function?.arguments ?? '{}',
    })),
    usage: {
      input: u.prompt_tokens ?? 0,
      cached: u.prompt_tokens_details?.cached_tokens ?? 0,
      output: u.completion_tokens ?? 0,
    },
    finishReason: choice.finish_reason ?? 'stop',
  };
}
