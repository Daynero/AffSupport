/**
 * One variation of an inserts job, laid out for a last look before export.
 *
 * The preview plays the cut live from its sources; under it the timeline (voiceover, inserts,
 * music); beside it the few settings that are still worth changing at this point: the
 * captions (style, size, position, or none) and the volumes. An insert can be moved,
 * stretched, swapped for another clip from its folder or taken out; so can the hook, which
 * stays at the start and only gets longer or shorter. Every edit can be undone and redone (a
 * whole drag is one step). Export hands the parent the final list, the hook and the caption
 * pictures, drawn here by the same code that draws them in the preview, so what was seen is
 * what gets rendered.
 *
 * One transport bar runs the cut (play, time, undo and redo, the timeline's scale, export); the
 * selected block's actions stand at the top of the settings beside the preview.
 *
 * Where the media lives and where the render runs are the parent's business: it passes URLs
 * in, takes the export out and says how the export went.
 */

import { ClipChoice } from './ClipChoice';
import { studioAttempt } from './diagnostics';
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Dices, Pause, Play, Redo2, Trash2, Undo2 } from 'lucide-react';
import {
  CAPTION_STYLES,
  captionCues,
  clampVolume,
  clipVolume,
  DEFAULT_INSERT_CAPTION_LAYOUT,
  INSERT_CAPTION_SCALE_RANGE,
  INSERT_HOOK_MIN_MS,
  pickHookClip,
  rerollInsertPlacement,
  usableWindow,
  type InsertCaptionLayout,
  type InsertCaptionStyle,
  type InsertClip,
  type InsertPlacement,
  type InsertWord
} from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import {
  Alert,
  Badge,
  Button,
  FormField,
  IconButton,
  Link,
  SegmentedControl,
  Slider,
  Toolbar
} from '../components/ui';
import { useI18n } from '../i18n';
import { internalLink } from '../lib/navigation';
import { buildCaptionTrack, type CaptionTrack } from './captionDraw';
import { InsertsPreview } from './InsertsPreview';
import { InsertsTimeline, type TimelineTracks, type VolumeTarget } from './InsertsTimeline';
import type { VariationHook } from './job';
import {
  hookRoomMs,
  pushPlacementsPastHook,
  samePlacements,
  timelineTotalMs,
  timelineWords,
  type TimelineFrame,
  type TimelineTarget
} from './timeline';

export interface InsertsEditorSource {
  frame: TimelineFrame;
  width: number;
  height: number;
  mainUrl: string;
  /** The voiceover's words, in its own time; the captions are made from them. */
  words: readonly InsertWord[];
  placements: readonly InsertPlacement[];
  /** Every clip the job may draw from, for a swap and for stretch limits. */
  clips: readonly InsertClip[];
  clipName?: (key: string) => string | undefined;
  clipUrl: (clipKey: string) => string | null;
  /** The hook over the voiceover's first seconds, and the name of the folder it came from. */
  hook: (VariationHook & { folder: string }) | null;
  /** Every clip the hook may be swapped for. */
  hooks: readonly InsertClip[];
  /** The line written over the hook, if any. */
  hookText: string;
  /** The gap kept between the hook's end and the first insert, in ms. */
  hookGapMs?: number;
  music: { url: string; name: string; offsetMs: number; durationMs: number } | null;
}

export interface InsertsEditorSettings {
  captions: InsertCaptionStyle;
  captionLayout: InsertCaptionLayout;
  voiceVolume: number;
  musicVolume: number;
}

export interface InsertsEditorExport {
  placements: InsertPlacement[];
  /** The hook as edited; null once it was taken out. */
  hook: VariationHook | null;
  captionStyle: InsertCaptionStyle;
  captionLayout: InsertCaptionLayout;
  voiceVolume: number;
  musicVolume: number;
  /** The pictures to lay over; null when there is nothing: captions off and no hook line. */
  captionTrack: CaptionTrack | null;
}

/** How the parent's export of this variation went. */
export type InsertsExportStatus =
  | { state: 'idle' }
  | { state: 'running' }
  | { state: 'done'; name: string; href?: string }
  | { state: 'failed'; message: string };

/** Lanes muted or hidden in the timeline's headers; the voice and music mutes reach the render. */
export const DEFAULT_TRACKS: TimelineTracks = {
  voiceMuted: false,
  insertsMuted: true,
  musicMuted: false,
  insertsHidden: false
};

