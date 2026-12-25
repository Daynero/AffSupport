import { fill, put } from './motion';
import { createPanel } from './panel';
import type { ShowWords } from './show-words';
import type { ToolShowId } from './stories';

/** The wall's cell a show opens from: its centre and radius in pixels of the pinned scene. */
export type Cell = { x: number; y: number; rp: number };

/** What the page's director holds. Every call is safe before the stage is on the page. */
export type StageHandle = {
  /** The section itself, for scrolling to it. */
  readonly element: HTMLElement | null;
  /** The tool whose show is on now. */
  readonly tool: ToolShowId;
  /** False until a tool was picked: the first opening chooses it by the cell under it. */
  readonly ready: boolean;
  /** Whether the show needs frames. */
  readonly busy: boolean;
  /** `byPerson` ends the automatic walk along the tabs. */
  pick(tool: ToolShowId, byPerson?: boolean): void;
  /** Draws the first show ahead of its opening, without choosing it: that is still `pick`'s. */
  prepare(): void;
  /** How far the current show is open, 0…1, and out of which cell. */
  setOpen(q: number, cell?: Cell | null): void;
  /** The title and the tabs over the show, 0…1. */
  setHeads(share: number): void;
  /** Whether the scene is drawn at all, and whether a person can reach into it. */
  setShown(shown: boolean, reachable: boolean): void;
  /** Moves the story on by the seconds passed. */
  frame(seconds: number): void;
  /** Reads the sizes again and draws. Also happens by itself when the panel changes size. */
  size(): void;
  /** Lets the pictures load. `prepare` does it too, and so does `setOpen` above zero. */
  load(): void;
};

/** Below this the show is still a cell opening, and its story waits. */
const OPEN_ENOUGH = 0.55;

export type StageOptions = {
  calm: boolean;
  /** Inside the pinned first screen, where the director opens it; otherwise open at once. */
  pinned: boolean;
  words: () => ShowWords;
  onPick: (tool: ToolShowId) => void;
  /** Something started that needs frames. */
  onWake: () => void;
  /** Kept over a new start: a tool list or a motion setting may change under a reader. */
  start?: { tool: ToolShowId; ready: boolean; open: number };
};

export type Stage = Omit<StageHandle, 'element'> & { readonly open: number; destroy(): void };

