import {
  between,
  hasSize,
  inBoth,
  LANDING_PHONE_TO,
  LANDING_WIDE_FROM,
  onScreens,
  reach,
  round,
  stronger,
  type LandingBox
} from './size.js';
import {
  LANDING_MAX_ADDED,
  LANDING_MAX_FREE,
  type LandingAlign,
  type LandingEditState,
  type LandingFree,
  type LandingFreeOn,
  type LandingMedia,
  type LandingPlace
} from './types.js';

/** Where pictures and videos stand: moved, aligned, removed, or added by a person. */

const ADDED = /^n\d{1,6}$/u;

/** `n1`, `n2`…: a field the landing did not have. Its own media are `m1`, `m2`… */
export function isAddedId(value: unknown): value is string {
  return typeof value === 'string' && ADDED.test(value);
}

/** The landing's media and the added ones. Removed ones are still among them: `isGone` tells. */
export function mediaNow(media: readonly LandingMedia[], state: LandingEditState): LandingMedia[] {
  const added = Object.entries(state.added).map(([id, { page }]): LandingMedia => ({
    id,
    kind: 'image',
    page,
    file: null,
    sprite: false
  }));
  return [...media, ...added];
}

export function isGone(state: LandingEditState, id: string): boolean {
  return state.places[id]?.gone === true;
}

/** Whether `placeCss` writes the size of this one; of all the others `scaleCss` does. */
export function isPlaced(state: LandingEditState, id: string): boolean {
  const place = state.places[id];
  return Boolean(state.added[id] ?? place?.to ?? place?.align);
}

/** Which free place a screen this wide goes by; null: there everything stays in the flow. */
export function freeOn(width: number): LandingFreeOn | null {
  return width >= LANDING_WIDE_FROM ? 'free' : width < LANDING_PHONE_TO ? 'phone' : null;
}

/** Whether `placeCss` writes anything about it. */
export function isLaid(state: LandingEditState, id: string): boolean {
  const place = state.places[id];
  return isPlaced(state, id) || Boolean(place?.free ?? place?.phone);
}

function without<T>(all: Readonly<Record<string, T>>, id: string): Record<string, T> {
  return Object.fromEntries(Object.entries(all).filter(([key]) => key !== id));
}

/** Its turn among the others stays as it was: only `movePlace` puts it last. */
function writePlace(state: LandingEditState, id: string, place: LandingPlace): LandingEditState {
  if (!Object.keys(place).length) {
    return state.places[id] ? { ...state, places: without(state.places, id) } : state;
  }
  return { ...state, places: { ...state.places, [id]: place } };
}

/** Next to another piece of the page, after everything already put there; null: back home. */
export function movePlace(
  state: LandingEditState,
  id: string,
  to: LandingPlace['to'] | null
): LandingEditState {
  const { to: before, free, phone, ...rest } = state.places[id] ?? {};
  if (!to) {
    // An added field has no home to go back to.
    if (!before || state.added[id]) return state;
    return writePlace(state, id, rest);
  }
  if (isAddedId(id) && !state.added[id]) return state;
  const beside = (one: LandingPlace['to']) => one?.at === to.at && one.side === to.side;
  const queue = Object.keys(state.places).filter(key => beside(state.places[key]!.to));
  if (beside(before) && queue.at(-1) === id && !free && !phone) return state;
  const next: LandingPlace = { ...rest, to: { at: to.at, side: to.side } };
  return { ...state, places: { ...without(state.places, id), [id]: next } };
}

export function alignPlace(
  state: LandingEditState,
  id: string,
  align: LandingAlign | null
): LandingEditState {
  const { align: before, ...rest } = state.places[id] ?? {};
  if ((before ?? null) === align || (isAddedId(id) && !state.added[id])) return state;
  return writePlace(state, id, align ? { ...rest, align } : rest);
}

/** Over the page, so far from its place on this kind of screen; null: back into the flow there. */
export function freePlace(
  state: LandingEditState,
  id: string,
  free: LandingFree | null,
  on: LandingFreeOn = 'free'
): LandingEditState {
  const rest = { ...state.places[id] };
  const before = rest[on];
  delete rest[on];
  const within = (one: number) =>
    round(Math.max(-LANDING_MAX_FREE, Math.min(LANDING_MAX_FREE, one)));
  const next = free && { x: within(free.x), y: within(free.y) };
  if (before?.x === next?.x && before?.y === next?.y) return state;
  if (isAddedId(id) && !state.added[id]) return state;
  return writePlace(state, id, next ? { ...rest, [on]: next } : rest);
}

