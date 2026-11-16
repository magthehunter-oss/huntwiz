import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { Colors, SpeciesColor } from '../../../constants/Colors';
import { Rounded, Tabular, Type } from '../../../constants/Type';
import { AreaChart } from '../../../components/AreaChart';
import { Icon } from '../../../components/Icon';
import { WhereToHuntCard } from '../../../components/WhereToHunt';
import { ServerWeatherWarning } from '../../../components/WindNote';
import { rankSit, standLabel, type PropertyOutlook } from '../../../lib/outlook';
import { scoreColor } from '../../../components/StandScore';
import { propertyMenuItem } from '../../../components/headerItems';
import {
  Card,
  ContextLine,
  EmptyState,
  ListRow,
  Meter,
  SectionHeader,
  Segmented,
  Shimmer,
  surface,
} from '../../../components/ui';
import { useProperty } from '../../../lib/propertyStore';
import { useNow } from '../../../lib/useNow';
import { useDataset } from '../../../lib/datasets';
import {
  DayOutlook,
  Sit,
  ago,
  buildDays,
  buildSits,
  dayName,
  forecastIssuedAt,
  movementCurve,
  nextSit,
  pct,
  sitShort,
  strength,
  weekdayShort,
} from '../../../lib/forecast';
import { DailyForecast, symbolForWeather } from '../../../lib/weather';

// Movement, rebuilt around the owner's build-10 feedback:
//   "the highlight should be 'Where to hunt', I feel like I have to scroll
//    down to find that" — it is now the first thing on the screen;
//   "I want actual forecast movements ... where's the damn forecast?" — the
//    model's 7-day output is laid out the way Weather lays out its 10-day:
//    one row per day, morning and evening ratings side by side, plus the hourly
//    predicted-movement curve behind them;
//   "Turkey tab is irrelevant right now, only have deer and bear" — the
//    historical patterns below offer exactly those two.
//
// THE RATING IS A SIT PROBABILITY, NOT A DEER COUNT, and that is a measured
// choice rather than a stylistic one. Deer events are rare per camera-hour: 0
// in 98.3% of the ~323k hours in the corpus, and never more than 2. Summed
// across a whole dawn or dusk sit the same rates become "about a 1-in-3 chance
// a deer walks past", which a hunter can act on. That is sit_p_any, computed
// server-side in run_forecast.py so the app never re-derives it.

type PatternSpecies = 'deer' | 'bear';
const PATTERN_SPECIES: { key: PatternSpecies; label: string }[] = [
  { key: 'deer', label: 'Deer' },
  { key: 'bear', label: 'Bear' },
];

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function hourLabel(h: number): string {
  if (h === 0) return '12 AM';
  if (h < 12) return `${h} AM`;
  if (h === 12) return '12 PM';
  return `${h - 12} PM`;
}

