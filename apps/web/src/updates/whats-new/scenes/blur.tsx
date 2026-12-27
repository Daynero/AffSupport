import { Droplet, Film, Play } from 'lucide-react';
import './blur.lazy.css';
import { Pic, Pics, newsScene, type PicName } from '../stage';

const uk = {
  said: ['КАВА', 'СУМКА', 'ГОДИННИК', 'ПОСИЛКА', 'СОНЦЕ'],
  file: 'Кава.mp4',
  chosen: 'Вибрано: 3',
  blur: 'Блюр'
};
const en: typeof uk = {
  said: ['COFFEE', 'BAG', 'WATCH', 'PARCEL', 'SUN'],
  file: 'Coffee.mp4',
  chosen: 'Selected: 3',
  blur: 'Blur'
};

const CLIPS: readonly PicName[] = ['cup', 'bag', 'watch', 'box', 'sunset'];
/** Where each insert ends on the lane, in percent; it begins where the one before it ended. */
const ENDS = [21, 40, 61, 80, 100] as const;
const startOf = (clip: number) => (clip === 0 ? 0 : ENDS[clip - 1]!);
/** The first three are chosen: a press on one, Shift and a press on the third. */
const CHOSEN = 3;
const lane = (phone: boolean) => (phone ? { x: 28, length: 320 } : { x: 54, length: 962 });

const FIRST = 800;
const SHIFT = 1850;
const TURN = 3000;
const GRAB = 3900;
const DROP = 5000;
const PLAY = 5500;
const END = 8700;
const FROM = 50;
const TO = 90;