/** As it came: in its own place, by the page's own rules. An added field stays where it was put. */
export function homePlace(state: LandingEditState, id: string): LandingEditState {
  const { to, gone } = state.places[id] ?? {};
  const kept = { ...(to && state.added[id] ? { to } : {}), ...(gone ? { gone } : {}) };
  return isLaid(state, id) ? writePlace(state, id, kept) : state;
}

/** The next number no added field has. */
export function freeAddedId(state: LandingEditState): string {
  const taken = [state.added, state.places, state.media]
    .flatMap(all => Object.keys(all))
    .filter(isAddedId)
    .map(id => Number(id.slice(1)));
  return `n${Math.max(0, ...taken) + 1}`;
}

/** A new empty field; `id` is null when there are as many as a project holds. */
export function addPlace(
  state: LandingEditState,
  page: string,
  to: NonNullable<LandingPlace['to']>
): { state: LandingEditState; id: string | null } {
  if (Object.keys(state.added).length >= LANDING_MAX_ADDED) return { state, id: null };
  const id = freeAddedId(state);
  const next = { ...state, added: { ...state.added, [id]: { page } } };
  return { state: movePlace(next, id, to), id };
}

/** Off the page: an added field for good, the landing's own until it is asked back. */
export function removeMedia(state: LandingEditState, id: string): LandingEditState {
  if (isAddedId(id)) {
    if (!state.added[id]) return state;
    return {
      ...state,
      added: without(state.added, id),
      places: without(state.places, id),
      media: without(state.media, id)
    };
  }
  if (isGone(state, id)) return state;
  return writePlace(state, id, { ...state.places[id], gone: true });
}

/** Back where it was, with the file and the size it had. */
export function restoreMedia(state: LandingEditState, id: string): LandingEditState {
  if (!isGone(state, id)) return state;
  const rest = { ...state.places[id] };
  delete rest.gone;
  return writePlace(state, id, rest);
}

/**
 * Changes only when the frame has to be opened anew: something was moved, removed, added or put
 * back on this page. A file, a size and an alignment go into the open frame as they are. A place
 * does not say its page; without `media` those of every page count.
 */
export function layoutKey(
  state: LandingEditState,
  page: string,
  media?: readonly LandingMedia[]
): string {
  const elsewhere = new Set(media?.filter(item => item.page !== page).map(item => item.id));
  const here = (id: string) =>
    state.added[id] ? state.added[id].page === page : !elsewhere.has(id);
  const gone: string[] = [];
  const queues = new Map<string, string[]>();
  for (const [id, place] of Object.entries(state.places)) {
    if (!here(id)) continue;
    if (place.gone) gone.push(id);
    else if (place.to) {
      const beside = `${place.to.at}:${place.to.side}`;
      queues.set(beside, [...(queues.get(beside) ?? []), id]);
    }
  }
  const lost = Object.keys(state.added).filter(id => here(id) && !state.places[id]?.to);
  return JSON.stringify([[...queues].sort(([a], [b]) => (a < b ? -1 : 1)), gone.sort(), lost]);
}

/** What an added field is taken to measure: it has no original to be measured. */
export const LANDING_ADDED_BOXES: readonly LandingBox[] = [
  { v: 390, w: 300, h: 225, x: 195 },
  { v: 1440, w: 480, h: 360, x: 720 }
];

const MARGINS: Record<LandingAlign, string> = {
  left: 'margin-left:0;margin-right:auto;',
  center: 'margin-left:auto;margin-right:auto;',
  right: 'margin-left:auto;margin-right:0;',
  full: 'margin-left:0;margin-right:0;'
};

/**
 * The size and the side of everything moved, aligned or added, in place of `scaleCss`: there the
 * width is counted from the column the picture stood in, and here it stands in another. `name` gives
 * the selector of the element itself, by its id. One text for the preview and the exported page.
 *
 * Never wider than its new place, and as high as its own proportions make it. On screens it was not
 * measured on it keeps the width of its file, within the same bounds.
 */
export function placeCss(
  state: LandingEditState,
  media: readonly LandingMedia[],
  boxes: Readonly<Record<string, readonly LandingBox[]>>,
  name: (id: string) => string
): string {
  const laid = mediaNow(media, state).filter(
    ({ id, kind }) => kind !== 'background' && isLaid(state, id) && !isGone(state, id)
  );
  const css = laid.map(item => {
    const own = boxes[item.id] ?? [];
    const selector = stronger(name(item.id));
    const placed = isPlaced(state, item.id) ? onePlace(state, item, own, selector) : '';
    // Above the rules of a size, whichever of the two wrote them.
    const over = FREE.map(kind => oneFree(state, item, own, stronger(selector), kind));
    return inBoth(placed + over.join(''));
  });
  return css.join('');
}

