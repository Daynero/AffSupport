import { parseInterfaceLanguageMessage, type InterfaceLanguage } from '@video-compressor/shared';
import { request, requestBody } from './client';

const ROUTE = '/api/interface-language';
/** The language this browser has brought to the local app already. */
const DELIVERED_KEY = 'soty-local-app-language';

function stored(key: string): InterfaceLanguage | null {
  const value = localStorage.getItem(key);
  return value === 'en' || value === 'uk' ? value : null;
}

/**
 * Keeps the local app in the language the person chose on this browser, until the answer is called.
 *
 * Only a choice is told, never what the browser's own languages suggest: the system's language
 * already stands in for that. And only a new one: a browser that is merely opened does not undo
 * what was chosen later in another. A failure waits for the next connection.
 */
export function keepLocalAppLanguage(): () => void {
  let stopped = false;
  let turn: Promise<unknown> = Promise.resolve();

  const bring = async () => {
    const chosen = stored('language');
    if (stopped || !chosen) return;
    const known = parseInterfaceLanguageMessage(await request<unknown>(ROUTE));
    const delivered = stored(DELIVERED_KEY);
    if (stopped) return;
    if (known === null || (delivered !== null && delivered !== chosen))
      await requestBody<unknown>(ROUTE, { language: chosen });
    localStorage.setItem(DELIVERED_KEY, chosen);
  };
  // One after another, each reading the choice as it is by then: the last one wins.
  const next = () => {
    turn = turn.then(bring).catch(() => undefined);
  };

  window.addEventListener('wishly-language-changed', next);
  next();
  return () => {
    stopped = true;
    window.removeEventListener('wishly-language-changed', next);
  };
}
