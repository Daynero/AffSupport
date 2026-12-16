/**
 * What costs nothing, laid on the montage that is on screen: the motion of the inserts, the
 * hook (its length, its line, its clip) and the music. Changing these never asks for a new
 * montage; each one is a step to undo in every variation.
 *
 * Two events set it off, and nothing else does (no effect compares the recipe with the montage,
 * so a change cannot be applied twice, and opening a montage someone worked on cannot change it):
 * - the person changed the recipe (`recipeEdited`): what needs nothing more is applied now, and
 *   a hook or music of another folder is asked for;
 * - reading learned something (`known`): what was asked for and is here now is laid on, once.
 *
 * A montage nothing was laid on yet starts from the last recipe of the space, which may name a
 * hook and music already: they are asked for from the start, so the timeline says what the
 * recipe says.
 *
 * The pick of a clip for each variation is the plan's own (`pickHookClip`): the least used one,
 * and the variations get different ones while the pool has enough.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  insertHookPool,
  pickHookClip,
  usableWindow,
  type InsertClip,
  type InsertClipUse
} from '@video-compressor/shared';
import {
  insertClipOf,
  withHook,
  withHookLength,
  withZoom,
  type MontageContext
} from '../studio/montage/document';
import type { MontageHandle } from '../studio/montage/useMontage';
import type { ClipFacts, MontageDoc } from '../studio/montage/types';
import { studioAttempt } from '../studio/diagnostics';
import { variationHook, type InsertsSetup } from './job';

/** A pool that was read, and the folder it came from. */
interface Pool {
  folderId: string | null;
  clips: readonly ClipFacts[];
}

/** What reading knows, kept current by `useReading`. */
export interface FreeContext {
  /** The video's length; the montage's. */
  totalMs: number;
  facts(key: string): ClipFacts | null;
  clips: readonly ClipFacts[];
  hooks: Pool;
  music: Pool;
}

export interface FreeChanges {
  /** The person changed the recipe from `before` to `after`. */
  recipeEdited(before: InsertsSetup, after: InsertsSetup): void;
  /** What is known of the video and the pools now; null until the video's length is known. */
  known(context: FreeContext | null): void;
}

/** The line of the hook is one step once the typing has been still this long. */
export const TYPING_SETTLE_MS = 600;

const gapOf = (setup: InsertsSetup) => Math.round(setup.timing.leadInSeconds * 1000);

/** The least used clip for each of `count` variations, one after another. */
function picksFor(pool: readonly InsertClip[], count: number, salt: number): (InsertClip | null)[] {
  const now = Date.now();
  let history: InsertClipUse[] = [];
  const picks: (InsertClip | null)[] = [];
  for (let index = 0; index < count; index += 1) {
    const pick = pickHookClip(pool, history, (now + index * 7919) ^ salt);
    picks.push(pick?.clip ?? null);
    if (pick)
      history = [...history, { key: pick.clip.key, startMs: 0, endMs: 1, usedAt: now + index }];
  }
  return picks;
}

const hookFolderOf = ({ hook }: InsertsSetup) => (hook.source === 'folder' ? hook.folder : null);

