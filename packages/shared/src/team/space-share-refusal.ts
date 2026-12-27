// Apart from `space-share-clean.ts`: a menu asks this of every file it draws, and must not load the
// cleaner to know.

/** A picture is held whole, twice, while it is cleaned. */
export const SHARE_MAX_IMAGE_BYTES = 32 * 1024 * 1024;

/** Extensions «Download» sends to Soty on the computer, because only FFmpeg can clean them. */
const NEEDS_FFMPEG =
  /\.(?:mkv|webm|avi|flv|wmv|asf|mpe?g|ts|m2ts|mts|ogv|tiff?|dng|cr2|nef|nrw|arw|srw|pef|orf|rw2|raf)$/iu;
const CLEANED_IN_MEMORY = /\.(?:jpe?g|jfif|a?png|webp|gif)$/iu;

/** Why a file has no public address, asked before the press: its kind, or its size. */
export function shareLinkRefusal(
  fileName: string,
  sizeBytes: number | null | undefined
): 'format' | 'size' | null {
  if (NEEDS_FFMPEG.test(fileName)) return 'format';
  if (CLEANED_IN_MEMORY.test(fileName) && (sizeBytes ?? 0) > SHARE_MAX_IMAGE_BYTES) return 'size';
  return null;
}