export interface EditState extends InsertsEditorSettings {
  tracks?: TimelineTracks;
  cut: Cut;
  zoom?: number;
  playhead: number;
}
export interface InsertsEditorProps {
  compare?: { number: number; jump: (time: number) => void };
  seekRequest?: { time: number };
  flow?: string;
  blockExport?: boolean;
  exportHost?: HTMLElement | null;
  draft?: EditState;
  onEdit?: (state: EditState) => void;
  source: InsertsEditorSource;
  initial: InsertsEditorSettings;
  onExport: (result: InsertsEditorExport) => void;
  /** An export is running; the editor stays visible but cannot change. */
  exporting?: boolean;
  /** How the last export went; `running` counts as `exporting`. */
  exportStatus?: InsertsExportStatus;
  /** False while the editor is out of sight: playback stops and the keys are left alone. */
  active?: boolean;
  /** For tests: draws the caption pictures somewhere other than a browser canvas. */
  buildCaptions?: typeof buildCaptionTrack;
}

/** What the timeline edits: the inserts and the hook, and the volume lines of the voice and music. */
interface Cut {
  placements: InsertPlacement[];
  hook: VariationHook | null;
  voiceVolume: number;
  musicVolume: number;
}

interface History {
  past: Cut[];
  now: Cut;
  future: Cut[];
  /** Where a drag began; it becomes one step when the drag settles. */
  anchor: Cut | null;
}

const sameHook = (a: VariationHook | null, b: VariationHook | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.clipKey === b.clipKey &&
    a.durationMs === b.durationMs &&
    a.offsetMs === b.offsetMs &&
    clipVolume(a.volume) === clipVolume(b.volume));
const sameCut = (a: Cut, b: Cut) =>
  samePlacements(a.placements, b.placements) &&
  sameHook(a.hook, b.hook) &&
  a.voiceVolume === b.voiceVolume &&
  a.musicVolume === b.musicVolume;

const STYLES: readonly InsertCaptionStyle[] = ['none', 'classic', 'bold', 'karaoke'];
const STYLE_KEYS = {
  none: 'insertsCaptionsNone',
  classic: 'insertsCaptionsClassic',
  bold: 'insertsCaptionsBold',
  karaoke: 'insertsCaptionsKaraoke'
} as const;
const UNDO_DEPTH = 50;
const PERCENT = { style: 'unit', unit: 'percent' } as const;
/** Where a key belongs to a field and not to the editor. */
const FIELD =
  'input,textarea,select,[contenteditable="true"],[contenteditable=""],[role=slider],[role=radio]';

