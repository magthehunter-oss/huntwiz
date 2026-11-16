import React, { useEffect, useMemo, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Colors, SpeciesColor } from '../../../constants/Colors';
import { Rounded, Tabular, Type } from '../../../constants/Type';
import { Icon } from '../../../components/Icon';
import { HomeBrandHeader } from '../../../components/build17/HomeBrandHeader';
import { Build17Colors } from '../../../constants/Build17';
import { HomeForecast, HomeOutlook, ForecastUnavailable } from '../../../components/HomeForecast';
import { ServerWeatherWarning } from '../../../components/WindNote';
import { PhotoViewer } from '../../../components/PhotoViewer';
import {
  EmptyState,
  ListRow,
  Loading,
  surface,
} from '../../../components/ui';
import { useProperty } from '../../../lib/propertyStore';
import { useNow } from '../../../lib/useNow';
import { liveSits } from '../../../lib/outlook';
import { useDataset, usePipelineHealth, warmProperty } from '../../../lib/datasets';
import { buildSits, nextSit, forecastIssuedAt, ago, readinessExplanation } from '../../../lib/forecast';
import {
  captureTimeOf,
  describeDetection,
  formatCaptureTime,
  photoCacheKey,
  photoUrls,
} from '../../../lib/huntData';
import { WeatherBundle, clockOf, compassOf, moonSymbol, symbolForWeather } from '../../../lib/weather';

// Home leads with the verified general stand outlook; trips add hunter context.

/** The light selection haptic Tactile gave these tiles before the redesign, without its spring. */
const tap = () => { Haptics.selectionAsync().catch(() => {}); };

// Build 17 cards are local to Home; shared tools retain their existing theme.
const homeSurface = { ...surface, backgroundColor: Build17Colors.surface, borderRadius: 24 };

