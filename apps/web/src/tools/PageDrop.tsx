import { TriangleAlert } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../i18n';
import { prefersReducedMotion } from '../lib/navigation';
import { layerHost } from '../lib/layerHost';
import { forPart, heldFiles, kindOf, type DropKind, type DropTool } from './drop-kinds';
import { flyTo, runWave, stretchFrame, type Point } from './page-drop-motion';
import { useToolActive } from './tool-active';
import '../styles/page-drop.lazy.css';

/** `dragleave` is lost when the node under the pointer is redrawn; `dragover` comes far more often. */
const LOST_DRAG_MS = 700;
const REFUSAL_MS = 2200;

const DIALOG = '[aria-modal="true"], dialog[open]';

/**
 * A dialog on screen owns the window: a file dropped past it goes nowhere. The zone inside the
 * top dialog is that dialog's own (they are laid into the page in the order they open).
 */
const dialogOpen = (zone: Element | null) => {
  const top = [...document.querySelectorAll(DIALOG)].at(-1);
  return top !== undefined && !top.contains(zone);
};

/**
 * Events a covered zone has only kept from opening the file in the browser. The page under a
 * dialog may hold a zone of its own, which hears the drop first: without this the dialog's zone
 * would read the prevented event as already taken, and the files would be gone without a word.
 */
const guarded = new WeakSet<Event>();
/** Prevents the browser's own answer. True when a place of its own has taken the event before. */
const claim = (event: DragEvent, zone: Element | null) => {
  const taken = event.defaultPrevented && !guarded.has(event);
  event.preventDefault();
  if (!taken && dialogOpen(zone)) guarded.add(event);
  else guarded.delete(event);
  return taken;
};

type Shown = { count: number; refused: boolean; elsewhere?: boolean } | null;

/**
 * The whole window as a tool's drop target.
 *
 * Every tool keeps its dashed zone as the invitation and the button; the files
 * may be let go anywhere. A place of its own inside the page (the gallery of a
 * video's end) takes its files first: it has already prevented the event by the
 * time it reaches the window, and the effect steps aside for it.
 */
