import type { ComponentProps, KeyboardEventHandler, Ref } from 'react';
import { ContentGrid } from './ContentGrid';
import { ContentList } from './ContentList';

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
};

export function ExplorerContent({
  contentRef,
  onKeyDown,
  selectedId,
  view,
  shared,
  grid,
  list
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
      {view === 'grid' ? (
        <ContentGrid {...shared} {...grid} />
      ) : (
        <ContentList {...shared} {...list} />
      )}
    </div>
  );
}
