import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent
} from 'react';
import { parseTeamFileOperationResult, type TeamErrorCode } from '@video-compressor/shared';
import type { TeamTrashedMaterial } from '../../api/team';
import { teamApi, TeamApiError } from '../../api/team';
import { isR2Space, spaceStorageApi, type SpaceTrashCatalog } from '../../api/space-storage';
import { useOptionalTeam } from '../TeamContext';
import { privateClientId, usePrivateCacheEpoch } from '../private-cache-scope';
import { captureCatalogMutationOwner } from '../catalog-updater/captureCatalogMutationOwner';
import { withReadDeadline } from '../readCoordinator';
import { WorkspaceMutationJournal } from '../workspace/mutationJournal';
import { withCatalogCommandDeadline as withMutationDeadline } from '../catalog-updater/catalogCommandCoordinator';

import { LabeledSkeleton } from '../../components/LabeledSkeleton';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { teamErrorCodeOf, teamErrorMessageFor } from '../errors';
import { catalogNames, emptiedTrashToast, emptyTrashFully } from '../deletionEffect';
import { useErasedAlong } from '../useErasedAlong';
import { useTrashCatalogs } from '../useTrashCatalogs';
import {
  beginWorkspaceOperation,
  type WorkspaceOperationFlow
} from '../workspace/operationAnalytics';
import { formatMoment } from '../../format';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { RotateCcw, Trash2 } from 'lucide-react';
import '../../styles/trash.lazy.css';
import { useKnowledgeAnchor } from '../../knowledge/useKnowledgePlace';
import { KindIcon } from '../explorer/KindIcon';
import { suppressShiftTextSelection } from '../explorer/useSelectionGestures';
import { useExplorerOptional } from '../explorer/ExplorerProvider';
import { trashLeft, trashRange, useTrashRowFacts } from '../explorer/trashRows';
import type { ThumbnailSessionClient } from '../explorer/useThumbnailSession';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  ContextMenu,
  EmptyState,
  ErrorState,
  FadeImage,
  SelectionBar,
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow
} from '../../components/ui/index';

export interface TrashViewClient {
  listTrashedMaterials: (input: {
    teamId: string;
    limit?: number;
    before?: string | null;
    beforeId?: string | null;
    signal?: AbortSignal;
  }) => Promise<TeamTrashedMaterial[]>;
  restoreMaterial: (input: {
    teamId: string;
    materialId: string;
    idempotencyKey: string;
    expectedActorId?: string;
  }) => Promise<unknown>;
  /**
   * 057: an R2 space's own trash is emptied for good at once (FR-048) — all of it, or the
   * items named (owner, 2026-12-04: one file, not only the whole bin).
   */
  emptyTrash?: (
    teamId: string,
    materialIds?: readonly string[],
    withCatalogs?: readonly string[]
  ) => Promise<unknown>;
  /** Rows whose catalog's schedule is on hold while they are here; it resumes when they return. */
  listCatalogScheduleHolds?: (input: { teamId: string; signal?: AbortSignal }) => Promise<string[]>;
  /** The catalogs rows hold without showing them; without it a row says nothing of them. */
  trashCatalogs?: (teamId: string, materialIds: readonly string[]) => Promise<SpaceTrashCatalog[]>;
}

const defaultClient: TrashViewClient = {
  listTrashedMaterials: input => teamApi.listTrashedMaterials(input),
  restoreMaterial: input => teamApi.restoreMaterial(input),
  emptyTrash: (teamId, materialIds, withCatalogs) =>
    spaceStorageApi.emptyTrash(teamId, materialIds, withCatalogs),
  listCatalogScheduleHolds: input => teamApi.listCatalogScheduleHolds(input),
  trashCatalogs: (teamId, materialIds) => spaceStorageApi.trashCatalogs(teamId, materialIds)
};
const PAGE_SIZE = 50;

/**
 * What has been trashed, and the way back.
 *
 * Undo covers the seconds after a mistake; this covers the hours after it,
 * which is when most people notice (finding R2). Paged by the timestamp and identity of the
 * last row rather than by offset, so restoring something mid-scroll cannot
 * shift the window and hide a neighbour.
 */
