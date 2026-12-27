import { Check, Circle, Clock, Copy, Link2, Rocket } from 'lucide-react';
import './task.lazy.css';
import { Pic, newsScene } from '../stage';

const uk = {
  name: 'Серум · Польща',
  todo: 'Треба зробити',
  work: 'У роботі',
  done: 'Готово',
  files: 'Файли',
  made: 'Каталоги й запуски',
  goods: 'товарів',
  quick: 'Швидкий запуск',
  go: 'Створити',
  copied: 'Скопійовано'
};
const en: typeof uk = {
  name: 'Serum · Poland',
  todo: 'To do',
  work: 'In progress',
  done: 'Done',
  files: 'Files',
  made: 'Catalogs and launches',
  goods: 'products',
  quick: 'Quick launch',
  go: 'Create',
  copied: 'Copied'
};

const LINK = 'https://shop.example/serum';
const tilesOf = (phone: boolean) => (phone ? 4 : 8);

/** A file of a task becomes a catalog without leaving the task. */
export default newsScene('task', {
  ms: 9600,
  still: 7600,
  words: { uk, en },
  View: ({ phone, w }) => (
    <>
      <div className="wn-pn tk">
        <div className="hdr">
          <b className="h">{w.name}</b>
          <div className="seg3">
            <span data-n="s0">
              <Circle />
              <em>{w.todo}</em>
            </span>
            <span data-n="s1">
              <Clock />
              <em>{w.work}</em>
            </span>
            <span data-n="s2">
              <Check />
              <em>{w.done}</em>
            </span>
          </div>
        </div>
        <div className="cols">
          <div>
            <b className="h2">{w.files}</b>
            <div className="file">
              <div className="fp">
                <Pic name="serum" fit="cover" />
              </div>
              <div className="fi">
                <b>serum_pl_1.mp4</b>
                <span className="rk" data-n="rk">
                  <Rocket />
                </span>
              </div>
            </div>
          </div>
          <div>
            <b className="h2">{w.made}</b>
            <div className="slot" data-n="slot">
              <div className="res" data-n="row">
                <div className="row">
                  <span className="st">
                    <i className="sp" data-n="sp" />
                    <i className="dn" data-n="dn">
                      <Check />
                    </i>
                  </span>
                  <b>serum_pl_1_catalog</b>
                  <span className="cp" data-n="cp">
                    <i data-n="c0">
                      <Copy />
                    </i>
                    <i className="g" data-n="c1">
                      <Check />
                    </i>
                  </span>
                </div>
                <div className="bar">
                  <i data-n="bar" />
                </div>
                <div className="tg">
                  {Array.from({ length: tilesOf(phone) }, (_, index) => (
                    <div key={index} data-n={`t${index}`}>
                      <Pic name="serum" fit="cover" />
                    </div>
                  ))}
                </div>
                <span className="cnt">
                  <b data-n="cnt" /> {w.goods}
                </span>
              </div>
            </div>
          </div>
        </div>
        <div className="fly" data-n="fly">
          <Rocket />
        </div>
      </div>
      <div className="veil" data-n="veil" />
      <div className="win" data-n="win">
        <b className="h">{w.quick}</b>
        <div className="cr">
          <Pic name="serum" />
          <div className="in1">
            <Link2 />
            <span data-n="url" />
          </div>
        </div>
        <div className="ft">
          <span className="wn-mut">100 {w.goods}</span>
          <span className="wn-yb" data-n="go">
            {w.go}
          </span>
        </div>
      </div>
      <div className="tip" data-n="tip">
        {w.copied}
      </div>
    </>
  ),
  draw(t, s, phone) {
    const [rx, ry] = s.at('rk', 6, 8);
    const [gx, gy] = s.at('go', 10, 8);
    const [cx, cy] = s.at('cp', 4, 6);
    const [dx, dy] = s.at('s2', 14, 10);
    s.press('rk', t, 1100);
    const opens = s.seg(t, 1200, 1600, 'out');
    const closes = s.seg(t, 3300, 3600);
    const seen = opens * (1 - closes);
    s.o('veil', seen * 0.7);
    s.set('win', {
      y: 24 * (1 - opens) + 12 * closes,
      s: 0.96 + 0.04 * opens - 0.03 * closes,
      o: seen
    });
    s.txt('url', LINK.slice(0, Math.round(LINK.length * s.seg(t, 1750, 2500, 'lin'))));
    s.press('go', t, 3100);
    // The rocket flies from the file to the catalog it becomes.
    const flight = s.seg(t, 3550, 4350);
    const [ax, ay] = s.at('rk');
    const [bx, by] = s.at('slot');
    const half = phone ? 22 : 36;
    const arc = Math.sin(flight * Math.PI);
    s.set('fly', {
      x: ax - half + (bx - ax) * flight,
      y: ay - half + (by - ay) * flight - arc * (phone ? 30 : 90),
      r: 45 * arc,
      s: 1 + 0.25 * arc,
      o: s.seg(t, 3500, 3650) * (1 - s.seg(t, 4250, 4400))
    });
    const row = s.seg(t, 4250, 4600, 'back');
    s.set('row', { s: 0.94 + 0.06 * row, o: Math.min(1, row) });
    const filled = s.seg(t, 4500, 6000);
    s.set('bar', { sx: filled });
    s.txt('cnt', String(Math.round(100 * filled)));
    const tiles = tilesOf(phone);
    for (let index = 0; index < tiles; index += 1) {
      const from = 4600 + index * (1200 / tiles);
      const p = s.seg(t, from, from + 360, 'back');
      s.set(`t${index}`, { s: 0.6 + 0.4 * p, o: Math.min(1, p) });
    }
    const ready = s.seg(t, 6000, 6300, 'back');
    s.set('sp', { r: (t * 0.42) % 360, o: 1 - s.seg(t, 5950, 6100) });
    s.set('dn', { s: ready, o: Math.min(1, ready) });
    s.o('cp', s.seg(t, 6100, 6300));
    const copied = s.seg(t, 7050, 7200);
    s.o('c0', 1 - copied);
    s.o('c1', copied);
    const tip = s.seg(t, 7050, 7300, 'back') * (1 - s.seg(t, 8000, 8250));
    s.set('tip', {
      x: cx - (phone ? 92 : 104),
      y: cy - (phone ? 62 : 74) + 8 * (1 - tip),
      o: Math.max(0, tip)
    });
    const finished = t >= 8450;
    s.on('s0', t < 3300);
    s.on('s1', t >= 3300 && !finished);
    s.on('s2', finished);
    s.cursor(
      t,
      [
        [0, rx - 120, ry + 60],
        [950, rx, ry],
        [1500, rx, ry],
        [2900, gx, gy],
        [3700, gx, gy],
        [6100, gx, gy],
        [6900, cx, cy],
        [7500, cx, cy],
        [8350, dx, dy]
      ],
      [1100, 3100, 7050, 8450]
    );
  }
});
