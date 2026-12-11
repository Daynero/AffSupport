/**
 * One slot's pool of pictures, as the space's settings show it (030).
 *
 * The pictures of a space are not on anybody's computer: they are files and folders of the
 * space, chosen with the same pickers the tasks and the catalog use, and the server says what
 * each source is worth right now — how many pictures it gives, which were skipped and why,
 * whether it is still there at all. Nothing here uploads anything anywhere.
 *
 * A space on Soty storage (R2) has no Drive, so its pool never speaks of one (owner,
 * 2026-12-04): the server does not answer the Drive states there (20261226950000), and should
 * one arrive all the same it reads as plainly unavailable.
 */

import { useState } from 'react';
import { Folder, Image, X } from 'lucide-react';
import type {
  RestitchPoolSummary,
  RestitchSlot,
  RestitchSource,
  RestitchSourceInput,
  StorageBackend
} from '@video-compressor/shared';
import type { TeamMaterialSummary } from '../../api/team';
import { Alert, Badge, Button, FadeImage, IconButton } from '../../components/ui/index';
import { ICON_STROKE } from '../../components/icons';
import { useToasts } from '../../components/toast';
import { useI18n, type TranslationKey } from '../../i18n';
import { FolderPicker, type FolderPickerClient } from '../catalog/FolderPicker';
import {
  TaskAttachmentPicker,
  type TaskAttachmentPickerClient
} from '../tasks/TaskAttachmentPicker';
import { MaterialTagChips } from '../labels/MaterialTagChips';

export type RestitchSourcePoolClient = Pick<TaskAttachmentPickerClient, 'listMaterials'> &
  Partial<Pick<TaskAttachmentPickerClient, 'searchCatalog'>>;

const AVAILABILITY_KEYS: Record<RestitchSource['availability'], TranslationKey | null> = {
  available: null,
  trashed: 'teamRestitchSourceTrashed',
  missing: 'teamRestitchSourceMissing',
  out_of_root: 'teamRestitchSourceOutOfRoot',
  unsupported: 'teamRestitchSourceUnsupported',
  pending: 'teamRestitchSourcePending',
  disconnected: 'teamRestitchSourceDisconnected'
};

/** The states that only a Drive space has; an R2 space says none of them. */
const DRIVE_ONLY: ReadonlySet<RestitchSource['availability']> = new Set([
  'out_of_root',
  'pending',
  'disconnected'
]);

function availabilityKey(
  availability: RestitchSource['availability'],
  storage?: StorageBackend
): TranslationKey | null {
  if (storage === 'r2' && DRIVE_ONLY.has(availability)) return 'teamRestitchSourceUnavailable';
  return AVAILABILITY_KEYS[availability];
}

/** What the server stores back when a source is kept: its reference, never its bytes. */
function inputOf(source: RestitchSource): RestitchSourceInput {
  if (source.materialId) return { materialId: source.materialId };
  return { driveFileId: source.driveFileId ?? '', kind: 'folder' };
}

