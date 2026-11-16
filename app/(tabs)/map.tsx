import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';
import MapView, { Callout, Circle, Marker, Polygon, Polyline, PROVIDER_DEFAULT } from 'react-native-maps';
import { Colors, SpeciesColor } from '../../constants/Colors';
import { Type } from '../../constants/Type';
import { Glass } from '../../components/Glass';
import { Icon } from '../../components/Icon';
import { PropertyPicker } from '../../components/PropertyPicker';
import { SessionPicker, sessionLabel } from '../../components/SessionPicker';
import { EmptyState, Loading } from '../../components/ui';
import { useProperty } from '../../lib/propertyStore';
import { useDataset } from '../../lib/datasets';
import { ago, buildSits, compass, pct, strength } from '../../lib/forecast';
import { standLanes, wedgePoints, type StandOutlook } from '../../lib/planner';
import { standLabel, standOutlook } from '../../lib/outlook';
import { mapSessions, propertyWindArrows, standStatus, windArrow, windToward } from '../../lib/mapPresentation';
import { useNow } from '../../lib/useNow';
import { useReducedMotion } from 'react-native-reanimated';
import { ScoreHero, scoreColor } from '../../components/StandScore';
import { WindNote } from '../../components/WindNote';

// The property map: cameras, stands, feeders, trails, and a heat layer of
// recent deer activity. Apple Maps (PROVIDER_DEFAULT) needs no API key.
//
// Build 14: the overview is clean — stands with their Stand score for the chosen
// sit, and ONE wind chip. Selecting a stand reveals what it watches (facing
// wedges), the wind flow, and two separate wind readings from the planner's own
// scoring: wind at the stand (does your scent blow into what you watch) and wind
// on the walk in (does it push scent ahead of you). They are never combined.
//
// Build 11: every stand pin carried the next sit's Hunt Rating, so the
// map answers "where to hunt" spatially, and the heat layer is recent DEER
// (30 days) rather than all-time photos of anything — raccoons and empty
// frames used to make a busy trail camera glow brightest. Data comes through
// the shared cache (build 10's map was the one screen that refetched all five
// datasets on every visit).

type MapKind = 'standard' | 'hybrid';

