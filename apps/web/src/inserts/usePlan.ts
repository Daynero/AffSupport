/**
 * Composing the montage: the one paid step. What is paid for is only what decides which folder
 * fits which phrase, so the call is made from the video, the folders (with their descriptions),
 * the rhythm, the wish and how many variations; the clips are then chosen here, free.
 *
 * Two rules keep a чарунка from being spent twice:
 * - one run at a time, closed before anything is awaited, so a second press does nothing;
 * - the key of the call is made from what the call is made of, so the same press again (a
 *   reload, a lost answer) is answered from the server's kept plan and charged nothing. A new
 *   key is taken only when the server says the old one is spent (a refund, `KEY_REUSED`).
 *
 * The recipe stays open while this runs. The montage is made from the recipe as it was when the
 * button was pressed; what the person changed since that costs nothing is laid on afterwards.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { insertsJobPrice } from '@video-compressor/shared';
import { refreshCredits, useCredits } from '../credits/store';
import { useI18n } from '../i18n';
import { teamErrorCodeOf, teamErrorMessageFor } from '../team/errors';
import { insertClipOf } from '../studio/montage/document';
import type { MontageHandle } from '../studio/montage/useMontage';
import type { MontageDoc } from '../studio/montage/types';
import { studioAttempt } from '../studio/diagnostics';
import { planInserts } from './api';
import {
  insertsPlanFailure,
  newJobKey,
  readJournal,
  stablePlanKey,
  type InsertsSetup
} from './job';
import type { PlanModel } from './model';
import { docsOfPlans, planCall, slotsOf, variationsOf } from './plan';
import { composeKey } from './project';
import type { FreeChanges } from './useFreeChanges';
import type { ReadingHandle } from './useReading';

export interface PlanOptions {
  teamId: string;
  /** The key the clip journal («do not repeat») is kept under. */
  scope: string;
  setup: InsertsSetup;
  reading: ReadingHandle;
  montage: Pick<MontageHandle, 'snapshot' | 'replace'>;
  /** The `composeKey` the montage on screen was made from; null: it was not made yet. */
  composed: string | null;
  /** The montage was made: the project keeps these. */
  onComposed(made: { composed: string; at: number; docs: MontageDoc[] }): void;
  free?: FreeChanges;
  flow?: string;
}

export function usePlan(options: PlanOptions): PlanModel {
  const { setup, reading, composed } = options;
  const { t } = useI18n();
  const { status: balance } = useCredits(false);
  const [flow] = useState(() => options.flow ?? crypto.randomUUID());
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { analysis } = reading;
  const slots = useMemo(() => (analysis ? slotsOf(analysis, setup) : []), [analysis, setup]);
  const price = analysis ? insertsJobPrice(analysis.durationMs, setup.variations) : null;
  const short = price !== null && balance ? Math.max(0, price - balance.available) : 0;

  const complete =
    analysis !== null &&
    reading.voice === 'ready' &&
    reading.clips === 'ready' &&
    reading.library.clips.length > 0 &&
    slots.length > 0 &&
    price !== null;
  const state: PlanModel['state'] = running
    ? 'running'
    : composed !== null && composeKey(setup) === composed
      ? 'fresh'
      : complete
        ? 'ready'
        : 'waiting';

  // What a press reads is what was drawn last; a press is an event, not a render.
  const live = useRef({ ...options, state, price, slots });
  live.current = { ...options, state, price, slots };
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // The key that was spent is not used again; it is renewed only when the server says so.
  const salt = useRef('');

  const run = useCallback(() => {
    const now = live.current;
    if (busy.current || now.state !== 'ready' || now.price === null) return;
    busy.current = true;
    setRunning(true);
    setError(null);
    void execute(now).finally(() => {
      busy.current = false;
      if (mounted.current) setRunning(false);
    });

    async function execute(press: typeof now) {
      const { setup: asked, reading: read, price: cost, slots: places } = press;
      const heard = read.analysis;
      if (!heard || cost === null) return;
      const trace = studioAttempt('plan', flow);
      // The transcript goes into the space now that the person has chosen to go on; a failure
      // of that is its own small note, never this montage's.
      read.saveTranscript();
      const { call, folders } = planCall({
        setup: asked,
        folders: read.folders,
        slots: places,
        analysis: heard,
        price: cost
      });
      try {
        const jobKey = await stablePlanKey(
          { team: press.teamId, voice: asked.voice?.id, call },
          salt.current
        );
        const answer = await planInserts({ ...call, jobKey }, folders);
        void refreshCredits();
        const { library } = read;
        const journal = asked.rememberAcrossJobs ? readJournal(press.scope) : [];
        const after = live.current;
        // Another video was chosen while this ran: its montage is not this one's.
        if (after.setup.voice?.id !== asked.voice?.id) {
          trace('source_changed', 'failed');
          return;
        }
        const current = after.montage.snapshot();
        const built = variationsOf({
          setup: asked,
          slots: places,
          answer: answer.plan,
          folders,
          clips: library.clips.map(insertClipOf),
          hooks: library.hooks.map(insertClipOf),
          music: library.music.map(insertClipOf),
          journal,
          now: Date.now(),
          current
        });
        const docs = docsOfPlans(built, {
          setup: asked,
          current,
          clips: [...library.clips, ...library.hooks, ...library.music],
          voiceMs: heard.durationMs
        });
        after.montage.replace(docs);
        // What the person changed meanwhile that costs nothing is laid on the new montage.
        after.free?.recipeEdited(asked, after.setup);
        after.onComposed({
          composed: composeKey(asked),
          at: Date.now(),
          docs: after.montage.snapshot()
        });
        trace(answer.reused ? 'reused' : 'charged', 'success');
      } catch (caught) {
        void refreshCredits();
        const details = (caught as { details?: Record<string, unknown> } | null)?.details;
        const failure = insertsPlanFailure(teamErrorCodeOf(caught), details);
        trace(details?.refunded ? 'refunded' : 'uncertain', 'failed');
        if (failure.freshKey) salt.current = newJobKey();
        // Not shown when another video is chosen by now: the sentence would be about the wrong one.
        if (mounted.current && live.current.setup.voice?.id === asked.voice?.id)
          setError(
            teamErrorCodeOf(caught) === 'KEY_REUSED'
              ? t('studioRefund')
              : failure.copy
                ? t(failure.copy)
                : teamErrorMessageFor(caught, t)
          );
      }
    }
  }, [flow, t]);

  return { state, price, short, error, run, slots };
}
