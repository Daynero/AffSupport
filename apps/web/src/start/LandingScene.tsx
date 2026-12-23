import { Check, Download, Plus } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { useI18n } from '../i18n';
import type { Scene, SceneProps } from './LiveScene';
import { Bar, SceneButton, between, clamp, cx, ease, useSceneWords } from './scene-kit';

type Page = {
  site: string;
  /** The old name and the new one, as the headline, «tips from…» and «write to…» need them. */
  names: ReadonlyArray<readonly [string, string]>;
  under: string;
  product: string;
  price: string;
  was: string;
  before: string;
  after: string;
  tips: readonly [string, string];
  read: string;
  write: string;
  order: string;
  file: string;
};

/** An invented landing page in three languages: a reader sees their own turn into another. */
const PAGES: Record<'uk' | 'en' | 'es', Page> = {
  uk: {
    site: 'Зелена хата',
    names: [
      ['Ірина Коваль', 'Олена Шевченко'],
      ['Ірини Коваль', 'Олени Шевченко'],
      ['Ірині Коваль', 'Олені Шевченко']
    ],
    under: 'Сад без хвороб',
    product: 'Добриво «Садолік»',
    price: '499 грн',
    was: '998 грн',
    before: 'Урожай для всієї родини',
    after: 'Яблука без плям і червів',
    tips: ['Поради ', ''],
    read: 'читають тисячі людей.',
    write: 'Напишіть ',
    order: 'Замовити',
    file: 'zelena-hata-uk.zip'
  },
  en: {
    site: 'Green House',
    names: [
      ['Iryna Koval', 'Olena Shevchenko'],
      ['Iryna Koval’s', 'Olena Shevchenko’s'],
      ['Iryna Koval', 'Olena Shevchenko']
    ],
    under: 'A garden without disease',
    product: 'Sadolik fertilizer',
    price: '499 UAH',
    was: '998 UAH',
    before: 'A harvest for the whole family',
    after: 'Apples with no spots or worms',
    tips: ['Read ', ' tips:'],
    read: 'thousands already do.',
    write: 'Write to ',
    order: 'Order',
    file: 'zelena-hata-en.zip'
  },
  es: {
    site: 'Casa Verde',
    names: [
      ['', 'Olena Shevchenko'],
      ['', 'Olena Shevchenko'],
      ['', 'Olena Shevchenko']
    ],
    under: 'Un jardín sin enfermedades',
    product: 'Fertilizante Sadolik',
    price: '499 UAH',
    was: '998 UAH',
    before: '',
    after: 'Manzanas sin manchas ni gusanos',
    tips: ['Los consejos de ', ''],
    read: 'ya los leen miles de personas.',
    write: 'Escriba a ',
    order: 'Pedir',
    file: 'zelena-hata-es.zip'
  }
};

/** The page's own colours: they belong to the shown site, not to Soty. */
const PAPER = {
  '--lc-paper': '#fbf9f4',
  '--lc-ink': '#26221d',
  '--lc-hero-a': '#2f5d46',
  '--lc-hero-b': '#4f8a4a',
  '--lc-price': '#ffd978',
  '--lc-foot': '#f2ede1',
  '--lc-rule': '#e6dfd0',
  '--lc-order': '#2f7d46',
  '--lc-line': '#c9c2b3'
} as CSSProperties;

/** The name changes on the page at this second, each place a little after the one before. */
const SWAP = 5.75;
const GAP = 0.24;

/** When the shown pointer presses, and on what. */
const PRESSES: ReadonlyArray<readonly [number, string]> = [
  [0.9, '.lc-edit'],
  [3.8, '.lc-replace'],
  [5.4, '.lc-confirm'],
  [6.9, '.lc-translate'],
  [8.9, '.lc-export'],
  [9.8, '.lc-files']
];

