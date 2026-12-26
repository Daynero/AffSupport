import {
  between,
  hasSize,
  inBoth,
  onScreens,
  reach,
  round,
  stronger,
  type LandingBox
} from './size.js';
import {
  LANDING_MAX_ADDED,
  type LandingAlign,
  type LandingEditState,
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
  const { to: before, ...rest } = state.places[id] ?? {};
  delete rest.free;
  if (!to) {
    // An added field has no home to go back to.
    if (!before || state.added[id]) return state;
    return writePlace(state, id, rest);
  }
  if (isAddedId(id) && !state.added[id]) return state;
  const beside = (one: LandingPlace['to']) => one?.at === to.at && one.side === to.side;
  const queue = Object.keys(state.places).filter(key => beside(state.places[key]!.to));
  if (beside(before) && queue.at(-1) === id && !state.places[id]!.free) return state;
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

export function freePlace(
  state: LandingEditState,
  id: string,
  free: { x: number; y: number } | null
): LandingEditState {
  const { free: before, ...rest } = state.places[id] ?? {};
  if (before?.x === free?.x && before?.y === free?.y) return state;
  if (isAddedId(id) && !state.added[id]) return state;
  return writePlace(state, id, free ? { ...rest, free: { x: free.x, y: free.y } } : rest);
}

/** A new empty field; `id` is null when there are as many as a project holds. */
export function addPlace(
  state: LandingEditState,
  page: string,
  to: NonNullable<LandingPlace['to']>
): { state: LandingEditState; id: string | null } {
  if (Object.keys(state.added).length >= LANDING_MAX_ADDED) return { state, id: null };
  const taken = [state.added, state.places, state.media]
    .flatMap(all => Object.keys(all))
    .filter(isAddedId)
    .map(id => Number(id.slice(1)));
  const id = `n${Math.max(0, ...taken) + 1}`;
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
  return mediaNow(media, state)
    .filter(({ id, kind }) => kind !== 'background' && isPlaced(state, id) && !isGone(state, id))
    .map(item => inBoth(onePlace(state, item, boxes[item.id] ?? [], stronger(name(item.id)))))
    .join('');
}

function onePlace(
  state: LandingEditState,
  { id, kind }: LandingMedia,
  measured: readonly LandingBox[],
  selector: string
): string {
  const place = state.places[id] ?? {};
  const scale = state.media[id]?.scale ?? 100;
  const known = (state.added[id] ? LANDING_ADDED_BOXES : measured)
    .filter(box => hasSize(box) && box.v > 0)
    .slice()
    .sort((a, b) => a.v - b.v);
  // A player has no proportions of its own to be as high as.
  const player = kind === 'embed' && !state.media[id]?.file;
  const shape = (box: LandingBox) => `aspect-ratio:${round(box.w)}/${round(box.h)};`;
  const write = (rules: string) => `${selector}{${rules.replaceAll(';', '!important;')}}`;
  // The page may have pinned it to a corner of the place it was taken from.
  const loose = place.to ? 'position:static;float:none;transform:none;' : '';
  const always =
    'box-sizing:border-box;display:block;height:auto;min-width:0;max-width:100%;min-height:0;' +
    `max-height:none;flex:0 1 auto;${loose}${MARGINS[place.align ?? 'center']}` +
    (player ? (known.length ? shape(known.at(-1)!) : 'aspect-ratio:16/9;') : '');
  if (place.align === 'full') return write(`${always}width:${Math.min(100, scale)}%;`);
  if (!known.length) return write(player ? `${always}width:${Math.min(100, scale)}%;` : always);
  const { from, to } = reach(known);
  const pairs =
    known.length === 1 ? [[known[0]!, known[0]!]] : known.slice(1).map((b, i) => [known[i]!, b]);
  const widths = pairs.map(([a, b], index) => {
    const wide = (box: LandingBox) => (box.w * scale) / 100;
    const width = between(wide(a!), wide(b!), a!.v, b!.v);
    // Known on one screen only: one a little narrower keeps its share of it.
    const share = a === b ? round(Math.min(100, Math.max(scale, (a!.w / a!.v) * 100))) : 100;
    const text = write(`width:min(${width}, ${share}vw);${player ? shape(a!) : ''}`);
    return onScreens(index === 0 ? from : a!.v, to, text);
  });
  return write(always) + widths.join('');
}
