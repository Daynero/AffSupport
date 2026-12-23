import { useEffect, useMemo, useRef, useState } from 'react';
import type { LandingMedia } from '@video-compressor/shared';
import { FileTrigger, type FileTriggerHandle } from '../components/ui/index';
import { useI18n } from '../i18n';
import { sourceUrl, mediaUrl, type FrameContent, type FrameMode } from './frame';
import { acceptedTypes, fits, mediaAt, screenRects, type ScreenRect } from './media';
import { MediaTools, type MediaActions } from './MediaTools';
import { usePreview } from './usePreview';

export type Device = 'desktop' | 'tablet' | 'phone';
export const DEVICE_WIDTH: Record<Device, number> = { phone: 390, tablet: 834, desktop: 1440 };

/** `dragover` keeps coming while a file is held over the page; this long without it, it is gone. */
const HELD_MS = 500;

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
  content,
  media,
  page,
  device,
  mode,
  busyMedia,
  onEdit,
  onReady,
  onReplace,
  onDropRefused,
  actions,
  children
}: {
  content: FrameContent;
  /** Pictures and videos of this page. */
  media: readonly LandingMedia[];
  page: string;
  device: Device;
  mode: FrameMode;
  /** Pictures whose new file is on its way. */
  busyMedia: ReadonlySet<string>;
  onEdit: (blockId: string, text: string) => void;
  onReady: () => void;
  onReplace: (media: LandingMedia, file: File) => void;
  /** A picture for a video, or the other way round. */
  onDropRefused: () => void;
  actions: Omit<MediaActions, 'live' | 'pick'>;
  /** The unseen frame that measures. */
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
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

  const preview = usePreview({
    content,
    page,
    mode,
    onEdit,
    onSelect: setSelected,
    returnFocus: () => stage.current?.focus({ preventScroll: true })
  });
  const { ready, send } = preview;
  const told = useRef(onReady);
  told.current = onReady;
  useEffect(() => {
    if (ready) told.current();
  }, [ready]);

  const natural = DEVICE_WIDTH[device];
  const scale = size.width ? Math.min(1, size.width / natural) : 1;
  const width = natural * scale;
  const { height } = size;
  const box = useMemo(() => ({ width, height }), [width, height]);
  const rects = useMemo(() => screenRects(preview.rects, scale, box), [preview.rects, scale, box]);

  const put = (item: LandingMedia, file: File | undefined) => {
    if (!file) return;
    if (fits(item, file)) onReplace(item, file);
    else onDropRefused();
  };
  const target = useRef({ rects, media, put });
  target.current = { rects, media, put };
  useEffect(() => {
    let timer = 0;
    const end = () => {
      window.clearTimeout(timer);
      setHeld(false);
      setOver(null);
    };
    const under = (event: DragEvent) => {
      const at = layer.current?.getBoundingClientRect();
      if (!at) return null;
      const { rects: places, media: items } = target.current;
      return mediaAt(places, items, event.clientX - at.left, event.clientY - at.top);
    };
    const dragOver = (event: DragEvent) => {
      if (!carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      setHeld(true);
      const found = under(event);
      setOver(found?.id ?? null);
      if (event.dataTransfer) event.dataTransfer.dropEffect = found ? 'copy' : 'none';
      window.clearTimeout(timer);
      timer = window.setTimeout(end, HELD_MS);
    };
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event.dataTransfer)) return;
      // Dropped past a picture it must not open in place of the editor.
      event.preventDefault();
      const found = under(event);
      const file = event.dataTransfer?.files[0];
      end();
      if (found) target.current.put(found, file);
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
  }, []);

  const { state, files, previewUrl, boxes } = content;
  const videoUrl = (item: LandingMedia) => {
    const file = state.media[item.id]?.file;
    if (file) return files[file]?.kind === 'video' ? mediaUrl(previewUrl, file) : null;
    return item.kind === 'video' && item.file ? sourceUrl(previewUrl, item.file) : null;
  };

  return (
    <div className="landing-editor-stage" ref={stage} tabIndex={-1}>
      <div className="landing-editor-frame" data-device={device} style={{ width }}>
        <iframe
          ref={preview.frame}
          title={t('landingEditorFrame')}
          sandbox="allow-scripts"
          allow=""
          referrerPolicy="no-referrer"
          src={preview.src}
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
        <div className="landing-editor-layer" ref={layer}>
          {mode.outline &&
            media.map(item => {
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
                  onSizing={on => setSizing(on ? { id: item.id, rect } : null)}
                  stage={box}
                  hidden={preview.moving.has(item.id)}
                  selected={selected === item.id}
                  sizable={Boolean(boxes[item.id]?.some(({ w, h }) => w > 0 && h > 0))}
                  busy={busyMedia.has(item.id)}
                  over={over === item.id}
                  videoUrl={videoUrl(item)}
                  actions={{
                    ...actions,
                    // A fresh object, so the same picture can be picked for twice in a row.
                    pick: one => setPicking({ ...one }),
                    live: (one, next) => send({ type: 'scale', mediaId: one.id, scale: next })
                  }}
                />
              );
            })}
        </div>
      </div>
      <FileTrigger
        ref={picker}
        label={t('landingEditorReplace')}
        allowsMultiple={false}
        acceptedFileTypes={picking ? acceptedTypes(picking) : []}
        onSelect={([file]) => picking && put(picking, file)}
      />
      {children}
    </div>
  );
}
