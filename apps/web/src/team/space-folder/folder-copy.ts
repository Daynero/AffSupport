import { translate, type Language, type TranslationKey } from '../../i18n';

/**
 * The words of the window «Папка на цьому комп’ютері» and of what comes with it. Not in the site's
 * locale files: every reader downloads those before the first screen, and these come with the
 * window's own chunk. What the menu says before that (`teamSpaceFolderOpen`, `…Title`, `…Stuck`)
 * stays there. A pair of a language each, under the end of its key: written out twice, the keys alone
 * weighed 250 B gzipped.
 */
const words = {
  Show: ['Show in Finder', 'Показати у Finder'],
  TurnOff: ['Turn off', 'Вимкнути'],
  Wait: ['Wait', 'Дочекатись'],
  KeepHere: ['Turn off, keep the files on this Mac', 'Вимкнути, файли лишити на Mac'],
  Dismiss: ['Dismiss', 'Прибрати'],
  Steps: ['Steps', 'Кроки'],
  StepJoin: ['Connection', 'Під’єднання'],
  StepEnable: ['Enable', 'Увімкнути'],
  StepList: ['File list', 'Список файлів'],
  Joining: ['Connecting the folder', 'Під’єднуємо папку'],
  PressEnable: ['Press “Enable” in Finder', 'Натисніть „Увімкнути“ у Finder'],
  Listing: ['Reading the file list', 'Читаємо список файлів'],
  Listed: ['{count} of {total}', '{count} з {total}'],
  NotEnabled: ['“{folder}” is not enabled', '„{folder}“ не ввімкнуто'],
  FailedNoRoom: ['This computer is out of room', 'На цьому комп’ютері бракує місця'],
  Failed: ['Could not turn the folder on', 'Не вдалося ввімкнути папку'],
  Sending: ['Sending {files}', 'Надсилається {files}'],
  Leaving: ['Turning the folder off', 'Вимикаємо папку'],
  LeavingOther: [
    'The folder is leaving: another person signed in to Soty',
    'Прибираємо папку: у Soty увійшла інша людина'
  ],
  Offline: ['No network', 'Немає мережі'],
  Down: ['Soty is not responding', 'Soty не відповідає'],
  Plan: ['The plan has run out', 'Тариф скінчився'],
  WaitingOne: ['{why}, {files} waiting', '{why}, {files} чекає'],
  WaitingMany: ['{why}, {files} waiting', '{why}, {files} чекають'],
  Unsent: ['{files} not sent yet', 'Ще не надіслано {files}'],
  NotSent: ['{files} not sent', 'Не надіслано {files}'],
  Power: ['Waiting for power', 'Чекає живлення'],
  Loading: ['Downloading {done} of {total} GB', 'Завантажується {done} з {total} ГБ'],
  Sent: ['Everything is sent', 'Усе надіслано'],
  Outdated: ['A newer Soty is needed', 'Потрібна нова версія Soty'],
  Update: ['Update', 'Оновити'],
  NotSentList: ['Not sent', 'Не надіслано'],
  UnsentList: ['Not sent yet', 'Ще не надіслано'],
  FileSending: ['Sending', 'Надсилається'],
  FileWaiting: ['Waiting', 'Чекає'],
  NoRoom: ['The space is out of room', 'У просторі бракує місця'],
  TooLarge: ['Over 100 GB', 'Понад 100 ГБ'],
  StillOpen: ['A program still has the file open', 'Програма ще не закрила файл'],
  Program: ['Programs for the Mac stay here', 'Програми для Mac лишаються тут'],
  Expired: ['Its seven days in the trash are over', 'Сім днів у кошику минули'],
  BadName: ['This name cannot be used', 'Така назва не підходить'],
  TooDeep: ['Too many folders inside one another', 'Забагато папок одна в одній'],
  Refused: ['Could not be sent', 'Не вдалося надіслати'],
  Again: ['Try again', 'Повторити'],
  WhoFrees: ['The owner or an admin frees up room', 'Місце звільняє власник або адміністратор'],
  GoneOne: [
    '{files} has gone from the folder “{folder}”. Delete it from the space for everyone?',
    'З папки „{folder}“ зник {files}. Видалити його з простору для всіх?'
  ],
  GoneFew: [
    '{files} have gone from the folder “{folder}”. Delete them from the space for everyone?',
    'З папки „{folder}“ зникли {files}. Видалити їх із простору для всіх?'
  ],
  GoneMany: [
    '{files} have gone from the folder “{folder}”. Delete them from the space for everyone?',
    'З папки „{folder}“ зникло {files}. Видалити їх із простору для всіх?'
  ],
  BackOne: [
    'It can be put back from the Soty trash until {date}',
    'Його можна повернути з кошика Soty до {date}'
  ],
  BackMany: [
    'They can be put back from the Soty trash until {date}',
    'Їх можна повернути з кошика Soty до {date}'
  ],
  CatalogsOne: [
    '{count} catalog and its videos stay, the link works',
    '{count} каталог і його відео лишаться, посилання працює'
  ],
  CatalogsFew: [
    '{count} catalogs and their videos stay, the links work',
    '{count} каталоги і їхні відео лишаться, посилання працюють'
  ],
  CatalogsMany: [
    '{count} catalogs and their videos stay, the links work',
    '{count} каталогів і їхні відео лишаться, посилання працюють'
  ],
  Delete: ['Delete', 'Видалити'],
  PutBack: ['Put back', 'Повернути'],
  Events: ['Events', 'Події'],
  OldVideo: [
    'The catalog “{catalog}” stays on the old video. The new one is beside it:',
    'Каталог „{catalog}“ лишився на старому відео. Нове поруч:'
  ],
  OldVideoAny: [
    'The catalog stays on the old video. The new one is beside it:',
    'Каталог лишився на старому відео. Нове поруч:'
  ],
  Swap: ['Replace in the catalog', 'Підмінити в каталозі'],
  Needed: ['The catalog “{catalog}” needs the video', 'Відео потрібне каталогу „{catalog}“'],
  NeededAny: ['A catalog needs the video', 'Відео потрібне каталогу'],
  CatalogStays: ['A catalog is deleted in Soty', 'Каталог видаляють у Soty'],
  OpenIt: ['Open', 'Відкрити'],
  NoRight: [
    'Only the owner or an admin can delete in this space',
    'Видаляти в цьому просторі може власник або адміністратор'
  ],
  Changed: [
    'The file is back: it was changed in the space',
    'Файл повернувся: у просторі його змінили'
  ],
  Kept: ['The file is back in the folder', 'Файл повернувся в папку'],
  Launched: ['The file was used in “{launch}”', 'Файл використано в „{launch}“'],
  LaunchedAny: ['The file was in use', 'Файл був у роботі'],
  LaunchedMany: ['{files} in the trash were in use', '{files} у кошику були в роботі'],
  Room: ['Room on this computer', 'Місце на цьому комп’ютері'],
  Used: ['{used} GB used', 'Займає {used} ГБ'],
  UsedOf: ['{used} of {most} GB used', 'Займає {used} з {most} ГБ'],
  UsedKept: [
    '{used} GB used, {kept} GB of them kept',
    'Займає {used} ГБ, з них зберігається {kept} ГБ'
  ],
  FreeUp: ['Free up room', 'Звільнити місце'],
  KeptHere: ['{size} GB kept', 'Зберігається {size} ГБ'],
  FreeHere: ['{size} GB free', 'Вільно {size} ГБ'],
  Limit: ['Limit', 'Межа'],
  LimitIs: ['Limit: {limit}', 'Межа: {limit}'],
  LimitMenu: ['Limit of room on this computer', 'Межа місця на цьому комп’ютері'],
  LimitAuto: ['Automatic', 'Автоматично'],
  Gigabytes: ['{size} GB', '{size} ГБ'],
  KeepWhole: ['Keep the whole space', 'Зберігати весь простір'],
  NoFit: ['{need} GB needed, {free} GB free', 'Потрібно {need} ГБ, вільно {free} ГБ'],
  Other: [
    'The folder has left this Mac: another person signed in to Soty.',
    'Папку прибрано з цього Mac: у Soty увійшла інша людина.'
  ],
  OtherSafe: ['Your files are safe in Soty.', 'Файли цілі, вони в Soty.'],
  AsideOne: ['{files} not sent, it is on this Mac', '{files} не надіслано, він на цьому Mac'],
  AsideMany: ['{files} not sent, they are on this Mac', '{files} не надіслано, вони на цьому Mac'],
  AsideShow: ['Show', 'Показати'],
  SignOut: ['{files} not sent yet', '{files} ще не надіслано'],
  SignOutLeave: ['Sign out, keep the files on this Mac', 'Вийти, файли лишити на Mac'],
  FileGone: ['The file is no longer in the folder', 'Файла вже немає в папці'],
  ActFailed: ['That did not work, try again', 'Не вдалося, спробуйте ще раз']
} as const;

type OwnKey = `teamSpaceFolder${keyof typeof words & string}`;

/** The site's own words are known here as well. */
export type FolderKey = OwnKey | TranslationKey;

/** Undefined for a key of the site. */
const own = (key: string) => words[key.split('teamSpaceFolder')[1] as keyof typeof words];

export function translateFolder(
  language: Language,
  key: FolderKey,
  values: Record<string, string | number> = {}
): string {
  const pair = own(key);
  if (!pair) return translate(language, key as TranslationKey, values);
  return Object.entries(values).reduce<string>(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    pair[language === 'uk' ? 1 : 0]
  );
}

/** Every own word by its whole key, for the tests that read all the words of the site. */
export const folderCopy = (language: Language) =>
  Object.fromEntries(
    Object.entries(words).map(([key, pair]) => [
      `teamSpaceFolder${key}`,
      pair[language === 'uk' ? 1 : 0]
    ])
  );