export function useFreeChanges(
  montage: Pick<MontageHandle, 'editAll' | 'settle' | 'snapshot'>,
  flow?: string,
  /** The recipe of a montage nothing was laid on yet; null for any other. Read once. */
  untouched: InsertsSetup | null = null
): FreeChanges {
  const kept = useRef({ montage, flow });
  kept.current = { montage, flow };
  const [start] = useState(untouched);

  // The hook's line arrives a letter at a time: it is one live change, settled when typing stops.
  const typing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(typing.current), []);

  return useMemo<FreeChanges>(() => {
    let context: FreeContext | null = null;
    /** The recipe as the person left it: the hook that arrives late is as long as it says now. */
    let recipe = start;
    /** The folders asked for whose clips are not laid on yet. */
    const asked: Record<'hooks' | 'music', string | null> = {
      hooks: (start && hookFolderOf(start)?.id) ?? null,
      music: start?.music?.id ?? null
    };

    const applied = () =>
      studioAttempt('edit', kept.current.flow ?? crypto.randomUUID())('applied', 'success');
    const edit = (change: (doc: MontageDoc, index: number) => MontageDoc) => {
      kept.current.montage.editAll(change);
      applied();
    };

    const layHooks = (setup: InsertsSetup, known: FreeContext) => {
      const pool = insertHookPool(
        known.hooks.clips.map(insertClipOf),
        known.clips.map(insertClipOf)
      );
      const picks = picksFor(pool, kept.current.montage.snapshot().length, 0x5bd1e995);
      edit((doc, index) => {
        const clip = picks[index];
        const hook =
          clip &&
          variationHook(
            { hook: { clipKey: clip.key, reused: false, offsetMs: usableWindow(clip).startMs } },
            setup.hook,
            new Map([[clip.key, clip]]),
            known.totalMs
          );
        // The line goes with the hook: a montage without one has none written yet.
        return hook
          ? {
              ...withHook(
                doc,
                { clipKey: hook.clipKey, durationMs: hook.durationMs, offsetMs: hook.offsetMs },
                { totalMs: known.totalMs, hookGapMs: gapOf(setup) }
              ),
              hookText: setup.hook.text
            }
          : doc;
      });
    };

    const layMusic = (known: FreeContext) => {
      const count = kept.current.montage.snapshot().length;
      const picks = picksFor(known.music.clips.map(insertClipOf), count, 0x2545f491);
      edit((doc, index) => {
        const clip = picks[index];
        return clip
          ? { ...doc, music: { clipKey: clip.key, offsetMs: usableWindow(clip).startMs } }
          : doc;
      });
    };

    /** Lays on what was asked for and is here. The wish is spent before it is carried out. */
    const layAsked = () => {
      if (!context || !recipe) return;
      if (asked.hooks !== null && context.hooks.folderId === asked.hooks) {
        asked.hooks = null;
        layHooks(recipe, context);
      }
      if (asked.music !== null && context.music.folderId === asked.music) {
        asked.music = null;
        layMusic(context);
      }
    };

    const settle = () => {
      if (typing.current === undefined) return;
      clearTimeout(typing.current);
      typing.current = undefined;
      kept.current.montage.settle();
      applied();
    };

    return {
      recipeEdited(before, after) {
        recipe = after;
        const { text } = after.hook;
        // Any other change ends the typing first, so it is a step of its own.
        if (text === before.hook.text) settle();
        else {
          kept.current.montage.editAll(doc => (doc.hook ? { ...doc, hookText: text } : doc), true);
          clearTimeout(typing.current);
          typing.current = setTimeout(settle, TYPING_SETTLE_MS);
        }

        if (after.zoom !== before.zoom) edit(doc => withZoom(doc, after.zoom));

        const hookWas = hookFolderOf(before);
        const hookIs = hookFolderOf(after);
        if (!hookIs) {
          asked.hooks = null;
          if (hookWas) edit(doc => withHook(doc, null, { totalMs: 0, hookGapMs: 0 }));
        } else if (hookIs.id !== hookWas?.id) asked.hooks = hookIs.id;
        else if (after.hook.durationSeconds !== before.hook.durationSeconds && context) {
          const inside: MontageContext = {
            totalMs: context.totalMs,
            facts: context.facts,
            clips: [],
            hooks: [],
            hookGapMs: gapOf(after)
          };
          const length = Math.round(after.hook.durationSeconds * 1000);
          edit(doc => withHookLength(doc, length, inside));
        }

        const songWas = before.music?.id ?? null;
        const songIs = after.music?.id ?? null;
        if (!songIs) {
          asked.music = null;
          if (songWas) edit(doc => (doc.music ? { ...doc, music: null } : doc));
        } else if (songIs !== songWas) asked.music = songIs;

        layAsked();
      },

      known(next) {
        context = next;
        layAsked();
      }
    };
  }, [start]);
}
