/**
 * The montage document's arithmetic, apart from React so it can be tested alone: its history,
 * and every operation the timeline, the panels and the keys perform on it. An operation takes a
 * document and gives back another, or the same one when it changes nothing.
 */

import {
  captionCues,
  type BurnedCaptions,
  type CaptionCue,
  fixedWords,
  clipVolume,
  INSERT_HOOK_MIN_MS,
  INSERT_VOLUME_MAX,
  insertFrame,
  INSERTS_SLOT_LIMIT,
  besideOwn,
  INSERTS_MIN_SLOT_MS,
  insertZoomScale,
  pickHookClip,
  rerollInsertPlacement,
  usableWindow,
  blurredLike,
  ownBlur,
  withBlurOf,
  type Blurred,
  type InsertClip,
  type InsertFrame,
  type InsertPlacement,
  type InsertWord,
  type InsertZoom
} from '@video-compressor/shared';
import {
  clearOfHook,
  dragPlacement,
  hookRoomMs,
  resizeHook,
  type TimelineGrip
} from './placements';
import type {
  ClipFacts,
  HiddenClip,
  MontageBlock,
  MontageDoc,
  MontageHook,
  MontageSelection,
  MontageVolumeTarget,
  PreviewOverlay,
  PreviewSource
} from './types';

// ---------------------------------------------------------------- history

export const UNDO_DEPTH = 50;

export interface MontageHistory {
  past: readonly MontageDoc[];
  now: MontageDoc;
  future: readonly MontageDoc[];
  /** Where a drag began; it becomes one step when the drag settles. */
  anchor: MontageDoc | null;
}

export const historyOf = (now: MontageDoc): MontageHistory => ({
  past: [],
  now,
  future: [],
  anchor: null
});

/** Two documents an undo step would not be worth between. */
export function sameDoc(a: MontageDoc, b: MontageDoc): boolean {
  if (a === b) return true;
  const keys = Object.keys(a) as (keyof MontageDoc)[];
  return keys.every(key => a[key] === b[key] || JSON.stringify(a[key]) === JSON.stringify(b[key]));
}

const pushed = (past: readonly MontageDoc[], step: MontageDoc) => [
  ...past.slice(1 - UNDO_DEPTH),
  step
];

/** One edit: a step to undo, or, `live`, a place a drag passes through. */
export function edited(
  history: MontageHistory,
  change: (doc: MontageDoc) => MontageDoc,
  live = false
): MontageHistory {
  const now = change(history.now);
  if (now === history.now || sameDoc(now, history.now)) return history;
  if (live) return { ...history, now, anchor: history.anchor ?? history.now };
  return {
    past: pushed(history.past, history.anchor ?? history.now),
    now,
    future: [],
    anchor: null
  };
}

/** A drag let go: the document it started from becomes the one step to undo. */
export function settled(history: MontageHistory): MontageHistory {
  const { anchor } = history;
  if (!anchor) return history;
  if (sameDoc(anchor, history.now)) return { ...history, now: anchor, anchor: null };
  return { past: pushed(history.past, anchor), now: history.now, future: [], anchor: null };
}

/**
 * Every document of a history changed in place: the files behind them have other keys now, and
 * that is nobody's edit. Steps that no longer differ from the one beside them are taken out.
 */
export function rewritten(
  history: MontageHistory,
  change: (doc: MontageDoc) => MontageDoc
): MontageHistory {
  const past = history.past.map(change);
  const now = change(history.now);
  const future = history.future.map(change);
  const anchor = history.anchor && change(history.anchor);
  if (
    now === history.now &&
    anchor === history.anchor &&
    past.every((doc, at) => doc === history.past[at]) &&
    future.every((doc, at) => doc === history.future[at])
  )
    return history;
  const first = anchor ?? now;
  return {
    past: past.filter((doc, at) => !sameDoc(doc, past[at + 1] ?? first)),
    now,
    // The last one is the next to be redone.
    future: future.filter((doc, at) => !sameDoc(doc, future[at + 1] ?? now)),
    anchor
  };
}

export function undone(history: MontageHistory): MontageHistory {
  const step = history.past.at(-1);
  if (!step) return history;
  return {
    past: history.past.slice(0, -1),
    now: step,
    future: [...history.future, history.now],
    anchor: null
  };
}

export function redone(history: MontageHistory): MontageHistory {
  const step = history.future.at(-1);
  if (!step) return history;
  return {
    past: [...history.past, history.now],
    now: step,
    future: history.future.slice(0, -1),
    anchor: null
  };
}

// ---------------------------------------------------------------- the inserts

/** What an operation has to know about the job around the document. */
export interface MontageContext {
  /** The main video's length, which is the finished one's. */
  totalMs: number;
  facts: (key: string) => ClipFacts | null;
  /** Every clip an insert may be swapped for, and every one the hook may be. */
  clips: readonly InsertClip[];
  hooks: readonly InsertClip[];
  /** The tracks the music may be changed for. */
  music?: readonly InsertClip[];
  /** The gap kept between the hook's end and the first insert. */
  hookGapMs: number;
  /** How an insert put in by hand moves; as its neighbour when it is not said. */
  zoom?: InsertZoom;
  /** The blur the words of the wish ask for, for each of these inserts. */
  wishBlur?: (placements: readonly InsertPlacement[]) => readonly (number | undefined)[];
}

export const insertClipOf = (facts: ClipFacts): InsertClip => ({
  key: facts.key,
  folder: facts.folder,
  durationMs: facts.durationMs,
  ...(facts.hints ? { hints: facts.hints } : {})
});

