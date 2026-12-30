/**
 * Videos from the person's computer that the space does not have yet: a layer over the space's
 * library. A file is seen, heard and played from the disk at once under a key of its own
 * (`local:`), and goes on being taken from there under the space's key once it is uploaded, so
 * nothing on the screen blinks when one becomes the other.
 */

import { SPACE_DERIVATIVE_SPRITE } from '@video-compressor/shared';
import type { ClipFacts, ClipSprite, SpaceMedia } from '../montage/types';
import { peaksFromBytes, PEAKS_MAX_BYTES, type Peaks } from './peaks';

/** What the file dialogs offer: the formats Soty takes for its video tools. */
export const VIDEO_FILES = ['video/*', '.mkv', '.m4v', '.mov', '.webm', '.avi', '.mts', '.m2ts'];

const PREFIX = 'local:';
export const isLocalKey = (key: string): boolean => key.startsWith(PREFIX);

export interface LocalPictures {
  tile: Blob | null;
  sprite: { blob: Blob; width: number; height: number; spanMs?: number } | null;
}

interface Local {
  file: File;
  facts: ClipFacts;
  url: string;
  tile: string | null;
  sprite: ClipSprite | null;
  peaks: Promise<Peaks | null> | null;
  /** 0 to 1 while it is on its way; null when it is not being sent. */
  sent: number | null;
  /** What the space knows it as; null until it has the file. */
  stored: ClipFacts | null;
  /** Moved, changed or deleted on the disk since: it is played from the space. */
  unread: boolean;
}

export interface LocalVideos {
  /** The library with the local files in it: what the montage reads. */
  media: SpaceMedia;
  /** Takes a file; the answer is known under `key` until it is settled. */
  add(file: File, facts: Omit<ClipFacts, 'key' | 'contentId'>): ClipFacts;
  /** The same file taken before, by its name, size and time. */
  find(file: File): ClipFacts | null;
  pictures(key: string, made: LocalPictures): void;
  sending(key: string, share: number | null): void;
  /** The space has it now, under this key. */
  settle(key: string, facts: ClipFacts): void;
  drop(key: string): void;
  dispose(): void;
}

export const sameFile = (a: File, b: File) =>
  a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

export function createLocalVideos(space: SpaceMedia): LocalVideos {
  const locals = new Map<string, Local>();
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of [...listeners]) listener();
  };
  const free = (local: Local) => {
    URL.revokeObjectURL(local.url);
    if (local.tile) URL.revokeObjectURL(local.tile);
    if (local.sprite) URL.revokeObjectURL(local.sprite.url);
  };

  /** The file on the disk, unless the space has another version of it by now. */
  const onDisk = (key: string) => {
    const local = locals.get(key);
    if (!local || isLocalKey(key)) return local;
    const now = space.facts(key)?.contentId;
    const taken = local.stored?.contentId;
    return taken && now && now !== taken ? undefined : local;
  };

  /** The same, while the disk still gives it. The pictures are in memory and need no disk. */
  const played = (key: string) => {
    const local = onDisk(key);
    return local?.unread && !isLocalKey(key) ? undefined : local;
  };
  let held: Parameters<SpaceMedia['hold']>[0] = [];
  const hold = () => space.hold(held.filter(file => !played(file.key) && !isLocalKey(file.key)));

  const media: SpaceMedia = {
    ...space,
    facts: key => (isLocalKey(key) ? (locals.get(key)?.facts ?? null) : space.facts(key)),
    url: key => played(key)?.url ?? (isLocalKey(key) ? null : space.url(key)),
    hold: files => {
      held = files;
      hold();
    },
    renew: async () => {
      // A player was refused: perhaps by the disk and not by the space.
      const stored = [...new Set(locals.values())].filter(local => local.stored && !local.unread);
      await Promise.all(
        stored.map(async local => {
          await local.file
            .slice(0, 1)
            .arrayBuffer()
            .catch(() => (local.unread = true));
        })
      );
      if (stored.some(local => local.unread)) {
        hold();
        tell();
      }
      return space.renew();
    },
    tile: key => onDisk(key)?.tile ?? (isLocalKey(key) ? null : space.tile(key)),
    sprite: key => onDisk(key)?.sprite ?? (isLocalKey(key) ? null : space.sprite(key)),
    peaks: key => {
      const local = played(key);
      if (!local) return isLocalKey(key) ? Promise.resolve(null) : space.peaks(key);
      local.peaks ??=
        local.file.size > PEAKS_MAX_BYTES
          ? Promise.resolve(null)
          : local.file
              .arrayBuffer()
              .then(peaksFromBytes)
              .catch(() => null);
      return local.peaks;
    },
    sending: key => locals.get(key)?.sent ?? null,
    subscribe: listener => {
      listeners.add(listener);
      const stop = space.subscribe(listener);
      return () => {
        listeners.delete(listener);
        stop();
      };
    },
    refresh: (keys, signal) =>
      space.refresh(
        keys.filter(key => !isLocalKey(key)),
        signal
      )
  };

  return {
    media,
    add(file, facts) {
      const key = PREFIX + crypto.randomUUID();
      const known: ClipFacts = { ...facts, key, contentId: null };
      locals.set(key, {
        file,
        facts: known,
        url: URL.createObjectURL(file),
        tile: null,
        sprite: null,
        peaks: null,
        sent: null,
        stored: null,
        unread: false
      });
      tell();
      return known;
    },
    find(file) {
      for (const local of locals.values())
        if (sameFile(local.file, file)) {
          const { stored } = local;
          const facts = stored ? (space.facts(stored.key) ?? stored) : local.facts;
          // Deleted in the space since: it has to be sent anew.
          if (!facts.gone) return facts;
        }
      return null;
    },
    pictures(key, made) {
      // The upload may have ended first: the file is known by the space's key then.
      const local = locals.get(key) ?? [...locals.values()].find(item => item.facts.key === key);
      if (!local) return;
      if (made.tile && !local.tile) local.tile = URL.createObjectURL(made.tile);
      if (made.sprite && !local.sprite) {
        const { frames, columns } = SPACE_DERIVATIVE_SPRITE;
        const rows = Math.ceil(frames / columns);
        const { blob, width, height, spanMs } = made.sprite;
        local.sprite = {
          url: URL.createObjectURL(blob),
          columns,
          rows,
          frames,
          aspect: width / columns / (height / rows),
          durationMs: local.facts.durationMs,
          ...(spanMs !== undefined && spanMs > 0 && spanMs < local.facts.durationMs
            ? { spanMs }
            : {})
        };
      }
      tell();
    },
    sending(key, share) {
      const local = locals.get(key);
      // A step of a percent is as much as anybody sees.
      const next = share === null ? null : Math.floor(share * 100) / 100;
      if (!local || local.sent === next) return;
      local.sent = next;
      tell();
    },
    settle(key, facts) {
      const local = locals.get(key);
      if (!local) return;
      local.sent = null;
      local.stored = facts;
      space.remember([facts]);
      // Kept under both: a document may still name the old key until it is rewritten.
      locals.set(facts.key, local);
      tell();
    },
    drop(key) {
      const local = locals.get(key);
      if (!local) return;
      locals.delete(key);
      if (![...locals.values()].includes(local)) free(local);
      tell();
    },
    dispose() {
      for (const local of new Set(locals.values())) free(local);
      locals.clear();
      listeners.clear();
    }
  };
}
