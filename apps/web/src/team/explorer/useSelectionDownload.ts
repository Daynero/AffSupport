import { useCallback, useRef, useState } from 'react';
import { cleanDeliverySupported } from '@video-compressor/shared';
import { teamApi } from '../../api/team';
import { useOptionalAgent } from '../../AgentContext';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { downloadMaterial, type DownloadMetadata } from '../materials/download-material';
import { downloadSeveral, missedDownloadsText } from '../materials/download-several';
import { useOptionalSpaceAgentQueue } from '../processing/AgentQueueProvider';
import type { AgentQueueItem } from './useAgentQueue';

/** What a selection needs to say about a thing to download it. */
export interface DownloadableSelection {
  id: string;
  teamId: string;
  name: string;
  kind: string;
  parentFolderId?: string | null;
  driveFileId?: string;
  sizeBytes?: number | null;
}

/**
 * How many files one download may queue. Folders were capped, files were not: a selection of a
 * few deep folders could walk tens of thousands of rows before anything happened, with nothing
 * on screen. Past this the person is told to pick fewer folders instead.
 */
export const SELECTION_DOWNLOAD_MAX_FILES = 2000;

class TooManyFilesError extends Error {
  constructor() {
    super('TOO_MANY_FILES');
  }
}

/** Resolve selected folders before enqueueing anything, keeping their relative paths. */
async function downloadJobs(
  items: readonly DownloadableSelection[],
  metadata: DownloadMetadata,
  onFound: (count: number) => void
): Promise<AgentQueueItem[]> {
  const jobs = new Map<string, AgentQueueItem>();
  const seenFolders = new Set<string>();
  const batch = { destination: null };
  const add = (file: DownloadableSelection, folders?: string[]) => {
    if (jobs.has(file.id)) return;
    if (jobs.size >= SELECTION_DOWNLOAD_MAX_FILES) throw new TooManyFilesError();
    jobs.set(file.id, {
      id: file.id,
      name: file.name,
      folderId: file.parentFolderId ?? null,
      tool: 'download',
      outputName: file.name,
      deliver: { batch, ...(folders ? { folders } : {}), metadata }
    });
  };
  const walk = async (folder: DownloadableSelection, path: string[]) => {
    if (seenFolders.has(folder.id)) return;
    if (path.length > 50 || seenFolders.size >= 10_000) throw new Error('INVALID_INPUT');
    seenFolders.add(folder.id);
    let after: Awaited<ReturnType<typeof teamApi.listFolderPage>>['next'] = null;
    do {
      const page = await teamApi.listFolderPage(folder.teamId, {
        parentFolderId: folder.driveFileId ?? folder.id,
        ...(after ? { after } : {})
      });
      for (const row of page.rows) {
        if (row.kind === 'folder') await walk(row, [...path, row.name]);
        else add(row, path);
      }
      onFound(jobs.size);
      after = page.next;
    } while (after);
  };
  for (const item of items) if (item.kind === 'folder') await walk(item, [item.name]);
  for (const item of items) if (item.kind !== 'folder') add(item);
  return [...jobs.values()];
}

type SelectionDownload = (
  items: readonly DownloadableSelection[],
  metadata: DownloadMetadata,
  options?: { heldBack?: number }
) => Promise<void>;

