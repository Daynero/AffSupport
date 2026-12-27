/**
 * Finding the old inserts of a finished video (088): one press, three parties. The Soty app on
 * this computer reads the video and cuts it into shots; the shots it cannot tell apart by itself
 * are asked about (the paid step, `reinsert-find`); the app measures the places and answers.
 *
 * The press is an event: it takes the video as it is at that moment, and the result is kept only
 * while the project still looks at that video. Pressing stands for the person's wish to pay, so
 * the paid step asks nobody else, but for one thing: captions the app cannot carry over whole are
 * told about first, and nothing is paid until the person says to go on. A stop (the cross) ends the app's work and leaves the paid
 * answer, when there was one, with the server under its key: the next press gets it for nothing.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { reinsertFindPrice } from '@video-compressor/shared';
import { overLink } from '../api/over-link';
import { useI18n } from '../i18n';
import { studioAttempt } from '../studio/diagnostics';
import { useMissingCredits, usePaidStep } from '../studio/ai/usePaidStep';
import type { Picked } from '../studio/montage/types';
import type { ReinsertAsking } from './api';
import { cellsCopy } from '../credits/access';
import { FindingStopped, findingFailure, reinsertLabelsOf } from './finding';
import type { FindModel } from './model';
import type { ProjectFound } from './project';
import { agreedJob, findInserts, NotPaidFor, reinsertFindJob } from './reinsert/find';
import { forgetPaid, useFoundKnown } from './reinsert/foundMemory';

export interface FindingOptions {
  teamId: string;
  /** The finished video the project is on. */
  video: Picked | null;
  /** Its length, from the space or from reading; null until it is known. */
  durationMs: number | null;
  /** This very video was searched already: the places. */
  found: ProjectFound['found'] | null;
  /** The Soty app is there and knows how to look (`reinsertSupported`). */
  agentReady: boolean;
  /** The search ended with places: the project keeps them. */
  onFound(found: ProjectFound): void;
  flow?: string;
}

type Running = {
  stage: NonNullable<FindModel['stage']>;
  fraction: number | null;
  /** The search waits for the person's word; this gives it. */
  goOn?: () => void;
};

