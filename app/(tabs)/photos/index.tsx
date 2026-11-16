import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Image } from 'expo-image';
import type { NativeStackHeaderItem } from '@react-navigation/native-stack';
import { Colors, SpeciesColor } from '../../../constants/Colors';
import { Type } from '../../../constants/Type';
import { Icon } from '../../../components/Icon';
import { PhotoViewer } from '../../../components/PhotoViewer';
import { EmptyState, Segmented, Shimmer } from '../../../components/ui';
import { useProperty } from '../../../lib/propertyStore';
import { useDataset } from '../../../lib/datasets';
import { cacheKey, cachedFetch, peek } from '../../../lib/cache';
import {
  Detection,
  GALLERY_SPECIES,
  fetchDetections,
  photoCacheKey,
  photoUrls,
  captureTimeOf,
  formatCaptureTime,
} from '../../../lib/huntData';

// Photos, rebuilt as a Photos-app grid: square thumbnails edge to edge with
// hairline gutters, and a full-screen viewer that swipes between photos and
// pinch/double-tap zooms (components/PhotoViewer.tsx).
//
// Filters are the owner's: "deer, bear and all, no turkey". Every filter is
// restricted to rows whose photo is actually in Storage — build 10 filled the
// grid with placeholder tiles for anything not uploaded, which is why the Bear
// tab looked broken: not one bear photo had ever been uploaded (the pipeline
// archived deer only). Bears are archived now (Baseline/pipeline.py
// --archive-photos), and a filter that can only show real photos can't show a
// wall of placeholders again.

type Filter = 'deer' | 'bear' | 'all';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'deer', label: 'Deer' },
  { key: 'bear', label: 'Bear' },
  { key: 'all', label: 'All' },
];

const PAGE_SIZE = 60; // divisible by 3 so pages land on full rows
const GAP = 2;

function query(slug: string, filter: Filter, camera: string | null, offset: number) {
  return fetchDetections({
    propertySlug: slug,
    cameraCode: camera,
    category: filter === 'all' ? null : filter,
    categories: filter === 'all' ? GALLERY_SPECIES : undefined,
    withPhoto: true,
    limit: PAGE_SIZE,
    offset,
  });
}

