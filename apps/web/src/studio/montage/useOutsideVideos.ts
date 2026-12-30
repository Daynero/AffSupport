/**
 * Videos brought into a montage from the person's computer. A file is on the timeline at once,
 * played from the disk, and goes into the space meanwhile; when it is there, every document (and
 * every step of the history) names the space's file instead. When it cannot get there, what it
 * replaced stands again. A project is never saved with a file only this page has.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SPACE_TASK_DROP_FOLDER_NAME } from '@video-compressor/shared';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { teamErrorCodeOf, teamErrorMessageFor } from '../../team/errors';
import type { UploadVideoChoice } from '../../team/explorer/uploadVideoChoice';
import {
  useUploadVideoQuestion,
  type UploadVideoQuestion
} from '../../team/explorer/useUploadVideoQuestion';
import { studioAttempt } from '../diagnostics';
import { browserVideoFacts } from '../media/browserFacts';
import { createLocalVideos, isLocalKey, sameFile } from '../media/localVideos';
import { filesOf, withClipKey, withClipReturned } from './document';
import type { ClipFacts, MontageDoc, SpaceMedia } from './types';
import { useCutting, type CutFiles } from './useCutting';
import type { MontageHandle } from './useMontage';

/** What the file dialogs offer: the formats Soty takes for its video tools. */
export const VIDEO_FILES = ['video/*', '.mkv', '.m4v', '.mov', '.webm', '.avi', '.mts', '.m2ts'];
const VIDEO_NAME = /\.(mp4|mov|m4v|mkv|webm|avi|mpe?g|m2?ts)$/iu;
const isVideoFile = (file: File) => /^video\//iu.test(file.type) || VIDEO_NAME.test(file.name);
/** Without its length a file cannot be laid; a browser that cannot read it says so sooner. */
const READ_TIMEOUT_MS = 15_000;

/** A document as it stood before a file was put into it. */
interface Stood {
  doc: MontageDoc;
  variation: number;
}
const stoodIn = (stood: readonly Stood[], variation: number) =>
  stood.filter(entry => entry.variation === variation).map(entry => entry.doc);

export interface OutsideVideos {
  /** The space's library with these files in it. */
  media: SpaceMedia;
  /** The files taken here, for the clips' tab: the latest first. */
  clips: readonly ClipFacts[];
  /** «Original or cut?» about videos just let go or picked, while it waits for its answer. */
  question: UploadVideoQuestion | null;
  /** Asks it, once for all of them; null calls the whole thing off. */
  ask(files: readonly File[]): Promise<UploadVideoChoice | null>;
  /** Cuts the stitching off; null when the montage was closed meanwhile. */
  cut(files: readonly File[]): Promise<CutFiles | null>;
  cutting: { done: number; total: number } | null;
  /** Tells the person that a file did not get into the space, and gives the words back. */
  failed(name: string, cause: unknown, again?: () => void): string;
  /**
   * Reads the files; what cannot be used is told to the person and left out. `ready`: what else
   * to wait for; the files are looked up once more after it.
   */
  read(files: readonly File[], ready?: () => Promise<void>): Promise<ClipFacts[]>;
  /**
   * The clip stands in the montage: it goes into the space. `again` does the whole thing once
   * more, for the button beside a failure.
   */
  keep(clip: ClipFacts, again: (file: File) => void): void;
  /** The clip is being put into this document of a variation: what it stands again without it. */
  into(key: string, doc: MontageDoc, variation: number): void;
  /** Read and not laid: nothing remembers it. */
  forget(clip: ClipFacts): void;
  /** Into the space first, then under its key: for a file that is not a clip (the main video). */
  bring(file: File, again: () => void): Promise<{ id: string; name: string } | null>;
  /** The documents of the variations, in their order, as they may be saved now. */
  saved(docs: readonly MontageDoc[]): readonly MontageDoc[];
  /** Percent of what these documents still wait for; null when it is all in the space. */
  waits(docs: readonly MontageDoc[]): number | null;
  /** The files these documents still wait for. */
  pending(docs: readonly MontageDoc[]): readonly string[];
  /** Percent of the file `bring` is taking into the space. */
  bringing(): number | null;
  /** One of these files did not get there. */
  lost(keys: readonly string[]): boolean;
}

