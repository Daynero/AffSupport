/**
 * The words inside the start page's scenes. Not in the site's locale files: every reader
 * downloads those before the first screen, and these are read only once a scene is near.
 */
const uk = {
  studioLabel: 'Студія: вставки стають під слова самі',
  studioBack: 'Монтажі',
  studioName: 'Мій ранок',
  studioCompose: 'Скласти монтаж',
  studioAgain: 'Скласти заново',
  studioW1: 'Ось моя',
  studioCup: 'КАВА',
  studioW2: 'моя',
  studioBag: 'СУМКА',
  studioW3: 'мій',
  studioWatch: 'ГОДИННИК',
  studioW4: 'нова',
  studioBox: 'ПОСИЛКА',
  studioW5: 'і',
  studioSunset: 'СОНЦЕ',

  landingLabel: 'Ленди: тексти, імена й переклад готового лендінгу',
  landingFrom: 'Українська',
  landingTo: 'Англійська',
  landingOrderForm: 'Форма замовлення',
  landingThanks: 'Дякуємо',
  landingConsults: 'Консультує',
  landingZip: 'ZIP готовий',
  landingPercent: 'Експорт · {n}%',

  launchesLabel: 'Запуски: з креативів у готове посилання',
  launchesPath: 'Провідник › ',
  launchesPicked: 'Обрано: {n}',
  launchesNameValue: 'Промо · креативи 1–3',

  catalogsLabel: 'Каталоги: оновлення й розклад',
  catalogsCreated: 'Створено {day}',
  catalogsNow: 'Оновлюємо зараз: {n}',
  catalogsAuto: '{when} — за розкладом',
  catalogsPicked: 'Вибрано 4 каталоги',
  catalogsPickedShort: 'Вибрано 4',
  catalogsNext: 'Наступне: {when}',
  catalogsAll: 'Вибрати всі',
  catalogsAt: 'Час 09:00 · Київ',
  catalogsMonday: 'День тижня: Пн · ',
  catalogsSave: 'Зберегти для 4',

  filesLabel: 'Файли й завдання: від матеріалу до готового',
  filesTask: 'Змонтувати ролик під офер',
  filesWhoMark: 'В',
  filesMaterial: 'матеріал',
  filesFrom: 'від виконавця',
  filesResult: 'Прикріпити результат',
  filesMb: '24 МБ',
  filesKb180: '180 КБ',
  filesKb2: '2 КБ'
} as const;

export type SceneWord = keyof typeof uk;

const en: Record<SceneWord, string> = {
  studioLabel: 'Studio: clips land on the right words by themselves',
  studioBack: 'Edits',
  studioName: 'My morning',
  studioCompose: 'Build the edit',
  studioAgain: 'Build again',
  studioW1: 'Here’s my',
  studioCup: 'COFFEE',
  studioW2: 'my',
  studioBag: 'BAG',
  studioW3: 'my',
  studioWatch: 'WATCH',
  studioW4: 'a new',
  studioBox: 'PARCEL',
  studioW5: '&',
  studioSunset: 'SUNSET',

  landingLabel: 'Landings: edit the text, names and language of a finished page',
  landingFrom: 'English',
  landingTo: 'Spanish',
  landingOrderForm: 'Order form',
  landingThanks: 'Thank you',
  landingConsults: 'Your adviser is',
  landingZip: 'ZIP ready',
  landingPercent: 'Exporting · {n}%',

  launchesLabel: 'Launches: from creatives to a ready link',
  launchesPath: 'Explorer › ',
  launchesPicked: '{n} selected',
  launchesNameValue: 'Promo · creatives 1–3',

  catalogsLabel: 'Catalogs: updates and schedule',
  catalogsCreated: 'Created {day}',
  catalogsNow: 'Updating now: {n}',
  catalogsAuto: '{when} — on schedule',
  catalogsPicked: '4 catalogs selected',
  catalogsPickedShort: '4 selected',
  catalogsNext: 'Next: {when}',
  catalogsAll: 'Select all',
  catalogsAt: 'At 09:00 · Kyiv',
  catalogsMonday: 'On Monday · ',
  catalogsSave: 'Save for 4',

  filesLabel: 'Files and tasks: from source file to finished work',
  filesTask: 'Edit a video for the offer',
  filesWhoMark: 'A',
  filesMaterial: 'source',
  filesFrom: 'from the assignee',
  filesResult: 'Attach the result',
  filesMb: '24 MB',
  filesKb180: '180 KB',
  filesKb2: '2 KB'
};

export const sceneWords: Record<'uk' | 'en', Record<SceneWord, string>> = { uk, en };
