/**
 * 094: чарунки that were just given, on their way into the balance. Cells rise from what earned
 * them and fly into the counter; it counts up as each arrives and nods. The counter is the
 * header's own; where that one is not seen (a phone, an open window over it) one like it comes
 * for the moment and leaves.
 *
 * It starts only on the database's answer, once an answer, waits for a full-screen video to
 * close, and never takes a press or the focus. Reduced motion: the number changes, nothing flies.
 */
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { AiCreditsStatus } from '@video-compressor/shared';
import { CreditIcon } from '../components/icons.js';
import { StatusPill } from '../components/ui/index.js';
import { creditsCountKey, useI18n } from '../i18n';
import { prefersReducedMotion } from '../lib/navigation';
import { privateCacheActorEpoch } from '../team/private-cache-scope';
import { landCredits, setCredits, useCredits } from './store';
import './reward-scene.css';

/** More cells than this are not seen one by one. */
const CELLS = 8;
const STAGGER_MS = 70;
/** How long a borrowed counter stays once everything is in. */
const STAY_MS = 1_600;

interface Scene {
  id: number;
  given: number;
  total: number;
  /** The borrowed counter is on the screen. */
  own: boolean;
}

let scene: Scene | null = null;
let stages = 0;
let runs = 0;
let queue: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();

function show(next: Scene | null) {
  scene = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
function milliseconds(name: string, fallback: number): number {
  const raw = token(name);
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return fallback;
  return raw.endsWith('ms') ? value : value * 1000;
}

/** Whether a person sees the element now: on the screen, and nothing lies over it. */
export function seen(element: Element | null | undefined): element is HTMLElement {
  if (!(element instanceof HTMLElement) || !element.isConnected) return false;
  const { left, top, width, height } = element.getBoundingClientRect();
  if (!width || !height) return false;
  const x = left + width / 2;
  const y = top + height / 2;
  const on = document.elementFromPoint(x, y);
  if (!on || element.contains(on)) return !!on;
  if (!on.contains(element)) return false;
  // Something it stands in answers for it: not when it is scrolled out of a list between them.
  for (let box = element.parentElement; box && box !== on; box = box.parentElement) {
    if (getComputedStyle(box).overflowY === 'visible') continue;
    const edge = box.getBoundingClientRect();
    if (y < edge.top || y > edge.bottom || x < edge.left || x > edge.right) return false;
  }
  return true;
}

/** Somebody is looking at the page, not at a video on the whole screen. */
async function watched(): Promise<void> {
  while (document.visibilityState === 'hidden' || document.fullscreenElement)
    await new Promise<void>(resolve => {
      const go = () => {
        document.removeEventListener('visibilitychange', go);
        document.removeEventListener('fullscreenchange', go);
        resolve();
      };
      document.addEventListener('visibilitychange', go);
      document.addEventListener('fullscreenchange', go);
    });
}

const middle = (box: DOMRect) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 });

/** One cell: up out of its place, a breath, and along an arc into the counter. */
function fly(index: number, from: DOMRect, to: DOMRect, duration: number): Animation {
  const cell = document.createElement('i');
  cell.className = 'reward-cell';
  cell.setAttribute('aria-hidden', 'true');
  document.body.append(cell);
  const start = middle(from);
  const end = middle(to);
  // The cells open like a comb round the place they leave: one in the middle, six about it.
  const turn = index * 1.05 - 1.6;
  const reach = index === 0 ? 0 : 24 + (index % 3) * 7;
  const open = { x: start.x + Math.cos(turn) * reach, y: start.y - 14 + Math.sin(turn) * reach };
  // The arc bows to the side, each cell on its own line.
  const bow = (index % 2 ? 1 : -1) * (30 + index * 6);
  const bend = { x: (open.x + end.x) / 2 + bow, y: Math.min(open.y, end.y) - 28 + index * 5 };
  const at = (x: number, y: number, scale: number) =>
    `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${scale})`;
  const frames: Keyframe[] = [
    { transform: at(start.x, start.y, 0.2), opacity: 0, offset: 0, easing: 'ease-out' },
    { transform: at(open.x, open.y, 1), opacity: 1, offset: 0.26, easing: 'linear' }
  ];
  const STEPS = 12;
  for (let step = 1; step <= STEPS; step++) {
    const way = step / STEPS;
    // Slow to leave, quick to arrive.
    const t = way * way * (3 - 2 * way);
    const x = (1 - t) ** 2 * open.x + 2 * (1 - t) * t * bend.x + t ** 2 * end.x;
    const y = (1 - t) ** 2 * open.y + 2 * (1 - t) * t * bend.y + t ** 2 * end.y;
    frames.push({
      transform: at(x, y, 1 - 0.55 * t),
      opacity: step === STEPS ? 0 : 1,
      offset: 0.3 + 0.7 * way
    });
  }
  const flight = cell.animate(frames, { duration, delay: index * STAGGER_MS, fill: 'both' });
  const remove = () => cell.remove();
  flight.finished.then(remove, remove);
  return flight;
}

