// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let failure = 'offline';

/** What Vite does for a chunk that did not arrive: the event first, then the rejection. */
vi.mock('../apps/web/src/locales/en', () => ({
  get en() {
    const payload = new Error(failure);
    window.dispatchEvent(
      Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload })
    );
    throw payload;
  }
}));

const reload = vi.fn();
// The test setup has the language already: these modules start with none.
beforeEach(() => vi.resetModules());
afterEach(() => {
  window.removeEventListener('vite:preloadError', reload);
  reload.mockClear();
  failure = 'offline';
});

describe('a language that did not load', () => {
  it('never reaches the reload of the page, neither pointed at nor chosen', async () => {
    window.addEventListener('vite:preloadError', reload);
    const { loadLanguage } = await vi.importActual<typeof import('../apps/web/src/dictionaries')>(
      '../apps/web/src/dictionaries'
    );
    // The click joins the download the pointer started.
    const pointed = loadLanguage('en');
    const chosen = loadLanguage('en');
    await expect(pointed).rejects.toThrow();
    await expect(chosen).rejects.toThrow();
    expect(reload).not.toHaveBeenCalled();
  });

  it('may reload a page that has nothing on it yet', async () => {
    window.addEventListener('vite:preloadError', reload);
    const { loadLanguage } = await vi.importActual<typeof import('../apps/web/src/dictionaries')>(
      '../apps/web/src/dictionaries'
    );
    await expect(loadLanguage('en', true)).rejects.toThrow();
    expect(reload).toHaveBeenCalled();
  });

  it('is asked for under a new address the next time: the browser keeps a failure', async () => {
    // With a drive letter: Windows refuses a file address without one before it looks for the file.
    failure = 'Failed to fetch dynamically imported module: file:///C:/nowhere/en-abc123.js?v=1';
    const { loadLanguage } = await vi.importActual<typeof import('../apps/web/src/dictionaries')>(
      '../apps/web/src/dictionaries'
    );
    await expect(loadLanguage('en')).rejects.toThrow('en-abc123.js?v=1');
    await expect(loadLanguage('en')).rejects.toThrow('en-abc123.js?again=1');
    await expect(loadLanguage('en')).rejects.toThrow('en-abc123.js?again=2');
  });

  it('finds the words however the build wrapped them', async () => {
    const { dictionaryIn } = await vi.importActual<typeof import('../apps/web/src/dictionaries')>(
      '../apps/web/src/dictionaries'
    );
    const words = { cancel: 'Cancel' } as never;
    expect(dictionaryIn({ en: words }, 'en')).toBe(words);
    expect(dictionaryIn({ n: 1, t: { en: words } }, 'en')).toBe(words);
    expect(() => dictionaryIn({ t: { uk: words } }, 'en')).toThrow('No en dictionary');
  });
});
