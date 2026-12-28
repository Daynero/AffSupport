import { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  boxAt,
  sizeReaches,
  hasSize,
  freeOn,
  freePlace,
  isLaid,
  isPlaced,
  LANDING_ADDED_BOXES,
  linkHref,
  linkTarget,
  scaleLimit,
  type LandingBox,
  type LandingEditState,
  type LandingFree,
  type LandingFreeOn,
  type LandingLink,
  type LandingMedia,
  type LandingScroll,
  type LandingSite,
  type LandingTarget
} from '@video-compressor/shared';
import { Alert, Button, FileTrigger, type FileTriggerHandle } from '../components/ui/index';
import { useI18n } from '../i18n';
import { leaveCopy } from '../lib/auto-crossfade';
import type { Anchor } from './Corner';
import { sourceUrl, mediaUrl, type FrameContent, type FrameMode, type SizeTrial } from './frame';
import {
  acceptedTypes,
  fits,
  isCramped,
  isRoomy,
  isSameKind,
  kindNow,
  mediaAt,
  screenRects,
  type ScreenRect
} from './media';
import { MediaTools, OUTSIDE_HEIGHT, type MediaActions } from './MediaTools';
import { hasOldWords } from './pictures';
import { LinkTools, useLinger, type ShownLink } from './LinkTools';
import { usePreview, type StageControl } from './usePreview';

export type Device = 'desktop' | 'tablet' | 'phone';
export const DEVICE_WIDTH: Record<Device, number> = { phone: 390, tablet: 834, desktop: 1440 };

/** `dragover` keeps coming while a file is held over the page; this long without it, it is gone. */
const HELD_MS = 500;
/** The page takes this long to settle in another width; its buttons come back after that. */
const TURN_MS = 320;
/** The page answers a hand on the handle by then, or it has nothing to carry. */
const ANSWER_MS = 1000;

/** What is taken off the screen goes out where it stood. */
export const fadeAway = (node: HTMLElement | null) => () => leaveCopy(node, 'is-leaving');

const SPOT_WORDS = {
  before: 'landingEditorSpotBefore',
  after: 'landingEditorSpotAfter',
  left: 'landingEditorSpotLeft',
  right: 'landingEditorSpotRight'
} as const;

/** The size of a node, followed as it changes. */
function useSize(node: React.RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = node.current;
    if (!element) return;
    const read = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [node]);
  return size;
}

const carriesFiles = (data: DataTransfer | null) => Boolean(data?.types.includes('Files'));

/**
 * The landing in its frame, and Soty's layer over it (097). The frame takes every event of the
 * mouse, a dragged file too, so while one may be coming a sheet of glass lies over it.
 */