export default function MapScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ stand?: string; sit?: string; property?: string }>();
  const now = useNow();
  const reduce = useReducedMotion();
  const { height } = useWindowDimensions();
  const { properties, selected, select, loading: propsLoading } = useProperty();
  const cameraCodes = useDataset(selected, 'cameraCodes');
  const standsQ = useDataset(selected, 'stands');
  const featuresQ = useDataset(selected, 'mapFeatures');
  const summaries = useDataset(selected, 'cameras');
  const forecasts = useDataset(selected, 'forecasts');
  const outlook = useDataset(selected, 'outlook');
  const settingsQ = useDataset(selected, 'standSettings');
  const weatherIssued = useDataset(selected, 'weatherIssued');
  const [selectedSit, setSelectedSit] = useState<string | null>(null);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [kind, setKind] = useState<MapKind>('hybrid');
  const [legendOpen, setLegendOpen] = useState(false);
  const mapRef = useRef<MapView>(null);
  // The map can rotate; the chip's arrow counter-rotates by the map's heading so it
  // always points the true direction the wind blows toward.
  const [heading, setHeading] = useState(0);

  const cameras = useMemo(
    () => (cameraCodes.data ?? []).filter((c) => c.latitude != null && c.longitude != null),
    [cameraCodes.data],
  );
  const stands = useMemo(() => (standsQ.data ?? []).filter((s) => s.lat != null && s.lon != null), [standsQ.data]);
  const points = useMemo(
    () => (featuresQ.data ?? []).filter((f) => f.geometry === 'point' && f.latitude != null && f.longitude != null),
    [featuresQ.data],
  );
  const lines = useMemo(
    () => (featuresQ.data ?? []).filter((f) => (f.geometry === 'line' || f.geometry === 'area') && (f.geometry_json?.length ?? 0) >= 2),
    [featuresQ.data],
  );
  const counts = useMemo(() => new Map((summaries.data ?? []).map((s) => [s.resolved_camera_code, s])), [summaries.data]);

  // Heat = deer in the last 30 days; all-time deer only when the month is empty
  // everywhere (an ingestion gap), so the layer never goes blank.
  const heatOf = useMemo(() => {
    const any30 = (summaries.data ?? []).some((s) => s.deer_30d > 0);
    return (code: string) => {
      const s = counts.get(code);
      return s ? (any30 ? s.deer_30d : s.deer) : 0;
    };
  }, [summaries.data, counts]);
  const heatWindow = (summaries.data ?? []).some((s) => s.deer_30d > 0) ? 'last 30 days' : 'all time';
  const maxHeat = Math.max(1, ...cameras.map((c) => heatOf(c.code)));

  const sits = useMemo(() => buildSits(forecasts.data ?? [], now), [forecasts.data, now]);
  const weekBest = Math.max(0, ...sits.map((s) => s.best.p));
  // The sits the chip can step through: the planner's scored sits when available,
  // else the movement forecast's.
  const sitChoices = useMemo(() => mapSessions(sits, outlook.data, now), [outlook.data, sits, now]);
  const activeSit = sitChoices.find((s) => s.id === selectedSit) ?? sitChoices[0] ?? null;
  const activeForecastSit = sits.find((x) => x.id === activeSit?.id) ?? null;
  const ratingOf = useMemo(() => new Map(activeForecastSit?.stands.map((s) => [s.stand_name, s]) ?? []), [activeForecastSit]);
  useEffect(() => { setSelectedSit(null); setPicked(null); setLegendOpen(false); setSessionsOpen(false); }, [selected?.slug]);
  useEffect(() => {
    if (params.property !== selected?.slug || !params.stand) return;
    setPicked(params.stand);
    setSelectedSit(params.sit ?? null);
    setLegendOpen(false);
    router.setParams({ stand: undefined, sit: undefined, property: undefined });
  }, [params.stand, params.sit, params.property, selected?.slug, router]);
  const unverified = outlook.data?.eligibility === 'unknown';
  const settingsBy = useMemo(() => new Map((settingsQ.data ?? []).map((x) => [x.stand_name, x])), [settingsQ.data]);
  const pickedStand = picked ? (standsQ.data ?? []).find((x) => x.stand_name === picked) ?? null : null;

  const allPoints = useMemo(() => {
    const pts: { latitude: number; longitude: number }[] = [];
    for (const c of cameras) pts.push({ latitude: c.latitude!, longitude: c.longitude! });
    for (const s of stands) pts.push({ latitude: s.lat!, longitude: s.lon! });
    for (const f of points) pts.push({ latitude: f.latitude!, longitude: f.longitude! });
    for (const f of lines) for (const [latitude, longitude] of f.geometry_json ?? []) pts.push({ latitude, longitude });
    return pts;
  }, [cameras, stands, points, lines]);

  const fit = useCallback((animated: boolean) => {
    if (allPoints.length >= 2) {
      mapRef.current?.fitToCoordinates(allPoints, {
        edgePadding: { top: insets.top + 90, right: 60, bottom: insets.bottom + 110, left: 60 },
        animated,
      });
    } else if (allPoints.length === 1) {
      mapRef.current?.animateToRegion({ ...allPoints[0], latitudeDelta: 0.008, longitudeDelta: 0.008 }, animated ? 250 : 0);
    }
  }, [allPoints, insets]);

  // Fit to the property's own assets whenever they change (property switch).
  useEffect(() => {
    const t = setTimeout(() => fit(false), 300);
    return () => clearTimeout(t);
  }, [fit]);

  async function refreshMap() {
    if (refreshing) return;
    setRefreshing(true);
    try { await Promise.all([cameraCodes.refresh(), standsQ.refresh(), featuresQ.refresh(), summaries.refresh(), forecasts.refresh(), outlook.refresh(), settingsQ.refresh()]); }
    finally { setRefreshing(false); }
  }

  if (!propsLoading && !selected) {
    return (
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <EmptyState icon="lock-closed-outline" title="No property access" body="The map appears once you're added to a property." />
      </View>
    );
  }
  if (!selected || (cameraCodes.loading && standsQ.loading)) {
    return (
      <View style={[styles.root, { paddingTop: insets.top + 40 }]}>
        <Loading label="Loading map…" />
      </View>
    );
  }

  const unmapped = (cameraCodes.data?.length ?? 0) - cameras.length;

  return (
    <View style={styles.root}>
      <MapView
        key={selected.slug}
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        provider={PROVIDER_DEFAULT}
        mapType={kind}
        initialRegion={{
          latitude: selected.latitude ?? allPoints[0]?.latitude ?? 0,
          longitude: selected.longitude ?? allPoints[0]?.longitude ?? 0,
          latitudeDelta: selected.latitude != null || allPoints.length ? 0.02 : 100,
          longitudeDelta: selected.longitude != null || allPoints.length ? 0.02 : 100,
        }}
        showsCompass
        showsScale
        rotateEnabled
        pitchEnabled={false}
        toolbarEnabled={false}
        userInterfaceStyle="dark"
        onMapReady={() => fit(false)}
        onRegionChangeComplete={() => { mapRef.current?.getCamera().then((c) => setHeading(c.heading ?? 0)).catch(() => {}); }}
        onPress={(e) => { if (e.nativeEvent.action !== 'marker-press') setPicked(null); }}
      >
        {/* Heat — radius and opacity scale with recent deer photos */}
        {cameras.map((c) => {
          const n = heatOf(c.code);
          if (n === 0) return null;
          const t = n / maxHeat;
          return (
            <Circle
              key={`heat-${c.code}`}
              center={{ latitude: c.latitude!, longitude: c.longitude! }}
              radius={50 + 190 * Math.sqrt(t)}
              fillColor={`rgba(201,160,74,${0.1 + 0.25 * t})`}
              strokeColor="rgba(201,160,74,0.3)"
              strokeWidth={1}
            />
          );
        })}

        {/* Trails and boundaries */}
        {lines.map((f) => {
          const coords = (f.geometry_json ?? []).map(([lat, lon]) => ({ latitude: lat, longitude: lon }));
          return f.geometry === 'area' ? (
            <Polygon key={`f-${f.id}`} coordinates={coords} strokeColor={Colors.tint} strokeWidth={2} fillColor="rgba(201,160,74,0.08)" />
          ) : (
            <Polyline
              key={`f-${f.id}`}
              coordinates={coords}
              strokeColor={f.feature_type === 'boundary' ? Colors.tint : 'rgba(238,232,210,0.7)'}
              strokeWidth={f.feature_type === 'boundary' ? 3 : 2}
              lineDashPattern={f.feature_type === 'trail' ? [6, 4] : undefined}
            />
          );
        })}

        {/* Cameras */}
        {cameras.map((c) => {
          const s = counts.get(c.code);
          return (
            <Marker
              key={`cam-${c.code}`}
              coordinate={{ latitude: c.latitude!, longitude: c.longitude! }}
              onCalloutPress={() => router.push({ pathname: '/photos', params: { camera: c.code } })}
              anchor={{ x: 0.5, y: 0.5 }}
              tracksViewChanges={false}
            >
              <View style={[styles.pin, { backgroundColor: SpeciesColor.deer }]}>
                <Icon sf="video.fill" fallback="videocam" size={11} color={Colors.onTint} />
              </View>
              <Callout tooltip>
                <View style={styles.callout}>
                  <Text style={Type.headline}>{c.code}</Text>
                  <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
                    {s ? `${s.deer_30d.toLocaleString()} deer this month · ${s.deer.toLocaleString()} all time` : 'No classified photos'}
                  </Text>
                  <Text style={[Type.footnote, { color: Colors.tint, marginTop: 6, fontWeight: '600' }]}>View photos ›</Text>
                </View>
              </Callout>
            </Marker>
          );
        })}

        {/* Stands, with the chosen sit's Stand score */}
        {stands.map((s) => {
          const sc = activeSit ? standOutlook(outlook.data, activeSit.id, s.stand_name) : null;
          // With setup read and this sit scored, a stand that is not in the list is excluded
          // (unavailable/unsafe/blocked): no number beside it. With setup unreadable: no numbers.
          const sitScored = !!(activeSit && outlook.data?.eligibility === 'verified' && outlook.data.sits[activeSit.id]);
          const hideNumber = unverified || (sitScored && !sc);
          const r = hideNumber ? undefined : ratingOf.get(s.stand_name);
          const st = r ? strength(r.p, weekBest) : null;
          const color = sc ? scoreColor(sc.score) : st?.color;
          const sel = picked === s.stand_name;
          return (
            <Marker
              key={`stand-${s.stand_name}`}
              coordinate={{ latitude: s.lat!, longitude: s.lon! }}
              anchor={{ x: 0.5, y: 1 }}
              onPress={(e) => { e.stopPropagation?.(); Haptics.selectionAsync().catch(() => {}); setLegendOpen(false); setPicked(sel ? null : s.stand_name); }}
              zIndex={sel ? 10 : 1}
            >
              <View style={styles.standWrap} accessible accessibilityLabel={`${standLabel(s.stand_name)}${sc ? `, stand score ${Math.round(sc.score)} out of 10` : ''}`}>
                <View style={[styles.standBubble, color ? { borderColor: color } : null, sel && styles.standBubbleSel]}>
                  <Text style={[styles.standName]} numberOfLines={1}>{standLabel(s.stand_name)}</Text>
                  {sc ? (
                    <Text style={[styles.standPct, { color: color === Colors.tertiaryLabel ? Colors.secondaryLabel : color }]}>{Math.round(sc.score)}/10</Text>
                  ) : r ? (
                    <Text style={[styles.standPct, { color: st!.color === Colors.tertiaryLabel ? Colors.secondaryLabel : st!.color }]}>{pct(r.p)}</Text>
                  ) : hideNumber ? (
                    <Text style={[styles.standPct, { color: Colors.tertiaryLabel }]}>–</Text>
                  ) : null}
                </View>
                <View style={[styles.standStem, color ? { backgroundColor: color } : null]} />
              </View>
            </Marker>
          );
        })}

        {/* Wind across the property: a few faint arrows drawn on the map itself, so
            they stay true when the map rotates. Hidden while a stand is selected
            (it gets its own arrow). */}
        {!pickedStand && activeSit?.wind
          ? propertyWindArrows((standsQ.data ?? []).flatMap((x) => (x.lat != null && x.lon != null ? [{ lat: x.lat, lon: x.lon }] : [])), activeSit.wind.dir_deg)
            .map((arrow, i) => (
              <React.Fragment key={`wind-${i}`}>
                <Polyline coordinates={arrow.shaft} strokeColor="rgba(255,255,255,0.45)" strokeWidth={2} />
                <Polyline coordinates={arrow.head} strokeColor="rgba(255,255,255,0.55)" strokeWidth={2.5} />
              </React.Fragment>
            ))
          : null}

        {/* The selected stand: what it watches, and where the wind carries */}
        {pickedStand?.lat != null && pickedStand.lon != null ? (() => {
          const lanes = standLanes(settingsBy.get(pickedStand.stand_name), pickedStand);
          const wind = activeSit?.wind ?? null;
          const arrow = wind ? windArrow(pickedStand.lat!, pickedStand.lon!, wind.dir_deg) : null;
          return (
            <>
              {lanes.map((l, i) => (
                <Polygon
                  key={`lane-${i}`}
                  coordinates={wedgePoints(pickedStand.lat!, pickedStand.lon!, l)}
                  fillColor="rgba(238,232,210,0.18)"
                  strokeColor="rgba(238,232,210,0.8)"
                  strokeWidth={1.5}
                />
              ))}
              {arrow ? (
                <>
                <Polyline
                  coordinates={arrow.shaft}
                  strokeColor="rgba(255,255,255,0.9)"
                  strokeWidth={2}
                  lineDashPattern={[2, 5]}
                />
                <Polyline coordinates={arrow.head} strokeColor="rgba(255,255,255,0.9)" strokeWidth={3} />
                </>
              ) : null}
            </>
          );
        })() : null}

        {/* Feeders / access / misc */}
        {points.map((f) => (
          <Marker key={`pf-${f.id}`} coordinate={{ latitude: f.latitude!, longitude: f.longitude! }} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false}>
            <View style={[styles.pin, styles.pinSmall, { backgroundColor: f.feature_type === 'feeder' ? Colors.positive : Colors.surfaceRaised }]}>
              <Icon
                sf={f.feature_type === 'feeder' ? 'leaf.fill' : f.feature_type === 'access' ? 'figure.walk' : 'flag.fill'}
                fallback={f.feature_type === 'feeder' ? 'leaf' : f.feature_type === 'access' ? 'walk' : 'flag'}
                size={9}
                color={f.feature_type === 'feeder' ? Colors.onTint : Colors.label}
              />
            </View>
            <Callout tooltip>
              <View style={styles.callout}>
                <Text style={Type.headline}>{f.name}</Text>
                <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>{f.feature_type}</Text>
              </View>
            </Callout>
          </Marker>
        ))}
      </MapView>

      {/* Title capsule — tap to switch property */}
      <View style={[styles.topRow, { top: insets.top + 8 }]} pointerEvents="box-none">
        <View style={{ flex: 1, marginRight: 12, gap: 8 }}>
          <Glass style={styles.titleCapsule}>
              <PropertyPicker properties={properties} selected={selected} onSelect={select} compact />
              <Text style={[Type.caption1, { color: Colors.secondaryLabel }]}>
                {cameras.length} cameras · {stands.length} stands{unmapped > 0 ? ` · ${unmapped} unmapped` : ''}
              </Text>
          </Glass>
          <Glass style={styles.windChip} interactive>
            <Pressable onPress={() => { if (activeSit) setSessionsOpen(true); else refreshMap(); }} accessibilityRole="button"
              accessibilityLabel={activeSit ? `Choose hunting session. ${sessionLabel(activeSit)}` : 'No upcoming sessions. Refresh map'} style={styles.windInner}>
              {activeSit?.wind ? (
                <View style={{ transform: [{ rotate: `${(windToward(activeSit.wind.dir_deg) - heading + 360) % 360}deg` }] }}
                  accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                  <Icon sf="location.north.fill" fallback="navigate" size={20} color={Colors.label} />
                </View>
              ) : (
                <Icon sf="wind" fallback="flag-outline" size={20} color={Colors.label} />
              )}
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[Type.footnote, { fontWeight: '600' }]}>{activeSit ? sessionLabel(activeSit) : 'No upcoming sessions'}</Text>
                <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
                  {activeSit?.wind ? `From ${compass(activeSit.wind.dir_deg)} → toward ${compass(windToward(activeSit.wind.dir_deg))} · ${Math.round(activeSit.wind.mph)} mph` : 'Wind forecast unavailable'}
                </Text>
                {outlook.data && now - Date.parse(outlook.data.computedAt) > 30 * 60_000 && <Text style={[Type.footnote, { color: Colors.warning }]}>Scored {ago(outlook.data.computedAt)}</Text>}
                {outlook.data?.eligibility === 'verified' && outlook.data.sits[activeSit?.id ?? '']
                  ? <WindNote source={outlook.data.windSource} at={outlook.data.windIssuedAt} />
                  : <WindNote source={weatherIssued.data ? 'server' : 'none'} at={weatherIssued.data} />}
              </View>
              <Icon sf="chevron.down" fallback="chevron-down" size={12} color={Colors.secondaryLabel} />
            </Pressable>
          </Glass>
          {(cameraCodes.error || standsQ.error || featuresQ.error || summaries.error || forecasts.error || outlook.error || settingsQ.error) && <Glass style={{ padding: 12, borderRadius: 14 }}>
            <Text style={[Type.footnote, { color: Colors.warning }]}>Some map information couldn’t refresh. Previously loaded information may be shown.</Text>
          </Glass>}
          {!allPoints.length && !cameraCodes.loading && !standsQ.loading && !featuresQ.loading && <Glass style={{ padding: 12, borderRadius: 14 }}>
            <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>No mapped locations are available for this property.</Text>
          </Glass>}
        </View>

        <Glass style={styles.buttonStack} interactive>
          <Pressable
            onPress={() => { Haptics.selectionAsync().catch(() => {}); setKind(kind === 'hybrid' ? 'standard' : 'hybrid'); }}
            style={styles.mapBtn}
            accessibilityRole="button"
            accessibilityLabel={kind === 'hybrid' ? 'Show standard map' : 'Show satellite map'}
          >
            <Icon sf={kind === 'hybrid' ? 'map' : 'globe.americas.fill'} fallback={kind === 'hybrid' ? 'map-outline' : 'earth'} size={18} color={Colors.label} />
          </Pressable>
          <View style={styles.btnRule} />
          <Pressable onPress={() => fit(!reduce)} style={styles.mapBtn} accessibilityRole="button" accessibilityLabel="Show whole property">
            <Icon sf="scope" fallback="scan-outline" size={18} color={Colors.label} />
          </Pressable>
          <View style={styles.btnRule} />
          <Pressable onPress={() => { setPicked(null); setLegendOpen((v) => !v); }} style={styles.mapBtn} accessibilityRole="button" accessibilityState={{ expanded: legendOpen }} accessibilityLabel="Legend">
            <Icon sf={legendOpen ? 'info.circle.fill' : 'info.circle'} fallback="information-circle-outline" size={18} color={Colors.label} />
          </Pressable>
          <View style={styles.btnRule} />
          <Pressable onPress={refreshMap} disabled={refreshing} style={styles.mapBtn} accessibilityRole="button" accessibilityLabel="Refresh map information" accessibilityState={{ disabled: refreshing, busy: refreshing }}>
            <Icon sf="arrow.clockwise" fallback="refresh" size={18} color={refreshing ? Colors.secondaryLabel : Colors.label} />
          </Pressable>
        </Glass>
      </View>

      {/* Selected stand */}
      {pickedStand ? (
        <StandPanel
          standName={pickedStand.stand_name}
          sitText={activeSit ? sessionLabel(activeSit) : 'No session available'}
          score={activeSit ? standOutlook(outlook.data, activeSit.id, pickedStand.stand_name) : null}
          cameraCode={pickedStand.camera_code}
          noScoreText={standStatus(outlook.data, activeSit?.id, pickedStand.stand_name, outlook.loading)}
          mapped={pickedStand.lat != null && pickedStand.lon != null}
          maxHeight={height * 0.43}
          bottom={insets.bottom + 70}
          onPhotos={() => router.push({ pathname: '/photos', params: { camera: pickedStand.camera_code! } })}
          onPlan={() => router.push('/planner')}
          onClose={() => setPicked(null)}
        />
      ) : null}

      {legendOpen && (
        <Glass style={[styles.legend, { bottom: insets.bottom + 70 }]}>
          <LegendRow color={SpeciesColor.deer} sf="video.fill" label="Camera — tap for photos" />
          <LegendRow color={Colors.positive} label="Stand — /10 is suitability; % is a camera forecast only" stand />
          <LegendRow color={Colors.label} label="Viewing lanes show facing, not safe shooting directions. The arrow shows wind flow." />
          <LegendRow color={Colors.positive} sf="leaf.fill" label="Feeder" />
          <LegendRow color="rgba(201,160,74,0.45)" label={`Heat — deer photos, ${heatWindow}`} />
        </Glass>
      )}
      <SessionPicker visible={sessionsOpen} sessions={sitChoices} selectedId={activeSit?.id} onSelect={setSelectedSit} onClose={() => setSessionsOpen(false)} />
    </View>
  );
}