const TREE = (
  <svg className="lc-tree" viewBox="0 0 100 100" aria-hidden="true">
    <rect width="100" height="100" rx="12" fill="#dcefd3" />
    <path d="M0 78Q50 66 100 78V100H0Z" fill="#9cc77f" />
    <path d="M45 82V56h10v26z" fill="#8a5a36" />
    <circle cx="50" cy="40" r="28" fill="#4f9a55" />
    <circle cx="30" cy="50" r="15" fill="#5cab60" />
    <circle cx="70" cy="50" r="15" fill="#448a4b" />
    <path
      d="M38 32h.01M62 28h.01M54 47h.01M29 53h.01M72 48h.01"
      stroke="#e4574c"
      strokeWidth="11"
      strokeLinecap="round"
    />
  </svg>
);

const TICK = (
  <span className="sc-box is-on">
    <Check />
  </span>
);

/** Both forms share one cell, so the words around them do not move. */
function Name({ t, place, pair }: { t: number; place: number; pair: readonly [string, string] }) {
  const at = SWAP + place * GAP;
  return (
    <span className={cx('lc-name', t >= at && 'is-new', t >= at && t < at + 0.75 && 'is-flash')}>
      <span>{pair[0]}</span>
      <span>{pair[1]}</span>
    </span>
  );
}

function Sheet({
  page,
  clip,
  headline,
  name
}: {
  page: Page;
  clip: string;
  headline: ReactNode;
  name: (place: number) => ReactNode;
}) {
  return (
    <div className="lc-lay" style={{ clipPath: clip }}>
      <div className="lc-hero">
        <p className="lc-who">{name(0)}</p>
        <p className="lc-under">{page.under}</p>
        <p className="lc-price">
          {page.product} — <b>{page.price}</b> <s>{page.was}</s>
        </p>
      </div>
      <div className="lc-body">
        <div className="lc-text">
          {headline}
          <p>
            {page.tips[0]}
            {name(1)}
            {page.tips[1]}
          </p>
          <p>{page.read}</p>
        </div>
        {TREE}
      </div>
      <div className="lc-form">
        <span>
          {page.write}
          {name(2)}
        </span>
        <i className="lc-order">{page.order}</i>
      </div>
    </div>
  );
}