const clipOf = (context: MontageContext, key: string): InsertClip | null => {
  const facts = context.facts(key);
  return facts ? insertClipOf(facts) : null;
};

/** What the person hid in these documents, laid now or not: each clip as strongly as it ever was. */
export function hiddenIn(docs: readonly MontageDoc[]): HiddenClip[] {
  const known = new Map<string, HiddenClip>();
  for (const { hidden = [], placements, hook } of docs)
    // The hook's clip is of no folder here: it says nothing of the folder's others.
    for (const item of [...hidden, ...placements, ...(hook ? [{ ...hook, folder: '' }] : [])]) {
      const { clipKey } = item;
      const blur = ownBlur(item);
      if (!blur) continue;
      const was = known.get(clipKey);
      known.set(clipKey, {
        clipKey,
        folder: was?.folder || item.folder,
        blur: Math.max(blur, was?.blur ?? 0)
      });
    }
  return [...known.values()];
}

/** The list with these changes, or the very same one when there are none. */
const mapped = <T>(list: readonly T[], change: (item: T) => T): readonly T[] => {
  const next = list.map(change);
  return next.every((item, at) => item === list[at]) ? list : next;
};

/**
 * The one way a clip comes onto the timeline or leaves it, as an insert or as the hook. What the
 * person hid is remembered by its clip for as long as no copy of it that is laid says so, and a
 * clip that comes is hidden as strongly as it ever was; only the person's own hand on that clip
 * (`withBlur`) ends it. What stays where it was is as open as it was. `copied`: the new inserts are
 * parts and copies of those there are, hidden as these are.
 */
export function laidIn(
  doc: MontageDoc,
  placements: readonly InsertPlacement[],
  hook: MontageHook | null = doc.hook,
  copied = false
): MontageDoc {
  const known = new Map(hiddenIn([doc]).map(item => [item.clipKey, item]));
  const was = new Map(doc.placements.map(item => [item.slotIndex, item]));
  const next: MontageDoc = {
    ...doc,
    placements: mapped(placements, item => {
      const old = was.get(item.slotIndex);
      const like = old?.clipKey === item.clipKey ? old : known.get(item.clipKey);
      return copied || !like ? item : blurredLike(item, item, { blur: ownBlur(like) });
    }),
    // Another clip for the hook hides what the one before it hid.
    hook:
      hook &&
      blurredLike(
        hook,
        hook,
        hook.clipKey === doc.hook?.clipKey
          ? { blur: ownBlur(doc.hook) }
          : hiddenHookOf(doc, hook.clipKey)
      )
  };
  if (doc.hook && !hook) {
    const blur = ownBlur(doc.hook);
    if (blur || doc.hiddenHook) next.hiddenHook = blur;
  }
  const laid = new Map(hiddenIn([{ ...next, hidden: [] }]).map(item => [item.clipKey, item.blur]));
  const hidden = [...known.values()].filter(item => item.blur! > (laid.get(item.clipKey) ?? 0));
  if (hidden.length || doc.hidden) next.hidden = hidden.length ? hidden : undefined;
  return next;
}

/** The second and later showings of one clip are marked as repeats, in time order. */
function withPlacements(
  doc: MontageDoc,
  placements: readonly InsertPlacement[],
  hook = doc.hook,
  copied?: boolean
): MontageDoc {
  if (placements === doc.placements && hook === doc.hook) return doc;
  const seen = new Set<string>();
  const repeats = new Map<number, boolean>();
  for (const item of [...placements].sort((a, b) => a.startMs - b.startMs)) {
    repeats.set(item.slotIndex, seen.has(item.clipKey));
    seen.add(item.clipKey);
  }
  return laidIn(
    doc,
    mapped(placements, item =>
      item.reused === repeats.get(item.slotIndex)
        ? item
        : { ...item, reused: Boolean(repeats.get(item.slotIndex)) }
    ),
    hook,
    copied
  );
}

/** How this clip is hidden wherever else it is, or was, in the document. */
const hiddenAs = (doc: MontageDoc, key: string) =>
  [...(doc.hidden ?? []), ...doc.placements, ...(doc.hook ? [doc.hook] : [])].filter(
    item => item.clipKey === key
  );

/** An insert whose clip was just chosen, hidden as that clip is and as the words of the wish ask. */
function asWished(doc: MontageDoc, slot: number, context?: MontageContext): MontageDoc {
  const said = context?.wishBlur?.(doc.placements);
  return {
    ...doc,
    placements: doc.placements.map((item, at) =>
      item.slotIndex === slot
        ? blurredLike(item, { blur: said?.[at], blurOwn: 0 }, ...hiddenAs(doc, item.clipKey))
        : item
    )
  };
}

/**
 * What an insert is, apart from whose hand it is of, whether its clip was seen before, why it is
 * there, and its blur: hiding what a clip shows says nothing of where the clip belongs.
 */
function lookOf(item: InsertPlacement): string {
  const look: Partial<InsertPlacement> = { ...item };
  for (const said of ['byHand', 'reused', 'match', 'about', 'blur', 'blurOwn'] as const)
    delete look[said];
  return JSON.stringify(look);
}

/**
 * The document after a person's own change to it: the inserts that are not what they were in
 * `before` are theirs from now on. The hook pushes the inserts under it by itself, so what its
 * change did to them is nobody's choice.
 */
