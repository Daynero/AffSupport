/**
 * The files of a pool put in order by hand (102): dragged by the picture, held first on a touch
 * screen so that the page still scrolls, or moved with Alt and an arrow from the keyboard.
 */

import '../../../styles/restitch-levels.lazy.css';
import { useMemo, useRef, type KeyboardEvent } from 'react';
import {
  Accessibility,
  PointerActivationConstraints,
  PointerSensor,
  type DragEndEvent
} from '@dnd-kit/dom';
import { DragDropProvider } from '@dnd-kit/react';
import { isSortable, useSortable } from '@dnd-kit/react/sortable';
import { useI18n } from '../../../i18n';
import { motionMs } from '../../space-folder/lingering';
import type { RestitchArrange, RestitchTileProps } from '../RestitchSourcePool';

const sensors = [
  PointerSensor.configure({
    activationConstraints: event =>
      event.pointerType === 'touch'
        ? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })]
        : [new PointerActivationConstraints.Distance({ value: 4 })]
  })
];

const List: RestitchArrange['List'] = ({ onMove, children }) => (
  <DragDropProvider
    sensors={sensors}
    // Its words are English and name ids; the place of a file is said by the file itself.
    plugins={defaults => defaults.filter(plugin => plugin !== Accessibility)}
    onDragEnd={(event: DragEndEvent) => {
      const { source } = event.operation;
      if (event.canceled || !isSortable(source)) return;
      if (source.initialIndex !== source.index) onMove(source.initialIndex, source.index);
    }}
  >
    {children}
  </DragDropProvider>
);

function Tile({
  id,
  index,
  total,
  name,
  availability,
  picture,
  movable,
  onMove,
  children
}: RestitchTileProps) {
  const { t } = useI18n();
  const duration = useMemo(() => motionMs('--motion-base'), []);
  const { ref, handleRef, isDragging } = useSortable({
    id,
    index,
    disabled: !movable,
    transition: { duration }
  });
  const handle = useRef<HTMLButtonElement | null>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    if (!movable || !event.altKey) return;
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (!step) return;
    event.preventDefault();
    const to = index + step;
    if (to < 0 || to >= total) return;
    onMove(index, to);
    // The moved tile leaves the page for a moment, and the focus with it.
    requestAnimationFrame(() => handle.current?.focus());
  };
  return (
    <li
      ref={ref}
      className="team-restitch-tile is-movable"
      data-availability={availability}
      data-dragging={isDragging || undefined}
    >
      <button
        type="button"
        ref={element => {
          handle.current = element;
          handleRef(element);
        }}
        className="team-restitch-tile-picture"
        aria-label={t('crewRestitchPlace', { name, place: index + 1, total })}
        aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
        onKeyDown={onKeyDown}
      >
        {picture}
      </button>
      {children}
    </li>
  );
}

export const sortableTiles: RestitchArrange = { List, Tile };
