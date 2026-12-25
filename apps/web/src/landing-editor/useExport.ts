import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  LandingEditState,
  LandingExportRequest,
  LandingExportView
} from '@video-compressor/shared';
import { cancelExport, errorCode, readExport, startExport } from './api';
import { editorAttempt, type EditorAttempt } from './diagnostics';

const ASK_MS = 500;
/** So many unanswered questions in a row, and the export is said to be lost. */
const MISSES = 6;

/** The export of an opened landing; it goes on when its dialog is closed (097). */
export function useExport({
  project,
  flow,
  flush,
  settleSizes,
  current,
  onFailure,
  onGuessed
}: {
  project: string;
  flow: string;
  flush: () => Promise<boolean>;
  /** Waits for the sizes being measured; how many pictures could not be, null once the editor is left. */
  settleSizes: () => Promise<number | null>;
  current: () => LandingEditState;
  onFailure: (error: unknown) => void;
  /** So many pictures went out with a size known on one screen only. */
  onGuessed: (count: number) => void;
}) {
  const [view, setView] = useState<LandingExportView | null>(null);
  const [starting, setStarting] = useState(false);
  /** Stops an export that still waits for the sizes. */
  const [halt, setHalt] = useState<(() => void) | null>(null);
  /** What the last export was made of; an edit after it makes another one worth it. */
  const [made, setMade] = useState<LandingEditState | null>(null);
  const attempt = useRef<EditorAttempt | null>(null);
  const failed = useRef(onFailure);
  failed.current = onFailure;
  const guessed = useRef(onGuessed);
  guessed.current = onGuessed;

  const take = useCallback((next: LandingExportView) => {
    setView(next);
    if (next.running || !attempt.current) return;
    const broken = next.items.find(item => item.status === 'failed');
    const files = next.items.filter(item => item.status === 'done').length;
    if (broken) attempt.current.failed(broken.error ?? 'LANDING_EXPORT_FAILED');
    else if (next.items.some(item => item.status === 'canceled')) attempt.current.canceled();
    else attempt.current.done(files);
    attempt.current = null;
  }, []);

  // A page opened again finds the export it left behind.
  useEffect(() => {
    let live = true;
    readExport(project).then(
      found => live && found.running && setView(before => before ?? found),
      () => {}
    );
    return () => {
      live = false;
    };
  }, [project]);

  const running = view?.running ?? false;
  useEffect(() => {
    if (!running) return;
    let live = true;
    let timer = 0;
    let misses = 0;
    const ask = async () => {
      try {
        const next = await readExport(project);
        if (!live) return;
        misses = 0;
        take(next);
      } catch (error) {
        misses += 1;
        if (!live) return;
        if (misses >= MISSES) {
          attempt.current?.failed(error);
          attempt.current = null;
          setView(null);
          failed.current(error);
          return;
        }
      }
      timer = window.setTimeout(() => void ask(), ASK_MS);
    };
    timer = window.setTimeout(() => void ask(), ASK_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [project, running, take]);

  const start = useCallback(
    async (request: LandingExportRequest) => {
      setStarting(true);
      const mine = editorAttempt('export', flow);
      try {
        // What is on the disk is what is exported.
        if (!(await flush())) throw new Error('LANDING_STATE_INVALID');
        // A size known on one screen only is no size for the others.
        const unmeasured = await Promise.race([
          settleSizes(),
          new Promise<null>(resolve => setHalt(() => () => resolve(null)))
        ]);
        setHalt(null);
        if (unmeasured === null) return mine.canceled();
        if (!(await flush())) throw new Error('LANDING_STATE_INVALID');
        const state = current();
        const next = await startExport(project, request);
        setMade(state);
        attempt.current = mine;
        take(next);
        if (unmeasured) guessed.current(unmeasured);
      } catch (error) {
        mine.failed(error);
        failed.current(error);
      } finally {
        setHalt(null);
        setStarting(false);
      }
    },
    [current, flow, flush, project, settleSizes, take]
  );

  const cancel = useCallback(async () => {
    if (halt) return halt();
    try {
      take(await cancelExport(project));
    } catch (error) {
      if (errorCode(error) !== 'LANDING_NOT_FOUND') failed.current(error);
    }
  }, [halt, project, take]);

  const items = view?.items ?? [];
  const progress =
    running && items.length
      ? Math.round(
          items.reduce(
            (sum, { status, progress: done }) =>
              sum + (status === 'waiting' ? 0 : status === 'running' ? done : 100),
            0
          ) / items.length
        )
      : null;
  return {
    view,
    made,
    starting,
    /** Waiting for the sizes; it can still be stopped. */
    measuring: halt !== null,
    running,
    progress,
    start,
    cancel,
    clear: () => setView(null)
  };
}
export type ExportHandle = ReturnType<typeof useExport>;
