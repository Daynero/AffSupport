import { Check, Circle, Clock, Copy, Paperclip, X } from 'lucide-react';
import './panel.lazy.css';
import { Pic, newsScene, type PicName } from '../stage';

const uk = {
  tabs: ['Провідник', 'Завдання', 'Запуски'],
  result: 'Результат',
  settings: 'Налаштування',
  goods: '3 креативи · по 30 товарів кожен',
  task: 'Деталі завдання',
  image: 'Зображення',
  todo: 'Треба зробити',
  work: 'У роботі',
  done: 'Готово',
  files: 'Файли',
  note: 'Примітка',
  tasks: ['Серум · Польща', 'Лампа · Чехія', 'Сумка · Румунія', 'Чашка · Італія'],
  more: ['Годинник', 'Набір', 'Навушники', 'Постер'],
  text: 'Три нові ролики до п’ятниці',
  said: 'Кращий початок, беремо в тест'
};
const en: typeof uk = {
  tabs: ['Explorer', 'Tasks', 'Launches'],
  result: 'Result',
  settings: 'Settings',
  goods: '3 creatives · 30 products each',
  task: 'Task details',
  image: 'Image',
  todo: 'To do',
  work: 'In progress',
  done: 'Done',
  files: 'Files',
  note: 'Note',
  tasks: ['Serum · Poland', 'Lamp · Czechia', 'Bag · Romania', 'Cup · Italy'],
  more: ['Watch', 'Set', 'Headphones', 'Poster'],
  text: 'Three new videos by Friday',
  said: 'A better start, let’s test it'
};

const PICS: readonly PicName[] = [
  'serum',
  'lamp',
  'bag',
  'cup',
  'watch',
  'box',
  'phones',
  'sunset'
];
/** What went into each of the two launches. */
const CREATIVES: readonly (readonly PicName[])[] = [
  ['serum', 'cup', 'sunset'],
  ['lamp', 'box', 'phones']
];
const FILES = ['serum_1', 'lamp_2', 'bag_1', 'cup_3', 'watch_1', 'box_2', 'phones_1', 'sunset_4'];

/** Where the three lists stand in the row of tabs, in the order they are shown, and for how long. */
const TOUR = [
  { tab: 2, from: 0, to: 4100, item: 0 },
  { tab: 1, from: 4100, to: 6900, item: 1 },
  { tab: 0, from: 6900, to: 9600, item: 0 }
] as const;
/** After its list is there: the press on an item, and the first list's second one. */
const PRESS = 850;
const NEXT = 2350;

const box = (phone: boolean) =>
  phone
    ? { w: 104, h: 124, gap: 9, wide: 3, beside: 1, left: 14, top: 58 }
    : { w: 242, h: 236, gap: 14, wide: 4, beside: 2, left: 14, top: 74 };

