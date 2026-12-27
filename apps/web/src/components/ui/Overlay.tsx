import { OVERLAY_OPEN_EVENT } from '../../lib/overlayTips';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  type Key,
  type ReactNode,
  type Ref,
  type RefObject
} from 'react';
import { createPortal } from 'react-dom';
import { layerHost, popupHost } from '../../lib/layerHost';
import { Menu as HeroMenu } from '@heroui/react/menu';
import { MenuItem as HeroMenuItem } from '@heroui/react/menu-item';
import { Popover as HeroPopover } from '@heroui/react/popover';
import { MenuSection as HeroMenuSection } from '@heroui/react/menu-section';
import { Header } from 'react-aria-components/Header';
import { Text } from 'react-aria-components/Text';
import { ChevronRight, Lock } from 'lucide-react';
import { SubmenuTrigger } from 'react-aria-components/Menu';
import type { KnowledgePlaceId } from '@video-compressor/shared';
import { useKnowledgePlace } from '../../knowledge/useKnowledgePlace';
import { ICON_STROKE } from '../icons';
import { useAnchoredLayer } from './useAnchoredLayer';
import { useToolActive } from '../../tools/tool-active-context';
import { uiClasses, type UiSize } from './types';

/**
 * Overlays (021, T022).
 *
 * Modal, Drawer, Popover and DropdownMenu, with one set of rules between them:
 * focus is trapped while open and returned to the trigger on close, Escape
 * closes the innermost one, and the surface grows from its trigger at 0.95
 * scale rather than from nothing (`docs/DESIGN-PRINCIPLES.md` — animating from
 * `scale(0)` looks like a glitch, and a menu that opens away from its button
 * reads as unrelated to it).
 *
 * The menus a person opens dozens of times an hour do not animate at all; that
 * is a rule about frequency, not about taste, and it lives in the stylesheet.
 */

/**
 * One stack for every dialog-like surface in the product.
 *
 * There used to be two — this file's and `components/Modal.tsx`'s — which meant
 * Escape could reach a dialog that was not the top one, and two overlapping
 * dialogs closing out of order could leave `overflow: hidden` on the body with
 * nothing on screen to explain why the page had stopped scrolling. Innermost
 * last; only the last entry reacts to a key.
 */
interface OverlayEntry {
  close: () => void;
  /** Absent for a popover: it closes on Escape but does not trap Tab. */
  surface?: HTMLElement | null;
}

const openStack: OverlayEntry[] = [];

/**
 * Whether the dialog around this one is already raised. A window opened from inside a raised
 * window has to be raised too: on the ordinary layer it opened underneath, and the button that
 * opened it looked dead («Додати папку» in «Замінити вставки», owner, 2026-12-22). The layer is
 * read from where the window is written, so no caller has to remember to pass `nested`.
 */
export const RaisedLayer = createContext(false);

/** The layer of a dialog: raised when it asks for it, or when the one around it is. */
export function useRaisedLayer(nested: boolean): boolean {
  return useContext(RaisedLayer) || nested;
}

/**
 * What Tab can reach inside a dialog.
 *
 * Anything missing from this list is a control a keyboard user cannot reach
 * while the dialog is up, with no way to tell why — and three kinds were
 * missing from the first version, all three of which this product shows: the
 * transcript editor is a `contenteditable` region, the preview dialogs mount
 * `<video>`/`<audio>` with native controls, and `<summary>` is what opens the
 * details blocks inside the support dialog.
 */
export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  // `="false"` is the explicit opt-out: matching the attribute alone would trap
  // focus in something the author deliberately made read-only.
  '[contenteditable]:not([contenteditable="false"])',
  'audio[controls]',
  'video[controls]',
  'details > summary',
  'iframe',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');

export function focusableIn(surface: HTMLElement): HTMLElement[] {
  const candidates = Array.from(surface.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    element => !element.closest('[hidden], [aria-hidden="true"], [inert]')
  );
  // Prefer elements that take part in layout — a collapsed panel keeps its
  // controls mounted. jsdom reports no layout at all, so fall back to the
  // attribute list when nothing claims to be visible.
  const visible = candidates.filter(element => element.offsetParent !== null);
  return visible.length ? visible : candidates;
}

/**
 * The page's own scroll setting, held while any dialog is up.
 *
 * It belongs to the stack, not to each dialog: taken when the stack goes
 * empty→one and given back when it goes one→empty, the closing order cannot
 * matter.
 */
let lockedOverflow: string | null = null;

function lockPageScroll(): void {
  if (openStack.length !== 1 || typeof document === 'undefined') return;
  lockedOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
}

function unlockPageScroll(): void {
  if (openStack.length > 0 || lockedOverflow === null || typeof document === 'undefined') return;
  document.body.style.overflow = lockedOverflow;
  lockedOverflow = null;
}

