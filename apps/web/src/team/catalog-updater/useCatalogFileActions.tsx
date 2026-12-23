import { useState, type ReactNode } from 'react';
import type { TeamAnalyticsStorage, TeamPermissions } from '@video-compressor/shared';
import type { CatalogRegistryRow } from '../../api/team';
import { isR2Space } from '../../api/space-storage';
import { teamApi } from '../../api/team';
import { useAgentLock } from '../../agent-lock/AgentLockProvider';
import { useOptionalAgent } from '../../AgentContext';
import { ConfirmDialog, type MenuItem } from '../../components/ui/index';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { materialMenuEntries } from '../materials/MaterialActionMenu';
import { spaceOf, type ActionContext, type MaterialRef } from '../materials/actions';
import { useMaterialActionHost } from '../materials/MaterialActionHost';
import {
  useMaterialActionList,
  withActionLabel,
  type MaterialActionList
} from '../materials/useMaterialActionList';
import { useCatalogFeedSpace } from '../product-catalog/CatalogFeedAddress';
import { useOptionalAddToTask } from '../tasks/AddToTask';
import { useTeam } from '../TeamContext';

/**
 * A catalog as a file of the space (024, 091): the registry's actions resolved for it, their
 * handlers and the windows those open. The row's «…» menu and the catalog's card both read the
 * file's actions from here, so what the file can do is said once.
 *
 * Two things differ from a row in the explorer, both about being inside a window that owns the
 * address: **Open** goes to the sheet in a new tab, not to a preview, and there is no «Details» —
 * the catalog's own card holds what the details card held.
 */
/**
 * The feed lives on another origin, where `download` is only a hint: a browser that shows CSV
 * instead of saving it (Safari) must do so in a tab of its own, not in place of the workspace.
 */
function saveFeed(url: string, fileName: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.click();
}

export function useCatalogFileActions({
  row,
  teamId,
  permissions,
  storageKind = null,
  onChanged,
  onReveal,
  onRename,
  onTrashStarted
}: {
  row: CatalogRegistryRow;
  teamId: string;
  permissions: TeamPermissions;
  storageKind?: TeamAnalyticsStorage | null;
  onChanged: () => void;
  /** Close the manager and show the sheet where it lives. */
  onReveal?: (row: CatalogRegistryRow) => void;
  onRename?: () => void;
  /** The delete was confirmed: the card that asked it closes at once, the toast carries the rest. */
  onTrashStarted?: () => void;
}): {
  list: MaterialActionList;
  /** The file's actions as menu items, by action id, in the catalog's words where it has them. */
  entries: ReadonlyMap<string, MenuItem>;
  feed: boolean;
  detached: boolean;
  /** The windows the actions open; render them once, wherever the actions are drawn. */
  dialogs: ReactNode;
} {
  const { t } = useI18n();
  const agentLock = useAgentLock();
  const { teams, activeTeam } = useTeam();
  const space = spaceOf(teams, activeTeam, teamId);
  const agent = useOptionalAgent();
  const { push } = useToasts();
  /*
   * A catalog in the space's previous Drive folder cannot be trashed on Drive — Soty has no access
   * to that folder any more, and the person read «У вас немає дозволу на цю дію» (production
   * 2026-11-27). Delete takes it out of Soty instead; the sheet stays on Drive.
   */
  const detached = row.driveConnection?.state === 'detached';
  const [confirmForget, setConfirmForget] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const forget = async () => {
    setForgetting(true);
    try {
      await teamApi.forgetDetachedCatalog(teamId, row.catalogId);
      setConfirmForget(false);
      onChanged();
    } catch (error) {
      push({ tone: 'error', text: teamErrorMessageFor(error, t) });
    } finally {
      setForgetting(false);
    }
  };
  /*
   * In a space on Soty storage a catalog does not wait in the trash: it is deleted at once and
   * for good (owner, 2026-12-05). The item says what it does, and asks first.
   */
  const foreverDelete = isR2Space(teamId) && !detached;
  const feed = useCatalogFeedSpace(teamId);
  const addToTask = useOptionalAddToTask();

  const ref: MaterialRef = {
    id: row.catalogId,
    teamId,
    name: row.name,
    kind: 'file',
    category: 'other',
    availability: 'ready'
  };
  const context: ActionContext = {
    host: 'updater-row',
    permissions,
    isOwner: space?.role === 'owner',
    agentAvailability: agent?.teamWorkspaceAvailability ?? 'disconnected',
    // 057: an R2 space has no Drive connection; Soty storage is always there.
    storageConnected: space?.connectionState === 'connected' || space?.storageBackend === 'r2',
    restitchConfigured: true,
    catalogSettingsReady: true,
    copiesCatalogAddress: true
  };
  const host = useMaterialActionHost({
    teamId,
    material: ref,
    permissions,
    browseClient: teamApi,
    storageKind,
    surface: 'catalog_manager',
    replaceMaterialId: row.catalogId,
    onChanged,
    onTrashStarted,
    spaceCatalog: foreverDelete,
    // «Copy link» on a catalog is the catalog's address, not the file's own link.
    catalogAddress: { url: row.sheetUrl, feed }
  });
  const plain = useMaterialActionList(
    ref,
    context,
    {
      ...host.handlers,
      ...(detached ? { trash: () => setConfirmForget(true) } : {}),
      ...(onRename ? { rename: onRename } : {}),
      /*
       * A feed is one CSV at its own address, not a file the local app or the files host can
       * read by the catalog's id: the generic download asked the app for it and got «NOT_FOUND»
       * («Цього вже немає»), beta 2026-12-21. The address is handed to the browser's download.
       */
      ...(feed
        ? {
            download: () =>
              saveFeed(row.sheetUrl, /\.csv$/iu.test(row.name) ? row.name : `${row.name}.csv`)
          }
        : {}),
      addToTask: addToTask ? () => addToTask([{ id: row.catalogId, name: row.name }]) : undefined,
      open: () => window.open(row.sheetUrl, '_blank', 'noopener,noreferrer'),
      showInFolder: onReveal ? () => onReveal(row) : undefined
    },
    { maxInline: 0 }
  );
  const list = withActionLabel(plain, 'copyLink', 'productCatalogCopyLink');
  const entries = new Map<string, MenuItem>();
  for (const entry of materialMenuEntries(list, t, subject => agentLock.explain({ subject })))
    if (typeof entry === 'object' && 'id' in entry) entries.set(entry.id, entry);
  return {
    list,
    entries,
    feed,
    detached,
    dialogs: (
      <>
        {host.dialogs}
        {confirmForget && (
          <ConfirmDialog
            nested
            title={t('catalogUpdaterDeleteSelected')}
            body={t('catalogDeleteDetachedNote')}
            confirmLabel={t('catalogUpdaterDeleteSelected')}
            cancelLabel={t('teamCancel')}
            busy={forgetting}
            onCancel={() => setConfirmForget(false)}
            onConfirm={() => void forget()}
          />
        )}
      </>
    )
  };
}
