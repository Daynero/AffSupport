/**
 * The clips' tab (087): every clip the montage may use, as pictures. A press puts the clip into
 * what is selected on the timeline, so it is a tile and not a row: a person looks for a
 * picture, not for a file name.
 *
 * Up to a thousand tiles are drawn, so nothing is loaded for one nobody sees: a tile asks the
 * library for its picture once it comes into view, and for its frames only while the pointer
 * is on it.
 */

import { INSERT_SHOWN_MIN_MS } from '@video-compressor/shared';
import { createPortal } from 'react-dom';
import { VIDEO_FILES } from '../media/localVideos';
import { layerHost } from '../../lib/layerHost';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject
} from 'react';
import { Button, ContextMenu, FileTrigger, SearchField, Spinner } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { warmUploadDialogs } from '../../team/explorer/lazyUploadDialogs';
import { prefersReducedMotion } from '../../lib/navigation';
import { useSprite, useTile } from '../media/hooks';
import { spriteBackground } from '../media/sprites';
import { formatTimelineMs } from '../time';
import type { ClipDrag } from './clipDrag';
import { FILE_DRAG_KEY } from './fileDrop';
import type { ClipFacts, ClipSprite, ClipThemes, MediaLibrary } from './types';

export interface ClipsPanelProps {
  clips: readonly ClipFacts[];
  /** The clips already on the timeline. */
  used: ReadonlySet<string>;
  /** The clip of the selected insert. */
  current: string | null;
  /** The selected insert's folder: its clips come first. */
  first: string | null;
  library: MediaLibrary;
  loading: boolean;
  /** The themes a clip can be put into: a right click on its tile (or Shift+F10) names them. */
  themes?(key: string): ClipThemes | null;
  /** Stands instead of the search while there is nothing to search. */
  empty?: ReactNode;
  onPick(key: string): void;
  /** Videos from the computer, put where a press on a tile would put its clip. */
  onFiles(files: File[]): void;
  /** A tile can be dragged onto the timeline; the pointer's path is reported here. */
  drag: ClipDrag;
}

/** Whether every word of the search is in the clip's name or its folder, in any case. */
export function clipMatches(clip: Pick<ClipFacts, 'name' | 'folder'>, query: string): boolean {
  const words = query.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  if (!words.length) return true;
  const text = `${clip.name} ${clip.folder}`.toLocaleLowerCase();
  return words.every(word => text.includes(word));
}

/** The clips grouped by folder in the order they come, the selected insert's folder first. */
export function clipSections(
  clips: readonly ClipFacts[],
  first: string | null
): { folder: string; clips: ClipFacts[] }[] {
  const byFolder = new Map<string, ClipFacts[]>();
  for (const clip of clips) byFolder.set(clip.folder, [...(byFolder.get(clip.folder) ?? []), clip]);
  const sections = [...byFolder].map(([folder, own]) => ({ folder, clips: own }));
  const at = sections.findIndex(section => section.folder === first);
  return at > 0 ? [sections[at]!, ...sections.filter((_, index) => index !== at)] : sections;
}

/** The names of the sections without the folder that all of them are in. */
export function sectionTitles(folders: readonly string[]): string[] {
  const paths = folders.map(folder => folder.split(' / '));
  // Never the whole of a name, and nothing at all when there are no folders.
  const most = paths.length ? Math.min(...paths.map(path => path.length)) - 1 : 0;
  let shared = 0;
  while (shared < most && paths.every(path => path[shared] === paths[0]![shared])) shared += 1;
  return paths.map(path => path.slice(shared).join(' / '));
}

