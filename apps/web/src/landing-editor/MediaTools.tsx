import { useState } from 'react';
import { Download, Play, RefreshCw, Undo2 } from 'lucide-react';
import type { LandingMedia, LandingMediaChange } from '@video-compressor/shared';
import { ICON_STROKE } from '../components/icons';
import { Badge, Button, IconButton, Spinner } from '../components/ui/index';
import { useI18n } from '../i18n';
import { isRoomy, useVideoDuration, WORDS_WIDTH, type ScreenRect } from './media';
import { SizeSlider } from './SizeSlider';

const ICON = { size: 18, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;
/** Room for the buttons that stand beside a small picture. */
const BESIDE_WIDTH = 340;
const BESIDE_HEIGHT = 48;
/** «Reset» joins the row once something is changed, and its word needs room too. */
const RESET_WIDTH = 120;

const clock = (seconds: number) => {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

export interface MediaActions {
  /** Opens the picker of a file to put in its place. */
  pick: (media: LandingMedia) => void;
  download: (media: LandingMedia) => void;
  reset: (media: LandingMedia) => void;
  live: (media: LandingMedia, scale: number) => void;
  scale: (media: LandingMedia, scale: number, run: string) => void;
  settle: () => void;
}

/** Soty's buttons over one picture of the landing (097). */
export function MediaTools({
  media,
  change,
  rect,
  held,
  stage,
  hidden,
  selected,
  quiet,
  sizable,
  busy,
  drawnWords,
  over,
  videoUrl,
  actions,
  onSizing
}: {
  media: LandingMedia;
  change: LandingMediaChange | undefined;
  rect: ScreenRect;
  /** Where the buttons wait while the size changes: the picture runs from under the pointer. */
  held: ScreenRect | null;
  stage: { width: number; height: number };
  /** The page moves under the buttons. */
  hidden: boolean;
  selected: boolean;
  /** The stage is small: the buttons wait until the picture is chosen. */
  quiet: boolean;
  /** Its original size is known, so it can be changed. */
  sizable: boolean;
  busy: boolean;
  /** Text is drawn on the picture itself: no translation reaches it. */
  drawnWords: boolean;
  /** A file is held over it. */
  over: boolean;
  videoUrl: string | null;
  actions: MediaActions;
  onSizing: (sizing: boolean) => void;
}) {
  const { t } = useI18n();
  const duration = useVideoDuration(videoUrl);
  /** A slider in use must not go from under the keys when its picture gets small. */
  const [focused, setFocused] = useState(false);
  const place = held ?? rect;
  const roomy = isRoomy(place);
  const video = media.kind === 'video' || (media.kind === 'embed' && Boolean(change?.file));

  const frame = (over || drawnWords) && (
    <span
      className="landing-editor-media"
      data-over={over || undefined}
      data-words={drawnWords || undefined}
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
    />
  );
  if (hidden && !held && !focused) return over ? frame : null;

  if (media.sprite)
    return roomy ? (
      <span
        className="landing-editor-tools"
        data-place="top"
        style={{ left: place.left, top: place.top, width: place.width, height: place.height }}
      >
        <Badge size="sm">{t('landingEditorSprite')}</Badge>
      </span>
    ) : null;

  // A press on a player does not choose it, so its buttons cannot wait for that.
  const player = media.kind === 'embed' && !change?.file;
  if ((!roomy || quiet) && !selected && !held && !busy && !focused && !player) return frame || null;

  // Text usually stands on a background: its buttons take as little of it as they can.
  const words =
    roomy && place.width >= WORDS_WIDTH + (change ? RESET_WIDTH : 0) && media.kind !== 'background';
  const beside = {
    left: Math.max(
      0,
      Math.min(place.left + place.width / 2 - BESIDE_WIDTH / 2, stage.width - BESIDE_WIDTH)
    ),
    top:
      place.top + place.height + BESIDE_HEIGHT <= stage.height
        ? place.top + place.height
        : Math.max(0, place.top - BESIDE_HEIGHT),
    width: Math.min(BESIDE_WIDTH, stage.width),
    height: BESIDE_HEIGHT
  };
  const button = (label: string, icon: React.ReactNode, run: () => void) =>
    words ? (
      <Button
        size="sm"
        variant="ghost"
        color="neutral"
        leading={icon}
        disabled={busy}
        onClick={run}
      >
        {label}
      </Button>
    ) : (
      <IconButton
        size="sm"
        variant="ghost"
        color="neutral"
        label={label}
        disabled={busy}
        onClick={run}
      >
        {icon}
      </IconButton>
    );

  return (
    <>
      {frame}
      <div
        className="landing-editor-tools"
        role="group"
        aria-label={t(
          media.kind === 'embed'
            ? 'landingEditorPlayer'
            : media.kind === 'video'
              ? 'landingEditorVideo'
              : 'landingEditorPicture'
        )}
        data-place={
          !roomy
            ? 'beside'
            : media.kind === 'background'
              ? 'corner'
              : media.kind === 'image'
                ? 'bottom'
                : 'top'
        }
        data-tight={(roomy && place.width < BESIDE_WIDTH) || undefined}
        onFocus={() => setFocused(true)}
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
        }}
        style={
          roomy
            ? { left: place.left, top: place.top, width: place.width, height: place.height }
            : beside
        }
      >
        {media.kind !== 'image' && media.kind !== 'background' && (
          <Badge size="sm" leading={<Play size={14} fill="currentColor" aria-hidden="true" />}>
            {t(
              media.kind === 'embed' && !change?.file ? 'landingEditorPlayer' : 'landingEditorVideo'
            )}
            {duration !== null && ` · ${clock(duration)}`}
          </Badge>
        )}
        {drawnWords && (
          <Badge size="sm" color="warning" variant="solid">
            {t('landingEditorDrawnWords')}
          </Badge>
        )}
        <div className="landing-editor-plate">
          {(media.file || change?.file) &&
            button(t('landingEditorDownload'), <Download {...ICON} />, () =>
              actions.download(media)
            )}
          {button(
            t('landingEditorReplace'),
            busy ? <Spinner size="sm" /> : <RefreshCw {...ICON} />,
            () => actions.pick(media)
          )}
          {(media.kind === 'image' || video) && (
            <SizeSlider
              scale={change?.scale ?? 100}
              disabled={!sizable || busy}
              onLive={scale => actions.live(media, scale)}
              onCommit={(scale, run) => actions.scale(media, scale, run)}
              onSettle={actions.settle}
              onDragging={onSizing}
            />
          )}
          {change &&
            button(t('landingEditorReset'), <Undo2 {...ICON} />, () => actions.reset(media))}
        </div>
      </div>
    </>
  );
}
