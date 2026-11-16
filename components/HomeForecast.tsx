import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Colors } from '../constants/Colors';
import { Rounded, Type } from '../constants/Type';
import { Sit, ago, compass, pct, sitHours, sitTitle, strength } from '../lib/forecast';
import { rankSit, standLabel, type PropertyOutlook } from '../lib/outlook';
import { Icon } from './Icon';
import { HUNT_RATING_EXPLAIN, HUNT_RATING_LABEL, ScoreHero, ScoreInline, StandReasons } from './StandScore';
import { surface } from './ui';
import { Build17Colors } from '../constants/Build17';

// Home's cards use the Build 17 forest surface; this card appears only on Home.
const homeCard = { ...surface, backgroundColor: Build17Colors.surface, borderRadius: 24 };
import { WindNote } from './WindNote';
import type { SitOutlook } from '../lib/planner';
import { dayLabel, timeIn } from './planner/PlanParts';

/** Verified planner outlook remains useful even when camera forecasts are missing. */
export function HomeOutlook({ sit, computedAt, timezone, onMap, windSource, windAt }: {
  sit: SitOutlook; computedAt: string; timezone: string; onMap: (stand: string, sit: string) => void;
  windSource?: 'live' | 'server' | 'none'; windAt?: string | null;
}) {
  const top = sit.stands[0];
  return (
    <View style={[homeCard, styles.card]}>
      <Text style={[Type.subhead, styles.secondary]}>Next sit · {dayLabel(sit.date)} · {sit.daypart === 'dawn' ? 'Morning' : 'Evening'}</Text>
      <Text style={Type.headline}>{timeIn(sit.start, timezone)}–{timeIn(sit.end, timezone)}</Text>
      <Text style={Type.title1} accessibilityRole="header">{top ? standLabel(top.stand_name) : 'No usable stands'}</Text>
      {top ? <>
        <Text style={[Type.footnote, styles.secondary]}>General outlook · any deer</Text>
        <ScoreHero s={top} />
        <StandReasons s={top} />
        <Text style={[Type.footnote, styles.secondary]}>Camera forecast unavailable. Suitability uses the available wind, setup and history; unknown inputs reduce evidence.</Text>
      </> : <Text style={[Type.subhead, styles.secondary]}>Every stand is excluded for this session. There is nothing to recommend.</Text>}
      {!top && sit.excluded.map((s) => <Text key={s.stand_name} style={Type.footnote}>{standLabel(s.stand_name)} · {s.why}</Text>)}
      <Text style={[Type.subhead, styles.secondary]}>{sit.wind ? `Wind from ${compass(sit.wind.dir_deg)} · ${Math.round(sit.wind.mph)} mph` : 'Wind forecast unavailable'}</Text>
      <Text style={[Type.footnote, styles.secondary]}>Scored {ago(computedAt)}</Text>
      <WindNote source={windSource} at={windAt} />
      {top && <Pressable onPress={() => onMap(top.stand_name, sit.sit_id)} accessibilityRole="button" style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
        <Text style={[Type.headline, styles.actionText]}>View stand on map</Text>
        <Icon sf="map" fallback="map-outline" size={20} color={Colors.tint} />
      </Pressable>}
    </View>
  );
}

/**
 * Home's answer for the next sit. Leads with the Stand score (planner scoring,
 * any-deer goal, with its evidence) when it has loaded; until then — or if it
 * cannot be computed — it shows the movement model's own rating, labelled as the
 * camera forecast, so the card never waits on the slow evidence query.
 */
