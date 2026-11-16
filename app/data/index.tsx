import React, { useCallback, useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import type { SFSymbol } from 'sf-symbols-typescript';
import { Colors, SpeciesColor } from '../../constants/Colors';
import { Rounded, Tabular, Type } from '../../constants/Type';
import { AreaChart } from '../../components/AreaChart';
import { Icon } from '../../components/Icon';
import { propertyMenuItem } from '../../components/headerItems';
import {
  Card,
  ContextLine,
  EmptyState,
  ListRow,
  Meter,
  SectionHeader,
  Segmented,
  Shimmer,
  SpeciesBadge,
  surface,
} from '../../components/ui';
import { useProperty } from '../../lib/propertyStore';
import { useDataset } from '../../lib/datasets';
import { CameraSummary, SpeciesSummary, formatCaptureTime } from '../../lib/huntData';
import { buildSits, pct, sitTitle } from '../../lib/forecast';

// Property insights: every number is a real aggregate over the classified archive,
// computed server-side by the app_* views. Same figures as build 10, laid out
// the way Health lays out its summaries — headline numbers first, charts in
// cards, explanations in footnotes rather than in the cards themselves.

const SPECIES_LABEL: Record<string, string> = {
  deer: 'Deer',
  turkey: 'Turkey',
  bear: 'Bear',
  raccoon: 'Raccoon',
};

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Default to the recent window everywhere. All-time is one tap away, but it is
// not what a hunting decision is made on.
type Window = '7d' | '30d' | 'all';
const WINDOWS: { key: Window; label: string }[] = [
  { key: '7d', label: '7 Days' },
  { key: '30d', label: '30 Days' },
  { key: 'all', label: 'All Time' },
];

export default function DataScreen() {
  const router = useRouter();
  const { properties, selected, select, loading: propsLoading } = useProperty();
  const speciesQ = useDataset(selected, 'species');
  const camerasQ = useDataset(selected, 'cameras');
  const monthsQ = useDataset(selected, 'months');
  const herdQ = useDataset(selected, 'herd');
  const skillQ = useDataset(selected, 'skill');
  const forecastsQ = useDataset(selected, 'forecasts');
  const [window, setWindow] = useState<Window>('7d');
  const [refreshing, setRefreshing] = useState(false);

  const species = speciesQ.data ?? [];
  const cameras = camerasQ.data ?? [];
  const months = monthsQ.data ?? [];
  const herd = herdQ.data ?? null;
  const skill = skillQ.data ?? [];

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([speciesQ.refresh(), camerasQ.refresh(), monthsQ.refresh(), herdQ.refresh(), skillQ.refresh(), forecastsQ.refresh()]);
    setRefreshing(false);
  }, [speciesQ, camerasQ, monthsQ, herdQ, skillQ, forecastsQ]);

  const deer = species.find((s) => s.stage1_category === 'deer');

  // One place decides what "n" means for the selected window, so the tiles,
  // the species bars and the leaderboard can never disagree with each other.
  const speciesN = useCallback(
    (s: SpeciesSummary) => (window === '7d' ? s.n_7d : window === '30d' ? s.n_30d : s.n),
    [window],
  );
  const cameraN = useCallback(
    (c: CameraSummary) => (window === '7d' ? c.total_7d : window === '30d' ? c.total_30d : c.total),
    [window],
  );
  const cameraDeer = useCallback(
    (c: CameraSummary) => (window === '7d' ? c.deer_7d : window === '30d' ? c.deer_30d : c.deer),
    [window],
  );

  const total = species.reduce((a, s) => a + speciesN(s), 0);
  const animals = species.filter((s) => !['empty', 'other', 'human'].includes(s.stage1_category));
  const animalMax = Math.max(1, ...animals.map(speciesN));
  const deerN = deer ? speciesN(deer) : 0;
  const deerBuck = deer ? (window === '7d' ? deer.buck_7d : window === '30d' ? deer.buck_30d : deer.buck) : 0;
  const deerDoe = deer ? (window === '7d' ? deer.doe_7d : window === '30d' ? deer.doe_30d : deer.doe) : 0;

  // Ranked by DEER, not by photo total: a camera on a busy trail racks up
  // raccoon and empty frames and would otherwise top a list that exists to
  // answer "where are the deer". Cameras with no deer in the window drop out.
  const rankedCameras = useMemo(
    () => [...cameras].sort((a, b) => cameraDeer(b) - cameraDeer(a)).filter((c) => cameraDeer(c) > 0),
    [cameras, cameraDeer],
  );
  const topCameraDeer = Math.max(1, ...rankedCameras.map(cameraDeer));

  // Deterministic insights — computed from data already on screen, so they can
  // never contradict the numbers below them or invent one.
  const insights = useMemo(() => {
    const out: { icon: SFSymbol; color: string; text: string }[] = [];
    if (deer && deer.n_prior_7d > 0) {
      const change = Math.round(((deer.n_7d - deer.n_prior_7d) / deer.n_prior_7d) * 100);
      if (Math.abs(change) >= 10) {
        out.push({
          icon: change > 0 ? 'arrow.up.right' : 'arrow.down.right',
          color: change > 0 ? Colors.positive : Colors.negative,
          text: `Deer activity is ${change > 0 ? 'up' : 'down'} ${Math.abs(change)}% on last week (${deer.n_7d} vs ${deer.n_prior_7d}).`,
        });
      }
    }
    const hot = [...cameras].sort((a, b) => b.deer_7d - a.deer_7d)[0];
    if (hot && hot.deer_7d > 0) {
      out.push({ icon: 'flame.fill', color: Colors.warning, text: `${hot.resolved_camera_code} is your hottest camera — ${hot.deer_7d} deer this week.` });
    }
    const sits = buildSits(forecastsQ.data ?? []);
    const best = [...sits].sort((a, b) => b.best.p - a.best.p)[0];
    if (best) {
      out.push({ icon: 'video.fill', color: Colors.tint, text: `Highest camera forecast: ${best.best.stand_name}, ${sitTitle(best).toLowerCase()} — ${pct(best.best.p)} chance of a camera-recorded deer visit. This is not a stand recommendation.` });
    }
    if (deer && deer.buck_7d + deer.doe_7d >= 5) {
      const share = Math.round((deer.buck_7d / (deer.buck_7d + deer.doe_7d)) * 100);
      out.push({ icon: 'chart.pie.fill', color: Colors.info, text: `Bucks are ${share}% of sexed deer photos this week (${deer.buck_7d} of ${deer.buck_7d + deer.doe_7d}).` });
    }
    return out.slice(0, 4);
  }, [deer, cameras, forecastsQ.data]);

  // Deer per month, 12 months: the full seasonal shape (rut, green-up) with an
  // axis that stays readable on a phone.
  const trend = useMemo(() => {
    const byMonth = new Map<string, number>();
    for (const m of months) {
      if (m.stage1_category !== 'deer') continue;
      byMonth.set(m.month, (byMonth.get(m.month) ?? 0) + m.n);
    }
    return [...byMonth.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).slice(-12).map(([month, n]) => ({ month, n }));
  }, [months]);

  // Herd balance stays ALL-TIME on purpose: a buck:doe ratio needs sample size,
  // and a 7-day slice of it is noise.
  const sexed = deer ? deer.buck + deer.doe : 0;
  const buckPct = sexed > 0 ? Math.round((deer!.buck / sexed) * 100) : 0;

  const firstLoad = speciesQ.loading && species.length === 0;
  const windowLabel = window === 'all' ? 'all time' : `last ${window === '7d' ? '7' : '30'} days`;

  return (
    <>
      <Stack.Screen options={{ unstable_headerRightItems: () => propertyMenuItem(properties, selected, select) }} />
      <ScrollView
        style={styles.root}
        contentContainerStyle={styles.content}
        contentInsetAdjustmentBehavior="automatic"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.secondaryLabel} />}
      >
        {!propsLoading && !selected ? (
          <EmptyState icon="lock-closed-outline" title="No property access" body="Once you're added to a property, its numbers appear here." />
        ) : (
          <>
            <ContextLine>{selected?.display_name}</ContextLine>
            <Segmented options={WINDOWS} value={window} onChange={setWindow} style={{ marginBottom: 18 }} />

            {speciesQ.error && species.length === 0 ? (
              <EmptyState icon="alert-circle-outline" title="Couldn't load data" body={speciesQ.error} action="Try again" onAction={onRefresh} />
            ) : firstLoad ? (
              <View style={{ gap: 12 }}>
                <Shimmer height={120} radius={16} />
                <Shimmer height={200} radius={16} />
              </View>
            ) : (
              <>
                {/* Headline numbers */}
                <View style={styles.tiles}>
                  <Tile value={deerN} label="Deer" color={SpeciesColor.deer} />
                  <Tile value={deerBuck} label="Bucks" />
                  <Tile value={deerDoe} label="Does" />
                </View>
                <Text style={styles.caption}>
                  {total.toLocaleString()} photos classified · {windowLabel}
                  {total === 0 ? ' — try a longer window.' : ''}
                </Text>

                {/* Insights */}
                {insights.length > 0 && (
                  <>
                    <SectionHeader title="Highlights" style={styles.gap} />
                    <View style={surface}>
                      {insights.map((ins, i) => (
                        <View key={ins.text} style={[styles.insight, i < insights.length - 1 && styles.rule]}>
                          <Icon sf={ins.icon} fallback="ellipse" size={16} color={ins.color} weight="semibold" />
                          <Text style={[Type.subhead, { flex: 1 }]}>{ins.text}</Text>
                        </View>
                      ))}
                    </View>
                  </>
                )}

                {/* Species */}
                <SectionHeader title="What the cameras saw" style={styles.gap} />
                <View style={[surface, { paddingVertical: 6 }]}>
                  {animals.map((s) => {
                    const n = speciesN(s);
                    return (
                      <View key={s.stage1_category} style={styles.speciesRow}>
                        <SpeciesBadge category={s.stage1_category} size={30} />
                        <View style={{ flex: 1, gap: 6 }}>
                          <View style={styles.between}>
                            <Text style={Type.subhead}>{SPECIES_LABEL[s.stage1_category] ?? s.stage1_category}</Text>
                            <Text style={[Type.subhead, Tabular, { color: Colors.secondaryLabel }]}>{n.toLocaleString()}</Text>
                          </View>
                          <Meter value={n / animalMax} color={SpeciesColor[s.stage1_category] ?? Colors.tertiaryLabel} height={5} />
                        </View>
                      </View>
                    );
                  })}
                </View>

                {/* Camera leaderboard */}
                <SectionHeader title="Top cameras for deer" style={styles.gap} />
                <View style={surface}>
                  {rankedCameras.length === 0 ? (
                    <View style={{ padding: 16 }}>
                      <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>{camerasQ.error ? 'Camera activity could not be loaded. Pull down to retry.' : camerasQ.loading ? 'Loading camera activity…' : 'No deer on camera in this window.'}</Text>
                    </View>
                  ) : (
                    rankedCameras.slice(0, 8).map((c, i, arr) => (
                      <ListRow
                        key={c.resolved_camera_code}
                        title={c.resolved_camera_code}
                        subtitle={`${cameraN(c).toLocaleString()} photos${c.last_seen ? ` · last ${formatCaptureTime(c.last_seen).split(' · ')[0]}` : ''}`}
                        onPress={() => router.push({ pathname: '/photos', params: { camera: c.resolved_camera_code } })}
                        trailing={
                          <View style={{ width: 70, alignItems: 'flex-end', gap: 4 }}>
                            <Text style={[Type.headline, Tabular]}>{cameraDeer(c).toLocaleString()}</Text>
                            <Meter value={cameraDeer(c) / topCameraDeer} color={SpeciesColor.deer} height={3} style={{ width: 60 }} />
                          </View>
                        }
                        last={i === arr.length - 1}
                      />
                    ))
                  )}
                </View>

                {/* Seasonal trend */}
                {trend.length > 1 && (
                  <>
                    <SectionHeader title="Deer by month" style={styles.gap} />
                    <Card style={styles.pad}>
                      <AreaChart
                        data={trend.map((t) => t.n)}
                        labels={trend
                          .map((t, i) => {
                            const d = new Date(t.month + 'T12:00:00');
                            const m = d.getMonth();
                            return { at: i, text: m === 0 ? `Jan '${String(d.getFullYear()).slice(2)}` : MONTH_SHORT[m] };
                          })
                          .filter((_, i) => i % 3 === 0)}
                        height={120}
                        color={SpeciesColor.deer}
                      />
                    </Card>
                    <Text style={styles.caption}>Rut and food-source pulses show up here as the archive fills in.</Text>
                  </>
                )}

                {/* Herd balance */}
                {deer && sexed > 0 && (
                  <>
                    <SectionHeader title="Herd balance" style={styles.gap} />
                    <Card style={styles.pad}>
                      <View style={styles.between}>
                        <View>
                          <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>Buck to doe</Text>
                          <Text style={[Rounded, styles.big]}>1 : {(deer.doe / Math.max(1, deer.buck)).toFixed(1)}</Text>
                        </View>
                      </View>
                      <View style={styles.ratioBar}>
                        <View style={{ flex: Math.max(buckPct, 1), backgroundColor: SpeciesColor.deer }} />
                        <View style={{ flex: Math.max(100 - buckPct, 1), backgroundColor: Colors.positive }} />
                      </View>
                      <View style={styles.between}>
                        <Text style={[Type.footnote, { color: SpeciesColor.deer, fontWeight: '600' }]}>{buckPct}% bucks</Text>
                        <Text style={[Type.footnote, { color: Colors.positive, fontWeight: '600' }]}>{100 - buckPct}% does</Text>
                      </View>
                    </Card>
                    <Text style={styles.caption}>
                      From {sexed.toLocaleString()} sexed photos ({deer.sex_unknown.toLocaleString()} undetermined), all
                      time. Photo counts over-represent frequent visitors — an index, not a census.
                    </Text>
                  </>
                )}

                {/* Estimated population */}
                {herd && (herd.floor_n != null || herd.rem_low != null) && (
                  <>
                    <SectionHeader title="Estimated population" style={styles.gap} />
                    <Card style={[styles.pad, styles.twoUp]}>
                      <View style={{ flex: 1 }}>
                        <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>At least</Text>
                        <Text style={[Rounded, styles.big]}>{herd.floor_n ?? '—'}</Text>
                        <Text style={[Type.caption1, { color: Colors.tertiaryLabel }]}>seen at once</Text>
                      </View>
                      <View style={styles.vrule} />
                      <View style={{ flex: 1, paddingLeft: 16 }}>
                        <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>Likely range</Text>
                        <Text style={[Rounded, styles.big]}>
                          {herd.rem_low != null && herd.rem_high != null ? `${Math.round(herd.rem_low)}–${Math.round(herd.rem_high)}` : '—'}
                        </Text>
                        <Text style={[Type.caption1, { color: Colors.tertiaryLabel }]}>
                          {typeof herd.inputs?.acres === 'number' ? `on ${herd.inputs.acres} acres` : 'modelled'}
                        </Text>
                      </View>
                    </Card>
                    <Text style={styles.caption}>
                      The floor is counted: the most distinct deer photographed in one hour over the last{' '}
                      {herd.window_days} days. The range is an encounter-rate model using published whitetail
                      movement figures, not measurements from your land — an order of magnitude, not a headcount.
                    </Text>
                  </>
                )}

                {/* Forecast accuracy — shown whether it flatters the model or not. */}
                <SectionHeader title="Forecast accuracy" style={styles.gap} />
                {skill.length === 0 || skill[0].n_scored === 0 ? (
                  <Card style={styles.pad}>
                    <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>
                      {skillQ.error ? 'Forecast accuracy could not be loaded. Pull down to retry.' : skillQ.loading ? 'Loading forecast accuracy…' : 'Nothing scored yet. Each forecast is graded against what the cameras recorded once its hour has passed and the photos are classified.'}
                    </Text>
                  </Card>
                ) : (
                  <>
                    <Card style={[styles.pad, styles.twoUp]}>
                      <Acc label="Hours scored" value={skill[0].n_scored.toLocaleString()} />
                      <View style={styles.vrule} />
                      <Acc label="Avg error" value={skill[0].mae.toFixed(2)} />
                      <View style={styles.vrule} />
                      <Acc label="In range" value={`${Math.round(skill[0].pi_coverage * 100)}%`} />
                    </Card>
                    <Text style={styles.caption}>
                      Predicted {skill[0].expected_total.toFixed(1)} deer events across those hours; the cameras
                      recorded {skill[0].actual_total.toLocaleString()}. "In range" is how often the true count
                      landed inside the forecast's {Math.round(skill[0].pi_level_nominal * 100)}% range. Model{' '}
                      {skill[0].model_version}.
                    </Text>
                  </>
                )}

                <Text style={[styles.caption, { marginTop: 28 }]}>
                  All figures are automated classifications of trail-camera photos — an index of
                  activity, not an animal census.
                </Text>
              </>
            )}
          </>
        )}
      </ScrollView>
    </>
  );
}

