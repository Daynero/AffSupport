import type { HiveCapId } from '../caps';
import { COLOR, radial, vertical, wash } from './scene-kit';
import { spaceScenes } from './scenes-space';
import { toolScenes, type Scene } from './scenes-tools';

export type { Scene } from './scenes-tools';

/** Where a picture rests when nothing plays: the calm finished state. */
export const REST = 0.84;

/** The picture of every feature. */
export const SCENES: Readonly<Record<HiveCapId, Scene>> = { ...toolScenes, ...spaceScenes };

/** A cell with no feature: dark glass, soft light from above and a small honeycomb. */
export const quietScene: Scene = (_t, back, front) => {
  wash(back, COLOR.floor);
  const light = ['rgba(92,70,150,.55)', 'rgba(60,46,104,.22)', 'rgba(40,30,70,0)'];
  wash(back, radial(back, -0.15, -1.05, 1.5, ...light));
  for (let i = 0; i < 7; i++) {
    const angle = ((i - 1) * Math.PI) / 3;
    const X = i ? Math.cos(angle) * 0.44 : 0;
    const Y = i ? Math.sin(angle) * 0.44 : 0;
    front.beginPath();
    for (let k = 0; k < 6; k++) {
      const corner = (k * Math.PI) / 3;
      front.lineTo(X + Math.sin(corner) * 0.225, Y + Math.cos(corner) * 0.225);
    }
    front.closePath();
    front.lineWidth = 0.022;
    front.strokeStyle = i ? COLOR.honey : '#ffd98a';
    front.globalAlpha = i ? 0.22 + (i % 3) * 0.16 : 1;
    if (i === 0 || i === 2 || i === 5) {
      front.fillStyle = vertical(front, Y - 0.22, Y + 0.22, '#ffd166', '#e8890c');
      front.fill();
    }
    front.stroke();
    front.globalAlpha = 1;
  }
};
