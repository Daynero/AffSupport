/**
 * Every control that changes what a screen shows, crossfaded (058).
 *
 * A filter, a toggle, a tab, a row that folds, an option picked from a menu:
 * each redraws part of the screen, and each used to do it in a single frame —
 * or in two, when the answer came from the server a moment later. Wiring a
 * transition into every such handler does not last; the next control is
 * written without one. So this is done once, from outside:
 *
 * at the press, before any handler runs, the part of the screen the control
 * belongs to is copied as it stands and laid over itself. The handlers then
 * change whatever they change underneath. When the screen has stopped
 * changing — nothing marked as loading, no request begun since the press still
 * unanswered, the page untouched for a few frames — the copy fades away and
 * the new state is what was under it. One move, however many steps it took.
 *
 * The copy is inert and hidden from assistive technology; it keeps what was
 * typed and how far things were scrolled; nothing in it animates. Where a
 * route or layout transition takes over (`lib/navigation.ts`), it removes the
 * copy inside its own update, so the two never stack. Reduced motion, a
 * hidden tab and an engine without Web Animations get no copy at all.
 */
import { fetchPendingSince } from './fetch-activity';

/**
 * What says "pressing me changes what is shown". A plain button is an action and is left alone,
 * and so is a command of a menu (`menuitem`) and a control that opens a surface over the page
 * (`aria-haspopup`): nothing under it changes, and a copy of the whole section, held until the
 * page went quiet, was the flash the owner saw on every menu (2026-12-22).
 */
const CONTROLS = [
  '[aria-pressed]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="radio"]',
  '[aria-expanded]:not([aria-haspopup])',
  'summary',
  '.task-quick-range',
  '.toggle-button',
  '[role="menuitemradio"]',
  '[role="menuitemcheckbox"]',
  '[role="option"]',
  'input[type="checkbox"]',
  'input[type="radio"]',
  '[data-crossfade]'
].join(', ');

/** Surfaces that float over the page: a press in one changes the page under it, or itself. */
const FLOATING = '[role="menu"], [role="listbox"], .ui-popover, .ui-menu';
const DIALOG = '.ui-modal, .modal';
/** What a dialog may redraw itself on: another tab, another answer to «what is shown here». */
const DIALOG_CONTROLS =
  '[role="tab"], [role="radio"], [role="switch"], [aria-expanded], summary, [data-crossfade]';
/** A row or a tile: a mark put on one is a change of that one, not of the screen. */
const ENTRY = 'li, tr, [role="row"], [role="gridcell"], [role="listitem"]';
const MARK = '[aria-pressed], input[type="checkbox"], input[type="radio"], [role="checkbox"]';
const BUSY = '.ui-route-skeleton, .ui-skeleton, [aria-busy="true"]';
/** What stands in for content that is on its way. */
const PLACEHOLDER = '.ui-route-skeleton, .ui-skeleton';
/** Content that fades itself in over the place a placeholder held (`Reveal`). */
const ARRIVING = '.ui-reveal.is-arriving';
const OPT_OUT = '[data-crossfade="off"]';

/** Past this the copy costs more than the jump it hides. */
const MAX_NODES = 7000;
const HOLD_MAX_MS = 350;
/** How long the in-between state is kept for an answer that is late. */
const LATE_HOLD_MAX_MS = 2_500;
const QUIET_MS = 32;
const POLL_MS = 16;

let installed = false;
/** What was last pressed outside a floating surface: the control a menu now open belongs to. */
let opener: Element | null = null;
const ghosts = new Set<() => void>();

const now = () => Date.now();

function durationOf(token: string, fallback: number): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return fallback;
  return raw.endsWith('ms') ? value : value * 1000;
}

