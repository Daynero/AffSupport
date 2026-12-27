import '../styles/hive-wall.lazy.css';
import type { HiveCap, HiveCapId, HiveLang } from './caps';
import { isTool } from './destinations';
import { isTall, poses } from './pose';
import { createSharpness } from './sharpness';
import { clamp, ease, mix, put } from './show/motion';
import type { Cell, StageHandle } from './show/stage';
import { createWall } from './wall/create-wall';
import type { WallCell } from './wall/types';
import { createPlay, type PlayState, type WallFilter } from './wall-play';

export interface SceneOptions {
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  labels: HTMLElement;
  /** The page's own words over the wall: names and live cells keep clear of them. */
  copy: HTMLElement;
  caps: readonly HiveCap[];
  small: boolean;
  lang: () => HiveLang;
  kind: (cap: HiveCap) => string;
  /** The tools' shows, once their code is here. */
  tools: () => StageHandle | null;
  /** Whether a press on this feature leads anywhere. */
  leads: (cap: HiveCapId) => boolean;
  onTravel: (cap: HiveCapId, cell: Cell) => void;
  onWake: () => void;
  onFail: (error: Error) => void;
  /** The machine cannot carry the wall. Said once; the wall goes on until it is taken away. */
  onSlow: () => void;
}

export interface WallScene {
  /** True while pictures or shaders are still to come. */
  readonly pending: boolean;
  /** The cell that opens into a show, as it stood in the last frame. */
  readonly cell: Cell | null;
  /**
   * Draws a frame. `raw` is its real length in milliseconds, or null when the frame was held back
   * on purpose and says nothing about the machine; `approach` turns the wall to face
   * the reader and `open` brings the chosen cell close, both 0…1.
   */
  draw(seconds: number, dt: number, raw: number | null, approach: number, open: number): void;
  /** Reads the sizes again. */
  measure(): void;
  filter(kind: WallFilter): void;
  /** Lets the next opening choose its cell anew. */
  forget(): void;
  dispose(): void;
}

const DRAG_PX = 190;
const MOVED = 0.06;

/**
 * The wall with its camera, pointer and live cells. It draws only when the director asks for a
 * frame; null where there can be no wall.
 */
