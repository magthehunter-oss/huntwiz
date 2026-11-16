import React, { useCallback, useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { Colors } from '../../../constants/Colors';
import { EmptyState, ListGroup, ListRow, Shimmer } from '../../../components/ui';
import { useProperty } from '../../../lib/propertyStore';
import { useDataset } from '../../../lib/datasets';
import { buildSits, compass, nextSit, pct } from '../../../lib/forecast';
import { standLabel } from '../../../lib/outlookRank';

// Every camera and stand on the property. Build 10 counted "recent" photos by
// pulling the newest 2,000 detection rows to the phone and tallying them; the
// server-side windowed counts in app_camera_summary answer the same question
// in one small, cached request.

export default function CamerasScreen() {
  const router = useRouter();
  const { selected, loading: propsLoading } = useProperty();
  const codes = useDataset(selected, 'cameraCodes');
  const standsQ = useDataset(selected, 'stands');
  const summaries = useDataset(selected, 'cameras');
  const forecasts = useDataset(selected, 'forecasts');
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([codes.refresh(), standsQ.refresh(), summaries.refresh(), forecasts.refresh()]);
    setRefreshing(false);
  }, [codes, standsQ, summaries, forecasts]);

  const byCode = useMemo(() => new Map((summaries.data ?? []).map((s) => [s.resolved_camera_code, s])), [summaries.data]);

  // Cameras with recent activity first, then the rest alphabetically — a camera
  // that has not fired in 30 days is exactly what you want at the bottom.
  const cameras = useMemo(
    () => [...(codes.data ?? [])].sort((a, b) => {
      const ca = byCode.get(a.code)?.total_30d ?? 0;
      const cb = byCode.get(b.code)?.total_30d ?? 0;
      return cb - ca || a.code.localeCompare(b.code);
    }),
    [codes.data, byCode],
  );

  const upcoming = nextSit(buildSits(forecasts.data ?? []));
  const ratingOf = new Map(upcoming?.stands.map((s) => [s.stand_name, s.p]) ?? []);
  const stands = standsQ.data ?? [];

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.secondaryLabel} />}
    >
      {!propsLoading && !selected ? (
        <EmptyState icon="lock-closed-outline" title="No property access" />
      ) : codes.loading ? (
        <Shimmer height={300} radius={16} />
      ) : (
        <>
          {(codes.error || standsQ.error || summaries.error) && <EmptyState title="Some camera information is unavailable" body="Previously loaded information may be shown. Refresh to check again." action="Try again" onAction={onRefresh} />}
          <ListGroup header={`Cameras · ${cameras.length}`} footer="Counts are classified photos from the last 30 days. Tap a camera for its photos.">
            {cameras.length === 0 ? (
              <ListRow title={codes.error ? 'Camera list unavailable' : 'No cameras on this property'} last />
            ) : (
              cameras.map((c, i) => {
                const s = byCode.get(c.code);
                return (
                  <ListRow
                    key={c.code}
                    title={c.code}
                    subtitle={
                      s && s.total_30d > 0
                        ? `${s.total_30d.toLocaleString()} photos · ${s.deer_30d.toLocaleString()} deer`
                        : summaries.loading || summaries.error ? 'Activity unavailable' : s ? 'No classified photos in 30 days' : 'No activity summary available'
                    }
                    value={c.latitude != null && c.longitude != null ? undefined : 'Unmapped'}
                    onPress={() => router.push({ pathname: '/photos', params: { camera: c.code } })}
                    last={i === cameras.length - 1}
                  />
                );
              })
            )}
          </ListGroup>

          <ListGroup
            header={`Stands · ${stands.length}`}
            footer="Camera forecast is the predicted chance a camera records a deer during the sit. It is not stand suitability or a hunter’s chance of seeing deer."
          >
            {stands.length === 0 ? (
              <ListRow title={standsQ.error ? 'Stand list unavailable' : 'No stands mapped on this property'} last />
            ) : (
              stands.map((s, i) => {
                const meta = [
                  s.stand_type,
                  s.elevation != null ? `${s.elevation.toLocaleString()} ft` : null,
                  s.facing_deg != null ? `faces ${compass(s.facing_deg)}` : null,
                  s.camera_code ?? 'no camera',
                ].filter(Boolean).join(' · ');
                const p = ratingOf.get(s.stand_name);
                return (
                  <ListRow
                    key={s.stand_name}
                    title={standLabel(s.stand_name)}
                    subtitle={meta}
                    value={p != null ? `Camera forecast ${pct(p)}` : undefined}
                    onPress={() => router.push({ pathname: '/map', params: { stand: s.stand_name, property: selected!.slug, sit: upcoming?.id } })}
                    last={i === stands.length - 1}
                  />
                );
              })
            )}
          </ListGroup>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.background },
  content: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 40 },
});
