import { createClips } from './clips';
import { createOpener, type Opener } from './opener';
import type { ShowWords } from './show-words';
import { NOWHERE, STORIES, type Places, type ShowId } from './stories';

export type Panel = {
  readonly id: ShowId;
  readonly opener: Opener;
  /** Where the story stands, 0…1. */
  readonly t: number;
  /** Whether somebody can see it: clips play only then. */
  visible: boolean;
  /** Reads sizes only; `draw` writes. The two are apart so that a page is laid out once. */
  size(): void;
  draw(): void;
  seek(t: number): void;
  /** Moves the story on. True when it came to its end and started again. */
  step(seconds: number): boolean;
  loadClips(): void;
  stopClips(): void;
  destroy(): void;
};

/** One show inside its panel (`.hs-panel`): the story's clock and everything it moves. */
export function createPanel(
  element: HTMLElement,
  { calm, words }: { calm: boolean; words: () => ShowWords }
): Panel {
  const id = element.dataset.show as ShowId;
  const story = STORIES[id];
  const body = element.querySelector<HTMLElement>('.hs-body')!;
  const parts: Record<string, HTMLElement[]> = {};
  for (const part of body.querySelectorAll<HTMLElement>('[data-part]'))
    (parts[part.dataset.part!] ??= []).push(part);
  const clips = createClips(body);
  const opener = createOpener(element);
  let places: Places | null = null;
  let t = 0;
  let visible = false;

  const measure = () => (places = story.measure?.(parts, body) ?? NOWHERE);
  const panel: Panel = {
    id,
    opener,
    get t() {
      return t;
    },
    get visible() {
      return visible;
    },
    set visible(now) {
      visible = now;
      if (!now) clips.stop();
    },
    size() {
      opener.size();
      measure();
    },
    draw() {
      const now = places ?? measure();
      story.draw({
        parts,
        t: calm ? (now.rest ?? story.rest) : t,
        words: words(),
        places: now,
        play: (holder, on) => clips.play(holder, on && visible && !document.hidden)
      });
    },
    seek(to) {
      t = to;
      panel.draw();
    },
    step(seconds) {
      t += seconds / story.seconds;
      const over = t >= 1;
      if (over) t = 0;
      return over;
    },
    loadClips: () => void clips.load(),
    stopClips: clips.stop,
    destroy: clips.destroy
  };
  return panel;
}
