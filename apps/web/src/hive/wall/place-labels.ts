import type { HiveLang } from '../caps';
import type { Projection, WallCamera } from './camera';
import { createStepBudget, type LabelFitter } from './label-type';
import type { WallLabels } from './labels';
import { clamp, mix } from './math';
import type { WallCell } from './types';

/** Where a label hangs below its cell's centre, and how wide it may be, in cell radii. */
const DROP = 0.455;
const SPAN = 1.44;

export interface LabelFrame {
  cam: WallCamera;
  projection: Projection;
  lang: HiveLang;
  /** Radius from which labels appear. */
  minRadius: number;
  /** Visible cells, nearest first, with how far each stands out of the plane. */
  cells: readonly (WallCell & { readonly relief: number })[];
  mask: (cell: WallCell) => number;
}

/** A risen cell on the screen: it covers the labels behind it. */
interface Cover {
  cell: WallCell;
  x: number;
  y: number;
  radius: number;
  strength: number;
}

function covers({ cells, projection }: LabelFrame): Cover[] {
  const { width, height } = projection;
  const onScreen = (u: number, v: number, z: number) => {
    const [x, y] = projection.project(u, v, z);
    return [(width / 2) * (x + 1), (height / 2) * (1 - y)];
  };
  return cells
    .filter(cell => cell.state.lift > 0.03)
    .map(cell => {
      const { lift, big } = cell.state;
      const [x, y] = onScreen(cell.u, cell.v, lift);
      const [topX, topY] = onScreen(cell.u, cell.v + 1 + big, lift);
      const radius = Math.hypot(topX - x, topY - y) * 0.98;
      return { cell, x, y, radius, strength: clamp(lift * 6) };
    });
}

/** Lays the names on the glass: each is a flat element carried by the wall's own perspective. */
export function placeLabels(frame: LabelFrame, labels: WallLabels, fitter: LabelFitter): void {
  const { cam, projection, lang } = frame;
  const { matrix: m, width, height } = projection;
  const risen = covers(frame);
  const chooseStep = createStepBudget();
  // Rows of the matrix from the wall to screen pixels.
  const toX = (i: number) => (width / 2) * (m[i * 4] + m[i * 4 + 3]);
  const toY = (i: number) => (height / 2) * (m[i * 4 + 3] - m[i * 4 + 1]);
  const toW = (i: number) => m[i * 4 + 3];

  for (const cell of frame.cells) {
    const { cap, state, radius, distance } = cell;
    if (!cap) continue;
    const name = cap[lang];
    const size = clamp(radius * 0.135 * clamp(15.5 / name.length, 0.84, 1), 12.5, 40);
    const alpha =
      clamp((radius - frame.minRadius) / 9) * frame.mask(cell) * mix(1, 0.25, state.dim);
    if (alpha < 0.02) continue;
    const label = labels.take(cell.key, cap, lang);
    const grown = 1 + state.big;
    const step = chooseStep(label.step, size);
    label.setStep(step);

    // Units of the wall in one pixel of the label.
    const scale = grown / (step / (size / radius));
    const origin = [cell.u, cell.v - DROP * grown, state.lift + cell.relief + 0.01];
    const at = (row: (i: number) => number) =>
      row(0) * origin[0] + row(1) * origin[1] + row(2) * origin[2] + row(3);
    const w = at(toW);
    const left = at(toX);
    const top = at(toY);
    const matrix = [
      ...[toX(0) * scale, toY(0) * scale, 0, toW(0) * scale],
      ...[-toX(1) * scale, -toY(1) * scale, 0, -toW(1) * scale],
      ...[0, 0, 1, 0],
      ...[left, top, 0, w]
    ];
    const numbers = matrix.map(value => (value / w).toFixed(7)).join();
    label.setTransform(`matrix3d(${numbers}) translate(-50%,0)`);

    // A risen cell in front hides the label, with a soft edge along its own hexagon.
    let shown = 1;
    for (const cover of risen) {
      if (cover.cell === cell) continue;
      const halfWidth = name.length * size * 0.27;
      const dx = Math.max(0, Math.abs(left / w - cover.x) - halfWidth);
      const dy = Math.max(0, Math.abs(top / w + size * 0.6 - cover.y) - size * 0.6);
      const reach = Math.max(dx / 0.866, dy + dx * 0.577);
      const covered = clamp((cover.radius - reach) / (cover.radius * 0.08));
      shown = Math.min(shown, 1 - cover.strength * covered);
    }

    const em = Math.round(((SPAN * grown) / (scale * step)) * 10) / 10;
    label.setWidth(...fitter.wrap(name, em));
    const fog = clamp(1.6 - (distance - cam.fog[0]) / cam.fog[1]);
    label.setOpacity((alpha * shown * fog).toFixed(3));
    const note = clamp((radius - 106) / 14) * (cap.open ? 1 : clamp(state.lift * 5 - 0.4));
    label.setNoteOpacity(note.toFixed(2));
    // Only risen cells overlap others; the rest of the labels never meet.
    label.setOrder(state.lift > 0.1 ? 1500 - Math.round(distance * 10) : 1);
  }
  labels.endFrame();
}
