import { parseInterfaceLanguageMessage, type InterfaceLanguage } from '@video-compressor/shared';
import { LANGUAGE_FOR_APP_KEY } from '../i18n';
import { request, requestBody } from './client';

const ROUTE = '/api/interface-language';
/** After a failure while the app stays connected; then the next connection tries again. */
const RETRY_DELAYS_MS = [2_000, 10_000, 30_000];

function pageLanguage(): InterfaceLanguage | null {
  const value = localStorage.getItem('language');
  return value === 'en' || value === 'uk' ? value : null;
}

/**
 * Keeps the local app in the language of Soty on this browser, until the answer is called.
 *
 * A switch made by the person is always told, however long ago the app was last here. Without one,
 * the page only introduces itself to an app that has no language yet: a browser that is merely
 * opened does not undo what was chosen later in another.
 */
export function keepLocalAppLanguage(): () => void {
  let stopped = false;
  let turn: Promise<unknown> = Promise.resolve();
  let retry: ReturnType<typeof setTimeout> | undefined;

  const bring = async () => {
    const language = pageLanguage();
    if (stopped || !language) return;
    if (localStorage.getItem(LANGUAGE_FOR_APP_KEY) === null) {
      const known = parseInterfaceLanguageMessage(await request<unknown>(ROUTE));
      if (stopped || known !== null) return;
    }
    await requestBody<unknown>(ROUTE, { language });
    // A switch made meanwhile has yet to be told.
    if (pageLanguage() === language) localStorage.removeItem(LANGUAGE_FOR_APP_KEY);
  };
  // One after another, each reading the choice as it is by then: the last one wins.
  const next = (attempt: number) => {
    clearTimeout(retry);
    turn = turn.then(bring).catch(() => {
      if (stopped || attempt >= RETRY_DELAYS_MS.length) return;
      clearTimeout(retry);
      retry = setTimeout(() => next(attempt + 1), RETRY_DELAYS_MS[attempt]);
    });
  };
  const changed = () => next(0);

  window.addEventListener('wishly-language-changed', changed);
  changed();
  return () => {
    stopped = true;
    clearTimeout(retry);
    window.removeEventListener('wishly-language-changed', changed);
  };
}
