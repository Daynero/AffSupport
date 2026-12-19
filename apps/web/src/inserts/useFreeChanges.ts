/**
 * What costs nothing, laid on the montage that is on screen: the rhythm and the motion of the
 * inserts, the hook (its length, its line, its clip) and the music. Changing these never asks
 * for a new montage; each one is a step to undo in every variation.
 *
 * Two events set it off, and nothing else does (no effect compares the recipe with the montage,
 * so a change cannot be applied twice, and opening a montage someone worked on cannot change it):
 * - the person changed the recipe (`recipeEdited`): what needs nothing more is applied now, and
 *   what needs files that are not read yet is asked for;
 * - reading learned something (`known`): what was asked for and is here now is laid on, once.
 *
 * A montage nothing was laid on yet starts from the last recipe of the space, which may name a
 * hook and music already: they are asked for from the start, so the timeline says what the
 * recipe says.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  insertHookPool,
  pickOpenings,
  type InsertClip,
  type InsertsAnswer,
  type InsertWord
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
import type { InsertsSetup } from './job';
import { insertsOf } from './plan';

/** A pool that was read, and the folder it came from. */
interface Pool {
  folderId: string | null;
  clips: readonly ClipFacts[];
}

/** What reading knows, kept current by `useReading`. */
export interface FreeContext {
  /** The video's length; the montage's. */
  totalMs: number;
  /** Null until the video was listened to. */
  words: readonly InsertWord[] | null;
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

export interface FreeChangesOptions {
  montage: Pick<MontageHandle, 'editAll' | 'settle' | 'snapshot'>;
  /** The key the clip journal («do not repeat») is kept under. */
  scope: string;
  /** What was paid for, and when: another rhythm is laid from it. Null: nothing was yet. */
  composition: { answer: InsertsAnswer; at: number } | null;
  /** The recipe of a montage nothing was laid on yet; null for any other. Read once. */
  untouched: InsertsSetup | null;
  flow?: string;
}

/** A line being typed, or a number being stepped, is one step once it has been still this long. */
export const TYPING_SETTLE_MS = 600;

const gapOf = (setup: InsertsSetup) => Math.round(setup.timing.leadInSeconds * 1000);
const hookFolderOf = ({ hook }: InsertsSetup) => (hook.source === 'folder' ? hook.folder : null);

export function useFreeChanges(options: FreeChangesOptions): FreeChanges {
  const kept = useRef(options);
  kept.current = options;
  const [start] = useState(options.untouched);

  // A change that goes on (letters, steps of a number) is live until it has been still.
  const still = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(still.current), []);

  return useMemo<FreeChanges>(() => {
    let context: FreeContext | null = null;
    /** The recipe as the person left it: what arrives late is laid as it says now. */
    let recipe = start;
    /** What is asked for and not laid on yet: the folders of the hook and the music, the rhythm. */
    const asked = {
      hooks: (start && hookFolderOf(start)?.id) ?? null,
      music: start?.music?.id ?? null,
      rhythm: false
    };
    let going: 'line' | 'rhythm' | null = null;

    const applied = () =>
      studioAttempt('edit', kept.current.flow ?? crypto.randomUUID())('applied', 'success');
    const edit = (change: (doc: MontageDoc, index: number) => MontageDoc) => {
      kept.current.montage.editAll(change);
      applied();
    };
    const settle = () => {
      if (!going) return;
      clearTimeout(still.current);
      going = null;
      kept.current.montage.settle();
      applied();
    };
    const editOn = (
      what: NonNullable<typeof going>,
      change: (doc: MontageDoc, index: number) => MontageDoc
    ) => {
      if (going !== what) settle();
      going = what;
      kept.current.montage.editAll(change, true);
      clearTimeout(still.current);
      still.current = setTimeout(settle, TYPING_SETTLE_MS);
    };

    /** Lays on what was asked for and is here. The wish is spent before it is carried out. */
    const layAsked = () => {
      const { composition, montage, scope } = kept.current;
      const setup = recipe;
      const known = context;
      if (!known || !setup) return;
      /** One of the least used clips for every variation, as the plan picks them. */
      const picked = (pools: { hooks?: readonly InsertClip[]; music?: readonly InsertClip[] }) =>
        pickOpenings({
          hooks: [],
          music: [],
          ...pools,
          hookSeconds: setup.hook.durationSeconds,
          durationMs: known.totalMs,
          variations: montage.snapshot().length,
          at: Date.now(),
          history: []
        });

      if (asked.hooks !== null && known.hooks.folderId === asked.hooks) {
        asked.hooks = null;
        const picks = picked({
          hooks: insertHookPool(known.hooks.clips.map(insertClipOf), known.clips.map(insertClipOf))
        });
        // The line goes with the hook: a montage without one has none written yet.
        edit((doc, index) => {
          const hook = picks[index]?.hook;
          return hook
            ? {
                ...withHook(doc, hook, { hookGapMs: gapOf(setup) }),
                hookText: setup.hook.text
              }
            : doc;
        });
      }
      if (asked.music !== null && known.music.folderId === asked.music) {
        asked.music = null;
        const picks = picked({ music: known.music.clips.map(insertClipOf) });
        edit((doc, index) => {
          const music = picks[index]?.music;
          return music ? { ...doc, music } : doc;
        });
      }
      if (asked.rhythm && composition && known.words && known.clips.length) {
        asked.rhythm = false;
        const inserts = insertsOf(
          {
            ...composition,
            scope,
            setup,
            words: known.words,
            durationMs: known.totalMs,
            clips: known.clips
          },
          montage.snapshot()
        );
        editOn('rhythm', (doc, index) => ({ ...doc, placements: inserts[index] }));
      }
    };

    return {
      recipeEdited(before, after) {
        recipe = after;
        const { text } = after.hook;
        const line = text !== before.hook.text;
        const rhythm = JSON.stringify(after.timing) !== JSON.stringify(before.timing);
        // Any other change ends one that goes on first, so it is a step of its own.
        if (!line && !rhythm) settle();
        if (line) editOn('line', doc => (doc.hook ? { ...doc, hookText: text } : doc));
        if (rhythm) asked.rhythm = kept.current.composition !== null;

        if (after.zoom !== before.zoom) edit(doc => withZoom(doc, after.zoom));

        const hookWas = hookFolderOf(before);
        const hookIs = hookFolderOf(after);
        if (!hookIs) {
          asked.hooks = null;
          if (hookWas) edit(doc => withHook(doc, null, { hookGapMs: 0 }));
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
