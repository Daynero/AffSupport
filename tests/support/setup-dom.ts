import { cleanup, configure } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { clearPreviewUrlCache } from '../../apps/web/src/team/preview-url-cache';
import { loadLanguage } from '../../apps/web/src/dictionaries';

/**
 * Holiday decorations follow the calendar (lib/holiday-gate.ts), and a test must not: from
 * 6 December to 14 January the account page grows a second switch and the signed-in shell
 * mounts the decorations, so a screen would change with the day the suite runs and the
 * runner's time zone. Every test sees no season; tests/holiday-gate.test.tsx reads the real
 * calendar through vi.importActual.
 */
vi.mock('../../apps/web/src/lib/holiday-gate', async importOriginal => ({
  ...(await importOriginal<typeof import('../../apps/web/src/lib/holiday-gate')>()),
  holidayOn: () => null,
  useActiveHoliday: () => null
}));

/**
 * Unmounts anything a DOM test rendered, and returns the address to `/`, after
 * every test.
 *
 * Testing Library does not do this on its own unless the runner is configured for it, and
 * fourteen of the sixty-four component test files never called `cleanup` themselves. Those
 * files left their trees mounted, so the next test in the same file queried a document
 * containing several renders at once — which is how a passing assertion can be matching an
 * element the test under consideration never created.
 *
 * Registering it here rather than per-file makes it impossible to forget in a new test.
 * It is a no-op in the node environment, where nothing was rendered.
 *
 * The address is reset for the same reason. jsdom keeps one `window.location`
 * for a whole file, so a test that navigates — which any test touching team
 * mode now does, since the URL is what decides which space and section are open
 * — leaves the next test starting from that address. The symptom is a test
 * failing on a screen it never asked for.
 *
 * The signed-preview cache is emptied for the same reason: it is deliberately
 * module-scoped so a grid does not re-fetch a grant it already holds, which
 * means one test's grant would otherwise satisfy the next test's assertion that
 * a fetch happened.
 */
/**
 * How long an async query waits before deciding the thing never appeared.
 *
 * Testing Library's default is one second, which is a statement about the
 * machine rather than about the code: a `findBy` resolves the moment its
 * element exists, so a longer ceiling costs a passing test nothing and only
 * changes what happens when the suite is competing for a busy CPU. One second
 * was enough to make a different single test fail on each full run.
 */
/**
 * `CSS.escape`, which jsdom does not implement.
 *
 * React Aria's selectable collections escape a key before putting it in a
 * selector, so every listbox, menu and table it draws throws on mount without
 * this. The failure reads as `Cannot read properties of undefined (reading
 * 'escape')` from deep inside a commit, which names neither the component nor
 * the cause — hence the note.
 *
 * The implementation is the specification's, kept short: identifiers are
 * escaped by rule, and anything outside the safe set gets a backslash.
 */
if (typeof globalThis.CSS === 'undefined') {
  (globalThis as { CSS?: unknown }).CSS = {};
}
const css = globalThis.CSS as { escape?: (value: string) => string };
if (typeof css.escape !== 'function') {
  css.escape = (value: string) => String(value).replace(/[^\w-]/gu, character => `\\${character}`);
}

// jsdom omits element scrolling. Preserve its observable offsets so settings
// navigation can exercise the browser API instead of throwing an uncaught error.
if (typeof Element !== 'undefined' && typeof Element.prototype.scrollTo !== 'function') {
  Element.prototype.scrollTo = function (options?: ScrollToOptions | number, y?: number) {
    if (typeof options === 'number') {
      this.scrollLeft = options;
      this.scrollTop = y ?? 0;
      return;
    }
    if (options?.left !== undefined) this.scrollLeft = options.left;
    if (options?.top !== undefined) this.scrollTop = options.top;
  };
}

configure({ asyncUtilTimeout: 5_000 });

/**
 * Both dictionaries, before any test (070 T072).
 *
 * The application loads the reader's language before its first render and the
 * other on a switch; `translate` is synchronous after that. A test renders
 * without the boot, and plenty of them call `translate('en', …)` and
 * `translate('uk', …)` side by side, so both are here from the start.
 */
await Promise.all([loadLanguage('en'), loadLanguage('uk')]);

afterEach(() => {
  cleanup();
  // The place for menus and dialogs (lib/layerHost.ts) outlives a render. In the app it stands after
  // the page; left here, it would stand before the next test's page, and the order would lie.
  if (typeof document !== 'undefined')
    for (const host of document.querySelectorAll('[data-layer-host]')) host.remove();
  clearPreviewUrlCache();
  if (typeof window !== 'undefined' && window.location.pathname !== '/') {
    window.history.replaceState(null, '', '/');
  }
});
