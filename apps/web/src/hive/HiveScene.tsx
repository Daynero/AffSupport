import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type SyntheticEvent
} from 'react';
import { flushSync } from 'react-dom';
import { useI18n } from '../i18n';
import { livePart } from '../start/Arrive';
import { useCalm } from '../start/stage-clock';
import type { HiveCap } from './caps';
import { HOME_TOOLS, destinationOf, homeSections } from './destinations';
import { createDirector, type Director } from './director';
import type { HiveGates } from './gates';
import { homeWords } from './home-words';
import { HiveList } from './HiveList';
import type { HiveSpace } from './show/HiveSpace';
import type { HiveStage } from './show/HiveStage';
import type { SpaceHandle } from './show/space';
import type { StageHandle } from './show/stage';
import type { ToolShowId } from './show/stories';
import type { WallFilter } from './wall-play';

type Props<Part extends (props: never) => unknown> = Parameters<Part>[0];

const Tools = livePart<Props<typeof HiveStage>>(() => import('./show/HiveStage'));
const Space = livePart<Props<typeof HiveSpace>>(() => import('./show/HiveSpace'));

/** Phones get smaller pictures on the wall. */
const SMALL = 768;
/** Set once the wall has proved too slow here: it does not come back while this tab is open. */
const SLOW_KEY = 'soty-hive-still';
/** The still picture is waited for this long, so that the wall does not melt into nothing. */
const PICTURE_MS = 1500;
const stillPicture = (language: string) => `/home/poster.${language}.webp`;

function canHaveWall() {
  try {
    if (sessionStorage.getItem(SLOW_KEY)) return false;
  } catch {
    // Without storage the wall is simply tried again.
  }
  return typeof WebGL2RenderingContext !== 'undefined';
}

/** Runs once the first picture of the page is on screen: the wall never holds it back. */
function afterPaint(run: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const frame = requestAnimationFrame(() => {
    timer = setTimeout(run);
  });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}

/** True for good once the element has come within `margin` of the window, or `ask` was called. */
function useNear(ref: RefObject<Element | null>, margin: string) {
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (near || !ref.current) return;
    const watcher = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: margin }
    );
    watcher.observe(ref.current);
    return () => watcher.disconnect();
  }, [near, ref, margin]);
  const ask = useCallback(() => setNear(true), []);
  return [near, ask] as const;
}

/**
 * The first screen, the wall behind it, the tools a cell opens into and what a space adds.
 * `children` are the page's own words over the wall; a part of them marked `data-caps="open"` or
 * `data-caps="space"` lights the cells it speaks of.
 *
 * The wall and both sets of shows are chunks of their own. Where there is no wall (less motion
 * asked for, no WebGL2, a wall that failed even later) the page stands still: a picture on the
 * first screen, and the shows one after another below it.
 */
