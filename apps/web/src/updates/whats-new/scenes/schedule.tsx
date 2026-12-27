import { ChevronDown, Link2, Type } from 'lucide-react';
import './schedule.lazy.css';
import { Pic, newsScene, type PicName } from '../stage';

const uk = {
  title: 'Швидкий запуск',
  updates: 'Оновлення',
  ids: 'ID товарів',
  texts: 'Назви, описи й ціни',
  schedule: 'Розклад',
  off: 'Вимкнено',
  every: ['Щогодини', 'Кожні 3 години', 'Кожні 6 годин', 'Щодня', 'Щотижня'],
  save: 'Зберегти',
  go: 'Створити 1 каталог',
  name: 'Каталог 1',
  goods: [
    ['Серум', 'Серум із сяйвом', 'Денний серум', 'Легкий серум'],
    ['Навушники', 'Навушники Pro', 'Тихі навушники', 'Навушники Air'],
    ['Лампа', 'Нічна лампа', 'Лампа для столу', 'Тепла лампа'],
    ['Сумка', 'Міська сумка', 'Сумка на плече', 'Легка сумка'],
    ['Чашка', 'Велика чашка', 'Чашка для кави', 'Біла чашка'],
    ['Годинник', 'Годинник Sport', 'Смарт-годинник', 'Годинник Slim']
  ]
};
const en: typeof uk = {
  title: 'Quick launch',
  updates: 'Updates',
  ids: 'Product IDs',
  texts: 'Names, texts and prices',
  schedule: 'Schedule',
  off: 'Off',
  every: ['Every hour', 'Every 3 hours', 'Every 6 hours', 'Every day', 'Every week'],
  save: 'Save',
  go: 'Create 1 catalog',
  name: 'Catalog 1',
  goods: [
    ['Serum', 'Glow serum', 'Day serum', 'Face serum'],
    ['Headphones', 'Headphones Pro', 'Quiet headphones', 'Headphones Air'],
    ['Lamp', 'Night lamp', 'Desk lamp', 'Warm lamp'],
    ['Bag', 'City bag', 'Shoulder bag', 'Light bag'],
    ['Cup', 'Large cup', 'Coffee cup', 'White cup'],
    ['Watch', 'Sport watch', 'Smart watch', 'Slim watch']
  ]
};

const PICS: readonly PicName[] = ['serum', 'phones', 'lamp', 'bag', 'cup', 'watch'];
const PRICES = [24, 59, 32, 45, 12, 80] as const;
/** What the catalog holds after so many updates; the same moment always reads the same. */
const priceOf = (index: number, turn: number) =>
  `$${PRICES[index]! + [0, 3, -2, 5][(turn + (turn ? index : 0)) % 4]!}`;
const idOf = (index: number, turn: number) =>
  `ID ${1000 + ((3264 + index * 1873 + turn * 3571) % 9000)}`;

const IDS = 700;
const TEXTS = 1300;
const OPEN = 2050;
const PICK = 2800;
const SAVE = 3500;
const CREATE = 4350;
const BORN = 4650;
/** The clock runs three hours to each of these, and the catalog changes as it arrives. */
const TURNS = [6300, 7600, 8900] as const;
const RUN = 700;
const EVERY = 1;