export default function HomeScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const now = useNow();
  const { fontScale } = useWindowDimensions();
  const { properties, selected, loading: propsLoading, error: propsError, select, reload } = useProperty();

  const forecasts = useDataset(selected, 'forecasts');
  const readiness = useDataset(selected, 'readiness');
  const weather = useDataset(selected, 'weather');
  const species = useDataset(selected, 'species');
  const feed = useDataset(selected, 'feed');
  const health = usePipelineHealth();

  const [urls, setUrls] = useState<Map<number, string>>(new Map());
  const [viewer, setViewer] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Sign the feed's photo URLs whenever the feed changes (cached per path).
  useEffect(() => {
    let current = true;
    setViewer(null);
    setUrls(new Map());
    if (feed.data) photoUrls(feed.data).then((u) => { if (current) setUrls(u); }).catch(() => {});
    return () => { current = false; };
  }, [feed.data]);

  // Load every other tab's data for this property in the background, once
  // Home's own requests have had the connection — so the first visit to
  // Movement, Map, Photos or Data paints instantly. Then the other property,
  // lighter, since the switcher is one tap away.
  useEffect(() => {
    if (!selected) return;
    const t1 = setTimeout(() => warmProperty(selected), 500);
    const t2 = setTimeout(() => {
      for (const p of properties) {
        if (p.slug !== selected.slug) warmProperty(p, ['forecasts', 'species', 'feed', 'weather']);
      }
    }, 2500);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [selected, properties]);

  async function onRefresh() {
    setRefreshing(true);
    await Promise.all([forecasts.refresh(), readiness.refresh(), weather.refresh(), species.refresh(), feed.refresh(), health.refresh(), outlook.refresh()]);
    setRefreshing(false);
  }

  const outlook = useDataset(selected, 'outlook');
  const weatherIssued = useDataset(selected, 'weatherIssued');
  const sits = useMemo(() => buildSits(forecasts.data ?? [], now), [forecasts.data, now]);
  const weekBest = Math.max(0, ...sits.map((s) => s.best.p));
  const upcoming = nextSit(sits);
  const outlookOnly = liveSits(outlook.data, now)[0];
  const issued = upcoming ? forecastIssuedAt((forecasts.data ?? []).filter((row) => row.sit_id === upcoming.id && row.stand_name === upcoming.best.stand_name)) : null;
  const [forecastRefreshing, setForecastRefreshing] = useState(false);
  async function refreshForecast() {
    setForecastRefreshing(true);
    try { await Promise.all([forecasts.refresh(), readiness.refresh(), outlook.refresh()]); } finally { setForecastRefreshing(false); }
  }

  const deer = species.data?.find((s) => s.stage1_category === 'deer');
  const bear = species.data?.find((s) => s.stage1_category === 'bear');
  // "This week vs last week" from one summary row. prior=0 happens for real
  // (ingestion gaps), so the delta is omitted rather than shown as infinite.
  const deerDelta =
    deer && deer.n_prior_7d > 0 ? Math.round(((deer.n_7d - deer.n_prior_7d) / deer.n_prior_7d) * 100) : null;

  // Pipeline freshness. TWO facts, on purpose: "synced" is about the pipeline,
  // "newest photo" is about the data. They came apart on 2026-08-21 — a cycle
  // ran ten hours through machine sleep, delivered nothing, and reported every
  // step OK — so a sync-only line read as healthy over ten-hour-old data.
  const sync = (() => {
    const h = health.data;
    if (!h?.last_cycle_at) return null;
    const stale = (Date.now() - Date.parse(h.last_cycle_at)) / 60000 > 60;
    let newest: string | null = null;
    if (h.newest_capture_at) {
      const t = new Date(h.newest_capture_at);
      newest = t.toDateString() === new Date().toDateString()
        ? t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
        : t.toLocaleDateString([], { month: 'short', day: 'numeric' });
    }
    return { stale, label: ago(h.last_cycle_at), newest, failed: h.steps_failed ?? 0 };
  })();

  const feedRows = feed.data ?? [];

  return (
    <View style={styles.root}>
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + 72 }}
        scrollIndicatorInsets={{ bottom: insets.bottom + 49 }}
        contentInsetAdjustmentBehavior="never"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Build17Colors.text} progressViewOffset={insets.top} />}
      >
        <HomeBrandHeader
          topInset={insets.top}
          properties={properties}
          selected={selected}
          onSelect={select}
          onSettings={() => router.push('/settings')}
        />

        <View style={styles.body}>
          {propsLoading && properties.length === 0 && <Loading />}
          {!propsLoading && propsError && properties.length === 0 && (
            <EmptyState icon="alert-circle-outline" title="Couldn't load your properties" body={propsError} action="Try again" onAction={reload} />
          )}
          {!propsLoading && !propsError && properties.length === 0 && (
            <EmptyState
              icon="lock-closed-outline"
              title="No property access yet"
              body="Your account exists but hasn't been added to a property. Once it is, everything appears here."
            />
          )}

          {selected && (
            <>
              <HomeSection title="Where to hunt next" />
              {forecasts.loading ? (
                <View style={[homeSurface, styles.pad]} accessibilityLiveRegion="polite">
                  <Text style={[Type.body, { color: Build17Colors.muted }]}>Loading forecast…</Text>
                </View>
              ) : upcoming ? (
                <>
                  <HomeForecast sit={upcoming} weekBest={weekBest} issuedAt={issued} outlook={outlook.data} outlookLoading={outlook.loading} onPress={() => router.push('/forecast')}
                    onMap={(stand, sit) => router.push({ pathname: '/map', params: { stand, sit, property: selected.slug } })} />
                  {forecasts.error && <Text style={styles.status}>Couldn't refresh the forecast. Showing the previously loaded forecast.</Text>}
                  <ServerWeatherWarning issuedAt={weatherIssued.data} />
                </>
              ) : outlookOnly && outlook.data ? (
                <HomeOutlook sit={outlookOnly} computedAt={outlook.data.computedAt} timezone={selected.timezone}
                  windSource={outlook.data.windSource} windAt={outlook.data.windIssuedAt}
                  onMap={(stand, sit) => router.push({ pathname: '/map', params: { stand, sit, property: selected.slug } })} />
              ) : (
                <ForecastUnavailable
                  explanation={readinessExplanation(readiness.data)}
                  onRetry={refreshForecast}
                  retrying={forecastRefreshing}
                />
              )}

              {/* ===== Hunting plan — separate from the movement forecast above ===== */}
              <Pressable onPress={() => { tap(); router.push('/planner'); }} style={({ pressed }) => [styles.ask, pressed && styles.pressed]} accessibilityRole="button" accessibilityLabel="Hunt Planner: plan who sits where for a trip">
                <View style={styles.askIcon}>
                  <Icon sf="calendar" fallback="calendar-outline" size={17} color={Build17Colors.background} weight="semibold" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[Type.headline, { color: Build17Colors.text }]}>Hunt Planner</Text>
                  <Text style={[Type.subhead, { color: Build17Colors.muted }]}>
                    Plan who sits where for a trip, using the latest information
                  </Text>
                </View>
                <Icon sf="chevron.right" fallback="chevron-forward" size={13} color={Build17Colors.muted} weight="semibold" />
              </Pressable>

              <HomeSection title="Current conditions" style={styles.gap} />
              <Conditions weather={weather.data} error={weather.error} loading={weather.loading} />

              {/* ===== Ask ===== */}
              <Pressable onPress={() => { tap(); router.push('/ai'); }} style={({ pressed }) => [styles.ask, pressed && styles.pressed]} accessibilityRole="button" accessibilityLabel="Ask Hunt Wizard about deer activity and camera observations">
                <View style={styles.askIcon}>
                  <Icon sf="sparkles" fallback="sparkles" size={17} color={Build17Colors.background} weight="semibold" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[Type.headline, { color: Build17Colors.text }]}>Ask Hunt Wizard</Text>
                  <Text style={[Type.subhead, { color: Build17Colors.muted }]}>
                    Explore deer activity and camera observations
                  </Text>
                </View>
                <Icon sf="chevron.right" fallback="chevron-forward" size={13} color={Build17Colors.muted} weight="semibold" />
              </Pressable>

              {/* ===== This week ===== */}
              <HomeSection title="Photos this week" action="Insights" onAction={() => router.push('/data')} style={styles.gap} />
              <View style={[styles.stats, fontScale > 1.3 && { flexDirection: 'column' }]}>
                <Stat
                  value={deer?.n_7d}
                  label="Deer"
                  color={SpeciesColor.deer}
                  sub={deerDelta == null ? undefined : `${deerDelta >= 0 ? '↑' : '↓'} ${Math.abs(deerDelta)}% vs last week`}
                  subColor={deerDelta == null ? undefined : deerDelta >= 0 ? Colors.positive : Colors.negative}
                  onPress={() => router.push('/photos')}
                />
                <Stat value={deer?.buck_7d} label="Bucks" color={Build17Colors.text} onPress={() => router.push('/data')} />
                <Stat value={bear?.n_7d} label="Bears" color={SpeciesColor.bear} onPress={() => router.push('/photos')} />
              </View>

              {/* ===== Latest photos ===== */}
              <HomeSection title="Latest photos" action="See All" onAction={() => router.push('/photos')} style={styles.gap} />
              {feed.loading ? (
<View style={[homeSurface, styles.pad]}><Text style={[Type.body, { color: Build17Colors.text }]}>Loading photos…</Text></View>
              ) : feedRows.length === 0 ? (
                <View style={[homeSurface, styles.pad]}>
                  <Text style={[Type.subhead, { color: Build17Colors.muted }]}>{feed.error ? 'Photos unavailable.' : 'No recent deer or bear photos to show.'}</Text>
                </View>
              ) : (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  style={styles.stripWrap}
                  contentContainerStyle={styles.strip}
                  decelerationRate="fast"
                  snapToInterval={150 * Math.max(1, fontScale) + 10}
                >
                  {feedRows.map((d, i) => {
                    const url = urls.get(d.id);
                    return (
                      <Pressable key={d.id} onPress={() => setViewer(i)} style={[styles.thumbCard, { width: 150 * Math.max(1, fontScale) }]} accessibilityRole="button" accessibilityLabel={`${describeDetection(d)}, ${d.resolved_camera_code ?? 'unknown camera'}, ${formatCaptureTime(captureTimeOf(d))}`} accessibilityHint="Opens photo viewer">
                        <View style={[styles.thumb, { width: '100%' }]}>
                          {url ? (
                            <Image
                              source={{ uri: url, cacheKey: photoCacheKey(d) }}
                              style={StyleSheet.absoluteFill}
                              contentFit="cover"
                            />
                          ) : <Text style={[Type.subhead, styles.previewLabel]}>Preview not loaded</Text>}
                        </View>
                        <Text style={[Type.subhead, { color: Build17Colors.text, fontWeight: '600', marginTop: 8 }]}>
                          {describeDetection(d)}
                        </Text>
                        <Text style={[Type.subhead, { color: Build17Colors.muted }]}>
                          {d.resolved_camera_code ?? 'Unknown'} · {formatCaptureTime(captureTimeOf(d)).split(' · ')[1] ?? ''}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              )}

              {sync && (
                <View style={styles.syncRow}>
                  <Text style={[Type.subhead, { color: Build17Colors.muted, flex: 1 }]}>
                    Photo service · last checked {sync.label}
                    {sync.newest ? ` · latest photo across all properties: ${sync.newest}` : ''}
                    {sync.stale ? '. Updates may be delayed.' : sync.failed > 0 ? '. Some updates are delayed.' : ''}
                  </Text>
                </View>
              )}

              {/* ===== More ===== */}
              <View style={[homeSurface, { marginTop: 28 }]}>
                <ListRow
                  title="Cameras & Stands"
                  icon="video.fill"
                  iconFallback="videocam"
                  iconColor={Build17Colors.action}
                  onPress={() => router.push('/cameras')}
                />
                <ListRow
                  title="Add Photos"
                  subtitle="Moultrie or other photos saved to your phone"
                  icon="plus"
                  iconFallback="add"
                  iconColor={Build17Colors.action}
                  onPress={() => router.push('/upload')}
                />
                <ListRow
                  title="Settings"
                  icon="gearshape.fill"
                  iconFallback="settings"
                  iconColor={Build17Colors.muted}
                  onPress={() => router.push('/settings')}
                  last
                />
              </View>
            </>
          )}
        </View>
      </ScrollView>

      <PhotoViewer items={feedRows} urls={urls} index={viewer} onClose={() => setViewer(null)} />
    </View>
  );
}

/** Home-only heading keeps targets and large text flexible without restyling other tabs. */
function HomeSection({ title, action, onAction, style }: {
  title: string;
  action?: string;
  onAction?: () => void;
  style?: React.ComponentProps<typeof View>['style'];
}) {
  return (
    <View style={[styles.section, style]}>
      <Text style={[Type.title3, { flexShrink: 1, color: Build17Colors.text }]} accessibilityRole="header">{title}</Text>
      {action && onAction && <Pressable accessibilityRole="button" accessibilityLabel={`${action}: ${title}`} onPress={onAction} style={styles.sectionAction}><Text style={[Type.body, { color: Build17Colors.action }]}>{action}</Text></Pressable>}
    </View>
  );
}

function Conditions({ weather, error, loading }: {
  weather: WeatherBundle | undefined;
  error: string | null;
  loading: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  if (!weather) {
    return (
      <View style={[homeSurface, styles.pad]}>
        <Text style={[Type.body, { color: Build17Colors.muted }]}>{loading ? 'Loading weather…' : 'Weather unavailable.'}</Text>
      </View>
    );
  }
  const cur = weather.current;
  const today = weather.daily[0];
  const sym = symbolForWeather(today?.weatherCode ?? null);
  const d3 = cur.pressureDelta3h;
  const trend = d3 == null ? 'Unknown' : d3 < -1 ? 'Falling' : d3 > 1 ? 'Rising' : 'Steady';
  return (
    <View style={homeSurface}>
      <View style={styles.wxTop}>
        <View style={{ flex: 1 }}>
          <Text style={[Rounded, styles.temp]}>{Math.round(cur.tempF)}°</Text>
          {today ? (
            <Text style={[Type.subhead, Tabular, { color: Build17Colors.muted }]}>
              H:{Math.round(today.tempMaxF)}°  L:{Math.round(today.tempMinF)}°
            </Text>
          ) : null}
        </View>
        {today?.weatherCode != null && fontScale <= 1.3 && <Icon
          sf={!cur.isDay && today.weatherCode <= 1 ? 'moon.stars.fill' : sym.sf}
          fallback={sym.fallback}
          size={40}
          color={Build17Colors.text}
        />}
      </View>
      <View style={styles.wxGrid}>
        <Metric
          icon="wind"
          fallback="flag-outline"
          label="Wind"
          value={`${Math.round(cur.windMph)} mph`}
          sub={`from ${compassOf(cur.windDirDeg)}`}
        />
        <Metric
          icon={trend === 'Unknown' ? 'questionmark.circle' : trend === 'Falling' ? 'arrow.down.right' : trend === 'Rising' ? 'arrow.up.right' : 'arrow.right'}
          fallback="speedometer-outline"
          label="Pressure trend"
          value={trend}
          sub={`${Math.round(cur.pressureMb)} mb${d3 != null ? ` · ${d3 > 0 ? '+' : ''}${d3.toFixed(1)} in 3h` : ''}`}
          highlight={trend === 'Falling'}
        />
        {today ? (
          <Metric icon={moonSymbol(today.moonPhase)} fallback="moon-outline" label="Moon" value={today.moonLabel} sub={`${Math.round(cur.cloudCoverPct)}% cloud`} />
        ) : null}
        {today ? (
          <Metric icon="sunrise.fill" fallback="sunny-outline" label="Daylight" value={clockOf(today.sunrise)} sub={`sunset ${clockOf(today.sunset)}`} />
        ) : null}
      </View>
      <Text style={[Type.subhead, styles.weatherStatus]}>Weather fetched {ago(new Date(weather.fetchedAt).toISOString())}</Text>
      {error && <Text style={[Type.subhead, styles.weatherStatus]}>Couldn't refresh weather. Showing previously loaded conditions.</Text>}
    </View>
  );
}

function Metric({ icon, fallback, label, value, sub, highlight }: {
  icon: React.ComponentProps<typeof Icon>['sf'];
  fallback: React.ComponentProps<typeof Icon>['fallback'];
  label: string;
  value: string;
  sub: string;
  highlight?: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  return (
    <View style={[styles.metric, fontScale > 1.3 && { width: '100%' }]}>
      <View style={styles.metricHead}>
        <Icon sf={icon} fallback={fallback} size={16} color={Build17Colors.muted} weight="semibold" />
        <Text style={[Type.subhead, { color: Build17Colors.muted, fontWeight: '600', flexShrink: 1 }]}>{label}</Text>
      </View>
      <Text style={[Type.headline, { color: Build17Colors.text }, highlight && { color: Build17Colors.action }]}>{value}</Text>
      <Text style={[Type.subhead, { color: Build17Colors.muted }]}>{sub}</Text>
    </View>
  );
}

function Stat({ value, label, color, sub, subColor, onPress }: {
  value: number | null | undefined;
  label: string;
  color: string;
  sub?: string;
  subColor?: string;
  onPress?: () => void;
}) {
  return (
    <Pressable style={({ pressed }) => [homeSurface, styles.stat, pressed && styles.pressed]} onPress={onPress && (() => { tap(); onPress(); })} disabled={!onPress} accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={`${label} photos this week: ${value == null ? 'unknown' : value.toLocaleString()}${sub ? `. ${sub}` : ''}`}>
      <Text style={[Type.footnote, { color: Build17Colors.muted, fontWeight: '600' }]}>{label}</Text>
      <Text style={[Rounded, styles.statValue, { color }]}>{value == null ? '—' : value.toLocaleString()}</Text>
      {value == null && <Text style={[Type.subhead, { color: Build17Colors.muted }]}>Unknown</Text>}
      {sub ? <Text style={[Type.subhead, { color: subColor ?? Build17Colors.muted }]}>{sub}</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Build17Colors.background },

  body: { paddingHorizontal: 20 },
  gap: { marginTop: 24 },
  pad: { padding: 16 },

  ask: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, padding: 16, marginTop: 12, backgroundColor: Build17Colors.surface, borderRadius: 24, borderCurve: 'continuous' },
  askIcon: {
    width: 36,
    height: 36,
    borderRadius: 12,
    borderCurve: 'continuous',
    backgroundColor: Build17Colors.action,
    alignItems: 'center',
    justifyContent: 'center',
  },

  wxTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingTop: 14 },
  previewLabel: { color: Build17Colors.muted, padding: 12 },
  weatherStatus: { color: Build17Colors.muted, paddingHorizontal: 16, paddingBottom: 16 },
  temp: { fontSize: 52, lineHeight: 58, fontWeight: '300', color: Build17Colors.text },
  wxGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: Build17Colors.muted + '24',
  },
  metric: { width: '50%', paddingHorizontal: 16, paddingVertical: 11, gap: 1 },
  metricHead: { flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: 2 },

  syncRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 10, marginHorizontal: 4 },
  pressed: { opacity: 0.6 },
  status: { ...Type.subhead, color: Build17Colors.muted, marginTop: 12 },
  section: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 12 },
  sectionAction: { minHeight: 48, minWidth: 48, justifyContent: 'center' },

  stats: { flexDirection: 'row', gap: 10 },
  stat: { flex: 1, padding: 12, gap: 2, minHeight: 96 },
  statValue: { fontSize: 30, lineHeight: 36, fontWeight: '700' },

  stripWrap: { marginHorizontal: -20 },
  strip: { gap: 10, paddingHorizontal: 20 },
  thumbCard: { width: 150 },
  thumb: {
    width: 150,
    height: 112,
    borderRadius: 12,
    borderCurve: 'continuous',
    overflow: 'hidden',
    backgroundColor: Build17Colors.surface,
  },
});