export function HiveScene({
  caps,
  gates,
  mini,
  children
}: {
  caps: readonly HiveCap[];
  gates: HiveGates;
  mini: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const { language } = useI18n();
  const calm = useCalm();
  const [lost, setLost] = useState(() => !canHaveWall());
  const still = calm || lost;
  const sections = homeSections(gates);
  const list = caps.map(cap => cap.id).join();

  const hero = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const copy = useRef<HTMLDivElement>(null);
  const shows = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const block = useRef<HTMLDivElement>(null);
  const tools = useRef<StageHandle | null>(null);
  const space = useRef<SpaceHandle | null>(null);
  const director = useRef<Director | null>(null);
  /** Where a person was when the wall failed under them. */
  const kept = useRef<'tools' | number | null>(null);
  /** The tool they had chosen, and where in it their keyboard was. */
  const chosen = useRef<{ tool: ToolShowId; focus: string | null } | null>(null);
  const latest = useRef({ language, caps, sections });
  useLayoutEffect(() => {
    latest.current = { language, caps, sections };
  });

  // The pinned tools open two screens below the top; in a still page they are simply next.
  const [toolsNear, askTools] = useNear(still ? shows : anchor, still ? '-1px' : '200% 0px 100%');
  const [spaceNear, askSpace] = useNear(block, still ? '100% 0px 50%' : '100% 0px 200%');

  const wake = useCallback(() => director.current?.wake(), []);
  const holdTools = useCallback((handle: StageHandle | null) => {
    tools.current = handle;
    const was = chosen.current;
    if (handle && was) {
      chosen.current = null;
      handle.pick(was.tool, true);
      if (was.focus !== null)
        (document.getElementById(was.focus) ?? shows.current)?.focus({ preventScroll: true });
    }
    if (handle) director.current?.arrived();
  }, []);
  const holdSpace = useCallback((handle: SpaceHandle | null) => {
    space.current = handle;
    if (handle) director.current?.arrived();
  }, []);

  // The hero is shorter without its wall. What a person was reading stays where it was.
  useLayoutEffect(() => {
    const place = kept.current;
    kept.current = null;
    if (place === null) return;
    if (place === 'tools') shows.current?.scrollIntoView({ behavior: 'instant' });
    else if (block.current)
      window.scrollBy({
        top: block.current.getBoundingClientRect().top - place,
        behavior: 'instant'
      });
  }, [still]);

  useEffect(() => {
    const made = createDirector(
      {
        hero: hero.current!,
        stage: stage.current!,
        canvas: canvas.current!,
        labels: labels.current!,
        shade: shade.current!,
        copy: copy.current!,
        shows: shows.current!,
        toolsAnchor: still ? shows.current! : anchor.current!,
        spaceBlock: block.current!,
        mini: mini.current
      },
      {
        still,
        calm,
        tools: () => tools.current,
        space: () => space.current,
        onNeed: what => (what === 'tools' ? askTools() : askSpace())
      }
    );
    director.current = made;
    return () => {
      director.current = null;
      made.destroy();
    };
  }, [still, calm, list, mini, askTools, askSpace]);

  // The wall is built from its features once: other features are another wall.
  useEffect(() => {
    if (still) return;
    let gone = false;
    const lose = () => {
      if (gone) return;
      gone = true;
      const below = block.current?.getBoundingClientRect().top ?? 0;
      const passed = stage.current && hero.current ? -hero.current.getBoundingClientRect().top : 0;
      if (below < window.innerHeight) kept.current = below;
      else if (passed > window.innerHeight / 2) kept.current = 'tools';
      const focus = document.activeElement;
      if (tools.current?.ready)
        chosen.current = {
          tool: tools.current.tool,
          focus: shows.current?.contains(focus) ? focus!.id : null
        };
      setLost(true);
    };
    /** A slow wall melts into the still page: the layout under it changes behind the pictures. */
    const melt = async () => {
      try {
        sessionStorage.setItem(SLOW_KEY, '1');
      } catch {
        // Only this visit will remember it.
      }
      let language;
      do {
        language = latest.current.language;
        const picture = new Image();
        picture.src = stillPicture(language);
        await Promise.race([
          picture.decode?.().catch(() => undefined),
          new Promise(done => setTimeout(done, PICTURE_MS))
        ]);
        if (gone) return;
      } while (language !== latest.current.language);
      if (!document.startViewTransition) return lose();
      const root = document.documentElement;
      root.dataset.hiveMelt = '';
      const transition = document.startViewTransition(() => flushSync(lose));
      transition.ready.catch(() => undefined);
      const done = () => {
        delete root.dataset.hiveMelt;
      };
      transition.finished.then(done, done);
    };
    const cancel = afterPaint(() => {
      import('./wall-scene').then(({ createScene }) => {
        if (gone) return;
        const scene = createScene({
          stage: stage.current!,
          canvas: canvas.current!,
          labels: labels.current!,
          copy: copy.current!,
          caps: latest.current.caps,
          small: window.innerWidth < SMALL,
          lang: () => latest.current.language,
          kind: cap => homeWords[latest.current.language][cap.open ? 'kindOpen' : 'kindSpace'],
          tools: () => tools.current,
          leads: cap => destinationOf(cap, latest.current.sections) !== null,
          onTravel: (cap, cell) => {
            const to = destinationOf(cap, latest.current.sections);
            if (to) director.current?.travel(to, cell);
          },
          onWake: wake,
          onFail: lose,
          onSlow: melt
        });
        if (scene) director.current?.setScene(scene);
        else lose();
      }, lose);
    });
    return () => {
      gone = true;
      cancel();
      director.current?.setScene(null);
    };
  }, [still, list, wake]);

  // Other words take another place, and the wall keeps clear of them.
  useEffect(() => director.current?.measure(), [language, list]);

  const light = (event: SyntheticEvent) => {
    const word = (event.target as Element).closest<HTMLElement>('[data-caps]');
    const byKey = event.type !== 'focus' || (event.target as Element).matches(':focus-visible');
    director.current?.filter(((byKey && word?.dataset.caps) || null) as WallFilter);
  };
  const unlight = () => director.current?.filter(null);

  const opened = (
    <div
      ref={shows}
      className="hive-shows"
      {...(still ? { id: 'tools', tabIndex: -1 } : undefined)}
    >
      {toolsNear && (
        <Tools ref={holdTools} id="hive-tools" tools={HOME_TOOLS} pinned={!still} onWake={wake} />
      )}
    </div>
  );

  return (
    <>
      <section
        ref={hero}
        className={`hive-hero${still ? ' is-still' : ''}`}
        aria-labelledby="public-home-title"
      >
        {!still && <div ref={anchor} id="tools" className="hive-anchor" tabIndex={-1} />}
        <div ref={stage} className="hive-stage">
          <img
            className="hive-poster"
            src={still ? stillPicture(language) : '/home/poster-soft.jpg'}
            alt=""
            draggable={false}
          />
          {/* Another wall gets another canvas: a used one keeps its old graphics context. */}
          <canvas
            key={`${still}:${list}`}
            ref={canvas}
            className="hive-wall-canvas"
            aria-hidden="true"
          />
          <div ref={shade} className="hive-shade" />
          <div ref={labels} className="hive-wall-labels" aria-hidden="true" />
          <div
            ref={copy}
            className="hive-copy"
            onPointerOver={light}
            onPointerLeave={unlight}
            onFocus={light}
            onBlur={unlight}
          >
            {children}
          </div>
          {!still && opened}
          <HiveList
            caps={caps}
            language={language}
            sections={sections}
            onOpen={to => director.current?.travel(to)}
          />
        </div>
      </section>
      {still && opened}
      <div ref={block} id="space" className="hive-space" tabIndex={-1}>
        {spaceNear && (
          <Space ref={holdSpace} id="hive-space" sections={sections} still={still} onWake={wake} />
        )}
      </div>
    </>
  );
}