export function HomeForecast({ sit, weekBest, issuedAt, outlook, outlookLoading, onPress, onMap }: {
  sit: Sit;
  weekBest: number;
  issuedAt: string | null;
  outlook?: PropertyOutlook;
  outlookLoading?: boolean;
  onPress: () => void;
  onMap?: (stand: string, sit: string) => void;
}) {
  const { rows, status } = rankSit(sit, outlook);
  const scored = status === 'scored';
  const top = rows[0];
  const fcTop = sit.best; // the camera forecast's highest stand — raw data, not a recommendation
  const fc = top?.forecast ?? null;
  const others = rows.slice(1, 3);
  const sitWind = scored ? outlook?.sits[sit.id]?.wind : null;
  const windDir = scored ? sitWind?.dir_deg ?? null : fcTop.windDirDeg;
  const windMph = scored ? sitWind?.mph ?? null : fcTop.windMph;
  const excluded = outlook?.sits[sit.id]?.excluded ?? [];
  const relative = strength(fcTop.p, weekBest);

  if (status === 'none_usable') {
    return (
      <View style={[homeCard, styles.card]}>
        <Text style={[Type.subhead, styles.secondary]}>Next sit · {sitTitle(sit)} · {sitHours(sit)}</Text>
        <Text style={Type.title2} accessibilityRole="header">No usable stands</Text>
        <Text style={[Type.subhead, styles.secondary]}>Every stand is marked unavailable, unsafe or view-blocked, so there is nothing to recommend.</Text>
        {excluded.slice(0, 6).map((x) => (
          <Text key={x.stand_name} style={Type.footnote}>{standLabel(x.stand_name)} · {x.why}</Text>
        ))}
        <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel="View stands and forecast" style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
          <Text style={[Type.headline, styles.actionText]}>See all stands</Text>
          <Icon sf="chevron.right" fallback="chevron-forward" size={16} color={Colors.tint} weight="semibold" />
        </Pressable>
      </View>
    );
  }

  return (
    <View style={[homeCard, styles.card]}>
      <Text style={[Type.subhead, styles.secondary]}>
        {scored ? 'Best stand for the next sit · any deer' : 'Camera forecast for the next sit'}
      </Text>
      {scored && top ? (
        <Text style={Type.title1} accessibilityRole="header">{standLabel(top.stand_name)}</Text>
      ) : null}
      <Text style={Type.headline}>{sitTitle(sit)} · {sitHours(sit)}</Text>

      {scored && top?.score ? (
        <>
          <ScoreHero s={top.score} />
          <StandReasons s={top.score} />
        </>
      ) : (
        <>
          <Text style={[Type.subhead, styles.secondary]}>
            {status === 'unverified'
              ? "Stand setup couldn't be read, so unavailable or unsafe stands can't be ruled out. This is raw forecast data, not a stand recommendation."
              : outlookLoading ? 'Stand score loading. Until it arrives this is raw forecast data, not a stand recommendation.' : 'Raw forecast data, not a stand recommendation.'}
          </Text>
          <View style={styles.rating}>
            <Text style={[Rounded, styles.percent]} accessibilityLabel={`${HUNT_RATING_LABEL}: ${pct(fcTop.p)}`}>{pct(fcTop.p)}</Text>
            <View style={styles.ratingLabel}>
              <Text style={Type.headline}>Highest {HUNT_RATING_LABEL.toLowerCase()}</Text>
              <Text style={Type.subhead}>{standLabel(fcTop.stand_name)}</Text>
              <Text style={[Type.footnote, { color: relative.color === Colors.tertiaryLabel ? Colors.secondaryLabel : relative.color }]}>{relative.label}</Text>
            </View>
          </View>
        </>
      )}

      {scored && fc ? (
        <View style={styles.support}>
          <Text style={[Type.headline, { color: Colors.label }]}>{HUNT_RATING_LABEL} {pct(fc.p)}</Text>
          <Text style={[Type.footnote, styles.secondary]}>{HUNT_RATING_EXPLAIN}</Text>
        </View>
      ) : scored ? (
        <Text style={[Type.footnote, styles.secondary]}>No trail camera forecast for this stand. The score rests on wind, setup and any history.</Text>
      ) : (
        <Text style={[Type.footnote, styles.secondary]}>{HUNT_RATING_EXPLAIN}</Text>
      )}

      <View style={styles.wind}>
        <Icon sf="wind" fallback="flag-outline" size={20} color={Colors.positive} />
        <View style={styles.windText}>
          <Text style={Type.headline}>
            {windMph == null ? 'Wind speed unknown' : `${Math.round(windMph)} mph`}
            {windDir == null ? ' · direction unknown' : ` · from ${compass(windDir)}`}
          </Text>
          <Text style={[Type.subhead, styles.secondary]}>Forecast wind for the sit</Text>
        </View>
      </View>

      {scored && others.length > 0 && (
        <View style={{ gap: 4 }}>
          <Text style={[Type.subhead, styles.secondary]}>Next best</Text>
          {others.map((r) => (
            <View key={r.stand_name} style={styles.otherRow}>
              <Text style={[Type.subhead, { flex: 1 }]}>{standLabel(r.stand_name)}</Text>
              {r.score ? <ScoreInline s={r.score} /> : <Text style={[Type.subhead, styles.secondary]}>{pct(r.forecast?.p)}</Text>}
            </View>
          ))}
        </View>
      )}
      {outlook && scored && <Text style={[Type.footnote, styles.secondary]}>Scored {ago(outlook.computedAt)}{outlook.missing.length ? ` · unavailable: ${outlook.missing.join(', ')}` : ''}</Text>}
      {outlook && scored && <WindNote source={outlook.windSource} at={outlook.windIssuedAt} />}
      {issuedAt && <Text style={[Type.footnote, styles.secondary]}>Camera forecast issued {ago(issuedAt)}</Text>}
      {scored && top && onMap && <Pressable onPress={() => onMap(top.stand_name, sit.id)} accessibilityRole="button" accessibilityLabel={`View ${standLabel(top.stand_name)} on the map`} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
        <Text style={[Type.headline, styles.actionText]}>View stand on map</Text>
        <Icon sf="map" fallback="map-outline" size={20} color={Colors.tint} />
      </Pressable>}
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel="View stand scores and forecast for all stands" style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
        <Text style={[Type.headline, styles.actionText]}>See all stands</Text>
        <Icon sf="chevron.right" fallback="chevron-forward" size={16} color={Colors.tint} weight="semibold" />
      </Pressable>
    </View>
  );
}

/** D1 will supply any reason-specific explanation; an empty forecast alone supplies none. */
export function ForecastUnavailable({ explanation, onRetry, retrying }: {
  explanation?: string;
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <View style={[homeCard, styles.card]}>
      <Text style={Type.title2}>Forecast unavailable.</Text>
      {explanation && <Text style={[Type.body, styles.secondary]}>{explanation}</Text>}
      <Pressable onPress={onRetry} disabled={retrying} accessibilityRole="button" accessibilityState={{ disabled: retrying, busy: retrying }} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
        <Text style={[Type.headline, styles.actionText]}>{retrying ? 'Refreshing forecast…' : 'Refresh forecast'}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 20, gap: 12 },
  secondary: { color: Colors.secondaryLabel },
  rating: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 16, marginTop: 4 },
  percent: { fontSize: 44, lineHeight: 52, fontWeight: '700', color: Colors.label },
  ratingLabel: { flexShrink: 1, gap: 4 },
  support: { gap: 2 },
  otherRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wind: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Colors.separator },
  windText: { flex: 1, gap: 4 },
  action: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Colors.separator },
  actionText: { color: Colors.tint, flexShrink: 1 },
  pressed: { backgroundColor: Colors.fill },
});
