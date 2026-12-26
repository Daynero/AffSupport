/**
 * The language of the local app: its menu, windows, Finder menu, file dialogs and widget.
 *
 * It is the one the person switched to last in Soty on the web; before any switch, the one the page
 * itself is in. The signed-in page tells the agent (`POST /api/interface-language`), the agent keeps it in `interface-language.json` in its support
 * directory, and the native host reads that file within seconds. Until a page has said anything the
 * system's language decides: Ukrainian, or English for every other one.
 */

export const INTERFACE_LANGUAGE_FILE_NAME = 'interface-language.json';

export const INTERFACE_LANGUAGES = ['en', 'uk'] as const;
export type InterfaceLanguage = (typeof INTERFACE_LANGUAGES)[number];

/** The file. Versioned, and parsed as untrusted input on every side. */
export interface InterfaceLanguageChoice {
  version: 1;
  language: InterfaceLanguage;
  changedAt: string;
}

export function parseInterfaceLanguage(value: unknown): InterfaceLanguage | null {
  return value === 'en' || value === 'uk' ? value : null;
}

const languageIn = (value: unknown) =>
  value !== null && typeof value === 'object' && 'language' in value
    ? parseInterfaceLanguage(value.language)
    : null;

/** The body of the page's `POST`, and what `GET` and `POST` answer; null in an answer: not chosen. */
export const parseInterfaceLanguageMessage = languageIn;

export function parseInterfaceLanguageChoice(value: unknown): InterfaceLanguage | null {
  const versioned = value !== null && typeof value === 'object' && 'version' in value;
  return versioned && value.version === 1 ? languageIn(value) : null;
}
