import {
  type CSSProperties,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type Ref
} from 'react';
import { X } from 'lucide-react';
import { crossfadePart, leaveCopy } from '../../lib/auto-crossfade';
import { BeforeChange } from '../../lib/before-change';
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
  /** Left out by a panel that is always there: no close button, and Escape is not its. */
  onClose?: () => void;
  /** Where the focus goes when the panel is closed: the row it was opened from. */
  returnFocus?: () => HTMLElement | null | undefined;
  /** Stands under the scroll and does not move with it. */
  footer?: ReactNode;
  /**
   * Which item is shown. Another one dissolves into its place while the frame stands still. Left
   * out by a section whose content does that itself.
   */
  shows?: string;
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

/** What a section draws into the panel through a portal is in the panel too. */
export function SidePanelContent({ children }: { children: ReactNode }) {
  return <InsideSidePanel.Provider value>{children}</InsideSidePanel.Provider>;
}

const OVERLAYS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
const FIELDS = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/** A width that changes by less than this is a step of a move and is not drawn as one. */
const SEEN_RESIZE = 24;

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
  shows,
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
      leaveCopy(node, 'is-leaving', { sheet: true });
    };
  }, []);

  const latest = useRef({ onClose, returnFocus, size });
  latest.current = { onClose, returnFocus, size };
  const swap = useCallback(() => {
    const body = panel.current?.querySelector<HTMLElement>('.ui-side-panel-body');
    crossfadePart(body, { keep: true });
    // Another item is read from its start: its name first, not where the last one was left.
    if (body) body.scrollTop = 0;
  }, []);

  /* A width that is not under the hand — a double click, a key, a narrower window — flows: the
     old panel dissolves as its edge draws in, the new one opens from where the edge stood. */
  const widthBefore = useRef(0);
  const beforeWidth = useCallback(() => {
    const node = panel.current;
    const { dragging, width } = latest.current.size;
    if (!node || dragging) return;
    const from = node.getBoundingClientRect().width;
    if (Math.abs(width - from) < SEEN_RESIZE) return;
    widthBefore.current = from;
    leaveCopy(node, 'is-resizing');
  }, []);
  useLayoutEffect(() => {
    const from = widthBefore.current;
    widthBefore.current = 0;
    const node = panel.current;
    if (!from || !node) return;
    const grown = node.getBoundingClientRect().width - from;
    node.style.setProperty('--side-panel-grown', `${Math.max(0, grown)}px`);
    node.classList.remove('is-resized');
    void node.offsetWidth;
    node.classList.add('is-resized');
  }, [size.width]);

  const close = useCallback(() => {
    const target = latest.current.returnFocus?.();
    latest.current.onClose?.();
    target?.focus({ preventScroll: true });
  }, []);

  /* Heard before the list hears it: Escape puts the panel away first and lets go of the
     selection only when there is no panel. A menu or a window that is open is nearer than the
     panel. In a field of the panel the field hears it first — a list lets go of its options, a
     name goes back — and what it does not take closes the panel; a field elsewhere keeps it. */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !latest.current.onClose) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (!panel.current || !onScreen(panel.current)) return;
      const field = event.target instanceof Element ? event.target.closest(FIELDS) : null;
      if (field && (event.eventPhase === Event.CAPTURING_PHASE || !panel.current.contains(field)))
        return;
      if ([...document.querySelectorAll(OVERLAYS)].some(onScreen)) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [close]);

  return (
    <aside
      ref={attach}
      className={['ui-side-panel', className].filter(Boolean).join(' ')}
      aria-label={label}
      // Text pressed and drawn over here is being selected, not the board's cards.
      data-no-marquee=""
      style={{ '--side-panel-width': `${size.width}px` } as CSSProperties}
    >
      <BeforeChange of={shows} run={swap} />
      <BeforeChange of={size.width} run={beforeWidth} />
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
        {onClose && (
          <IconButton size="sm" variant="ghost" label={closeLabel} onClick={close}>
            <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        )}
      </div>
      <div ref={bodyRef} className="ui-side-panel-body">
        <SidePanelContent>{children}</SidePanelContent>
      </div>
      {footer && <div className="ui-side-panel-foot">{footer}</div>}
    </aside>
  );
}