export function TrashView(props: Parameters<typeof TrashViewScope>[0]) {
  const epoch = usePrivateCacheEpoch();
  return (
    <TrashViewScope
      key={`${props.teamId}:${privateClientId(props.client ?? defaultClient)}:${epoch}`}
      {...props}
    />
  );
}

/** What one restore came to; the toast and the analytics are told after the whole run. */
interface RestoreOutcome {
  item: TeamTrashedMaterial;
  key: string;
  flow?: WorkspaceOperationFlow;
  outcome: 'success' | 'failure' | 'unknown';
  code?: TeamErrorCode | 'UNKNOWN';
  cause?: unknown;
}

function TrashViewScope({
  teamId,
  client = defaultClient,
  pictures
}: {
  teamId: string;
  client?: TrashViewClient;
  /** Where the rows' tiles come from (a space on Soty storage); without it a row shows its icon. */
  pictures?: ThumbnailSessionClient;
}) {
  const mounted = useRef(true);
  const requestControllers = useRef(new Set<AbortController>());
  const owner = useMemo(() => captureCatalogMutationOwner(() => mounted.current), []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const controller of requestControllers.current) controller.abort();
      requestControllers.current.clear();
    };
  }, []);
  const { t, language } = useI18n();
  const { push, toasts } = useToasts();
  const [items, setItems] = useState<TeamTrashedMaterial[] | null>(null);
  const [failed, setFailed] = useState(false);
  // The hours left go on counting while the trash stays open.
  const [, setMinute] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setMinute(minute => minute + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  const [loadingMore, setLoadingMore] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  const [restoringIds, setRestoringIds] = useState<ReadonlySet<string>>(() => new Set());
  // 057: an R2 space keeps its own trash (FR-048); Drive's retention is Drive's.
  const r2 = isR2Space(teamId);
  // The server asks for the same right to bring a file back as to throw it away. Without it the
  // rows are only read: nothing to choose them for, no menu.
  const canDelete = useOptionalTeam()?.can('delete') !== false;
  const canPurge = r2 && canDelete && Boolean(client.emptyTrash);
  const [emptying, setEmptying] = useState(false);
  /** What is asked about before it goes for good: one row, or the chosen ones. */
  const [purging, setPurging] = useState<TeamTrashedMaterial[] | null>(null);
  // Erasing a video also erases its catalogs lying in the trash: the question names them.
  const [confirmingEmpty, setConfirmingEmpty] = useState(false);
  const purgingIds = confirmingEmpty ? null : (purging?.map(item => item.id) ?? []);
  const { withCatalogs: erasedIds, ...erasedAlong } = useErasedAlong(teamId, purgingIds);
  /** Chosen rows (090, FR-040), the anchor a Shift press counts from, and the open row menu. */
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  const shiftHeld = useRef(false);
  const [menu, setMenu] = useState<{
    at: { x: number; y: number };
    targets: TeamTrashedMaterial[];
  } | null>(null);
  const restoreFlows = useRef(new Map<string, WorkspaceOperationFlow>());
  const restoreFeedback = useRef(new Map<number, RestoreOutcome[]>());
  useEffect(() => {
    if (!owner.current()) return;
    for (const toast of toasts) {
      const outcomes = restoreFeedback.current.get(toast.id);
      if (!outcomes) continue;
      for (const done of outcomes) {
        done.flow?.visibleResult(done.outcome, done.code);
        if (done.outcome !== 'unknown') restoreFlows.current.delete(done.key);
      }
      restoreFeedback.current.delete(toast.id);
    }
  }, [toasts, owner]);
  useEffect(
    () => () => {
      restoreFlows.current.clear();
      restoreFeedback.current.clear();
    },
    []
  );
  const restoring = useRef(false);
  const readId = useRef(0);
  const morePending = useRef(false);
  const factsOf = useTrashRowFacts(teamId, items, pictures);
  /* A tile that did not come is the kind's icon, not an empty square. */
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const tree = useExplorerOptional();
  /*
   * Where it was: the folder's name from the tree already on screen. The space's own root folder
   * is not in that tree, and a file at the top of a space on Soty storage names it as its parent
   * (it carries the space's name) — that is "All files", the name the tree gives the top. Without
   * the file's own record (Drive) the server's hint stands, and no hint means the top.
   */
  const originOf = (item: TeamTrashedMaterial, parentId: string | null | undefined) => {
    if (parentId === undefined) return item.parentPathHint ?? t('teamExplorerRootLabel');
    if (parentId === null) return t('teamExplorerRootLabel');
    if (!tree?.nodes) return '';
    return tree.nodeOf(parentId)?.name ?? t('teamExplorerRootLabel');
  };
  const chosenItems = useMemo(
    () => (canDelete ? (items ?? []).filter(item => chosen.has(item.id)) : []),
    [canDelete, items, chosen]
  );

  const load = useCallback(
    async (before: string | null, beforeId: string | null = null) => {
      if (!owner.current()) return;
      const read = ++readId.current;
      const controller = new AbortController();
      requestControllers.current.add(controller);
      try {
        const page = await withReadDeadline(
          signal =>
            client.listTrashedMaterials({ teamId, limit: PAGE_SIZE, before, beforeId, signal }),
          controller.signal
        );
        if (!owner.current() || read !== readId.current) return;
        setFailed(false);
        setExhausted(page.length < PAGE_SIZE);
        setItems(current => (before === null ? page : [...(current ?? []), ...page]));
      } finally {
        requestControllers.current.delete(controller);
      }
    },
    [client, teamId, owner]
  );

  useEffect(() => {
    let active = true;
    setItems(null);
    setFailed(false);
    setExhausted(false);
    void load(null).catch(() => {
      if (active && owner.current()) setFailed(true);
    });
    return () => {
      active = false;
    };
  }, [load, owner]);

  // Which rows hold a catalog's schedule. A note on the row, never a reason for the list to fail.
  const [scheduleHolds, setScheduleHolds] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const read = client.listCatalogScheduleHolds;
    if (!read) return;
    const controller = new AbortController();
    void read({ teamId, signal: controller.signal })
      .then(ids => {
        if (!controller.signal.aborted && owner.current()) setScheduleHolds(new Set(ids));
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [client, teamId, owner]);

  const requestPage = (before: string | null, beforeId: string | null = null) => {
    if (!owner.current() || morePending.current) return;
    morePending.current = true;
    setLoadingMore(true);
    void load(before, beforeId)
      .catch(() => {
        if (owner.current()) setFailed(true);
      })
      .finally(() => {
        morePending.current = false;
        if (owner.current()) setLoadingMore(false);
      });
  };

  /** Gone from the list, and from the choice. */
  const forget = (ids: ReadonlySet<string>) => {
    setItems(current => current?.filter(row => !ids.has(row.id)) ?? current);
    setChosen(current => new Set([...current].filter(id => !ids.has(id))));
  };

  const restoreOne = async (item: TeamTrashedMaterial): Promise<RestoreOutcome> => {
    let key = '';
    let flow: WorkspaceOperationFlow | undefined;
    const controller = new AbortController();
    requestControllers.current.add(controller);
    let knownFailure = false;
    try {
      const journal = new WorkspaceMutationJournal(
        'restore',
        owner.options().expectedActorId,
        teamId,
        localStorage
      );
      key = journal.acquire([item.id]).id;
      flow = restoreFlows.current.get(key) ?? beginWorkspaceOperation('restore', key, 1);
      restoreFlows.current.set(key, flow);
      flow.stage('running');
      const reply = await withMutationDeadline(
        () =>
          client.restoreMaterial({
            teamId,
            materialId: item.id,
            idempotencyKey: key,
            ...owner.options()
          }),
        controller.signal
      );
      const result = parseTeamFileOperationResult(reply);
      if (!result || (result.materialId !== null && result.materialId !== item.id))
        throw new TeamApiError('INVALID_RESPONSE', false);
      flow.receipt(result.operationId);
      if (result.state === 'failed' || result.state === 'canceled') {
        knownFailure = true;
        throw new TeamApiError(
          result.state === 'canceled' ? 'PROCESS_CANCELED' : 'PROCESS_FAILED',
          false
        );
      }
      if (result.state !== 'succeeded') throw new TeamApiError('PROCESS_RESULT_UNCERTAIN', true);
      flow.stage('confirmed');
      journal.confirmed(key);
      return { item, key, flow, outcome: 'success' };
    } catch (cause) {
      const code = teamErrorCodeOf(cause) ?? 'UNKNOWN';
      flow?.diagnostic('restore_request', cause);
      flow?.stage(knownFailure ? 'rejected' : 'unknown', code === 'UNKNOWN' ? undefined : code);
      return { item, key, flow, code, cause, outcome: knownFailure ? 'failure' : 'unknown' };
    } finally {
      requestControllers.current.delete(controller);
    }
  };

  /** One at a time, as a person would: each has its own receipt, and one refusal stops nothing. */
  const restore = async (targets: readonly TeamTrashedMaterial[]) => {
    if (!owner.current() || restoring.current || targets.length === 0) return;
    restoring.current = true;
    setRestoringIds(new Set(targets.map(item => item.id)));
    const outcomes: RestoreOutcome[] = [];
    try {
      for (const item of targets) {
        if (!owner.current()) return;
        outcomes.push(await restoreOne(item));
      }
    } finally {
      restoring.current = false;
      if (owner.current()) setRestoringIds(new Set());
    }
    if (!owner.current()) return;
    const done = outcomes.filter(one => one.outcome === 'success');
    forget(new Set(done.map(one => one.item.id)));
    const failedOnes = outcomes.length - done.length;
    // One sentence for the run: all of it, none of it, or how much of it.
    const toast =
      failedOnes === 0
        ? push({
            tone: 'success',
            text:
              done.length === 1
                ? t('teamToastRestored')
                : t('teamTrashRestoredMany', { count: done.length })
          })
        : done.length === 0
          ? push({ tone: 'error', text: teamErrorMessageFor(outcomes[0]?.cause, t) })
          : push({
              tone: 'error',
              text: t('teamTrashRestoredPartial', { done: done.length, failed: failedOnes })
            });
    restoreFeedback.current.set(toast, outcomes);
  };

  const alongOf = (catalogs: readonly SpaceTrashCatalog[]) =>
    t(catalogs.length === 1 ? 'teamTrashAlongOne' : 'teamTrashAlongMany', {
      names: catalogNames(t, catalogs)
    });

  const emptyTrash = async () => {
    if (!client.emptyTrash) return;
    setEmptying(true);
    try {
      const empty = client.emptyTrash;
      const emptied = await emptyTrashFully(() => empty(teamId));
      if (!owner.current()) return;
      push(emptiedTrashToast(t, emptied));
      setConfirmingEmpty(false);
      setChosen(new Set());
      // What a task or a catalog still uses stays in the trash: the list is read again.
      requestPage(null);
    } catch (cause) {
      if (owner.current()) push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    } finally {
      if (owner.current()) setEmptying(false);
    }
  };

  const purge = async (targets: readonly TeamTrashedMaterial[]) => {
    if (!client.emptyTrash) return;
    setEmptying(true);
    try {
      const empty = client.emptyTrash;
      const result = await emptyTrashFully(() =>
        empty(
          teamId,
          targets.map(item => item.id),
          erasedIds
        )
      );
      if (!owner.current()) return;
      setPurging(null);
      if (result.untoldCatalogs) {
        if ((result.deleted ?? 0) > 0) {
          setChosen(new Set());
          requestPage(null);
        }
        push({ tone: 'info', text: t('deleteEraseRefused') });
        return;
      }
      // A task or a catalog still holding it keeps it in the trash; saying "done" would lie.
      // What goes along with a video is counted too, so «stayed» is the server's own figure.
      const deleted = result.deleted ?? targets.length;
      const kept = result.held + result.remaining || Math.max(0, targets.length - deleted);
      if (kept > 0 || deleted === 0) {
        const done = targets.length - kept;
        // Which ones stayed is the server's to say: the list is read again.
        if (deleted > 0) {
          setChosen(new Set());
          requestPage(null);
        }
        push({
          tone: 'info',
          text:
            done > 0 && deleted > 0
              ? t('teamTrashDeletedPartial', { done, kept })
              : targets.length === 1
                ? t('teamTrashDeleteKept', { name: targets[0]!.name })
                : t('teamTrashDeleteKeptMany', { count: targets.length })
        });
        return;
      }
      forget(new Set(targets.map(item => item.id)));
      push({
        tone: 'success',
        text:
          targets.length === 1
            ? t('spaceStorageDeleted', { name: targets[0]!.name })
            : t('teamTrashDeletedMany', { count: targets.length })
      });
    } catch (cause) {
      if (owner.current()) push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    } finally {
      if (owner.current()) setEmptying(false);
    }
  };

  // The folder list's grammar: a press chooses the row, ⌘ adds or takes away one, Shift takes the
  // run from the anchor; the box chooses or takes away just that one, and Shift on it takes the run.
  const ids = useMemo(() => (items ?? []).map(item => item.id), [items]);
  const heldCatalogs = useTrashCatalogs(teamId, r2 ? ids : [], client.trashCatalogs);
  const press = (item: TeamTrashedMaterial, modifiers: { shift: boolean; add: boolean }) => {
    if (!canDelete) return;
    if (modifiers.shift) {
      const run = trashRange(ids, anchor.current, item.id);
      setChosen(current => new Set([...(modifiers.add ? current : []), ...run]));
      return;
    }
    anchor.current = item.id;
    setChosen(current => {
      const next = new Set(modifiers.add ? current : []);
      if (modifiers.add && current.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  };
  const clearChoice = () => {
    setChosen(new Set());
    anchor.current = null;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!canDelete) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest('input[type="text"], textarea, [role="menu"], [role="dialog"]')) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
      setChosen(new Set(ids));
    } else if (event.key === 'Escape' && chosen.size > 0) {
      clearChoice();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  /** The row's own menu, or the choice's when the row is one of several chosen (090). */
  const openMenu = (event: MouseEvent, item: TeamTrashedMaterial) => {
    if (!canDelete) return;
    event.preventDefault();
    const inChoice = chosen.has(item.id) && chosen.size > 1;
    if (!inChoice) {
      anchor.current = item.id;
      setChosen(new Set([item.id]));
    }
    setMenu({
      at: { x: event.clientX, y: event.clientY },
      targets: inChoice ? chosenItems : [item]
    });
  };
  const menuCount = menu && menu.targets.length > 1 ? ` (${menu.targets.length})` : '';
  const menuTargets = menu?.targets ?? [];

  // The bar already says «Обрано: N», so its acts carry no number (the menu does, where it does not).
  const barLabels = { restore: t('teamFileRestore'), forever: t('spaceStorageDeleteForever') };
  // 094 — the trash's place in the knowledge guide: its pin stands by the heading.
  const knowledgeAnchor = useKnowledgeAnchor('explorer-trash');

  return (
    <section className="team-trash-view" aria-labelledby="team-trash-title">
      <div className="team-panel-heading" ref={knowledgeAnchor}>
        <h2 id="team-trash-title">{t('teamTrashTitle')}</h2>
      </div>
      {/* A Soty-storage space says the time in the «Left» column. A Google Drive space has no such
          column — Drive's own retention decides, and this view cannot change that. */}
      {!r2 && <p className="team-trash-note">{t('teamTrashKeepsDrive')}</p>}
      {r2 && items !== null && items.length > 0 && (
        <p className="team-trash-note">{t('teamTrashNoSpace')}</p>
      )}
      {chosenItems.length > 0 ? (
        <SelectionBar
          className="team-explorer-selection-bar team-trash-selection-bar"
          count={chosenItems.length}
          toolbarLabel={t('teamExplorerSelectionRegion')}
          label={t('teamExplorerSelectedCount', { count: chosenItems.length })}
          actions={
            <>
              <Button
                size="sm"
                variant="ghost"
                color="neutral"
                className="team-explorer-selection-act"
                aria-label={barLabels.restore}
                leading={
                  <RotateCcw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                }
                loading={restoringIds.size > 0}
                onClick={() => void restore(chosenItems)}
              >
                <span className="team-explorer-selection-act-label ui-selection-act-label">
                  {barLabels.restore}
                </span>
              </Button>
              {canPurge && (
                <Button
                  size="sm"
                  variant="ghost"
                  color="error"
                  className="team-explorer-selection-act"
                  aria-label={barLabels.forever}
                  leading={<Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                  disabled={emptying || restoringIds.size > 0}
                  onClick={() => setPurging(chosenItems)}
                >
                  <span className="team-explorer-selection-act-label ui-selection-act-label">
                    {barLabels.forever}
                  </span>
                </Button>
              )}
            </>
          }
          clearLabel={t('teamTrashClearSelection')}
          onClear={clearChoice}
        />
      ) : (
        canPurge &&
        items !== null &&
        items.length > 0 && (
          <div>
            <Button
              size="sm"
              variant="outline"
              color="error"
              onClick={() => setConfirmingEmpty(true)}
            >
              {t('spaceStorageEmptyTrash')}
            </Button>
          </div>
        )
      )}
      {confirmingEmpty && (
        <ConfirmDialog
          busy={emptying}
          onCancel={() => setConfirmingEmpty(false)}
          onConfirm={() => void emptyTrash()}
          title={t('spaceStorageEmptyTrashTitle')}
          body={t('teamTrashEmptyBodyR2')}
          {...erasedAlong}
          confirmLabel={t('spaceStorageEmptyTrash')}
          cancelLabel={t('cancel')}
        />
      )}

      {purging && (
        <ConfirmDialog
          busy={emptying}
          initialFocus="cancel"
          onCancel={() => setPurging(null)}
          onConfirm={() => void purge(purging)}
          title={
            purging.length === 1
              ? t('spaceStorageDeleteForeverTitle', { name: purging[0]!.name })
              : t('teamTrashDeleteForeverManyTitle', { count: purging.length })
          }
          body={t('deleteItemsBodyForever')}
          {...erasedAlong}
          confirmLabel={t('spaceStorageDeleteForever')}
          cancelLabel={t('cancel')}
        />
      )}

      {items === null && !failed && <LabeledSkeleton label="teamTrashLoading" rows={3} />}
      {failed && (
        <ErrorState
          message={t('teamTrashLoadFailed')}
          retryLabel={t('retry')}
          onRetry={() => requestPage(null)}
        />
      )}
      {/* An empty bin is the good state, and there is nothing to do about it. */}
      {items !== null && items.length === 0 && <EmptyState title={t('teamTrashEmpty')} />}

      {/* The same row the folder list and the search results use: a picture or the kind's icon,
          the name, where it came from, when it was thrown away and — in a space that keeps its
          own bin — how long it still has. The newest is first, as the server reads it. */}
      {items !== null && items.length > 0 && (
        <div className="team-trash-keys" role="presentation" tabIndex={0} onKeyDown={onKeyDown}>
          <Table
            size="sm"
            className="team-explorer-rows team-trash-list"
            label={t('teamTrashTitle')}
          >
            <TableHeader>
              <TableHeaderCell className="team-explorer-row-check" />
              <TableHeaderCell className="team-trash-row-glyph" />
              <TableHeaderCell className="team-explorer-row-name">
                {t('teamExplorerSortName')}
              </TableHeaderCell>
              <TableHeaderCell className="team-trash-row-origin">
                {t('teamTrashOrigin')}
              </TableHeaderCell>
              <TableHeaderCell className="team-trash-row-deleted">
                {t('teamTrashColumnDeleted')}
              </TableHeaderCell>
              <TableHeaderCell className="team-trash-row-left">
                {r2 ? t('teamTrashColumnLeft') : ''}
              </TableHeaderCell>
              <TableHeaderCell className="team-explorer-row-actions">
                <span className="visually-hidden">{t('teamAccountColumnActions')}</span>
              </TableHeaderCell>
            </TableHeader>
            {items.map(item => {
              const facts = factsOf(item);
              const isChosen = canDelete && chosen.has(item.id);
              const left = trashLeft(item, language);
              const busy = restoringIds.has(item.id);
              return (
                <TableRow
                  key={item.id}
                  className={`team-explorer-row is-${facts.kind}${isChosen ? ' is-checked' : ''}`}
                  data-material-id={item.id}
                  selected={isChosen}
                  interactive={canDelete}
                  onMouseDown={suppressShiftTextSelection}
                  onClick={event =>
                    press(item, {
                      shift: event.shiftKey,
                      add: event.metaKey || event.ctrlKey
                    })
                  }
                  onContextMenu={event => openMenu(event, item)}
                >
                  <TableCell
                    className="team-explorer-row-check"
                    onClickCapture={event => {
                      shiftHeld.current = event.shiftKey;
                    }}
                    onClick={event => event.stopPropagation()}
                  >
                    {canDelete && (
                      <Checkbox
                        size="sm"
                        className="team-explorer-result-check"
                        aria-label={t('teamExplorerSelectNamed', { name: item.name })}
                        checked={isChosen}
                        onChange={() => {
                          // A label sends the press twice; the change is the one that counts.
                          press(item, { shift: shiftHeld.current, add: true });
                          shiftHeld.current = false;
                        }}
                      />
                    )}
                  </TableCell>
                  <TableCell
                    className="team-trash-row-glyph team-explorer-result-glyph"
                    aria-hidden="true"
                  >
                    {facts.picture && !broken.has(item.id) ? (
                      <FadeImage
                        src={facts.picture}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        onError={() => setBroken(current => new Set(current).add(item.id))}
                      />
                    ) : (
                      <KindIcon kind={facts.kind} />
                    )}
                  </TableCell>
                  <TableCell className="team-explorer-row-name">
                    <span className="team-trash-row-name-text" title={item.name}>
                      {item.name}
                    </span>
                    {heldCatalogs.has(item.id) && (
                      <span
                        className="team-trash-row-along"
                        title={alongOf(heldCatalogs.get(item.id)!)}
                      >
                        {alongOf(heldCatalogs.get(item.id)!)}
                      </span>
                    )}
                    {scheduleHolds.has(item.id) && (
                      <Badge color="warning" size="xs">
                        {t('teamTrashSchedulePaused')}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell
                    className="team-trash-row-origin"
                    title={originOf(item, facts.parentId)}
                  >
                    {originOf(item, facts.parentId)}
                  </TableCell>
                  <TableCell
                    className="team-trash-row-deleted"
                    title={new Date(item.trashedAt).toLocaleString(language)}
                  >
                    {formatMoment(Date.parse(item.trashedAt), language)}
                  </TableCell>
                  <TableCell className="team-trash-row-left">
                    {/* A space on Soty storage lets go of a file after its term; Drive's bin is
                      Drive's, so nothing is promised there. The last hours are a warning. */}
                    {r2 &&
                      (left.soon ? (
                        <Badge color="warning" size="xs">
                          {t(left.key, { count: left.count })}
                        </Badge>
                      ) : (
                        t(left.key, { count: left.count })
                      ))}
                  </TableCell>
                  <TableCell
                    className="team-explorer-row-actions"
                    onClick={event => event.stopPropagation()}
                  >
                    {/* A word, not a bordered button on every row (024, benchmarked on
                      Drive's trash): the list is read as a list of files, and the
                      one thing to do to each is said quietly beside it. */}
                    {/* Neutral, not honey (070 T069): a honey word on every row was a column of
                      the surface's loudest colour, ten primaries in a list. */}
                    {canDelete && (
                      <Button
                        color="neutral"
                        variant="ghost"
                        size="sm"
                        loading={busy}
                        disabled={restoringIds.size > 0 && !busy}
                        onClick={() => void restore([item])}
                      >
                        {t('teamFileRestore')}
                      </Button>
                    )}
                    {/* The same quiet word, only where the space's own trash can let go of
                      one thing (an R2 space); Drive keeps its own bin. */}
                    {canPurge && (
                      <Button
                        color="neutral"
                        variant="ghost"
                        size="sm"
                        className="team-trash-row-forever"
                        disabled={emptying || restoringIds.size > 0}
                        onClick={() => setPurging([item])}
                      >
                        {t('spaceStorageDeleteForever')}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </Table>
        </div>
      )}

      {menu && canDelete && (
        <ContextMenu
          at={menu.at}
          onClose={() => setMenu(null)}
          label={t('teamExplorerSelectionRegion')}
          minWidth={224}
          items={[
            {
              id: 'restore',
              label: `${t('teamFileRestore')}${menuCount}`,
              icon: <RotateCcw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
              onSelect: () => void restore(menuTargets)
            },
            ...(canPurge
              ? [
                  {
                    id: 'deleteForever',
                    label: `${t('spaceStorageDeleteForever')}${menuCount}`,
                    icon: <Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
                    destructive: true,
                    onSelect: () => setPurging(menuTargets)
                  }
                ]
              : [])
          ]}
        />
      )}

      {items !== null && items.length > 0 && !exhausted && (
        <Button
          color="neutral"
          variant="ghost"
          loading={loadingMore}
          onClick={() => requestPage(items.at(-1)?.trashedAt ?? null, items.at(-1)?.id ?? null)}
        >
          {t('teamTrashLoadMore')}
        </Button>
      )}
    </section>
  );
}
