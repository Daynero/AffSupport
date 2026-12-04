import { useEffect, useRef, useState } from 'react';
import type { CatalogRegistryRow } from '../../api/team';
import { Alert, Button } from '../../components/ui/index';
import type { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { catalogErrorMessageFor } from '../catalogFixActions';
import { teamErrorCodeOf, teamErrorMessageFor } from '../errors';
import type { captureCatalogMutationOwner } from './captureCatalogMutationOwner';
import type { useCatalogCommands } from './useCatalogCommands';

/**
 * How long a request may be answered before the lines above the list speak of it (owner,
 * 2026-12-05): a yellow «checking the request» and a red «refreshing the status» flashed on
 * every run for half a second, moved the list and were gone before they could be read. The row
 * says the update has started; these lines are for a request that is really slow.
 */
const QUIET_MS = 5000;

/** True once `on` has held for `ms`; false again as soon as it stops. */
function useLasting(on: boolean, ms: number): boolean {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (!on) {
      setLasting(false);
      return;
    }
    const timer = window.setTimeout(() => setLasting(true), ms);
    return () => window.clearTimeout(timer);
  }, [on, ms]);
  return lasting;
}

/** The ids of commands still working after `ms`; earlier ones stay unsaid. */
function useSlowCommands(
  working: readonly { commandId: string; createdAt?: number }[],
  ms: number
): ReadonlySet<string> {
  const [, setTick] = useState(0);
  const firstSeen = useRef(new Map<string, number>());
  const now = Date.now();
  const ids = new Set(working.map(item => item.commandId));
  for (const id of [...firstSeen.current.keys()]) if (!ids.has(id)) firstSeen.current.delete(id);
  for (const item of working)
    if (!firstSeen.current.has(item.commandId))
      firstSeen.current.set(item.commandId, Math.min(now, item.createdAt ?? now));
  const waits = working
    .map(item => firstSeen.current.get(item.commandId)! + ms - now)
    .filter(wait => wait > 0);
  const next = waits.length ? Math.min(...waits) : null;
  useEffect(() => {
    if (next === null) return;
    const timer = window.setTimeout(() => setTick(value => value + 1), next + 20);
    return () => window.clearTimeout(timer);
  }, [next]);
  return new Set(
    working
      .filter(item => now - firstSeen.current.get(item.commandId)! >= ms)
      .map(item => item.commandId)
  );
}

/**
 * Lines above the manager's list about requests whose answer is not in yet, and about a list
 * that could not be read fresh (out of the dialog, 070 T056).
 */
export function CatalogCommandNotices({
  titleId,
  commands,
  rowsById,
  mayRun,
  owner,
  push,
  stale,
  lastLoadedAt,
  invalidRowCount,
  when,
  onReload
}: {
  titleId: string;
  commands: ReturnType<typeof useCatalogCommands>;
  rowsById: ReadonlyMap<string, CatalogRegistryRow>;
  mayRun: boolean;
  owner: ReturnType<typeof captureCatalogMutationOwner>;
  push: ReturnType<typeof useToasts>['push'];
  /** The last read failed while an older list is on screen. */
  stale: boolean;
  lastLoadedAt: string | null;
  invalidRowCount: number;
  when: (iso: string) => string;
  onReload: () => void;
}) {
  const { t } = useI18n();
  const slow = useSlowCommands(
    commands.states
      .filter(state => state.phase === 'working')
      .map(state => ({ commandId: state.intent.commandId, createdAt: state.intent.createdAt })),
    QUIET_MS
  );
  const slowRefresh = useLasting(commands.refreshing.length > 0, QUIET_MS);
  return (
    <>
      {Boolean(commands.error) && (
        <p className="team-inline-error" role="alert">
          {teamErrorMessageFor(commands.error, t)}
        </p>
      )}
      {commands.states
        .filter(state => state.phase === 'unknown' || slow.has(state.intent.commandId))
        .map(state => {
          const captionId = `${titleId}-command-${state.intent.commandId}`;
          const names = state.intent.catalogIds
            .slice(0, 3)
            .flatMap(id => {
              const row = rowsById.get(id);
              return row ? [row.name] : [];
            })
            .join(', ');
          const code = teamErrorCodeOf(state.error);
          const recover = async (kind: 'check' | 'cancel') => {
            const outcome = await (kind === 'check'
              ? commands.check(state.intent.commandId)
              : commands.cancel(state.intent.commandId));
            if (owner.current() && outcome?.kind === 'rejected')
              push({ tone: 'error', text: teamErrorMessageFor(outcome.error, t) });
          };
          return (
            // An Alert, not a bare flex row (production 2026-11-27): the sentence, the last problem
            // and two long-labelled buttons on one line ran into each other at laptop widths.
            <Alert
              key={state.intent.commandId}
              color="warning"
              live="status"
              className="catalog-command-notice"
              title={
                <span id={captionId}>
                  {t(
                    state.phase === 'working' ? 'catalogCommandChecking' : 'catalogCommandUnknown',
                    {
                      count: state.intent.catalogIds.length
                    }
                  )}
                  {names && (
                    <>
                      {' '}
                      {names}
                      {state.intent.catalogIds.length > 3
                        ? ` ${t('catalogCommandMore', { count: state.intent.catalogIds.length - 3 })}`
                        : ''}
                    </>
                  )}
                </span>
              }
              action={
                <span className="catalog-command-notice-actions">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-describedby={captionId}
                    disabled={state.phase === 'working'}
                    onClick={() => void recover('check')}
                  >
                    {t('catalogCommandCheck')}
                  </Button>
                  {mayRun && (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-describedby={captionId}
                      disabled={state.phase === 'working'}
                      onClick={() => void recover('cancel')}
                    >
                      {t('catalogCommandCancel')}
                    </Button>
                  )}
                </span>
              }
            >
              {state.phase === 'unknown' && code && code !== 'PROCESS_RESULT_UNCERTAIN'
                ? t('catalogCommandLastProblem', {
                    message: catalogErrorMessageFor(state.error, t)
                  })
                : undefined}
            </Alert>
          );
        })}
      {commands.refreshing.length > 0 && slowRefresh && (
        <div className="team-inline-error" role="status">
          <p>{t('catalogCommandRefresh')}</p>
          <Button size="sm" variant="ghost" onClick={() => void commands.refresh()}>
            {t('catalogCommandCheck')}
          </Button>
        </div>
      )}
      {stale && (
        <div className="team-inline-error" role="alert">
          {t('catalogUpdaterStale', {
            date: lastLoadedAt ? when(lastLoadedAt) : t('catalogUpdaterUnknownTime')
          })}{' '}
          <Button type="button" size="sm" variant="ghost" onClick={onReload}>
            {t('catalogUpdaterRetry')}
          </Button>
        </div>
      )}
      {invalidRowCount > 0 && (
        <div className="team-inline-error" role="alert">
          {t('catalogUpdaterPartialRead', { count: invalidRowCount })}
          <Button type="button" size="sm" variant="ghost" onClick={onReload}>
            {t('catalogUpdaterRetry')}
          </Button>
        </div>
      )}
    </>
  );
}
