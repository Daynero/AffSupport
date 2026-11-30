import { useCallback, useRef, useState } from 'react';
import { cleanDeliverySupported } from '@video-compressor/shared';
import { teamApi } from '../../api/team';
import { useOptionalAgent } from '../../AgentContext';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { downloadMaterial, type DownloadMetadata } from '../materials/download-material';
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
}

/** Resolve selected folders before enqueueing anything, keeping their relative paths. */
async function downloadJobs(
  items: readonly DownloadableSelection[],
  metadata: DownloadMetadata
): Promise<AgentQueueItem[]> {
  const jobs = new Map<string, AgentQueueItem>();
  const seenFolders = new Set<string>();
  const batch = { destination: null };
  const add = (file: DownloadableSelection, folders?: string[]) => {
    if (!jobs.has(file.id))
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
      after = page.next;
    } while (after);
  };
  for (const item of items) if (item.kind === 'folder') await walk(item, [item.name]);
  for (const item of items) if (item.kind !== 'folder') add(item);
  return [...jobs.values()];
}

export function useSelectionDownload({ onNeedsApp }: { onNeedsApp?: () => void }) {
  const { t } = useI18n();
  const { push, update } = useToasts();
  const agent = useOptionalAgent();
  const space = useOptionalSpaceAgentQueue();
  const [browserBusy, setBrowserBusy] = useState(false);
  const running = useRef(false);

  const download = useCallback(
    async (items: readonly DownloadableSelection[], metadata: DownloadMetadata) => {
      const files = items.filter(item => item.kind !== 'folder');
      const folders = items.length - files.length;
      const appReady =
        agent?.teamWorkspaceAvailability === 'ready' &&
        (folders === 0 || (agent.toolContracts?.teamFolderDelivery ?? 0) >= 1) &&
        (metadata === 'original' || cleanDeliverySupported(agent.toolContracts ?? {}));
      if (appReady && space?.queue) {
        if (running.current) return;
        running.current = true;
        try {
          const jobs = await downloadJobs(items, metadata);
          if (jobs.length) space.queue.enqueue(jobs);
          else if (folders) push({ tone: 'info', text: t('teamSelectionDownloadFolderEmpty') });
        } catch (cause) {
          push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
        } finally {
          running.current = false;
        }
        return;
      }
      if (folders > 0) {
        push({
          tone: 'info',
          text: t('teamSelectionDownloadFoldersSkipped', { count: folders }),
          ...(onNeedsApp
            ? { action: { label: t('teamSelectionDownloadGetApp'), run: onNeedsApp } }
            : {})
        });
      }
      if (files.length === 0) return;
      if (running.current) return;
      running.current = true;
      setBrowserBusy(true);
      const toast = push({
        tone: 'info',
        sticky: true,
        text: t('teamSelectionDownloadProgress', { done: 0, total: files.length }),
        progress: 0
      });
      let saved = 0;
      let needsApp = 0;
      let failed = 0;
      let lastError: unknown = null;
      try {
        for (const [index, item] of files.entries()) {
          try {
            await downloadMaterial({
              teamId: item.teamId,
              materialId: item.id,
              fileName: item.name,
              metadata,
              requestDownload: (team, id, consumer) => teamApi.requestDownload(team, id, consumer),
              // Without a ready app nothing is handed to it: the file is counted instead.
              downloadWithAgent: () => Promise.reject(new Error('AGENT_REQUIRED')),
              takeOverAgentPath: () => Promise.reject(new Error('AGENT_REQUIRED'))
            });
            saved += 1;
          } catch (cause) {
            const code = cause instanceof Error ? cause.message : '';
            if (code === 'AGENT_REQUIRED' || code === 'AGENT_UPDATE_REQUIRED') needsApp += 1;
            else {
              failed += 1;
              lastError = cause;
            }
          }
          update(toast, {
            text: t('teamSelectionDownloadProgress', { done: index + 1, total: files.length }),
            progress: Math.round(((index + 1) / files.length) * 100)
          });
        }
      } finally {
        running.current = false;
        setBrowserBusy(false);
      }
      const needsAppText =
        needsApp > 0 ? t('teamSelectionDownloadNeedsApp', { count: needsApp }) : null;
      update(toast, {
        tone: failed > 0 || needsApp > 0 ? 'warning' : 'success',
        sticky: needsApp > 0,
        progress: undefined,
        text: [
          saved > 0 ? t('teamSelectionDownloadSaved', { count: saved }) : null,
          needsAppText,
          failed > 0 && lastError ? teamErrorMessageFor(lastError, t) : null
        ]
          .filter(Boolean)
          .join(' '),
        ...(needsApp > 0 && onNeedsApp
          ? { action: { label: t('teamSelectionDownloadGetApp'), run: onNeedsApp } }
          : {})
      });
    },
    [agent, onNeedsApp, push, space, t, update]
  );

  return { download, browserBusy };
}
