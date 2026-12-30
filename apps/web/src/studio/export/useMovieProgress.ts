/**
 * Watches one export job to its end: the agent's own count for a file made on this computer,
 * the operation in the space for one that goes there. It draws nothing; it answers what to
 * say, how far it is on the export's one scale (progress.ts), and tells `finish` how it ended.
 *
 * It is the one place that decides a job is over, so a job cut short by the agent's restart and
 * one the space says failed end the same way, once.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { request, requestBody } from '../../api/client';
import { useI18n, type TranslationKey } from '../../i18n';
import { useTeamOperation } from '../../team/processing/useTeamOperation';
import type { studioAttempt } from '../diagnostics';
import type { MovieJob, MovieOutcome } from './types';
import { neverBack, overallPercent, renderShare } from './progress';

type LocalStatus = { state: 'running'; stage: string; progress: number | null };

export interface MovieProgress {
  /** What it is doing, in the person's words; without a number. */
  label: string;
  /** 0 to 100 over the whole export, and it never goes back; null until it can be told. */
  percent: number | null;
  /** Null until the render has run long enough to be told. */
  leftSeconds: number | null;
  stopping: boolean;
  /** Null once it is too late to stop. */
  cancel: (() => void) | null;
}

export interface MovieProgressHandlers {
  /** The job ended; called once per job however many ways there are to learn it. */
  finish(outcome: MovieOutcome): void;
  trace?: ReturnType<typeof studioAttempt> | null;
}

/** The agent's progress gets stale after this long without news. */
const STALE_MS = 12_000;

export function labelKey(input: {
  stage: string | undefined;
  rendering: boolean;
  stopping: boolean;
  disconnected: boolean;
  /** The storage is away, and the app asks it again. */
  waiting?: boolean;
  /** The job is a stitch, and not a render. */
  stitching?: boolean;
}): TranslationKey {
  const { stage } = input;
  return input.stopping
    ? 'studioStopping'
    : input.disconnected
      ? 'studioReconnect'
      : stage === 'downloading'
        ? 'studioDownload'
        : stage === 'uploading'
          ? input.waiting
            ? 'studioUploadWaits'
            : 'studioUpload'
          : stage === 'finalizing' || stage === 'completed'
            ? 'studioVerify'
            : input.stitching && stage === 'processing'
              ? 'studioStitch'
              : input.rendering
                ? 'studioRender'
                : stage === 'processing'
                  ? 'studioRead'
                  : 'studioPrepare';
}

