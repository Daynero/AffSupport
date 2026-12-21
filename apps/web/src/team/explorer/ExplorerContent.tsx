import type { ComponentProps, KeyboardEventHandler, Ref } from 'react';
import { ContentGrid } from './ContentGrid';
import { ContentList } from './ContentList';
import { PendingUploads } from './PendingUploads';
import type { PendingView } from './pendingUploadState';

type GridProps = ComponentProps<typeof ContentGrid>;
type ListProps = ComponentProps<typeof ContentList>;

/* What the grid and the list are given alike; the rest is only one of them's. */
export type ExplorerContentProps = {
  contentRef: Ref<HTMLDivElement>;
  onKeyDown: KeyboardEventHandler<HTMLDivElement>;
  selectedId: string | null;
  view: 'grid' | 'list' | string;
  shared: Omit<GridProps, 'companionRows'>;
  grid: Pick<GridProps, 'companionRows'>;
  list: Pick<
    ListProps,
    'companionCounts' | 'openedCompanions' | 'onToggleCompanions' | 'sort' | 'onSortChange'
  >;
  /** Uploads on their way into this folder, drawn above its rows (090, FR-024). */
  pending?: readonly PendingView[];
};

export function ExplorerContent({
  contentRef,
  onKeyDown,
  selectedId,
  view,
  shared,
  grid,
  list,
  pending = []
}: ExplorerContentProps) {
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
