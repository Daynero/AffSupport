import { ArrowRight, Check, Link2, Play } from 'lucide-react';
import './swap.lazy.css';
import { Pic, newsScene } from '../stage';

const uk = {
  name: 'Серум_v3_catalog',
  same: 'Посилання те саме',
  title: 'Підмінити відео',
  was: 'Було',
  now: 'Стало',
  no: 'Відмовитись',
  go: 'Замінити',
  done: 'Відео замінено'
};
const en: typeof uk = {
  name: 'Serum_v3_catalog',
  same: 'Same link',
  title: 'Swap video',
  was: 'Before',
  now: 'After',
  no: 'Decline',
  go: 'Replace',
  done: 'Video replaced'
};

const gridOf = (phone: boolean) => (phone ? { count: 6, columns: 3 } : { count: 10, columns: 5 });

/** The catalog keeps its address; the video in every row is another one. */
export default newsScene('swap', {
  ms: 8800,
  still: 4960,
  words: { uk, en },
  View: ({ phone, w }) => (
    <>
      <div className="wn-pn cat">
        <div className="hd">
          <span className="ti">
            <Play />
          </span>
          <div>
            <b>{w.name}</b>
            <span className="wn-mut">
              {phone ? w.same : 'catalog-videos.soty.pp.ua/feeds/3f9c2a7b….csv'}
            </span>
          </div>
          <span className="bs">
            <Pic name="host" />
            <ArrowRight />
            <Pic name="man" />
          </span>
          <span className="adr">
            <Link2 />
            {w.same}
          </span>
        </div>
        <div className="gr">
          {Array.from({ length: gridOf(phone).count }, (_, index) => (
            <div key={index} className="cl">
              <div className="flp" data-n={`o${index}`}>
                <Pic name="host" fit="cover" />
              </div>
              <div className="flp" data-n={`n${index}`}>
                <Pic name="man" fit="cover" />
              </div>
              <i className="pl">
                <Play />
              </i>
            </div>
          ))}
        </div>
      </div>
      <div className="veil" data-n="veil" />
      <div className="win" data-n="win">
        <b className="h">{w.title}</b>
        <div className="two">
          <figure>
            <figcaption>{w.was}</figcaption>
            <div className="vid">
              <Pic name="host" fit="cover" />
            </div>
          </figure>
          <figure>
            <figcaption>{w.now}</figcaption>
            <div className="vid emp">
              <div className="nv" data-n="nv">
                <Pic name="man" fit="cover" />
              </div>
            </div>
          </figure>
        </div>
        <div className="ft">
          <span className="wn-gb wn-wide">{w.no}</span>
          <span className="wn-yb" data-n="go">
            {w.go}
          </span>
        </div>
      </div>
      <div className="wn-ok" data-n="ok">
        <Check />
        {w.done}
      </div>
    </>
  ),
  draw(t, s, phone) {
    const opens = s.seg(t, 500, 950, 'out');
    const closes = s.seg(t, 4000, 4350);
    const seen = opens * (1 - closes);
    s.o('veil', seen * 0.72);
    s.set('win', {
      y: 26 * (1 - opens) + 14 * closes,
      s: 0.96 + 0.04 * opens - 0.03 * closes,
      o: seen
    });
    const p = s.seg(t, 1500, 2400);
    s.set('nv', {
      x: (phone ? 60 : 260) * (1 - p),
      y: -Math.sin(p * Math.PI) * 20,
      r: 5 * (1 - p),
      o: s.seg(t, 1500, 1750)
    });
    s.press('go', t, 3800);
    const { count, columns } = gridOf(phone);
    for (let index = 0; index < count; index += 1) {
      const from = 4350 + ((index % columns) + Math.floor(index / columns)) * 190;
      const turn = s.seg(s.seg(t, from, from + 560), 0.3, 0.7);
      const swell = s.seg(t, from, from + 280) - s.seg(t, from + 280, from + 560);
      s.set(`o${index}`, { s: 1 + 0.06 * swell, o: 1 - turn });
      s.set(`n${index}`, {
        s: 1.08 - 0.08 * s.seg(t, from, from + 560) + 0.04 * swell,
        o: turn
      });
    }
    const d = s.seg(t, 5700, 6080, 'back');
    s.set('ok', { y: 24 * (1 - d), o: Math.min(1, d * 1.4) });
    const [bx, by] = s.at('go', 10, 8);
    s.cursor(
      t,
      [
        [0, bx - 60, by + 60],
        [2700, bx - 60, by + 60],
        [3600, bx, by]
      ],
      [3800],
      2300,
      4100
    );
  }
});