export function useSelectionDownload({
  onNeedsApp
}: {
  /** `ability` names what an older app lacks, when that is what stands in the way. */
  onNeedsApp?: (ability?: string) => void;
}) {
  const { t } = useI18n();
  const { push, update, dismiss } = useToasts();
  const agent = useOptionalAgent();
  const space = useOptionalSpaceAgentQueue();
  const [browserBusy, setBrowserBusy] = useState(false);
  /** Folders are being walked into a file list; nothing is queued yet. */
  const [preparing, setPreparing] = useState(false);
  const running = useRef(false);
  const again = useRef<SelectionDownload>(() => Promise.resolve());

  const download = useCallback<SelectionDownload>(
    async (
      items: readonly DownloadableSelection[],
      metadata: DownloadMetadata,
      /**
       * How many of the selection were left out because only Soty can deliver them (077):
       * the caller counted before the press, and the closing notice says so with the rest.
       */
      { heldBack = 0 }: { heldBack?: number } = {}
    ) => {
      const files = items.filter(item => item.kind !== 'folder');
      const folders = items.length - files.length;
      const appReady =
        agent?.teamWorkspaceAvailability === 'ready' &&
        (folders === 0 || (agent.toolContracts?.teamFolderDelivery ?? 0) >= 1) &&
        (metadata === 'original' || cleanDeliverySupported(agent.toolContracts ?? {}));
      // A second press while the first is still running is answered, not dropped.
      const busyNotice = () => push({ tone: 'info', text: t('teamSelectionDownloadBusy') });
      if (appReady && space?.queue) {
        if (running.current) {
          busyNotice();
          return;
        }
        running.current = true;
        const notice =
          folders > 0
            ? push({
                tone: 'info',
                sticky: true,
                text: t('teamSelectionDownloadPreparing', { count: 0 })
              })
            : null;
        if (notice) setPreparing(true);
        try {
          const jobs = await downloadJobs(items, metadata, count => {
            if (notice) update(notice, { text: t('teamSelectionDownloadPreparing', { count }) });
          });
          if (notice) dismiss(notice);
          if (jobs.length) space.queue.enqueue(jobs);
          else if (folders) push({ tone: 'info', text: t('teamSelectionDownloadFolderEmpty') });
        } catch (cause) {
          if (notice) dismiss(notice);
          push({
            tone: 'error',
            text:
              cause instanceof TooManyFilesError
                ? t('teamSelectionDownloadTooMany', { count: SELECTION_DOWNLOAD_MAX_FILES })
                : teamErrorMessageFor(cause, t)
          });
        } finally {
          running.current = false;
          setPreparing(false);
        }
        return;
      }
      if (folders > 0) {
        push({
          tone: 'info',
          text: t('teamSelectionDownloadFoldersSkipped', { count: folders }),
          ...(onNeedsApp
            ? {
                action: {
                  label: t('teamSelectionDownloadGetApp'),
                  run: () => onNeedsApp('folder-delivery')
                }
              }
            : {})
        });
      }
      if (files.length === 0) return;
      if (running.current) {
        busyNotice();
        return;
      }
      running.current = true;
      setBrowserBusy(true);
      const toast = push({
        tone: 'info',
        sticky: true,
        text: t('teamSelectionDownloadProgress', { done: 0, total: files.length }),
        progress: 0
      });
      const left = await downloadSeveral(
        files,
        item =>
          downloadMaterial({
            teamId: item.teamId,
            materialId: item.id,
            fileName: item.name,
            metadata,
            requestDownload: (team, id, consumer) => teamApi.requestDownload(team, id, consumer),
            // Without a ready app nothing is handed to it: the file is counted instead.
            downloadWithAgent: () => Promise.reject(new Error('AGENT_REQUIRED')),
            takeOverAgentPath: () => Promise.reject(new Error('AGENT_REQUIRED'))
          }),
        done =>
          update(toast, {
            text: t('teamSelectionDownloadProgress', { done, total: files.length }),
            progress: Math.round((done / files.length) * 100)
          })
      ).finally(() => {
        running.current = false;
        setBrowserBusy(false);
      });
      const saved = files.length - left.length;
      const missed = left.filter(
        ({ cause }) =>
          !(cause instanceof Error) ||
          !['AGENT_REQUIRED', 'AGENT_UPDATE_REQUIRED'].includes(cause.message)
      );
      const needsApp = heldBack + left.length - missed.length;
      const needsAppText =
        needsApp > 0 ? t('teamSelectionDownloadNeedsApp', { count: needsApp }) : null;
      update(toast, {
        tone: missed.length > 0 || needsApp > 0 ? 'warning' : 'success',
        sticky: missed.length > 0 || needsApp > 0,
        progress: undefined,
        text: [
          saved > 0 ? t('teamSelectionDownloadSaved', { count: saved }) : null,
          needsAppText,
          missedDownloadsText(missed, t)
        ]
          .filter(Boolean)
          .join(' '),
        ...(missed.length > 0
          ? {
              action: {
                label: t('retry'),
                run: () =>
                  again.current(
                    missed.map(({ item }) => item),
                    metadata
                  )
              }
            }
          : needsApp > 0 && onNeedsApp
            ? {
                action: {
                  label: t('teamSelectionDownloadGetApp'),
                  run: () => onNeedsApp(metadata === 'original' ? undefined : 'clean-delivery')
                }
              }
            : {})
      });
    },
    [agent, dismiss, onNeedsApp, push, space, t, update]
  );
  again.current = download;

  return { download, browserBusy, preparing };
}
