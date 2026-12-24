import { ArrowRight } from 'lucide-react';
import './inserts.lazy.css';
import { Pic, Pics, newsScene, type PicName } from '../stage';

const uk = {
  was: 'Було',
  now: 'Стало',
  title: 'Вставки',
  look: 'Шукаю вставки',
  found: 'Знайдено',
  swap: 'Замінюю',
  done: 'Замінено'
};
const en: typeof uk = {
  was: 'Before',
  now: 'After',
  title: 'Inserts',
  look: 'Looking for inserts',
  found: 'Found',
  swap: 'Replacing',
  done: 'Replaced'
};

const OLD: readonly PicName[] = ['sunset', 'box', 'lamp', 'phones'];
const NEW: readonly PicName[] = ['serum', 'cup', 'bag', 'watch'];
/** Where the inserts stand in the video. */
const PLACES = [0.1, 0.32, 0.55, 0.78] as const;
const laneOf = (phone: boolean) =>
  phone ? { length: 338, frame: 44, share: 0.16 } : { length: 980, frame: 72, share: 0.13 };

function Screen({ title, set, id }: { title: string; set: readonly PicName[]; id: string }) {
  return (
    <figure>
      <figcaption>{title}</figcaption>
      <div className="scr">
        <div className="ly" data-n={`h${id}`}>
          <Pic name="host" fit="cover" />
        </div>
        {set.map((name, index) => (
          <div key={name} className="ly" data-n={`${id}${index}`}>
            <Pic name={name} fit="cover" />
          </div>
        ))}
      </div>
    </figure>
  );
}

/** The inserts of a finished video are found and replaced; both versions play side by side. */
export default newsScene('inserts', {
  ms: 9400,
  still: 7800,
  words: { uk, en },
  View({ phone, w }) {
    const { length, frame, share } = laneOf(phone);
    const frames = Math.ceil((length * share) / frame);
    return (
      <>
        <div className="duo">
          <Screen title={w.was} set={OLD} id="a" />
          <div className="mid">
            <ArrowRight />
          </div>
          <Screen title={w.now} set={NEW} id="b" />
        </div>
        <div className="wn-pn line">
          <div className="hd">
            <b>{w.title}</b>
            <span className="cnt" data-n="cnt" />
          </div>
          <div className="tr">
            <div className="fs">
              <Pics name="host" count={Math.ceil(length / frame)} />
            </div>
            {PLACES.map((left, index) => (
              <div key={left} className="sl" style={{ left: `${left * 100}%` }}>
                <div className="fl" data-n={`o${index}`}>
                  <Pics name={OLD[index]!} count={frames} />
                </div>
                <div className="fl" data-n={`n${index}`}>
                  <Pics name={NEW[index]!} count={frames} />
                </div>
                <em data-n={`r${index}`} />
              </div>
            ))}
            <div className="scan" data-n="scan" />
            <div className="ph" data-n="ph" />
          </div>
        </div>
      </>
    );
  },
  draw(t, s, phone, w) {
    const { length, frame, share } = laneOf(phone);
    s.set('scan', {
      x: s.seg(t, 400, 2500, 'lin') * length,
      o: Math.min(s.seg(t, 300, 500), 1 - s.seg(t, 2500, 2700))
    });
    let found = 0;
    PLACES.forEach((left, index) => {
      const hit = 400 + 2100 * (left + share / 2);
      if (t >= hit) found += 1;
      const seen = s.seg(t, hit, hit + 260, 'back');
      const from = 3100 + index * 330;
      const p = s.seg(t, from, from + 480);
      s.set(`r${index}`, { s: 1.16 - 0.16 * seen, o: Math.min(1, seen) });
      s.on(`r${index}`, p > 0.5);
      s.set(`o${index}`, { y: -frame * p });
      s.set(`n${index}`, { y: frame * (1 - p) });
    });
    s.txt(
      'cnt',
      found === 0
        ? w.look
        : t < 3100
          ? `${w.found} ${found}`
          : t < 4600
            ? w.swap
            : `${w.done} ${PLACES.length}`
    );
    const at = t < 4900 ? 0.1 + share / 2 : s.seg(t, 4900, 9200, 'lin');
    s.set('ph', { x: at * length, o: s.seg(t, 4600, 4900) });
    PLACES.forEach((left, index) => {
      const on = at >= left && at < left + share;
      const zoom = 1.03 + 0.1 * Math.max(0, Math.min(1, (at - left) / share));
      s.set(`a${index}`, { s: zoom, o: on ? 1 : 0 });
      s.set(`b${index}`, { s: zoom, o: on && (t >= 3580 || index > 0) ? 1 : 0 });
    });
    const y = 1.3 * Math.sin(t / 230);
    s.set('ha', { s: 1.05, y });
    s.set('hb', { s: 1.05, y });
  }
});