/** Quality chip for one wind reading, from the planner's own 0–1 value. */
function windTone(v: number | null, access = false): { word: string; color: string } {
  if (v == null) return { word: 'Unknown', color: Colors.secondaryLabel };
  return v >= (access ? 0.6 : 0.75) ? { word: 'Favorable', color: Colors.positive } : v >= (access ? 0.35 : 0.4) ? { word: 'Crosswind', color: Colors.label } : { word: 'Unfavorable', color: Colors.negative };
}

function StandPanel({ standName, sitText, score, cameraCode, noScoreText, bottom, maxHeight, mapped, onPhotos, onPlan, onClose }: {
  standName: string;
  sitText: string;
  score: StandOutlook | null;
  cameraCode: string | null;
  noScoreText: string;
  bottom: number;
  maxHeight: number;
  mapped: boolean;
  onPhotos: () => void;
  onPlan: () => void;
  onClose: () => void;
}) {
  const stand = score?.components.find((c) => c.key === 'stand_wind');
  const access = score?.components.find((c) => c.key === 'access_wind');
  return (
    <Glass style={[styles.panel, { bottom, maxHeight }]}>
      <ScrollView contentContainerStyle={{ gap: 10 }}>
      <View style={styles.panelHead}>
        <View style={{ flex: 1 }}>
          <Text style={Type.headline}>{standLabel(standName)}</Text>
          <Text style={[Type.caption1, { color: Colors.secondaryLabel }]}>{sitText} · any deer</Text>
        </View>
        <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close stand details" hitSlop={10} style={styles.panelClose}>
          <Icon sf="xmark" fallback="close" size={14} color={Colors.secondaryLabel} weight="semibold" />
        </Pressable>
      </View>
      {score ? (
        <>
          <ScoreHero s={score} size={34} />
          <WindLine title="Wind at the stand" comp={stand} />
          <WindLine title="Wind on the walk in" comp={access} access />
        </>
      ) : (
        <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>{noScoreText}</Text>
      )}
      {!mapped && <Text style={[Type.footnote, { color: Colors.warning }]}>This stand has no map coordinates yet.</Text>}
      <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>Viewing lanes show facing. Favorable wind does not establish a safe position or shooting direction.</Text>
      {cameraCode ? (
        <Pressable onPress={onPhotos} accessibilityRole="button" style={styles.panelBtn}>
          <Text style={[Type.subhead, { color: Colors.tint, fontWeight: '600' }]}>View camera photos</Text>
          <Icon sf="chevron.right" fallback="chevron-forward" size={12} color={Colors.tint} weight="semibold" />
        </Pressable>
      ) : null}
      <Pressable onPress={onPlan} accessibilityRole="button" style={styles.panelBtn}>
        <Text style={[Type.subhead, { color: Colors.tint, fontWeight: '600' }]}>Open Hunt Planner</Text>
        <Icon sf="chevron.right" fallback="chevron-forward" size={12} color={Colors.tint} />
      </Pressable>
      </ScrollView>
    </Glass>
  );
}

