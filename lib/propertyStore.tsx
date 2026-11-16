import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fetchProperties, Property } from './huntData';
import { supabase } from './supabase';
import { cacheGeneration, cacheKey, cachedFetch, peek, setCacheOwner } from './cache';

const STORAGE_KEY = '@huntwiz_selected_property';

interface PropertyState {
  properties: Property[];
  selected: Property | null;
  loading: boolean;
  /** Null on success; a human-readable message when the property list could not be loaded. */
  error: string | null;
  select: (slug: string) => void;
  reload: () => Promise<void>;
}

const Ctx = createContext<PropertyState>({
  properties: [],
  selected: null,
  loading: true,
  error: null,
  select: () => {},
  reload: async () => {},
});

// The property list is written into the screen cache under this key, so a cold
// launch (with the persisted cache hydrated) knows its properties before the
// network answers and every tab can paint immediately.
const PROPS_KEY = cacheKey('global', 'properties');

export const SELECTED_PROPERTY_KEY = STORAGE_KEY;

/**
 * `initialSlug` is the saved selection, read by the root layout during its
 * launch gate — so the first frame already shows the property the user left
 * on, instead of the first one alphabetically and then a switch.
 */
export function PropertyProvider({ children, initialSlug = null }: {
  children: React.ReactNode;
  initialSlug?: string | null;
}) {
  const [properties, setProperties] = useState<Property[]>(() => peek<Property[]>(PROPS_KEY) ?? []);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(initialSlug);
  const [loading, setLoading] = useState(() => peek<Property[]>(PROPS_KEY) === undefined);
  const [error, setError] = useState<string | null>(null);
  const userId = useRef<string | null | undefined>(undefined);

  const reload = useCallback(async () => {
    // The account this reload is FOR. If it changes while we wait (sign-out, or
    // another account signs in), the answer belongs to the previous account and
    // must not touch state — the cache already refuses to store it; this stops
    // it reaching the screen too.
    const gen = cacheGeneration();
    const stale = () => gen !== cacheGeneration();
    setError(null);
    try {
      const rows = await cachedFetch(PROPS_KEY, fetchProperties, { force: true });
      if (stale()) return;
      setProperties(rows);
      const saved = await AsyncStorage.getItem(STORAGE_KEY);
      if (stale()) return;
      // Fall back to the first visible property when the saved slug is one the
      // user can no longer see — otherwise every screen silently shows nothing.
      const stillVisible = saved && rows.some((p) => p.slug === saved);
      setSelectedSlug(stillVisible ? saved : rows[0]?.slug ?? null);
    } catch (e: any) {
      if (stale()) return;
      // Keep a cached list on a network failure; only an empty app shows the error.
      setError(e?.message ?? 'Could not load properties.');
    } finally {
      if (!stale()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // The property list is RLS-scoped to the signed-in user, so it is re-fetched
    // when the USER changes. Build 10 re-fetched on every auth event — including
    // the hourly TOKEN_REFRESHED and the INITIAL_SESSION that fires on subscribe —
    // and each re-fetch built new Property objects, which re-ran every mounted
    // screen's load effect and flashed their spinners. Keyed on user id now.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      const id = session?.user.id ?? null;
      // Ownership, not event names: the old `SIGNED_OUT || userId && changed`
      // test missed nobody -> someone (an expired session arrives as no
      // session, never SIGNED_OUT), so the next account inherited the last
      // one's cached rows. setCacheOwner clears on ANY change of account.
      if (setCacheOwner(id)) {
        setProperties([]);
        setSelectedSlug(null);
      }
      if (id === userId.current) return;
      userId.current = id;
      if (id) reload();
      else setLoading(false);
    });
    return () => subscription.unsubscribe();
  }, [reload]);

  const select = useCallback((slug: string) => {
    setSelectedSlug(slug);
    AsyncStorage.setItem(STORAGE_KEY, slug).catch(() => {});
  }, []);

  const selected = useMemo(
    () => properties.find((p) => p.slug === selectedSlug) ?? properties[0] ?? null,
    [properties, selectedSlug],
  );

  const value = useMemo(
    () => ({ properties, selected, loading, error, select, reload }),
    [properties, selected, loading, error, select, reload],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useProperty() {
  return useContext(Ctx);
}
