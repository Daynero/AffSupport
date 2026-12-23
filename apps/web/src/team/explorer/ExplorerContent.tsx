import type { ComponentProps, KeyboardEventHandler, Ref } from 'react';
import type { TeamMaterialRow } from '@video-compressor/shared';
import type { FolderPickerClient } from '../catalog/FolderPicker';
import { usePublishPreviewNeighbors } from '../preview/previewNeighbors';
import { ContentGrid } from './ContentGrid';
import { useExplorer } from './ExplorerProvider';
import { ContentList } from './ContentList';
import { PendingUploads } from './PendingUploads';
import type { PendingView } from './pendingUploadState';

const NO_ROWS: readonly TeamMaterialRow[] = [];

type GridProps = ComponentProps<typeof ContentGrid>;
type ListProps = ComponentProps<typeof ContentList>;

/* What the grid and the list are given alike; the rest is only one of them's. */
export type ExplorerContentProps = {
  contentRef: Ref<HTMLDivElement>;
  onKeyDown: KeyboardEventHandler<HTMLDivElement>;
  selectedId: string | null;
  view: 'grid' | 'list' | string;
  shared: Omit<GridProps, 'companionRows' | 'partialId'>;
  grid: Pick<GridProps, 'companionRows' | 'partialId'>;
  list: Pick<
    ListProps,
    | 'companionCounts'
    | 'partialId'
    | 'openedCompanions'
    | 'onToggleCompanions'
    | 'sort'
    | 'onSortChange'
  >;
  /** Uploads on their way into this folder, drawn above its rows (090, FR-024). */
  pending?: readonly PendingView[];
  /** The viewer's «…» menu reads the folder tree through this (090, FR-035). */
  browseClient: FolderPickerClient;
  /** The viewer stepped to another file; the address follows. */
  onStepItem: (materialId: string) => void;
};

export function ExplorerContent({
  contentRef,
  onKeyDown,
  selectedId,
  view,
  shared,
  grid,
  list,
  pending = [],
  browseClient,
  onStepItem
}: ExplorerContentProps) {
  /* This is the folder as the screen shows it, after sorting and with every loaded page, so the
     viewer steps in the order of the tiles. Search results never come through here: they have no
     folder to walk (090, FR-035). */
  const { teamId } = useExplorer();
  usePublishPreviewNeighbors({
    teamId,
    rows: shared.rows ?? NO_ROWS,
    browseClient,
    onChanged: () => void shared.page.reload(),
    onStepped: onStepItem
  });
  return (
    <div
      ref={contentRef}
      className="team-explorer-content-keys"
      tabIndex={0}
      role="presentation"
      data-rows={shared.page.rows.length}
      data-selected={selectedId ?? ''}
      onKeyDown={onKeyDown}
    >
      <PendingUploads items={pending} />
      {/* A folder with nothing yet and files coming is not "empty": only their rows stand. */}
      {pending.length > 0 && shared.page.rows.length === 0 ? null : view === 'grid' ? (
        <ContentGrid {...shared} {...grid} />
      ) : (
        <ContentList {...shared} {...list} />
      )}
    </div>
  );
}
