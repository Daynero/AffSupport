import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent
} from 'react';
import type { LucideIcon } from 'lucide-react';
import { Button, Modal } from '../../components/ui/index';
import { useI18n, type Language } from '../../i18n';
import { quietImport } from '../../lib/quiet-import';
import { LiveScene, type Scene } from '../../start/LiveScene';
import { useCalm } from '../../start/stage-clock';
import type { NewsItem } from './news';
import { newsWords } from './news-words';
import { withStyles } from './styles';
import { standPictures } from './stage';
import './stage.lazy.css';
import './whats-new.lazy.css';

export interface WhatsNewProps {
  version: string;
  items: readonly NewsItem[];
  /** Smaller news, said in a line at the end. */
  also: readonly Record<Language, string>[];
  hasSpace: boolean;
  onClose: () => void;
  onTry: (item: NewsItem) => void;
  /** Given while this computer still has the version before the news. */
  onUpdate?: () => void;
  /** What was pressed to open it. */
  returnFocus?: HTMLElement | null;
}

const STEPS: Readonly<Record<string, number>> = {
  ArrowDown: 1,
  PageDown: 1,
  ArrowUp: -1,
  PageUp: -1,
  Home: -Infinity,
  End: Infinity
};
/** A glide that has not moved for this long is over, wherever it stopped. */
const GLIDE_MS = 900;

