import { useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { DropdownMenu, IconButton, type MenuEntry, type MenuItem } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import type { TeamAnalyticsStorage, TeamPermissions } from '@video-compressor/shared';
import type { CatalogRegistryRow } from '../../api/team';
import { CatalogSheetEditor } from './CatalogSheetEditor';
import { useCatalogFileActions } from './useCatalogFileActions';

/**
 * Whether the catalog's video link is still to be added (owner, 2026-12-05): one that is already
 * in it has nothing left to schedule, so «When to add the video» is not offered for it (091).
 */
export function catalogVideoLinkPending(row: CatalogRegistryRow): boolean {
  return !(
    !row.videoPublication ||
    row.videoPublication.jobState === 'published' ||
    row.videoPublication.blockedReason === 'legacy_adoption_required'
  );
}

/** 081: video publication states that write the catalog's sheet now. */
const PUBLICATION_WRITING = new Set([
  'preparing',
  'applying',
  'verifying',
  'unknown',
  'cancel_requested'
]);

/**
 * A catalog in the updater's list is a file like any other (024): its menu is the file's actions
 * (`useCatalogFileActions`) with the catalog's own, in four groups the same for every row (091).
 * «Catalog card» opens the catalog's one card; the card holds what the old details card held.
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
  /** Opens the catalog's card. */
  onConfigure: () => void;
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
  const [open, setOpen] = useState(false);
  /* 081: the catalog sheet editor, over the updater. */
  const [sheetOpen, setSheetOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const { entries, feed, detached, dialogs } = useCatalogFileActions({
    row,
    teamId,
    permissions,
    storageKind,
    onChanged,
    onReveal,
    onRename
  });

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
  const pick = (id: string, label?: string): MenuItem[] => {
    const entry = entries.get(id);
    return entry ? [{ ...entry, icon: undefined, ...(label ? { label } : {}) }] : [];
  };
  const canAddVideo = Boolean(onPublication) && !lockedReason && catalogVideoLinkPending(row);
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
      onSelect: onConfigure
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
    ...pick('trash', t('catalogMenuDelete'))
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
      {dialogs}
      {sheetOpen && (
        <CatalogSheetEditor
          teamId={teamId}
          row={row}
          onClose={() => setSheetOpen(false)}
          onChanged={onChanged}
        />
      )}
    </div>
  );
}
