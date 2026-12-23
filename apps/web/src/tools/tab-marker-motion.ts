import { motionToken } from './pane-motion';

/** Where the marker stands on the strip; `mid` is its horizontal centre. */
export interface MarkerPose {
  mid: number;
  width: number;
  height: number;
}

/** The ring of the resting marker is an inset shadow this wide (tool-deck.css). */
const RING_PX = 1;
/** Straight pieces between samples; the curve itself lives in `markerPose`. */
const SAMPLES = 30;
/** The peak of 20x(1−x)³, so that `speed` runs from 0 to 1 and back. */
const PEAK = 2.11;

export interface MarkerFeel {
  /** The longest stretch, and the share of the way it takes on a short one. */
  stretchMax: number;
  stretch: number;
  /** How much of the height goes at full speed, and the way that takes it in full. */
  squash: number;
  squashOver: number;
}

export function markerFeel(): MarkerFeel {
  return {
    stretchMax: motionToken('--tab-stretch-max'),
    stretch: motionToken('--tab-stretch'),
    squash: motionToken('--tab-squash'),
    squashOver: motionToken('--tab-squash-over')
  };
}

/**
 * The marker at `x` (0–1) of its way: it leaves, is drawn out by its speed, and comes to
 * rest without passing its place.
 */
export function markerPose(
  from: MarkerPose,
  to: MarkerPose,
  x: number,
  feel: MarkerFeel
): MarkerPose {
  const way = 1 - (1 - x) ** 4 * (1 + 4 * x);
  const speed = (20 * x * (1 - x) ** 3) / PEAK;
  const far = Math.abs(to.mid - from.mid);
  const reach = feel.squashOver > 0 ? Math.min(1, far / feel.squashOver) : 1;
  return {
    mid: from.mid + (to.mid - from.mid) * way,
    width:
      from.width +
      (to.width - from.width) * way +
      Math.min(feel.stretchMax, far * feel.stretch) * speed,
    height: (from.height + (to.height - from.height) * way) * (1 - feel.squash * speed * reach)
  };
}

function roundedBox(pose: MarkerPose, origin: number, line: number, radius: number, inset: number) {
  const w = Math.max(0, pose.width - inset * 2);
  const h = Math.max(0, pose.height - inset * 2);
  const r = Math.min(Math.max(0, radius - inset), w / 2, h / 2);
  const left = pose.mid - pose.width / 2 + inset - origin;
  const top = line - pose.height / 2 + inset;
  const n = (value: number) => value.toFixed(2);
  const arc = (x: number, y: number) => `A${n(r)} ${n(r)} 0 0 1 ${n(x)} ${n(y)}`;
  return (
    `M${n(left + r)} ${n(top)}L${n(left + w - r)} ${n(top)}${arc(left + w, top + r)}` +
    `L${n(left + w)} ${n(top + h - r)}${arc(left + w - r, top + h)}` +
    `L${n(left + r)} ${n(top + h)}${arc(left, top + h - r)}` +
    `L${n(left)} ${n(top + r)}${arc(left + r, top)}Z`
  );
}

export interface MarkerMove {
  /** Where the marker is drawn right now. */
  pose: () => MarkerPose;
  stop: () => void;
}

/**
 * Draws the move on `trail` while the marker itself waits, hidden, at its new place.
 *
 * Scaling the marker would bend its corners and its ring, and animating its box would lay
 * the page out every frame. So the trail covers the whole way once, and what moves is the
 * outline it is cut to: the fill by the marker's shape, the ring by that shape less its inside.
 */
export function moveMarker(input: {
  marker: HTMLElement;
  trail: HTMLElement;
  from: MarkerPose;
  to: MarkerPose;
  /** The strip's own width: the trail must not widen what the strip can scroll. */
  limit: number;
  duration: number;
}): MarkerMove | null {
  const { marker, trail, from, to, limit, duration } = input;
  const [fill, ring] = trail.children;
  if (!fill || !ring || !(duration > 0) || typeof fill.animate !== 'function') return null;
  const feel = markerFeel();
  const poses = Array.from({ length: SAMPLES + 1 }, (_, step) =>
    markerPose(from, to, step / SAMPLES, feel)
  );
  const left = Math.max(0, Math.min(...poses.map(pose => pose.mid - pose.width / 2)));
  const right = Math.min(limit, Math.max(...poses.map(pose => pose.mid + pose.width / 2)));
  trail.style.left = `${left}px`;
  trail.style.width = `${right - left}px`;
  const line = to.height / 2;
  const radius = Number.parseFloat(getComputedStyle(marker).borderTopLeftRadius) || 0;
  const outline = (pose: MarkerPose, inset: number) => roundedBox(pose, left, line, radius, inset);
  trail.hidden = false;
  marker.classList.add('is-travelling');
  const timing = { duration, easing: 'linear', fill: 'both' } as const;
  const running = fill.animate(
    poses.map(pose => ({ clipPath: `path("${outline(pose, 0)}")` })),
    timing
  );
  const edge = ring.animate(
    poses.map(pose => ({
      clipPath: `path(evenodd, "${outline(pose, 0)}${outline(pose, RING_PX)}")`
    })),
    timing
  );
  let over = false;
  const stop = () => {
    if (over) return;
    over = true;
    running.cancel();
    edge.cancel();
    trail.hidden = true;
    marker.classList.remove('is-travelling');
  };
  running.finished.then(stop, () => {});
  return {
    pose: () =>
      over
        ? to
        : markerPose(from, to, Math.min(1, Number(running.currentTime ?? 0) / duration), feel),
    stop
  };
}
