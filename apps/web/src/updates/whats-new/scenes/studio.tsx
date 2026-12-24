import { ArrowLeft, Check, Film, Play } from 'lucide-react';
import './studio.lazy.css';
import { Pic, Pics, newsScene, type PicName } from '../stage';

const uk = {
  said: ['Ось моя', 'КАВА', 'моя', 'СУМКА', 'мій', 'ГОДИННИК', 'нова', 'ПОСИЛКА', 'і', 'СОНЦЕ'],
  back: 'Монтажі',
  name: 'Мій ранок',
  ready: 'Відео готове',
  exp: 'Експорт',
  inserts: 'Авто-вставки',
  clips: 'Кліпи',
  build: 'Скласти монтаж',
  again: 'Скласти заново',
  listen: 'Слухаємо відео',
  match: 'Добираємо кліпи'
};
const en: typeof uk = {
  said: ['Here is my', 'COFFEE', 'my', 'BAG', 'my', 'WATCH', 'a new', 'PARCEL', 'and', 'SUN'],
  back: 'Projects',
  name: 'My morning',
  ready: 'The video is ready',
  exp: 'Export',
  inserts: 'Auto inserts',
  clips: 'Clips',
  build: 'Compose',
  again: 'Compose again',
  listen: 'Listening to the video',
  match: 'Choosing clips'
};

/** Which said word has a clip; the rest is talk. */
const CLIP_OF: Readonly<Record<number, PicName>> = {
  1: 'cup',
  3: 'bag',
  5: 'watch',
  7: 'box',
  9: 'sunset'
};
const CLIPS = Object.values(CLIP_OF);
const LIBRARY: readonly PicName[] = ['box', 'lamp', 'cup', 'sunset', 'watch', 'bag'];

type Span = readonly [left: number, width: number];
type Box = readonly [x: number, y: number, width: number, height: number];
interface Lane {
  /** The insert lane on the canvas: its length, left edge, top and height. */
  length: number;
  x: number;
  y: number;
  height: number;
  /** Where each word lies, in percent of the lane. */
  words: readonly Span[];
  tile: (index: number) => Box;
}
const WIDE: Lane = {
  length: 962,
  x: 54,
  y: 434,
  height: 78,
  words: [
    [0, 8],
    [8.5, 11],
    [20, 5],
    [25.5, 12],
    [38, 4.5],
    [43, 14],
    [57.5, 6],
    [64, 14],
    [78.5, 3.5],
    [82.5, 17.5]
  ],
  tile: index => [20 + (index % 3) * 84, 100 + Math.floor(index / 3) * 84, 78, 78]
};
const SLIM: Lane = {
  length: 320,
  x: 28,
  y: 362,
  height: 48,
  words: [
    [0, 2.5],
    [3, 16.5],
    [20, 2],
    [22.5, 16.5],
    [39.5, 2],
    [42, 19],
    [61.5, 2],
    [64, 18.5],
    [83, 1.5],
    [85, 15]
  ],
  tile: index => [10 + index * 57, 218, 52, 52]
};
const lane = (phone: boolean) => (phone ? SLIM : WIDE);
/** The word a clip stands under. */
const spanOf = ({ words }: Lane, clip: number): Span => words[clip * 2 + 1]!;
const share = ([left, width]: Span) => ({ left: `${left}%`, width: `${width}%` });
const place = ([left, top, width, height]: Box) => ({ left, top, width, height });
/** Square frames that cover an insert whole, with one standing in its middle. */
const framesFor = (width: number, height: number) => Math.ceil((width / height - 1) / 2) * 2 + 1;

const FIRST = 3100;
const STEP = 460;
const FLY = 460;
const BUILT = FIRST + 4 * STEP + FLY;
const LIT = 2450;