/* ---------------------------------------------------------------------------
 * Leaving (058, FR-019…FR-021).
 *
 * A surface that is closed is usually removed in the same render — most
 * dialogs in the product are written `{open && <Dialog />}` — so there is no
 * component left to play a closing motion. Instead, at the moment React
 * detaches the surface (a callback ref's cleanup runs before the node leaves
 * the document, while its scroll and field values are still there), a static
 * copy takes its place for one short mirrored motion and then removes itself.
 * The copy is inert and hidden from assistive technology, so nothing can be
 * pressed or read in it; it carries the live scroll positions and field
 * values, so the content does not jump while it fades.
 *
 * Skipped where a copy would not look like the original: under reduced motion,
 * for a surface not fixed to the viewport, and for one holding media or a
 * canvas (a cloned video is a black box).
 * ------------------------------------------------------------------------- */

const EXIT_CLASS = 'is-closing';
/** Upper bound; the copy normally leaves on its own animationend. */
const EXIT_REMOVE_MS = 400;

function reducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function copyLiveState(from: HTMLElement, to: HTMLElement): Array<() => void> {
  const scrolls: Array<() => void> = [];
  const sources = [from, ...from.querySelectorAll<HTMLElement>('*')];
  const targets = [to, ...to.querySelectorAll<HTMLElement>('*')];
  sources.forEach((source, index) => {
    const target = targets[index];
    if (!target) return;
    const { scrollTop, scrollLeft } = source;
    if (scrollTop || scrollLeft)
      scrolls.push(() => {
        target.scrollTop = scrollTop;
        target.scrollLeft = scrollLeft;
      });
    // A file input's value can only be set to empty: copying a chosen file's name threw
    // InvalidStateError out of the exit motion when the upload menu closed on its pick
    // (070 T069). The copy only has to look the same, and a file input draws nothing.
    if (source instanceof HTMLInputElement && source.type === 'file') return;
    if (
      source instanceof HTMLInputElement ||
      source instanceof HTMLTextAreaElement ||
      source instanceof HTMLSelectElement
    ) {
      (target as HTMLInputElement).value = source.value;
      if (source instanceof HTMLInputElement) (target as HTMLInputElement).checked = source.checked;
    }
  });
  return scrolls;
}

/* A chunk's loading frame and the window it stood for are two surfaces to React and one to the
 * person. Played as a leave and an arrival, both are half-transparent at once: the page showed
 * through the window and its title stood twice («Замінити вставки», filmed 2026-12-23). So when a
 * surface leaves in the very commit that brings one with the same title, the new one goes on from
 * where the frame's own entrance was, and only the frame's content fades, over a solid window.
 * The two may differ in height, so the copy is moved to keep its title on the window's title. */

/** The surface that came in the commit being made, for the one that leaves in it. */
let arrived: HTMLElement | null = null;

/** The title's own words; the guide's pin may already stand beside them. */
const titleOf = (node: HTMLElement) => node.querySelector('h2')?.firstChild?.textContent;
const titleTop = (node: HTMLElement) => node.querySelector('h2')?.getBoundingClientRect().top ?? 0;

const motionsOf = (node: Element | null) => node?.getAnimations?.() ?? [];

/** Copies `node` as it stands now; the returned call puts the copy up and plays it out. */
function takeExitCopy(node: HTMLElement): ((next?: HTMLElement) => void) | null {
  if (typeof document === 'undefined' || !node.isConnected || reducedMotion()) return null;
  // An engine without Web Animations (jsdom) cannot play the motion, and a copy
  // that never animates would only sit in the document until its timeout.
  if (typeof document.getAnimations !== 'function') return null;
  const fixedRoot =
    node.classList.contains('ui-overlay') || node.classList.contains('modal-backdrop');
  // The copy goes to the page's root, so it only stands where the original did if that is
  // where the original was placed from: a fixed surface, or one portalled to the body. A
  // menu opened often leaves too (058) — in five frames of opacity, not at a cut.
  const placedFromRoot =
    node.offsetParent === null ||
    node.offsetParent === layerHost().parentElement ||
    window.getComputedStyle(node).position === 'fixed';
  if (!fixedRoot && !placedFromRoot) return null;
  if (node.querySelector('video, audio, iframe, canvas')) return null;
  const ghost = node.cloneNode(true) as HTMLElement;
  ghost.classList.add(EXIT_CLASS);
  ghost.setAttribute('aria-hidden', 'true');
  ghost.setAttribute('inert', '');
  ghost.dataset.exitCopy = 'true';
  // A copy is a picture: no ids to clash with the next dialog, no roles or
  // names for code or assistive technology to find a dialog in.
  for (const element of [ghost, ...ghost.querySelectorAll<HTMLElement>('*')]) {
    for (const attribute of ['id', 'role', 'aria-modal', 'aria-labelledby', 'aria-label']) {
      element.removeAttribute(attribute);
    }
  }
  const scrolls = copyLiveState(node, ghost);
  return next => {
    if (next) ghost.classList.add('is-handover');
    layerHost().appendChild(ghost);
    if (next && ghost.firstElementChild instanceof HTMLElement)
      ghost.firstElementChild.style.translate = `0 ${titleTop(next) - titleTop(ghost)}px`;
    // Scroll is kept only by an element that is laid out, so it is set once the copy is in.
    for (const scroll of scrolls) scroll();
    let removed = false;
    const remove = () => {
      if (removed) return;
      removed = true;
      ghost.remove();
    };
    ghost.addEventListener('animationend', event => {
      if (event.target === ghost) remove();
    });
    window.setTimeout(remove, EXIT_REMOVE_MS);
  };
}