export function createStage(section: HTMLElement, options: StageOptions): Stage {
  const { calm, pinned, words, onPick, onWake, start } = options;
  const holder = section.querySelector<HTMLElement>('.hs-panels')!;
  const heads = section.querySelectorAll<HTMLElement>('.hs-head, .hs-tabbar');
  const marks = section.querySelectorAll<HTMLElement>('.hs-tab-time');
  const panels = [...section.querySelectorAll<HTMLElement>('.hs-panel')].map(element =>
    createPanel(element, { calm, words })
  );
  const standing = calm || !pinned;
  let current = Math.max(
    0,
    panels.findIndex(panel => panel.id === start?.tool)
  );
  let ready = standing || (start?.ready ?? false);
  let open = standing ? 1 : (start?.open ?? 0);
  let from: Cell | null = null;
  let auto = true;
  /** The pointer rests on the panel, or the keyboard is inside: the tabs do not walk on. */
  let over = false;
  let inside = false;
  let seen = false;
  /** The panel's centre inside the section; forgotten when anything on the page moves. */
  let middle: readonly [number, number] | null = null;
  const now = () => panels[current]!;

  const measure = () => {
    const panel = holder.getBoundingClientRect();
    const box = section.getBoundingClientRect();
    return (middle = [
      panel.left - box.left + panel.width / 2,
      panel.top - box.top + panel.height / 2
    ] as const);
  };
  /** Cuts the current panel for where it stands between its cell and the open panel. */
  const cut = () => {
    if (!from) return now().opener.set(open);
    const [x, y] = middle ?? measure();
    now().opener.set(open, from.rp, from.x - x, from.y - y);
  };
  const show = () => {
    panels.forEach((panel, index) => {
      panel.visible = seen && index === current;
    });
  };

  const stage: Stage = {
    get tool() {
      return now().id as ToolShowId;
    },
    get ready() {
      return ready;
    },
    get open() {
      return open;
    },
    get busy() {
      return !calm && seen && !document.hidden && open > OPEN_ENOUGH;
    },
    pick(tool, byPerson = false) {
      const next = panels.findIndex(panel => panel.id === tool);
      if (byPerson) auto = false;
      if (next < 0 || (next === current && ready)) return;
      ready = true;
      current = next;
      show();
      now().seek(0);
      cut();
      onPick(tool);
      onWake();
    },
    prepare() {
      // The pictures come first: without them the opening's first frame would style and decode all.
      stage.load();
      if (ready) return;
      now().seek(0);
      cut();
    },
    setOpen(q, cell) {
      open = q;
      from = q < 1 ? (cell ?? null) : null;
      if (q > 0) stage.load();
      cut();
      if (q >= 1) for (const panel of panels) if (panel !== now()) panel.opener.set(1);
    },
    setHeads(share) {
      for (const head of heads) put(head, '--hive-head', share.toFixed(3));
    },
    setShown(shown, reachable) {
      put(section, 'visibility', shown ? 'visible' : 'hidden');
      if (section.inert !== !reachable) section.inert = !reachable;
      // What becomes inert loses the focus without a word.
      if (!reachable) inside = false;
    },
    frame(seconds) {
      if (!stage.busy) return;
      if (now().step(seconds) && auto && !over && !inside && panels.length > 1)
        stage.pick(panels[(current + 1) % panels.length]!.id as ToolShowId);
      now().draw();
      marks.forEach((mark, index) => fill(mark, index === current && auto ? now().t : 0));
    },
    size() {
      for (const panel of panels) panel.size();
      measure();
      for (const panel of panels) {
        panel.draw();
        // Forgotten with the size, so the outline is cut again for the new one.
        if (panel !== now()) panel.opener.set(1);
      }
      cut();
    },
    load() {
      section.classList.add('is-near');
    },
    destroy() {
      watcher?.disconnect();
      near?.disconnect();
      sizes?.disconnect();
      holder.removeEventListener('pointerenter', enter);
      holder.removeEventListener('pointerleave', leave);
      holder.removeEventListener('pointerdown', touch);
      section.removeEventListener('focusin', focusIn);
      section.removeEventListener('focusout', focusOut);
      document.removeEventListener('visibilitychange', wake);
      for (const panel of panels) panel.destroy();
    }
  };

  const enter = (event: PointerEvent) => {
    over = event.pointerType !== 'touch';
  };
  const leave = () => {
    over = false;
  };
  // A finger never says that it has left, so its first touch ends the walk like a picked tab.
  const touch = (event: PointerEvent) => {
    if (event.pointerType === 'touch') auto = false;
  };
  const focusIn = () => {
    inside = true;
  };
  const focusOut = (event: FocusEvent) => {
    inside = section.contains(event.relatedTarget as Node | null);
  };
  holder.addEventListener('pointerenter', enter);
  holder.addEventListener('pointerleave', leave);
  holder.addEventListener('pointerdown', touch);
  section.addEventListener('focusin', focusIn);
  section.addEventListener('focusout', focusOut);
  // A hidden tab draws no frames; back in front, the story goes on.
  const wake = () => {
    if (stage.busy) onWake();
  };
  document.addEventListener('visibilitychange', wake);

  const watching = typeof IntersectionObserver !== 'undefined';
  const watcher = watching
    ? new IntersectionObserver(entries => {
        seen = entries.at(-1)?.isIntersecting ?? false;
        show();
        if (seen) onWake();
      })
    : null;
  watcher?.observe(section);
  // In the pinned scene the section is on screen from the start, behind the wall: there
  // `prepare` and `setOpen`, which the director calls, fetch the pictures.
  const near =
    watching && !pinned
      ? new IntersectionObserver(
          (entries, self) => {
            if (!entries.some(entry => entry.isIntersecting)) return;
            self.disconnect();
            stage.load();
          },
          { rootMargin: '100% 0px' }
        )
      : null;
  if (near) near.observe(section);
  else if (!pinned) stage.load();

  let width = 0;
  let height = 0;
  const sizes =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => {
          middle = null;
          if (holder.offsetWidth === width && holder.offsetHeight === height) return;
          width = holder.offsetWidth;
          height = holder.offsetHeight;
          stage.size();
        });
  sizes?.observe(holder);
  sizes?.observe(document.body);

  stage.size();
  if (standing) onPick(now().id as ToolShowId);
  return stage;
}