/** One press builds the edit: every clip finds its own word, and the video is ready to export. */
export default newsScene('studio', {
  ms: 10_400,
  still: 7300,
  words: { uk, en },
  View({ phone, w }) {
    const at = lane(phone);
    return (
      <>
        <div className="tb">
          <span className="wn-mut">
            <ArrowLeft />
            <span className="wn-wide">{w.back}</span>
          </span>
          <b data-n="name">{w.name}</b>
          <span className="ready" data-n="ready">
            <Check />
            {w.ready}
          </span>
          <span className="wn-yb" data-n="exp">
            <i data-n="expf" />
            <span data-n="expt" />
          </span>
        </div>
        <div className="wn-pn shelf">
          <div className="wn-tabs wn-wide">
            <span>{w.inserts}</span>
            <b>{w.clips}</b>
          </div>
        </div>
        {LIBRARY.map((name, index) => (
          <div key={name} className="tile" data-n={`t-${name}`} style={place(at.tile(index))}>
            <Pic name={name} />
          </div>
        ))}
        <span className="wn-yb cta" data-n="go" />
        <div className="run" data-n="run">
          <span data-n="stage" />
          <div>
            <i data-n="bar" />
          </div>
        </div>
        <div className="wn-pn view">
          <div className="scr">
            <div className="ly" data-n="host">
              <Pic name="host" fit="cover" />
            </div>
            {CLIPS.map(name => (
              <div key={name} className="ly" data-n={`v-${name}`}>
                <Pic name={name} fit="cover" />
              </div>
            ))}
            <p className="cap" data-n="cap" />
          </div>
        </div>
        <div className="wn-pn tl">
          <b className="ti cc">CC</b>
          <span className="ti t2">
            <Film />
          </span>
          <span className="ti t3">
            <Play />
          </span>
          <div className="lc">
            {w.said.map((word, index) => (
              <i
                key={index}
                data-n={`w${index}`}
                className={CLIP_OF[index] ? undefined : 'fill'}
                style={share(at.words[index]!)}
              >
                {word}
              </i>
            ))}
          </div>
          <div className="li">
            {CLIPS.map((name, clip) => (
              <i key={name} data-n={`h${clip}`} style={share(spanOf(at, clip))} />
            ))}
          </div>
          <div className="lh">
            <Pics name="host" count={phone ? 14 : 22} />
          </div>
          <div className="scan" data-n="scan" />
          <div className="ph" data-n="ph" />
        </div>
        {CLIPS.map((name, clip) => {
          const [left, part] = spanOf(at, clip);
          const width = (part / 100) * at.length;
          return (
            <div
              key={name}
              className="fly"
              data-n={`f${clip}`}
              style={place([at.x + (left / 100) * at.length, at.y, width, at.height])}
            >
              <Pics name={name} count={framesFor(width, at.height)} />
            </div>
          );
        })}
      </>
    );
  },
  draw(t, s, phone, w) {
    const at = lane(phone);
    const scan = s.seg(t, 1100, 2500, 'lin');
    const head = 0.9 * s.seg(t, 5800, 8300, 'lin');
    const playing = t >= 5800;
    const built = t >= BUILT;
    let said = 0;
    at.words.forEach(([left], index) => {
      if (head * 100 >= left) said = index;
    });
    // The words appear behind the scan, then the ones with a clip light up.
    at.words.forEach(([left, width], index) => {
      const heard = 1100 + (1400 * (left + width * 0.4)) / 100;
      const p = s.seg(t, heard, heard + 220, 'back');
      const now = playing && index === said;
      s.set(`w${index}`, {
        s: now ? 1.14 : 0.7 + 0.3 * p,
        y: 6 * (1 - p),
        o: Math.min(1, p * 1.5)
      });
      const clip = CLIP_OF[index];
      if (clip) s.on(`w${index}`, t >= LIT + CLIPS.indexOf(clip) * 90, 'key');
      s.on(`w${index}`, now, 'now');
    });
    // Each clip jumps from the library to its word and lands with a small bounce.
    CLIPS.forEach((name, clip) => {
      const leaves = FIRST + clip * STEP;
      const lands = leaves + FLY;
      const p = s.seg(t, leaves, lands);
      const [fromX, fromY, fromW, fromH] = at.tile(LIBRARY.indexOf(name));
      const [left, part] = spanOf(at, clip);
      const width = (part / 100) * at.length;
      const dx = fromX + fromW / 2 - (at.x + (left / 100) * at.length + width / 2);
      const dy = fromY + fromH / 2 - (at.y + at.height / 2);
      const pop = s.seg(t, lands, lands + 340, 'lin');
      const bump = p < 1 ? 0 : Math.sin(pop * Math.PI * 2) * (1 - pop) * 0.42;
      const sx = fromW / width;
      const sy = fromH / at.height;
      s.set(`f${clip}`, {
        x: dx * (1 - p),
        y: dy * (1 - p) - Math.sin(p * Math.PI) * (phone ? 30 : 60),
        sx: sx + (1 - sx) * p + bump,
        sy: sy + (1 - sy) * p + bump * 0.8,
        o: t >= leaves ? 1 : 0
      });
      s.on(`f${clip}`, p === 1 && pop > 0 && pop < 1, 'flash');
      s.on(`t-${name}`, t >= leaves, 'used');
      s.o(`h${clip}`, t < LIT + clip * 90 || t >= lands ? 0 : 1);
    });
    s.o('go', t < 950 || built ? 1 : 0);
    s.o('run', t >= 950 && !built ? 1 : 0);
    s.txt('go', built ? w.again : w.build);
    s.on('go', built, 'quiet');
    s.press('go', t, 850);
    s.txt('stage', t < 2600 ? w.listen : w.match);
    s.set('bar', { sx: s.seg(t, 900, BUILT, 'lin') });
    s.set('scan', { x: scan * at.length, o: t >= 1100 && t < 2600 ? 1 : 0 });
    // The picture changes under the word.
    const clip = playing ? CLIP_OF[said] : undefined;
    const talks = t < 900 || (playing && t < 8300);
    s.set('ph', { x: head * at.length, o: playing ? 1 : 0 });
    s.set('host', { s: 1.03 + (talks ? 0.012 * Math.sin(t / 130) : 0), o: clip ? 0 : 1 });
    for (const name of CLIPS)
      s.set(`v-${name}`, { s: clip === name ? 1 : 1.18, o: clip === name ? 1 : 0 });
    s.txt('cap', playing ? w.said[said]! : '');
    s.on('cap', Boolean(clip), 'key');
    const sent = s.seg(t, 8450, 9300);
    s.set('expf', { sx: sent, o: sent < 1 ? 0.4 : 0 });
    s.press('exp', t, 8350);
    s.on('exp', !built, 'dim');
    s.txt('expt', t >= 8450 && sent < 1 ? `${Math.round(sent * 100)}%` : w.exp);
    const d = s.seg(t, 9300, 9650, 'back');
    s.set('ready', { y: 8 * (1 - d), s: 0.8 + 0.2 * d, o: Math.min(1, d * 1.4) });
    s.o('name', phone ? 1 - Math.min(1, d * 1.4) : 1);
    const [gx, gy] = s.at('go', phone ? 60 : 50, 6);
    const [ex, ey] = s.at('exp', 0, 8);
    const [rx, ry] = phone ? [gx + 145, gy - 190] : [gx + 180, gy - 30];
    s.cursor(
      t,
      [
        [0, gx + 30, gy + 40],
        [650, gx, gy],
        [1100, gx, gy],
        [1900, rx, ry],
        [7700, rx, ry],
        [8250, ex, ey]
      ],
      [850, 8350]
    );
  }
});
