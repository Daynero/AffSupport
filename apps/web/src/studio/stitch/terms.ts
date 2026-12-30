/** What the montage and the export window say about a stitch without the code that makes one. */

import type { RestitchScreen } from '@video-compressor/shared';
import type { FinalDuration } from '../../components/ui/index';

/** A video that is stitched: a file of the space, or one an export made on this computer. */
export interface StitchSource {
  /** The file's id in the space, or the number of the export that made it here. */
  id: string;
  name: string;
  /** Absent: the space, as in everything written down before this computer could stitch. */
  target?: 'space' | 'local';
}

/** What is asked for: minutes of the last picture, or null for what the space has set. */
export interface StitchAsk {
  duration: FinalDuration | null;
}

/** The pictures the videos made one after another have had: each of them gets its own. */
export type DrawnPictures = Record<RestitchScreen['slot'], Set<string>>;
export const noPictures = (): DrawnPictures => ({ start: new Set(), end: new Set() });

/** The settings are off in this space: both the first frame and the last picture. */
export const STITCH_OFF = 'RESTITCH_NOT_CONFIGURED';
