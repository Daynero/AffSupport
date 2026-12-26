import { useEffect, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Download,
  Move,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Undo2,
  Upload
} from 'lucide-react';
import {
  LANDING_ALIGNS,
  LANDING_SCALE_MAX,
  type LandingAlign,
  type LandingFreeOn,
  type LandingMedia,
  type LandingMediaChange,
  type LandingPlace,
  type LandingStepKey
} from '@video-compressor/shared';
import { ICON_STROKE } from '../components/icons';
import {
  Badge,
  Button,
  DropdownMenu,
  IconButton,
  Spinner,
  type MenuEntry
} from '../components/ui/index';
import { useI18n } from '../i18n';
import { Corner, type Anchor } from './Corner';
import { Grip, type GripActions } from './Grip';
import {
  bearsSign,
  isCramped,
  isRoomy,
  useVideoDuration,
  WORDS_WIDTH,
  type ScreenRect
} from './media';
import { SizeSlider, type SeenSize } from './SizeSlider';

const ICON = { size: 18, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;
/** Room for the buttons that stand beside a small picture. */
const BESIDE_WIDTH = 460;
/** As high as a row a finger can press. */
export const OUTSIDE_HEIGHT = 56;
/** «Reset» joins the row once something is changed, and its word needs room too. */
const RESET_WIDTH = 120;
/** The sign of a small picture, with the air around it. */
const SIGN_WIDTH = 60;

const ALIGNS = {
  left: { label: 'landingEditorAlignLeft', Icon: AlignLeft },
  center: { label: 'landingEditorAlignCenter', Icon: AlignCenter },
  right: { label: 'landingEditorAlignRight', Icon: AlignRight },
  full: { label: 'landingEditorAlignFull', Icon: AlignJustify }
} as const;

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
  drag: (media: LandingMedia, ...to: Parameters<GripActions['onDrag']>) => void;
  step: (media: LandingMedia, key: LandingStepKey) => void;
  /** null: as the page itself puts it. */
  align: (media: LandingMedia, align: LandingAlign | null) => void;
  /** Over the page, out of the flow. */
  free: (media: LandingMedia) => void;
  /** Back to the place it came in. */
  home: (media: LandingMedia) => void;
  remove: (media: LandingMedia) => void;
}