/** A new catalog gets its schedule as it is made, and then changes by itself. */
export default newsScene('schedule', {
  ms: 10400,
  still: 8250,
  words: { uk, en },
  View({ phone, w }) {
    return (
      <>
        <div className="wn-pn form" data-n="form">
          <b className="h">{w.title}</b>
          <div className="lnk">
            <Link2 />
            <span>shop.example/sale</span>
          </div>
          <span className="lb">{w.updates}</span>
          <div className="tg">
            <i data-n="ids">
              <em data-n="idsOn" />
              <b>ID</b>
            </i>
            {w.ids}
          </div>
          <div className="tg">
            <i data-n="texts">
              <em data-n="textsOn" />
              <Type />
            </i>
            {w.texts}
          </div>
          <div className="sch">
            <span className="lb">{w.schedule}</span>
            <span className="sel" data-n="sel">
              <span data-n="val" />
              <ChevronDown />
            </span>
          </div>
          <span className="wn-yb" data-n="go">
            {w.go}
          </span>
          <div className="pop" data-n="pop">
            {w.every.map((label, index) => (
              <span key={label} data-n={`p${index}`}>
                {label}
              </span>
            ))}
            <b data-n="save">{w.save}</b>
          </div>
        </div>
        <div className="cat">
          <div className="hd" data-n="hd">
            <b>{w.name}</b>
            <span>{w.every[EVERY]}</span>
            <div className="clk" data-n="clk">
              <svg className="wn-raw" viewBox="0 0 48 48">
                <circle cx="24" cy="24" r="21" />
              </svg>
              <i data-n="hour" />
              <i className="mn" data-n="min" />
            </div>
            <b className="tm" data-n="tm" />
          </div>
          <div className="goods">
            {PICS.map((name, index) => (
              <div key={name} className="gd" data-n={`g${index}`}>
                <div className="gp">
                  <Pic name={name} fit="cover" />
                </div>
                <div className="gt" data-n={`t${index}`}>
                  <span data-n={`n${index}`} />
                  <div>
                    <b data-n={`c${index}`} />
                    <small data-n={`i${index}`} />
                  </div>
                </div>
                <i className="fl" data-n={`f${index}`} />
              </div>
            ))}
          </div>
          {phone ? null : <div className="wait" data-n="wait" />}
        </div>
      </>
    );
  },
  draw(t, s, phone, w) {
    const picked = t >= SAVE + 60;
    for (const [name, at] of [
      ['ids', IDS],
      ['texts', TEXTS]
    ] as const) {
      const p = s.seg(t, at, at + 220, 'back');
      s.set(`${name}On`, { s: 0.6 + 0.4 * p, o: Math.min(1, p * 1.4) });
      s.press(name, t, at);
    }
    s.txt('val', picked ? w.every[EVERY]! : w.off);
    s.on('sel', picked);
    s.press('sel', t, OPEN);
    const shown = s.seg(t, OPEN + 40, OPEN + 260, 'out') * (1 - s.seg(t, SAVE + 160, SAVE + 340));
    s.set('pop', { y: 10 * (1 - shown), s: 0.97 + 0.03 * shown, o: shown });
    s.on(`p${EVERY}`, t >= PICK - 60);
    s.press(`p${EVERY}`, t, PICK);
    s.press('save', t, SAVE);
    s.press('go', t, CREATE);
    // On the phone the catalog takes the form's place; on the wide canvas they stand side by side.
    const gone = s.seg(t, CREATE + 120, CREATE + 420);
    if (phone) s.set('form', { y: -24 * gone, s: 1 - 0.04 * gone, o: 1 - gone });
    else s.o('form', 1 - 0.55 * gone);
    s.o('wait', 1 - gone);
    const born = s.seg(t, BORN, BORN + 320, 'out');
    s.set('hd', { y: 12 * (1 - born), o: born });
    // The hands run on to the next update and stand between them.
    const hours = 9 + TURNS.reduce((sum, at) => sum + 3 * s.seg(t, at - RUN, at), 0);
    const minutes = Math.round(hours * 60);
    s.set('hour', { r: hours * 30 });
    s.set('min', { r: hours * 360 });
    s.txt(
      'tm',
      `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
    );
    const beat = TURNS.reduce(
      (sum, at) => sum + Math.sin(s.seg(t, at, at + 360, 'lin') * Math.PI),
      0
    );
    s.set('clk', { s: 1 + 0.14 * beat });
    const columns = phone ? 2 : 3;
    PICS.forEach((_, index) => {
      const late = ((index % columns) + Math.floor(index / columns)) * 80;
      const p = s.seg(t, BORN + 60 + late, BORN + 460 + late, 'back');
      let turn = 0;
      let flip = 1;
      let glow = 0;
      for (const at of TURNS) {
        const from = at + late;
        if (t >= from + 150) turn += 1;
        if (t >= from && t < from + 400)
          flip = t < from + 150 ? 1 - s.seg(t, from, from + 150) : s.seg(t, from + 150, from + 400);
        glow += Math.sin(s.seg(t, from, from + 800, 'lin') * Math.PI);
      }
      s.set(`g${index}`, { y: 16 * (1 - p), s: 0.92 + 0.08 * p, o: Math.min(1, p * 1.4) });
      s.set(`t${index}`, { y: 8 * (1 - flip), o: flip });
      s.txt(`n${index}`, w.goods[index]![turn]!);
      s.txt(`c${index}`, priceOf(index, turn));
      s.txt(`i${index}`, idOf(index, turn));
      s.o(`f${index}`, glow);
    });
    const ids = s.at('ids', 4, 8);
    const texts = s.at('texts', 4, 8);
    const sel = s.at('sel', 10, 8);
    const pick = s.at(`p${EVERY}`, 10, 8);
    const save = s.at('save', 10, 8);
    const go = s.at('go', 20, 8);
    s.cursor(
      t,
      [
        [0, ids[0] + 90, ids[1] + 90],
        [IDS - 100, ...ids],
        [IDS + 150, ...ids],
        [TEXTS - 80, ...texts],
        [TEXTS + 200, ...texts],
        [OPEN - 100, ...sel],
        [OPEN + 250, ...sel],
        [PICK - 100, ...pick],
        [PICK + 150, ...pick],
        [SAVE - 100, ...save],
        [SAVE + 200, ...save],
        [CREATE - 100, ...go]
      ],
      [IDS, TEXTS, OPEN, PICK, SAVE, CREATE],
      0,
      CREATE + 250
    );
  }
});
