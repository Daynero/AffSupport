import { Download, Monitor, Smartphone, Tablet, Undo2 } from 'lucide-react';
import './landing.lazy.css';
import { Pic, newsScene } from '../stage';

const uk = {
  before: 'Сироватка для обличчя',
  after: 'Сяйво щодня',
  lead: 'Легка текстура на кожен день',
  buy: 'Замовити за',
  today: 'Сьогодні',
  own: 'Знайти своє',
  find: 'Що знайти',
  by: 'На що замінити',
  go: 'Замінити',
  done: 'Замінено 3 місця',
  out: 'Експортувати'
};
const en: typeof uk = {
  before: 'A serum for the face',
  after: 'Glow every day',
  lead: 'A light texture for every day',
  buy: 'Order for',
  today: 'Today',
  own: 'Find your own',
  find: 'Find',
  by: 'Replace with',
  go: 'Replace',
  done: 'Replaced 3 places',
  out: 'Export'
};

const OLD = '$24';
const NEW = '$19';
/** When the text is pressed, and the two fields, «Replace» and the phone. */
const AT = { text: 850, find: 2950, by: 3850, go: 4900, phone: 7000 };
/** Three presses in a row take the whole line: one alone only puts the caret. */
const TRIPLE = [AT.text, AT.text + 170, AT.text + 340];
const TYPE = AT.text + 850;

const Price = ({ id }: { id: string }) => (
  <span className="pr">
    <i data-n={`m${id}`} />
    <b data-n={`a${id}`}>{OLD}</b>
    <b data-n={`b${id}`}>{NEW}</b>
  </span>
);

const Page = ({ w, id }: { w: typeof uk; id: string }) => (
  <div className={`pg ${id}`} data-n={id}>
    <div className="ph">
      <b>Glow</b>
      <span>
        {w.today} <Price id={`${id}0`} />
      </span>
    </div>
    <div className="pb">
      <div className="pt">
        <div className="hl">
          <i data-n={`${id}f`} />
          <b data-n={`${id}h`} />
        </div>
        <span>{w.lead}</span>
        <div className="big">
          <Price id={`${id}1`} />
        </div>
        <div className="buy">
          {w.buy} <Price id={`${id}2`} />
        </div>
      </div>
      <div className="pp">
        <Pic name="serum" fit="cover" />
      </div>
    </div>
  </div>
);

/** A landing is edited on the page itself: its text, then one price in every place, then its phone view. */
export default newsScene('landing', {
  ms: 9400,
  still: 6300,
  words: { uk, en },
  View: ({ w }) => (
    <>
      <div className="bar">
        <b>glow-lp.zip</b>
        <div className="dev wn-wide">
          <span data-n="d0">
            <Monitor />
          </span>
          <span>
            <Tablet />
          </span>
          <span data-n="d1">
            <Smartphone />
          </span>
        </div>
        <Undo2 className="wn-wide" />
        <span className="wn-yb">
          <Download />
          <em className="wn-wide">{w.out}</em>
        </span>
      </div>
      <div className="view">
        <Page w={w} id="pd" />
        <Page w={w} id="pm" />
      </div>
      <div className="wn-pn find">
        <b className="h">{w.own}</b>
        <div className="in1" data-n="f0">
          <span className="hint" data-n="h0">
            {w.find}
          </span>
          <b data-n="v0" />
        </div>
        <div className="in1" data-n="f1">
          <span className="hint" data-n="h1">
            {w.by}
          </span>
          <b data-n="v1" />
        </div>
        <span className="go" data-n="go">
          {w.go}
        </span>
        <span className="dn" data-n="dn">
          {w.done}
        </span>
      </div>
    </>
  ),
  draw(t, s, phone, w) {
    const typed = (text: string, from: number, each: number) =>
      text.slice(0, Math.max(0, Math.floor((t - from) / each)));
    const writing = t >= AT.text && t < AT.find - 250;
    const title = t < TYPE ? w.before : typed(w.after, TYPE, 70);
    const taken = t >= TRIPLE[2]! && t < TYPE;
    // A narrow editor has no row of devices: its page is a phone's already.
    const small = phone ? 0 : s.seg(t, AT.phone + 50, AT.phone + 500);
    s.set('pd', { s: 1 - 0.06 * small, o: 1 - small });
    s.set('pm', { s: 0.94 + 0.06 * small, o: small });
    s.on('d0', t < AT.phone);
    s.on('d1', t >= AT.phone);
    for (const id of ['pd', 'pm']) {
      s.txt(`${id}h`, title);
      s.on(`${id}h`, taken);
      s.o(`${id}f`, writing ? 1 : 0);
      for (let index = 0; index < 3; index += 1) {
        const from = AT.go + 150 + index * 260;
        const p = s.seg(t, from, from + 420);
        s.set(`a${id}${index}`, { y: -14 * p, o: 1 - p });
        s.set(`b${id}${index}`, { y: 14 * (1 - p), o: p });
        s.o(`m${id}${index}`, s.seg(t, AT.find + 500, AT.find + 700) * (1 - s.seg(t, 6500, 6800)));
      }
    }
    // Once replaced, the new price is the one to find next, as in the editor.
    const replaced = t >= AT.go + 750;
    const find = replaced ? NEW : typed(OLD, AT.find + 100, 130);
    const by = replaced ? '' : typed(NEW, AT.by + 100, 130);
    s.txt('v0', find);
    s.txt('v1', by);
    s.o('h0', find ? 0 : 1);
    s.o('h1', by ? 0 : 1);
    s.on('f0', t >= AT.find && t < AT.by);
    s.on('f1', t >= AT.by && t < AT.go);
    s.on('go', by === NEW);
    s.press('go', t, AT.go);
    const done = s.seg(t, AT.go + 750, AT.go + 1050, 'out');
    s.set('dn', { y: 8 * (1 - done), o: done });

    const [hx, hy] = s.at('pdh', phone ? 20 : 60, 10);
    const [fx, fy] = s.at('f0', 10, 8);
    const [bx, by1] = s.at('f1', 10, 8);
    const [gx, gy] = s.at('go', 10, 8);
    const [dx, dy] = phone ? [gx, gy] : s.at('d1', 4, 6);
    s.cursor(
      t,
      [
        [0, hx + 70, hy + 110],
        [700, hx, hy],
        [2250, hx, hy],
        [2800, fx, fy],
        [3350, fx, fy],
        [3750, bx, by1],
        [4350, bx, by1],
        [4750, gx, gy],
        [6200, gx, gy],
        [6850, dx, dy],
        [7500, dx, dy]
      ],
      [...TRIPLE, AT.find, AT.by, AT.go, ...(phone ? [] : [AT.phone])],
      0,
      phone ? 6300 : 8000
    );
  }
});
