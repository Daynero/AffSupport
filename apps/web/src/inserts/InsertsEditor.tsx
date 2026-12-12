/**
 * One variation of an inserts job, laid out for a last look before export.
 *
 * The preview plays the cut live from its sources; under it the timeline (voiceover, inserts,
 * music); beside it the few settings that are still worth changing at this point: the
 * captions (style, size, height, or none) and the two volumes. An insert can be moved,
 * stretched, swapped for another clip from its folder or taken out, and every edit can be
 * undone. Export hands the parent the final list and the caption pictures, drawn here by the
 * same code that draws them in the preview, so what was seen is what gets rendered.
 *
 * Where the media lives and where the render runs are the parent's business: it passes URLs
 * in and takes the export out.
 */

import { useCallback, useMemo, useState } from 'react';
import { Pause, Play, Undo2 } from 'lucide-react';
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
import { ICON_STROKE } from '../components/icons';
import { Button, FormField, IconButton, SegmentedControl, Slider } from '../components/ui';
import { useI18n } from '../i18n';
import { buildCaptionTrack, type CaptionTrack } from './captionDraw';
import { InsertsPreview } from './InsertsPreview';
import { InsertsTimeline } from './InsertsTimeline';
import {
  formatTimelineMs,
  timelineTotalMs,
  type PreviewHook,
  type TimelineFrame
} from './timeline';

export interface InsertsEditorSource {
  frame: TimelineFrame;
  width: number;
  height: number;
  mainUrl: string;
  /** The voiceover's words, in its own time; the captions are made from them. */
  words: readonly InsertWord[];
  placements: readonly InsertPlacement[];
  /** Every clip the job may draw from, for a swap ("оновити") and for stretch limits. */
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

export interface InsertsEditorProps {
  source: InsertsEditorSource;
  initial: InsertsEditorSettings;
  onExport: (result: InsertsEditorExport) => void;
  /** An export is running; the editor stays visible but cannot change. */
  exporting?: boolean;
  /** For tests: draws the caption pictures somewhere other than a browser canvas. */
  buildCaptions?: typeof buildCaptionTrack;
}

const STYLES: readonly InsertCaptionStyle[] = ['none', 'classic', 'bold', 'karaoke'];
const UNDO_DEPTH = 50;

export function InsertsEditor({
  source,
  initial,
  onExport,
  exporting = false,
  buildCaptions = buildCaptionTrack
}: InsertsEditorProps) {
  const { t } = useI18n();
  const [placements, setPlacements] = useState<InsertPlacement[]>(() => [...source.placements]);
  const [history, setHistory] = useState<InsertPlacement[][]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rerolls, setRerolls] = useState(0);
  const [captions, setCaptions] = useState<InsertCaptionStyle>(initial.captions);
  const [layout, setLayout] = useState<InsertCaptionLayout>(initial.captionLayout);
  const [voiceVolume, setVoiceVolume] = useState(clampVolume(initial.voiceVolume, 1));
  const [musicVolume, setMusicVolume] = useState(clampVolume(initial.musicVolume, 0.2));
  const totalMs = timelineTotalMs(source.frame);
  const drawnStyle = captions === 'none' ? 'classic' : captions;

  const cues = useMemo(
    () =>
      captionCues(source.words, captions, {
        offsetMs: source.frame.hookMs,
        hookText: source.hookText,
        hookDurationMs: source.hook?.durationMs
      }),
    [source.words, source.frame.hookMs, source.hookText, source.hook?.durationMs, captions]
  );

  const edit = useCallback(
    (next: InsertPlacement[]) => {
      setHistory(past => [...past.slice(-(UNDO_DEPTH - 1)), placements]);
      setPlacements(next);
    },
    [placements]
  );

  const undo = () => {
    const previous = history[history.length - 1];
    if (!previous) return;
    setHistory(history.slice(0, -1));
    setPlacements(previous);
    if (!previous.some(placement => placement.slotIndex === selected)) setSelected(null);
  };

  const reroll = (slotIndex: number) => {
    const next = rerollInsertPlacement(placements, slotIndex, source.clips, {
      seed: Date.now() + rerolls,
      now: Date.now()
    });
    setRerolls(count => count + 1);
    if (next.some((placement, index) => placement !== placements[index])) edit(next);
  };

  const clipFor = useCallback(
    (clipKey: string) => source.clips.find(clip => clip.key === clipKey) ?? null,
    [source.clips]
  );

  const exportNow = () => {
    setPlaying(false);
    const track =
      cues.length > 0
        ? buildCaptions(cues, totalMs, {
            style: drawnStyle,
            layout,
            width: source.width,
            height: source.height
          })
        : null;
    onExport({
      placements,
      captionStyle: captions,
      captionLayout: layout,
      voiceVolume,
      musicVolume,
      captionTrack: track
    });
  };

