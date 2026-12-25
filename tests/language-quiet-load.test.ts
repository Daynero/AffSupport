// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** What Vite does for a chunk that did not arrive: the event first, then the rejection. */
vi.mock('../apps/web/src/locales/en', () => ({
  get en() {
    const payload = new Error('offline');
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
});