/** The release as a list of live scenes: one plays at a time, the one the person stands at. */
export function WhatsNew({
  version,
  items,
  also,
  hasSpace,
  onClose,
  onTry,
  onUpdate,
  returnFocus
}: WhatsNewProps) {
  const { language } = useI18n();
  const w = newsWords[language];
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  /** The focus the screen gave the list itself is not shown: nobody has pressed a key yet. */
  const [fresh, setFresh] = useState(true);
  /** Where a press is taking the list; the items it passes on the way do not light up. */
  const goal = useRef<number | null>(null);
  const glide = useRef(0);
  const calm = useCalm();
  useLayoutEffect(standPictures, []);

  const sections = () => [...(list.current?.querySelectorAll<HTMLElement>('.wn-item') ?? [])];
  const settle = useCallback(() => {
    goal.current = null;
    window.clearTimeout(glide.current);
    const box = list.current;
    if (!box) return;
    const tops = sections().map(section => Math.abs(section.offsetTop - box.scrollTop));
    // At the very bottom it is the last one, even if it is too short to reach the top.
    const end = box.scrollTop > 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 2;
    setActive(end ? tops.length - 1 : Math.max(0, tops.indexOf(Math.min(...tops))));
  }, []);
  useEffect(() => () => window.clearTimeout(glide.current), []);
  useEffect(() => {
    const box = list.current;
    // A press during a glide ends that glide too, half-way: only the end at the goal counts.
    const ended = () => {
      const to = goal.current === null ? null : sections()[goal.current];
      if (box && to) {
        const top = Math.min(to.offsetTop, box.scrollHeight - box.clientHeight);
        if (Math.abs(top - box.scrollTop) > 2) return;
      }
      settle();
    };
    box?.addEventListener('scrollend', ended);
    return () => box?.removeEventListener('scrollend', ended);
  }, [settle]);
  const wait = () => {
    window.clearTimeout(glide.current);
    glide.current = window.setTimeout(settle, GLIDE_MS);
  };

  const go = (to: number) => {
    const next = Math.max(0, Math.min(items.length - 1, to));
    goal.current = next;
    setActive(next);
    sections()[next]?.scrollIntoView?.({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
    // The next Tab or Enter is about the news the person now looks at.
    sections()[next]?.focus({ preventScroll: true });
    wait();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // Space on a button is its press.
    const space = event.key === ' ' && !(event.target instanceof HTMLButtonElement);
    const step = space ? (event.shiftKey ? -1 : 1) : STEPS[event.key];
    if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
    const box = list.current;
    // Under the last scene there may be more to read than fits: the list itself scrolls to it and back.
    if (
      goal.current === null &&
      active === items.length - 1 &&
      box &&
      (step > 0
        ? box.scrollTop + box.clientHeight < box.scrollHeight - 2
        : box.scrollTop > (sections()[active]?.offsetTop ?? 0) + 2)
    )
      return;
    event.preventDefault();
    go((goal.current ?? active) + step);
  };

  const more = also.length > 0 && (
    <div className="wn-also">
      <b>{w.also}</b>
      {also.map(words => (
        <span key={words.en}>{words[language]}</span>
      ))}
    </div>
  );

  return (
    <Modal
      size="full"
      labelledBy={id}
      onClose={onClose}
      closeOnBackdrop={false}
      className="wn-screen"
      // It opens by itself: a key already on its way must not answer it.
      initialFocus=".wn-list"
      returnFocus={returnFocus}
    >
      <header className="wn-top">
        <h2 id={id}>
          {w.title} <span>Soty {version}</span>
        </h2>
        {onUpdate ? (
          <>
            <Button color="neutral" variant="ghost" size="lg" onClick={onClose}>
              {w.later}
            </Button>
            <Button color="primary" size="lg" onClick={onUpdate}>
              {w.update}
            </Button>
          </>
        ) : (
          <Button color="primary" size="lg" onClick={onClose}>
            {w.start}
          </Button>
        )}
      </header>
      <div
        ref={list}
        className={`wn-list${fresh ? ' is-fresh' : ''}`}
        role="region"
        aria-label={w.list}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onBlur={() => setFresh(false)}
        onScroll={() => {
          if (goal.current === null) settle();
          else wait();
        }}
        onWheel={() => {
          goal.current = null;
        }}
        onTouchMove={() => {
          goal.current = null;
        }}
      >
        {items.map((item, index) => (
          <section
            key={item.id}
            className={`wn-item${index === active ? ' is-active' : ''}`}
            aria-labelledby={`${id}-${item.id}`}
            tabIndex={-1}
          >
            <div className="wn-head">
              <h3 id={`${id}-${item.id}`}>{item.title[language]}</h3>
              {item.space && !hasSpace && <span className="wn-chip">{w.spaces}</span>}
              {!onUpdate && (
                <Button
                  color="neutral"
                  variant="outline"
                  size="lg"
                  aria-label={`${w.try}: ${item.title[language]}`}
                  onClick={() => onTry(item)}
                >
                  {w.try}
                </Button>
              )}
            </div>
            <NewsStage item={item} play={index === active} />
            {index === items.length - 1 && more}
          </section>
        ))}
        {items.length === 0 && more}
      </div>
      <nav className="wn-dots" aria-label={w.dots}>
        {items.map((item, index) => (
          <button
            key={item.id}
            type="button"
            aria-label={item.title[language]}
            aria-current={index === active || undefined}
            onClick={() => go(index)}
          />
        ))}
      </nav>
    </Modal>
  );
}

/** A scene's code is fetched a screen before it comes into view. */
function NewsStage({ item, play }: { item: NewsItem; play: boolean }) {
  const { language } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [scene, setScene] = useState<Scene | 'missing' | null>(item.scene ? null : 'missing');

  useEffect(() => {
    const element = box.current;
    if (!element || typeof IntersectionObserver === 'undefined') return setNear(true);
    const watcher = new IntersectionObserver(
      entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        setNear(true);
        watcher.disconnect();
      },
      { root: element.closest('.wn-list'), rootMargin: '100% 0px' }
    );
    watcher.observe(element);
    return () => watcher.disconnect();
  }, []);

  useEffect(() => {
    if (!near || !item.scene) return;
    let gone = false;
    withStyles(item.id, () => quietImport(item.scene!))
      .then(module => gone || setScene(module.default(language)))
      .catch(() => gone || setScene('missing'));
    return () => {
      gone = true;
    };
  }, [item, language, near]);

  return (
    // The title above has said it: to a screen reader a drawing without words adds nothing.
    <div ref={box} className="wn-stage" aria-hidden="true">
      {scene === 'missing' ? (
        <Hive icon={item.icon} />
      ) : (
        scene && <LiveScene scene={scene} label={item.title[language]} play={play} />
      )}
    </div>
  );
}

/** Soty's own cell in place of a scene. */
function Hive({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <div className="wn-hive">
      <svg viewBox="-60 -70 120 140">
        <path d="M0-62l54 31v62L0 62l-54-31v-62z" strokeWidth="10" strokeLinejoin="round" />
      </svg>
      <Icon strokeWidth={1.75} />
    </div>
  );
}
