/**
 * One variation of an inserts job, laid out for a last look before export.
 *
 * The preview plays the cut live from its sources; under it the timeline (voiceover, inserts,
 * music); beside it the few settings that are still worth changing at this point: the
 * captions (style, size, position, or none) and the volumes. An insert can be moved,
 * stretched, swapped for another clip from its folder or taken out, and every edit can be
 * undone and redone (a whole drag is one step). Export hands the parent the final list and
 * the caption pictures, drawn here by the same code that draws them in the preview, so what
 * was seen is what gets rendered.
 *
 * Where the media lives and where the render runs are the parent's business: it passes URLs
 * in, takes the export out and says how the export went.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, Redo2, Undo2 } from 'lucide-react';
import {
  CAPTION_STYLES,
  captionCues,
  clampVolume,
  DEFAULT_INSERT_CAPTION_LAYOUT,
  INSERT_CAPTION_SCALE_RANGE,
  INSERT_VOLUME_MAX,
  rerollInsertPlacement,
  type InsertCaptionLayout,
  type InsertCaptionStyle,
  type InsertClip,
  type InsertPlacement,
  type InsertWord
} from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Alert, Button, FormField, IconButton, SegmentedControl, Slider } from '../components/ui';
import { useI18n } from '../i18n';
import { buildCaptionTrack, type CaptionTrack } from './captionDraw';
import { InsertsPreview } from './InsertsPreview';
import { InsertsTimeline } from './InsertsTimeline';
import { samePlacements, timelineTotalMs, type PreviewHook, type TimelineFrame } from './timeline';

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
  clipUrl: (clipKey: string) => string | null;
  hook: (PreviewHook & { url: string }) | null;
  /** The line written over the hook, if any. */
  hookText: string;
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
  | { state: 'done'; name: string }
  | { state: 'failed'; message: string };

