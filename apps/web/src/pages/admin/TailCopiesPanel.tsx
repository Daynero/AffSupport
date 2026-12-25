import { useCallback, useEffect, useId, useState } from 'react';
import {
  TAIL_COPY_BASE_SHAPES,
  parseTailCopyShapeKey,
  tailCopyDemandQualifies,
  tailCopyShapeKey
} from '@video-compressor/shared';
import { Alert, Badge, Button, Card, Progress } from '../../components/ui/index';
import { sendEndVideoPoolSession, useEndVideoPoolSession } from '../../lib/end-video-pool-session';
import { getSupabaseClient } from '../../lib/supabase';
import { formatStorage } from '../../format';
import { useI18n } from '../../i18n';
import {
  tailCopiesAgent,
  tailPool,
  type TailCopiesView,
  type TailCopyRun
} from '../../api/tail-pool';

/**
 * Ready copies of the shared tail videos (19.12): how many of each shape exist, the shapes people
 * asked for, and the administrator's own agent making the missing ones. The agent works from the
 * session the page already handed it; the page only starts, stops and watches.
 */

const POLL_MS = 2000;

function useShapeLabel() {
  const { t } = useI18n();
  return (key: string) => {
    const shape = parseTailCopyShapeKey(key);
    if (!shape) return key;
    const rate =
      shape.fpsDen === 1 ? String(shape.fpsNum) : (shape.fpsNum / shape.fpsDen).toFixed(2);
    return `${shape.width}×${shape.height} · ${rate} fps · ${t('adminTailCopiesBits', {
      bits: shape.bitDepth
    })}`;
  };
}

