import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * A small stale-while-revalidate cache for screen data.
 *
 * THE PROBLEM IT SOLVES, measured: every screen refetched from scratch on mount
 * and again on every property switch, with nothing held between visits. The Data
 * screen alone issues six network round-trips, Map five, Home four. So switching
 * tabs — or toggling property — meant staring at a spinner while the same rows
 * were fetched again over a phone connection.
 *
 * The fix is not to fetch less; it is to stop *waiting* for fetches whose answer
 * is already known. The cached value is returned synchronously on the very first
 * render (no spinner, no flash of empty state) while a refresh runs in the
 * background and swaps in when it lands.
 *
 * BUILD 11 ADDITIONS, all aimed at the "tabs feel slow" complaint:
 *   1. PERSISTED. The store is written to AsyncStorage (debounced) and read back
 *      before the first screen renders, so a cold launch paints the last-known
 *      numbers instantly instead of starting empty. Stale entries still refresh
 *      behind the paint, exactly as in-memory ones do.
 *   2. SUBSCRIBABLE. A screen that is already mounted repaints when any other
 *      caller (a prefetch, another tab's pull-to-refresh) lands fresh data for
 *      one of its keys, instead of showing its own stale copy until revisited.
 *   3. `useCached` reads straight from the store, so its data can never belong
 *      to the previously selected property for a frame after a switch.
 *
 * WHY NOT react-query: this is ~150 lines with no invalidation graph, mutations,
 * devtools or suspense. A dependency plus refactoring every screen onto it would
 * be more risk and more code than the problem deserves.
 */

interface Entry {
  value: unknown;
  at: number;
  /** In-flight request, so two screens asking at once share one round-trip. */
  inflight?: Promise<unknown>;
}

const store = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();

/** Past this age a cached value is still SHOWN, but a refresh starts behind it. */
const STALE_AFTER_MS = 60_000;

// v3 records WHOSE rows these are. v2 did not, and two paths leaked one
// account's data into the next account's first frames on a shared phone:
//   * an expired session at launch arrives as "no session", never SIGNED_OUT,
//     so nothing cleared the persisted store before the next person signed in;
//   * a request in flight at sign-out landed afterwards and was written back
//     (and persisted) under the old user's access.
// The owner tag fixes the first, the generation counter the second.
const PERSIST_KEY = '@huntwiz_cache_v3';
const LEGACY_PERSIST_KEYS = ['@huntwiz_cache_v2'];
/** Persisted entries older than this are dropped at launch rather than painted. */
const PERSIST_MAX_AGE_MS = 7 * 86400_000;

/** The user id the store's rows were fetched as; null = nobody, nothing kept. */
let owner: string | null = null;
/** Bumped by every clear; a fetch started under an older generation is discarded. */
let generation = 0;
/** Bumped per key by invalidateKeys; a fetch of that key started earlier is discarded. */
const keyGen = new Map<string, number>();

/** The account generation: changes whenever the cache is cleared for an account change. */
export function cacheGeneration(): number {
  return generation;
}

export function cacheKey(propertySlug: string | null, dataset: string): string {
  return `${propertySlug ?? 'none'}:${dataset}`;
}

export function peek<T>(key: string): T | undefined {
  return store.get(key)?.value as T | undefined;
}

function notify(key: string) {
  listeners.get(key)?.forEach((cb) => cb());
}

function subscribe(key: string, cb: () => void): () => void {
  let set = listeners.get(key);
  if (!set) listeners.set(key, (set = new Set()));
  set.add(cb);
  return () => { set!.delete(cb); };
}

// ---------- persistence ----------

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersist() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    // Rows nobody owns are never written to disk.
    if (!owner) return;
    const entries: Record<string, { value: unknown; at: number }> = {};
    store.forEach((e, k) => {
      if (e.value !== undefined && e.at > 0) entries[k] = { value: e.value, at: e.at };
    });
    AsyncStorage.setItem(PERSIST_KEY, JSON.stringify({ owner, entries })).catch(() => {});
  }, 1500);
}

/**
 * Load the persisted store for `userId`. Called once, before the first screen
 * renders, AFTER the session is known: rows persisted by any other account (or
 * by nobody) are discarded, not painted.
 */
