import {
  type CSSProperties,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
  type Ref
} from 'react';
import { X } from 'lucide-react';
import { leaveCopy } from '../../lib/auto-crossfade';
import { ICON_SIZE, ICON_STROKE } from '../icons';
import { IconButton } from './Button';
import { Splitter } from './Splitter';
import type { SidePanelSize } from './useSidePanelWidth';

/**
 * The panel beside a list: what was pressed, in full, without leaving the list.
 *
 * It stands in the layout and not over it, so the list stays in use: a press on another row, or
 * an arrow, changes what the panel shows and the panel itself does not move. Its left edge moves
 * (`Splitter`): the pointer, the arrows, a double click for the usual width.
 *
 * The section owns what is open and what is in it. The panel owns the frame, the head, the
 * scroll, the edge, Escape and the focus on the way out. On a phone it is the whole screen.
 */
export interface SidePanelProps {
  /** What the panel is, for a reader. */
  label: string;
  /** The head's words: what kind of thing is open. */
  title: ReactNode;
  /** Beside the title, before the close button. */
  actions?: ReactNode;
  closeLabel: string;
  /** What the edge changes, for a reader. */
  widthLabel: string;
  size: SidePanelSize;
  onClose: () => void;
  /** Where the focus goes when the panel is closed: the row it was opened from. */
  returnFocus?: () => HTMLElement | null | undefined;
  /** Stands under the scroll and does not move with it. */
  footer?: ReactNode;
  bodyRef?: Ref<HTMLDivElement>;
  className?: string;
  children: ReactNode;
}

// Marked pure: the inventory names this module, and a page without the panel does not load it.
const InsideSidePanel = /* @__PURE__ */ createContext(false);

/** Whether this is drawn in the side panel, whose frame and head it then does without. */
export function useInsideSidePanel(): boolean {
  return useContext(InsideSidePanel);
}

const OVERLAYS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
const FIELDS = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

const onScreen = (node: Element) => node.getClientRects().length > 0;

export function SidePanel({
  label,
  title,
  actions,
  closeLabel,
  widthLabel,
  size,
  onClose,
  returnFocus,
  footer,
  bodyRef,
  className,
  children
}: SidePanelProps) {
  const panel = useRef<HTMLElement | null>(null);
  const attach = useCallback((node: HTMLElement | null) => {
    panel.current = node;
    if (!node) return;
    return () => {
      panel.current = null;
      leaveCopy(node, 'is-leaving');
    };
  }, []);

  const latest = useRef({ onClose, returnFocus });
  latest.current = { onClose, returnFocus };
  const close = useCallback(() => {
    const target = latest.current.returnFocus?.();
    latest.current.onClose();
    target?.focus({ preventScroll: true });
  }, []);

  /* Heard before the list hears it: Escape puts the panel away first and lets go of the
     selection only when there is no panel. A menu or a window that is open is nearer than the
     panel, and a field's Escape is the field's. */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (!panel.current || !onScreen(panel.current)) return;
      if (event.target instanceof Element && event.target.closest(FIELDS)) return;
      if ([...document.querySelectorAll(OVERLAYS)].some(onScreen)) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [close]);

  return (
    <aside
      ref={attach}
      className={['ui-side-panel', className].filter(Boolean).join(' ')}
      aria-label={label}
      style={{ '--side-panel-width': `${size.width}px` } as CSSProperties}
    >
      <Splitter
        className="ui-side-panel-edge"
        label={widthLabel}
        side="end"
        value={size.width}
        min={size.min}
        max={size.max}
        onChange={size.onChange}
        onChangeEnd={size.onChangeEnd}
        onReset={size.reset}
      />
      <div className="ui-side-panel-head">
        <div className="ui-side-panel-title">{title}</div>
        {actions}
        <IconButton size="sm" variant="ghost" label={closeLabel} onClick={close}>
          <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </div>
      <div ref={bodyRef} className="ui-side-panel-body">
        <InsideSidePanel.Provider value>{children}</InsideSidePanel.Provider>
      </div>
      {footer && <div className="ui-side-panel-foot">{footer}</div>}
    </aside>
  );
}
