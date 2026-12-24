/**
 * The words of the tools' showcase on the start page. Beside the scenes' words and for the same
 * reason not in the site's locale files: they ship with the showcase alone.
 */
const uk = {
  label: 'Показ: інструменти Soty в роботі',
  mb: 'МБ',
  percent: '{n} %',
  of: '{n} із {all}',
  select: 'Вибрати',
  working: '{n} у роботі',
  finished: '{n} готово',
  copyAll: 'Скопіювати всі ({n})',
  copied: 'Текст скопійовано',
  allCopied: 'Тексти скопійовано',
  doneOf: 'Готово {n} із {all}',
  saved: 'заощаджено {n} %',
  enough: 'Досить прикладів: приберіть зайві',
  ownFile: 'Це приклад. Свої файли — після входу',

  stitcherNow: 'Тепер {n}',
  transcriptionMeta: 'Турецька · {n}',
  landingVerb: 'Оптимізувати',
  landingDrop: 'Перетягніть ZIP-архіви або папки лендінгів',
  landingFormats: 'Можна одразу кілька',
  landingMeta1: 'ZIP-архів · 3 зображення, 1 відео',
  landingMeta2: 'ZIP-архів · 6 зображень, 1 відео',
  landingMeta3: 'Папка · 9 зображень',
  landingNote1: '14 посилань оновлено',
  landingNote2: '22 посилання оновлено',
  landingNote3: '31 посилання оновлено',

  previewFormats: 'Папки та ZIP-архіви з index.html',
  previous: 'Попередній',
  next: 'Наступний',
  zoomIn: 'Збільшити',
  zoomOut: 'Зменшити',
  landings: 'Лендінги',
  group1: 'Акції',
  group2: 'Історії',
  space2: 'Акції',
  space3: 'Демо'
} as const;

export type ShowWord = keyof typeof uk;

const en: Record<ShowWord, string> = {
  label: 'Showcase: Soty tools at work',
  mb: 'MB',
  percent: '{n}%',
  of: '{n} of {all}',
  select: 'Select',
  working: '{n} in progress',
  finished: '{n} done',
  copyAll: 'Copy all ({n})',
  copied: 'Text copied',
  allCopied: 'Texts copied',
  doneOf: '{n} of {all} done',
  saved: '{n}% saved',
  enough: 'That is enough examples: remove a few',
  ownFile: 'This is an example. Sign in to use your own files',

  stitcherNow: 'Now {n}',
  transcriptionMeta: 'Turkish · {n}',
  landingVerb: 'Optimize',
  landingDrop: 'Drop ZIP archives or landing page folders',
  landingFormats: 'Several at once is fine',
  landingMeta1: 'ZIP archive · 3 images, 1 video',
  landingMeta2: 'ZIP archive · 6 images, 1 video',
  landingMeta3: 'Folder · 9 images',
  landingNote1: '14 links updated',
  landingNote2: '22 links updated',
  landingNote3: '31 links updated',

  previewFormats: 'Folders and ZIP archives with index.html',
  previous: 'Previous',
  next: 'Next',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  landings: 'Landing pages',
  group1: 'Offers',
  group2: 'Stories',
  space2: 'Offers',
  space3: 'Demo'
};

export const showWords: Record<'uk' | 'en', Record<ShowWord, string>> = { uk, en };
