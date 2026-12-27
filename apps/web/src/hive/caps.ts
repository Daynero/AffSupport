/**
 * Everything Soty can do, as the home page's wall shows it: one hexagon each.
 *
 * `open` means the feature works without paying; the others belong to a space. A `gate` names the
 * switch the feature itself hides behind, so the page never shows what the product does not have
 * yet (see gates.ts). `glow` is the colour of the light a live hexagon throws, as linear RGB.
 */
export type HiveLang = 'uk' | 'en';

/** A switch a feature waits behind; gates.ts says whether it is open. */
export type HiveGate = 'studio' | 'landingEditor' | 'endVideo' | 'pilot';

export type HiveCapId =
  | 'compress'
  | 'cover'
  | 'embed'
  | 'ending'
  | 'transcribe'
  | 'subs'
  | 'landopt'
  | 'landview'
  | 'finder'
  | 'widget'
  | 'strip'
  | 'queue'
  | 'power'
  | 'code2fa'
  | 'inserts'
  | 'landedit'
  | 'translate'
  | 'storage'
  | 'ranks'
  | 'launches'
  | 'catalog'
  | 'quick'
  | 'reinsert'
  | 'montage'
  | 'restitch'
  | 'schedule'
  | 'vswap'
  | 'bulk'
  | 'tasks'
  | 'names'
  | 'multi'
  | 'accounts'
  | 'finance'
  | 'members'
  | 'share'
  | 'tags'
  | 'search'
  | 'trash'
  | 'meta';

export interface HiveCap {
  readonly id: HiveCapId;
  readonly open: boolean;
  readonly uk: string;
  readonly en: string;
  readonly glow: readonly [number, number, number];
  readonly gate?: HiveGate;
}

type Glow = HiveCap['glow'];

const cap = (
  open: boolean,
  id: HiveCapId,
  uk: string,
  en: string,
  glow: Glow,
  gate?: HiveGate
): HiveCap => ({ id, open, uk, en, glow, ...(gate ? { gate } : {}) });

export const HIVE_CAPS: readonly HiveCap[] = [
  // Works without paying.
  cap(true, 'compress', 'Стиснення відео', 'Video compressor', [1, 0.55, 0.3]),
  cap(true, 'cover', 'Зашивка відео', 'Video stitcher', [0.93, 0.5, 0.75]),
  cap(true, 'embed', 'Зашиті картинки', 'Embedded images', [1, 0.6, 0.35]),
  cap(true, 'ending', 'Відео у фіналі', 'Video ending', [0.9, 0.5, 0.75], 'endVideo'),
  cap(true, 'transcribe', 'Транскрибація', 'Transcription', [0.75, 0.5, 1]),
  cap(true, 'subs', 'Файли субтитрів', 'Subtitle files', [0.5, 0.6, 1]),
  cap(true, 'landopt', 'Оптимізатор лендінгів', 'Landing optimizer', [0.4, 0.95, 0.7]),
  cap(true, 'landview', 'Перегляд лендінгів', 'Landing preview', [1, 0.75, 0.3]),
  cap(true, 'finder', 'Меню у Finder (Mac)', 'Finder menu (Mac)', [1, 0.55, 0.3]),
  cap(true, 'widget', 'Віджет прогресу (Mac)', 'Progress widget (Mac)', [0.45, 0.65, 1]),
  cap(true, 'strip', 'Чисті метадані', 'Clean metadata', [1, 0.6, 0.35]),
  cap(true, 'queue', 'Файли пачкою', 'Batch queue', [0.65, 0.5, 1]),
  cap(true, 'power', 'Ліміт потужності', 'Power limit', [0.35, 0.9, 0.65]),
  cap(true, 'code2fa', 'Код 2FA', '2FA code', [0.65, 0.5, 1]),
  // Lives in a space.
  cap(false, 'inserts', 'Автовставки', 'Auto inserts', [1, 0.55, 0.7], 'studio'),
  cap(
    false,
    'landedit',
    'Адаптація лендів',
    'Landing adaptation',
    [0.45, 0.65, 1],
    'landingEditor'
  ),
  cap(false, 'translate', 'Переклад на 55 мов', 'Into 55 languages', [0.45, 0.6, 1]),
  cap(false, 'storage', 'Сховище', 'Storage', [1, 0.7, 0.35]),
  cap(false, 'ranks', 'Рейтинги креативів', 'Creative ranks', [1, 0.7, 0.25]),
  cap(false, 'launches', 'Запуски', 'Launches', [1, 0.6, 0.25]),
  cap(false, 'catalog', 'Каталоги товарів', 'Product catalogs', [0.6, 0.5, 1]),
  cap(false, 'quick', 'Каталоги пачкою', 'Catalogs in bulk', [0.3, 0.85, 0.8]),
  cap(false, 'reinsert', 'Заміна вставок', 'Replace inserts', [1, 0.55, 0.6], 'studio'),
  cap(false, 'montage', 'Монтаж', 'Editing', [0.7, 0.5, 1], 'studio'),
  cap(false, 'restitch', 'Перезашивка', 'Restitch', [0.7, 0.5, 1]),
  cap(false, 'schedule', 'Автооновлення', 'Auto updates', [0.45, 0.6, 1]),
  cap(false, 'vswap', 'Підміна відео', 'Video swap', [0.95, 0.45, 0.75]),
  cap(false, 'bulk', 'Масова зміна', 'Bulk edit', [0.4, 0.65, 1]),
  cap(false, 'tasks', 'Завдання', 'Tasks', [0.6, 0.5, 1]),
  cap(false, 'names', 'Конструктор назв', 'Name builder', [0.85, 0.5, 1]),
  cap(false, 'multi', 'Кілька креативів', 'Many creatives', [1, 0.6, 0.3]),
  cap(false, 'accounts', 'Соци й РК', 'Ad accounts', [0.4, 0.65, 1]),
  cap(false, 'finance', 'Фінанси', 'Finance', [0.35, 0.9, 0.85]),
  cap(false, 'members', 'Команда й ролі', 'Team and roles', [0.85, 0.5, 1]),
  cap(false, 'share', 'Посилання на файл', 'File links', [1, 0.5, 0.75]),
  cap(false, 'tags', 'Теги', 'Tags', [1, 0.65, 0.35]),
  cap(false, 'search', 'Пошук ⌘K', '⌘K search', [0.6, 0.5, 1]),
  cap(false, 'trash', 'Кошик на 7 днів', 'Seven-day trash', [0.6, 0.55, 0.7]),
  cap(false, 'meta', 'Заливи', 'Uploads', [0.45, 0.65, 1], 'pilot')
];
