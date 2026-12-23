import { useEffect, useRef, useState } from 'react';
import { Check, CircleAlert, Copy } from 'lucide-react';
import type { TeamTaskCatalog, TeamTaskWork } from '@video-compressor/shared';
import { IconButton, Spinner } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { TaskNoteText } from './TaskNoteEditor';
import { onTasksWritten } from './taskChangeEvents';
import { copyText, launchUrl } from './taskLaunchLinks';

/**
 * What the task has produced (089): the catalogs made by «Quick launch» on its files, each with
 * its state and — once ready — its address to copy, and the launches started the same way.
 *
 * The brief says «launch through catalogs»; the address of the catalog that came out used to
 * travel back to the author through a messenger. It is now where the order was given.
 */

export type TaskWorkClient = {
  listTaskWork: (teamId: string, taskId: string, signal?: AbortSignal) => Promise<TeamTaskWork>;
};

const WORKING_PAUSE_MS = 4_000;
const working = (row: TeamTaskCatalog) => row.state === 'pending' || row.state === 'running';

export function TaskWork({
  teamId,
  taskId,
  client
}: {
  teamId: string;
  taskId: string;
  client: TaskWorkClient;
}) {
  const { t } = useI18n();
  const [work, setWork] = useState<TeamTaskWork | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const clientRef = useRef(client);
  clientRef.current = client;

  useEffect(() => {
    setWork(null);
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();
    const read = async () => {
      if (timer) clearTimeout(timer);
      timer = null;
      try {
        const next = await clientRef.current.listTaskWork(teamId, taskId, controller.signal);
        if (!active) return;
        setWork(next);
        // Asked again only while something is still being made, and only while looked at.
        if (next.catalogs.some(working) && document.visibilityState === 'visible') {
          timer = setTimeout(() => void read(), WORKING_PAUSE_MS);
        }
      } catch {
        // A server without the list, or a failed read: the task is whole without it.
      }
    };
    void read();
    const visible = () => {
      if (document.visibilityState === 'visible') void read();
    };
    document.addEventListener('visibilitychange', visible);
    // A quick launch sent over the open task is linked to it a moment later.
    const offWritten = onTasksWritten(visible);
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      controller.abort();
      document.removeEventListener('visibilitychange', visible);
      offWritten();
    };
  }, [teamId, taskId]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1_600);
    return () => clearTimeout(timer);
  }, [copied]);

  if (!work || (work.catalogs.length === 0 && work.launches.length === 0)) return null;

  return (
    <section className="flex min-w-0 flex-col gap-2" aria-labelledby="team-task-work-title">
      <h3 id="team-task-work-title">{t('teamTaskWork')}</h3>
      {work.catalogs.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {work.catalogs.map((row, index) => {
            const key = `${row.attemptId}:${row.ordinal}`;
            // Who started the batch, said once — on its first catalog.
            const starter =
              work.catalogs[index - 1]?.attemptId === row.attemptId ? null : row.startedByLabel;
            const name = row.name ?? t('teamTaskWorkCatalog', { n: row.ordinal });
            return (
              <li key={key} className="flex min-w-0 items-center gap-2" data-state={row.state}>
                <span className="flex shrink-0 items-center">
                  {working(row) ? (
                    <Spinner label={t('quickCatalogPending')} />
                  ) : row.state === 'ready' ? (
                    <Check
                      className="text-success-text"
                      size={ICON_SIZE}
                      strokeWidth={ICON_STROKE}
                      aria-label={t('launchesDone')}
                    />
                  ) : (
                    <CircleAlert
                      className="text-error-text"
                      size={ICON_SIZE}
                      strokeWidth={ICON_STROKE}
                      aria-label={t('quickCatalogFailed')}
                    />
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate" title={name}>
                  {name}
                </span>
                {starter && (
                  <span className="shrink-0 truncate text-caption text-ink-muted">{starter}</span>
                )}
                {row.state === 'ready' && row.url && (
                  <IconButton
                    size="sm"
                    variant="ghost"
                    color="neutral"
                    label={t(copied === key ? 'launchesCopied' : 'quickCatalogCopyLink')}
                    onClick={() => {
                      void copyText(row.url!).then(done => {
                        if (done) setCopied(key);
                      });
                    }}
                  >
                    {copied === key ? (
                      <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    ) : (
                      <Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    )}
                  </IconButton>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {work.launches.length > 0 && (
        <TaskNoteText
          teamId={teamId}
          text={work.launches.map(id => launchUrl(teamId, id)).join(' ')}
        />
      )}
    </section>
  );
}