export function Preview({
  active,
  behind,
  coming,
  leaving,
  opened,
  resume,
  selected,
  content: latest,
  site,
  media,
  page,
  device,
  mode,
  busyMedia,
  covered,
  target,
  control,
  onTarget,
  onEdit,
  onEditing,
  onReady,
  onShown,
  onReopen,
  onSelect,
  onHands,
  onScroll,
  onMove,
  onFree,
  onRenew,
  onReplace,
  onDropRefused,
  onOpenLink,
  onAddress,
  onBox,
  actions
}: {
  /** The page on the stage; another one waits unseen, scrolled as it was left. */
  active: boolean;
  /** Left just now, and seen until the next page has something to show. */
  behind: boolean;
  /** Opens unseen under the same page, to take its place once it looks the same. */
  coming: boolean;
  /** Its place was taken by a new one that is still coming in over it. */
  leaving: boolean;
  /** The landing as it was laid out when this frame was opened. */
  opened: LandingEditState;
  /** How far the page it comes in place of is scrolled; null: not now, a hand is on that one. */
  resume: (() => LandingScroll) | null;
  /** The picture that has its buttons whatever its size. */
  selected: string | null;
  site: LandingSite;
  content: FrameContent;
  /** Pictures and videos of this page. */
  media: readonly LandingMedia[];
  page: string;
  device: Device;
  mode: FrameMode;
  /** Pictures whose new file is on its way. */
  busyMedia: ReadonlySet<string>;
  /** A window lies over the stage. */
  covered: boolean;
  /** A picture to bring into view. */
  target: string | null;
  control: React.Ref<StageControl>;
  /** It is in view. */
  onTarget: () => void;
  onEdit: (blockId: string, text: string, language: string, group: string) => void;
  onEditing: (editing: boolean) => void;
  onReady: () => void;
  /** It is on the stage and painted. */
  onShown: () => void;
  /** The page has not opened, and is asked for again. */
  onReopen: () => void;
  onSelect: (mediaId: string | null) => void;
  /** A picture is carried, or its size is changed: the frame must not go from under the hand. */
  onHands: (busy: boolean) => void;
  onScroll: (to: LandingScroll) => void;
  onMove: (mediaId: string, to: LandingTarget) => void;
  onFree: (mediaId: string, free: LandingFree, on: LandingFreeOn) => void;
  /** Soty here is too old for this: it asks for a newer one. null: it is not. */
  onRenew: (() => void) | null;
  onReplace: (media: LandingMedia, file: File) => void;
  /** Not a picture and not a video, or a video for a background. */
  onDropRefused: () => void;
  onOpenLink: (link: LandingLink) => void;
  /** null puts back the address the link came with. */
  onAddress: (link: LandingLink, href: string | null) => void;
  /** The original box of a picture the unseen frame has not measured, as it stands here. */
  onBox: (mediaId: string, box: LandingBox) => void;
  actions: Omit<MediaActions, 'live' | 'pick' | 'drag' | 'step' | 'free'>;
}) {
  const { t } = useI18n();
  // A page out of sight takes in what changed when it comes back.
  const seen = useRef(latest);
  if (active || coming) seen.current = latest;
  const content = seen.current;
  const stage = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const size = useSize(stage);
  const [away, setAway] = useState(false);
  const [held, setHeld] = useState(false);
  const [over, setOver] = useState<string | null>(null);
  /** Under a hand the buttons stay where they were taken, wherever the picture goes. */
  const [pinned, setPinned] = useState<{
    id: string;
    rect: ScreenRect;
    carried: boolean;
  } | null>(null);
  /** The arrows carry it: the buttons stay in sight, since the focus is on them. */
  const [byKeys, setByKeys] = useState(false);
  const letting = useRef(0);
  const pin = (id: string, rect: ScreenRect) => {
    window.clearTimeout(letting.current);
    setPinned(before => (before?.id === id ? before : { id, rect, carried: true }));
  };
  /** Not before the picture has come to its place: till then nobody knows where that is. */
  const unpin = () => {
    window.clearTimeout(letting.current);
    letting.current = window.setTimeout(() => {
      setPinned(null);
      setByKeys(false);
    }, TURN_MS);
  };
  useEffect(() => () => window.clearTimeout(letting.current), []);
  const picker = useRef<FileTriggerHandle>(null);
  const chosenFor = useRef<LandingMedia | null>(null);
  // The picker outlives the buttons: they come and go with the page while it is open.
  const [picking, setPicking] = useState<LandingMedia | null>(null);
  useEffect(() => {
    if (!picking) return;
    chosenFor.current = picking;
    picker.current?.open();
    // Not every browser tells that the picker was closed; a press here can only come after it.
    // The file may come later still, so what it is for is kept.
    const closed = () => setPicking(null);
    window.addEventListener('pointerdown', closed, true);
    return () => window.removeEventListener('pointerdown', closed, true);
  }, [picking]);
  /** A menu of a picture is open. */
  const [menu, setMenu] = useState(false);

  const [linkHeld, setLinkHeld] = useState(false);

  const links = useMemo(
    () => new Map(site.links.filter(link => link.page === page).map(link => [link.id, link])),
    [site.links, page]
  );
  /** For those who hear the page: where the picture is going. */
  const [saying, setTold] = useState('');
  const [trial, setTrial] = useState<SizeTrial | null>(null);
  const preview = usePreview({
    content,
    trial,
    page,
    mode,
    opened,
    resume,
    onEdit,
    onEditing,
    onSelect,
    onMove: (id, to) => {
      onSelect(id);
      setTold(t('landingEditorMoved'));
      onMove(id, to);
    },
    onFree: (id, { x, y }) => {
      const kind = freeOn(DEVICE_WIDTH[device]);
      if (!kind) return;
      onSelect(id);
      setTold(t('landingEditorMoved'));
      // Kept in the widths of the original: a new size does not move it.
      onFree(id, { x: (x * (content.state.media[id]?.scale ?? 100)) / 100, y }, kind);
    },
    onScroll: to => active && onScroll(to),
    onGo: id => {
      const link = active ? links.get(id) : undefined;
      if (link) onOpenLink(link);
    },
    returnFocus: () => stage.current?.focus({ preventScroll: true })
  });
  const { ready, send, editing, finish, middle, carry } = preview;
  useImperativeHandle(
    control,
    () => ({
      editing,
      finish,
      middle,
      focus: () => stage.current?.focus({ preventScroll: true })
    }),
    [editing, finish, middle]
  );
  /** Opened under another one, it is shown only when it looks the same, its buttons too. */
  const [arrived, setArrived] = useState(!coming);
  useEffect(() => {
    if (preview.resumed && preview.drawn && !(selected && preview.moving.has(selected)))
      setArrived(true);
  }, [preview.resumed, preview.drawn, preview.moving, selected]);
  const shown = (preview.drawn && arrived) || preview.stuck;
  const told = useRef({ onReady, onShown, onTarget, onHands });
  told.current = { onReady, onShown, onTarget, onHands };
  /** From the press on, not from the first move: in between the frame could go with the button. */
  const [pressed, setPressed] = useState(false);
  const { release } = preview;
  const anyPress = pressed || preview.pressed;
  useEffect(() => {
    if (!anyPress) return;
    const end = () => {
      setPressed(false);
      release();
    };
    const look = (event: PointerEvent) => event.buttons === 0 && end();
    window.addEventListener('pointerup', end, true);
    window.addEventListener('pointercancel', end, true);
    window.addEventListener('pointermove', look, true);
    return () => {
      window.removeEventListener('pointerup', end, true);
      window.removeEventListener('pointercancel', end, true);
      window.removeEventListener('pointermove', look, true);
    };
  }, [anyPress, release]);
  const hands =
    anyPress || carry !== null || pinned !== null || picking !== null || menu || linkHeld;
  useEffect(() => {
    if (active) told.current.onHands(hands);
  }, [active, hands]);
  const astray = Boolean(pinned?.carried) && carry === null;
  useEffect(() => {
    if (!astray) return;
    // The page loaded anew, or never took it: nothing else would let the buttons go.
    const timer = window.setTimeout(() => {
      setPinned(null);
      setByKeys(false);
    }, ANSWER_MS);
    return () => window.clearTimeout(timer);
  }, [astray]);
  useEffect(() => {
    if (!carry?.to) return;
    const near = carry.near || t('landingEditorPicture');
    setTold(t(SPOT_WORDS[carry.to.side], { near }));
  }, [carry, t]);
  useEffect(() => {
    if (ready && active) told.current.onReady();
  }, [ready, active]);
  useEffect(() => {
    if (shown && (active || coming)) told.current.onShown();
  }, [shown, active, coming]);
  useEffect(() => {
    if (!ready || !active || !target) return;
    send({ type: 'scrollTo', id: target });
    onSelect(target);
    told.current.onTarget();
    // The choice is told once, with the way to it.
  }, [ready, active, target, send]);

  const [settled, setSettled] = useState(device);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(device), TURN_MS);
    return () => window.clearTimeout(timer);
  }, [device]);

  const natural = DEVICE_WIDTH[device];
  const scale = size.width ? Math.min(1, size.width / natural) : 1;
  const width = natural * scale;
  const { height } = size;
  const box = useMemo(() => ({ width, height }), [width, height]);
  const rects = useMemo(() => screenRects(preview.rects, scale, box), [preview.rects, scale, box]);

  const put = (item: LandingMedia, file: File | undefined) => {
    if (!file || busyMedia.has(item.id)) return;
    if (!fits(item, file)) return onDropRefused();
    if (onRenew && !isSameKind(item, file)) return onRenew();
    // The new file may be too small to keep its buttons by itself.
    onSelect(item.id);
    onReplace(item, file);
  };
  const linkRect = useLinger(active ? preview.link : null, linkHeld);
  const link = linkRect && links.get(linkRect.id);
  const shownLink = (one: LandingLink): ShownLink => {
    const { to, broken } = linkTarget(content.state, site.pages, one);
    const title = to === null ? undefined : site.pages.find(({ path }) => path === to)?.title;
    return { link: one, href: linkHref(content.state, one), title: title ?? to, broken };
  };

  const drag = useRef({ rects, media, busyMedia, put });
  drag.current = { rects, media, busyMedia, put };
  useEffect(() => {
    if (!active) return;
    let timer = 0;
    const end = () => {
      window.clearTimeout(timer);
      setHeld(false);
      setOver(null);
    };
    const under = (event: DragEvent) => {
      const at = layer.current?.getBoundingClientRect();
      if (!at) return null;
      const { rects: places, media: items, busyMedia: busy } = drag.current;
      const found = mediaAt(places, items, event.clientX - at.left, event.clientY - at.top);
      return found && !busy.has(found.id) ? found : null;
    };
    // Under another tab of the space the files dragged over the window are that tab's.
    const unseen = () => Boolean(layer.current?.closest('[hidden]'));
    const dragOver = (event: DragEvent) => {
      if (unseen() || !carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      setHeld(true);
      const found = under(event);
      setOver(found?.id ?? null);
      if (event.dataTransfer) event.dataTransfer.dropEffect = found ? 'copy' : 'none';
      window.clearTimeout(timer);
      timer = window.setTimeout(end, HELD_MS);
    };
    const drop = (event: DragEvent) => {
      if (unseen() || !carriesFiles(event.dataTransfer)) return;
      // Dropped past a picture it must not open in place of the editor.
      event.preventDefault();
      const found = under(event);
      const file = event.dataTransfer?.files[0];
      end();
      if (found) drag.current.put(found, file);
    };
    const look = () => setAway(!document.hasFocus());
    window.addEventListener('dragenter', dragOver);
    window.addEventListener('dragover', dragOver);
    window.addEventListener('drop', drop);
    window.addEventListener('blur', look);
    window.addEventListener('focus', look);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('dragenter', dragOver);
      window.removeEventListener('dragover', dragOver);
      window.removeEventListener('drop', drop);
      window.removeEventListener('blur', look);
      window.removeEventListener('focus', look);
    };
  }, [active]);

  const { state, files, previewUrl, boxes } = content;
  const on = freeOn(natural);
  /** Over the page on this screen. */
  const floats = (id: string) => Boolean(on && state.places[id]?.[on]);
  /** Read before the slider first moves the picture: after that it is not the original. */
  const own = useRef<{ id: string; box: LandingBox } | null>(null);
  const readOwn = (id: string) => {
    const kept = own.current;
    // Moved or aligned, it does not stand as it came.
    if (isLaid(state, id)) return;
    if ((kept?.id === id && kept.box.v === natural) || boxAt(boxes[id] ?? [], natural)) return;
    // Changed already, and here too: what is seen is not the original.
    if (state.media[id]?.scale !== undefined && sizeReaches(boxes[id] ?? [], natural)) return;
    const rect = preview.rects.find(one => one.id === id && one.visible && hasSize(one));
    if (rect)
      own.current = { id, box: { v: natural, w: rect.w, h: rect.h, x: rect.x + rect.w / 2 } };
  };
  /** What the slider must know of this screen: how far it goes, and what the picture really is. */
  const sizeOf = (id: string) => {
    const placed = isPlaced(state, id) || floats(id);
    // As wide as its place: there is nothing to grow into.
    if (state.places[id]?.align === 'full' && !floats(id)) return { limit: 100, seen: null };
    const original =
      boxAt((state.added[id] ? LANDING_ADDED_BOXES : boxes[id]) ?? [], natural) ??
      (own.current?.id === id ? own.current.box : undefined);
    if (!original) return { limit: undefined, seen: null };
    const now = preview.rects.find(one => one.id === id && one.visible && hasSize(one));
    // Another file by itself is as wide as it is, and a hundred means the original.
    const sized = placed || trial?.id === id || state.media[id] !== undefined;
    return {
      // How far it could grow is told of the place it was taken from.
      limit: placed ? undefined : scaleLimit(original),
      seen: now && sized ? { width: now.own ?? now.w, of: original.w } : null
    };
  };
  /** What stays in place while the corner is pulled. */
  const anchorOf = (id: string): Anchor => {
    if (floats(id)) return 'left';
    const align = state.places[id]?.align;
    if (align) return align === 'full' ? 'left' : align;
    if (isPlaced(state, id)) return 'center';
    const kept = boxAt(boxes[id] ?? [], natural)?.a;
    return kept === 1 ? 'center' : kept === 2 ? 'right' : 'left';
  };
  /** The corner itself is in sight, not the edge of the stage. */
  const hasCorner = (id: string) =>
    preview.rects.some(
      one =>
        one.id === id &&
        one.visible &&
        (one.x + one.w) * scale <= width + 1 &&
        one.x >= -1 &&
        (one.y + one.h) * scale <= height
    );
  const dragTo: MediaActions['drag'] = (item, phase, x, y) => {
    if (onRenew) return phase === 'move' ? undefined : onRenew();
    const at = layer.current?.getBoundingClientRect();
    if (!at) return;
    const rect = rects.get(item.id);
    if (phase !== 'move') unpin();
    else if (rect) {
      onSelect(item.id);
      pin(item.id, rect);
    }
    preview.drag(item.id, phase, (x - at.left) / scale, (y - at.top) / scale);
  };
  const stepTo: MediaActions['step'] = (item, key) => {
    if (onRenew) return onRenew();
    const rect = rects.get(item.id);
    if (key === 'drop' || key === 'cancel') {
      // The page went after the line, and the picture stands where it stood.
      if (key === 'cancel') send({ type: 'scrollTo', id: item.id });
      setTold('');
      unpin();
    } else if (rect) {
      onSelect(item.id);
      setByKeys(true);
      pin(item.id, rect);
    }
    preview.step(item.id, key);
  };
  /** A page may have no place at all. With an older Soty the handle asks for the new one. */
  const movable = (id: string) => Boolean(onRenew) || content.layout.media.includes(id);
  const phone = device === 'phone';
  const floatNow = (item: LandingMedia) => {
    if (onRenew) return onRenew();
    if (!on) return;
    readOwn(item.id);
    const known = own.current?.id === item.id ? own.current.box : null;
    own.current = null;
    if (known) onBox(item.id, known);
    onSelect(item.id);
    preview.float(item.id, {
      ...content,
      state: freePlace(state, item.id, { x: 0, y: 0 }, on),
      boxes: known ? { ...boxes, [item.id]: [...(boxes[item.id] ?? []), known] } : boxes
    });
  };
  /** The buttons of a picture inside the link stand under it, where those of the link would be. */
  const linkRoom = (at: ScreenRect): ScreenRect => {
    const taken =
      mode.outline &&
      media.some(item => {
        const rect = item.kind === 'image' ? rects.get(item.id) : undefined;
        const outside =
          rect && (isRoomy(rect) ? phone || isCramped(rect, box) : selected === item.id);
        return (
          outside &&
          rect.left + rect.width > at.left &&
          rect.left < at.left + at.width &&
          Math.abs(rect.top + rect.height - at.top - at.height) < OUTSIDE_HEIGHT
        );
      });
    return taken ? { ...at, height: at.height + OUTSIDE_HEIGHT } : at;
  };
  const videoUrl = (item: LandingMedia) => {
    const file = state.media[item.id]?.file;
    if (file) return files[file]?.kind === 'video' ? mediaUrl(previewUrl, file) : null;
    return item.kind === 'video' && item.file ? sourceUrl(previewUrl, item.file) : null;
  };

  return (
    <div
      className="landing-editor-stage"
      ref={stage}
      tabIndex={-1}
      data-away={(!active && !behind) || undefined}
      data-opening={((active || behind) && !shown) || undefined}
      aria-hidden={!active || undefined}
      inert={!active}
    >
      <div className="landing-editor-frame" data-device={device} style={{ width }}>
        <iframe
          ref={preview.frame}
          aria-label={t('landingEditorFrame')}
          sandbox="allow-scripts"
          allow=""
          referrerPolicy="no-referrer"
          src={preview.src}
          onLoad={preview.loaded}
          style={{
            width: natural,
            height: height ? height / scale : '100%',
            transform: `scale(${scale})`
          }}
        />
        {(away || held) && (
          <div
            className="landing-editor-glass"
            onPointerDown={() => setAway(false)}
            onPointerMove={() => document.hasFocus() && setAway(false)}
          />
        )}
        <div
          className="landing-editor-layer"
          ref={layer}
          data-turning={settled !== device || undefined}
          data-carrying={(carry !== null && !byKeys) || undefined}
          onPointerDownCapture={() => setPressed(true)}
        >
          {(active || leaving || (coming && shown)) && mode.outline && (
            <div className="landing-editor-layer" ref={leaving ? null : fadeAway}>
              {media.map(item => {
                const held = pinned?.id === item.id ? pinned.rect : null;
                const rect = rects.get(item.id) ?? held;
                if (!rect) return null;
                return (
                  <MediaTools
                    key={item.id}
                    media={item}
                    kind={kindNow(item, state.media[item.id], files)}
                    change={state.media[item.id]}
                    place={state.places[item.id]}
                    on={movable(item.id) ? on : null}
                    movable={movable(item.id)}
                    added={Boolean(state.added[item.id])}
                    carried={byKeys && carry?.id === item.id}
                    corner={hasCorner(item.id)}
                    anchor={anchorOf(item.id)}
                    rect={rect}
                    held={held}
                    onChoose={() => onSelect(item.id)}
                    onMenu={setMenu}
                    onSizing={on => {
                      window.clearTimeout(letting.current);
                      // However small it gets, its buttons stay.
                      if (on) onSelect(item.id);
                      setPinned(on ? { id: item.id, rect, carried: false } : null);
                      if (!on) setTrial(null);
                    }}
                    stage={box}
                    hidden={preview.moving.has(item.id)}
                    selected={selected === item.id}
                    outside={phone}
                    {...sizeOf(item.id)}
                    busy={busyMedia.has(item.id)}
                    drawnWords={hasOldWords(state, item.id, content.language)}
                    over={over === item.id}
                    videoUrl={videoUrl(item)}
                    actions={{
                      ...actions,
                      // A fresh object, so the same picture can be picked for twice in a row.
                      pick: one => setPicking({ ...one }),
                      drag: dragTo,
                      step: stepTo,
                      free: floatNow,
                      live: (one, next) => {
                        readOwn(one.id);
                        const box =
                          own.current?.id === one.id && own.current.box.v === natural
                            ? own.current.box
                            : null;
                        setTrial({ id: one.id, scale: next, box });
                      },
                      scale: (one, next, run) => {
                        readOwn(one.id);
                        const known = own.current;
                        own.current = null;
                        if (known?.id === one.id && !boxAt(boxes[one.id] ?? [], known.box.v))
                          onBox(one.id, known.box);
                        actions.scale(one, next, run);
                      }
                    }}
                  />
                );
              })}
            </div>
          )}
          {/* While an address is typed the page may move, and the field must stay. */}
          {/* A window takes the pointer without a leave, and the buttons would stay for good. */}
          {link &&
            !covered &&
            (linkHeld || (linkRect.visible && !held && !preview.moving.size)) && (
              <LinkTools
                key={link.id}
                site={site}
                shown={shownLink(link)}
                rect={linkRoom({
                  left: linkRect.x * scale,
                  top: linkRect.y * scale,
                  width: linkRect.w * scale,
                  height: linkRect.h * scale
                })}
                stage={box}
                onHeld={setLinkHeld}
                onOpen={() => onOpenLink(link)}
                onAddress={href => onAddress(link, href)}
              />
            )}
        </div>
      </div>
      {preview.stuck && (
        <Alert
          color="warning"
          live="alert"
          className="landing-editor-stuck"
          title={t('landingEditorNoPage')}
          action={
            <Button size="sm" onClick={onReopen}>
              {t('landingEditorRefresh')}
            </Button>
          }
        />
      )}
      <span className="visually-hidden" role="status">
        {active && saying}
      </span>
      <FileTrigger
        ref={picker}
        label={t('landingEditorReplace')}
        allowsMultiple={false}
        acceptedFileTypes={picking ? acceptedTypes(picking) : []}
        onSelect={([file]) => {
          if (chosenFor.current) put(chosenFor.current, file);
          setPicking(null);
        }}
        onCancel={() => setPicking(null)}
      />
    </div>
  );
}