export function useOutsideVideos({
  teamId,
  space,
  montage,
  flow,
  mayTrim
}: {
  teamId: string;
  space: SpaceMedia;
  montage: Pick<MontageHandle, 'rewrite'>;
  flow: string;
  /** The person may process files in this space. */
  mayTrim: boolean;
}): OutsideVideos {
  const { t } = useI18n();
  const { push } = useToasts();
  const said = useRef({ t, push });
  said.current = { t, push };
  const { question, ask: askAbout } = useUploadVideoQuestion(teamId, mayTrim);
  const ask = useCallback<OutsideVideos['ask']>(
    files => askAbout(files.filter(isVideoFile).length),
    [askAbout]
  );
  const { cutting, cut } = useCutting(flow, isVideoFile);
  const [locals] = useState(() => createLocalVideos(space));
  const [clips, setClips] = useState<readonly ClipFacts[]>([]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // Not at once: a development render takes the screen away and puts it back.
      setTimeout(() => alive.current || locals.dispose(), 0);
    };
  }, [locals]);
  const taken = useRef(new Map<string, File>());
  /** The keys of the files let go of, for when one is taken again. */
  const former = useRef(new Map<File, string>());
  /** The documents a file was put into, as they stood before it, the latest last. */
  const before = useRef(new Map<string, readonly Stood[]>());
  /** What puts a file back where it was, everywhere it was, when it is sent once more. */
  const agains = useRef(new Map<string, readonly ((file: File) => void)[]>());
  const sent = useRef(new Map<string, Promise<string | null>>());
  /** One file at a time: the first one dropped is the first one there. */
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const { rewrite } = montage;
  const brought = useRef<string | null>(null);
  const gone = useRef(new Set<string>());

  const change = useCallback(
    (make: (doc: MontageDoc, variation: number) => MontageDoc) => {
      for (const [key, stood] of before.current)
        before.current.set(
          key,
          stood.map(({ doc, variation }) => ({ doc: make(doc, variation), variation }))
        );
      rewrite(make);
    },
    [rewrite]
  );

  /** A file under a new key; what is remembered of it under the one it had goes on under this. */
  const take = useCallback(
    (file: File, facts: Parameters<typeof locals.add>[1]) => {
      const clip = locals.add(file, facts);
      taken.current.set(clip.key, file);
      for (const [other, key] of former.current)
        if (sameFile(other, file)) {
          former.current.delete(other);
          change(doc => withClipKey(doc, key, clip.key));
        }
      return clip;
    },
    [change, locals]
  );
  const letGo = useCallback(
    (key: string) => {
      const file = taken.current.get(key);
      if (file) former.current.set(file, key);
      taken.current.delete(key);
      locals.drop(key);
    },
    [locals]
  );

  const read = useCallback(
    async (files: readonly File[], ready?: () => Promise<void>) => {
      const { t: say, push: tell } = said.current;
      const videos = files.filter(isVideoFile);
      if (videos.length < files.length) tell({ tone: 'warning', text: say('montageFileNotVideo') });
      const found = await Promise.all(
        videos.map(async file => {
          const known = locals.find(file);
          if (known) return known;
          const url = URL.createObjectURL(file);
          const seen = await browserVideoFacts(url, AbortSignal.timeout(READ_TIMEOUT_MS));
          URL.revokeObjectURL(url);
          if (!alive.current) return null;
          if (!seen || !(seen.width > 0)) {
            tell({ tone: 'warning', text: say('montageFileUnreadable', { name: file.name }) });
            return null;
          }
          // Taken by another drop while it was being read.
          const twice = locals.find(file);
          if (twice) return twice;
          return take(file, {
            name: file.name,
            folder: SPACE_TASK_DROP_FOLDER_NAME,
            durationMs: Math.round(seen.durationMs),
            width: seen.width,
            height: seen.height
          });
        })
      );
      await ready?.();
      // The others were still being read: one of them may be in the space by now, or not wanted.
      return found.flatMap((clip, index) => {
        if (!clip) return [];
        const file = videos[index]!;
        const now = locals.find(file);
        if (now) return [now];
        return [take(file, clip)];
      });
    },
    [locals, take]
  );

  const failed = useCallback<OutsideVideos['failed']>((name, cause, again) => {
    const { t: say, push: tell } = said.current;
    const text = say('montageFileFailed', {
      name,
      reason: teamErrorCodeOf(cause)
        ? teamErrorMessageFor(cause, say, 'r2')
        : say('studioActionFailed')
    });
    tell({
      tone: 'error',
      text,
      ...(again ? { action: { label: say('retry'), run: again } } : {})
    });
    return text;
  }, []);

  /** Uploads a file taken here, once however often it is asked for. Null: it did not get there. */
  const send = useCallback(
    (clip: ClipFacts, again: (file: File) => void): Promise<string | null> => {
      if (!isLocalKey(clip.key)) return Promise.resolve(clip.key);
      const file = taken.current.get(clip.key);
      if (!file) return Promise.resolve(null);
      agains.current.set(clip.key, [...(agains.current.get(clip.key) ?? []), again]);
      const going = sent.current.get(clip.key);
      if (going) return going;
      const log = studioAttempt('edit', flow);
      locals.sending(clip.key, 0);
      const work = line.current.then(async () => {
        try {
          const { picturesOf, sendVideo } = await import('../media/sendVideo');
          void picturesOf(file).then(
            made => locals.pictures(clip.key, made),
            () => undefined
          );
          log('uploading');
          const { materialId, contentId } = await sendVideo(teamId, file, share =>
            locals.sending(clip.key, share)
          );
          const facts: ClipFacts = { ...clip, key: materialId, contentId };
          locals.settle(clip.key, facts);
          agains.current.delete(clip.key);
          before.current.delete(clip.key);
          change(doc => withClipKey(doc, clip.key, materialId));
          // The space may have had it under this key already: the same video by another name.
          setClips(now =>
            now
              .map(item => (item.key === clip.key ? facts : item))
              .filter((item, at, all) => all.findIndex(({ key }) => key === item.key) === at)
          );
          if (contentId === null) void space.refresh([materialId]);
          log('saved', 'success');
          return materialId;
        } catch (cause) {
          log('failed', 'failed');
          gone.current.add(clip.key);
          sent.current.delete(clip.key);
          locals.sending(clip.key, null);
          const stood = before.current.get(clip.key) ?? [];
          before.current.delete(clip.key);
          const runs = agains.current.get(clip.key) ?? [];
          agains.current.delete(clip.key);
          change((doc, variation) =>
            withClipReturned(doc, clip.key, stoodIn(stood, variation), space.facts)
          );
          setClips(now => now.filter(item => item.key !== clip.key));
          if (alive.current) failed(clip.name, cause, () => runs.forEach(run => run(file)));
          letGo(clip.key);
          return null;
        }
      });
      line.current = work;
      sent.current.set(clip.key, work);
      return work;
    },
    [change, failed, flow, letGo, locals, space, teamId]
  );

  const keep = useCallback<OutsideVideos['keep']>(
    (clip, again) => {
      setClips(now => (now.some(item => item.key === clip.key) ? now : [clip, ...now]));
      void send(clip, again);
    },
    [send]
  );

  const into = useCallback<OutsideVideos['into']>((key, doc, variation) => {
    if (!isLocalKey(key) || !taken.current.has(key)) return;
    before.current.set(key, [...(before.current.get(key) ?? []), { doc, variation }]);
  }, []);

  const forget = useCallback<OutsideVideos['forget']>(
    clip => {
      if (!isLocalKey(clip.key) || sent.current.has(clip.key)) return;
      letGo(clip.key);
    },
    [letGo]
  );

  const bring = useCallback<OutsideVideos['bring']>(
    async (file, again) => {
      const [clip] = await read([file]);
      if (!clip) return null;
      brought.current = clip.key;
      const id = await send(clip, again);
      brought.current = null;
      return id === null ? null : { id, name: clip.name };
    },
    [read, send]
  );

  const saved = useCallback<OutsideVideos['saved']>(
    docs => {
      // What one of them replaced may be another that is still on its way: gone through again.
      const settle = (doc: MontageDoc, variation: number) => {
        let next = doc;
        for (let round = 0; round <= before.current.size; round += 1)
          for (const key of filesOf(null, [next]).filter(isLocalKey))
            next = withClipReturned(
              next,
              key,
              stoodIn(before.current.get(key) ?? [], variation),
              space.facts
            );
        return next;
      };
      return docs.map(settle);
    },
    [space]
  );

  const pending = useCallback<OutsideVideos['pending']>(
    docs => filesOf(null, docs).filter(isLocalKey),
    []
  );

  const waits = useCallback<OutsideVideos['waits']>(
    docs => {
      const keys = pending(docs);
      if (keys.length === 0) return null;
      let all = 0;
      let done = 0;
      for (const key of keys) {
        const size = taken.current.get(key)?.size ?? 0;
        all += size;
        done += size * (locals.media.sending?.(key) ?? 0);
      }
      return all > 0 ? Math.min(99, Math.floor((done / all) * 100)) : 0;
    },
    [locals, pending]
  );

  return useMemo(
    () => ({
      media: locals.media,
      clips,
      question,
      ask,
      cut,
      cutting,
      failed,
      read,
      keep,
      into,
      forget,
      bring,
      saved,
      waits,
      bringing: () => {
        const share = brought.current && locals.media.sending?.(brought.current);
        return typeof share === 'number' ? Math.min(99, Math.floor(share * 100)) : null;
      },
      pending,
      lost: keys => keys.some(key => gone.current.has(key))
    }),
    [
      locals,
      clips,
      question,
      ask,
      cut,
      cutting,
      failed,
      read,
      keep,
      into,
      forget,
      bring,
      saved,
      waits,
      pending
    ]
  );
}
