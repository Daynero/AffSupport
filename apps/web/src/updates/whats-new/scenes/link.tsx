import { Check, Link2 } from 'lucide-react';
import './link.lazy.css';
import { Pic, newsScene, type PicName } from '../stage';

const uk = {
  title: 'Вміст каталогу',
  tabs: ['Посилання', 'Ціна', 'Текст', 'Знайти → замінити', 'Відео'],
  now: 'Зараз',
  next: 'Нове посилання',
  sum: 'Зміниться',
  scope: '1 каталог · 100 рядків',
  done: 'Посилання замінено',
  back: 'Повернути',
  go: 'Замінити',
  goods: ['Серум', 'Навушники', 'Лампа', 'Сумка', 'Чашка', 'Годинник', 'Набір', 'Постер']
};
const en: typeof uk = {
  title: 'Catalog content',
  tabs: ['Link', 'Price', 'Text', 'Find → replace', 'Video'],
  now: 'Now',
  next: 'New link',
  sum: 'Will change',
  scope: '1 catalog · 100 rows',
  done: 'Link replaced',
  back: 'Revert',
  go: 'Replace',
  goods: ['Serum', 'Headphones', 'Lamp', 'Bag', 'Cup', 'Watch', 'Set', 'Poster']
};

const PICS: readonly PicName[] = [
  'serum',
  'phones',
  'lamp',
  'bag',
  'cup',
  'watch',
  'box',
  'sunset'
];
const LINK = 'https://shop.example/sale';

/** One new link, and every product of the catalog leads to it. */
export default newsScene('link', {
  ms: 8800,
  still: 6000,
  words: { uk, en },
  View({ phone, w }) {
    const shop = phone ? 'shop…' : 'shop.example';
    return (
      <>
        <div className="wn-pn form">
          <b className="h">{w.title}</b>
          <div className="chips wn-wide">
            {w.tabs.map((tab, index) => (
              <span key={tab} className={index === 0 ? 'on' : undefined}>
                {tab}
              </span>
            ))}
          </div>
          <div className="fd">
            <span>{w.now}</span>
            <div className="old">
              <Link2 />
              <span data-n="now">shop.example/old</span>
            </div>
          </div>
          <div className="fd">
            <span>{w.next}</span>
            <div className="in1" data-n="f">
              <span data-n="v" />
              <u data-n="u" />
            </div>
          </div>
          <div className="bot">
            <div className="sum wn-wide" data-n="sum">
              {w.sum}
              <b>{w.scope}</b>
            </div>
            <div className="dn1" data-n="done">
              <Check />
              <span>{w.done}</span>
              <b>{w.back}</b>
            </div>
            <span className="wn-yb" data-n="go">
              {w.go}
            </span>
          </div>
        </div>
        <div className="goods">
          {PICS.slice(0, phone ? 6 : 8).map((name, index) => (
            <div key={name} className="gd">
              <div className="gp">
                <Pic name={name} fit="cover" />
              </div>
              <div className="gt">
                <span>{w.goods[index]}</span>
                <div className="lk">
                  <b data-n={`a${index}`}>{shop}/old</b>
                  <b className="nw" data-n={`b${index}`}>
                    {shop}/sale
                  </b>
                </div>
                <i className="fl" data-n={`f${index}`} />
              </div>
            </div>
          ))}
        </div>
      </>
    );
  },
  draw(t, s, phone) {
    const [fx, fy] = s.at('f', 30, 8);
    const [bx, by] = s.at('go', 30, 8);
    const columns = phone ? 3 : 4;
    const typing = t > 800 && t < 2700;
    s.txt('v', t >= 1500 ? LINK : '');
    s.o('v', s.seg(t, 1500, 1620));
    s.txt('now', t >= 5250 ? 'shop.example/sale' : 'shop.example/old');
    s.on('f', typing);
    s.o('u', typing && t % 900 < 520 ? 1 : 0);
    s.press('go', t, 2900);
    s.o('go', 1 - (phone ? 1 : 0.55) * s.seg(t, phone ? 4900 : 3000, phone ? 5150 : 3200));
    PICS.forEach((_, index) => {
      const from = 3250 + ((index % columns) + Math.floor(index / columns)) * 330;
      const p = s.seg(t, from, from + 480);
      s.set(`a${index}`, { y: -26 * p, o: 1 - p });
      s.set(`b${index}`, { y: 26 * (1 - p), o: p });
      s.o(`f${index}`, Math.sin(s.seg(t, from, from + 1000, 'lin') * Math.PI));
    });
    const d = s.seg(t, 5250, 5600, 'out');
    s.o('sum', 1 - s.seg(t, 5050, 5250));
    s.set('done', { y: 12 * (1 - d), o: d });
    s.cursor(
      t,
      [
        [0, fx + 60, fy + 90],
        [750, fx, fy],
        [2100, fx, fy],
        [2750, bx, by],
        [3500, bx, by],
        [4300, bx + 30, by + (phone ? 4 : 30)]
      ],
      [850, 2900],
      0,
      3900
    );
  }
});