/** A launch, a task and a file open beside their list; the list gives way and keeps its tiles. */
export default newsScene('panel', {
  ms: 9600,
  still: 1900,
  words: { uk, en },
  View: ({ w }) => (
    <>
      <div className="tabs">
        {w.tabs.map((tab, index) => (
          <span key={tab} data-n={`t${index}`}>
            {tab}
          </span>
        ))}
      </div>
      {TOUR.map(({ tab }, list) => (
        <div key={tab} className="list" data-n={`l${list}`}>
          {PICS.map((name, index) => (
            <div key={name} className="tile" data-n={`${list}i${index}`}>
              {tab === 1 ? (
                <div className="tk">
                  {index === 1 ? (
                    <span className="on">
                      <Clock />
                      {w.work}
                    </span>
                  ) : (
                    <span>
                      <Circle />
                      {w.todo}
                    </span>
                  )}
                  <b>{[...w.tasks, ...w.more][index]}</b>
                  <hr />
                  <hr />
                  <span>
                    <Paperclip />
                    {2 + ((index * 2 + 3) % 4)}
                  </span>
                </div>
              ) : (
                <>
                  <div className="tp">
                    <Pic name={name} fit="cover" />
                  </div>
                  <b>{FILES[index]}</b>
                </>
              )}
              <i data-n={`${list}o${index}`} />
            </div>
          ))}
        </div>
      ))}
      <div className="side" data-n="side">
        {CREATIVES.map((creatives, index) => (
          <div key={creatives[0]} className="in" data-n={`c${index}`}>
            <div className="hd">
              <b>{FILES[index]}</b>
              <X />
            </div>
            <div className="sub">
              <b>{w.result}</b>
              <span>{w.settings}</span>
            </div>
            <span className="wn-mut">{w.goods}</span>
            <div className="two">
              {creatives.map(name => (
                <Pic key={name} name={name} fit="cover" />
              ))}
            </div>
            {[`${FILES[index]}_catalog`, 'shop.example/sale'].map(value => (
              <div key={value} className="ln">
                <b>{value}</b>
                <Copy />
              </div>
            ))}
          </div>
        ))}
        <div className="in" data-n="c2">
          <div className="hd">
            <b>{w.task}</b>
            <X />
          </div>
          <b>{w.tasks[1]}</b>
          <div className="seg">
            <span>
              <Circle />
              <em className="wn-wide">{w.todo}</em>
            </span>
            <span className="on">
              <Clock />
              <em>{w.work}</em>
            </span>
            <span>
              <Check />
              <em className="wn-wide">{w.done}</em>
            </span>
          </div>
          <div className="say">{w.text}</div>
          <span className="wn-mut">{w.files}</span>
          <div className="two">
            <Pic name="lamp" fit="cover" />
            <Pic name="box" fit="cover" />
            <Pic name="cup" fit="cover" />
          </div>
        </div>
        <div className="in" data-n="c3">
          <div className="hd">
            <b>{w.image}</b>
            <X />
          </div>
          <div className="shot">
            <Pic name="serum" fit="cover" />
          </div>
          <b>{FILES[0]}</b>
          <span className="wn-mut">{w.note}</span>
          <div className="say">{w.said}</div>
        </div>
      </div>
    </>
  ),
  draw(t, s, phone) {
    const { w, h, gap, wide, beside, left, top } = box(phone);
    const place = (index: number, columns: number) =>
      [(index % columns) * (w + gap), Math.floor(index / columns) * (h + gap)] as const;
    const middle = (index: number, columns: number) => {
      const [x, y] = place(index, columns);
      return [left + x + w * 0.62, top + y + h * 0.6] as const;
    };
    let out = 0;
    const seen = [0, 0, 0, 0];
    TOUR.forEach(({ tab, from, to, item }, list) => {
      const last = list === TOUR.length - 1;
      const here = list === 0 ? 1 : s.seg(t, from - 60, from + 160);
      const gone = last ? 0 : s.seg(t, to - 100, to + 40);
      s.o(`l${list}`, here * (1 - gone));
      s.on(`t${tab}`, t >= from && (last || t < to));
      const open = s.seg(t, from + PRESS + 50, from + PRESS + 600, 'out');
      const moved = t >= to && !last ? 0 : open;
      out += open * (1 - gone);
      const second = list === 0 ? s.seg(t, NEXT + 30, NEXT + 230) : 0;
      if (list === 0) {
        seen[0] = 1 - second;
        seen[1] = t < to ? second : 0;
      } else if (t >= from) seen[list + 1] = 1;
      PICS.forEach((_, index) => {
        const [x0, y0] = place(index, wide);
        const [x1, y1] = place(index, beside);
        s.set(`${list}i${index}`, { x: x0 + (x1 - x0) * moved, y: y0 + (y1 - y0) * moved });
        const chosen = t < from + PRESS ? 0 : list === 0 && t >= NEXT ? 1 : item;
        s.o(`${list}o${index}`, t >= from + PRESS && index === chosen ? 1 : 0);
      });
    });
    if (t >= TOUR[1].from) seen[0] = seen[1] = 0;
    if (t >= TOUR[2].from) seen[2] = 0;
    seen.forEach((value, index) => s.o(`c${index}`, value));
    s.set('side', { x: 40 * (1 - out), o: out });

    const [a0, a1] = [middle(0, wide), middle(1, beside)];
    const [b, c] = [middle(1, wide), middle(0, wide)];
    const tasks = s.at('t1', 8, 8);
    const files = s.at('t0', 8, 8);
    s.cursor(
      t,
      [
        [0, a0[0] + 60, a0[1] + 90],
        [750, ...a0],
        [1500, ...a0],
        [2200, ...a1],
        [3100, ...a1],
        [3850, ...tasks],
        [4300, ...tasks],
        [4850, ...b],
        [5900, ...b],
        [6650, ...files],
        [7100, ...files],
        [7650, ...c],
        [8600, ...c]
      ],
      [PRESS, NEXT, 4000, TOUR[1].from + PRESS, 6800, TOUR[2].from + PRESS]
    );
  }
});