/** The part of the screen a press on `control` can change. */
function scopeOf(control: Element): HTMLElement | null {
  if (control.closest(OPT_OUT)) return null;
  const floating = control.closest(FLOATING);
  const dialog = control.closest<HTMLElement>(DIALOG);
  // Inside a dialog (and not in a menu opened from it): the dialog redraws itself. A tick box
  // in a form is not a redraw — and the copy would sit over the field typed in next.
  if (dialog && !floating) {
    // A file ticked in a picker: a copy of the whole window hid the tick for as long as the
    // window took to go quiet, and read as the window reloading (owner, 2026-12-22).
    if (!control.matches(DIALOG_CONTROLS)) return null;
    // A control of a form being filled in edits a field; it does not change what the dialog
    // shows. Copying the whole dialog over it on every choice read as the form blinking
    // (owner, 2026-11-20, on the Launch settings).
    if (control.closest('fieldset, form')) return null;
    return dialog;
  }
  if (dialog) return null;
  // A menu changes the page only when it was opened from the page: the account menu hangs on
  // the header, a select of a dialog changes the dialog's field.
  const from = floating ? opener : control;
  if (from?.isConnected && (!from.closest('.page-viewport') || from.closest(DIALOG))) return null;
  // A part that carries its own change says so for the menus opened from it too.
  if (from?.closest(OPT_OUT)) return null;
  if (!floating && control.matches(MARK) && control.closest(ENTRY)) return null;
  // On the page, or in a menu over it: the section on screen, else the page.
  return (
    document.querySelector<HTMLElement>(
      '.team-space-shell-body > [data-section-panel]:not([hidden])'
    ) ??
    document.querySelector<HTMLElement>('.page-viewport > main, .tool-pane:not([inert]) > main')
  );
}

/**
 * Carries over what a clone does not: what was typed, what was drawn, and —
 * returned for after the copy is in the page — how far things were scrolled.
 * Both trees are still the same shape here; `prune` comes after.
 */
function copyState(from: HTMLElement, to: HTMLElement): Array<() => void> {
  // The part itself may be what scrolls: left out, its copy was drawn from the top under it.
  const source = [from, ...from.querySelectorAll<HTMLElement>('*')];
  const target = [to, ...to.querySelectorAll<HTMLElement>('*')];
  const count = Math.min(source.length, target.length);
  const scrolls: Array<() => void> = [];
  // From -1, the part itself: a list that scrolls in its own box was copied from its top.
  for (let index = -1; index < count; index += 1) {
    const a = source[index] ?? from;
    const b = target[index] ?? to;
    const { scrollTop, scrollLeft } = a;
    if (scrollTop || scrollLeft)
      scrolls.push(() => {
        b.scrollTop = scrollTop;
        b.scrollLeft = scrollLeft;
      });
    // A file input's value can only be set to empty: copying a chosen file threw
    // InvalidStateError and broke the crossfade the explorer's upload starts (070 T069).
    if (a instanceof HTMLInputElement && b instanceof HTMLInputElement && a.type !== 'file') {
      b.value = a.value;
      b.checked = a.checked;
    } else if (a instanceof HTMLTextAreaElement && b instanceof HTMLTextAreaElement)
      b.value = a.value;
    else if (a instanceof HTMLSelectElement && b instanceof HTMLSelectElement)
      b.selectedIndex = a.selectedIndex;
    else if (a instanceof HTMLCanvasElement && b instanceof HTMLCanvasElement) {
      try {
        b.getContext('2d')?.drawImage(a, 0, 0);
      } catch {
        // A canvas that cannot be read stays blank in the copy.
      }
    }
    // A picture, not a second set of controls: nothing in it answers to an id or a test hook.
    if (b.id) b.removeAttribute('id');
    if (b.dataset.testid) b.removeAttribute('data-testid');
  }
  return scrolls;
}

/** How far past the window a block still counts as on screen. */
const OFFSCREEN_MARGIN = 240;
const PRUNE_DEPTH = 7;

/**
 * The blocks of `scope` that are wholly outside the window, as paths of child
 * indexes, with their heights.
 *
 * A board is mostly off screen, and laying out a copy of all of it was most of
 * what a press cost — 50–120ms on a full section, before the handler had even
 * run. The copy keeps those blocks as empty boxes of the same height: the
 * visible part is exact, the rest is never laid out, and the copy costs what
 * the window shows.
 */
function offscreen(scope: HTMLElement): Array<{ path: number[]; height: number }> {
  const top = -OFFSCREEN_MARGIN;
  const bottom = window.innerHeight + OFFSCREEN_MARGIN;
  const found: Array<{ path: number[]; height: number }> = [];
  const walk = (node: Element, path: number[], depth: number) => {
    for (let index = 0; index < node.children.length; index += 1) {
      const child = node.children[index]!;
      if (child.children.length === 0) continue;
      const rect = child.getBoundingClientRect();
      if (rect.height === 0) continue;
      if (rect.top > bottom || rect.bottom < top)
        found.push({ path: [...path, index], height: rect.height });
      else if (depth < PRUNE_DEPTH && (rect.bottom > bottom || rect.top < top))
        walk(child, [...path, index], depth + 1);
    }
  };
  walk(scope, [], 0);
  return found;
}