export function useFinding(options: FindingOptions): FindModel {
  const { video, durationMs, found, agentReady } = options;
  const { t } = useI18n();
  const [flow] = useState(() => options.flow ?? crypto.randomUUID());
  const pay = usePaidStep('find', flow);
  const [running, setRunning] = useState<Running | null>(null);
  const [error, setError] = useState<string | null>(null);
  const control = useRef<AbortController | null>(null);

  // The length the Soty app measured in this video, once it has: the price is charged by it, so
  // it is the one source for the button too. Before that the length is the reader's estimate.
  const [measured, setMeasured] = useState<{ videoId: string; durationMs: number } | null>(null);
  const priced = measured && measured.videoId === video?.id ? measured.durationMs : durationMs;
  // A search of this video kept on this device costs nothing and is answered at once: no price.
  const kept = useFoundKnown()(options.teamId, video?.id ?? '');
  const price = kept ? 0 : priced === null ? null : reinsertFindPrice(priced);
  const missing = useMissingCredits(price);
  const state: FindModel['state'] = running
    ? running.goOn
      ? 'confirm'
      : 'running'
    : found
      ? 'done'
      : video && price !== null && agentReady
        ? 'ready'
        : 'idle';

  // What a press reads is what was drawn last; a press is an event, not a render.
  const live = useRef({ ...options, t, state, pay, price });
  live.current = { ...options, t, state, pay, price };

  // The screen goes away: what the app is doing for it is stopped.
  useEffect(() => () => control.current?.abort(), []);
  // Another video was chosen: nothing of the old one's search is left running.
  const videoId = video?.id ?? null;
  useEffect(() => {
    control.current?.abort();
  }, [videoId]);

  const run = useCallback(() => {
    const press = live.current;
    const file = press.video;
    if (press.state !== 'ready' || !file || control.current) return;
    const controller = new AbortController();
    control.current = controller;
    const { signal } = controller;
    setError(null);
    setRunning({ stage: 'downloading', fraction: null });
    const trace = studioAttempt('find', flow);
    const stands = () => !signal.aborted && live.current.video?.id === file.id;

    // Told once a press, though a break in the link may bring the question again.
    let told = false;
    /** Waits for the person's word on captions that will not carry over whole. */
    const toldOfCaptions = (asking: ReinsertAsking) =>
      new Promise<void>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new FindingStopped()), { once: true });
        // The button they go on with shows the price of the length the app measured.
        setMeasured({ videoId: file.id, durationMs: asking.durationMs });
        setRunning({
          stage: 'asking',
          fraction: null,
          goOn: () => {
            told = true;
            setRunning({ stage: 'asking', fraction: null });
            resolve();
          }
        });
      });

    const ask = async (asking: ReinsertAsking, stillAsked: () => Promise<void>) => {
      if (asking.captions !== 'unsure') return askPaid(asking, press.price);
      if (!told) {
        await toldOfCaptions(asking);
        // They may have thought longer than the app waits: nothing is paid for an answer that
        // nobody takes. The search starts again, and this question is not asked twice.
        await stillAsked();
      }
      return askPaid(asking, live.current.price);
    };
    const askPaid = (asking: ReinsertAsking, shown: number | null) =>
      new Promise<ReturnType<typeof reinsertLabelsOf>>((resolve, reject) => {
        const asked = asking.frames.map(frame => frame.n);
        const job = reinsertFindJob(press.teamId, file.id, asking);
        // The person agreed to the price on the button. If the app measured another length and
        // the price moved with it, nothing is charged: the button shows the true price and the
        // next press agrees to it.
        // The price of the button pressed, not of the screen now: a button that showed no price (a kept
        // search that turned out to be of another content) must not pay the one drawn since.
        const agreed = agreedJob(job, shown);
        const measure = () => setMeasured({ videoId: file.id, durationMs: asking.durationMs });
        if (!agreed) {
          measure();
          setError(live.current.t('reinsertPriceMoved'));
          reject(new FindingStopped());
          return;
        }
        const started = live.current.pay.run({
          ...agreed,
          read: answer => reinsertLabelsOf(answer, asked),
          stands,
          done: resolve,
          failed: () => reject(new FindingStopped()),
          // «Paid for» was not true: nothing was charged, the button shows the price, and the
          // paid step says that it changed (not by the length, so not in the words above).
          repriced: () => {
            forgetPaid(press.teamId, file.id);
            measure();
          }
        });
        if (!started) {
          // An answer asked for before a stop is still on its way.
          setError(live.current.t('aiBusy'));
          reject(new FindingStopped());
        }
      });

    void (async () => {
      try {
        // The app looks on through a break in the link, and a second request for the same content
        // joins that search. Shots asked about twice are paid for once: the key is the same.
        const { contentId, found: result } = await overLink(
          () =>
            findInserts({
              teamId: press.teamId,
              videoId: file.id,
              free: press.price === 0,
              onProgress: (stage, progress) =>
                stands() &&
                setRunning({ stage, fraction: progress === null ? null : progress / 100 }),
              ask,
              signal
            }),
          { signal }
        );
        if (!stands()) return trace('source_changed', 'failed');
        live.current.onFound({ videoId: file.id, contentId, found: result });
        trace('analysis_ready', 'success');
      } catch (caught) {
        if (signal.aborted) return trace('cancelled', 'cancelled');
        trace('failed', 'failed');
        // The paid step has said its own words; anything else is said here.
        if (caught instanceof NotPaidFor) setError(live.current.t(cellsCopy('aiPriceChanged')));
        else if (!(caught instanceof FindingStopped))
          setError(findingFailure(caught, live.current.t));
        controller.abort();
      } finally {
        if (control.current === controller) control.current = null;
        setRunning(null);
      }
    })();
  }, [flow]);

  const cancel = useCallback(() => control.current?.abort(), []);

  const goOn = running?.goOn;
  const confirm = useCallback(() => goOn?.(), [goOn]);

  return {
    state,
    stage: running?.stage ?? null,
    fraction: running?.fraction ?? null,
    price,
    missing,
    captionsUnsure: !running && found?.carry === 'unsure',
    count: found?.slots.length ?? 0,
    needsAgent: !agentReady && !found,
    error: pay.error ?? error,
    run,
    confirm,
    cancel
  };
}
