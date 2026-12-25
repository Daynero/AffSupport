import { createPortal } from 'react-dom';
import { popupHost } from '../../lib/layerHost';
import { useRef } from 'react';
import { DropdownMenu, type DropdownMenuProps } from './Overlay';

export interface ContextMenuProps extends Pick<
  DropdownMenuProps,
  'items' | 'label' | 'minWidth' | 'className' | 'placement'
> {
  /** Where the pointer was, in client coordinates; null while the menu is closed. */
  at: { x: number; y: number } | null;
  onClose: () => void;
}

/**
 * A menu that opens at a point: what a right-click or Shift+F10 asks for, over anything.
 *
 * It opens beside the point (`end-top`), not under it: under a point near the bottom of the
 * window a menu flips up and is cut by the header, where beside it the menu slides along the
 * edge and may use the window's whole height (090). The library flips it to the left when the
 * right has no room.
 *
 * The menu's placement already knows how to keep itself on screen from an element's rect, and
 * a point is a rect with no width, so a zero-size anchor is parked where the pointer was. It
 * lives in the page's own coordinates, under the body: the placement measures its anchor from
 * an offset parent, and a fixed point has none (the menu opened at the top of the window, far
 * from the click); inside a transformed tile it would also move.
 */
export function ContextMenu({ at, onClose, placement = 'end-top', ...menu }: ContextMenuProps) {
  const point = useRef<HTMLSpanElement>(null);
  const host = at ? popupHost() : null;
  // On the full screen the page behind may stay scrolled, and the element in front does not move.
  const page = host?.parentElement === document.body;
  return (
    <>
      {at &&
        host &&
        createPortal(
          <span
            ref={point}
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: at.x + (page ? window.scrollX : 0),
              top: at.y + (page ? window.scrollY : 0),
              width: 0,
              height: 0
            }}
          />,
          host
        )}
      <DropdownMenu
        {...menu}
        open={at !== null}
        onClose={onClose}
        anchor={point}
        placement={placement}
      />
    </>
  );
}