function prune(copy: HTMLElement, blocks: Array<{ path: number[]; height: number }>) {
  for (const { path, height } of blocks) {
    let node: Element | undefined = copy;
    for (const index of path) node = node?.children[index];
    if (!(node instanceof HTMLElement)) continue;
    node.replaceChildren();
    node.style.height = `${height}px`;
    node.style.boxSizing = 'border-box';
  }
}

/** Removes every copy at once. Called by a transition that takes the change over. */
export function dropAutoGhost() {
  for (const cancel of [...ghosts]) cancel();
}

function copyOf(
  scope: HTMLElement,
  classes: readonly string[] = ['auto-ghost']
): HTMLElement | null {
  if (scope.getElementsByTagName('*').length > MAX_NODES) return null;
  // A playing picture cannot be copied; a still of it would be the flicker. A canvas can:
  // its pixels are drawn across by `copyState`.
  if (scope.querySelector('video, iframe')) return null;
  const copy = scope.cloneNode(true) as HTMLElement;
  if (typeof copy.animate !== 'function') return null;
  copy.removeAttribute('id');
  copy.removeAttribute('data-testid');
  copy.setAttribute('aria-hidden', 'true');
  copy.setAttribute('inert', '');
  copy.setAttribute('data-auto-ghost', '');
  copy.classList.add(...classes);
  // A radio in the page joins every other of its name, and the browser lets one of them be on:
  // a copy that kept the name took the choice away from the person who had just pressed it.
  for (const radio of copy.querySelectorAll('input[type="radio"]')) radio.removeAttribute('name');
  // To the fraction of a pixel: `offsetTop` is rounded, and a copy a third of a pixel off its
  // original made every line of text under it step by one when it arrived and again when it
  // left — a jiggle on each press.
  const rect = scope.getBoundingClientRect();
  const anchor = scope.offsetParent instanceof HTMLElement ? scope.offsetParent : null;
  const base = anchor?.getBoundingClientRect();
  const left = base
    ? rect.left - base.left - anchor!.clientLeft + anchor!.scrollLeft
    : rect.left + window.scrollX;
  const top = base
    ? rect.top - base.top - anchor!.clientTop + anchor!.scrollTop
    : rect.top + window.scrollY;
  // Placed by hand, whatever the original's own rules say: a sticky card, a cell of a grid
  // (an out-of-flow child of a grid is laid out against the cell its class names).
  copy.style.position = 'absolute';
  copy.style.gridArea = 'auto';
  copy.style.maxHeight = 'none';
  copy.style.left = `${left}px`;
  copy.style.top = `${top}px`;
  copy.style.width = `${rect.width}px`;
  copy.style.height = `${rect.height}px`;
  for (const image of copy.querySelectorAll('img')) {
    image.loading = 'eager';
    image.decoding = 'sync';
  }
  return copy;
}

function inGhost(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return Boolean(element?.closest('[data-auto-ghost]'));
}

function begin(scope: HTMLElement) {
  dropAutoGhost();
  // Requests are stamped on the page's own clock (lib/fetch-activity.ts).
  hold(scope, performance.now(), HOLD_MAX_MS, null);
}

/** A route or layout transition is drawing the screen: it carries the change itself. */
function inTransition(): boolean {
  const classes = document.documentElement.classList;
  return (
    classes.contains('wishly-page-transition') || classes.contains('wishly-section-transition')
  );
}

function still(): boolean {
  return (
    typeof document === 'undefined' ||
    document.visibilityState === 'hidden' ||
    reduced() ||
    document.documentElement.classList.contains('is-theming') ||
    inTransition()
  );
}

/**
 * Crossfades one part of a screen, asked for by the code that changes it.
 *
 * A press on a control copies the whole section, because nothing says what the
 * control will change. Where the code does know — another folder changes the
 * list of files and nothing else — it names that part, and only that part
 * dissolves: the tree beside it answers the press at once and the frame around
 * it never moves (owner, beta: "everything blinks; only the content should
 * change"). Call it before the change. Returns whether a copy was laid, so the
 * caller can fall back to a transition where it could not be.
 *
 * `keep` leaves a copy that is already up alone — it is of an older state than
 * this one, which is the state to dissolve from. `brief` does not wait for the
 * new state's data: for a change of layout, whose other half is already moving.
 * `waitFor` names what in the part says "not ready yet", where the usual marks
 * would be the wrong ones — a card waits for its picture, not for a button in
 * it that happens to be busy with something else.
 */