export function TailCopiesPanel({ videoCount }: { videoCount: number | null }) {
  const { t, language } = useI18n();
  const headingId = useId();
  const label = useShapeLabel();
  const [view, setView] = useState<TailCopiesView | null>(null);
  const [run, setRun] = useState<TailCopyRun | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [agentError, setAgentError] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  // A run takes hours and a session token an hour: every token Supabase issues while this page
  // is open goes to the agent, as the compressor page does (19.12 beta: the run lost its session).
  useEndVideoPoolSession(true);

  const refresh = useCallback(async () => {
    try {
      setView(await tailPool.copies());
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, []);
  const poll = useCallback(async () => {
    try {
      setRun(await tailCopiesAgent.status());
      setAgentError(false);
    } catch {
      setAgentError(true);
    }
  }, []);
  useEffect(() => {
    void refresh();
    void poll();
  }, [refresh, poll]);

  const running = run?.running === true;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      void poll();
      void refresh();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [running, poll, refresh]);
  // The last poll of a run that just ended also brings the final list.
  useEffect(() => {
    if (run && !run.running) void refresh();
  }, [run, refresh]);

  const start = async () => {
    try {
      // The compressor page hands the agent this session; the admin page may be the first page
      // opened since the agent started, so it hands it over itself before the run needs it.
      const { data } = (await getSupabaseClient()?.auth.getSession()) ?? { data: null };
      const token = data?.session?.access_token;
      // The agent answers 204 with no body, which the client reads as a failure; the compressor
      // page ignores it the same way.
      if (token) await sendEndVideoPoolSession(token).catch(() => undefined);
      setRun(await tailCopiesAgent.prepare());
      setAgentError(false);
      setStartError(null);
    } catch (error) {
      // An agent that answers with a code is there; only one that does not answer is absent.
      if (error instanceof Error && error.message !== 'CONNECTION_FAILED')
        setStartError(error.message);
      else setAgentError(true);
    }
  };
  const stop = async () => {
    try {
      setRun(await tailCopiesAgent.stop());
    } catch {
      setAgentError(true);
    }
  };

  const recipe = run?.recipe ?? null;
  const ready = (view?.copies ?? []).filter(copy => copy.state === 'ready');
  const readyOf = (shapeKey: string) => ready.filter(copy => copy.shapeKey === shapeKey).length;
  const baseKeys =
    recipe === null
      ? []
      : TAIL_COPY_BASE_SHAPES.map(shape => tailCopyShapeKey({ ...shape, recipe }));
  const demandKeys = [
    ...new Set(
      ready
        .filter(copy => copy.kind === 'demand' && !baseKeys.includes(copy.shapeKey))
        .map(copy => copy.shapeKey)
    )
  ];
  const shapes = [...baseKeys, ...demandKeys];
  const videos = videoCount ?? 0;
  const needed = shapes.length * videos;
  const held = shapes.reduce((sum, key) => sum + Math.min(readyOf(key), videos), 0);
  const jobs = run?.jobs ?? [];
  const finished = jobs.filter(job => job.state === 'done' || job.state === 'failed').length;
  const failed = jobs.filter(job => job.state === 'failed').length;
  const current = jobs.find(job => job.state === 'encoding' || job.state === 'uploading');

  return (
    <Card className="admin-card" aria-labelledby={headingId}>
      <div className="admin-card-heading">
        <h3 id={headingId}>{t('adminTailCopiesTitle')}</h3>
        {view && recipe !== null && (
          <Badge color={held >= needed && needed > 0 ? 'success' : 'neutral'}>
            {`${held}/${needed}`}
          </Badge>
        )}
        {running ? (
          <Button color="neutral" variant="outline" onClick={() => void stop()}>
            {t('adminTailCopiesStop')}
          </Button>
        ) : (
          !agentError &&
          videos > 0 && (
            <Button color="primary" onClick={() => void start()}>
              {t('adminTailCopiesPrepare')}
            </Button>
          )
        )}
      </div>
      {agentError && (
        <Alert color="warning" live="status">
          {t('adminTailCopiesNoAgent')}
        </Alert>
      )}
      {loadError && (
        <Alert color="error" live="alert">
          {t('adminTailCopiesLoadError')}
        </Alert>
      )}
      {startError && !running && (
        <Alert color="error" live="alert">
          {startError}
        </Alert>
      )}
      {run?.error && !running && (
        <Alert color="error" live="alert">
          {run.error}
        </Alert>
      )}
      {running && jobs.length > 0 && (
        <div className="admin-tail-uploads" aria-live="polite">
          <div className="admin-tail-upload-row">
            <strong>{current ? label(current.shapeKey) : '…'}</strong>
            <span className="numeric">
              {t('adminTailCopiesProgress', {
                done: Math.min(finished + 1, jobs.length),
                total: jobs.length
              })}
            </span>
          </div>
          <Progress
            size="sm"
            value={(finished / jobs.length) * 100}
            label={t('adminTailCopiesTitle')}
          />
        </div>
      )}
      {failed > 0 && (
        <Alert color="warning" live="status">
          {t('adminTailCopiesFailed', { count: failed })}
          {' · '}
          {[...new Set(jobs.flatMap(job => (job.error ? [job.error] : [])))].join(', ')}
        </Alert>
      )}
      {view && shapes.length > 0 && (
        <ul className="admin-tail-uploads">
          {shapes.map(key => (
            <li key={key}>
              <div className="admin-tail-upload-row">
                <strong>{label(key)}</strong>
                {demandKeys.includes(key) && (
                  <Badge color="neutral">{t('adminTailCopiesDemandKind')}</Badge>
                )}
                <span className="numeric">{`${Math.min(readyOf(key), videos)}/${videos}`}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      {view && view.demand.length > 0 && (
        <>
          <div className="admin-card-heading">
            <h3>{t('adminTailCopiesDemand')}</h3>
            <span className="numeric">
              {t('adminTailCopiesStorage', {
                used: formatStorage(view.demandBytes, language),
                ceiling: formatStorage(view.ceilingBytes, language)
              })}
            </span>
          </div>
          <ul className="admin-tail-uploads">
            {view.demand.map(entry => (
              <li key={entry.shapeKey}>
                <div className="admin-tail-upload-row">
                  <strong>{label(entry.shapeKey)}</strong>
                  {tailCopyDemandQualifies(entry) && readyOf(entry.shapeKey) < videos && (
                    <Badge color="info">{t('adminTailCopiesQueued')}</Badge>
                  )}
                  <span className="numeric">
                    {t('adminTailCopiesAsked', { people: entry.people, reports: entry.reports })}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