export default function PhotosScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const { properties, selected, select, loading: propsLoading } = useProperty();
  const params = useLocalSearchParams<{ camera?: string }>();
  const cams = useDataset(selected, 'cameras');

  const [camera, setCamera] = useState<string | null>(params.camera ?? null);
  const [filter, setFilter] = useState<Filter>('deer');
  const [rows, setRows] = useState<Detection[]>([]);
  const [urls, setUrls] = useState<Map<number, string>>(new Map());
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [viewer, setViewer] = useState<number | null>(null);
  // Guards against a slow response for an old filter landing after a new one.
  const requestSeq = useRef(0);
  const pageInFlight = useRef(false);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);

  const slug = selected?.slug ?? null;
  const previousSlug = useRef(slug);
  const queryKey = slug ? cacheKey(slug, `photos:${filter}:${camera ?? 'all'}`) : null;
  const visibleRows = loadedKey === queryKey ? rows : [];
  const cell = Math.floor((width - GAP * 2) / 3);

  useEffect(() => {
    setCamera(params.camera ?? null);
  }, [params.camera]);
  useEffect(() => {
    if (previousSlug.current !== slug) {
      previousSlug.current = slug;
      setCamera(null);
      router.setParams({ camera: undefined });
    }
  }, [slug, router]);

  const loadPage = useCallback(
    async (offset: number, replace: boolean, force = false) => {
      if (!slug) { setRows([]); setLoadedKey(null); return; }
      if (!replace && pageInFlight.current) return;
      pageInFlight.current = true;
      const seq = ++requestSeq.current;
      const key = cacheKey(slug, `photos:${filter}:${camera ?? 'all'}`);
      if (replace) {
        setLoadingMore(false);
        // First page comes through the screen cache, so returning to the tab —
        // or to a filter already seen — paints instantly.
        const cached = peek<Detection[]>(key);
        if (cached && !force) {
          setRows(cached);
          setLoadedKey(key);
          setLoading(false);
          setExhausted(cached.length < PAGE_SIZE);
          photoUrls(cached).then((u) => { if (seq === requestSeq.current) setUrls(u); }).catch(() => {});
        } else {
          setLoading(true);
        }
      } else {
        setLoadingMore(true);
      }
      setError(null);
      try {
        const page = replace
          ? await cachedFetch(key, () => query(slug, filter, camera, 0), { force })
          : await query(slug, filter, camera, offset);
        const signed = await photoUrls(page);
        if (seq !== requestSeq.current) return;
        setExhausted(page.length < PAGE_SIZE);
        setRows((prev) => (replace ? page : [...prev, ...page]));
        setLoadedKey(key);
        setUrls((prev) => {
          const next = replace ? new Map<number, string>() : new Map(prev);
          signed.forEach((v, k) => next.set(k, v));
          return next;
        });
      } catch (e: any) {
        if (seq !== requestSeq.current) return;
        if (replace && !peek(key)) setRows([]);
        setError(e?.message ?? 'Could not load photos.');
      } finally {
        if (seq === requestSeq.current) {
          setLoading(false);
          setLoadingMore(false);
          pageInFlight.current = false;
        }
      }
    },
    [slug, camera, filter],
  );

  useEffect(() => {
    setViewer(null);
    loadPage(0, true);
    return () => { requestSeq.current++; pageInFlight.current = false; };
  }, [loadPage]);

  async function onRefresh() {
    setRefreshing(true);
    await loadPage(0, true, true);
    setRefreshing(false);
  }

  const onEndReached = useCallback(() => {
    if (loading || loadingMore || error || exhausted || visibleRows.length === 0) return;
    loadPage(visibleRows.length, false);
  }, [loading, loadingMore, error, exhausted, visibleRows.length, loadPage]);

  // Cameras worth filtering by: those that have ever seen a deer or a bear.
  const cameraChoices = useMemo(
    () => (cams.data ?? [])
      .filter((c) => c.deer > 0 || c.bear > 0)
      .map((c) => c.resolved_camera_code)
      .sort((a, b) => a.localeCompare(b)),
    [cams.data],
  );

  const headerItems = useCallback((): NativeStackHeaderItem[] => {
    const items: NativeStackHeaderItem[] = [
      {
        type: 'menu',
        label: 'Filter',
        icon: { type: 'sfSymbol', name: camera ? 'line.3.horizontal.decrease.circle.fill' : 'line.3.horizontal.decrease.circle' },
        menu: {
          items: [
            ...(properties.length > 1
              ? [{
                  type: 'submenu' as const,
                  label: 'Property',
                  inline: true,
                  items: properties.map((p) => ({
                    type: 'action' as const,
                    label: p.display_name,
                    state: p.slug === selected?.slug ? ('on' as const) : ('off' as const),
                    onPress: () => { setCamera(null); router.setParams({ camera: undefined }); select(p.slug); },
                  })),
                }]
              : []),
            {
              type: 'submenu' as const,
              label: camera ? `Camera: ${camera}` : 'Camera',
              icon: { type: 'sfSymbol' as const, name: 'video' as const },
              items: [
                {
                  type: 'action' as const,
                  label: 'All cameras',
                  state: camera == null ? ('on' as const) : ('off' as const),
                  onPress: () => { setCamera(null); router.setParams({ camera: undefined }); },
                },
                ...cameraChoices.map((code) => ({
                  type: 'action' as const,
                  label: code,
                  state: camera === code ? ('on' as const) : ('off' as const),
                  onPress: () => setCamera(code),
                })),
              ],
            },
          ],
        },
      },
      {
        type: 'button',
        label: 'Add Photos',
        icon: { type: 'sfSymbol', name: 'plus' },
        onPress: () => router.push('/upload'),
      },
    ];
    return items;
  }, [camera, cameraChoices, properties, selected, select, router]);

  const header = (
    <View style={styles.header}>
      <Text style={[Type.subhead, { color: Colors.secondaryLabel, marginBottom: 12 }]}>
        {selected?.display_name ?? ''}
      </Text>
      <Segmented options={FILTERS} value={filter} onChange={setFilter} />
      {camera ? (
        <Pressable
          onPress={() => { setCamera(null); router.setParams({ camera: undefined }); }}
          style={styles.token}
          accessibilityRole="button"
          accessibilityLabel={`Showing ${camera} only. Clear camera filter`}
        >
          <Icon sf="video.fill" fallback="videocam" size={12} color={Colors.tint} />
          <Text style={[Type.footnote, { color: Colors.label, fontWeight: '600' }]}>{camera}</Text>
          <Icon sf="xmark.circle.fill" fallback="close-circle" size={14} color={Colors.tertiaryLabel} />
        </Pressable>
      ) : null}
    </View>
  );

  return (
    <>
      <Stack.Screen options={{ unstable_headerRightItems: headerItems }} />
      {!propsLoading && !slug ? (
        <View style={styles.root}>
          <EmptyState icon="lock-closed-outline" title="No property access" body="Photos appear once you're added to a property." />
        </View>
      ) : (
        <FlatList
          style={styles.root}
          contentInsetAdjustmentBehavior="automatic"
          data={visibleRows}
          numColumns={3}
          keyExtractor={(d) => String(d.id)}
          columnWrapperStyle={{ gap: GAP }}
          ItemSeparatorComponent={() => <View style={{ height: GAP }} />}
          ListHeaderComponent={header}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.secondaryLabel} />}
          onEndReached={onEndReached}
          onEndReachedThreshold={1.2}
          removeClippedSubviews
          renderItem={({ item, index }) => (
            <GridCell
              detection={item}
              url={urls.get(item.id)}
              size={cell}
              showSpecies={filter === 'all'}
              onPress={() => setViewer(index)}
            />
          )}
          ListEmptyComponent={
            loading ? (
              <View style={styles.shimmerGrid}>
                {Array.from({ length: 12 }).map((_, i) => (
                  <Shimmer key={i} height={cell} radius={0} style={{ width: cell }} />
                ))}
              </View>
            ) : error ? (
              <EmptyState icon="alert-circle-outline" title="Couldn't load photos" body={error} action="Try again" onAction={() => loadPage(0, true, true)} />
            ) : (
              <EmptyState
                sf={filter === 'bear' ? 'pawprint' : 'photo.on.rectangle'}
                title={filter === 'bear' ? 'No bear photos yet' : 'No photos yet'}
                body={
                  camera
                    ? `Nothing from ${camera} in this filter yet.`
                    : filter === 'bear'
                      ? 'Bear photos appear here as the pipeline archives them.'
                      : 'Photos appear here as the cameras send them in.'
                }
              />
            )
          }
          ListFooterComponent={
            <View style={styles.footer}>
              {loadingMore ? <ActivityIndicator color={Colors.secondaryLabel} /> : null}
              {error && visibleRows.length > 0 && <EmptyState icon="alert-circle-outline" title="Couldn’t refresh photos" body="Your loaded photos are still available." action="Try again" onAction={() => loadPage(0, true, true)} />}
              {!loadingMore && visibleRows.length > 0 && exhausted ? (
                <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>
                  {visibleRows.length.toLocaleString()} {visibleRows.length === 1 ? 'Photo' : 'Photos'}
                </Text>
              ) : null}
            </View>
          }
        />
      )}

      <PhotoViewer
        items={visibleRows}
        urls={urls}
        index={loadedKey === queryKey ? viewer : null}
        onClose={() => setViewer(null)}
        onEndReached={onEndReached}
      />
    </>
  );
}