function View({ t, act }: SceneProps) {
  const w = useSceneWords();
  const { language } = useI18n();
  const page = PAGES[language];
  const other = PAGES[language === 'uk' ? 'en' : 'es'];
  const [oldName, fullName] = page.names[0];
  const down = (at: number) => t >= at - 0.08 && t < at + 0.12;
  const editing = t >= 0.9 && t < 2.55;
  const typed = page.after.slice(0, Math.round(between(t, 1.4, 2.3) * page.after.length));
  const name = fullName.slice(0, Math.round(between(t, 2.75, 3.5) * fullName.length));
  const asking = t >= 3.9 && t < 5.55;
  const two = t >= 6.98;
  const wave = ease(between(t, 7.2, 8.55)) * 100;
  const exporting = t >= 9.05;
  const ready = t >= 10.7;

  const side = (title: string, path: string, on: boolean) => (
    <div className={cx('lc-page', on && 'is-on')}>
      <i className="lc-mini">
        <u />
        <u />
        <u />
      </i>
      <span className="sc-col">
        <b className="sc-cut">{title}</b>
        <span className="sc-dim sc-sm sc-cut">{path}</span>
        {on && (
          <span className={cx('sc-badge is-work sc-in', t < 2.4 && 'is-off')}>
            {w('landingEditorChanged')}
          </span>
        )}
      </span>
    </div>
  );
  const group = (title: string, count: number) => (
    <div className="sc-row lc-group">
      {TICK}
      <b>
        {title} · {count}
      </b>
    </div>
  );
  const hit = (before: string, pair: readonly [string, string], rest = '') => (
    <div className="sc-row lc-hit">
      {TICK}
      <span className="sc-cut">
        {before}
        <s>{pair[0]}</s> <em>{pair[1]}</em>
        {rest}
      </span>
    </div>
  );
  const zip = (file: string, title: string, from: number) => {
    const done = clamp((t - from) / 0.65);
    return (
      <div className="lc-zip">
        {TICK}
        <span className="sc-col sc-grow">
          <b className="sc-cut">{file}</b>
          <span className="sc-dim sc-sm">{title}</span>
        </span>
        <span className="lc-state">
          <span className={cx('sc-in', !(t >= 9.9 && done < 1) && 'is-off')}>
            <Bar value={done} />
          </span>
          <span className={cx('lc-ok sc-in', done < 1 && 'is-off')}>
            <Check />
          </span>
        </span>
      </div>
    );
  };

  return (
    <>
      <div className="sc-row lc-top">
        <span className="sc-dim">←</span>
        <b className="sc-cut">zelena-hata</b>
        <div className={cx('lc-langs', two && 'is-two')}>
          <i className="lc-pill" />
          <span className={cx('lc-lang', !two && 'is-on')}>{w('landingFrom')}</span>
          <span className={cx('lc-lang lc-second', two && 'is-on')}>{w('landingTo')}</span>
          <span className="lc-slide">
            <SceneButton className="lc-translate" down={down(6.9)} onClick={() => act('translate')}>
              <Plus />
              {w('landingEditorTranslate')}
            </SceneButton>
          </span>
        </div>
        <span className="sc-grow" />
        <SceneButton className="is-main lc-export" down={down(8.9)} onClick={() => act('export')}>
          <Download />
          {w('transcriptionExport')}
        </SceneButton>
      </div>
      <div className="sc-row lc-mid">
        <div className="sc-col lc-pages">
          {side(page.site, 'index.html', true)}
          {side(w('landingOrderForm'), 'form', false)}
          {side(w('landingThanks'), 'thanks', false)}
        </div>
        <div className="sc-col sc-grow lc-canvas">
          <div className="sc-dim sc-sm">‹ &nbsp;{page.site}</div>
          <div className="lc-sheet" style={PAPER}>
            <Sheet
              page={page}
              clip={`inset(${wave.toFixed(2)}% 0 0 0)`}
              name={place => <Name t={t} place={place} pair={page.names[place]} />}
              headline={
                <button
                  type="button"
                  className={cx(
                    'lc-edit',
                    editing && 'is-on',
                    t >= 1.05 && t < 1.4 && 'is-picked',
                    t >= 1.4 && 'is-typed'
                  )}
                  aria-label={t >= 1.4 ? page.after : page.before}
                  onClick={() => act('edit')}
                >
                  <span>{page.before}</span>
                  <span>
                    {typed}
                    <i className="lc-caret" />
                  </span>
                </button>
              }
            />
            <Sheet
              page={other}
              clip={`inset(0 0 ${(100 - wave).toFixed(2)}% 0)`}
              name={place => other.names[place][1]}
              headline={
                <span className="lc-edit">
                  <span>{other.after}</span>
                </span>
              }
            />
            <i
              className={cx('lc-wave', !(wave > 0 && wave < 100) && 'is-none')}
              style={{ transform: `translateY(${wave.toFixed(2)}%)` }}
            >
              <u />
            </i>
          </div>
        </div>
        <div className="sc-col lc-side">
          <div className="sc-card sc-col lc-person">
            <div className="sc-row sc-sm">
              <i className="lc-dot" />
              <b className="sc-grow">{w('landingEditorPerson')}</b>
              <span className="sc-dim">4</span>
            </div>
            <span className={cx('lc-name lc-current', t >= SWAP && 'is-new')}>
              <span>{oldName}</span>
              <span>{fullName}</span>
            </span>
            <div className="sc-row lc-ask">
              <span
                className={cx(
                  'sc-grow lc-field',
                  name && t < 3.9 && 'is-on',
                  !(name && t < 5.55) && 'is-empty'
                )}
              >
                <span>
                  {name}
                  <i className="lc-caret" />
                </span>
                <span>{w('landingEditorNewPerson')}</span>
              </span>
              <SceneButton
                className={cx('lc-replace', t >= 3.45 && t < 5.55 && 'is-main')}
                down={down(3.8)}
                onClick={() => act('replace')}
              >
                {w('launchCreativeReplace')}
              </SceneButton>
            </div>
          </div>
          <div className="sc-card sc-col lc-other">
            <div className="sc-row sc-sm">
              <i className="lc-dot is-green" />
              <b className="sc-grow">{w('landingEditorProduct')}</b>
              <span className="sc-dim">4</span>
            </div>
            <span>{language === 'uk' ? 'Садолік' : 'Sadolik'}</span>
          </div>
        </div>
      </div>
      <div className={cx('lc-scrim sc-in', !(asking || exporting) && 'is-off')} />
      <div className={cx('lc-dialog sc-in', !asking && 'is-off')} inert={!asking}>
        <b className="lc-title">{w('landingEditorReplaceAll')}</b>
        {group(page.site, 3)}
        {hit('', page.names[0])}
        {hit(page.tips[0], page.names[1], page.tips[1])}
        {hit(page.write, page.names[2])}
        {group(w('landingOrderForm'), 1)}
        {hit(`${w('landingConsults')} `, page.names[0])}
        <div className="sc-row lc-actions">
          <span className="sc-grow" />
          <span className="sc-dim sc-sm">{w('catalogImagesCancelAction')}</span>
          <SceneButton
            className="is-main lc-confirm"
            down={down(5.4)}
            onClick={() => act('confirm')}
          >
            {w('launchCreativeReplace')} · 4
          </SceneButton>
        </div>
      </div>
      <div className={cx('lc-dialog lc-out sc-in', !exporting && 'is-off')} inert={!exporting}>
        <b className="lc-title">{w('insertsExport')}</b>
        {zip(page.file, w('landingFrom'), 9.9)}
        {zip(other.file, w('landingTo'), 10.05)}
        <div className="sc-row lc-actions">
          <span className="sc-grow" />
          <SceneButton
            className={cx('is-main lc-files', ready && 'is-ready')}
            down={down(9.8)}
            onClick={() => act('files')}
          >
            {ready && <Check />}
            {ready
              ? w('landingZip')
              : t >= 9.9
                ? w('landingPercent', { n: Math.round(between(t, 9.9, 10.7) * 100) })
                : `${w('transcriptionExport')} 2`}
          </SceneButton>
        </div>
      </div>
      <i className="lc-pointer">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 3l14 8.5-6.2 1.4L9.6 19z" />
        </svg>
      </i>
    </>
  );
}