export function playExitMotion(node: HTMLElement) {
  takeExitCopy(node)?.();
}

/**
 * A callback ref that plays the leaving motion when its element is removed.
 * Pass the other ref the element needs as `forward`; it is set as usual.
 */
export function useExitMotionRef<T extends HTMLElement>(
  forward?: Ref<T | null>
): (node: T | null) => (() => void) | void {
  const live = useRef(forward);
  live.current = forward;
  return useCallback((node: T | null) => {
    assignRef(live.current, node);
    if (!node) return;
    arrived = node;
    // Queued after the leaving surface's own microtask, which was queued earlier in the commit.
    queueMicrotask(() => {
      if (arrived === node) arrived = null;
    });
    return () => {
      // Copied while the node still holds its scroll and values, shown only if it really goes:
      // React also detaches a ref without removing the element (StrictMode's second mount, a
      // hidden tree), and a window that had just opened got its own closing copy laid over it —
      // the flicker of every window on the beta (owner, 2026-12-22).
      const show = takeExitCopy(node);
      // No motion: the entrance is over. A null start: nothing of it has been painted yet.
      // Not `currentTime`: on a busy main thread it is behind what is already on the screen,
      // and the window went back to nothing for a frame (filmed 2026-12-23).
      const began = motionsOf(node)[0]?.startTime;
      if (show)
        queueMicrotask(() => {
          if (node.isConnected) return;
          const next = arrived;
          const title = titleOf(node);
          if (!next?.isConnected || !title || titleOf(next) !== title) return show();
          for (const motion of [next, next.firstElementChild].flatMap(motionsOf)) {
            if (began === undefined) motion.finish();
            else if (began !== null) motion.startTime = began;
          }
          // A frame still coming in has shown nothing yet that would have to fade.
          if (began === undefined) show(next);
        });
      assignRef(live.current, null);
    };
  }, []);
}

function assignRef<T>(ref: Ref<T | null> | undefined, value: T | null) {
  if (!ref) return;
  if (typeof ref === 'function') ref(value);
  else (ref as { current: T | null }).current = value;
}

export interface DialogBehaviour {
  /** The dialog surface; Tab is kept inside it. */
  surface: RefObject<HTMLElement | null>;
  active?: boolean;
  onClose?: () => void;
  closeOnEscape?: boolean;
  /** CSS selector for what to focus on open; default is the first focusable. */
  initialFocus?: string;
  /** Where focus goes on close; default is whatever had it when the dialog opened. */
  returnFocus?: HTMLElement | null;
  /** Popovers close on Escape but leave Tab alone and do not lock the page. */
  modal?: boolean;
}

/**
 * Everything a dialog does besides drawing itself: join the stack, take focus,
 * keep Tab inside, close on Escape, lock the page, and hand focus back.
 *
 * Both dialog implementations call this — the system's `Modal` below and the
 * product's older `components/Modal.tsx`, which keeps its own API and markup
 * but no longer its own copy of the behaviour.
 */
