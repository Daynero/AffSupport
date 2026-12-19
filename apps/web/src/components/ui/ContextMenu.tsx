import { createPortal } from 'react-dom';
import { useRef } from 'react';
import { DropdownMenu, type DropdownMenuProps } from './Overlay';

export interface ContextMenuProps extends Pick<
  DropdownMenuProps,
  'items' | 'label' | 'minWidth' | 'className'
> {
  /** Where the pointer was, in client coordinates; null while the menu is closed. */
  at: { x: number; y: number } | null;
  onClose: () => void;
}

/**
 * A menu that opens at a point: what a right-click or Shift+F10 asks for, over anything.
 *
 * The menu's placement already knows how to keep itself on screen from an element's rect, and
 * a point is a rect with no width, so a zero-size anchor is parked where the pointer was. It
 * lives in the page's own coordinates, under the body: the placement measures its anchor from
 * an offset parent, and a fixed point has none (the menu opened at the top of the window, far
 * from the click); inside a transformed tile it would also move.
 */
export function ContextMenu({ at, onClose, ...menu }: ContextMenuProps) {
  const point = useRef<HTMLSpanElement>(null);
  return (
    <>
      {at &&
        createPortal(
          <span
            ref={point}
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: at.x + window.scrollX,
              top: at.y + window.scrollY,
              width: 0,
              height: 0
            }}
          />,
          document.body
        )}
      <DropdownMenu
        {...menu}
        open={at !== null}
        onClose={onClose}
        anchor={point}
        placement="bottom-start"
      />
    </>
  );
}
