// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.restoreAllMocks());

it('holds a failure where the window calls its listeners in the order they came, as Chromium does', async () => {
  // jsdom runs the capturing ones first and hides what a built page does.
  const listeners: ((event: Event) => void)[] = [];
  vi.spyOn(window, 'addEventListener').mockImplementation((_type, listener) => {
    listeners.push(listener as (event: Event) => void);
  });
  vi.spyOn(window, 'dispatchEvent').mockImplementation(event => {
    let stopped = false;
    event.stopImmediatePropagation = () => void (stopped = true);
    for (const listener of [...listeners]) if (!stopped) listener(event);
    return true;
  });
  vi.resetModules();
  const { quietImport } = await import('../apps/web/src/lib/quiet-import');
  const reload = vi.fn();
  window.addEventListener('vite:preloadError', reload);
  const fail = (payload: unknown) =>
    window.dispatchEvent(Object.assign(new Event('vite:preloadError'), { payload }));

  const mine = new Error('mine');
  await expect(
    quietImport(async () => {
      fail(mine);
      throw mine;
    })
  ).rejects.toBe(mine);
  expect(reload).not.toHaveBeenCalled();

  fail(new Error('a screen someone waits for'));
  expect(reload).toHaveBeenCalledTimes(1);
});

it('is loaded before the page starts to listen', () => {
  // main.tsx → i18n → dictionaries → quiet-import, each of them a plain import.
  const read = (file: string) => readFileSync(`apps/web/src/${file}`, 'utf8');
  expect(read('main.tsx')).toMatch(/^import \{[^}]*\} from '\.\/i18n';/mu);
  expect(read('i18n.ts')).toMatch(/^import \{[^}]*\} from '\.\/dictionaries';/mu);
  expect(read('dictionaries.ts')).toMatch(/^import \{ quietImport \} from/mu);
});
