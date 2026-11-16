import * as Crypto from 'expo-crypto';
import { File } from 'expo-file-system';
import { supabase } from './supabase';

/**
 * Uploading a phone photo into the same pipeline the trail cameras feed.
 *
 * This is the client half of a path the backend already built and documented
 * (Baseline/import_photos.py, and pipeline.py's `_read_image_bytes`, which says
 * in so many words that uploaded bytes come from "import_photos.py, or the app
 * later on"). Nothing here invents a new ingestion route — it writes exactly the
 * row shape that importer writes, so one pipeline handles both.
 *
 * THE ORDER IS BYTES FIRST, ROW SECOND, and it matters. A detections row whose
 * storage_path points at bytes that were never accepted is worse than no row at
 * all: Stage 1 would pick it up, fail to download it, and burn all five retry
 * attempts before dead-lettering it. An orphaned object with no row is merely
 * wasted space, and the content-addressed key means the next attempt reuses it.
 *
 * IDENTITY IS sha256 OF THE BYTES — the same idempotency key the Cuddeback
 * loader and import_photos.py use. Re-uploading the same photo is a no-op rather
 * than a duplicate, whether it collides with a phone upload or with a frame that
 * already arrived by email.
 *
 * WHAT IS DELIBERATELY NOT SENT: anything about what is in the picture. The
 * insert policy rejects a row that arrives pre-classified, because a forged
 * stage1_category would flow straight through camera_hours_counts into the
 * forecast model. Species, camera and the real capture time all come from Stage
 * 1 reading the banner Moultrie and Cuddeback burn into the image.
 */

export const UPLOAD_BUCKET = 'deer-photos';

export type UploadOutcome = 'uploaded' | 'duplicate' | 'failed';

export interface UploadItem {
  uri: string;
  fileName: string;
  /** EXIF DateTimeOriginal when the picker could read it. */
  takenAt: Date | null;
}

export interface UploadReport {
  outcome: UploadOutcome;
  fileName: string;
  error?: string;
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

function extensionOf(fileName: string): string {
  const match = /\.[A-Za-z0-9]+$/.exec(fileName);
  return match ? match[0].toLowerCase() : '.jpg';
}

function mimeOf(ext: string): string {
  if (ext === '.png') return 'image/png';
  if (ext === '.heic' || ext === '.heif') return 'image/heic';
  return 'image/jpeg';
}

/** Local calendar date, not UTC. capture_date keys the storage folder and the
 *  pipeline's --since filter, and a photo taken at 8pm local should not file
 *  itself under the next day. */
function localDateKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Naive local timestamp, matching how the pipeline stores capture_datetime. */
function localStamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${localDateKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export async function uploadPhoto(
  item: UploadItem,
  propertySlug: string,
  cameraCode: string | null,
): Promise<UploadReport> {
  try {
    const bytes = await new File(item.uri).bytes();
    const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes);
    const sha256 = toHex(new Uint8Array(digest));

    // PROVISIONAL, and labelled as such. Stage 1 overwrites true_capture_datetime
    // from the banner; until then this is only good enough to file the photo.
    // 'mtime_provisional' is the honest label when EXIF was stripped — which is
    // routine for a photo that has been through a messaging app.
    const takenAt = item.takenAt ?? new Date();
    const captureTimeSource = item.takenAt ? 'exif_provisional' : 'mtime_provisional';

    const ext = extensionOf(item.fileName);
    // Must match Baseline/lib/supabase_client.deer_storage_path exactly:
    // {property_slug}/{capture_date}/{sha256}{ext}. The leading segment is also
    // what both storage policies check membership against.
    const key = `${propertySlug}/${localDateKey(takenAt)}/${sha256}${ext}`;

    const { error: uploadError } = await supabase.storage
      .from(UPLOAD_BUCKET)
      .upload(key, bytes, { contentType: mimeOf(ext), upsert: true });
    if (uploadError) {
      return { outcome: 'failed', fileName: item.fileName, error: uploadError.message };
    }

    const { error: insertError } = await supabase.from('detections').insert({
      sha256,
      property_slug: propertySlug,
      capture_datetime: localStamp(takenAt),
      capture_date: localDateKey(takenAt),
      original_filename: item.fileName,
      // saved_relpath is NOT NULL and means "where the bytes are". For a
      // Storage-backed row the storage key is the only meaningful value, which
      // is exactly what import_photos.py puts there.
      saved_relpath: key,
      file_bytes: bytes.length,
      photo_source: 'upload',
      capture_time_source: captureTimeSource,
      resolved_camera_code: cameraCode,
      storage_bucket: UPLOAD_BUCKET,
      storage_path: key,
    });

    if (insertError) {
      // 23505 = unique violation on sha256: this exact photo is already in the
      // corpus. Not an error worth showing as one — the bytes are in place and
      // the existing row is the same photo.
      if (insertError.code === '23505') {
        return { outcome: 'duplicate', fileName: item.fileName };
      }
      return { outcome: 'failed', fileName: item.fileName, error: insertError.message };
    }

    return { outcome: 'uploaded', fileName: item.fileName };
  } catch (e: any) {
    return { outcome: 'failed', fileName: item.fileName, error: e?.message ?? 'Upload failed' };
  }
}
