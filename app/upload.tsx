import React, { useCallback, useEffect, useState } from 'react';
import {
  ScrollView,
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { Stack, useRouter } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { Colors } from '../constants/Colors';
import { Type } from '../constants/Type';
import { Icon } from '../components/Icon';
import { EmptyState, ListGroup, ListRow, Tactile, surface } from '../components/ui';
import { useProperty } from '../lib/propertyStore';
import { Camera, fetchCameras } from '../lib/huntData';
import { UploadItem, UploadReport, uploadPhoto } from '../lib/photoUpload';

// Add photos the cameras didn't email in — Moultrie's app has no export API, so
// its photos reach the phone and stop there. This screen puts them into the same
// corpus everything else feeds, which means they count in the species breakdown,
// the activity curve, and the forecast model.
//
// WHY THERE IS NO SPECIES PICKER: the photo already knows. Both Moultrie and
// Cuddeback burn the camera name and capture time into the image, and Stage 1
// reads that banner on the next pipeline cycle. Asking the user to label a photo
// would be asking them to duplicate — and occasionally contradict — the
// classifier whose output the forecast model trains on.
//
// The camera picker below is an OVERRIDE for the one case the banner cannot
// cover: a cropped or screenshotted photo with no legible banner. Without a
// camera a photo still lands in the vault, but it can never join
// camera_hours_counts and so never affects a forecast. That is stated on screen
// rather than left as a silent difference.

function parseExifDate(exif: Record<string, any> | undefined | null): Date | null {
  // EXIF DateTimeOriginal is "YYYY:MM:DD HH:MM:SS" — not ISO, and Date.parse
  // gets it wrong on some engines rather than failing loudly.
  const raw = exif?.DateTimeOriginal ?? exif?.DateTime;
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const parsed = new Date(+y, +mo - 1, +d, +h, +mi, +s);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export default function UploadScreen() {
  const router = useRouter();
  const { selected, loading: propsLoading } = useProperty();

  const [cameras, setCameras] = useState<Camera[]>([]);
  const [camera, setCamera] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [reports, setReports] = useState<UploadReport[]>([]);
  const [error, setError] = useState<string | null>(null);

  const slug = selected?.slug ?? null;

  useEffect(() => {
    setCamera(null);
    setReports([]);
    if (!slug) return;
    fetchCameras(slug)
      .then(setCameras)
      .catch(() => setCameras([]));
  }, [slug]);

  const pickAndUpload = useCallback(async () => {
    if (!selected) return;
    setError(null);

    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      setError('Photo library access is off. Enable it in Settings to add photos.');
      return;
    }

    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      // The real capture time is worth far more than the import time, and it is
      // the only timestamp available until Stage 1 reads the banner.
      exif: true,
      quality: 1,
    });
    if (picked.canceled || picked.assets.length === 0) return;

    const items: UploadItem[] = picked.assets.map((a, i) => ({
      uri: a.uri,
      fileName: a.fileName ?? `upload_${Date.now()}_${i}.jpg`,
      takenAt: parseExifDate(a.exif as Record<string, any>),
    }));

    setBusy(true);
    setReports([]);
    setProgress({ done: 0, total: items.length });

    // Sequential on purpose. These are multi-megabyte files over a phone
    // connection; firing them all at once on a truck-cab signal is how you get
    // a handful of half-uploads and a confusing report.
    const done: UploadReport[] = [];
    for (const item of items) {
      done.push(await uploadPhoto(item, selected.slug, camera));
      setProgress({ done: done.length, total: items.length });
      setReports([...done]);
    }

    setBusy(false);
    setProgress(null);
  }, [selected, camera]);

  const uploaded = reports.filter((r) => r.outcome === 'uploaded').length;
  const duplicates = reports.filter((r) => r.outcome === 'duplicate').length;
  const failures = reports.filter((r) => r.outcome === 'failed');

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      showsVerticalScrollIndicator={false}
    >
      <Stack.Screen
        options={{
          unstable_headerRightItems: () => [
            { type: 'button', label: 'Done', variant: 'done', onPress: () => router.back(), disabled: busy },
          ],
        }}
      />

      {propsLoading ? null : !selected ? (
        <EmptyState
          icon="images-outline"
          title="No property"
          body="Choose a property before adding photos."
        />
      ) : (
        <>
          <View style={styles.intro}>
            <View style={styles.introIcon}>
              <Icon sf="photo.badge.plus" fallback="images" size={26} color={Colors.onTint} />
            </View>
            <Text style={[Type.title3, { textAlign: 'center' }]}>Add to {selected.display_name}</Text>
            <Text style={[Type.subhead, styles.introBody]}>
              Photos you add join the same archive as the trail cameras. Species, camera and time
              are read from the banner in each image on the next pipeline cycle, so they count in
              your data and your forecast.
            </Text>
          </View>

          <Tactile onPress={pickAndUpload} disabled={busy}>
            <View style={[styles.cta, busy && styles.ctaBusy]}>
              {busy ? (
                <ActivityIndicator color={Colors.onTint} />
              ) : (
                <Icon sf="photo.on.rectangle.angled" fallback="images-outline" size={18} color={Colors.onTint} weight="semibold" />
              )}
              <Text style={styles.ctaText}>
                {busy && progress ? `Uploading ${progress.done} of ${progress.total}…` : 'Choose Photos'}
              </Text>
            </View>
          </Tactile>

          {error ? <Text style={styles.error}>{error}</Text> : null}

          {reports.length > 0 && !busy ? (
            <View style={[surface, styles.result]}>
              <Text style={Type.headline}>
                {uploaded} added{duplicates > 0 ? `, ${duplicates} already had` : ''}
                {failures.length > 0 ? `, ${failures.length} failed` : ''}
              </Text>
              {uploaded > 0 || (duplicates > 0 && failures.length === 0) ? (
                <Text style={[Type.subhead, { color: Colors.secondaryLabel, marginTop: 4 }]}>
                  {uploaded > 0
                    ? 'Classification runs on the next pipeline cycle — species and camera fill in within a few minutes.'
                    : 'Nothing new to add: these photos are already in the archive.'}
                </Text>
              ) : null}
              {failures.slice(0, 5).map((f) => (
                <Text key={f.fileName} style={[Type.footnote, { color: Colors.negative, marginTop: 6 }]} numberOfLines={2}>
                  {f.fileName}: {f.error ?? 'failed'}
                </Text>
              ))}
            </View>
          ) : null}

          <ListGroup
            header="Camera"
            footer="Leave this on From Banner unless the banner is cropped or unreadable. Without a camera a photo still lands in Photos, but it can't feed the forecast."
            style={{ marginTop: 28 }}
          >
            <ListRow
              title="From Banner"
              checked={camera === null}
              onPress={() => setCamera(null)}
              last={cameras.length === 0}
            />
            {cameras.map((c, i) => (
              <ListRow
                key={c.code}
                title={c.code}
                checked={camera === c.code}
                onPress={() => setCamera(c.code === camera ? null : c.code)}
                last={i === cameras.length - 1}
              />
            ))}
          </ListGroup>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  content: { paddingHorizontal: 16, paddingBottom: 48 },

  intro: { alignItems: 'center', paddingTop: 16, paddingBottom: 22, gap: 6 },
  introIcon: {
    width: 56,
    height: 56,
    borderRadius: 16,
    borderCurve: 'continuous',
    backgroundColor: Colors.positive,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  introBody: { color: Colors.secondaryLabel, textAlign: 'center', paddingHorizontal: 8 },

  cta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: Colors.tintFill,
    borderRadius: 14,
    borderCurve: 'continuous',
    paddingVertical: 15,
  },
  ctaBusy: { opacity: 0.75 },
  ctaText: { ...Type.headline, color: Colors.onTint },

  error: { ...Type.footnote, color: Colors.negative, marginTop: 12, textAlign: 'center' },
  result: { padding: 16, marginTop: 16 },
});