/** The shown pointer walks from press to press; it hides under the person's own. */
function after(pane: HTMLElement, t: number) {
  const pointer = pane.querySelector<HTMLElement>('.lc-pointer');
  if (!pointer) return;
  const pane0 = pane.getBoundingClientRect();
  const middle = (selector: string): [number, number] => {
    const box = pane.querySelector(selector)?.getBoundingClientRect();
    if (!box) return [0, 0];
    return [box.left - pane0.left + box.width * 0.58, box.top - pane0.top + box.height * 0.6];
  };
  let from: [number, number] = [pane.clientWidth * 0.62, pane.clientHeight * 0.82];
  let place = from;
  let before = 0;
  let press = 1;
  for (const [when, selector] of PRESSES) {
    const start = Math.max(before + 0.25, when - 0.65);
    if (t < start) break;
    const to = middle(selector);
    const way = ease(clamp((t - start) / (when - 0.08 - start)));
    place = [from[0] + (to[0] - from[0]) * way, from[1] + (to[1] - from[1]) * way];
    if (t >= when - 0.08 && t < when + 0.14) press = 0.82;
    from = to;
    before = when;
  }
  const shown = t > 0.15 && t < 10.15 && !pane.matches(':hover');
  pointer.style.transform = `translate(${place[0].toFixed(1)}px, ${place[1].toFixed(1)}px) scale(${press})`;
  pointer.style.opacity = shown ? '1' : '0';
}

/** A finished page: edit its text in place, change a name everywhere, add a language, export. */
export const landingScene: Scene = {
  length: 11.2,
  marks: { edit: 0.9, replace: 3.8, confirm: 5.4, translate: 6.9, export: 8.9, files: 9.8 },
  View,
  after
};
