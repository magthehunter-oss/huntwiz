// Live + forecast weather, fetched client-side from Open-Meteo (no API key,
// free tier, and already the project's weather source of record — the
// pipeline's weather_hourly table is built from the same API, so the numbers
// agree with what the model will eventually train on).
//
// This exists because weather_forecast_hourly in Supabase is EMPTY — nothing
// populates it yet. Fetching directly from Open-Meteo is the honest way to put
// real forecast data on the Home/Forecast screens today without pretending the
// backend table has rows it doesn't.

import { parseOpenMeteoWind, type WindHourRow } from './windFreshness';

export interface CurrentWeather {
  tempF: number;
  windMph: number;
  windDirDeg: number;
  pressureMb: number;
  /** pressure now minus pressure 3h ago; the direction deer care about */
  pressureDelta3h: number | null;
  precipIn: number;
  cloudCoverPct: number;
  isDay: boolean;
}

export interface DailyForecast {
  date: string;          // YYYY-MM-DD
  tempMaxF: number;
  tempMinF: number;
  windMaxMph: number;
  precipProbPct: number | null;
  /** WMO weather interpretation code — see symbolForWeather. */
  weatherCode: number | null;
  sunrise: string;       // ISO local
  sunset: string;        // ISO local
  moonPhase: number;     // 0..1, 0=new 0.5=full — computed locally, not from the API
  moonLabel: string;
}

export interface WeatherBundle {
  current: CurrentWeather;
  daily: DailyForecast[];
  fetchedAt: number;
}

/**
 * Fraction of the synodic month at local noon of the given date, 0=new 0.5=full.
 * Conway-style approximation — worst case a few hours off, which is invisible
 * at the "Waxing Gibbous" label granularity the UI shows.
 */
export function moonPhase(date: Date): number {
  const synodic = 29.530588853;
  // A known new moon: 2000-01-06 18:14 UTC
  const ref = Date.UTC(2000, 0, 6, 18, 14, 0);
  const days = (date.getTime() - ref) / 86400_000;
  const phase = ((days % synodic) + synodic) % synodic;
  return phase / synodic;
}

export function moonLabel(phase: number): string {
  if (phase < 0.033 || phase >= 0.967) return 'New Moon';
  if (phase < 0.216) return 'Waxing Crescent';
  if (phase < 0.283) return 'First Quarter';
  if (phase < 0.466) return 'Waxing Gibbous';
  if (phase < 0.533) return 'Full Moon';
  if (phase < 0.716) return 'Waning Gibbous';
  if (phase < 0.783) return 'Last Quarter';
  return 'Waning Crescent';
}

/** ●◐○ family for compact display. */
export function moonGlyph(phase: number): string {
  if (phase < 0.033 || phase >= 0.967) return '🌑';
  if (phase < 0.216) return '🌒';
  if (phase < 0.283) return '🌓';
  if (phase < 0.466) return '🌔';
  if (phase < 0.533) return '🌕';
  if (phase < 0.716) return '🌖';
  if (phase < 0.783) return '🌗';
  return '🌘';
}

/**
 * SF Symbol (and Ionicons fallback) for a WMO weather code, the same families
 * Apple's Weather app uses. Multicolor-free on purpose: the app tints icons
 * itself so they sit in the brand palette.
 */
export function symbolForWeather(code: number | null): {
  sf: 'sun.max.fill' | 'cloud.sun.fill' | 'cloud.fill' | 'cloud.fog.fill' | 'cloud.drizzle.fill'
    | 'cloud.rain.fill' | 'cloud.heavyrain.fill' | 'cloud.snow.fill' | 'cloud.bolt.rain.fill';
  fallback: 'sunny' | 'partly-sunny' | 'cloudy' | 'rainy' | 'snow' | 'thunderstorm';
} {
  if (code == null) return { sf: 'cloud.sun.fill', fallback: 'partly-sunny' };
  if (code === 0) return { sf: 'sun.max.fill', fallback: 'sunny' };
  if (code <= 2) return { sf: 'cloud.sun.fill', fallback: 'partly-sunny' };
  if (code === 3) return { sf: 'cloud.fill', fallback: 'cloudy' };
  if (code === 45 || code === 48) return { sf: 'cloud.fog.fill', fallback: 'cloudy' };
  if (code >= 51 && code <= 57) return { sf: 'cloud.drizzle.fill', fallback: 'rainy' };
  if (code === 65 || code === 67 || code === 82) return { sf: 'cloud.heavyrain.fill', fallback: 'rainy' };
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return { sf: 'cloud.rain.fill', fallback: 'rainy' };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return { sf: 'cloud.snow.fill', fallback: 'snow' };
  if (code >= 95) return { sf: 'cloud.bolt.rain.fill', fallback: 'thunderstorm' };
  return { sf: 'cloud.fill', fallback: 'cloudy' };
}