export function RestitchSourcePool({
  teamId,
  slot,
  pool,
  editable,
  client,
  onChange,
  thumbnailFor,
  folderCoverFor,
  builtin,
  storage,
  allRefused = false
}: {
  teamId: string;
  slot: RestitchSlot;
  pool: RestitchPoolSummary;
  /** False for a member reading the owner's pools, and while a save is running. */
  editable: boolean;
  /** Absent when the space's catalog cannot be browsed from here; the pickers are then hidden. */
  client?: RestitchSourcePoolClient;
  onChange: (slot: RestitchSlot, items: RestitchSourceInput[]) => void;
  /** A file's thumbnail, when the explorer's thumbnail session is at hand (071). */
  thumbnailFor?: (materialId: string) => string | null;
  /**
   * A folder's face (owner 2026-12-07): its first picture's thumbnail; null when it has none to
   * show (the folder glyph stays); undefined while it is being read, when the tile stays a plain
   * ground rather than show a glyph that would then flip to a picture.
   */
  folderCoverFor?: (folderMaterialId: string) => string | null | undefined;
  /**
   * Soty's standard picture, when it stands in for this slot (071): shown as the slot's one
   * tile, so "nothing chosen" reads as "this is what will be used" rather than as a gap.
   */
  builtin?: { picture: string; label: string } | null;
  /** Where the space keeps its files (see the head of this file). */
  storage?: StorageBackend;
  /**
   * Every picture of the pool is one Soty on this computer could not read (20261231943000): no
   * video can be made from it, so the pool says what to do.
   */
  allRefused?: boolean;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const [pickingFolder, setPickingFolder] = useState(false);
  const current = pool.sources.map(inputOf);
  const unavailable = pool.sources.filter(source => source.availability !== 'available').length;
  const skipped = pool.sources.reduce(
    (sum, source) => sum + source.skipped.format + source.skipped.size + source.skipped.animated,
    0
  );
  // Two sources that give the same picture: a file inside a chosen folder, or the same bytes
  // under two names. The pool counts the picture once; the person is told why the sum differs.
  const overlap =
    pool.sources.reduce((sum, source) => sum + source.imageCount, 0) > pool.eligibleCount;

  return (
    <div className={`team-restitch-pool team-restitch-pool-${slot}`} data-state={pool.state}>
      <p className="team-inline-note" role="status">
        {pool.state === 'empty'
          ? pool.sources.length === 0
            ? t('teamRestitchPoolNone')
            : t('teamRestitchPoolEmpty')
          : t('teamRestitchPoolEligible', { count: pool.eligibleCount })}
        {pool.state === 'partial' && ` ${t('teamRestitchPoolPartial', { count: unavailable })}`}
        {skipped > 0 && ` ${t('teamRestitchPoolSkipped', { count: skipped })}`}
        {overlap && ` ${t('teamRestitchPoolOverlap')}`}
        {pool.overLimit && ` ${t('teamRestitchPoolOverLimit')}`}
      </p>
      {allRefused && <Alert color="warning">{t('teamRestitchPoolAllRefused')}</Alert>}
      {(pool.sources.length > 0 || builtin) && (
        <ul className="team-restitch-tiles">
          {builtin && pool.sources.length === 0 && (
            <li className="team-restitch-tile is-builtin">
              <span className="team-restitch-tile-picture">
                <FadeImage src={builtin.picture} alt="" />
              </span>
              <span className="team-restitch-tile-name">{builtin.label}</span>
            </li>
          )}
          {pool.sources.map(source => {
            const key = source.materialId ?? source.driveFileId ?? source.name;
            const reason = availabilityKey(source.availability, storage);
            const skippedHere =
              source.skipped.format + source.skipped.size + source.skipped.animated;
            const usable = Boolean(source.materialId) && source.availability === 'available';
            const cover =
              source.kind === 'folder' && usable && folderCoverFor
                ? folderCoverFor(source.materialId as string)
                : null;
            const thumbnail =
              source.kind === 'file' && usable
                ? (thumbnailFor?.(source.materialId as string) ?? null)
                : (cover ?? null);
            return (
              <li key={key} className="team-restitch-tile" data-availability={source.availability}>
                <span className="team-restitch-tile-picture">
                  {thumbnail ? (
                    <FadeImage src={thumbnail} alt="" />
                  ) : cover === undefined ? null : source.kind === 'folder' ? (
                    <Folder size={20} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  ) : (
                    <Image size={20} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  )}
                  {source.kind === 'folder' && !reason && (
                    <span className="team-restitch-tile-count" aria-hidden="true">
                      {source.imageCount}
                    </span>
                  )}
                </span>
                <span className="team-restitch-tile-name" title={source.name}>
                  {source.name}
                </span>
                {source.materialId && (
                  <MaterialTagChips teamId={teamId} materialId={source.materialId} limit={1} />
                )}
                {reason ? (
                  <Badge color="warning" variant="soft">
                    {t(reason)}
                  </Badge>
                ) : (
                  source.kind === 'folder' && (
                    <small>
                      {t('productCatalogImagesInFolder', { count: source.imageCount })}
                      {skippedHere > 0 &&
                        ` · ${t('teamRestitchSourceSkipped', {
                          format: source.skipped.format,
                          size: source.skipped.size,
                          animated: source.skipped.animated
                        })}`}
                    </small>
                  )
                )}
                {editable && (
                  <IconButton
                    className="team-restitch-tile-remove"
                    title=""
                    size="xs"
                    variant="soft"
                    label={t('productCatalogImagesRemove', { name: source.name })}
                    onClick={() =>
                      onChange(
                        slot,
                        current.filter((_, index) => pool.sources[index] !== source)
                      )
                    }
                  >
                    <X aria-hidden="true" />
                  </IconButton>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {editable && client && (
        <div className="settings-section-actions">
          <TaskAttachmentPicker
            teamId={teamId}
            client={client as TaskAttachmentPickerClient}
            attachedMaterialIds={
              new Set(
                pool.sources
                  .filter(source => source.kind === 'file' && source.materialId)
                  .map(source => source.materialId as string)
              )
            }
            accept={(material: TeamMaterialSummary) => material.category === 'image'}
            title={t('teamRestitchPickTitle')}
            confirmLabel={count => t('productCatalogImagesPickConfirm', { count })}
            trigger={open => (
              <Button type="button" variant="secondary" onClick={open}>
                <Image size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
                {t('teamRestitchAddFiles')}
              </Button>
            )}
            onAdd={picked =>
              onChange(slot, [...current, ...picked.map(item => ({ materialId: item.id }))])
            }
          />
          <Button type="button" variant="secondary" onClick={() => setPickingFolder(true)}>
            <Folder size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
            {t('teamRestitchAddFolder')}
          </Button>
        </div>
      )}
      {pickingFolder && client && (
        <FolderPicker
          teamId={teamId}
          client={client as FolderPickerClient}
          title={t('teamRestitchPickFolder')}
          nested
          selectionId="material"
          onClose={() => setPickingFolder(false)}
          onSelect={folder => {
            setPickingFolder(false);
            if (folder.id === 'root') {
              push({ tone: 'error', text: t('productCatalogImagesRootRefused') });
              return;
            }
            onChange(slot, [...current, { materialId: folder.id }]);
          }}
        />
      )}
    </div>
  );
}