function nod(counter: HTMLElement) {
  counter.animate([{ scale: '1' }, { scale: '1.08', offset: 0.35 }, { scale: '1' }], {
    duration: milliseconds('--motion-spring', 450),
    easing: token('--ease-soft-out') || 'ease-out'
  });
}

const headerCounter = () =>
  [...document.querySelectorAll('.credits-chip:not(.is-reward)')].find(seen) ?? null;

async function play(
  status: AiCreditsStatus,
  given: number,
  from: () => Element | null,
  land: (upTo: number) => void
) {
  const id = ++runs;
  const own = !headerCounter() && stages > 0;
  show({ id, given, total: status.available, own });
  await nextFrame();
  await nextFrame();
  if (own) await pause(milliseconds('--motion-base', 220));
  const counter = own
    ? document.querySelector<HTMLElement>('.reward-counter .credits-chip')
    : headerCounter();
  const source = from();
  const calm = prefersReducedMotion() || typeof Element.prototype.animate !== 'function';
  if (!calm && counter && seen(source)) {
    const box = source.getBoundingClientRect();
    const mark = (counter.querySelector('.ui-pill-mark') ?? counter).getBoundingClientRect();
    const cells = Math.min(CELLS, given);
    const duration = milliseconds('--motion-progress', 750) * 1.4;
    await Promise.all(
      Array.from({ length: cells }, async (_, index) => {
        await fly(index, box, mark, duration).finished.catch(() => undefined);
        land(Math.round((given * (index + 1)) / cells));
        if (index === 0 || index === cells - 1) nod(counter);
      })
    );
  }
  land(given);
  if (own) await pause(STAY_MS);
  if (scene?.id === id) show({ ...scene, own: false });
}

/**
 * `given` чарунки came: `status` is the balance with them, `from` finds what earned them at the
 * moment they leave. One scene after another.
 */
export function playReward(
  status: AiCreditsStatus,
  given: number,
  from: () => Element | null
): Promise<void> {
  const person = privateCacheActorEpoch();
  const mine = () => privateCacheActorEpoch() === person;
  let landed = 0;
  const land = (upTo: number) => {
    if (upTo <= landed || !mine()) return;
    landCredits(upTo - landed);
    landed = upTo;
  };
  // The balance is the server's from now on, whoever else spends or reads it meanwhile.
  setCredits(status, given);
  queue = queue
    .then(watched)
    .then(() => (mine() ? play(status, given, from, land) : undefined))
    .catch(() => undefined)
    .then(() => land(given));
  return queue;
}

/**
 * What the scene needs from whoever may start it: the borrowed counter, over the window it
 * stands in, and one line for a screen reader.
 */
export function RewardStage() {
  const { t, language } = useI18n();
  const current = useSyncExternalStore(
    subscribe,
    () => scene,
    () => scene
  );
  const first = useRef(scene?.id ?? 0);
  const place = useRef<HTMLSpanElement>(null);
  const counter = useRef<HTMLDivElement>(null);
  const { status } = useCredits(false);
  useEffect(() => {
    stages++;
    return () => {
      stages--;
    };
  }, []);
  const own = current?.own === true;
  useLayoutEffect(() => {
    const window_ = place.current?.closest('[role="dialog"]')?.getBoundingClientRect();
    if (!own || !counter.current || !window_) return;
    // Above the window where there is room, else on its upper edge.
    const { offsetHeight: height } = counter.current;
    const above = window_.top - height - 12;
    counter.current.style.top = `${above > 8 ? above : Math.max(8, window_.top + 12)}px`;
    counter.current.style.left = `${window_.left + window_.width / 2}px`;
  }, [own]);
  const spoken = current && current.id > first.current ? current : null;
  const count = (value: number) => t(creditsCountKey(language, value), { count: value });
  return (
    <>
      <span ref={place} className="visually-hidden" role="status">
        {spoken ? `+${count(spoken.given)}. ${t('creditsTitle')}: ${spoken.total}` : ''}
      </span>
      {createPortal(
        <div
          ref={counter}
          className={own ? 'reward-counter is-shown' : 'reward-counter'}
          aria-hidden="true"
          inert
          data-pill-row=""
        >
          <StatusPill
            className="credits-chip is-reward"
            mark={{ id: 'cell', node: <CreditIcon size={19} /> }}
            label=""
          >
            {status ? count(status.available) : ''}
          </StatusPill>
        </div>,
        document.body
      )}
    </>
  );
}
