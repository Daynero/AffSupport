/**
 * Caption tracks posted ahead of an inserts export.
 *
 * The web draws the captions (the shipped FFmpeg has no libass and no fonts) and posts the
 * pictures here before it starts the run, so the run's own request carries only the id this
 * answers. A track is kept in memory for an hour (a run started again within it finds it
 * still there), a handful at most, since a person exports one video at a time.
 */

import { randomBytes } from 'node:crypto';
import { INSERTS_CAPTIONS_MAX_BYTES, type InsertsCaptionsUpload } from '@video-compressor/shared';
import { captionsProblem, type RenderCaptions } from './render.js';

export const INSERTS_CAPTIONS_TTL_MS = 60 * 60 * 1000;
export const INSERTS_CAPTIONS_MAX_TRACKS = 8;
/** All the kept tracks together: the one being exported and as much again. */
const STORE_MAX_BYTES = 2 * INSERTS_CAPTIONS_MAX_BYTES;

interface StoredTrack {
  captions: RenderCaptions;
  bytes: number;
  width: number;
  height: number;
  storedAt: number;
}

export class InsertsCaptionsStore {
  readonly #tracks = new Map<string, StoredTrack>();
  readonly #now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.#now = options.now ?? Date.now;
  }

  /**
   * Keeps a posted track, whose `pictures` stand one after another; answers its id, or the
   * reason it cannot be used.
   */
  put(upload: InsertsCaptionsUpload, pictures: Uint8Array): { id: string } | { error: string } {
    let end = 0;
    const frames = upload.sizes.map(size => pictures.subarray(end, (end += size)));
    if (end !== pictures.length) return { error: 'CAPTIONS_CUT_SHORT' };
    const captions: RenderCaptions = {
      frames,
      segments: upload.segments,
      ...(upload.packed ? { packed: true } : {})
    };
    const problem = captionsProblem(captions);
    if (problem) return { error: problem };
    this.#sweep();
    const kept = () => [...this.#tracks.values()].reduce((sum, track) => sum + track.bytes, 0);
    while (
      this.#tracks.size >= INSERTS_CAPTIONS_MAX_TRACKS ||
      kept() + pictures.length > STORE_MAX_BYTES
    ) {
      const oldest = this.#tracks.keys().next().value;
      if (oldest === undefined) break;
      this.#tracks.delete(oldest);
    }
    const id = randomBytes(16).toString('hex');
    this.#tracks.set(id, {
      captions,
      bytes: pictures.length,
      width: upload.width,
      height: upload.height,
      storedAt: this.#now()
    });
    return { id };
  }

  /** The track an export names, or null once it has expired. */
  get(id: string): (RenderCaptions & { width: number; height: number }) | null {
    this.#sweep();
    const track = this.#tracks.get(id);
    return track ? { ...track.captions, width: track.width, height: track.height } : null;
  }

  get size(): number {
    this.#sweep();
    return this.#tracks.size;
  }

  #sweep() {
    const now = this.#now();
    for (const [id, track] of this.#tracks)
      if (now - track.storedAt > INSERTS_CAPTIONS_TTL_MS) this.#tracks.delete(id);
  }
}
