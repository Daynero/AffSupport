import { clamp, ease, easeOut, mix } from './math';
import {
  COLOR,
  backdrop,
  badge,
  bed,
  box,
  card,
  chip,
  clip,
  clipped,
  disc,
  during,
  faded,
  hexagon,
  landing,
  line,
  placed,
  playMark,
  radial,
  ring,
  roundRect,
  still,
  stroke,
  text,
  textWidth,
  tick,
  vertical,
  wash,
  type Ctx
} from './scene-kit';
import type { Scene } from './scenes-tools';
import type { StillName } from './stills';

/** A comb medal: bright rim, dark core, an edge of light. */
function medal(
  x: Ctx,
  X: number,
  Y: number,
  r: number,
  [light, dark]: readonly [string, string],
  glow = 0
): void {
  x.save();
  if (glow) {
    x.shadowColor = light;
    x.shadowBlur = 22 * glow;
  }
  hexagon(x, X, Y, r);
  x.fillStyle = vertical(x, Y - r, Y + r, light, dark);
  x.fill();
  x.restore();
  hexagon(x, X, Y, r * 0.74);
  x.fillStyle = vertical(x, Y - r, Y + r, dark, light);
  x.fill();
  hexagon(x, X, Y, r * 0.74);
  x.strokeStyle = 'rgba(255,255,255,.55)';
  x.lineWidth = r * 0.04;
  x.stroke();
}