/**
 * When a grid tile may say "Photo unavailable": only for a REAL absence — the
 * image failed to load, or the row has no stored photo at all. A tile still
 * waiting for its signed URL is a plain placeholder, not an error.
 */
export function photoUnavailable(url: string | undefined | null, failed: boolean, storagePath: string | null | undefined): boolean {
  return failed || (!url && !storagePath);
}

const GridCell = React.memo(function GridCell({ detection, url, size, showSpecies, onPress }: {
  detection: Detection;
  url?: string;
  size: number;
  showSpecies: boolean;
  onPress: () => void;
}) {
  const bear = detection.stage1_category === 'bear';
  const buck = detection.stage2_sex === 'buck';
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [{ width: size, height: size, backgroundColor: Colors.fill }, pressed && { opacity: 0.7 }]}
      accessibilityRole="imagebutton"
      accessibilityLabel={`${detection.stage1_category ?? 'photo'}${buck ? ', buck' : ''}, ${detection.resolved_camera_code ?? 'unknown camera'}, ${formatCaptureTime(captureTimeOf(detection))}${failed ? ', image unavailable' : ''}`}
    >
      {url ? (
        <Image
          source={{ uri: url, cacheKey: photoCacheKey(detection) }}
          recyclingKey={String(detection.id)}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          transition={150}
          cachePolicy="memory-disk"
          onError={() => setFailed(true)}
        />
      ) : null}
      {/* Only a REAL absence: the image failed, or the row has no stored photo at all.
          A row still waiting for its signed URL stays a plain tile, not "unavailable". */}
      {photoUnavailable(url, failed, detection.storage_path) && <View style={{ flex: 1, justifyContent: 'center', padding: 8 }}><Text style={[Type.caption1, { color: Colors.secondaryLabel, textAlign: 'center' }]}>Photo unavailable</Text></View>}
      {(buck || (showSpecies && bear)) && (
        <View style={styles.tag}>
          <Text style={[styles.tagText, { color: bear ? SpeciesColor.bear : Colors.label }]}>
            {bear ? 'Bear' : 'Buck'}
          </Text>
        </View>
      )}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.background },
  header: { paddingHorizontal: 16, paddingBottom: 14 },
  token: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    minHeight: 44,
    marginTop: 12,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: Colors.surface,
  },
  shimmerGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP },
  footer: { paddingVertical: 24, alignItems: 'center' },
  tag: {
    position: 'absolute',
    left: 5,
    bottom: 5,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  tagText: { fontSize: 11, fontWeight: '600' },
});
