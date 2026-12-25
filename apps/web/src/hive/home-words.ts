/**
 * The words of the open home page around its shows. Like the shows' own words and for the same
 * reason not in the site's locale files: only a guest reads them, and they ship with the page.
 */
const uk = {
  // The soft hyphen lets the long word break on a phone and is not seen anywhere else.
  title: 'Усе для медіа\u00adбаєра.',
  lead: 'Відео, ленди, каталоги й запуски в одному місці.',
  // No break after the conjunction: beside the button these words stand in two lines.
  appFor: 'Застосунок для Mac і\u00a0Windows',
  onComputer: 'Soty працює на комп’ютері: Mac або Windows. Відкрийте посилання там.',
  /** After the number of features that cost nothing, by the form the number takes. */
  openOne: 'можливість безкоштовно',
  openFew: 'можливості безкоштовно',
  openMany: 'можливостей безкоштовно',
  inSpace: 'у просторі команди',

  faqPayQ: 'Чи треба платити за інструменти?',
  faqPayA:
    'Ні. Інструменти безкоштовні: увійдіть, встановіть застосунок Soty і працюйте. Тариф потрібен лише для простору.',
  faqWhyAppQ: 'Навіщо ставити застосунок?',
  faqWhyAppA: 'Відео обробляє ваш комп’ютер. Файли не треба нікуди завантажувати.',
  faqWindowsQ: 'Soty працює на Windows?',
  faqWindowsA:
    'Так, на 64-бітній Windows 10 і 11. Під час установки Windows покаже попередження — на сторінці «Установка» є кроки.',

  /** The second line of a name on the wall. */
  kindOpen: 'безкоштовно',
  kindSpace: 'у просторі',
  /** The same features as a list, for a screen reader. */
  listOpen: 'Безкоштовні можливості',
  listSpace: 'Можливості у просторі команди'
};

export type HomeWords = typeof uk;

const en: HomeWords = {
  title: 'Everything a media buyer needs.',
  lead: 'Videos, landings, catalogs and launches in one place.',
  appFor: 'App for Mac and\u00a0Windows',
  onComputer: 'Soty runs on a computer, Mac or Windows. Open the link there.',
  openOne: 'feature free',
  openFew: 'features free',
  openMany: 'features free',
  inSpace: 'more in a team space',

  faqPayQ: 'Do I have to pay for the tools?',
  faqPayA:
    'No. The tools are free: sign in, install the Soty app and get to work. You only need a plan for a space.',
  faqWhyAppQ: 'Why install an app?',
  faqWhyAppA:
    'Your own computer processes the video. You don’t have to upload your files anywhere.',
  faqWindowsQ: 'Does Soty run on Windows?',
  faqWindowsA:
    'Yes, on 64-bit Windows 10 and 11. Windows shows a warning during setup; the Install page has the steps.',

  kindOpen: 'free',
  kindSpace: 'in a space',
  listOpen: 'Free features',
  listSpace: 'Features in a team space'
};

export const homeWords = { uk, en } as const;
