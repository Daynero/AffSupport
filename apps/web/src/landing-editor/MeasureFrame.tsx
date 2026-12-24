import { useEffect, useRef, useState } from 'react';
import {
  hasSize,
  LANDING_MEASURE_WIDTHS,
  type LandingBox,
  type LandingMedia
} from '@video-compressor/shared';
import { pageUrl, postToFrame, takeFrameMessage } from './frame';

/** So tall that a picture waiting to come into view loads too. */
const TALL = 20_000;
const HEIGHT = 900;
/** Some landings never finish loading; their pictures are measured as they stand by then. */
const LOAD_MS = 10_000;
const SETTLE_MS = 150;
/** The first answer waits up to two seconds for pictures that load late. */
const ANSWER_MS = 4_000;

/**
 * A second, unseen copy of the page, measured at a few screen widths (097): "per cent of the
 * original" has no CSS of its own, so the size of a picture is written from these boxes.
 */
export function MeasureFrame({
  previewUrl,
  page,
  media,
  onMeasured
}: {
  previewUrl: string;
  page: string;
  /** Pictures of this page: a script of the landing may answer with anything. */
  media: readonly LandingMedia[];
  /** Boxes by media; null when the page did not answer. */
  onMeasured: (boxes: Record<string, LandingBox[]> | null) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [channel] = useState(() => crypto.randomUUID());
  const [size, setSize] = useState<{ width: number; height: number }>({
    width: LANDING_MEASURE_WIDTHS[0],
    height: TALL
  });
  const done = useRef(onMeasured);
  done.current = onMeasured;
  const known = useRef(media);
  known.current = media;

  useEffect(() => {
    const node = frame.current;
    let live = true;
    let ready = () => {};
    let loaded = () => {};
    let answer: ((boxes: { id: string; w: number; h: number; x: number }[]) => void) | null = null;
    let expected = 0;
    const isReady = new Promise<void>(resolve => (ready = resolve));
    const isLoaded = new Promise<void>(resolve => (loaded = resolve));
    const pause = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));
    const listen = (event: MessageEvent) => {
      const message = takeFrameMessage(event, node, channel);
      if (message?.type === 'ready') ready();
      // The width tells an answer from a forged or a late one; a scrollbar may take a little.
      if (message?.type === 'measured' && Math.abs(message.width - expected) < 40)
        answer?.(message.boxes);
    };
    window.addEventListener('message', listen);
    node?.addEventListener('load', loaded);

    void (async () => {
      const started = await Promise.race([isReady.then(() => true), pause(LOAD_MS)]);
      if (!live) return;
      if (!started) return done.current(null);
      await Promise.race([isLoaded, pause(LOAD_MS)]);
      const result: Record<string, LandingBox[]> = {};
      for (const width of LANDING_MEASURE_WIDTHS) {
        if (!live) return;
        setSize({ width, height: HEIGHT });
        await pause(SETTLE_MS);
        expected = width;
        const boxes = await Promise.race([
          new Promise<{ id: string; w: number; h: number; x: number }[]>(resolve => {
            answer = resolve;
            postToFrame(node, channel, { type: 'measure' });
          }),
          pause(ANSWER_MS)
        ]);
        answer = null;
        if (!live) return;
        if (!boxes) return done.current(null);
        const wanted = new Set(known.current.map(item => item.id));
        // One box for a picture at each width: of its copies, the first that is drawn.
        for (const { id, w, h, x } of boxes)
          if (hasSize({ w, h }) && wanted.delete(id))
            (result[id] ??= []).push({ v: width, w, h, x });
      }
      done.current(result);
    })();
    return () => {
      live = false;
      window.removeEventListener('message', listen);
      node?.removeEventListener('load', loaded);
    };
  }, [channel]);

  return (
    <iframe
      ref={frame}
      className="landing-editor-measure"
      title=""
      aria-hidden="true"
      tabIndex={-1}
      sandbox="allow-scripts"
      allow=""
      referrerPolicy="no-referrer"
      src={pageUrl(previewUrl, page, channel)}
      width={size.width}
      height={size.height}
    />
  );
}