/** "6:52 AM" from Open-Meteo's local ISO ("2026-09-27T06:52"), with no timezone math. */
export function clockOf(isoLocal: string): string {
  const m = /T(\d{2}):(\d{2})/.exec(isoLocal);
  if (!m) return isoLocal;
  const h = parseInt(m[1], 10);
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}

/** SF Symbols' own moon-phase glyphs (iOS 16+). */
export function moonSymbol(phase: number):
  | 'moonphase.new.moon' | 'moonphase.waxing.crescent' | 'moonphase.first.quarter'
  | 'moonphase.waxing.gibbous' | 'moonphase.full.moon' | 'moonphase.waning.gibbous'
  | 'moonphase.last.quarter' | 'moonphase.waning.crescent' {
  if (phase < 0.033 || phase >= 0.967) return 'moonphase.new.moon';
  if (phase < 0.216) return 'moonphase.waxing.crescent';
  if (phase < 0.283) return 'moonphase.first.quarter';
  if (phase < 0.466) return 'moonphase.waxing.gibbous';
  if (phase < 0.533) return 'moonphase.full.moon';
  if (phase < 0.716) return 'moonphase.waning.gibbous';
  if (phase < 0.783) return 'moonphase.last.quarter';
  return 'moonphase.waning.crescent';
}

export function compassOf(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
}

/**
 * The latest hourly wind, asked of Open-Meteo by the phone itself (see
 * lib/windFreshness.ts for why). Gives up after 8 s so a weak signal falls
 * back to the server's copy instead of holding a screen.
 */
export async function fetchWindLive(lat: number, lon: number): Promise<{ wind: WindHourRow[]; fetchedAt: string }> {
  const url =
    'https://api.open-meteo.com/v1/forecast' +
    `?latitude=${lat}&longitude=${lon}` +
    '&hourly=wind_speed_10m,wind_direction_10m&wind_speed_unit=mph&timezone=UTC&past_days=1&forecast_days=16';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`live wind fetch failed: ${res.status}`);
    const wind = parseOpenMeteoWind(await res.json());
    if (wind.length === 0) throw new Error('live wind fetch returned no hours');
    return { wind, fetchedAt: new Date().toISOString() };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchWeather(
  lat: number,
  lon: number,
  timezone = 'America/New_York',
): Promise<WeatherBundle> {
  const url =
    'https://api.open-meteo.com/v1/forecast' +
    `?latitude=${lat}&longitude=${lon}` +
    '&current=temperature_2m,wind_speed_10m,wind_direction_10m,surface_pressure,precipitation,cloud_cover,is_day' +
    '&hourly=surface_pressure' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,wind_speed_10m_max,precipitation_probability_max,sunrise,sunset' +
    '&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch' +
    `&timezone=${encodeURIComponent(timezone)}&forecast_days=7&past_hours=6`;

  const res = await fetch(url);
  if (!res.ok) throw new Error(`weather fetch failed: ${res.status}`);
  const j = await res.json();

  // 3h pressure delta from the hourly series: find the entry matching the
  // current time, look 3 back. past_hours=6 guarantees history exists.
  let delta: number | null = null;
  const hours: string[] = j.hourly?.time ?? [];
  const pressures: number[] = j.hourly?.surface_pressure ?? [];
  const nowIdx = hours.findIndex((t: string) => t >= j.current.time);
  if (nowIdx >= 3) delta = pressures[nowIdx] - pressures[nowIdx - 3];

  const daily: DailyForecast[] = (j.daily?.time ?? []).map((d: string, i: number) => {
    const phase = moonPhase(new Date(`${d}T12:00:00`));
    return {
      date: d,
      tempMaxF: j.daily.temperature_2m_max[i],
      tempMinF: j.daily.temperature_2m_min[i],
      windMaxMph: j.daily.wind_speed_10m_max[i],
      precipProbPct: j.daily.precipitation_probability_max?.[i] ?? null,
      weatherCode: j.daily.weather_code?.[i] ?? null,
      sunrise: j.daily.sunrise[i],
      sunset: j.daily.sunset[i],
      moonPhase: phase,
      moonLabel: moonLabel(phase),
    };
  });

  return {
    current: {
      tempF: j.current.temperature_2m,
      windMph: j.current.wind_speed_10m,
      windDirDeg: j.current.wind_direction_10m,
      pressureMb: j.current.surface_pressure,
      pressureDelta3h: delta,
      precipIn: j.current.precipitation,
      cloudCoverPct: j.current.cloud_cover,
      isDay: j.current.is_day === 1,
    },
    daily,
    fetchedAt: Date.now(),
  };
}
