import { useRef, useState } from 'react';
import { useToasts } from '../components/toast';
import { useI18n } from '../i18n';
import type { TranslationKey } from '../i18n';
import { mapLimited } from '../lib/map-limited';
import { studioAttempt } from './diagnostics';
import { ProjectUnreachable, type StudioProjectSummary } from './project/types';

/** Projects handled at once: each is a read and a write of its own. */
const LANES = 4;

/** The project was removed elsewhere since the list was read. */
export class ProjectGone extends Error {}

/** What is done to one project. Either rejects when it did not happen. */
export interface ProjectActs {
  /** Resolves with the id of the copy. */
  copy: (project: StudioProjectSummary) => Promise<string>;
  remove: (project: StudioProjectSummary) => Promise<void>;
}

export interface BatchRun {
  kind: 'copy' | 'remove';
  done: number;
  total: number;
}

const reasonOf = (cause: unknown): TranslationKey =>
  cause instanceof ProjectGone
    ? 'studioReasonGone'
    : cause instanceof ProjectUnreachable
      ? 'studioReasonServer'
      : 'studioReasonStorage';

/**
 * The same act over several projects, a few at a time, one such run at once. What did not succeed
 * is told in one message, with how many and why; the caller keeps those selected.
 */
export function useProjectBatch(acts: ProjectActs) {
  const { t } = useI18n();
  const { push } = useToasts();
  const [run, setRun] = useState<BatchRun | null>(null);
  const going = useRef(false);

  /** Null when another run is still going. */
  const start = async (kind: BatchRun['kind'], projects: readonly StudioProjectSummary[]) => {
    if (going.current || !projects.length) return null;
    going.current = true;
    const total = projects.length;
    const log = studioAttempt('project', 'home');
    const failed: string[] = [];
    const copies: string[] = [];
    const reasons = new Set<TranslationKey>();
    let done = 0;
    setRun({ kind, done, total });
    await mapLimited(projects, LANES, async project => {
      try {
        if (kind === 'copy') copies.push(await acts.copy(project));
        else await acts.remove(project);
      } catch (cause) {
        failed.push(project.id);
        reasons.add(reasonOf(cause));
      }
      done += 1;
      setRun({ kind, done, total });
    });
    going.current = false;
    setRun(null);
    log(kind === 'copy' ? 'duplicated' : 'deleted', failed.length ? 'failed' : 'success');
    if (failed.length)
      push({
        tone: 'error',
        text: t(kind === 'copy' ? 'studioNotCopied' : 'studioNotRemoved', {
          count: failed.length,
          total,
          reason: [...reasons].map(reason => t(reason)).join(', ')
        })
      });
    return { failed, copies };
  };

  return { run, start };
}
