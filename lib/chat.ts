import { supabase } from './supabase';

// Every chat query lives here, same convention as lib/huntData.ts — screens call
// these, they do not build queries of their own.
//
// The tables are behind RLS keyed on BOTH `user_id = auth.uid()` and membership
// in property_members, so an empty result means "not yours" at least as often as
// it means "nothing here". The screen says so rather than rendering a blank.

export interface ChatThread {
  id: string;
  property_slug: string;
  title: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChatMessage {
  id: number;
  thread_id: string;
  role: 'user' | 'assistant';
  content: { text?: string };
  /** Which tools ran for an assistant turn, and whether each succeeded. Null on
   *  user turns. The single most useful column when an answer looks wrong — it
   *  separates "the model misread the data" from "the tool handed it the wrong
   *  data", which is otherwise unanswerable after the fact. */
  tool_trace: { tool: string; ok: boolean; error?: string; args?: Record<string, unknown> }[] | null;
  created_at: string;
}

/** What the Edge Function returns for one question. */
export interface ChatReply {
  thread_id: string;
  answer: string;
  tools_used: string[];
  usage: {
    input_tokens: number;
    cached_input_tokens: number;
    output_tokens: number;
    cost_usd: number;
  };
}

/** Returned instead of an answer when a spend gate is hit. Not an error — the
 *  screen shows it as a message, because it is one. */
export interface ChatRefusal {
  refusal: string;
  quota?: Record<string, number>;
}

export interface ChatQuota {
  questions_today: number;
  user_month_usd: number;
  global_month_usd: number;
}

/**
 * Ask a question.
 *
 * Goes through `functions.invoke`, which attaches the current session's JWT
 * automatically — that token is what the function uses to build its database
 * client, so the caller's RLS policies apply to every tool query it runs. The
 * OpenAI key never leaves the server: it is a function secret, deliberately not
 * in `Constants.expoConfig.extra`, which is baked into the binary and trivially
 * extractable.
 */
export async function askProperty(
  propertySlug: string,
  message: string,
  threadId: string | null,
): Promise<ChatReply | ChatRefusal> {
  const { data, error } = await supabase.functions.invoke('chat', {
    body: { property_slug: propertySlug, message, thread_id: threadId },
  });

  // A gate refusal comes back as HTTP 429 with a body worth showing, but
  // functions.invoke surfaces any non-2xx as an error and puts the body out of
  // easy reach. Read it off the response before falling back to a generic
  // message, or the user sees "something went wrong" when the real answer is
  // "you have hit today's limit".
  if (error) {
    const ctxRes = (error as any)?.context;
    if (ctxRes && typeof ctxRes.json === 'function') {
      try {
        const parsed = await ctxRes.json();
        if (parsed?.refusal) return parsed as ChatRefusal;
        if (parsed?.error) throw new Error(parsed.error);
      } catch (inner) {
        if (inner instanceof Error && inner.message) throw inner;
      }
    }
    throw error;
  }

  if (data?.refusal) return data as ChatRefusal;
  return data as ChatReply;
}

export function isRefusal(r: ChatReply | ChatRefusal): r is ChatRefusal {
  return (r as ChatRefusal).refusal !== undefined;
}

export async function fetchThreads(propertySlug: string): Promise<ChatThread[]> {
  const { data, error } = await supabase
    .from('chat_threads')
    .select('id, property_slug, title, created_at, updated_at')
    .eq('property_slug', propertySlug)
    .order('updated_at', { ascending: false })
    .limit(30);
  if (error) throw error;
  return data ?? [];
}

export async function fetchMessages(threadId: string): Promise<ChatMessage[]> {
  const { data, error } = await supabase
    .from('chat_messages')
    .select('id, thread_id, role, content, tool_trace, created_at')
    .eq('thread_id', threadId)
    .order('created_at');
  if (error) throw error;
  return (data ?? []) as ChatMessage[];
}

/**
 * Today's question count and this month's spend.
 *
 * An RPC rather than a view because the monthly ceiling is a sum over EVERY
 * member's usage, and no RLS-scoped view can compute that — the function is
 * `security definer` and returns aggregates only, never another user's rows.
 */
export async function fetchChatQuota(): Promise<ChatQuota | null> {
  const { data, error } = await supabase.rpc('chat_quota').single();
  if (error) throw error;
  return (data as ChatQuota) ?? null;
}

/** "12 of 100 today · $2.14 this month" — the Settings line. */
export function describeQuota(q: ChatQuota, dailyLimit = 100): string {
  const spend = Number(q.global_month_usd ?? 0);
  return `${q.questions_today} of ${dailyLimit} today · $${spend.toFixed(2)} this month`;
}
