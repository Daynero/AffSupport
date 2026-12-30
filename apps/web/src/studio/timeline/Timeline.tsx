/**
 * The montage's timeline: what the export will be, before it is rendered.
 *
 * Four lanes on one scale, the finished video's time: what is said (captions), the inserts with
 * the hook at their start, the main video, and the music. A block is frames over a wave with a
 * volume line; a press selects it, a drag moves it, the grips of the selected one trim it. The
 * ruler and the empty places of the lanes move time. Nothing here renders per frame of
 * playback: the playhead and the scale are written to the page (view.ts) and React draws only
 * what a change in the montage touches.
 *
 * It holds no document. It gets one, reports edits through `edit`, and the one history that the
 * whole editor shares is the caller's.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode
} from 'react';
import {
  DEFAULT_INSERT_CAPTIONS,
  type CaptionCue,
  type InsertClip,
  type InsertCaptionStyle
} from '@video-compressor/shared';
import { Captions, CaptionsOff, Eye, EyeOff, Plus, Volume2, VolumeX } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  Button,
  ContextMenu,
  IconButton,
  type MenuEntry,
  type MenuItem
} from '../../components/ui';
import { useI18n } from '../../i18n';
import {
  blocksOf,
  dragInsert,
  shownEndMs,
  spanOf,
  splitInsert,
  withHookLength,
  type MontageContext
} from '../montage/document';
import { aimClip, type ClipDrag } from '../montage/clipDrag';
import { useClock } from '../montage/clock';
import { isUnspoken, leadInto, stepAmong, unspokenIn } from '../montage/unspoken';
import type { TimelineGrip } from '../montage/placements';
import type {
  MediaLibrary,
  MontageBlock,
  MontageClock,
  MontageDoc,
  MontageEdit,
  MontageSelection,
  MontageTracks
} from '../montage/types';
import { decimalMark, formatTimelineMs, timelineWords } from '../time';
import { Clip } from './Clip';
import { useGestures, type ClipId } from './gestures';
import { joinsOf, neighbourJoin, keyIsTheirs, STRIP, timelineKey, type TimelineKey } from './keys';
import { PhraseLane } from './Phrases';
import { TimelineTools } from './TimelineTools';
import {
  minorStep,
  rulerStep,
  snapShift,
  tickTimes,
  useTimelineView,
  ViewContext,
  ZOOM_FACTOR
} from './view';

export interface TimelineProps {
  doc: MontageDoc;
  /** 0 while there is no video. */
  totalMs: number;
  mainKey: string | null;
  /** What is said, in lines. */
  phrases: readonly CaptionCue[];
  /** The video's captions are burned in: no lane or switch of captions of its own. */
  finished?: boolean;
  /** Stretches where the burned captions may not carry over; an insert over one is marked. */
  doubts?: readonly { startMs: number; endMs: number }[];
  /** Where inserts would stand while there is no montage yet; null once there is one. */
  places: readonly { startMs: number; endMs: number }[] | null;
  /** Drawn on the inserts' lane over its blocks: where files on their way will stand. */
  held?: ReactNode;
  context: MontageContext;
  library: MediaLibrary;
  clock: MontageClock;
  selection: MontageSelection;
  onSelect(target: MontageSelection): void;
  /** A block was pressed and not dragged, selected before or not. */
  onPress?(target: MontageBlock): void;
  /** Several blocks selected together, `selection` among them; empty for one or none. */
  group?: readonly MontageBlock[];
  onPick?(target: MontageBlock, through: boolean): void;
  onSelectAll?(): void;
  edit: MontageEdit;
  settle(): void;
  actions: {
    canUndo: boolean;
    canRedo: boolean;
    undo(): void;
    redo(): void;
    reroll(target: number | 'hook' | 'music'): void;
    remove(target: number | 'hook' | 'music'): void;
    split(): void;
    duplicate(): void;
    /** Opens the clips' tab (or the music picker) for the block. */
    replace(target: number | 'hook' | 'music'): void;
    /** The clip as the montage picks them, by its file; null for a file it does not know. */
    clipOf(key: string): InsertClip | null;
    /** A clip let go: over the hook, an insert's slot, or (null) the free lane at `atMs`. */
    dropClip(clip: InsertClip, over: 'hook' | number | null, atMs: number): void;
    /** The «+ Музика» button on the empty music lane; null when music cannot be added. */
    addMusic: (() => void) | null;
  };
  /** A clip dragged in from the clips' tab; the ghost on the inserts lane is drawn for it. */
  clipDrag: ClipDrag;
  /** The editor is on screen: only then are the keys the timeline's. */
  active: boolean;
}