export function byHand(before: MontageDoc, after: MontageDoc): MontageDoc {
  if (after.placements === before.placements || after.hook !== before.hook) return after;
  const was = new Map(before.placements.map(item => [item.slotIndex, item]));
  let changed = false;
  const placements = after.placements.map(item => {
    const old = was.get(item.slotIndex);
    if (old === item || (item.byHand && old?.byHand)) return item;
    const same = old !== undefined && lookOf(old) === lookOf(item);
    if (same && old.byHand === item.byHand) return item;
    changed = true;
    if (!same) return { ...item, byHand: true as const };
    // Dragged away and back: it is as much the person's as it was before.
    return blurredLike({ ...old, reused: item.reused }, item);
  });
  return changed ? { ...after, placements } : after;
}

/**
 * The blur of inserts laid anew: the one the same clip had, else the one its folder had when all
 * of it was blurred, else the whole montage; the strongest where they differ, also from the one
 * it came with, which is what the words of the wish say.
 */
export function blurredAs(
  before: readonly InsertPlacement[],
  laid: readonly InsertPlacement[],
  hidden: readonly HiddenClip[] = []
): readonly InsertPlacement[] {
  const whole = (items: readonly HiddenClip[]) =>
    items.length && items.every(item => item.blur) ? items : null;
  const known = [...before, ...hidden];
  const items = laid.map(item => {
    const same = known.filter(entry => entry.clipKey === item.clipKey);
    const like = same.length
      ? same
      : (whole(known.filter(entry => entry.folder === item.folder)) ?? whole(before) ?? []);
    return blurredLike(item, item, ...like);
  });
  return items.every((item, at) => item === laid[at]) ? laid : items;
}

/**
 * Inserts laid anew, by another rhythm, around those the person has made their own: these stay
 * where and as they are, and a new one that would lie on one of them takes the longest room left
 * beside it, or is not laid when that is too short for an insert to be seen.
 */
export const laidAround = (doc: MontageDoc, anew: readonly InsertPlacement[]): MontageDoc =>
  aroundOwn(doc, blurredAs(doc.placements, anew, hiddenIn([doc])));

/** `laidAround` for inserts whose blur is settled already. */
export function aroundOwn(doc: MontageDoc, laid: readonly InsertPlacement[]): MontageDoc {
  const own = doc.placements.filter(item => item.byHand).sort((a, b) => a.startMs - b.startMs);
  if (!own.length) return laidIn(doc, laid);
  const taken = new Set(own.map(item => item.slotIndex));
  let slot = -1;
  const around = laid.flatMap(item => {
    const beside = besideOwn(item, own);
    if (!beside) return [];
    do slot += 1;
    while (taken.has(slot));
    return [{ ...item, ...beside, slotIndex: slot }];
  });
  return withPlacements(
    doc,
    [...own, ...around].sort((a, b) => a.startMs - b.startMs)
  );
}

/**
 * The same inserts with another clip in some of them: one that comes is hidden as its clip or its
 * folder was, and those whose clip stays are as open as they were.
 */
export function withOthers(doc: MontageDoc, laid: readonly InsertPlacement[]): MontageDoc {
  const was = new Map(doc.placements.map(item => [item.slotIndex, item.clipKey]));
  const come = laid.filter(item => was.get(item.slotIndex) !== item.clipKey);
  const hidden = new Map(
    blurredAs(doc.placements, come, hiddenIn([doc])).map(item => [item.slotIndex, item])
  );
  return withPlacements(
    doc,
    mapped(laid, item => hidden.get(item.slotIndex) ?? item)
  );
}

/** When an insert is really over: its slot's end, or its clip's when that comes first. */
export function shownEndMs(placement: InsertPlacement, clipMs: number | undefined): number {
  const left = clipMs ? clipMs - placement.clipOffsetMs : 0;
  return left > 0 ? Math.min(placement.endMs, placement.startMs + left) : placement.endMs;
}

/**
 * An insert dragged by `deltaMs` from where it stood in `origin` (the document the drag began
 * with, so a drag that ran into a neighbour and came back lands where the pointer is).
 *
 * `move` keeps its length and trades places with a neighbour it has passed. `end` lengthens it
 * as far as its clip goes. `start` trims from the left: the clip's own start moves with the
 * edge, so the frame that was under the edge stays under it.
 */
export function dragInsert(
  origin: MontageDoc,
  slot: number,
  grip: TimelineGrip,
  deltaMs: number,
  context: MontageContext
): MontageDoc {
  const current = origin.placements.find(item => item.slotIndex === slot);
  if (!current) return origin;
  const clip = clipOf(context, current.clipKey);
  const floorMs = origin.hook?.durationMs ?? 0;
  if (grip !== 'start' || current.loop)
    return withPlacements(
      origin,
      dragPlacement(origin.placements, slot, grip, deltaMs, {
        videoMs: context.totalMs,
        clip,
        floorMs
      })
    );
  const before = Math.max(
    floorMs,
    ...origin.placements
      .filter(item => item.slotIndex !== slot && item.startMs < current.startMs)
      .map(item => item.endMs)
  );
  const first = clip ? usableWindow(clip).startMs : 0;
  const least = Math.max(
    before - current.startMs,
    Math.min(0, first - current.clipOffsetMs),
    -current.clipOffsetMs
  );
  const most = current.endMs - INSERTS_MIN_SLOT_MS - current.startMs;
  const delta = Math.round(Math.min(most, Math.max(least, Number.isFinite(deltaMs) ? deltaMs : 0)));
  if (delta === 0 || most < 0) return origin;
  return withPlacements(
    origin,
    origin.placements.map(item =>
      item === current
        ? {
            ...item,
            startMs: item.startMs + delta,
            clipOffsetMs: item.clipOffsetMs + delta
          }
        : item
    )
  );
}