export async function hydrateCache(userId: string | null): Promise<void> {
  owner = userId;
  AsyncStorage.multiRemove(LEGACY_PERSIST_KEYS).catch(() => {});
  try {
    const raw = await AsyncStorage.getItem(PERSIST_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as {
      owner?: string | null;
      entries?: Record<string, { value: unknown; at: number }>;
    };
    if (!userId || parsed.owner !== userId || !parsed.entries) {
      AsyncStorage.removeItem(PERSIST_KEY).catch(() => {});
      return;
    }
    const cutoff = Date.now() - PERSIST_MAX_AGE_MS;
    for (const [k, e] of Object.entries(parsed.entries)) {
      // Never overwrite something fetched during this launch.
      if (e && e.at > cutoff && !store.has(k)) store.set(k, { value: e.value, at: e.at });
    }
  } catch {
    // A corrupt cache is only a slower first paint; never a reason to fail launch.
  }
}

/** Drop everything, in memory and on disk. On sign-out — the next user must not see these rows. */
export function clearCache(): void {
  generation += 1;
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
  const keys = [...store.keys()];
  store.clear();
  AsyncStorage.removeItem(PERSIST_KEY).catch(() => {});
  // Mounted screens read the store on render; make them render now, empty,
  // instead of holding the previous account's rows until something else moves.
  keys.forEach(notify);
}

/**
 * Declare whose session the cache now serves. Any change of account — including
 * nobody -> someone, which no SIGNED_OUT event ever covers — clears it.
 * Returns true when it cleared, so callers can reset state derived from it.
 */
export function setCacheOwner(userId: string | null): boolean {
  if (userId === owner) return false;
  clearCache();
  owner = userId;
  return true;
}

/** Drop everything for one property — used when data is known to have changed. */
export function invalidateProperty(propertySlug: string): void {
  for (const key of [...store.keys()]) {
    if (key.startsWith(`${propertySlug}:`)) store.delete(key);
  }
  schedulePersist();
}

/**
 * Throw away specific keys because their inputs changed (a stand marked unsafe).
 * Requests for them already in flight are DISCARDED when they land — they began
 * before the change, and letting them store their result would put the old
 * answer back (a stand just made unavailable would reappear). Mounted screens
 * re-render empty; the caller starts the refetch.
 */
export function invalidateKeys(keys: string[]): void {
  for (const k of keys) {
    keyGen.set(k, (keyGen.get(k) ?? 0) + 1);
    store.delete(k);
    notify(k);
  }
  schedulePersist();
}

// ---------- fetching ----------

/**
 * Fetch through the cache. Shares in-flight requests so a screen mounting twice
 * (or two screens wanting the same dataset) does not double-fetch.
 */
export async function cachedFetch<T>(
  key: string,
  fetcher: () => Promise<T>,
  { force = false, staleAfterMs = STALE_AFTER_MS }: { force?: boolean; staleAfterMs?: number } = {},
): Promise<T> {
  const hit = store.get(key);
  if (!force && hit?.inflight) return hit.inflight as Promise<T>;
  if (!force && hit && hit.value !== undefined && Date.now() - hit.at < staleAfterMs) {
    return hit.value as T;
  }

  const gen = generation;
  const kgen = keyGen.get(key) ?? 0;
  const superseded = () => gen !== generation || (keyGen.get(key) ?? 0) !== kgen;
  const inflight = fetcher()
    .then((value) => {
      // Started before a clear (a sign-out or account switch) or before this key
      // was invalidated: the caller gets its answer, but the store and disk never do.
      if (superseded()) return value;
      store.set(key, { value, at: Date.now() });
      notify(key);
      schedulePersist();
      return value;
    })
    .catch((e) => {
      if (superseded()) throw e;
      // Keep the last good value on failure rather than blanking the screen —
      // stale data beats an error state for something that refreshes anyway.
      if (hit && hit.value !== undefined) store.set(key, { value: hit.value, at: hit.at });
      else store.delete(key);
      throw e;
    });

  store.set(key, { value: hit?.value, at: hit?.at ?? 0, inflight });
  return inflight as Promise<T>;
}

/** Warm a key without caring about the result — for prefetching. */
export function prefetch<T>(key: string, fetcher: () => Promise<T>, staleAfterMs?: number): void {
  cachedFetch(key, fetcher, { staleAfterMs }).catch(() => {});
}

export interface Cached<T> {
  data: T | undefined;
  /** True only when there is nothing cached to show yet. */
  loading: boolean;
  error: string | null;
  /** Force a fresh fetch, bypassing the cache. For pull-to-refresh. */
  refresh: () => Promise<void>;
}

/**
 * Screen-facing hook. `data` is read from the store on every render, so it is
 * populated on the first render whenever a cached (or persisted) value exists —
 * which is what removes the perceived lag — and always matches `key`.
 */
export function useCached<T>(key: string | null, fetcher: () => Promise<T>, staleAfterMs?: number): Cached<T> {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);

  // Kept in a ref so an inline fetcher closure (a new identity every render)
  // does not retrigger the effect.
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => (key ? subscribe(key, bump) : undefined), [key]);

  const run = useCallback(async (force: boolean) => {
    if (!key) return;
    try {
      await cachedFetch<T>(key, () => fetcherRef.current(), { force, staleAfterMs });
      if (mounted.current) setError((e) => (e?.key === key ? null : e));
    } catch (e: any) {
      if (mounted.current) setError({ key, message: e?.message ?? 'Could not load.' });
    } finally {
      if (mounted.current) bump();
    }
  }, [key, staleAfterMs]);

  useEffect(() => { run(false); }, [run]);

  const refresh = useCallback(() => run(true), [run]);

  const data = key ? peek<T>(key) : undefined;
  const err = key && error?.key === key ? error.message : null;
  return { data, loading: !!key && data === undefined && !err, error: err, refresh };
}