/** Three inserts chosen on the timeline, and one slider blurs them all. */
export default newsScene('blur', {
  ms: 9300,
  still: 5300,
  words: { uk, en },
  View({ phone, w }) {
    return (
      <>
        <div className="wn-pn view">
          <div className="scr">
            {CLIPS.map((name, clip) => (
              <div key={name} className="ly" data-n={`v${clip}`}>
                <Pic name={name} fit="cover" />
                {clip < CHOSEN && (
                  <>
                    <div className="soft" data-n={`vs${clip}`}>
                      <Pic name={name} fit="cover" />
                    </div>
                    <div className="hard" data-n={`vh${clip}`}>
                      <Pic name={name} fit="cover" />
                    </div>
                  </>
                )}
              </div>
            ))}
            <p className="cap" data-n="cap" />
          </div>
        </div>
        <div className="wn-pn side">
          <div data-n="side">
            <b className="h" data-n="head" />
            <div className="row">
              <span>{w.blur}</span>
              <span className="sw" data-n="sw">
                <i className="lit" data-n="lit" />
                <i className="kn" data-n="kn" />
              </span>
              <span className="num" data-n="num" />
            </div>
            <div className="sl" data-n="sl">
              <i data-n="fill" />
              <u data-n="th" />
            </div>
          </div>
        </div>
        <div className="wn-pn tl">
          <span className="ti t1">
            <Film />
          </span>
          <span className="ti t2">
            <Play />
          </span>
          <div className="li">
            {CLIPS.map((name, clip) => {
              const count = phone ? 3 : 5;
              return (
                <div
                  key={name}
                  className="cl"
                  data-n={`c${clip}`}
                  style={{ left: `${startOf(clip)}%`, width: `${ENDS[clip]! - startOf(clip)}%` }}
                >
                  <div className="fr">
                    <Pics name={name} count={count} />
                  </div>
                  {clip < CHOSEN && (
                    <>
                      <div className="fr hazy" data-n={`cs${clip}`}>
                        <Pics name={name} count={count} />
                      </div>
                      <i className="dr" data-n={`d${clip}`}>
                        <Droplet />
                      </i>
                      <i className="ring" data-n={`r${clip}`} />
                    </>
                  )}
                </div>
              );
            })}
          </div>
          <div className="lh">
            <Pics name="host" count={phone ? 14 : 22} />
          </div>
          <div className="ph" data-n="ph" />
        </div>
        <span className="key" data-n="key">
          Shift
        </span>
      </>
    );
  },
  draw(t, s, phone, w) {
    const { x, length } = lane(phone);
    const track = s.el('sl')?.offsetWidth ?? 0;
    const turned = s.seg(t, TURN, TURN + 220, 'out');
    const drawn = s.seg(t, GRAB + 100, DROP);
    const percent = t < TURN ? 0 : FROM + (TO - FROM) * drawn;
    const strength = (percent / 100) * turned;
    // Playback runs from the first insert to the last.
    const head = 0.97 * s.seg(t, PLAY, END - 200, 'lin');
    const now = Math.max(
      0,
      ENDS.findIndex(end => head * 100 < end)
    );
    const inside = (head * 100 - startOf(now)) / (ENDS[now]! - startOf(now));
    CLIPS.forEach((_, clip) => {
      s.set(`v${clip}`, { s: 1 + 0.07 * (clip === now ? inside : 0), o: clip === now ? 1 : 0 });
      if (clip >= CHOSEN) return;
      s.o(`vs${clip}`, Math.min(1, strength * 3.4));
      s.o(`vh${clip}`, Math.min(1, Math.max(0, strength * 2.2 - 0.62)));
      s.o(`cs${clip}`, Math.min(1, strength * 1.6));
      const at = clip === 0 ? FIRST : SHIFT + (clip - 1) * 110;
      const p = s.seg(t, at, at + 260, 'back');
      s.set(`r${clip}`, { s: 1.06 - 0.06 * p, o: Math.min(1, p * 1.4) });
      const d = s.seg(t, TURN + 60 + clip * 90, TURN + 360 + clip * 90, 'back');
      s.set(`d${clip}`, { s: 0.4 + 0.6 * d, o: Math.min(1, d * 1.4) });
    });
    s.txt('cap', w.said[now]!);
    const pop = s.seg(inside, 0, 0.16, 'back');
    s.set('cap', { s: t < PLAY ? 1 : 0.86 + 0.14 * pop });
    const seen = s.seg(t, FIRST, FIRST + 260, 'out');
    s.set('side', { y: 10 * (1 - seen), o: seen });
    s.txt('head', t < SHIFT ? w.file : w.chosen);
    s.txt('num', `${Math.round(percent)}%`);
    s.o('lit', turned);
    s.set('kn', { x: (phone ? 16 : 22) * turned });
    s.press('sw', t, TURN);
    s.set('fill', { sx: percent / 100 });
    const held = s.seg(t, GRAB - 100, GRAB) * (1 - s.seg(t, DROP, DROP + 160));
    s.set('th', { x: (track * percent) / 100, s: 1 + 0.18 * held });
    s.set('ph', { x: head * length });
    // The cursor: two inserts, the switch, the slider.
    const on = (clip: number) => x + ((startOf(clip) + ENDS[clip]!) / 200) * length;
    const [, laneY] = s.at('c0', 0, phone ? 8 : 14);
    const [swX, swY] = s.at('sw', 4, 6);
    const [slX, slY] = s.at('sl', 0, 2);
    const knob = (value: number) => slX - track / 2 + (track * value) / 100;
    const third = on(2);
    const key =
      s.seg(t, SHIFT - 500, SHIFT - 300, 'back') * (1 - s.seg(t, SHIFT + 450, SHIFT + 650));
    s.set('key', {
      x: third + (phone ? -58 : -92),
      y: laneY - (phone ? 6 : 8),
      s: (0.8 + 0.2 * key) * (1 - 0.06 * Math.max(0, 1 - Math.abs(t - SHIFT) / 150)),
      o: Math.min(1, key * 1.2)
    });
    s.cursor(
      t,
      [
        [0, on(0) + 50, laneY + (phone ? 26 : 70)],
        [FIRST - 100, on(0), laneY],
        [FIRST + 200, on(0), laneY],
        [SHIFT - 100, third, laneY],
        [SHIFT + 350, third, laneY],
        [TURN - 100, swX, swY],
        [TURN + 200, swX, swY],
        [GRAB - 50, knob(FROM), slY],
        [GRAB + 100, knob(FROM), slY],
        [DROP, knob(TO), slY]
      ],
      [FIRST, SHIFT, TURN, GRAB],
      0,
      PLAY
    );
  }
});
