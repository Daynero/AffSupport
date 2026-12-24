/**
 * A row of pills whose words change in place (the header).
 *
 * A pill that says something else has another width, and everything beside it stands somewhere
 * else in the very next frame. Animating the width would lay the page out on every frame, so
 * the row takes its final layout at once and the eye is led there:
 *
 *   - the pill keeps the old outline and closes or opens to the new one (`clip-path`), so words
 *     that need more room appear as the room does and never lie over a neighbour;
 *   - a word or a digit both faces share travels from its old place to its new one, and what
 *     came beside it travels along while it fades in;
 *   - what left fades out on the plate, carried along by the part it stood beside;
 *   - a neighbour that was pushed slides (`translate`).
 *
 * Interrupted, everything starts again from where it is seen, never from where it was headed.
 * Reduced motion keeps the fades and drops every move.
 *
 *   rememberPills(row)   before the change is committed (`BeforeChange`)
 *   morphPills(row)      after it, before the frame is painted (a layout effect)
 *
 * The markup is `components/ui/StatusPill.tsx`: `[data-pill]`, its `[data-pill-plate]`, and
 * `[data-piece]` for every part with an identity.
 */
interface Edges {
  left: number;
  right: number;
}
interface Seen extends Edges {
  figure: number;
  pieces: Map<string, { node: HTMLElement; rect: DOMRect; opacity: string }>;
}

const remembered = new WeakMap<Element, Map<HTMLElement, Seen>>();
const running = new WeakMap<Element, () => void>();
const outlines = new WeakMap<Element, { from: Edges; to: Edges; by: Animation }>();

const pillsOf = (row: Element) => row.querySelectorAll<HTMLElement>('[data-pill]');
const piecesOf = (pill: Element) =>
  [...pill.querySelectorAll<HTMLElement>('[data-piece]')].filter(
    piece => !piece.closest('[data-pill-plate]') && piece.getClientRects().length > 0
  );
const figureOf = (pill: Element) => {
  // The plate comes first and may still carry digits that are fading out.
  const leaving = pill.querySelector('[data-pill-plate]')?.textContent ?? '';
  const said = (pill.textContent ?? '').slice(leaving.length);
  return Number.parseInt(said.replace(/\D+/g, ''), 10) || 0;
};

function token(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}
function milliseconds(name: string, fallback: number): number {
  const raw = token(name, `${fallback}ms`);
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return fallback;
  return raw.endsWith('ms') ? value : value * 1000;
}

/** How much of the way is behind when a new word begins to show. */
const ROOM = 0.5;

/** The way of the part at `index`, or of the nearest part that has one: the next, then the last. */
const beside = (ways: (number | null)[], index: number) =>
  ways.slice(index).find(way => way !== null) ??
  ways
    .slice(0, index)
    .reverse()
    .find(way => way !== null) ??
  0;

const animated = () =>
  typeof document !== 'undefined' &&
  document.visibilityState !== 'hidden' &&
  typeof Element.prototype.animate === 'function';

/** The outline as it is seen now, halfway through a move included. */
function edgesOf(pill: HTMLElement): Edges {
  const { left, right } = pill.getBoundingClientRect();
  const outline = outlines.get(pill);
  const progress = outline?.by.effect?.getComputedTiming().progress;
  if (!outline || progress === null || progress === undefined) return { left, right };
  const at = (from: number, to: number) => from + (to - from) * progress;
  return {
    left: at(outline.from.left, outline.to.left),
    right: at(outline.from.right, outline.to.right)
  };
}

/** Notes where every pill of the row and each of its parts is seen. */
export function rememberPills(row: Element | null | undefined) {
  if (!row?.isConnected || remembered.has(row) || !animated()) return;
  const seen = new Map<HTMLElement, Seen>();
  for (const pill of pillsOf(row)) {
    const pieces: Seen['pieces'] = new Map();
    // What is still fading out from the change before is seen too, and goes on fading.
    const fading = pill.querySelectorAll<HTMLElement>('[data-pill-plate] > [data-piece]');
    for (const piece of [...piecesOf(pill), ...fading]) {
      const { opacity } = getComputedStyle(piece);
      const known = pieces.get(piece.dataset.piece!);
      if (known && Number(known.opacity) >= Number(opacity)) continue;
      pieces.set(piece.dataset.piece!, {
        node: piece.cloneNode(true) as HTMLElement,
        rect: piece.getBoundingClientRect(),
        opacity
      });
    }
    seen.set(pill, { ...edgesOf(pill), figure: figureOf(pill), pieces });
  }
  remembered.set(row, seen);
}

