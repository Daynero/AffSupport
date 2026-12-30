/**
 * Videos from the computer on their way onto the timeline: asked about, cut if so, read, laid.
 * That takes a while, so the place they were let go at is held and drawn (HeldPlaces) until they
 * stand there; a video that could not be cut leaves its error in it.
 */

import { useCallback, useRef, useState } from 'react';
import { INSERT_SHOWN_MIN_MS } from '@video-compressor/shared';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import type { UploadVideoChoice } from '../../team/explorer/uploadVideoChoice';
import { timelineWords } from '../time';
import { aimClip } from './clipDrag';
import { insertClipOf, layFiles, spanOf, type MontageContext } from './document';
import { FILE_DRAG_CLIP } from './fileDrop';
import type { useEditing } from './useEditing';
import type { MontageHandle } from './useMontage';
import type { OutsideVideos } from './useOutsideVideos';

export interface HeldPlace {
  id: number;
  /** An insert or the hook they were let go over; null for the free lane at `atMs`. */
  over: 'hook' | number | null;
  atMs: number;
  variation: number;
  files: readonly File[];
  /** Why they are not there; null while they are on their way. */
  error: string | null;
}

/**
 * Where a held place stands in the document as it is now: as the drag showed it, which is where
 * the video will stand, so nothing moves when it comes.
 */
export function heldSpan(
  place: Pick<HeldPlace, 'over' | 'atMs'>,
  doc: MontageHandle['doc'],
  context: MontageContext
): { startMs: number; endMs: number } {
  const under = place.over === null ? null : spanOf(doc, place.over, context.facts);
  if (under) return under;
  const aim = aimClip(doc, FILE_DRAG_CLIP, place.atMs, context);
  if (aim) return aim;
  // No room there any more.
  const next = Math.min(
    context.totalMs,
    ...doc.placements.map(item => item.startMs).filter(start => start > place.atMs)
  );
  return { startMs: place.atMs, endMs: Math.min(place.atMs + INSERT_SHOWN_MIN_MS, next) };
}

export function useTakenFiles({
  outside,
  montage,
  context,
  editing,
  released
}: {
  outside: OutsideVideos;
  montage: MontageHandle;
  context: MontageContext;
  editing: ReturnType<typeof useEditing>;
  /** Resolves when no block is held. */
  released(): Promise<void>;
}) {
  const { t, language: locale } = useI18n();
  const { push } = useToasts();
  const [held, setHeld] = useState<readonly HeldPlace[]>([]);
  const count = useRef(0);
  // Getting a file ready takes a moment: what it is laid into is what stands there by then.
  const latest = useRef({ montage, context, editing });
  latest.current = { montage, context, editing };
  const hold = useCallback((place: Omit<HeldPlace, 'id'>) => {
    const id = ++count.current;
    setHeld(now => [...now, { ...place, id }]);
    return id;
  }, []);
  const release = useCallback(
    (id: number) => setHeld(now => now.filter(place => place.id !== id)),
    []
  );

  const again = useRef<typeof take>(async () => undefined);
  /** Reads the files and lays them; where the last of them ends, or null when none was laid. */
  const lay = useCallback(
    async (
      files: readonly File[],
      over: HeldPlace['over'],
      atMs: number,
      variation: number
    ): Promise<number | null> => {
      // A block held at the moment goes on from the document of its start: the files wait for it.
      const read = await outside.read(files, released);
      if (!read.length) return null;
      const now = latest.current;
      // It goes where it was let go, whatever variation is looked at by now.
      const index = Math.min(variation, now.montage.docs.length - 1);
      if (index !== now.montage.index) now.montage.show(index);
      const before = now.montage.snapshot()[index] ?? now.montage.doc;
      const {
        doc: next,
        target,
        laid,
        refused
      } = layFiles(before, read.map(insertClipOf), over, atMs, now.context);
      if (target !== null) {
        for (const { clip } of laid) outside.into(clip.key, before, index);
        now.montage.edit(() => next);
        now.editing.select(target, next);
      }
      for (const clip of read) {
        const places = laid.filter(entry => entry.clip.key === clip.key);
        if (!places.length) outside.forget(clip);
        // It is as it was asked for: sent once more, it is not asked about.
        for (const place of places)
          outside.keep(
            clip,
            file => void again.current([file], place.over, place.atMs, index, 'original')
          );
      }
      const short = refused.find(({ why }) => why === 'short');
      if (short) {
        const { length } = timelineWords(locale);
        push({
          tone: 'warning',
          text: t('montageFileShort', {
            // Told apart also when they differ by less than is shown.
            length: length({ startMs: 0, endMs: Math.floor(short.haveMs / 100) * 100 }),
            need: length({ startMs: 0, endMs: Math.ceil(short.needMs / 100) * 100 })
          })
        });
      }
      if (refused.some(({ why }) => why === 'room'))
        push({ tone: 'info', text: t('montageNoRoom') });
      const last = laid.at(-1);
      if (!last) return null;
      const end = next.placements.find(item => item.startMs === last.atMs)?.endMs;
      return end ?? next.hook?.durationMs ?? last.atMs;
    },
    [outside, push, t, locale, released]
  );

  const take = useCallback(
    async (
      files: readonly File[],
      over: HeldPlace['over'],
      atMs: number,
      variation = latest.current.montage.index,
      /** Answered already: these are sent, or cut, once more. */
      answered?: UploadVideoChoice
    ) => {
      const id = hold({ over, atMs, variation, files, error: null });
      try {
        const choice = answered ?? (await outside.ask(files));
        if (!choice) return;
        const cut =
          choice === 'trim' ? await outside.cut(files) : { ready: [...files], failed: [] };
        if (!cut) return;
        const { ready, failed } = cut;
        // The place is kept for the file it was meant for; the others go on after it.
        const kept = failed.some(({ file }) => file === files[0]);
        const now = latest.current;
        const doc = now.montage.snapshot()[variation] ?? now.montage.doc;
        const after = heldSpan({ over, atMs }, doc, now.context).endMs;
        const end = ready.length
          ? await lay(ready, kept ? null : over, kept ? after : atMs, variation)
          : null;
        if (!failed.length) return;
        const reasons = failed.map(({ file, cause }) => outside.failed(file.name, cause));
        hold({
          ...(kept ? { over, atMs } : { over: null, atMs: end ?? atMs }),
          variation,
          files: failed.map(({ file }) => file),
          error: reasons.join('\n')
        });
      } finally {
        release(id);
      }
    },
    [hold, lay, outside, release]
  );
  again.current = take;

  const retry = useCallback(
    (place: HeldPlace) => {
      release(place.id);
      void take(place.files, place.over, place.atMs, place.variation, 'trim');
    },
    [release, take]
  );
  return { held, take, retry, remove: release };
}