export function ClipsPanel({
  clips,
  used,
  current,
  first,
  library,
  loading,
  themes,
  empty,
  onPick,
  onFiles,
  drag
}: ClipsPanelProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState<{ key: string; x: number; y: number } | null>(null);
  const choice = asking ? (themes?.(asking.key) ?? null) : null;

  const shown = useMemo(
    () => clips.filter(clip => !clip.gone && clipMatches(clip, query)),
    [clips, query]
  );
  const sections = useMemo(() => clipSections(shown, first), [shown, first]);
  const titles = useMemo(() => sectionTitles(sections.map(({ folder }) => folder)), [sections]);
  // One tab stop for the whole grid: the arrows walk it from there.
  const stop = shown.some(clip => clip.key === focusKey)
    ? focusKey
    : (shown.find(clip => clip.key === current) ?? shown[0])?.key;

  const walk = (event: KeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(event.key) || !grid.current) return;
    const tiles = [...grid.current.querySelectorAll<HTMLButtonElement>('.montage-tile')];
    const at = tiles.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    let next: HTMLButtonElement | undefined;
    if (event.key === 'ArrowLeft') next = tiles[at - 1];
    else if (event.key === 'ArrowRight') next = tiles[at + 1];
    else if (event.key === 'Home') next = tiles[0];
    else if (event.key === 'End') next = tiles.at(-1);
    else {
      const here = tiles[at]!.getBoundingClientRect();
      const down = event.key === 'ArrowDown';
      // The nearest row in that direction, and in it the tile closest in line with this one.
      const beyond = tiles
        .map(tile => ({ tile, box: tile.getBoundingClientRect() }))
        .filter(({ box }) => (down ? box.top >= here.bottom - 1 : box.bottom <= here.top + 1));
      const row = down
        ? Math.min(...beyond.map(({ box }) => box.top))
        : Math.max(...beyond.map(({ box }) => box.top));
      next = beyond
        .filter(({ box }) => box.top === row)
        .sort(
          (a, b) => Math.abs(a.box.left - here.left) - Math.abs(b.box.left - here.left)
        )[0]?.tile;
    }
    next?.focus();
    next?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <div className="montage-scroll">
      <section className="montage-section montage-clips">
        {(clips.length === 0 && empty) || (
          <SearchField
            size="sm"
            value={query}
            onChange={setQuery}
            placeholder={t('montageFindClip')}
            aria-label={t('montageFindClip')}
          />
        )}
        <FileTrigger acceptedFileTypes={VIDEO_FILES} onSelect={onFiles}>
          <Button block size="sm" variant="soft" onClick={warmUploadDialogs}>
            {t('launchCreativeComputer')}
          </Button>
        </FileTrigger>
        {loading && (
          <div className="montage-clips-loading">
            <Spinner label={t('montageReading')} />
          </div>
        )}
        {shown.length === 0 ? (
          query.trim() && clips.length > 0 ? (
            <p className="montage-muted montage-empty">{t('studioResultEmpty')}</p>
          ) : null
        ) : (
          <div ref={grid} className="montage-clips-grid" onKeyDown={walk}>
            {sections.map((section, index) => (
              <div key={section.folder} className="montage-clips-section">
                {sections.length > 1 && (
                  <h3 className="montage-tiles-title" title={section.folder}>
                    {titles[index]}
                  </h3>
                )}
                <ul className="montage-tiles">
                  {section.clips.map(clip => (
                    <li key={clip.key}>
                      <ClipTile
                        clip={clip}
                        library={library}
                        used={used.has(clip.key)}
                        chosen={clip.key === current}
                        tabStop={clip.key === stop}
                        onFocus={() => setFocusKey(clip.key)}
                        onPick={() => onPick(clip.key)}
                        onAsk={themes && (at => setAsking({ key: clip.key, ...at }))}
                        drag={drag}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>
      <ClipDragImage drag={drag} />
      <ContextMenu
        at={choice && asking}
        onClose={() => setAsking(null)}
        label={t('insertsClipTheme')}
        items={
          choice
            ? [
                ...choice.themes.map(({ id, name, family }) => ({
                  id,
                  label: family === name ? name : `${family} / ${name}`,
                  checked: choice.theme === id,
                  onSelect: () => choice.move(id)
                })),
                {
                  id: 'none',
                  label: t('insertsNoTheme'),
                  checked: choice.theme === null,
                  onSelect: () => choice.move(null)
                }
              ]
            : []
        }
      />
    </div>
  );
}

// ---------------------------------------------------------------- dragging a tile

/** The pointer must go this far before a press becomes a drag. */
const DRAG_START_PX = 4;
/** A finger holds this long to drag; moving sooner is the panel scrolling. */
const TOUCH_HOLD_MS = 250;

/**
 * The tile's picture under the pointer while a clip is dragged. It is written to the page from
 * the drag's own events (a transform on one element), so a drag draws nothing in React.
 */
function ClipDragImage({ drag }: { drag: ClipDrag }) {
  const image = useRef<HTMLDivElement>(null);
  useEffect(
    () =>
      drag.subscribe(event => {
        const node = image.current;
        // Files from the computer have the system's own picture under the pointer.
        if (!node || event.key === FILE_DRAG_KEY) return;
        if (event.type === 'drop' || event.type === 'cancel') {
          delete node.dataset.shown;
          return;
        }
        if (event.type === 'start')
          node.style.backgroundImage = event.picture ? `url("${event.picture}")` : '';
        // In its place on the strip the clip is drawn there, and not twice.
        if (event.placed) return void delete node.dataset.shown;
        node.dataset.shown = 'true';
        const half = node.offsetWidth / 2;
        node.style.transform = `translate(${event.at.x - half}px, ${event.at.y - half}px)`;
      }),
    [drag]
  );
  return createPortal(
    <div ref={image} className="montage-drag-image" aria-hidden="true" />,
    layerHost()
  );
}

/**
 * Press, then move past a few pixels (a finger: hold first): the tile is dragged. A click that
 * ends a drag is swallowed, so letting go over the tile does not also pick it. Escape lets the
 * drag go without dropping.
 */
function useTileDrag(drag: ClipDrag, key: string, picture: string | null) {
  const swallow = useRef(false);
  const press = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const { pointerId, clientX, clientY, pointerType } = event;
    const point = (at: { clientX: number; clientY: number; altKey: boolean }) => ({
      x: at.clientX,
      y: at.clientY,
      alt: at.altKey
    });
    let begun = false;
    let ready = pointerType !== 'touch';
    let cancelled = false;
    const begin = (at: { clientX: number; clientY: number; altKey: boolean }) => {
      begun = true;
      drag.start(key, picture, point(at));
    };
    const timer = ready
      ? 0
      : window.setTimeout(() => {
          ready = true;
          begin({ clientX, clientY, altKey: false });
        }, TOUCH_HOLD_MS);

    const finish = () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', abort);
      window.removeEventListener('keydown', keydown, true);
      window.removeEventListener('touchmove', hold);
      if (begun) {
        swallow.current = true;
        window.setTimeout(() => (swallow.current = false), 0);
      }
    };
    function move(at: globalThis.PointerEvent) {
      if (at.pointerId !== pointerId || cancelled) return;
      if (!begun) {
        if (Math.hypot(at.clientX - clientX, at.clientY - clientY) < DRAG_START_PX) return;
        // A finger that moved before the hold is scrolling the panel.
        if (!ready) return finish();
        begin(at);
        return;
      }
      drag.move(point(at));
    }
    function up(at: globalThis.PointerEvent) {
      if (at.pointerId !== pointerId) return;
      const dropped = begun && !cancelled;
      finish();
      if (dropped) drag.drop();
    }
    function abort(at: globalThis.PointerEvent) {
      if (at.pointerId !== pointerId) return;
      finish();
      if (begun) drag.cancel();
    }
    function keydown(at: globalThis.KeyboardEvent) {
      if (at.key !== 'Escape' || !begun || cancelled) return;
      cancelled = true;
      at.preventDefault();
      at.stopPropagation();
      drag.cancel();
    }
    // Once the drag has begun the page must not scroll under the finger.
    function hold(at: TouchEvent) {
      if (begun && at.cancelable) at.preventDefault();
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', abort);
    window.addEventListener('keydown', keydown, true);
    window.addEventListener('touchmove', hold, { passive: false });
  };
  return { press, swallowed: () => swallow.current };
}

// ---------------------------------------------------------------- one tile

/** One observer for every tile: a thousand of them would be a thousand observers. */
type Seen = (visible: boolean) => void;
const watching = new Map<Element, Seen>();
let observer: IntersectionObserver | null = null;

function watch(element: Element, seen: Seen): () => void {
  observer ??= new IntersectionObserver(
    entries => entries.forEach(entry => watching.get(entry.target)?.(entry.isIntersecting)),
    { rootMargin: '120px' }
  );
  watching.set(element, seen);
  observer.observe(element);
  return () => {
    watching.delete(element);
    observer?.unobserve(element);
  };
}

/** True from the first time the element is on screen; an engine without observers: always. */
function useSeen(ref: RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const element = ref.current;
    if (seen || !element) return;
    const stop = watch(element, visible => {
      if (!visible) return;
      setSeen(true);
      stop();
    });
    return stop;
  }, [ref, seen]);
  return seen;
}

function ClipTile({
  clip,
  library,
  used,
  chosen,
  tabStop,
  onFocus,
  onPick,
  onAsk,
  drag
}: {
  clip: ClipFacts;
  library: MediaLibrary;
  used: boolean;
  chosen: boolean;
  tabStop: boolean;
  onFocus(): void;
  onPick(): void;
  /** The menu of the clip, at a point of the window. */
  onAsk?(at: { x: number; y: number }): void;
  drag: ClipDrag;
}) {
  const { t } = useI18n();
  /** An insert is on screen for three seconds at least: the plan never takes this one. */
  const short = clip.durationMs > 0 && clip.durationMs < INSERT_SHOWN_MIN_MS;
  const press = useRef<HTMLButtonElement>(null);
  const seen = useSeen(press);
  const picture = useTile(library, seen ? clip.key : null);
  const tileDrag = useTileDrag(drag, clip.key, picture);
  const [hover, setHover] = useState(false);
  const [frame, setFrame] = useState(0);
  const sprite = useSprite(library, hover ? clip.key : null);

  const follow = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'touch' || prefersReducedMotion()) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    setHover(true);
    const frames = sprite?.frames ?? 10;
    const at = Math.min(0.9999, Math.max(0, (event.clientX - box.left) / box.width));
    setFrame(Math.floor(at * frames));
  };

  return (
    <button
      ref={press}
      type="button"
      className={`montage-tile${used ? ' is-used' : ''}${chosen ? ' is-chosen' : ''}${short ? ' is-short' : ''}`}
      style={picture ? { backgroundImage: `url("${picture}")` } : undefined}
      title={short ? `${clip.name} · ${t('montageClipShort')}` : clip.name}
      aria-label={short ? `${clip.name}, ${t('montageClipShort')}` : clip.name}
      aria-current={chosen || undefined}
      tabIndex={tabStop ? 0 : -1}
      onFocus={onFocus}
      onClick={() => !tileDrag.swallowed() && onPick()}
      onPointerDown={tileDrag.press}
      onContextMenu={event => {
        if (!onAsk) return;
        event.preventDefault();
        // From the keyboard there is no pointer: the menu stands on the tile.
        const box = event.currentTarget.getBoundingClientRect();
        const { clientX, clientY } = event;
        onAsk(
          clientX || clientY
            ? { x: clientX, y: clientY }
            : { x: box.left + box.width / 2, y: box.top + box.height / 2 }
        );
      }}
      onDragStart={event => event.preventDefault()}
      onPointerEnter={follow}
      onPointerMove={follow}
      onPointerLeave={() => setHover(false)}
    >
      {hover && sprite && <TileFrames sprite={sprite} frame={frame} />}
      {short && <span className="montage-tile-short">{t('montageClipShort')}</span>}
      <span className="montage-tile-length">
        {formatTimelineMs(Math.round(clip.durationMs / 1000) * 1000)}
      </span>
    </button>
  );
}

/** The frame under the pointer, cropped to fill the tile as the poster is. */
function TileFrames({ sprite, frame }: { sprite: ClipSprite; frame: number }) {
  return (
    <span className="montage-tile-frames" aria-hidden="true">
      <span
        className={`montage-tile-frame${sprite.aspect >= 1 ? ' is-wide' : ' is-tall'}`}
        style={{
          aspectRatio: String(sprite.aspect),
          ...spriteBackground(sprite, Math.min(sprite.frames - 1, frame))
        }}
      />
    </span>
  );
}
