/**
 * The windows a montage's files and folders are chosen in. They are the space's own pickers;
 * this only says which one is open, what it offers, and what the choice is for.
 */

import { useEffect, useRef, useState, type RefObject } from 'react';
import { teamApi } from '../api/team';
import { useI18n, type TranslationKey } from '../i18n';
import type { Picked } from '../studio/montage/types';
import { FolderPicker } from '../team/catalog/FolderPicker';
import { TaskAttachmentPicker } from '../team/tasks/TaskAttachmentPicker';
import { isClipRow } from './job';
import { scanLibraryTree, type LibraryScan } from './library';
import { libraryClient } from './useRecipe';

export type Picking = 'video' | 'folder' | 'hook' | 'music' | 'destination';

const FOLDER_TITLES: Record<Exclude<Picking, 'video'>, TranslationKey> = {
  folder: 'insertsFolders',
  hook: 'insertsHookFolderLabel',
  music: 'insertsMusic',
  destination: 'insertsDestination'
};

export interface PickersProps {
  teamId: string;
  /** Opens the video's window; the folders' one is open while `picking` names it. */
  openVideo: RefObject<(() => void) | null>;
  picking: Exclude<Picking, 'video'> | null;
  /** The tool replaces the inserts of a finished video: the video is «Finished video», not «Main». */
  replacing?: boolean;
  onClose(): void;
  onVideo(video: Picked): void;
  /** `scan`: what was counted under the folder while it was being looked at, if it was. */
  onFolder(what: Exclude<Picking, 'video'>, folder: Picked, scan: LibraryScan | null): void;
}

export function Pickers({
  teamId,
  openVideo,
  picking,
  replacing = false,
  onClose,
  onVideo,
  onFolder
}: PickersProps) {
  const { t } = useI18n();
  const scans = useRef(new Map<string, LibraryScan>());
  return (
    <>
      <TaskAttachmentPicker
        teamId={teamId}
        attachedMaterialIds={NOTHING}
        single
        nested={false}
        showVideoDetails
        accept={isVideo}
        title={t(replacing ? 'reinsertVideoTitle' : 'insertsVoiceover')}
        confirmLabel={() => t('insertsPick')}
        onAdd={([video]) => video && onVideo({ id: video.id, name: video.name })}
        trigger={open => <Opener open={open} into={openVideo} />}
      />
      {picking && (
        <FolderPicker
          teamId={teamId}
          client={teamApi}
          title={t(FOLDER_TITLES[picking])}
          allowRoot={picking === 'destination'}
          describeFolder={
            picking === 'folder'
              ? root => <Found key={root.id} teamId={teamId} root={root} scans={scans.current} />
              : undefined
          }
          onClose={() => {
            scans.current.clear();
            onClose();
          }}
          onSelect={folder => {
            const scan = scans.current.get(folder.id) ?? null;
            scans.current.clear();
            onFolder(picking, { id: folder.id, name: folder.name }, scan);
          }}
        />
      )}
    </>
  );
}

const NOTHING: ReadonlySet<string> = new Set();
const isVideo = (material: { category?: string | null }) => material.category === 'video';

/** The picker opens from where the person presses (the panel, the empty picture), not here. */
function Opener({ open, into }: { open(): void; into: RefObject<(() => void) | null> }) {
  useEffect(() => {
    into.current = open;
    return () => {
      into.current = null;
    };
  });
  return null;
}

/** How many clips are under the folder being looked at, so it is not chosen blind. */
function Found({
  teamId,
  root,
  scans
}: {
  teamId: string;
  root: Picked;
  scans: Map<string, LibraryScan>;
}) {
  const { t } = useI18n();
  const { id, name } = root;
  const [scan, setScan] = useState<LibraryScan | null | undefined>(() => scans.get(id));
  useEffect(() => {
    if (scans.has(id)) return;
    const controller = new AbortController();
    // Folders are walked through quickly; only the one the person stops at is counted.
    const timer = setTimeout(
      () =>
        void scanLibraryTree({
          client: libraryClient,
          teamId,
          root: { id, name },
          accept: isClipRow,
          signal: controller.signal
        }).then(
          found => {
            if (controller.signal.aborted) return;
            scans.set(id, found);
            setScan(found);
          },
          () => {
            if (!controller.signal.aborted) setScan(null);
          }
        ),
      250
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [teamId, id, name, scans]);
  return (
    <span role="status">
      {scan === undefined
        ? t('studioScanning')
        : scan === null
          ? t('studioScanFailed')
          : t('insertsScanFound', {
              folders: scan.groups.length,
              clips: scan.groups.reduce((sum, group) => sum + group.clips, 0)
            })}
    </span>
  );
}