const icon = (Glyph: typeof Eye, size = ICON_SIZE) => (
  <Glyph size={size} strokeWidth={ICON_STROKE} aria-hidden="true" />
);
const ALONE: readonly MontageBlock[] = [];
const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

/** Keys that are pressed once, however long they are held. */
const ONCE: ReadonlySet<TimelineKey['kind']> = new Set([
  'play',
  'remove',
  'reroll',
  'split',
  'duplicate',
  'undo',
  'redo',
  'mute',
  'fit',
  'all',
  'deselect'
]);

/** Does a block over [startMs, endMs) share any time with a stretch in doubt? */
function overlapsDoubt(startMs: number, endMs: number, doubts: TimelineProps['doubts']): boolean {
  return doubts?.some(stretch => stretch.startMs < endMs && startMs < stretch.endMs) === true;
}

export function Timeline(props: TimelineProps) {
  const {
    doc,
    totalMs,
    mainKey,
    phrases,
    finished = false,
    doubts,
    places,
    held,
    context,
    library,
    clock,
    selection,
    onSelect,
    onPress = null,
    group = ALONE,
    onPick = null,
    onSelectAll,
    edit,
    settle,
    actions,
    active
  } = props;
  const { t, language } = useI18n();
  const words = useMemo(() => timelineWords(language), [language]);
  const view = useTimelineView(totalMs, clock);
  const ruler = useRef<HTMLDivElement>(null);
  const [announcement, setAnnouncement] = useState('');
  const lastCaptions = useRef<InsertCaptionStyle>(DEFAULT_INSERT_CAPTIONS);

  // Whether the playhead stands on an insert with room for both halves: read from the clock as
  // a yes or no, so React draws on a change of the answer and not on every frame.
  const canSplit = useClock(
    clock,
    useCallback(
      (source: MontageClock) => splitInsert(doc, source.now(), context) !== null,
      [doc, context]
    )
  );
  const grouped = group.length > 0;
  const canDuplicate = typeof selection === 'number' && !grouped;
  const canSelectAll = onSelectAll !== undefined && doc.placements.length + (doc.hook ? 1 : 0) > 1;
  // One handler for the life of the lane: with a new one every phrase would be drawn again on
  // each change of the montage.
  const select = useRef(onSelect);
  select.current = onSelect;
  const pickPhrase = useCallback(
    (cue: CaptionCue) => {
      clock.seek(cue.startMs);
      select.current('captions');
    },
    [clock]
  );

  const [menu, setMenu] = useState<{
    at: { x: number; y: number };
    target: number | 'hook' | 'music';
  } | null>(null);

  const nameOf = (key: string) => context.facts(key)?.name ?? key;
  /** The selected thing that can be swapped or taken out; the captions are not one. */
  const block = selection === 'captions' ? null : selection;

  /** What a screen reader hears about a block: its name and where it stands. */
  const describeIn = (source: MontageDoc, id: ClipId): string => {
    if (id === 'main' || id === 'music') return '';
    const key = id === 'hook' ? source.hook?.clipKey : undefined;
    const placement =
      typeof id === 'number' ? source.placements.find(item => item.slotIndex === id) : null;
    const span = spanOf(source, id, context.facts);
    const name = nameOf(placement?.clipKey ?? key ?? '');
    return span ? `${name}: ${words.span(span)}` : name;
  };

  const gestures = useGestures({
    doc,
    context,
    edit,
    settle,
    selection,
    onSelect,
    onPress,
    group,
    onPick,
    clock,
    totalMs,
    phrases,
    view,
    describe: id => describeIn(doc, id),
    say: setAnnouncement
  });

  // The playhead's place for a reader of the screen: once a second while it plays, at once on
  // a pause or a jump. The slider is written to the page directly, like the playhead.
  useEffect(() => {
    const node = ruler.current;
    if (!node || !(totalMs > 0)) return;
    let spoken = -1;
    const write = () => {
      const now = clock.now();
      const second = Math.floor(now / 1000);
      if (clock.playing() && second === spoken) return;
      spoken = second;
      node.setAttribute('aria-valuenow', String(Math.round(now)));
      node.setAttribute(
        'aria-valuetext',
        t('insertsPosition', { now: words.at(now), total: words.at(totalMs) })
      );
    };
    write();
    return clock.subscribe(write);
  }, [clock, totalMs, t, words]);

  // ------------------------------------------------------------ a clip dragged in

  // Everything the drag reads is the latest render's; the subscription is made once.
  const drag = useRef({ doc, context, phrases, totalMs, view, clock, actions });
  drag.current = { doc, context, phrases, totalMs, view, clock, actions };
  const ghost = useRef<HTMLSpanElement>(null);
  const { clipDrag } = props;
  useEffect(() => {
    let frame = 0;
    let last: { key: string; x: number; y: number; alt: boolean } | null = null;

    /** Where the clip would land under the pointer, or why nowhere: off the lane, or no room. */
    const aimAt = () => {
      const now = drag.current;
      const lane = now.view.strip.current?.querySelector<HTMLElement>('.montage-lane.is-inserts');
      const scroller = now.view.scroller.current;
      if (!last || !lane || !scroller || !(now.totalMs > 0)) return null;
      const box = lane.getBoundingClientRect();
      const bounds = scroller.getBoundingClientRect();
      const inside =
        last.y >= box.top &&
        last.y <= box.bottom &&
        last.x >= bounds.left &&
        last.x <= bounds.right;
      if (!inside) return null;
      let atMs = Math.min(now.totalMs, Math.max(0, now.view.msAt(last.x)));
      const points = [now.clock.now(), ...now.phrases.flatMap(cue => [cue.startMs, cue.endMs])];
      const snap = last.alt ? null : snapShift([atMs], points, now.view.scale);
      if (snap) atMs += snap.shiftMs;
      const clip = now.actions.clipOf(last.key);
      const aim = clip ? aimClip(now.doc, clip, atMs, now.context) : null;
      return { aim, atMs, clip, snap: snap?.point ?? null };
    };

    const paint = () => {
      const node = ghost.current;
      const root = drag.current.view.root.current;
      const line = drag.current.view.snapLine.current;
      const found = aimAt();
      if (root) {
        if (found && !found.aim) root.dataset.drop = 'blocked';
        else delete root.dataset.drop;
      }
      if (line) {
        // Over another block the clip takes that block's place, wherever the pointer stuck.
        if (found?.aim?.over === null && found.snap !== null) {
          line.style.setProperty('--montage-snap', String(found.snap));
          line.dataset.shown = 'true';
        } else delete line.dataset.shown;
      }
      if (node && found?.aim) {
        node.style.setProperty('--montage-start', String(found.aim.startMs));
        node.style.setProperty('--montage-length', String(found.aim.endMs - found.aim.startMs));
        node.dataset.shown = 'true';
      } else if (node) delete node.dataset.shown;
      clipDrag.place(Boolean(node && found?.aim));
    };

    const clear = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      last = null;
      const root = drag.current.view.root.current;
      if (root) delete root.dataset.drop;
      const line = drag.current.view.snapLine.current;
      if (line) delete line.dataset.shown;
      if (ghost.current) delete ghost.current.dataset.shown;
    };

    /** Near the strip's end the strip scrolls by itself, even while the pointer is still. */
    const tick = () => {
      const scroller = drag.current.view.scroller.current;
      if (last && scroller) {
        const box = scroller.getBoundingClientRect();
        if (last.y >= box.top && last.y <= box.bottom && drag.current.view.edge(last.x)) paint();
      }
      frame = requestAnimationFrame(tick);
    };

    const stop = clipDrag.subscribe(event => {
      if (event.type === 'cancel') return clear();
      if (event.type === 'start' && ghost.current)
        ghost.current.style.backgroundImage = event.picture ? `url("${event.picture}")` : '';
      last = { key: event.key, x: event.at.x, y: event.at.y, alt: event.at.alt };
      if (event.type === 'drop') {
        const found = aimAt();
        clear();
        if (found?.aim && found.clip)
          drag.current.actions.dropClip(found.clip, found.aim.over, found.atMs);
        return;
      }
      paint();
      if (event.type === 'start' && !frame && typeof requestAnimationFrame !== 'undefined')
        frame = requestAnimationFrame(tick);
    });
    return () => {
      stop();
      clear();
    };
  }, [clipDrag]);

  // ------------------------------------------------------------ keys

  const toggleTrack = (key: keyof MontageTracks) =>
    edit(current => ({ ...current, tracks: { ...current.tracks, [key]: !current.tracks[key] } }));

  /** The delta an insert's edge asks for, counted from where the block is drawn. */
  const nudge = (grip: TimelineGrip, deltaMs: number) => {
    if (selection === 'hook') {
      const next = withHookLength(doc, (doc.hook?.durationMs ?? 0) + deltaMs, context);
      edit(() => next);
      setAnnouncement(describeIn(next, 'hook'));
      return;
    }
    if (typeof selection !== 'number') return;
    const placement = doc.placements.find(item => item.slotIndex === selection);
    if (!placement) return;
    const drawnEnd = shownEndMs(placement, context.facts(placement.clipKey)?.durationMs);
    const asked = grip === 'end' ? deltaMs + (drawnEnd - placement.endMs) : deltaMs;
    const next = dragInsert(doc, selection, grip, asked, context);
    edit(() => next);
    setAnnouncement(describeIn(next, selection));
  };

  const mute = () => {
    if (selection === 'music') toggleTrack('musicMuted');
    else if (selection === 'hook' || typeof selection === 'number') toggleTrack('insertsMuted');
    else toggleTrack('voiceMuted');
  };

  const run = (action: TimelineKey) => {
    const now = clock.now();
    switch (action.kind) {
      case 'play':
        if (clock.playing()) clock.pause();
        else clock.play();
        break;
      case 'step':
        clock.seek(Math.round(Math.min(totalMs, Math.max(0, now + action.deltaMs))));
        break;
      case 'join': {
        const joins = joinsOf(
          doc.placements.map(item => ({
            startMs: item.startMs,
            endMs: shownEndMs(item, context.facts(item.clipKey)?.durationMs)
          })),
          doc.hook?.durationMs ?? 0,
          totalMs
        );
        const to = neighbourJoin(joins, now, action.direction);
        if (to !== null) clock.seek(Math.round(to));
        break;
      }
      case 'seek':
        clock.seek(action.to === 'start' ? 0 : totalMs);
        break;
      case 'nudge':
        if (!grouped) nudge(action.edge, action.deltaMs);
        break;
      case 'remove':
        if (block !== null) actions.remove(block);
        break;
      case 'reroll':
        if (block !== null && !grouped) actions.reroll(block);
        break;
      case 'split':
        if (canSplit) actions.split();
        break;
      case 'duplicate':
        if (canDuplicate) actions.duplicate();
        break;
      case 'undo':
        if (actions.canUndo) actions.undo();
        break;
      case 'redo':
        if (actions.canRedo) actions.redo();
        break;
      case 'zoom':
        view.zoomBy(action.direction > 0 ? ZOOM_FACTOR : 1 / ZOOM_FACTOR);
        break;
      case 'fit':
        view.fitAll();
        break;
      case 'deselect':
        onSelect(null);
        break;
      case 'all':
        if (canSelectAll) onSelectAll();
        break;
      case 'extend': {
        const all = blocksOf(doc);
        const lead = all.findIndex(block => block === selection);
        const taken = group.map(block => all.indexOf(block));
        const [from, to] = [Math.min(lead, ...taken), Math.max(lead, ...taken)];
        // The end away from the one the selection began with is the one that moves.
        const next = all[(from < lead ? from : to > lead ? to : lead) + action.direction];
        if (next !== undefined) onPick?.(next, true);
        break;
      }
      case 'mute':
        mute();
        break;
    }
  };

  // One listener on the window, made once and always running the latest render's code.
  const walked = useRef(false);
  const onKey = useRef<(event: KeyboardEvent) => void>(() => undefined);
  onKey.current = event => {
    if (event.code === 'Tab') walked.current = true;
    if (event.defaultPrevented || keyIsTheirs(event.target, event.code, walked.current)) return;
    if (event.code === 'Escape' && gestures.cancel()) {
      event.preventDefault();
      return;
    }
    const action = timelineKey(event, selection);
    if (!action || !(totalMs > 0 || action.kind === 'undo' || action.kind === 'redo')) return;
    event.preventDefault();
    event.stopPropagation();
    // A clicked control keeps the focus, and the first key after it would draw its ring.
    if (!walked.current && event.target instanceof Element && !event.target.closest(STRIP))
      event.target.closest<HTMLElement>('.montage')?.focus({ preventScroll: true });
    if (event.repeat && ONCE.has(action.kind)) return;
    run(action);
  };
  // On the way down, so that a button which was clicked does not take Space before the editor.
  useEffect(() => {
    if (!active) return;
    const listener = (event: KeyboardEvent) => onKey.current(event);
    const pressed = () => {
      walked.current = false;
    };
    window.addEventListener('keydown', listener, true);
    window.addEventListener('pointerdown', pressed, true);
    return () => {
      window.removeEventListener('keydown', listener, true);
      window.removeEventListener('pointerdown', pressed, true);
    };
  }, [active]);

  // ------------------------------------------------------------ what is drawn

  const shared = useMemo(
    () => ({ scale: view.scale, fromMs: view.range.fromMs, toMs: view.range.toMs }),
    [view.scale, view.range.fromMs, view.range.toMs]
  );
  const step = rulerStep(view.scale);
  const ticks = tickTimes(step, view.range.fromMs, view.range.toMs, totalMs);
  const mark = decimalMark(language);

  const repeats = useMemo(
    () => doc.placements.filter(item => item.reused).sort((a, b) => a.startMs - b.startMs),
    [doc.placements]
  );

  const nextRepeat = () => {
    const next = stepAmong(repeats, selection, clock.now());
    if (!next) return;
    clock.pause();
    onSelect(next.slotIndex);
    clock.seek(next.startMs);
    view.reveal(next.startMs);
  };

  const unspoken = useMemo(() => unspokenIn(doc.placements), [doc.placements]);
  /** To the next insert the words say nothing of, played from a little before it. */
  const stepUnspoken = (direction: 1 | -1) => {
    const next = stepAmong(unspoken, selection, clock.now(), direction);
    if (!next) return;
    onSelect(next.slotIndex);
    clock.seek(leadInto(next.startMs));
    view.reveal(next.startMs);
    clock.play();
  };

  // Blocks whose clip the space no longer has, in the order they are seen.
  const gone = (key: string) => context.facts(key)?.gone === true;
  const lost = [
    ...(doc.hook && gone(doc.hook.clipKey) ? [{ target: 'hook' as const, startMs: 0 }] : []),
    ...doc.placements
      .filter(item => gone(item.clipKey))
      .map(item => ({ target: item.slotIndex, startMs: item.startMs }))
      .sort((a, b) => a.startMs - b.startMs)
  ];

  /** The next lost block is selected and the clips are opened for it, as «Замінити» does. */
  const replaceLost = () => {
    const at = lost.findIndex(item => item.target === selection);
    const next = lost[(at + 1) % lost.length];
    if (!next) return;
    clock.pause();
    onSelect(next.target);
    clock.seek(next.startMs);
    view.reveal(next.startMs);
    actions.replace(next.target);
  };

  const toggleCaptions = () => {
    if (doc.captions !== 'none') lastCaptions.current = doc.captions;
    const next = doc.captions === 'none' ? lastCaptions.current : 'none';
    edit(current => ({ ...current, captions: next }));
  };

  /** The menu of a block, with the same actions and the same availability as the buttons. */
  const menuItems = (target: number | 'hook' | 'music'): MenuEntry[] => {
    const entry = (
      id: string,
      label: string,
      onSelect: () => void,
      disabled = false,
      destructive = false
    ): MenuItem => ({ id, label, onSelect, disabled, destructive });
    const another = entry(
      'another',
      t(target === 'music' ? 'montageAnotherTrack' : 'montageAnother'),
      () => actions.reroll(target)
    );
    const replace = entry('replace', t('montageReplace'), () => actions.replace(target));
    const remove = entry('remove', t('insertsRemove'), () => actions.remove(target), false, true);
    if (target === 'music') return [another, 'separator', remove];
    const every: MenuItem[] = canSelectAll
      ? [entry('all', t('montageSelectAll'), onSelectAll, group.length === blocksOf(doc).length)]
      : [];
    if (grouped) return [...every, 'separator', remove];
    if (target === 'hook') return [another, replace, ...every, 'separator', remove];
    return [
      entry('split', t('montageSplit'), actions.split, !canSplit),
      another,
      replace,
      entry('duplicate', t('quickCatalogDuplicate'), actions.duplicate),
      ...every,
      'separator',
      remove
    ];
  };

  const openMenu = (event: MouseEvent<HTMLElement>) => {
    const host =
      event.target instanceof Element ? event.target.closest<HTMLElement>('[data-clip]') : null;
    const id = host?.dataset.clip;
    if (!host || !id || id === 'main') return;
    const target = id === 'hook' || id === 'music' ? id : Number(id);
    if (typeof target === 'number' && !Number.isInteger(target)) return;
    event.preventDefault();
    // Selected first, so «Дублювати» and «Розрізати» act on what was pointed at.
    if (selection !== target && !group.some(entry => entry === target)) onSelect(target);
    // From the keyboard (Shift+F10) the browser reports no position: the block's corner is it.
    const box = host.getBoundingClientRect();
    const keyboard = event.clientX === 0 && event.clientY === 0;
    setMenu({
      target,
      at: keyboard ? { x: box.left, y: box.bottom } : { x: event.clientX, y: event.clientY }
    });
  };

  const speaker = (muted: boolean, label: string, key: keyof MontageTracks): ReactNode => (
    <IconButton size="sm" label={label} aria-pressed={muted} onClick={() => toggleTrack(key)}>
      {icon(muted ? VolumeX : Volume2)}
    </IconButton>
  );

  const drawn = (
    id: ClipId,
    kind: 'insert' | 'hook' | 'main' | 'music',
    clipKey: string,
    startMs: number,
    endMs: number,
    offsetMs: number,
    volume: number,
    muted: boolean,
    extra: {
      reused?: boolean;
      wrapMs?: number;
      doubt?: boolean;
      blur?: number;
      /** Why it is marked as not about the words. */
      unspoken?: string | undefined;
    } = {}
  ) => {
    const facts = context.facts(clipKey);
    const name = facts?.name ?? clipKey;
    return (
      <Clip
        key={String(id)}
        id={id}
        kind={kind}
        clipKey={clipKey}
        label={[
          `${name}, ${words.span({ startMs, endMs })}`,
          extra.doubt ? t('reinsertDoubt') : null,
          extra.blur ? t('montageBlurred', { percent: extra.blur }) : null,
          extra.unspoken
        ]
          .filter(Boolean)
          .join(', ')}
        doubt={extra.doubt === true}
        unspoken={extra.unspoken !== undefined}
        title={
          facts?.gone
            ? t('montageGone')
            : [name, extra.reused ? t('insertsReused') : null, extra.unspoken]
                .filter(Boolean)
                .join(' · ')
        }
        startLabel={t('montageTrimStart')}
        endLabel={t('montageTrimEnd')}
        startMs={startMs}
        lengthMs={Math.max(0, endMs - startMs)}
        offsetMs={offsetMs}
        wrapMs={extra.wrapMs}
        volume={volume}
        muted={muted}
        blur={extra.blur}
        selected={selection === id || group.some(entry => entry === id)}
        trims={selection === id && !grouped}
        gone={facts?.gone === true}
        reading={gestures.reading?.id === id ? gestures.reading.percent : null}
        library={library}
        controller={gestures.controller}
      />
    );
  };

  const { tracks, hook, music } = doc;
  // No music and no way to add it (a finished video keeps its own sound): no lane, no empty row.
  const musicless = !music && !actions.addMusic;
  const empty = !(totalMs > 0);
  const rootStyle = {
    '--montage-scale': view.scale,
    '--montage-step': minorStep(step),
    '--montage-total': totalMs
  } as CSSProperties;

  return (
    <section
      ref={view.root}
      className={`montage-timeline${finished ? ' is-finished' : ''}${musicless ? ' is-musicless' : ''}${empty ? ' is-empty' : ''}${gestures.dragging ? ' is-dragging' : ''}`}
      style={rootStyle}
    >
      <TimelineTools
        canUndo={actions.canUndo}
        canRedo={actions.canRedo}
        undo={actions.undo}
        redo={actions.redo}
        canAct={block !== null}
        canReroll={block !== null && !grouped}
        reroll={() => block !== null && actions.reroll(block)}
        remove={() => block !== null && actions.remove(block)}
        canSplit={canSplit}
        split={actions.split}
        canDuplicate={canDuplicate}
        duplicate={actions.duplicate}
        repeats={repeats.length}
        nextRepeat={nextRepeat}
        unspoken={unspoken.length}
        stepUnspoken={stepUnspoken}
        lost={lost.length > 0}
        replaceLost={replaceLost}
        empty={empty}
        fitted={view.fitted}
        fit={view.fitAll}
        zoomIn={() => view.zoomBy(ZOOM_FACTOR)}
        zoomOut={() => view.zoomBy(1 / ZOOM_FACTOR)}
        zoom={view.slider}
        setZoom={view.zoomSlider}
      />
      <div className="montage-tracks">
        <div className="montage-heads">
          {finished ? null : (
            <div className="montage-head">
              <IconButton
                size="xs"
                label={t(doc.captions === 'none' ? 'montageShowCaptions' : 'montageHideCaptions')}
                onClick={toggleCaptions}
              >
                {icon(doc.captions === 'none' ? CaptionsOff : Captions)}
              </IconButton>
            </div>
          )}
          <div className="montage-head">
            {speaker(tracks.insertsMuted, t('insertsMuteInserts'), 'insertsMuted')}
            <IconButton
              size="sm"
              label={t('insertsHideInserts')}
              aria-pressed={tracks.insertsHidden}
              onClick={() => toggleTrack('insertsHidden')}
            >
              {icon(tracks.insertsHidden ? EyeOff : Eye)}
            </IconButton>
          </div>
          <div className="montage-head">
            {speaker(tracks.voiceMuted, t('insertsMuteVoice'), 'voiceMuted')}
          </div>
          {music ? (
            <div className="montage-head">
              {speaker(tracks.musicMuted, t('insertsMuteMusic'), 'musicMuted')}
            </div>
          ) : null}
        </div>
        <ViewContext.Provider value={shared}>
          <div
            ref={view.scroller}
            className="montage-scroller"
            role="group"
            aria-label={t('montageTimeline')}
          >
            <div
              ref={view.strip}
              className="montage-strip"
              {...gestures.strip}
              onContextMenu={openMenu}
            >
              <div
                ref={ruler}
                className="montage-ruler"
                role={empty ? undefined : 'slider'}
                tabIndex={empty ? undefined : 0}
                aria-label={empty ? undefined : t('insertsPlayhead')}
                aria-valuemin={empty ? undefined : 0}
                aria-valuemax={empty ? undefined : totalMs}
              >
                {ticks.map(at => (
                  <span
                    key={at}
                    className="montage-tick"
                    style={{ '--montage-start': at } as CSSProperties}
                  >
                    {formatTimelineMs(at, step < 1000, mark)}
                  </span>
                ))}
              </div>
              {finished ? null : (
                <div
                  className={`montage-lane is-captions${doc.captions === 'none' ? ' is-off' : ''}`}
                >
                  <PhraseLane phrases={phrases} clock={clock} onPick={pickPhrase} />
                </div>
              )}
              <div className="montage-lane is-inserts">
                {places?.map(({ startMs, endMs }) => (
                  <div
                    key={`place-${startMs}`}
                    className="montage-clip is-place"
                    aria-hidden="true"
                    style={
                      {
                        '--montage-start': startMs,
                        '--montage-length': endMs - startMs
                      } as CSSProperties
                    }
                  />
                ))}
                <span ref={ghost} className="montage-ghost" aria-hidden="true" />
                {hook && !empty
                  ? drawn(
                      'hook',
                      'hook',
                      hook.clipKey,
                      0,
                      hook.durationMs,
                      hook.offsetMs,
                      hook.volume ?? 1,
                      tracks.insertsMuted,
                      { blur: hook.blur }
                    )
                  : null}
                {empty
                  ? null
                  : doc.placements.map(item =>
                      drawn(
                        item.slotIndex,
                        'insert',
                        item.clipKey,
                        item.startMs,
                        shownEndMs(item, context.facts(item.clipKey)?.durationMs),
                        item.clipOffsetMs,
                        item.volume ?? 1,
                        tracks.insertsMuted,
                        {
                          reused: item.reused,
                          blur: item.blur,
                          unspoken: isUnspoken(item)
                            ? item.about
                              ? t('insertsUnspokenAbout', { about: item.about })
                              : t('insertsUnspoken')
                            : undefined,
                          doubt: overlapsDoubt(
                            item.startMs,
                            shownEndMs(item, context.facts(item.clipKey)?.durationMs),
                            doubts
                          )
                        }
                      )
                    )}
                {held}
              </div>
              <div className="montage-lane is-main">
                {mainKey && !empty
                  ? drawn(
                      'main',
                      'main',
                      mainKey,
                      0,
                      totalMs,
                      0,
                      doc.voiceVolume,
                      tracks.voiceMuted
                    )
                  : null}
              </div>
              {musicless ? null : (
                <div className="montage-lane is-music">
                  {music && !empty ? (
                    drawn(
                      'music',
                      'music',
                      music.clipKey,
                      0,
                      totalMs,
                      music.offsetMs,
                      doc.musicVolume,
                      tracks.musicMuted,
                      { wrapMs: context.facts(music.clipKey)?.durationMs }
                    )
                  ) : !music && actions.addMusic ? (
                    <span className="montage-lane-action" onPointerDown={stop}>
                      <Button
                        size="sm"
                        variant="ghost"
                        leading={icon(Plus, 16)}
                        onClick={actions.addMusic}
                      >
                        {t('insertsLaneMusic')}
                      </Button>
                    </span>
                  ) : null}
                </div>
              )}
              <span ref={view.snapLine} className="montage-snap" aria-hidden="true" />
              <span ref={view.playhead} className="montage-playhead" aria-hidden="true" />
            </div>
          </div>
        </ViewContext.Provider>
      </div>
      <ContextMenu
        at={menu?.at ?? null}
        onClose={() => setMenu(null)}
        label={t('montageTimeline')}
        minWidth={176}
        items={menu ? menuItems(menu.target) : []}
      />
      <div className="visually-hidden" role="status" aria-live="polite">
        {announcement}
      </div>
    </section>
  );
}
