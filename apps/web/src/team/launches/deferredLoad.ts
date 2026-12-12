import { useEffect, useRef, useState } from 'react';
import { analytics } from '../../analytics/service';
import { trackToolError } from '../../analytics/errors';

// Analytics is best effort: enqueue/identity failures cannot interrupt loading,
// retry or modal cleanup. Keep the same protection for the error tracker adapter.
const trackLoadSignal: typeof analytics.track = (name, properties) => {
  try {
    analytics.track(name, properties);
  } catch {
    // Missing diagnostics remains unknown; never fail the user's launch session.
  }
};

/**
 * A lazily imported module, fetched once and kept for later opens. A failed request is
 * forgotten, so the next one retries instead of caching a rejected import.
 */
export function cachedImport<M>(importer: () => Promise<M>) {
  let loaded: M | null = null;
  let loading: Promise<M> | null = null;
  return {
    loaded: () => loaded,
    load: (): Promise<M> => {
      if (loaded) return Promise.resolve(loaded);
      loading ??= importer().then(
        module => (loaded = module),
        error => {
          loading = null;
          throw error;
        }
      );
      return loading;
    }
  };
}

/**
 * Loads a component and reports the attempt: started, completed once the loaded subtree has
 * reached React's DOM commit (resolving an import alone never proves it was presented), failed
 * or cancelled. Only the stable `code` crosses the analytics boundary: import exceptions may
 * contain a URL, token or provider text.
 */
export function useTrackedComponent<C>(
  load: () => Promise<C>,
  initial: () => C | null,
  flowStep: string,
  code: string
) {
  const [Component, setComponent] = useState<C | null>(initial);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [flowId] = useState(() => crypto.randomUUID());
  const [readyAttempt, setReadyAttempt] = useState<string | null>(null);
  const pending = useRef<{ id: string; started: number; finished: boolean } | null>(null);
  useEffect(() => {
    let active = true;
    const request = { id: crypto.randomUUID(), started: Date.now(), finished: false };
    pending.current = request;
    const properties = { flow_id: flowId, attempt_id: request.id, flow_step: flowStep };
    const elapsed = () => ({ duration_ms: Math.max(0, Date.now() - request.started) });
    trackLoadSignal('operation_started', properties);
    setFailed(false);
    void load().then(
      component => {
        if (active) {
          setComponent(() => component);
          setReadyAttempt(request.id);
        }
      },
      () => {
        if (!active) return;
        request.finished = true;
        setFailed(true);
        trackLoadSignal('operation_failed', {
          ...properties,
          outcome: 'failure',
          error_code: code,
          ...elapsed()
        });
        trackToolError(
          {
            tool: 'team',
            stage: 'library',
            code,
            flowId,
            attemptId: request.id,
            retryable: true
          },
          {
            track: (name, extra) => trackLoadSignal(name, { ...extra, flow_step: flowStep })
          }
        );
      }
    );
    return () => {
      active = false;
      if (!request.finished) {
        request.finished = true;
        trackLoadSignal('operation_cancelled', {
          ...properties,
          outcome: 'cancelled',
          ...elapsed()
        });
      }
    };
  }, [load, attempt, flowId, flowStep, code]);
  useEffect(() => {
    const request = pending.current;
    if (!Component || !readyAttempt || request?.id !== readyAttempt || request.finished) return;
    request.finished = true;
    trackLoadSignal('operation_completed', {
      flow_id: flowId,
      attempt_id: request.id,
      flow_step: flowStep,
      outcome: 'success',
      success: true,
      duration_ms: Math.max(0, Date.now() - request.started)
    });
  }, [Component, readyAttempt, flowId, flowStep]);
  return { Component, failed, retry: () => setAttempt(current => current + 1) };
}