export function InsertsEditor({
  source,
  flow,
  compare,
  seekRequest,
  blockExport,
  exportHost,
  draft,
  onEdit,
  initial,
  onExport,
  exporting = false,
  exportStatus = { state: 'idle' },
  active = true,
  buildCaptions = buildCaptionTrack
}: InsertsEditorProps) {
  const { t, language } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  // After a removal, the keys go on from the neighbour (or from the playhead).
  const refocus = useRef<TimelineTarget | -1 | null>(null);
  const [said, say] = useState('');
  const [zoom, setZoom] = useState(draft?.zoom ?? 1);
  const [doc, setDoc] = useState<History>(() => ({
    past: [],
    now: {
      placements: [...source.placements],
      hook: source.hook && {
        clipKey: source.hook.clipKey,
        durationMs: source.hook.durationMs,
        offsetMs: source.hook.offsetMs
      },
      voiceVolume: clampVolume(draft?.voiceVolume ?? initial.voiceVolume, 1),
      musicVolume: clampVolume(draft?.musicVolume ?? initial.musicVolume, 0.2),
      ...draft?.cut
    },
    future: [],
    anchor: null
  }));
  const { hook } = doc.now;
  const placements = useMemo(() => {
    const used = new Set<string>();
    return doc.now.placements.map(item => {
      const reused = used.has(item.clipKey);
      used.add(item.clipKey);
      return item.reused === reused ? item : { ...item, reused };
    });
  }, [doc.now.placements]);
  const [choosing, setChoosing] = useState(false);
  const choiceTrace = useRef<ReturnType<typeof studioAttempt> | null>(null);
  const [selection, setSelected] = useState<TimelineTarget | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [playhead, setPlayhead] = useState(draft?.playhead ?? 0);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!seekRequest) return;
    setPlaying(false);
    setSelected(null);
    setPlayhead(seekRequest.time);
    root.current?.querySelector<HTMLElement>('.studio-compare')?.focus({ preventScroll: true });
  }, [seekRequest]);
  const [rerolls, setRerolls] = useState(0);
  const [captions, setCaptions] = useState<InsertCaptionStyle>(initial.captions);
  const [layout, setLayout] = useState<InsertCaptionLayout>(initial.captionLayout);
  const { voiceVolume, musicVolume } = doc.now;
  const [tracks, setTracks] = useState<TimelineTracks>(draft?.tracks ?? DEFAULT_TRACKS);
  // A muted lane plays and renders at zero; its line keeps its value for when it is unmuted.
  const voiceGain = tracks.voiceMuted ? 0 : voiceVolume;
  const musicGain = tracks.musicMuted ? 0 : musicVolume;
  const [preparing, setPreparing] = useState(false);
  const [prepareFailed, setPrepareFailed] = useState(false);
  const [exported, setExported] = useState<string | null>(null);
  const lastSecond = useRef(-1);
  const notifyEdit = useRef(onEdit);
  useEffect(() => {
    notifyEdit.current = onEdit;
  });
  useEffect(() => {
    if (!doc.anchor && (!playing || Math.floor(playhead / 1000) !== lastSecond.current))
      notifyEdit.current?.({
        zoom,
        cut: doc.now,
        captions,
        captionLayout: layout,
        voiceVolume,
        musicVolume,
        tracks,
        playhead
      });
    lastSecond.current = Math.floor(playhead / 1000);
  }, [
    zoom,
    doc.now,
    doc.anchor,
    captions,
    layout,
    voiceVolume,
    musicVolume,
    tracks,
    playhead,
    playing
  ]);
  const busy = exporting || preparing || exportStatus.state === 'running';
  const totalMs = timelineTotalMs(source.frame);
  const drawnStyle = captions === 'none' ? 'classic' : captions;
  const selected =
    (selection === 'hook' && hook) || placements.some(p => p.slotIndex === selection)
      ? selection
      : null;
  const snapshot = JSON.stringify([
    doc.now,
    captions,
    layout,
    voiceGain,
    musicGain,
    tracks.insertsMuted
  ]);
  const hookClip = hook && source.hooks.find(clip => clip.key === hook.clipKey);
  const hookUrl = hook && source.clipUrl(hook.clipKey);
  const previewHook = useMemo(
    () =>
      hook && hookUrl
        ? {
            durationMs: hook.durationMs,
            offsetMs: hook.offsetMs,
            volume: hook.volume,
            url: hookUrl
          }
        : null,
    [hook, hookUrl]
  );

  // The voice lane shows what is said, whatever the captions look like.
  const phrases = useMemo(() => captionCues(source.words, 'classic'), [source.words]);
  const { at, length, span } = timelineWords(language);
  const hookName = t('insertsLaneHook');
  const chosen = placements.find(p => p.slotIndex === selected) ?? null;
  const hookSpan = { startMs: 0, endMs: hook?.durationMs ?? 0 };
  const picked = chosen ?? (selected === 'hook' ? hookSpan : null);
  const pickedName = chosen ? (source.clipName?.(chosen.clipKey) ?? chosen.folder) : hookName;

  const cues = useMemo(
    () =>
      captionCues(source.words, captions, {
        hookText: hook ? source.hookText : '',
        hookDurationMs: hook?.durationMs
      }),
    [source.words, source.hookText, hook, captions]
  );

  /** One step of history; a live one (mid-drag) moves the cut without leaving a step. */
  const edit = useCallback((change: Partial<Cut>, live = false) => {
    setDoc(d => {
      const now = { ...d.now, ...change };
      if (sameCut(d.now, now)) return d;
      if (live) return { ...d, now, anchor: d.anchor ?? d.now };
      return {
        past: [...d.past.slice(1 - UNDO_DEPTH), d.anchor ?? d.now],
        now,
        future: [],
        anchor: null
      };
    });
  }, []);

  /** A drag let go: the cut it started from becomes the one step to undo. */
  const settle = useCallback(() => {
    setDoc(d =>
      !d.anchor
        ? d
        : sameCut(d.anchor, d.now)
          ? { ...d, anchor: null }
          : {
              past: [...d.past.slice(1 - UNDO_DEPTH), d.anchor],
              now: d.now,
              future: [],
              anchor: null
            }
    );
  }, []);

  const travel = (back: boolean) =>
    setDoc(d => {
      const [from, to] = back ? [d.past, d.future] : [d.future, d.past];
      const target = from[from.length - 1];
      if (!target) return d;
      const rest = from.slice(0, -1);
      const pushed = [...to, d.now];
      return back
        ? { past: rest, now: target, future: pushed, anchor: null }
        : { past: pushed, now: target, future: rest, anchor: null };
    });

  /** Paused, the playhead goes to what was picked, so the buyer sees the clip. */
  const showStart = (target: TimelineTarget | null) => {
    const startMs = target === 'hook' ? 0 : placements.find(p => p.slotIndex === target)?.startMs;
    if (startMs !== undefined && !playing) setPlayhead(startMs);
  };

  const select = (target: TimelineTarget | null) => {
    setSelected(target);
    setNotice(null);
    showStart(target);
    const placement = placements.find(p => p.slotIndex === target);
    const range = placement ?? (target === 'hook' && hook ? hookSpan : null);
    if (range) say(`${t('insertsSelected')}: ${placement?.folder ?? hookName}, ${span(range)}`);
  };

  /** Takes a block out; the selection and the keys go on from its neighbour. */
  const remove = (target: TimelineTarget) => {
    const ordered = [...placements].sort((a, b) => a.startMs - b.startMs);
    const placement = placements.find(p => p.slotIndex === target);
    const neighbour = placement
      ? (ordered[ordered.indexOf(placement) + 1] ?? ordered[ordered.indexOf(placement) - 1])
      : ordered[0];
    edit(placement ? { placements: placements.filter(p => p !== placement) } : { hook: null });
    select(neighbour?.slotIndex ?? null);
    refocus.current = neighbour?.slotIndex ?? -1;
    say(t('insertsRemoved', { folder: placement?.folder ?? hookName }));
  };

  useEffect(() => {
    const target = refocus.current;
    if (target === null) return;
    refocus.current = null;
    root.current
      ?.querySelector<HTMLElement>(
        target === -1 ? '.inserts-timeline-ruler' : `[data-slot="${target}"]`
      )
      ?.focus();
  });

  /** Another clip for the hook, from its pool: one no insert plays first, as long as it is. */
  const swapHook = (current: VariationHook) => {
    const used = new Set(placements.map(p => p.clipKey));
    const others = source.hooks.filter(
      clip =>
        clip.key !== current.clipKey &&
        clip.durationMs - usableWindow(clip).startMs >= INSERT_HOOK_MIN_MS
    );
    const fresh = others.filter(clip => !used.has(clip.key));
    const pick = pickHookClip(fresh.length ? fresh : others, [], Date.now() + rerolls);
    setRerolls(count => count + 1);
    setNotice(pick ? null : t('insertsNoOtherClip', { folder: source.hook?.folder ?? '' }));
    if (!pick) return;
    const offsetMs = usableWindow(pick.clip).startMs;
    const room = hookRoomMs({ ...current, offsetMs }, placements, source.frame, pick.clip);
    edit({
      hook: { clipKey: pick.clip.key, offsetMs, durationMs: Math.min(current.durationMs, room) }
    });
    showStart('hook');
  };

  const reroll = (target: TimelineTarget) => {
    if (target === 'hook') {
      if (hook) swapHook(hook);
      return;
    }
    const before = placements.find(p => p.slotIndex === target);
    if (!before) return;
    const next = rerollInsertPlacement(placements, target, source.clips, {
      seed: Date.now() + rerolls,
      now: Date.now()
    });
    setRerolls(count => count + 1);
    edit({ placements: next });
    const same = next.find(p => p.slotIndex === target)?.clipKey === before.clipKey;
    setNotice(same ? t('insertsNoOtherClip', { folder: before.folder }) : null);
    showStart(target);
  };

  const clipFor = useCallback(
    (clipKey: string) => source.clips.find(clip => clip.key === clipKey) ?? null,
    [source.clips]
  );

  /** A volume line was moved: one step of history per drag, since `settle` closes the live ones. */
  const changeVolume = (target: VolumeTarget, volume: number, live: boolean) => {
    if (target === 'voice') edit({ voiceVolume: volume }, live);
    else if (target === 'music') edit({ musicVolume: volume }, live);
    else if (target === 'hook') edit(hook ? { hook: { ...hook, volume } } : {}, live);
    else
      edit(
        { placements: placements.map(p => (p.slotIndex === target ? { ...p, volume } : p)) },
        live
      );
  };

  const togglePlay = () => {
    if (!playing && playhead >= totalMs) setPlayhead(0);
    setPlaying(!playing);
  };

  const exportNow = () => {
    setPlaying(false);
    setPreparing(true);
    setPrepareFailed(false);
    // Two frames: the first paints the spinner, the second may then block on the drawing.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        let track: CaptionTrack | null;
        try {
          track = cues.length
            ? buildCaptions(cues, totalMs, {
                style: drawnStyle,
                layout,
                width: source.width,
                height: source.height
              })
            : null;
        } catch {
          setPrepareFailed(true);
          setPreparing(false);
          return;
        }
        setPreparing(false);
        setExported(snapshot);
        // A muted lane renders at zero; the clips keep their own lines for when it is unmuted.
        const lane = tracks.insertsMuted ? 0 : 1;
        onExport({
          placements: placements.map(item => ({ ...item, volume: lane * clipVolume(item.volume) })),
          hook: hook && { ...hook, volume: lane * clipVolume(hook.volume) },
          captionStyle: captions,
          captionLayout: layout,
          voiceVolume: voiceGain,
          musicVolume: musicGain,
          captionTrack: track
        });
      })
    );
  };

  useEffect(() => {
    if (!active) setPlaying(false);
  }, [active]);

  // Space plays, Mod+Z undoes, Mod+Shift+Z or Ctrl+Y redoes: unless a field has the keys.
  const onKey = useRef<(event: KeyboardEvent) => void>(() => undefined);
  onKey.current = event => {
    const target = event.target instanceof Element ? event.target : null;
    if (
      !active ||
      root.current?.closest('[hidden]') ||
      busy ||
      event.defaultPrevented ||
      event.altKey ||
      document.querySelector('[role=dialog],dialog[open]') ||
      (target?.closest(FIELD) && !target.closest('.inserts-timeline-ruler'))
    )
      return;
    const mod = event.metaKey || event.ctrlKey;
    if (event.key === ' ' && !mod) {
      if (target?.closest('button,a,[role=button]') && !target.closest('.inserts-timeline-lanes'))
        return;
      togglePlay();
    } else if (
      !mod &&
      selected !== null &&
      (event.code === 'KeyR' || event.key === 'Delete' || event.key === 'Backspace')
    ) {
      if (event.repeat) return;
      if (event.code === 'KeyR') reroll(selected);
      else remove(selected);
    } else if (mod && event.code === 'KeyZ') travel(!event.shiftKey);
    else if (mod && event.code === 'KeyY') travel(false);
    else return;
    event.preventDefault();
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const [minScale, maxScale] = INSERT_CAPTION_SCALE_RANGE;
  const style = CAPTION_STYLES[drawnStyle];
  // The slider reads from the bottom; the layout keeps the line's bottom edge from the top.
  const highest = Math.floor((0.98 - style.size * layout.scale) * 100);
  const fromBottom = Math.min(
    highest,
    Math.max(2, Math.round((1 - (layout.y ?? style.bottom)) * 100))
  );

  const done = exportStatus.state === 'done';
  const button = (icon: ReactNode, label: string, onPress: () => void, color?: 'error') => (
    <Button
      size="sm"
      variant={color ? 'ghost' : 'soft'}
      color={color}
      disabled={busy}
      leading={icon}
      onClick={onPress}
    >
      {label}
    </Button>
  );

  const preview = {
    frame: source.frame,
    width: source.width,
    height: source.height,
    mainUrl: source.mainUrl,
    hook: previewHook,
    music: source.music,
    clipUrl: source.clipUrl,
    clipFor,
    cues,
    captionStyle: drawnStyle,
    captionLayout: layout,
    voiceVolume: voiceGain,
    musicVolume: musicGain,
    insertsMuted: tracks.insertsMuted,
    label: t('insertsPreview')
  } as const;
  const jumpButton = (kind: 'loop' | 'reused') => {
    const matches = placements.filter(item => item[kind]);
    if (!matches.length) return null;
    return (
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={() => {
          const next =
            chosen && chosen[kind]
              ? matches[(matches.indexOf(chosen) + 1) % matches.length]
              : (matches.find(item => item.startMs >= playhead) ?? matches[0]);
          setPlaying(false);
          select(next.slotIndex);
          setPlayhead(next.startMs);
          root.current
            ?.querySelector<HTMLElement>(`[data-slot="${next.slotIndex}"]`)
            ?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
          if (flow) studioAttempt('edit', flow)('repeat', 'success');
        }}
      >
        {t(kind === 'loop' ? 'studioLoopNext' : 'studioRepeatNext', { count: matches.length })}
      </Button>
    );
  };
  const exportButton = (
    <Button color="primary" disabled={blockExport} loading={busy} onClick={exportNow}>
      {t(done ? 'insertsExportAgain' : 'insertsExport')}
    </Button>
  );
  return (
    <div ref={root} className="inserts-editor">
      <span className="visually-hidden" role="status">
        {said}
      </span>
      {choosing && chosen && active && (
        <ClipChoice
          current={chosen}
          source={source}
          preview={preview}
          placements={placements}
          onListen={() => choiceTrace.current?.('listen')}
          close={next => {
            if (next) {
              edit({ placements: placements.map(item => (item === chosen ? next : item)) });
              setPlayhead(next.startMs);
              setNotice(null);
            }
            choiceTrace.current?.(next ? 'replace' : 'cancelled', next ? 'success' : 'cancelled');
            choiceTrace.current = null;
            setChoosing(false);
          }}
        />
      )}
      <div className="inserts-editor-stage">
        <InsertsPreview
          {...preview}
          hook={tracks.insertsHidden ? null : preview.hook}
          placements={tracks.insertsHidden ? [] : placements}
          playheadMs={playhead}
          playing={playing && active}
          onTime={setPlayhead}
          onEnded={() => setPlaying(false)}
        />

        <aside className="inserts-editor-settings">
          {picked && selected !== null ? (
            <section className="inserts-editor-selection">
              <h3>{t('insertsSelected')}</h3>
              <p className="inserts-editor-chosen">
                {pickedName} · {t('insertsSpan', { span: span(picked), length: length(picked) })}
              </p>
              {chosen?.reused ? (
                <span className="inserts-pick">
                  {chosen.reused ? (
                    <Badge size="xs" color="warning">
                      {t('insertsReused')}
                    </Badge>
                  ) : null}
                </span>
              ) : null}
              <span className="inserts-pick">
                {chosen && (
                  <Button
                    size="sm"
                    variant="soft"
                    disabled={busy}
                    onClick={() => {
                      setPlaying(false);
                      setChoosing(true);
                      if (flow) {
                        choiceTrace.current = studioAttempt('edit', flow);
                        choiceTrace.current('choose');
                      }
                    }}
                  >
                    {t('studioReplace')}
                  </Button>
                )}
                {button(
                  <Dices size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
                  t('insertsReroll'),
                  () => reroll(selected)
                )}
                {button(
                  <Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
                  t('insertsRemove'),
                  () => remove(selected),
                  'error'
                )}
              </span>
              {notice ? (
                <p className="inserts-muted" role="status">
                  {notice}
                </p>
              ) : null}
            </section>
          ) : null}
          <FormField label={t('insertsCaptions')}>
            <SegmentedControl
              size="sm"
              label={t('insertsCaptions')}
              value={captions}
              disabled={busy}
              options={STYLES.map(value => ({ value, label: t(STYLE_KEYS[value]) }))}
              onChange={setCaptions}
            />
          </FormField>
          {captions === 'none' ? null : (
            <>
              <FormField label={t('insertsCaptionSize')}>
                <Slider
                  aria-label={t('insertsCaptionSize')}
                  min={minScale * 100}
                  max={maxScale * 100}
                  step={5}
                  value={Math.round(layout.scale * 100)}
                  disabled={busy}
                  formatOptions={PERCENT}
                  onChange={value => setLayout({ ...layout, scale: value / 100 })}
                />
              </FormField>
              <FormField label={t('insertsCaptionHeight')}>
                <Slider
                  aria-label={t('insertsCaptionHeight')}
                  min={2}
                  max={highest}
                  step={1}
                  value={fromBottom}
                  disabled={busy}
                  formatOptions={PERCENT}
                  onChange={value => setLayout({ ...layout, y: 1 - value / 100 })}
                />
              </FormField>
              <Button
                className="justify-self-end"
                size="xs"
                variant="ghost"
                disabled={busy || (layout.y === null && layout.scale === 1)}
                onClick={() => setLayout(DEFAULT_INSERT_CAPTION_LAYOUT)}
              >
                {t('insertsCaptionReset')}
              </Button>
            </>
          )}
        </aside>
      </div>

      {/* One transport bar: play, where the playhead is, history, the scale, export. */}
      <Toolbar label={t('insertsMontage')} className="inserts-editor-bar">
        <IconButton
          label={playing ? t('insertsPause') : t('insertsPlay')}
          title=""
          variant="soft"
          disabled={busy}
          onClick={togglePlay}
        >
          {playing ? (
            <Pause size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          ) : (
            <Play size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          )}
        </IconButton>
        <span className="inserts-editor-time">
          {at(playhead)} / {at(totalMs)}
        </span>
        <IconButton
          label={t('insertsUndo')}
          title=""
          variant="ghost"
          disabled={busy || doc.past.length === 0}
          onClick={() => travel(true)}
        >
          <Undo2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
        <IconButton
          label={t('insertsRedo')}
          title=""
          variant="ghost"
          disabled={busy || doc.future.length === 0}
          onClick={() => travel(false)}
        >
          <Redo2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
        {jumpButton('reused')}
        {jumpButton('loop')}
        {compare && (
          <Button
            className="studio-compare"
            size="sm"
            variant="soft"
            onClick={() => {
              setPlaying(false);
              compare.jump(playhead);
            }}
          >
            {t('studioCompare', { number: compare.number })}
          </Button>
        )}
        <span className="inserts-editor-scale">
          {t('insertsZoomLevel')}
          <Slider
            aria-label={t('insertsZoomLevel')}
            min={1}
            max={20}
            step={1}
            value={zoom}
            onChange={setZoom}
          />
        </span>
        {busy && !exportHost ? (
          <span className="inserts-editor-note">{t('insertsExporting')}</span>
        ) : done ? (
          <span className="inserts-editor-note">
            {exportStatus.href ? (
              <Link
                href={exportStatus.href}
                onClick={event => internalLink(event, exportStatus.href!)}
              >
                {t('insertsSaved', { name: exportStatus.name })}
              </Link>
            ) : (
              t('insertsSaved', { name: exportStatus.name })
            )}
            {exported !== null && exported !== snapshot ? (
              <span className="inserts-muted"> · {t('insertsChangedSinceExport')}</span>
            ) : null}
          </span>
        ) : null}
        {exportHost ? (active ? createPortal(exportButton, exportHost) : null) : exportButton}
      </Toolbar>
      {exportStatus.state === 'failed' ? (
        <Alert color="error" live="alert">
          {exportStatus.message}
        </Alert>
      ) : null}
      {prepareFailed ? (
        <Alert color="error" live="alert">
          {t('insertsCaptionsFailed')}
        </Alert>
      ) : null}

      <InsertsTimeline
        tracks={tracks}
        onTracks={change => setTracks(current => ({ ...current, ...change }))}
        clipName={source.clipName}
        clipUrl={source.clipUrl}
        frame={source.frame}
        placements={placements}
        music={source.music?.name ?? null}
        musicWave={source.music}
        voiceUrl={source.mainUrl}
        volumes={{ voice: voiceVolume, music: musicVolume }}
        onVolume={changeVolume}
        hook={
          hook && {
            clipKey: hook.clipKey,
            offsetMs: hook.offsetMs,
            volume: hook.volume,
            durationMs: hook.durationMs,
            roomMs: hookRoomMs(hook, placements, source.frame, hookClip ?? null),
            folder: source.hook?.folder ?? ''
          }
        }
        selected={selected}
        onSelect={select}
        onChange={(next, live) => edit({ placements: next }, live)}
        onHook={(durationMs, live) =>
          edit(
            durationMs === null || !hook
              ? { hook: null }
              : {
                  hook: { ...hook, durationMs },
                  placements: pushPlacementsPastHook(
                    placements,
                    durationMs,
                    source.hookGapMs ?? 0,
                    source.frame.mainMs
                  )
                },
            live
          )
        }
        onSettle={settle}
        onReroll={reroll}
        onRemove={remove}
        onSay={say}
        zoom={zoom}
        phrases={phrases}
        playheadMs={playhead}
        onSeek={setPlayhead}
        follow={playing}
        clipFor={clipFor}
        disabled={busy}
      />
    </div>
  );
}
