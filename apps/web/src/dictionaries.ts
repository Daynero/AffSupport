import { quietImport } from './lib/quiet-import';
import type { en } from './locales/en';

type Language = 'en' | 'uk';
type Dictionary = Record<keyof typeof en, string>;

/**
 * The dictionaries, one per language, loaded on demand (070 T072).
 *
 * `i18n.ts` used to import both, so every visitor downloaded both — 143 kB of
 * gzip, the largest chunk in the application — to read one. Now `main.tsx`
 * loads the language the reader will see before the first render, and the other
 * arrives only if they switch to it; `translate` stays synchronous, because by
 * the time anything renders its language is here.
 *
 * A module of its own, with next to no imports, so the test setup can load both
 * dictionaries without pulling in what `i18n.ts` depends on (analytics, and
 * through it the Supabase client).
 */
const dictionaries: Partial<Record<Language, Dictionary>> = {};
const pending = new Map<Language, Promise<void>>();

export function isLanguageLoaded(language: Language): boolean {
  return dictionaries[language] !== undefined;
}

const fetchers = {
  en: () => import('./locales/en').then(module => module.en),
  uk: () => import('./locales/uk').then(module => module.uk)
};

/**
 * A module that failed once fails for the life of the page: the browser keeps the failure under its
 * address, so «Try again» asked for nothing. The next attempt goes to the same file under another.
 */
const failed: Partial<Record<Language, { url: string; tries: number }>> = {};

type DictionaryModule = Partial<Record<Language, Dictionary>> & Record<string, unknown>;

/** The build renames the export, and may hand the whole module over as one value of it. */
export function dictionaryIn(module: DictionaryModule, language: Language): Dictionary {
  const found = [module, ...Object.values(module)]
    .map(value => (value as DictionaryModule | null)?.[language])
    .find(value => typeof value === 'object');
  if (!found) throw new Error(`No ${language} dictionary in the module`);
  return found;
}

function fetchAgain(language: Language): Promise<Dictionary> {
  const last = failed[language];
  if (!last) return fetchers[language]();
  const url = `${last.url}?again=${++last.tries}`;
  return import(/* @vite-ignore */ url).then((module: DictionaryModule) =>
    dictionaryIn(module, language)
  );
}

/**
 * A dictionary that did not arrive only rejects: the page is readable without it, and a reload
 * would take what is unsaved with it. `boot`: nothing is on the page yet, and the recovery of a
 * broken chunk in `main.tsx` may reload it.
 */
export function loadLanguage(language: Language, boot = false): Promise<void> {
  if (dictionaries[language]) return Promise.resolve();
  let load = pending.get(language);
  if (!load) {
    const fetcher = () => fetchAgain(language);
    load = (boot ? fetcher() : quietImport<Dictionary>(fetcher))
      .then(
        dictionary => {
          dictionaries[language] = dictionary;
        },
        (error: unknown) => {
          // Safari names no address: there the first request is simply made again.
          const url = /[a-z]+:\/\/[^\s?]+/.exec(String(error))?.[0];
          if (url) failed[language] ??= { url, tries: 0 };
          throw error;
        }
      )
      .finally(() => pending.delete(language));
    pending.set(language, load);
  }
  return load;
}

/**
 * The language asked for, or — while it is still on its way — whichever one is
 * here. `undefined` only if the boot could not load any dictionary at all.
 */
export function dictionaryFor(language: Language): Dictionary | undefined {
  return dictionaries[language] ?? dictionaries.en ?? dictionaries.uk;
}