function Tile({ value, label, color }: { value: number; label: string; color?: string }) {
  return (
    <View style={[surface, styles.tile]}>
      <Text style={[Type.footnote, { color: Colors.secondaryLabel, fontWeight: '600' }]}>{label}</Text>
      <Text style={[Rounded, styles.tileValue, color ? { color } : null]} numberOfLines={1} adjustsFontSizeToFit>
        {value.toLocaleString()}
      </Text>
    </View>
  );
}

function Acc({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', gap: 2 }}>
      <Text style={[Rounded, Type.title2]}>{value}</Text>
      <Text style={[Type.caption1, { color: Colors.secondaryLabel }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.background },
  content: { paddingHorizontal: 16, paddingBottom: 40 },
  gap: { marginTop: 28 },
  pad: { padding: 16 },
  caption: { ...Type.footnote, color: Colors.secondaryLabel, marginTop: 8, marginHorizontal: 4 },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  rule: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Colors.separator },
  vrule: { width: StyleSheet.hairlineWidth, alignSelf: 'stretch', backgroundColor: Colors.separator },
  twoUp: { flexDirection: 'row', alignItems: 'center' },
  big: { fontSize: 30, lineHeight: 36, fontWeight: '700', color: Colors.label },

  tiles: { flexDirection: 'row', gap: 10 },
  tile: { flex: 1, padding: 12, gap: 2 },
  tileValue: { fontSize: 30, lineHeight: 36, fontWeight: '700', color: Colors.label },

  insight: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  speciesRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 9 },
  ratioBar: { flexDirection: 'row', height: 10, borderRadius: 5, overflow: 'hidden', marginVertical: 12, gap: 2 },
});
