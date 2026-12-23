/**
 * The words of the open home page. Beside the scenes' words and for the same reason not in the
 * site's locale files: only a guest reads them, and they ship with the page's own chunk.
 */
const uk = {
  appFor: 'Застосунок для Mac і Windows.',
  paidBefore: 'Платний лише ',
  paidLink: 'простір',
  paidAfter: ' — сховище, завдання, учасники.',
  onComputer: 'Soty працює на комп’ютері: Mac або Windows. Відкрийте посилання там.',
  demoTabs: 'Інструменти на показі',
  demoNote: 'Це показ. Перемикайте інструменти вгорі.',

  toolsTitle: 'Шість інструментів. Усі безкоштовні.',
  compressor: 'Відеокомпресор',
  compressorText: 'Зменшує відео, щоб воно пройшло ліміт майданчика. Можна одразу багато файлів.',
  before: 'Було',
  after: 'Стало',
  stitcher: 'Зашивка відео',
  stitcherText: 'Міняє заставку на початку чи в кінці. Саме відео не перестискається.',
  transcription: 'Транскрибація',
  transcriptionText: 'Перетворює мову з відео чи аудіо на текст.',
  landing: 'Оптимізатор лендингів',
  landingText: 'Стискає картинки й відео лендингу та сам оновлює посилання на них.',
  images: 'Зображення',
  video: 'Відео',
  links: 'Посилання',
  preview: 'Перегляд лендингів',
  previewText: 'Показує всі лендинги з папки поруч. Не треба відкривати кожен.',
  codes: 'Код 2FA',
  codesText: 'Вставили ключ — скопіювали код для входу.',

  stepsTitle: 'Як почати',
  step1: 'Увійдіть',
  step1Text: 'Через обліковий запис Google, без окремого пароля.',
  step2: 'Встановіть застосунок Soty',
  step2Text: 'Для Mac або Windows.',
  step3: 'Перетягніть файл',
  step3Text: 'Готовий результат лишається на вашому комп’ютері.',

  spaceTitle: 'Коли треба більше — простір',
  spaceText:
    'Створюйте, редагуйте й запускайте в одному місці — самі або з колегами. Простір підключають за тарифом.',
  spaceMore: 'Що ще є в просторі',
  spaceTabs: 'Роздивитися простір',
  studio: 'Студія',
  landings: 'Ленди',
  launches: 'Запуски',
  catalogs: 'Каталоги',
  files: 'Файли й завдання',

  plansTitle: 'Тариф потрібен лише для простору',
  toolsFree: 'Інструменти — безкоштовно',
  toolsFreeText: 'Усі шість, одразу після входу.',
  perMonth: 'на місяць',
  perMonthTwo: 'на місяць за двох',
  perMonthMany: 'на місяць за {n} людей',
  plansAll: 'Усі тарифи',

  faqPayQ: 'Чи треба платити за інструменти?',
  faqPayA:
    'Ні. Шість інструментів безкоштовні: увійдіть, встановіть застосунок Soty і працюйте. Тариф потрібен лише для простору.',
  faqWhyAppQ: 'Навіщо ставити застосунок?',
  faqWhyAppA: 'Відео обробляє ваш комп’ютер. Файли не треба нікуди завантажувати.',
  faqWindowsQ: 'Soty працює на Windows?',
  faqWindowsA:
    'Так, на 64-бітній Windows 10 і 11. Під час установки Windows покаже попередження — на сторінці «Установка» є кроки.'
};

export type HomeWord = keyof typeof uk;

const en: Record<HomeWord, string> = {
  appFor: 'An app for Mac and Windows.',
  paidBefore: 'You only pay for a ',
  paidLink: 'space',
  paidAfter: ': storage, tasks and members.',
  onComputer: 'Soty runs on a computer, Mac or Windows. Open the link there.',
  demoTabs: 'Tools in the demo',
  demoNote: 'This is a demo. Switch tools at the top.',

  toolsTitle: 'Six tools. All of them free.',
  compressor: 'Video compressor',
  compressorText: 'Shrinks a video to fit the platform’s limit. Drop in as many files as you like.',
  before: 'Before',
  after: 'After',
  stitcher: 'Video stitcher',
  stitcherText: 'Swaps the intro or the outro. The video itself is never re-encoded.',
  transcription: 'Transcription',
  transcriptionText: 'Turns the speech in a video or audio file into text.',
  landing: 'Landing optimizer',
  landingText: 'Compresses a landing page’s images and videos and updates the links to them.',
  images: 'Images',
  video: 'Video',
  links: 'Links',
  preview: 'Landing preview',
  previewText: 'Shows every landing page in a folder side by side. No need to open each one.',
  codes: '2FA code',
  codesText: 'Paste the key, copy the sign-in code.',

  stepsTitle: 'How to start',
  step1: 'Sign in',
  step1Text: 'With your Google account, no separate password.',
  step2: 'Install the Soty app',
  step2Text: 'For Mac or Windows.',
  step3: 'Drop a file',
  step3Text: 'The result stays on your computer.',

  spaceTitle: 'When you need more: a space',
  spaceText:
    'Create, edit and launch in one place, alone or with your team. A space comes with a plan.',
  spaceMore: 'What else is in a space',
  spaceTabs: 'Look around a space',
  studio: 'Studio',
  landings: 'Landings',
  launches: 'Launches',
  catalogs: 'Catalogs',
  files: 'Files and tasks',

  plansTitle: 'You only need a plan for a space',
  toolsFree: 'The tools are free',
  toolsFreeText: 'All six, right after you sign in.',
  perMonth: 'per month',
  perMonthTwo: 'per month for two',
  perMonthMany: 'per month for {n} people',
  plansAll: 'All plans',

  faqPayQ: 'Do I have to pay for the tools?',
  faqPayA:
    'No. All six are free: sign in, install the Soty app and get to work. You only need a plan for a space.',
  faqWhyAppQ: 'Why install an app?',
  faqWhyAppA:
    'Your own computer processes the video. You don’t have to upload your files anywhere.',
  faqWindowsQ: 'Does Soty run on Windows?',
  faqWindowsA:
    'Yes, on 64-bit Windows 10 and 11. Windows shows a warning during setup; the Install page has the steps.'
};

export const homeWords = { uk, en } as const;