export function crossfadePart(
  scope: HTMLElement | null | undefined,
  options: { keep?: boolean; brief?: boolean; waitFor?: string } = {}
): boolean {
  if (!scope?.isConnected || still()) return false;
  if (options.keep && ghosts.size > 0) return true;
  dropAutoGhost();
  return hold(scope, performance.now(), options.brief ? QUIET_MS : HOLD_MAX_MS, null, {
    part: true,
    chain: !options.brief,
    waitFor: options.waitFor
  });
}

const LEAVE_REMOVE_MS = 600;

/**
 * Leaves a copy of `node` where it stands, to play the leaving motion that
 * `className` gives it, and removes the copy when that ends. For a part of the
 * page that is unmounted — the copy is what is seen going. Call it while the
 * node is still in the page (a ref's cleanup is early enough).
 */
export function leaveCopy(
  node: HTMLElement | null | undefined,
  className: string,
  /** `sheet`: a node fixed to the window leaves a copy too, placed from the window. */
  { sheet = false }: { sheet?: boolean } = {}
) {
  if (!node?.isConnected || !node.parentElement || still()) return;
  // A sheet fixed to the window is placed from the window, which a copy in the page is not.
  const fixed = getComputedStyle(node).position === 'fixed';
  // Only the side panel asks for it.
  if (fixed && !(import.meta.env.VITE_SIDE_PANEL && sheet)) return;
  const copy = copyOf(node, ['auto-leaving', className]);
  if (!copy) return;
  if (import.meta.env.VITE_SIDE_PANEL && fixed) {
    const rect = node.getBoundingClientRect();
    copy.style.position = 'fixed';
    copy.style.left = `${rect.left}px`;
    copy.style.top = `${rect.top}px`;
  }
  const scrolls = copyState(node, copy);
  node.after(copy);
  for (const scroll of scrolls) scroll();
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    copy.remove();
  };
  copy.addEventListener('animationend', event => {
    if (event.target === copy) remove();
  });
  setTimeout(remove, LEAVE_REMOVE_MS);
}

/**
 * Lays a copy of `scope` over it and fades it once the screen under it is
 * quiet, or after `holdMs`.
 *
 * If the hold runs out with an answer still on its way, what is on screen at
 * that moment is an in-between state — a placeholder, a list not yet
 * re-read. A second copy, of that state, goes *under* the first before the
 * first fades: the old screen dissolves into the in-between one, and that one
 * stays until the answer lands and dissolves into it in turn. A slow answer
 * is then two soft changes instead of a soft one and a cut.
 */