export interface InsertsEditorProps {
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

interface History {
  past: InsertPlacement[][];
  now: InsertPlacement[];
  future: InsertPlacement[][];
}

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
  initial,
  onExport,
  exporting = false,
  exportStatus = { state: 'idle' },
  active = true,
  buildCaptions = buildCaptionTrack
}: InsertsEditorProps) {
  const { t } = useI18n();
  const [doc, setDoc] = useState<History>(() => ({
    past: [],
    now: [...source.placements],
    future: []
  }));
  const placements = doc.now;
  const [selection, setSelected] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rerolls, setRerolls] = useState(0);
  const [captions, setCaptions] = useState<InsertCaptionStyle>(initial.captions);
  const [layout, setLayout] = useState<InsertCaptionLayout>(initial.captionLayout);
  const [voiceVolume, setVoiceVolume] = useState(clampVolume(initial.voiceVolume, 1));
  const [musicVolume, setMusicVolume] = useState(clampVolume(initial.musicVolume, 0.2));
  const [preparing, setPreparing] = useState(false);
  const [prepareFailed, setPrepareFailed] = useState(false);
  const [exported, setExported] = useState<string | null>(null);
  const busy = exporting || preparing || exportStatus.state === 'running';
  const totalMs = timelineTotalMs(source.frame);
  const hookMs = source.frame.hookMs;
  const drawnStyle = captions === 'none' ? 'classic' : captions;
  const selected = placements.some(p => p.slotIndex === selection) ? selection : null;
  const snapshot = JSON.stringify([placements, captions, layout, voiceVolume, musicVolume]);

  const cues = useMemo(
    () =>
      captionCues(source.words, captions, {
        offsetMs: hookMs,
        hookText: source.hookText,
        hookDurationMs: source.hook?.durationMs
      }),
    [source.words, hookMs, source.hookText, source.hook?.durationMs, captions]
  );

  /** One step of history; a live one (mid-drag) moves the list without leaving a step. */
  const edit = useCallback((next: InsertPlacement[], live = false) => {
    setDoc(d =>
      samePlacements(d.now, next)
        ? d
        : live
          ? { ...d, now: next }
          : { past: [...d.past.slice(1 - UNDO_DEPTH), d.now], now: next, future: [] }
    );
  }, []);

  /** A drag let go: the list it started from becomes the one step to undo. */
  const settle = useCallback((origin: readonly InsertPlacement[]) => {
    setDoc(d =>
      samePlacements(origin, d.now)
        ? d
        : { past: [...d.past.slice(1 - UNDO_DEPTH), [...origin]], now: d.now, future: [] }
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
        ? { past: rest, now: target, future: pushed }
        : { past: pushed, now: target, future: rest };
    });

  /** Paused, the playhead goes to what was picked, so the buyer sees the clip. */
  const showStart = (placement: InsertPlacement | undefined) => {
    if (placement && !playing) setPlayhead(placement.startMs + hookMs);
  };

  const select = (slotIndex: number | null) => {
    setSelected(slotIndex);
    setNotice(null);
    showStart(placements.find(p => p.slotIndex === slotIndex));
  };

  const reroll = (slotIndex: number) => {
    const before = placements.find(p => p.slotIndex === slotIndex);
    if (!before) return;
    const next = rerollInsertPlacement(placements, slotIndex, source.clips, {
      seed: Date.now() + rerolls,
      now: Date.now()
    });
    setRerolls(count => count + 1);
    edit(next);
    const same = next.find(p => p.slotIndex === slotIndex)?.clipKey === before.clipKey;
    setNotice(same ? t('insertsNoOtherClip', { folder: before.folder }) : null);
    showStart(before);
  };

  const clipFor = useCallback(
    (clipKey: string) => source.clips.find(clip => clip.key === clipKey) ?? null,
    [source.clips]
  );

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
        onExport({
          placements,
          captionStyle: captions,
          captionLayout: layout,
          voiceVolume,
          musicVolume,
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

  const volume = (label: string, value: number, set: (value: number) => void) => (
    <FormField
      label={`${label} · ${Math.round(value * 100)}%`}
      help={value > 1 ? t('insertsLouderInExport') : undefined}
    >
      <Slider
        aria-label={label}
        min={0}
        max={INSERT_VOLUME_MAX * 100}
        step={5}
        value={Math.round(value * 100)}
        disabled={busy}
        formatOptions={PERCENT}
        onChange={next => set(next / 100)}
      />
    </FormField>
  );

  const done = exportStatus.state === 'done';

  return (
    <div className="inserts-editor">
      <div className="inserts-editor-stage">
        <InsertsPreview
          frame={source.frame}
          width={source.width}
          height={source.height}
          placements={placements}
          mainUrl={source.mainUrl}
          hook={source.hook}
          music={source.music}
          clipUrl={source.clipUrl}
          clipFor={clipFor}
          cues={cues}
          captionStyle={drawnStyle}
          captionLayout={layout}
          voiceVolume={voiceVolume}
          musicVolume={musicVolume}
          playheadMs={playhead}
          playing={playing && active}
          onTime={setPlayhead}
          onEnded={() => setPlaying(false)}
          label={t('insertsPreview')}
        />

        <aside className="inserts-editor-settings">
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
                size="xs"
                variant="ghost"
                disabled={busy || (layout.y === null && layout.scale === 1)}
                onClick={() => setLayout(DEFAULT_INSERT_CAPTION_LAYOUT)}
              >
                {t('insertsCaptionReset')}
              </Button>
            </>
          )}
          {volume(t('insertsVoiceVolume'), voiceVolume, setVoiceVolume)}
          {source.music ? volume(t('insertsMusicVolume'), musicVolume, setMusicVolume) : null}
        </aside>
      </div>

      <div className="inserts-editor-bar">
        <IconButton
          label={playing ? t('insertsPause') : t('insertsPlay')}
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
        <IconButton
          label={t('insertsUndo')}
          variant="ghost"
          disabled={busy || doc.past.length === 0}
          onClick={() => travel(true)}
        >
          <Undo2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
        <IconButton
          label={t('insertsRedo')}
          variant="ghost"
          disabled={busy || doc.future.length === 0}
          onClick={() => travel(false)}
        >
          <Redo2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
        <span className="inserts-editor-count">
          {t('insertsCount', { count: placements.length })}
        </span>
        {done ? (
          <span className="inserts-editor-note">
            {t('insertsSaved', { name: exportStatus.name })}
            {exported !== null && exported !== snapshot ? (
              <span className="inserts-editor-changed"> · {t('insertsChangedSinceExport')}</span>
            ) : null}
          </span>
        ) : null}
        <Button color="primary" loading={busy} onClick={exportNow}>
          {t(done ? 'insertsExportAgain' : 'insertsExport')}
        </Button>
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
      </div>

      <InsertsTimeline
        frame={source.frame}
        placements={placements}
        music={source.music?.name ?? null}
        hook={source.hook}
        selected={selected}
        onSelect={select}
        onChange={edit}
        onSettle={settle}
        onReroll={reroll}
        notice={notice}
        playheadMs={playhead}
        onSeek={setPlayhead}
        follow={playing}
        clipFor={clipFor}
        disabled={busy}
      />
    </div>
  );
}
