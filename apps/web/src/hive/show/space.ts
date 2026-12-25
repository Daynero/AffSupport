import { clamp } from './motion';
import { createPanel } from './panel';
import type { ShowWords } from './show-words';
import type { SpaceShowId } from './stories';

/** What the page's director holds. Every call is safe before the block is on the page. */
export type SpaceHandle = {
  readonly element: HTMLElement | null;
  /** The article of one section, for scrolling to it; null when the section is not shown. */
  article(section: SpaceShowId): HTMLElement | null;
  readonly busy: boolean;
  /** Opens the panels by where the page is scrolled. Reads no layout. */
  scroll(): void;
  /** Moves the visible stories on by the seconds passed. */
  frame(seconds: number): void;
  /** Reads the sizes again and draws. Also happens by itself when a panel changes size. */
  size(): void;
  /** Puts a story at a moment, 0…1: a jump to a section starts it over. */
  seek(section: SpaceShowId, t?: number): void;
};

export type Space = Omit<SpaceHandle, 'element' | 'article'> & { destroy(): void };

/** Two screens ahead: time enough for a section's pictures and clips to arrive. */
const NEAR = '200% 0px';
/**
 * In a still page the sections start right under the first screen and the tools: looking that far
 * ahead would fetch them as the page opens.
 */
const NEAR_STILL = '100% 0px 50%';
/** A story runs only while its panel is in the middle of the screen. */
const SEEN = '-22% 0px -22% 0px';

export function createSpace(
  block: HTMLElement,
  {
    calm,
    still = false,
    words,
    onWake
  }: { calm: boolean; still?: boolean; words: () => ShowWords; onWake: () => void }
): Space {
  const sections = [...block.querySelectorAll<HTMLElement>('.hs-section')].map(article => {
    const element = article.querySelector<HTMLElement>('.hs-panel')!;
    return {
      article,
      element,
      frame: element.parentElement!,
      panel: createPanel(element, { calm, words })
    };
  });
  /** Each panel's centre on the page and its width; forgotten when the page changes height. */
  let places: Array<readonly [centre: number, width: number]> | null = null;

  const measure = () =>
    (places = sections.map(({ frame }) => {
      const box = frame.getBoundingClientRect();
      return [box.top + window.scrollY + box.height / 2, box.width] as const;
    }));
  const load = (article: HTMLElement) => {
    article.classList.add('is-near');
    const saving = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
      ?.saveData;
    if (calm || saving) return;
    sections.find(section => section.article === article)?.panel.loadClips();
  };

  const space: Space = {
    get busy() {
      return !calm && !document.hidden && sections.some(({ panel }) => panel.visible);
    },
    scroll() {
      if (calm) return;
      const now = places ?? measure();
      const screen = window.innerHeight;
      const top = window.scrollY;
      sections.forEach(({ panel }, index) => {
        const [centre, width] = now[index]!;
        const q = clamp((screen * 1.02 - (centre - top)) / (screen * 0.42));
        panel.opener.set(q, Math.min(190, width * 0.3));
      });
    },
    frame(seconds) {
      if (calm || document.hidden) return;
      for (const { panel } of sections) {
        if (!panel.visible) continue;
        panel.step(seconds);
        panel.draw();
      }
    },
    size() {
      for (const { panel } of sections) panel.size();
      measure();
      for (const { panel } of sections) panel.draw();
      // Less motion may be asked for on an open page: what was left half shut opens whole.
      if (calm) for (const { panel } of sections) panel.opener.set(1);
      else space.scroll();
    },
    seek(id, t = 0) {
      sections.find(({ panel }) => panel.id === id)?.panel.seek(t);
    },
    destroy() {
      seen?.disconnect();
      near?.disconnect();
      sizes?.disconnect();
      document.removeEventListener('visibilitychange', hide);
      for (const { panel } of sections) panel.destroy();
    }
  };

  const watching = typeof IntersectionObserver !== 'undefined';
  const seen = watching
    ? new IntersectionObserver(
        entries => {
          for (const entry of entries) {
            const section = sections.find(({ element }) => element === entry.target);
            if (section) section.panel.visible = entry.isIntersecting;
          }
          if (space.busy) onWake();
        },
        { rootMargin: SEEN }
      )
    : null;
  const near = watching
    ? new IntersectionObserver(
        entries => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            near?.unobserve(entry.target);
            load(entry.target as HTMLElement);
          }
        },
        { rootMargin: still ? NEAR_STILL : NEAR }
      )
    : null;
  for (const { article, element } of sections) {
    seen?.observe(element);
    if (near) near.observe(article);
    else load(article);
  }

  // A hidden tab draws no frames, so nothing else would stop a clip that is playing.
  const hide = () => {
    if (document.hidden) for (const { panel } of sections) panel.stopClips();
    else if (space.busy) onWake();
  };
  document.addEventListener('visibilitychange', hide);

  const known = new Map<Element, string>();
  const sizes =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => {
          places = null;
          let resized = false;
          for (const { frame } of sections) {
            const now = `${frame.offsetWidth}x${frame.offsetHeight}`;
            if (known.get(frame) !== now) resized = true;
            known.set(frame, now);
          }
          if (resized) space.size();
        });
  sizes?.observe(document.body);
  for (const { frame } of sections) sizes?.observe(frame);

  space.size();
  return space;
}
