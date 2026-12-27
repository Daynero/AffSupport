import type { Language } from '../../i18n';

/** Apart from the site's locale files: every reader downloads those before the first screen. */
const en = {
  title: 'What’s new',
  start: 'Got it',
  update: 'Update',
  later: 'Later',
  try: 'Try it',
  spaces: 'For spaces',
  also: 'Also',
  list: 'News',
  dots: 'Go to'
};
const uk: typeof en = {
  title: 'Що нового',
  start: 'Почати',
  update: 'Оновити',
  later: 'Пізніше',
  try: 'Спробувати',
  spaces: 'Для просторів',
  also: 'І ще',
  list: 'Новини',
  dots: 'Перейти до'
};
export const newsWords: Record<Language, typeof en> = { en, uk };