/** Leads the row from what was remembered to what it says now. */
export function morphPills(row: Element | null | undefined) {
  const seen = row && remembered.get(row);
  if (!row || !seen) return;
  remembered.delete(row);
  // Every running move ends first, so that what is read below is where things now belong.
  for (const pill of pillsOf(row)) running.get(pill)?.();
  if (!animated()) return;

  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const move = {
    duration: milliseconds('--motion-tab', 380),
    easing: token('--ease-tab', 'ease-out')
  };
  const fade = milliseconds('--motion-fade', 150);
  const soft = token('--ease-fade', 'ease-in-out');

  // Read everything, then write: one layout for the whole row.
  const plans = [...seen].flatMap(([pill, from]) => {
    if (!pill.isConnected) return [];
    const { left, right } = pill.getBoundingClientRect();
    const now = piecesOf(pill).map(node => ({ node, rect: node.getBoundingClientRect() }));
    return [{ pill, from, to: { left, right }, now, figure: figureOf(pill) }];
  });

  for (const { pill, from, to, now, figure } of plans) {
    const plate = pill.querySelector<HTMLElement>('[data-pill-plate]');
    const started: Animation[] = [];
    const ghosts: HTMLElement[] = [];
    const resized = Math.abs(from.right - from.left - (to.right - to.left)) > 0.5;
    const pushed = resized || still ? 0 : from.left - to.left;

    if (Math.abs(pushed) > 0.5)
      started.push(pill.animate([{ translate: `${pushed}px 0` }, { translate: '0 0' }], move));

    const wide: Edges = {
      left: Math.min(from.left, to.left),
      right: Math.max(from.right, to.right)
    };
    if (resized && !still && plate) {
      // The plate spans both outlines for the way; the pill is cut to the one it is at.
      plate.style.left = `${wide.left - to.left}px`;
      plate.style.right = `${to.right - wide.right}px`;
      const cut = (edges: Edges) =>
        `inset(0 ${to.right - edges.right}px 0 ${edges.left - to.left}px round ${token('--radius-full', '999px')})`;
      const by = pill.animate([{ clipPath: cut(from) }, { clipPath: cut(to) }], move);
      outlines.set(pill, { from, to, by });
      started.push(by);
    }

    // A figure that grew rolls up, one that fell rolls down.
    const way = figure < from.figure ? 1 : -1;
    const isMark = (key: string) => key.startsWith('mark:');
    const oldMark = [...from.pieces].find(([key]) => isMark(key))?.[1].rect;
    const kept = new Set<string>();
    /** How far each part is from where it, or the mark it replaces, was; null for a new word. */
    const ways = now.map(({ node, rect }) => {
      const key = node.dataset.piece!;
      const before = from.pieces.get(key)?.rect ?? (isMark(key) ? oldMark : undefined);
      if (from.pieces.has(key)) kept.add(key);
      return before ? before.left + before.width / 2 - rect.left - rect.width / 2 - pushed : null;
    });
    now.forEach(({ node }, index) => {
      const x = still ? 0 : beside(ways, index);
      const key = node.dataset.piece!;
      if (kept.has(key)) {
        // Caught halfway into a fade, it goes on from there.
        const opacity = from.pieces.get(key)!.opacity;
        if (Math.abs(x) > 0.5 || opacity !== '1')
          started.push(
            node.animate(
              [
                { opacity, translate: `${x}px 0` },
                { opacity: 1, translate: '0 0' }
              ],
              move
            )
          );
        return;
      }
      const lift = still || isMark(key) ? '0' : `${-0.55 * way}em`;
      started.push(
        node.animate(
          [
            { opacity: 0, translate: `${x}px ${lift}` },
            // A word waits for its room: shown at once it would lie over the mark before it.
            ...(still || isMark(key) ? [] : [{ opacity: 0, offset: ROOM }]),
            { opacity: 1, translate: '0 0' }
          ],
          still ? { duration: fade, easing: soft } : move
        )
      );
    });
    if (plate) {
      const ground = pill.getBoundingClientRect();
      const origin = resized && !still ? wide.left : to.left + pushed;
      const left = [...from.pieces];
      const newWay = (match: (key: string) => boolean) => {
        const way = ways[now.findIndex(({ node }) => match(node.dataset.piece!))];
        return way === null || way === undefined ? null : -way;
      };
      const drifts = left.map(([key]) => newWay(isMark(key) ? isMark : other => other === key));
      left.forEach(([key, { node, rect, opacity }], index) => {
        if (kept.has(key)) return;
        node.style.position = 'absolute';
        node.style.margin = '0';
        node.style.left = `${rect.left - origin}px`;
        node.style.top = `${rect.top - ground.top}px`;
        plate.append(node);
        ghosts.push(node);
        started.push(
          node.animate([{ opacity }, { opacity: 0 }], {
            duration: fade,
            easing: soft,
            fill: 'forwards'
          })
        );
        if (still) return;
        const drop = isMark(key) ? '0' : `${0.55 * way}em`;
        started.push(
          node.animate(
            [{ translate: '0 0' }, { translate: `${beside(drifts, index)}px ${drop}` }],
            move
          )
        );
      });
    }
    if (!started.length) continue;

    let over = false;
    const end = () => {
      if (over) return;
      over = true;
      for (const animation of started) animation.cancel();
      for (const ghost of ghosts) ghost.remove();
      plate?.style.removeProperty('left');
      plate?.style.removeProperty('right');
      outlines.delete(pill);
      if (running.get(pill) === end) running.delete(pill);
    };
    running.set(pill, end);
    void Promise.allSettled(started.map(animation => animation.finished)).then(end);
  }
}
