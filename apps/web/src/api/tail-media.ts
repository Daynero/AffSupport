/**
 * The part of mediabunny the tail pool uses, named piece by piece: the bundler keeps only these
 * and the four containers a tail video may come in, not the whole library with every format it
 * knows. Loaded only by `prepareTailVideo`, the moment a video is prepared.
 */

import { MATROSKA, MP4, QTFF, WEBM } from 'mediabunny';

export {
  BlobSource,
  BufferTarget,
  CanvasSink,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  Quality
} from 'mediabunny';

/** What `TAIL_VIDEO_PATTERN` lets in: mp4 and m4v, mov, mkv, webm. */
export const TAIL_FORMATS = [MP4, QTFF, MATROSKA, WEBM];
