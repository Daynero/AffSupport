/**
 * The clips' tab (087): every clip the montage may use, as pictures. A press puts the clip into
 * what is selected on the timeline, so it is a tile and not a row: a person looks for a
 * picture, not for a file name.
 *
 * Up to four hundred tiles are drawn, so nothing is loaded for one nobody sees: a tile asks the
 * library for its picture once it comes into view, and for its frames only while the pointer
 * is on it.
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject
} from 'react';
import { SearchField, Spinner } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { formatTimelineMs } from '../../inserts/timeline';
import { prefersReducedMotion } from '../../lib/navigation';
import { useSprite, useTile } from '../media/hooks';
import { spriteBackground } from '../media/sprites';
import type { ClipFacts, ClipSprite, MediaLibrary } from './types';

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
  onPick(key: string): void;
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

export function ClipsPanel({
  clips,
  used,
  current,
  first,
  library,
  loading,
  onPick
}: ClipsPanelProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);

  const shown = useMemo(
    () => clips.filter(clip => !clip.gone && clipMatches(clip, query)),
    [clips, query]
  );
  const sections = useMemo(() => clipSections(shown, first), [shown, first]);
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
        <SearchField
          size="sm"
          value={query}
          onChange={setQuery}
          placeholder={t('montageFindClip')}
          aria-label={t('montageFindClip')}
        />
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
            {sections.map(section => (
              <div key={section.folder} className="montage-clips-section">
                {sections.length > 1 && (
                  <h3 className="montage-tiles-title" title={section.folder}>
                    {section.folder}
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
                      />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- one tile

/** One observer for every tile: four hundred of them would be four hundred observers. */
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
  onPick
}: {
  clip: ClipFacts;
  library: MediaLibrary;
  used: boolean;
  chosen: boolean;
  tabStop: boolean;
  onFocus(): void;
  onPick(): void;
}) {
  const press = useRef<HTMLButtonElement>(null);
  const seen = useSeen(press);
  const picture = useTile(library, seen ? clip.key : null);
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
      className={`montage-tile${used ? ' is-used' : ''}${chosen ? ' is-chosen' : ''}`}
      style={picture ? { backgroundImage: `url("${picture}")` } : undefined}
      title={clip.name}
      aria-label={clip.name}
      aria-current={chosen || undefined}
      tabIndex={tabStop ? 0 : -1}
      onFocus={onFocus}
      onClick={onPick}
      onPointerEnter={follow}
      onPointerMove={follow}
      onPointerLeave={() => setHover(false)}
    >
      {hover && sprite && <TileFrames sprite={sprite} frame={frame} />}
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
