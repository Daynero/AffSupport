import { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  boxAt,
  sizeReaches,
  hasSize,
  linkHref,
  linkTarget,
  scaleLimit,
  type LandingBox,
  type LandingLink,
  type LandingMedia,
  type LandingSite
} from '@video-compressor/shared';
import { Alert, Button, FileTrigger, type FileTriggerHandle } from '../components/ui/index';
import { useI18n } from '../i18n';
import { leaveCopy } from '../lib/auto-crossfade';
import { sourceUrl, mediaUrl, type FrameContent, type FrameMode, type SizeTrial } from './frame';
import { acceptedTypes, fits, isRoomy, mediaAt, screenRects, type ScreenRect } from './media';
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

/** What is taken off the screen goes out where it stood. */
export const fadeAway = (node: HTMLElement | null) => () => leaveCopy(node, 'is-leaving');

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
  onReplace: (media: LandingMedia, file: File) => void;
  /** A picture for a video, or the other way round. */
  onDropRefused: () => void;
  onOpenLink: (link: LandingLink) => void;
  /** null puts back the address the link came with. */
  onAddress: (link: LandingLink, href: string | null) => void;
  /** The original box of a picture the unseen frame has not measured, as it stands here. */
  onBox: (mediaId: string, box: LandingBox) => void;
  actions: Omit<MediaActions, 'live' | 'pick'>;
}) {
  const { t } = useI18n();
  // A page out of sight takes in what changed when it comes back.
  const seen = useRef(latest);
  if (active) seen.current = latest;
  const content = seen.current;
  const stage = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const size = useSize(stage);
  const [selected, setSelected] = useState<string | null>(null);
  const [away, setAway] = useState(false);
  const [held, setHeld] = useState(false);
  const [over, setOver] = useState<string | null>(null);
  const [sizing, setSizing] = useState<{ id: string; rect: ScreenRect } | null>(null);
  const picker = useRef<FileTriggerHandle>(null);
  // The picker outlives the buttons: they come and go with the page while it is open.
  const [picking, setPicking] = useState<LandingMedia | null>(null);
  useEffect(() => {
    if (picking) picker.current?.open();
  }, [picking]);

  const links = useMemo(
    () => new Map(site.links.filter(link => link.page === page).map(link => [link.id, link])),
    [site.links, page]
  );
  const [trial, setTrial] = useState<SizeTrial | null>(null);
  const preview = usePreview({
    content,
    trial,
    page,
    mode,
    onEdit,
    onEditing,
    onSelect: setSelected,
    onGo: id => {
      const link = active ? links.get(id) : undefined;
      if (link) onOpenLink(link);
    },
    returnFocus: () => stage.current?.focus({ preventScroll: true })
  });
  const { ready, send, editing, finish } = preview;
  useImperativeHandle(control, () => ({ editing, finish }), [editing, finish]);
  const shown = preview.drawn || preview.stuck;
  const told = useRef({ onReady, onShown, onTarget });
  told.current = { onReady, onShown, onTarget };
  useEffect(() => {
    if (ready && active) told.current.onReady();
  }, [ready, active]);
  useEffect(() => {
    if (shown && active) told.current.onShown();
  }, [shown, active]);
  useEffect(() => {
    if (!ready || !active || !target) return;
    send({ type: 'scrollTo', id: target });
    setSelected(target);
    told.current.onTarget();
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
    // The new file may be too small to keep its buttons by itself.
    setSelected(item.id);
    onReplace(item, file);
  };
  const [linkHeld, setLinkHeld] = useState(false);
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
  /** Read before the slider first moves the picture: after that it is not the original. */
  const own = useRef<{ id: string; box: LandingBox } | null>(null);
  const readOwn = (id: string) => {
    const kept = own.current;
    if ((kept?.id === id && kept.box.v === natural) || boxAt(boxes[id] ?? [], natural)) return;
    // Changed already, and here too: what is seen is not the original.
    if (state.media[id]?.scale !== undefined && sizeReaches(boxes[id] ?? [], natural)) return;
    const rect = preview.rects.find(one => one.id === id && one.visible && hasSize(one));
    if (rect)
      own.current = { id, box: { v: natural, w: rect.w, h: rect.h, x: rect.x + rect.w / 2 } };
  };
  /** What the slider must know of this screen: how far it goes, and what the picture really is. */
  const sizeOf = (id: string) => {
    const original =
      boxAt(boxes[id] ?? [], natural) ?? (own.current?.id === id ? own.current.box : undefined);
    if (!original) return { limit: undefined, seen: null };
    const now = preview.rects.find(one => one.id === id && one.visible && hasSize(one));
    // Another file by itself is as wide as it is, and a hundred means the original.
    const sized = trial?.id === id || state.media[id] !== undefined;
    return {
      limit: scaleLimit(original),
      seen: now && sized ? { width: now.own ?? now.w, of: original.w } : null
    };
  };
  const phone = device === 'phone';
  /** The buttons of a picture inside the link stand under it, where those of the link would be. */
  const linkRoom = (at: ScreenRect): ScreenRect => {
    const taken =
      mode.outline &&
      media.some(item => {
        const rect = item.kind === 'image' ? rects.get(item.id) : undefined;
        const outside = rect && (isRoomy(rect) ? phone : selected === item.id);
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
        >
          {active && mode.outline && (
            <div className="landing-editor-layer" ref={fadeAway}>
              {media.map(item => {
                const held = sizing?.id === item.id ? sizing.rect : null;
                const rect = rects.get(item.id) ?? held;
                if (!rect) return null;
                return (
                  <MediaTools
                    key={item.id}
                    media={item}
                    change={state.media[item.id]}
                    rect={rect}
                    held={held}
                    onChoose={() => setSelected(item.id)}
                    onSizing={on => {
                      // However small it gets, its buttons stay.
                      if (on) setSelected(item.id);
                      setSizing(on ? { id: item.id, rect } : null);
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
      <FileTrigger
        ref={picker}
        label={t('landingEditorReplace')}
        allowsMultiple={false}
        acceptedFileTypes={picking ? acceptedTypes(picking) : []}
        onSelect={([file]) => picking && put(picking, file)}
      />
    </div>
  );
}