  const [minScale, maxScale] = INSERT_CAPTION_SCALE_RANGE;
  const autoHeight = layout.y === null;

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
          playing={playing}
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
              disabled={exporting}
              options={STYLES.map(style => ({
                value: style,
                label: t(
                  style === 'none'
                    ? 'insertsCaptionsNone'
                    : style === 'classic'
                      ? 'insertsCaptionsClassic'
                      : style === 'bold'
                        ? 'insertsCaptionsBold'
                        : 'insertsCaptionsKaraoke'
                )
              }))}
              onChange={setCaptions}
            />
          </FormField>
          <FormField label={t('insertsCaptionSize')}>
            <Slider
              aria-label={t('insertsCaptionSize')}
              min={minScale * 100}
              max={maxScale * 100}
              step={5}
              value={Math.round(layout.scale * 100)}
              disabled={exporting || captions === 'none'}
              formatOptions={{ style: 'unit', unit: 'percent' }}
              onChange={value => setLayout({ ...layout, scale: value / 100 })}
            />
          </FormField>
          <FormField label={t('insertsCaptionHeight')}>
            <Slider
              aria-label={t('insertsCaptionHeight')}
              min={10}
              max={98}
              step={1}
              value={Math.round((layout.y ?? CAPTION_STYLES[drawnStyle].bottom) * 100)}
              disabled={exporting || captions === 'none'}
              formatOptions={{ style: 'unit', unit: 'percent' }}
              onChange={value => setLayout({ ...layout, y: value / 100 })}
            />
            <Button
              size="xs"
              variant="ghost"
              disabled={exporting || captions === 'none' || (autoHeight && layout.scale === 1)}
              onClick={() => setLayout(DEFAULT_INSERT_CAPTION_LAYOUT)}
            >
              {t('insertsCaptionReset')}
            </Button>
          </FormField>
          <FormField label={t('insertsVoiceVolume')}>
            <Slider
              aria-label={t('insertsVoiceVolume')}
              min={0}
              max={INSERT_VOLUME_MAX * 100}
              step={5}
              value={Math.round(voiceVolume * 100)}
              disabled={exporting}
              formatOptions={{ style: 'unit', unit: 'percent' }}
              onChange={value => setVoiceVolume(value / 100)}
            />
          </FormField>
          <FormField label={t('insertsMusicVolume')}>
            <Slider
              aria-label={t('insertsMusicVolume')}
              min={0}
              max={INSERT_VOLUME_MAX * 100}
              step={5}
              value={Math.round(musicVolume * 100)}
              disabled={exporting || !source.music}
              formatOptions={{ style: 'unit', unit: 'percent' }}
              onChange={value => setMusicVolume(value / 100)}
            />
          </FormField>
        </aside>
      </div>

      <div className="inserts-editor-bar">
        <IconButton
          label={playing ? t('insertsPause') : t('insertsPlay')}
          variant="soft"
          disabled={exporting}
          onClick={() => {
            if (!playing && playhead >= totalMs) setPlayhead(0);
            setPlaying(!playing);
          }}
        >
          {playing ? (
            <Pause strokeWidth={ICON_STROKE} aria-hidden="true" />
          ) : (
            <Play strokeWidth={ICON_STROKE} aria-hidden="true" />
          )}
        </IconButton>
        <IconButton
          label={t('insertsUndo')}
          variant="ghost"
          disabled={exporting || history.length === 0}
          onClick={undo}
        >
          <Undo2 strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
        <span className="inserts-editor-count">
          {t('insertsCount', { count: placements.length })}
        </span>
        <Button color="primary" loading={exporting} onClick={exportNow}>
          {t('insertsExport')}
        </Button>
      </div>

      <InsertsTimeline
        frame={source.frame}
        placements={placements}
        music={source.music?.name ?? null}
        selected={selected}
        onSelect={setSelected}
        onChange={edit}
        onReroll={reroll}
        playheadMs={playhead}
        onSeek={ms => {
          setPlaying(false);
          setPlayhead(ms);
        }}
        clipFor={clipFor}
        disabled={exporting}
        labels={{
          voice: t('insertsLaneVoice'),
          hook: t('insertsLaneHook'),
          inserts: t('insertsLaneInserts'),
          music: t('insertsLaneMusic'),
          noMusic: t('insertsNoMusic'),
          reroll: t('insertsReroll'),
          remove: t('insertsRemove'),
          keys: t('insertsTimelineKeys'),
          playhead: t('insertsPlayhead'),
          insert: placement =>
            t('insertsInsertLabel', {
              folder: placement.folder,
              start: formatTimelineMs(placement.startMs + source.frame.hookMs, true),
              length: ((placement.endMs - placement.startMs) / 1000).toFixed(1)
            })
        }}
      />
    </div>
  );
}
