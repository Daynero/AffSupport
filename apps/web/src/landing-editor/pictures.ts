import {
  isGone,
  landingPictureReasons,
  LANDING_PICTURE_MAX_CHARS,
  LANDING_PICTURE_MAX_EDGE,
  type LandingEditState,
  type LandingMedia
} from '@video-compressor/shared';

/** What is drawn on the landing's own picture no longer goes with its text. */
export const hasOldWords = (state: LandingEditState, mediaId: string, language: string) =>
  landingPictureReasons(state, mediaId, language).length > 0;

/** A look taken before the words themselves were kept told only that there are some. */
const lookedAt = (state: LandingEditState, mediaId: string) =>
  state.pictures[mediaId] === false || state.drawn[mediaId] !== undefined;

/** Pictures nobody has looked at yet; the ones cut from the same file are asked about once. */
export function picturesLeft(
  media: readonly LandingMedia[],
  state: LandingEditState,
  /** Could not be read, or got no answer. */
  skipped: ReadonlySet<string>
): string[][] {
  const byFile = new Map<string, string[]>();
  for (const { id, kind, file, sprite } of media) {
    if (!file || sprite || (kind !== 'image' && kind !== 'background')) continue;
    if (isGone(state, id) || state.media[id]?.file || lookedAt(state, id) || skipped.has(id))
      continue;
    const same = byFile.get(file);
    if (same) same.push(id);
    else byFile.set(file, [id]);
  }
  return [...byFile.values()];
}

/** A dot that counts visits has no words on it. */
const SMALLEST = 16;
const QUALITIES = [0.8, 0.6, 0.4, 0.2];

/** The picture made small, as base64 of a JPEG; null when it is not one a browser can draw. */
export async function pictureJpeg(blob: Blob): Promise<string | null> {
  const url = URL.createObjectURL(blob);
  try {
    // An element and not `createImageBitmap`: that one refuses an SVG.
    const image = new Image();
    image.src = url;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    if (width < SMALLEST || height < SMALLEST) return null;
    const scale = Math.min(1, LANDING_PICTURE_MAX_EDGE / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    // A JPEG has no transparency, and dark words on black could not be read.
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of QUALITIES) {
      const [head, jpeg = ''] = canvas.toDataURL('image/jpeg', quality).split(',');
      if (head?.startsWith('data:image/jpeg') && jpeg.length <= LANDING_PICTURE_MAX_CHARS)
        return jpeg;
    }
    return null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
