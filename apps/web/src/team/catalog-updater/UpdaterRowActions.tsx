import { useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import {
  ConfirmDialog,
  DropdownMenu,
  IconButton,
  type MenuEntry,
  type MenuItem
} from '../../components/ui/index';
import { useToasts } from '../../components/toast';
import { teamErrorMessageFor } from '../errors';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { useAgentLock } from '../../agent-lock/AgentLockProvider';
import { materialMenuEntries } from '../materials/MaterialActionMenu';
import type { TeamAnalyticsStorage, TeamPermissions } from '@video-compressor/shared';
import type { CatalogRegistryRow } from '../../api/team';
import { isR2Space } from '../../api/space-storage';
import { teamApi } from '../../api/team';
import { useOptionalAgent } from '../../AgentContext';
import { useTeam } from '../TeamContext';
import { spaceOf, type ActionContext, type MaterialRef } from '../materials/actions';
import { useMaterialActionHost } from '../materials/MaterialActionHost';
import {
  useMaterialActionList,
  withActionLabel,
  withoutAction
} from '../materials/useMaterialActionList';
import { MaterialDetailDialog } from '../materials/MaterialDetailDialog';
import { MaterialInlineActions } from '../materials/MaterialInlineActions';
import { CatalogFeedAddress, useCatalogFeedSpace } from '../product-catalog/CatalogFeedAddress';
import { CatalogSheetEditor } from './CatalogSheetEditor';

/** 081: video publication states that write the catalog's sheet now. */
const PUBLICATION_WRITING = new Set([
  'preparing',
  'applying',
  'verifying',
  'unknown',
  'cancel_requested'
]);

/**
 * A catalog in the updater's list is a file like any other (024).
 *
 * The row carried exactly two affordances — an anchor to the sheet and a copy
 * button — hand-written here, so the catalog you are looking at in the updater
 * could not be renamed, moved, put on a task or found in its folder, while the
 * same sheet one screen away could be. `catalog_material_id` says what it
 * always was: a material. It gets the material's vocabulary.
 *
 * Two things differ from a row in the explorer, and both are about being
 * inside a dialog that owns the address:
 *
 * - **Open** goes to the Google sheet in a new tab, not to a preview. That is
 *   what somebody in the updater means by opening a catalog, and it is what
 *   the anchor did before.
 * - **Details** does not apply: `showInFolder` would already answer "where
 *   does this live", and offering two ways out of a full-screen dialog is the
 *   chaos this feature exists to remove.
 *
 * `showInFolder` closes the updater and opens the sheet's folder with the sheet selected (024).
 */
export function UpdaterRowActions({
  row,
  teamId,
  permissions,
  storageKind = null,
  onChanged,
  onReveal,
  onHistory,
  onPublication,
  onConfigure,
  detail,
  onRename,
  onVideoCatalogs,
  onReinsert,
  reinsertNote,
  lockedReason
}: {
  row: CatalogRegistryRow;
  teamId: string;
  permissions: TeamPermissions;
  storageKind?: TeamAnalyticsStorage | null;
  onChanged: () => void;
  /** Close the dialog and show the sheet where it lives. */
  onReveal?: (row: CatalogRegistryRow) => void;
  onHistory?: () => void;
  onPublication?: () => void;
  /**
   * The details card (070, T025) — held by the row, so that the name opens the same card as the
   * menu does. Until 091's wave 2b brings its actions into the catalog's own card, this is the
   * one place Details, Tags, Note, Move, Tasks and Share live.
   */
  detail?: { open: boolean; setOpen: (open: boolean) => void };
  /** Where the item leads instead of the details card, when a caller has a card of its own. */
  onConfigure?: () => void;
  onRename?: () => void;
  /** The catalog's video and its other catalogs (070, T057): the way from the manager to them. */
  onVideoCatalogs?: () => void;
  /** 088: a new version of the catalog's video with other inserts, in its own window. */
  onReinsert?: () => void;
  /** What holds the catalog now, in a word («Оновлюється»): the item waits and says it. */
  reinsertNote?: string;
  /** The catalog is updating: its settings wait, and the menu says why (072, П5). */
  lockedReason?: string;
}) {
  const { t } = useI18n();
  const agentLock = useAgentLock();
  const [open, setOpen] = useState(false);
  /* The sheet's details card (070, T025), the one the explorer's pane shows, over the updater. */
  const [ownDetailOpen, setOwnDetailOpen] = useState(false);
  const detailOpen = detail?.open ?? ownDetailOpen;
  const setDetailOpen = detail?.setOpen ?? setOwnDetailOpen;
  /* 081: the catalog sheet editor, over the updater like the details card. */
  const [sheetOpen, setSheetOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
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
   * for good (owner, 2026-12-05). The menu said «До кошика» and the toast offered an Undo that
   * could only fail; the item now says what it does, and asks first.
   */
  const foreverDelete = isR2Space(teamId) && !detached;
  const feed = useCatalogFeedSpace(teamId);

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
    catalogSettingsReady: true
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
    spaceCatalog: foreverDelete,
    // «Copy link» on a catalog is the catalog's address, not the file's own link.
    catalogAddress: { url: row.sheetUrl, feed }
  });

  const plainList = useMaterialActionList(
    ref,
    context,
    {
      ...host.handlers,
      ...(detached ? { trash: () => setConfirmForget(true) } : {}),
      ...(onRename ? { rename: onRename } : {}),
      open: () => window.open(row.sheetUrl, '_blank', 'noopener,noreferrer'),
      detail: () => setDetailOpen(true),
      showInFolder: onReveal ? () => onReveal(row) : undefined
      // One inline — open the sheet — and the rest named in "…" (024, T131):
      // four unlabelled icons on every row of a list of catalogs was a toolbar
      // repeated forty times.
    },
    { maxInline: 0 }
  );
  const list = withActionLabel(plainList, 'copyLink', 'productCatalogCopyLink');

  /**
   * A catalog whose video link is already in it has nothing left to schedule (owner,
   * 2026-12-05): «When to add the video» is not offered for it, nor for a busy one (091).
   */
  const linksLive =
    !row.videoPublication ||
    row.videoPublication.jobState === 'published' ||
    row.videoPublication.blockedReason === 'legacy_adoption_required';

  const sheetNote =
    lockedReason ??
    (detached
      ? t('catalogSheetDetached')
      : row.videoPublication?.jobState && PUBLICATION_WRITING.has(row.videoPublication.jobState)
        ? t('catalogSheetPublishing')
        : undefined);

  /*
   * The menu holds what the row does not (091): four groups, the same for every row. An item of
   * the file's own registry is taken from the resolved list, so its availability and its lock
   * stay the registry's; the rest are the catalog's.
   */
  const registry = new Map<string, MenuItem>();
  for (const entry of materialMenuEntries(list, t, subject => agentLock.explain({ subject })))
    if (typeof entry === 'object' && 'id' in entry) registry.set(entry.id, entry);
  const pick = (id: string, label?: string): MenuItem[] => {
    const entry = registry.get(id);
    return entry ? [{ ...entry, icon: undefined, ...(label ? { label } : {}) }] : [];
  };
  const canAddVideo = Boolean(onPublication) && !lockedReason && !linksLive;
  const menuItems: MenuEntry[] = [
    ...pick('copyLink', t('productCatalogCopyLink')),
    ...(feed
      ? pick('download', t('catalogIconsDownloadSheet'))
      : [
          {
            id: 'open_sheet',
            label: t('catalogIconsOpenSheet'),
            onSelect: () => window.open(row.sheetUrl, '_blank', 'noopener,noreferrer')
          }
        ]),
    ...(onHistory
      ? [{ id: 'update-history', label: t('catalogUpdaterHistory'), onSelect: onHistory }]
      : []),
    'separator',
    {
      id: 'configure',
      label: t('catalogMenuCard'),
      ...(onConfigure ? { disabled: Boolean(lockedReason), note: lockedReason } : {}),
      onSelect: onConfigure ?? (() => setDetailOpen(true))
    },
    ...(permissions.edit
      ? [
          {
            id: 'edit_sheet',
            label: t('catalogSheetEdit'),
            disabled: Boolean(sheetNote),
            note: sheetNote,
            onSelect: () => setSheetOpen(true)
          }
        ]
      : []),
    ...(canAddVideo && onPublication
      ? [{ id: 'publication', label: t('catalogPublicationTitle'), onSelect: onPublication }]
      : []),
    ...(onReinsert
      ? [
          {
            id: 'reinsert',
            label: t('catalogReinsertAction'),
            disabled: Boolean(reinsertNote),
            note: reinsertNote,
            onSelect: onReinsert
          }
        ]
      : []),
    ...(onVideoCatalogs
      ? [
          {
            id: 'video-catalogs',
            label: t('catalogUpdaterVideoCatalogs'),
            onSelect: onVideoCatalogs
          }
        ]
      : []),
    'separator',
    ...pick('rename', t('catalogMenuRename')),
    ...pick('showInFolder', t('catalogMenuShowInFolder')),
    'separator',
    ...pick('trash', foreverDelete ? t('catalogVideoR2DeleteConfirm') : undefined)
  ];

  return (
    <div className="team-updater-row-actions">
      <IconButton
        ref={anchor}
        size="sm"
        variant="ghost"
        label={t('materialActionsFor', { name: row.name })}
        onClick={() => setOpen(true)}
      >
        <MoreHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
      <DropdownMenu
        open={open}
        anchor={anchor}
        onClose={() => setOpen(false)}
        label={t('materialActionsFor', { name: row.name })}
        placement="bottom-end"
        items={menuItems}
      />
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
      {sheetOpen && (
        <CatalogSheetEditor
          teamId={teamId}
          row={row}
          onClose={() => setSheetOpen(false)}
          onChanged={onChanged}
        />
      )}
      {detailOpen && (
        <MaterialDetailDialog
          nested
          material={{
            id: row.catalogId,
            teamId,
            name: row.name,
            // A catalog is a Google Sheet: a document, as the folder list calls it. In a space
            // on Soty storage it is a file of the space, and the card said «Google-документ».
            kind: isR2Space(teamId) ? 'other' : 'document',
            category: 'other',
            modifiedAt: row.lastUpdatedAt
          }}
          folderName={row.folderName}
          notes={feed ? <CatalogFeedAddress url={row.sheetUrl} /> : undefined}
          onClose={() => setDetailOpen(false)}
          actions={() => (
            <MaterialInlineActions list={withoutAction(list, 'detail')} name={row.name} />
          )}
        />
      )}
    </div>
  );
}
