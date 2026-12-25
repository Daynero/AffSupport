import type { HiveLang } from '../caps';
import { clamp, ease, easeOut, mix } from './math';
import {
  COLOR,
  backdrop,
  badge,
  bars,
  bed,
  box,
  card,
  chip,
  clip,
  clipped,
  disc,
  during,
  faded,
  landing,
  line,
  placed,
  playMark,
  ring,
  speech,
  still,
  text,
  textWidth,
  tick,
  wash,
  type Ctx
} from './scene-kit';

/**
 * One picture: `back` lies on the floor of the case, `front` nearer the glass. `t` runs 0…1 in a
 * seamless loop: 0.84 is the calm finished state, then a return to «before», then the action.
 */
export type Scene = (t: number, back: Ctx, front: Ctx, lang: HiveLang) => void;

/** What works without paying. */
export const toolScenes = {
  compress(t, back, front, lang) {
    const rewound = t > 0.915;
    const k = rewound ? 0 : ease((t - 0.08) / 0.54);
    const shown = rewound ? ease((t - 0.92) / 0.06) : 1 - ease((t - 0.86) / 0.05);
    const unit = lang === 'uk' ? 'МБ' : 'MB';
    const w = 1.05;
    backdrop(back, 'dune', mix(1, 1.18, during(t, 0.08, 0.62)), 0.3);
    faded(front, k * shown, () => {
      text(front, `148 ${unit}`, 0, -0.6, 0.115, 'rgba(255,255,255,.80)', 600);
      box(front, -0.25, -0.605, 0.5, 0.011, 0, 'rgba(255,255,255,.80)');
    });
    faded(front, shown, () => {
      text(front, String(Math.round(mix(148, 43, k))), 0, -0.27, 0.5, '#fff', 720);
      text(front, unit, 0, 0.03, 0.125, 'rgba(255,255,255,.86)', 600);
    });
    box(front, -w / 2, 0.17, w, 0.06, 0.03, 'rgba(10,9,16,.72)', 'rgba(255,255,255,.18)', 0.006);
    faded(front, shown, () =>
      box(front, -w / 2, 0.17, w * mix(1, 0.29, k), 0.06, 0.03, COLOR.honey)
    );
  },

  cover(t, back, front) {
    const k = during(t, 0.12, 0.5);
    const w = 0.56;
    const h = 0.86;
    const X = -w / 2;
    const Y = -0.78;
    bed(back, '#4a3f7d');
    still(back, 'coffee', -0.9, -0.75, 1.8, 1.2, 0.1);
    wash(back, 'rgba(13,9,22,.62)');
    card(front, X - 0.03, Y - 0.03, w + 0.06, h + 0.06, 0.09);
    clipped(front, X, Y, w, h, 0.07, () => {
      still(front, 'coffee', X, Y, w, h, 0, 1.2);
      placed(front, 0, mix(-h * 1.05, 0, k), 1, 0, () => {
        still(front, 'citrus', X, Y, w, h, 0, 1.1);
        box(front, X, Y + h - 0.02, w, 0.02, 0, 'rgba(255,255,255,.7)');
      });
    });
    playMark(front, 0, Y + h / 2, 0.11, 'rgba(255,255,255,.94)');
    for (let i = 0; i < 6; i++) {
      const color = i ? '#4a3a78' : k > 0.5 ? COLOR.honey : '#7c59e0';
      box(front, -0.54 + i * 0.185, 0.17, 0.165, 0.11, 0.025, color);
    }
  },

  embed(t, back, front) {
    const k = during(t, 0.1, 0.5);
    const y = -0.5;
    const h = 0.5;
    backdrop(back, 'coffee', 1.15, 0.5);
    for (let i = 0; i < 3; i++) clip(front, 'coffee', -0.36 + i * 0.245, y, 0.235, h, 0.03);
    const ends = [
      [-1, 'serum'],
      [1, 'citrus']
    ] as const;
    for (const [side, name] of ends) {
      const turn = side * mix(0.25, 0, k);
      placed(front, side * mix(1.05, 0.51, k), y + h / 2, mix(1.15, 1, k), turn, () => {
        clip(front, name, -0.125, -h / 2, 0.25, h, 0.03);
        box(front, -0.125, -h / 2, 0.25, h, 0.03, null, COLOR.honey, 0.016);
      });
    }
  },

  ending(t, back, front) {
    const k = during(t, 0.12, 0.52);
    const glow = during(t, 0.5, 0.66);
    const y = -0.42;
    const h = 0.42;
    backdrop(back, 'ocean', 1.2, 0.55);
    placed(front, mix(-0.02, -0.16, k), 0, 1, 0, () => {
      (['ocean', 'coffee', 'citrus'] as const).forEach((name, i) =>
        clip(front, name, -0.62 + i * 0.3, y, 0.285, h, 0.035)
      );
    });
    placed(front, mix(0.86, 0.47, k), mix(-0.3, 0, k), 1, mix(0.24, 0, k), () => {
      front.shadowColor = 'rgba(255,181,27,.8)';
      front.shadowBlur = 26 * glow;
      clip(front, 'watch', -0.17, y, 0.34, h, 0.035);
      front.shadowBlur = 0;
      box(front, -0.17, y, 0.34, h, 0.035, null, COLOR.honey, 0.018);
    });
    line(front, -0.72, 0.12, 1.4, 0.02, 'rgba(255,255,255,.2)');
    line(front, -0.72, 0.12, 1.4 * mix(0.05, 1, ease((t * 1.15) % 1)), 0.02, COLOR.honey);
  },

  transcribe(t, back, front, lang) {
    const p = during(t, 0.02, 0.7, clamp);
    backdrop(back, 'voice', 1.15, 0.3);
    bars(
      front,
      -0.66,
      -0.45,
      1.32,
      0.4,
      26,
      (_, i) => speech(i) * (0.75 + 0.25 * Math.sin(t * 60 + i)),
      share => (share < p ? COLOR.honeyLight : 'rgba(255,255,255,.42)')
    );
    const rows =
      lang === 'uk'
        ? [
            ['Три', 'дні,'],
            ['і', 'шкіра', 'сяє.']
          ]
        : [
            ['Three', 'days'],
            ['and', 'it', 'glows.']
          ];
    const total = rows.flat().length;
    let said = 0;
    rows.forEach((words, row) => {
      const widths = words.map(word => textWidth(front, word, 0.155, 650));
      let X = -widths.reduce((sum, w) => sum + w + 0.05, -0.05) / 2;
      words.forEach((word, i) => {
        const k = clamp((p * 1.12 - said / total) * 6);
        const Y = -0.06 + row * 0.2 + (1 - k) * 0.05;
        faded(front, k, () => text(front, word, X, Y, 0.155, '#fff', 650, 'left'));
        X += widths[i] + 0.05;
        said++;
      });
    });
  },

  subs(t, back, front) {
    bed(back, '#3b5fd0', 0, -0.3, 0.8);
    ['VTT', 'TXT', 'SRT'].forEach((name, i) => {
      const k = during(t, 0.08 + i * 0.1, 0.4 + i * 0.1, easeOut);
      const side = i < 2;
      const X = [-0.42, 0.42, 0][i] * k;
      const Y = mix(0.1, side ? -0.3 : -0.26, k);
      placed(front, X, Y, mix(0.8, side ? 0.92 : 1.1, k), [-0.12, 0.12, 0][i] * k, () => {
        const top = side ? '#40345a' : '#5b46a0';
        card(front, -0.22, -0.33, 0.44, 0.66, 0.06, top, side ? '#2a2140' : '#3a2a78');
        [0.28, 0.2, 0.25].forEach((w, j) =>
          line(front, -0.14, -0.22 + j * 0.08, w, 0.035, 'rgba(255,255,255,.4)')
        );
        text(front, name, 0, 0.17, 0.15, side ? COLOR.ink : COLOR.honeyLight, 720);
      });
    });
  },

  landopt(t, back, front, lang) {
    const k = during(t, 0.1, 0.6);
    bed(back, '#1f8f6a', 0, -0.3, 0.75);
    landing(front, -0.62, -0.78, 0.62, 1, 1);
    box(front, -0.62, -0.78, 0.62, 1, 0.056, null, 'rgba(255,255,255,.4)', 0.008);
    for (let i = 0; i < 3; i++) {
      const s = 0.24 * mix(1, 0.5, k);
      clip(front, i + 1, 0.34 - s / 2, -0.62 + i * 0.27 - s / 2 + 0.02, s, s, 0.03);
    }
    text(front, mix(12, 3, k).toFixed(0), 0.33, 0.1, 0.24, COLOR.ink, 720, 'right');
    const unit = lang === 'uk' ? 'МБ' : 'MB';
    text(front, unit, 0.37, 0.125, 0.1, COLOR.muted, 600, 'left');
  },

  landview(t, back, front) {
    const s = during(t, 0.05, 0.8);
    bed(back, '#7a5a10', 0, -0.4, 0.7);
    landing(back, -0.46, -0.62, 0.48, 0.95, 3, s * 0.62 * 0.5);
    landing(back, 0.06, -0.62, 0.48, 0.95, 6, s * 0.35 * 0.5);
    wash(back, 'rgba(13,9,22,.45)');
    landing(front, -0.28, -0.76, 0.56, 0.98, 7, s * 0.34);
    box(front, -0.28, -0.76, 0.56, 0.98, 0.05, null, 'rgba(255,255,255,.5)', 0.01);
  },

  finder(t, back, front, lang) {
    const items =
      lang === 'uk'
        ? ['Відкрити', 'Стиснути', 'Текст із відео', 'Конвертувати']
        : ['Open', 'Compress', 'Video to text', 'Convert'];
    const y = mix(-0.64, -0.42, during(t, 0.1, 0.45));
    const pressed = ease((t - 0.5) / 0.05) * (1 - ease((t - 0.58) / 0.05)) > 0.4;
    const chosen = Math.round((y + 0.64) / 0.22);
    backdrop(back, 'phones', 1.1, 0.5);
    card(front, -0.52, -0.72, 1, 0.9, 0.07, '#40345a', '#2a2140');
    box(front, -0.48, y - 0.045, 0.92, 0.2, 0.05, pressed ? COLOR.honey : COLOR.violet);
    items.forEach((item, i) => {
      const color = pressed && i === chosen ? COLOR.honeyInk : COLOR.ink;
      text(front, item, -0.41, -0.585 + i * 0.215, 0.115, color, 560, 'left');
    });
  },

  widget(t, back, front) {
    const p = during(t, 0.04, 0.74, clamp);
    const done = p > 0.99;
    backdrop(back, 'aurora', 1.2, 0.5);
    card(front, -0.72, -0.54, 1.44, 0.56, 0.16, '#40345acc', '#241b38ee');
    ring(front, -0.4, -0.28, 0.165, p, done ? COLOR.done : COLOR.honey, 0.05);
    text(front, `${Math.round(p * 100)}%`, 0.24, -0.36, 0.22, '#fff', 700);
    line(front, -0.1, -0.19, 0.66, 0.05, '#8d80a3');
    if (done) tick(front, -0.4, -0.28, 0.08);
  },

  strip(t, back, front, lang) {
    const marks = lang === 'uk' ? ['камера', 'місце', 'дата'] : ['camera', 'place', 'date'];
    backdrop(back, 'ocean', 1.1, 0.28);
    marks.forEach((mark, i) => {
      const k = during(t, 0.1 + i * 0.18, 0.34 + i * 0.18);
      const X = [-0.26, 0.28, -0.1][i] + k * 0.3;
      const Y = -0.58 + i * 0.28 - k * 0.22;
      faded(front, 1 - k * 0.92, () =>
        placed(front, X, Y, 1 + k * 0.15, 0, () => {
          chip(front, mark, 0, 0, '#ffffff', 1, 0.13);
          line(front, -0.3, -0.006, 0.6 * clamp(k * 3), 0.02, COLOR.honey);
        })
      );
    });
    badge(front, 0, -0.3, 0.17, during(t, 0.66, 0.8));
  },

  queue(t, back, front) {
    bed(back, '#4b3f7a', 0, -0.3);
    for (let i = 0; i < 3; i++) {
      const p = during(t, 0.02 + i * 0.1, 0.4 + i * 0.17, clamp);
      const y = -0.58 + i * 0.27;
      const done = p > 0.99;
      card(front, -0.72, y, 1.44, 0.23, 0.06);
      clip(front, i * 4 + 1, -0.66, y + 0.03, 0.15, 0.15, 0.025);
      box(front, -0.44, y + 0.082, 0.84, 0.046, 0.023, 'rgba(255,255,255,.13)');
      box(front, -0.44, y + 0.082, 0.84 * p, 0.046, 0.023, done ? COLOR.done : COLOR.honey);
      badge(front, 0.55, y + 0.105, 0.055, done ? 1 : 0);
    }
  },

  power(t, back, front) {
    const v = mix(1, 0.4, during(t, 0.12, 0.56));
    const from = Math.PI * 0.8;
    const to = Math.PI * 2.2;
    const at = mix(from, to, v);
    const arc = (end: number, color: string) => {
      front.strokeStyle = color;
      front.beginPath();
      front.arc(0, -0.2, 0.46, from, end);
      front.stroke();
    };
    bed(back, '#1f8f6a', 0, -0.3, 0.7);
    front.lineCap = 'round';
    front.lineWidth = 0.085;
    arc(to, 'rgba(255,255,255,.13)');
    arc(at, v > 0.72 ? COLOR.honey : COLOR.done);
    disc(front, Math.cos(at) * 0.46, -0.2 + Math.sin(at) * 0.46, 0.065, '#fff');
    text(front, `${Math.round(v * 100)}%`, 0, -0.19, 0.24, '#fff', 720);
  },

  code2fa(t, back, front) {
    const next = t < 0.84 && t > 0.02;
    const k = (t + 0.16) % 1;
    bed(back, '#39407a');
    ring(front, 0, -0.24, 0.5, 1 - k, k > 0.8 ? COLOR.red : COLOR.honey, 0.035);
    text(front, next ? '731' : '482', 0, -0.36, 0.27, COLOR.ink, 700);
    text(front, next ? '250' : '906', 0, -0.09, 0.27, COLOR.ink, 700);
  }
} satisfies Record<string, Scene>;