export function createScene(options: SceneOptions): WallScene | null {
  const { stage, canvas, labels, copy, small, tools, leads, onWake } = options;
  const state: PlayState = { time: 0, approach: 0, hover: null, hoverSince: 0, filter: null };
  let pose = poses(1, 1);
  let boxes: Array<readonly [left: number, top: number, right: number, bottom: number]> = [];
  let open = 0;
  let chosen: { col: number; row: number; key: string; cell: Cell } | null = null;
  let drift = 0;
  let speed = 1;
  /** The pointer, −1…1 from the middle: where it is and where the camera has followed it to. */
  let aimX = 0;
  let aimY = 0;
  let nearX = 0;
  let nearY = 0;
  let pointer: readonly [x: number, y: number] | null = null;
  let dragging: number | null = null;
  let dragged = 0;
  let nextDpr: number | null = null;
  let slow = false;

  /** 0 — the cell is under the page's words, 1 — it is clear of them. */
  const mask = (cell: WallCell) => {
    let free = 1;
    for (const [left, top, right, bottom] of boxes) {
      const half = cell.radius * 0.5;
      const dx = Math.max(left - cell.x, 0, cell.x - right);
      const dy = Math.max(top - cell.y - half, 0, cell.y + half - bottom);
      free = Math.min(free, clamp((Math.hypot(dx, dy) - cell.radius * 0.6) / 90));
    }
    const [width, height] = wall!.size;
    const side = isTall(width, height)
      ? 1
      : mix(0.6, 1, ease((cell.x - width * 0.3) / (width * 0.26)));
    const underBar = clamp((cell.y - 44) / 56);
    return Math.min(mix(free * side, 1, ease((state.approach - 0.24) * 1.8)), underBar);
  };

  const wall = createWall(canvas, labels, {
    stage,
    caps: options.caps,
    lang: options.lang,
    kind: options.kind,
    small,
    labelMask: mask,
    labelMin: () => mix(96, 66, ease(state.approach * 2.2)),
    onFail: options.onFail
  });
  if (!wall) return null;

  const play = createPlay({ state, rest: wall.REST, small, mask });
  const sharpest = Math.min(window.devicePixelRatio || 1, 2);
  const sharpness = createSharpness(sharpest, () => {
    const [width, height] = wall.size;
    return Math.min(1.3, Math.max(0.75, Math.sqrt(2.4e6 / (width * height))));
  });
  wall.dpr = sharpest;
  /**
   * Its message is the first task after a frame, so it comes when the main thread is free again:
   * the time until then counts the styles, the layout and the layers too.
   */
  const afterFrame = new MessageChannel();
  let frameFrom = 0;
  afterFrame.port1.onmessage = () => sharpness.busy(performance.now() - frameFrom);

  const measure = () => {
    wall.resize();
    pose = poses(...wall.size);
    const box = stage.getBoundingClientRect();
    boxes = [...copy.children].map(child => {
      const rect = child.getBoundingClientRect();
      return [
        rect.left - box.left,
        rect.top - box.top,
        rect.right - box.left,
        rect.bottom - box.top
      ] as const;
    });
  };

  const placeOf = ({ x, y, radius }: WallCell): Cell => ({ x, y, rp: radius });

  /**
   * The cell that opens. The first time it is a tool near the middle, and its show follows it;
   * later it is the cell of the show a person left open.
   */
  const choose = (): WallCell | undefined => {
    const [width, height] = wall.size;
    const far = (cell: WallCell) =>
      Math.hypot((cell.x - width / 2) / width, (cell.y - height / 2) / height);
    const named = wall.cells.filter(cell => cell.cap).sort((a, b) => far(a) - far(b));
    const shows = tools();
    if (shows?.ready) return named.find(cell => cell.cap!.id === shows.tool) ?? named[0];
    const inside = named.filter(
      ({ cap, x, y }) =>
        isTool(cap!.id) &&
        x > width * 0.08 &&
        x < width * 0.92 &&
        y > height * 0.14 &&
        y < height * 0.9
    );
    const cell = inside.find(({ cap }) => cap!.id === 'compress') ?? inside[0];
    const id = cell?.cap?.id;
    shows?.pick(id && isTool(id) ? id : 'compress');
    return cell ?? named[0];
  };

  const moveCamera = (dt: number) => {
    const { time, approach, hover, filter } = state;
    const share = ease(approach);
    const { away, facing } = pose;
    const { cam } = wall;
    const follow = 1 - Math.exp(-dt * 3.2);
    nearX = mix(nearX, aimX, follow);
    nearY = mix(nearY, aimY, follow);
    speed = open > 0 ? 0 : mix(speed, hover || filter ? 0.12 : 1, 1 - Math.exp(-dt * 2.5));
    drift += dt * speed * 0.085 * mix(1, 0.6, share);
    cam.lit = share;
    for (const key of ['yaw', 'pitch', 'roll', 'dist', 'fov', 'ox', 'oy'] as const)
      cam[key] = mix(away[key], facing[key], share);
    cam.fog = [
      mix(away.fog[0], facing.fog[0], share),
      mix(away.fog[1], facing.fog[1], share),
      mix(away.fog[2], facing.fog[2], share)
    ];
    cam.u = mix(away.u, facing.u, share) + drift + nearX * 0.16;
    cam.v = mix(away.v, facing.v, share) - nearY * 0.1;
    if (open > 0) {
      if (!chosen) {
        const cell = choose();
        if (cell) chosen = { col: cell.col, row: cell.row, key: cell.key, cell: placeOf(cell) };
      }
      if (chosen) {
        const [u, v] = wall.center(chosen.col, chosen.row);
        const closer = ease(open * 1.15);
        cam.u = mix(cam.u, u, closer * 0.9);
        cam.v = mix(cam.v, v, closer * 0.9);
        cam.dist *= mix(1, 0.56, closer);
      }
    }
    cam.yaw += nearX * 0.055 + Math.sin(time * 0.13) * 0.012;
    cam.pitch += Math.sin(time * 0.17 + 1) * 0.008 - nearY * 0.045;
  };

  const lookUnderPointer = () => {
    if (!pointer || open > 0) {
      state.hover = null;
      return;
    }
    let found: WallCell | undefined;
    if (wall.cells.length && dragging === null) {
      const [col, row] = wall.cellAt(...wall.pick(pointer[0], pointer[1], 0.1));
      found = wall.cells.find(cell => cell.col === col && cell.row === row);
    }
    const live = found?.cap && found.radius > 34 && mask(found) > 0.3 ? found : null;
    const key = live?.key ?? null;
    if (key !== state.hover) state.hoverSince = state.time;
    state.hover = key;
    put(stage, 'cursor', live?.cap && leads(live.cap.id) ? 'pointer' : '');
  };

  const at = (event: MouseEvent): [number, number] => {
    const box = stage.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  };
  /**
   * What stands over the wall is not the wall: the page's own words and the opened shows, whose
   * presses come here too. `open` alone cannot tell: a jump right into the shows ends the drawing
   * that would have set it.
   */
  const offWall = (event: Event) =>
    event.target instanceof Element &&
    ![stage, canvas, labels, copy].includes(event.target as HTMLElement);

  const move = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    const [width, height] = wall.size;
    const point = at(event);
    aimX = (point[0] / width) * 2 - 1;
    aimY = (point[1] / height) * 2 - 1;
    pointer = offWall(event) ? null : point;
    if (dragging !== null) {
      const by = (point[0] - dragging) / DRAG_PX;
      drift -= by;
      dragged += Math.abs(by);
      dragging = point[0];
    }
    onWake();
  };
  const leave = () => {
    pointer = null;
    aimX = aimY = 0;
    dragging = null;
    onWake();
  };
  const down = (event: PointerEvent) => {
    dragged = 0;
    if (!open && event.pointerType !== 'touch' && !offWall(event)) dragging = at(event)[0];
  };
  const up = () => {
    dragging = null;
  };
  const click = (event: MouseEvent) => {
    if (open > 0 || dragged > MOVED || offWall(event)) return;
    const [col, row] = wall.cellAt(...wall.pick(...at(event), 0.1));
    const cap = wall.capAt(col, row);
    if (!cap || !leads(cap.id)) return;
    const cell = wall.cells.find(other => other.col === col && other.row === row);
    const [width, height] = wall.size;
    options.onTravel(cap.id, cell ? placeOf(cell) : { x: width / 2, y: height / 2, rp: 100 });
  };
  stage.addEventListener('pointermove', move);
  stage.addEventListener('pointerleave', leave);
  stage.addEventListener('pointerdown', down);
  stage.addEventListener('click', click);
  window.addEventListener('pointerup', up);

  measure();

  return {
    get pending() {
      return wall.pending > 0;
    },
    get cell() {
      return chosen?.cell ?? null;
    },
    draw(seconds, dt, raw, approach, opened) {
      if (nextDpr !== null) {
        wall.dpr = nextDpr;
        wall.resize(true);
        nextDpr = null;
      }
      if (raw !== null) {
        frameFrom = performance.now();
        afterFrame.port2.postMessage(0);
      }
      state.time = seconds;
      state.approach = approach;
      open = opened;
      if (!open) chosen = null;
      moveCamera(dt);
      lookUnderPointer();
      if (!open) play.direct(wall.cells, wall.size);
      wall.draw(seconds, dt, play.actor);
      play.endFrame();
      if (chosen) {
        const { key } = chosen;
        const now = wall.cells.find(cell => cell.key === key);
        if (now) chosen.cell = placeOf(now);
      }
      if (raw === null) return;
      nextDpr = sharpness.frame(raw, wall.dpr, wall.pending > 0);
      if (sharpness.hopeless && !slow) {
        slow = true;
        options.onSlow();
      }
    },
    measure,
    filter(kind) {
      state.filter = kind;
    },
    forget() {
      chosen = null;
    },
    dispose() {
      stage.removeEventListener('pointermove', move);
      stage.removeEventListener('pointerleave', leave);
      stage.removeEventListener('pointerdown', down);
      stage.removeEventListener('click', click);
      window.removeEventListener('pointerup', up);
      put(stage, 'cursor', '');
      afterFrame.port1.close();
      wall.dispose();
    }
  };
}
