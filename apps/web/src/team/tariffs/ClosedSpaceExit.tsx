import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, FolderOpen, Trash2 } from 'lucide-react';
import type { FolderPageCursor, TeamMaterialRow } from '@video-compressor/shared';
import { TeamApiError, type ClosedSpaceDeletion, type ClosedSpaceFiles } from '../../api/team';
import {
  Breadcrumb,
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Link,
  LoadingState,
  SelectionBar,
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow
} from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useToasts, type ToastInput } from '../../components/toast';
import { formatStorage } from '../../format';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor, useAmbientStorage } from '../errors';
import { KindIcon } from '../explorer/KindIcon';
import { SpaceRemovalDialog, type SpaceRemovalClient } from '../lobby/SpaceRemovalDialog';
import { trackMaterialAction } from '../materials/materialActionAnalytics';
import { downloadSeveral, missedDownloadsText } from '../materials/download-several';
import {
  CLOSED_SPACE_DOWNLOAD_MAX,
  TooManyClosedSpaceFiles,
  closedSpaceSelection,
  downloadClosedSpaceFile,
  type ReadClosedSpace
} from './closedSpaceDownload';

export interface ClosedSpaceClient extends SpaceRemovalClient {
  closedSpaceFiles: ReadClosedSpace;
  closedSpaceDeleteFiles: (teamId: string, ids: string[]) => Promise<ClosedSpaceDeletion>;
}

/** What one call deletes at most; the server refuses more. */
const PORTION = 100;
/** How many times in a row a call the database cancelled is asked again, and after what pause. */
const REPEATS = 2;
const PAUSE_MS = 1000;

/**
 * What the owner of a space no plan opens may still do with it: see the files, take them, delete them,
 * delete the space. It reads only through the calls made for this, so nothing of the workspace wakes.
 */
