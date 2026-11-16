import { Cached, cacheKey, invalidateKeys, prefetch, useCached } from './cache';
import {
  GALLERY_SPECIES,
  Property,
  fetchCameraSummaries,
  fetchCameras,
  fetchDetections,
  fetchForecastSkill,
  fetchForecasts,
  fetchHerdEstimate,
  fetchHourBuckets,
  fetchMapFeatures,
  fetchMonthBuckets,
  fetchPipelineHealth,
  fetchReadiness,
  fetchSpeciesSummaries,
  fetchStands,
  fetchWeatherIssuedAt,
} from './huntData';
import { fetchOutlook } from './outlook';
import { fetchStandSettings } from './plannerData';
import { fetchWeather } from './weather';

// Every per-property dataset a tab reads, in ONE registry, so that:
//   * each dataset has exactly one cache key and one fetcher — two screens can
//     never cache the same rows under different names and fetch them twice;
//   * `warmProperty` can load everything a user is about to look at while they
//     are still reading Home, which is what makes the first visit to each tab
//     instant rather than only the second.

const DATASETS = {
  forecasts: (p: Property) => fetchForecasts(p.slug),
  /** Why the forecast is or isn't there (app_property_readiness). */
  readiness: (p: Property) => fetchReadiness(p.slug),
  weather: (p: Property) =>
    p.latitude != null && p.longitude != null
      ? fetchWeather(p.latitude, p.longitude, p.timezone)
      : Promise.reject(new Error('This property has no coordinates for weather.')),
  species: (p: Property) => fetchSpeciesSummaries(p.slug),
  cameras: (p: Property) => fetchCameraSummaries(p.slug),
  cameraCodes: (p: Property) => fetchCameras(p.slug),
  hourBuckets: (p: Property) => fetchHourBuckets(p.slug),
  months: (p: Property) => fetchMonthBuckets(p.slug),
  stands: (p: Property) => fetchStands(p.slug),
  mapFeatures: (p: Property) => fetchMapFeatures(p.slug),
  herd: (p: Property) => fetchHerdEstimate(p.slug),
  skill: (p: Property) => fetchForecastSkill(p.slug),
  /** When the server's newest weather forecast was issued (the camera forecast's weather). */
  weatherIssued: (p: Property) => fetchWeatherIssuedAt(p.slug),
  /** Owner-entered stand setup (availability, walk-in direction, facing lanes) — shared with the planner. */
  standSettings: (p: Property) => fetchStandSettings(p.slug),
  /** Stand scores (planner scoring, any-deer goal) for the coming week. Heavy: see lib/outlook.ts. */
  outlook: (p: Property) => fetchOutlook(p),
  /** Newest photos of deer and bear that actually have an image — Home's strip. */
  feed: (p: Property) =>
    fetchDetections({ propertySlug: p.slug, categories: GALLERY_SPECIES, withPhoto: true, limit: 12 }),
};

export type DatasetName = keyof typeof DATASETS;
type ValueOf<K extends DatasetName> = Awaited<ReturnType<(typeof DATASETS)[K]>>;

/** Datasets that are expensive to build keep a longer freshness window than the 60 s default. */
const STALE_MS: Partial<Record<DatasetName, number>> = { outlook: 10 * 60_000 };

export function useDataset<K extends DatasetName>(property: Property | null, name: K): Cached<ValueOf<K>> {
  return useCached<ValueOf<K>>(
    property ? cacheKey(property.slug, name) : null,
    () => DATASETS[name](property!) as Promise<ValueOf<K>>,
    STALE_MS[name],
  );
}

/** Pipeline freshness is global, not per property. */
export function usePipelineHealth() {
  return useCached(cacheKey('global', 'health'), fetchPipelineHealth);
}

/**
 * Load every tab's data for a property in the background. Fire-and-forget:
 * prefetch swallows its own errors, and shares any request a screen has
 * already started.
 */
export function warmProperty(property: Property, only?: DatasetName[]): void {
  const names = only ?? (Object.keys(DATASETS) as DatasetName[]);
  for (const name of names) {
    const fetcher = DATASETS[name] as (p: Property) => Promise<unknown>;
    prefetch(cacheKey(property.slug, name), () => fetcher(property), STALE_MS[name]);
  }
}

const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Stand setup changed (a stand marked unavailable or unsafe). Drops the stored
 * setup and every score built from it AT ONCE — stale answers must not stay on
 * screen, and requests already in flight are discarded when they land (see
 * invalidateKeys) — then reloads both in the background after a short pause, so
 * a run of quick taps costs one slow reload, not one per tap.
 */
export function refreshPlannerInputs(property: Property): void {
  invalidateKeys([cacheKey(property.slug, 'standSettings'), cacheKey(property.slug, 'outlook')]);
  const pending = refreshTimers.get(property.slug);
  if (pending) clearTimeout(pending);
  refreshTimers.set(property.slug, setTimeout(() => {
    refreshTimers.delete(property.slug);
    warmProperty(property, ['standSettings', 'outlook']);
  }, 1200));
}