const FREE = [
  { on: 'free', from: LANDING_WIDE_FROM, to: Infinity },
  { on: 'phone', from: 0, to: LANDING_PHONE_TO }
] as const;

/**
 * Over the page: out of the flow, and away from the very point where it would stand in it, so the
 * piece it belongs to takes it along. Counted in its own widths, the distance grows with it from
 * one screen to the next; `scale` is taken out of it, or a size would move the picture too.
 */
function oneFree(
  state: LandingEditState,
  { id, kind }: LandingMedia,
  measured: readonly LandingBox[],
  selector: string,
  { on, from, to }: (typeof FREE)[number]
): string {
  const free = state.places[id]?.[on];
  if (!free) return '';
  const scale = state.media[id]?.scale ?? 100;
  const known = knownBoxes(state, id, measured);
  const player = kind === 'embed' && !state.media[id]?.file;
  const write = (rules: string) => `${selector}{${rules.replaceAll(';', '!important;')}}`;
  const always =
    'box-sizing:border-box;display:block;position:absolute;inset:auto;float:none;margin:0;' +
    'transform:none;min-width:0;max-width:100vw;min-height:0;max-height:none;height:auto;' +
    `z-index:5;translate:${round((free.x * 100) / scale)}% ${free.y}px;` +
    (player ? (known.length ? shape(known.at(-1)!) : 'width:320px;aspect-ratio:16/9;') : '');
  const widths = widthsOf(known, scale, player).flatMap(one => {
    const [start, end] = [Math.max(from, one.from), Math.min(to, one.to)];
    return start < end ? [onScreens(start, end, write(one.rules))] : [];
  });
  // Near the edge of a wide screen it would be past the edge of a narrower one.
  const edge = 'body{overflow-x:clip}';
  return onScreens(from, to, write(always) + edge) + widths.join('');
}

const shape = (box: LandingBox) => `aspect-ratio:${round(box.w)}/${round(box.h)};`;

const knownBoxes = (state: LandingEditState, id: string, measured: readonly LandingBox[]) =>
  (state.added[id] ? LANDING_ADDED_BOXES : measured)
    .filter(box => hasSize(box) && box.v > 0)
    .slice()
    .sort((a, b) => a.v - b.v);

/** The width from screen to screen, as the original has it. */
function widthsOf(known: readonly LandingBox[], scale: number, player: boolean) {
  if (!known.length) return [];
  const { from, to } = reach(known);
  const pairs =
    known.length === 1 ? [[known[0]!, known[0]!]] : known.slice(1).map((b, i) => [known[i]!, b]);
  return pairs.map(([a, b], index) => {
    const wide = (box: LandingBox) => (box.w * scale) / 100;
    const width = between(wide(a!), wide(b!), a!.v, b!.v);
    // Known on one screen only: one a little narrower keeps its share of it.
    const share = a === b ? round(Math.min(100, Math.max(scale, (a!.w / a!.v) * 100))) : 100;
    return {
      from: index === 0 ? from : a!.v,
      to,
      rules: `width:min(${width}, ${share}vw);${player ? shape(a!) : ''}`
    };
  });
}

function onePlace(
  state: LandingEditState,
  { id, kind }: LandingMedia,
  measured: readonly LandingBox[],
  selector: string
): string {
  const place = state.places[id] ?? {};
  const scale = state.media[id]?.scale ?? 100;
  const known = knownBoxes(state, id, measured);
  // A player has no proportions of its own to be as high as.
  const player = kind === 'embed' && !state.media[id]?.file;
  const write = (rules: string) => `${selector}{${rules.replaceAll(';', '!important;')}}`;
  // The page may have pinned it to a corner of the place it was taken from.
  const loose = place.to ? 'position:static;float:none;transform:none;' : '';
  const always =
    'box-sizing:border-box;height:auto;min-width:0;max-width:100%;min-height:0;' +
    `max-height:none;flex:0 1 auto;${loose}${MARGINS[place.align ?? 'center']}` +
    (player ? (known.length ? shape(known.at(-1)!) : 'aspect-ratio:16/9;') : '');
  const full = place.align === 'full' || (player && !known.length);
  // Where the landing hides it nothing brings it to sight: a phone may have a picture of its own.
  if (full) {
    const { from, to } = known.length ? reach(known) : { from: 0, to: Infinity };
    const seen = write('display:block;');
    return write(`${always}width:${Math.min(100, scale)}%;`) + onScreens(from, to, seen);
  }
  const widths = widthsOf(known, scale, player).map(({ from, to, rules }) =>
    onScreens(from, to, write(`display:block;${rules}`))
  );
  return write(always) + widths.join('');
}
