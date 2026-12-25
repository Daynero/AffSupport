import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type AnimationEvent,
  type ReactNode,
  type RefObject
} from 'react';
import type { LandingPreviewItem, LandingViewerSource } from '../types';

/** One landing on the stage. Without `urls` it is the place where the first one will be. */
interface Page {
  n: number;
  key: string;
  item: LandingPreviewItem;
  urls?: Array<string | null>;
  /** How many first slices were decoded before the page was put on. */
  ready: number;
  /** What the page looked like when the next one took over; unset while it is the top one. */
  held?: { scale: number; notes: ReactNode };
  left: number;
  top: number;
}

const pageKey = (item: LandingPreviewItem) => `${item.id}:${item.renderedAt}`;

/** Resolves when the picture can be painted at once; a broken one does not hold the page back. */
async function decoded(url: string | null) {
  if (!url || typeof Image === 'undefined') return;
  const image = new Image();
  image.src = url;
  await image.decode?.().catch(() => {});
}

/**
 * The landing on the canvas. A page is put on only when its picture can be painted, and it fades
 * in over the one before it, which stays opaque until then: there is no frame with an empty sheet.
 */
export function LandingStage({
  source,
  item,
  scale,
  notes,
  canvasRef
}: {
  source: LandingViewerSource;
  item: LandingPreviewItem;
  scale: number;
  notes: ReactNode;
  canvasRef: RefObject<HTMLElement | null>;
}) {
  const key = pageKey(item);
  const [pages, setPages] = useState<Page[]>([{ n: 0, key: '', item, ready: 0, left: 0, top: 0 }]);
  const top = pages[pages.length - 1];
  const waiting = top.key !== key;

  // The chosen landing's scale and notes are the top page's own only while it is the chosen one.
  const live = useRef({ scale, notes });
  const own = useRef({ scale, notes });
  live.current = { scale, notes };
  useLayoutEffect(() => {
    if (!waiting) own.current = { scale, notes };
  });

  useEffect(() => {
    if (!waiting) return;
    let active = true;
    void (async () => {
      const count = Math.max(1, item.previewSegments ?? 1);
      const urls = await Promise.all(
        Array.from({ length: count }, async (_, index) => source.imageUrl(item, index))
      ).catch(() => [null]);
      // Every slice the first screen shows, which on a small scale is more than one.
      const slice = ((item.previewHeight ?? 0) * live.current.scale) / count;
      const screen = canvasRef.current?.clientHeight ?? 0;
      const ready = slice ? Math.ceil(screen / slice) || 1 : 1;
      await Promise.all(urls.slice(0, ready).map(decoded));
      if (!active) return;
      setPages(current => {
        const canvas = canvasRef.current;
        const before = current[current.length - 1];
        // Another landing starts from its beginning; the old one stays where it was being read.
        const moves = before.urls && before.item.id !== item.id;
        const left = moves ? (canvas?.scrollLeft ?? 0) : 0;
        const down = moves ? (canvas?.scrollTop ?? 0) : 0;
        return [
          ...current.map(page => ({
            ...page,
            item: page.urls ? page.item : item,
            held: page.held ?? (page.urls ? own.current : live.current),
            left: page.left + left,
            top: page.top + down
          })),
          { n: before.n + 1, key, item, urls, ready, left: 0, top: 0 }
        ];
      });
    })();
    return () => {
      active = false;
    };
    // The item object is replaced by every pushed state; the picture changes with its revision.
  }, [source, key, waiting]);

  const stack = useRef<HTMLDivElement>(null);
  const shownId = top.urls ? top.item.id : null;
  const lastId = useRef<string | null>(null);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas && lastId.current && lastId.current !== shownId) {
      canvas.scrollTop = 0;
      canvas.scrollLeft = 0;
    }
    lastId.current = shownId;
    // Where nothing animates, nothing would say that the old page has left.
    if (!stack.current?.getAnimations) setPages(current => current.slice(-1));
  }, [top.n]);

  const onAnimationEnd = (event: AnimationEvent, n: number) => {
    if (event.target === event.currentTarget && event.animationName === 'ui-fade-out')
      setPages(current => current.filter(page => page.n !== n));
  };

  return (
    <div ref={stack} className={`lv-pages ${waiting && top.urls ? 'is-waiting' : ''}`.trim()}>
      {pages.map(page => {
        const leaving = page !== top;
        const look = page.held ?? (waiting && page.urls ? own.current : { scale, notes });
        // The place for the first page has the measure of the landing it waits for.
        const { previewWidth, previewHeight, name } = page.urls || leaving ? page.item : item;
        const width = previewWidth ? previewWidth * look.scale : undefined;
        return (
          <div
            key={page.n}
            className={`lv-page ${leaving ? 'is-leaving' : ''}`.trim()}
            aria-hidden={leaving || !page.urls || undefined}
            style={
              page.left || page.top
                ? { transform: `translate(${-page.left}px, ${-page.top}px)` }
                : undefined
            }
            onAnimationEnd={event => onAnimationEnd(event, page.n)}
          >
            {look.notes}
            <div
              className={`lv-stage ${page.urls ? '' : 'is-skeleton'}`.trim()}
              style={{ width, minHeight: previewHeight ? previewHeight * look.scale : undefined }}
            >
              {page.urls && (
                <div className="lv-stage-stack">
                  {page.urls.map(
                    (url, index) =>
                      url && (
                        <img
                          key={index}
                          src={url}
                          alt={index === 0 ? name : ''}
                          aria-hidden={index > 0 ? true : undefined}
                          draggable={false}
                          // What the first screen shows is already decoded; the rest of a sixty-slice landing
                          // arrive as it is scrolled, rather than all at once through the six
                          // sockets the local app gets.
                          decoding={index < page.ready ? 'sync' : 'async'}
                          loading={index < page.ready ? 'eager' : 'lazy'}
                          fetchPriority={index === 0 ? 'high' : 'auto'}
                          style={{ width }}
                        />
                      )
                  )}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