function hold(
  scope: HTMLElement,
  sincePage: number,
  holdMs: number,
  above: HTMLElement | null,
  options: { part?: boolean; chain?: boolean; waitFor?: string } = {}
): boolean {
  const { part = false, chain = true, waitFor = BUSY } = options;
  // A press on a control may have asked for anything, so any request begun since then is
  // waited for. A part is named by code that knows what it shows: it says it is loading by
  // being marked so, and a request that only brings a shown list up to date is not a wait.
  const requests = !part;
  const parent = scope.parentElement;
  const copy = parent ? copyOf(scope, part ? ['auto-ghost', 'is-part'] : ['auto-ghost']) : null;
  if (!parent || !copy) return false;
  const scrolls = copyState(scope, copy);
  prune(copy, offscreen(scope));
  if (above?.isConnected && above.parentElement === parent) parent.insertBefore(copy, above);
  // A part has neighbours — a card beside it, a bar above — and stays under the ones after it.
  else if (part) scope.after(copy);
  else parent.append(copy);
  for (const scroll of scrolls) scroll();

  const since = now();
  let lastChange = since;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let fading: Animation | null = null;
  const observer = new MutationObserver(records => {
    // A copy arriving or leaving, and anything inside one, is not the screen changing.
    const real = records.some(record => {
      if (inGhost(record.target)) return false;
      if (record.type !== 'childList') return true;
      return [...record.addedNodes, ...record.removedNodes].some(node => !inGhost(node));
    });
    if (real) lastChange = now();
  });
  observer.observe(parent, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    // Not `style`: the pointer's light writes it on every move (lib/pointer-glow.ts).
    attributeFilter: ['class', 'hidden', 'aria-busy', 'aria-pressed', 'aria-expanded', 'src']
  });

  const remove = () => {
    observer.disconnect();
    if (timer) clearTimeout(timer);
    fading?.cancel();
    copy.remove();
    ghosts.delete(remove);
  };
  const fade = () => {
    observer.disconnect();
    fading = copy.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: durationOf('--motion-fast', 150),
      easing:
        getComputedStyle(document.documentElement).getPropertyValue('--ease-fade').trim() ||
        'linear',
      fill: 'forwards'
    });
    fading.finished.then(remove, remove);
  };
  const anchor = copy.offsetParent;
  const check = () => {
    // The page went and took the copy with it: nothing is left to fade, and in a test the
    // window itself may be closed by now.
    if (!copy.isConnected) {
      timer = null;
      remove();
      return;
    }
    const at = now();
    // The box the copy is placed from is another one now (a look that positions its frame):
    // the copy stands elsewhere than what it covers. A cut is better than a picture out of place.
    if (copy.offsetParent !== anchor) {
      timer = null;
      remove();
      return;
    }
    const live = scope.isConnected ? scope : parent;
    const waiting =
      Boolean(live.querySelector(waitFor)) || (requests && fetchPendingSince(sincePage));
    // A copy of a placeholder over content that makes its own entrance is a skeleton laid on
    // top of the arrived list (owner, beta 25.11: "a half-transparent skeleton of four rows
    // over any content"). The content's fade-in is the second soft change; the placeholder
    // only has to be gone before its first frame. Not after a quiet spell, and not once
    // nothing is loading: the arrived rows have placeholders of their own (a thumbnail on its
    // way), and waiting for those kept the copy of the old one over the list for seconds.
    if (above !== null && copy.querySelector(PLACEHOLDER) && live.querySelector(ARRIVING)) {
      timer = null;
      remove();
      return;
    }
    if (!waiting && at - lastChange >= QUIET_MS) {
      timer = null;
      fade();
      return;
    }
    if (at - since >= holdMs) {
      timer = null;
      if (chain && waiting && above === null && scope.isConnected)
        hold(scope, sincePage, LATE_HOLD_MAX_MS, copy, { part, waitFor });
      fade();
      return;
    }
    timer = setTimeout(check, POLL_MS);
  };
  timer = setTimeout(check, POLL_MS);
  ghosts.add(remove);
  return true;
}

function reduced(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** The control a pointer has just been released on, so its click does not copy again. */
let released: { control: Element; at: number } | null = null;

/** Remembers whose menu the next press in a floating surface belongs to. */
function remember(event: Event) {
  const target = event.target;
  if (target instanceof Element && !target.closest(FLOATING)) opener = target;
}

function eligible(event: Event): Element | null {
  if (document.visibilityState === 'hidden' || reduced()) return null;
  if (document.documentElement.classList.contains('is-theming')) return null;
  if (event instanceof MouseEvent && (event.button !== 0 || event.metaKey || event.ctrlKey))
    return null;
  const target = event.target;
  if (!(target instanceof Element) || target.closest('[data-auto-ghost]')) return null;
  const control = target.closest(CONTROLS);
  // A link is the router's: it has a transition of its own.
  if (!control || control.closest('a[href]')) return null;
  return control;
}

function copyFor(control: Element) {
  const scope = scopeOf(control);
  if (scope) begin(scope);
}

/*
 * Taken when the pointer is released, not at the click: a control built on
 * press events (the component library's) has already changed the screen by
 * the time `click` is dispatched.
 */
function onRelease(event: PointerEvent) {
  remember(event);
  const control = eligible(event);
  if (!control) return;
  released = { control, at: now() };
  copyFor(control);
}

/** A click with no pointer behind it: the keyboard, or a label passing the press on. */
function onClick(event: MouseEvent) {
  remember(event);
  const control = eligible(event);
  if (!control) return;
  if (released && released.control === control && now() - released.at < 700) return;
  copyFor(control);
}

function onChange(event: Event) {
  if (!(event.target instanceof HTMLSelectElement)) return;
  const control = eligible(event) ?? event.target;
  if (!control.closest(OPT_OUT)) copyFor(control);
}

/** Installed once, at the root. Capture phase: the copy is taken before any handler runs. */
export function installAutoCrossfade() {
  if (installed || typeof document === 'undefined') return;
  if (typeof Element === 'undefined' || typeof Element.prototype.animate !== 'function') return;
  installed = true;
  document.addEventListener('pointerup', onRelease, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('change', onChange, true);
}