export default function MovementScreen() {
  const router = useRouter();
  const now = useNow();
  const { properties, selected, select, loading: propsLoading } = useProperty();
  const forecasts = useDataset(selected, 'forecasts');
  const weather = useDataset(selected, 'weather');
  const buckets = useDataset(selected, 'hourBuckets');
  const cams = useDataset(selected, 'cameras');
  const stands = useDataset(selected, 'stands');
  const outlook = useDataset(selected, 'outlook');
  const weatherIssued = useDataset(selected, 'weatherIssued');

  const [picked, setPicked] = useState<string | null>(null);
  const [species, setSpecies] = useState<PatternSpecies>('deer');
  const [showHow, setShowHow] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const scrollRef = useRef<ScrollView>(null);

  const rows = useMemo(() => forecasts.data ?? [], [forecasts.data]);
  const sits = useMemo(() => buildSits(rows, now), [rows, now]);
  const days = useMemo(() => buildDays(sits).slice(0, 7), [sits]);
  const weekBest = useMemo(() => Math.max(0, ...sits.map((s) => s.best.p)), [sits]);
  const current = sits.find((s) => s.id === picked) ?? nextSit(sits);
  useEffect(() => { setPicked(null); }, [selected?.slug]);
  const issued = forecastIssuedAt(rows);

  const weatherByDate = useMemo(() => {
    const m = new Map<string, DailyForecast>();
    for (const d of weather.data?.daily ?? []) m.set(d.date, d);
    return m;
  }, [weather.data]);

  const cameraOfStand = useMemo(() => {
    const m = new Map<string, string | null>();
    for (const s of stands.data ?? []) m.set(s.stand_name, s.camera_code);
    return m;
  }, [stands.data]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([forecasts.refresh(), weather.refresh(), buckets.refresh(), cams.refresh(), stands.refresh(), outlook.refresh()]);
    setRefreshing(false);
  }, [forecasts, weather, buckets, cams, stands, outlook]);

  const pickSit = useCallback((sit: Sit) => {
    Haptics.selectionAsync().catch(() => {});
    setPicked(sit.id);
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  }, []);

  // ---- predicted movement, hourly across the horizon ----
  const curveChart = useMemo(() => {
    const curve = movementCurve(rows);
    if (curve.length < 12) return null;
    const idx = new Map(curve.map((p, i) => [p.hour, i]));
    const bands: { from: number; to: number; color: string }[] = [];
    for (const s of sits) {
      const from = idx.get(s.start);
      const to = idx.get(s.end);
      if (from != null && to != null) {
        bands.push({ from, to, color: s.kind === 'dawn' ? Colors.tint + '26' : Colors.positive + '22' });
      }
    }
    // A day label under each local noon.
    const labels: { at: number; text: string }[] = [];
    curve.forEach((p, i) => {
      const d = new Date(p.hour);
      if (d.getHours() === 12 && i > 2 && i < curve.length - 3) labels.push({ at: i, text: DAY_SHORT[d.getDay()] });
    });
    const now = Date.now();
    const marker = curve.findIndex((p) => Date.parse(p.hour) + 3600_000 > now);
    return { data: curve.map((p) => p.value), bands, labels, marker };
  }, [rows, sits]);

  // ---- historical patterns (measured, not forecast) ----
  const pattern = useMemo(() => {
    const hourTotals = new Array<number>(24).fill(0);
    for (const b of buckets.data ?? []) {
      if (b.stage1_category === species) hourTotals[b.hour_of_day] += b.n;
    }
    const total = hourTotals.reduce((a, b) => a + b, 0);
    const peaks = hourTotals
      .map((n, h) => ({ h, n }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n)
      .slice(0, 2)
      .map((x) => x.h);
    return { hourTotals, total, peaks };
  }, [buckets.data, species]);

  // "Where they're showing up LATELY" — the owner's correction of the all-time
  // list ("I know this already. I want to know where they are at recently").
  // app_camera_summary windows only deer, so bear stays all-time and says so.
  const whereLately = useMemo(() => {
    const list = cams.data ?? [];
    if (species === 'deer') {
      const any7 = list.some((c) => c.deer_7d > 0);
      const key = any7 ? ('deer_7d' as const) : ('deer_30d' as const);
      return {
        label: any7 ? 'last 7 days' : 'last 30 days',
        rows: list.filter((c) => c[key] > 0).sort((a, b) => b[key] - a[key]).slice(0, 5)
          .map((c) => ({ code: c.resolved_camera_code, n: c[key] })),
      };
    }
    return {
      label: 'all time',
      rows: list.filter((c) => c.bear > 0).sort((a, b) => b.bear - a.bear).slice(0, 5)
        .map((c) => ({ code: c.resolved_camera_code, n: c.bear })),
    };
  }, [cams.data, species]);

  const unforecast = (stands.data ?? []).filter((s) => !s.camera_code);
  const firstLoad = forecasts.loading && rows.length === 0;

  return (
    <>
      <Stack.Screen options={{ unstable_headerRightItems: () => propertyMenuItem(properties, selected, select) }} />
      <ScrollView
        ref={scrollRef}
        style={styles.root}
        contentContainerStyle={styles.content}
        contentInsetAdjustmentBehavior="automatic"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.secondaryLabel} />}
      >
        {!propsLoading && !selected ? (
          <EmptyState icon="lock-closed-outline" title="No property access" body="Once you're added to a property, its forecast appears here." />
        ) : (
          <>
            <ContextLine>
              {selected?.display_name}
              {issued ? ` · Updated ${ago(issued)}` : ''}
              {weatherIssued.data ? ` · Weather from ${ago(weatherIssued.data)}` : ''}
            </ContextLine>
            <ServerWeatherWarning issuedAt={weatherIssued.data} />

            {/* ===== Where to hunt ===== */}
            <SectionHeader title="Where to hunt" />
            {firstLoad ? (
              <Shimmer height={380} radius={16} />
            ) : current ? (
              <>
                <SitPicker sits={sits.slice(0, 8)} selectedId={current.id} weekBest={weekBest} outlook={outlook.data} onPick={pickSit} />
                <WhereToHuntCard
                  sit={current}
                  weekBest={weekBest}
                  outlook={outlook.data}
                  onStand={(st) => {
                    router.push({ pathname: '/map', params: { stand: st.stand_name, sit: current.id, property: selected!.slug } });
                  }}
                />
              </>
            ) : (
              <Card>
                <EmptyState
                  sf="binoculars"
                  title="No forecast yet"
                  body={forecasts.error ?? 'Nothing is forecast ahead for this property. The patterns below are measured and unaffected.'}
                  action="Refresh forecast"
                  onAction={onRefresh}
                />
              </Card>
            )}

            {/* ===== 7-day forecast ===== */}
            {days.length > 0 && (
              <>
                <SectionHeader title="7-day forecast" style={styles.gap} />
                <View style={surface}>
                  <View style={styles.dayHead}>
                    <View style={styles.dayCol} />
                    <Text style={[Type.caption1, styles.dayHeadCell]}>Morning</Text>
                    <Text style={[Type.caption1, styles.dayHeadCell]}>Evening</Text>
                  </View>
                  {days.map((d, i) => (
                    <DayRow
                      key={d.date}
                      day={d}
                      weather={weatherByDate.get(d.date)}
                      weekBest={weekBest}
                      outlook={outlook.data}
                      selectedId={current?.id ?? null}
                      last={i === days.length - 1}
                      onPick={pickSit}
                    />
                  ))}
                </View>
                <Text style={styles.caption}>
                  {outlook.data?.eligibility === 'verified'
                    ? 'Stand score out of 10 for the top stand in each sit (any deer). Tap one to rank every stand.'
                    : 'Camera forecast: the predicted chance a trail camera records a deer at the highest-forecast stand. Not a stand recommendation. Tap one to see every stand.'}
                </Text>
              </>
            )}

            {/* ===== Predicted movement ===== */}
            {curveChart && (
              <>
                <SectionHeader title="Predicted movement" style={styles.gap} />
                <Card style={styles.chartCard}>
                  <AreaChart
                    data={curveChart.data}
                    bands={curveChart.bands}
                    labels={curveChart.labels}
                    marker={curveChart.marker}
                    height={130}
                    color={Colors.tint}
                  />
                  <View style={styles.legend}>
                    <LegendSwatch color={Colors.tint + '66'} label="Morning sit" />
                    <LegendSwatch color={Colors.positive + '55'} label="Evening sit" />
                    <LegendSwatch color={Colors.secondaryLabel} label="Now" line />
                  </View>
                </Card>
                <Text style={styles.caption}>
                  Deer movement the model expects hour by hour across your forecast stands, from the
                  weather forecast, moon and daylight.
                </Text>
              </>
            )}

            {/* ===== Patterns: measured history ===== */}
            <SectionHeader title="Patterns" style={styles.gap} />
            <Segmented options={PATTERN_SPECIES} value={species} onChange={setSpecies} style={{ marginBottom: 12 }} />
            {buckets.loading ? (
              <Shimmer height={200} radius={16} />
            ) : (
              <Card style={styles.chartCard}>
                <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>Most active</Text>
                <Text style={[Type.title2, Rounded, { marginBottom: 10 }]}>
                  {pattern.peaks.length > 0 ? pattern.peaks.map(hourLabel).join(' and ') : 'No sightings yet'}
                </Text>
                <AreaChart
                  data={pattern.hourTotals}
                  peaks={pattern.peaks.slice(0, 1)}
                  labels={[0, 6, 12, 18].map((h) => ({ at: h, text: hourLabel(h) }))}
                  height={110}
                  color={SpeciesColor[species]}
                />
                <Text style={[Type.footnote, { color: Colors.tertiaryLabel, marginTop: 8 }]}>
                  {pattern.total.toLocaleString()} {species} photos across your archive, by hour of day
                </Text>
              </Card>
            )}

            {whereLately.rows.length > 0 && (
              <>
                <Text style={styles.groupHeader}>
                  Where {species === 'deer' ? 'deer are' : 'bears are'} showing up · {whereLately.label}
                </Text>
                <View style={surface}>
                  {whereLately.rows.map((c, i) => (
                    <ListRow
                      key={c.code}
                      title={c.code}
                      value={c.n.toLocaleString()}
                      onPress={() => router.push({ pathname: '/photos', params: { camera: c.code } })}
                      last={i === whereLately.rows.length - 1}
                    />
                  ))}
                </View>
              </>
            )}

            {/* ===== How it works ===== */}
            <View style={[surface, { marginTop: 28 }]}>
              <ListRow
                title="How the forecast works"
                icon="info.circle.fill"
                iconFallback="information-circle"
                iconColor={Colors.info}
                onPress={() => setShowHow((v) => !v)}
                chevron={false}
                trailing={
                  <Icon
                    sf={showHow ? 'chevron.up' : 'chevron.down'}
                    fallback={showHow ? 'chevron-up' : 'chevron-down'}
                    size={13}
                    color={Colors.tertiaryLabel}
                    weight="semibold"
                  />
                }
                last
              />
              {showHow && (
                <View style={styles.how}>
                  <Text style={styles.howText}>
                    A model trained on this property's own classified photos, joined to the weather
                    that actually happened each hour — temperature, pressure and its trend, wind,
                    cloud, moon phase and altitude, and time from sunrise and sunset.
                  </Text>
                  <Text style={styles.howText}>
                    Deer are rare in any single camera-hour, so the rating sums the predicted rate
                    across the whole sit — an hour before sunrise to two after, or three before
                    sunset to one after — and gives the chance of at least one deer. It is an index
                    of camera activity, not a guarantee and not a count.
                  </Text>
                  <Text style={styles.howText}>
                    "Strong" and "Best this week" compare a sit with the best one in the forecast,
                    because the raw percentages always sit in a narrow band. Wind compares the
                    forecast wind with the way each stand faces.
                  </Text>
                  {unforecast.length > 0 ? (
                    <Text style={styles.howText}>
                      Not forecast (no camera mapped): {unforecast.map((s) => standLabel(s.stand_name)).join(', ')}.
                    </Text>
                  ) : null}
                  {rows[0]?.model_version ? (
                    <Text style={[styles.howText, { color: Colors.tertiaryLabel }]}>Model {rows[0].model_version}</Text>
                  ) : null}
                </View>
              )}
            </View>
          </>
        )}
      </ScrollView>
    </>
  );
}

