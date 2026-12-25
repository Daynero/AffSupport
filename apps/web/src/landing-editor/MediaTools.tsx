import { useState } from 'react';
import { Download, Play, RefreshCw, RotateCcw, SlidersHorizontal, Undo2 } from 'lucide-react';
import type { LandingMedia, LandingMediaChange } from '@video-compressor/shared';
import { ICON_STROKE } from '../components/icons';
import { Badge, Button, IconButton, Spinner } from '../components/ui/index';
import { useI18n } from '../i18n';
import { bearsSign, isRoomy, useVideoDuration, WORDS_WIDTH, type ScreenRect } from './media';
import { SizeSlider, type SeenSize } from './SizeSlider';

const ICON = { size: 18, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;
/** Room for the buttons that stand beside a small picture. */
const BESIDE_WIDTH = 340;
/** As high as a row a finger can press. */
export const OUTSIDE_HEIGHT = 56;
/** «Reset» joins the row once something is changed, and its word needs room too. */
const RESET_WIDTH = 120;
/** The sign of a small picture, with the air around it. */
const SIGN_WIDTH = 60;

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
  /** Back to the size it comes with; the file stays. */
  resetSize: (media: LandingMedia) => void;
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
  outside,
  limit,
  seen,
  busy,
  drawnWords,
  over,
  videoUrl,
  actions,
  onChoose,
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
  /** The stage is a phone's: over a picture this small the buttons would cover it. */
  outside: boolean;
  /** How far this picture can grow on this screen, per cent; not known before it is measured. */
  limit: number | undefined;
  /** Its width now and the original one, when a size is set. */
  seen: SeenSize | null;
  busy: boolean;
  /** Text is drawn on the picture itself: no translation reaches it. */
  drawnWords: boolean;
  /** A file is held over it. */
  over: boolean;
  videoUrl: string | null;
  actions: MediaActions;
  /** Brings the buttons of a small picture. */
  onChoose: () => void;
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
  if (!roomy && !selected && !held && !busy && !focused && !player)
    return (
      <>
        {frame}
        {(change || bearsSign(rect)) && (
          <div
            className="landing-editor-tools"
            data-place="corner"
            style={
              // Beside a picture it would cover, on it otherwise.
              rect.width < 2 * SIGN_WIDTH
                ? {
                    left: Math.min(rect.left + rect.width, stage.width - SIGN_WIDTH),
                    top: rect.top,
                    width: SIGN_WIDTH
                  }
                : { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
            }
          >
            <div className="landing-editor-plate">
              <IconButton
                size="sm"
                variant="ghost"
                color="neutral"
                label={t('landingEditorTune')}
                onClick={onChoose}
              >
                <SlidersHorizontal {...ICON} />
              </IconButton>
            </div>
          </div>
        )}
      </>
    );

  // Text usually stands on a background: its buttons take as little of it as they can.
  const words =
    !outside &&
    roomy &&
    place.width >= WORDS_WIDTH + (change?.file ? RESET_WIDTH : 0) &&
    media.kind !== 'background';
  const under = !roomy || (outside && media.kind === 'image');
  const beside = {
    left: Math.max(
      0,
      Math.min(place.left + place.width / 2 - BESIDE_WIDTH / 2, stage.width - BESIDE_WIDTH)
    ),
    top:
      place.top + place.height + OUTSIDE_HEIGHT <= stage.height
        ? place.top + place.height
        : roomy
          ? stage.height - OUTSIDE_HEIGHT
          : Math.max(0, place.top - OUTSIDE_HEIGHT),
    width: Math.min(BESIDE_WIDTH, stage.width),
    height: OUTSIDE_HEIGHT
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
          under
            ? 'beside'
            : media.kind === 'background'
              ? 'corner'
              : media.kind === 'image'
                ? 'bottom'
                : 'top'
        }
        data-tight={(!under && place.width < BESIDE_WIDTH) || undefined}
        onFocus={() => setFocused(true)}
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
        }}
        style={
          under
            ? beside
            : { left: place.left, top: place.top, width: place.width, height: place.height }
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
              scale={change?.scale ?? null}
              limit={limit}
              seen={seen}
              disabled={busy}
              onLive={scale => actions.live(media, scale)}
              onCommit={(scale, run) => actions.scale(media, scale, run)}
              onSettle={actions.settle}
              onDragging={onSizing}
            />
          )}
          {change?.scale !== undefined && (
            <IconButton
              size="sm"
              variant="ghost"
              color="neutral"
              label={t('landingEditorResetSize')}
              disabled={busy}
              onClick={() => actions.resetSize(media)}
            >
              <RotateCcw {...ICON} />
            </IconButton>
          )}
          {change?.file &&
            button(t('landingEditorReset'), <Undo2 {...ICON} />, () => actions.reset(media))}
        </div>
      </div>
    </>
  );
}
