/**
 * Composing the montage: the one paid step of the tool. What is paid for is only what the words
 * are about, so the call is made from the video, the folders (with their descriptions), the wish
 * and how many variations. The answer is kept with the project: the rhythm, the motion, the hook
 * and the clips are laid from it here, free, now and whenever they change (useFreeChanges).
 *
 * The recipe stays open while this runs. What is paid for is taken as it was when the button was
 * pressed; what is free, as it is when the answer comes.
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import {
  INSERT_SHOWN_MAX_MS,
  INSERT_SHOWN_MIN_MS,
  insertsAnswerOf,
  insertsByRhythm,
  insertsJobPrice,
  longestInsert,
  parseInsertsAiPlan,
  speechPhrases,
  fixedPlaces,
  type FoundInserts,
  type InsertsAnswer
} from '@video-compressor/shared';
import { TeamApiError } from '../api/team';
import { useMissingCredits, usePaidStep } from '../studio/ai/usePaidStep';
import { insertClipOf } from '../studio/montage/document';
import type { MontageDoc } from '../studio/montage/types';
import type { MontageHandle } from '../studio/montage/useMontage';
import type { InsertsSetup } from './job';
import type { PlanModel } from './model';
import { composedDocs, planRequest } from './plan';
import { composeKey, REINSERT_TOOL, type InsertsMode } from './project';
import type { ReadingHandle } from './useReading';

export interface PlanOptions {
  teamId: string;
  /** The key the clip journal («do not repeat») is kept under. */
  scope: string;
  setup: InsertsSetup;
  reading: ReadingHandle;
  montage: Pick<MontageHandle, 'snapshot' | 'replace' | 'index'>;
  /** The `composeKey` the answer the project has was paid for; null when it has none. */
  composed: string | null;
  /** The montage was made: the project keeps these. */
  onComposed(made: {
    composed: string;
    answer: InsertsAnswer;
    at: number;
    docs: MontageDoc[];
  }): void;
  flow?: string;
  /** `reinsert`: the places are the old inserts of a finished video, and stay where they are. */
  mode?: InsertsMode;
  /** The old inserts that were found in this very video; null before they were. */
  found?: FoundInserts | null;
}

export function usePlan(options: PlanOptions): PlanModel {
  const { setup, reading, composed, found = null } = options;
  const replacing = options.mode === REINSERT_TOOL;
  const [flow] = useState(() => options.flow ?? crypto.randomUUID());
  const { running, error, run: pay } = usePaidStep('plan', flow);

  const { analysis } = reading;
  const { clips } = reading.library;
  const price = analysis ? insertsJobPrice(analysis.durationMs, setup.variations) : null;
  const missing = useMissingCredits(price);

  const longestFillMs = useMemo(
    // Until the clips are read the lane says what it would with clips of any length.
    () => (clips.length ? longestInsert(clips.map(insertClipOf)) : INSERT_SHOWN_MAX_MS),
    [clips]
  );
  const { timing } = setup;
  const openMs = setup.hook.source === 'folder' ? setup.hook.durationSeconds * 1000 : 0;
  const places = useMemo(
    () =>
      replacing
        ? found
          ? fixedPlaces(found, longestFillMs)
          : []
        : analysis
          ? insertsByRhythm({
              words: analysis.words,
              durationMs: analysis.durationMs,
              timing,
              openMs,
              longestFillMs
            })
          : [],
    [replacing, found, analysis, timing, openMs, longestFillMs]
  );

  const read = reading.voice === 'ready' && reading.clips === 'ready' && clips.length > 0;
  const roomMs = (analysis?.durationMs ?? 0) - openMs - timing.leadInSeconds * 1000;
  const problem: PlanModel['problem'] = !read
    ? null
    : longestFillMs === 0
      ? 'short-clips'
      : !replacing && roomMs < INSERT_SHOWN_MIN_MS
        ? 'no-room'
        : null;
  const state: PlanModel['state'] = running
    ? 'running'
    : composed !== null && composeKey(setup) === composed
      ? 'fresh'
      : read && problem === null && price !== null && (!replacing || places.length > 0)
        ? 'ready'
        : 'waiting';

  // What a press reads is what was drawn last; a press is an event, not a render.
  const live = useRef({ ...options, state, price, places });
  live.current = { ...options, state, price, places };

  const run = useCallback(() => {
    const { teamId, setup: asked, reading: press, state: can, price: cost } = live.current;
    const heard = press.analysis;
    if (can !== 'ready' || !heard || cost === null) return;
    const phrases = speechPhrases(heard.words);
    // Where the clips stand now, when the person has moved them; else where the old inserts were.
    const { montage: shown, places: original } = live.current;
    const laid = shown.snapshot()[shown.index]?.placements ?? [];
    const fixed = replacing
      ? laid.length
        ? laid
            .map(({ startMs, endMs }) => ({ startMs, endMs }))
            .sort((a, b) => a.startMs - b.startMs)
        : original
      : undefined;
    const request = planRequest({
      setup: asked,
      folders: press.folders,
      clips: press.library.clips,
      phrases,
      language: heard.language
    });
    const started = pay({
      fn: 'inserts-plan',
      price: cost,
      body: { ...request, voiceoverMs: heard.durationMs, variations: asked.variations },
      about: [teamId, asked.voice?.id],
      read: ({ plan }): InsertsAnswer => {
        if (!plan || typeof plan !== 'object') throw new TeamApiError('INVALID_RESPONSE', false);
        // The function checked it already; reading it again here keeps a stale build honest.
        const checked = parseInsertsAiPlan(plan, request.folders, phrases.length);
        return insertsAnswerOf(checked, phrases, heard.durationMs);
      },
      // Another video was chosen while this ran: its montage is not this one's.
      stands: () => live.current.setup.voice?.id === asked.voice?.id,
      done: answer => {
        const { scope, setup: now, reading: latest, montage, onComposed } = live.current;
        const at = Date.now();
        montage.replace(
          composedDocs({
            scope,
            answer,
            at,
            words: heard.words,
            durationMs: heard.durationMs,
            // The answer names the folders as they were read then.
            clips: press.library.clips,
            ...(fixed ? { fixed } : {}),
            setup: { ...now, variations: asked.variations },
            hooks: latest.library.hooks,
            music: latest.library.music,
            current: montage.snapshot()
          })
        );
        onComposed({ composed: composeKey(asked), answer, at, docs: montage.snapshot() });
      }
    });
    // The transcript goes into the space now that the person has chosen to go on; a failure of
    // that is its own small note, never this montage's.
    if (started) press.saveTranscript();
  }, [pay, replacing]);

  return { state, problem, price, missing, error, run, places };
}