/** Horizontal strip of upcoming sits — look ahead without scrolling. */
function SitPicker({ sits, selectedId, weekBest, outlook, onPick }: {
  sits: Sit[];
  selectedId: string;
  weekBest: number;
  outlook?: PropertyOutlook;
  onPick: (s: Sit) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.pills}
      style={styles.pillsWrap}
    >
      {sits.map((s) => {
        const active = s.id === selectedId;
        const st = strength(s.best.p, weekBest);
        const top = rankSit(s, outlook);
        const sc = top.status === 'scored' ? top.rows[0]?.score ?? null : null;
        const none = top.status === 'none_usable';
        const color = sc ? scoreColor(sc.score) : st.color;
        const day = dayName(s.date);
        return (
          <Pressable
            key={s.id}
            onPress={() => onPick(s)}
            style={[styles.pill, active && styles.pillActive]}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            <Text style={[Type.caption1, { color: active ? Colors.onTint : Colors.secondaryLabel, fontWeight: '600' }]}>
              {day === 'Today' || day === 'Tomorrow' ? day : day.slice(0, 3)} {sitShort(s)}
            </Text>
            <Text style={[Type.headline, Tabular, { color: active ? Colors.onTint : color === Colors.tertiaryLabel ? Colors.secondaryLabel : color }]}>
              {none ? '—' : sc ? `${Math.round(sc.score)}/10` : pct(s.best.p)}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

function DayRow({ day, weather, weekBest, outlook, selectedId, last, onPick }: {
  day: DayOutlook;
  weather?: DailyForecast;
  weekBest: number;
  outlook?: PropertyOutlook;
  selectedId: string | null;
  last: boolean;
  onPick: (s: Sit) => void;
}) {
  const sym = symbolForWeather(weather?.weatherCode ?? null);
  return (
    <View style={[styles.dayRow, !last && styles.dayRowRule]}>
      <View style={styles.dayCol}>
        <Text style={Type.headline}>{weekdayShort(day.date)}</Text>
        {weather ? (
          <View style={styles.wx}>
            <Icon sf={sym.sf} fallback={sym.fallback} size={14} color={Colors.secondaryLabel} />
            <Text style={[Type.caption1, Tabular, { color: Colors.secondaryLabel }]}>
              {Math.round(weather.tempMaxF)}° {Math.round(weather.tempMinF)}°
            </Text>
          </View>
        ) : null}
      </View>
      <SitCell sit={day.dawn} weekBest={weekBest} outlook={outlook} selected={day.dawn?.id === selectedId} onPick={onPick} />
      <SitCell sit={day.dusk} weekBest={weekBest} outlook={outlook} selected={day.dusk?.id === selectedId} onPick={onPick} />
    </View>
  );
}

function SitCell({ sit, weekBest, outlook, selected, onPick }: {
  sit?: Sit;
  weekBest: number;
  outlook?: PropertyOutlook;
  selected: boolean;
  onPick: (s: Sit) => void;
}) {
  if (!sit) {
    return (
      <View style={styles.cell}>
        <Text style={[Type.footnote, { color: Colors.quaternaryLabel }]}>—</Text>
      </View>
    );
  }
  const st = strength(sit.best.p, weekBest);
  const ranked = rankSit(sit, outlook);
  const none = ranked.status === 'none_usable';
  const sc = ranked.status === 'scored' ? ranked.rows[0]?.score ?? null : null;
  const topName = none ? 'No usable stands' : ranked.status === 'scored' ? standLabel(ranked.rows[0]?.stand_name ?? sit.best.stand_name) : `Camera: ${standLabel(sit.best.stand_name)}`;
  return (
    <Pressable
      onPress={() => onPick(sit)}
      style={({ pressed }) => [styles.cell, (selected || pressed) && styles.cellActive]}
      accessibilityRole="button"
      accessibilityLabel={`${dayName(sit.date)} ${sit.kind === 'dawn' ? 'morning' : 'evening'}, ${none ? 'no usable stands' : sc ? `stand score ${Math.round(sc.score)} out of 10 at ${topName}` : `camera forecast ${pct(sit.best.p)} at ${standLabel(sit.best.stand_name)}`}`}
    >
      <View style={styles.cellTop}>
        <Text style={[Type.headline, Tabular, { color: sc ? scoreColor(sc.score) : st.color === Colors.tertiaryLabel ? Colors.secondaryLabel : Colors.label }]}>
          {none ? '—' : sc ? `${Math.round(sc.score)}/10` : pct(sit.best.p)}
        </Text>
      </View>
      {!none && <Meter value={sc ? sc.score / 10 : weekBest > 0 ? sit.best.p / weekBest : 0} color={sc ? scoreColor(sc.score) : st.color} height={4} />}
      <Text style={[Type.caption2, { color: Colors.secondaryLabel }]} numberOfLines={1}>{topName}</Text>
    </Pressable>
  );
}

function LegendSwatch({ color, label, line }: { color: string; label: string; line?: boolean }) {
  return (
    <View style={styles.swatchRow}>
      <View style={line ? { width: 12, height: 1.5, backgroundColor: color } : { width: 10, height: 10, borderRadius: 3, backgroundColor: color }} />
      <Text style={[Type.caption1, { color: Colors.secondaryLabel }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.background },
  content: { paddingHorizontal: 16, paddingBottom: 40 },
  gap: { marginTop: 28 },
  caption: { ...Type.footnote, color: Colors.secondaryLabel, marginTop: 8, marginHorizontal: 4 },
  groupHeader: { ...Type.footnote, color: Colors.secondaryLabel, marginTop: 22, marginBottom: 7, marginLeft: 16 },

  pillsWrap: { marginHorizontal: -16, marginBottom: 12, flexGrow: 0 },
  pills: { gap: 8, paddingHorizontal: 16 },
  pill: {
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 12,
    borderCurve: 'continuous',
    backgroundColor: Colors.surface,
    minWidth: 72,
  },
  pillActive: { backgroundColor: Colors.tintFill },

  dayHead: { flexDirection: 'row', paddingLeft: 16, paddingRight: 8, paddingTop: 12, paddingBottom: 2 },
  dayHeadCell: { flex: 1, color: Colors.secondaryLabel, paddingLeft: 12 },
  dayRow: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 8, paddingVertical: 5 },
  dayRowRule: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Colors.separator },
  dayCol: { width: 84, gap: 2 },
  wx: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  cell: {
    flex: 1,
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderCurve: 'continuous',
    marginHorizontal: 2,
  },
  cellActive: { backgroundColor: Colors.fill },
  cellTop: { flexDirection: 'row', alignItems: 'center', gap: 5 },

  chartCard: { padding: 16 },
  legend: { flexDirection: 'row', gap: 16, marginTop: 12, flexWrap: 'wrap' },
  swatchRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },

  how: { paddingHorizontal: 16, paddingBottom: 14, gap: 10 },
  howText: { ...Type.footnote, color: Colors.secondaryLabel },
});