function WindLine({ title, comp, access }: { title: string; comp?: { known: boolean; value: number; line: string }; access?: boolean }) {
  const tone = windTone(comp?.known ? comp.value : null, access);
  return (
    <View style={{ gap: 2 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={[Type.footnote, { color: Colors.secondaryLabel, fontWeight: '600' }]}>{title}</Text>
        <Text style={[Type.footnote, { color: tone.color, fontWeight: '600' }]}>{tone.word}</Text>
      </View>
      <Text style={[Type.caption1, { color: Colors.label }]}>{comp?.line ?? 'Not available.'}</Text>
    </View>
  );
}

function LegendRow({ color, sf, label, stand }: {
  color: string;
  sf?: React.ComponentProps<typeof Icon>['sf'];
  label: string;
  stand?: boolean;
}) {
  return (
    <View style={styles.legendRow}>
      <View style={[styles.legendDot, { backgroundColor: color }, stand && { borderRadius: 4 }]}>
        {sf ? <Icon sf={sf} fallback="ellipse" size={9} color={Colors.onTint} /> : null}
      </View>
      <Text style={[Type.footnote, { color: Colors.label, flex: 1 }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.background },

  pin: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#fff',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.35,
    shadowRadius: 2,
  },
  pinSmall: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5 },

  standWrap: { alignItems: 'center' },
  standBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 10,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(15,43,41,0.94)',
    borderWidth: 1.5,
    borderColor: 'rgba(238,232,210,0.5)',
    maxWidth: 150,
  },
  standName: { fontSize: 12, fontWeight: '600', color: Colors.label, flexShrink: 1 },
  standPct: { fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] },
  standStem: { width: 2, height: 8, backgroundColor: 'rgba(238,232,210,0.5)' },

  callout: {
    backgroundColor: 'rgba(15,43,41,0.97)',
    borderRadius: 14,
    borderCurve: 'continuous',
    paddingHorizontal: 14,
    paddingVertical: 11,
    minWidth: 170,
    maxWidth: 260,
  },

  topRow: {
    position: 'absolute',
    left: 12,
    right: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  titleCapsule: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 18,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  windChip: { borderRadius: 16, borderCurve: 'continuous', overflow: 'hidden' },
  windInner: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 8, minHeight: 44 },
  panel: { position: 'absolute', left: 12, right: 12, padding: 14, gap: 10, borderRadius: 18, borderCurve: 'continuous', overflow: 'hidden' },
  panelHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  panelClose: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  panelBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 },
  standBubbleSel: { borderWidth: 2.5, backgroundColor: 'rgba(15,43,41,1)' },
  buttonStack: { borderRadius: 14, borderCurve: 'continuous', overflow: 'hidden' },
  mapBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  btnRule: { height: StyleSheet.hairlineWidth, backgroundColor: Colors.separator },

  legend: {
    position: 'absolute',
    left: 12,
    right: 12,
    padding: 12,
    gap: 8,
    borderRadius: 16,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  legendDot: { width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
});
