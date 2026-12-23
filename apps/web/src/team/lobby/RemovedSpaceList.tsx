import { useEffect, useRef, useState } from 'react';
import type { RemovedSpace } from '../../api/team';
import { Button } from '../../components/ui/index';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { crossfadePart } from '../../lib/auto-crossfade';
import { teamErrorMessageFor } from '../errors';
import { dayAndMonth } from './day-and-month';

export interface RemovedSpaceClient {
  listRemovedSpaces: (options?: { signal?: AbortSignal }) => Promise<RemovedSpace[]>;
  restoreSpace: (teamId: string) => Promise<true>;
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
  onRestored: () => void;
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
      await client.restoreSpace(space.id);
      push({ tone: 'success', text: t('removedSpaceRestoredToast', { name: space.name }) });
      // The row goes and a card comes: the page dissolves into that instead of jumping to it.
      crossfadePart(section.current?.closest<HTMLElement>('.page-container') ?? section.current, {
        brief: true
      });
      setRemoved(current => current.filter(item => item.id !== space.id));
      onRestored();
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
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
