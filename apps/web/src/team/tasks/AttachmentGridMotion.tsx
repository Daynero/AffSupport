import { useLayoutEffect, useRef, type RefObject } from 'react';
import { leaveCopy } from '../../lib/auto-crossfade';
import { BeforeChange } from '../../lib/before-change';
import { moveFromPlaces, rememberPlaces } from '../../lib/layout-move';

const TILE = '.team-task-attachment:not([data-auto-ghost])';

/** Once in, it is a tile like the rest: the mark left on would play the arrival again. */
const settle = ({ target, currentTarget }: Event) => {
  if (target === currentTarget) (target as Element).removeAttribute('data-arrived');
};

/**
 * A file joining a task, or leaving it, is seen to do so.
 *
 * The tile was there, or gone, in one frame, and in the same frame «Add from the space» and
 * every tile after it stood a cell away. Now the new tile fades in, the one taken off fades out
 * as a copy, and the rest travel to their cells. The tiles themselves are never remounted, and
 * the first load — placeholders giving way to files — is not a file joining: it is left alone.
 *
 * `add` is the grid's own last cell, which is how the grid is found.
 */
export function AttachmentGridMotion({
  ids,
  uploads = '',
  add
}: {
  ids: ReadonlySet<string>;
  /** The files on their way up, by name of their own: their tiles take cells as well. */
  uploads?: string;
  add: RefObject<HTMLElement | null>;
}) {
  // By the files, not the set: a quiet re-read makes a new set of the same ones.
  const files = `${[...ids].join()}|${uploads}`;
  const before = useRef<Element[] | null>(null);

  const remember = () => {
    const grid = add.current!.parentElement!;
    if (grid.querySelector('.is-placeholder')) return;
    before.current = [...grid.children];
    rememberPlaces(grid, `${TILE}, .team-task-attachment-add`);
    for (const tile of grid.querySelectorAll<HTMLElement>(TILE))
      // An upload's tile has no file yet, and leaves no copy: its file takes the cell.
      if (tile.dataset.attached && !ids.has(tile.dataset.attached)) leaveCopy(tile, 'is-leaving');
  };

  useLayoutEffect(() => {
    const known = before.current;
    if (!known) return;
    before.current = null;
    const grid = add.current!.parentElement!;
    // An upload that is done gives its cell to the file: that cell was never empty, so the file
    // does not fade in from nothing there.
    let handed = known.filter(
      tile => tile.classList.contains('is-uploading') && !tile.isConnected
    ).length;
    // An attribute, not a class: React writes the class when a draft becomes the attachment.
    for (const tile of grid.children)
      if (!known.includes(tile) && handed-- <= 0) {
        tile.setAttribute('data-arrived', '');
        tile.addEventListener('animationend', settle);
      }
    moveFromPlaces(grid);
  }, [files, add]);

  return <BeforeChange of={files} run={remember} />;
}