export function PageDrop({
  tool,
  disabled,
  take
}: {
  tool: DropTool | DropKind;
  disabled: boolean;
  /**
   * Handles the drop, in its event. False when nothing in it fits the tool; undefined when
   * nothing was taken and the tool has said why in words of its own.
   */
  take: (data: DataTransfer) => boolean | undefined;
}) {
  const { t, language } = useI18n();
  const active = useToolActive();
  const kind = kindOf(tool);
  const [shown, setShown] = useState<Shown>(null);
  // What was last said stays readable while the effect fades out.
  const [said, setSaid] = useState<NonNullable<Shown>>({ count: 0, refused: false });
  const canvas = useRef<HTMLCanvasElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const pointer = useRef<Point>({ x: 0, y: 0 });
  const live = useRef({ disabled, take, kind });
  live.current = { disabled, take, kind };

  useEffect(() => {
    if (!active) return;
    let depth = 0;
    /** A drag that started in this page: a picture or a selection is not a file from the disk. */
    let inner = false;
    let dismissed = false;
    let visible = false;
    let refusing = false;
    let timer: number | undefined;

    const show = (next: NonNullable<Shown>) => {
      visible = true;
      setSaid(next);
      setShown(next);
    };
    const hide = () => {
      visible = refusing = false;
      window.clearTimeout(timer);
      setShown(null);
    };
    const end = () => {
      depth = 0;
      dismissed = false;
      hide();
    };
    const toolPage = () => anchor.current?.closest(`main, .lv-viewer, ${DIALOG}`) ?? null;
    const carriesFiles = (event: DragEvent) =>
      !inner && Array.from(event.dataTransfer?.types ?? []).includes('Files');
    const look = (event: DragEvent) => {
      pointer.current = { x: event.clientX, y: event.clientY };
      if (dismissed || (visible && !refusing)) return;
      // Pictures for the start and the end: the «+» that takes them has to stay in sight.
      if (forPart(event.dataTransfer, live.current.kind, toolPage())) return;
      refusing = false;
      show(heldFiles(event.dataTransfer, live.current.kind));
    };

    const onEnter = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth += 1;
      if (claim(event, anchor.current)) return;
      if (!live.current.disabled && !dialogOpen(anchor.current)) look(event);
    };
    const onLeave = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth -= 1;
      if (depth <= 0) end();
    };
    const onOver = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      const taken = claim(event, anchor.current);
      if (taken) hide();
      else if (live.current.disabled || dialogOpen(anchor.current)) {
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
        return hide();
      } else {
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        look(event);
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(end, LOST_DRAG_MS);
    };
    const onDrop = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      const taken = claim(event, anchor.current);
      end();
      if (taken || live.current.disabled || dialogOpen(anchor.current) || !event.dataTransfer)
        return;
      pointer.current = { x: event.clientX, y: event.clientY };
      // Read now: the files are out of reach once the event is over.
      const elsewhere = forPart(event.dataTransfer, live.current.kind, toolPage());
      const took = live.current.take(event.dataTransfer);
      if (took === undefined) return;
      if (took) {
        if (prefersReducedMotion()) return;
        const page = toolPage();
        flyTo(page?.querySelector('[data-file-list]') ?? page, pointer.current);
        return;
      }
      show({ count: 0, refused: true, elsewhere });
      refusing = true;
      timer = window.setTimeout(hide, REFUSAL_MS);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !visible) return;
      dismissed = depth > 0;
      hide();
    };
    const onDragStart = () => {
      inner = true;
    };
    const onDragEnd = () => {
      inner = false;
    };
    // A dragged node taken off the page never says `dragend`; the next press does it for it.
    const onPress = () => {
      inner = false;
      if (refusing) hide();
    };

    window.addEventListener('dragstart', onDragStart);
    window.addEventListener('dragend', onDragEnd);
    window.addEventListener('pointerdown', onPress, true);
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('dragstart', onDragStart);
      window.removeEventListener('dragend', onDragEnd);
      window.removeEventListener('pointerdown', onPress, true);
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('keydown', onKeyDown);
      end();
    };
  }, [active]);

  const on = shown !== null;
  const wasOn = useRef(false);
  useLayoutEffect(() => {
    if (on !== wasOn.current)
      stretchFrame(frame.current, anchor.current?.closest('.drop-zone') ?? null, on);
    wasOn.current = on;
  }, [on]);
  useEffect(() => {
    if (!on || !canvas.current || prefersReducedMotion()) return;
    return runWave(canvas.current, () => pointer.current);
  }, [on]);

  const Icon = said.refused ? TriangleAlert : kind.icon;
  const count = !said.refused && said.count > 0 && kind.count?.(language, said.count);
  const refusal = (said.elsewhere && kind.part?.elsewhere) || kind.refusal;
  const overDialog = Boolean(anchor.current?.closest(DIALOG));
  // Rendered to a string there is no page to cover.
  if (typeof document === 'undefined') return null;
  return (
    <>
      <span ref={anchor} hidden />
      {createPortal(
        <>
          <div
            className={`page-drop ${on ? 'is-on' : ''} ${said.refused ? 'is-refused' : ''} ${overDialog ? 'is-over-dialog' : ''}`}
            aria-hidden="true"
          >
            <canvas ref={canvas} />
            <div ref={frame} className="page-drop-frame" />
            <div className="page-drop-middle">
              <div className="page-drop-hex">
                <svg viewBox="0 0 200 230">
                  <path d="M100 4 196 59v112L100 226 4 171V59Z" />
                </svg>
                <Icon />
              </div>
              <strong>{t(said.refused ? refusal : kind.title)}</strong>
              {count && <span className="page-drop-count">{t(count, { count: said.count })}</span>}
            </div>
          </div>
          <span className="sr-only" role="alert">
            {shown?.refused ? t(refusal) : ''}
          </span>
        </>,
        layerHost()
      )}
    </>
  );
}