export function useDialogBehaviour({
  surface,
  active = true,
  onClose,
  closeOnEscape = true,
  initialFocus,
  returnFocus,
  modal = true
}: DialogBehaviour): void {
  // Read from the mount-only effect, so a changing callback does not re-run the
  // trap and steal focus back to the first control mid-edit.
  const live = useRef({ onClose, closeOnEscape, initialFocus, returnFocus });
  live.current = { onClose, closeOnEscape, initialFocus, returnFocus };

  useEffect(() => {
    if (!active) return;
    const node = surface.current;
    const entry: OverlayEntry = {
      close: () => live.current.onClose?.(),
      surface: modal ? node : undefined
    };
    openStack.push(entry);
    window.dispatchEvent(new Event(OVERLAY_OPEN_EVENT));
    const previouslyFocused =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    if (modal) lockPageScroll();

    /*
     * Focus now, not on the next frame.
     *
     * Waiting for a frame was defensive — the portal is already in the document
     * by the time this runs — and it cost two things: a frame in which the
     * dialog is open and nothing is focused, and any way for a test to observe
     * where focus went, since the frame never comes in jsdom. `preventScroll`
     * is what the wait was really protecting against.
     */
    if (modal && node) {
      const selector = live.current.initialFocus;
      const target =
        (selector ? node.querySelector<HTMLElement>(selector) : null) ?? focusableIn(node)[0];
      target?.focus({ preventScroll: true });
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (openStack.at(-1) !== entry) return;
      if (event.key === 'Escape') {
        if (!live.current.closeOnEscape || !live.current.onClose) return;
        event.preventDefault();
        event.stopPropagation();
        live.current.onClose();
        return;
      }
      if (event.key !== 'Tab' || !modal || !node) return;
      /*
       * The toasts are part of the loop (024, T113). A dialog that deletes
       * something offers Undo in a toast, and a trap that cycled only through
       * the dialog made that Undo a mouse-only control while the dialog was
       * up — which is exactly when it is raised.
       */
      const toasts = document.querySelector<HTMLElement>('.ui-toast-region');
      const toastControls = toasts ? focusableIn(toasts) : [];
      const focusable = [...focusableIn(node), ...toastControls];
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable.at(-1)!;
      const activeElement = document.activeElement;
      const inside =
        activeElement instanceof HTMLElement &&
        (node.contains(activeElement) || Boolean(toasts?.contains(activeElement)));
      // The region is portalled apart from the dialog, so the document's own
      // tab order does not lead from one to the other; the step is taken here.
      const at = inside && toastControls.length > 0 ? focusable.indexOf(activeElement) : -1;
      if (at !== -1) {
        event.preventDefault();
        const step = event.shiftKey ? -1 : 1;
        focusable[(at + step + focusable.length) % focusable.length]!.focus();
        return;
      }
      if (event.shiftKey && (!inside || activeElement === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || activeElement === last)) {
        event.preventDefault();
        first.focus();
      }
    };
    /*
     * On the window, in the bubble phase. The stack already decides which
     * overlay answers Escape; what capture would take away is the chance for
     * something inside the surface to answer first — an inline field in a
     * dialog closes itself and stops the key, and the dialog around it stays
     * open. Capturing here swallowed that field's Escape and left it on screen.
     */
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      const at = openStack.lastIndexOf(entry);
      if (at !== -1) openStack.splice(at, 1);
      if (modal) unlockPageScroll();
      /*
       * Give focus back only if nothing else has taken it.
       *
       * A menu that opens a dialog closes on the way, and its cleanup used to
       * pull focus out of the dialog it had just opened and back onto its own
       * trigger — so a rename field opened from a row menu came up with the
       * "…" button focused and the typing went nowhere. If focus has already
       * moved somewhere that is not this surface, it moved there on purpose.
       */
      const active = document.activeElement as HTMLElement | null;
      const stillHere = !active || active === document.body || node?.contains(active);
      if (stillHere) (live.current.returnFocus ?? previouslyFocused)?.focus?.();
    };
    // Mount-only on purpose: `live` above carries the changing callbacks, so
    // the effect does not need them in its list and must not re-run on them.
  }, [active, modal, surface]);
}

export interface ModalProps {
  returnFocus?: HTMLElement | null;
  open?: boolean;
  onClose: () => void;
  /** Names the dialog; either this or `labelledBy` is required. */
  title?: ReactNode;
  labelledBy?: string;
  size?: UiSize | 'full';
  layout?: 'content' | 'search';
  /** A dialog raised over another one. */
  nested?: boolean;
  /** Work is running inside: the surface says so and keeps its controls. */
  busy?: boolean;
  closeOnEscape?: boolean;
  /**
   * Whether a press beside the dialog closes it. A form that holds unsent work says no: a
   * stray click must not throw away what was filled in (owner, 2026-12-05).
   */
  closeOnBackdrop?: boolean;
  className?: string;
  children: ReactNode;
  /** Drawn along the bottom, actions right-aligned. */
  footer?: ReactNode;
  /** One quiet action at the right of the title, about the whole window. */
  headerAction?: ReactNode;
  /**
   * A selector for what should hold focus when this opens.
   *
   * Without it the surface focuses the first thing it finds, which is the close
   * button — right for a dialog that is only read, wrong for one that exists to
   * be typed into.
   */
  initialFocus?: string;
  /** The id of the sentence that says what the dialog is asking. */
  describedBy?: string;
  /**
   * 094 — the window's place in the knowledge guide: its title carries `data-knowledge-place`
   * and the guide stands a pin by it (knowledge/useKnowledgePlace.ts). Without it nothing changes.
   */
  knowledgePlace?: KnowledgePlaceId;
}

