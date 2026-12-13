import type { studioAttempt } from './diagnostics';
import { useState, useEffect, useRef } from 'react';
import { useTeamOperation } from '../team/processing/useTeamOperation';
import { request, requestBody } from '../api/client';
import { Button } from '../components/ui/index';
import { useI18n } from '../i18n';

export interface MovieJob {
  id: string;
  target: 'space' | 'local';
  index: number;
  started: number;
  folderId: string | null;
}
export type MovieOutcome =
  | { state: 'done'; name: string; materialId?: string }
  | { state: 'failed'; code?: string }
  | { state: 'canceled' };
type Progress = { state: 'running'; stage: string; progress: number | null };

export function MovieProgress({
  onLabel,
  trace,
  job,
  teamId,
  finish
}: {
  onLabel: (text: string) => void;
  trace?: ReturnType<typeof studioAttempt> | null;
  job: MovieJob;
  teamId: string;
  finish: (result: MovieOutcome) => void;
}) {
  const { t } = useI18n();
  const local = job.target === 'local';
  const cloud = useTeamOperation({
    teamId,
    operationId: local ? null : job.id,
    workspaceObservation: true
  });
  const [progress, setProgress] = useState<Progress | null>(null);
  const [lost, setLost] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [now, setNow] = useState(Date.now);
  const done = useRef(finish);
  useEffect(() => {
    done.current = finish;
  });
  const url = '/api/inserts/local/' + job.id;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        if (local) {
          const value = await request<Progress | MovieOutcome>(url);
          if (closed) return;
          if (value.state !== 'running') {
            done.current(value);
            return;
          }
          setProgress(value);
          setLost(false);
        } else await cloud.refetch();
      } catch (error) {
        if (!closed && local && (error as { status?: number })?.status === 404) {
          done.current({ state: 'failed', code: 'unknown' });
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
  }, [local, url, cloud.refetch]);
  const op = cloud.operation;
  useEffect(() => {
    if (!op) return;
    if (op.state === 'succeeded' && op.resultMaterialId)
      done.current({ state: 'done', name: '', materialId: op.resultMaterialId });
    else if (op.state === 'failed' || op.state === 'canceled') done.current({ state: op.state });
  }, [op]);
  useEffect(() => {
    if (
      !local &&
      (cloud.localState === 'failed' || cloud.localState === 'canceled') &&
      op?.state !== 'succeeded'
    ) {
      done.current({ state: cloud.localState });
    }
  }, [local, cloud.localState, op?.state]);
  const current = local ? progress : (cloud.localProgress ?? op);
  const stage = current?.stage;
  useEffect(() => {
    if (
      stage === 'picker' ||
      stage === 'processing' ||
      stage === 'uploading' ||
      stage === 'downloading' ||
      stage === 'finalizing'
    )
      trace?.(stage, undefined, job.id);
  }, [stage, job.id, trace]);
  const amount = current?.progress;
  // The space bridge maps processing to 20..70. The first 30% of the delegate reads clips.
  const raw = amount == null ? null : local ? amount : (amount - 20) * 2;
  const rendering = stage === 'processing' && raw !== null && raw >= 30;
  const percent = rendering && raw !== null ? Math.min(100, Math.round((raw - 30) / 0.7)) : null;
  const [estimate, setEstimate] = useState<number | null>(null);
  const sample = useRef<{ time: number; value: number; count: number; last: number } | null>(null);
  useEffect(() => {
    if (percent === null) {
      sample.current = null;
      setEstimate(null);
      return;
    }
    const time = Date.now();
    const first = sample.current;
    if (!first || percent < first.value) {
      sample.current = { time, value: percent, count: 1, last: time };
      return;
    }
    first.last = time;
    first.count++;
    if (first.count >= 3 && time - first.time >= 5000 && percent > first.value)
      setEstimate(time + ((100 - percent) * (time - first.time)) / (percent - first.value));
  }, [percent]);
  const stale = sample.current && now - sample.current.last > 12000;
  const disconnected = lost || (!local && cloud.streamDisconnected);
  const label = stopping
    ? 'studioStopping'
    : disconnected
      ? 'studioReconnect'
      : stage === 'picker'
        ? 'studioChoose'
        : stage === 'downloading'
          ? 'studioDownload'
          : stage === 'uploading'
            ? 'studioUpload'
            : stage === 'finalizing' || stage === 'completed'
              ? 'studioVerify'
              : rendering
                ? 'studioRender'
                : stage === 'processing'
                  ? 'studioRead'
                  : 'studioPrepare';
  const display = t(label) + (percent !== null && !disconnected ? ' · ' + percent + '%' : '');
  useEffect(() => onLabel(display), [display, onLabel]);
  const cancel = async () => {
    setStopping(true);
    try {
      if (local) await requestBody(url + '/cancel', {});
      else await cloud.cancel();
    } catch {
      setLost(true);
      setStopping(false);
    }
  };
  return (
    <div className="inserts-pick">
      <strong>
        {t('insertsVariationTab', { number: job.index + 1 })} ·{' '}
        {t(local ? 'studioLocal' : 'studioSpace')}
      </strong>
      <span role="status">
        {t(label)}
        {percent !== null && !disconnected ? ' · ' + percent + '%' : ''}
      </span>
      <span className="inserts-muted">
        {Math.max(0, Math.floor((now - job.started) / 1000))} {t('secondsUnit')}
        {estimate && !stale && !disconnected && !stopping && estimate > now
          ? ' · ' + t('studioLeft', { count: Math.ceil((estimate - now) / 1000) })
          : null}
      </span>
      {!local && (cloud.error || stale) && (
        <Button variant="ghost" onClick={() => void cloud.refetch()}>
          {t('studioCheck')}
        </Button>
      )}
      {!stopping && stage !== 'finalizing' && stage !== 'completed' && (
        <Button variant="ghost" onClick={() => void cancel()}>
          {t('cancel')}
        </Button>
      )}
    </div>
  );
}