/** Another clip in an insert's place, from its usable start; a shorter one ends it sooner. */
export function replaceClip(
  doc: MontageDoc,
  slot: number,
  clip: InsertClip,
  context?: MontageContext
): MontageDoc {
  const window = usableWindow(clip);
  const next = withPlacements(
    doc,
    doc.placements.map(item =>
      item.slotIndex !== slot
        ? item
        : {
            ...item,
            clipKey: clip.key,
            folder: clip.folder,
            also: undefined,
            clipOffsetMs: window.startMs,
            endMs: Math.min(item.endMs, item.startMs + (window.endMs - window.startMs)),
            loop: false
          }
    )
  );
  return asWished(next, slot, context);
}

/**
 * The number for an insert about to be added: one past the highest, and when that would pass
 * the largest a saved project accepts, the smallest one nobody holds.
 */
export function freeSlot(placements: readonly InsertPlacement[]): number {
  const next = Math.max(-1, ...placements.map(item => item.slotIndex)) + 1;
  if (next < INSERTS_SLOT_LIMIT) return next;
  const taken = new Set(placements.map(item => item.slotIndex));
  let slot = 0;
  while (taken.has(slot)) slot += 1;
  return slot;
}

/**
 * Cuts the insert under a moment in two; the second goes on from the frame the first ends on.
 * Null when there is no insert there or either part would be shorter than an insert may be.
 */
export function splitInsert(
  doc: MontageDoc,
  atMs: number,
  context: MontageContext
): { doc: MontageDoc; slot: number } | null {
  const at = Math.round(atMs);
  const item = doc.placements.find(entry => {
    const end = shownEndMs(entry, context.facts(entry.clipKey)?.durationMs);
    return at > entry.startMs && at < end;
  });
  if (!item) return null;
  const end = shownEndMs(item, context.facts(item.clipKey)?.durationMs);
  if (at - item.startMs < INSERTS_MIN_SLOT_MS || end - at < INSERTS_MIN_SLOT_MS) return null;
  const slot = freeSlot(doc.placements);
  const clipMs = context.facts(item.clipKey)?.durationMs;
  const into = item.clipOffsetMs + (at - item.startMs);
  // A looping clip starts its second showing from the same frame the first one reached.
  const clipOffsetMs = item.loop && clipMs ? into % clipMs : into;
  return {
    slot,
    doc: withPlacements(
      doc,
      doc.placements.flatMap(entry =>
        entry === item
          ? [
              { ...item, endMs: at },
              { ...item, slotIndex: slot, startMs: at, clipOffsetMs }
            ]
          : [entry]
      ),
      doc.hook,
      true
    )
  };
}

/**
 * The same insert again, in the first room after it that takes one: as long as the original
 * where it fits, else as long as the room is. Null when no room is left.
 */