/** What lives in a space. */
export const spaceScenes = {
  inserts(t, back, front) {
    backdrop(back, 'voice', 1.12, 0.12);
    (['serum', 'aurora', 'coffee'] as const).forEach((name, i) => {
      const k = during(t, 0.1 + i * 0.17, 0.3 + i * 0.17, easeOut);
      const turn = mix((i - 1) * 0.3, 0, k);
      faded(front, clamp(k * 3), () =>
        placed(front, -0.47 + i * 0.47, mix(-1, -0.02, k), mix(1.25, 1, k), turn, () => {
          clip(front, name, -0.19, -0.2, 0.38, 0.4, 0.045);
          box(front, -0.19, -0.2, 0.38, 0.4, 0.045, null, COLOR.honey, 0.014);
        })
      );
    });
    line(front, -0.75, 0.25, 1.5, 0.05, 'rgba(255,255,255,.22)');
    for (let i = 0; i < 3; i++) {
      const k = during(t, 0.26 + i * 0.17, 0.34 + i * 0.17);
      box(front, -0.66 + i * 0.47, 0.25, 0.38 * k, 0.05, 0.025, COLOR.honey);
    }
  },

  reinsert(t, back, front) {
    const y = -0.44;
    const h = 0.46;
    backdrop(back, 'voice', 1.15, 0.45);
    for (let i = 0; i < 4; i++) {
      const X = -0.82 + i * 0.42;
      if (i === 0 || i === 3) {
        clip(front, 'voice', X, y, 0.4, h, 0.04);
        front.fillStyle = 'rgba(13,9,22,.35)';
        roundRect(front, X, y, 0.4, h, 0.04);
        front.fill();
        continue;
      }
      // The old insert turns over and shows the new one on its back.
      const k = during(t, 0.12 + (i - 1) * 0.22, 0.4 + (i - 1) * 0.22);
      const turned = k > 0.5;
      const name = turned ? (['citrus', 'cream'] as const)[i - 1] : 'dune';
      const rim = turned ? COLOR.honey : 'rgba(255,255,255,.5)';
      front.save();
      front.translate(X + 0.2, 0);
      front.scale(Math.max(0.03, Math.abs(Math.cos(k * Math.PI))), 1);
      clip(front, name, -0.2, y - 0.05, 0.4, h + 0.1, 0.045);
      box(front, -0.2, y - 0.05, 0.4, h + 0.1, 0.045, null, rim, 0.016);
      front.restore();
    }
  },

  montage(t, back, front) {
    const head = mix(-0.62, 0.62, during(t, 0, 0.84, clamp));
    const tracks: [color: string, pieces: [start: number, length: number][]][] = [
      [
        '#7c59e0',
        [
          [0, 0.5],
          [0.52, 0.3],
          [0.84, 0.4]
        ]
      ],
      [
        COLOR.honey,
        [
          [0.16, 0.22],
          [0.62, 0.3]
        ]
      ],
      [COLOR.teal, [[0, 1.24]]]
    ];
    backdrop(back, 'city', 1.05, 0.1);
    card(front, -0.76, -0.24, 1.52, 0.5, 0.06, '#2d2440ee', '#1a1426ee');
    tracks.forEach(([color, pieces], row) => {
      for (const [start, length] of pieces) {
        const X = -0.68 + start * 1.1;
        box(front, X, -0.17 + row * 0.13, length * 1.1 - 0.02, 0.1, 0.025, color);
      }
    });
    box(front, head - 0.008, -0.3, 0.016, 0.6, 0.008, '#fff');
    disc(front, head, -0.3, 0.035, '#fff');
  },

  landedit(t, back, front, lang) {
    const before = lang === 'uk' ? 'Знижка 50 %' : 'Save 50 %';
    const after = 'Descuento 50 %';
    const p = during(t, 0.12, 0.6, clamp);
    const keys = Math.round(p * (before.length + after.length));
    const typed =
      keys <= before.length
        ? before.slice(0, before.length - keys)
        : after.slice(0, keys - before.length);
    const w = 0.86;
    bed(back, '#2f62c9', 0, -0.3, 0.8);
    landing(front, -w / 2, -0.74, w, 1, 4, 0, '#f1efec', u => {
      const field = 'rgba(255,181,27,.22)';
      box(front, u * 0.06, u * 0.05, u * 0.88, u * 0.2, u * 0.03, field, COLOR.honey, 0.012);
      text(front, typed, u * 0.1, u * 0.15, 0.086, '#2a1758', 750, 'left');
      const caret = u * 0.1 + textWidth(front, typed, 0.086, 750) + 0.012;
      box(front, caret, u * 0.085, 0.014, u * 0.13, 0, '#6842d9');
    });
  },

  translate(t, back, front, lang) {
    const words = ['Hola', 'Hallo', 'Olá', 'Ciao'];
    const q = ((t + 1 - 0.84) % 1) * 4;
    const i = Math.floor(q) % 4;
    const f = ease(((q % 1) - 0.72) / 0.28);
    bed(back, '#3b5fd0', 0.2, -0.4);
    card(front, -0.66, -0.68, 0.8, 0.34, 0.13);
    text(front, lang === 'uk' ? 'Привіт' : 'Hello', -0.26, -0.505, 0.165);
    const paper = vertical(front, -0.24, 0.22, '#ffffff', '#d9cfe6');
    box(front, -0.32, -0.24, 1.02, 0.46, 0.15, paper);
    clipped(front, -0.32, -0.24, 1.02, 0.46, 0.15, () => {
      text(front, words[i], 0.19, -0.005 - f * 0.42, 0.25, '#1d1630', 720);
      text(front, words[(i + 1) % 4], 0.19, 0.415 - f * 0.42, 0.25, '#1d1630', 720);
    });
  },

  storage(t, back, front) {
    const step = 0.42;
    const side = step - 0.035;
    bed(back, '#7a4d10', 0, -0.3, 0.6);
    for (let r = -1; r < 6; r++) {
      for (let c = 0; c < 5; c++) {
        const ref = (c * 5 + r * 3 + 12) % 12;
        clip(back, ref, -1.02 + c * step, -1.05 + r * step, side, side, 0.04);
      }
    }
    wash(back, 'rgba(13,9,22,.35)');
    const files = [
      [-0.44, -0.42, 5],
      [0.02, -0.5, 9],
      [0.42, -0.3, 6]
    ];
    files.forEach(([X, Y, ref], i) => {
      const k = during(t, 0.06 + i * 0.13, 0.36 + i * 0.13, easeOut);
      placed(front, X, mix(-1.3, Y, k), 1, mix(0.3 - i * 0.3, (i - 1) * 0.07, k), () =>
        clip(front, ref, -0.23, -0.23, 0.46, 0.46, 0.05)
      );
    });
    const filled = 1.1 * mix(0.38, 0.66, during(t, 0.1, 0.6));
    box(front, -0.55, 0.17, 1.1, 0.06, 0.03, 'rgba(10,6,20,.8)');
    box(front, -0.55, 0.17, filled, 0.06, 0.03, COLOR.honey);
  },

  ranks(t, back, front) {
    const k = during(t, 0.12, 0.6);
    const league = [
      ['#f0b98a', '#8a4a20'],
      ['#f2f4ff', '#7d86a8'],
      ['#ffe9a0', '#d98508'],
      ['#d8fbff', '#4aa8e0']
    ] as const;
    bed(back, '#8a5205', 0, -0.3);
    medal(back, -0.6, -0.1, 0.25, league[0]);
    medal(back, 0.6, -0.1, 0.25, league[3]);
    const q = k * 2;
    const i = Math.min(1, Math.floor(q));
    const f = q - i;
    const turned = Math.abs(Math.cos(ease(f) * Math.PI));
    placed(front, 0, -0.28, 1, 0, () => {
      front.scale(Math.max(0.05, turned), 1);
      medal(front, 0, 0, 0.46, league[Math.min(2, i + (f > 0.5 ? 1 : 0))], 0.5 + 0.5 * k);
      playMark(front, 0, 0, 0.16, 'rgba(45,26,5,.78)');
    });
  },

  launches(t, back, front, lang) {
    const shown = (alpha: number, draw: () => void) => {
      if (alpha > 0.01) faded(front, alpha, draw);
    };
    const start = t < 0.3;
    const out = ease((t - 0.37) / 0.08);
    const pressed = ease((t - 0.29) / 0.05) * (1 - ease((t - 0.37) / 0.07));
    const old = 1 - ease(t / 0.07);
    const video = ease((t - 0.04) / 0.12);
    const page = ease((t - 0.1) / 0.12);
    const accounts = ease((t - 0.16) / 0.12);
    const goY = mix(-0.03, 0.05, out);
    const goScale = mix(1, 0.3, out);
    const lean = 0.1 * (1 - out);
    bed(back, '#7d4be0', 0.1, -0.3, 0.95);
    // A video, a landing and ad accounts → one button → nine finished launches.
    shown(video * (1 - out), () =>
      placed(front, mix(mix(-0.95, -0.43, video), 0, out), goY, goScale, -lean, () => {
        clip(front, 'citrus', -0.19, -0.29, 0.38, 0.58, 0.06);
        front.fillStyle = '#ffffffee';
        front.beginPath();
        front.moveTo(-0.045, -0.07);
        front.lineTo(0.075, 0);
        front.lineTo(-0.045, 0.07);
        front.fill();
      })
    );
    shown(accounts * (1 - out), () =>
      placed(front, mix(mix(0.95, 0.43, accounts), 0, out), goY, goScale, lean, () => {
        card(front, -0.2, -0.29, 0.4, 0.58, 0.06);
        [COLOR.sky, COLOR.teal, COLOR.pink].forEach((color, i) => {
          const name = `${lang === 'uk' ? 'РК' : 'Acc'} ${i + 1}`;
          chip(front, name, 0, -0.18 + i * 0.18, color, 1, 0.085);
        });
      })
    );
    shown(page * (1 - out), () =>
      placed(front, 0, mix(mix(0.6, 0, page), 0.05, out), mix(1.08, 0.3, out), 0, () => {
        box(front, -0.2, -0.3, 0.4, 0.6, 0.05, '#f7f3fa');
        clip(front, 'serum', -0.17, -0.27, 0.34, 0.25, 0.03);
        line(front, -0.15, 0.04, 0.3, 0.035, '#3a3145');
        line(front, -0.15, 0.1, 0.22, 0.028, '#a79fb3');
        box(front, -0.15, 0.17, 0.3, 0.08, 0.03, '#17a673');
      })
    );
    const creatives: StillName[] = [
      'coffee',
      'aurora',
      'cream',
      'watch',
      'citrus',
      'silk',
      'serum',
      'dune',
      'ocean'
    ];
    creatives.forEach((name, index) => {
      const i = Math.floor(index / 3);
      const j = index % 3;
      const wait = (i + j) * 0.035;
      const k = ease((t - 0.39 - wait) / 0.14);
      const ready = start || (t >= 0.5 && ease((t - 0.58 - wait) / 0.05) > 0.5);
      const X = -0.68 + j * 0.465;
      const Y = -0.38 + i * 0.215;
      const fromX = start ? 0 : mix(-X - 0.215, 0, k);
      const fromY = start ? 0 : mix(-Y - 0.04, 0, k);
      const pop = Math.sin(clamp((t - 0.58 - wait) / 0.1) * Math.PI);
      shown(Math.max(old, k), () =>
        placed(front, fromX, fromY, 1, 0, () => {
          const top = ready ? '#453a52' : '#2b2436';
          card(front, X, Y, 0.43, 0.18, 0.045, top, ready ? '#2c2437' : '#1d1826');
          clip(front, name, X + 0.022, Y + 0.022, 0.136, 0.136, 0.03);
          line(front, X + 0.19, Y + 0.052, 0.16, 0.03, ready ? '#f1ebf6' : '#6b6076');
          line(front, X + 0.19, Y + 0.108, 0.1, 0.024, '#7b7086');
          const r = 0.024 * (start ? 1 : mix(1, 1.35, pop));
          disc(front, X + 0.378, Y + 0.12, r, ready ? COLOR.done : '#5d5268');
        })
      );
    });
    placed(front, 0, -0.62, mix(1, 0.9, pressed), 0, () => {
      front.shadowColor = 'rgba(255,181,27,.6)';
      front.shadowBlur = 24 * (1 - pressed);
      const honey = vertical(front, -0.13, 0.13, '#ffc548', '#f5a318');
      box(front, -0.46, -0.13, 0.92, 0.26, 0.1, honey);
      front.shadowBlur = 0;
      const label = lang === 'uk' ? 'Запустити' : 'Launch';
      text(front, label, 0, 0.005, 0.13, COLOR.honeyInk, 720);
    });
  },

  catalog(t, back, front) {
    const k = during(t, 0.06, 0.62);
    bed(back, '#3c3a6c', 0, -0.2);
    for (let i = 0; i < 40; i++) {
      const angle = i * 2.4;
      const r = 0.16 + 0.125 * Math.sqrt(i);
      const X = Math.cos(angle) * r - 0.08;
      const Y = -0.24 + Math.sin(angle) * r - 0.08;
      faded(back, 0.15 + clamp(k * 44 - i) * 0.85, () => still(back, i, X, Y, 0.16, 0.16, 0.03));
    }
    const shade = ['rgba(13,9,22,.93)', 'rgba(13,9,22,.75)', 'rgba(13,9,22,0)'];
    wash(back, radial(back, 0, -0.24, 0.55, ...shade));
    text(front, String(Math.round(mix(60, 2500, k))), 0, -0.24, 0.36, '#fff', 720);
  },

  quick(t, back, front) {
    const goods = [
      ['serum', '$24'],
      ['watch', '$39'],
      ['phones', '$18'],
      ['coffee', '$52']
    ] as const;
    bed(back, '#0f766e', 0, -0.35, 0.8);
    goods.forEach(([name, price], i) => {
      const k = during(t, 0.06 + i * 0.13, 0.26 + i * 0.13, easeOut);
      const X = -0.56 + (i % 2) * 0.58;
      const Y = -0.74 + (i >> 1) * 0.52;
      faded(front, 0.15 + k, () =>
        placed(front, X + 0.27, Y + 0.25, mix(0.82, 1, k), 0, () => {
          card(front, -0.27, -0.25, 0.54, 0.5, 0.06);
          still(front, name, -0.24, -0.22, 0.48, 0.3, 0.04);
          text(front, price, -0.22, 0.165, 0.115, COLOR.honeyLight, 700, 'left');
          line(front, 0.06, 0.145, 0.16, 0.035, '#6f6284');
        })
      );
    });
  },

  restitch(t, back, front) {
    const k = during(t, 0.12, 0.55);
    const video = (X: number, turn: number, name: StillName) =>
      placed(front, X * k, -0.26 + Math.abs(X) * 0.08 * k, 1, turn * k, () => {
        card(front, -0.2, -0.42, 0.4, 0.84, 0.06);
        still(front, name, -0.18, -0.4, 0.36, 0.44, 0.04);
        still(front, 'phones', -0.18, 0.055, 0.36, 0.345, 0.04);
        box(front, -0.18, -0.4, 0.36, 0.44, 0.04, null, COLOR.honey, 0.014);
      });
    bed(back, '#5a3f74', 0, -0.3);
    video(-0.52, -0.13, 'cream');
    video(0.52, 0.13, 'aurora');
    video(0, 0, 'silk');
  },

  schedule(t, back, front) {
    const day = during(t, 0, 0.8, clamp);
    const turn = 6.283;
    bed(back, '#3b5fd0', 0, -0.3, 0.8);
    for (let i = 0; i < 24; i++) {
      const color = i / 24 <= day ? COLOR.honey : 'rgba(255,255,255,.35)';
      front.save();
      front.translate(0, -0.26);
      front.rotate((i / 24) * turn);
      box(front, -0.009, -0.56, 0.018, i % 6 ? 0.05 : 0.09, 0.009, color);
      front.restore();
    }
    ring(front, 0, -0.26, 0.4, day, COLOR.honey, 0.022, 'rgba(255,255,255,.08)');
    front.save();
    front.translate(0, -0.26);
    front.lineCap = 'round';
    front.strokeStyle = '#fff';
    front.lineWidth = 0.035;
    front.rotate(day * turn);
    stroke(front, 0, 0, 0, -0.32);
    front.restore();
    disc(front, 0, -0.26, 0.04, '#fff');
    for (const quarter of [0, 0.25, 0.5, 0.75]) {
      const k = during(t, quarter * 0.8, quarter * 0.8 + 0.08);
      const angle = quarter * turn;
      faded(front, k, () =>
        badge(front, Math.sin(angle) * 0.62, -0.26 - Math.cos(angle) * 0.62, 0.075, k)
      );
    }
  },

  vswap(t, back, front) {
    const k = during(t, 0.14, 0.56);
    bed(back, '#8e2f78', 0, -0.35, 0.7);
    card(front, -0.6, -0.8, 1.2, 1.04, 0.08);
    clipped(front, -0.54, -0.74, 1.08, 0.66, 0.06, () => {
      still(front, 'silk', -0.54 - k * 1.1, -0.74, 1.08, 0.66, 0);
      still(front, 'phones', -0.54 + (1 - k) * 1.1, -0.74, 1.08, 0.66, 0);
    });
    playMark(front, 0, -0.41, 0.12, 'rgba(255,255,255,.95)');
    line(front, -0.52, 0.01, 0.62, 0.05, '#e9e2f5');
    text(front, '$39', 0.52, 0.06, 0.13, COLOR.honeyLight, 700, 'right');
    line(front, -0.52, 0.11, 0.4, 0.035, '#6f6284');
  },

  bulk(t, back, front) {
    bed(back, '#2f62c9', 0, -0.3, 0.8);
    for (let i = 0; i < 3; i++) {
      const k = during(t, 0.1 + i * 0.13, 0.28 + i * 0.13);
      const y = -0.58 + i * 0.27;
      card(front, -0.7, y, 1.4, 0.205, 0.07);
      clip(front, i * 3 + 2, -0.66, y + 0.03, 0.145, 0.145, 0.03);
      clipped(front, -0.46, y, 0.95, 0.205, 0, () => {
        line(front, -0.45, y + 0.08 - k * 0.2, 0.82, 0.045, '#6f6284');
        line(front, -0.45, y + 0.28 - k * 0.2, 0.7, 0.045, COLOR.sky);
      });
      faded(front, k, () => badge(front, 0.57, y + 0.103, 0.055, k));
    }
  },

  tasks(t, back, front) {
    bed(back, '#3d3f6e');
    [0.62, 0.48, 0.7].forEach((w, i) => {
      const k = during(t, 0.1 + i * 0.2, 0.24 + i * 0.2);
      const y = -0.62 + i * 0.3;
      card(front, -0.66, y, 1.32, 0.265, 0.07);
      badge(front, -0.51, y + 0.14, 0.075, k);
      if (k < 0.5) {
        ring(front, -0.51, y + 0.14, 0.07, 0, COLOR.honey, 0.016, 'rgba(255,255,255,.4)');
      }
      line(front, -0.36, y + 0.075, w, 0.05, k > 0.5 ? '#8d80a3' : '#e9e2f5');
      line(front, -0.36, y + 0.165, 0.3, 0.035, '#6f6284');
      clip(front, i + 6, 0.42, y + 0.05, 0.18, 0.18, 0.03);
    });
  },

  names(t, back, front) {
    // Blocks in the order they are drawn: text, colour, where it flies from, its turn, its place.
    const blocks: [string, string, number, number, number, number][] = [
      ['UA', COLOR.sky, -0.42, -0.6, 0, -0.45],
      ['24.12', COLOR.teal, 0.2, -0.62, 2, 0.33],
      ['V12', COLOR.pink, -0.1, -0.4, 1, -0.1]
    ];
    bed(back, '#7a3fa8');
    card(front, -0.72, -0.17, 1.44, 0.32, 0.09);
    blocks.forEach(([name, color, X, Y, order, place], i) => {
      const k = during(t, 0.08 + order * 0.17, 0.32 + order * 0.17);
      const turn = mix((i - 1) * 0.16, 0, k);
      placed(front, mix(X, place, k), mix(Y - 0.02, -0.01, k), 1, turn, () =>
        chip(front, name, 0, 0, color, 1, 0.135)
      );
    });
  },

  multi(t, back, front) {
    const k = during(t, 0.1, 0.55);
    bed(back, '#b3550a', 0, -0.3, 0.7);
    (['aurora', 'cream', 'watch', 'citrus'] as const).forEach((name, i) => {
      const side = i - 1.5;
      const X = mix(side * 0.42, side * 0.1, k);
      const Y = mix(-0.34 + Math.abs(side) * 0.1, -0.3 - i * 0.035, k);
      placed(front, X, Y, 1, mix(side * 0.12, side * 0.045, k), () => {
        card(front, -0.215, -0.375, 0.43, 0.75, 0.06);
        clip(front, name, -0.2, -0.36, 0.4, 0.72, 0.05);
      });
    });
    faded(front, during(t, 0.5, 0.62), () => playMark(front, 0.16, -0.4, 0.13));
    badge(front, 0.4, 0.02, 0.09, during(t, 0.56, 0.7));
  },

  accounts(t, back, front) {
    // Three people on top, their ad accounts below, and the lines between them.
    const nodes: [X: number, Y: number, r: number, face?: StillName][] = [
      [0, -0.66, 0.17, 'silk'],
      [-0.42, -0.27, 0.14, 'cream'],
      [0.42, -0.27, 0.14, 'coffee'],
      [-0.62, 0.11, 0.1],
      [-0.21, 0.11, 0.1],
      [0.21, 0.11, 0.1],
      [0.62, 0.11, 0.1]
    ];
    const edges = [
      [0, 1],
      [0, 2],
      [1, 3],
      [1, 4],
      [2, 5],
      [2, 6]
    ];
    bed(back, '#1f4fa0', 0, -0.3, 0.9);
    edges.forEach(([from, to], i) => {
      const k = during(t, 0.06 + i * 0.08, 0.2 + i * 0.08);
      const [x0, y0] = nodes[from];
      const [x1, y1] = nodes[to];
      front.lineWidth = 0.014;
      front.lineCap = 'round';
      front.strokeStyle = 'rgba(255,255,255,.20)';
      stroke(front, x0, y0, x1, y1);
      front.strokeStyle = COLOR.honey;
      if (k > 0.01) stroke(front, x0, y0, mix(x0, x1, k), mix(y0, y1, k));
    });
    nodes.forEach(([X, Y, r, face], i) => {
      if (face) {
        const rim = i ? 'rgba(255,255,255,.55)' : COLOR.honey;
        still(front, face, X - r, Y - r, r * 2, r * 2, r, 1.3);
        box(front, X - r, Y - r, r * 2, r * 2, r, null, rim, i ? 0.012 : 0.02);
        return;
      }
      const k = during(t, 0.2 + (i - 3) * 0.1, 0.3 + (i - 3) * 0.1);
      const state = i === 4 ? COLOR.honey : COLOR.done;
      card(front, X - 0.155, Y - r, 0.31, r * 1.7, 0.05);
      disc(front, X - 0.085, Y - 0.015, 0.033, k > 0.5 ? state : '#6b6076');
      line(front, X - 0.025, Y - 0.032, 0.13, 0.034, '#e5ddec');
    });
  },

  finance(t, back, front) {
    bed(back, '#0f766e', 0, -0.3, 0.8);
    [0.35, 0.5, 0.42, 0.66, 0.58, 0.84, 1].forEach((share, i) => {
      const h = 0.72 * share * during(t, 0.06 + i * 0.07, 0.24 + i * 0.07, easeOut) + 0.02;
      const colors = i === 6 ? ['#ffcf52', '#e08a10'] : ['#8fe0de', '#1c7f7b'];
      const fill = vertical(front, 0.16 - h, 0.16, ...colors);
      box(front, -0.62 + i * 0.182, 0.16 - h, 0.135, h, 0.035, fill);
    });
    line(front, -0.66, 0.19, 1.32, 0.014, 'rgba(255,255,255,.35)');
    const sum = Math.round(1840 * during(t, 0.1, 0.62));
    text(front, `$${sum}`, -0.5, -0.56, 0.16, '#fff', 720, 'left');
  },

  members(t, back, front, lang) {
    const letters = lang === 'uk' ? 'ОМДАК' : 'OMDAK';
    const colors = [
      ['#ffc861', '#c9780c'],
      ['#a99bc4', '#55476f'],
      ['#8fc2bd', '#2f6460'],
      ['#d9a3b9', '#7d4660'],
      ['#9db7d6', '#3f5f86']
    ];
    const places = [
      [0, -0.33, 0.28],
      [-0.47, -0.5, 0.19],
      [0.47, -0.5, 0.19],
      [-0.43, -0.03, 0.19],
      [0.43, -0.03, 0.19]
    ];
    bed(back, '#7a3fa8', 0, -0.3);
    places.slice(1).forEach(([X, Y], i) => {
      const k = during(t, 0.04 + i * 0.12, 0.2 + i * 0.12);
      front.strokeStyle = 'rgba(255,181,27,.75)';
      front.lineWidth = 0.012;
      stroke(front, 0, -0.33, X * k, mix(-0.33, Y, k));
    });
    places.forEach(([X, Y, r], i) => {
      const k = i ? during(t, 0.06 + i * 0.12, 0.22 + i * 0.12, easeOut) : 1;
      faded(front, 0.12 + k, () =>
        placed(front, X, Y, mix(0.7, 1, k), 0, () => {
          disc(front, 0, 0, r, vertical(front, -r, r, ...colors[i]));
          front.strokeStyle = 'rgba(255,255,255,.5)';
          front.lineWidth = 0.012;
          front.stroke();
          text(front, letters[i], 0, 0.01, r * 0.92, i ? '#fff' : COLOR.honeyInk, 680);
        })
      );
    });
  },

  share(t, back, front) {
    const copied = during(t, 0.2, 0.34) > 0.5;
    const down = during(t, 0.16, 0.22) * (1 - ease((t - 0.24) / 0.06));
    backdrop(back, 'silk', 1.1, 0.42);
    clip(front, 'silk', -0.38, -0.8, 0.76, 0.56, 0.07);
    playMark(front, 0, -0.52, 0.13, 'rgba(255,255,255,.95)');
    card(front, -0.7, -0.12, 1.4, 0.28, 0.12, '#40345a', '#2a2140');
    line(front, -0.58, -0.005, 0.72, 0.05, COLOR.sky);
    box(
      front,
      0.28 + 0.012 * down,
      -0.075 + 0.006 * down,
      0.37 - 0.024 * down,
      0.19 - 0.012 * down,
      0.08,
      copied ? COLOR.done : COLOR.honey
    );
    if (copied) tick(front, 0.465, 0.02, 0.07, 1, COLOR.doneInk);
    else {
      box(front, 0.425, -0.02, 0.075, 0.09, 0.015, null, COLOR.honeyInk, 0.014);
      box(front, 0.45, -0.045, 0.075, 0.09, 0.015, COLOR.honey, COLOR.honeyInk, 0.014);
    }
  },

  tags(t, back, front, lang) {
    const names = lang === 'uk' ? ['тест', 'зайшло', 'літо'] : ['test', 'winner', 'summer'];
    const colors = [COLOR.sky, COLOR.done, COLOR.honey];
    backdrop(back, 'cream', 1.05, 0.3);
    names.forEach((name, i) => {
      const k = during(t, 0.08 + i * 0.18, 0.3 + i * 0.18, easeOut);
      const X = mix([-1, 1, -1][i], [-0.3, 0.3, -0.18][i], k);
      const turn = mix([-0.3, 0.3, -0.3][i], [-0.05, 0.04, -0.03][i], k);
      placed(front, X, -0.6 + i * 0.29, 1, turn, () =>
        chip(front, name, 0, 0, colors[i], clamp(k * 2), 0.13)
      );
    });
  },

  search(t, back, front, lang) {
    const query = lang === 'uk' ? 'літо' : 'summer';
    const typed = query.slice(0, Math.round(during(t, 0.1, 0.36, clamp) * query.length));
    bed(back, '#3a4a78', 0, -0.4);
    card(front, -0.66, -0.68, 1.32, 0.27, 0.1, '#463966', '#2c2342');
    front.strokeStyle = COLOR.honeyLight;
    front.lineWidth = 0.025;
    front.beginPath();
    front.arc(-0.5, -0.56, 0.05, 0, 7);
    front.moveTo(-0.463, -0.52);
    front.lineTo(-0.425, -0.48);
    front.stroke();
    text(front, typed || '⌘K', -0.34, -0.54, 0.13, typed ? COLOR.ink : '#8d80a3', 600, 'left');
    [0.6, 0.44, 0.52].forEach((w, i) => {
      const k = during(t, 0.36 + i * 0.08, 0.5 + i * 0.08);
      const y = -0.34 + i * 0.21;
      faded(front, k, () =>
        placed(front, 0, (1 - k) * 0.08, 1, 0, () => {
          box(front, -0.68, y, 1.36, 0.185, 0.05, i ? '#241c36' : '#4a3480');
          clip(front, [7, 2, 0][i], -0.64, y + 0.025, 0.135, 0.135, 0.025);
          line(front, -0.44, y + 0.07, w, 0.045, i ? '#8d80a3' : '#fff');
        })
      );
    });
  },

  trash(t, back, front) {
    const k = during(t, 0.14, 0.58);
    bed(back, '#4a4154', 0, -0.2);
    placed(front, 0, mix(-0.06, -0.46, k), mix(0.6, 1, k), mix(-0.5, 0, k), () =>
      faded(front, mix(0.35, 1, k), () => clip(front, 'silk', -0.27, -0.25, 0.54, 0.5, 0.05))
    );
    box(front, -0.42, 0, 0.84, 0.035, 0.017, COLOR.muted);
    front.fillStyle = vertical(front, 0.03, 0.3, '#5d5072', '#2b2338');
    front.beginPath();
    front.moveTo(-0.36, 0.05);
    front.lineTo(0.36, 0.05);
    front.lineTo(0.3, 0.32);
    front.lineTo(-0.3, 0.32);
    front.closePath();
    front.fill();
  },

  meta(t, back, front, lang) {
    const k = during(t, 0.1, 0.42);
    const joined = during(t, 0.42, 0.56);
    bed(back, '#2f62c9', 0, -0.3, 0.9);
    front.lineCap = 'round';
    front.lineWidth = 0.02;
    front.strokeStyle = 'rgba(255,255,255,.2)';
    front.setLineDash([0.03, 0.045]);
    stroke(front, -0.1, -0.3, 0.2, -0.3);
    front.setLineDash([]);
    front.strokeStyle = COLOR.honey;
    if (k > 0.01) stroke(front, -0.1, -0.3, mix(-0.1, 0.2, k), -0.3);
    card(front, -0.72, -0.62, 0.62, 0.62, 0.08);
    (['cream', 'watch', 'citrus', 'phones'] as const).forEach((name, i) => {
      still(front, name, -0.67 + (i % 2) * 0.27, -0.57 + (i >> 1) * 0.27, 0.25, 0.25, 0.04);
    });
    front.save();
    front.shadowColor = 'rgba(120,170,255,.8)';
    front.shadowBlur = 30 * joined;
    disc(front, 0.45, -0.31, 0.26, vertical(front, -0.57, -0.05, '#6f93c9', '#2c4470'));
    front.restore();
    front.strokeStyle = 'rgba(255,255,255,.55)';
    front.lineWidth = 0.012;
    front.beginPath();
    front.arc(0.45, -0.31, 0.26, 0, 7);
    front.stroke();
    text(front, lang === 'uk' ? 'БМ' : 'BM', 0.45, -0.3, 0.2, '#fff', 720);
    badge(front, 0.64, -0.12, 0.085, joined);
  }
} satisfies Record<string, Scene>;