export function Modal({
  returnFocus,
  open: asked = true,
  onClose,
  title,
  labelledBy,
  size = 'md',
  layout = 'content',
  nested = false,
  busy = false,
  closeOnEscape = true,
  closeOnBackdrop = true,
  className,
  children,
  footer,
  headerAction,
  initialFocus,
  describedBy,
  knowledgePlace
}: ModalProps) {
  // Behind another tab a dialog steps off the window with its tool, and returns with it.
  const open = useToolActive() && asked;
  const surface = useRef<HTMLDivElement>(null);
  const generatedId = useId();
  useKnowledgePlace(surface, open ? knowledgePlace : undefined);
  const close = useCallback(() => onClose(), [onClose]);
  useDialogBehaviour({
    surface,
    active: open,
    onClose: close,
    closeOnEscape,
    initialFocus,
    returnFocus
  });
  const leaving = useExitMotionRef<HTMLDivElement>();
  const raised = useRaisedLayer(nested);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={leaving}
      className={uiClasses('overlay', { states: { nested: raised } })}
      onMouseDown={event => {
        if (closeOnBackdrop && event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={surface}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy ?? (title ? generatedId : undefined)}
        aria-describedby={describedBy}
        aria-busy={busy || undefined}
        className={uiClasses('modal', {
          size: size === 'full' ? undefined : size,
          states: { full: size === 'full', busy, search: layout === 'search' },
          className
        })}
      >
        {title && (
          <div className="ui-modal-header">
            <h2 id={generatedId}>{title}</h2>
            <RaisedLayer.Provider value={raised}>{headerAction}</RaisedLayer.Provider>
          </div>
        )}
        <RaisedLayer.Provider value={raised}>
          <div className="ui-modal-body">{children}</div>
          {footer && <div className="ui-modal-footer">{footer}</div>}
        </RaisedLayer.Provider>
      </div>
    </div>,
    layerHost()
  );
}

export interface DrawerProps extends Omit<ModalProps, 'size'> {
  side?: 'left' | 'right';
  size?: Extract<UiSize, 'sm' | 'md' | 'lg'>;
}

/** A panel that slides in from an edge — the folder tree on a narrow window. */
export function Drawer({ side = 'left', size = 'md', className, ...props }: DrawerProps) {
  return (
    <Modal
      {...props}
      size={size}
      className={['ui-modal--drawer', `ui-modal--drawer-${side}`, className]
        .filter(Boolean)
        .join(' ')}
    />
  );
}

export interface PopoverProps {
  open: boolean;
  onClose: () => void;
  /** The element the surface grows out of; its box sets the placement and origin. */
  anchor?: RefObject<HTMLElement | null>;
  /**
   * Which corner it prefers. The side is a preference, not a promise: the
   * placement flips when the window has more room the other way, which is why
   * the surface is portalled out of a card that would otherwise clip it.
   */
  placement?: 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end';
  /**
   * The surface stays between the sides of the dialog its anchor stands in: it slides along the
   * trigger, and narrows where the dialog itself is narrower. Without it only the window holds it.
   */
  insideDialog?: boolean;
  /** True for something opened many times an hour: no animation at all. */
  frequent?: boolean;
  /**
   * Other elements that count as "inside". A surface can have a second trigger
   * — the language panel opens from a `?` and from the percentage beside it —
   * and a press on one of those is not a press outside.
   */
  within?: ReadonlyArray<RefObject<HTMLElement | null>>;
  /** The surface takes the anchor's width — a select, a combobox. */
  matchWidth?: boolean;
  /** Floor for that width, so a short chip does not open an unreadable list. */
  minWidth?: number;
  maxHeight?: number;
  /** Focus an editor only after its anchored surface has become visible. */
  initialFocus?: string;
  label?: string;
  /**
   * What the surface itself is. `dialog` for a panel of controls a person
   * works in; `none` when the content inside already carries the semantics —
   * a menu, a listbox, a group — because two nested roles make the outer one
   * a second dialog nobody meant to open.
   */
  surface?: 'dialog' | 'none';
  className?: string;
  children: ReactNode;
}

export function Popover({
  open: asked,
  onClose,
  anchor,
  placement = 'bottom-start',
  insideDialog = false,
  frequent = false,
  within,
  matchWidth = false,
  minWidth,
  maxHeight,
  initialFocus,
  label,
  surface: surfaceRole = 'dialog',
  className,
  children
}: PopoverProps) {
  const open = useToolActive() && asked;
  const surface = useRef<HTMLDivElement>(null);
  const close = useCallback(() => onClose(), [onClose]);
  useDialogBehaviour({ surface, active: open, onClose: close, modal: false });
  const leaving = useExitMotionRef<HTMLDivElement>(surface);
  const placed = useAnchoredLayer(anchor ?? emptyAnchor, surface, open && Boolean(anchor), {
    align: placement.endsWith('end') ? 'end' : 'start',
    side: placement.startsWith('top') ? 'top' : 'bottom',
    matchWidth,
    minWidth,
    maxHeight,
    insideDialog
  });
  const focusedOnOpen = useRef(false);
  useEffect(() => {
    if (!open) {
      focusedOnOpen.current = false;
      return;
    }
    if (!initialFocus || focusedOnOpen.current || (anchor && !placed)) return;
    const target = surface.current?.querySelector<HTMLElement>(initialFocus);
    target?.focus();
    // Resizing or scrolling must never steal focus back from another day/control.
    if (target && document.activeElement === target) focusedOnOpen.current = true;
  }, [open, initialFocus, anchor, placed]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (surface.current?.contains(target)) return;
      if (anchor?.current?.contains(target)) return;
      if (within?.some(element => element.current?.contains(target))) return;
      /*
       * A dialog this popover opened is portalled to the body, outside the
       * popover's own subtree — but a press inside it is not "outside the
       * menu". Closing here would unmount the menu and the dialog with it,
       * before the dialog's own click handler ran: the row menu's folder
       * picker used to cancel the move it had just been asked for.
       */
      const dialog = target instanceof Element ? target.closest('[role="dialog"]') : null;
      if (dialog && !dialog.contains(anchor?.current ?? null)) {
        return;
      }
      close();
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [anchor, close, open, within]);

  if (!open || typeof document === 'undefined') return null;

  const surfaceElement = (
    <div
      ref={leaving}
      role={surfaceRole === 'none' ? undefined : 'dialog'}
      aria-label={surfaceRole === 'none' ? undefined : label}
      className={uiClasses('popover', {
        states: { frequent },
        className: [`ui-popover--${placement}`, className].filter(Boolean).join(' ')
      })}
      style={anchor ? (placed ?? { visibility: 'hidden' }) : undefined}
    >
      {children}
    </div>
  );

  // Anchored surfaces are portalled: a menu inside a list card is clipped by
  // the card, which hides its overflow for the status rail and skips painting
  // what is off screen. Unanchored ones stay where they were written.
  return anchor ? createPortal(surfaceElement, popupHost()) : surfaceElement;
}

/** A stable empty ref, so the placement hook's arguments keep their shape. */
const emptyAnchor: RefObject<HTMLElement | null> = { current: null };

export interface MenuItem {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  /** A destructive item is quieter than its neighbours, never louder. */
  destructive?: boolean;
  disabled?: boolean;
  /** Drawn right-aligned: a shortcut, a count. */
  trailing?: ReactNode;
  /**
   * One line under the label, saying why this cannot run right now.
   *
   * A menu item that is present and cannot be chosen owes the reader a reason.
   * Without one it is indistinguishable from a bug, which is what a screen full
   * of dimmed controls always is to the person looking at it.
   */
  note?: ReactNode;
  /**
   * The item cannot run yet, and choosing it is how the reader finds out what to do (077).
   *
   * `disabled` is for what nothing here can change: no permission, a file in the bin. A
   * locked item is waiting on something the reader can supply, so it stays reachable,
   * carries a lock where a shortcut would be, and its `onSelect` opens the explanation
   * instead of the act. Give it a `note`; do not give it `disabled`.
   */
  locked?: boolean;
  /**
   * Present when the item is one answer to a question the menu is asking —
   * a sort key, a direction, a filter. It then reads as a radio rather than a
   * command, and carries a tick.
   */
  checked?: boolean;
  /**
   * With `checked`: the item is a switch of its own — on or off whatever its neighbours
   * are — rather than one answer of several (070). Its section then reads as checkboxes:
   * a viewer's "Grid" and "Full screen" can both be on, and as radios of one question
   * only one of them could be announced as chosen.
   */
  toggle?: boolean;
  /**
   * Choosing it leaves the menu open, whatever the menu's own rule: a tag is
   * put on or taken off and the reader goes on to the next one.
   */
  keepOpen?: boolean;
  /**
   * The item's name when the visible label is short for its context: "Edit"
   * in a row's menu is announced as "Edit ad account 123".
   */
  ariaLabel?: string;
  /**
   * The key that does this without the menu: 'F2', '⌘C'. Drawn where `trailing` is, quieter,
   * and announced to a screen reader as the item's keyboard shortcut (090). The menu does not
   * bind it; the surface that owns the key already does.
   */
  shortcut?: string;
  /**
   * Entries that open beside this row instead of running it (090): a chevron is drawn, and
   * the row opens them on hover, →, Enter and Space; ← and Escape close only them. One level
   * deep. Ids are unique across the whole menu, submenu included, because one lookup serves
   * both. `onSelect` is optional on such a row and never called: opening is its whole act.
   */
  submenu?: ReadonlyArray<MenuEntry>;
  /** Required unless the item has a `submenu`. */
  onSelect?: () => void;
}

/** A line naming the question the items under it answer. */
export interface MenuHeading {
  heading: ReactNode;
}

export type MenuEntry = MenuItem | MenuHeading | 'separator';

function asText(label: ReactNode): string {
  return typeof label === 'string' ? label : '';
}

function isHeading(entry: MenuEntry): entry is MenuHeading {
  return entry !== 'separator' && 'heading' in entry;
}

export interface DropdownMenuProps {
  open: boolean;
  onClose: () => void;
  items: ReadonlyArray<MenuEntry>;
  anchor?: RefObject<HTMLElement | null>;
  /**
   * `start-top` opens beside the trigger rather than under it: the menu then
   * slides up to fit and may use the whole height of the window, where under
   * or over the trigger it gets only the room on one side of it. `end-top` is its mirror, to
   * the right of the anchor; the library flips it to the left when the right has no room.
   */
  placement?: PopoverProps['placement'] | 'start-top' | 'end-top';
  matchWidth?: boolean;
  minWidth?: number;
  maxHeight?: number;
  /**
   * Whether choosing closes the menu. True for a list of commands; false for a
   * menu that asks more than one question — a sort key and a direction and a
   * grouping are three answers, and closing after the first makes the reader
   * open it three times.
   */
  closeOnSelect?: boolean;
  /**
   * What a ticked item means: one answer out of several (`single`) or one of a
   * set that can all be on at once (`multiple`). Only affects items that carry
   * a `checked`.
   */
  selection?: 'single' | 'multiple';
  label: string;
  className?: string;
}

/**
 * The product's twelve menus — sort, kind filter, row actions, export, copy,
 * gallery, user — as one, on React Aria (024).
 *
 * The props are unchanged, because the callers' model is right: the surface
 * that owns the state opens the menu and is told when it closes. React Aria's
 * popover takes exactly that — a trigger ref and a controlled open — so nothing
 * had to be inverted to gain real menu semantics.
 *
 * What is gained: typeahead, Home and End, focus that actually enters the menu
 * and comes back, and `disabledBehavior="selection"` — which is the thing this
 * product hand-rolled last week, a disabled item that stays reachable so the
 * reason it carries can be read.
 */
export function DropdownMenu({
  open,
  onClose,
  items,
  anchor,
  placement = 'bottom-end',
  matchWidth,
  minWidth,
  maxHeight,
  closeOnSelect = true,
  selection = 'single',
  label,
  className
}: DropdownMenuProps) {
  const rows = items.filter((item): item is MenuItem => item !== 'separator' && !isHeading(item));
  /* A submenu's rows are looked up here too: its menu reports an action by id like any other. */
  const byId = new Map<string, MenuItem>();
  for (const item of rows) {
    byId.set(item.id, item);
    for (const inner of item.submenu ?? []) {
      if (inner !== 'separator' && !isHeading(inner)) byId.set(inner.id, inner);
    }
  }
  // The library removes a closed menu at once; the copy left in its place fades (058).
  const leaving = useExitMotionRef<HTMLDivElement>();

  /*
   * The flat list, folded into sections.
   *
   * A React Aria collection is built from collection components — items,
   * sections, headers — and nothing else: a bare paragraph among them is not
   * rendered late, it stops the whole collection being built. The callers' flat
   * array with heading markers is the right shape to write, so it is folded
   * here rather than pushed back onto twelve call sites.
   */
  /** A section of switches is a set of checkboxes, whatever the menu asks elsewhere. */
  const modeOf = (items: ReadonlyArray<MenuItem>) =>
    items.some(item => item.toggle) ? ('multiple' as const) : selection;
  const foldSections = (list: ReadonlyArray<MenuEntry>) => {
    const sections: Array<{ heading: ReactNode | null; items: MenuItem[] }> = [];
    for (const entry of list) {
      // A separator starts a section too, not only a heading: it is how a menu
      // says "and now something else" without naming it, and a group that keeps
      // collecting past one would put a command in with the answers above it.
      if (entry === 'separator') {
        if (sections.at(-1)?.items.length) sections.push({ heading: null, items: [] });
        continue;
      }
      if (isHeading(entry)) {
        // A heading right after a separator names the section the separator opened: two
        // sections there drew two rules, one above an empty group (070 phase 9г).
        const last = sections.at(-1);
        if (last && last.heading === null && last.items.length === 0) last.heading = entry.heading;
        else sections.push({ heading: entry.heading, items: [] });
        continue;
      }
      if (sections.length === 0) sections.push({ heading: null, items: [] });
      sections[sections.length - 1]!.items.push(entry);
    }
    return sections;
  };
  const sections = foldSections(items);

  /*
   * Selection belongs to a section, not to the menu (024).
   *
   * A menu can ask more than one question and still carry a command: a
   * task's menu offers a status, an assignee, a tag — three answers — and a
   * delete. Putting the mode on the menu made every item a radio, so "Delete"
   * announced itself as one of several states the task could be in. A section
   * whose items carry a tick is a radio group; a section of commands is a list
   * of commands. A submenu is a menu of its own and gets its own copy of these.
   */
  const menuProps = (list: ReadonlyArray<MenuItem>) => {
    const asks = list.some(item => item.checked !== undefined);
    return {
      selectionMode: asks ? modeOf(list) : ('none' as const),
      selectedKeys: list.filter(item => item.checked).map(item => item.id),
      disabledKeys: list.filter(item => item.disabled).map(item => item.id),
      onAction: (key: Key) => {
        const item = byId.get(String(key));
        if (!item || item.disabled || item.submenu) return;
        item.onSelect?.();
        if (closeOnSelect && !item.keepOpen) onClose();
      }
    };
  };

  const renderItem = (item: MenuItem, asks: boolean) => {
    const row = (
      <HeroMenuItem
        key={item.id}
        id={item.id}
        textValue={typeof item.label === 'string' ? item.label : item.id}
        aria-label={item.ariaLabel}
        className={[
          'ui-menu-item',
          item.destructive ? 'is-destructive' : '',
          item.checked ? 'is-checked' : '',
          item.locked ? 'is-locked' : ''
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {/* The tick's gutter is kept on every item of a menu that ticks
          anything, so a command under a group of answers starts on the same
          line as they do (070 phase 9г). */}
        {(item.checked !== undefined || asks) && (
          <span className="ui-menu-check" aria-hidden="true">
            {item.checked ? '✓' : ''}
          </span>
        )}
        {item.icon && (
          <span className="ui-menu-icon" aria-hidden="true">
            {item.icon}
          </span>
        )}
        <span className="ui-menu-copy">
          {/* The labelled slot names the item by its visible text and
            would override the fuller name it was given, so an item
            that has one draws its label as plain text. */}
          {item.ariaLabel ? (
            <span className="ui-menu-label">{item.label}</span>
          ) : (
            <Text slot="label" className="ui-menu-label">
              {item.label}
            </Text>
          )}
          {item.note && (
            <Text slot="description" className="ui-menu-note">
              {item.note}
            </Text>
          )}
        </span>
        {item.locked ? (
          <span className="ui-menu-trailing ui-menu-lock" aria-hidden="true">
            <Lock strokeWidth={ICON_STROKE} />
          </span>
        ) : (
          (item.trailing || item.shortcut) && (
            <span className="ui-menu-trailing">
              {item.trailing}
              {item.shortcut && (
                /* The library keeps a row's own attributes to itself, so the key is announced
                   from the element that draws it. */
                <span className="ui-menu-shortcut" aria-keyshortcuts={item.shortcut}>
                  {item.shortcut}
                </span>
              )}
            </span>
          )
        )}
        {item.submenu && (
          <span className="ui-menu-chevron" aria-hidden="true">
            <ChevronRight strokeWidth={ICON_STROKE} />
          </span>
        )}
      </HeroMenuItem>
    );
    if (!item.submenu) return row;
    const inner = item.submenu.filter(
      (entry): entry is MenuItem => entry !== 'separator' && !isHeading(entry)
    );
    return (
      <SubmenuTrigger key={item.id}>
        {row}
        <HeroPopover.Content
          placement="end top"
          shouldFlip
          offset={0}
          className="ui-popover is-frequent ui-menu-popover ui-menu-popover--sub"
        >
          <HeroMenu className="ui-menu" aria-label={asText(item.label)} {...menuProps(inner)}>
            {renderSections(foldSections(item.submenu), inner)}
          </HeroMenu>
        </HeroPopover.Content>
      </SubmenuTrigger>
    );
  };

  const renderSections = (list: ReturnType<typeof foldSections>, flat: ReadonlyArray<MenuItem>) => {
    const asks = flat.some(item => item.checked !== undefined);
    return list
      .filter(section => section.items.length > 0)
      .map((section, index) => (
        <HeroMenuSection
          key={`section-${index}`}
          className="ui-menu-section"
          /*
           * Only where the menu is asking something.
           *
           * A section whose items carry a tick is a radio group; a section of
           * commands under the same menu says so, or "Delete" announces itself
           * as one of the states the thing could be in. And where the menu asks
           * nothing at all, the prop is left off entirely — setting it switches
           * the collection's disabled behaviour, and an item that carries a
           * reason has to keep saying it.
           */
          {...(asks
            ? section.items.some(item => item.checked !== undefined)
              ? {
                  selectionMode: modeOf(section.items),
                  selectedKeys: section.items.filter(item => item.checked).map(item => item.id)
                }
              : { selectionMode: 'none' as const }
            : {})}
        >
          {section.heading !== null && (
            <Header className="ui-menu-heading">{section.heading}</Header>
          )}
          {section.items.map(item => renderItem(item, asks))}
        </HeroMenuSection>
      ));
  };

  if (!anchor) return null;

  return (
    <HeroPopover.Content
      ref={leaving as never}
      triggerRef={anchor as RefObject<HTMLElement>}
      isOpen={open}
      onOpenChange={next => {
        if (!next) onClose();
      }}
      /* React Aria spells a placement as a side and an alignment, with a
         space; this product spells it with a hyphen because that is also a
         class name. */
      placement={placement.replace('-', ' ') as 'bottom end'}
      shouldFlip
      maxHeight={maxHeight}
      className={['ui-popover', 'is-frequent', 'ui-menu-popover', className]
        .filter(Boolean)
        .join(' ')}
      style={{
        minWidth: matchWidth
          ? undefined
          : minWidth === undefined
            ? undefined
            : `min(${minWidth}px, calc(100vw - var(--space-4)))`,
        /* React Aria writes `--trigger-width` on this element; restating it here as itself made
           the property invalid and `matchWidth` a no-op (070). */
        width: matchWidth ? 'var(--trigger-width)' : undefined
      }}
    >
      {/* Tab leaves a menu rather than walking into the page behind it. */}
      <div
        className="contents"
        onKeyDown={event => {
          if (event.key === 'Tab') onClose();
        }}
      >
        <HeroMenu
          className="ui-menu"
          aria-label={label}
          /* A menu opens onto its first item, as the pattern says: the arrows
           then walk from there rather than from the surface. */
          autoFocus="first"
          {...menuProps(rows)}
        >
          {renderSections(sections, rows)}
        </HeroMenu>
      </div>
    </HeroPopover.Content>
  );
}