export function useMovieProgress(
  job: MovieJob | null,
  teamId: string,
  handlers: MovieProgressHandlers
): MovieProgress {
  const { t } = useI18n();
  const local = job?.target === 'local';
  const cloud = useTeamOperation({
    teamId,
    operationId: job && !local ? job.id : null,
    workspaceObservation: true
  });
  const [status, setStatus] = useState<{ id: string; value: LocalStatus } | null>(null);
  const [lost, setLost] = useState(false);
  const [stopping, setStopping] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const [peak, setPeak] = useState<{ id: string; value: number | null } | null>(null);
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });
  const id = job?.id ?? null;
  const url = id ? '/api/inserts/local/' + id : '';

  useEffect(() => {
    if (!id) return;
    setLost(false);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [id]);

  // The agent's own job is asked for; the space's operation is told to us (useTeamOperation).
  useEffect(() => {
    if (!id) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        if (local) {
          // An agent says `reason` beside its older `code`, when it knows more.
          const value = await request<LocalStatus | (MovieOutcome & { reason?: string })>(url);
          if (closed) return;
          if (value.state !== 'running') {
            handlersRef.current.finish(
              value.state === 'failed' && value.reason
                ? { state: 'failed', code: value.reason }
                : value
            );
            return;
          }
          setStatus({ id, value });
          setLost(false);
        } else await cloud.refetch();
      } catch (error) {
        // The agent remembers every video it made here, over its restarts too: this is not one.
        if (!closed && local && (error as { status?: number })?.status === 404) {
          handlersRef.current.finish({ state: 'failed' });
          return;
        }
        if (!closed) setLost(true);
      }
      if (!closed) timer = setTimeout(() => void read(), local ? 1000 : 6000);
    };
    timer = setTimeout(() => void read(), local ? 400 : 6000);
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [id, local, url, cloud.refetch]);

  const op = cloud.operation;
  useEffect(() => {
    if (!op) return;
    if (op.state === 'succeeded' && op.resultMaterialId)
      handlersRef.current.finish({ state: 'done', name: '', materialId: op.resultMaterialId });
    else if (op.state === 'failed')
      // The agent's own code first: the space keeps only the codes of its own list.
      handlersRef.current.finish({
        state: 'failed',
        code: cloud.localErrorCode ?? op.errorCode ?? undefined
      });
    else if (op.state === 'canceled') handlersRef.current.finish({ state: 'canceled' });
  }, [op, cloud.localErrorCode]);
  useEffect(() => {
    if (
      !local &&
      (cloud.localState === 'failed' || cloud.localState === 'canceled') &&
      op?.state !== 'succeeded'
    )
      handlersRef.current.finish(
        cloud.localState === 'failed'
          ? { state: 'failed', code: cloud.localErrorCode ?? undefined }
          : { state: 'canceled' }
      );
  }, [local, cloud.localState, cloud.localErrorCode, op?.state]);

  const current = local ? (status?.id === id ? status.value : null) : (cloud.localProgress ?? op);
  const stage = current?.stage;
  const amount = current?.progress ?? null;
  useEffect(() => {
    if (
      id &&
      (stage === 'processing' ||
        stage === 'uploading' ||
        stage === 'downloading' ||
        stage === 'finalizing')
    )
      handlersRef.current.trace?.(stage, undefined, id);
  }, [stage, id]);

  // One number for the whole export that never goes back, whichever way the news comes.
  const reported = overallPercent(stage, amount, Boolean(local));
  useEffect(() => {
    if (!id) return;
    setPeak(before => {
      const previous = before?.id === id ? before.value : null;
      const next = neverBack(previous, reported);
      return before?.id === id && before.value === next ? before : { id, value: next };
    });
  }, [id, reported]);
  const percent = peak?.id === id && peak.value !== null ? Math.round(peak.value) : null;

  // The time left is told from the render alone, once there are three readings over five seconds.
  const rendering = renderShare(stage, amount, Boolean(local));
  const [estimate, setEstimate] = useState<number | null>(null);
  const sample = useRef<{ time: number; value: number; count: number; last: number } | null>(null);
  useEffect(() => {
    if (rendering === null) {
      sample.current = null;
      setEstimate(null);
      return;
    }
    const time = Date.now();
    const first = sample.current;
    if (!first || rendering < first.value) {
      sample.current = { time, value: rendering, count: 1, last: time };
      return;
    }
    first.last = time;
    first.count++;
    if (first.count >= 3 && time - first.time >= 5000 && rendering > first.value)
      setEstimate(time + ((100 - rendering) * (time - first.time)) / (rendering - first.value));
  }, [rendering]);

  const old = Boolean(sample.current && now - sample.current.last > STALE_MS);
  const disconnected = lost || (!local && cloud.streamDisconnected);
  const stoppingNow = stopping === id && id !== null;
  const label = t(
    labelKey({
      stage,
      rendering: rendering !== null,
      stopping: stoppingNow,
      disconnected,
      waiting: cloud.localProgress?.waiting,
      stitching: Boolean(job?.source)
    })
  );

  const cancel = useCallback(async () => {
    if (!id) return;
    setStopping(id);
    try {
      if (local) await requestBody(url + '/cancel', {});
      else await cloud.cancel();
    } catch {
      setLost(true);
      setStopping(null);
    }
  }, [id, local, url, cloud]);

  return {
    label,
    percent,
    leftSeconds:
      estimate && !old && !disconnected && !stoppingNow && estimate > now
        ? Math.ceil((estimate - now) / 1000)
        : null,
    stopping: stoppingNow,
    cancel:
      stoppingNow || stage === 'finalizing' || stage === 'completed' || !id
        ? null
        : () => void cancel()
  };
}
