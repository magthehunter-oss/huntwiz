import React from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Colors } from '../constants/Colors';
import { Rounded, Tabular, Type } from '../constants/Type';
import {
  Sit,
  StandSit,
  compass,
  hourClock,
  isInProgress,
  pct,
  sitHours,
  sitTitle,
  strength,
  windWord,
} from '../lib/forecast';
import { rankSit, standLabel, type PropertyOutlook } from '../lib/outlook';
import { Icon } from './Icon';
import { RingGauge } from './RingGauge';
import { HUNT_RATING_EXPLAIN, HUNT_RATING_LABEL, ScoreHero, ScoreInline, StandReasons, scoreColor } from './StandScore';
import { Meter, Tactile, surface } from './ui';

// "Where to hunt" — the answer the whole app exists to give, as one card:
// the sit, the best stand for it, how good that is against the rest of the
// week, and every other stand ranked beneath it.

export function WhereToHuntCard({
  sit,
  weekBest,
  outlook,
  onStand,
}: {
  sit: Sit;
  weekBest: number;
  /** Stand scores for the week; the card falls back to the camera forecast without it. */
  outlook?: PropertyOutlook;
  /** Tapping a stand row — e.g. to open its camera's photos. */
  onStand?: (stand: { stand_name: string }) => void;
}) {
  const { fontScale } = useWindowDimensions();
  const { rows, scored, status } = rankSit(sit, outlook);
  const top = rows[0];
  const best = top?.forecast ?? null; // camera forecast of the top stand, when it has one
  const live = isInProgress(sit);
  // Only a trusted (setup-verified) outlook may inform the card at all.
  const so = status === 'scored' || status === 'none_usable' ? outlook?.sits[sit.id] : undefined;
  const windDir = scored ? so?.wind?.dir_deg ?? null : best?.windDirDeg ?? null;
  const windMph = scored ? so?.wind?.mph ?? null : best?.windMph ?? null;
  const windQuality = scored ? top?.score?.components.find((c) => c.key === 'stand_wind' && c.known)?.value ?? null : best?.wind ?? null;
  const fallback = strength(sit.best.p, weekBest);

  if (status === 'none_usable') {
    return (
      <View style={[surface, { padding: 16, gap: 8 }]}>
        <Text style={Type.headline}>{sitTitle(sit)}</Text>
        <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>{sitHours(sit)}</Text>
        <Text style={Type.title2} accessibilityRole="header">No usable stands</Text>
        <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>
          Every stand is marked unavailable, unsafe or view-blocked, so there is nothing to recommend for this sit.
        </Text>
        {(so?.excluded ?? []).map((x) => (
          <Text key={x.stand_name} style={Type.footnote}>{standLabel(x.stand_name)} · {x.why}</Text>
        ))}
      </View>
    );
  }

  return (
    <View style={surface}>
      <View style={styles.head}>
        <View style={{ flex: 1 }}>
          <Text style={Type.headline}>{sitTitle(sit)}</Text>
          <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>{sitHours(sit)}{scored ? ' · any deer' : ''}</Text>
        </View>
        {live ? (
          <View style={styles.livePill}>
            <View style={styles.liveDot} />
            <Text style={[Type.caption1, { color: Colors.positive, fontWeight: '600' }]}>Now</Text>
          </View>
        ) : null}
      </View>

      <View style={styles.hero}>
        {scored && top?.score ? (
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>Best stand</Text>
            <Text style={Type.title2}>{standLabel(top.stand_name)}</Text>
            <ScoreHero s={top.score} size={40} />
          </View>
        ) : (
          <>
            <RingGauge value={sit.best.p} size={96} stroke={11} color={fallback.color === Colors.tertiaryLabel ? Colors.tint : fallback.color}>
              <Text style={[Rounded, styles.ringValue]}>{Math.round(sit.best.p * 100)}</Text>
              <Text style={[Type.caption2, { color: Colors.secondaryLabel, marginTop: -2 }]}>percent</Text>
            </RingGauge>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>Highest {HUNT_RATING_LABEL.toLowerCase()}</Text>
              <Text style={Type.title2} numberOfLines={1} adjustsFontSizeToFit>{standLabel(sit.best.stand_name)}</Text>
              <Text style={[Type.subhead, { color: fallback.color, fontWeight: '600' }]}>{fallback.label}</Text>
            </View>
          </>
        )}
      </View>
      {scored && top?.score && <View style={{ paddingHorizontal: 16, paddingTop: 8 }}><StandReasons s={top.score} /></View>}
      {scored && top && onStand && <Tactile onPress={() => onStand(top)} accessibilityLabel={`View ${standLabel(top.stand_name)} on the map`} style={{ minHeight: 44, justifyContent: 'center', marginHorizontal: 16 }}>
        <Text style={[Type.headline, { color: Colors.tint }]}>View stand on map</Text>
      </Tactile>}
      <Text style={styles.explain}>
        {status === 'unverified'
          ? "Stand setup couldn't be read, so unavailable or unsafe stands can't be ruled out. Showing raw camera forecast only — not a stand recommendation."
          : best ? `${HUNT_RATING_LABEL} ${pct(best.p)}. ${HUNT_RATING_EXPLAIN}`
          : scored ? 'No trail camera forecast for this stand; the score rests on wind, setup and any history.' : HUNT_RATING_EXPLAIN}
      </Text>

      <View style={[styles.facts, fontScale > 1.3 && { flexDirection: 'column', gap: 12 }]}>
        <Fact label="Bucks" value={best?.buckShare == null ? '—' : `${Math.round(best.buckShare * 100)}%`} sub="of camera visits" />
        <View style={styles.factRule} />
        <Fact
          label="Wind"
          value={windWord(windQuality)}
          sub={windMph != null ? `from ${compass(windDir)} ${Math.round(windMph)} mph` : 'not available'}
          color={windQuality == null ? Colors.secondaryLabel : windQuality >= 0.75 ? Colors.positive : windQuality >= 0.45 ? Colors.label : Colors.negative}
        />
        <View style={styles.factRule} />
        <Fact label="Peak" value={best ? hourClock(best.peakHour) : '—'} sub="most camera activity" />
      </View>

      {rows.length > 1 ? (
        <View style={styles.rank}>
          <Text style={[Type.footnote, styles.rankHead]}>All stands this sit</Text>
          {rows.map((st, i) => (
            <Tactile key={st.stand_name} onPress={onStand ? () => onStand(st) : undefined} style={styles.rankRow}>
              <Text style={[Type.subhead, Tabular, styles.rankNum]}>{i + 1}</Text>
              <View style={{ flex: 1, gap: 5 }}>
                <View style={styles.rankTop}>
                  <Text style={[Type.subhead, { flex: 1 }]}>{standLabel(st.stand_name)}</Text>
                  {st.score ? <ScoreInline s={st.score} /> : <Text style={[Type.subhead, Tabular, { color: Colors.secondaryLabel }]}>{pct(st.forecast?.p)}</Text>}
                </View>
                {st.score ? (
                  <>
                    <Meter value={st.score.score / 10} color={scoreColor(st.score.score)} height={5} />
                    <Text style={[Type.caption2, { color: st.score.coverage < 40 ? Colors.warning : Colors.tertiaryLabel }]}>
                      Evidence {st.score.coverage}%{st.forecast ? ` · ${HUNT_RATING_LABEL.toLowerCase()} ${pct(st.forecast.p)}` : ' · no camera forecast'}
                    </Text>
                  </>
                ) : (
                  <Meter value={weekBest > 0 && st.forecast ? st.forecast.p / weekBest : 0} color={st.forecast ? strength(st.forecast.p, weekBest).color : Colors.fill} height={5} />
                )}
              </View>
              {onStand ? (
                <Icon sf="chevron.right" fallback="chevron-forward" size={12} color={Colors.tertiaryLabel} weight="semibold" />
              ) : null}
            </Tactile>
          ))}
          {so && so.excluded.length > 0 ? (
            <Text style={[Type.caption2, { color: Colors.tertiaryLabel, marginTop: 6 }]}>
              Left out: {so.excluded.map((x) => `${standLabel(x.stand_name)} (${x.why})`).join(', ')}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function Fact({ label, value, sub, color }: { label: string; value: string; sub: string; color?: string }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', gap: 1 }}>
      <Text style={[Type.caption1, { color: Colors.secondaryLabel }]}>{label}</Text>
      <Text style={[Type.headline, Tabular, color ? { color } : null]}>{value}</Text>
      <Text style={[Type.footnote, { color: Colors.secondaryLabel, textAlign: 'center' }]}>{sub}</Text>
    </View>
  );
}

/** Compact version for Home: the next sit in one glance, tapping through to Movement. */
export function NextSitCard({ sit, weekBest, onPress }: { sit: Sit; weekBest: number; onPress: () => void }) {
  const s = strength(sit.best.p, weekBest);
  const others = sit.stands.slice(1, 3);
  return (
    <Tactile onPress={onPress} style={[surface, styles.compact]} accessibilityLabel="Where to hunt next">
      <RingGauge value={sit.best.p} size={64} stroke={8} color={s.color === Colors.tertiaryLabel ? Colors.tint : s.color}>
        <Text style={[Rounded, { fontSize: 20, fontWeight: '700', color: Colors.label }]}>
          {Math.round(sit.best.p * 100)}
          <Text style={{ fontSize: 12 }}>%</Text>
        </Text>
      </RingGauge>
      <View style={{ flex: 1, gap: 1 }}>
        <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
          {sitTitle(sit)} · {sitHours(sit)}
        </Text>
        <Text style={Type.title3} numberOfLines={1}>{standLabel(sit.best.stand_name)}</Text>
        <Text style={[Type.footnote, { color: s.color, fontWeight: '600' }]}>
          {s.label}
          {others.length > 0 ? (
            <Text style={{ color: Colors.secondaryLabel, fontWeight: '400' }}>
              {'  ·  '}then {others.map((o) => `${standLabel(o.stand_name)} ${pct(o.p)}`).join(', ')}
            </Text>
          ) : null}
        </Text>
      </View>
      <Icon sf="chevron.right" fallback="chevron-forward" size={13} color={Colors.tertiaryLabel} weight="semibold" />
    </Tactile>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'flex-start', paddingHorizontal: 16, paddingTop: 14 },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: Colors.positive + '22',
  },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.positive },
  hero: { flexDirection: 'row', alignItems: 'center', gap: 18, paddingHorizontal: 16, paddingTop: 14 },
  ringValue: { fontSize: 32, fontWeight: '700', color: Colors.label, lineHeight: 36 },
  explain: { ...Type.footnote, color: Colors.secondaryLabel, paddingHorizontal: 16, marginTop: 10, marginBottom: 8 },
  facts: {
    flexDirection: 'row',
    marginHorizontal: 16,
    marginTop: 14,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: Colors.separator,
  },
  factRule: { width: StyleSheet.hairlineWidth, backgroundColor: Colors.separator },
  rank: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8 },
  rankHead: { color: Colors.secondaryLabel, marginBottom: 4 },
  rankRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
  rankNum: { width: 16, color: Colors.tertiaryLabel, textAlign: 'center' },
  rankTop: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  compact: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14 },
});
