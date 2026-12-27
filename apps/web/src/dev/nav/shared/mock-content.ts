/**
 * Mock content for the stub screens (dev only). Arbitrage-team data: creatives,
 * TR/LATAM offers, campaigns, Meta catalogs. Nothing here is real.
 */
import { ME, PEOPLE, type MockPerson, type ToolId } from '../model';

export function person(id: string): MockPerson {
  return PEOPLE.find(item => item.id === id) ?? ME;
}

export function formatGb(value: number): string {
  return value.toLocaleString('uk-UA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/* ── Explorer ───────────────────────────────────────────────────────────── */

export const ALL_FILES = 'Усі файли';

export const FOLDERS: ReadonlyArray<{ name: string; count: number }> = [
  { name: 'Вставки', count: 4 },
  { name: 'Хуки TR', count: 12 },
  { name: 'Готові', count: 59 },
  { name: 'Музика', count: 8 },
  { name: 'Чернетки', count: 3 }
];

export const VIDEOS: ReadonlyArray<{ id: string; name: string; size: string; runs: number }> = [
  { id: 'v1', name: 'hook_tr_01.mp4', size: '48 МБ', runs: 3 },
  { id: 'v2', name: 'hook_tr_02.mp4', size: '52 МБ', runs: 3 },
  { id: 'v3', name: 'offer_a_final.mp4', size: '120 МБ', runs: 5 },
  { id: 'v4', name: 'ugc_review_ayse.mp4', size: '86 МБ', runs: 2 },
  { id: 'v5', name: 'before_after_v2.mp4', size: '64 МБ', runs: 1 },
  { id: 'v6', name: 'voiceover_es_01.mp4', size: '39 МБ', runs: 4 },
  { id: 'v7', name: 'nutra_intro.mp4', size: '71 МБ', runs: 2 },
  { id: 'v8', name: 'cta_end_card.mp4', size: '12 МБ', runs: 6 },
  { id: 'v9', name: 'tr_84_promo.mp4', size: '95 МБ', runs: 3 },
  { id: 'v10', name: 'latam_story_03.mp4', size: '58 МБ', runs: 1 }
];

/* ── Tasks ──────────────────────────────────────────────────────────────── */

export interface MockTask {
  id: string;
  title: string;
  assignee: string;
  tag: string;
  mine: boolean;
}

export const TASK_COLUMNS: ReadonlyArray<{
  id: string;
  label: string;
  tasks: ReadonlyArray<MockTask>;
}> = [
  {
    id: 'todo',
    label: 'До роботи',
    tasks: [
      {
        id: 't1',
        title: 'Адаптувати 6 креативів під TR',
        assignee: 'me',
        tag: 'Креативи',
        mine: true
      },
      {
        id: 't2',
        title: 'Підготувати каталог LATAM',
        assignee: 'p3',
        tag: 'Каталоги',
        mine: false
      },
      { id: 't3', title: 'Нові хуки для Offer B', assignee: 'me', tag: 'Креативи', mine: true }
    ]
  },
  {
    id: 'doing',
    label: 'У роботі',
    tasks: [
      { id: 't4', title: 'Монтаж «Хук 3 сек»', assignee: 'p2', tag: 'Студія', mine: false },
      { id: 't5', title: 'Прогрів 5 акаунтів', assignee: 'p4', tag: 'Акаунти', mine: false }
    ]
  },
  {
    id: 'done',
    label: 'Готово',
    tasks: [
      { id: 't6', title: 'Запуск Offer A · РК 12', assignee: 'me', tag: 'Запуски', mine: true },
      { id: 't7', title: 'Переклад субтитрів ES', assignee: 'p5', tag: 'Креативи', mine: false },
      { id: 't8', title: 'Очистити сховище', assignee: 'p2', tag: 'Сховище', mine: false },
      { id: 't9', title: 'Звіт за тиждень', assignee: 'p3', tag: 'Аналітика', mine: false }
    ]
  }
];

/* ── Launches, studio, catalogs, accounts ──────────────────────────────── */

export type RunState = 'Працює' | 'Готово' | 'Помилка';

export const LAUNCHES: ReadonlyArray<{
  id: string;
  name: string;
  account: string;
  creatives: number;
  state: RunState;
  when: string;
}> = [
  {
    id: 'l1',
    name: 'Offer A · РК 12',
    account: '4417 · TR-03',
    creatives: 24,
    state: 'Працює',
    when: '5 хв тому'
  },
  {
    id: 'l2',
    name: 'Offer A · РК 11',
    account: '4417 · TR-03',
    creatives: 18,
    state: 'Готово',
    when: '2 год тому'
  },
  {
    id: 'l3',
    name: 'Offer B · РК 4',
    account: '5208 · TR-07',
    creatives: 12,
    state: 'Готово',
    when: 'вчора'
  },
  {
    id: 'l4',
    name: 'Нутра · РК 2',
    account: '6120 · LA-01',
    creatives: 30,
    state: 'Помилка',
    when: 'вчора'
  },
  {
    id: 'l5',
    name: 'Нутра · РК 1',
    account: '6120 · LA-01',
    creatives: 30,
    state: 'Готово',
    when: '2 дні тому'
  },
  {
    id: 'l6',
    name: 'Offer C · РК 9',
    account: '5208 · TR-07',
    creatives: 8,
    state: 'Готово',
    when: '3 дні тому'
  },
  {
    id: 'l7',
    name: 'Offer A · РК 10',
    account: '4417 · TR-03',
    creatives: 20,
    state: 'Готово',
    when: '4 дні тому'
  },
  {
    id: 'l8',
    name: 'Offer B · РК 3',
    account: '5208 · TR-07',
    creatives: 14,
    state: 'Готово',
    when: 'тиждень тому'
  }
];

export const MONTAGES: ReadonlyArray<{
  id: string;
  name: string;
  videos: number;
  progress?: number;
}> = [
  { id: 'm1', name: 'Хук 3 сек', videos: 12, progress: 62 },
  { id: 'm2', name: 'Огляд продукту TR', videos: 8 },
  { id: 'm3', name: 'UGC · відгуки', videos: 15 },
  { id: 'm4', name: 'Нутра · вступ', videos: 6 },
  { id: 'm5', name: 'Фінальні картки', videos: 20 },
  { id: 'm6', name: 'Сторіз 9:16', videos: 10 }
];

export const CATALOGS: ReadonlyArray<{
  id: string;
  name: string;
  products: number;
  schedule: string;
  updated: string;
  state: 'Готовий' | 'Оновлюється' | 'Помилка';
}> = [
  {
    id: 'c1',
    name: 'TR 84',
    products: 412,
    schedule: 'щодня 09:00',
    updated: '32 хв тому',
    state: 'Готовий'
  },
  {
    id: 'c2',
    name: 'TR 85',
    products: 380,
    schedule: 'щодня 09:00',
    updated: '2 год тому',
    state: 'Готовий'
  },
  {
    id: 'c3',
    name: 'LATAM 12',
    products: 1204,
    schedule: 'щодня 14:00',
    updated: 'щойно',
    state: 'Оновлюється'
  },
  {
    id: 'c4',
    name: 'LATAM 13',
    products: 960,
    schedule: 'щодня 14:00',
    updated: 'вчора',
    state: 'Помилка'
  },
  {
    id: 'c5',
    name: 'Нутра EU',
    products: 215,
    schedule: 'щотижня',
    updated: '3 дні тому',
    state: 'Готовий'
  }
];

export const ACCOUNTS: ReadonlyArray<{
  id: string;
  name: string;
  state: 'Активний' | 'Прогрів' | 'Бан';
  spend: string;
  tags: ReadonlyArray<string>;
}> = [
  { id: '4417', name: 'TR-03', state: 'Активний', spend: '$1 240', tags: ['TR', 'Offer A'] },
  { id: '5208', name: 'TR-07', state: 'Активний', spend: '$860', tags: ['TR'] },
  { id: '6120', name: 'LA-01', state: 'Активний', spend: '$2 015', tags: ['LATAM', 'Нутра'] },
  { id: '6133', name: 'LA-02', state: 'Прогрів', spend: '$0', tags: ['LATAM'] },
  { id: '4452', name: 'TR-04', state: 'Прогрів', spend: '$35', tags: ['TR'] },
  { id: '3901', name: 'EU-01', state: 'Бан', spend: '$420', tags: ['EU'] },
  { id: '5240', name: 'TR-09', state: 'Активний', spend: '$510', tags: ['TR', 'Offer B'] },
  { id: '6177', name: 'LA-05', state: 'Прогрів', spend: '$12', tags: ['LATAM'] }
];

export const TRASH: ReadonlyArray<{ id: string; name: string; by: string; when: string }> = [
  { id: 'x1', name: 'old_hook_v1.mp4', by: 'p2', when: '10 хв тому' },
  { id: 'x2', name: 'draft_cut.mp4', by: 'me', when: '1 год тому' },
  { id: 'x3', name: 'нутра_тест.mp4', by: 'p3', when: 'вчора' },
  { id: 'x4', name: 'music_loop_old.mp3', by: 'p4', when: '3 дні тому' },
  { id: 'x5', name: 'tr_84_promo_v0.mp4', by: 'me', when: 'тиждень тому' }
];

export const HISTORY: ReadonlyArray<{
  id: string;
  title: string;
  meta: string;
  tone?: 'neutral' | 'success' | 'warning' | 'error';
}> = [
  { id: 'h1', title: 'Марта призначила завдання «Адаптувати 6 креативів»', meta: '5 хв тому' },
  { id: 'h2', title: 'Каталог «TR 84» оновлено', meta: '32 хв тому', tone: 'success' },
  { id: 'h3', title: 'Андрій завантажив 4 файли у «Вставки»', meta: '1 год тому' },
  { id: 'h4', title: 'Запуск «Нутра · РК 2» зупинився з помилкою', meta: 'вчора', tone: 'error' },
  { id: 'h5', title: 'Ірина додала акаунт 6133', meta: 'вчора' },
  { id: 'h6', title: 'Сховище заповнене на 57%', meta: '2 дні тому', tone: 'warning' },
  { id: 'h7', title: 'Тарас приєднався до простору', meta: '3 дні тому' },
  { id: 'h8', title: 'Змінено тариф на Team', meta: 'тиждень тому' }
];

/* ── One template for the places not built yet ─────────────────────────── */

export const GENERIC_TABLES: Partial<
  Record<ToolId, { head: ReadonlyArray<string>; rows: ReadonlyArray<ReadonlyArray<string>> }>
> = {
  'ad-library': {
    head: ['Реклама', 'Конкурент', 'Країна', 'Днів у показі'],
    rows: [
      ['Slim fit · відео 30 с', 'NutraPro', 'TR', '42'],
      ['Before/after · карусель', 'GlowLab', 'MX', '31'],
      ['UGC відгук', 'FitNow', 'BR', '27'],
      ['Промо −50%', 'HealthBox', 'TR', '19'],
      ['Сторіз з лікарем', 'VitaOne', 'CO', '14'],
      ['Огляд продукту', 'NutraPro', 'AR', '8']
    ]
  },
  landings: {
    head: ['Лендинг', 'Домен', 'Офер', 'Конверсія'],
    rows: [
      ['TR · Offer A v3', 'saglik-tr.com', 'Offer A', '3,2%'],
      ['TR · Offer B v1', 'form-tr.net', 'Offer B', '2,7%'],
      ['LATAM · Нутра v2', 'vida-sana.co', 'Нутра', '4,1%'],
      ['LATAM · Нутра v1', 'vida-sana.co', 'Нутра', '3,6%'],
      ['EU · тест', 'fit-eu.org', 'Offer C', '1,9%'],
      ['TR · Offer A v2', 'saglik-tr.com', 'Offer A', '2,8%']
    ]
  },
  offers: {
    head: ['Офер', 'Партнерка', 'Гео', 'Виплата'],
    rows: [
      ['Offer A', 'AdCombo', 'TR', '$32'],
      ['Offer B', 'Leadbit', 'TR', '$28'],
      ['Нутра Slim', 'MyLead', 'MX', '$24'],
      ['Нутра Detox', 'AdCombo', 'CO', '$22'],
      ['Offer C', 'Everad', 'DE', '$41'],
      ['Нутра Joint', 'MyLead', 'BR', '$19']
    ]
  },
  domains: {
    head: ['Домен', 'Реєстратор', 'Діє до', 'SSL'],
    rows: [
      ['saglik-tr.com', 'Namecheap', '12.2027', 'Активний'],
      ['form-tr.net', 'Namecheap', '03.2027', 'Активний'],
      ['vida-sana.co', 'Porkbun', '08.2027', 'Активний'],
      ['fit-eu.org', 'Porkbun', '11.2027', 'Закінчується'],
      ['tr-yasam.com', 'Namecheap', '05.2027', 'Активний'],
      ['salud-mx.com', 'Porkbun', '09.2027', 'Активний']
    ]
  },
  stats: {
    head: ['Кампанія', 'Витрати', 'Ліди', 'ROI'],
    rows: [
      ['Offer A · РК 12', '$412', '38', '+64%'],
      ['Offer A · РК 11', '$590', '51', '+48%'],
      ['Offer B · РК 4', '$280', '19', '+12%'],
      ['Нутра · РК 2', '$720', '44', '−8%'],
      ['Нутра · РК 1', '$810', '62', '+31%'],
      ['Offer C · РК 9', '$150', '9', '+5%']
    ]
  }
};

export const TOOL_CARDS: ReadonlyArray<{ id: string; name: string }> = [
  { id: 'compress', name: 'Стискання відео' },
  { id: 'transcribe', name: 'Транскрибація' },
  { id: 'restitch', name: 'Перезшивка' },
  { id: 'translate', name: 'Переклад' },
  { id: 'landing-view', name: 'Перегляд лендингів' }
];

export const ARTICLES: ReadonlyArray<{ id: string; title: string; topic: string; length: string }> =
  [
    { id: 'a1', title: 'Як завантажити файли', topic: 'Провідник', length: '1:20' },
    { id: 'a2', title: 'Теки й пошук', topic: 'Провідник', length: '2:05' },
    { id: 'a3', title: 'Перший запуск', topic: 'Запуски', length: '3:10' },
    { id: 'a4', title: 'Швидкий запуск з вибору файлів', topic: 'Запуски', length: '1:45' },
    { id: 'a5', title: 'Каталог Meta за 5 хвилин', topic: 'Каталоги', length: '4:30' },
    { id: 'a6', title: 'Розклад оновлення каталогу', topic: 'Каталоги', length: '1:50' },
    { id: 'a7', title: 'Перший монтаж', topic: 'Студія', length: '3:40' },
    { id: 'a8', title: 'Вставки під слова', topic: 'Студія', length: '2:25' }
  ];

export const ADMIN_USERS: ReadonlyArray<{
  id: string;
  name: string;
  email: string;
  plan: string;
  spaces: number;
}> = [
  { id: 'u1', name: 'Олег Дорош', email: 'oleh@example.com', plan: 'Team', spaces: 3 },
  { id: 'u2', name: 'Марта Коваль', email: 'marta@example.com', plan: 'Team', spaces: 2 },
  { id: 'u3', name: 'Андрій Лис', email: 'andrii@example.com', plan: 'Solo', spaces: 1 },
  { id: 'u4', name: 'Ірина Савчук', email: 'iryna@example.com', plan: 'Solo', spaces: 1 },
  { id: 'u5', name: 'Тарас Гук', email: 'taras@example.com', plan: 'Безкоштовний', spaces: 1 }
];

export const SPACE_TAGS: ReadonlyArray<{ id: string; label: string; tags: ReadonlyArray<string> }> =
  [
    { id: 'tasks', label: 'Теги завдань', tags: ['Креативи', 'Каталоги', 'Студія', 'Запуски'] },
    { id: 'accounts', label: 'Теги акаунтів', tags: ['TR', 'LATAM', 'EU', 'Offer A', 'Offer B'] },
    { id: 'materials', label: 'Теги матеріалів', tags: ['Хуки', 'UGC', 'Нутра', 'Фінальні'] }
  ];

export const STORAGE_SPLIT: ReadonlyArray<{ label: string; gb: number }> = [
  { label: 'Відео', gb: 11.3 },
  { label: 'Зображення', gb: 2.1 },
  { label: 'Інше', gb: 0.8 }
];