export function duplicateInsert(
  doc: MontageDoc,
  slot: number,
  context: MontageContext
): { doc: MontageDoc; slot: number } | null {
  const item = doc.placements.find(entry => entry.slotIndex === slot);
  if (!item) return null;
  const endOf = (entry: InsertPlacement) =>
    shownEndMs(entry, context.facts(entry.clipKey)?.durationMs);
  const wanted = endOf(item) - item.startMs;
  const later = doc.placements
    .filter(entry => entry !== item && entry.startMs >= item.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  let from = endOf(item);
  const rooms: { from: number; to: number }[] = [];
  for (const entry of later) {
    rooms.push({ from, to: entry.startMs });
    from = Math.max(from, endOf(entry));
  }
  rooms.push({ from, to: context.totalMs });
  const room = rooms.find(candidate => candidate.to - candidate.from >= INSERTS_MIN_SLOT_MS);
  if (!room) return null;
  const length = Math.round(Math.min(wanted, room.to - room.from));
  const copy = freeSlot(doc.placements);
  return {
    slot: copy,
    doc: withPlacements(
      doc,
      [
        ...doc.placements,
        { ...item, slotIndex: copy, startMs: room.from, endMs: room.from + length }
      ],
      doc.hook,
      true
    )
  };
}

/** How long an insert put in by hand is when there is no other to take the length from. */
const USUAL_INSERT_MS = 3_000;

/**
 * A clip put where the playhead stands: in place of the insert under it, or into the free room
 * around it, as long as the other inserts usually are. Null when there is no room for one.
 */
export function putClip(
  doc: MontageDoc,
  clip: InsertClip,
  atMs: number,
  context: MontageContext
): { doc: MontageDoc; slot: number } | null {
  const ordered = [...doc.placements].sort((a, b) => a.startMs - b.startMs);
  const under = ordered.find(item => atMs >= item.startMs && atMs < item.endMs);
  if (under)
    return { doc: replaceClip(doc, under.slotIndex, clip, context), slot: under.slotIndex };
  const before = ordered.filter(item => item.endMs <= atMs).at(-1);
  const after = ordered.find(item => item.startMs > atMs);
  const floor = Math.max(doc.hook?.durationMs ?? 0, before?.endMs ?? 0);
  const ceiling = Math.min(context.totalMs, after?.startMs ?? Infinity);
  const window = usableWindow(clip);
  const lengths = ordered.map(item => item.endMs - item.startMs).sort((a, b) => a - b);
  const length = Math.min(
    ceiling - floor,
    window.endMs - window.startMs,
    lengths[Math.floor(lengths.length / 2)] ?? USUAL_INSERT_MS
  );
  if (length < INSERTS_MIN_SLOT_MS) return null;
  const startMs = Math.round(Math.min(Math.max(atMs, floor), ceiling - length));
  const slot = freeSlot(doc.placements);
  const put = withPlacements(doc, [
    ...doc.placements,
    {
      slotIndex: slot,
      startMs,
      endMs: startMs + Math.round(length),
      folder: clip.folder,
      kind: 'fill',
      clipKey: clip.key,
      clipOffsetMs: window.startMs,
      loop: false,
      reused: false,
      zoom: (before ?? after)?.zoom ?? 'combo'
    }
  ]);
  const laid = asWished(put, slot, context);
  return { slot, doc: context.zoom ? withZoom(laid, context.zoom, slot) : laid };
}

/** Why a file from the computer was not laid. */
export type FileRefusal = 'short' | 'room';

export interface LaidFiles {
  doc: MontageDoc;
  /** What the first of them became; null when none was laid. */
  target: 'hook' | number | null;
  /** What was laid, and where: enough to lay the same file there once more. */
  laid: readonly { clip: InsertClip; over: 'hook' | number | null; atMs: number }[];
  /** `haveMs`: how much of the file can be shown; `needMs`: how much its place takes. */
  refused: readonly { clip: InsertClip; why: FileRefusal; haveMs: number; needMs: number }[];
}

/** A clip may end this much sooner than what it replaces: a frame, not a hole. */
const SHORTER_BY_MS = 50;

/**
 * Files from the computer let go at one place: the first takes it (an insert, the hook, or the
 * free room), each of the others the first free room after the one before. A file never covers
 * less than what it replaces did: a shorter one is refused, and what stood there stays.
 */
export function layFiles(
  doc: MontageDoc,
  clips: readonly InsertClip[],
  over: 'hook' | number | null,
  atMs: number,
  context: MontageContext
): LaidFiles {
  let next = doc;
  let target: LaidFiles['target'] = null;
  const laid: { clip: InsertClip; over: 'hook' | number | null; atMs: number }[] = [];
  const refused: { clip: InsertClip; why: FileRefusal; haveMs: number; needMs: number }[] = [];
  let from = atMs;
  clips.forEach((clip, index) => {
    // Taken away while the file was being read: it goes where that insert stood.
    const place = index > 0 || (over === 'hook' ? !next.hook : !hasSlot(next, over)) ? null : over;
    let slot: 'hook' | number;
    if (place !== null) {
      const span = spanOf(next, place, context.facts);
      const window = usableWindow(clip);
      const needMs = span ? span.endMs - span.startMs : 0;
      const haveMs = window.endMs - window.startMs;
      if (haveMs < needMs - SHORTER_BY_MS) {
        refused.push({ clip, why: 'short', haveMs, needMs });
        from = span?.endMs ?? from;
        return;
      }
      const before = next.placements.find(item => item.slotIndex === place);
      // It stays an insert of its folder: «another clip» goes on choosing from there.
      next =
        place === 'hook'
          ? withHookClip(next, clip, context)
          : replaceClip(next, place, { ...clip, folder: before?.folder ?? clip.folder }, context);
      slot = place;
    } else {
      const put =
        index === 0 && freeAt(next, from) ? putClip(next, clip, from, context) : putAfter();
      if (!put) {
        refused.push({ clip, why: 'room', haveMs: 0, needMs: 0 });
        return;
      }
      next = put.doc;
      slot = put.slot;
    }
    const stands = spanOf(next, slot, context.facts);
    laid.push({ clip, over: place, atMs: stands?.startMs ?? from });
    target ??= slot;
    from = stands?.endMs ?? from;

    function putAfter() {
      const starts = [
        next.hook?.durationMs ?? 0,
        ...next.placements.map(item => item.endMs)
      ].filter(end => end > from);
      for (const at of [from, ...starts.sort((a, b) => a - b)]) {
        if (at >= context.totalMs || !freeAt(next, at)) continue;
        const put = putClip(next, clip, at, context);
        // `putClip` may move it back into room before the place; the order dropped is kept.
        const start = put?.doc.placements.find(item => item.slotIndex === put.slot)?.startMs;
        if (put && start !== undefined && start >= from) return put;
      }
      return null;
    }
  });
  return { doc: next, target, laid, refused };
}

const hasSlot = (doc: MontageDoc, slot: number | 'hook' | null) =>
  doc.placements.some(item => item.slotIndex === slot);
const freeAt = (doc: MontageDoc, atMs: number) =>
  atMs >= (doc.hook?.durationMs ?? 0) &&
  !doc.placements.some(item => atMs >= item.startMs && atMs < item.endMs);

/** The same clip under another key: its file has been uploaded. */
export function withClipKey(doc: MontageDoc, from: string, to: string): MontageDoc {
  const renamed = <T extends { clipKey: string }>(item: T) =>
    item.clipKey === from ? { ...item, clipKey: to } : item;
  if (![doc.hook, ...doc.placements, ...(doc.hidden ?? [])].some(item => item?.clipKey === from))
    return doc;
  const next = withPlacements(doc, doc.placements.map(renamed), doc.hook && renamed(doc.hook));
  // Under its new key it is laid: what is remembered of it is weighed against that.
  return next.hidden
    ? laidIn({ ...next, hidden: next.hidden.map(renamed) }, next.placements)
    : next;
}

/**
 * A clip taken out for good: what stood in its places stands again, a new insert goes. `before`:
 * the documents of this variation it was put into, the latest last. `facts`: how long the old
 * hook's clip is, for a hook made longer meanwhile.
 */
export function withClipReturned(
  doc: MontageDoc,
  key: string,
  before: readonly MontageDoc[],
  facts: (key: string) => Pick<ClipFacts, 'durationMs'> | null = () => null
): MontageDoc {
  if (!filesOf(null, [doc]).includes(key)) return doc;
  const stood = before.flatMap(entry => entry.placements).filter(entry => entry.clipKey !== key);
  const mine = new Set(
    doc.placements.filter(item => item.clipKey === key).map(item => item.slotIndex)
  );
  const placements = doc.placements.flatMap(item => {
    if (item.clipKey !== key) return [item];
    const own = stood.filter(entry => entry.slotIndex === item.slotIndex).at(-1);
    // Cut off from the insert that took the place: the old one goes on through the cut.
    const old =
      own ??
      stood
        .filter(
          entry =>
            mine.has(entry.slotIndex) && item.startMs > entry.startMs && item.startMs < entry.endMs
        )
        .at(-1);
    if (!old) return [];
    const into = own ? 0 : item.startMs - old.startMs;
    const span = Math.min(item.endMs - item.startMs, old.endMs - old.startMs - into);
    const cut = old.endMs - item.endMs;
    // The file may have ended a frame sooner; the old one has its end back if it is still free.
    const whole =
      cut === 0 ||
      (cut > 0 &&
        cut <= SHORTER_BY_MS &&
        !doc.placements.some(
          entry => entry.startMs >= item.endMs && entry.startMs < old.endMs && entry !== item
        ));
    // Not moved since: the very insert that stood there, with what was set on it meanwhile.
    if (item.startMs === old.startMs && whole)
      return [
        blurredLike({ ...old, volume: item.volume, zoom: item.zoom, frame: item.frame }, old, item)
      ];
    return [
      blurredLike(
        {
          ...item,
          clipKey: old.clipKey,
          folder: old.folder,
          also: old.also,
          clipOffsetMs: old.clipOffsetMs + into,
          loop: old.loop,
          endMs: item.startMs + span
        },
        old,
        item
      )
    ];
  });
  const { hook } = doc;
  if (hook?.clipKey !== key) return withPlacements(doc, placements);
  const old = before.filter(entry => entry.hook && entry.hook.clipKey !== key).at(-1)?.hook;
  if (!old) return withPlacements(doc, placements, null);
  // What was set on it meanwhile is kept, its length too: the inserts stand where it ends.
  const first = Math.min(Infinity, ...placements.map(item => item.startMs));
  const cut = old.durationMs - hook.durationMs;
  const whole = cut >= 0 && cut <= SHORTER_BY_MS && old.durationMs <= first;
  const room = Math.max(old.durationMs, (facts(old.clipKey)?.durationMs ?? 0) - old.offsetMs);
  return withPlacements(doc, placements, {
    ...old,
    durationMs: whole ? old.durationMs : Math.min(hook.durationMs, room),
    volume: hook.volume,
    frame: hook.frame
  });
}

/** The folder's least seen other clip in an insert's place; the same document when none is left. */
export function rerollInsert(
  doc: MontageDoc,
  slot: number,
  context: MontageContext,
  seed: number
): MontageDoc {
  const before = doc.placements.find(item => item.slotIndex === slot);
  const next = rerollInsertPlacement(doc.placements, slot, context.clips, { seed, now: seed });
  const after = next.find(item => item.slotIndex === slot);
  if (!before || !after || after.clipKey === before.clipKey) return doc;
  const laid = withPlacements(
    doc,
    next.map(item =>
      item === after
        ? // What is hidden stays hidden.
          blurredLike(
            {
              ...item,
              ...(before.volume === undefined ? {} : { volume: before.volume }),
              // Where the person put the picture is theirs, whichever clip fills it.
              ...(before.frame ? { frame: before.frame } : {})
            },
            before
          )
        : item
    )
  );
  return asWished(laid, slot, context);
}

/** How every insert moves, or one of them. «По черзі» alternates in the video's order. */
export function withZoom(doc: MontageDoc, zoom: InsertZoom, slot?: number): MontageDoc {
  const order = [...doc.placements].sort((a, b) => a.startMs - b.startMs);
  const turn = new Map(order.map((item, index) => [item.slotIndex, index % 2 ? 'out' : 'in']));
  return {
    ...doc,
    placements: doc.placements.map(item => {
      if (slot !== undefined && item.slotIndex !== slot) return item;
      const next = zoom === 'alternate' ? (turn.get(item.slotIndex) as 'in' | 'out') : zoom;
      return item.zoom === next ? item : { ...item, zoom: next };
    })
  };
}

// ---------------------------------------------------------------- the hook and the music

/** The hook as long as asked, as far as it may go; the inserts under it make room. */
export function withHookLength(
  doc: MontageDoc,
  durationMs: number,
  context: MontageContext
): MontageDoc {
  const { hook } = doc;
  if (!hook) return doc;
  const room = hookRoomMs(hook, context.totalMs, clipOf(context, hook.clipKey));
  return withHook(
    doc,
    { ...hook, durationMs: resizeHook(hook.durationMs, durationMs - hook.durationMs, room) },
    context
  );
}

/**
 * How a hook of this clip is to be hidden: as the hook there is, or the one taken out, and as the
 * clip itself is anywhere in the document.
 */
export const hiddenHookOf = (doc: MontageDoc, key: string): Blurred =>
  blurredLike<Blurred>({}, doc.hook ?? { blur: doc.hiddenHook }, ...hiddenAs(doc, key));

/**
 * A hook put in, changed or (null) taken out. Where its end moves, the inserts it would cover
 * make room; a hook as long as the one before touches nothing.
 */
export function withHook(
  doc: MontageDoc,
  hook: MontageHook | null,
  { hookGapMs }: Pick<MontageContext, 'hookGapMs'>
): MontageDoc {
  if (!hook) return without(doc, 'hook');
  return withPlacements(
    doc,
    hook.durationMs === doc.hook?.durationMs
      ? doc.placements
      : clearOfHook(doc.placements, hook.durationMs, hookGapMs),
    hook
  );
}

/** This clip for the hook, from its usable start; the hook keeps its length where the clip allows. */
export function withHookClip(
  doc: MontageDoc,
  clip: InsertClip,
  context: MontageContext
): MontageDoc {
  const { hook } = doc;
  if (!hook || hook.clipKey === clip.key) return doc;
  const offsetMs = usableWindow(clip).startMs;
  const next = { ...hook, clipKey: clip.key, offsetMs };
  const room = hookRoomMs(next, context.totalMs, clip);
  return withHook(doc, { ...next, durationMs: Math.min(hook.durationMs, room) }, context);
}

/**
 * The next track of the folder, round and round, so pressing again and again plays every one.
 * The same document when there is no other.
 */
export function rerollMusic(doc: MontageDoc, context: MontageContext): MontageDoc {
  const { music } = doc;
  const pool = context.music ?? [];
  if (!music || pool.length === 0) return doc;
  const next = pool[(pool.findIndex(clip => clip.key === music.clipKey) + 1) % pool.length];
  return next.key === music.clipKey
    ? doc
    : { ...doc, music: { clipKey: next.key, offsetMs: usableWindow(next).startMs } };
}

/** Another clip for the hook, one no insert plays first; the same document when none is left. */
export function rerollHook(doc: MontageDoc, context: MontageContext, seed: number): MontageDoc {
  const { hook } = doc;
  if (!hook) return doc;
  const used = new Set(doc.placements.map(item => item.clipKey));
  const others = context.hooks.filter(
    clip =>
      clip.key !== hook.clipKey &&
      clip.durationMs - usableWindow(clip).startMs >= INSERT_HOOK_MIN_MS
  );
  const fresh = others.filter(clip => !used.has(clip.key));
  const pick = pickHookClip(fresh.length ? fresh : others, [], seed);
  if (!pick) return doc;
  return withHookClip(doc, pick.clip, context);
}

/** The selected thing taken out; nothing else is touched. */
export function without(doc: MontageDoc, target: MontageSelection): MontageDoc {
  if (target === 'hook') return withPlacements(doc, doc.placements, null);
  if (target === 'music') return doc.music ? { ...doc, music: null } : doc;
  if (typeof target !== 'number') return doc;
  const placements = doc.placements.filter(item => item.slotIndex !== target);
  return placements.length === doc.placements.length ? doc : withPlacements(doc, placements);
}

/** What to select once `target` is gone: the insert after it, else the one before. */
export function neighbourOf(doc: MontageDoc, target: MontageSelection): MontageSelection {
  const ordered = [...doc.placements].sort((a, b) => a.startMs - b.startMs);
  if (target === 'hook') return ordered[0]?.slotIndex ?? null;
  const index = ordered.findIndex(item => item.slotIndex === target);
  return index < 0 ? null : ((ordered[index + 1] ?? ordered[index - 1])?.slotIndex ?? null);
}

const gain = (value: number) =>
  Math.min(INSERT_VOLUME_MAX, Math.max(0, Number.isFinite(value) ? value : 1));

export function withVolume(
  doc: MontageDoc,
  target: MontageVolumeTarget,
  volume: number
): MontageDoc {
  const value = gain(volume);
  if (target === 'voice') return { ...doc, voiceVolume: value };
  if (target === 'music') return { ...doc, musicVolume: value };
  if (target === 'hook') return doc.hook ? { ...doc, hook: { ...doc.hook, volume: value } } : doc;
  return {
    ...doc,
    placements: doc.placements.map(item =>
      item.slotIndex === target ? { ...item, volume: value } : item
    )
  };
}

/**
 * Where an insert, or the hook, stands in the picture. The whole picture (or a damaged frame)
 * removes the field, so a document never holds a frame that does nothing.
 */
export function withFrame(
  doc: MontageDoc,
  target: number | 'hook',
  frame: InsertFrame | null
): MontageDoc {
  const next = insertFrame(frame) ?? undefined;
  const put = <T extends { frame?: InsertFrame }>(item: T): T => {
    const rest = { ...item };
    delete rest.frame;
    return next ? { ...rest, frame: next } : rest;
  };
  if (target === 'hook') return doc.hook ? { ...doc, hook: put(doc.hook) } : doc;
  return {
    ...doc,
    placements: doc.placements.map(item => (item.slotIndex === target ? put(item) : item))
  };
}

/** One blur for all of these at once, percent; 0 takes it off, and what is remembered of the clip. */
export function withBlur(
  doc: MontageDoc,
  targets: readonly MontageBlock[],
  percent: number
): MontageDoc {
  const placements = doc.placements.map(item =>
    targets.includes(item.slotIndex) ? withBlurOf(item, percent) : item
  );
  const hook = doc.hook && targets.includes('hook') ? withBlurOf(doc.hook, percent) : doc.hook;
  const held = new Set([
    hook !== doc.hook && hook?.clipKey,
    ...placements.map((item, at) => item !== doc.placements[at] && item.clipKey)
  ]);
  if (![...held].some(Boolean)) return doc;
  const next = { ...doc, hook, placements };
  if (doc.hidden) next.hidden = doc.hidden.filter(item => !held.has(item.clipKey));
  return next;
}

/** The blur of each of these, percent, 0 for none. */
export function blursOf(doc: MontageDoc, targets: readonly MontageBlock[]): number[] {
  const inserts = doc.placements.filter(item => targets.includes(item.slotIndex));
  const hook = doc.hook && targets.includes('hook') ? [doc.hook] : [];
  return [...hook, ...inserts].map(item => item.blur ?? 0);
}

/** The hook and the inserts in the order they are seen. */
export function blocksOf(doc: MontageDoc): MontageBlock[] {
  const inserts = [...doc.placements].sort((a, b) => a.startMs - b.startMs);
  return [...(doc.hook ? (['hook'] as const) : []), ...inserts.map(item => item.slotIndex)];
}

/** Where the selected thing starts and ends, as drawn. */
export function spanOf(
  doc: MontageDoc,
  target: MontageSelection,
  facts: (key: string) => ClipFacts | null
): { startMs: number; endMs: number } | null {
  if (target === 'hook') return doc.hook ? { startMs: 0, endMs: doc.hook.durationMs } : null;
  const item = doc.placements.find(entry => entry.slotIndex === target);
  return item
    ? { startMs: item.startMs, endMs: shownEndMs(item, facts(item.clipKey)?.durationMs) }
    : null;
}

// ---------------------------------------------------------------- what the preview plays

/** Every file the documents draw from, the main video first. */
export function filesOf(main: string | null, docs: readonly MontageDoc[]): string[] {
  const keys = new Set<string>(main === null ? [] : [main]);
  for (const doc of docs) {
    for (const item of doc.placements) keys.add(item.clipKey);
    if (doc.hook) keys.add(doc.hook.clipKey);
    if (doc.music) keys.add(doc.music.clipKey);
  }
  return [...keys];
}

/**
 * The captions and the hook's line of a document, from the recognised words with the person's
 * lines in place. The preview, the phrase lane and the export all take them from here, so what
 * the file says is what the picture said.
 */
export function cuesOfDoc(
  doc: MontageDoc,
  input: { words: readonly InsertWord[]; language?: string | null }
): CaptionCue[] {
  return captionCues(fixedWords(input.words, doc.captionFixes), doc.captions, {
    language: input.language,
    hookText: doc.hook ? doc.hookText : '',
    hookDurationMs: doc.hook?.durationMs
  });
}

/** The document as the preview plays it and the export will render it. */
export function previewSourceOf(
  doc: MontageDoc,
  input: {
    main: string | null;
    totalMs: number;
    width: number;
    height: number;
    words: readonly InsertWord[];
    /** The language that is spoken, when it is known: the captions' capitals are its own. */
    language?: string | null;
    /** The captions burned into the main video (a finished one); null: none found; left out: ordinary. */
    burned?: BurnedCaptions | null;
    facts: (key: string) => ClipFacts | null;
  }
): PreviewSource {
  const { tracks, hook, music } = doc;
  const lane = tracks.insertsMuted ? 0 : 1;
  const overlays: PreviewOverlay[] = [];
  if (!tracks.insertsHidden) {
    if (hook)
      overlays.push({
        id: 'hook',
        key: hook.clipKey,
        startMs: 0,
        endMs: hook.durationMs,
        offsetMs: hook.offsetMs,
        zoom: 'none',
        volume: lane * clipVolume(hook.volume),
        ...(hook.frame ? { frame: hook.frame } : {}),
        ...(hook.blur ? { blur: hook.blur } : {})
      });
    for (const item of [...doc.placements].sort((a, b) => a.startMs - b.startMs))
      overlays.push({
        id: String(item.slotIndex),
        key: item.clipKey,
        startMs: item.startMs,
        endMs: shownEndMs(item, input.facts(item.clipKey)?.durationMs),
        offsetMs: item.clipOffsetMs,
        zoom: item.zoom,
        volume: lane * clipVolume(item.volume),
        ...(item.frame ? { frame: item.frame } : {}),
        ...(item.blur ? { blur: item.blur } : {})
      });
  }
  const cues = cuesOfDoc(doc, input);
  const track = music ? input.facts(music.clipKey) : null;
  return {
    totalMs: input.totalMs,
    main: input.main,
    overlays,
    music:
      music && track
        ? {
            key: music.clipKey,
            offsetMs: music.offsetMs,
            durationMs: track.durationMs,
            volume: tracks.musicMuted ? 0 : doc.musicVolume
          }
        : null,
    voiceVolume: tracks.voiceMuted ? 0 : doc.voiceVolume,
    captions: cues.length
      ? {
          cues,
          style: doc.captions === 'none' ? 'classic' : doc.captions,
          layout: doc.captionLayout,
          width: input.width,
          height: input.height
        }
      : null,
    ...(input.burned !== undefined ? { burned: input.burned } : {})
  };
}

/** Where an overlay's clip is at a moment, and how far its zoom has gone; as the render does it. */
export function overlayFrameAt(
  overlay: PreviewOverlay,
  ms: number
): { clipMs: number; scale: number } {
  const length = Math.max(1, overlay.endMs - overlay.startMs);
  const into = Math.min(length, Math.max(0, ms - overlay.startMs));
  return { clipMs: overlay.offsetMs + into, scale: insertZoomScale(overlay.zoom, into / length) };
}
