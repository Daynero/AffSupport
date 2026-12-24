import { useEffect, useRef, useState } from 'react';
import { TeamApiError, type RemovedSpace } from '../../api/team';
import { Button } from '../../components/ui/index';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { crossfadePart } from '../../lib/auto-crossfade';
import { teamErrorMessageFor } from '../errors';
import { dayAndMonth } from './day-and-month';

export interface RemovedSpaceClient {
  listRemovedSpaces: (options?: { signal?: AbortSignal }) => Promise<RemovedSpace[]>;
  restoreSpace: (teamId: string) => Promise<{ open: boolean }>;
}

/**
 * The spaces deleted within the last seven days, under the ones that are open. Nothing is said when
 * there are none, nor when the question got no answer: the lobby is about the spaces there are.
 */
export function RemovedSpaceList({
  client,
  spaces,
  onRestored
}: {
  client: RemovedSpaceClient;
  /** The spaces the lobby shows: when they change, one may have been deleted or come back. */
  spaces: string;
  /** `open` is false for a space that came back with no plan to open it. */
  onRestored: (teamId: string, open: boolean) => void;
}) {
  const { t, language } = useI18n();
  const { push } = useToasts();
  const [removed, setRemoved] = useState<RemovedSpace[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    client.listRemovedSpaces({ signal: controller.signal }).then(
      list => {
        if (!controller.signal.aborted) setRemoved(list);
      },
      () => undefined
    );
    return () => controller.abort();
  }, [client, spaces]);

  const restore = async (space: RemovedSpace) => {
    setBusy(space.id);
    try {
      const { open } = await client.restoreSpace(space.id).catch(async (cause: unknown) => {
        // It may have come back though the answer got lost: then the list no longer has it, and
        // asking once more is safe and says whether it is open.
        const list = await client.listRemovedSpaces().catch(() => null);
        if (!list || list.some(item => item.id === space.id)) throw cause;
        return client.restoreSpace(space.id);
      });
      push({
        tone: open ? 'success' : 'info',
        text: t(open ? 'removedSpaceRestoredToast' : 'removedSpaceRestoredClosedToast', {
          name: space.name
        })
      });
      // The row goes and a card comes: the page dissolves into that instead of jumping to it.
      crossfadePart(section.current?.closest<HTMLElement>('.page-container') ?? section.current, {
        brief: true
      });
      setRemoved(current => current.filter(item => item.id !== space.id));
      onRestored(space.id, open);
    } catch (cause) {
      const full = cause instanceof TeamApiError && cause.code === 'SPACE_LIMIT_REACHED';
      push({
        tone: 'error',
        text: full ? t('removedSpaceLimit') : teamErrorMessageFor(cause, t)
      });
      // Gone from the list all the same: its week ended meanwhile, or it is back and only the
      // answers got lost. The list of spaces, read anew, tells which.
      const list = await client.listRemovedSpaces().catch(() => null);
      if (list) setRemoved(list);
      if (list && !list.some(item => item.id === space.id)) onRestored(space.id, true);
    } finally {
      setBusy(null);
    }
  };

  if (removed.length === 0) return null;
  return (
    <section ref={section} className="removed-spaces" aria-labelledby="team-lobby-removed">
      <h2 id="team-lobby-removed">{t('removedSpacesTitle')}</h2>
      <ul>
        {removed.map(space => (
          <li key={space.id}>
            <div className="removed-space-identity">
              <strong>{space.name}</strong>
              <span>
                {t('removedSpaceUntil', { date: dayAndMonth(space.purgeAfter, language) })}
              </span>
            </div>
            <Button
              size="sm"
              variant="secondary"
              loading={busy === space.id}
              disabled={busy !== null}
              onClick={() => void restore(space)}
            >
              {t('removedSpaceRestore')}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