/** Soty's buttons over one picture of the landing (097). */
export function MediaTools({
  media,
  kind,
  change,
  place: put,
  on,
  movable,
  added,
  carried,
  corner,
  anchor,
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
  onMenu,
  onSizing
}: {
  media: LandingMedia;
  /** What stands there now. */
  kind: LandingMedia['kind'];
  change: LandingMediaChange | undefined;
  place: LandingPlace | undefined;
  /** Which free place this screen goes by; null: there is none on it. */
  on: LandingFreeOn | null;
  /** There is somewhere to carry it. */
  movable: boolean;
  /** The landing did not have it. */
  added: boolean;
  /** The arrows carry it. */
  carried: boolean;
  /** Its lower corner is in sight. */
  corner: boolean;
  anchor: Anchor;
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
  /** Its menu is open: the page must not go from under it. */
  onMenu: (open: boolean) => void;
  onSizing: (sizing: boolean) => void;
}) {
  const { t } = useI18n();
  const duration = useVideoDuration(videoUrl);
  /** A slider in use must not go from under the keys when its picture gets small. */
  const [focused, setFocused] = useState(false);
  const place = held ?? rect;
  const roomy = isRoomy(place);
  const video = kind === 'video';
  const [aligning, setAligning] = useState(false);
  const alignAnchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!aligning) return;
    onMenu(true);
    return () => onMenu(false);
  }, [aligning, onMenu]);

  const frame = (over || drawnWords) && (
    <span
      className="landing-editor-media"
      data-over={over || undefined}
      data-words={drawnWords || undefined}
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
    />
  );
  if (hidden && !held && !focused && !aligning) return over ? frame : null;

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
  const player = kind === 'embed';
  if (!roomy && !selected && !held && !busy && !focused && !aligning && !player)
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
  const under = !roomy || (kind === 'image' && (outside || isCramped(place, stage)));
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

  /** Where it came it stands as the page puts it; anywhere else in the middle, till told. */
  const free = Boolean(on && put?.[on]);
  const align = free ? null : (put?.align ?? (put?.to || added ? 'center' : null));
  /** In the middle of a text there are no sides to go to. */
  const sides = !media.inline || put?.to ? LANDING_ALIGNS : [];
  const aligns = (): MenuEntry[] => [
    ...sides.map(side => ({
      id: side,
      label: t(ALIGNS[side].label),
      checked: align === side,
      onSelect: () => actions.align(media, side)
    })),
    ...(on
      ? [
          {
            id: 'free',
            label: t('landingEditorFree'),
            checked: free,
            onSelect: () => free || actions.free(media)
          }
        ]
      : []),
    ...(put?.align || put?.free || put?.phone || (put?.to && !added)
      ? ([
          'separator',
          { id: 'home', label: t('landingEditorHome'), onSelect: () => actions.home(media) }
        ] satisfies MenuEntry[])
      : [])
  ];
  const AlignIcon = free ? Move : ALIGNS[align ?? 'center'].Icon;
  const carries = media.kind !== 'background' && !media.fixed;
  const resizes = kind === 'image' || video;

  return (
    <>
      {frame}
      <div
        className="landing-editor-tools"
        role="group"
        data-media={media.id}
        aria-label={t(
          kind === 'embed'
            ? 'landingEditorPlayer'
            : kind === 'video'
              ? 'landingEditorVideo'
              : 'landingEditorPicture'
        )}
        data-place={
          under ? 'beside' : kind === 'background' ? 'corner' : kind === 'image' ? 'bottom' : 'top'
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
        {kind !== 'image' && kind !== 'background' && (
          <Badge size="sm" leading={<Play size={14} fill="currentColor" aria-hidden="true" />}>
            {t(kind === 'embed' ? 'landingEditorPlayer' : 'landingEditorVideo')}
            {duration !== null && ` · ${clock(duration)}`}
          </Badge>
        )}
        {drawnWords && (
          <Badge size="sm" color="warning" variant="solid">
            {t('landingEditorDrawnWords')}
          </Badge>
        )}
        <div className="landing-editor-plate">
          {carries && movable && (
            <Grip
              carried={carried}
              disabled={busy}
              onDrag={(phase, x, y) => actions.drag(media, phase, x, y)}
              onStep={key => actions.step(media, key)}
            />
          )}
          {(media.file || change?.file) &&
            button(t('landingEditorDownload'), <Download {...ICON} />, () =>
              actions.download(media)
            )}
          {button(
            t(added && !change?.file ? 'landingEditorChoose' : 'landingEditorReplace'),
            busy ? (
              <Spinner size="sm" />
            ) : added && !change?.file ? (
              <Upload {...ICON} />
            ) : (
              <RefreshCw {...ICON} />
            ),
            () => actions.pick(media)
          )}
          {resizes && (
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
          {carries && (sides.length > 0 || on || put?.phone || put?.free) && (
            <span ref={alignAnchor}>
              <IconButton
                size="sm"
                variant="ghost"
                color="neutral"
                label={t('landingEditorAlign')}
                aria-haspopup="menu"
                aria-expanded={aligning}
                disabled={busy}
                onClick={() => setAligning(before => !before)}
              >
                <AlignIcon {...ICON} />
              </IconButton>
              <DropdownMenu
                open={aligning}
                onClose={() => setAligning(false)}
                anchor={alignAnchor}
                label={t('landingEditorAlign')}
                items={aligning ? aligns() : []}
              />
            </span>
          )}
          {carries && (
            <IconButton
              size="sm"
              variant="ghost"
              color="neutral"
              label={t('landingEditorRemove')}
              onClick={() => actions.remove(media)}
            >
              <Trash2 {...ICON} />
            </IconButton>
          )}
        </div>
      </div>
      {/* Under the hand it may well leave the stage: the picture grows on. */}
      {resizes && (corner || held) && !busy && (
        <Corner
          rect={rect}
          anchor={anchor}
          scale={seen ? Math.round((seen.width / seen.of) * 100) : (change?.scale ?? 100)}
          limit={limit ?? LANDING_SCALE_MAX}
          onLive={scale => actions.live(media, scale)}
          onCommit={(scale, run) => actions.scale(media, scale, run)}
          onSettle={actions.settle}
          onDragging={onSizing}
        />
      )}
    </>
  );
}