export function ClosedSpaceExit({
  space,
  client,
  onRemoved
}: {
  space: { id: string; name: string };
  client: ClosedSpaceClient;
  onRemoved: () => void;
}) {
  const { t, language } = useI18n();
  const { push, update } = useToasts();
  const [path, setPath] = useState<Array<{ id: string; name: string }>>([]);
  const [page, setPage] = useState<ClosedSpaceFiles | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [working, setWorking] = useState<'download' | 'delete' | null>(null);
  const [confirming, setConfirming] = useState<TeamMaterialRow[] | null>(null);
  const [removing, setRemoving] = useState(false);
  const folderId = path.at(-1)?.id ?? null;
  const shownFolder = useRef(folderId);

  useEffect(() => {
    const controller = new AbortController();
    if (shownFolder.current !== folderId) {
      shownFolder.current = folderId;
      setPage(null);
    }
    setFailed(false);
    setChosen(new Set());
    client
      .closedSpaceFiles(space.id, { folderId, signal: controller.signal })
      .then(value => {
        if (!controller.signal.aborted) setPage(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [attempt, client, folderId, space.id]);

  const more = async (after: FolderPageCursor) => {
    setLoadingMore(true);
    try {
      const next = await client.closedSpaceFiles(space.id, { folderId, after });
      if (shownFolder.current !== folderId) return;
      setPage(current => {
        if (!current) return next;
        const known = new Set(current.rows.map(row => row.id));
        return { ...next, rows: [...current.rows, ...next.rows.filter(row => !known.has(row.id))] };
      });
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    } finally {
      setLoadingMore(false);
    }
  };

  const rows = page?.rows ?? [];
  const taken = rows.filter(row => chosen.has(row.id));
  const toggle = (id: string) =>
    setChosen(current => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const download = async (items: TeamMaterialRow[]) => {
    setWorking('download');
    trackMaterialAction({
      action: 'download',
      surface: 'selection_bar',
      count: items.length,
      storage: 'r2'
    });
    const toast = push({
      tone: 'info',
      sticky: true,
      text: t('teamSelectionDownloadPreparing', { count: 0 })
    });
    let whole = 0;
    try {
      const files = await closedSpaceSelection(space.id, items, client.closedSpaceFiles);
      const progress = (done: number) =>
        update(toast, {
          text: t('teamSelectionDownloadProgress', { done, total: files.length }),
          progress: Math.round((done / files.length) * 100)
        });
      if (files.length) progress(0);
      const missed = await downloadSeveral(
        files,
        async file => {
          if (!(await downloadClosedSpaceFile(space.id, file))) whole += 1;
        },
        progress
      );
      const saved = files.length - missed.length;
      if (saved > 0 && !missed.length) setChosen(new Set());
      update(toast, {
        tone: missed.length ? 'warning' : files.length ? 'success' : 'info',
        // What did not come stays on the screen: after this the person may delete the space.
        sticky: missed.length > 0,
        progress: undefined,
        ...(missed.length
          ? {
              action: {
                label: t('retry'),
                run: () => download(missed.map(({ item }) => item))
              }
            }
          : {}),
        text: files.length
          ? [
              saved > 0 && t('teamSelectionDownloadSaved', { count: saved }),
              whole > 0 && t('closedSpaceSavedWhole', { count: whole }),
              missedDownloadsText(missed, t)
            ]
              .filter(Boolean)
              .join(' ')
          : t('teamSelectionDownloadFolderEmpty')
      });
    } catch (cause) {
      update(toast, {
        tone: 'error',
        sticky: false,
        progress: undefined,
        text:
          cause instanceof TooManyClosedSpaceFiles
            ? t('teamSelectionDownloadTooMany', { count: CLOSED_SPACE_DOWNLOAD_MAX })
            : teamErrorMessageFor(cause, t)
      });
    } finally {
      setWorking(null);
    }
  };

  const erase = async (items: TeamMaterialRow[]) => {
    setWorking('delete');
    trackMaterialAction({
      action: 'trash',
      surface: 'selection_bar',
      count: items.length,
      storage: 'r2'
    });
    let deleted = 0;
    let held = 0;
    let toast: number | null = null;
    const say = (input: ToastInput) => {
      if (toast === null) toast = push(input);
      else update(toast, { sticky: false, progress: undefined, ...input });
    };
    try {
      const ids = items.map(item => item.id);
      for (let start = 0; start < ids.length; start += PORTION) {
        const portion = ids.slice(start, start + PORTION);
        for (let left = Infinity, cut = 0; left > 0;) {
          let done: ClosedSpaceDeletion;
          try {
            done = await client.closedSpaceDeleteFiles(space.id, portion);
            cut = 0;
          } catch (cause) {
            // A cancelled call deleted nothing, and what it read from the disk is at hand for the next.
            if (!(cause instanceof TeamApiError && cause.details?.cancelled) || ++cut > REPEATS)
              throw cause;
            await new Promise(resolve => setTimeout(resolve, PAUSE_MS * cut));
            continue;
          }
          deleted += done.deleted;
          held += done.held;
          // A call that moved nothing would be asked for ever.
          if (done.remaining >= left && done.deleted === 0) throw new Error('INVALID_RESPONSE');
          left = done.remaining;
          const tried = deleted + held;
          const total = tried + left + Math.max(0, ids.length - start - PORTION);
          if (total === tried) continue;
          // The rest takes as many calls as it needs: the question is answered, a line counts them.
          setConfirming(null);
          say({
            tone: 'info',
            sticky: true,
            text: t('studioRemoving', { done: tried, total }),
            progress: Math.round((tried / total) * 100)
          });
        }
      }
      say({
        tone: held > 0 ? 'warning' : 'success',
        text:
          held > 0
            ? t('closedSpaceDeletedPartial', { done: deleted, kept: held })
            : t('deleteForeverDone', { count: deleted })
      });
    } catch (cause) {
      const why = teamErrorMessageFor(cause, t);
      say({
        tone: 'error',
        text: deleted > 0 ? `${t('deleteForeverDone', { count: deleted })}. ${why}` : why
      });
    } finally {
      setWorking(null);
      setConfirming(null);
      // Read anew after a failure too: a part may be gone.
      setAttempt(value => value + 1);
    }
  };

  const open = useCallback((row: TeamMaterialRow) => {
    setPath(current => [...current, { id: row.id, name: row.name }]);
  }, []);
  const allChosen = rows.length > 0 && taken.length === rows.length;
  const drive = page?.backend === 'drive';
  // A reason here speaks of Soty storage: the workspace, which says so elsewhere, is not open.
  useAmbientStorage(page?.backend === 'r2');

  return (
    <div className="tariff-exit">
      {failed ? (
        <ErrorState
          message={t('closedSpaceFilesFailed')}
          retryLabel={t('tryAgain')}
          onRetry={() => setAttempt(value => value + 1)}
        />
      ) : drive ? (
        page.driveFolderId && (
          <Link
            variant="standalone"
            href={`https://drive.google.com/drive/folders/${encodeURIComponent(page.driveFolderId)}`}
            target="_blank"
            rel="noopener noreferrer"
            leading={<FolderOpen size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
          >
            {t('tariffBlockedOpenDrive')}
          </Link>
        )
      ) : (
        <>
          <div className="tariff-exit-head">
            {taken.length > 0 ? (
              <SelectionBar
                count={taken.length}
                toolbarLabel={t('teamExplorerSelectionRegion')}
                label={t('teamExplorerSelectedCount', { count: taken.length })}
                clearLabel={t('teamTrashClearSelection')}
                onClear={() => setChosen(new Set())}
                actions={
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      color="neutral"
                      aria-label={t('materialActionDownload')}
                      loading={working === 'download'}
                      disabled={working !== null}
                      leading={<Download size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
                      onClick={() => void download(taken)}
                    >
                      <span className="ui-selection-act-label">{t('materialActionDownload')}</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      color="error"
                      aria-label={t('deleteItemsConfirm')}
                      disabled={working !== null}
                      leading={<Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
                      onClick={() => setConfirming(taken)}
                    >
                      <span className="ui-selection-act-label">{t('deleteItemsConfirm')}</span>
                    </Button>
                  </>
                }
              />
            ) : (
              <Breadcrumb
                label={t('teamExplorerBreadcrumbLabel')}
                items={[
                  { id: 'root', label: t('teamExplorerRootLabel'), onSelect: () => setPath([]) },
                  ...path.map((folder, index) => ({
                    id: folder.id,
                    label: folder.name,
                    onSelect: () => setPath(path.slice(0, index + 1))
                  }))
                ]}
              />
            )}
          </div>
          {!page ? (
            <LoadingState label={t('closedSpaceFilesLoading')} />
          ) : rows.length === 0 ? (
            <EmptyState title={t('closedSpaceFilesEmpty')} />
          ) : (
            <Table label={t('teamMaterials')} columns="auto minmax(0, 1fr) auto">
              <TableHeader>
                <TableHeaderCell>
                  <Checkbox
                    size="sm"
                    aria-label={t('shortcutSelectAll')}
                    checked={allChosen}
                    indeterminate={taken.length > 0 && !allChosen}
                    disabled={working !== null}
                    onChange={() =>
                      setChosen(allChosen ? new Set() : new Set(rows.map(row => row.id)))
                    }
                  />
                </TableHeaderCell>
                <TableHeaderCell>{t('teamExplorerSortName')}</TableHeaderCell>
                <TableHeaderCell className="tariff-exit-size">{t('fileSize')}</TableHeaderCell>
              </TableHeader>
              {rows.map(row => (
                <TableRow key={row.id} selected={chosen.has(row.id)}>
                  <TableCell>
                    <Checkbox
                      size="sm"
                      aria-label={t('teamExplorerSelectNamed', { name: row.name })}
                      checked={chosen.has(row.id)}
                      disabled={working !== null}
                      onChange={() => toggle(row.id)}
                    />
                  </TableCell>
                  <TableCell className="tariff-exit-name">
                    <KindIcon kind={row.kind} />
                    {row.kind === 'folder' ? (
                      <Button
                        variant="link"
                        color="neutral"
                        disabled={working !== null}
                        onClick={() => open(row)}
                      >
                        {row.name}
                      </Button>
                    ) : (
                      <span title={row.name}>{row.name}</span>
                    )}
                  </TableCell>
                  <TableCell className="tariff-exit-size">
                    {row.kind === 'folder' ? '' : formatStorage(row.sizeBytes ?? 0, language)}
                  </TableCell>
                </TableRow>
              ))}
            </Table>
          )}
          {page?.next && (
            <Button
              variant="ghost"
              color="neutral"
              loading={loadingMore}
              disabled={working !== null}
              onClick={() => void more(page.next!)}
            >
              {t('teamExplorerLoadMore')}
            </Button>
          )}
        </>
      )}
      <div className="tariff-exit-foot">
        <Button
          variant="ghost"
          color="error"
          disabled={working !== null}
          leading={<Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
          onClick={() => setRemoving(true)}
        >
          {t('spaceRemovalDeleteMenu')}
        </Button>
      </div>
      {confirming && (
        <ConfirmDialog
          title={
            confirming.length === 1
              ? t('spaceStorageDeleteForeverTitle', { name: confirming[0]!.name })
              : t('teamTrashDeleteForeverManyTitle', { count: confirming.length })
          }
          body={t('deleteItemsBodyForever')}
          confirmLabel={t('spaceStorageDeleteForever')}
          cancelLabel={t('teamCancel')}
          busy={working === 'delete'}
          onCancel={() => setConfirming(null)}
          onConfirm={() => void erase(confirming)}
        />
      )}
      {removing && (
        <SpaceRemovalDialog
          space={{ ...space, role: 'owner', storageBackend: page?.backend }}
          closed
          client={client}
          onClose={() => setRemoving(false)}
          onRemoved={onRemoved}
          onTransferred={onRemoved}
        />
      )}
    </div>
  );
}
