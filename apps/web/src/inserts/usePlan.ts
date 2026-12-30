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
  INSERTS_VARIATION_PRICE,
  insertsJobPrice,
  longestInsert,
  parseInsertsAiPlan,
  speechPhrases,
  fixedPlaces,
  type FoundInserts,
  type InsertsAnswer
} from '@video-compressor/shared';
import { TeamApiError } from '../api/team';
import { cellsCopy } from '../credits/access';
import { useI18n, type TranslationKey } from '../i18n';
import { useMissingCredits, usePaidStep } from '../studio/ai/usePaidStep';
import { insertClipOf } from '../studio/montage/document';
import type { MontageDoc } from '../studio/montage/types';
import type { MontageHandle } from '../studio/montage/useMontage';
import type { InsertsSetup } from './job';
import type { PlanModel } from './model';
import { composedDocs, insertsOf, planRequest } from './plan';
import { composeKey, REINSERT_TOOL, type InsertsMode } from './project';
import type { ReadingHandle } from './useReading';

export interface PlanOptions {
  teamId: string;
  /** The key the clip journal («do not repeat») is kept under. */
  scope: string;
  setup: InsertsSetup;
  reading: ReadingHandle;
  montage: Pick<MontageHandle, 'snapshot' | 'replace' | 'index' | 'kept' | 'show'>;
  /** The `composeKey` the answer the project has was paid for; null when it has none. */
  composed: string | null;
  /** The answer the inserts are laid from, also when it is not this recipe's any more. */
  answer: InsertsAnswer | null;
  /** When it was composed: variations added to it are laid from the same moment. */
  at: number;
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
  const { t, language } = useI18n();
  const { running, error: failure, run: pay } = usePaidStep('plan', flow);

  const { analysis } = reading;
  const { clips } = reading.library;
  const { variations } = setup;
  // The video, the folders and the wish are the ones that were paid for: what the words are
  // about is known, and only the variations there are none of yet cost anything.
  const work = composeKey(setup);
  const same = composed !== null && work === composed;
  const have = options.montage.kept.length;
  const adding = same ? Math.max(0, variations - have) : 0;
  // The server counts from its own journal. When it said another price, that one is asked.
  const [counted, setCounted] = useState<{ of: string; price: number } | null>(null);
  const counting = JSON.stringify([work, variations, adding]);
  const price = !analysis
    ? null
    : counted?.of === counting
      ? counted.price
      : adding
        ? adding * INSERTS_VARIATION_PRICE
        : insertsJobPrice(analysis.durationMs, variations);
  const missing = useMissingCredits(price);
  // Said about the recipe that price is for: with the recipe changed there is nothing to say.
  const [moved, setMoved] = useState<{ of: string; copy: TranslationKey } | null>(null);
  const error = moved === null ? failure : moved.of === counting ? t(cellsCopy(moved.copy)) : null;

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
  const { answer, scope, at, montage } = options;
  // An empty lane the person made is their own; this one is what the answer comes to.
  const empty = montage.kept[montage.index]?.placements.length === 0;
  const unmatched = useMemo((): PlanModel['unmatched'] => {
    if (replacing || !empty || !read || !answer || !analysis) return null;
    const { words, durationMs } = analysis;
    const comesTo = (made: InsertsAnswer) =>
      insertsOf({ scope, setup, answer: made, at, clips, words, durationMs }, [{ hook: null }])[0]
        .length;
    if (comesTo(answer) > 0) return null;
    // «Без вірусів» with no other folder: the words are not what left the lane empty.
    if (answer.without.length && comesTo({ ...answer, without: [] }) > 0) return 'wish';
    return timing.mode === 'auto' ? 'words' : null;
  }, [timing, replacing, empty, read, answer, analysis, scope, setup, at, clips]);
  const problem: PlanModel['problem'] = !read
    ? null
    : longestFillMs === 0
      ? 'short-clips'
      : !replacing && roomMs < INSERT_SHOWN_MIN_MS
        ? 'no-room'
        : null;
  const state: PlanModel['state'] = running
    ? 'running'
    : same && adding === 0
      ? 'fresh'
      : read && problem === null && price !== null && (!replacing || places.length > 0)
        ? 'ready'
        : 'waiting';

  // What a press reads is what was drawn last; a press is an event, not a render.
  const live = useRef({ ...options, state, price, places, adding, counting, language });
  live.current = { ...options, state, price, places, adding, counting, language };

  const run = useCallback(() => {
    const { teamId, setup: asked, reading: press, state: can, price: cost } = live.current;
    const { adding: added, counting: of } = live.current;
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
      language: heard.language,
      aboutIn: live.current.language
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
        const answer = insertsAnswerOf(checked, phrases, heard.durationMs);
        return press.pools ? { ...answer, pools: press.pools } : answer;
      },
      // Another video was chosen while this ran: its montage is not this one's.
      stands: () => live.current.setup.voice?.id === asked.voice?.id,
      repriced: now => {
        setCounted({ of, price: now });
        const { counting: shown } = live.current;
        const copy = added ? 'insertsPriceMovedAdding' : 'insertsPriceMoved';
        // The recipe changed while the server counted: the button has a price of its own again.
        setMoved({ of: shown, copy: shown === of ? copy : 'aiPriceChanged' });
      },
      done: answer => {
        const { scope, setup: now, reading: latest, montage, onComposed } = live.current;
        const current = montage.snapshot();
        // Its own exports since then are not «earlier montages» to the variations added to it.
        const at = added ? live.current.at : Date.now();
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
            current,
            ...(added ? { standing: current } : {})
          })
        );
        if (added) montage.show(current.length);
        onComposed({ composed: composeKey(asked), answer, at, docs: montage.snapshot() });
      }
    });
    // The transcript goes into the space now that the person has chosen to go on; a failure of
    // that is its own small note, never this montage's.
    if (!started) return;
    setMoved(null);
    press.saveTranscript();
  }, [pay, replacing]);

  return { state, problem, unmatched, price, adding, missing, error, run, places };
}
